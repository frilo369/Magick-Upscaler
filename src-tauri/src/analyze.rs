//! Pure-Rust local computer-vision image analyzer ("Magick Auto").
//! Runs in <40 ms on a working copy <= 512 px and recommends the optimal model & settings.

use crate::error::AppResult;
use crate::finish::{open_upright, resize_linear};
use image::RgbaImage;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImageAnalysis {
    pub content_kind: String,
    pub sharpness_score: u8,
    pub noise_score: u8,
    pub jpeg_blockiness: u8,
    pub flatness_ratio: u8,
    pub pixel_art_score: u8,
    pub has_alpha: bool,
    pub recommended_model: String,
    pub recommended_second_model: Option<String>,
    pub recommended_model_mix: f32,
    pub recommended_chain_mode: String,
    pub recommended_chain_mid_scale: f32,
    pub recommended_pre_denoise: f32,
    pub recommended_color_preserve: f32,
    pub recommended_sharpen: f32,
    pub recommended_clarity: f32,
    pub recommended_grain: f32,
    pub recommended_kernel: String,
    pub summary: String,
}

pub fn analyze_rgba(src: &RgbaImage, is_jpeg_source: bool) -> ImageAnalysis {
    let alpha_present = crate::finish::has_alpha(src);
    let (sw, sh) = src.dimensions();
    let max_dim = sw.max(sh);
    let work = if max_dim > 512 {
        let f = 512.0 / max_dim as f64;
        let nw = ((sw as f64 * f).round() as u32).max(16);
        let nh = ((sh as f64 * f).round() as u32).max(16);
        resize_linear(src, nw, nh, "bilinear").unwrap_or_else(|_| src.clone())
    } else {
        src.clone()
    };

    let (w, h) = (work.width() as usize, work.height() as usize);
    let raw = work.as_raw();
    let mut luma = vec![0.0f32; w * h];
    let mut sat_sum = 0.0f64;
    let mut quantized_colors: HashSet<u32> = HashSet::with_capacity(4096);

    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            let r = raw[i];
            let g = raw[i + 1];
            let b = raw[i + 2];
            luma[y * w + x] = 0.299 * r as f32 + 0.587 * g as f32 + 0.114 * b as f32;
            let mx = r.max(g).max(b) as f64;
            let mn = r.min(g).min(b) as f64;
            if mx > 1.0 {
                sat_sum += (mx - mn) / mx;
            }
            if x % 2 == 0 && y % 2 == 0 && raw[i + 3] > 32 {
                let q = (((r >> 3) as u32) << 10) | (((g >> 3) as u32) << 5) | ((b >> 3) as u32);
                quantized_colors.insert(q);
            }
        }
    }

    let n = (w * h).max(1);
    let avg_sat = sat_sum / n as f64;

    // 1. Laplacian variance (sharpness) + flatness ratio (low-gradient fraction)
    let mut lap_sum = 0.0f64;
    let mut lap_sq_sum = 0.0f64;
    let mut flat_count = 0usize;
    let mut inner_count = 0usize;

    // 2. Noise score (3x3 median residual MAD)
    let mut residuals: Vec<f32> = Vec::with_capacity(n / 4 + 16);

    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let c = luma[y * w + x];
            let up = luma[(y - 1) * w + x];
            let dn = luma[(y + 1) * w + x];
            let lt = luma[y * w + x - 1];
            let rt = luma[y * w + x + 1];
            let lap = (up + dn + lt + rt - 4.0 * c) as f64;
            lap_sum += lap;
            lap_sq_sum += lap * lap;

            let gx = (rt - lt).abs();
            let gy = (dn - up).abs();
            if gx + gy < 6.0 {
                flat_count += 1;
            }
            inner_count += 1;

            if x % 2 == 0 && y % 2 == 0 {
                let mut win = [
                    luma[(y - 1) * w + x - 1],
                    up,
                    luma[(y - 1) * w + x + 1],
                    lt,
                    c,
                    rt,
                    luma[(y + 1) * w + x - 1],
                    dn,
                    luma[(y + 1) * w + x + 1],
                ];
                win.sort_by(|a, b| a.total_cmp(b));
                residuals.push((c - win[4]).abs());
            }
        }
    }

    let lap_var = if inner_count > 0 {
        let mean = lap_sum / inner_count as f64;
        (lap_sq_sum / inner_count as f64 - mean * mean).max(0.0)
    } else {
        0.0
    };
    let sharpness_score = ((lap_var.sqrt() / 28.0) * 100.0).clamp(0.0, 100.0).round() as u8;
    let flatness_ratio = if inner_count > 0 {
        ((flat_count as f64 / inner_count as f64) * 100.0).clamp(0.0, 100.0).round() as u8
    } else {
        0
    };

    let noise_score = if !residuals.is_empty() {
        residuals.sort_by(|a, b| a.total_cmp(b));
        let mad = residuals[residuals.len() / 2];
        ((mad / 7.5) * 100.0).clamp(0.0, 100.0).round() as u8
    } else {
        0
    };

    // 3. JPEG 8x8 blockiness score
    let mut b_diff = 0.0f64;
    let mut b_cnt = 0usize;
    let mut i_diff = 0.0f64;
    let mut i_cnt = 0usize;
    for y in 0..h {
        for x in 1..w {
            let d = (luma[y * w + x] - luma[y * w + x - 1]).abs() as f64;
            if x % 8 == 0 {
                b_diff += d;
                b_cnt += 1;
            } else {
                i_diff += d;
                i_cnt += 1;
            }
        }
    }
    let avg_b = if b_cnt > 0 { b_diff / b_cnt as f64 } else { 0.0 };
    let avg_i = if i_cnt > 0 { i_diff / i_cnt as f64 } else { 0.0 };
    let ratio = if avg_b > 0.5 { avg_b / avg_i.max(0.25) } else { 1.0 };
    let block_raw = ((ratio - 1.05) * 145.0).clamp(0.0, 100.0);
    let jpeg_blockiness = if is_jpeg_source {
        block_raw.max(18.0).round() as u8
    } else {
        block_raw.round() as u8
    };

    // 4. Pixel art detection (tiny dimensions + sharp step edges + sparse color palette)
    let mut step_edges = 0usize;
    let mut total_edges = 0usize;
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let d1 = (luma[y * w + x] - luma[y * w + x - 1]).abs();
            let d2 = (luma[y * w + x + 1] - luma[y * w + x]).abs();
            if d1 > 14.0 || d2 > 14.0 {
                total_edges += 1;
                if (d1 > 14.0 && d2 < 1.5) || (d2 > 14.0 && d1 < 1.5) {
                    step_edges += 1;
                }
            }
        }
    }
    let step_ratio = if total_edges > 20 { step_edges as f64 / total_edges as f64 } else { 0.0 };
    let is_small = sw <= 256 && sh <= 256;
    let sparse_palette = quantized_colors.len() < 120;
    let pixel_art_score = if !is_jpeg_source && jpeg_blockiness < 40 && is_small && sparse_palette && step_ratio > 0.52 {
        ((step_ratio * 100.0).clamp(55.0, 100.0)).round() as u8
    } else {
        ((step_ratio * 45.0).clamp(0.0, 60.0)).round() as u8
    };

    // Classify & build tailored Magick Auto recommendation
    let color_richness = quantized_colors.len();
    let (
        content_kind,
        model,
        second_model,
        model_mix,
        chain_mode,
        chain_mid_scale,
        pre_denoise,
        color_preserve,
        sharpen,
        clarity,
        grain,
        kernel,
        summary,
    ) = if pixel_art_score >= 70 {
        (
            "pixel_art",
            "realesrgan-x4plus-anime",
            None,
            0.0,
            "parallel",
            1.0,
            0.0,
            0.9,
            0.0,
            0.0,
            0.0,
            "nearest",
            format!("Pixel art ({sw}×{sh}, {} palette buckets) → Crisp nearest/cel preservation", color_richness),
        )
    } else if alpha_present && flatness_ratio >= 58 {
        (
            "logo_cutout",
            "realesrgan-x4plus-anime",
            None,
            0.0,
            "parallel",
            1.0,
            0.0,
            0.85,
            0.18,
            0.05,
            0.0,
            "lanczos3",
            "Transparent logo or cutout → Clean edges with alpha bleed protection".into(),
        )
    } else if flatness_ratio >= 66 && color_richness < 1400 && avg_sat > 0.14 {
        (
            "anime",
            "4xHFA2k",
            None,
            0.0,
            "parallel",
            1.0,
            if noise_score > 35 { 0.2 } else { 0.0 },
            0.5,
            0.14,
            0.05,
            0.0,
            "lanczos3",
            format!("2D anime / cel illustration ({flatness_ratio}% flat regions) → HFA2k crisp linework"),
        )
    } else if jpeg_blockiness >= 42 || noise_score >= 52 {
        let den = ((jpeg_blockiness.max(noise_score) as f32 / 100.0) * 0.48).clamp(0.15, 0.45);
        (
            "compressed_photo",
            "uniscale_restore",
            Some("4xNomos8kSC".to_string()),
            0.40,
            "sequential",
            1.0,
            den,
            0.65,
            0.16,
            0.10,
            0.08,
            "lanczos3",
            format!(
                "Compressed / noisy source (JPEG {jpeg_blockiness}%, noise {noise_score}%) → UniScale Restore → Nomos 8K 2-stage chain"
            ),
        )
    } else if sharpness_score >= 48 && flatness_ratio >= 40 {
        (
            "digital_art",
            "ultrasharp-4x",
            Some("digital-art-4x".to_string()),
            0.35,
            "parallel",
            1.0,
            0.0,
            0.45,
            0.14,
            0.12,
            0.0,
            "lanczos3",
            format!("Sharp digital artwork / screenshot (sharpness {sharpness_score}%) → UltraSharp + Digital Art blend"),
        )
    } else {
        let soft_boost = if sharpness_score < 28 { 0.20 } else { 0.12 };
        (
            "photo",
            "4xNomos8kSC",
            None,
            0.0,
            "parallel",
            1.0,
            if noise_score > 30 { 0.15 } else { 0.0 },
            0.60,
            soft_boost,
            0.12,
            0.06,
            "lanczos3",
            format!("Natural photography (sharpness {sharpness_score}%, noise {noise_score}%) → Nomos 8K + color fidelity lock"),
        )
    };

    ImageAnalysis {
        content_kind: content_kind.into(),
        sharpness_score,
        noise_score,
        jpeg_blockiness,
        flatness_ratio,
        pixel_art_score,
        has_alpha: alpha_present,
        recommended_model: model.into(),
        recommended_second_model: second_model,
        recommended_model_mix: model_mix,
        recommended_chain_mode: chain_mode.into(),
        recommended_chain_mid_scale: chain_mid_scale,
        recommended_pre_denoise: pre_denoise,
        recommended_color_preserve: color_preserve,
        recommended_sharpen: sharpen,
        recommended_clarity: clarity,
        recommended_grain: grain,
        recommended_kernel: kernel.into(),
        summary,
    }
}

