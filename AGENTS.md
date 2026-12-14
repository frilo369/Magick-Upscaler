# Magick Upscaler

Standalone, 100% offline Windows AI image upscaler with Friloverse's Cozy Night aesthetic.
Built with **Tauri 2 + Rust + React 19 + TypeScript + Zustand + Vite**.

## Commands (run from repo root)

- `node scripts/check.cjs` — full offline verification (`typecheck` → `cargo test --lib` → `pnpm build` → `node scripts/test-ui.cjs`)
- `corepack pnpm dev` — run Vite + Tauri dev (`corepack pnpm tauri dev`)
- `corepack pnpm typecheck` — TypeScript check
- `corepack pnpm build` — build production frontend (`dist/`)
- `cd src-tauri; cargo test --lib` — Rust unit tests
- `cd src-tauri; cargo test --lib -- --ignored --nocapture` — real GPU integration tests
- `node scripts/test-ui.cjs` — production UI smoke & screenshot check against `dist/`
- `node scripts/bump-version.mjs X.Y.Z` — bump version across `package.json`, `Cargo.toml`, `tauri.conf.json`
- `python scripts/make-installer-art.py` — regenerate Cozy Night NSIS installer BMP artwork
- `corepack pnpm tauri build` — build release exe and NSIS installer

## Layout

- `src-tauri/engine/` — bundled `upscayl-bin.exe` + 14 curated `.param`/`.bin` models including `uniscale_restore` (no runtime downloads)
- `src-tauri/installer/` — Cozy Night NSIS `sidebar.bmp` and `header.bmp`
- `src-tauri/src/` — `analyze.rs` (Magick Auto CV), `metrics.rs` (Sharpness/Fidelity/Chroma metrics), `tray.rs` (System tray + global `Ctrl+Alt+U` hotkey), `gif_upscale.rs` (animated GIFs), `shell_ext.rs` (Explorer right-click menu), `finish.rs` (linear-light DSP, brush masking, comparison sheet, target max KB cap, crop/transform, histogram, 16-bit PNG/ICO/AVIF/WebP), `upscale.rs`, `engine.rs`, `models.rs`, `db.rs`, `protocol.rs`, `watch.rs`, `state.rs`, `error.rs`, `lib.rs`
- `src/` — `modules/` (`Studio`, `Models`, `History`, `Settings`), `components/` (`Shell`, `Theme`, `CompareStage`, `Inspector`, `Histogram`, `Overlays`), `store/`, `lib/`, `styles/`

## Rules & Conventions

- Data lives in `%APPDATA%\com.magickupscaler.app\` (override with `MAGICK_UPSCALER_DATA_DIR`).
- Keep 100% offline: no outbound network requests in app code or CSP.
- Originals are never modified; "Reverse" only deletes tracked outputs to the Windows Recycle Bin.
- Rust release builds use `panic = "abort"`: never `.unwrap()` on user input or locks (`LockExt`).
