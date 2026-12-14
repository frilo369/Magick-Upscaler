import { create } from "zustand";
import { api } from "../lib/api";
import { DEFAULT_OPTS, type UpscaleOpts } from "../lib/types";

export interface ThemePreset {
  id: string;
  name: string;
  accent: string;
  accent2: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: "cozy", name: "Cozy Night (Friloverse)", accent: "#4f8cff", accent2: "#8b5cf6" },
  { id: "arcane", name: "Arcane Violet", accent: "#a855f7", accent2: "#6366f1" },
  { id: "astral", name: "Astral Cyan", accent: "#38bdf8", accent2: "#818cf8" },
  { id: "crimson", name: "Crimson Eclipse", accent: "#f43f5e", accent2: "#8b5cf6" },
  { id: "emerald", name: "Emerald Nebula", accent: "#34d399", accent2: "#0ea5e9" },
];

export const SETTING_DEFAULTS: Record<string, any> = {
  "theme.preset": "cozy",
  "theme.accent": "#4f8cff",
  "theme.accent2": "#8b5cf6",
  "theme.bg": "builtin:cozy",
  "theme.glass": 0.62,
  "theme.bgDim": 0.56,
  "theme.bgBlur": 10,
  "theme.radius": 14,
  "theme.particles": true,
  "theme.motion": "full",
  "sidebar.collapsed": false,
  "engine.gpu": -1,
  "engine.tileSize": 0,
  "engine.threads": "1:2:2",
  "watch.enabled": false,
  "watch.folder": "",
  "watch.autoRun": true,
  "notify.onFinish": true,
  "window.minimizeToTray": false,
  "hotkey.quickClipboard": false,
  "upscale.opts": DEFAULT_OPTS,
};

interface SettingsState {
  loaded: boolean;
  values: Record<string, any>;
  load: () => Promise<void>;
  set: (key: string, value: any) => Promise<void>;
  setMany: (patch: Record<string, any>) => Promise<void>;
}

const pendingSaves = new Map<string, Promise<void>>();

export const useSettings = create<SettingsState>((set, get) => ({
  loaded: false,
  values: { ...SETTING_DEFAULTS },
  load: async () => {
    try {
      const all = await api.settingsAll();
      set({ loaded: true, values: { ...SETTING_DEFAULTS, ...all } });
    } catch {
      set({ loaded: true });
    }
  },
  set: async (key, value) => {
    set((s) => ({ values: { ...s.values, [key]: value } }));
    const prev = pendingSaves.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => api.settingsSet(key, value));
    pendingSaves.set(key, next);
    await next;
  },
  setMany: async (patch) => {
    set((s) => ({ values: { ...s.values, ...patch } }));
    await Promise.all(Object.entries(patch).map(([k, v]) => get().set(k, v)));
  },
}));

export function getSetting<T = any>(key: string): T {
  const v = useSettings.getState().values[key];
  return (v !== undefined ? v : SETTING_DEFAULTS[key]) as T;
}

export function useSetting<T = any>(key: string): T {
  return useSettings((s) => (s.values[key] !== undefined ? s.values[key] : SETTING_DEFAULTS[key]) as T);
}

export function useOpts(): [UpscaleOpts, (patch: Partial<UpscaleOpts>) => void] {
  const saved = useSetting<Partial<UpscaleOpts>>("upscale.opts");
  const opts: UpscaleOpts = { ...DEFAULT_OPTS, ...(saved ?? {}) };
  const setOpts = (patch: Partial<UpscaleOpts>) => {
    const cur: UpscaleOpts = { ...DEFAULT_OPTS, ...(getSetting<Partial<UpscaleOpts>>("upscale.opts") ?? {}) };
    useSettings.getState().set("upscale.opts", { ...cur, ...patch });
  };
  return [opts, setOpts];
}
