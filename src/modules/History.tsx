import { Copy, ExternalLink, FolderOpen, RotateCcw, Search, Trash2, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, imgUrl } from "../lib/api";
import { DEFAULT_OPTS, type HistoryRow } from "../lib/types";
import { formatBytes, formatDuration } from "../lib/util";
import { addPaths, useQueue } from "../store/queue";
import { useOpts } from "../store/settings";
import { askConfirm, goTab, toast, toastError } from "../store/ui";

export function History() {
  const historyRev = useQueue((s) => s.historyRev);
  const [, setOpts] = useOpts();
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");

  const load = async () => {
    try {
      const list = await api.historyList(200);
      setRows(list);
      for (const r of list.slice(0, 36)) {
        api
          .registerPreviewFile(r.outPath)
          .then((tok) => setThumbs((t) => ({ ...t, [r.id]: tok })))
          .catch(() => {});
      }
    } catch (e) {
      toastError(e);
    }
  };

  useEffect(() => {
    load();
  }, [historyRev]);

  const filtered = query.trim()
    ? rows.filter((r) =>
        `${r.srcName} ${r.model} ${r.format} ${r.scaleLabel}`.toLowerCase().includes(query.trim().toLowerCase()),
      )
    : rows;

  return (
    <div className="page-scroll">
      <div className="page-head">
        <div>
          <h1>History</h1>
          <p className="sub">Recent offline upscales with full metrics and one-click settings reuse.</p>
        </div>
        <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
          <div className="row" style={{ position: "relative" }}>
            <Search size={14} style={{ position: "absolute", left: 10, color: "var(--text-3)" }} />
            <input
              className="input"
              style={{ paddingLeft: 30, width: 220 }}
              placeholder="Search history…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {rows.length > 0 && (
            <button
              className="btn danger"
              onClick={async () => {
                const ok = await askConfirm({
                  title: "Clear history log?",
                  body: "This only clears the history list inside Magick Upscaler. Your saved image files on disk are not deleted.",
                  confirm: "Clear History",
                  danger: true,
                });
                if (ok) {
                  await api.historyClear();
                  load();
                }
              }}
            >
              <Trash2 /> Clear Log
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="panel" style={{ padding: 48, textAlign: "center" }}>
          <p className="muted">No upscaled pictures in history yet.</p>
        </div>
      ) : (
        <div className="history-grid">
          {filtered.map((r) => (
            <div key={r.id} className="card hist-card">
              <div className="hist-thumb">
                {thumbs[r.id] ? (
                  <img src={imgUrl(thumbs[r.id])} alt={r.srcName} loading="lazy" />
                ) : (
                  <span className="faint" style={{ fontSize: 12 }}>Preview unavailable</span>
                )}
              </div>
              <div className="hist-body">
                <b className="ellipsis" style={{ fontSize: 13.5 }}>{r.srcName}</b>
                <div className="row wrap" style={{ gap: 5 }}>
                  <span className="badge accent">{r.scaleLabel}</span>
                  <span className="badge">{r.model}</span>
                  <span className="badge" style={{ textTransform: "uppercase" }}>{r.format}</span>
                </div>
                <span className="faint" style={{ fontSize: 11.5 }}>
                  {r.srcW}×{r.srcH} → {r.outW}×{r.outH} · {formatBytes(r.outSize)} · {formatDuration(r.ms)} ({r.mpPerSec.toFixed(1)} MP/s)
                </span>
                <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                  <button className="icon-btn sm" title="Open file" onClick={() => api.openTarget(r.outPath).catch(toastError)}>
                    <ExternalLink />
                  </button>
                  <button className="icon-btn sm" title="Show in Explorer" onClick={() => api.revealPath(r.outPath).catch(toastError)}>
                    <FolderOpen />
                  </button>
                  <button
                    className="icon-btn sm"
                    title="Copy to clipboard"
                    onClick={() => api.clipboardCopy(r.outPath).then(() => toast("Copied to clipboard", "success")).catch(toastError)}
                  >
                    <Copy />
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => {
                      try {
                        setOpts({
                          ...DEFAULT_OPTS,
                          ...JSON.parse(r.optsJson),
                          maskPngB64: null,
                          crop: null,
                          name: undefined,
                          baseDir: undefined,
                        });
                        toast("Applied settings from history", "success");
                        goTab("studio");
                      } catch {}
                    }}
                  >
                    Reuse Settings
                  </button>
                  <button
                    className="icon-btn sm"
                    title="Re-queue source image"
                    onClick={() => addPaths([r.srcPath]).then(() => goTab("studio"))}
                  >
                    <Wand2 />
                  </button>
                  <button
                    className="icon-btn sm"
                    title="Reverse output to Recycle Bin"
                    onClick={async () => {
                      const ok = await askConfirm({
                        title: "Move output to Recycle Bin?",
                        body: `Move ${r.outPath} to the Windows Recycle Bin?`,
                        confirm: "Move to Recycle Bin",
                        danger: true,
                      });
                      if (ok) {
                        await api.upscaleDiscard(r.outPath).catch(toastError);
                        load();
                      }
                    }}
                  >
                    <RotateCcw />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
