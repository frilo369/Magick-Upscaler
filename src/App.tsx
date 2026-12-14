import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Overlays } from "./components/Overlays";
import { Shell } from "./components/Shell";
import { useThemeVars } from "./components/Theme";
import { api } from "./lib/api";
import { DEFAULT_OPTS, type EngineInfo, type PresetRow } from "./lib/types";
import { History } from "./modules/History";
import { Models } from "./modules/Models";
import { Settings } from "./modules/Settings";
import { Studio } from "./modules/Studio";
import { addPaths, pasteFromClipboard, runBatch, useQueue } from "./store/queue";
import { getSetting, useSettings } from "./store/settings";
import { goTab, useUI } from "./store/ui";

export function App() {
  useThemeVars();
  const tab = useUI((s) => s.tab);
  const loaded = useSettings((s) => s.loaded);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [presets, setPresets] = useState<PresetRow[]>([]);

  const reloadEngine = useCallback(async () => {
    try {
      const info = await api.upscaleInfo();
      setEngine(info);
    } catch {}
  }, []);

  const reloadPresets = useCallback(async () => {
    try {
      setPresets(await api.presetsList());
    } catch {}
  }, []);

  useEffect(() => {
    useSettings.getState().load().then(() => {
      const watchEnabled = getSetting<boolean>("watch.enabled");
      const watchFolder = getSetting<string>("watch.folder");
      if (watchEnabled && watchFolder) {
        api.watchConfigure(true, watchFolder).catch(() => {});
      }
      api
        .takeLaunchPaths()
        .then((paths) => {
          if (paths?.length) {
            goTab("studio");
            addPaths(paths);
          }
        })
        .catch(() => {});
    });
    reloadEngine();
    reloadPresets();
  }, [reloadEngine, reloadPresets]);

  useEffect(() => {
    let unWatch: (() => void) | undefined;
    let unOpen: (() => void) | undefined;
    let unClip: (() => void) | undefined;
    if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
      listen<{ path: string }>("magick://watch-file", async (ev) => {
        const added = await addPaths([ev.payload.path]);
        if (added.length && getSetting<boolean>("watch.autoRun") && !useQueue.getState().busy) {
          const curOpts = { ...DEFAULT_OPTS, ...(getSetting("upscale.opts") ?? {}) };
          runBatch(curOpts);
        }
      })
        .then((fn) => {
          unWatch = fn;
        })
        .catch(() => {});

      listen<string[]>("magick://open-paths", (ev) => {
        if (ev.payload?.length) {
          goTab("studio");
          addPaths(ev.payload);
        }
      })
        .then((fn) => {
          unOpen = fn;
        })
        .catch(() => {});

      listen("magick://quick-clipboard", async () => {
        goTab("studio");
        const pasted = await pasteFromClipboard();
        if (pasted && !useQueue.getState().busy) {
          const curOpts = { ...DEFAULT_OPTS, ...(getSetting("upscale.opts") ?? {}) };
          runBatch(curOpts, pasted.key);
        }
      })
        .then((fn) => {
          unClip = fn;
        })
        .catch(() => {});
    }
    return () => {
      unWatch?.();
      unOpen?.();
      unClip?.();
    };
  }, []);

  if (!loaded) {
    return null;
  }

  return (
    <ErrorBoundary>
      <Shell engine={engine}>
        {tab === "studio" && <Studio engine={engine} presets={presets} onReloadPresets={reloadPresets} />}
        {tab === "models" && <Models models={engine?.models ?? []} onReload={reloadEngine} />}
        {tab === "history" && <History />}
        {tab === "settings" && <Settings engine={engine} onReloadEngine={reloadEngine} />}
        <Overlays />
      </Shell>
    </ErrorBoundary>
  );
}

export default App;
