// Geometry of the beam-shaped position slider (components/BeamSlider): x ↔ pixel mapping, ticks at segment boundaries
// and opening edges, snapping and keyboard steps. Pure functions, all lengths in m (SI).

export type XY = [number, number];
export type SliderTick = { x: number; kind: "segment" | "hole" };

/** Pixel column of position x on a track from `pad` to `width − pad` (x clamped to 0 … L). */
export function xToPx(x: number, L: number, width: number, pad: number): number {
  if (!(L > 0)) return pad;
  const t = Math.min(Math.max(x / L, 0), 1);
  return pad + t * (width - 2 * pad);
}

/** Position x of pixel column px (clamped to 0 … L). */
export function pxToX(px: number, L: number, width: number, pad: number): number {
  const w = width - 2 * pad;
  if (!(L > 0) || !(w > 0)) return 0;
  return Math.min(Math.max(((px - pad) / w) * L, 0), L);
}

/**
 * Ticks from a structural.beam_design response: the segment boundaries (starts of the elevation polygons after the
 * first) and the edges of every opening (x range of its outline). Sorted, inside 0 … L, duplicates merged
 * (a segment boundary wins over a coinciding hole edge).
 */
export function sliderTicks(elevation: XY[][], holes: XY[][], L: number): SliderTick[] {
  const tol = 1e-9 * Math.max(1, Math.abs(L));
  const raw: SliderTick[] = [];
  for (const poly of elevation) {
    if (!poly.length) continue;
    const xs = poly.map((p) => p[0]);
    raw.push({ x: Math.min(...xs), kind: "segment" }, { x: Math.max(...xs), kind: "segment" });
  }
  for (const poly of holes) {
    if (!poly.length) continue;
    const xs = poly.map((p) => p[0]);
    raw.push({ x: Math.min(...xs), kind: "hole" }, { x: Math.max(...xs), kind: "hole" });
  }
  const out: SliderTick[] = [];
  for (const t of raw.sort((a, b) => a.x - b.x || (a.kind === "segment" ? -1 : 1))) {
    if (t.x <= tol || t.x >= L - tol) continue; // the beam ends are not ticks
    if (out.length && Math.abs(out[out.length - 1].x - t.x) <= tol) continue;
    out.push(t);
  }
  return out;
}

/** x moved onto the nearest tick within `frac` · L (1.5 % by default), else x unchanged. */
export function snapX(x: number, ticks: SliderTick[], L: number, frac = 0.015): number {
  let best = x;
  let dist = frac * L;
  for (const t of ticks) {
    const d = Math.abs(t.x - x);
    if (d <= dist) {
      dist = d;
      best = t.x;
    }
  }
  return best;
}

/** Keyboard step: arrows move L/200 (Shift: L/20), PageUp/PageDown L/20, Home/End go to the ends; null = not a slider key. */
export function keyStep(key: string, shift: boolean, x: number, L: number): number | null {
  const small = shift ? L / 20 : L / 200;
  const clamp = (v: number) => Math.min(Math.max(v, 0), L);
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clamp(x + small);
    case "ArrowLeft":
    case "ArrowDown":
      return clamp(x - small);
    case "PageUp":
      return clamp(x + L / 20);
    case "PageDown":
      return clamp(x - L / 20);
    case "Home":
      return 0;
    case "End":
      return L;
    default:
      return null;
  }
}

/** Vertical mapping of the side view onto a track `height` px high from `top`: the beam's full depth fills it (exaggerated). */
export function trackY(polys: XY[][], top: number, height: number): (y: number) => number {
  const ys = polys.flatMap((p) => p.map((q) => q[1]));
  const y0 = ys.length ? Math.min(...ys) : 0;
  const y1 = ys.length ? Math.max(...ys) : 1;
  const span = y1 - y0 || 1;
  return (y) => top + ((y1 - y) / span) * height;
}
