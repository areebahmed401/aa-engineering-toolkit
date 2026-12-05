// Tab 1 · Beam design parts of the structural page: the Beam card (span, material, custom materials), the cross section
// along the beam (constant, one taper or segments), the section(s), lightweighting holes and the structural.beam_design
// preview (side view, A(x), EI(x), mass); plus the small side view and section sketch of the shear-flow tab.
// All numbers come from Python.
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ChartView } from "../components/ChartView";
import { MaterialsEditor } from "../components/MaterialsEditor";
import { NumberInput, type Conversion } from "../components/NumberInput";
import { cn } from "../components/ui";
import { useEngine } from "../lib/engine";
import {
  addCustomMaterial, canTaper, copySection, deleteCustomMaterial, designMode, makeView, nearestDrawing, NEW_MATERIAL, renameCustomMaterial, resizeSegments, saveCustomMaterials,
  sectionDims, segmentError, segmentGeometry, segmentShape, usedCustomNames, wallThicknessPx,
  type DesignMode, type DesignValues, type HoleKind, type Point, type SectionDims, type ShapeMeta, type ShearGeometry,
  type SpanSegment, type StructuralState, type WebHole,
} from "../lib/structural";
import type { ChartSpec, RunResponse } from "../lib/types";
import { formatNumber, type Units } from "../lib/units";
import { SectionPresetControls } from "./BeamSectionPresets";
import { SegmentDrawing } from "./SegmentDrawing";
import { Card, ErrorBox, unitConv } from "./structuralShared";

export type Update = (patch: Partial<StructuralState> | ((s: StructuralState) => Partial<StructuralState>)) => void;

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

