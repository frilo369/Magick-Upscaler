import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { api } from "../lib/api";
import type { HistogramData, ImageAnalysis, PickedImage, QualityMetrics, UpscaleDone, UpscaleOpts } from "../lib/types";
import { uid } from "../lib/util";
import { getSetting } from "./settings";
import { askConfirm, toast, toastError } from "./ui";

export interface ResultEntry extends UpscaleDone {
  liveToken?: string | null;
  diffToken?: string | null;
  liveHistogram?: HistogramData | null;
  liveMetrics?: QualityMetrics | null;
}

export interface QueueJob extends PickedImage {
  key: string;
  status: "idle" | "running" | "done" | "error";
  pct: number;
  stage: string;
  result?: ResultEntry;
  older?: ResultEntry[];
  overrideOpts?: UpscaleOpts | null;
  analysis?: ImageAnalysis | null;
  error?: string;
}

export interface BatchSummary {
  count: number;
  totalMp: number;
  avgGainPct: number;
  elapsedMs: number;
}

interface QueueState {
  jobs: QueueJob[];
  selected: string | null;
  copiedOpts: UpscaleOpts | null;
  busy: boolean;
  paused: boolean;
  stopping: boolean;
  batchTotal: number;
  batchDone: number;
  batchStartedAt: number | null;
  avgJobMs: number | null;
  lastSummary: BatchSummary | null;
  previewPct: number;
  previewStage: string;
  historyRev: number;
}

export const useQueue = create<QueueState>(() => ({
  jobs: [],
  selected: null,
  copiedOpts: null,
  busy: false,
  paused: false,
  stopping: false,
  batchTotal: 0,
  batchDone: 0,
  batchStartedAt: null,
  avgJobMs: null,
  lastSummary: null,
  previewPct: 0,
  previewStage: "",
  historyRev: 0,
}));

export function patchJob(key: string, patch: Partial<QueueJob>) {
  useQueue.setState((s) => ({
    jobs: s.jobs.map((j) => (j.key === key ? { ...j, ...patch } : j)),
  }));
}

export function jobOf(key: string): QueueJob | undefined {
  return useQueue.getState().jobs.find((j) => j.key === key);
}

if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
  listen<{ id: string; pct: number; stage: string }>("magick://progress", (e) => {
    const { id, pct, stage } = e.payload;
    if (useQueue.getState().jobs.some((j) => j.key === id)) {
      patchJob(id, { pct, stage });
    } else {
      useQueue.setState({ previewPct: pct, previewStage: stage });
    }
  }).catch(() => {});
}

export async function addPaths(paths: string[]): Promise<QueueJob[]> {
  if (!paths.length) return [];
  try {
    const picked = await api.upscaleOpen(paths);
    if (!picked.length) {
      toast("No supported images found (PNG, JPG, WebP, BMP, GIF, TIFF).", "error");
      return [];
    }
    const added: QueueJob[] = picked.map((p) => ({
      ...p,
      key: uid(),
      status: "idle",
      pct: 0,
      stage: "",
    }));
    useQueue.setState((s) => ({
      jobs: [...s.jobs, ...added],
      selected: s.selected ?? added[0]?.key ?? null,
    }));
    if (added.length === 1) {
      useQueue.setState({ selected: added[0].key });
    } else {
      toast(`Added ${added.length} pictures to queue`, "success", 2200);
    }
    return added;
  } catch (e) {
    toastError(e);
    return [];
  }
}

export async function pasteFromClipboard(): Promise<QueueJob | null> {
  try {
    const picked = await api.clipboardPaste();
    const job: QueueJob = { ...picked, key: uid(), status: "idle", pct: 0, stage: "" };
    useQueue.setState((s) => ({
      jobs: [...s.jobs, job],
      selected: job.key,
    }));
    toast("Pasted picture from clipboard", "success", 2000);
    return job;
  } catch (e) {
    toastError(e);
    return null;
  }
}

export function removeJob(key: string) {
  const j = jobOf(key);
  if (j?.status === "running") {
    api.upscaleCancel(key).catch(() => {});
  }
  useQueue.setState((s) => {
    const jobs = s.jobs.filter((x) => x.key !== key);
    return {
      jobs,
      selected: s.selected === key ? (jobs[0]?.key ?? null) : s.selected,
    };
  });
}

export function reorderJobs(activeKey: string, overKey: string) {
  if (activeKey === overKey) return;
  useQueue.setState((s) => {
    const from = s.jobs.findIndex((j) => j.key === activeKey);
    const to = s.jobs.findIndex((j) => j.key === overKey);
    if (from < 0 || to < 0) return s;
    const copy = [...s.jobs];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    return { jobs: copy };
  });
}

