use base64::Engine as _;
use crate::error::{AppError, AppResult};
use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{FilterType as FirFilter, PixelType, ResizeAlg, ResizeOptions, Resizer};
use img_parts::jpeg::Jpeg;
use img_parts::png::Png;
use img_parts::webp::WebP as PartsWebP;
use img_parts::{Bytes, ImageEXIF, ImageICC};
use image::codecs::ico::{IcoEncoder, IcoFrame};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbaImage};
#[cfg(test)]
use image::Rgba;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::OnceLock;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CropRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistogramData {
    pub r: Vec<u32>,
    pub g: Vec<u32>,
    pub b: Vec<u32>,
    pub luma: Vec<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FinishOpts {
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
}

impl Default for FinishOpts {
    fn default() -> Self {
        Self {
            strength: 1.0,
            color_preserve: 0.0,
            sharpen_amount: 0.0,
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
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Fast sRGB <-> Linear LUTs
// ---------------------------------------------------------------------------------------------

fn srgb_to_lin_f32_lut() -> &'static [f32; 256] {
    static LUT: OnceLock<[f32; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut t = [0.0f32; 256];
        for (i, slot) in t.iter_mut().enumerate() {
            let s = i as f32 / 255.0;
            *slot = if s <= 0.04045 {
                s / 12.92
            } else {
                ((s + 0.055) / 1.055).powf(2.4)
            };
        }
        t
    })
}

fn srgb_to_lin_u16_lut() -> &'static [u16; 256] {
    static LUT: OnceLock<[u16; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let f = srgb_to_lin_f32_lut();
        let mut t = [0u16; 256];
        for (i, slot) in t.iter_mut().enumerate() {
            *slot = (f[i] * 65535.0).round().clamp(0.0, 65535.0) as u16;
        }
        t
    })
}

fn lin_u16_to_srgb_lut() -> &'static [u8; 65536] {
    static LUT: OnceLock<Box<[u8; 65536]>> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut t = Box::new([0u8; 65536]);
        for i in 0..65536 {
            let l = i as f32 / 65535.0;
            let s = if l <= 0.0031308 {
                l * 12.92
            } else {
                1.055 * l.powf(1.0 / 2.4) - 0.055
            };
            t[i] = (s * 255.0).round().clamp(0.0, 255.0) as u8;
        }
        t
    })
}

#[inline]
pub fn lin_to_srgb_u8(l: f32) -> u8 {
    let idx = (l.clamp(0.0, 1.0) * 65535.0).round() as usize;
    lin_u16_to_srgb_lut()[idx]
}

// ---------------------------------------------------------------------------------------------
// Open upright with EXIF orientation applied
// ---------------------------------------------------------------------------------------------

pub fn open_upright(p: &Path) -> AppResult<DynamicImage> {
    let mut dec = ImageReader::open(p)?.with_guessed_format()?.into_decoder()?;
    let orientation = dec.orientation()?;
    let mut img = DynamicImage::from_decoder(dec)?;
    img.apply_orientation(orientation);
    Ok(img)
}

pub fn probe_dimensions(p: &Path) -> AppResult<(u32, u32, bool)> {
    let reader = ImageReader::open(p)?.with_guessed_format()?;
    let mut dec = reader.into_decoder()?;
    let (mut w, mut h) = dec.dimensions();
    let orientation = dec.orientation()?;
    let upright = matches!(orientation, image::metadata::Orientation::NoTransforms);
    use image::metadata::Orientation::*;
    if matches!(orientation, Rotate90 | Rotate270 | Rotate90FlipH | Rotate270FlipH) {
        std::mem::swap(&mut w, &mut h);
    }
    Ok((w, h, upright))
}

pub fn has_alpha(img: &RgbaImage) -> bool {
    img.pixels().any(|p| p[3] < 255)
}

// ---------------------------------------------------------------------------------------------
// Pre-processing: Alpha edge-bleeding & edge-preserving pre-denoise
// ---------------------------------------------------------------------------------------------

/// Dilates RGB from opaque/semi-opaque border pixels into completely transparent pixels (`a == 0`)
/// so neural RGB upscalers do not create dark or white fringes around cutouts and sprites.
pub fn bleed_alpha_edges(img: &mut RgbaImage, iterations: u32) {
    let (w, h) = img.dimensions();
    if w < 2 || h < 2 || !has_alpha(img) {
        return;
    }
    let mut mask: Vec<u8> = img.pixels().map(|p| if p[3] > 0 { 1 } else { 0 }).collect();
    let mut work = img.clone();
    for _ in 0..iterations {
        let mut next_work = work.clone();
        let mut next_mask = mask.clone();
        let src_raw = work.as_raw();
        let w_us = w as usize;
        let h_us = h as usize;
        next_work
            .as_mut()
            .par_chunks_mut(w_us * 4)
            .zip(next_mask.par_chunks_mut(w_us))
            .enumerate()
            .for_each(|(y, (dst_row, dst_m))| {
                let y0 = y.saturating_sub(1);
                let y1 = (y + 1).min(h_us - 1);
                for x in 0..w_us {
                    if mask[y * w_us + x] != 0 {
                        continue;
                    }
                    let x0 = x.saturating_sub(1);
                    let x1 = (x + 1).min(w_us - 1);
                    let (mut r, mut g, mut b, mut cnt) = (0u32, 0u32, 0u32, 0u32);
                    for ny in y0..=y1 {
                        for nx in x0..=x1 {
                            if mask[ny * w_us + nx] != 0 {
                                let nidx = (ny * w_us + nx) * 4;
                                r += src_raw[nidx] as u32;
                                g += src_raw[nidx + 1] as u32;
                                b += src_raw[nidx + 2] as u32;
                                cnt += 1;
                            }
                        }
                    }
                    if let Some(avg_r) = r.checked_div(cnt) {
                        let ri = x * 4;
                        dst_row[ri] = avg_r as u8;
                        dst_row[ri + 1] = (g / cnt) as u8;
                        dst_row[ri + 2] = (b / cnt) as u8;
                        dst_m[x] = 1;
                    }
                }
            });
        work = next_work;
        mask = next_mask;
    }
    // Copy bled RGB back while preserving exact original alpha
    for (dst, src) in img.pixels_mut().zip(work.pixels()) {
        if dst[3] == 0 {
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
        }
    }
}

