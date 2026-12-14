export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

export function computeTargetSize(
  w: number,
  h: number,
  o: {
    mode: string;
    scale: number;
    width: number | null;
    height: number | null;
    fitMode: string;
    crop?: { w: number; h: number } | null;
    rotateDeg?: number;
  },
): [number, number] {
  let cw = o.crop ? Math.max(4, Math.round(w * o.crop.w)) : w;
  let ch = o.crop ? Math.max(4, Math.round(h * o.crop.h)) : h;
  if ((o.rotateDeg ?? 0) % 180 === 90) {
    [cw, ch] = [ch, cw];
  }
  if (o.mode !== "custom") {
    const s = Number(o.mode) || o.scale || 4;
    return [Math.max(1, Math.round(cw * s)), Math.max(1, Math.round(ch * s))];
  }
  const tw = o.width || 0;
  const th = o.height || 0;
  if (tw && th) {
    if (o.fitMode === "cover" || o.fitMode === "stretch") return [tw, th];
    const f = Math.min(tw / cw, th / ch);
    return [Math.max(1, Math.round(cw * f)), Math.max(1, Math.round(ch * f))];
  }
  if (tw) return [tw, Math.max(1, Math.round((ch * tw) / cw))];
  if (th) return [Math.max(1, Math.round((cw * th) / ch)), th];
  return [cw * 4, ch * 4];
}

export function previewFilename(template: string, name: string, model: string, scaleLabel: string, w: number, h: number, ext: string): string {
  const stem = name.replace(/\.[^.]+$/, "") || "picture";
  const date = new Date().toISOString().slice(0, 10);
  const tpl = template.trim() || "{name} ({scale}, {model})";
  const out = tpl
    .replaceAll("{name}", stem)
    .replaceAll("{model}", model)
    .replaceAll("{scale}", scaleLabel)
    .replaceAll("{w}", String(w))
    .replaceAll("{h}", String(h))
    .replaceAll("{date}", date)
    .replace(/[<>:"/\\|?*]/g, "_");
  return `${out}.${ext}`;
}
