use crate::db::{clear_history, delete_history, delete_history_by_out_path, delete_preset, has_history_output, insert_history, list_history, list_presets, new_id, now_ms, save_preset, HistoryRow, PresetRow};
use crate::engine::{cancel_job, engine_dir, gpu_lock, gpus_with_stats, pick_gpu, run_ncnn, GpuInfo, Job};
use crate::error::{fail, AppError, AppResult};
use crate::finish::{apply_brush_mask, apply_crop_and_transform, apply_post_fx, bilateral_denoise, blend_linear, bleed_alpha_edges, compute_histogram, diff_heatmap, has_alpha, open_upright, preserve_color, probe_dimensions, render_comparison_sheet, resize_cover_linear, resize_linear, save_encoded, save_fast_png, CropRect, FinishOpts, HistogramData};
use crate::metrics::{compute_quality_metrics, QualityMetrics};
use crate::models::{list_all_models, resolve_model, ModelInfo};
use crate::state::{ext_of, safe_name, AppState, LockExt};
use image::{DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};

pub const MAX_SIDE: u32 = 24_000;
pub const MAX_PIXELS: u64 = 320_000_000;
const MAX_CACHED_JOBS: usize = 6;

// ---------------------------------------------------------------------------------------------
// Token Registry & Session Output Tracking
// ---------------------------------------------------------------------------------------------

fn registry() -> &'static Mutex<HashMap<String, PathBuf>> {
    static R: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

pub fn register_path(p: &Path) -> String {
    let token = new_id();
    registry().guard().insert(token.clone(), p.to_path_buf());
    token
}

pub fn lookup_token(token: &str) -> Option<PathBuf> {
    registry().guard().get(token).cloned()
}

fn norm_path_key(p: &Path) -> String {
    let abs = if let Ok(c) = std::fs::canonicalize(p) {
        c
    } else if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
        std::fs::canonicalize(parent)
            .map(|cp| cp.join(name))
            .unwrap_or_else(|_| p.to_path_buf())
    } else {
        p.to_path_buf()
    };
    crate::engine::plain_path(abs).to_string_lossy().to_ascii_lowercase()
}

fn same_path(a: &Path, b: &Path) -> bool {
    norm_path_key(a) == norm_path_key(b)
}

fn outputs() -> &'static Mutex<HashSet<String>> {
    static O: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    O.get_or_init(Default::default)
}

pub fn is_tracked_output(p: &Path) -> bool {
    outputs().guard().contains(&norm_path_key(p))
}

struct CachedResult {
    key: String,
    src_path: PathBuf,
    raw_ai_path: PathBuf,
    orig_path: PathBuf,
    out_path: PathBuf,
    src_w: u32,
    src_h: u32,
    opts: UpscaleOpts,
    work_dir: PathBuf,
}

type CacheStore = (VecDeque<String>, HashMap<String, CachedResult>);

fn cache_map() -> &'static Mutex<CacheStore> {
    static C: OnceLock<Mutex<CacheStore>> = OnceLock::new();
    C.get_or_init(|| Mutex::new((VecDeque::new(), HashMap::new())))
}

fn store_cache(entry: CachedResult) {
    let mut guard = cache_map().guard();
    let key = entry.key.clone();
    guard.0.retain(|k| k != &key);
    guard.0.push_back(key.clone());
    if let Some(old) = guard.1.insert(key, entry) {
        if old.work_dir.exists() {
            let _ = std::fs::remove_dir_all(&old.work_dir);
        }
    }
    while guard.0.len() > MAX_CACHED_JOBS {
        if let Some(evict_key) = guard.0.pop_front() {
            if let Some(old) = guard.1.remove(&evict_key) {
                let _ = std::fs::remove_dir_all(&old.work_dir);
            }
        }
    }
}

pub fn cleanup_work_dir(app: &AppHandle) {
    let wd = &app.state::<AppState>().paths.work_dir;
    let _ = std::fs::remove_dir_all(wd);
    let _ = std::fs::create_dir_all(wd);
}

// ---------------------------------------------------------------------------------------------
// Windows Recycle Bin helper (never deletes permanently)
// ---------------------------------------------------------------------------------------------

#[cfg(windows)]
fn send_to_recycle_bin(path: &Path) -> AppResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW};

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    wide.push(0);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT).0 as u16,
        fAnyOperationsAborted: false.into(),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return fail(format!("Couldn't move file to Recycle Bin (error {code})."));
    }
    Ok(())
}

#[cfg(not(windows))]
fn send_to_recycle_bin(path: &Path) -> AppResult<()> {
    if path.exists() {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Options & Sizing
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct UpscaleOpts {
    pub model: String,
    pub second_model: Option<String>,
    pub model_mix: f32,
    pub chain_mode: String, // "parallel" | "sequential"
    pub chain_mid_scale: f32,
    pub mode: String, // "1.5" | "2" | "3" | "4" | "6" | "8" | "custom"
    pub scale: f32,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fit_mode: String, // "contain" | "cover" | "stretch" | "width" | "height"
    pub multi_pass: bool,
    pub tta: bool,
    pub tile_size: u32,
    pub threads: String,

    // Pre-processing, Crop/Transform & Alpha
    pub crop: Option<CropRect>,
    pub rotate_deg: u16,
    pub flip_h: bool,
    pub flip_v: bool,
    pub pre_scale: f32,
    pub pre_denoise: f32,
    pub alpha_bleed: bool,
    pub alpha_mode: String, // "ai" | "lanczos"
    pub auto_match: bool,
    pub preserve_animation: bool,

    // Finishing (linear light)
    pub strength: f32,
    pub color_preserve: f32,
    pub sharpen_amount: f32,
    pub sharpen_radius: f32,
    pub sharpen_threshold: u8,
    pub clarity: f32,
    pub post_denoise: f32,
    pub defringe: f32,
    pub grain: f32,
    pub exposure: f32,
    pub contrast: f32,
    pub shadows: f32,
    pub highlights: f32,
    pub vibrance: f32,
    pub warmth: f32,
    pub resize_kernel: String,
    pub mask_png_b64: Option<String>,

    // Export
    pub format: String,
    pub quality: u8,
    pub webp_lossless: bool,
    pub png_compression: String,
    pub png_16bit: bool,
    pub max_file_size_kb: Option<u32>,
    pub out_mode: String, // "custom" | "same_folder" | "subfolder"
    pub out_dir: Option<String>,
    pub subfolder_name: String,
    pub preserve_tree: bool,
    pub name_template: String,
    pub overwrite_policy: String, // "rename" | "skip" | "overwrite"
    pub preserve_metadata: bool,

    // Per-item context
    pub name: Option<String>,
    pub base_dir: Option<String>,
}

impl Default for UpscaleOpts {
    fn default() -> Self {
        Self {
            model: "4xNomos8kSC".into(),
            second_model: None,
            model_mix: 0.35,
            chain_mode: "parallel".into(),
            chain_mid_scale: 1.0,
            mode: "4".into(),
            scale: 4.0,
            width: Some(3840),
            height: Some(2160),
            fit_mode: "contain".into(),
            multi_pass: true,
            tta: false,
            tile_size: 0,
            threads: "1:2:2".into(),

            crop: None,
            rotate_deg: 0,
            flip_h: false,
            flip_v: false,
            pre_scale: 1.0,
            pre_denoise: 0.0,
            alpha_bleed: true,
            alpha_mode: "lanczos".into(),
            auto_match: false,
            preserve_animation: true,

            strength: 1.0,
            color_preserve: 0.35,
            sharpen_amount: 0.12,
            sharpen_radius: 1.0,
            sharpen_threshold: 2,
            clarity: 0.0,
            post_denoise: 0.0,
            defringe: 0.0,
            grain: 0.0,
            exposure: 0.0,
            contrast: 0.0,
            shadows: 0.0,
            highlights: 0.0,
            vibrance: 0.0,
            warmth: 0.0,
            resize_kernel: "lanczos3".into(),
            mask_png_b64: None,

            format: "png".into(),
            quality: 94,
            webp_lossless: false,
            png_compression: "fast".into(),
            png_16bit: false,
            max_file_size_kb: None,
            out_mode: "custom".into(),
            out_dir: None,
            subfolder_name: "Upscaled".into(),
            preserve_tree: false,
            name_template: "{name} ({scale}, {model})".into(),
            overwrite_policy: "rename".into(),
            preserve_metadata: true,

            name: None,
            base_dir: None,
        }
    }
}

impl UpscaleOpts {
    fn finish_opts(&self) -> FinishOpts {
        FinishOpts {
            strength: self.strength,
            color_preserve: self.color_preserve,
            sharpen_amount: self.sharpen_amount,
            sharpen_radius: self.sharpen_radius,
            sharpen_threshold: self.sharpen_threshold,
            clarity: self.clarity,
            post_denoise: self.post_denoise,
            defringe: self.defringe,
            grain: self.grain,
            exposure: self.exposure,
            contrast: self.contrast,
            shadows: self.shadows,
            highlights: self.highlights,
            vibrance: self.vibrance,
            warmth: self.warmth,
            resize_kernel: self.resize_kernel.clone(),
        }
    }
}

pub fn target_size(w: u32, h: u32, o: &UpscaleOpts) -> (u32, u32) {
    let (wf, hf) = (w.max(1) as f64, h.max(1) as f64);
    if o.mode == "custom" {
        let tw = o.width.filter(|&v| v > 0);
        let th = o.height.filter(|&v| v > 0);
        let (rw, rh) = match (tw, th, o.fit_mode.as_str()) {
            (Some(tw), Some(th), "cover" | "stretch") => (tw as f64, th as f64),
            (Some(tw), Some(th), _) => {
                let f = (tw as f64 / wf).min(th as f64 / hf);
                (wf * f, hf * f)
            }
            (Some(tw), None, _) => (tw as f64, hf * tw as f64 / wf),
            (None, Some(th), _) => (wf * th as f64 / hf, th as f64),
            _ => (wf * 4.0, hf * 4.0),
        };
        return (rw.round().max(1.0) as u32, rh.round().max(1.0) as u32);
    }
    let scale = o.mode.parse::<f64>().unwrap_or(o.scale as f64).clamp(1.0, 16.0);
    ((wf * scale).round().max(1.0) as u32, (hf * scale).round().max(1.0) as u32)
}

pub fn check_size(tw: u32, th: u32) -> AppResult<()> {
    if tw.max(th) > MAX_SIDE || (tw as u64) * (th as u64) > MAX_PIXELS {
        return fail(format!(
            "Output size {tw} × {th} exceeds safety limits (max {MAX_SIDE} px on a side or 320 MP)."
        ));
    }
    Ok(())
}

pub fn sanitize_filename_part(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "picture".into()
    } else {
        trimmed.into()
    }
}

pub fn format_filename(
    template: &str,
    stem: &str,
    model: &str,
    scale_label: &str,
    w: u32,
    h: u32,
    ext: &str,
) -> String {
    let tpl = if template.trim().is_empty() {
        "{name} ({scale}, {model})"
    } else {
        template.trim()
    };
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let filled = tpl
        .replace("{name}", stem)
        .replace("{model}", model)
        .replace("{scale}", scale_label)
        .replace("{w}", &w.to_string())
        .replace("{h}", &h.to_string())
        .replace("{date}", &date);
    let safe = sanitize_filename_part(&filled);
    format!("{safe}.{ext}")
}

fn resolve_out_dir(app: &AppHandle, src: &Path, o: &UpscaleOpts) -> PathBuf {
    let default_dir = default_out_dir(app);
    let base = match o.out_mode.as_str() {
        "same_folder" => src.parent().map(Path::to_path_buf).unwrap_or(default_dir),
        "subfolder" => {
            let sub = sanitize_filename_part(if o.subfolder_name.trim().is_empty() { "Upscaled" } else { &o.subfolder_name });
            src.parent().map(|p| p.join(&sub)).unwrap_or_else(|| default_dir.join(&sub))
        }
        _ => o
            .out_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or(default_dir),
    };
    if o.preserve_tree && o.out_mode == "custom" {
        if let Some(ref root) = o.base_dir {
            if let Ok(rel) = src.parent().unwrap_or(src).strip_prefix(Path::new(root)) {
                return base.join(rel);
            }
        }
    }
    base
}

fn reserve_output_path(dir: &Path, filename: &str, policy: &str, src: &Path) -> AppResult<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let candidate = dir.join(filename);
    let collides_src = same_path(&candidate, src);
    if !collides_src && (!candidate.exists() || policy == "overwrite") {
        return Ok(candidate);
    }
    if !collides_src && policy == "skip" {
        return fail(format!("Skipped: “{filename}” already exists."));
    }
    let p = Path::new(filename);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("picture");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("png");
    for idx in 1..10_000 {
        let next = dir.join(format!("{stem} ({idx}).{ext}"));
        if !same_path(&next, src) && !next.exists() {
            return Ok(next);
        }
    }
    fail("Could not reserve a unique output filename.")
}