/// Fast edge-preserving bilateral smooth for pre-denoise or post-denoise.
pub fn bilateral_denoise(img: &RgbaImage, amount: f32) -> RgbaImage {
    let k = amount.clamp(0.0, 1.0);
    if k <= 0.005 {
        return img.clone();
    }
    let (w, h) = img.dimensions();
    if w < 3 || h < 3 {
        return img.clone();
    }
    let sigma_r = 12.0 + k * 42.0;
    let inv_two_sigma2 = -0.5 / (sigma_r * sigma_r);
    let src = img.as_raw();
    let mut out = vec![0u8; src.len()];
    let w_us = w as usize;
    let h_us = h as usize;

    out.par_chunks_mut(w_us * 4).enumerate().for_each(|(y, row)| {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h_us - 1);
        for x in 0..w_us {
            let ci = (y * w_us + x) * 4;
            let cr = src[ci] as f32;
            let cg = src[ci + 1] as f32;
            let cb = src[ci + 2] as f32;
            let ca = src[ci + 3];
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w_us - 1);

            let mut sr = 0.0f32;
            let mut sg = 0.0f32;
            let mut sb = 0.0f32;
            let mut sw = 0.0f32;
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let ni = (ny * w_us + nx) * 4;
                    let nr = src[ni] as f32;
                    let ng = src[ni + 1] as f32;
                    let nb = src[ni + 2] as f32;
                    let dr = nr - cr;
                    let dg = ng - cg;
                    let db = nb - cb;
                    let dist2 = (dr * dr + dg * dg + db * db) * 0.3333;
                    let w_spatial = if nx == x && ny == y { 1.0 } else if nx == x || ny == y { 0.75 } else { 0.5 };
                    let w_range = (dist2 * inv_two_sigma2).exp();
                    let w_tot = w_spatial * w_range;
                    sr += nr * w_tot;
                    sg += ng * w_tot;
                    sb += nb * w_tot;
                    sw += w_tot;
                }
            }
            let ri = x * 4;
            let br = sr / sw;
            let bg = sg / sw;
            let bb = sb / sw;
            row[ri] = (cr + (br - cr) * k).round().clamp(0.0, 255.0) as u8;
            row[ri + 1] = (cg + (bg - cg) * k).round().clamp(0.0, 255.0) as u8;
            row[ri + 2] = (cb + (bb - cb) * k).round().clamp(0.0, 255.0) as u8;
            row[ri + 3] = ca;
        }
    });

    RgbaImage::from_raw(w, h, out).unwrap_or_else(|| img.clone())
}

// ---------------------------------------------------------------------------------------------
// Linear-Light Resizing (fast_image_resize SIMD)
// ---------------------------------------------------------------------------------------------

fn resize_alg(kernel: &str) -> ResizeAlg {
    match kernel {
        "nearest" => ResizeAlg::Nearest,
        "bilinear" => ResizeAlg::Convolution(FirFilter::Bilinear),
        "catmullrom" => ResizeAlg::Convolution(FirFilter::CatmullRom),
        "mitchell" => ResizeAlg::Convolution(FirFilter::Mitchell),
        _ => ResizeAlg::Convolution(FirFilter::Lanczos3),
    }
}

/// Resizes an RGBA8 image in linear RGB light (premultiplied when alpha is present).
pub fn resize_linear(img: &RgbaImage, dst_w: u32, dst_h: u32, kernel: &str) -> AppResult<RgbaImage> {
    let (src_w, src_h) = img.dimensions();
    if src_w == dst_w && src_h == dst_h {
        return Ok(img.clone());
    }
    if kernel == "nearest" {
        return Ok(image::imageops::resize(img, dst_w, dst_h, image::imageops::FilterType::Nearest));
    }

    let lut_to_lin = srgb_to_lin_u16_lut();
    let lut_to_srgb = lin_u16_to_srgb_lut();
    let alpha_present = has_alpha(img);

    let mut src_u16: Vec<u16> = vec![0; (src_w as usize) * (src_h as usize) * 4];
    src_u16
        .par_chunks_mut(4)
        .zip(img.as_raw().par_chunks_exact(4))
        .for_each(|(dst, p)| {
            let a = (p[3] as u16) * 257;
            if alpha_present && p[3] < 255 {
                let af = p[3] as f32 / 255.0;
                dst[0] = (lut_to_lin[p[0] as usize] as f32 * af).round() as u16;
                dst[1] = (lut_to_lin[p[1] as usize] as f32 * af).round() as u16;
                dst[2] = (lut_to_lin[p[2] as usize] as f32 * af).round() as u16;
            } else {
                dst[0] = lut_to_lin[p[0] as usize];
                dst[1] = lut_to_lin[p[1] as usize];
                dst[2] = lut_to_lin[p[2] as usize];
            }
            dst[3] = a;
        });

    let src_bytes: Vec<u8> = bytemuck_u16_to_u8(src_u16);
    let src_fir = FirImage::from_vec_u8(src_w, src_h, src_bytes, PixelType::U16x4)
        .map_err(|e| AppError::Msg(format!("Resize source error: {e}")))?;
    let mut dst_fir = FirImage::new(dst_w, dst_h, PixelType::U16x4);

    let mut resizer = Resizer::new();
    let options = ResizeOptions::new().resize_alg(resize_alg(kernel));
    resizer
        .resize(&src_fir, &mut dst_fir, &options)
        .map_err(|e| AppError::Msg(format!("Resize failed: {e}")))?;

    let dst_raw = dst_fir.into_vec();
    let mut out_rgba = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
    out_rgba
        .par_chunks_mut(4)
        .zip(dst_raw.par_chunks_exact(8))
        .for_each(|(dst, b)| {
            let r16 = u16::from_ne_bytes([b[0], b[1]]);
            let g16 = u16::from_ne_bytes([b[2], b[3]]);
            let b16 = u16::from_ne_bytes([b[4], b[5]]);
            let a16 = u16::from_ne_bytes([b[6], b[7]]);
            let a8 = ((a16 as u32 + 128) / 257).min(255) as u8;
            if alpha_present && a16 > 0 && a16 < 65535 {
                let inv_a = 65535.0 / a16 as f32;
                let ur = (r16 as f32 * inv_a).round().clamp(0.0, 65535.0) as usize;
                let ug = (g16 as f32 * inv_a).round().clamp(0.0, 65535.0) as usize;
                let ub = (b16 as f32 * inv_a).round().clamp(0.0, 65535.0) as usize;
                dst[0] = lut_to_srgb[ur];
                dst[1] = lut_to_srgb[ug];
                dst[2] = lut_to_srgb[ub];
            } else if alpha_present && a16 == 0 {
                dst[0] = 0;
                dst[1] = 0;
                dst[2] = 0;
            } else {
                dst[0] = lut_to_srgb[r16 as usize];
                dst[1] = lut_to_srgb[g16 as usize];
                dst[2] = lut_to_srgb[b16 as usize];
            }
            dst[3] = a8;
        });

    RgbaImage::from_raw(dst_w, dst_h, out_rgba).ok_or_else(|| AppError::Msg("Resize buffer mismatch".into()))
}

fn bytemuck_u16_to_u8(v: Vec<u16>) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 2);
    for val in v {
        out.extend_from_slice(&val.to_ne_bytes());
    }
    out
}

/// Center-crops an image to `(tw, th)` after cover-scaling.
pub fn resize_cover_linear(img: &RgbaImage, tw: u32, th: u32, kernel: &str) -> AppResult<RgbaImage> {
    let (w, h) = img.dimensions();
    let f = (tw as f64 / w as f64).max(th as f64 / h as f64);
    let sw = ((w as f64 * f).round() as u32).max(tw);
    let sh = ((h as f64 * f).round() as u32).max(th);
    let scaled = resize_linear(img, sw, sh, kernel)?;
    let x = (sw - tw) / 2;
    let y = (sh - th) / 2;
    Ok(image::imageops::crop_imm(&scaled, x, y, tw, th).to_image())
}

