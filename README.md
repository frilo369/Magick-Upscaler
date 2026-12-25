<div align="center">

<img src="src/assets/logo.png" width="88" alt="Magick Upscaler logo" />

# Magick Upscaler

**Upscale images on Windows with 14 local AI models. Compare results, mask individual areas and export without uploading a photo.**

[![Version](https://img.shields.io/badge/version-3.2.0-4f8cff?style=flat-square)](https://github.com/frilo369/Magick-Upscaler/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-1b2244?style=flat-square)](https://github.com/frilo369/Magick-Upscaler/releases/latest)
[![Offline](https://img.shields.io/badge/100%25%20Offline-Zero%20Cloud%20%2F%20No%20Accounts-34d399?style=flat-square)](#why-magick-upscaler)
[![License](https://img.shields.io/badge/license-MIT-8b5cf6?style=flat-square)](LICENSE)

### [⬇ Download Windows Setup (`Magick.Upscaler_3.2.0_x64-setup.exe`)](https://github.com/frilo369/Magick-Upscaler/releases/latest)

</div>

<p align="center">
  <img src="docs/images/studio-split.png" alt="Magick Upscaler Studio — Split Before/After Comparison, Quality Telemetry, and Live Linear-Light Finishing" width="100%" />
</p>

---

## Why Magick Upscaler?

The React and TypeScript editor sends jobs to a Rust backend through Tauri. The backend runs inference locally using NCNN and Vulkan.

| What can go wrong? | How the app handles it |
| --- | --- |
| An export points to the original image | [Output path tests](src-tauri/src/upscale.rs#L2069-L2080) check that overwrite mode reserves a different name. |
| A user cancels during inference | The [job manager](src-tauri/src/engine.rs#L176-L252) tracks each child process and stops it on cancellation. |
| Multiple passes yield the wrong size | The [GPU integration test](src-tauri/src/upscale.rs#L1919) runs generated images through the models and checks the final dimensions and transparency. |

## Editing and export

- **14 Bundled Offline AI Models** — `4xNomos8kSC`, `ultrasharp-4x`, `remacri-4x`, `uniscale_restore`, `4x_NMKD-Siax_200k`, `4xLSDIRplusC`, `high-fidelity-4x`, `ultramix-balanced-4x`, `realesrgan-x4plus`, `4xHFA2k`, `digital-art-4x`, `realesrgan-x4plus-anime`, `upscayl-lite-4x`, and `realesr-animevideov3-x2`, plus custom NCNN `.param`/`.bin` import & live GPU benchmarking.
- **2-Stage Sequential Chaining & Linear Blending** — Restore compression/blur first at `1×` or `2×` (e.g. `UniScale Restore → Nomos 8K`), blend dual models in linear light, or trigger Multi-Pass AI for `6×`–`8×` outputs.
- **Magick Auto CV Analyzer** — Fast pure-Rust source inspection classifies photos, compressed JPEGs, digital art, anime, pixel art, and transparent cutouts, auto-picking models, pre-denoise, and finishing balance.
- **Interactive Brush Masking (`M`) & Live Finishing** — Paint over regions to keep original pixels (`Erase AI` / `Paint AI`), and adjust AI Strength, Color Fidelity Lock, Luma Sharpen, Clarity, Defringe, Tone, and Grain instantaneously without re-running the GPU.
- **Objective Quality Telemetry & Comparison Cards** — Live `Detail %`, `Fidelity %`, and `ΔColor` readouts alongside one-click Split and Side-by-Side Before/After PNG export or clipboard copy.
- **Complete Export & Animated GIF Support** — `PNG` (including 16-bit studio depth), `JPG`, `WebP` (lossless/lossy), `AVIF`, `TIFF`, multi-frame animated `GIF`, multi-size Windows `ICO`, Discord (`8 MB`) / Web (`2 MB`) auto-quality size caps, EXIF/ICC preservation, and subfolder tree mirroring.
- **Native Windows Integration** — Clean frameless GUI app (no background CMD window), optional Explorer right-click menu, auto-upscaling Watch Folder, System Tray minimize, global `Ctrl+Alt+U` clipboard upscale shortcut, and non-destructive Recycle Bin Reverse.

---

## Interface Showcase

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/studio-chain-mask.png" alt="2-Stage Sequential Chaining and Brush Masking" />
      <p align="center"><sub><b>Sequential 2-Stage Chaining & Brush Masking (M)</b> — Combine restoration & detail models and mask specific areas selectively.</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/model-arena.png" alt="Synced Model Arena" />
      <p align="center"><sub><b>Synced Model Arena</b> — Inspect multiple models side-by-side on the same zoomed ROI with perceptual detail heatmaps.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/models-hub.png" alt="14 Offline AI Models Hub" />
      <p align="center"><sub><b>Neural Models Hub</b> — 14 local NCNN Vulkan models ready offline, plus GPU speed benchmarks & custom model import.</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/settings-theme.png" alt="Cozy Night Theme and Windows Integration Settings" />
      <p align="center"><sub><b>Theme, GPU & Windows Integration</b> — Customize accents, glass opacity, VRAM tile size, System Tray, Watch Folder, and Explorer menu.</sub></p>
    </td>
  </tr>
</table>

---

## Bundled Offline Models

| Category | Models | Best For |
|---|---|---|
| **Photo** | `Nomos 8K`, `Remacri Natural`, `High Fidelity` | Natural photography, portraits, skin/fabric texture, print |
| **Restore** | `UniScale Restore`, `NMKD Siax`, `LSDIR Plus C` | Compressed JPEGs, blurry screenshots, 2-stage chain Stage 1 |
| **Universal** | `UltraSharp 4×`, `UltraMix Balanced`, `Real-ESRGAN Plus` | Game captures, wallpapers, AI renders, mixed media |
| **Anime & Art** | `HFA2k Anime`, `Digital Art 4×`, `Lineart & Cel` | Cel illustration, manga, paintings, transparent logos |
| **Fast** | `Lite 4× (Fast)`, `Turbo 2× (Native)` | Large batches, low-VRAM GPUs, rapid `2×` cleanups |

---

## Shortcuts

`Ctrl+O` Add Pictures · `Ctrl+Shift+O` Add Folder · `Ctrl+V` Paste Image · `Ctrl+Enter` Upscale Queue · `Space` Hold Before · `L` 3.5× Loupe · `C` Crop & Transform · `M` Brush Mask · `P` Pixel Grid · `+ / - / 0` Zoom · `Ctrl+Alt+U` Global Clipboard Quick-Upscale

---

## Build From Source

**Requirements:** Windows 10/11 (x64), Vulkan-capable GPU, [Rust toolchain](https://rustup.rs/) (`1.90+`), Node.js (`20+`) with `corepack pnpm`.

```powershell
# 1. Install JS dependencies
corepack pnpm install --frozen-lockfile

# 2. Run Vite + Tauri dev window
corepack pnpm tauri dev

# 3. Run full offline check suite (TypeScript, clippy -D warnings, Rust tests, build, Chromium UI test)
node scripts/check.cjs

# 4. Run real GPU integration tests
cd src-tauri; cargo test --lib real_gpu_end_to_end_suite -- --ignored --nocapture

# 5. Build standalone release exe + fast ZLIB NSIS installer
cd ..; corepack pnpm tauri build
```

---

## Credits & Licenses

- **Application Source Code** (Rust backend & React/TypeScript frontend): **[MIT License](LICENSE)**.
- **External AI Engine (`upscayl-bin.exe`)**: Bundled [Upscayl NCNN Vulkan](https://github.com/upscayl/upscayl-ncnn) CLI executable under [AGPL-3.0](src-tauri/engine/LICENSE).
- **Pre-trained NCNN Model Weights**: Upstream credits and non-commercial / open attributions listed in [`src-tauri/engine/NOTICE.txt`](src-tauri/engine/NOTICE.txt).