export function Select({ label, value, options, onChange, testId }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; testId?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
        {!options.some((o) => o.value === value) && <option value={value}>{value}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

const SHAPE_ICONS: Record<string, string> = {
  rectangle: "M7 4h10v16H7z",
  square_tube: "M5 5h14v14H5z M8 8v8h8V8z",
  rectangular_tube: "M7 3h10v18H7z M9.5 5.5v13h5v-13z",
  circle: "M12 4a8 8 0 1 0 0.01 0z",
  hollow_circle: "M12 4a8 8 0 1 0 0.01 0z M12 8a4 4 0 1 1 -0.01 0z",
  i_beam: "M5 3h14v3h-5.5v12H19v3H5v-3h5.5V6H5z",
  c_beam: "M6 3h12v3H9.5v12H18v3H6z",
  t_beam: "M4 4h16v3.5h-6.25V20h-3.5V7.5H4z",
  z_beam: "M5 3h8.5v15H19v3h-8.5V6H5z",
  l_beam: "M6 3h3.5v14.5H19V21H6z",
  thin_walled: "M18 4h-8v16h8v-2.2h-5.8V6.2H18z",
  profile: "M5 3h14v2.5h-5.75v13H19V21H5v-2.5h5.75v-13H5z",
};

/** Number fields of the chosen shape (a profile select for catalogue profiles), values from `dims` over `fallback`. */
function DimFields({ fields, dims, fallback, profiles, conv, onChange, testId }: {
  fields: [string, string][]; dims: SectionDims; fallback: SectionDims; profiles: string[]; conv: Conversion;
  onChange: (name: string, v: unknown) => void; testId: string;
}) {
  if (!fields.length) return <p className="text-xs text-muted">Uses the drawn walls of the Custom cross section below.</p>;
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

const dimFieldsOf = (meta: ShapeMeta, sh: string) => (meta.fields[sh] ?? []).filter(([n]) => n !== "nodes" && n !== "walls");

/** "b 100, tf 10, …" for the shape's dimensions (the symbol is the last word of the field label), or the catalogue profile. */
function dimsText(fields: [string, string][], dims: SectionDims, conv: Conversion): string {
  return fields.map(([name, label]) => {
    const v = dims[name];
    if (name === "profile") return String(v ?? "");
    const symbol = label.replace(/s*(.*)s*$/, "").split(" ").pop();
    return `${symbol} ${formatNumber(typeof v === "number" ? conv.fromSI(v) : v)}`;
  }).join(", ");
}

/** One line for the header of segment k (0-based): "Segment 2 · 1000–2000 mm · I-beam b 100, … → b 100, … mm". */
function segmentSummary(state: StructuralState, k: number, meta: ShapeMeta, small: Conversion, span: Conversion): string {
  const g = state.design.segments[k];
  const shape = k === 0 ? state.section.shape : segmentShape(g, state.section.shape);
  const range = `${formatNumber(span.fromSI(g.x_start))}–${formatNumber(span.fromSI(g.x_end))} ${span.unit}`;
  let what: string;
  if (shape === "thin_walled") what = `Custom cross section (${segmentGeometry(state, k).walls.length} walls)`;
  else {
    const fields = dimFieldsOf(meta, shape);
    const tapered = g.tapered && canTaper(shape);
    const dims = dimsText(fields, { ...state.section, ...(k === 0 ? {} : g.start) }, small)
      + (tapered ? ` → ${dimsText(fields, { ...state.section, ...g.end }, small)}` : "");
    what = `${meta.labels[shape] ?? shape} ${dims}${fields.some(([n]) => n !== "profile") ? ` ${small.unit}` : ""}`.trim();
  }
  return `Segment ${k + 1} · ${range} · ${what}`;
}

/** Design patches applied over the current design. */
function designSetter(update: Update) {
  return (p: Partial<DesignValues> | ((x: DesignValues) => Partial<DesignValues>)) =>
    update((s) => ({ design: { ...s.design, ...(typeof p === "function" ? p(s.design) : p) } }));
}

/** Card "Beam": span, main material and the custom materials (collapsed unless one is in use or being made). */
export function BeamCard({ state, update, metals, units }: { state: StructuralState; update: Update; metals: string[]; units: Units }) {
  const customNames = state.customMaterials.map((m) => m.name);
  const isCustom = usedCustomNames(state).length > 0; // the main material or a wall's is a custom one
  const [open, setOpen] = useState(isCustom);
  useEffect(() => {
    if (isCustom) setOpen(true);
  }, [isCustom]);
  const [editing, setEditing] = useState<string | null>(null); // custom material open in the editor, independent of the main material
  const editName = customNames.includes(editing ?? "") ? editing! : customNames[0];
  // the custom list is saved as soon as the user edits it (a link opened from someone else does not overwrite it)
  const editMaterials = (f: (s: StructuralState) => Partial<StructuralState>) =>
    update((s) => {
      const p = f(s);
      if (p.customMaterials) saveCustomMaterials(p.customMaterials);
      return p;
    });
  const pickMaterial = (v: string) => {
    if (v !== NEW_MATERIAL) return update({ material: v });
    const added = addCustomMaterial(state.customMaterials); // shortcut: also opens it in the editor
    setEditing(added.name);
    setOpen(true);
    editMaterials(() => ({ customMaterials: added.list, material: added.name }));
  };
  const newMaterial = () => {
    const added = addCustomMaterial(state.customMaterials);
    setEditing(added.name);
    setOpen(true);
    editMaterials(() => ({ customMaterials: added.list }));
  };

  return (
    <Card title="Beam">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberInput label="Span L" value={state.beam.length} conv={unitConv("m", units)} positive testId="field-length"
          onChange={(v) => update((s) => ({ beam: { ...s.beam, length: v ?? 0 } }))} />
        <Select label="Material" value={state.material} testId="field-material"
          options={[...metals.map((m) => ({ value: m, label: m })), ...customNames.map((n) => ({ value: n, label: n })), { value: NEW_MATERIAL, label: "New custom material…" }]}
          onChange={pickMaterial} />
      </div>

      <div className="mt-4 rounded-lg border border-border">
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <button type="button" className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-ink" aria-expanded={open}
            data-testid="custom-materials-toggle" onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Custom materials ({customNames.length})
          </button>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="custom-material-new" onClick={newMaterial}>
            <Plus className="h-3.5 w-3.5" /> New
          </button>
        </div>
        {open && (
          <div className="border-t border-border p-3">
            <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Custom materials" data-testid="custom-materials">
              {customNames.map((n) => (
                <button key={n} type="button" role="tab" aria-selected={n === editName} data-testid={`material-tab-${n}`}
                  className={cn("rounded-lg border px-2.5 py-1 text-xs transition", n === editName ? "border-primary bg-primary/10 text-primary-ink" : "border-border text-muted hover:border-primary/50 hover:text-ink")}
                  onClick={() => setEditing(n)}>
                  {n}
                </button>
              ))}
            </div>
            <MaterialsEditor materials={state.customMaterials} selected={editName} library={metals} units={units}
              onChange={(name, patch) => editMaterials((s) => ({ customMaterials: s.customMaterials.map((m) => (m.name === name ? { ...m, ...patch } : m)) }))}
              onRename={(from, to) => {
                if (editName === from) setEditing(to);
                editMaterials((s) => renameCustomMaterial(s, from, to));
              }}
              onDelete={(name) => editMaterials((s) => deleteCustomMaterial(s, name, metals.includes("Steel") ? "Steel" : (metals[0] ?? "Steel")))} />
            <p className="mt-3 text-xs text-muted">Pick a custom material as the main material above, or per wall in the Custom cross section. Blank f_t / f_c use the yield strength.</p>
          </div>
        )}
      </div>
    </Card>
  );
}

type AlongMode = "constant" | DesignMode;
const ALONG: [AlongMode, string][] = [["constant", "Constant"], ["taper", "Varies continuously"], ["segments", "Split into segments"]];

/** Card "Cross section along the beam": constant, one taper over the span, or N segments. */
export function SectionAlongCard({ state, update, meta }: { state: StructuralState; update: Update; meta: ShapeMeta }) {
  const d = state.design;
  const shape = state.section.shape;
  const L = state.beam.length;
  const main = sectionDims(state.section);
  const taperOk = canTaper(shape);
  const mode: AlongMode = d.varies ? designMode(state) : "constant";
  const setDesign = designSetter(update);
  const [draft, setDraft] = useState<string | null>(null);
  // segments dropped by a smaller count come back when it grows again (typing "12" passes through "1")
  const pool = useRef<SpanSegment[]>([]);

  const choose = (m: AlongMode) => {
    if (m === "constant") return setDesign({ varies: false });
    // the first time: the end section starts as the main section, and the segment list as one segment 0 … L
    setDesign((x) => ({
      varies: true, mode: m,
      ...(Object.keys(x.taperEnd).length ? {} : { taperEnd: { ...main } }),
      ...((m === "segments" || !taperOk) && !x.segments.length ? { segments: resizeSegments([], 1, L, main) } : {}),
    }));
  };
  const resize = (text: string) => {
    setDraft(text);
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > 20) return;
    setDesign((x) => {
      const all = [...x.segments, ...pool.current.slice(x.segments.length)];
      pool.current = all;
      return { segments: resizeSegments(all, n, L, main) };
    });
  };

  return (
    <Card title="Cross section along the beam">
      <div className="flex rounded-lg border border-border p-0.5 text-xs" role="radiogroup" aria-label="How the section varies along the beam">
        {ALONG.map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`design-mode-${m}`} disabled={m === "taper" && !taperOk}
            className={cn("flex-1 rounded-md px-2 py-1.5 transition disabled:opacity-40", mode === m ? "bg-primary text-on-primary" : "text-muted hover:text-ink")}
            onClick={() => choose(m)}>
            {label}
          </button>
        ))}
      </div>
      {!taperOk && (
        <p className="mt-2 text-xs text-muted" data-testid="design-no-taper">
          A {meta.labels[shape] ?? shape} cannot taper: split the beam into segments of constant section.
        </p>
      )}
      {mode === "segments" && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          Number of segments
          <input type="number" className="input w-24 py-1" min={1} max={20} step={1} data-testid="design-segment-count"
            value={draft ?? String(d.segments.length)} onChange={(e) => resize(e.target.value)} onBlur={() => setDraft(null)} />
        </label>
      )}
      <p className="mt-2 text-xs text-muted">
        {mode === "constant" ? "The same section over the whole span."
          : mode === "taper" ? "The dimensions vary linearly from the start section (x = 0) to the end section (x = L)."
            : "Changing the number splits 0 … L into equal lengths; each segment's From / To can be edited afterwards. Segment 1 is the main section."}
      </p>
    </Card>
  );
}