// ---------------------------------------------------------------------------------------------
// Blending & Color Preservation
// ---------------------------------------------------------------------------------------------

/// Blends `a` and `b` in linear RGB space (`weight_b = 0.0` -> `a`, `1.0` -> `b`).
pub fn blend_linear(a: &RgbaImage, b: &RgbaImage, weight_b: f32) -> RgbaImage {
    let wb = weight_b.clamp(0.0, 1.0);
    if wb <= 0.001 {
        return a.clone();
    }
    if wb >= 0.999 && a.dimensions() == b.dimensions() {
        return b.clone();
    }
    let b_aligned = if a.dimensions() == b.dimensions() {
        std::borrow::Cow::Borrowed(b)
    } else {
        match resize_linear(b, a.width(), a.height(), "bilinear") {
            Ok(resized) => std::borrow::Cow::Owned(resized),
            Err(_) => return a.clone(),
        }
    };
    if wb >= 0.999 {
        return b_aligned.into_owned();
    }
    let wa = 1.0 - wb;
    let lut = srgb_to_lin_f32_lut();
    let mut out = vec![0u8; a.as_raw().len()];
    out.par_chunks_mut(4)
        .zip(a.as_raw().par_chunks_exact(4))
        .zip(b_aligned.as_raw().par_chunks_exact(4))
        .for_each(|((dst, pa), pb)| {
            for c in 0..3 {
                let l = lut[pa[c] as usize] * wa + lut[pb[c] as usize] * wb;
                dst[c] = lin_to_srgb_u8(l);
            }
            dst[3] = (pa[3] as f32 * wa + pb[3] as f32 * wb).round().clamp(0.0, 255.0) as u8;
        });
    RgbaImage::from_raw(a.width(), a.height(), out).unwrap_or_else(|| a.clone())
}

/// Reinhard chroma transfer in YCbCr: preserves AI luminance detail while matching original colors.
pub fn preserve_color(ai: &mut RgbaImage, orig_same_size: &RgbaImage, amount: f32) {
    let k = amount.clamp(0.0, 1.0);
    if k <= 0.005 || ai.dimensions() != orig_same_size.dimensions() {
        return;
    }
    let stats = |img: &RgbaImage| -> (f64, f64, f64, f64) {
        let (sum_cb, sum_cr, sum_cb2, sum_cr2, count) = img
            .as_raw()
            .par_chunks_exact(4)
            .fold(
                || (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0u64),
                |(scb, scr, scb2, scr2, n), p| {
                    if p[3] < 16 {
                        return (scb, scr, scb2, scr2, n);
                    }
                    let r = p[0] as f64;
                    let g = p[1] as f64;
                    let b = p[2] as f64;
                    let cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
                    let cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
                    (scb + cb, scr + cr, scb2 + cb * cb, scr2 + cr * cr, n + 1)
                },
            )
            .reduce(
                || (0.0, 0.0, 0.0, 0.0, 0),
                |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3, a.4 + b.4),
            );
        if count == 0 {
            return (0.0, 1.0, 0.0, 1.0);
        }
        let n = count as f64;
        let m_cb = sum_cb / n;
        let m_cr = sum_cr / n;
        let std_cb = ((sum_cb2 / n - m_cb * m_cb).max(1.0)).sqrt();
        let std_cr = ((sum_cr2 / n - m_cr * m_cr).max(1.0)).sqrt();
        (m_cb, std_cb, m_cr, std_cr)
    };

    let (m_cb_ai, s_cb_ai, m_cr_ai, s_cr_ai) = stats(ai);
    let (m_cb_or, s_cb_or, m_cr_or, s_cr_or) = stats(orig_same_size);
    let r_cb = (s_cb_or / s_cb_ai).clamp(0.5, 2.0);
    let r_cr = (s_cr_or / s_cr_ai).clamp(0.5, 2.0);
    let kf = k as f64;

    ai.as_mut().par_chunks_exact_mut(4).for_each(|p| {
        let r = p[0] as f64;
        let g = p[1] as f64;
        let b = p[2] as f64;
        let y = 0.299 * r + 0.587 * g + 0.114 * b;
        let cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
        let cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
        let target_cb = (cb - m_cb_ai) * r_cb + m_cb_or;
        let target_cr = (cr - m_cr_ai) * r_cr + m_cr_or;
        let ncb = cb + (target_cb - cb) * kf;
        let ncr = cr + (target_cr - cr) * kf;
        p[0] = (y + 1.402 * ncr).round().clamp(0.0, 255.0) as u8;
        p[1] = (y - 0.344136 * ncb - 0.714136 * ncr).round().clamp(0.0, 255.0) as u8;
        p[2] = (y + 1.772 * ncb).round().clamp(0.0, 255.0) as u8;
    });
}

// ---------------------------------------------------------------------------------------------
// Pro Post-Processing Stack: Luma Sharpen, Clarity, Tone, Grain
// ---------------------------------------------------------------------------------------------

fn gaussian_kernel(sigma: f32) -> Vec<f32> {
    let s = sigma.max(0.3);
    let rad = (s * 2.5).ceil() as i32;
    let mut k = Vec::with_capacity((rad * 2 + 1) as usize);
    let mut sum = 0.0f32;
    for i in -rad..=rad {
        let v = (-(i * i) as f32 / (2.0 * s * s)).exp();
        k.push(v);
        sum += v;
    }
    for v in &mut k {
        *v /= sum;
    }
    k
}

fn blur_luma(luma: &[f32], w: usize, h: usize, sigma: f32) -> Vec<f32> {
    let k = gaussian_kernel(sigma);
    let rad = (k.len() / 2) as isize;
    let mut tmp = vec![0.0f32; w * h];
    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let src_row = &luma[y * w..(y + 1) * w];
        for (x, dst) in row.iter_mut().enumerate() {
            let mut acc = 0.0f32;
            for (ki, &kv) in k.iter().enumerate() {
                let sx = (x as isize + ki as isize - rad).clamp(0, w as isize - 1) as usize;
                acc += src_row[sx] * kv;
            }
            *dst = acc;
        }
    });
    let mut out = vec![0.0f32; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, dst) in row.iter_mut().enumerate() {
            let mut acc = 0.0f32;
            for (ki, &kv) in k.iter().enumerate() {
                let sy = (y as isize + ki as isize - rad).clamp(0, h as isize - 1) as usize;
                acc += tmp[sy * w + x] * kv;
            }
            *dst = acc;
        }
    });
    out
}

