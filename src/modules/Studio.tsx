import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  Clipboard,
  Copy,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CompareStage, type StageMode } from "../components/CompareStage";
import { Inspector } from "../components/Inspector";
import { api, imgUrl, pickFolders, pickPictures } from "../lib/api";
import { DEFAULT_OPTS, type EngineInfo, type PresetRow, type UpscalePreview } from "../lib/types";
import { computeTargetSize, cx, formatBytes, formatDuration, uid } from "../lib/util";
import {
  addPaths,
  pasteFromClipboard,
  patchJob,
  removeJob,
  reorderJobs,
  reverseJob,
  runBatch,
  stopBatch,
  useQueue,
  type QueueJob,
} from "../store/queue";
import { useOpts } from "../store/settings";
import { contextMenu, toast, toastError } from "../store/ui";

const ARENA_DEFAULT = ["4xNomos8kSC", "ultrasharp-4x", "remacri-4x", "4xHFA2k", "upscayl-lite-4x"];

function SortableQueueItem({
  job,
  active,
  targetSize,
  onSelect,
  onContextMenu,
}: {
  job: QueueJob;
  active: boolean;
  targetSize: [number, number];
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const { setNodeRef, attributes, listeners, transform, transition } = useSortable({ id: job.key });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      <div
        role="button"
        tabIndex={0}
        className={cx("q-item", active && "active")}
        onClick={onSelect}
        onContextMenu={onContextMenu}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          } else if (e.key === "Delete") {
            e.preventDefault();
            removeJob(job.key);
          }
        }}
      >
        <img className="q-thumb" src={imgUrl(job.result?.liveToken ?? job.result?.token ?? job.token)} alt="" loading="lazy" />
        <div className="grow" style={{ minWidth: 0 }}>
          <span className="q-name ellipsis">{job.name}</span>
          <span className="q-meta">
            {job.status === "done" && job.result ? (
              <>
                <Check size={11} /> {job.result.width}×{job.result.height} · {formatDuration(job.result.ms)}
              </>
            ) : job.status === "running" ? (
              `${job.stage} ${Math.round(job.pct)}%`
            ) : job.status === "error" ? (
              <span style={{ color: "var(--danger)" }}>Failed</span>
            ) : (
              `${job.width}×${job.height} → ${targetSize[0]}×${targetSize[1]}`
            )}
          </span>
          {job.status === "running" && (
            <span className="q-bar">
              <i style={{ width: `${job.pct}%` }} />
            </span>
          )}
        </div>
        <button
          className="q-x"
          title="Remove (Delete)"
          onClick={(e) => {
            e.stopPropagation();
            removeJob(job.key);
          }}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  );
}

