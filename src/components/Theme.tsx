import { useEffect, useMemo } from "react";
import cozyRoomUrl from "../assets/bg/cozy-room.webp";
import { wallUrl } from "../lib/api";
import { getSetting, useSetting, useSettings } from "../store/settings";

export function hexToRgb(hex: string): string {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return "79, 140, 255";
  return `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`;
}

export function useThemeVars() {
  const values = useSettings((s) => s.values);
  useEffect(() => {
    const r = document.documentElement;
    const accent = getSetting<string>("theme.accent");
    const accent2 = getSetting<string>("theme.accent2");
    r.style.setProperty("--accent", accent);
    r.style.setProperty("--accent-2", accent2);
    r.style.setProperty("--accent-rgb", hexToRgb(accent));
    r.style.setProperty("--accent2-rgb", hexToRgb(accent2));
    r.style.setProperty("--glass", String(getSetting<number>("theme.glass")));
    r.style.setProperty("--radius", `${getSetting<number>("theme.radius")}px`);
    r.style.setProperty("--bg-dim", String(getSetting<number>("theme.bgDim")));
    r.style.setProperty("--bg-blur", `${getSetting<number>("theme.bgBlur")}px`);
    r.dataset.motion = getSetting<string>("theme.motion");
  }, [values]);
}

export function Backdrop() {
  const bg = useSetting<string>("theme.bg");
  const particles = useSetting<boolean>("theme.particles");
  const motion = useSetting<string>("theme.motion");
  const src = bg && bg !== "builtin:cozy" ? wallUrl(bg) : cozyRoomUrl;

  const dots = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => ({
        left: `${(i * 67 + 9) % 96}%`,
        top: `${12 + ((i * 39) % 78)}%`,
        t: `${7 + (i % 5) * 1.8}s`,
        d: `${-(i * 0.9)}s`,
        dx: `${((i % 3) - 1) * 24}px`,
        dy: `${-18 - (i % 4) * 12}px`,
      })),
    [],
  );

  return (
    <div className="backdrop">
      <div className="backdrop-img" style={{ backgroundImage: `url("${src}")` }} />
      <div className="backdrop-shade" />
      {particles && motion === "full" && (
        <div className="particles">
          {dots.map((d, i) => (
            <i
              key={i}
              style={{
                left: d.left,
                top: d.top,
                ["--t" as any]: d.t,
                ["--d" as any]: d.d,
                ["--dx" as any]: d.dx,
                ["--dy" as any]: d.dy,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
