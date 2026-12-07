// Position slider shaped like the beam: its track is the side outline of the structural.beam_design response (segments
// and openings, depth exaggerated to a fixed height), with the supports, small load arrows and faint ticks at segment
// boundaries and opening edges (dragging snaps to them). Click jumps, drag moves, the keyboard steps; plus a number box.
import { useMemo, useRef, type PointerEvent } from "react";
import { keyStep, pxToX, sliderTicks, snapX, trackY, xToPx, type SliderTick, type XY } from "../lib/beamSlider";
import type { Load, SupportKind } from "../lib/structural";
import type { RunResponse } from "../lib/types";
import { displayUnit, formatNumber, toDisplay, toSI, type Units } from "../lib/units";
import { NumberInput, type Conversion } from "./NumberInput";

/** Side outline of a structural.beam_design response: elevation polygons and opening outlines (empty until it ran). */
export function designOutline(res: RunResponse | null): { elevation: XY[][]; holes: XY[][] } {
  if (!res?.ok) return { elevation: [], holes: [] };
  const field = (n: string) => res.result.fields.find((f) => f.name === n)?.value;
  const polys = (v: unknown): XY[][] => (Array.isArray(v) ? (v as XY[][]).filter((p) => Array.isArray(p) && p.length >= 3) : []);
  return { elevation: polys(field("elevation")), holes: polys(field("holes_outline")) };
}

type Props = {
  L: number; // m
  value: number; // m
  onChange: (x: number) => void;
  elevation: XY[][];
  holes?: XY[][];
  supports?: { left: SupportKind; right: SupportKind };
  loads?: Load[];
  ticks?: SliderTick[]; // default: segment boundaries and opening edges of the outline
  units: Units;
  testId?: string; // on the focusable slider
  valueTestId?: string; // on the number box
  label?: string;
};

const W = 800;
const PAD = 18;
const TRACK_H = 56;
const LOAD_H = 18;

const pts = (p: XY[]) => p.map((q) => q.join(",")).join(" ");

function Support({ kind, x, y, right }: { kind: SupportKind; x: number; y: number; right: boolean }) {
  if (kind === "free") return null;
  if (kind === "fixed") {
    const wx = right ? x + 2 : x - 2;
    const d = right ? 6 : -6;
    return (
      <g stroke="currentColor" strokeWidth={1} data-testid={`slider-support-${right ? "right" : "left"}-fixed`}>
        <line x1={wx} y1={y - TRACK_H - 4} x2={wx} y2={y + 4} strokeWidth={2} />
        {Array.from({ length: 8 }, (_, k) => {
          const yy = y - TRACK_H - 2 + k * 8;
          return <line key={k} x1={wx} y1={yy} x2={wx + d} y2={yy + 6} />;
        })}
      </g>
    );
  }
  return (
    <g stroke="currentColor" fill="none" strokeWidth={1.3} data-testid={`slider-support-${right ? "right" : "left"}-${kind}`}>
      <polygon points={pts([[x, y], [x - 6, y + 9], [x + 6, y + 9]])} />
      {kind === "roller" && <line x1={x - 8} y1={y + 12} x2={x + 8} y2={y + 12} />}
    </g>
  );
}

