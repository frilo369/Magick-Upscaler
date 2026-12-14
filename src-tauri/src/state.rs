use crate::error::AppResult;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};
use tauri::{AppHandle, Manager};

pub trait LockExt<T> {
    fn guard(&self) -> MutexGuard<'_, T>;
}

impl<T> LockExt<T> for Mutex<T> {
    fn guard(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[allow(dead_code)]
pub trait RwLockExt<T> {
    fn read_guard(&self) -> RwLockReadGuard<'_, T>;
    fn write_guard(&self) -> RwLockWriteGuard<'_, T>;
}

impl<T> RwLockExt<T> for RwLock<T> {
    fn read_guard(&self) -> RwLockReadGuard<'_, T> {
        self.read().unwrap_or_else(|e| e.into_inner())
    }
    fn write_guard(&self) -> RwLockWriteGuard<'_, T> {
        self.write().unwrap_or_else(|e| e.into_inner())
    }
}

#[allow(dead_code)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub custom_models_dir: PathBuf,
    pub wallpapers_dir: PathBuf,
    pub work_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve(app: &AppHandle) -> AppResult<Self> {
        let data_dir = match std::env::var_os("MAGICK_UPSCALER_DATA_DIR") {
            Some(custom) if !custom.is_empty() => PathBuf::from(custom),
            _ => app.path().app_data_dir().map_err(|e| crate::error::AppError::Msg(e.to_string()))?,
        };
        std::fs::create_dir_all(&data_dir)?;
        let custom_models_dir = data_dir.join("models");
        let wallpapers_dir = data_dir.join("wallpapers");
        std::fs::create_dir_all(&custom_models_dir)?;
        std::fs::create_dir_all(&wallpapers_dir)?;
        let work_dir = std::env::temp_dir().join("magick-upscaler-work");
        Ok(Self {
            db_path: data_dir.join("magick.db"),
            data_dir,
            custom_models_dir,
            wallpapers_dir,
            work_dir,
        })
    }
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub paths: AppPaths,
}

pub fn safe_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && !s.contains("..")
}

pub fn ext_of(p: &Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}
