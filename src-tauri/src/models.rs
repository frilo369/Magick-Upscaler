use crate::db::{new_id, now_ms};
use crate::error::{fail, AppResult};
use crate::state::{safe_name, AppState, LockExt};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub category: String,
    pub native_scale: u32,
    pub speed: u8,
    pub sharpness: u8,
    pub realism: u8,
    pub tags: Vec<String>,
    pub size_bytes: u64,
    pub builtin: bool,
    pub model_dir: String,
}

struct BuiltinSpec {
    id: &'static str,
    name: &'static str,
    desc: &'static str,
    category: &'static str,
    native_scale: u32,
    speed: u8,
    sharpness: u8,
    realism: u8,
    tags: &'static [&'static str],
}

const BUILTINS: &[BuiltinSpec] = &[
    BuiltinSpec {
        id: "4xNomos8kSC",
        name: "Nomos 8K",
        desc: "Flagship photorealistic restoration with crisp micro-texture and minimal artifacts.",
        category: "photo",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 5,
        tags: &["Photos", "Wallpapers", "De-JPEG"],
    },
    BuiltinSpec {
        id: "ultrasharp-4x",
        name: "UltraSharp 4×",
        desc: "Razor-sharp edges and micro-detail. Ideal for AI art, games and screenshots.",
        category: "universal",
        native_scale: 4,
        speed: 3,
        sharpness: 5,
        realism: 4,
        tags: &["AI Art", "Games", "4K"],
    },
    BuiltinSpec {
        id: "remacri-4x",
        name: "Remacri Natural",
        desc: "Organic textures without the over-smoothed look. Great for portraits and nature.",
        category: "photo",
        native_scale: 4,
        speed: 3,
        sharpness: 3,
        realism: 5,
        tags: &["Portraits", "Nature", "Film"],
    },
    BuiltinSpec {
        id: "high-fidelity-4x",
        name: "High Fidelity",
        desc: "Preserves fine photographic nuance and balanced tonal fidelity.",
        category: "photo",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 5,
        tags: &["Camera", "Studio", "Print"],
    },
    BuiltinSpec {
        id: "4xLSDIRplusC",
        name: "LSDIR Plus C",
        desc: "Rich natural detail recovery designed for clean & lightly compressed photos.",
        category: "restore",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 5,
        tags: &["Texture", "Architecture", "Restore"],
    },
    BuiltinSpec {
        id: "4x_NMKD-Siax_200k",
        name: "NMKD Siax",
        desc: "Rescues heavily compressed web JPEGs, noisy downloads and old screenshots.",
        category: "restore",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 4,
        tags: &["De-JPEG", "Web Rescue", "Old Photos"],
    },
    BuiltinSpec {
        id: "uniscale_restore",
        name: "UniScale Restore",
        desc: "Universal restoration & de-blur model — ideal as Stage 1 in a sequential chain.",
        category: "restore",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 5,
        tags: &["Restore", "Chain Stage 1", "De-Blur"],
    },
    BuiltinSpec {
        id: "ultramix-balanced-4x",
        name: "UltraMix Balanced",
        desc: "Smooth middle ground blending Remacri realism with UltraSharp crispness.",
        category: "universal",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 4,
        tags: &["Balanced", "All-Rounder"],
    },
    BuiltinSpec {
        id: "realesrgan-x4plus",
        name: "Real-ESRGAN Plus",
        desc: "Reliable classic general-purpose neural upscaler.",
        category: "universal",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 4,
        tags: &["Classic", "Reliable"],
    },
    BuiltinSpec {
        id: "4xHFA2k",
        name: "HFA2k Anime",
        desc: "Modern high-fidelity anime & illustration model with sharp cel shading.",
        category: "anime",
        native_scale: 4,
        speed: 3,
        sharpness: 5,
        realism: 3,
        tags: &["Anime", "Manga", "Key Art"],
    },
    BuiltinSpec {
        id: "digital-art-4x",
        name: "Digital Art 4×",
        desc: "Clean brushstrokes, painterly gradients and crisp graphic design lines.",
        category: "art",
        native_scale: 4,
        speed: 3,
        sharpness: 4,
        realism: 4,
        tags: &["Concept Art", "Posters", "Graphics"],
    },
    BuiltinSpec {
        id: "realesrgan-x4plus-anime",
        name: "Lineart & Cel",
        desc: "Ultra-clean flat colors and bold ink lines for logos, sprites and UI.",
        category: "anime",
        native_scale: 4,
        speed: 4,
        sharpness: 5,
        realism: 3,
        tags: &["Logos", "Sprites", "Flat Color"],
    },
    BuiltinSpec {
        id: "upscayl-lite-4x",
        name: "Lite 4× (Fast)",
        desc: "Compact architecture for rapid batch upscaling with low VRAM usage.",
        category: "fast",
        native_scale: 4,
        speed: 5,
        sharpness: 3,
        realism: 3,
        tags: &["Batch", "Low VRAM", "Fast"],
    },
    BuiltinSpec {
        id: "realesr-animevideov3-x2",
        name: "Turbo 2× (Native)",
        desc: "Native 2× compact neural model—lightning fast for mild sharpening & 2× scaling.",
        category: "fast",
        native_scale: 2,
        speed: 5,
        sharpness: 4,
        realism: 4,
        tags: &["Native 2x", "Instant", "Screenshots"],
    },
];