export function BeamSlider({ L, value, onChange, elevation, holes = [], supports, loads = [], ticks, units, testId, valueTestId, label = "Position x along the beam" }: Props) {
  const dragging = useRef(false);
  const span: Conversion = useMemo(() => ({
    unit: displayUnit("m", units), toSI: (v) => toSI(v, "m", units), fromSI: (v) => toDisplay(v, "m", units),
  }), [units]);
  const allTicks = useMemo(() => ticks ?? sliderTicks(elevation, holes, L), [ticks, elevation, holes, L]);
  const shownLoads = loads.filter((l) => l.kind !== "moment" && l.value !== 0 && Number.isFinite(l.x));

  const top = shownLoads.length ? LOAD_H + 4 : 4;
  const bottom = top + TRACK_H;
  const H = bottom + (supports ? 16 : 6);
  const px = (x: number) => xToPx(x, L, W, PAD);
  const outline: XY[][] = elevation.length ? elevation : [[[0, 0], [L, 0], [L, 1], [0, 1]]];
  const yOf = trackY(outline, top, TRACK_H);
  const toPx = (p: XY[]) => p.map(([x, y]) => [px(x), yOf(y)] as XY);
  const x = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), Math.max(L, 0));
  const xm = px(x);

  const fromEvent = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = r.width > 0 ? ((e.clientX - r.left) / r.width) * W : 0;
    return snapX(pxToX(p, L, W, PAD), allTicks, L);
  };
  const shown = `${formatNumber(span.fromSI(x), 4)} ${span.unit}`;

  return (
    <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
      <div>
        <span className="label">{label}</span>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full cursor-pointer touch-none select-none rounded-lg text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          role="slider" tabIndex={0} aria-label={label} data-testid={testId}
          aria-valuemin={0} aria-valuemax={Number(span.fromSI(L).toPrecision(6))} aria-valuenow={Number(span.fromSI(x).toPrecision(6))}
          aria-valuetext={`x = ${shown}`} aria-orientation="horizontal"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragging.current = true;
            e.currentTarget.focus();
            onChange(fromEvent(e));
          }}
          onPointerMove={(e) => { if (dragging.current) onChange(fromEvent(e)); }}
          onPointerUp={(e) => { dragging.current = false; e.currentTarget.releasePointerCapture(e.pointerId); }}
          onPointerCancel={() => { dragging.current = false; }}
          onKeyDown={(e) => {
            const n = keyStep(e.key, e.shiftKey, x, L);
            if (n === null) return;
            e.preventDefault();
            onChange(n);
          }}>
          {/* loads: point arrows, UDL bands (down + for a positive value) */}
          {shownLoads.map((l, k) => {
            const down = l.value > 0;
            if (l.kind === "udl") {
              const a = px(l.x);
              const b = px(l.x_end ?? L);
              const n = Math.max(2, Math.round((b - a) / 40));
              return (
                <g key={k} className="text-muted" data-testid="slider-load-udl">
                  <rect x={Math.min(a, b)} y={2} width={Math.abs(b - a)} height={4} fill="currentColor" fillOpacity={0.35} />
                  {Array.from({ length: n + 1 }, (_, i) => {
                    const ax = a + ((b - a) * i) / n;
                    return <line key={i} x1={ax} y1={6} x2={ax} y2={top - 2} stroke="currentColor" strokeWidth={1} />;
                  })}
                </g>
              );
            }
            const ax = px(l.x);
            const tip = down ? top - 1 : 2;
            const back = down ? tip - 6 : tip + 6;
            return (
              <g key={k} className="text-muted" data-testid="slider-load-point">
                <line x1={ax} y1={down ? 2 : top - 1} x2={ax} y2={back} stroke="currentColor" strokeWidth={1.6} />
                <polygon points={pts([[ax, tip], [ax - 4, back], [ax + 4, back]])} fill="currentColor" />
              </g>
            );
          })}

          {/* beam side outline (structural blue) with the openings cut out */}
          {outline.map((p, k) => (
            <polygon key={k} points={pts(toPx(p))} fill="rgb(var(--structural))" fillOpacity={0.22} stroke="currentColor" strokeOpacity={0.6} strokeWidth={1} />
          ))}
          {holes.map((p, k) => (
            <polygon key={k} points={pts(toPx(p))} fill="rgb(var(--surface))" stroke="currentColor" strokeOpacity={0.6} strokeWidth={1} data-testid="slider-hole" />
          ))}

          {/* ticks at segment boundaries and opening edges */}
          {allTicks.map((t, k) => (
            <line key={k} x1={px(t.x)} y1={top - 3} x2={px(t.x)} y2={bottom + 3} stroke="currentColor" strokeOpacity={t.kind === "segment" ? 0.35 : 0.2}
              strokeDasharray={t.kind === "hole" ? "2 3" : undefined} data-testid="slider-tick" />
          ))}

          {supports && (
            <g className="text-muted">
              <Support kind={supports.left} x={px(0)} y={bottom} right={false} />
              <Support kind={supports.right} x={px(L)} y={bottom} right />
            </g>
          )}

          {/* marker */}
          <g data-testid={testId ? `${testId}-marker` : undefined} data-x={x}>
            <line x1={xm} y1={top - 4} x2={xm} y2={bottom + 4} stroke="rgb(var(--primary))" strokeWidth={2.5} />
            <rect x={xm - 6} y={top + TRACK_H / 2 - 12} width={12} height={24} rx={4} fill="rgb(var(--primary))" stroke="rgb(var(--surface))" strokeWidth={1.5} />
          </g>
        </svg>
      </div>
      <NumberInput label="x" value={value} conv={span} min={0} testId={valueTestId}
        onChange={(n) => onChange(Math.min(Math.max(n ?? 0, 0), Math.max(L, 0)))} />
    </div>
  );
}
