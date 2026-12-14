import {
  Check,
  Columns2,
  Crop,
  Crosshair,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Grid3x3,
  LayoutGrid,
  Maximize,
  RotateCcw,
  RotateCw,
  ScanEye,
  Search,
  SlidersHorizontal,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { imgUrl } from "../lib/api";
import type { CropRect, ModelInfo, UpscalePreview } from "../lib/types";
import { cx } from "../lib/util";

export type StageMode = "split" | "sbs" | "single" | "diff" | "preview" | "arena";

interface ZoomPan {
  zoom: number;
  x: number;
  y: number;
}

const ASPECT_RATIOS: { label: string; ratio: number | null }[] = [
  { label: "Free", ratio: null },
  { label: "16:9", ratio: 16 / 9 },
  { label: "21:9", ratio: 21 / 9 },
  { label: "4:3", ratio: 4 / 3 },
  { label: "1:1", ratio: 1 },
  { label: "9:16", ratio: 9 / 16 },
];

export function CompareStage({
  mode,
  setMode,
  beforeToken,
  afterToken,
  diffToken,
  previewData,
  models,
  selectedModel,
  onSelectModel,
  arenaModels,
  onToggleArenaModel,
  w,
  h,
  roi,
  onRoiChange,
  roiSize,
  onRoiSizeChange,
  crop,
  rotateDeg,
  flipH,
  flipV,
  onChangeCrop,
  onChangeTransform,
  onRunPreview,
  onRunArena,
  onRequestDiff,
  busy,
  busyText,
}: {
  mode: StageMode;
  setMode: (m: StageMode) => void;
  beforeToken: string;
  afterToken: string | null;
  diffToken: string | null;
  previewData: UpscalePreview | null;
  models: ModelInfo[];
  selectedModel: string;
  onSelectModel: (id: string) => void;
  arenaModels: string[];
  onToggleArenaModel: (id: string) => void;
  w: number;
  h: number;
  roi: { cx: number; cy: number };
  onRoiChange: (r: { cx: number; cy: number }) => void;
  roiSize: number;
  onRoiSizeChange: (s: number) => void;
  crop: CropRect | null;
  rotateDeg: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  onChangeCrop: (c: CropRect | null) => void;
  onChangeTransform: (patch: { rotateDeg?: 0 | 90 | 180 | 270; flipH?: boolean; flipV?: boolean }) => void;
  onRunPreview: () => void;
  onRunArena: () => void;
  onRequestDiff: () => void;
  busy: boolean;
  busyText?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ w: 400, h: 300 });
  const [split, setSplit] = useState(50);
  const [horizSplit, setHorizSplit] = useState(false);
  const [zp, setZp] = useState<ZoomPan>({ zoom: 1, x: 0, y: 0 });
  const [pixelGrid, setPixelGrid] = useState(false);
  const [holdBefore, setHoldBefore] = useState(false);
  const [pickingRoi, setPickingRoi] = useState(false);
  const [loupeOn, setLoupeOn] = useState(false);
  const [loupePos, setLoupePos] = useState<{ x: number; y: number; rx: number; ry: number } | null>(null);
  const [cropMode, setCropMode] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [arenaHeatmap, setArenaHeatmap] = useState(false);

  const dragRef = useRef<{ kind: "split" | "pan"; x: number; y: number; px: number; py: number } | null>(null);
  const cropDragRef = useRef<{
    kind: "move" | "nw" | "ne" | "sw" | "se";
    startX: number;
    startY: number;
    orig: CropRect;
  } | null>(null);

  const stageW = mode === "preview" && previewData ? previewData.size : w;
  const stageH = mode === "preview" && previewData ? previewData.size : h;

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || !stageW || !stageH) return;
      const f = Math.min((r.width - 20) / stageW, (r.height - 20) / stageH);
      setFit({ w: Math.max(40, stageW * f), h: Math.max(40, stageH * f) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageW, stageH, mode, cropMode]);

  useEffect(() => {
    setZp({ zoom: 1, x: 0, y: 0 });
  }, [beforeToken, mode]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === "Space") {
        e.preventDefault();
        setHoldBefore(true);
      } else if (e.key === "p" || e.key === "P") {
        setPixelGrid((v) => !v);
      } else if (e.key === "l" || e.key === "L") {
        setLoupeOn((v) => !v);
      } else if (e.key === "c" || e.key === "C") {
        if (!e.ctrlKey && !e.metaKey) setCropMode((v) => !v);
      } else if (e.key === "0") {
        setZp({ zoom: 1, x: 0, y: 0 });
      } else if (e.key === "=" || e.key === "+") {
        setZp((z) => ({ ...z, zoom: Math.min(32, z.zoom * 1.25) }));
      } else if (e.key === "-") {
        setZp((z) => {
          const nz = Math.max(1, z.zoom / 1.25);
          return nz <= 1.01 ? { zoom: 1, x: 0, y: 0 } : { ...z, zoom: nz };
        });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setHoldBefore(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const clampPan = (x: number, y: number, z: number) => {
    const mx = (fit.w * (z - 1)) / 2 + 120;
    const my = (fit.h * (z - 1)) / 2 + 120;
    return { x: Math.max(-mx, Math.min(mx, x)), y: Math.max(-my, Math.min(my, y)) };
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const nz = Math.max(1, Math.min(32, zp.zoom * (e.deltaY < 0 ? 1.22 : 1 / 1.22)));
    if (nz <= 1.01) {
      setZp({ zoom: 1, x: 0, y: 0 });
      return;
    }
    const cx = e.clientX - (r.left + r.width / 2);
    const cy = e.clientY - (r.top + r.height / 2);
    const k = nz / zp.zoom;
    const p = clampPan(cx - (cx - zp.x) * k, cy - (cy - zp.y) * k, nz);
    setZp({ zoom: nz, ...p });
  };

  const setZoomPreset = (z: number) => {
    if (z <= 1) setZp({ zoom: 1, x: 0, y: 0 });
    else setZp((prev) => ({ zoom: z, ...clampPan(prev.x, prev.y, z) }));
  };

  const activeBefore = mode === "preview" && previewData ? imgUrl(previewData.before) : imgUrl(beforeToken);
  const activeAfter =
    mode === "preview" && previewData?.items[0]
      ? imgUrl(previewData.items[0].token)
      : afterToken
        ? imgUrl(afterToken)
        : null;

  const transformCss = [
    rotateDeg ? `rotate(${rotateDeg}deg)` : "",
    flipH ? "scaleX(-1)" : "",
    flipV ? "scaleY(-1)" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const tStyle = `translate(${zp.x}px, ${zp.y}px) scale(${zp.zoom})`;
  const imgStyle: React.CSSProperties = {
    width: fit.w,
    height: fit.h,
    transform: tStyle,
    imageRendering: pixelGrid || zp.zoom >= 4 ? "pixelated" : undefined,
  };

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id;

  const updateRoiFromPointer = (e: React.PointerEvent) => {
    const frame = (e.currentTarget as HTMLElement).querySelector(".cmp-frame");
    if (!frame) return;
    const r = frame.getBoundingClientRect();
    const cx = Math.max(0.05, Math.min(0.95, (e.clientX - r.left) / r.width));
    const cy = Math.max(0.05, Math.min(0.95, (e.clientY - r.top) / r.height));
    onRoiChange({ cx, cy });
  };

  const activeCrop: CropRect = crop ?? { x: 0.08, y: 0.08, w: 0.84, h: 0.84 };

  const applyAspect = (ratio: number | null) => {
    setAspectRatio(ratio);
    if (!ratio) {
      onChangeCrop(crop ?? { x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
      return;
    }
    const imgRatio = Math.max(0.1, w / Math.max(1, h));
    let nw = 0.8;
    let nh = (nw * imgRatio) / ratio;
    if (nh > 0.88) {
      nh = 0.88;
      nw = (nh * ratio) / imgRatio;
    }
    onChangeCrop({
      x: Math.max(0, (1 - nw) / 2),
      y: Math.max(0, (1 - nh) / 2),
      w: Math.min(1, nw),
      h: Math.min(1, nh),
    });
  };

  const onCropPointerMove = (e: React.PointerEvent) => {
    const d = cropDragRef.current;
    if (!d) return;
    const dx = (e.clientX - d.startX) / Math.max(1, fit.w);
    const dy = (e.clientY - d.startY) / Math.max(1, fit.h);
    const o = d.orig;
    let nx = o.x;
    let ny = o.y;
    let nw = o.w;
    let nh = o.h;
    const minS = 0.08;
    if (d.kind === "move") {
      nx = Math.max(0, Math.min(1 - o.w, o.x + dx));
      ny = Math.max(0, Math.min(1 - o.h, o.y + dy));
    } else if (d.kind === "se") {
      nw = Math.max(minS, Math.min(1 - o.x, o.w + dx));
      nh = Math.max(minS, Math.min(1 - o.y, o.h + dy));
    } else if (d.kind === "nw") {
      nx = Math.max(0, Math.min(o.x + o.w - minS, o.x + dx));
      ny = Math.max(0, Math.min(o.y + o.h - minS, o.y + dy));
      nw = o.x + o.w - nx;
      nh = o.y + o.h - ny;
    } else if (d.kind === "ne") {
      ny = Math.max(0, Math.min(o.y + o.h - minS, o.y + dy));
      nw = Math.max(minS, Math.min(1 - o.x, o.w + dx));
      nh = o.y + o.h - ny;
    } else if (d.kind === "sw") {
      nx = Math.max(0, Math.min(o.x + o.w - minS, o.x + dx));
      nw = o.x + o.w - nx;
      nh = Math.max(minS, Math.min(1 - o.y, o.h + dy));
    }
    if (aspectRatio && d.kind !== "move") {
      const imgRatio = Math.max(0.1, w / Math.max(1, h));
      nh = Math.min(1 - ny, (nw * imgRatio) / aspectRatio);
    }
    onChangeCrop({ x: nx, y: ny, w: nw, h: nh });
  };

  const updateLoupe = (e: React.PointerEvent) => {
    if (!loupeOn || cropMode || mode === "arena") {
      if (loupePos) setLoupePos(null);
      return;
    }
    const stageRect = boxRef.current?.getBoundingClientRect();
    const frame = (e.currentTarget as HTMLElement).querySelector(".cmp-frame")?.getBoundingClientRect();
    if (!stageRect || !frame) return;
    setLoupePos({
      x: e.clientX - stageRect.left,
      y: e.clientY - stageRect.top,
      rx: Math.max(0, Math.min(1, (e.clientX - frame.left) / frame.width)),
      ry: Math.max(0, Math.min(1, (e.clientY - frame.top) / frame.height)),
    });
  };

  const minimapJump = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width - 0.5;
    const fy = (e.clientY - r.top) / r.height - 0.5;
    const p = clampPan(-fx * fit.w * zp.zoom, -fy * fit.h * zp.zoom, zp.zoom);
    setZp((z) => ({ ...z, ...p }));
  };

  return (
    <div className="stage-pane panel">
      <div className="stage-bar">
        <div className="segmented">
          <button className={cx(mode === "split" && "on")} onClick={() => setMode("split")}>
            <SlidersHorizontal /> Split
          </button>
          <button className={cx(mode === "sbs" && "on")} onClick={() => setMode("sbs")}>
            <Columns2 /> Side
          </button>
          <button className={cx(mode === "single" && "on")} onClick={() => setMode("single")}>
            <Eye /> {holdBefore ? "Before" : "Single"}
          </button>
          <button
            className={cx(mode === "diff" && "on")}
            disabled={!afterToken}
            onClick={() => {
              setMode("diff");
              onRequestDiff();
            }}
          >
            <Sparkles /> Diff
          </button>
          <button
            className={cx(mode === "preview" && "on")}
            onClick={() => {
              setMode("preview");
              onRunPreview();
            }}
          >
            <ScanEye /> Preview
          </button>
          <button
            className={cx(mode === "arena" && "on")}
            onClick={() => {
              setMode("arena");
              onRunArena();
            }}
          >
            <LayoutGrid /> Arena
          </button>
        </div>

        <div className="row" style={{ marginLeft: "auto", gap: 3 }}>
          {mode === "split" && afterToken && (
            <button
              className="icon-btn sm"
              title={horizSplit ? "Switch to vertical split" : "Switch to horizontal split"}
              onClick={() => setHorizSplit((v) => !v)}
            >
              {horizSplit ? <FlipVertical2 /> : <FlipHorizontal2 />}
            </button>
          )}
          <button
            className={cx("icon-btn sm", loupeOn && "on")}
            title="Magnifier Loupe (L)"
            onClick={() => {
              setLoupeOn((v) => !v);
              setLoupePos(null);
            }}
          >
            <Search />
          </button>
          <button
            className={cx("icon-btn sm", cropMode && "on")}
            title="Crop & Transform (C)"
            onClick={() => {
              if (mode === "arena" || mode === "preview") setMode("split");
              setCropMode((v) => !v);
            }}
          >
            <Crop />
          </button>
          <button
            className={cx("icon-btn sm", pickingRoi && "on")}
            title="Click image to set Preview / Arena region"
            onClick={() => {
              if (mode === "preview" || mode === "arena") setMode("split");
              setPickingRoi((v) => !v);
            }}
          >
            <Crosshair />
          </button>
          <select
            className="select-native"
            style={{ width: 68, height: 26, fontSize: 11, padding: "0 4px" }}
            title="Preview ROI crop size"
            value={roiSize}
            onChange={(e) => onRoiSizeChange(Number(e.target.value))}
          >
            <option value={128}>128px</option>
            <option value={256}>256px</option>
            <option value={384}>384px</option>
            <option value={512}>512px</option>
          </select>
          <button className={cx("icon-btn sm", pixelGrid && "on")} title="Nearest-neighbor pixel view (P)" onClick={() => setPixelGrid((v) => !v)}>
            <Grid3x3 />
          </button>
          <button className="icon-btn sm" title="Zoom out (-)" onClick={() => setZoomPreset(Math.max(1, zp.zoom / 1.4))}>
            <ZoomOut />
          </button>
          <button className="btn sm ghost" style={{ padding: "0 5px", fontSize: 11 }} onClick={() => setZoomPreset(1)}>
            {zp.zoom <= 1.01 ? "Fit" : `${Math.round(zp.zoom * 100)}%`}
          </button>
          <button className="btn sm ghost" style={{ padding: "0 5px", fontSize: 11 }} onClick={() => setZoomPreset(2)}>
            200%
          </button>
          <button className="icon-btn sm" title="Zoom in (+)" onClick={() => setZoomPreset(Math.min(32, zp.zoom * 1.4))}>
            <ZoomIn />
          </button>
        </div>
      </div>

      {cropMode && (
        <div className="crop-bar">
          <span className="faint">Aspect:</span>
          {ASPECT_RATIOS.map((ar) => (
            <button
              key={ar.label}
              className={cx("chip", aspectRatio === ar.ratio && "on")}
              style={{ height: 22, padding: "0 8px", fontSize: 11 }}
              onClick={() => applyAspect(ar.ratio)}
            >
              {ar.label}
            </button>
          ))}
          <span className="grow" />
          <button
            className="btn sm"
            title="Rotate 90° clockwise"
            onClick={() => onChangeTransform({ rotateDeg: ((rotateDeg + 90) % 360) as any })}
          >
            <RotateCw size={12} /> {rotateDeg}°
          </button>
          <button
            className={cx("btn sm", flipH && "primary")}
            onClick={() => onChangeTransform({ flipH: !flipH })}
          >
            Flip H
          </button>
          <button
            className={cx("btn sm", flipV && "primary")}
            onClick={() => onChangeTransform({ flipV: !flipV })}
          >
            Flip V
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              onChangeCrop(null);
              onChangeTransform({ rotateDeg: 0, flipH: false, flipV: false });
              setAspectRatio(null);
            }}
          >
            <RotateCcw size={12} /> Reset
          </button>
          <button className="btn sm primary" onClick={() => setCropMode(false)}>
            Done
          </button>
        </div>
      )}

      {mode === "arena" && (
        <div className="arena-bar">
          <span className="faint">Models:</span>
          {models.slice(0, 8).map((m) => {
            const on = arenaModels.includes(m.id);
            return (
              <button
                key={m.id}
                className={cx("chip", on && "on")}
                style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                onClick={() => onToggleArenaModel(m.id)}
              >
                {m.name}
              </button>
            );
          })}
          <span className="grow" />
          <button
            className={cx("chip", arenaHeatmap && "on")}
            style={{ height: 22, fontSize: 11 }}
            onClick={() => setArenaHeatmap((v) => !v)}
          >
            <Sparkles size={11} /> Heatmap
          </button>
          <button className="btn sm primary" style={{ height: 23, fontSize: 11 }} onClick={onRunArena}>
            Refresh Arena
          </button>
        </div>
      )}

      <div className="stage-canvas" ref={boxRef} onPointerLeave={() => setLoupePos(null)}>
        {(mode === "split" || mode === "preview") && (
          <div
            className={cx("cmp", (zp.zoom > 1 || !activeAfter || cropMode) && "zoomed")}
            onWheel={onWheel}
            onDoubleClick={() => !cropMode && setZoomPreset(zp.zoom > 1.05 ? 1 : 3)}
            onPointerDown={(e) => {
              if (cropMode) return;
              if (pickingRoi) {
                updateRoiFromPointer(e);
                setPickingRoi(false);
                return;
              }
              const target = e.target as HTMLElement;
              const isHandle = !!target.closest(".cmp-handle");
              const kind: "split" | "pan" = isHandle ? "split" : !activeAfter || zp.zoom > 1.05 ? "pan" : "split";
              dragRef.current = { kind, x: e.clientX, y: e.clientY, px: zp.x, py: zp.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              if (kind === "split" && activeAfter) {
                const frame = (e.currentTarget as HTMLElement).querySelector(".cmp-frame")!.getBoundingClientRect();
                const pct = horizSplit
                  ? ((e.clientY - frame.top) / frame.height) * 100
                  : ((e.clientX - frame.left) / frame.width) * 100;
                setSplit(Math.max(0, Math.min(100, pct)));
              }
            }}
            onPointerMove={(e) => {
              updateLoupe(e);
              if (cropMode) {
                onCropPointerMove(e);
                return;
              }
              const d = dragRef.current;
              if (!d) return;
              if (d.kind === "split" && activeAfter) {
                const frame = (e.currentTarget as HTMLElement).querySelector(".cmp-frame")!.getBoundingClientRect();
                const pct = horizSplit
                  ? ((e.clientY - frame.top) / frame.height) * 100
                  : ((e.clientX - frame.left) / frame.width) * 100;
                setSplit(Math.max(0, Math.min(100, pct)));
              } else {
                const p = clampPan(d.px + e.clientX - d.x, d.py + e.clientY - d.y, zp.zoom);
                setZp((z) => ({ ...z, ...p }));
              }
            }}
            onPointerUp={() => {
              dragRef.current = null;
              cropDragRef.current = null;
            }}
          >
            <div className="cmp-frame" style={{ width: fit.w, height: fit.h }}>
              {activeAfter && !holdBefore && !cropMode && (
                <div className="cmp-layer">
                  <img
                    src={activeAfter}
                    alt="After"
                    draggable={false}
                    style={{ ...imgStyle, transform: `${tStyle} ${transformCss}` }}
                  />
                </div>
              )}
              <div
                className="cmp-layer"
                style={
                  activeAfter && !holdBefore && !cropMode
                    ? {
                        clipPath: horizSplit
                          ? `inset(0 0 ${100 - split}% 0)`
                          : `inset(0 ${100 - split}% 0 0)`,
                      }
                    : undefined
                }
              >
                <img
                  src={activeBefore}
                  alt="Before"
                  draggable={false}
                  style={{ ...imgStyle, transform: `${tStyle} ${transformCss}` }}
                />
              </div>
              {activeAfter && !holdBefore && !cropMode && (
                <>
                  <div
                    className={cx("cmp-handle", horizSplit && "horiz")}
                    style={horizSplit ? { top: `${split}%` } : { left: `${split}%` }}
                  >
                    <span>
                      <Maximize size={14} />
                    </span>
                  </div>
                  <span className="cmp-tag left">{mode === "preview" ? "Classic Resize" : "Before"}</span>
                  <span className="cmp-tag right">{mode === "preview" ? "AI Preview" : "AI Upscaled"}</span>
                </>
              )}
              {cropMode && (
                <div
                  className="crop-box"
                  style={{
                    left: `${activeCrop.x * 100}%`,
                    top: `${activeCrop.y * 100}%`,
                    width: `${activeCrop.w * 100}%`,
                    height: `${activeCrop.h * 100}%`,
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    cropDragRef.current = { kind: "move", startX: e.clientX, startY: e.clientY, orig: activeCrop };
                    (e.currentTarget.closest(".cmp") as HTMLElement)?.setPointerCapture(e.pointerId);
                  }}
                >
                  <div className="crop-thirds" />
                  {(["nw", "ne", "sw", "se"] as const).map((dir) => (
                    <div
                      key={dir}
                      className={`crop-handle ${dir}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        cropDragRef.current = { kind: dir, startX: e.clientX, startY: e.clientY, orig: activeCrop };
                        (e.currentTarget.closest(".cmp") as HTMLElement)?.setPointerCapture(e.pointerId);
                      }}
                    />
                  ))}
                </div>
              )}
              {pickingRoi && (
                <div
                  className="roi-reticle"
                  style={{
                    left: `${roi.cx * 100}%`,
                    top: `${roi.cy * 100}%`,
                    width: Math.max(24, (roiSize / Math.max(1, w)) * fit.w),
                    height: Math.max(24, (roiSize / Math.max(1, h)) * fit.h),
                    transform: "translate(-50%, -50%)",
                  }}
                />
              )}
            </div>
          </div>
        )}

        {mode === "single" && (
          <div
            className="cmp pan-only"
            onWheel={onWheel}
            onPointerDown={(e) => {
              dragRef.current = { kind: "pan", x: e.clientX, y: e.clientY, px: zp.x, py: zp.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              updateLoupe(e);
              const d = dragRef.current;
              if (!d) return;
              const p = clampPan(d.px + e.clientX - d.x, d.py + e.clientY - d.y, zp.zoom);
              setZp((z) => ({ ...z, ...p }));
            }}
            onPointerUp={() => (dragRef.current = null)}
          >
            <div className="cmp-frame" style={{ width: fit.w, height: fit.h }}>
              <div className="cmp-layer">
                <img
                  src={holdBefore || !activeAfter ? activeBefore : activeAfter}
                  alt=""
                  style={{ ...imgStyle, transform: `${tStyle} ${transformCss}` }}
                  draggable={false}
                />
              </div>
              <span className="cmp-tag left">{holdBefore || !activeAfter ? "Before (Hold Space)" : "After"}</span>
            </div>
          </div>
        )}

        {mode === "sbs" && (
          <div
            className="sbs-grid"
            onWheel={onWheel}
            onPointerDown={(e) => {
              dragRef.current = { kind: "pan", x: e.clientX, y: e.clientY, px: zp.x, py: zp.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = dragRef.current;
              if (!d) return;
              const p = clampPan(d.px + e.clientX - d.x, d.py + e.clientY - d.y, zp.zoom);
              setZp((z) => ({ ...z, ...p }));
            }}
            onPointerUp={() => (dragRef.current = null)}
          >
            <div className="sbs-cell">
              <img
                src={activeBefore}
                alt="Before"
                draggable={false}
                style={{
                  maxWidth: "100%",
                  maxHeight: "100%",
                  transform: `${tStyle} ${transformCss}`,
                  imageRendering: pixelGrid || zp.zoom >= 4 ? "pixelated" : undefined,
                }}
              />
              <span className="cmp-tag left">Original</span>
            </div>
            <div className="sbs-cell">
              <img
                src={activeAfter ?? activeBefore}
                alt="After"
                draggable={false}
                style={{
                  maxWidth: "100%",
                  maxHeight: "100%",
                  transform: `${tStyle} ${transformCss}`,
                  imageRendering: pixelGrid || zp.zoom >= 4 ? "pixelated" : undefined,
                }}
              />
              <span className="cmp-tag left">{activeAfter ? "AI Upscaled" : "Not Upscaled Yet"}</span>
            </div>
          </div>
        )}

        {mode === "diff" && (
          <div className="cmp pan-only" onWheel={onWheel}>
            <div className="cmp-frame" style={{ width: fit.w, height: fit.h }}>
              <div className="cmp-layer">
                <img src={diffToken ? imgUrl(diffToken) : activeBefore} alt="Diff" style={imgStyle} draggable={false} />
              </div>
              <span className="cmp-tag left">Perceptual AI Detail Heatmap (5× amplified)</span>
            </div>
          </div>
        )}

        {mode === "arena" && previewData && (
          <div
            className="arena-grid"
            onWheel={onWheel}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              dragRef.current = { kind: "pan", x: e.clientX, y: e.clientY, px: zp.x, py: zp.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = dragRef.current;
              if (!d) return;
              const p = clampPan(d.px + e.clientX - d.x, d.py + e.clientY - d.y, zp.zoom);
              setZp((z) => ({ ...z, ...p }));
            }}
            onPointerUp={() => (dragRef.current = null)}
          >
            {[{ model: "", token: previewData.before, diffToken: previewData.before, ms: 0 }, ...previewData.items].map((it) => (
              <div key={it.model || "orig"} className={cx("arena-cell", it.model === selectedModel && "on")}>
                <div className="arena-img-wrap">
                  <img
                    src={imgUrl(arenaHeatmap && it.model ? it.diffToken : it.token)}
                    alt=""
                    draggable={false}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "contain",
                      transform: tStyle,
                      imageRendering: pixelGrid || zp.zoom >= 4 ? "pixelated" : undefined,
                    }}
                  />
                </div>
                <div className="arena-foot">
                  <span className="ellipsis grow">
                    <b>{it.model ? modelName(it.model) : "Classic Lanczos"}</b>
                    {it.ms > 0 && <span className="faint"> · {it.ms} ms</span>}
                  </span>
                  {it.model && (
                    <button
                      className={cx("btn sm", it.model === selectedModel ? "primary" : "")}
                      style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                      onClick={() => onSelectModel(it.model)}
                    >
                      {it.model === selectedModel ? (
                        <>
                          <Check size={11} /> Active
                        </>
                      ) : (
                        "Use"
                      )}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Floating Loupe Lens */}
        {loupeOn && loupePos && !cropMode && mode !== "arena" && (
          <div className="loupe-lens" style={{ left: loupePos.x, top: loupePos.y }}>
            <div className="loupe-half" style={{ clipPath: "inset(0 50% 0 0)" }}>
              <img
                src={activeBefore}
                alt=""
                style={{
                  position: "absolute",
                  width: fit.w * 3.5,
                  height: fit.h * 3.5,
                  left: 88 - loupePos.rx * fit.w * 3.5,
                  top: 88 - loupePos.ry * fit.h * 3.5,
                  imageRendering: pixelGrid ? "pixelated" : undefined,
                }}
              />
            </div>
            <div className="loupe-half" style={{ clipPath: "inset(0 0 0 50%)" }}>
              <img
                src={activeAfter ?? activeBefore}
                alt=""
                style={{
                  position: "absolute",
                  width: fit.w * 3.5,
                  height: fit.h * 3.5,
                  left: 88 - loupePos.rx * fit.w * 3.5,
                  top: 88 - loupePos.ry * fit.h * 3.5,
                  imageRendering: pixelGrid ? "pixelated" : undefined,
                }}
              />
            </div>
            <div className="loupe-split-line" />
            <span className="loupe-tag" style={{ left: 10 }}>Before</span>
            <span className="loupe-tag" style={{ right: 10 }}>After</span>
          </div>
        )}

        {/* Minimap Navigator when zoomed */}
        {zp.zoom > 1.3 && mode !== "arena" && (
          <div
            className="minimap"
            onPointerDown={(e) => {
              e.stopPropagation();
              minimapJump(e);
            }}
          >
            <img src={activeAfter ?? activeBefore} alt="" draggable={false} />
            <div
              className="minimap-box"
              style={{
                width: `${Math.min(100, 100 / zp.zoom)}%`,
                height: `${Math.min(100, 100 / zp.zoom)}%`,
                left: `${Math.max(0, Math.min(100 - 100 / zp.zoom, 50 - 50 / zp.zoom - (zp.x / (fit.w * zp.zoom)) * 100))}%`,
                top: `${Math.max(0, Math.min(100 - 100 / zp.zoom, 50 - 50 / zp.zoom - (zp.y / (fit.h * zp.zoom)) * 100))}%`,
              }}
            />
          </div>
        )}

        {busy && (
          <div className="stage-busy">
            <span className="spinner" style={{ width: 16, height: 16, borderRadius: "50%", border: "2px solid rgba(255,255,255,0.2)", borderTopColor: "var(--accent)", animation: "spin 0.8s linear infinite" }} />
            <span>{busyText || "Processing…"}</span>
          </div>
        )}
      </div>

      <div className="stage-foot">
        <span>
          {cropMode
            ? "Drag crop corners or choose aspect ratio · Rotate / Flip · Click Done when ready"
            : pickingRoi
              ? "Click anywhere on the image to place the Quick Preview / Model Arena region"
              : mode === "arena"
                ? `Synced Model Arena (${roiSize}×${roiSize} ROI at ${Math.round(roi.cx * 100)}%, ${Math.round(roi.cy * 100)}%) — pan/zoom all tiles together`
                : "Scroll to zoom · Drag handle to compare · Hold Space for Before · L Loupe · C Crop"}
        </span>
      </div>
    </div>
  );
}