pub fn bundled_models_dir(engine_dir: &Path) -> PathBuf {
    engine_dir.join("models")
}

fn file_pair_size(dir: &Path, id: &str) -> Option<u64> {
    let param = dir.join(format!("{id}.param"));
    let bin = dir.join(format!("{id}.bin"));
    if param.is_file() && bin.is_file() {
        let s1 = std::fs::metadata(&param).map(|m| m.len()).unwrap_or(0);
        let s2 = std::fs::metadata(&bin).map(|m| m.len()).unwrap_or(0);
        if s1 > 0 && s2 > 0 {
            return Some(s1 + s2);
        }
    }
    None
}

pub fn resolve_model(app: &AppHandle, engine_dir: &Path, conn: &Connection, id: &str) -> AppResult<(PathBuf, u32)> {
    let bdir = bundled_models_dir(engine_dir);
    if safe_name(id) && file_pair_size(&bdir, id).is_some() {
        let scale = BUILTINS.iter().find(|b| b.id == id).map(|b| b.native_scale).unwrap_or(4);
        return Ok((bdir, scale));
    }
    let state = app.state::<AppState>();
    let cdir = &state.paths.custom_models_dir;
    let mut stmt = conn.prepare("SELECT native_scale FROM custom_models WHERE id = ?1")?;
    if let Ok(scale) = stmt.query_row(params![id], |r| r.get::<_, u32>(0)) {
        if safe_name(id) && file_pair_size(cdir, id).is_some() {
            return Ok((cdir.clone(), scale));
        }
    }
    fail(format!("AI model “{id}” was not found."))
}