pub fn default_out_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .picture_dir()
        .or_else(|_| app.path().document_dir())
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("Magick Upscaled")
}

// ---------------------------------------------------------------------------------------------
// Info & System Telemetry Commands
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub available: bool,
    pub engine_name: String,
    pub models: Vec<ModelInfo>,
    pub gpus: Vec<GpuInfo>,
    pub gpu: i32,
    pub out_dir: String,
}

#[tauri::command]
pub async fn upscale_info(app: AppHandle, state: State<'_, AppState>) -> AppResult<EngineInfo> {
    let dir = engine_dir(&app);
    let chosen_gpu: Option<i32> = {
        let conn = state.db.guard();
        crate::db::get_setting_raw(&conn, "engine.gpu")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str::<i32>(&v).ok())
    };
    let models = {
        let conn = state.db.guard();
        list_all_models(&app, dir.as_deref(), &conn)?
    };
    let out_dir = default_out_dir(&app).to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let gpus = gpus_with_stats(&app);
        let gpu = pick_gpu(&app, chosen_gpu);
        Ok(EngineInfo {
            available: dir.is_some(),
            engine_name: "Upscayl NCNN Vulkan + Linear-Light Studio".into(),
            models,
            gpus,
            gpu,
            out_dir,
        })
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn system_gpu_stats(app: AppHandle) -> AppResult<Vec<GpuInfo>> {
    tauri::async_runtime::spawn_blocking(move || Ok(gpus_with_stats(&app)))
        .await
        .map_err(|e| AppError::Msg(e.to_string()))?
}

// ---------------------------------------------------------------------------------------------
// Pick Files / Folders / Clipboard
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    pub path: String,
    pub name: String,
    pub token: String,
    pub width: u32,
    pub height: u32,
    pub size: u64,
    pub has_alpha: bool,
    pub frame_count: u32,
    pub base_dir: Option<String>,
}

