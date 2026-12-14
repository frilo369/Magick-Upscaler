//! Animated GIF decoding, per-frame AI upscaling support, and animated GIF re-encoding.

use crate::error::{fail, AppError, AppResult};
use image::codecs::gif::{GifDecoder, GifEncoder, Repeat};
use image::{AnimationDecoder, Delay, Frame, RgbaImage};
use std::io::BufReader;
use std::path::Path;

pub const MAX_ANIM_FRAMES: usize = 300;

pub fn probe_gif_frames(path: &Path) -> u32 {
    if crate::state::ext_of(path) != "gif" {
        return 1;
    }
    let Ok(f) = std::fs::File::open(path) else {
        return 1;
    };
    let Ok(dec) = GifDecoder::new(BufReader::new(f)) else {
        return 1;
    };
    let count = dec.into_frames().take(MAX_ANIM_FRAMES + 1).count();
    count.max(1) as u32
}

pub fn decode_gif_frames(path: &Path) -> AppResult<Vec<(RgbaImage, Delay)>> {
    let f = std::fs::File::open(path)?;
    let dec = GifDecoder::new(BufReader::new(f))?;
    let mut frames = Vec::new();
    for item in dec.into_frames() {
        let frame = item?;
        let delay = frame.delay();
        let img = frame.into_buffer();
        frames.push((img, delay));
        if frames.len() > MAX_ANIM_FRAMES {
            return fail(format!(
                "Animated GIF has more than {MAX_ANIM_FRAMES} frames. Trim it or export as a single frame."
            ));
        }
    }
    if frames.is_empty() {
        return fail("GIF contains no readable frames.");
    }
    Ok(frames)
}

pub fn encode_gif_frames(frames: Vec<(RgbaImage, Delay)>, path: &Path, speed: i32) -> AppResult<()> {
    let file = std::fs::File::create(path)?;
    let mut enc = GifEncoder::new_with_speed(file, speed.clamp(1, 30));
    enc.set_repeat(Repeat::Infinite)
        .map_err(|e| AppError::Msg(format!("GIF repeat error: {e}")))?;
    let wrapped: Vec<Frame> = frames
        .into_iter()
        .map(|(img, delay)| Frame::from_parts(img, 0, 0, delay))
        .collect();
    enc.encode_frames(wrapped.into_iter())
        .map_err(|e| AppError::Msg(format!("GIF encoding error: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn gif_animation_roundtrip() {
        let wd = std::env::temp_dir().join(format!("magick-gif-test-{}", crate::db::new_id()));
        std::fs::create_dir_all(&wd).unwrap();
        let p = wd.join("anim.gif");
        let f1 = RgbaImage::from_pixel(16, 16, Rgba([255, 40, 80, 255]));
        let f2 = RgbaImage::from_pixel(16, 16, Rgba([40, 140, 255, 255]));
        encode_gif_frames(
            vec![
                (f1, Delay::from_numer_denom_ms(100, 1)),
                (f2, Delay::from_numer_denom_ms(120, 1)),
            ],
            &p,
            10,
        )
        .unwrap();
        assert_eq!(probe_gif_frames(&p), 2);
        let decoded = decode_gif_frames(&p).unwrap();
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].0.dimensions(), (16, 16));
        let _ = std::fs::remove_dir_all(&wd);
    }
}
