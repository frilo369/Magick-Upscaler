import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  Cpu,
  History,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import logoUrl from "../assets/logo.png";
import { api } from "../lib/api";
import type { EngineInfo, GpuInfo } from "../lib/types";
import { cx } from "../lib/util";
import { addPaths, useQueue } from "../store/queue";
import { useSetting, useSettings } from "../store/settings";
import { goTab, useUI, type NavTab } from "../store/ui";
import { Backdrop } from "./Theme";

const TABS: { id: NavTab; label: string; icon: typeof Sparkles }[] = [
  { id: "studio", label: "Studio", icon: Sparkles },
  { id: "models", label: "Models", icon: Layers },
  { id: "history", label: "History", icon: History },
  { id: "settings", label: "Settings", icon: Settings },
];

export function Shell({
  engine,
  children,
}: {
  engine: EngineInfo | null;
  children: ReactNode;
}) {
  const tab = useUI((s) => s.tab);
  const collapsed = useSetting<boolean>("sidebar.collapsed");
  const jobsCount = useQueue((s) => s.jobs.length);
  const busy = useQueue((s) => s.busy);
  const [maximized, setMaximized] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [gpuStats, setGpuStats] = useState<GpuInfo | null>(null);

  useEffect(() => {
    if (!engine?.gpus?.length) return;
    const active = engine.gpus.find((g) => g.id === engine.gpu) ?? engine.gpus[0];
    setGpuStats(active);
    const id = setInterval(() => {
      api
        .gpuStats()
        .then((list) => {
          const g = list.find((x) => x.id === engine.gpu) ?? list[0];
          if (g) setGpuStats(g);
        })
        .catch(() => {});
    }, 3500);
    return () => clearInterval(id);
  }, [engine?.gpu, engine?.gpus?.length]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let unResize: (() => void) | undefined;
    if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
      const win = getCurrentWindow();
      win.isMaximized().then(setMaximized).catch(() => {});
      win
        .onResized(() => {
          win.isMaximized().then(setMaximized).catch(() => {});
        })
        .then((fn) => {
          unResize = fn;
        })
        .catch(() => {});

      getCurrentWebview()
        .onDragDropEvent((ev) => {
          if (ev.payload.type === "enter" || ev.payload.type === "over") {
            setDraggingFiles(true);
          } else if (ev.payload.type === "leave") {
            setDraggingFiles(false);
          } else if (ev.payload.type === "drop") {
            setDraggingFiles(false);
            if (ev.payload.paths.length) {
              goTab("studio");
              addPaths(ev.payload.paths);
            }
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
      unResize?.();
    };
  }, []);

  const winCall = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      // Ignore in non-Tauri preview
    }
  };

  const titleLabel =
    tab === "studio"
      ? "Magick Upscaler"
      : tab === "models"
        ? "Neural Models & Benchmark"
        : tab === "history"
          ? "Upscale History"
          : "Settings & Appearance";

  return (
    <div className={cx("frame", collapsed && "sidebar-collapsed")}>
      <aside className="sidebar">
        <div className="sidebar-top">
          <button
            className="sidebar-toggle"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => useSettings.getState().set("sidebar.collapsed", !collapsed)}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        </div>

        <div className="brand">
          <img src={logoUrl} alt="Magick Upscaler" />
          <div className="brand-name">Magick Upscaler</div>
          <div className="brand-sub">Offline AI Studio</div>
        </div>

        <nav className="nav" aria-label="Primary navigation">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                className={cx("nav-item", tab === t.id && "active")}
                onClick={() => goTab(t.id)}
              >
                <Icon />
                <span>{t.label}</span>
                {t.id === "studio" && jobsCount > 0 && <span className="nav-badge">{jobsCount}</span>}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="row" style={{ gap: 6 }}>
            <Cpu size={13} />
            <span className="ellipsis">{gpuStats?.name ?? "Vulkan GPU"}</span>
          </div>
          {gpuStats?.vramTotalMb ? (
            <span>
              VRAM: {gpuStats.vramUsedMb ?? 0} / {gpuStats.vramTotalMb} MB
              {gpuStats.tempC != null ? ` · ${gpuStats.tempC}°C` : ""}
            </span>
          ) : (
            <span>100% Local &amp; Private</span>
          )}
        </div>
      </aside>

      <main className="main">
        <Backdrop />

        <header className="topbar">
          <span className="topbar-title">{titleLabel}</span>
          <span className="topbar-sub">
            {busy ? "Processing on GPU…" : engine?.available ? "Offline · Ready" : ""}
          </span>
          <div
            className="topbar-drag"
            data-tauri-drag-region
            onMouseDown={(e) => {
              if (e.buttons === 1) winCall(() => getCurrentWindow().startDragging());
            }}
            onDoubleClick={() =>
              winCall(async () => {
                const w = getCurrentWindow();
                await w.toggleMaximize();
                setMaximized(await w.isMaximized());
              })
            }
          />
          <div className="winctl">
            <button title="Minimize" onClick={() => winCall(() => getCurrentWindow().minimize())}>
              <Minus />
            </button>
            <button
              title={maximized ? "Restore" : "Maximize"}
              onClick={() =>
                winCall(async () => {
                  const w = getCurrentWindow();
                  await w.toggleMaximize();
                  setMaximized(await w.isMaximized());
                })
              }
            >
              {maximized ? <Minimize2 /> : <Maximize2 />}
            </button>
            <button className="close" title="Close" onClick={() => winCall(() => getCurrentWindow().close())}>
              <X />
            </button>
          </div>
        </header>

        <div className="content">{children}</div>

        {draggingFiles && (
          <div className="drop-overlay">
            <div className="inner">
              <UploadCloud />
              <h3>Drop pictures or folders to upscale</h3>
              <span className="muted">PNG, JPG, WebP, BMP, GIF, TIFF — processed 100% offline</span>
            </div>
          </div>
        )}
      </main>

      <footer className="statusbar">
        <span className="row" style={{ gap: 6 }}>
          <i className={cx("status-dot", engine && !engine.available && "off")} />
          {engine?.available ? engine.engineName : "Checking AI engine…"}
        </span>
        {gpuStats && (
          <span>
            GPU #{gpuStats.id}: {gpuStats.name}
            {gpuStats.utilizationPct != null ? ` (${gpuStats.utilizationPct}%)` : ""}
          </span>
        )}
        <span className="grow" />
        <span>
          <kbd className="mono">Ctrl+O</kbd> Open · <kbd className="mono">Ctrl+V</kbd> Paste ·{" "}
          <kbd className="mono">Space</kbd> Hold Before · <kbd className="mono">Ctrl+Enter</kbd> Upscale
        </span>
      </footer>
    </div>
  );
}
