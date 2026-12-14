//! Objective quality telemetry comparing classic Lanczos resize against AI output (<15 ms).

use crate::finish::resize_linear;
use image::RgbaImage;
use rayon::prelude::*;
use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct QualityMetrics {
    pub sharpness_gain_pct: f32,
    pub acutance: u8,
    pub fidelity_pct: u8,
    pub chroma_delta: f32,
}

fn downscale_cap(img: &RgbaImage, max_side: u32) -> RgbaImage {
    let (w, h) = img.dimensions();
    let m = w.max(h);
    if m <= max_side {
        return img.clone();
    }
    let f = max_side as f64 / m as f64;
    let nw = ((w as f64 * f).round() as u32).max(16);
    let nh = ((h as f64 * f).round() as u32).max(16);
    resize_linear(img, nw, nh, "bilinear").unwrap_or_else(|_| img.clone())
}

fn luma_and_lap(img: &RgbaImage) -> (Vec<f32>, f64, f64) {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let raw = img.as_raw();
    let luma: Vec<f32> = raw
        .par_chunks_exact(4)
        .map(|p| 0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32)
        .collect();
    if w < 3 || h < 3 {
        return (luma, 0.0, 0.0);
    }
    let (sum_lap, sum_lap2, sum_grad, count) = (1..h - 1)
        .into_par_iter()
        .map(|y| {
            let mut sl = 0.0f64;
            let mut sl2 = 0.0f64;
            let mut sg = 0.0f64;
            let mut cnt = 0u64;
            for x in 1..w - 1 {
                let c = luma[y * w + x];
                let up = luma[(y - 1) * w + x];
                let dn = luma[(y + 1) * w + x];
                let lt = luma[y * w + x - 1];
                let rt = luma[y * w + x + 1];
                let lap = (up + dn + lt + rt - 4.0 * c) as f64;
                sl += lap;
                sl2 += lap * lap;
                sg += ((rt - lt).abs() + (dn - up).abs()) as f64 * 0.5;
                cnt += 1;
            }
            (sl, sl2, sg, cnt)
        })
        .reduce(
            || (0.0, 0.0, 0.0, 0),
            |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3),
        );
    if count == 0 {
        return (luma, 0.0, 0.0);
    }
    let n = count as f64;
    let mean = sum_lap / n;
    let var = (sum_lap2 / n - mean * mean).max(0.0);
    let grad = sum_grad / n;
    (luma, var, grad)
}

pub fn compute_quality_metrics(orig_target: &RgbaImage, final_img: &RgbaImage) -> QualityMetrics {
    let ref_small = downscale_cap(orig_target, 768);
    let out_small = if final_img.dimensions() == ref_small.dimensions() {
        final_img.clone()
    } else {
        resize_linear(final_img, ref_small.width(), ref_small.height(), "bilinear")
            .unwrap_or_else(|_| ref_small.clone())
    };

    let (ly_ref, var_ref, _) = luma_and_lap(&ref_small);
    let (ly_out, var_out, grad_out) = luma_and_lap(&out_small);

    let sharpness_gain_pct = if var_ref > 1.0 {
        (((var_out - var_ref) / var_ref) * 100.0).clamp(-50.0, 500.0) as f32
    } else if var_out > var_ref {
        100.0
    } else {
        0.0
    };
    let acutance = ((grad_out / 18.0) * 100.0).clamp(0.0, 100.0).round() as u8;

    // Structural luminance correlation (SSIM-like covariance / variance term)
    let n = ly_ref.len().min(ly_out.len()).max(1);
    let (sr, so, sr2, so2, sro) = ly_ref
        .par_iter()
        .zip(ly_out.par_iter())
        .fold(
            || (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64),
            |(ar, ao, ar2, ao2, aro), (&vr, &vo)| {
                let r = vr as f64;
                let o = vo as f64;
                (ar + r, ao + o, ar2 + r * r, ao2 + o * o, aro + r * o)
            },
        )
        .reduce(
            || (0.0, 0.0, 0.0, 0.0, 0.0),
            |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3, a.4 + b.4),
        );
    let nf = n as f64;
    let mr = sr / nf;
    let mo = so / nf;
    let vr = (sr2 / nf - mr * mr).max(0.0);
    let vo = (so2 / nf - mo * mo).max(0.0);
    let cov = sro / nf - mr * mo;
    let c2 = 58.5225; // (0.03 * 255)^2
    let struct_sim = ((cov + c2) / (vr.sqrt() * vo.sqrt() + c2)).clamp(0.0, 1.0);
    let c1 = 6.5025; // (0.01 * 255)^2
    let lum_sim = ((2.0 * mr * mo + c1) / (mr * mr + mo * mo + c1)).clamp(0.0, 1.0);
    let fidelity_pct = ((struct_sim * lum_sim) * 100.0).clamp(0.0, 100.0).round() as u8;

    // Chroma shift in Cb/Cr
    let chroma_sum: f64 = ref_small
        .as_raw()
        .par_chunks_exact(4)
        .zip(out_small.as_raw().par_chunks_exact(4))
        .map(|(pr, po)| {
            let cbr = -0.168736 * pr[0] as f64 - 0.331264 * pr[1] as f64 + 0.5 * pr[2] as f64;
            let crr = 0.5 * pr[0] as f64 - 0.418688 * pr[1] as f64 - 0.081312 * pr[2] as f64;
            let cbo = -0.168736 * po[0] as f64 - 0.331264 * po[1] as f64 + 0.5 * po[2] as f64;
            let cro = 0.5 * po[0] as f64 - 0.418688 * po[1] as f64 - 0.081312 * po[2] as f64;
            ((cbr - cbo).powi(2) + (crr - cro).powi(2)).sqrt()
        })
        .sum();
    let chroma_delta = ((chroma_sum / nf) as f32).clamp(0.0, 50.0);

    QualityMetrics {
        sharpness_gain_pct: (sharpness_gain_pct * 10.0).round() / 10.0,
        acutance,
        fidelity_pct,
        chroma_delta: (chroma_delta * 10.0).round() / 10.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn identical_and_sharpened_metrics() {
        let base = RgbaImage::from_fn(64, 64, |x, y| {
            let v = if (x / 4 + y / 4) % 2 == 0 { 160 } else { 90 };
            Rgba([v, v, 140, 255])
        });
        let same = compute_quality_metrics(&base, &base);
        assert!(same.sharpness_gain_pct.abs() < 0.5);
        assert_eq!(same.fidelity_pct, 100);
        assert!(same.chroma_delta < 0.1);

        let crisp = RgbaImage::from_fn(64, 64, |x, y| {
            let v = if (x / 4 + y / 4) % 2 == 0 { 220 } else { 40 };
            Rgba([v, v, 140, 255])
        });
        let boosted = compute_quality_metrics(&base, &crisp);
        assert!(boosted.sharpness_gain_pct > 50.0, "expected large gain, got {}", boosted.sharpness_gain_pct);
        assert!(boosted.fidelity_pct >= 80);
    }
}
