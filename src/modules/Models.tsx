import { Check, Cpu, Gauge, Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, pickSingleFile } from "../lib/api";
import type { BenchmarkItem, ModelInfo } from "../lib/types";
import { cx, formatBytes } from "../lib/util";
import { useOpts } from "../store/settings";
import { askConfirm, goTab, toast, toastError } from "../store/ui";

const CATEGORIES = ["all", "photo", "universal", "restore", "art", "anime", "fast", "custom"];

export function Models({
  models,
  onReload,
}: {
  models: ModelInfo[];
  onReload: () => Promise<void>;
}) {
  const [opts, setOpts] = useOpts();
  const [cat, setCat] = useState("all");
  const [showImport, setShowImport] = useState(false);
  const [paramPath, setParamPath] = useState("");
  const [binPath, setBinPath] = useState("");
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [nativeScale, setNativeScale] = useState(4);
  const [benchBusy, setBenchBusy] = useState(false);
  const [benchMap, setBenchMap] = useState<Record<string, BenchmarkItem>>({});

  const filtered = cat === "all" ? models : models.filter((m) => m.category === cat || (!m.builtin && cat === "custom"));

  const runBench = async () => {
    setBenchBusy(true);
    try {
      const ids = filtered.slice(0, 6).map((m) => m.id);
      const res = await api.modelsBenchmark(ids);
      const next: Record<string, BenchmarkItem> = { ...benchMap };
      for (const item of res) next[item.id] = item;
      setBenchMap(next);
      toast(`Benchmarked ${res.length} models on your GPU`, "success");
    } catch (e) {
      toastError(e);
    } finally {
      setBenchBusy(false);
    }
  };

  const doImport = async () => {
    try {
      await api.modelsImport(paramPath, binPath, name, desc, "custom", nativeScale);
      setShowImport(false);
      setParamPath("");
      setBinPath("");
      setName("");
      setDesc("");
      await onReload();
      toast("Custom model imported", "success");
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-head">
        <div>
          <h1>Neural Models</h1>
          <p className="sub">{models.length} offline NCNN Vulkan models installed locally. Zero downloads required.</p>
        </div>
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" disabled={benchBusy || !filtered.length} onClick={runBench}>
            <Gauge /> {benchBusy ? "Benchmarking…" : "Benchmark Visible"}
          </button>
          <button className="btn primary" onClick={() => setShowImport(true)}>
            <Plus /> Import NCNN Model
          </button>
        </div>
      </div>

      <div className="row wrap" style={{ gap: 6 }}>
        {CATEGORIES.map((c) => (
          <button
            key={c}
            className={cx("chip", cat === c && "on")}
            style={{ textTransform: "capitalize" }}
            onClick={() => setCat(c)}
          >
            {c}
          </button>
        ))}
      </div>

      <div className="models-grid">
        {filtered.map((m) => {
          const active = opts.model === m.id;
          const b = benchMap[m.id];
          return (
            <div key={m.id} className={cx("card hoverable model-tile", active && "selected")}>
              <div className="row">
                <b style={{ fontSize: 15 }}>{m.name}</b>
                <span className="badge accent">{m.nativeScale}×</span>
                {!m.builtin && <span className="badge">Custom</span>}
                <span className="grow" />
                <span className="faint" style={{ fontSize: 11 }}>{formatBytes(m.sizeBytes)}</span>
              </div>
              <p className="muted" style={{ fontSize: 12.5, lineHeight: 1.45 }}>{m.desc}</p>
              <div className="row wrap" style={{ gap: 5 }}>
                {m.tags.map((t) => (
                  <span key={t} className="badge">{t}</span>
                ))}
              </div>
              <div className="col" style={{ gap: 4, marginTop: 2 }}>
                <Meter label="Speed" val={m.speed} />
                <Meter label="Sharpness" val={m.sharpness} />
                <Meter label="Realism" val={m.realism} />
              </div>
              {b && (
                <div className="row" style={{ fontSize: 11.5, color: "var(--success)" }}>
                  <Cpu size={13} /> {b.ms} ms (256²→1024²) · {b.mpPerSec.toFixed(1)} MP/s
                </div>
              )}
              <div className="row" style={{ marginTop: "auto", paddingTop: 6 }}>
                <button
                  className={cx("btn sm grow", active ? "primary" : "")}
                  onClick={() => {
                    setOpts({ model: m.id });
                    goTab("studio");
                    toast(`Active model: ${m.name}`, "success", 1800);
                  }}
                >
                  {active ? <Check /> : <Sparkles />}
                  {active ? "Active in Studio" : "Use in Studio"}
                </button>
                {!m.builtin && (
                  <button
                    className="icon-btn sm"
                    title="Delete custom model"
                    onClick={async () => {
                      const ok = await askConfirm({
                        title: `Remove ${m.name}?`,
                        body: "This removes the copied custom .param and .bin files from Magick Upscaler.",
                        confirm: "Remove",
                        danger: true,
                      });
                      if (ok) {
                        await api.modelsDelete(m.id);
                        await onReload();
                      }
                    }}
                  >
                    <Trash2 />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {showImport && (
        <div className="modal-backdrop" onClick={() => setShowImport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Import Custom NCNN Model</h2>
            </div>
            <div className="modal-body">
              <div className="row" style={{ gap: 6 }}>
                <input className="input grow" readOnly placeholder="Select .param file" value={paramPath} />
                <button className="btn sm" onClick={() => pickSingleFile("Choose .param file", ["param"]).then((p) => p && setParamPath(p))}>
                  Browse…
                </button>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <input className="input grow" readOnly placeholder="Select .bin file" value={binPath} />
                <button className="btn sm" onClick={() => pickSingleFile("Choose .bin file", ["bin"]).then((p) => p && setBinPath(p))}>
                  Browse…
                </button>
              </div>
              <input className="input" placeholder="Model Display Name" value={name} onChange={(e) => setName(e.target.value)} />
              <input className="input" placeholder="Short description (optional)" value={desc} onChange={(e) => setDesc(e.target.value)} />
              <select className="select-native" value={nativeScale} onChange={(e) => setNativeScale(Number(e.target.value))}>
                <option value={4}>Native Scale: 4×</option>
                <option value={2}>Native Scale: 2×</option>
                <option value={3}>Native Scale: 3×</option>
              </select>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setShowImport(false)}>Cancel</button>
              <button className="btn primary" disabled={!paramPath || !binPath || !name.trim()} onClick={doImport}>
                Import Model
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Meter({ label, val }: { label: string; val: number }) {
  return (
    <div className="meter">
      <span style={{ width: 68 }}>{label}</span>
      <span className="meter-bars">
        {[1, 2, 3, 4, 5].map((i) => (
          <i key={i} className={cx(i <= val && "on")} />
        ))}
      </span>
    </div>
  );
}
