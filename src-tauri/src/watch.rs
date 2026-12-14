use crate::error::{fail, AppResult};
use crate::state::{ext_of, LockExt};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

struct WatchSlot {
    watcher: Option<RecommendedWatcher>,
    folder: Option<String>,
}

fn slot() -> &'static Mutex<WatchSlot> {
    static S: OnceLock<Mutex<WatchSlot>> = OnceLock::new();
    S.get_or_init(|| {
        Mutex::new(WatchSlot {
            watcher: None,
            folder: None,
        })
    })
}

fn seen() -> &'static Mutex<HashSet<PathBuf>> {
    static S: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WatchEventPayload {
    pub path: String,
}

fn is_supported_img(p: &std::path::Path) -> bool {
    matches!(
        ext_of(p).as_str(),
        "png" | "jpg" | "jpeg" | "jfif" | "webp" | "bmp" | "gif" | "tif" | "tiff"
    )
}

#[tauri::command]
pub async fn watch_configure(app: AppHandle, enabled: bool, folder: Option<String>) -> AppResult<()> {
    let mut g = slot().guard();
    g.watcher = None;
    g.folder = None;
    if !enabled {
        return Ok(());
    }
    let Some(dir_str) = folder.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return fail("Choose a watch folder first.");
    };
    let dir = PathBuf::from(&dir_str);
    if !dir.is_dir() {
        return fail("The selected watch folder does not exist.");
    }
    let app_clone = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        let Ok(ev) = res else { return };
        if !matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(_)) {
            return;
        }
        for p in ev.paths {
            if !p.is_file() || !is_supported_img(&p) || crate::upscale::is_tracked_output(&p) {
                continue;
            }
            {
                let mut s = seen().guard();
                if s.contains(&p) {
                    continue;
                }
                if s.len() > 2000 {
                    s.clear();
                }
                s.insert(p.clone());
            }
            // Wait briefly so explorer/camera finishes flushing bytes
            let p_clone = p.clone();
            let app2 = app_clone.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(350));
                if p_clone.is_file() {
                    let _ = app2.emit(
                        "magick://watch-file",
                        WatchEventPayload {
                            path: p_clone.to_string_lossy().to_string(),
                        },
                    );
                }
            });
        }
    })
    .map_err(|e| crate::error::AppError::Msg(format!("Couldn't start folder watcher: {e}")))?;

    watcher
        .watch(&dir, RecursiveMode::NonRecursive)
        .map_err(|e| crate::error::AppError::Msg(format!("Couldn't watch folder: {e}")))?;
    g.watcher = Some(watcher);
    g.folder = Some(dir_str);
    Ok(())
}
