mod analyze;
mod db;
mod engine;
mod error;
mod finish;
mod gif_upscale;
mod metrics;
mod models;
mod protocol;
mod shell_ext;
mod state;
mod tray;
mod upscale;
mod watch;

use state::{AppPaths, AppState, LockExt};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, WindowEvent};

fn percent_decode_utf8(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

struct PendingPaths(Mutex<Vec<String>>);

fn extract_arg_paths<I: Iterator<Item = String>>(args: I) -> Vec<String> {
    args.filter(|a| !a.starts_with('-'))
        .filter(|a| {
            let p = PathBuf::from(a);
            p.is_file() || p.is_dir()
        })
        .collect()
}

#[tauri::command]
async fn take_launch_paths(state: State<'_, PendingPaths>) -> crate::error::AppResult<Vec<String>> {
    let mut g = state.0.guard();
    Ok(std::mem::take(&mut *g))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_paths = extract_arg_paths(std::env::args().skip(1));

    tauri::Builder::default()
        .manage(PendingPaths(Mutex::new(initial_paths)))
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let paths = extract_arg_paths(args.into_iter().skip(1));
            tray::show_main(app);
            if !paths.is_empty() {
                if let Some(pending) = app.try_state::<PendingPaths>() {
                    pending.0.guard().extend(paths.clone());
                }
                let _ = app.emit("magick://open-paths", paths);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .register_uri_scheme_protocol("magick", |ctx, req| {
            if !protocol::request_allowed(ctx.webview_label(), &req) {
                return protocol::respond(&req, 403, "text/plain", b"Forbidden".to_vec(), false);
            }
            let uri_path = req.uri().path();
            if let Some(raw_token) = uri_path.strip_prefix("/img/") {
                let token = percent_decode_utf8(raw_token);
                if let Some(file_path) = upscale::lookup_token(&token) {
                    if let Ok(bytes) = std::fs::read(&file_path) {
                        let mime = mime_guess::from_path(&file_path).first_or_octet_stream().to_string();
                        return protocol::respond(&req, 200, &mime, bytes, true);
                    }
                }
            } else if let Some(raw_name) = uri_path.strip_prefix("/wallpaper/") {
                let name = percent_decode_utf8(raw_name);
                if state::safe_name(&name) {
                    let app = ctx.app_handle();
                    let file_path = app.state::<AppState>().paths.wallpapers_dir.join(&name);
                    if let Ok(bytes) = std::fs::read(&file_path) {
                        let mime = mime_guess::from_path(&file_path).first_or_octet_stream().to_string();
                        return protocol::respond(&req, 200, &mime, bytes, true);
                    }
                }
            }
            protocol::respond(&req, 404, "text/plain", b"Not found".to_vec(), false)
        })
        .setup(|app| {
            let paths = AppPaths::resolve(app.handle())?;
            let conn = db::open(&paths.db_path)?;
            let hotkey_enabled = db::get_setting_raw(&conn, "hotkey.quickClipboard")
                .ok()
                .flatten()
                .and_then(|v| serde_json::from_str::<bool>(&v).ok())
                .unwrap_or(false);
            app.manage(AppState {
                db: std::sync::Mutex::new(conn),
                paths,
            });
            upscale::cleanup_work_dir(app.handle());
            let _ = tray::setup_tray(app.handle());
            if hotkey_enabled {
                let _ = tray::apply_shortcut(app.handle(), true);
            }
            Ok(())
        })
        .on_window_event(|win, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let minimize_to_tray = win
                    .app_handle()
                    .try_state::<AppState>()
                    .and_then(|st| {
                        let conn = st.db.guard();
                        db::get_setting_raw(&conn, "window.minimizeToTray").ok().flatten()
                    })
                    .and_then(|v| serde_json::from_str::<bool>(&v).ok())
                    .unwrap_or(false);
                if minimize_to_tray {
                    api.prevent_close();
                    let _ = win.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            take_launch_paths,
            analyze::upscale_analyze,
            shell_ext::shell_menu_status,
            shell_ext::shell_menu_set,
            tray::shortcut_configure,
            upscale::upscale_info,
            upscale::system_gpu_stats,
            upscale::upscale_open,
            upscale::clipboard_paste_image,
            upscale::clipboard_copy_image,
            upscale::upscale_run,
            upscale::upscale_refinish,
            upscale::upscale_resave,
            upscale::upscale_diff,
            upscale::upscale_export_compare,
            upscale::upscale_cancel,
            upscale::upscale_discard,
            upscale::upscale_preview,
            upscale::models_benchmark,
            upscale::settings_all,
            upscale::settings_set,
            upscale::presets_list,
            upscale::presets_save,
            upscale::presets_delete,
            upscale::history_list,
            upscale::history_delete,
            upscale::history_clear,
            upscale::register_preview_file,
            upscale::wallpaper_import,
            upscale::reveal_in_explorer,
            models::models_list,
            models::models_import,
            models::models_delete,
            watch::watch_configure,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Magick Upscaler")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                engine::cancel_all_jobs();
            }
        });
}
