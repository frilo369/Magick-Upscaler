export interface GpuInfo {
  id: number;
  name: string;
  vramTotalMb?: number | null;
  vramUsedMb?: number | null;
  utilizationPct?: number | null;
  tempC?: number | null;
  driver?: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
  desc: string;
  category: string;
  nativeScale: number;
  speed: number;
  sharpness: number;
  realism: number;
  tags: string[];
  sizeBytes: number;
  builtin: boolean;
  modelDir: string;
}

export interface EngineInfo {
  available: boolean;
  engineName: string;
  models: ModelInfo[];
  gpus: GpuInfo[];
  gpu: number;
  outDir: string;
}

export type ScaleMode = "1.5" | "2" | "3" | "4" | "6" | "8" | "custom";
export type FitMode = "contain" | "cover" | "stretch";
export type ResizeKernel = "lanczos3" | "mitchell" | "catmullrom" | "bilinear" | "nearest";
export type ExportFormat = "png" | "jpg" | "webp" | "avif" | "tiff" | "bmp";
export type OutMode = "custom" | "same_folder" | "subfolder";
export type OverwritePolicy = "rename" | "skip" | "overwrite";

export interface UpscaleOpts {
  model: string;
  secondModel: string | null;
  modelMix: number;
  mode: ScaleMode;
  scale: number;
  width: number | null;
  height: number | null;
  fitMode: FitMode;
  multiPass: boolean;
  tta: boolean;
  tileSize: number;
  threads: string;

  preScale: number;
  preDenoise: number;
  alphaBleed: boolean;
  alphaMode: "ai" | "lanczos";

  strength: number;
  colorPreserve: number;
  sharpenAmount: number;
  sharpenRadius: number;
  sharpenThreshold: number;
  clarity: number;
  postDenoise: number;
  grain: number;
  exposure: number;
  contrast: number;
  vibrance: number;
  warmth: number;
  resizeKernel: ResizeKernel;

  format: ExportFormat;
  quality: number;
  webpLossless: boolean;
  pngCompression: "fast" | "balanced" | "max";
  outMode: OutMode;
  outDir: string | null;
  subfolderName: string;
  preserveTree: boolean;
  nameTemplate: string;
  overwritePolicy: OverwritePolicy;
  preserveMetadata: boolean;

  name?: string | null;
  baseDir?: string | null;
}

export interface PickedImage {
  path: string;
  name: string;
  token: string;
  width: number;
  height: number;
  size: number;
  hasAlpha: boolean;
  baseDir?: string | null;
}

export interface UpscaleDone {
  output: string;
  token: string;
  width: number;
  height: number;
  outSize: number;
  ms: number;
  mpPerSec: number;
}

export interface RefinishResult {
  token: string;
  width: number;
  height: number;
  ms: number;
}

export interface PreviewItem {
  model: string;
  token: string;
  diffToken: string;
  ms: number;
}

export interface UpscalePreview {
  before: string;
  items: PreviewItem[];
  size: number;
  cropX: number;
  cropY: number;
  cropSide: number;
}

export interface PresetRow {
  id: string;
  name: string;
  desc: string;
  category: string;
  builtin: boolean;
  optsJson: string;
  createdAt: number;
}

export interface HistoryRow {
  id: string;
  srcPath: string;
  outPath: string;
  srcName: string;
  srcW: number;
  srcH: number;
  outW: number;
  outH: number;
  outSize: number;
  model: string;
  secondModel?: string | null;
  scaleLabel: string;
  format: string;
  ms: number;
  mpPerSec: number;
  optsJson: string;
  createdAt: number;
}

export interface BenchmarkItem {
  id: string;
  ms: number;
  mpPerSec: number;
}

export const DEFAULT_OPTS: UpscaleOpts = {
  model: "4xNomos8kSC",
  secondModel: null,
  modelMix: 0.35,
  mode: "4",
  scale: 4,
  width: 3840,
  height: 2160,
  fitMode: "contain",
  multiPass: true,
  tta: false,
  tileSize: 0,
  threads: "1:2:2",

  preScale: 1.0,
  preDenoise: 0.0,
  alphaBleed: true,
  alphaMode: "lanczos",

  strength: 1.0,
  colorPreserve: 0.35,
  sharpenAmount: 0.12,
  sharpenRadius: 1.0,
  sharpenThreshold: 2,
  clarity: 0.0,
  postDenoise: 0.0,
  grain: 0.0,
  exposure: 0.0,
  contrast: 0.0,
  vibrance: 0.0,
  warmth: 0.0,
  resizeKernel: "lanczos3",

  format: "png",
  quality: 94,
  webpLossless: false,
  pngCompression: "fast",
  outMode: "custom",
  outDir: null,
  subfolderName: "Upscaled",
  preserveTree: false,
  nameTemplate: "{name} ({scale}, {model})",
  overwritePolicy: "rename",
  preserveMetadata: true,
};