pub fn apply_crop_and_transform(
    mut img: RgbaImage,
    crop: Option<&CropRect>,
    rotate_deg: u16,
    flip_h: bool,
    flip_v: bool,
) -> RgbaImage {
    if let Some(c) = crop {
        let (w, h) = img.dimensions();
        let x0 = (c.x.clamp(0.0, 0.98) * w as f32).round() as u32;
        let y0 = (c.y.clamp(0.0, 0.98) * h as f32).round() as u32;
        let cw = ((c.w.clamp(0.02, 1.0) * w as f32).round() as u32).max(4).min(w.saturating_sub(x0));
        let ch = ((c.h.clamp(0.02, 1.0) * h as f32).round() as u32).max(4).min(h.saturating_sub(y0));
        if cw >= 4 && ch >= 4 && (x0 > 0 || y0 > 0 || cw < w || ch < h) {
            img = image::imageops::crop_imm(&img, x0, y0, cw, ch).to_image();
        }
    }
    img = match rotate_deg % 360 {
        90 => image::imageops::rotate90(&img),
        180 => image::imageops::rotate180(&img),
        270 => image::imageops::rotate270(&img),
        _ => img,
    };
    if flip_h {
        image::imageops::flip_horizontal_in_place(&mut img);
    }
    if flip_v {
        image::imageops::flip_vertical_in_place(&mut img);
    }
    img
}

/// Computes a 64-bin RGB + Luminance histogram in <2 ms using Rayon.
pub fn compute_histogram(img: &RgbaImage) -> HistogramData {
    let (r, g, b, l) = img
        .as_raw()
        .par_chunks_exact(4)
        .fold(
            || ([0u32; 64], [0u32; 64], [0u32; 64], [0u32; 64]),
            |(mut hr, mut hg, mut hb, mut hl), p| {
                let ri = (p[0] as usize) >> 2;
                let gi = (p[1] as usize) >> 2;
                let bi = (p[2] as usize) >> 2;
                let y = (0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32)
                    .round()
                    .clamp(0.0, 255.0) as usize;
                hr[ri] += 1;
                hg[gi] += 1;
                hb[bi] += 1;
                hl[y >> 2] += 1;
                (hr, hg, hb, hl)
            },
        )
        .reduce(
            || ([0u32; 64], [0u32; 64], [0u32; 64], [0u32; 64]),
            |mut a, b| {
                for i in 0..64 {
                    a.0[i] += b.0[i];
                    a.1[i] += b.1[i];
                    a.2[i] += b.2[i];
                    a.3[i] += b.3[i];
                }
                a
            },
        );
    HistogramData {
        r: r.to_vec(),
        g: g.to_vec(),
        b: b.to_vec(),
        luma: l.to_vec(),
    }
}

/// Chromatic aberration / purple-green fringe cleanup: smooths Cb/Cr chroma around high-contrast edges
/// while preserving exact Y luminance detail.
fn apply_defringe(img: &mut RgbaImage, amount: f32) {
    let k = amount.clamp(0.0, 1.0);
    if k <= 0.005 {
        return;
    }
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w < 3 || h < 3 {
        return;
    }
    let src = img.as_raw().clone();
    img.as_mut().par_chunks_mut(w * 4).enumerate().for_each(|(y, row)| {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        for x in 0..w {
            let ci = (y * w + x) * 4;
            let cr0 = src[ci] as f32;
            let cg0 = src[ci + 1] as f32;
            let cb0 = src[ci + 2] as f32;
            let cy = 0.299 * cr0 + 0.587 * cg0 + 0.114 * cb0;
            let c_cb = -0.168736 * cr0 - 0.331264 * cg0 + 0.5 * cb0;
            let c_cr = 0.5 * cr0 - 0.418688 * cg0 - 0.081312 * cb0;

            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w - 1);
            let mut sum_cb = 0.0f32;
            let mut sum_cr = 0.0f32;
            let mut cnt = 0.0f32;
            let mut min_y = cy;
            let mut max_y = cy;
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let ni = (ny * w + nx) * 4;
                    let nr = src[ni] as f32;
                    let ng = src[ni + 1] as f32;
                    let nb = src[ni + 2] as f32;
                    let ny_l = 0.299 * nr + 0.587 * ng + 0.114 * nb;
                    min_y = min_y.min(ny_l);
                    max_y = max_y.max(ny_l);
                    sum_cb += -0.168736 * nr - 0.331264 * ng + 0.5 * nb;
                    sum_cr += 0.5 * nr - 0.418688 * ng - 0.081312 * nb;
                    cnt += 1.0;
                }
            }
            let edge = ((max_y - min_y) / 64.0).clamp(0.0, 1.0);
            let blend = k * edge;
            if blend > 0.01 {
                let ncb = c_cb + ((sum_cb / cnt) - c_cb) * blend;
                let ncr = c_cr + ((sum_cr / cnt) - c_cr) * blend;
                let pi = x * 4;
                row[pi] = (cy + 1.402 * ncr).round().clamp(0.0, 255.0) as u8;
                row[pi + 1] = (cy - 0.344136 * ncb - 0.714136 * ncr).round().clamp(0.0, 255.0) as u8;
                row[pi + 2] = (cy + 1.772 * ncb).round().clamp(0.0, 255.0) as u8;
            }
        }
    });
}