export async function reverseJob(key: string) {
  const j = jobOf(key);
  const r = j?.result;
  if (!j || !r) return;
  const ok = await askConfirm({
    title: "Reverse this upscale?",
    body: `The upscaled file (${r.width} × ${r.height}) will be moved to the Windows Recycle Bin. Your original picture stays completely untouched.`,
    confirm: "Move to Recycle Bin",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.upscaleDiscard(r.output);
    const older = [...(jobOf(key)?.older ?? [])];
    const back = older.pop();
    patchJob(
      key,
      back
        ? { result: back, older, status: "done" }
        : { result: undefined, older: [], status: "idle", pct: 0, stage: "" },
    );
    useQueue.setState((s) => ({ historyRev: s.historyRev + 1 }));
    toast(back ? "Reversed to previous result." : "Reversed — file sent to Recycle Bin.", "success");
  } catch (e) {
    toastError(e);
  }
}

async function maybeNotifyFinished(count: number, lastOutputName?: string) {
  if (!getSetting<boolean>("notify.onFinish")) return;
  if (typeof window === "undefined" || !(window as any).__TAURI_INTERNALS__) return;
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      granted = (await requestPermission()) === "granted";
    }
    if (!granted) return;
    sendNotification({
      title: "Magick Upscaler",
      body:
        count === 1
          ? `Finished upscaling ${lastOutputName ?? "picture"}.`
          : `Batch complete — upscaled ${count} pictures.`,
    });
  } catch {}
}

export async function runOneJob(job: QueueJob, globalOpts: UpscaleOpts): Promise<boolean> {
  const prev = jobOf(job.key);
  const older = prev?.result ? [...(prev.older ?? []), prev.result] : (prev?.older ?? []);
  const chosen = job.overrideOpts ?? globalOpts;
  const effective: UpscaleOpts = {
    ...chosen,
    format: job.frameCount > 1 && chosen.preserveAnimation && job.name.toLowerCase().endsWith(".gif") ? "gif" : chosen.format,
    tileSize: chosen.tileSize || getSetting<number>("engine.tileSize") || 0,
    threads: chosen.threads || getSetting<string>("engine.threads") || "1:2:2",
    name: job.name.replace(/\.[^.]+$/, ""),
    baseDir: job.baseDir ?? null,
  };
  patchJob(job.key, { status: "running", pct: 0, stage: "Starting", error: undefined });
  try {
    const done = await api.upscaleRun(job.key, job.path, effective);
    patchJob(job.key, {
      status: "done",
      pct: 100,
      stage: "Done",
      result: { ...done, liveToken: null, diffToken: null, liveHistogram: null, liveMetrics: null },
      older,
    });
    useQueue.setState((s) => ({ historyRev: s.historyRev + 1 }));
    return true;
  } catch (e) {
    const msg = String((e as any)?.message ?? e);
    const cancelled = msg === "Cancelled.";
    patchJob(job.key, {
      status: prev?.result ? "done" : cancelled ? "idle" : "error",
      pct: 0,
      stage: "",
      error: cancelled ? undefined : msg,
    });
    if (prev?.result && !cancelled) toastError(e);
    return false;
  }
}

export async function runBatch(globalOpts: UpscaleOpts, onlyKey?: string) {
  if (useQueue.getState().busy) return;
  const targets = useQueue
    .getState()
    .jobs.filter((j) => (onlyKey ? j.key === onlyKey : j.status !== "done"));
  if (!targets.length) return;

  const batchT0 = Date.now();
  useQueue.setState({
    busy: true,
    paused: false,
    stopping: false,
    batchTotal: targets.length,
    batchDone: 0,
    batchStartedAt: batchT0,
    lastSummary: null,
  });

  let completed = 0;
  let totalMs = 0;
  let totalMp = 0;
  let gainSum = 0;
  let lastName: string | undefined;
  try {
    for (const t of targets) {
      while (useQueue.getState().paused && !useQueue.getState().stopping) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (useQueue.getState().stopping) break;
      const latest = jobOf(t.key);
      if (!latest) continue;
      if (!onlyKey && latest.status === "done") continue;
      const t0 = Date.now();
      const ok = await runOneJob(latest, globalOpts);
      if (ok) {
        completed++;
        lastName = latest.name;
        totalMs += Date.now() - t0;
        const doneJob = jobOf(t.key);
        if (doneJob?.result) {
          totalMp += (doneJob.result.width * doneJob.result.height) / 1_000_000;
          gainSum += doneJob.result.metrics?.sharpnessGainPct ?? 0;
        }
        useQueue.setState({
          batchDone: completed,
          avgJobMs: totalMs / completed,
        });
      }
    }
  } finally {
    const summary: BatchSummary | null =
      completed > 1
        ? {
            count: completed,
            totalMp,
            avgGainPct: Math.round((gainSum / completed) * 10) / 10,
            elapsedMs: Date.now() - batchT0,
          }
        : null;
    useQueue.setState({ busy: false, paused: false, stopping: false, lastSummary: summary });
  }
  if (completed > 1) {
    toast(`Upscaled ${completed} pictures`, "success");
  }
  if (completed >= 1 && targets.length > 1) {
    maybeNotifyFinished(completed, lastName);
  }
}

export function stopBatch() {
  useQueue.setState({ stopping: true, paused: false });
  const running = useQueue.getState().jobs.find((j) => j.status === "running");
  if (running) {
    api.upscaleCancel(running.key).catch(toastError);
  }
}
