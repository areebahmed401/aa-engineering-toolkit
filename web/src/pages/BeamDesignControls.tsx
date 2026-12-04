// Beam-design parts of the structural page: span, cross section varying along the beam (one taper or segments),
// lightweighting holes and the structural.beam_design preview (side view, A(x), EI(x), mass); plus the small side view
// and section sketch of the shear-flow tab. All numbers come from Python.
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ChartView } from "../components/ChartView";
import { NumberInput, type Conversion } from "../components/NumberInput";
import { cn } from "../components/ui";
import { useEngine } from "../lib/engine";
import {
  addSegment, canTaper, designMode, makeView, removeSegment, sectionDims, segmentError, wallThicknessPx,
  type DesignMode, type DesignValues, type HoleKind, type Point, type SectionDims, type ShapeMeta, type ShearGeometry,
  type SpanSegment, type StructuralState, type WebHole,
} from "../lib/structural";
import type { ChartSpec, RunResponse } from "../lib/types";
import { formatNumber, type UnitSystem } from "../lib/units";
import { Card, ErrorBox, smallLength, unitConv } from "./structuralShared";

type Update = (patch: Partial<StructuralState> | ((s: StructuralState) => Partial<StructuralState>)) => void;

/** Runs `toolId` shortly after `inputs` change (null = nothing to run) once Python is ready; the last result, or null. */
export function useToolRun(toolId: string, inputs: Record<string, unknown> | null, delay = 300): RunResponse | null {
  const { run, progress } = useEngine();
  const ready = progress.stage === "ready";
  const key = inputs ? JSON.stringify(inputs) : "";
  const [out, setOut] = useState<{ key: string; res: RunResponse } | null>(null);
  useEffect(() => {
    if (!inputs || !ready || out?.key === key) return;
    let live = true;
    const id = setTimeout(() => {
      void run(toolId, inputs).then((res) => { if (live) setOut({ key, res }); });
    }, delay);
    return () => {
      live = false;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, toolId]);
  return inputs ? (out?.res ?? null) : null;
}

const COUNT: Conversion = { unit: "", toSI: (v) => v, fromSI: (v) => v };

/** Number fields of the chosen shape (a profile select for catalogue profiles), values from `dims` over `fallback`. */
function DimFields({ fields, dims, fallback, profiles, conv, onChange, testId }: {
  fields: [string, string][]; dims: SectionDims; fallback: SectionDims; profiles: string[]; conv: Conversion;
  onChange: (name: string, v: unknown) => void; testId: string;
}) {
  if (!fields.length) return <p className="text-xs text-muted">Uses the drawn walls of the section above.</p>;
  return (
    <div className="grid grid-cols-2 gap-2" data-testid={testId}>
      {fields.map(([name, label]) => {
        const value = dims[name] ?? fallback[name];
        return name === "profile" ? (
          <label key={name} className="block">
            <span className="label">{label}</span>
            <select className="input" value={String(value ?? "")} data-testid={`${testId}-${name}`} onChange={(e) => onChange(name, e.target.value)}>
              {profiles.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        ) : (
          <NumberInput key={name} label={label} value={typeof value === "number" ? value : null} conv={conv} positive testId={`${testId}-${name}`}
            onChange={(v) => onChange(name, v ?? fallback[name])} />
        );
      })}
    </div>
  );
}

/** Outer depth of the main section for the default hole height (I and C: clear web height + two flanges). */
function sectionDepth(section: StructuralState["section"]): number {
  const n = (k: string) => (typeof section[k] === "number" ? (section[k] as number) : 0);
  if (section.shape === "circle" || section.shape === "hollow_circle") return 2 * n("radius");
  if (section.shape === "i_beam" || section.shape === "c_beam") return n("height") + 2 * n("thickness");
  return n("height") || 0.2;
}

const HOLE_LABEL: Record<HoleKind, string> = { circle: "Circle", rect: "Rectangular / square" };

export function BeamDesignCard({ state, update, meta, profiles, units }: {
  state: StructuralState; update: Update; meta: ShapeMeta; profiles: string[]; units: UnitSystem;
}) {
  const d = state.design;
  const shape = state.section.shape;
  const fields = (meta.fields[shape] ?? []).filter(([n]) => n !== "nodes" && n !== "walls");
  const small = smallLength(units);
  const span = unitConv("m", units);
  const L = state.beam.length;
  const main = sectionDims(state.section);
  const taperOk = canTaper(shape);
  const mode = designMode(state);
  const segErr = d.varies && mode === "segments" ? segmentError(d.segments, L) : null;

  const setDesign = (p: Partial<DesignValues> | ((x: DesignValues) => Partial<DesignValues>)) =>
    update((s) => ({ design: { ...s.design, ...(typeof p === "function" ? p(s.design) : p) } }));
  const setSeg = (k: number, p: Partial<SpanSegment> | ((g: SpanSegment) => Partial<SpanSegment>)) =>
    setDesign((x) => ({ segments: x.segments.map((g, j) => (j === k ? { ...g, ...(typeof p === "function" ? p(g) : p) } : g)) }));
  const setHole = (k: number, p: Partial<WebHole>) => setDesign((x) => ({ holes: x.holes.map((h, j) => (j === k ? { ...h, ...p } : h)) }));
  // the first time: the end section starts as the main section, and the segment list as one segment 0 … L
  const start = (x: DesignValues, m: DesignMode): Partial<DesignValues> => ({
    ...(Object.keys(x.taperEnd).length ? {} : { taperEnd: { ...main } }),
    ...((m === "segments" || !taperOk) && !x.segments.length ? { segments: addSegment([], L, main) } : {}),
  });
  const addHole = () => {
    const depth = sectionDepth(state.section);
    const hole: WebHole = {
      kind: "circle", x: Number((L / 2).toPrecision(6)), y: Number((depth / 2).toPrecision(4)), diameter: Number((depth * 0.4).toPrecision(3)),
      length: Number((depth * 0.6).toPrecision(3)), height: Number((depth * 0.4).toPrecision(3)), count: 1, spacing: 0,
    };
    setDesign((x) => ({ holes: [...x.holes, hole] }));
  };

  return (
    <Card title="Beam">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberInput label="Span L" value={L} conv={span} positive testId="field-length" onChange={(v) => update((s) => ({ beam: { ...s.beam, length: v ?? 0 } }))} />
      </div>

      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" className="accent-primary" checked={d.varies} data-testid="design-varies"
          onChange={(e) => { const on = e.target.checked; setDesign((x) => ({ varies: on, ...(on ? start(x, x.mode) : {}) })); }} />
        Cross section varies along the beam
      </label>

      {d.varies && (
        <div className="mt-3 space-y-3" data-testid="design-varying">
          <div className="flex rounded-lg border border-border p-0.5 text-xs" role="radiogroup" aria-label="How the section varies">
            {([["taper", "Varies continuously"], ["segments", "Split into segments"]] as const).map(([m, label]) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`design-mode-${m}`} disabled={m === "taper" && !taperOk}
                className={cn("flex-1 rounded-md px-2 py-1.5 transition disabled:opacity-40", mode === m ? "bg-primary text-on-primary" : "text-muted hover:text-ink")}
                onClick={() => setDesign((x) => ({ mode: m, ...start(x, m) }))}>
                {label}
              </button>
            ))}
          </div>
          {!taperOk && (
            <p className="text-xs text-muted" data-testid="design-no-taper">
              A {meta.labels[shape] ?? shape} cannot taper: split the beam into segments of constant section.
            </p>
          )}

          {mode === "taper" ? (
            <div className="rounded-lg bg-bg p-3">
              <p className="mb-2 text-xs font-semibold text-muted">End section (x = L)</p>
              <DimFields fields={fields} dims={d.taperEnd} fallback={main} profiles={profiles} conv={small} testId="design-end"
                onChange={(n, v) => setDesign((x) => ({ taperEnd: { ...x.taperEnd, [n]: v } }))} />
              <p className="mt-2 text-xs text-muted">The start (x = 0) is the section above; the dimensions vary linearly in between.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {d.segments.map((g, k) => (
                <div key={k} className="rounded-lg bg-bg p-3" data-testid={`segment-${k}`}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-muted">Segment {k + 1}</span>
                    <button type="button" className="rounded p-1 text-muted hover:text-fail" aria-label={`Remove segment ${k + 1}`}
                      onClick={() => setDesign((x) => ({ segments: removeSegment(x.segments, k) }))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <NumberInput label="From x" value={g.x_start} conv={span} min={0} testId={`segment-${k}-x_start`} onChange={(v) => setSeg(k, { x_start: v ?? 0 })} />
                    <NumberInput label="To x" value={g.x_end} conv={span} min={0} testId={`segment-${k}-x_end`} onChange={(v) => setSeg(k, { x_end: v ?? 0 })} />
                  </div>
                  <label className="mt-2 flex items-center gap-2 text-xs">
                    <input type="checkbox" className="accent-primary" checked={g.tapered && taperOk} disabled={!taperOk} data-testid={`segment-${k}-tapered`}
                      onChange={(e) => { const on = e.target.checked; setSeg(k, (old) => ({ tapered: on, ...(on && !Object.keys(old.end).length ? { end: { ...old.start } } : {}) })); }} />
                    Tapered (linear from start to end section)
                  </label>
                  <p className="mb-1 mt-2 text-xs text-muted">{g.tapered && taperOk ? "Start section" : "Section"}</p>
                  <DimFields fields={fields} dims={g.start} fallback={main} profiles={profiles} conv={small} testId={`segment-${k}-start`}
                    onChange={(n, v) => setSeg(k, (old) => ({ start: { ...old.start, [n]: v } }))} />
                  {g.tapered && taperOk && (
                    <>
                      <p className="mb-1 mt-2 text-xs text-muted">End section</p>
                      <DimFields fields={fields} dims={g.end} fallback={{ ...main, ...g.start }} profiles={profiles} conv={small} testId={`segment-${k}-end`}
                        onChange={(n, v) => setSeg(k, (old) => ({ end: { ...old.end, [n]: v } }))} />
                    </>
                  )}
                </div>
              ))}
              <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="design-add-segment"
                onClick={() => setDesign((x) => ({ segments: addSegment(x.segments, L, main) }))}>
                <Plus className="h-3.5 w-3.5" /> Add segment
              </button>
              {segErr && <p className="text-xs text-fail" data-testid="design-segment-error">{segErr}</p>}
              <p className="text-xs text-muted">Segments run in order and must cover 0 … L without gaps. Adding one splits the last segment in two.</p>
            </div>
          )}
        </div>
      )}

      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-muted">Lightweighting holes</span>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="design-add-hole" onClick={addHole}>
            <Plus className="h-3.5 w-3.5" /> Add hole
          </button>
        </div>
        {d.holes.length === 0 && <p className="rounded-lg bg-bg p-3 text-xs text-muted">No holes: add openings through the full width of the section.</p>}
        <div className="space-y-2">
          {d.holes.map((h, k) => (
            <div key={k} className="rounded-lg bg-bg p-3" data-testid={`hole-${k}`}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <select className="input w-auto py-1 text-xs" value={h.kind} aria-label={`Hole ${k + 1} shape`} data-testid={`hole-${k}-kind`}
                  onChange={(e) => setHole(k, { kind: e.target.value as HoleKind })}>
                  {(["circle", "rect"] as const).map((x) => <option key={x} value={x}>{HOLE_LABEL[x]}</option>)}
                </select>
                <button type="button" className="rounded p-1 text-muted hover:text-fail" aria-label={`Remove hole ${k + 1}`}
                  onClick={() => setDesign((x) => ({ holes: x.holes.filter((_, j) => j !== k) }))}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <NumberInput label="Centre x" value={h.x} conv={span} min={0} testId={`hole-${k}-x`} onChange={(v) => setHole(k, { x: v ?? 0 })} />
                <NumberInput label="Height y above bottom" value={h.y} conv={small} positive testId={`hole-${k}-y`} onChange={(v) => setHole(k, { y: v ?? h.y })} />
                {h.kind === "circle" ? (
                  <NumberInput label="Diameter" value={h.diameter} conv={small} positive testId={`hole-${k}-diameter`} onChange={(v) => setHole(k, { diameter: v ?? h.diameter })} />
                ) : (
                  <>
                    <NumberInput label="Length (along x)" value={h.length} conv={small} positive testId={`hole-${k}-length`} onChange={(v) => setHole(k, { length: v ?? h.length })} />
                    <NumberInput label="Height" value={h.height} conv={small} positive testId={`hole-${k}-height`} onChange={(v) => setHole(k, { height: v ?? h.height })} />
                  </>
                )}
                <NumberInput label="Count" value={h.count} conv={COUNT} positive testId={`hole-${k}-count`}
                  onChange={(v) => setHole(k, { count: Math.max(1, Math.round(v ?? 1)) })} />
                {h.count > 1 && (
                  <NumberInput label="Spacing" value={h.spacing} conv={span} min={0} testId={`hole-${k}-spacing`} onChange={(v) => setHole(k, { spacing: v ?? 0 })} />
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">A pattern repeats the hole Count times towards +x, Spacing apart (centre to centre).</p>
      </div>
    </Card>
  );
}

const num = (r: Extract<RunResponse, { ok: true }>, name: string): number | null => {
  const v = r.result.fields.find((f) => f.name === name)?.value;
  return typeof v === "number" ? v : null;
};

/** structural.beam_design result: mass, deepest section, side view, A(x) and EI(x). */
export function BeamPreviewCard({ response, error, units }: { response: RunResponse | null; error: string | null; units: UnitSystem }) {
  const mass = unitConv("kg", units);
  const small = smallLength(units);
  const ok = !error && response?.ok ? response : null;
  const m = ok ? num(ok, "mass_total") : null;
  const depth = ok ? num(ok, "depth_max") : null;
  return (
    <Card title="Beam along the span">
      {error && <p className="text-sm text-muted">{error} Fix it to see the beam.</p>}
      {!error && !response && <p className="text-sm text-muted">The beam appears here once Python is ready.</p>}
      {!error && response && !response.ok && <ErrorBox message={response.error.message} />}
      {ok && (
        <div className="space-y-4" data-testid="beam-preview">
          <div className="flex flex-wrap gap-2 text-sm">
            <div className="rounded-xl border border-border px-3 py-2" data-testid="design-mass">
              <div className="text-xs text-muted">Total mass</div>
              <div className="font-mono font-semibold">{m === null ? "—" : `${formatNumber(mass.fromSI(m))} ${mass.unit}`}</div>
            </div>
            <div className="rounded-xl border border-border px-3 py-2" data-testid="design-depth">
              <div className="text-xs text-muted">Largest depth</div>
              <div className="font-mono font-semibold">{depth === null ? "—" : `${formatNumber(small.fromSI(depth))} ${small.unit}`}</div>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4" data-testid="design-charts">
            {ok.charts.map((c) => <div key={c.id} className="rounded-xl border border-border p-2"><ChartView chart={c} /></div>)}
          </div>
        </div>
      )}
    </Card>
  );
}

/** Side view of the beam (elevation chart of structural.beam_design) with a vertical marker at x. */
export function BeamSideView({ response, x }: { response: RunResponse | null; x: number }) {
  const chart = response?.ok ? response.charts.find((c) => c.id === "elevation") : undefined;
  if (!chart) return null;
  const ys = chart.shapes.flatMap((s) => s.points.map((p) => p[1]));
  const y0 = ys.length ? Math.min(...ys) : 0;
  const y1 = ys.length ? Math.max(...ys) : 0;
  const marked: ChartSpec = {
    ...chart, title: "Side view",
    series: [...chart.series, { name: "x", x: [x, x], y: [y0, y1], mode: "lines", axis: "y", fill: false, dash: false, color: null }],
  };
  return <div className="rounded-xl border border-border p-2" data-testid="shear-beam-side"><ChartView chart={marked} /></div>;
}

/** Read-only sketch of the thin-walled model the shear-flow tool analysed (x₂ right, x₃ down). */
export function SectionSketch({ model }: { model: ShearGeometry }) {
  const W = 360;
  const H = 240;
  const pts: Point[] = model.nodes.map((n) => [n.x2, n.x3]);
  const view = makeView(pts, W, H, 24, 0.01);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-xl border border-border bg-bg/60" data-testid="shear-used-section" role="img" aria-label="Analysed section">
      {model.walls.map((w, k) => {
        const a = model.nodes[w.i];
        const b = model.nodes[w.j];
        if (!a || !b) return null;
        const [x1, y1] = view.toPx([a.x2, a.x3]);
        const [x2, y2] = view.toPx([b.x2, b.x3]);
        return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke="rgb(var(--ink))" strokeOpacity={0.75} strokeWidth={wallThicknessPx(w.h, view.s, 2)} strokeLinecap="square" />;
      })}
    </svg>
  );
}