pub fn apply_post_fx(img: &mut RgbaImage, opts: &FinishOpts) {
    if opts.post_denoise > 0.005 {
        *img = bilateral_denoise(img, opts.post_denoise);
    }
    if opts.defringe > 0.005 {
        apply_defringe(img, opts.defringe);
    }

    let (w, h) = (img.width() as usize, img.height() as usize);
    if w == 0 || h == 0 {
        return;
    }

    let need_sharp = opts.sharpen_amount > 0.005;
    let need_clarity = opts.clarity.abs() > 0.005;
    let need_tone = opts.exposure.abs() > 0.005
        || opts.contrast.abs() > 0.005
        || opts.shadows.abs() > 0.005
        || opts.highlights.abs() > 0.005
        || opts.vibrance.abs() > 0.005
        || opts.warmth.abs() > 0.005;
    let need_grain = opts.grain > 0.005;

    if !need_sharp && !need_clarity && !need_tone && !need_grain {
        return;
    }

    let luma: Vec<f32> = if need_sharp || need_clarity {
        img.as_raw()
            .par_chunks_exact(4)
            .map(|p| 0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32)
            .collect()
    } else {
        Vec::new()
    };

    let sharp_blur = if need_sharp {
        Some(blur_luma(&luma, w, h, opts.sharpen_radius.clamp(0.3, 3.0)))
    } else {
        None
    };
    let clarity_blur = if need_clarity {
        Some(blur_luma(&luma, w, h, 5.5))
    } else {
        None
    };

    let sharp_k = opts.sharpen_amount.clamp(0.0, 1.5) * 1.65;
    let thresh = opts.sharpen_threshold as f32;
    let clarity_k = opts.clarity.clamp(-0.5, 1.0) * 0.75;
    let exp_mul = 2.0f32.powf(opts.exposure.clamp(-1.0, 1.0));
    let contrast_k = 1.0 + opts.contrast.clamp(-0.5, 0.5);
    let shad_k = opts.shadows.clamp(-0.5, 0.5) * 70.0;
    let high_k = opts.highlights.clamp(-0.5, 0.5) * 70.0;
    let vib_k = opts.vibrance.clamp(-0.5, 0.5);
    let warm_k = opts.warmth.clamp(-0.5, 0.5) * 24.0;
    let grain_amp = opts.grain.clamp(0.0, 1.0) * 26.0;

    img.as_mut().par_chunks_mut(w * 4).enumerate().for_each(|(y, row)| {
        for x in 0..w {
            let idx = y * w + x;
            let pi = x * 4;
            let mut r = row[pi] as f32;
            let mut g = row[pi + 1] as f32;
            let mut b = row[pi + 2] as f32;

            // Luma-only sharpening + clarity
            let mut delta_y = 0.0f32;
            if let Some(ref sb) = sharp_blur {
                let d = luma[idx] - sb[idx];
                if d.abs() > thresh {
                    let sign = if d >= 0.0 { 1.0 } else { -1.0 };
                    delta_y += (d - sign * thresh) * sharp_k;
                }
            }
            if let Some(ref cb) = clarity_blur {
                let d = luma[idx] - cb[idx];
                delta_y += d * clarity_k;
            }
            if delta_y != 0.0 {
                r += delta_y;
                g += delta_y;
                b += delta_y;
            }

            // Exposure + Contrast + Warmth + Vibrance
            if need_tone {
                if (exp_mul - 1.0).abs() > 0.001 {
                    r *= exp_mul;
                    g *= exp_mul;
                    b *= exp_mul;
                }
                if (contrast_k - 1.0).abs() > 0.001 {
                    r = (r - 127.5) * contrast_k + 127.5;
                    g = (g - 127.5) * contrast_k + 127.5;
                    b = (b - 127.5) * contrast_k + 127.5;
                }
                if shad_k.abs() > 0.05 || high_k.abs() > 0.05 {
                    let lum_n = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0).clamp(0.0, 1.0);
                    let w_shad = (1.0 - lum_n).powi(2);
                    let w_high = lum_n.powi(2);
                    let delta = shad_k * w_shad + high_k * w_high;
                    r += delta;
                    g += delta;
                    b += delta;
                }
                if warm_k.abs() > 0.01 {
                    r += warm_k;
                    g += warm_k * 0.25;
                    b -= warm_k;
                }
                if vib_k.abs() > 0.001 {
                    let max_c = r.max(g).max(b);
                    let min_c = r.min(g).min(b);
                    let avg = (r + g + b) * 0.333333;
                    let sat = (max_c - min_c) / 255.0;
                    // Vibrance boosts muted tones more than already-saturated tones
                    let scale = 1.0 + vib_k * (1.0 - sat);
                    r = avg + (r - avg) * scale;
                    g = avg + (g - avg) * scale;
                    b = avg + (b - avg) * scale;
                }
            }

            // Organic midtone-weighted monochrome grain
            if need_grain {
                let mut hval = (x as u32).wrapping_mul(374761393) ^ (y as u32).wrapping_mul(668265263);
                hval = (hval ^ (hval >> 13)).wrapping_mul(1274126177);
                let u1 = ((hval & 0xFFFF) as f32 / 65535.0) - 0.5;
                let u2 = (((hval >> 16) & 0xFFFF) as f32 / 65535.0) - 0.5;
                let n = u1 + u2; // triangular distribution in [-1, 1]
                let lum = ((r + g + b) / (3.0 * 255.0)).clamp(0.0, 1.0);
                let weight = (4.0 * lum * (1.0 - lum)).max(0.15);
                let gdelta = n * grain_amp * weight;
                r += gdelta;
                g += gdelta;
                b += gdelta;
            }

            row[pi] = r.round().clamp(0.0, 255.0) as u8;
            row[pi + 1] = g.round().clamp(0.0, 255.0) as u8;
            row[pi + 2] = b.round().clamp(0.0, 255.0) as u8;
        }
    });
}

// ---------------------------------------------------------------------------------------------
// Perceptual Difference Heatmap
// ---------------------------------------------------------------------------------------------

pub fn diff_heatmap(before: &RgbaImage, after: &RgbaImage) -> RgbaImage {
    let (w, h) = after.dimensions();
    let base = if before.dimensions() == (w, h) {
        std::borrow::Cow::Borrowed(before)
    } else {
        std::borrow::Cow::Owned(resize_linear(before, w, h, "lanczos3").unwrap_or_else(|_| after.clone()))
    };
    let mut out = vec![0u8; (w as usize) * (h as usize) * 4];
    out.par_chunks_mut(4)
        .zip(base.as_raw().par_chunks_exact(4))
        .zip(after.as_raw().par_chunks_exact(4))
        .for_each(|((dst, pb), pa)| {
            let dr = (pa[0] as f32 - pb[0] as f32).abs();
            let dg = (pa[1] as f32 - pb[1] as f32).abs();
            let db = (pa[2] as f32 - pb[2] as f32).abs();
            let diff = ((dr * 0.3 + dg * 0.59 + db * 0.11) * 5.0 / 255.0).clamp(0.0, 1.0);
            let bg = (0.299 * pb[0] as f32 + 0.587 * pb[1] as f32 + 0.114 * pb[2] as f32) * 0.25;
            // Deep indigo -> electric blue -> violet -> warm gold
            let (hr, hg, hb) = if diff < 0.35 {
                let t = diff / 0.35;
                (bg + t * 55.0, bg + t * 120.0, bg + t * 235.0)
            } else if diff < 0.7 {
                let t = (diff - 0.35) / 0.35;
                (bg + 55.0 + t * 145.0, bg + 120.0 - t * 30.0, bg + 235.0 + t * 20.0)
            } else {
                let t = (diff - 0.7) / 0.3;
                (200.0 + t * 55.0, 90.0 + t * 135.0, 255.0 - t * 165.0)
            };
            dst[0] = hr.round().clamp(0.0, 255.0) as u8;
            dst[1] = hg.round().clamp(0.0, 255.0) as u8;
            dst[2] = hb.round().clamp(0.0, 255.0) as u8;
            dst[3] = pa[3];
        });
    RgbaImage::from_raw(w, h, out).unwrap_or_else(|| after.clone())
}

// ---------------------------------------------------------------------------------------------
// Multi-Format Export + EXIF/ICC Metadata Preservation
// ---------------------------------------------------------------------------------------------

struct ExtractedMeta {
    icc: Option<Bytes>,
    exif: Option<Bytes>,
}

fn read_source_meta(src: &Path) -> Option<ExtractedMeta> {
    let raw = std::fs::read(src).ok()?;
    let bytes = Bytes::from(raw);
    let dyn_img = img_parts::DynImage::from_bytes(bytes).ok()??;
    let icc = dyn_img.icc_profile();
    let mut exif = dyn_img.exif();
    if let Some(ref mut ex) = exif {
        let mut v = ex.to_vec();
        reset_tiff_orientation_to_1(&mut v);
        *ex = Bytes::from(v);
    }
    if icc.is_none() && exif.is_none() {
        return None;
    }
    Some(ExtractedMeta { icc, exif })
}