#[tauri::command]
pub async fn upscale_open(paths: Vec<String>) -> AppResult<Vec<Picked>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut items: Vec<(PathBuf, Option<String>)> = Vec::new();
        for p_str in paths {
            let p = PathBuf::from(&p_str);
            if p.is_dir() {
                let root = p.to_string_lossy().to_string();
                for entry in walkdir::WalkDir::new(&p).sort_by_file_name().into_iter().filter_map(Result::ok) {
                    let ext = ext_of(entry.path());
                    if entry.file_type().is_file()
                        && matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "jfif" | "webp" | "bmp" | "gif" | "tif" | "tiff")
                    {
                        items.push((entry.path().to_path_buf(), Some(root.clone())));
                    }
                }
            } else if p.is_file() {
                items.push((p, None));
            }
        }
        let mut out = Vec::new();
        for (p, base_dir) in items {
            let Ok((w, h, _)) = probe_dimensions(&p) else { continue };
            let ext = ext_of(&p);
            let alpha_hint = matches!(ext.as_str(), "png" | "webp" | "tiff" | "tif" | "gif");
            let frame_count = crate::gif_upscale::probe_gif_frames(&p);
            out.push(Picked {
                name: p.file_name().and_then(|n| n.to_str()).unwrap_or("picture").to_string(),
                token: register_path(&p),
                size: std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                path: p.to_string_lossy().to_string(),
                width: w,
                height: h,
                has_alpha: alpha_hint,
                frame_count,
                base_dir,
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn clipboard_paste_image(app: AppHandle) -> AppResult<Picked> {
    let wd = app.state::<AppState>().paths.work_dir.join("clipboard");
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&wd)?;
        let mut cb = arboard::Clipboard::new().map_err(|e| AppError::Msg(format!("Clipboard unavailable: {e}")))?;
        let img = cb.get_image().map_err(|_| AppError::Msg("No image found on the clipboard.".into()))?;
        let rgba = RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned())
            .ok_or_else(|| AppError::Msg("Invalid clipboard image buffer.".into()))?;
        let name = format!("clipboard-{}-{}.png", chrono::Local::now().format("%H%M%S"), &new_id()[..4]);
        let path = wd.join(&name);
        save_fast_png(&rgba, &path)?;
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Ok(Picked {
            path: path.to_string_lossy().to_string(),
            name,
            token: register_path(&path),
            width: rgba.width(),
            height: rgba.height(),
            size,
            has_alpha: has_alpha(&rgba),
            frame_count: 1,
            base_dir: None,
        })
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn clipboard_copy_image(path: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let img = open_upright(Path::new(&path))?.to_rgba8();
        let mut cb = arboard::Clipboard::new().map_err(|e| AppError::Msg(format!("Clipboard unavailable: {e}")))?;
        cb.set_image(arboard::ImageData {
            width: img.width() as usize,
            height: img.height() as usize,
            bytes: std::borrow::Cow::Owned(img.into_raw()),
        })
        .map_err(|e| AppError::Msg(format!("Couldn't copy image: {e}")))?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

// ---------------------------------------------------------------------------------------------
// Core AI Execution + Pre + Hybrid + Multi-Pass + Linear Finish
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
struct Progress<'a> {
    id: &'a str,
    pct: f32,
    stage: &'a str,
}

fn emit_progress(app: &AppHandle, id: &str, pct: f32, stage: &str) {
    let _ = app.emit("magick://progress", Progress { id, pct, stage });
}

struct ResolvedModel {
    id: String,
    dir: PathBuf,
    native_scale: u32,
}

/// Runs one neural pass (handling alpha separation & edge-bleeding cleanly).
#[allow(clippy::too_many_arguments)]
fn run_single_neural_pass(
    engine_dir: &Path,
    gpu: i32,
    job: &Job,
    src_rgba: &RgbaImage,
    model: &ResolvedModel,
    opts: &UpscaleOpts,
    wd: &Path,
    tag: &str,
    on_pct: &dyn Fn(f32),
) -> AppResult<RgbaImage> {
    let alpha_present = has_alpha(src_rgba);
    let mut work = src_rgba.clone();
    if alpha_present && opts.alpha_bleed {
        bleed_alpha_edges(&mut work, 5);
    }

    let in_rgb_path = wd.join(format!("{tag}-rgb-in.png"));
    DynamicImage::ImageRgba8(work.clone()).to_rgb8().save(&in_rgb_path)?;
    let out_rgb_path = wd.join(format!("{tag}-rgb-out.png"));

    run_ncnn(
        engine_dir,
        &model.dir,
        gpu,
        job,
        &in_rgb_path,
        &out_rgb_path,
        &model.id,
        model.native_scale,
        opts.tile_size,
        &opts.threads,
        opts.tta,
        &|p| on_pct(if alpha_present && opts.alpha_mode == "ai" { p * 0.7 } else { p }),
    )?;

    let mut result = image::open(&out_rgb_path)?.to_rgba8();

    if alpha_present {
        let (rw, rh) = result.dimensions();
        if opts.alpha_mode == "ai" {
            let alpha_rgb = RgbaImage::from_fn(work.width(), work.height(), |x, y| {
                let a = work.get_pixel(x, y)[3];
                image::Rgba([a, a, a, 255])
            });
            let in_a_path = wd.join(format!("{tag}-a-in.png"));
            let out_a_path = wd.join(format!("{tag}-a-out.png"));
            DynamicImage::ImageRgba8(alpha_rgb).to_rgb8().save(&in_a_path)?;
            run_ncnn(
                engine_dir,
                &model.dir,
                gpu,
                job,
                &in_a_path,
                &out_a_path,
                &model.id,
                model.native_scale,
                opts.tile_size,
                &opts.threads,
                opts.tta,
                &|p| on_pct(70.0 + p * 0.3),
            )?;
            let ai_a = image::open(&out_a_path)?.to_luma8();
            for (dst, a_px) in result.pixels_mut().zip(ai_a.pixels()) {
                dst[3] = a_px[0];
            }
        } else {
            let alpha_only = RgbaImage::from_fn(work.width(), work.height(), |x, y| {
                let a = work.get_pixel(x, y)[3];
                image::Rgba([a, a, a, a])
            });
            let resized_a = resize_linear(&alpha_only, rw, rh, &opts.resize_kernel)?;
            for (dst, a_px) in result.pixels_mut().zip(resized_a.pixels()) {
                dst[3] = a_px[3];
            }
        }
    }

    Ok(result)
}

#[allow(clippy::too_many_arguments)]
fn run_ai_stage(
    engine_dir: &Path,
    gpu: i32,
    job: &Job,
    pre_rgba: &RgbaImage,
    tw: u32,
    th: u32,
    m1: &ResolvedModel,
    m2: Option<&ResolvedModel>,
    opts: &UpscaleOpts,
    wd: &Path,
    progress: &dyn Fn(f32, &str),
) -> AppResult<RgbaImage> {
    let (pw, ph) = pre_rgba.dimensions();
    let req_ratio = (tw as f32 / pw.max(1) as f32).max(th as f32 / ph.max(1) as f32);
    let might_multipass = opts.multi_pass && req_ratio > (m1.native_scale as f32 * 1.15);

    // Ensure Pass 1 doesn't blow MAX_SIDE / MAX_PIXELS
    let mut pass1_input = pre_rgba.clone();
    let n1 = m1.native_scale;
    if check_size(pw.saturating_mul(n1), ph.saturating_mul(n1)).is_err() {
        let f = (MAX_SIDE as f64 / (pw as f64 * n1 as f64))
            .min(MAX_SIDE as f64 / (ph as f64 * n1 as f64))
            .min((MAX_PIXELS as f64 / (pw as f64 * ph as f64 * (n1 * n1) as f64)).sqrt())
            * 0.98;
        let sw = ((pw as f64 * f).floor() as u32).max(1);
        let sh = ((ph as f64 * f).floor() as u32).max(1);
        pass1_input = resize_linear(&pass1_input, sw, sh, &opts.resize_kernel)?;
    }

    let is_seq = m2.is_some() && opts.chain_mode == "sequential";
    let has_hybrid = !is_seq && m2.is_some() && opts.model_mix > 0.01 && opts.model_mix < 0.99;
    let pass1_weight = if is_seq || might_multipass || has_hybrid { 0.45 } else { 0.85 };

    let mut pass1_out = run_single_neural_pass(engine_dir, gpu, job, &pass1_input, m1, opts, wd, "p1a", &|p| {
        let label = if is_seq { "Chain Stage 1 (Restore)" } else { "Upscaling (Pass 1)" };
        progress(5.0 + p * (pass1_weight * 0.95), label)
    })?;

    if let Some(model2) = m2.filter(|_| is_seq) {
        let mid_scale = opts.chain_mid_scale.clamp(0.5, 4.0) as f64;
        let mut mid_w = ((pw as f64 * mid_scale).round() as u32).max(16);
        let mut mid_h = ((ph as f64 * mid_scale).round() as u32).max(16);
        let n2 = model2.native_scale;
        if check_size(mid_w.saturating_mul(n2), mid_h.saturating_mul(n2)).is_err() {
            let f = (MAX_SIDE as f64 / (mid_w as f64 * n2 as f64))
                .min(MAX_SIDE as f64 / (mid_h as f64 * n2 as f64))
                .min((MAX_PIXELS as f64 / (mid_w as f64 * mid_h as f64 * (n2 * n2) as f64)).sqrt())
                * 0.96;
            mid_w = ((mid_w as f64 * f).floor() as u32).max(16);
            mid_h = ((mid_h as f64 * f).floor() as u32).max(16);
        }
        let stage2_in = resize_linear(&pass1_out, mid_w, mid_h, &opts.resize_kernel)?;
        pass1_out = run_single_neural_pass(engine_dir, gpu, job, &stage2_in, model2, opts, wd, "p1seq", &|p| {
            progress(45.0 + p * 0.38, "Chain Stage 2 (Detail)")
        })?;
    } else if let Some(model2) = m2.filter(|_| has_hybrid) {
        let mut out_b = run_single_neural_pass(engine_dir, gpu, job, &pass1_input, model2, opts, wd, "p1b", &|p| {
            progress(45.0 + p * 0.35, "Hybrid Pass (Model 2)")
        })?;
        if out_b.dimensions() != pass1_out.dimensions() {
            out_b = resize_linear(&out_b, pass1_out.width(), pass1_out.height(), &opts.resize_kernel)?;
        }
        pass1_out = blend_linear(&pass1_out, &out_b, opts.model_mix);
    }

    // Evaluate multi-pass AFTER stage 1 (+ sequential/hybrid) based on remaining ratio to target
    let remain_ratio = (tw as f32 / pass1_out.width().max(1) as f32).max(th as f32 / pass1_out.height().max(1) as f32);
    if opts.multi_pass && remain_ratio > 1.15 {
        let pass2_model = m2.filter(|_| is_seq).unwrap_or(m1);
        let n2p = pass2_model.native_scale;
        let (ow, oh) = pass1_out.dimensions();
        // If another pass would exceed limits, downscale pass1_out slightly first so pass 2 succeeds cleanly
        let pass2_in = if check_size(ow.saturating_mul(n2p), oh.saturating_mul(n2p)).is_err() {
            let f = (MAX_SIDE as f64 / (ow as f64 * n2p as f64))
                .min(MAX_SIDE as f64 / (oh as f64 * n2p as f64))
                .min((MAX_PIXELS as f64 / (ow as f64 * oh as f64 * (n2p * n2p) as f64)).sqrt())
                * 0.96;
            let sw = ((ow as f64 * f).floor() as u32).max(1);
            let sh = ((oh as f64 * f).floor() as u32).max(1);
            if sw > ow / 2 && sh > oh / 2 {
                resize_linear(&pass1_out, sw, sh, &opts.resize_kernel)?
            } else {
                pass1_out.clone()
            }
        } else {
            pass1_out.clone()
        };
        if check_size(pass2_in.width().saturating_mul(n2p), pass2_in.height().saturating_mul(n2p)).is_ok() {
            pass1_out = run_single_neural_pass(engine_dir, gpu, job, &pass2_in, pass2_model, opts, wd, "p2", &|p| {
                progress(48.0 + p * 0.38, "Upscaling (Pass 2)")
            })?;
        }
    }

    Ok(pass1_out)
}

fn resize_to_target(img: &RgbaImage, tw: u32, th: u32, opts: &UpscaleOpts) -> AppResult<RgbaImage> {
    if opts.mode == "custom" && opts.fit_mode == "cover" && opts.width.is_some() && opts.height.is_some() {
        resize_cover_linear(img, tw, th, &opts.resize_kernel)
    } else {
        resize_linear(img, tw, th, &opts.resize_kernel)
    }
}

/// Applies Size + Fit + Strength + Color Preservation + Post FX onto a raw AI buffer.
pub fn finish_pipeline(raw_ai: &RgbaImage, orig: &RgbaImage, tw: u32, th: u32, opts: &UpscaleOpts) -> AppResult<RgbaImage> {
    let mut img = resize_to_target(raw_ai, tw, th, opts)?;

    let need_orig_fit = opts.strength < 0.999 || opts.color_preserve > 0.005 || opts.mask_png_b64.as_deref().is_some_and(|s| !s.is_empty());
    let orig_fit = if need_orig_fit {
        Some(resize_to_target(orig, tw, th, opts)?)
    } else {
        None
    };

    if let Some(ref orig_target) = orig_fit {
        if opts.strength < 0.999 {
            img = blend_linear(orig_target, &img, opts.strength);
        }
        if opts.color_preserve > 0.005 {
            preserve_color(&mut img, orig_target, opts.color_preserve);
        }
    }

    apply_post_fx(&mut img, &opts.finish_opts());

    if let (Some(ref orig_target), Some(ref mask_b64)) = (&orig_fit, &opts.mask_png_b64) {
        if !mask_b64.trim().is_empty() {
            img = apply_brush_mask(orig_target, &img, mask_b64)?;
        }
    }
    Ok(img)
}

// ---------------------------------------------------------------------------------------------
// Commands: Upscale, Refinish (Live), Resave, Diff, Cancel, Discard
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    pub output: String,
    pub token: String,
    pub orig_token: Option<String>,
    pub width: u32,
    pub height: u32,
    pub out_size: u64,
    pub ms: u64,
    pub mp_per_sec: f64,
    pub histogram: HistogramData,
    pub metrics: QualityMetrics,
}

#[tauri::command]
pub async fn upscale_run(app: AppHandle, state: State<'_, AppState>, id: String, path: String, mut opts: UpscaleOpts) -> AppResult<Done> {
    let job = Job::begin(id.clone())?;
    let dir = engine_dir(&app).ok_or_else(|| AppError::Msg("The AI engine is missing from this installation.".into()))?;

    if opts.auto_match {
        let p_clone = path.clone();
        let crop_c = opts.crop.clone();
        let (rot, fh, fv) = (opts.rotate_deg, opts.flip_h, opts.flip_v);
        if let Ok(analysis) = tauri::async_runtime::spawn_blocking(move || -> AppResult<crate::analyze::ImageAnalysis> {
            let p = Path::new(&p_clone);
            let is_jpg = matches!(ext_of(p).as_str(), "jpg" | "jpeg" | "jfif");
            let mut rgba = open_upright(p)?.to_rgba8();
            rgba = apply_crop_and_transform(rgba, crop_c.as_ref(), rot, fh, fv);
            Ok(crate::analyze::analyze_rgba(&rgba, is_jpg))
        })
        .await
        .map_err(|e| AppError::Msg(e.to_string()))?
        {
            opts.model = analysis.recommended_model;
            opts.second_model = analysis.recommended_second_model;
            opts.model_mix = analysis.recommended_model_mix;
            opts.chain_mode = analysis.recommended_chain_mode;
            opts.chain_mid_scale = analysis.recommended_chain_mid_scale;
            opts.pre_denoise = analysis.recommended_pre_denoise;
            opts.color_preserve = analysis.recommended_color_preserve;
            opts.sharpen_amount = analysis.recommended_sharpen;
            opts.clarity = analysis.recommended_clarity;
            opts.grain = analysis.recommended_grain;
            opts.resize_kernel = analysis.recommended_kernel;
        }
    }

    let (m1, m2, chosen_gpu) = {
        let conn = state.db.guard();
        let (d1, s1) = resolve_model(&app, &dir, &conn, &opts.model)?;
        let m1 = ResolvedModel {
            id: opts.model.clone(),
            dir: d1,
            native_scale: s1,
        };
        let m2 = match opts.second_model.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != opts.model) {
            Some(id2) => {
                let (d2, s2) = resolve_model(&app, &dir, &conn, id2)?;
                Some(ResolvedModel {
                    id: id2.to_string(),
                    dir: d2,
                    native_scale: s2,
                })
            }
            None => None,
        };
        let cg = crate::db::get_setting_raw(&conn, "engine.gpu")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str::<i32>(&v).ok());
        (m1, m2, cg)
    };

    let work_base = state.paths.work_dir.clone();
    let app_handle = app.clone();

    let (done, cache_entry, hist_row) = tauri::async_runtime::spawn_blocking(move || {
        let _gpu = gpu_lock().guard();
        job.check_cancelled()?;
        let t0 = Instant::now();
        let src = PathBuf::from(&path);
        let job_wd = work_base.join(format!("job-{}", new_id()));
        std::fs::create_dir_all(&job_wd)?;

        let res: AppResult<(Done, Option<CachedResult>, HistoryRow)> = (|| {
            emit_progress(&app_handle, &job.id, 0.0, "Preparing");
            let ext = match opts.format.as_str() {
                "jpg" | "jpeg" => "jpg",
                "webp" => "webp",
                "avif" => "avif",
                "tiff" => "tiff",
                "bmp" => "bmp",
                "gif" => "gif",
                "ico" => "ico",
                _ => "png",
            };
            let gpu = pick_gpu(&app_handle, chosen_gpu);
            let is_anim_gif = ext_of(&src) == "gif"
                && opts.preserve_animation
                && ext == "gif"
                && crate::gif_upscale::probe_gif_frames(&src) > 1;

            let stem_raw = opts
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| src.file_stem().and_then(|s| s.to_str()).unwrap_or("picture").to_string());
            let stem = sanitize_filename_part(&stem_raw);
            let model_tag = match &m2 {
                Some(sec) => format!("{}+{}", m1.id, sec.id),
                None => m1.id.clone(),
            };

            if is_anim_gif {
                let frames = crate::gif_upscale::decode_gif_frames(&src)?;
                let total = frames.len();
                let first_t = apply_crop_and_transform(frames[0].0.clone(), opts.crop.as_ref(), opts.rotate_deg, opts.flip_h, opts.flip_v);
                let (orig_w, orig_h) = first_t.dimensions();
                let (tw, th) = target_size(orig_w, orig_h, &opts);
                check_size(tw, th)?;

                let mut out_frames = Vec::with_capacity(total);
                let mut last_img = first_t.clone();
                for (fi, (f_rgba, delay)) in frames.into_iter().enumerate() {
                    job.check_cancelled()?;
                    let frame_orig = apply_crop_and_transform(f_rgba, opts.crop.as_ref(), opts.rotate_deg, opts.flip_h, opts.flip_v);
                    let mut pre_rgba = if (opts.pre_scale - 1.0).abs() > 0.02 && opts.pre_scale >= 0.25 && opts.pre_scale < 1.0 {
                        let sw = ((orig_w as f32 * opts.pre_scale).round() as u32).max(16);
                        let sh = ((orig_h as f32 * opts.pre_scale).round() as u32).max(16);
                        resize_linear(&frame_orig, sw, sh, &opts.resize_kernel)?
                    } else {
                        frame_orig.clone()
                    };
                    if opts.pre_denoise > 0.005 {
                        pre_rgba = bilateral_denoise(&pre_rgba, opts.pre_denoise);
                    }
                    let frame_wd = job_wd.join(format!("f-{fi}"));
                    std::fs::create_dir_all(&frame_wd)?;
                    let label_msg = format!("Upscaling frame {}/{}", fi + 1, total);
                    let raw_ai = run_ai_stage(
                        &dir,
                        gpu,
                        &job,
                        &pre_rgba,
                        tw,
                        th,
                        &m1,
                        m2.as_ref(),
                        &opts,
                        &frame_wd,
                        &|p, _| {
                            let overall = ((fi as f32 + p / 100.0) / total as f32) * 90.0;
                            emit_progress(&app_handle, &job.id, overall, &label_msg);
                        },
                    )?;
                    let finished = finish_pipeline(&raw_ai, &frame_orig, tw, th, &opts)?;
                    let _ = std::fs::remove_dir_all(&frame_wd);
                    last_img = finished.clone();
                    out_frames.push((finished, delay));
                }

                let scale_label = if opts.mode != "custom" {
                    format!("{}x", opts.mode)
                } else {
                    format!("{tw}x{th}")
                };
                let filename = format_filename(&opts.name_template, &stem, &model_tag, &scale_label, tw, th, "gif");
                let out_dir = resolve_out_dir(&app_handle, &src, &opts);
                let out_path = reserve_output_path(&out_dir, &filename, &opts.overwrite_policy, &src)?;
                emit_progress(&app_handle, &job.id, 94.0, "Encoding Animated GIF");
                let temp_out = job_wd.join("anim.gif");
                crate::gif_upscale::encode_gif_frames(out_frames, &temp_out, 10)?;
                let out_key = norm_path_key(&out_path);
                outputs().guard().insert(out_key.clone());
                if std::fs::rename(&temp_out, &out_path).is_err() {
                    if let Err(e) = std::fs::copy(&temp_out, &out_path) {
                        outputs().guard().remove(&out_key);
                        return Err(e.into());
                    }
                    let _ = std::fs::remove_file(&temp_out);
                }
                let out_size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
                let ms = t0.elapsed().as_millis().max(1) as u64;
                let mp_per_sec = ((tw as f64 * th as f64 * total as f64) / 1_000_000.0) / (ms as f64 / 1000.0);
                let histogram = compute_histogram(&last_img);
                let orig_ref = resize_to_target(&first_t, tw, th, &opts)?;
                let metrics = compute_quality_metrics(&orig_ref, &last_img);
                let orig_first_path = job_wd.join("gif-orig.png");
                save_fast_png(&first_t, &orig_first_path)?;
                emit_progress(&app_handle, &job.id, 100.0, "Done");

                let done = Done {
                    output: out_path.to_string_lossy().to_string(),
                    token: register_path(&out_path),
                    orig_token: Some(register_path(&orig_first_path)),
                    width: tw,
                    height: th,
                    out_size,
                    ms,
                    mp_per_sec,
                    histogram,
                    metrics,
                };
                let hist = HistoryRow {
                    id: new_id(),
                    src_path: src.to_string_lossy().to_string(),
                    out_path: out_path.to_string_lossy().to_string(),
                    src_name: src.file_name().and_then(|n| n.to_str()).unwrap_or("animation.gif").to_string(),
                    src_w: orig_w,
                    src_h: orig_h,
                    out_w: tw,
                    out_h: th,
                    out_size,
                    model: m1.id.clone(),
                    second_model: m2.as_ref().map(|x| x.id.clone()),
                    scale_label,
                    format: "gif".into(),
                    ms,
                    mp_per_sec,
                    opts_json: serde_json::to_string(&opts).unwrap_or_default(),
                    created_at: now_ms(),
                };
                return Ok((done, None, hist));
            }

            let mut orig_rgba = open_upright(&src)?.to_rgba8();
            orig_rgba = apply_crop_and_transform(orig_rgba, opts.crop.as_ref(), opts.rotate_deg, opts.flip_h, opts.flip_v);
            let (orig_w, orig_h) = orig_rgba.dimensions();
            let (tw, th) = target_size(orig_w, orig_h, &opts);
            check_size(tw, th)?;

            // Pre-scale + Pre-denoise
            let mut pre_rgba = if (opts.pre_scale - 1.0).abs() > 0.02 && opts.pre_scale >= 0.25 && opts.pre_scale < 1.0 {
                let sw = ((orig_w as f32 * opts.pre_scale).round() as u32).max(16);
                let sh = ((orig_h as f32 * opts.pre_scale).round() as u32).max(16);
                resize_linear(&orig_rgba, sw, sh, &opts.resize_kernel)?
            } else {
                orig_rgba.clone()
            };
            if opts.pre_denoise > 0.005 {
                pre_rgba = bilateral_denoise(&pre_rgba, opts.pre_denoise);
            }

            job.check_cancelled()?;
            let raw_ai = run_ai_stage(
                &dir,
                gpu,
                &job,
                &pre_rgba,
                tw,
                th,
                &m1,
                m2.as_ref(),
                &opts,
                &job_wd,
                &|p, stage| emit_progress(&app_handle, &job.id, p, stage),
            )?;

            job.check_cancelled()?;
            emit_progress(&app_handle, &job.id, 88.0, "Finishing (Linear Light)");
            let final_img = finish_pipeline(&raw_ai, &orig_rgba, tw, th, &opts)?;

            let scale_label = if opts.mode != "custom" {
                format!("{}x", opts.mode)
            } else {
                format!("{tw}x{th}")
            };
            let filename = format_filename(&opts.name_template, &stem, &model_tag, &scale_label, tw, th, ext);
            let out_dir = resolve_out_dir(&app_handle, &src, &opts);
            let out_path = reserve_output_path(&out_dir, &filename, &opts.overwrite_policy, &src)?;

            emit_progress(&app_handle, &job.id, 94.0, "Encoding & Saving");
            let temp_out = job_wd.join(format!("final.{ext}"));
            if ext == "gif" {
                crate::gif_upscale::encode_gif_frames(
                    vec![(final_img.clone(), image::Delay::from_numer_denom_ms(100, 1))],
                    &temp_out,
                    10,
                )?;
            } else {
                save_encoded(
                    &final_img,
                    &temp_out,
                    ext,
                    opts.quality,
                    opts.webp_lossless,
                    &opts.png_compression,
                    opts.png_16bit,
                    opts.max_file_size_kb,
                    if opts.preserve_metadata { Some(src.as_path()) } else { None },
                )?;
            }

            job.check_cancelled()?;
            let out_key = norm_path_key(&out_path);
            outputs().guard().insert(out_key.clone());
            if std::fs::rename(&temp_out, &out_path).is_err() {
                if let Err(e) = std::fs::copy(&temp_out, &out_path) {
                    outputs().guard().remove(&out_key);
                    return Err(e.into());
                }
                let _ = std::fs::remove_file(&temp_out);
            }
            if let Err(e) = job.check_cancelled() {
                outputs().guard().remove(&out_key);
                let _ = std::fs::remove_file(&out_path);
                return Err(e);
            }

            // Cache raw AI + original for instant live finishing adjustments!
            let raw_ai_path = job_wd.join("cached-ai.png");
            let orig_cache_path = job_wd.join("cached-orig.png");
            save_fast_png(&raw_ai, &raw_ai_path)?;
            save_fast_png(&orig_rgba, &orig_cache_path)?;

            let out_size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            let ms = t0.elapsed().as_millis().max(1) as u64;
            let mp_per_sec = ((tw as f64 * th as f64) / 1_000_000.0) / (ms as f64 / 1000.0);
            let histogram = compute_histogram(&final_img);
            let orig_ref = resize_to_target(&orig_rgba, tw, th, &opts)?;
            let metrics = compute_quality_metrics(&orig_ref, &final_img);

            // Register a quick-view PNG if output format is AVIF/TIFF/ICO/BMP
            let view_path = if matches!(ext, "tiff" | "bmp" | "ico") {
                let vp = job_wd.join("view-proxy.png");
                save_fast_png(&final_img, &vp)?;
                vp
            } else {
                out_path.clone()
            };

            emit_progress(&app_handle, &job.id, 100.0, "Done");

            let done = Done {
                output: out_path.to_string_lossy().to_string(),
                token: register_path(&view_path),
                orig_token: Some(register_path(&orig_cache_path)),
                width: tw,
                height: th,
                out_size,
                ms,
                mp_per_sec,
                histogram,
                metrics,
            };

            let cache = CachedResult {
                key: job.id.clone(),
                src_path: src.clone(),
                raw_ai_path,
                orig_path: orig_cache_path,
                out_path: out_path.clone(),
                src_w: orig_w,
                src_h: orig_h,
                opts: opts.clone(),
                work_dir: job_wd.clone(),
            };

            let hist = HistoryRow {
                id: new_id(),
                src_path: src.to_string_lossy().to_string(),
                out_path: out_path.to_string_lossy().to_string(),
                src_name: src.file_name().and_then(|n| n.to_str()).unwrap_or("picture").to_string(),
                src_w: orig_w,
                src_h: orig_h,
                out_w: tw,
                out_h: th,
                out_size,
                model: m1.id.clone(),
                second_model: m2.as_ref().map(|x| x.id.clone()),
                scale_label,
                format: ext.to_string(),
                ms,
                mp_per_sec,
                opts_json: serde_json::to_string(&opts).unwrap_or_default(),
                created_at: now_ms(),
            };

            Ok((done, Some(cache), hist))
        })();

        if res.is_err() {
            let _ = std::fs::remove_dir_all(&job_wd);
        }
        res
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))??;

    if let Some(c) = cache_entry {
        store_cache(c);
    }
    let _ = insert_history(&state.db.guard(), &hist_row);
    Ok(done)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefinishResult {
    pub token: String,
    pub width: u32,
    pub height: u32,
    pub ms: u64,
    pub histogram: HistogramData,
    pub metrics: QualityMetrics,
}

