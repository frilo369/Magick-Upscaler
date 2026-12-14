import { useMemo } from "react";
import type { HistogramData } from "../lib/types";

export function Histogram({ data }: { data: HistogramData }) {
  const paths = useMemo(() => {
    const maxVal = Math.max(
      1,
      ...data.r.slice(1, 63),
      ...data.g.slice(1, 63),
      ...data.b.slice(1, 63),
      ...data.luma.slice(1, 63),
    );
    const toPath = (bins: number[]) => {
      const n = bins.length;
      if (!n) return "";
      const pts = bins.map((v, i) => {
        const x = (i / (n - 1)) * 240;
        const y = 58 - Math.min(1, v / maxVal) * 54;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      return `M 0,58 L ${pts.join(" L ")} L 240,58 Z`;
    };
    return {
      r: toPath(data.r),
      g: toPath(data.g),
      b: toPath(data.b),
      luma: toPath(data.luma),
    };
  }, [data]);

  return (
    <div className="hist-box" title="Live RGB & Luminance Histogram">
      <svg viewBox="0 0 240 60" preserveAspectRatio="none" width="100%" height="56">
        <path d={paths.r} fill="rgba(255, 93, 115, 0.28)" stroke="rgba(255, 93, 115, 0.7)" strokeWidth="1" />
        <path d={paths.g} fill="rgba(52, 211, 153, 0.25)" stroke="rgba(52, 211, 153, 0.65)" strokeWidth="1" />
        <path d={paths.b} fill="rgba(79, 140, 255, 0.28)" stroke="rgba(79, 140, 255, 0.75)" strokeWidth="1" />
        <path d={paths.luma} fill="rgba(236, 239, 253, 0.14)" stroke="rgba(236, 239, 253, 0.8)" strokeWidth="1.2" />
      </svg>
    </div>
  );
}
