use crate::error::{fail, AppError, AppResult};
use crate::state::{safe_name, AppState, LockExt};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Manager};

pub const ENGINE_EXE: &str = "upscayl-bin.exe";

pub fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        Some(rest) if rest.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &rest[4..])),
        _ => p,
    }
}

pub fn engine_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(r) = app.path().resource_dir() {
        dirs.push(plain_path(r).join("engine"));
    }
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine"));
    dirs.into_iter().find(|d| d.join(ENGINE_EXE).is_file())
}

pub fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub id: i32,
    pub name: String,
    pub vram_total_mb: Option<u64>,
    pub vram_used_mb: Option<u64>,
    pub utilization_pct: Option<u32>,
    pub temp_c: Option<u32>,
    pub driver: Option<String>,
}

static HAS_NVIDIA_SMI: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

fn query_nvidia_stats() -> Vec<(String, u64, u64, u32, u32, String)> {
    if !HAS_NVIDIA_SMI.load(std::sync::atomic::Ordering::Relaxed) {
        return vec![];
    }
    let out = match hidden(Command::new("nvidia-smi").args([
        "--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,driver_version",
        "--format=csv,noheader,nounits",
    ]))
    .stdin(Stdio::null())
    .output()
    {
        Ok(o) => o,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                HAS_NVIDIA_SMI.store(false, std::sync::atomic::Ordering::Relaxed);
            }
            return vec![];
        }
    };
    if !out.status.success() {
        return vec![];
    }
    let mut rows = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() >= 6 {
            let name = parts[0].to_string();
            let total = parts[1].parse::<u64>().unwrap_or(0);
            let used = parts[2].parse::<u64>().unwrap_or(0);
            let util = parts[3].parse::<u32>().unwrap_or(0);
            let temp = parts[4].parse::<u32>().unwrap_or(0);
            let driver = parts[5].to_string();
            rows.push((name, total, used, util, temp, driver));
        }
    }
    rows
}

fn probe_vulkan_gpus(app: &AppHandle) -> Vec<(i32, String)> {
    static PROBED: OnceLock<Vec<(i32, String)>> = OnceLock::new();
    PROBED
        .get_or_init(|| {
            let Some(dir) = engine_dir(app) else {
                return vec![];
            };
            let wd = app.state::<AppState>().paths.work_dir.join("probe");
            let _ = std::fs::create_dir_all(&wd);
            let probe = wd.join("probe.png");
            if image::RgbImage::new(8, 8).save(&probe).is_err() {
                return vec![];
            }
            let out = hidden(Command::new(dir.join(ENGINE_EXE)).current_dir(&dir).args([
                "-i",
                &probe.to_string_lossy(),
                "-o",
                &wd.join("probe-out.png").to_string_lossy(),
                "-n",
                "upscayl-lite-4x",
                "-z",
                "4",
                "-s",
                "4",
            ]))
            .stdin(Stdio::null())
            .output();
            let mut list: Vec<(i32, String)> = Vec::new();
            if let Ok(o) = out {
                for line in String::from_utf8_lossy(&o.stderr).lines() {
                    let Some(rest) = line.strip_prefix('[') else { continue };
                    let Some((inside, _)) = rest.split_once(']') else { continue };
                    let Some((id_s, name)) = inside.split_once(' ') else { continue };
                    if let Ok(id) = id_s.parse::<i32>() {
                        if !list.iter().any(|g| g.0 == id) {
                            list.push((id, name.trim().to_string()));
                        }
                    }
                }
            }
            let _ = std::fs::remove_dir_all(&wd);
            list
        })
        .clone()
}

pub fn gpus_with_stats(app: &AppHandle) -> Vec<GpuInfo> {
    let base = probe_vulkan_gpus(app);
    let nv = query_nvidia_stats();
    base.into_iter()
        .map(|(id, name)| {
            let nl = name.to_lowercase();
            let matched = nv.iter().find(|(n, ..)| {
                let k = n.to_lowercase();
                nl.contains(&k) || k.contains(&nl)
            });
            GpuInfo {
                id,
                name,
                vram_total_mb: matched.map(|m| m.1),
                vram_used_mb: matched.map(|m| m.2),
                utilization_pct: matched.map(|m| m.3),
                temp_c: matched.map(|m| m.4),
                driver: matched.map(|m| m.5.clone()),
            }
        })
        .collect()
}

pub fn pick_gpu(app: &AppHandle, chosen_id: Option<i32>) -> i32 {
    if let Some(id) = chosen_id {
        if id >= 0 {
            return id;
        }
    }
    let list = probe_vulkan_gpus(app);
    let is_dedicated = |n: &str| {
        let n = n.to_lowercase();
        n.contains("nvidia") || n.contains("geforce") || n.contains("radeon rx") || n.contains("arc a") || n.contains("arc b")
    };
    list.iter().find(|g| is_dedicated(&g.1)).or(list.first()).map(|g| g.0).unwrap_or(0)
}