#[tauri::command]
pub async fn upscale_refinish(key: String, opts: UpscaleOpts) -> AppResult<RefinishResult> {
    let (raw_path, orig_path, src_w, src_h, wd) = {
        let g = cache_map().guard();
        let entry = g.1.get(&key).ok_or_else(|| AppError::Msg("Run an upscale first to enable live finishing.".into()))?;
        (
            entry.raw_ai_path.clone(),
            entry.orig_path.clone(),
            entry.src_w,
            entry.src_h,
            entry.work_dir.clone(),
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let (tw, th) = target_size(src_w, src_h, &opts);
        check_size(tw, th)?;
        let raw_ai = image::open(&raw_path)?.to_rgba8();
        let orig = image::open(&orig_path)?.to_rgba8();
        let finished = finish_pipeline(&raw_ai, &orig, tw, th, &opts)?;
        let histogram = compute_histogram(&finished);
        let orig_ref = resize_to_target(&orig, tw, th, &opts)?;
        let metrics = compute_quality_metrics(&orig_ref, &finished);
        let preview_path = wd.join(format!("refinish-{}.png", new_id()));
        save_fast_png(&finished, &preview_path)?;
        Ok(RefinishResult {
            token: register_path(&preview_path),
            width: tw,
            height: th,
            ms: t0.elapsed().as_millis() as u64,
            histogram,
            metrics,
        })
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn upscale_resave(state: State<'_, AppState>, key: String, opts: UpscaleOpts) -> AppResult<Done> {
    let (raw_path, orig_path, src_path, out_path, src_w, src_h, wd) = {
        let g = cache_map().guard();
        let entry = g.1.get(&key).ok_or_else(|| AppError::Msg("No cached AI result for this picture.".into()))?;
        (
            entry.raw_ai_path.clone(),
            entry.orig_path.clone(),
            entry.src_path.clone(),
            entry.out_path.clone(),
            entry.src_w,
            entry.src_h,
            entry.work_dir.clone(),
        )
    };
    let old_out_str = out_path.to_string_lossy().to_string();
    let opts_for_block = opts.clone();
    let res_ext = match opts_for_block.format.as_str() {
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        "avif" => "avif",
        "tiff" => "tiff",
        "bmp" => "bmp",
        "gif" => "gif",
        "ico" => "ico",
        _ => "png",
    }
    .to_string();
    let done = tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let (tw, th) = target_size(src_w, src_h, &opts_for_block);
        check_size(tw, th)?;
        let raw_ai = image::open(&raw_path)?.to_rgba8();
        let orig = image::open(&orig_path)?.to_rgba8();
        let finished = finish_pipeline(&raw_ai, &orig, tw, th, &opts_for_block)?;
        let histogram = compute_histogram(&finished);
        let orig_ref = resize_to_target(&orig, tw, th, &opts_for_block)?;
        let metrics = compute_quality_metrics(&orig_ref, &finished);
        let ext = match opts_for_block.format.as_str() {
            "jpg" | "jpeg" => "jpg",
            "webp" => "webp",
            "avif" => "avif",
            "tiff" => "tiff",
            "bmp" => "bmp",
            "gif" => "gif",
            "ico" => "ico",
            _ => "png",
        };
        let target = out_path.with_extension(ext);
        let target = if same_path(&target, &src_path) {
            reserve_output_path(
                target.parent().unwrap_or(&wd),
                target.file_name().and_then(|s| s.to_str()).unwrap_or("picture.png"),
                "rename",
                &src_path,
            )?
        } else {
            target
        };
        let tmp_out = wd.join(format!("resave-tmp-{}.{ext}", new_id()));
        if ext == "gif" {
            crate::gif_upscale::encode_gif_frames(
                vec![(finished.clone(), image::Delay::from_numer_denom_ms(100, 1))],
                &tmp_out,
                10,
            )?;
        } else {
            save_encoded(
                &finished,
                &tmp_out,
                ext,
                opts_for_block.quality,
                opts_for_block.webp_lossless,
                &opts_for_block.png_compression,
                opts_for_block.png_16bit,
                opts_for_block.max_file_size_kb,
                if opts_for_block.preserve_metadata { Some(src_path.as_path()) } else { None },
            )?;
        }
        let target_key = norm_path_key(&target);
        outputs().guard().insert(target_key.clone());
        if std::fs::rename(&tmp_out, &target).is_err() {
            if let Err(e) = std::fs::copy(&tmp_out, &target) {
                outputs().guard().remove(&target_key);
                return Err(e.into());
            }
            let _ = std::fs::remove_file(&tmp_out);
        }
        let out_size = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
        let ms = t0.elapsed().as_millis().max(1) as u64;
        let mp_per_sec = ((tw as f64 * th as f64) / 1_000_000.0) / (ms as f64 / 1000.0);
        let view_path = if matches!(ext, "tiff" | "bmp" | "ico") {
            let vp = wd.join(format!("resave-view-{}.png", new_id()));
            save_fast_png(&finished, &vp)?;
            vp
        } else {
            target.clone()
        };
        Ok::<Done, AppError>(Done {
            output: target.to_string_lossy().to_string(),
            token: register_path(&view_path),
            orig_token: Some(register_path(&orig_path)),
            width: tw,
            height: th,
            out_size,
            ms,
            mp_per_sec,
            histogram,
            metrics,
        })
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))??;

    // Update cache entry & history row
    if let Some(entry) = cache_map().guard().1.get_mut(&key) {
        entry.out_path = PathBuf::from(&done.output);
        entry.opts = opts.clone();
    }
    let opts_json = serde_json::to_string(&opts).unwrap_or_default();
    let _ = crate::db::update_history_by_out_path(
        &state.db.guard(),
        &old_out_str,
        &done.output,
        done.width,
        done.height,
        done.out_size,
        &res_ext,
        &opts_json,
    );
    Ok(done)
}

#[tauri::command]
pub async fn upscale_diff(key: String, before_path: String, after_path: String) -> AppResult<RefinishResult> {
    let (wd_opt, orig_opt) = {
        let g = cache_map().guard();
        let entry = g.1.get(&key);
        (entry.map(|e| e.work_dir.clone()), entry.map(|e| e.orig_path.clone()).filter(|p| p.is_file()))
    };
    tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let before_src = orig_opt.unwrap_or_else(|| PathBuf::from(&before_path));
        let before = open_upright(&before_src)?.to_rgba8();
        let after = open_upright(Path::new(&after_path))?.to_rgba8();
        let heatmap = diff_heatmap(&before, &after);
        let histogram = compute_histogram(&heatmap);
        let dir = wd_opt.unwrap_or_else(|| std::env::temp_dir().join("magick-upscaler-work"));
        std::fs::create_dir_all(&dir)?;
        let out = dir.join(format!("diff-{}.png", new_id()));
        save_fast_png(&heatmap, &out)?;
        Ok(RefinishResult {
            token: register_path(&out),
            width: heatmap.width(),
            height: heatmap.height(),
            ms: t0.elapsed().as_millis() as u64,
            histogram,
            metrics: QualityMetrics::default(),
        })
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn upscale_export_compare(
    app: AppHandle,
    key: Option<String>,
    before_path: String,
    after_path: String,
    style: String,
    copy_to_clipboard: bool,
    out_path: Option<String>,
) -> AppResult<String> {
    let orig_opt = key
        .as_deref()
        .and_then(|k| cache_map().guard().1.get(k).map(|e| e.orig_path.clone()))
        .filter(|p| p.is_file());
    let _wd = app.state::<AppState>().paths.work_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let before_src = orig_opt.unwrap_or_else(|| PathBuf::from(&before_path));
        let before = open_upright(&before_src)?.to_rgba8();
        let after = open_upright(Path::new(&after_path))?.to_rgba8();
        let sheet = render_comparison_sheet(&before, &after, &style)?;
        if copy_to_clipboard {
            let mut cb = arboard::Clipboard::new().map_err(|e| AppError::Msg(format!("Clipboard unavailable: {e}")))?;
            cb.set_image(arboard::ImageData {
                width: sheet.width() as usize,
                height: sheet.height() as usize,
                bytes: std::borrow::Cow::Owned(sheet.clone().into_raw()),
            })
            .map_err(|e| AppError::Msg(format!("Couldn't copy comparison sheet: {e}")))?;
        }
        if let Some(p) = out_path.filter(|s| !s.trim().is_empty()) {
            let target = PathBuf::from(p);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            save_fast_png(&sheet, &target)?;
            Ok(target.to_string_lossy().to_string())
        } else {
            Ok("clipboard".to_string())
        }
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn upscale_cancel(id: String) -> AppResult<()> {
    cancel_job(&id)
}

#[tauri::command]
pub async fn upscale_discard(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let p = PathBuf::from(&path);
    let pk = norm_path_key(&p);
    let in_session = outputs().guard().contains(&pk);
    let in_history = has_history_output(&state.db.guard(), &path).unwrap_or(false);
    if !in_session && !in_history {
        return fail("Only files created by Magick Upscaler can be reversed this way.");
    }
    if p.exists() {
        send_to_recycle_bin(&p)?;
    }
    outputs().guard().remove(&pk);
    let _ = delete_history_by_out_path(&state.db.guard(), &path);
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Interactive ROI Quick Preview & Synced Model Arena
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewItem {
    pub model: String,
    pub token: String,
    pub diff_token: String,
    pub ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub before: String,
    pub items: Vec<PreviewItem>,
    pub size: u32,
    pub crop_x: u32,
    pub crop_y: u32,
    pub crop_side: u32,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn upscale_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    path: String,
    cx: f32,
    cy: f32,
    size: u32,
    models: Vec<String>,
    opts: UpscaleOpts,
) -> AppResult<Preview> {
    let job = Job::begin(id)?;
    let dir = engine_dir(&app).ok_or_else(|| AppError::Msg("The AI engine is missing.".into()))?;
    let mut resolved = Vec::new();
    let (chosen_gpu, m2_single) = {
        let conn = state.db.guard();
        for m in &models {
            let (mdir, scale) = resolve_model(&app, &dir, &conn, m)?;
            resolved.push(ResolvedModel {
                id: m.clone(),
                dir: mdir,
                native_scale: scale,
            });
        }
        let m2_single = if models.len() == 1 {
            match opts.second_model.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != models[0]) {
                Some(id2) => {
                    let (d2, s2) = resolve_model(&app, &dir, &conn, id2)?;
                    Some(ResolvedModel {
                        id: id2.to_string(),
                        dir: d2,
                        native_scale: s2,
                    })
                }
                None => None,
            }
        } else {
            None
        };
        let cg = crate::db::get_setting_raw(&conn, "engine.gpu")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str::<i32>(&v).ok());
        (cg, m2_single)
    };
    let work_base = state.paths.work_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _gpu = gpu_lock().guard();
        job.check_cancelled()?;
        let gpu = pick_gpu(&app, chosen_gpu);
        let wd = work_base.join(format!("preview-{}", new_id()));
        let res = (|| {
            std::fs::create_dir_all(&wd)?;
            let mut img = open_upright(Path::new(&path))?.to_rgba8();
            img = apply_crop_and_transform(img, opts.crop.as_ref(), opts.rotate_deg, opts.flip_h, opts.flip_v);
            let (w, h) = img.dimensions();
            let side = size.clamp(64, 512).min(w).min(h).max(1);
            let x = ((cx.clamp(0.0, 1.0) * w as f32) as i64 - side as i64 / 2).clamp(0, (w - side) as i64) as u32;
            let y = ((cy.clamp(0.0, 1.0) * h as f32) as i64 - side as i64 / 2).clamp(0, (h - side) as i64) as u32;
            let mut crop = image::imageops::crop_imm(&img, x, y, side, side).to_image();
            if opts.pre_denoise > 0.005 {
                crop = bilateral_denoise(&crop, opts.pre_denoise);
            }
            let target_side = side * 4;
            let before_img = resize_linear(&crop, target_side, target_side, &opts.resize_kernel)?;
            let before_path = wd.join("before.png");
            save_fast_png(&before_img, &before_path)?;

            let n = resolved.len().max(1) as f32;
            let mut items = Vec::new();
            for (i, m) in resolved.iter().enumerate() {
                let t0 = Instant::now();
                let raw_out = if let Some(ref m2) = m2_single {
                    if opts.chain_mode == "sequential" {
                        let p1 = run_single_neural_pass(&dir, gpu, &job, &crop, m, &opts, &wd, &format!("pv-{i}-s1"), &|p| {
                            emit_progress(&app, &job.id, p * 0.45, "Chain Stage 1 Preview")
                        })?;
                        let mid = opts.chain_mid_scale.clamp(0.5, 4.0) as f64;
                        let mw = ((side as f64 * mid).round() as u32).max(16);
                        let st2 = resize_linear(&p1, mw, mw, &opts.resize_kernel)?;
                        run_single_neural_pass(&dir, gpu, &job, &st2, m2, &opts, &wd, &format!("pv-{i}-s2"), &|p| {
                            emit_progress(&app, &job.id, 45.0 + p * 0.50, "Chain Stage 2 Preview")
                        })?
                    } else if opts.model_mix > 0.01 && opts.model_mix < 0.99 {
                        let p1 = run_single_neural_pass(&dir, gpu, &job, &crop, m, &opts, &wd, &format!("pv-{i}-a"), &|p| {
                            emit_progress(&app, &job.id, p * 0.45, "Hybrid Preview 1")
                        })?;
                        let mut p2 = run_single_neural_pass(&dir, gpu, &job, &crop, m2, &opts, &wd, &format!("pv-{i}-b"), &|p| {
                            emit_progress(&app, &job.id, 45.0 + p * 0.50, "Hybrid Preview 2")
                        })?;
                        if p2.dimensions() != p1.dimensions() {
                            p2 = resize_linear(&p2, p1.width(), p1.height(), &opts.resize_kernel)?;
                        }
                        blend_linear(&p1, &p2, opts.model_mix)
                    } else {
                        run_single_neural_pass(&dir, gpu, &job, &crop, m, &opts, &wd, &format!("pv-{i}"), &|p| {
                            emit_progress(&app, &job.id, (i as f32 + p / 100.0) / n * 100.0, "Previewing")
                        })?
                    }
                } else {
                    run_single_neural_pass(&dir, gpu, &job, &crop, m, &opts, &wd, &format!("pv-{i}"), &|p| {
                        emit_progress(&app, &job.id, (i as f32 + p / 100.0) / n * 100.0, "Previewing")
                    })?
                };
                let mut finished = resize_linear(&raw_out, target_side, target_side, &opts.resize_kernel)?;
                if opts.strength < 0.999 {
                    finished = blend_linear(&before_img, &finished, opts.strength);
                }
                if opts.color_preserve > 0.005 {
                    preserve_color(&mut finished, &before_img, opts.color_preserve);
                }
                apply_post_fx(&mut finished, &opts.finish_opts());

                let out_path = wd.join(format!("pv-out-{i}.png"));
                save_fast_png(&finished, &out_path)?;
                let diff = diff_heatmap(&before_img, &finished);
                let diff_path = wd.join(format!("pv-diff-{i}.png"));
                save_fast_png(&diff, &diff_path)?;

                items.push(PreviewItem {
                    model: m.id.clone(),
                    token: register_path(&out_path),
                    diff_token: register_path(&diff_path),
                    ms: t0.elapsed().as_millis() as u64,
                });
            }
            job.check_cancelled()?;
            emit_progress(&app, &job.id, 100.0, "Done");
            Ok(Preview {
                before: register_path(&before_path),
                items,
                size: target_side,
                crop_x: x,
                crop_y: y,
                crop_side: side,
            })
        })();
        if res.is_err() {
            let _ = std::fs::remove_dir_all(&wd);
        }
        res
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

// ---------------------------------------------------------------------------------------------
// GPU Benchmark
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkItem {
    pub id: String,
    pub ms: u64,
    pub mp_per_sec: f64,
}

#[tauri::command]
pub async fn models_benchmark(app: AppHandle, state: State<'_, AppState>, model_ids: Vec<String>) -> AppResult<Vec<BenchmarkItem>> {
    let job = Job::begin(format!("bench-{}", new_id()))?;
    let dir = engine_dir(&app).ok_or_else(|| AppError::Msg("The AI engine is missing.".into()))?;
    let mut resolved = Vec::new();
    let chosen_gpu = {
        let conn = state.db.guard();
        for id in &model_ids {
            let (mdir, scale) = resolve_model(&app, &dir, &conn, id)?;
            resolved.push(ResolvedModel {
                id: id.clone(),
                dir: mdir,
                native_scale: scale,
            });
        }
        crate::db::get_setting_raw(&conn, "engine.gpu")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str::<i32>(&v).ok())
    };
    let work_base = state.paths.work_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _gpu = gpu_lock().guard();
        let gpu = pick_gpu(&app, chosen_gpu);
        let wd = work_base.join(format!("bench-{}", new_id()));
        std::fs::create_dir_all(&wd)?;
        let src = RgbaImage::from_fn(256, 256, |x, y| {
            image::Rgba([
                ((x * 5 + y * 2) % 255) as u8,
                ((y * 7 + x) % 255) as u8,
                (((x ^ y) * 3) % 255) as u8,
                255,
            ])
        });
        let opts = UpscaleOpts::default();
        let mut results = Vec::new();
        for (idx, m) in resolved.iter().enumerate() {
            job.check_cancelled()?;
            let t0 = Instant::now();
            let out = run_single_neural_pass(&dir, gpu, &job, &src, m, &opts, &wd, &format!("b{idx}"), &|_| {})?;
            let ms = t0.elapsed().as_millis().max(1) as u64;
            let mp = (out.width() as f64 * out.height() as f64) / 1_000_000.0;
            results.push(BenchmarkItem {
                id: m.id.clone(),
                ms,
                mp_per_sec: mp / (ms as f64 / 1000.0),
            });
        }
        let _ = std::fs::remove_dir_all(&wd);
        Ok(results)
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

// ---------------------------------------------------------------------------------------------
// Settings, Presets, History & Wallpaper Import Commands
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn settings_all(state: State<'_, AppState>) -> AppResult<HashMap<String, serde_json::Value>> {
    let rows = crate::db::all_settings_raw(&state.db.guard())?;
    let mut map = HashMap::new();
    for (k, v) in rows {
        if let Ok(parsed) = serde_json::from_str(&v) {
            map.insert(k, parsed);
        }
    }
    Ok(map)
}

#[tauri::command]
pub async fn settings_set(state: State<'_, AppState>, key: String, value: serde_json::Value) -> AppResult<()> {
    let raw = serde_json::to_string(&value)?;
    crate::db::set_setting_raw(&state.db.guard(), &key, &raw)?;
    Ok(())
}

#[tauri::command]
pub async fn presets_list(state: State<'_, AppState>) -> AppResult<Vec<PresetRow>> {
    list_presets(&state.db.guard())
}

#[tauri::command]
pub async fn presets_save(state: State<'_, AppState>, name: String, desc: String, category: String, opts_json: String) -> AppResult<PresetRow> {
    if name.trim().is_empty() {
        return fail("Please enter a recipe name.");
    }
    save_preset(&state.db.guard(), &name, &desc, &category, &opts_json)
}

#[tauri::command]
pub async fn presets_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    delete_preset(&state.db.guard(), &id)
}

#[tauri::command]
pub async fn history_list(state: State<'_, AppState>, limit: Option<usize>) -> AppResult<Vec<HistoryRow>> {
    list_history(&state.db.guard(), limit.unwrap_or(200))
}

#[tauri::command]
pub async fn history_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    delete_history(&state.db.guard(), &id)
}

#[tauri::command]
pub async fn history_clear(state: State<'_, AppState>) -> AppResult<()> {
    clear_history(&state.db.guard())
}

#[tauri::command]
pub async fn register_preview_file(path: String) -> AppResult<String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return fail("File not found.");
    }
    if !matches!(
        ext_of(&p).as_str(),
        "png" | "jpg" | "jpeg" | "jfif" | "webp" | "bmp" | "gif" | "tif" | "tiff" | "avif" | "ico"
    ) {
        return fail("Unsupported image file.");
    }
    Ok(register_path(&p))
}

