import { Check, Download, FolderOpen, RotateCcw, Save, ScanEye, Sparkles, Trash2, Upload, Wand2 } from "lucide-react";
import { useRef, useState } from "react";
import { pickSingleFolder } from "../lib/api";
import { DEFAULT_OPTS, type HistogramData, type ImageAnalysis, type ModelInfo, type PresetRow, type UpscaleOpts } from "../lib/types";
import { computeTargetSize, cx, previewFilename } from "../lib/util";
import { toast } from "../store/ui";
import { Histogram } from "./Histogram";

type InspectorTab = "ai" | "pre" | "finish" | "export";

export function Inspector({
  opts,
  setOpts,
  isCustomOverride,
  onToggleOverride,
  analysis,
  analyzing,
  onApplyAnalysis,
  models,
  presets,
  onSavePreset,
  onDeletePreset,
  onImportPresets,
  hasCachedResult,
  histogram,
  liveBusy,
  onSaveRefinish,
  sampleSize,
  sampleName,
  isAnimatedGif,
  onQuickPreview,
  onUpscaleOne,
  busy,
  jobDone,
  defaultOutDir,
}: {
  opts: UpscaleOpts;
  setOpts: (p: Partial<UpscaleOpts>) => void;
  isCustomOverride: boolean;
  onToggleOverride: (enable: boolean) => void;
  analysis: ImageAnalysis | null;
  analyzing: boolean;
  onApplyAnalysis: () => void;
  models: ModelInfo[];
  presets: PresetRow[];
  onSavePreset: (name: string) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onImportPresets: (list: { name: string; desc?: string; category?: string; opts: Partial<UpscaleOpts> }[]) => Promise<void>;
  hasCachedResult: boolean;
  histogram?: HistogramData | null;
  liveBusy: boolean;
  onSaveRefinish: () => void;
  sampleSize: [number, number];
  sampleName: string;
  isAnimatedGif: boolean;
  onQuickPreview: () => void;
  onUpscaleOne: () => void;
  busy: boolean;
  jobDone: boolean;
  defaultOutDir: string;
}) {
  const [tab, setTab] = useState<InspectorTab>("ai");
  const [modelQuery, setModelQuery] = useState("");
  const [modelCat, setModelCat] = useState<string>("all");
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredModels = models.filter((m) => {
    const catMatch =
      modelCat === "all" ||
      (modelCat === "photo" && (m.category === "photo" || m.category === "universal")) ||
      (modelCat === "restore" && m.category === "restore") ||
      (modelCat === "anime" && (m.category === "anime" || m.category === "art")) ||
      (modelCat === "fast" && m.category === "fast");
    if (!catMatch) return false;
    const q = modelQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      m.name.toLowerCase().includes(q) ||
      m.desc.toLowerCase().includes(q) ||
      m.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  const [ow, oh] = computeTargetSize(sampleSize[0], sampleSize[1], opts);
  const scaleLabel = opts.mode === "custom" ? `${ow}x${oh}` : `${opts.mode}x`;

  const applyPreset = (id: string) => {
    setSelectedPresetId(id);
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    try {
      const parsed = JSON.parse(p.optsJson);
      setOpts({ ...DEFAULT_OPTS, ...parsed });
    } catch {}
  };

  const exportRecipesJson = () => {
    const custom = presets.filter((p) => !p.builtin);
    const payload = (custom.length ? custom : presets).map((p) => ({
      name: p.name,
      desc: p.desc,
      category: p.category,
      opts: JSON.parse(p.optsJson),
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "magick-upscaler-recipes.json";
    a.click();
    URL.revokeObjectURL(url);
    toast("Exported recipes JSON", "success", 2000);
  };

  return (
    <aside className="inspector-pane panel">
      {/* Per-image override toggle */}
      <div className={cx("override-bar", isCustomOverride && "custom")}>
        <span className="grow">
          {isCustomOverride ? <b>Custom settings for this image</b> : "Using Global Settings"}
        </span>
        <button
          type="button"
          className={cx("toggle", isCustomOverride && "on")}
          title="Give this picture its own independent settings"
          onClick={() => onToggleOverride(!isCustomOverride)}
        />
      </div>

      {/* Recipe Bar + JSON Import/Export */}
      <div className="row" style={{ gap: 4 }}>
        <select
          className="select-native grow"
          value={selectedPresetId}
          onChange={(e) => applyPreset(e.target.value)}
          aria-label="Choose recipe preset"
        >
          <option value="">Recipes &amp; Presets…</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.builtin ? `★ ${p.name}` : p.name}
            </option>
          ))}
        </select>
        <button className="icon-btn sm" title="Save current settings as preset" onClick={() => setSavingPreset((v) => !v)}>
          <Save />
        </button>
        <button className="icon-btn sm" title="Export recipes (.json)" onClick={exportRecipesJson}>
          <Download />
        </button>
        <button className="icon-btn sm" title="Import recipes (.json)" onClick={() => fileInputRef.current?.click()}>
          <Upload />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          style={{ display: "none" }}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const parsed = JSON.parse(await f.text());
              if (Array.isArray(parsed)) {
                await onImportPresets(parsed);
              }
            } catch {
              toast("Invalid recipe JSON file", "error");
            }
            e.target.value = "";
          }}
        />
        {selectedPresetId && !presets.find((x) => x.id === selectedPresetId)?.builtin && (
          <button className="icon-btn sm" title="Delete selected preset" onClick={() => onDeletePreset(selectedPresetId)}>
            <Trash2 />
          </button>
        )}
      </div>

      {savingPreset && (
        <div className="row" style={{ gap: 6 }}>
          <input
            className="input grow"
            placeholder="Recipe name…"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && presetName.trim()) {
                onSavePreset(presetName.trim()).then(() => {
                  setPresetName("");
                  setSavingPreset(false);
                });
              }
            }}
          />
          <button
            className="btn sm primary"
            disabled={!presetName.trim()}
            onClick={() =>
              onSavePreset(presetName.trim()).then(() => {
                setPresetName("");
                setSavingPreset(false);
              })
            }
          >
            Save
          </button>
        </div>
      )}

      {/* 4 Inspector Tabs */}
      <div className="segmented" style={{ width: "100%", justifyContent: "space-between" }}>
        <button className={cx(tab === "ai" && "on")} style={{ flex: 1, justifyContent: "center" }} onClick={() => setTab("ai")}>
          AI &amp; Size
        </button>
        <button className={cx(tab === "pre" && "on")} style={{ flex: 1, justifyContent: "center" }} onClick={() => setTab("pre")}>
          Pre
        </button>
        <button className={cx(tab === "finish" && "on")} style={{ flex: 1, justifyContent: "center" }} onClick={() => setTab("finish")}>
          Finish
          {hasCachedResult && <span className="badge live" style={{ height: 15, fontSize: 9.5, padding: "0 4px" }}>LIVE</span>}
        </button>
        <button className={cx(tab === "export" && "on")} style={{ flex: 1, justifyContent: "center" }} onClick={() => setTab("export")}>
          Export
        </button>
      </div>

      <div className="inspector-scroll">
        {tab === "ai" && (
          <>
            {/* Magick Auto Intelligence Card */}
            <div className="auto-card">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="row" style={{ gap: 5, fontSize: 12, fontWeight: 600 }}>
                  <Sparkles size={13} color="var(--accent)" /> Magick Auto
                </span>
                {analysis && (
                  <span className="badge accent" style={{ textTransform: "capitalize" }}>
                    {analysis.contentKind.replace("_", " ")}
                  </span>
                )}
              </div>
              {analyzing ? (
                <span className="faint" style={{ fontSize: 11.5 }}>Analyzing image characteristics…</span>
              ) : analysis ? (
                <>
                  <span style={{ fontSize: 11.5, color: "var(--text-2)", lineHeight: 1.35 }}>{analysis.summary}</span>
                  <div className="row wrap" style={{ gap: 4 }}>
                    <span className="badge">Sharp {analysis.sharpnessScore}%</span>
                    <span className="badge">Noise {analysis.noiseScore}%</span>
                    <span className="badge">JPEG {analysis.jpegBlockiness}%</span>
                  </div>
                  <button className="btn sm primary" onClick={onApplyAnalysis}>
                    <Wand2 size={12} /> Apply Magick Auto
                  </button>
                </>
              ) : (
                <span className="faint" style={{ fontSize: 11.5 }}>Ready to analyze</span>
              )}
              <label className="toggle-row" style={{ paddingTop: 2 }}>
                <span className="grow" style={{ fontSize: 11.5 }}>
                  Auto-Match Each Image in Batch
                </span>
                <button
                  type="button"
                  className={cx("toggle", opts.autoMatch && "on")}
                  onClick={() => setOpts({ autoMatch: !opts.autoMatch })}
                />
              </label>
            </div>

            <div className="sec-label">
              <span>Primary AI Model</span>
              <span className="badge accent">{models.find((m) => m.id === opts.model)?.nativeScale ?? 4}× Native</span>
            </div>
            <input
              className="input"
              placeholder="Search models…"
              aria-label="Search AI models"
              value={modelQuery}
              onChange={(e) => setModelQuery(e.target.value)}
            />
            <div className="row wrap" style={{ gap: 4 }}>
              {(
                [
                  ["all", "All"],
                  ["photo", "Photo"],
                  ["restore", "Restore"],
                  ["anime", "Anime"],
                  ["fast", "Fast"],
                ] as const
              ).map(([catId, label]) => (
                <button
                  key={catId}
                  className={cx("chip", modelCat === catId && "on")}
                  style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                  onClick={() => setModelCat(catId)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="col" style={{ gap: 5, maxHeight: 200, overflowY: "auto", paddingRight: 2 }}>
              {filteredModels.length ? (
                filteredModels.map((m) => (
                  <button
                    key={m.id}
                    className={cx("model-card-mini", opts.model === m.id && "on")}
                    onClick={() => setOpts({ model: m.id })}
                  >
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <b style={{ fontSize: 12.5 }}>{m.name}</b>
                      {opts.model === m.id && <Check size={14} color="var(--accent)" />}
                    </div>
                    <span>{m.desc}</span>
                  </button>
                ))
              ) : (
                <span className="faint" style={{ fontSize: 11.5, padding: "6px 2px" }}>
                  No matching models
                </span>
              )}
            </div>

            <div className="sec-label">
              <span>Hybrid Model Blending</span>
              {opts.secondModel && (
                <span className="badge">
                  {opts.chainMode === "sequential" ? "2-Stage Chain" : `${Math.round(opts.modelMix * 100)}% Mix`}
                </span>
              )}
            </div>
            <select
              className="select-native"
              aria-label="Hybrid blending model"
              value={opts.secondModel ?? ""}
              onChange={(e) => setOpts({ secondModel: e.target.value || null })}
            >
              <option value="">Off (Single Model)</option>
              {models
                .filter((m) => m.id !== opts.model)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {opts.chainMode === "sequential" ? `Chain → ${m.name}` : `Blend with ${m.name}`}
                  </option>
                ))}
            </select>
            {opts.secondModel && (
              <>
                <div className="segmented" style={{ width: "100%", justifyContent: "space-between" }}>
                  <button
                    className={cx(opts.chainMode !== "sequential" && "on")}
                    style={{ flex: 1, justifyContent: "center" }}
                    onClick={() => setOpts({ chainMode: "parallel" })}
                  >
                    Parallel Blend
                  </button>
                  <button
                    className={cx(opts.chainMode === "sequential" && "on")}
                    style={{ flex: 1, justifyContent: "center" }}
                    onClick={() => setOpts({ chainMode: "sequential" })}
                  >
                    Sequential Chain
                  </button>
                </div>
                {opts.chainMode === "sequential" ? (
                  <div className="col" style={{ gap: 4 }}>
                    <select
                      className="select-native"
                      aria-label="Stage 1 Scale"
                      value={opts.chainMidScale}
                      onChange={(e) => setOpts({ chainMidScale: Number(e.target.value) })}
                    >
                      <option value={1}>Stage 1: 1× Restore First</option>
                      <option value={2}>Stage 1: 2× Half-Step Upscale</option>
                    </select>
                    <span className="faint" style={{ fontSize: 11 }}>
                      Runs Primary → Secondary sequentially on GPU
                    </span>
                  </div>
                ) : (
                  <Slider
                    label="Blend Weight (Model 2)"
                    value={opts.modelMix}
                    min={0.05}
                    max={0.95}
                    step={0.05}
                    fmt={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setOpts({ modelMix: v })}
                  />
                )}
              </>
            )}

            <div className="sec-label">Output Scale &amp; Target Size</div>
            <div className="segmented" style={{ width: "100%", justifyContent: "space-between" }}>
              {(["1.5", "2", "3", "4", "6", "8", "custom"] as const).map((m) => (
                <button
                  key={m}
                  className={cx(opts.mode === m && "on")}
                  style={{ flex: 1, padding: "0 4px", justifyContent: "center" }}
                  onClick={() => setOpts({ mode: m })}
                >
                  {m === "custom" ? "Custom" : `${m}×`}
                </button>
              ))}
            </div>

            {opts.mode === "custom" && (
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    placeholder="Width"
                    value={opts.width ?? ""}
                    onChange={(e) => setOpts({ width: e.target.value ? Number(e.target.value) : null })}
                  />
                  <span className="faint">×</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    placeholder="Height"
                    value={opts.height ?? ""}
                    onChange={(e) => setOpts({ height: e.target.value ? Number(e.target.value) : null })}
                  />
                </div>
                <div className="row wrap" style={{ gap: 5 }}>
                  {[
                    ["1080p", 1920, 1080],
                    ["1440p", 2560, 1440],
                    ["UW 3440", 3440, 1440],
                    ["4K", 3840, 2160],
                    ["5K", 5120, 2880],
                    ["8K", 7680, 4320],
                    ["Phone", 1080, 2400],
                    ["Square", 1024, 1024],
                  ].map(([l, pw, ph]) => (
                    <button key={String(l)} className="btn sm" onClick={() => setOpts({ width: pw as number, height: ph as number })}>
                      {l}
                    </button>
                  ))}
                </div>
                <select
                  className="select-native"
                  value={opts.fitMode}
                  onChange={(e) => setOpts({ fitMode: e.target.value as any })}
                >
                  <option value="contain">Contain inside box (keep aspect)</option>
                  <option value="cover">Cover &amp; center-crop exact size</option>
                  <option value="stretch">Stretch to exact dimensions</option>
                </select>
              </div>
            )}

            <div className="faint" style={{ fontSize: 11.5 }}>
              Target: <b style={{ color: "var(--text)" }}>{ow} × {oh}</b> px ({((ow * oh) / 1_000_000).toFixed(1)} MP)
              {opts.crop ? " (cropped)" : ""}
            </div>

            <label className="toggle-row">
              <span className="grow">
                True Multi-Pass AI
                <small>Runs 2 neural passes for &gt;4× scales</small>
              </span>
              <button
                type="button"
                className={cx("toggle", opts.multiPass && "on")}
                onClick={() => setOpts({ multiPass: !opts.multiPass })}
              />
            </label>
            <label className="toggle-row">
              <span className="grow">
                Max Quality (TTA 8×)
                <small>8-way geometric ensemble, ~8× slower</small>
              </span>
              <button
                type="button"
                className={cx("toggle", opts.tta && "on")}
                onClick={() => setOpts({ tta: !opts.tta })}
              />
            </label>
          </>
        )}

        {tab === "pre" && (
          <>
            <div className="sec-label">Pre-Processing (Before AI)</div>
            <Slider
              label="Pre-Resize Input"
              value={opts.preScale}
              min={0.5}
              max={1}
              step={0.05}
              fmt={(v) => `${Math.round(v * 100)}%`}
              hint="Shrink slightly first to tame soft/blurry oversized images"
              onChange={(v) => setOpts({ preScale: v })}
            />
            <Slider
              label="Pre-Denoise (De-JPEG)"
              value={opts.preDenoise}
              min={0}
              max={1}
              step={0.05}
              fmt={(v) => `${Math.round(v * 100)}%`}
              hint="Edge-preserving cleanup before AI amplifies noise"
              onChange={(v) => setOpts({ preDenoise: v })}
            />

            <div className="sec-label">Transparency, Alpha &amp; Animation</div>
            <label className="toggle-row">
              <span className="grow">
                Alpha Edge-Bleeding
                <small>Prevents black/white halo fringes on cutouts &amp; sprites</small>
              </span>
              <button
                type="button"
                className={cx("toggle", opts.alphaBleed && "on")}
                onClick={() => setOpts({ alphaBleed: !opts.alphaBleed })}
              />
            </label>
            <div className="col" style={{ gap: 4 }}>
              <span style={{ fontSize: 12 }}>Alpha Mask Upscale</span>
              <select
                className="select-native"
                value={opts.alphaMode}
                onChange={(e) => setOpts({ alphaMode: e.target.value as any })}
              >
                <option value="lanczos">Linear Lanczos3 (fast &amp; clean)</option>
                <option value="ai">Dedicated AI Alpha Pass (crisp vector cutouts)</option>
              </select>
            </div>
            <label className="toggle-row">
              <span className="grow">
                Preserve Animated GIF Frames
                <small>{isAnimatedGif ? "Animated GIF detected — upscales all frames" : "Upscales every frame & delay for animated GIFs"}</small>
              </span>
              <button
                type="button"
                className={cx("toggle", opts.preserveAnimation && "on")}
                onClick={() => setOpts({ preserveAnimation: !opts.preserveAnimation })}
              />
            </label>
          </>
        )}

        {tab === "finish" && (
          <>
            {histogram && <Histogram data={histogram} />}

            <div className="sec-label">
              <span>Linear-Light Finishing</span>
              <button
                className="link-btn row"
                style={{ gap: 4 }}
                onClick={() =>
                  setOpts({
                    strength: 1,
                    colorPreserve: 0.35,
                    sharpenAmount: 0.12,
                    sharpenRadius: 1.0,
                    sharpenThreshold: 2,
                    clarity: 0,
                    postDenoise: 0,
                    defringe: 0,
                    grain: 0,
                    exposure: 0,
                    contrast: 0,
                    shadows: 0,
                    highlights: 0,
                    vibrance: 0,
                    warmth: 0,
                  })
                }
              >
                <RotateCcw size={11} /> Reset
              </button>
            </div>
            {hasCachedResult && (
              <div className="row" style={{ gap: 6, background: "rgba(52,211,153,0.09)", padding: "6px 8px", borderRadius: 8, border: "1px solid rgba(52,211,153,0.25)" }}>
                <span className="grow" style={{ fontSize: 11, color: "#a7f3d0" }}>
                  {liveBusy ? "Updating live preview…" : "Live preview active — instant GPU-free tweaks"}
                </span>
                <button className="btn sm primary" onClick={onSaveRefinish}>
                  Save File
                </button>
              </div>
            )}

            <Slider label="AI Strength" value={opts.strength} min={0} max={1} step={0.02} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ strength: v })} />
            <Slider label="Color Fidelity Lock" value={opts.colorPreserve} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} hint="Matches original palette & skin tones" onChange={(v) => setOpts({ colorPreserve: v })} />
            <Slider label="Luma Sharpen" value={opts.sharpenAmount} min={0} max={1.2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ sharpenAmount: v })} />
            <Slider label="Sharpen Radius" value={opts.sharpenRadius} min={0.4} max={2.5} step={0.1} fmt={(v) => `${v.toFixed(1)} px`} onChange={(v) => setOpts({ sharpenRadius: v })} />
            <Slider label="Clarity (Micro-Contrast)" value={opts.clarity} min={-0.3} max={0.8} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ clarity: v })} />
            <Slider label="Chromatic Defringe" value={opts.defringe} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} hint="Removes purple/green color fringes on crisp edges" onChange={(v) => setOpts({ defringe: v })} />
            <Slider label="Post-Denoise" value={opts.postDenoise} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ postDenoise: v })} />
            <Slider label="Organic Film Grain" value={opts.grain} min={0} max={0.8} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ grain: v })} />
            <Slider label="Exposure" value={opts.exposure} min={-0.5} max={0.5} step={0.05} fmt={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`} onChange={(v) => setOpts({ exposure: v })} />
            <Slider label="Contrast" value={opts.contrast} min={-0.4} max={0.4} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ contrast: v })} />
            <Slider label="Shadows" value={opts.shadows} min={-0.5} max={0.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ shadows: v })} />
            <Slider label="Highlights" value={opts.highlights} min={-0.5} max={0.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ highlights: v })} />
            <Slider label="Vibrance" value={opts.vibrance} min={-0.4} max={0.5} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ vibrance: v })} />
            <Slider label="Warmth" value={opts.warmth} min={-0.4} max={0.4} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOpts({ warmth: v })} />

            <div className="col" style={{ gap: 4 }}>
              <span style={{ fontSize: 12 }}>Resampling Kernel</span>
              <select className="select-native" value={opts.resizeKernel} onChange={(e) => setOpts({ resizeKernel: e.target.value as any })}>
                <option value="lanczos3">Lanczos3 (Linear Light · Crisp)</option>
                <option value="mitchell">Mitchell-Netravali (Balanced)</option>
                <option value="catmullrom">Catmull-Rom (Sharp Cubic)</option>
                <option value="bilinear">Bilinear (Soft)</option>
                <option value="nearest">Nearest Neighbor (Pixel Art)</option>
              </select>
            </div>
          </>
        )}

        {tab === "export" && (
          <>
            <div className="sec-label">Format &amp; Encoding</div>
            <div className="segmented" style={{ width: "100%", justifyContent: "space-between" }}>
              {(["png", "jpg", "webp", "avif", "tiff", "gif", "ico"] as const).map((fmt) => (
                <button
                  key={fmt}
                  className={cx(opts.format === fmt && "on")}
                  style={{ flex: 1, padding: "0 2px", justifyContent: "center", textTransform: "uppercase", fontSize: 11 }}
                  onClick={() => setOpts({ format: fmt })}
                >
                  {fmt}
                </button>
              ))}
            </div>

            {opts.format === "png" && (
              <>
                <select className="select-native" value={opts.pngCompression} onChange={(e) => setOpts({ pngCompression: e.target.value as any })}>
                  <option value="fast">PNG Compression: Fast</option>
                  <option value="balanced">PNG Compression: Balanced</option>
                  <option value="max">PNG Compression: Maximum (Smallest)</option>
                </select>
                <label className="toggle-row">
                  <span className="grow">
                    16-Bit Color Depth PNG
                    <small>Studio-grade 16 bits/channel archival export</small>
                  </span>
                  <button
                    type="button"
                    className={cx("toggle", opts.png16bit && "on")}
                    onClick={() => setOpts({ png16bit: !opts.png16bit })}
                  />
                </label>
              </>
            )}

            {opts.format === "ico" && (
              <span className="faint" style={{ fontSize: 11.5 }}>
                Exports a multi-resolution Windows icon (.ico) containing 256, 128, 64, 48, 32, and 16 px frames.
              </span>
            )}

            {opts.format === "webp" && (
              <label className="toggle-row">
                <span className="grow">Lossless WebP</span>
                <button
                  type="button"
                  className={cx("toggle", opts.webpLossless && "on")}
                  onClick={() => setOpts({ webpLossless: !opts.webpLossless })}
                />
              </label>
            )}

            {(opts.format === "jpg" || opts.format === "avif" || (opts.format === "webp" && !opts.webpLossless)) && (
              <>
                <Slider
                  label="Encoder Quality"
                  value={opts.quality}
                  min={50}
                  max={100}
                  step={1}
                  fmt={(v) => `${v}%`}
                  onChange={(v) => setOpts({ quality: v })}
                />
                <div className="col" style={{ gap: 5 }}>
                  <div className="sec-label" style={{ paddingTop: 2 }}>
                    <span>Target Max File Size</span>
                    {opts.maxFileSizeKb ? <span className="badge accent">{opts.maxFileSizeKb} KB</span> : null}
                  </div>
                  <div className="row wrap" style={{ gap: 4 }}>
                    {(
                      [
                        ["Off", null],
                        ["2 MB Web", 2000],
                        ["8 MB Discord", 8000],
                        ["10 MB", 10000],
                      ] as const
                    ).map(([label, kb]) => (
                      <button
                        key={label}
                        className={cx("chip", opts.maxFileSizeKb === kb && "on")}
                        style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                        onClick={() => setOpts({ maxFileSizeKb: kb })}
                      >
                        {label}
                      </button>
                    ))}
                    <input
                      className="input"
                      type="number"
                      min={50}
                      max={50000}
                      placeholder="KB"
                      aria-label="Custom max size KB"
                      style={{ width: 72, height: 24, fontSize: 11, padding: "0 6px" }}
                      value={opts.maxFileSizeKb ?? ""}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setOpts({ maxFileSizeKb: e.target.value && val > 0 ? Math.min(50000, Math.max(50, Math.round(val))) : null });
                      }}
                    />
                  </div>
                </div>
              </>
            )}

            <div className="sec-label">Output Destination</div>
            <select className="select-native" value={opts.outMode} onChange={(e) => setOpts({ outMode: e.target.value as any })}>
              <option value="custom">Dedicated Output Folder</option>
              <option value="same_folder">Same Folder as Original</option>
              <option value="subfolder">Subfolder Next to Original</option>
            </select>

            {opts.outMode === "custom" && (
              <>
                <div className="row" style={{ gap: 6 }}>
                  <FolderOpen size={14} className="faint" />
                  <span className="ellipsis grow" style={{ fontSize: 12 }} title={opts.outDir || defaultOutDir}>
                    {opts.outDir || defaultOutDir || "Pictures\\Magick Upscaled"}
                  </span>
                  <button
                    className="btn sm"
                    onClick={async () => {
                      const d = await pickSingleFolder("Choose output folder");
                      if (d) setOpts({ outDir: d });
                    }}
                  >
                    Change
                  </button>
                </div>
                <label className="toggle-row">
                  <span className="grow">
                    Preserve subfolder tree
                    <small>Mirrors nested folder hierarchy under output</small>
                  </span>
                  <button
                    type="button"
                    className={cx("toggle", opts.preserveTree && "on")}
                    onClick={() => setOpts({ preserveTree: !opts.preserveTree })}
                  />
                </label>
              </>
            )}

            {opts.outMode === "subfolder" && (
              <input
                className="input"
                placeholder="Subfolder name"
                value={opts.subfolderName}
                onChange={(e) => setOpts({ subfolderName: e.target.value })}
              />
            )}

            <div className="sec-label">Filename Template</div>
            <input
              className="input mono"
              value={opts.nameTemplate}
              onChange={(e) => setOpts({ nameTemplate: e.target.value })}
              placeholder="{name} ({scale}, {model})"
            />
            <span className="faint" style={{ fontSize: 11 }}>
              Example: <span className="mono">{previewFilename(opts.nameTemplate, sampleName, opts.model, scaleLabel, ow, oh, opts.format)}</span>
            </span>

            <select className="select-native" value={opts.overwritePolicy} onChange={(e) => setOpts({ overwritePolicy: e.target.value as any })}>
              <option value="rename">If exists: Auto-rename (1), (2)</option>
              <option value="skip">If exists: Skip file</option>
              <option value="overwrite">If exists: Overwrite</option>
            </select>

            <label className="toggle-row">
              <span className="grow">
                Preserve EXIF &amp; ICC Color Profile
                <small>Keeps camera tags &amp; color space</small>
              </span>
              <button
                type="button"
                className={cx("toggle", opts.preserveMetadata && "on")}
                onClick={() => setOpts({ preserveMetadata: !opts.preserveMetadata })}
              />
            </label>
          </>
        )}
      </div>

      {/* Bottom CTAs */}
      <div className="col" style={{ gap: 6, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn grow" disabled={busy} onClick={onQuickPreview}>
            <ScanEye /> Quick Preview
          </button>
          <button className="btn primary grow" disabled={busy} onClick={onUpscaleOne}>
            {jobDone ? <Sparkles /> : <Wand2 />}
            {jobDone ? "Re-Upscale" : "Upscale This"}
          </button>
        </div>
      </div>
    </aside>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  fmt,
  hint,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fmt: (v: number) => string;
  hint?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="slider-row">
      <div className="row">
        <span className="grow">{label}</span>
        <b>{fmt(value)}</b>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <small>{hint}</small>}
    </div>
  );
}