/// Resets TIFF IFD0 Orientation tag (0x0112) in raw EXIF bytes to 1 (upright) so viewers
/// don't rotate an already-upright upscaled image a second time.
fn reset_tiff_orientation_to_1(buf: &mut [u8]) {
    let start = if buf.starts_with(b"Exif\0\0") { 6 } else { 0 };
    if buf.len() < start + 8 {
        return;
    }
    let tiff = &mut buf[start..];
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let r16 = |b: &[u8]| if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) };
    let r32 = |b: &[u8]| {
        if le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };
    if r16(&tiff[2..4]) != 42 {
        return;
    }
    let ifd0 = r32(&tiff[4..8]) as usize;
    if ifd0 + 2 > tiff.len() {
        return;
    }
    let count = r16(&tiff[ifd0..ifd0 + 2]) as usize;
    for i in 0..count {
        let off = ifd0 + 2 + i * 12;
        if off + 12 > tiff.len() {
            break;
        }
        let tag = r16(&tiff[off..off + 2]);
        if tag == 0x0112 {
            // Type 3 (SHORT), count 1 -> value is in bytes [off+8..off+10]
            if r16(&tiff[off + 2..off + 4]) == 3 {
                let one = if le { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
                tiff[off + 8] = one[0];
                tiff[off + 9] = one[1];
            }
            break;
        }
    }
}

/// Applies a selective brush mask (white = keep AI, black = restore classic original) in linear light.
pub fn apply_brush_mask(orig_target: &RgbaImage, ai_img: &RgbaImage, mask_png_b64: &str) -> AppResult<RgbaImage> {
    let clean = mask_png_b64
        .trim()
        .strip_prefix("data:image/png;base64,")
        .or_else(|| mask_png_b64.trim().strip_prefix("data:image/webp;base64,"))
        .unwrap_or(mask_png_b64.trim());
    if clean.is_empty() {
        return Ok(ai_img.clone());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean)
        .map_err(|e| AppError::Msg(format!("Invalid mask encoding: {e}")))?;
    let mask_rgba = image::load_from_memory(&bytes)?.to_rgba8();
    let resized_mask = resize_linear(&mask_rgba, ai_img.width(), ai_img.height(), "bilinear")?;
    let lut = srgb_to_lin_f32_lut();
    let mut out = vec![0u8; ai_img.as_raw().len()];
    out.par_chunks_mut(4)
        .zip(orig_target.as_raw().par_chunks_exact(4))
        .zip(ai_img.as_raw().par_chunks_exact(4))
        .zip(resized_mask.as_raw().par_chunks_exact(4))
        .for_each(|(((dst, po), pa), pm)| {
            // Use luminance (or red channel) of grayscale mask
            let w_ai = (pm[0] as f32 / 255.0).clamp(0.0, 1.0);
            let w_or = 1.0 - w_ai;
            for c in 0..3 {
                let l = lut[po[c] as usize] * w_or + lut[pa[c] as usize] * w_ai;
                dst[c] = lin_to_srgb_u8(l);
            }
            dst[3] = (po[3] as f32 * w_or + pa[3] as f32 * w_ai).round().clamp(0.0, 255.0) as u8;
        });
    RgbaImage::from_raw(ai_img.width(), ai_img.height(), out).ok_or_else(|| AppError::Msg("Mask blend mismatch".into()))
}

/// Renders a Cozy-Night styled Before/After comparison PNG ("split" or "sbs").
pub fn render_comparison_sheet(before: &RgbaImage, after: &RgbaImage, style: &str) -> AppResult<RgbaImage> {
    let (aw, ah) = after.dimensions();
    let max_cell_w = 1920u32;
    let scale = if aw > max_cell_w { max_cell_w as f64 / aw as f64 } else { 1.0 };
    let cw = ((aw as f64 * scale).round() as u32).max(64);
    let ch = ((ah as f64 * scale).round() as u32).max(64);

    let b_fit = resize_linear(before, cw, ch, "lanczos3")?;
    let a_fit = resize_linear(after, cw, ch, "lanczos3")?;

    let pad = 20u32;
    let gap = if style == "sbs" { 12u32 } else { 0u32 };
    let out_w = if style == "sbs" { cw * 2 + pad * 2 + gap } else { cw + pad * 2 };
    let out_h = ch + pad * 2;
    let mut canvas = RgbaImage::from_pixel(out_w, out_h, image::Rgba([10, 13, 28, 255]));

    // Subtle accent border around frame
    let accent = image::Rgba([79, 140, 255, 255]);
    if style == "sbs" {
        image::imageops::overlay(&mut canvas, &b_fit, pad as i64, pad as i64);
        image::imageops::overlay(&mut canvas, &a_fit, (pad + cw + gap) as i64, pad as i64);
        for y in pad..pad + ch {
            canvas.put_pixel(pad + cw + gap / 2, y, accent);
        }
    } else {
        let mid = cw / 2;
        image::imageops::overlay(&mut canvas, &a_fit, pad as i64, pad as i64);
        let left_half = image::imageops::crop_imm(&b_fit, 0, 0, mid, ch).to_image();
        image::imageops::overlay(&mut canvas, &left_half, pad as i64, pad as i64);
        for y in pad..pad + ch {
            for dx in 0..3 {
                canvas.put_pixel((pad + mid + dx).min(out_w - 1), y, image::Rgba([236, 239, 253, 255]));
            }
        }
    }
    // Outer thin accent hairline
    for x in (pad - 2)..(out_w - pad + 2) {
        canvas.put_pixel(x, pad - 2, accent);
        canvas.put_pixel(x, out_h - pad + 1, accent);
    }
    Ok(canvas)
}