#[tauri::command]
pub async fn wallpaper_import(state: State<'_, AppState>, path: String) -> AppResult<String> {
    let src = PathBuf::from(&path);
    if !src.is_file() {
        return fail("Wallpaper file not found.");
    }
    let ext = ext_of(&src);
    let safe_ext = if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        ext
    } else {
        "png".into()
    };
    let name = format!("wall-{}.{safe_ext}", new_id());
    if !safe_name(&name) {
        return fail("Invalid wallpaper name.");
    }
    let dst = state.paths.wallpapers_dir.join(&name);
    std::fs::copy(&src, &dst)?;
    Ok(name)
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> AppResult<()> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return fail("That file no longer exists on disk.");
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", p.to_string_lossy()))
            .spawn()?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Unit Tests & Real GPU End-to-End Tests
// ---------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_sizes_and_fit_modes() {
        let mut o = UpscaleOpts::default();
        assert_eq!(target_size(1000, 500, &o), (4000, 2000));

        o.mode = "2".into();
        assert_eq!(target_size(1000, 500, &o), (2000, 1000));

        o.mode = "custom".into();
        o.width = Some(3840);
        o.height = Some(2160);
        o.fit_mode = "contain".into();
        assert_eq!(target_size(1920, 1080, &o), (3840, 2160));
        assert_eq!(target_size(1000, 1000, &o), (2160, 2160));

        o.fit_mode = "cover".into();
        assert_eq!(target_size(1000, 1000, &o), (3840, 2160));

        o.height = None;
        o.fit_mode = "contain".into();
        assert_eq!(target_size(1920, 1080, &o), (3840, 2160));

        assert!(check_size(25_000, 100).is_err());
        assert!(check_size(20_000, 20_000).is_err());
        assert!(check_size(16_000, 16_000).is_ok());
    }

    #[test]
    fn filename_templates_and_sanitization() {
        let name = format_filename("{name} [{scale}] {model}", "my:pic*?", "4xNomos8kSC", "4x", 4000, 3000, "png");
        assert_eq!(name, "my_pic__ [4x] 4xNomos8kSC.png");
    }

    #[test]
    fn cancel_before_start_prevents_work() {
        let id = format!("cancel-test-{}", new_id());
        let job = Job::begin(id.clone()).unwrap();
        assert!(Job::begin(id.clone()).is_err());
        cancel_job(&id).unwrap();
        assert_eq!(job.check_cancelled().unwrap_err().to_string(), "Cancelled.");
        drop(job);
        assert!(Job::begin(id).is_ok());
    }

    #[test]
    #[ignore]
    fn real_gpu_end_to_end_suite() {
        let ed = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine");
        assert!(ed.join(crate::engine::ENGINE_EXE).is_file(), "upscayl-bin.exe missing");
        let wd = std::env::temp_dir().join(format!("magick-gpu-test-{}", new_id()));
        std::fs::create_dir_all(&wd).unwrap();

        let src_opaque = wd.join("test-opaque.png");
        let opaque = RgbaImage::from_fn(128, 96, |x, y| {
            image::Rgba([((x * 3) % 255) as u8, ((y * 5) % 255) as u8, ((x ^ y) % 255) as u8, 255])
        });
        save_fast_png(&opaque, &src_opaque).unwrap();

        let src_alpha = wd.join("test-alpha.png");
        let alpha_img = RgbaImage::from_fn(96, 96, |x, y| {
            if (x as i32 - 48).pow(2) + (y as i32 - 48).pow(2) < 30 * 30 {
                image::Rgba([220, 110, 255, 255])
            } else {
                image::Rgba([0, 0, 0, 0])
            }
        });
        save_fast_png(&alpha_img, &src_alpha).unwrap();

        let job = Job::begin("gpu-e2e".into()).unwrap();
        let mdir = ed.join("models");

        // 1. Single-pass 4xNomos8kSC
        let m_nomos = ResolvedModel { id: "4xNomos8kSC".into(), dir: mdir.clone(), native_scale: 4 };
        let m_ultra = ResolvedModel { id: "ultrasharp-4x".into(), dir: mdir.clone(), native_scale: 4 };
        let m_2x = ResolvedModel { id: "realesr-animevideov3-x2".into(), dir: mdir.clone(), native_scale: 2 };

        let mut opts = UpscaleOpts::default();
        let out_nomos = run_ai_stage(&ed, 0, &job, &opaque, 512, 384, &m_nomos, None, &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_nomos.dimensions(), (512, 384));

        // 2. Native 2x model
        opts.model = "realesr-animevideov3-x2".into();
        opts.mode = "2".into();
        opts.multi_pass = false;
        let out_2x = run_ai_stage(&ed, 0, &job, &opaque, 256, 192, &m_2x, None, &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_2x.dimensions(), (256, 192));

        // 3. Hybrid dual-model blend (Nomos + UltraSharp)
        opts.model = "4xNomos8kSC".into();
        opts.second_model = Some("ultrasharp-4x".into());
        opts.model_mix = 0.4;
        opts.mode = "4".into();
        let out_hybrid = run_ai_stage(&ed, 0, &job, &opaque, 512, 384, &m_nomos, Some(&m_ultra), &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_hybrid.dimensions(), (512, 384));

        // 4. Multi-pass 8x AI upscale
        opts.second_model = None;
        opts.mode = "8".into();
        opts.multi_pass = true;
        let out_8x = run_ai_stage(&ed, 0, &job, &opaque, 1024, 768, &m_nomos, None, &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_8x.dimensions(), (2048, 1536));
        let final_8x = finish_pipeline(&out_8x, &opaque, 1024, 768, &opts).unwrap();
        assert_eq!(final_8x.dimensions(), (1024, 768));

        // 5. Transparent PNG alpha edge-bleed
        opts.mode = "4".into();
        opts.alpha_bleed = true;
        opts.alpha_mode = "lanczos".into();
        let out_alpha = run_ai_stage(&ed, 0, &job, &alpha_img, 384, 384, &m_nomos, None, &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_alpha.dimensions(), (384, 384));
        assert_eq!(out_alpha.get_pixel(0, 0)[3], 0, "corner must stay transparent");
        assert!(out_alpha.get_pixel(192, 192)[3] > 200, "center must stay opaque");

        // 6. Multi-format exports (PNG, 16-bit PNG, JPG, WebP, AVIF, TIFF, ICO)
        for (fmt, wl, b16) in [
            ("png", false, false),
            ("png", false, true),
            ("jpg", false, false),
            ("webp", false, false),
            ("webp", true, false),
            ("avif", false, false),
            ("tiff", false, false),
            ("ico", false, false),
        ] {
            let p = wd.join(format!("export-{wl}-{b16}.{fmt}"));
            save_encoded(&out_nomos, &p, fmt, 90, wl, "fast", b16, None, None).unwrap();
            assert!(p.is_file() && std::fs::metadata(&p).unwrap().len() > 100, "missing/empty {fmt}");
        }

        // 6b. Sequential Chain (uniscale_restore -> 4xNomos8kSC) + Quality Metrics + Comparison Sheet
        let m_uni = ResolvedModel { id: "uniscale_restore".into(), dir: mdir.clone(), native_scale: 4 };
        let mut seq_opts = UpscaleOpts {
            model: "uniscale_restore".into(),
            second_model: Some("4xNomos8kSC".into()),
            chain_mode: "sequential".into(),
            chain_mid_scale: 1.0,
            ..Default::default()
        };
        let out_seq = run_ai_stage(&ed, 0, &job, &opaque, 512, 384, &m_uni, Some(&m_nomos), &seq_opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_seq.dimensions(), (512, 384));
        let orig_ref = resize_linear(&opaque, 512, 384, "lanczos3").unwrap();
        let qm = compute_quality_metrics(&orig_ref, &out_seq);
        assert!(qm.fidelity_pct >= 60);
        let sheet = render_comparison_sheet(&opaque, &out_seq, "sbs").unwrap();
        assert_eq!(sheet.dimensions(), (512 * 2 + 40 + 12, 384 + 40));

        // 6c. Sequential Chain 2x mid-step at 8x target with multi_pass=true (already 8x after 2 stages -> 1024x768)
        seq_opts.chain_mid_scale = 2.0;
        seq_opts.mode = "8".into();
        seq_opts.multi_pass = true;
        let out_seq_8x = run_ai_stage(&ed, 0, &job, &opaque, 1024, 768, &m_uni, Some(&m_nomos), &seq_opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_seq_8x.dimensions(), (1024, 768));

        // 7. Cropped + rotated AI upscale + histogram
        let cropped = apply_crop_and_transform(
            opaque.clone(),
            Some(&CropRect { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }),
            90,
            false,
            false,
        );
        assert_eq!(cropped.dimensions(), (48, 64));
        let out_crop = run_ai_stage(&ed, 0, &job, &cropped, 192, 256, &m_nomos, None, &opts, &wd, &|_, _| {}).unwrap();
        assert_eq!(out_crop.dimensions(), (192, 256));
        let hist = compute_histogram(&out_crop);
        assert_eq!(hist.luma.iter().sum::<u32>(), 192 * 256);

        // 8. Animated GIF AI upscale
        let gif_in = wd.join("anim-in.gif");
        let gif_out = wd.join("anim-out.gif");
        let f1 = RgbaImage::from_pixel(32, 32, image::Rgba([200, 60, 120, 255]));
        let f2 = RgbaImage::from_pixel(32, 32, image::Rgba([60, 140, 240, 255]));
        crate::gif_upscale::encode_gif_frames(
            vec![
                (f1, image::Delay::from_numer_denom_ms(100, 1)),
                (f2, image::Delay::from_numer_denom_ms(100, 1)),
            ],
            &gif_in,
            10,
        )
        .unwrap();
        let decoded = crate::gif_upscale::decode_gif_frames(&gif_in).unwrap();
        let mut upscaled_frames = Vec::new();
        for (fr, delay) in decoded {
            let up = run_ai_stage(&ed, 0, &job, &fr, 128, 128, &m_2x, None, &opts, &wd, &|_, _| {}).unwrap();
            let fin = finish_pipeline(&up, &fr, 128, 128, &opts).unwrap();
            upscaled_frames.push((fin, delay));
        }
        crate::gif_upscale::encode_gif_frames(upscaled_frames, &gif_out, 10).unwrap();
        assert_eq!(crate::gif_upscale::probe_gif_frames(&gif_out), 2);

        let _ = std::fs::remove_dir_all(&wd);
    }

    #[test]
    fn reserve_never_overwrites_source() {
        let wd = std::env::temp_dir().join(format!("magick-reserve-{}", crate::db::new_id()));
        std::fs::create_dir_all(&wd).unwrap();
        let src = wd.join("photo.png");
        std::fs::write(&src, b"orig").unwrap();
        let chosen = reserve_output_path(&wd, "photo.png", "overwrite", &src).unwrap();
        assert_ne!(norm_path_key(&chosen), norm_path_key(&src));
        assert!(chosen.ends_with("photo (1).png"));
        let _ = std::fs::remove_dir_all(&wd);
    }
}