/** Card "Section" (constant) or "Sections" (start and end, or one block per segment; segment 1 is the main section). */
export function SectionsCard({ state, update, meta, profiles, units, errors }: {
  state: StructuralState; update: Update; meta: ShapeMeta; profiles: string[]; units: Units; errors: Record<string, string>;
}) {
  const d = state.design;
  const shape = state.section.shape;
  const small = unitConv("m", units);
  const span = unitConv("m", units);
  const L = state.beam.length;
  const main = sectionDims(state.section);
  const mode: AlongMode = d.varies ? designMode(state) : "constant";
  const segErr = mode === "segments" ? segmentError(d.segments, L) : null;
  const setDesign = designSetter(update);
  const [openSeg, setOpenSeg] = useState(0); // accordion: the one segment shown open (segment 1 first)
  const setDim = (name: string, v: unknown) => update((s) => ({ section: { ...s.section, [name]: v } }));
  const setSeg = (k: number, p: Partial<SpanSegment> | ((g: SpanSegment) => Partial<SpanSegment>)) =>
    setDesign((x) => ({ segments: x.segments.map((g, j) => (j === k ? { ...g, ...(typeof p === "function" ? p(g) : p) } : g)) }));
  const setShape = (k: number, sh: string) => {
    const drop = canTaper(sh) ? {} : { tapered: false };
    if (k > 0) {
      // a Custom cross section starts as a copy of the nearest other drawing; any other shape drops the segment's drawing
      return update((s) => ({
        design: {
          ...s.design,
          segments: s.design.segments.map((g, j) => {
            if (j !== k) return g;
            const { nodes: _n, walls: _w, ...rest } = g;
            return { ...rest, shape: sh, start: {}, end: {}, ...drop, ...(sh === "thin_walled" ? nearestDrawing(s, k) : {}) };
          }),
        },
      }));
    }
    update((s) => ({
      section: { ...s.section, shape: sh },
      design: { ...s.design, segments: s.design.segments.map((g, j) => (j === 0 ? { ...g, end: {}, ...drop } : g)) },
    }));
  };

  const shapeGrid = (
    <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 xl:grid-cols-4" role="radiogroup" aria-label="Section shape">
      {meta.shapes.map((s) => (
        <button key={s} type="button" role="radio" aria-checked={shape === s} data-testid={`shape-${s}`} title={meta.labels[s]}
          className={cn("flex flex-col items-center gap-1 rounded-xl border p-2 text-[11px] leading-tight transition",
            shape === s ? "border-primary bg-primary/10 text-primary-ink" : "border-border text-muted hover:border-primary/50 hover:text-ink")}
          onClick={() => update((st) => ({ section: { ...st.section, shape: s } }))}>
          <svg viewBox="0 0 24 24" className="h-7 w-7"><path d={SHAPE_ICONS[s] ?? ""} fill="currentColor" fillRule="evenodd" opacity={0.85} /></svg>
          <span className="text-center">{meta.labels[s] ?? s}</span>
        </button>
      ))}
    </div>
  );
  const fields = meta.fields[shape] ?? [];
  const mainFields = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="dimension-fields">
      {fields.map(([name, label]) =>
        name === "profile" ? (
          <Select key={name} label={label} value={String(state.section.profile ?? "")} testId="field-profile"
            options={profiles.map((p) => ({ value: p, label: p }))} onChange={(v) => setDim("profile", v)} />
        ) : (
          <NumberInput key={name} label={label} value={state.section[name] as number} conv={small} positive testId={`field-${name}`}
            error={errors[name]} onChange={(v) => setDim(name, v)} />
        ),
      )}
    </div>
  );
  const hint = (
    <p className="mt-4 text-xs text-muted">
      {shape === "thin_walled" ? "Draw the walls' mid-lines below, type each wall's thickness h and pick its material. Axes: x₂ right, x₃ down."
        : "Only the dimensions this shape uses are shown. Bending about the horizontal axis is the strong axis (Iyy)."}
    </p>
  );

  if (mode !== "segments") {
    return (
      <Card title={mode === "constant" ? "Section" : "Sections"}>
        {shapeGrid}
        <SectionPresetControls state={state} k={0} update={update} prefix="main" />
        {mode === "taper" && <p className="mb-2 mt-5 text-xs font-semibold text-muted">Start section (x = 0)</p>}
        <div className={mode === "taper" ? "" : "mt-5"}>{mainFields}</div>
        {mode === "taper" && (
          <div className="mt-4 rounded-lg bg-bg p-3">
            <p className="mb-2 text-xs font-semibold text-muted">End section (x = L), same shape</p>
            <DimFields fields={dimFieldsOf(meta, shape)} dims={d.taperEnd} fallback={main} profiles={profiles} conv={small} testId="design-end"
              onChange={(n, v) => setDesign((x) => ({ taperEnd: { ...x.taperEnd, [n]: v } }))} />
          </div>
        )}
        {hint}
      </Card>
    );
  }

  const openK = Math.min(openSeg, d.segments.length - 1);
  return (
    <Card title="Sections">
      <div className="space-y-2">
        {d.segments.map((g, k) => {
          const gShape = k === 0 ? shape : segmentShape(g, shape);
          const gFields = dimFieldsOf(meta, gShape);
          const gTaper = canTaper(gShape);
          const start = k === 0 ? main : g.start;
          const isOpen = k === openK;
          return (
            <div key={k} className="rounded-lg bg-bg p-3" data-testid={`segment-${k}`}>
              <button type="button" className={cn("flex w-full items-start gap-1.5 text-left text-xs font-semibold hover:text-ink", isOpen ? "text-ink" : "text-muted")}
                aria-expanded={isOpen} data-testid={`segment-${k}-header`} onClick={() => setOpenSeg(k)}>
                {isOpen ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span>{segmentSummary(state, k, meta, small, span)}</span>
              </button>
              {isOpen && (
              <div className="mt-2" data-testid={`segment-${k}-body`}>
              {k === 0 && <p className="mb-2 text-xs text-muted">Main section: the other tabs use this shape and these dimensions.</p>}
              <div className="grid grid-cols-2 gap-2">
                <NumberInput label="From x" value={g.x_start} conv={span} min={0} testId={`segment-${k}-x_start`} onChange={(v) => setSeg(k, { x_start: v ?? 0 })} />
                <NumberInput label="To x" value={g.x_end} conv={span} min={0} testId={`segment-${k}-x_end`} onChange={(v) => setSeg(k, { x_end: v ?? 0 })} />
              </div>
              <label className="mt-2 flex items-center gap-2 text-xs">
                Shape
                <select className="input w-auto py-1 text-xs" value={gShape} aria-label={`Segment ${k + 1} shape`} data-testid={`segment-${k}-shape`}
                  onChange={(e) => setShape(k, e.target.value)}>
                  {meta.shapes.map((sh) => <option key={sh} value={sh}>{meta.labels[sh] ?? sh}</option>)}
                </select>
              </label>
              {d.segments.length > 1 && (
                <label className="mt-2 flex items-center gap-2 text-xs">
                  Copy from
                  <select className="input w-auto py-1 text-xs" value="" aria-label={`Copy a section into segment ${k + 1}`} data-testid={`segment-${k}-copy`}
                    onChange={(e) => { const from = Number(e.target.value); if (e.target.value !== "") update((s) => copySection(s, from, k)); }}>
                    <option value="">Copy from…</option>
                    {d.segments.map((_, j) => (j === k ? null : <option key={j} value={j}>Segment {j + 1}</option>))}
                  </select>
                </label>
              )}
              <SectionPresetControls state={state} k={k} update={update} prefix={`segment-${k}`} />
              <label className="mt-2 flex items-center gap-2 text-xs">
                <input type="checkbox" className="accent-primary" checked={g.tapered && gTaper} disabled={!gTaper} data-testid={`segment-${k}-tapered`}
                  onChange={(e) => { const on = e.target.checked; setSeg(k, (old) => ({ tapered: on, ...(on && !Object.keys(old.end).length ? { end: { ...(k === 0 ? main : old.start) } } : {}) })); }} />
                Tapered (linear from start to end section)
              </label>
              <p className="mb-1 mt-2 text-xs text-muted">{g.tapered && gTaper ? "Start section" : "Section"}</p>
              {k > 0 && gShape === "thin_walled" ? <SegmentDrawing state={state} k={k} update={update} units={units} /> : (
                <DimFields fields={gFields} dims={start} fallback={main} profiles={profiles} conv={small} testId={`segment-${k}-start`}
                  onChange={(n, v) => (k === 0 ? setDim(n, v) : setSeg(k, (old) => ({ start: { ...old.start, [n]: v } })))} />
              )}
              {g.tapered && gTaper && (
                <>
                  <p className="mb-1 mt-2 text-xs text-muted">End section</p>
                  <DimFields fields={gFields} dims={g.end} fallback={{ ...main, ...start }} profiles={profiles} conv={small} testId={`segment-${k}-end`}
                    onChange={(n, v) => setSeg(k, (old) => ({ end: { ...old.end, [n]: v } }))} />
                </>
              )}
              </div>
              )}
            </div>
          );
        })}
        {segErr && <p className="text-xs text-fail" data-testid="design-segment-error">{segErr}</p>}
        <p className="text-xs text-muted">Segments run in order and must cover 0 … L without gaps. Segment 1 is the main section: its shape and dimensions give the section properties and the torsion tab.</p>
      </div>
    </Card>
  );
}

