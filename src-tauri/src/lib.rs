mod db;
mod engine;
mod error;
mod finish;
mod models;
mod protocol;
mod state;
mod upscale;
mod watch;

use state::{AppPaths, AppState};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .register_uri_scheme_protocol("magick", |ctx, req| {
            if !protocol::request_allowed(ctx.webview_label(), &req) {
                return protocol::respond(&req, 403, "text/plain", b"Forbidden".to_vec(), false);
            }
            let uri_path = req.uri().path();
            if let Some(token) = uri_path.strip_prefix("/img/") {
                if let Some(file_path) = upscale::lookup_token(token) {
                    if let Ok(bytes) = std::fs::read(&file_path) {
                        let mime = mime_guess::from_path(&file_path).first_or_octet_stream().to_string();
                        return protocol::respond(&req, 200, &mime, bytes, true);
                    }
                }
            } else if let Some(name) = uri_path.strip_prefix("/wallpaper/") {
                if state::safe_name(name) {
                    let app = ctx.app_handle();
                    let file_path = app.state::<AppState>().paths.wallpapers_dir.join(name);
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
            app.manage(AppState {
                db: std::sync::Mutex::new(conn),
                paths,
            });
            upscale::cleanup_work_dir(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            upscale::upscale_info,
            upscale::system_gpu_stats,
            upscale::upscale_open,
            upscale::clipboard_paste_image,
            upscale::clipboard_copy_image,
            upscale::upscale_run,
            upscale::upscale_refinish,
            upscale::upscale_resave,
            upscale::upscale_diff,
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
        .run(tauri::generate_context!())
        .expect("error while running Magick Upscaler");
}
