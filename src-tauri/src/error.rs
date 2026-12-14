use serde::Serialize;
use std::fmt;

#[derive(Debug)]
pub enum AppError {
    Msg(String),
    Io(std::io::Error),
    Db(rusqlite::Error),
    Img(image::ImageError),
    Json(serde_json::Error),
}

pub type AppResult<T> = Result<T, AppError>;

pub fn fail<T>(msg: impl Into<String>) -> AppResult<T> {
    Err(AppError::Msg(msg.into()))
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AppError::Msg(s) => write!(f, "{s}"),
            AppError::Io(e) => write!(f, "{e}"),
            AppError::Db(e) => write!(f, "Database error: {e}"),
            AppError::Img(e) => write!(f, "Image error: {e}"),
            AppError::Json(e) => write!(f, "Data error: {e}"),
        }
    }
}

impl std::error::Error for AppError {}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl From<String> for AppError {
    fn from(s: String) -> Self {
        AppError::Msg(s)
    }
}

impl From<&str> for AppError {
    fn from(s: &str) -> Self {
        AppError::Msg(s.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::Db(e)
    }
}

impl From<image::ImageError> for AppError {
    fn from(e: image::ImageError) -> Self {
        AppError::Img(e)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Json(e)
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError::Msg(e.to_string())
    }
}