/** Card "Lightweighting holes": openings through the full width of the section, single or as a pattern. */
export function HolesCard({ state, update, units }: { state: StructuralState; update: Update; units: Units }) {
  const d = state.design;
  const small = unitConv("m", units);
  const span = unitConv("m", units);
  const L = state.beam.length;
  const setDesign = designSetter(update);
  const setHole = (k: number, p: Partial<WebHole>) => setDesign((x) => ({ holes: x.holes.map((h, j) => (j === k ? { ...h, ...p } : h)) }));
  const addHole = () => {
    const depth = sectionDepth(state.section);
    const hole: WebHole = {
      kind: "circle", x: Number((L / 2).toPrecision(6)), y: Number((depth / 2).toPrecision(4)), diameter: Number((depth * 0.4).toPrecision(3)),
      length: Number((depth * 0.6).toPrecision(3)), height: Number((depth * 0.4).toPrecision(3)), count: 1, spacing: 0,
    };
    setDesign((x) => ({ holes: [...x.holes, hole] }));
  };

  return (
    <Card title="Lightweighting holes" aside={
      <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="design-add-hole" onClick={addHole}>
        <Plus className="h-3.5 w-3.5" /> Add hole
      </button>
    }>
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
    </Card>
  );
}

const num = (r: Extract<RunResponse, { ok: true }>, name: string): number | null => {
  const v = r.result.fields.find((f) => f.name === name)?.value;
  return typeof v === "number" ? v : null;
};

/** structural.beam_design result: mass, deepest section, side view, A(x) and EI(x). */
export function BeamPreviewCard({ response, error, units }: { response: RunResponse | null; error: string | null; units: Units }) {
  const mass = unitConv("kg", units);
  const small = unitConv("m", units);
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