export function Studio({
  engine,
  presets,
  onReloadPresets,
}: {
  engine: EngineInfo | null;
  presets: PresetRow[];
  onReloadPresets: () => Promise<void>;
}) {
  const { jobs, selected, busy, paused, stopping, avgJobMs, previewPct, previewStage } = useQueue();
  const [opts, setOpts] = useOpts();
  const [filter, setFilter] = useState<"all" | "pending" | "done">("all");
  const [stageMode, setStageMode] = useState<StageMode>("split");
  const [roi, setRoi] = useState({ cx: 0.5, cy: 0.5 });
  const [roiSize, setRoiSize] = useState(256);
  const [previewData, setPreviewData] = useState<UpscalePreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const job = jobs.find((j) => j.key === selected) ?? null;
  const models = engine?.models ?? [];

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.ctrlKey && e.key.toLowerCase() === "o" && !e.shiftKey) {
        e.preventDefault();
        pickPictures().then(addPaths);
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        pickFolders().then(addPaths);
      } else if (e.ctrlKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        pasteFromClipboard();
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
        if (job?.result) {
          e.preventDefault();
          api.clipboardCopy(job.result.output).then(() => toast("Copied result to clipboard", "success")).catch(toastError);
        }
      } else if (e.ctrlKey && e.key === "Enter") {
        if (jobs.some((j) => j.status !== "done") && !busy) {
          e.preventDefault();
          runBatch(opts);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [job?.result?.output, jobs.length, busy, opts]);

  // Debounced live finishing preview when adjusting Finish sliders on an already-upscaled result
  const finishSig = JSON.stringify({
    mode: opts.mode,
    width: opts.width,
    height: opts.height,
    fitMode: opts.fitMode,
    strength: opts.strength,
    colorPreserve: opts.colorPreserve,
    sharpenAmount: opts.sharpenAmount,
    sharpenRadius: opts.sharpenRadius,
    sharpenThreshold: opts.sharpenThreshold,
    clarity: opts.clarity,
    postDenoise: opts.postDenoise,
    grain: opts.grain,
    exposure: opts.exposure,
    contrast: opts.contrast,
    vibrance: opts.vibrance,
    warmth: opts.warmth,
    resizeKernel: opts.resizeKernel,
  });
  const lastFinishRef = useRef<{ key: string; sig: string } | null>(null);
  useEffect(() => {
    if (!job || job.status !== "done" || !job.result) return;
    if (lastFinishRef.current?.key !== job.key) {
      lastFinishRef.current = { key: job.key, sig: finishSig };
      return;
    }
    if (lastFinishRef.current.sig === finishSig) return;
    lastFinishRef.current.sig = finishSig;

    const timer = setTimeout(() => {
      setLiveBusy(true);
      api
        .upscaleRefinish(job.key, opts)
        .then((res) => {
          const cur = useQueue.getState().jobs.find((x) => x.key === job.key);
          if (cur?.result) {
            patchJob(job.key, {
              result: { ...cur.result, liveToken: res.token, width: res.width, height: res.height },
            });
          }
        })
        .catch(() => {})
        .finally(() => setLiveBusy(false));
    }, 140);
    return () => clearTimeout(timer);
  }, [finishSig, job?.key, job?.status]);

  useEffect(() => {
    setPreviewData(null);
    if (stageMode === "preview" || stageMode === "arena") {
      setStageMode("split");
    }
  }, [selected]);

  const runPreview = async (kind: "preview" | "arena") => {
    if (!job) return;
    setPreviewBusy(true);
    useQueue.setState({ previewPct: 0, previewStage: "Preparing preview" });
    const list =
      kind === "preview"
        ? [opts.model]
        : ARENA_DEFAULT.filter((id) => models.some((m) => m.id === id)).slice(0, 5);
    const chosen = list.length ? list : models.slice(0, 4).map((m) => m.id);
    try {
      const data = await api.upscalePreview(`pv-${uid()}`, job.path, roi.cx, roi.cy, kind === "arena" ? Math.min(roiSize, 256) : roiSize, chosen, opts);
      if (useQueue.getState().selected === job.key) {
        setPreviewData(data);
      }
    } catch (e) {
      toastError(e);
    } finally {
      setPreviewBusy(false);
    }
  };

  const requestDiff = async () => {
    if (!job?.result || job.result.diffToken) return;
    try {
      const res = await api.upscaleDiff(job.key, job.path, job.result.output);
      patchJob(job.key, { result: { ...job.result, diffToken: res.token } });
    } catch (e) {
      toastError(e);
    }
  };

  const saveRefinish = async () => {
    if (!job?.result) return;
    try {
      setLiveBusy(true);
      const updated = await api.upscaleResave(job.key, { ...opts, name: job.name.replace(/\.[^.]+$/, "") });
      patchJob(job.key, { result: { ...updated, liveToken: null, diffToken: null } });
      toast("Saved updated finishing to disk", "success", 2200);
    } catch (e) {
      toastError(e);
    } finally {
      setLiveBusy(false);
    }
  };

  const visibleJobs = useMemo(() => {
    if (filter === "pending") return jobs.filter((j) => j.status !== "done");
    if (filter === "done") return jobs.filter((j) => j.status === "done");
    return jobs;
  }, [jobs, filter]);

  const pendingCount = jobs.filter((j) => j.status !== "done").length;
  const doneCount = jobs.filter((j) => j.status === "done").length;
  const failedCount = jobs.filter((j) => j.status === "error").length;
  const runningJob = jobs.find((j) => j.status === "running");

  const etaText = useMemo(() => {
    if (!busy || !avgJobMs || pendingCount <= 0) return null;
    const remMs = Math.round(avgJobMs * pendingCount);
    return `~${formatDuration(remMs)} left`;
  }, [busy, avgJobMs, pendingCount]);

  const jobMenu = (e: React.MouseEvent, j: QueueJob) =>
    contextMenu(e, [
      { label: "Upscale only this", icon: <Play />, disabled: busy, onClick: () => runBatch(opts, j.key) },
      { label: "Open result", icon: <ExternalLink />, disabled: !j.result, onClick: () => j.result && api.openTarget(j.result.output).catch(toastError) },
      { label: "Show in Explorer", icon: <FolderOpen />, disabled: !j.result, onClick: () => j.result && api.revealPath(j.result.output).catch(toastError) },
      {
        label: "Copy result to clipboard",
        icon: <Copy />,
        disabled: !j.result,
        onClick: () => j.result && api.clipboardCopy(j.result.output).then(() => toast("Copied to clipboard", "success")).catch(toastError),
      },
      {
        label: "Upscale result again",
        icon: <Repeat />,
        disabled: !j.result,
        onClick: () => j.result && addPaths([j.result.output]),
      },
      { separator: true },
      {
        label: j.older?.length ? "Reverse to previous result" : "Reverse (Recycle Bin)",
        icon: <Undo2 />,
        danger: true,
        disabled: !j.result || j.status === "running",
        onClick: () => reverseJob(j.key),
      },
      { label: "Remove from queue", icon: <Trash2 />, onClick: () => removeJob(j.key) },
    ]);

  if (jobs.length === 0) {
    return (
      <div className="studio-empty">
        <div className="panel hero-drop">
          <div className="hero-drop-icon">
            <Sparkles size={30} />
          </div>
          <h2>Magick Upscaler Studio</h2>
          <p>
            Drop photos, wallpapers, game screenshots, anime, or compressed web images here. Powered by 13 local neural
            models + linear-light finishing — 100% offline on your GPU.
          </p>
          <div className="row wrap" style={{ justifyContent: "center", gap: 10 }}>
            <button className="btn primary lg" onClick={() => pickPictures().then(addPaths)}>
              <ImagePlus /> Add Pictures
            </button>
            <button className="btn lg" onClick={() => pickFolders().then(addPaths)}>
              <FolderOpen /> Add Folder
            </button>
            <button className="btn lg" onClick={pasteFromClipboard}>
              <Clipboard /> Paste Clipboard
            </button>
          </div>
          {presets.length > 0 && (
            <>
              <span className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
                Quick Recipes (click to arm before adding images):
              </span>
              <div className="hero-recipes">
                {presets.slice(0, 6).map((p) => (
                  <button
                    key={p.id}
                    className="chip"
                    onClick={() => {
                      try {
                        setOpts({ ...DEFAULT_OPTS, ...JSON.parse(p.optsJson) });
                        toast(`Armed recipe: ${p.name}`, "info", 1800);
                      } catch {}
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="studio-grid">
      {/* Left Queue Pane */}
      <aside className="queue-pane panel">
        <div className="queue-head">
          <div className="row">
            <b className="grow" style={{ fontSize: 13 }}>
              Queue ({jobs.length})
            </b>
            <button
              className="icon-btn sm"
              title="Add pictures (Ctrl+O)"
              onClick={() => pickPictures().then(addPaths)}
            >
              <ImagePlus />
            </button>
            <button
              className="icon-btn sm"
              title="Add folder (Ctrl+Shift+O)"
              onClick={() => pickFolders().then(addPaths)}
            >
              <FolderOpen />
            </button>
            <button className="icon-btn sm" title="Paste clipboard (Ctrl+V)" onClick={pasteFromClipboard}>
              <Clipboard />
            </button>
          </div>

          <span className="q-bar">
            <i style={{ width: `${(100 * (doneCount + (runningJob?.pct ?? 0) / 100)) / Math.max(1, jobs.length)}%` }} />
          </span>

          <div className="row" style={{ fontSize: 11, color: "var(--text-3)" }}>
            <span className="grow">
              {busy
                ? paused
                  ? "Paused"
                  : `Upscaling ${doneCount + 1}/${jobs.length}${etaText ? ` · ${etaText}` : ""}`
                : `${doneCount}/${jobs.length} done`}
            </span>
            {failedCount > 0 && !busy && (
              <button
                className="link-btn"
                onClick={() => {
                  jobs.filter((j) => j.status === "error").forEach((j) => patchJob(j.key, { status: "idle", error: undefined }));
                  runBatch(opts);
                }}
              >
                <RefreshCw size={10} /> Retry ({failedCount})
              </button>
            )}
            <button
              className="link-btn"
              disabled={!doneCount}
              onClick={() => useQueue.setState((s) => ({ jobs: s.jobs.filter((j) => j.status !== "done") }))}
            >
              Clear done
            </button>
          </div>

          <div className="segmented" style={{ width: "100%" }}>
            {(["all", "pending", "done"] as const).map((f) => (
              <button
                key={f}
                className={cx(filter === f && "on")}
                style={{ flex: 1, justifyContent: "center", textTransform: "capitalize" }}
                onClick={() => setFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="queue-list">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={(e: DragEndEvent) => {
              if (e.active && e.over && e.active.id !== e.over.id) {
                reorderJobs(String(e.active.id), String(e.over.id));
              }
            }}
          >
            <SortableContext items={visibleJobs.map((j) => j.key)} strategy={verticalListSortingStrategy}>
              {visibleJobs.map((j) => (
                <SortableQueueItem
                  key={j.key}
                  job={j}
                  active={j.key === selected}
                  targetSize={computeTargetSize(j.width, j.height, opts)}
                  onSelect={() => useQueue.setState({ selected: j.key })}
                  onContextMenu={(e) => jobMenu(e, j)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>

        {/* Batch action buttons */}
        <div className="col" style={{ gap: 6, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
          {busy ? (
            <div className="row" style={{ gap: 6 }}>
              <button
                className="btn grow"
                onClick={() => useQueue.setState((s) => ({ paused: !s.paused }))}
              >
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
              </button>
              <button className="btn danger grow" disabled={stopping} onClick={stopBatch}>
                <Square />
                {stopping ? "Stopping…" : "Stop"}
              </button>
            </div>
          ) : (
            <button
              className="btn primary block"
              disabled={!pendingCount}
              onClick={() => runBatch(opts)}
            >
              <Wand2 />
              {pendingCount > 1 ? `Upscale All (${pendingCount})` : "Upscale Queue"}
            </button>
          )}
        </div>
      </aside>

      {/* Center Stage */}
      {job ? (
        <div className="col" style={{ minHeight: 0, minWidth: 0, gap: 8 }}>
          <CompareStage
            mode={stageMode}
            setMode={setStageMode}
            beforeToken={job.token}
            afterToken={job.result ? job.result.liveToken ?? job.result.token : null}
            diffToken={job.result?.diffToken ?? null}
            previewData={previewData}
            models={models}
            selectedModel={opts.model}
            onSelectModel={(id) => {
              setOpts({ model: id });
              toast(`Switched model to ${models.find((m) => m.id === id)?.name ?? id}`, "success", 1800);
            }}
            w={job.result?.width ?? job.width}
            h={job.result?.height ?? job.height}
            roi={roi}
            onRoiChange={setRoi}
            roiSize={roiSize}
            onRoiSizeChange={setRoiSize}
            onRunPreview={() => runPreview("preview")}
            onRunArena={() => runPreview("arena")}
            onRequestDiff={requestDiff}
            busy={job.status === "running" || previewBusy}
            busyText={
              previewBusy
                ? `${previewStage || "Previewing"} ${Math.round(previewPct)}%`
                : `${job.stage} ${Math.round(job.pct)}%`
            }
          />

          {/* Compact Result HUD bar */}
          <div className="panel row" style={{ padding: "7px 12px", fontSize: 12, gap: 6 }}>
            {job.result ? (
              <>
                <span className="badge accent">
                  {job.width}×{job.height} → {job.result.width}×{job.result.height}
                </span>
                <span className="muted ellipsis grow">
                  {formatBytes(job.size)} → {formatBytes(job.result.outSize)} · {formatDuration(job.result.ms)} (
                  {job.result.mpPerSec.toFixed(1)} MP/s)
                </span>
                <button className="btn sm" onClick={() => api.openTarget(job.result!.output).catch(toastError)}>
                  <ExternalLink /> Open
                </button>
                <button className="btn sm" onClick={() => api.revealPath(job.result!.output).catch(toastError)}>
                  <FolderOpen /> Explorer
                </button>
                <button
                  className="btn sm"
                  onClick={() =>
                    api
                      .clipboardCopy(job.result!.output)
                      .then(() => toast("Copied result to clipboard", "success"))
                      .catch(toastError)
                  }
                >
                  <Copy /> Copy
                </button>
                <button className="btn sm danger" onClick={() => reverseJob(job.key)}>
                  <RotateCcw /> Reverse
                </button>
              </>
            ) : job.status === "error" ? (
              <span style={{ color: "var(--danger)" }}>{job.error}</span>
            ) : (
              <>
                <span className="muted">
                  Source: <b>{job.name}</b> ({job.width}×{job.height}, {formatBytes(job.size)})
                </span>
                <span className="grow" />
                {job.status === "running" && <Loader2 className="spin" size={14} />}
                <span className="faint">Click Quick Preview or Model Arena to test before full upscale</span>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="panel" style={{ display: "grid", placeItems: "center" }}>
          <span className="muted">Select a picture from the queue</span>
        </div>
      )}

      {/* Right Inspector */}
      <Inspector
        opts={opts}
        setOpts={setOpts}
        models={models}
        presets={presets}
        onSavePreset={async (name) => {
          await api.presetsSave(name, "Custom user recipe", "Custom", JSON.stringify(opts));
          await onReloadPresets();
          toast(`Saved recipe “${name}”`, "success");
        }}
        onDeletePreset={async (id) => {
          await api.presetsDelete(id);
          await onReloadPresets();
          toast("Deleted custom recipe", "info");
        }}
        hasCachedResult={job?.status === "done" && !!job.result}
        liveBusy={liveBusy}
        onSaveRefinish={saveRefinish}
        sampleSize={job ? [job.width, job.height] : [1920, 1080]}
        sampleName={job ? job.name : "artwork.png"}
        onQuickPreview={() => {
          setStageMode("preview");
          runPreview("preview");
        }}
        onUpscaleOne={() => job && runBatch(opts, job.key)}
        busy={busy || !job}
        jobDone={job?.status === "done"}
        defaultOutDir={engine?.outDir ?? "Pictures\\Magick Upscaled"}
      />
    </div>
  );
}
