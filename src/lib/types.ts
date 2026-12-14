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

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HistogramData {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
}

export interface QualityMetrics {
  sharpnessGainPct: number;
  acutance: number;
  fidelityPct: number;
  chromaDelta: number;
}

export interface ImageAnalysis {
  contentKind: string;
  sharpnessScore: number;
  noiseScore: number;
  jpegBlockiness: number;
  flatnessRatio: number;
  pixelArtScore: number;
  hasAlpha: boolean;
  recommendedModel: string;
  recommendedSecondModel: string | null;
  recommendedModelMix: number;
  recommendedChainMode?: "parallel" | "sequential";
  recommendedChainMidScale?: number;
  recommendedPreDenoise: number;
  recommendedColorPreserve: number;
  recommendedSharpen: number;
  recommendedClarity: number;
  recommendedGrain: number;
  recommendedKernel: ResizeKernel;
  summary: string;
}

export type ScaleMode = "1.5" | "2" | "3" | "4" | "6" | "8" | "custom";
export type FitMode = "contain" | "cover" | "stretch";
export type ResizeKernel = "lanczos3" | "mitchell" | "catmullrom" | "bilinear" | "nearest";
export type ExportFormat = "png" | "jpg" | "webp" | "avif" | "tiff" | "gif" | "ico";
export type OutMode = "custom" | "same_folder" | "subfolder";
export type OverwritePolicy = "rename" | "skip" | "overwrite";

export interface UpscaleOpts {
  model: string;
  secondModel: string | null;
  modelMix: number;
  chainMode: "parallel" | "sequential";
  chainMidScale: number;
  mode: ScaleMode;
  scale: number;
  width: number | null;
  height: number | null;
  fitMode: FitMode;
  multiPass: boolean;
  tta: boolean;
  tileSize: number;
  threads: string;

  crop: CropRect | null;
  rotateDeg: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  preScale: number;
  preDenoise: number;
  alphaBleed: boolean;
  alphaMode: "ai" | "lanczos";
  autoMatch: boolean;
  preserveAnimation: boolean;

  strength: number;
  colorPreserve: number;
  sharpenAmount: number;
  sharpenRadius: number;
  sharpenThreshold: number;
  clarity: number;
  postDenoise: number;
  defringe: number;
  grain: number;
  exposure: number;
  contrast: number;
  shadows: number;
  highlights: number;
  vibrance: number;
  warmth: number;
  resizeKernel: ResizeKernel;
  maskPngB64: string | null;

  format: ExportFormat;
  quality: number;
  webpLossless: boolean;
  pngCompression: "fast" | "balanced" | "max";
  png16bit: boolean;
  maxFileSizeKb: number | null;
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
  frameCount: number;
  baseDir?: string | null;
}

export interface UpscaleDone {
  output: string;
  token: string;
  origToken?: string | null;
  width: number;
  height: number;
  outSize: number;
  ms: number;
  mpPerSec: number;
  histogram?: HistogramData;
  metrics?: QualityMetrics;
}

export interface RefinishResult {
  token: string;
  width: number;
  height: number;
  ms: number;
  histogram?: HistogramData;
  metrics?: QualityMetrics;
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
  chainMode: "parallel",
  chainMidScale: 1.0,
  mode: "4",
  scale: 4,
  width: 3840,
  height: 2160,
  fitMode: "contain",
  multiPass: true,
  tta: false,
  tileSize: 0,
  threads: "1:2:2",

  crop: null,
  rotateDeg: 0,
  flipH: false,
  flipV: false,
  preScale: 1.0,
  preDenoise: 0.0,
  alphaBleed: true,
  alphaMode: "lanczos",
  autoMatch: false,
  preserveAnimation: true,

  strength: 1.0,
  colorPreserve: 0.35,
  sharpenAmount: 0.12,
  sharpenRadius: 1.0,
  sharpenThreshold: 2,
  clarity: 0.0,
  postDenoise: 0.0,
  defringe: 0.0,
  grain: 0.0,
  exposure: 0.0,
  contrast: 0.0,
  shadows: 0.0,
  highlights: 0.0,
  vibrance: 0.0,
  warmth: 0.0,
  resizeKernel: "lanczos3",
  maskPngB64: null,

  format: "png",
  quality: 94,
  webpLossless: false,
  pngCompression: "fast",
  png16bit: false,
  maxFileSizeKb: null,
  outMode: "custom",
  outDir: null,
  subfolderName: "Upscaled",
  preserveTree: false,
  nameTemplate: "{name} ({scale}, {model})",
  overwritePolicy: "rename",
  preserveMetadata: true,
};