#[derive(Default)]
struct JobState {
    child: Option<Child>,
    cancelled: bool,
}

fn running() -> &'static Mutex<HashMap<String, Arc<Mutex<JobState>>>> {
    static R: OnceLock<Mutex<HashMap<String, Arc<Mutex<JobState>>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

pub struct Job {
    pub id: String,
    state: Arc<Mutex<JobState>>,
}

impl Job {
    pub fn begin(id: String) -> AppResult<Self> {
        if !safe_name(&id) {
            return fail("Invalid upscale job identifier.");
        }
        let mut jobs = running().guard();
        if jobs.contains_key(&id) {
            return fail("This picture already has a running job.");
        }
        let state = Arc::new(Mutex::new(JobState::default()));
        jobs.insert(id.clone(), state.clone());
        Ok(Self { id, state })
    }

    pub fn check_cancelled(&self) -> AppResult<()> {
        if self.state.guard().cancelled {
            fail("Cancelled.")
        } else {
            Ok(())
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Some(mut child) = self.state.guard().child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        running().guard().remove(&self.id);
    }
}

pub fn cancel_job(id: &str) -> AppResult<()> {
    let job = running().guard().get(id).cloned();
    if let Some(job) = job {
        let mut state = job.guard();
        state.cancelled = true;
        if let Some(child) = state.child.as_mut() {
            let _ = child.kill();
        }
    }
    Ok(())
}

pub fn cancel_all_jobs() {
    let list: Vec<_> = running().guard().values().cloned().collect();
    for job in list {
        let mut state = job.guard();
        state.cancelled = true;
        if let Some(child) = state.child.as_mut() {
            let _ = child.kill();
        }
    }
}

pub fn gpu_lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(Default::default)
}

#[allow(clippy::too_many_arguments)]
pub fn run_ncnn(
    engine_dir: &Path,
    model_dir: &Path,
    gpu: i32,
    job: &Job,
    input: &Path,
    output: &Path,
    model: &str,
    native_scale: u32,
    tile_size: u32,
    threads: &str,
    tta: bool,
    on_pct: &dyn Fn(f32),
) -> AppResult<()> {
    if !safe_name(model) || !model_dir.join(format!("{model}.param")).is_file() {
        return fail(format!("AI model “{model}” is missing or invalid."));
    }
    let scale_str = native_scale.to_string();
    let gpu_str = gpu.to_string();
    let tile_str = tile_size.to_string();
    let mdir_str = plain_path(model_dir.to_path_buf()).to_string_lossy().to_string();
    let threads_clean = if threads.trim().is_empty() { "1:2:2" } else { threads.trim() };

    let mut cmd = Command::new(engine_dir.join(ENGINE_EXE));
    cmd.current_dir(engine_dir).args([
        "-i",
        &input.to_string_lossy(),
        "-o",
        &output.to_string_lossy(),
        "-n",
        model,
        "-z",
        &scale_str,
        "-s",
        &scale_str,
        "-m",
        &mdir_str,
        "-g",
        &gpu_str,
        "-t",
        &tile_str,
        "-j",
        threads_clean,
        "-f",
        "png",
    ]);
    if tta {
        cmd.arg("-x");
    }

    let stderr = {
        let mut state = job.state.guard();
        if state.cancelled {
            return fail("Cancelled.");
        }
        let mut child = hidden(&mut cmd)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::Msg(format!("Couldn't start AI engine: {e}")))?;
        let stderr = child.stderr.take();
        state.child = Some(child);
        stderr
    };

    let mut last_err = String::new();
    if let Some(err) = stderr {
        for line in BufReader::new(err).split(b'\n') {
            let line = line?;
            let text = String::from_utf8_lossy(&line);
            let t = text.trim();
            if let Some(p) = t.strip_suffix('%').and_then(|n| n.trim().parse::<f32>().ok()) {
                on_pct(p);
            } else if !t.starts_with('[') && !t.is_empty() {
                last_err.clear();
                last_err.push_str(t);
            }
        }
    }

    let status = loop {
        {
            let mut state = job.state.guard();
            let child = state.child.as_mut().ok_or("Engine process lost.")?;
            if let Some(status) = child.try_wait()? {
                state.child = None;
                break status;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    };

    job.check_cancelled()?;
    if !status.success() || !output.is_file() {
        return fail(if last_err.is_empty() {
            "The AI engine exited unexpectedly. Try a smaller tile size (e.g. 256) or another model.".to_string()
        } else {
            format!("AI engine error: {last_err}")
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_path_normalization() {
        assert_eq!(plain_path(PathBuf::from(r"\\?\C:\Tools\Engine")), PathBuf::from(r"C:\Tools\Engine"));
        assert_eq!(plain_path(PathBuf::from(r"\\?\UNC\nas\share")), PathBuf::from(r"\\nas\share"));
        assert_eq!(plain_path(PathBuf::from(r"D:\Img")), PathBuf::from(r"D:\Img"));
    }
}
