import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  Clipboard,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Sliders,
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
import { api, imgUrl, pickFolders, pickPictures, pickSavePng } from "../lib/api";
import { DEFAULT_OPTS, type EngineInfo, type PresetRow, type UpscaleOpts, type UpscalePreview } from "../lib/types";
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
import { askConfirm, contextMenu, toast, toastError } from "../store/ui";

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
          <div className="row" style={{ gap: 4 }}>
            <span className="q-name ellipsis grow">{job.name}</span>
            {job.frameCount > 1 && (
              <span className="badge accent" style={{ height: 15, padding: "0 4px", fontSize: 9.5 }}>
                {job.frameCount}f
              </span>
            )}
            {job.overrideOpts && (
              <span className="badge" style={{ height: 15, padding: "0 4px", fontSize: 9.5, color: "var(--warning)" }}>
                Custom
              </span>
            )}
          </div>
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
  const { jobs, selected, copiedOpts, busy, paused, stopping, avgJobMs, lastSummary, previewPct, previewStage } = useQueue();
  const [globalOpts, setGlobalOpts] = useOpts();
  const [filter, setFilter] = useState<"all" | "pending" | "done">("all");
  const [stageMode, setStageMode] = useState<StageMode>("split");
  const [roi, setRoi] = useState({ cx: 0.5, cy: 0.5 });
  const [roiSize, setRoiSize] = useState(256);
  const [arenaModels, setArenaModels] = useState<string[]>(ARENA_DEFAULT);
  const [previewData, setPreviewData] = useState<UpscalePreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const job = jobs.find((j) => j.key === selected) ?? null;
  const models = engine?.models ?? [];

  const activeOpts: UpscaleOpts = job?.overrideOpts ?? globalOpts;
  const setActiveOpts = (patch: Partial<UpscaleOpts>) => {
    if (job?.overrideOpts) {
      patchJob(job.key, { overrideOpts: { ...job.overrideOpts, ...patch } });
    } else {
      setGlobalOpts(patch);
    }
  };

  // Auto-analyze selected image if not yet analyzed
  useEffect(() => {
    if (!job || job.analysis) return;
    let alive = true;
    setAnalyzing(true);
    api
      .upscaleAnalyze(job.path)
      .then((res) => {
        if (alive) patchJob(job.key, { analysis: res });
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setAnalyzing(false);
      });
    return () => {
      alive = false;
    };
  }, [job?.key]);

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
          runBatch(globalOpts);
        }
      } else if (e.key === "Delete" && job && job.status !== "running") {
        e.preventDefault();
        removeJob(job.key);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [job?.key, job?.status, job?.result?.output, jobs.length, busy, globalOpts]);

  // Debounced live finishing preview
  const finishSig = JSON.stringify({
    mode: activeOpts.mode,
    width: activeOpts.width,
    height: activeOpts.height,
    fitMode: activeOpts.fitMode,
    strength: activeOpts.strength,
    colorPreserve: activeOpts.colorPreserve,
    sharpenAmount: activeOpts.sharpenAmount,
    sharpenRadius: activeOpts.sharpenRadius,
    sharpenThreshold: activeOpts.sharpenThreshold,
    clarity: activeOpts.clarity,
    postDenoise: activeOpts.postDenoise,
    defringe: activeOpts.defringe,
    grain: activeOpts.grain,
    exposure: activeOpts.exposure,
    contrast: activeOpts.contrast,
    shadows: activeOpts.shadows,
    highlights: activeOpts.highlights,
    vibrance: activeOpts.vibrance,
    warmth: activeOpts.warmth,
    resizeKernel: activeOpts.resizeKernel,
    maskPngB64: activeOpts.maskPngB64,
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
        .upscaleRefinish(job.key, activeOpts)
        .then((res) => {
          const cur = useQueue.getState().jobs.find((x) => x.key === job.key);
          if (cur?.result) {
            patchJob(job.key, {
              result: {
                ...cur.result,
                liveToken: res.token,
                diffToken: null,
                liveHistogram: res.histogram ?? null,
                liveMetrics: res.metrics ?? null,
                width: res.width,
                height: res.height,
              },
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
    const installedArena = arenaModels.filter((id) => models.some((m) => m.id === id));
    const list =
      kind === "preview"
        ? [activeOpts.model]
        : installedArena.length >= 2
          ? installedArena.slice(0, 5)
          : models.slice(0, 4).map((m) => m.id);
    try {
      const data = await api.upscalePreview(
        `pv-${uid()}`,
        job.path,
        roi.cx,
        roi.cy,
        kind === "arena" ? Math.min(roiSize, 256) : roiSize,
        list,
        activeOpts,
      );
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
      const updated = await api.upscaleResave(job.key, { ...activeOpts, name: job.name.replace(/\.[^.]+$/, "") });
      patchJob(job.key, { result: { ...updated, liveToken: null, diffToken: null, liveHistogram: null, liveMetrics: null } });
      toast("Saved updated finishing to disk", "success", 2200);
    } catch (e) {
      toastError(e);
    } finally {
      setLiveBusy(false);
    }
  };

  const applyMagickAuto = () => {
    if (!job?.analysis) return;
    const a = job.analysis;
    setActiveOpts({
      model: a.recommendedModel,
      secondModel: a.recommendedSecondModel,
      modelMix: a.recommendedModelMix,
      chainMode: a.recommendedChainMode ?? "parallel",
      chainMidScale: a.recommendedChainMidScale ?? 1.0,
      preDenoise: a.recommendedPreDenoise,
      colorPreserve: a.recommendedColorPreserve,
      sharpenAmount: a.recommendedSharpen,
      clarity: a.recommendedClarity,
      grain: a.recommendedGrain,
      resizeKernel: a.recommendedKernel,
    });
    toast(`Applied Magick Auto (${models.find((m) => m.id === a.recommendedModel)?.name ?? a.recommendedModel})`, "success", 2200);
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

  const jobMenu = (e: React.MouseEvent, j: QueueJob) => {
    const jOpts = j.overrideOpts ?? globalOpts;
    contextMenu(e, [
      { label: "Upscale only this", icon: <Play />, disabled: busy, onClick: () => runBatch(globalOpts, j.key) },
      { label: "Open result", icon: <ExternalLink />, disabled: !j.result, onClick: () => j.result && api.openTarget(j.result.output).catch(toastError) },
      { label: "Show in Explorer", icon: <FolderOpen />, disabled: !j.result, onClick: () => j.result && api.revealPath(j.result.output).catch(toastError) },
      {
        label: "Copy result to clipboard",
        icon: <Copy />,
        disabled: !j.result,
        onClick: () => j.result && api.clipboardCopy(j.result.output).then(() => toast("Copied to clipboard", "success")).catch(toastError),
      },
      { separator: true },
      {
        label: "Copy settings from this item",
        icon: <Sliders />,
        onClick: () => {
          useQueue.setState({ copiedOpts: { ...jOpts } });
          toast("Copied settings", "info", 1800);
        },
      },
      {
        label: "Paste settings as custom override",
        icon: <Sliders />,
        disabled: !copiedOpts,
        onClick: () => copiedOpts && patchJob(j.key, { overrideOpts: { ...copiedOpts } }),
      },
      {
        label: "Apply these settings to all global",
        icon: <Layers />,
        onClick: () => {
          setGlobalOpts({ ...jOpts });
          useQueue.setState((s) => ({ jobs: s.jobs.map((x) => ({ ...x, overrideOpts: null })) }));
          toast("Applied settings to entire queue", "success", 2000);
        },
      },
      {
        label: "Reset to global settings",
        icon: <RotateCcw />,
        disabled: !j.overrideOpts,
        onClick: () => patchJob(j.key, { overrideOpts: null }),
      },
      { separator: true },
      {
        label: "Upscale result again",
        icon: <Repeat />,
        disabled: !j.result,
        onClick: () => j.result && addPaths([j.result.output]),
      },
      {
        label: j.older?.length ? "Reverse to previous result" : "Reverse (Recycle Bin)",
        icon: <Undo2 />,
        danger: true,
        disabled: !j.result || j.status === "running",
        onClick: () => reverseJob(j.key),
      },
      { label: "Remove from queue", icon: <Trash2 />, onClick: () => removeJob(j.key) },
    ]);
  };

  if (jobs.length === 0) {
    return (
      <div className="studio-empty">
        <div className="panel hero-drop">
          <div className="hero-drop-icon">
            <Sparkles size={30} />
          </div>
          <h2>Magick Upscaler Studio</h2>
          <p>
            Drop photos, wallpapers, game screenshots, anime, animated GIFs, or compressed web images here. Powered by
            14 local neural models + Magick Auto analysis + linear-light finishing — 100% offline.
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
                        setGlobalOpts({ ...DEFAULT_OPTS, ...JSON.parse(p.optsJson) });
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
      <aside className="queue-pane panel">
        <div className="queue-head">
          <div className="row">
            <b className="grow" style={{ fontSize: 13 }}>
              Queue ({jobs.length})
            </b>
            <button className="icon-btn sm" title="Add pictures (Ctrl+O)" onClick={() => pickPictures().then(addPaths)}>
              <ImagePlus />
            </button>
            <button className="icon-btn sm" title="Add folder (Ctrl+Shift+O)" onClick={() => pickFolders().then(addPaths)}>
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
                  runBatch(globalOpts);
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
            <button
              className="link-btn"
              disabled={busy || !jobs.length}
              onClick={async () => {
                if (jobs.length > 1) {
                  const ok = await askConfirm({
                    title: "Clear all items from queue?",
                    body: `Remove all ${jobs.length} pictures from the Studio queue? Files on disk are not affected.`,
                    confirm: "Clear Queue",
                  });
                  if (!ok) return;
                }
                useQueue.setState({ jobs: [], selected: null, lastSummary: null });
              }}
            >
              Clear all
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
                  targetSize={computeTargetSize(j.width, j.height, j.overrideOpts ?? globalOpts)}
                  onSelect={() => useQueue.setState({ selected: j.key })}
                  onContextMenu={(e) => jobMenu(e, j)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>

        <div className="col" style={{ gap: 6, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
          {busy ? (
            <div className="row" style={{ gap: 6 }}>
              <button className="btn grow" onClick={() => useQueue.setState((s) => ({ paused: !s.paused }))}>
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
              </button>
              <button className="btn danger grow" disabled={stopping} onClick={stopBatch}>
                <Square />
                {stopping ? "Stopping…" : "Stop"}
              </button>
            </div>
          ) : (
            <button className="btn primary block" disabled={!pendingCount} onClick={() => runBatch(globalOpts)}>
              <Wand2 />
              {pendingCount > 1 ? `Upscale All (${pendingCount})` : "Upscale Queue"}
            </button>
          )}
        </div>
      </aside>

      {job ? (
        <div className="col" style={{ minHeight: 0, minWidth: 0, gap: 8 }}>
          {lastSummary && (
            <div className="batch-banner">
              <Check size={14} color="var(--success)" />
              <span className="grow">
                <b>Batch complete:</b> {lastSummary.count} {lastSummary.count === 1 ? "image" : "images"} ·{" "}
                {lastSummary.totalMp.toFixed(1)} MP · avg {lastSummary.avgGainPct >= 0 ? "+" : ""}
                {lastSummary.avgGainPct.toFixed(0)}% detail · {formatDuration(lastSummary.elapsedMs)}
              </span>
              {doneCount > 0 && (
                <button
                  className="btn sm"
                  onClick={() => {
                    const firstDone = jobs.find((j) => j.status === "done" && j.result);
                    if (firstDone?.result) api.revealPath(firstDone.result.output).catch(toastError);
                  }}
                >
                  <FolderOpen /> Open Output
                </button>
              )}
              <button
                className="icon-btn sm"
                title="Dismiss"
                aria-label="Dismiss batch summary"
                onClick={() => useQueue.setState({ lastSummary: null })}
              >
                <X />
              </button>
            </div>
          )}

          <CompareStage
            mode={stageMode}
            setMode={setStageMode}
            beforeToken={job.token}
            origToken={job.result?.origToken ?? null}
            afterToken={job.result ? job.result.liveToken ?? job.result.token : null}
            diffToken={job.result?.diffToken ?? null}
            previewData={previewData}
            models={models}
            selectedModel={activeOpts.model}
            onSelectModel={(id) => {
              setActiveOpts({ model: id });
              toast(`Switched model to ${models.find((m) => m.id === id)?.name ?? id}`, "success", 1800);
            }}
            arenaModels={arenaModels}
            onToggleArenaModel={(id) => {
              setArenaModels((cur) => {
                if (cur.includes(id)) return cur.length > 2 ? cur.filter((x) => x !== id) : cur;
                return cur.length >= 6 ? [...cur.slice(1), id] : [...cur, id];
              });
            }}
            w={job.result?.width ?? job.width}
            h={job.result?.height ?? job.height}
            roi={roi}
            onRoiChange={setRoi}
            roiSize={roiSize}
            onRoiSizeChange={setRoiSize}
            crop={activeOpts.crop}
            rotateDeg={activeOpts.rotateDeg}
            flipH={activeOpts.flipH}
            flipV={activeOpts.flipV}
            onChangeCrop={(c) => setActiveOpts({ crop: c })}
            onChangeTransform={(p) => setActiveOpts(p)}
            maskPngB64={activeOpts.maskPngB64}
            onChangeMask={(m) => setActiveOpts({ maskPngB64: m })}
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

          <div className="panel row wrap" style={{ padding: "7px 12px", fontSize: 12, gap: 6 }}>
            {job.result ? (
              <>
                <span className="badge accent">
                  {job.width}×{job.height} → {job.result.width}×{job.result.height}
                </span>
                {(() => {
                  const m = job.result.liveMetrics ?? job.result.metrics;
                  if (!m) return null;
                  return (
                    <>
                      <span className="badge" title={`Acutance ${m.acutance.toFixed(1)}`}>
                        Detail {m.sharpnessGainPct >= 0 ? "+" : ""}
                        {Math.round(m.sharpnessGainPct)}%
                      </span>
                      <span className="badge" title="Structural fidelity vs original">
                        Fidelity {Math.round(m.fidelityPct)}%
                      </span>
                      <span className="badge" title="Mean perceptual chroma shift">
                        ΔColor {m.chromaDelta.toFixed(1)}
                      </span>
                    </>
                  );
                })()}
                <span className="muted ellipsis grow">
                  {formatBytes(job.size)} → {formatBytes(job.result.outSize)} · {formatDuration(job.result.ms)} (
                  {job.result.mpPerSec.toFixed(1)} MP/s)
                </span>
                <button
                  className="btn sm"
                  title="Export or copy Before/After comparison sheet"
                  onClick={(e) => {
                    const resOut = job.result!.output;
                    contextMenu(e, [
                      {
                        label: "Copy Split Comparison",
                        icon: <Columns2 />,
                        onClick: () =>
                          api
                            .upscaleExportCompare(job.key, job.path, resOut, "split", true, null)
                            .then(() => toast("Copied split comparison to clipboard", "success"))
                            .catch(toastError),
                      },
                      {
                        label: "Copy Side-by-Side Comparison",
                        icon: <Columns2 />,
                        onClick: () =>
                          api
                            .upscaleExportCompare(job.key, job.path, resOut, "sbs", true, null)
                            .then(() => toast("Copied side-by-side comparison to clipboard", "success"))
                            .catch(toastError),
                      },
                      { separator: true },
                      {
                        label: "Save Split PNG…",
                        icon: <Download />,
                        onClick: async () => {
                          const base = job.name.replace(/\.[^.]+$/, "");
                          const dest = await pickSavePng(`${base}-compare-split.png`);
                          if (!dest) return;
                          api
                            .upscaleExportCompare(job.key, job.path, resOut, "split", false, dest)
                            .then((saved) => toast(`Saved comparison: ${saved}`, "success"))
                            .catch(toastError);
                        },
                      },
                      {
                        label: "Save Side-by-Side PNG…",
                        icon: <Download />,
                        onClick: async () => {
                          const base = job.name.replace(/\.[^.]+$/, "");
                          const dest = await pickSavePng(`${base}-compare-sbs.png`);
                          if (!dest) return;
                          api
                            .upscaleExportCompare(job.key, job.path, resOut, "sbs", false, dest)
                            .then((saved) => toast(`Saved comparison: ${saved}`, "success"))
                            .catch(toastError);
                        },
                      },
                    ]);
                  }}
                >
                  <Columns2 /> Compare Card
                </button>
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
                <span className="muted ellipsis grow">
                  Source: <b>{job.name}</b> ({job.width}×{job.height}, {formatBytes(job.size)}
                  {job.frameCount > 1 ? ` · Animated ${job.frameCount} frames` : ""})
                </span>
                {job.status === "running" && <Loader2 className="spin" size={14} />}
                <span className="faint">Click Preview or Arena to compare before upscaling</span>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="panel" style={{ display: "grid", placeItems: "center" }}>
          <span className="muted">Select a picture from the queue</span>
        </div>
      )}

      <Inspector
        opts={activeOpts}
        setOpts={setActiveOpts}
        isCustomOverride={!!job?.overrideOpts}
        onToggleOverride={(enable) => {
          if (!job) return;
          patchJob(job.key, { overrideOpts: enable ? { ...globalOpts } : null });
        }}
        analysis={job?.analysis ?? null}
        analyzing={analyzing}
        onApplyAnalysis={applyMagickAuto}
        models={models}
        presets={presets}
        onSavePreset={async (name) => {
          const { maskPngB64: _m, crop: _c, name: _n, baseDir: _b, ...cleanOpts } = activeOpts;
          await api.presetsSave(name, "Custom user recipe", "Custom", JSON.stringify(cleanOpts));
          await onReloadPresets();
          toast(`Saved recipe “${name}”`, "success");
        }}
        onDeletePreset={async (id) => {
          await api.presetsDelete(id);
          await onReloadPresets();
          toast("Deleted custom recipe", "info");
        }}
        onImportPresets={async (list) => {
          let added = 0;
          for (const item of list) {
            if (item?.name && item?.opts) {
              await api.presetsSave(item.name, item.desc ?? "Imported recipe", item.category ?? "Custom", JSON.stringify({ ...DEFAULT_OPTS, ...item.opts }));
              added++;
            }
          }
          await onReloadPresets();
          toast(`Imported ${added} recipe(s)`, "success");
        }}
        hasCachedResult={job?.status === "done" && !!job.result}
        histogram={job?.result ? job.result.liveHistogram ?? job.result.histogram : null}
        liveBusy={liveBusy}
        onSaveRefinish={saveRefinish}
        sampleSize={job ? [job.width, job.height] : [1920, 1080]}
        sampleName={job ? job.name : "artwork.png"}
        isAnimatedGif={(job?.frameCount ?? 1) > 1}
        onQuickPreview={() => {
          setStageMode("preview");
          runPreview("preview");
        }}
        onUpscaleOne={() => job && runBatch(globalOpts, job.key)}
        busy={busy || !job}
        jobDone={job?.status === "done"}
        defaultOutDir={engine?.outDir ?? "Pictures\\Magick Upscaled"}
      />
    </div>
  );
}
