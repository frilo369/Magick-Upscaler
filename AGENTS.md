# Magick Upscaler

Standalone, 100% offline Windows AI image upscaler with Friloverse's Cozy Night aesthetic.
Built with **Tauri 2 + Rust + React 19 + TypeScript + Zustand + Vite**.

## Commands (run from repo root)

- `corepack pnpm dev` — run Vite + Tauri dev (`corepack pnpm tauri dev`)
- `corepack pnpm typecheck` — TypeScript check
- `corepack pnpm build` — build production frontend (`dist/`)
- `cd src-tauri; cargo test --lib` — Rust unit tests
- `cd src-tauri; cargo test --lib -- --ignored --nocapture` — real GPU integration tests
- `node scripts/test-ui.cjs` — production UI smoke & screenshot check against `dist/`
- `corepack pnpm tauri build` — build release exe and NSIS installer

## Layout

- `src-tauri/engine/` — bundled `upscayl-bin.exe` + 13 curated `.param`/`.bin` models (no runtime downloads)
- `src-tauri/src/` — `error.rs`, `state.rs`, `db.rs`, `protocol.rs`, `models.rs`, `engine.rs`, `finish.rs`, `upscale.rs`, `watch.rs`, `lib.rs`
- `src/` — `modules/` (`Studio`, `Models`, `History`, `Settings`), `components/` (`Shell`, `Theme`, `CompareStage`, `Inspector`, `ui`), `store/`, `lib/`, `styles/`

## Rules & Conventions

- Data lives in `%APPDATA%\com.magickupscaler.app\` (override with `MAGICK_UPSCALER_DATA_DIR`).
- Keep 100% offline: no outbound network requests in app code or CSP.
- Originals are never modified; "Reverse" only deletes tracked outputs to the Windows Recycle Bin.
- Rust release builds use `panic = "abort"`: never `.unwrap()` on user input or locks (`LockExt`).
