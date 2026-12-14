//! System tray icon, minimize-to-tray, and optional global quick-upscale hotkey (Ctrl+Alt+U).

use crate::error::AppResult;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const QUICK_SHORTCUT: &str = "Ctrl+Alt+U";

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn setup_tray(app: &AppHandle) -> AppResult<()> {
    let show_item = MenuItem::with_id(app, "show", "Open Magick Upscaler", true, None::<&str>)?;
    let clip_item = MenuItem::with_id(app, "quick_clip", "Quick Upscale Clipboard (Ctrl+Alt+U)", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &clip_item, &sep, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("magick-tray")
        .tooltip("Magick Upscaler")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quick_clip" => {
                show_main(app);
                let _ = app.emit("magick://quick-clipboard", ());
            }
            "quit" => {
                crate::engine::cancel_all_jobs();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

pub fn apply_shortcut(app: &AppHandle, enabled: bool) -> AppResult<bool> {
    let gs = app.global_shortcut();
    let _ = gs.unregister(QUICK_SHORTCUT);
    if !enabled {
        return Ok(false);
    }
    gs.on_shortcut(QUICK_SHORTCUT, |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            show_main(app);
            let _ = app.emit("magick://quick-clipboard", ());
        }
    })
    .map_err(|e| crate::error::AppError::Msg(format!("Couldn't register {QUICK_SHORTCUT}: {e}")))?;
    Ok(true)
}

#[tauri::command]
pub async fn shortcut_configure(app: AppHandle, enabled: bool) -> AppResult<bool> {
    apply_shortcut(&app, enabled)
}
