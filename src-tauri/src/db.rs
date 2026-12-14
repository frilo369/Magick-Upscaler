use crate::error::AppResult;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn open(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    seed_presets(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> AppResult<()> {
    let ver: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if ver < 1 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                val TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS presets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                desc TEXT NOT NULL,
                category TEXT NOT NULL,
                builtin INTEGER NOT NULL DEFAULT 0,
                opts_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS history (
                id TEXT PRIMARY KEY,
                src_path TEXT NOT NULL,
                out_path TEXT NOT NULL,
                src_name TEXT NOT NULL,
                src_w INTEGER NOT NULL,
                src_h INTEGER NOT NULL,
                out_w INTEGER NOT NULL,
                out_h INTEGER NOT NULL,
                out_size INTEGER NOT NULL,
                model TEXT NOT NULL,
                second_model TEXT,
                scale_label TEXT NOT NULL,
                format TEXT NOT NULL,
                ms INTEGER NOT NULL,
                mp_per_sec REAL NOT NULL,
                opts_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_created ON history(created_at DESC);
            CREATE TABLE IF NOT EXISTS custom_models (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                desc TEXT NOT NULL,
                category TEXT NOT NULL,
                native_scale INTEGER NOT NULL,
                param_path TEXT NOT NULL,
                bin_path TEXT NOT NULL,
                added_at INTEGER NOT NULL
            );
            PRAGMA user_version = 1;
            "#,
        )?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PresetRow {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub category: String,
    pub builtin: bool,
    pub opts_json: String,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRow {
    pub id: String,
    pub src_path: String,
    pub out_path: String,
    pub src_name: String,
    pub src_w: u32,
    pub src_h: u32,
    pub out_w: u32,
    pub out_h: u32,
    pub out_size: u64,
    pub model: String,
    pub second_model: Option<String>,
    pub scale_label: String,
    pub format: String,
    pub ms: u64,
    pub mp_per_sec: f64,
    pub opts_json: String,
    pub created_at: i64,
}

fn seed_presets(conn: &Connection) -> AppResult<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM presets WHERE builtin = 1", [], |r| r.get(0))?;
    if count >= 9 {
        return Ok(());
    }
    let builtins = [
        (
            "builtin-photo-restore",
            "Photo Restore (Nomos 8K)",
            "Rebuilds compressed web photos & removes JPEG artifacts cleanly.",
            "Photo",
            serde_json::json!({
                "model": "4xNomos8kSC",
                "mode": "4",
                "scale": 4,
                "preDenoise": 0.25,
                "strength": 0.92,
                "colorPreserve": 0.65,
                "sharpenAmount": 0.18,
                "sharpenRadius": 1.0,
                "sharpenThreshold": 3,
                "clarity": 0.12,
                "grain": 0.08,
                "format": "png"
            }),
        ),
        (
            "builtin-4k-wallpaper",
            "4K Wallpaper Crisp (UltraSharp)",
            "Fits cleanly inside 3840×2160 with razor-sharp edge clarity.",
            "Wallpaper",
            serde_json::json!({
                "model": "ultrasharp-4x",
                "mode": "custom",
                "width": 3840,
                "height": 2160,
                "fitMode": "contain",
                "strength": 1.0,
                "sharpenAmount": 0.22,
                "sharpenRadius": 0.9,
                "clarity": 0.15,
                "format": "webp",
                "webpLossless": false,
                "quality": 94
            }),
        ),
        (
            "builtin-natural-portrait",
            "Natural Portrait (Remacri)",
            "Organic skin, hair & fabric texture with subtle film grain.",
            "Photo",
            serde_json::json!({
                "model": "remacri-4x",
                "mode": "4",
                "scale": 4,
                "strength": 0.88,
                "colorPreserve": 0.8,
                "sharpenAmount": 0.12,
                "clarity": 0.08,
                "grain": 0.14,
                "warmth": 0.04,
                "format": "png"
            }),
        ),
        (
            "builtin-anime-hd",
            "Anime & Illustration HD (HFA2k)",
            "Sharp cel lines, clean shading & crisp edges for 2D art.",
            "Anime",
            serde_json::json!({
                "model": "4xHFA2k",
                "mode": "4",
                "scale": 4,
                "strength": 1.0,
                "sharpenAmount": 0.15,
                "sharpenRadius": 0.8,
                "vibrance": 0.08,
                "format": "png"
            }),
        ),
        (
            "builtin-clean-lineart",
            "Clean Lineart & Logos",
            "Flat colors, typography & transparent cutouts with edge bleed.",
            "Art",
            serde_json::json!({
                "model": "realesrgan-x4plus-anime",
                "mode": "4",
                "scale": 4,
                "alphaBleed": true,
                "alphaMode": "ai",
                "strength": 1.0,
                "sharpenAmount": 0.25,
                "sharpenThreshold": 4,
                "format": "png"
            }),
        ),
        (
            "builtin-dejpeg-rescue",
            "De-JPEG Web Rescue (NMKD Siax)",
            "Recovers heavily compressed memes, screenshots & old downloads.",
            "Restore",
            serde_json::json!({
                "model": "4x_NMKD-Siax_200k",
                "mode": "4",
                "scale": 4,
                "preDenoise": 0.35,
                "strength": 0.95,
                "colorPreserve": 0.5,
                "sharpenAmount": 0.2,
                "postDenoise": 0.1,
                "format": "png"
            }),
        ),
        (
            "builtin-hybrid-pro",
            "Hybrid Pro (Nomos + UltraSharp)",
            "Blends Nomos 8K natural fidelity with UltraSharp micro-detail.",
            "Universal",
            serde_json::json!({
                "model": "4xNomos8kSC",
                "secondModel": "ultrasharp-4x",
                "modelMix": 0.42,
                "mode": "4",
                "scale": 4,
                "strength": 0.96,
                "colorPreserve": 0.55,
                "sharpenAmount": 0.15,
                "clarity": 0.12,
                "format": "png"
            }),
        ),
        (
            "builtin-turbo-batch",
            "Turbo Batch (Lite)",
            "Fastest local processing for large folders & quick previews.",
            "Fast",
            serde_json::json!({
                "model": "upscayl-lite-4x",
                "mode": "2",
                "scale": 2,
                "strength": 0.95,
                "sharpenAmount": 0.15,
                "format": "jpg",
                "quality": 93
            }),
        ),
        (
            "builtin-chain-restore",
            "Chain Restore Pro (UniScale → Nomos 8K)",
            "Two-stage sequential pipeline: restores blur/artifacts first, then rebuilds 4× detail.",
            "Restore",
            serde_json::json!({
                "model": "uniscale_restore",
                "secondModel": "4xNomos8kSC",
                "chainMode": "sequential",
                "chainMidScale": 1.0,
                "mode": "4",
                "scale": 4,
                "strength": 0.96,
                "colorPreserve": 0.6,
                "sharpenAmount": 0.14,
                "clarity": 0.10,
                "format": "png"
            }),
        ),
    ];
    let now = now_ms();
    for (id, name, desc, cat, opts) in builtins {
        conn.execute(
            "INSERT OR IGNORE INTO presets (id, name, desc, category, builtin, opts_json, created_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![id, name, desc, cat, opts.to_string(), now],
        )?;
    }
    Ok(())
}

pub fn get_setting_raw(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    let mut stmt = conn.prepare("SELECT val FROM settings WHERE key = ?1")?;
    let mut rows = stmt.query(params![key])?;
    if let Some(row) = rows.next()? {
        Ok(Some(row.get(0)?))
    } else {
        Ok(None)
    }
}

pub fn set_setting_raw(conn: &Connection, key: &str, val: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, val, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET val = excluded.val, updated_at = excluded.updated_at",
        params![key, val, now_ms()],
    )?;
    Ok(())
}

pub fn all_settings_raw(conn: &Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT key, val FROM settings")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_presets(conn: &Connection) -> AppResult<Vec<PresetRow>> {
    let mut stmt = conn.prepare("SELECT id, name, desc, category, builtin, opts_json, created_at FROM presets ORDER BY builtin DESC, created_at ASC")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PresetRow {
                id: r.get(0)?,
                name: r.get(1)?,
                desc: r.get(2)?,
                category: r.get(3)?,
                builtin: r.get::<_, i64>(4)? != 0,
                opts_json: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn save_preset(conn: &Connection, name: &str, desc: &str, category: &str, opts_json: &str) -> AppResult<PresetRow> {
    let row = PresetRow {
        id: format!("user-{}", new_id()),
        name: name.trim().to_string(),
        desc: desc.trim().to_string(),
        category: category.trim().to_string(),
        builtin: false,
        opts_json: opts_json.to_string(),
        created_at: now_ms(),
    };
    conn.execute(
        "INSERT INTO presets (id, name, desc, category, builtin, opts_json, created_at) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
        params![row.id, row.name, row.desc, row.category, row.opts_json, row.created_at],
    )?;
    Ok(row)
}

pub fn delete_preset(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM presets WHERE id = ?1 AND builtin = 0", params![id])?;
    Ok(())
}

pub fn insert_history(conn: &Connection, row: &HistoryRow) -> AppResult<()> {
    conn.execute(
        r#"INSERT INTO history (id, src_path, out_path, src_name, src_w, src_h, out_w, out_h, out_size, model, second_model, scale_label, format, ms, mp_per_sec, opts_json, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)"#,
        params![
            row.id,
            row.src_path,
            row.out_path,
            row.src_name,
            row.src_w,
            row.src_h,
            row.out_w,
            row.out_h,
            row.out_size as i64,
            row.model,
            row.second_model,
            row.scale_label,
            row.format,
            row.ms as i64,
            row.mp_per_sec,
            row.opts_json,
            row.created_at,
        ],
    )?;
    Ok(())
}

pub fn list_history(conn: &Connection, limit: usize) -> AppResult<Vec<HistoryRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, src_path, out_path, src_name, src_w, src_h, out_w, out_h, out_size, model, second_model, scale_label, format, ms, mp_per_sec, opts_json, created_at FROM history ORDER BY created_at DESC LIMIT ?1",
    )?;
    let rows = stmt
        .query_map(params![limit as i64], |r| {
            Ok(HistoryRow {
                id: r.get(0)?,
                src_path: r.get(1)?,
                out_path: r.get(2)?,
                src_name: r.get(3)?,
                src_w: r.get(4)?,
                src_h: r.get(5)?,
                out_w: r.get(6)?,
                out_h: r.get(7)?,
                out_size: r.get::<_, i64>(8)? as u64,
                model: r.get(9)?,
                second_model: r.get(10)?,
                scale_label: r.get(11)?,
                format: r.get(12)?,
                ms: r.get::<_, i64>(13)? as u64,
                mp_per_sec: r.get(14)?,
                opts_json: r.get(15)?,
                created_at: r.get(16)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn has_history_output(conn: &Connection, out_path: &str) -> AppResult<bool> {
    let c: i64 = conn.query_row("SELECT COUNT(*) FROM history WHERE out_path = ?1", params![out_path], |r| r.get(0))?;
    Ok(c > 0)
}

pub fn delete_history_by_out_path(conn: &Connection, out_path: &str) -> AppResult<()> {
    conn.execute("DELETE FROM history WHERE out_path = ?1", params![out_path])?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_history_by_out_path(
    conn: &Connection,
    old_out_path: &str,
    new_out_path: &str,
    out_w: u32,
    out_h: u32,
    out_size: u64,
    format: &str,
    opts_json: &str,
) -> AppResult<()> {
    conn.execute(
        "UPDATE history SET out_path = ?1, out_w = ?2, out_h = ?3, out_size = ?4, format = ?5, opts_json = ?6 WHERE out_path = ?7",
        params![new_out_path, out_w, out_h, out_size as i64, format, opts_json, old_out_path],
    )?;
    Ok(())
}

pub fn delete_history(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM history WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn clear_history(conn: &Connection) -> AppResult<()> {
    conn.execute("DELETE FROM history", [])?;
    Ok(())
}
