import { Bell, Cpu, Eye, FolderOpen, Image, Keyboard, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api, pickSingleFile, pickSingleFolder } from "../lib/api";
import type { EngineInfo } from "../lib/types";
import { cx } from "../lib/util";
import { THEME_PRESETS, useSetting, useSettings } from "../store/settings";
import { toast, toastError } from "../store/ui";

const ACCENT_SWATCHES = ["#4f8cff", "#8b5cf6", "#a855f7", "#38bdf8", "#34d399", "#f43f5e", "#fbbf24", "#ec4899"];

export function Settings({ engine, onReloadEngine }: { engine: EngineInfo | null; onReloadEngine: () => Promise<void> }) {
  const preset = useSetting<string>("theme.preset");
  const accent = useSetting<string>("theme.accent");
  const accent2 = useSetting<string>("theme.accent2");
  const bg = useSetting<string>("theme.bg");
  const glass = useSetting<number>("theme.glass");
  const bgDim = useSetting<number>("theme.bgDim");
  const bgBlur = useSetting<number>("theme.bgBlur");
  const radius = useSetting<number>("theme.radius");
  const particles = useSetting<boolean>("theme.particles");
  const motion = useSetting<string>("theme.motion");

  const gpuSetting = useSetting<number>("engine.gpu");
  const tileSize = useSetting<number>("engine.tileSize");
  const threads = useSetting<string>("engine.threads");

  const watchEnabled = useSetting<boolean>("watch.enabled");
  const watchFolder = useSetting<string>("watch.folder");
  const watchAutoRun = useSetting<boolean>("watch.autoRun");
  const notifyOnFinish = useSetting<boolean>("notify.onFinish");
  const minimizeToTray = useSetting<boolean>("window.minimizeToTray");
  const quickClipboard = useSetting<boolean>("hotkey.quickClipboard");

  const [shellMenu, setShellMenu] = useState(false);

  const set = useSettings.getState().set;
  const setMany = useSettings.getState().setMany;

  useEffect(() => {
    api.shellMenuStatus().then(setShellMenu).catch(() => {});
  }, []);

  const toggleWatch = async (nextEnabled: boolean, folderPath: string) => {
    try {
      await api.watchConfigure(nextEnabled, folderPath || null);
      await setMany({ "watch.enabled": nextEnabled, "watch.folder": folderPath });
      toast(nextEnabled ? `Watching folder: ${folderPath}` : "Watch folder disabled", "success");
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="sub">Friloverse Cozy Night theme customization, GPU tuning, Explorer integration, and Watch Folder.</p>
        </div>
      </div>

      <div className="settings-grid">
        {/* Theme & Appearance */}
        <section className="panel settings-box">
          <div className="row">
            <Sparkles size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>Friloverse Theme &amp; Glass</b>
          </div>

          <div className="swatch-row">
            {THEME_PRESETS.map((p) => (
              <button
                key={p.id}
                className={cx("theme-pill", preset === p.id && "on")}
                onClick={() => setMany({ "theme.preset": p.id, "theme.accent": p.accent, "theme.accent2": p.accent2 })}
              >
                <span className="theme-dot" style={{ background: `linear-gradient(135deg, ${p.accent}, ${p.accent2})` }} />
                {p.name}
              </button>
            ))}
          </div>

          <ColorRow
            label="Primary Accent"
            value={accent}
            onChange={(v) => setMany({ "theme.preset": "custom", "theme.accent": v })}
          />
          <ColorRow
            label="Secondary Accent"
            value={accent2}
            onChange={(v) => setMany({ "theme.preset": "custom", "theme.accent2": v })}
          />

          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn sm"
              onClick={async () => {
                const file = await pickSingleFile("Choose custom backdrop wallpaper", ["png", "jpg", "jpeg", "webp"]);
                if (!file) return;
                try {
                  const name = await api.wallpaperImport(file);
                  await set("theme.bg", name);
                  toast("Wallpaper updated", "success");
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <Image /> Custom Wallpaper…
            </button>
            {bg !== "builtin:cozy" && (
              <button className="btn sm ghost" onClick={() => set("theme.bg", "builtin:cozy")}>
                Reset to Cozy Room
              </button>
            )}
          </div>

          <Range label="Panel Glass Opacity" val={glass} min={0.35} max={0.9} step={0.03} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set("theme.glass", v)} />
          <Range label="Backdrop Dimming" val={bgDim} min={0.15} max={0.85} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set("theme.bgDim", v)} />
          <Range label="Backdrop Blur" val={bgBlur} min={0} max={24} step={2} fmt={(v) => `${v} px`} onChange={(v) => set("theme.bgBlur", v)} />
          <Range label="Corner Roundness" val={radius} min={6} max={20} step={2} fmt={(v) => `${v} px`} onChange={(v) => set("theme.radius", v)} />

          <label className="toggle-row">
            <span className="grow">Floating Golden Particles</span>
            <button type="button" className={cx("toggle", particles && "on")} onClick={() => set("theme.particles", !particles)} />
          </label>

          <div className="row">
            <span className="grow" style={{ fontSize: 12.5 }}>Motion Level</span>
            <select className="select-native" style={{ width: 150 }} value={motion} onChange={(e) => set("theme.motion", e.target.value)}>
              <option value="full">Full Motion</option>
              <option value="reduced">Reduced</option>
              <option value="none">None</option>
            </select>
          </div>
        </section>

        {/* Engine & Hardware + Windows Integration */}
        <section className="panel settings-box">
          <div className="row">
            <Cpu size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>Engine &amp; GPU Hardware</b>
          </div>

          <div className="col" style={{ gap: 4 }}>
            <span style={{ fontSize: 12.5 }}>Vulkan Graphics Device</span>
            <select
              className="select-native"
              value={gpuSetting}
              onChange={(e) => {
                const v = Number(e.target.value);
                set("engine.gpu", v).then(onReloadEngine).catch(toastError);
              }}
            >
              <option value={-1}>Automatic (Best Dedicated GPU)</option>
              {(engine?.gpus ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  #{g.id} {g.name} {g.vramTotalMb ? `(${g.vramTotalMb} MB)` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="col" style={{ gap: 4 }}>
            <span style={{ fontSize: 12.5 }}>VRAM Tile Size</span>
            <select className="select-native" value={tileSize} onChange={(e) => set("engine.tileSize", Number(e.target.value))}>
              <option value={0}>Auto (Recommended)</option>
              <option value={512}>512 px (High VRAM · Fastest)</option>
              <option value={256}>256 px (Balanced)</option>
              <option value={128}>128 px (Low VRAM)</option>
              <option value={64}>64 px (Ultra-Safe)</option>
            </select>
          </div>

          <div className="col" style={{ gap: 4 }}>
            <span style={{ fontSize: 12.5 }}>Thread Pipeline (load:proc:save)</span>
            <select className="select-native" value={threads} onChange={(e) => set("engine.threads", e.target.value)}>
              <option value="1:2:2">Balanced (1:2:2)</option>
              <option value="2:4:2">High Throughput (2:4:2)</option>
              <option value="1:1:1">Low Memory (1:1:1)</option>
            </select>
          </div>

          <div className="row" style={{ paddingTop: 6, borderTop: "1px solid var(--border)" }}>
            <Bell size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>Windows Integration</b>
          </div>

          <label className="toggle-row">
            <span className="grow">
              Explorer Right-Click Menu
              <small>Adds “Upscale with Magick Upscaler” on image files (current user)</small>
            </span>
            <button
              type="button"
              className={cx("toggle", shellMenu && "on")}
              onClick={() =>
                api
                  .shellMenuSet(!shellMenu)
                  .then((next) => {
                    setShellMenu(next);
                    toast(next ? "Added to Windows Explorer right-click menu" : "Removed from Windows Explorer menu", "success");
                  })
                  .catch(toastError)
              }
            />
          </label>

          <label className="toggle-row">
            <span className="grow">Notify When Batch Finishes</span>
            <button type="button" className={cx("toggle", notifyOnFinish && "on")} onClick={() => set("notify.onFinish", !notifyOnFinish)} />
          </label>

          <label className="toggle-row">
            <span className="grow">
              Minimize to System Tray on Close
              <small>Keeps the hub ready in the background; quit from tray menu</small>
            </span>
            <button
              type="button"
              className={cx("toggle", minimizeToTray && "on")}
              onClick={() => set("window.minimizeToTray", !minimizeToTray)}
            />
          </label>

          <label className="toggle-row">
            <span className="grow">
              Global Quick-Upscale Clipboard Hotkey (Ctrl+Alt+U)
              <small>Opens studio, pastes clipboard image, and upscales from anywhere</small>
            </span>
            <button
              type="button"
              className={cx("toggle", quickClipboard && "on")}
              onClick={() => {
                const next = !quickClipboard;
                api
                  .shortcutConfigure(next)
                  .then((ok) => {
                    set("hotkey.quickClipboard", ok);
                    toast(ok ? "Global shortcut Ctrl+Alt+U enabled" : "Global shortcut disabled", "success");
                  })
                  .catch(toastError);
              }}
            />
          </label>

          <div className="row" style={{ paddingTop: 6, borderTop: "1px solid var(--border)" }}>
            <Eye size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>Watch Folder (Auto-Queue)</b>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <input className="input grow" readOnly placeholder="No watch folder selected" value={watchFolder} />
            <button
              className="btn sm"
              onClick={async () => {
                const d = await pickSingleFolder("Select Watch Folder");
                if (d) await toggleWatch(watchEnabled, d);
              }}
            >
              <FolderOpen /> Browse
            </button>
          </div>
          <label className="toggle-row">
            <span className="grow">Enable Watch Folder</span>
            <button
              type="button"
              className={cx("toggle", watchEnabled && "on")}
              onClick={() => toggleWatch(!watchEnabled, watchFolder)}
            />
          </label>
          <label className="toggle-row">
            <span className="grow">Auto-Upscale Incoming Pictures</span>
            <button
              type="button"
              className={cx("toggle", watchAutoRun && "on")}
              onClick={() => set("watch.autoRun", !watchAutoRun)}
            />
          </label>
        </section>

        {/* Shortcuts & About */}
        <section className="panel settings-box">
          <div className="row">
            <Keyboard size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>Keyboard Shortcuts &amp; About</b>
          </div>
          <div className="col" style={{ gap: 6, fontSize: 12.5 }}>
            {[
              ["Ctrl + O", "Add pictures"],
              ["Ctrl + Shift + O", "Add folder of pictures"],
              ["Ctrl + V", "Paste image from clipboard"],
              ["Ctrl + Shift + C", "Copy upscaled result to clipboard"],
              ["Ctrl + Enter", "Start upscaling queue"],
              ["Space (hold)", "Temporarily show original Before image"],
              ["L", "Toggle floating 3.5× split Loupe lens"],
              ["C", "Toggle interactive Crop & Transform mode"],
              ["M", "Toggle Selective AI Brush Mask mode"],
              ["P", "Toggle nearest-neighbor pixel grid"],
              ["+ / - / 0", "Zoom in / Zoom out / Fit to window"],
              ["Ctrl + Alt + U", "Global quick-upscale clipboard image (system-wide)"],
              ["Delete", "Remove selected item from queue"],
            ].map(([k, d]) => (
              <div key={k} className="row">
                <kbd className="mono badge" style={{ minWidth: 124 }}>{k}</kbd>
                <span className="muted">{d}</span>
              </div>
            ))}
          </div>
          <div className="faint" style={{ fontSize: 11.5, marginTop: "auto", paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            Magick Upscaler v3.1.0 · Powered by 14 local AI models (incl. UniScale Restore), Sequential Chaining,
            Interactive Brush Masking, Magick Auto CV Analyzer, Animated GIF pipeline, and SIMD Linear-Light Finishing. 100% local &amp; offline.
          </div>
        </section>
      </div>
    </div>
  );
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  return (
    <div className="col" style={{ gap: 5 }}>
      <div className="row" style={{ justifyContent: "space-between", fontSize: 12 }}>
        <span>{label}</span>
        <input
          className="input mono"
          style={{ width: 88, height: 24, fontSize: 11.5, padding: "0 7px" }}
          value={hex}
          onChange={(e) => {
            const v = e.target.value;
            setHex(v);
            if (/^#[0-9a-f]{6}$/i.test(v)) onChange(v);
          }}
        />
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        {ACCENT_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            className={cx("swatch-mini", value.toLowerCase() === c.toLowerCase() && "on")}
            style={{ background: c }}
            title={c}
            onClick={() => onChange(c)}
          />
        ))}
      </div>
    </div>
  );
}

function Range({
  label,
  val,
  min,
  max,
  step,
  fmt,
  onChange,
}: {
  label: string;
  val: number;
  min: number;
  max: number;
  step: number;
  fmt: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="slider-row">
      <div className="row">
        <span className="grow">{label}</span>
        <b>{fmt(val)}</b>
      </div>
      <input type="range" min={min} max={max} step={step} value={val} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}