pub fn list_all_models(app: &AppHandle, engine_dir: Option<&Path>, conn: &Connection) -> AppResult<Vec<ModelInfo>> {
    let mut out = Vec::new();
    if let Some(ed) = engine_dir {
        let bdir = bundled_models_dir(ed);
        for spec in BUILTINS {
            if let Some(size) = file_pair_size(&bdir, spec.id) {
                out.push(ModelInfo {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    desc: spec.desc.to_string(),
                    category: spec.category.to_string(),
                    native_scale: spec.native_scale,
                    speed: spec.speed,
                    sharpness: spec.sharpness,
                    realism: spec.realism,
                    tags: spec.tags.iter().map(|s| s.to_string()).collect(),
                    size_bytes: size,
                    builtin: true,
                    model_dir: bdir.to_string_lossy().to_string(),
                });
            }
        }
        // Any extra model files dropped into engine/models manually
        if let Ok(rd) = std::fs::read_dir(&bdir) {
            for entry in rd.filter_map(Result::ok) {
                if let Some(stem) = entry.file_name().to_str().and_then(|n| n.strip_suffix(".param")) {
                    if !out.iter().any(|m| m.id == stem) {
                        if let Some(size) = file_pair_size(&bdir, stem) {
                            out.push(ModelInfo {
                                id: stem.to_string(),
                                name: stem.to_string(),
                                desc: "Bundled NCNN model.".into(),
                                category: "universal".into(),
                                native_scale: if stem.contains("x2") { 2 } else { 4 },
                                speed: 3,
                                sharpness: 4,
                                realism: 4,
                                tags: vec!["Bundled".into()],
                                size_bytes: size,
                                builtin: true,
                                model_dir: bdir.to_string_lossy().to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    let cdir = &app.state::<AppState>().paths.custom_models_dir;
    let mut stmt = conn.prepare("SELECT id, name, desc, category, native_scale FROM custom_models ORDER BY added_at DESC")?;
    let custom_rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, u32>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, name, desc, category, native_scale) in custom_rows {
        if let Some(size) = file_pair_size(cdir, &id) {
            out.push(ModelInfo {
                id,
                name,
                desc,
                category,
                native_scale,
                speed: 3,
                sharpness: 4,
                realism: 4,
                tags: vec!["Custom".into()],
                size_bytes: size,
                builtin: false,
                model_dir: cdir.to_string_lossy().to_string(),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn models_list(app: AppHandle, state: State<'_, AppState>) -> AppResult<Vec<ModelInfo>> {
    let dir = crate::engine::engine_dir(&app);
    let conn = state.db.guard();
    list_all_models(&app, dir.as_deref(), &conn)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn models_import(
    app: AppHandle,
    state: State<'_, AppState>,
    param_path: String,
    bin_path: String,
    name: String,
    desc: String,
    category: String,
    native_scale: u32,
) -> AppResult<ModelInfo> {
    let p_src = PathBuf::from(&param_path);
    let b_src = PathBuf::from(&bin_path);
    if !p_src.is_file() || !b_src.is_file() {
        return fail("Both a .param file and a .bin file are required.");
    }
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return fail("Please enter a model name.");
    }
    let scale = match native_scale {
        2..=4 => native_scale,
        _ => 4,
    };
    let id = format!("custom-{}", new_id().split('-').next().unwrap_or("m"));
    let cdir = state.paths.custom_models_dir.clone();
    let dst_param = cdir.join(format!("{id}.param"));
    let dst_bin = cdir.join(format!("{id}.bin"));
    std::fs::copy(&p_src, &dst_param)?;
    std::fs::copy(&b_src, &dst_bin)?;
    let size = file_pair_size(&cdir, &id).unwrap_or(0);
    let cat = if category.trim().is_empty() { "custom" } else { category.trim() }.to_string();
    let desc_s = if desc.trim().is_empty() { "Imported custom NCNN model.".into() } else { desc.trim().to_string() };
    state.db.guard().execute(
        "INSERT INTO custom_models (id, name, desc, category, native_scale, param_path, bin_path, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![id, clean_name, desc_s, cat, scale, dst_param.to_string_lossy().to_string(), dst_bin.to_string_lossy().to_string(), now_ms()],
    )?;
    let _ = app;
    Ok(ModelInfo {
        id,
        name: clean_name.to_string(),
        desc: desc_s,
        category: cat,
        native_scale: scale,
        speed: 3,
        sharpness: 4,
        realism: 4,
        tags: vec!["Custom".into()],
        size_bytes: size,
        builtin: false,
        model_dir: cdir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn models_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    if !safe_name(&id) {
        return fail("Invalid model id.");
    }
    state.db.guard().execute("DELETE FROM custom_models WHERE id = ?1", params![id])?;
    let cdir = &state.paths.custom_models_dir;
    let _ = std::fs::remove_file(cdir.join(format!("{id}.param")));
    let _ = std::fs::remove_file(cdir.join(format!("{id}.bin")));
    Ok(())
}
