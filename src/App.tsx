import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { Overlays } from "./components/Overlays";
import { Shell } from "./components/Shell";
import { useThemeVars } from "./components/Theme";
import { api } from "./lib/api";
import type { EngineInfo, PresetRow } from "./lib/types";
import { History } from "./modules/History";
import { Models } from "./modules/Models";
import { Settings } from "./modules/Settings";
import { Studio } from "./modules/Studio";
import { addPaths, runBatch, useQueue } from "./store/queue";
import { DEFAULT_OPTS } from "./lib/types";
import { getSetting, useSettings } from "./store/settings";
import { useUI } from "./store/ui";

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
    } catch {
      // Ignore during initial mock load
    }
  }, []);

  const reloadPresets = useCallback(async () => {
    try {
      setPresets(await api.presetsList());
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    useSettings.getState().load().then(() => {
      const watchEnabled = getSetting<boolean>("watch.enabled");
      const watchFolder = getSetting<string>("watch.folder");
      if (watchEnabled && watchFolder) {
        api.watchConfigure(true, watchFolder).catch(() => {});
      }
    });
    reloadEngine();
    reloadPresets();
  }, [reloadEngine, reloadPresets]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
      listen<{ path: string }>("magick://watch-file", async (ev) => {
        const added = await addPaths([ev.payload.path]);
        if (added.length && getSetting<boolean>("watch.autoRun") && !useQueue.getState().busy) {
          const curOpts = { ...DEFAULT_OPTS, ...(getSetting("upscale.opts") ?? {}) };
          runBatch(curOpts);
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => unlisten?.();
  }, []);

  if (!loaded) {
    return null;
  }

  return (
    <Shell engine={engine}>
      {tab === "studio" && <Studio engine={engine} presets={presets} onReloadPresets={reloadPresets} />}
      {tab === "models" && <Models models={engine?.models ?? []} onReload={reloadEngine} />}
      {tab === "history" && <History />}
      {tab === "settings" && <Settings engine={engine} onReloadEngine={reloadEngine} />}
      <Overlays />
    </Shell>
  );
}

export default App;