fn encode_image_bytes(
    img: &RgbaImage,
    format: &str,
    q: u8,
    webp_lossless: bool,
    png_compression: &str,
    png_16bit: bool,
) -> AppResult<Vec<u8>> {
    let alpha = has_alpha(img);
    let mut encoded: Vec<u8> = Vec::new();
    match format {
        "jpg" | "jpeg" => {
            let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
            let mut cur = std::io::Cursor::new(&mut encoded);
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut cur, q).encode_image(&rgb)?;
        }
        "webp" => {
            if alpha {
                let encoder = webp::Encoder::from_rgba(img.as_raw(), img.width(), img.height());
                let mem = if webp_lossless { encoder.encode_lossless() } else { encoder.encode(q as f32) };
                encoded = mem.to_vec();
            } else {
                let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
                let encoder = webp::Encoder::from_rgb(rgb.as_raw(), img.width(), img.height());
                let mem = if webp_lossless { encoder.encode_lossless() } else { encoder.encode(q as f32) };
                encoded = mem.to_vec();
            }
        }
        "avif" => {
            let pixels: Vec<rgb::RGBA8> = img
                .as_raw()
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| rgb::RGBA8::new(p[0], p[1], p[2], p[3]))
                .collect();
            let res = ravif::Encoder::new()
                .with_quality(q as f32)
                .with_speed(6)
                .encode_rgba(ravif::Img::new(&pixels, img.width() as usize, img.height() as usize))
                .map_err(|e| AppError::Msg(format!("AVIF encoding failed: {e}")))?;
            encoded = res.avif_file;
        }
        "tiff" => {
            let mut cur = std::io::Cursor::new(&mut encoded);
            if alpha {
                img.write_to(&mut cur, image::ImageFormat::Tiff)?;
            } else {
                DynamicImage::ImageRgba8(img.clone())
                    .to_rgb8()
                    .write_to(&mut cur, image::ImageFormat::Tiff)?;
            }
        }
        "bmp" => {
            let mut cur = std::io::Cursor::new(&mut encoded);
            if alpha {
                img.write_to(&mut cur, image::ImageFormat::Bmp)?;
            } else {
                DynamicImage::ImageRgba8(img.clone())
                    .to_rgb8()
                    .write_to(&mut cur, image::ImageFormat::Bmp)?;
            }
        }
        "ico" => {
            let mut frames = Vec::new();
            for sz in [256u32, 128, 64, 48, 32, 16] {
                let scaled = resize_linear(img, sz, sz, "lanczos3")?;
                let frame = IcoFrame::as_png(scaled.as_raw(), sz, sz, image::ExtendedColorType::Rgba8)
                    .map_err(|e| AppError::Msg(format!("ICO frame error: {e}")))?;
                frames.push(frame);
            }
            let mut cur = std::io::Cursor::new(&mut encoded);
            IcoEncoder::new(&mut cur)
                .encode_images(&frames)
                .map_err(|e| AppError::Msg(format!("ICO encoding failed: {e}")))?;
        }
        _ => {
            let comp = match png_compression {
                "max" => image::codecs::png::CompressionType::Best,
                "balanced" => image::codecs::png::CompressionType::Default,
                _ => image::codecs::png::CompressionType::Fast,
            };
            let mut cur = std::io::Cursor::new(&mut encoded);
            let enc = image::codecs::png::PngEncoder::new_with_quality(&mut cur, comp, image::codecs::png::FilterType::Adaptive);
            if png_16bit {
                if alpha {
                    let buf16: Vec<u16> = img.as_raw().iter().map(|&v| (v as u16) * 257).collect();
                    let img16 = image::ImageBuffer::<image::Rgba<u16>, Vec<u16>>::from_raw(img.width(), img.height(), buf16)
                        .ok_or_else(|| AppError::Msg("16-bit PNG buffer error".into()))?;
                    img16.write_with_encoder(enc)?;
                } else {
                    let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
                    let buf16: Vec<u16> = rgb.as_raw().iter().map(|&v| (v as u16) * 257).collect();
                    let img16 = image::ImageBuffer::<image::Rgb<u16>, Vec<u16>>::from_raw(img.width(), img.height(), buf16)
                        .ok_or_else(|| AppError::Msg("16-bit PNG buffer error".into()))?;
                    img16.write_with_encoder(enc)?;
                }
            } else if alpha {
                img.write_with_encoder(enc)?;
            } else {
                DynamicImage::ImageRgba8(img.clone()).to_rgb8().write_with_encoder(enc)?;
            }
        }
    }
    Ok(encoded)
}

#[allow(clippy::too_many_arguments)]
pub fn save_encoded(
    img: &RgbaImage,
    path: &Path,
    format: &str,
    quality: u8,
    webp_lossless: bool,
    png_compression: &str,
    png_16bit: bool,
    max_file_size_kb: Option<u32>,
    metadata_src: Option<&Path>,
) -> AppResult<()> {
    let q_max = quality.clamp(35, 100);
    let mut encoded = encode_image_bytes(img, format, q_max, webp_lossless, png_compression, png_16bit)?;

    let cached_meta = metadata_src.and_then(read_source_meta);
    let meta_overhead = cached_meta
        .as_ref()
        .map(|m| m.icc.as_ref().map_or(0, |b| b.len()) + m.exif.as_ref().map_or(0, |b| b.len()) + 64)
        .unwrap_or(0);

    // Binary search quality when a max file size target (KB) is set on lossy formats
    if let Some(kb) = max_file_size_kb.filter(|&k| k > 0) {
        let raw_cap = (kb as usize) * 1024;
        let target_bytes = raw_cap.saturating_sub(meta_overhead).max((16 * 1024).min(raw_cap));
        let is_lossy_cap = matches!(format, "jpg" | "jpeg" | "avif") || (format == "webp" && !webp_lossless);
        if is_lossy_cap && encoded.len() > target_bytes {
            let mut lo = 35u8;
            let mut hi = q_max;
            let mut best = encode_image_bytes(img, format, lo, false, png_compression, false)?;
            for _ in 0..6 {
                if lo >= hi {
                    break;
                }
                let mid = lo + (hi - lo).div_ceil(2);
                let cand = encode_image_bytes(img, format, mid, false, png_compression, false)?;
                if cand.len() <= target_bytes {
                    best = cand;
                    lo = mid;
                } else {
                    hi = mid.saturating_sub(1);
                }
            }
            encoded = best;
        }
    }

    write_with_meta(&encoded, path, format, cached_meta)
}

fn write_with_meta(encoded: &[u8], path: &Path, format: &str, meta_opt: Option<ExtractedMeta>) -> AppResult<()> {
    let mut final_bytes: Option<Vec<u8>> = None;
    if let Some(meta) = meta_opt {
        let raw = Bytes::from(encoded.to_vec());
        match format {
            "jpg" | "jpeg" => {
                if let Ok(mut jpg) = Jpeg::from_bytes(raw) {
                    if let Some(icc) = meta.icc {
                        jpg.set_icc_profile(Some(icc));
                    }
                    if let Some(exif) = meta.exif {
                        jpg.set_exif(Some(exif));
                    }
                    let mut out = Vec::new();
                    if jpg.encoder().write_to(&mut out).is_ok() {
                        final_bytes = Some(out);
                    }
                }
            }
            "png" => {
                if let Ok(mut png) = Png::from_bytes(raw) {
                    if let Some(icc) = meta.icc {
                        png.set_icc_profile(Some(icc));
                    }
                    if let Some(exif) = meta.exif {
                        png.set_exif(Some(exif));
                    }
                    let mut out = Vec::new();
                    if png.encoder().write_to(&mut out).is_ok() {
                        final_bytes = Some(out);
                    }
                }
            }
            "webp" => {
                if let Ok(mut wp) = PartsWebP::from_bytes(raw) {
                    if let Some(icc) = meta.icc {
                        wp.set_icc_profile(Some(icc));
                    }
                    if let Some(exif) = meta.exif {
                        wp.set_exif(Some(exif));
                    }
                    let mut out = Vec::new();
                    if wp.encoder().write_to(&mut out).is_ok() {
                        final_bytes = Some(out);
                    }
                }
            }
            _ => {}
        }
    }

    let mut file = BufWriter::new(std::fs::File::create(path)?);
    file.write_all(final_bytes.as_deref().unwrap_or(encoded))?;
    file.flush()?;
    Ok(())
}

