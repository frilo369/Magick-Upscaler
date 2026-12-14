import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import type {
  BenchmarkItem,
  EngineInfo,
  GpuInfo,
  HistoryRow,
  ImageAnalysis,
  ModelInfo,
  PickedImage,
  PresetRow,
  RefinishResult,
  UpscaleDone,
  UpscaleOpts,
  UpscalePreview,
} from "./types";

declare global {
  interface Window {
    __MAGICK_MOCK__?: {
      invoke: (cmd: string, args?: Record<string, any>) => Promise<any>;
      imgUrl?: (token: string) => string;
    };
  }
}

function call<T>(cmd: string, args?: Record<string, any>): Promise<T> {
  if (window.__MAGICK_MOCK__) {
    return window.__MAGICK_MOCK__.invoke(cmd, args);
  }
  return invoke<T>(cmd, args);
}

export function imgUrl(token: string): string {
  if (!token) return "";
  if (window.__MAGICK_MOCK__?.imgUrl) return window.__MAGICK_MOCK__.imgUrl(token);
  if (token.startsWith("data:") || token.startsWith("blob:") || token.startsWith("http")) return token;
  return `http://magick.localhost/img/${encodeURIComponent(token)}`;
}

export function wallUrl(name: string): string {
  if (window.__MAGICK_MOCK__?.imgUrl) return window.__MAGICK_MOCK__.imgUrl(name);
  return `http://magick.localhost/wallpaper/${encodeURIComponent(name)}`;
}

export const IMAGE_FILTER = {
  name: "Pictures",
  extensions: ["png", "jpg", "jpeg", "jfif", "webp", "bmp", "gif", "tif", "tiff"],
};

export async function pickPictures(): Promise<string[]> {
  const res = await open({
    title: "Choose pictures to upscale",
    multiple: true,
    filters: [IMAGE_FILTER],
  });
  if (!res) return [];
  return Array.isArray(res) ? res : [res];
}

export async function pickFolders(title = "Choose a folder of pictures"): Promise<string[]> {
  const res = await open({
    title,
    directory: true,
    multiple: true,
  });
  if (!res) return [];
  return Array.isArray(res) ? res : [res];
}

export async function pickSingleFolder(title = "Choose folder"): Promise<string | null> {
  const res = await open({
    title,
    directory: true,
    multiple: false,
  });
  return typeof res === "string" ? res : null;
}

export async function pickSingleFile(title: string, extensions: string[]): Promise<string | null> {
  const res = await open({
    title,
    multiple: false,
    filters: [{ name: "Files", extensions }],
  });
  return typeof res === "string" ? res : null;
}

export async function pickSavePng(defaultPath: string): Promise<string | null> {
  if (window.__MAGICK_MOCK__) {
    return `C:\\mock-out\\${defaultPath}`;
  }
  const res = await save({
    title: "Save Before/After Comparison Sheet",
    defaultPath,
    filters: [{ name: "PNG Image", extensions: ["png"] }],
  });
  return res ?? null;
}

export const api = {
  takeLaunchPaths: () => call<string[]>("take_launch_paths"),
  upscaleAnalyze: (path: string) => call<ImageAnalysis>("upscale_analyze", { path }),
  shellMenuStatus: () => call<boolean>("shell_menu_status"),
  shellMenuSet: (enabled: boolean) => call<boolean>("shell_menu_set", { enabled }),
  upscaleInfo: () => call<EngineInfo>("upscale_info"),
  gpuStats: () => call<GpuInfo[]>("system_gpu_stats"),
  upscaleOpen: (paths: string[]) => call<PickedImage[]>("upscale_open", { paths }),
  clipboardPaste: () => call<PickedImage>("clipboard_paste_image"),
  clipboardCopy: (path: string) => call<void>("clipboard_copy_image", { path }),
  upscaleRun: (id: string, path: string, opts: UpscaleOpts) => call<UpscaleDone>("upscale_run", { id, path, opts }),
  upscaleRefinish: (key: string, opts: UpscaleOpts) => call<RefinishResult>("upscale_refinish", { key, opts }),
  upscaleResave: (key: string, opts: UpscaleOpts) => call<UpscaleDone>("upscale_resave", { key, opts }),
  upscaleDiff: (key: string, beforePath: string, afterPath: string) => call<RefinishResult>("upscale_diff", { key, beforePath, afterPath }),
  upscaleExportCompare: (
    key: string | null,
    beforePath: string,
    afterPath: string,
    style: "split" | "sbs",
    copyToClipboard: boolean,
    outPath?: string | null,
  ) => call<string>("upscale_export_compare", { key, beforePath, afterPath, style, copyToClipboard, outPath: outPath ?? null }),
  shortcutConfigure: (enabled: boolean) => call<boolean>("shortcut_configure", { enabled }),
  upscaleCancel: (id: string) => call<void>("upscale_cancel", { id }),
  upscaleDiscard: (path: string) => call<void>("upscale_discard", { path }),
  upscalePreview: (id: string, path: string, cx: number, cy: number, size: number, models: string[], opts: UpscaleOpts) =>
    call<UpscalePreview>("upscale_preview", { id, path, cx, cy, size, models, opts }),

  modelsList: () => call<ModelInfo[]>("models_list"),
  modelsImport: (paramPath: string, binPath: string, name: string, desc: string, category: string, nativeScale: number) =>
    call<ModelInfo>("models_import", { paramPath, binPath, name, desc, category, nativeScale }),
  modelsDelete: (id: string) => call<void>("models_delete", { id }),
  modelsBenchmark: (modelIds: string[]) => call<BenchmarkItem[]>("models_benchmark", { modelIds }),

  settingsAll: () => call<Record<string, any>>("settings_all"),
  settingsSet: (key: string, value: any) => call<void>("settings_set", { key, value }),

  presetsList: () => call<PresetRow[]>("presets_list"),
  presetsSave: (name: string, desc: string, category: string, optsJson: string) =>
    call<PresetRow>("presets_save", { name, desc, category, optsJson }),
  presetsDelete: (id: string) => call<void>("presets_delete", { id }),

  historyList: (limit?: number) => call<HistoryRow[]>("history_list", { limit }),
  historyDelete: (id: string) => call<void>("history_delete", { id }),
  historyClear: () => call<void>("history_clear"),

  registerPreviewFile: (path: string) => call<string>("register_preview_file", { path }),
  wallpaperImport: (path: string) => call<string>("wallpaper_import", { path }),
  revealPath: (path: string) => call<void>("reveal_in_explorer", { path }),
  openTarget: (path: string) => (window.__MAGICK_MOCK__ ? call<void>("open_target", { path }) : openPath(path)),
  watchConfigure: (enabled: boolean, folder: string | null) => call<void>("watch_configure", { enabled, folder }),
};