#[tauri::command]
pub async fn upscale_analyze(path: String) -> AppResult<ImageAnalysis> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        let is_jpg = matches!(
            crate::state::ext_of(p).as_str(),
            "jpg" | "jpeg" | "jfif"
        );
        let rgba = open_upright(p)?.to_rgba8();
        Ok(analyze_rgba(&rgba, is_jpg))
    })
    .await
    .map_err(|e| crate::error::AppError::Msg(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn classifies_flat_anime_and_compressed_blocks() {
        // 1. Flat vibrant cel-shaded art (with diagonal anti-aliased cel boundary, >256 px)
        let anime = RgbaImage::from_fn(320, 320, |x, y| {
            let d = x as i32 - y as i32;
            if d.abs() <= 2 {
                // anti-aliased ink line
                let t = (d.abs() as f32 / 3.0 * 120.0) as u8;
                Rgba([t, t, t + 10, 255])
            } else if d > 2 {
                Rgba([30, 120 + (y / 8) as u8, 240, 255])
            } else {
                Rgba([245, 75 + (x / 10) as u8, 130, 255])
            }
        });
        let a_res = analyze_rgba(&anime, false);
        assert_eq!(a_res.content_kind, "anime");
        assert_eq!(a_res.recommended_model, "4xHFA2k");

        // 2. Heavy 8x8 JPEG block artifacts
        let blocky = RgbaImage::from_fn(256, 256, |x, y| {
            let bx = (x / 8) * 37;
            let by = (y / 8) * 29;
            let v = ((bx + by) % 220) as u8;
            Rgba([v, v.saturating_add(15), v, 255])
        });
        let b_res = analyze_rgba(&blocky, true);
        assert!(b_res.jpeg_blockiness >= 42, "expected high blockiness, got {}", b_res.jpeg_blockiness);
        assert_eq!(b_res.content_kind, "compressed_photo");
        assert_eq!(b_res.recommended_model, "uniscale_restore");
        assert_eq!(b_res.recommended_chain_mode, "sequential");
        assert!(b_res.recommended_pre_denoise > 0.0);

        // 3. Natural textured photo gradient
        let photo = RgbaImage::from_fn(256, 256, |x, y| {
            let r = ((x as f32 * 0.8 + (x ^ y) as f32 * 0.15) as u8).min(240);
            let g = ((y as f32 * 0.7 + (x.wrapping_mul(3) % 19) as f32) as u8).min(240);
            let b = (((x + y) as f32 * 0.4) as u8).min(240);
            Rgba([r, g, b, 255])
        });
        let p_res = analyze_rgba(&photo, false);
        assert!(matches!(p_res.content_kind.as_str(), "photo" | "digital_art"));
    }
}