pub fn save_fast_png(img: &RgbaImage, path: &Path) -> AppResult<()> {
    let file = BufWriter::new(std::fs::File::create(path)?);
    let enc = image::codecs::png::PngEncoder::new_with_quality(
        file,
        image::codecs::png::CompressionType::Fast,
        image::codecs::png::FilterType::Adaptive,
    );
    if has_alpha(img) {
        img.write_with_encoder(enc)?;
    } else {
        DynamicImage::ImageRgba8(img.clone()).to_rgb8().write_with_encoder(enc)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srgb_linear_roundtrip_accuracy() {
        let to_lin = srgb_to_lin_u16_lut();
        let to_srgb = lin_u16_to_srgb_lut();
        for (v, &lin) in to_lin.iter().enumerate() {
            let back = to_srgb[lin as usize];
            assert!((back as i32 - v as i32).abs() <= 1, "mismatch at {v}: got {back}");
        }
    }

    #[test]
    fn linear_blend_matches_gamma_light() {
        let a = RgbaImage::from_pixel(2, 2, Rgba([0, 0, 0, 255]));
        let b = RgbaImage::from_pixel(2, 2, Rgba([255, 255, 255, 255]));
        let mid = blend_linear(&a, &b, 0.5);
        // 0.5 in linear light is ~188 in sRGB (physically half luminance, vs 128 in naive gamma)
        let v = mid.get_pixel(0, 0)[0];
        assert!((184..=192).contains(&v), "expected linear midpoint ~188, got {v}");
    }

    #[test]
    fn alpha_edge_bleed_fills_transparent_neighbors_without_changing_alpha() {
        let mut img = RgbaImage::from_pixel(4, 4, Rgba([0, 0, 0, 0]));
        img.put_pixel(1, 1, Rgba([200, 80, 40, 255]));
        bleed_alpha_edges(&mut img, 2);
        assert_eq!(img.get_pixel(2, 1)[3], 0, "alpha must remain 0");
        assert_eq!(img.get_pixel(2, 1)[0], 200, "neighbor should inherit red");
        assert_eq!(img.get_pixel(3, 1)[3], 0);
        assert_eq!(img.get_pixel(3, 1)[0], 200, "2nd hop should bleed");
    }

    #[test]
    fn post_fx_sharpen_clarity_grain_and_color_preserve() {
        let mut img = RgbaImage::from_fn(32, 32, |x, y| {
            let v = if x > 16 { 180 } else { 70 };
            Rgba([v, (v as u16 + (y as u16 % 10)).min(255) as u8, 120, 255])
        });
        let orig = RgbaImage::from_fn(32, 32, |x, _| {
            let v = if x > 16 { 180 } else { 70 };
            Rgba([v, 100, 200, 255])
        });
        preserve_color(&mut img, &orig, 1.0);
        let opts = FinishOpts {
            sharpen_amount: 0.4,
            clarity: 0.25,
            defringe: 0.5,
            shadows: 0.2,
            highlights: -0.1,
            grain: 0.15,
            vibrance: 0.1,
            warmth: 0.05,
            ..Default::default()
        };
        apply_post_fx(&mut img, &opts);
        assert_eq!(img.dimensions(), (32, 32));
        let hist = compute_histogram(&img);
        assert_eq!(hist.luma.len(), 64);
        assert_eq!(hist.luma.iter().sum::<u32>(), 32 * 32);
        let diff = diff_heatmap(&orig, &img);
        assert_eq!(diff.dimensions(), (32, 32));
    }

    #[test]
    fn crop_transform_16bit_png_and_ico() {
        let img = RgbaImage::from_fn(40, 20, |x, y| Rgba([((x * 6) % 255) as u8, ((y * 10) % 255) as u8, 180, 255]));
        let cropped = apply_crop_and_transform(
            img,
            Some(&CropRect { x: 0.25, y: 0.0, w: 0.5, h: 1.0 }),
            90,
            true,
            false,
        );
        assert_eq!(cropped.dimensions(), (20, 20));
        let wd = std::env::temp_dir().join(format!("magick-fmt-test-{}", crate::db::new_id()));
        std::fs::create_dir_all(&wd).unwrap();
        let p16 = wd.join("out16.png");
        save_encoded(&cropped, &p16, "png", 95, false, "fast", true, None, None).unwrap();
        assert!(p16.is_file() && std::fs::metadata(&p16).unwrap().len() > 100);
        let pico = wd.join("out.ico");
        save_encoded(&cropped, &pico, "ico", 95, false, "fast", false, None, None).unwrap();
        assert!(pico.is_file() && std::fs::metadata(&pico).unwrap().len() > 500);
        let _ = std::fs::remove_dir_all(&wd);
    }

    #[test]
    fn brush_mask_max_size_and_comparison_sheet() {
        let orig = RgbaImage::from_pixel(16, 16, Rgba([0, 0, 0, 255]));
        let ai = RgbaImage::from_pixel(16, 16, Rgba([255, 255, 255, 255]));
        let mask_img = RgbaImage::from_fn(16, 16, |x, _| {
            if x < 8 { Rgba([0, 0, 0, 255]) } else { Rgba([255, 255, 255, 255]) }
        });
        let mut png_buf = Vec::new();
        mask_img.write_to(&mut std::io::Cursor::new(&mut png_buf), image::ImageFormat::Png).unwrap();
        let b64 = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png_buf));
        let blended = apply_brush_mask(&orig, &ai, &b64).unwrap();
        assert_eq!(blended.get_pixel(2, 2)[0], 0);
        assert_eq!(blended.get_pixel(12, 2)[0], 255);

        let sheet_sbs = render_comparison_sheet(&orig, &ai, "sbs").unwrap();
        assert_eq!(sheet_sbs.dimensions(), (64 * 2 + 40 + 12, 64 + 40));
        let sheet_split = render_comparison_sheet(&orig, &ai, "split").unwrap();
        assert_eq!(sheet_split.dimensions(), (64 + 40, 64 + 40));

        // Max file size cap test on noisy 256x256 JPG
        let noisy = RgbaImage::from_fn(256, 256, |x, y| {
            Rgba([(((x * 13) ^ (y * 7)) % 255) as u8, ((x * 5 + y * 19) % 255) as u8, ((x ^ (y * 11)) % 255) as u8, 255])
        });
        let wd = std::env::temp_dir().join(format!("magick-cap-test-{}", crate::db::new_id()));
        std::fs::create_dir_all(&wd).unwrap();
        let uncapped = wd.join("uncapped.jpg");
        save_encoded(&noisy, &uncapped, "jpg", 98, false, "fast", false, None, None).unwrap();
        let uncapped_sz = std::fs::metadata(&uncapped).unwrap().len();
        let capped = wd.join("capped.jpg");
        save_encoded(&noisy, &capped, "jpg", 98, false, "fast", false, Some(32), None).unwrap();
        let sz = std::fs::metadata(&capped).unwrap().len();
        assert!(uncapped_sz > 32 * 1024 && sz <= 32 * 1024, "expected uncapped ({uncapped_sz}) > 32 KB and capped ({sz}) <= 32 KB");
        let _ = std::fs::remove_dir_all(&wd);
    }
}
