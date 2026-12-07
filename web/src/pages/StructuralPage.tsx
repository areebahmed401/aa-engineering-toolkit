// Dedicated structural page: section designer + beam builder with a live free-body diagram + torsion (free / restrained warping)
// + pole plan (kinematic movability) of a drawn planar system + shear flow of thin-walled sections.
// All numbers come from the Python tools structural.section_properties, structural.beam_analysis, structural.torsion,
// structural.pole_plan and structural.shear_flow.
import { BookOpen, Calculator, Check, CircleAlert, CircleCheck, FileDown, Link2, Plus, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { ChartView } from "../components/ChartView";
import { FbdDiagram } from "../components/FbdDiagram";
import { NumberInput, type Conversion } from "../components/NumberInput";
import { PolePlanEditor } from "../components/PolePlanEditor";
import { ShearFlowEditor } from "../components/ShearFlowEditor";
import { PolePlanPanel } from "../components/PolePlanPanel";
import { SectionDrawing } from "../components/SectionDrawing";
import { StressSection } from "../components/StressSection";
import { BeamSlider, designOutline } from "../components/BeamSlider";
import { BeamCard, BeamPreviewCard, HolesCard, SectionAlongCard, SectionsCard, useToolRun } from "./BeamDesignControls";
import { BeamPresetsBar } from "./BeamPresets";
import { ShearFlowTab } from "./ShearFlowTab";
import { TorsionTab } from "./TorsionTab";
import { Card, ErrorBox, snapChoices, unitConv } from "./structuralShared";
import { cn, SECTION_META, Spinner } from "../components/ui";
import { useEngine } from "../lib/engine";
import { usePrefs } from "../lib/prefs";
import { download, markdownReport } from "../lib/report";
import { hasMembers, parsePoleResult, poleReportExtra } from "../lib/polplan";
import { defaultValues, fieldsFromSchema } from "../lib/schema";
import {
  BEAM_TOOL, beamInputs, customSectionError, defaultState, DESIGN_TOOL, designError, designInputs, determinacy, fromToolInputs, hasRemovedShape, isComposite, LOAD_UNITS,
  loadCustomMaterials, loadErrors, mergeState, parseStressParts, SECTION_TOOL, POLE_TOOL, polesInputs, sectionInputs,
  sectionLabel, sectionMaterials, shapeMeta, shearError, shearInputs, SHEAR_TOOL, stateDiff, stressAt, SUPPORTS, thinWalledGeometry, TORSION_TOOL, torsionError,
  torsionInputs, type BeamValues, type FbdFormat, type Load, type LoadKind, type Reactions, type StructuralState, type SupportKind,
} from "../lib/structural";
import type { ResultField, RunError, RunResponse } from "../lib/types";
import { decodeInputs, encodeInputs } from "../lib/urlState";
import { formatNumber, type Units } from "../lib/units";

type Tab = "section" | "beam" | "torsion" | "poles" | "shear";
const TABS: Tab[] = ["section", "beam", "torsion", "poles", "shear"];
const TOOL_OF: Record<Tab, string> = { section: SECTION_TOOL, beam: BEAM_TOOL, torsion: TORSION_TOOL, poles: POLE_TOOL, shear: SHEAR_TOOL };
const TAB_OF: Record<string, Tab> = { [SECTION_TOOL]: "section", [BEAM_TOOL]: "beam", [TORSION_TOOL]: "torsion", [POLE_TOOL]: "poles", [SHEAR_TOOL]: "shear" };
const TAB_LABEL: Record<Tab, string> = { section: "1 · Beam design", beam: "2 · Loading", torsion: "3 · Torsion", poles: "4 · Pole plan", shear: "5 · Shear flow" };
/** Page heading per tab where it differs from the tool's name. */
const TAB_TITLE: Partial<Record<Tab, string>> = { section: "Beam design", beam: "Loading" };

/** Tools that open this page instead of the generic form. */
export const STRUCTURAL_PAGE_TOOLS = new Set(Object.keys(TAB_OF));

const fmtWith = (c: Conversion) => (v: number) => `${formatNumber(c.fromSI(v))} ${c.unit}`;

/** Grid snap steps of the wall editor: 1, 2, 5, 10, 20 mm (0.05, 0.1, 0.25, 0.5, 1 in). */

/** Old `#/tool/structural.*` links open this page with their inputs carried over. */
export function StructuralRedirect({ toolId, encoded }: { toolId: string; encoded: string | null }) {
  const state = fromToolInputs(toolId, decodeInputs(encoded));
  const i = encodeInputs(state, {});
  return <Navigate to={`/structural?tab=${TAB_OF[toolId]}${i ? `&i=${i}` : ""}`} replace />;
}

export function StructuralRoute() {
  const { toolId = "" } = useParams();
  const [params] = useSearchParams();
  return <StructuralRedirect toolId={toolId} encoded={params.get("i")} />;
}

// ---------------- page ----------------

type Stored = { res: RunResponse; key: string };
/** Functional patches so several edits in one tick all apply. */
type Update = (patch: Partial<StructuralState> | ((s: StructuralState) => Partial<StructuralState>)) => void;

export function StructuralPage() {
  const [params, setParams] = useSearchParams();
  const { schema, choices, progress, run } = useEngine();
  const { units } = usePrefs();
  const tabParam = params.get("tab");
  const tab: Tab = tabParam === "beam" || tabParam === "torsion" || tabParam === "poles" || tabParam === "shear" ? tabParam : "section";
  const urlI = params.get("i");

  const sectionTool = schema?.tools.find((t) => t.id === SECTION_TOOL);
  const beamTool = schema?.tools.find((t) => t.id === BEAM_TOOL);
  const torsionTool = schema?.tools.find((t) => t.id === TORSION_TOOL);
  const poleTool = schema?.tools.find((t) => t.id === POLE_TOOL);
  const sectionFields = useMemo(() => (sectionTool ? fieldsFromSchema(sectionTool.inputs) : []), [sectionTool]);
  const beamFields = useMemo(() => (beamTool ? fieldsFromSchema(beamTool.inputs) : []), [beamTool]);
  const torsionFields = useMemo(() => (torsionTool ? fieldsFromSchema(torsionTool.inputs) : []), [torsionTool]);
  const poleFields = useMemo(() => (poleTool ? fieldsFromSchema(poleTool.inputs) : []), [poleTool]);
  const shearTool = schema?.tools.find((t) => t.id === SHEAR_TOOL);
  const shearFields = useMemo(() => (shearTool ? fieldsFromSchema(shearTool.inputs) : []), [shearTool]);
  const defaults = useMemo(
    () => (sectionTool && beamTool && torsionTool && shearTool
      ? defaultState(defaultValues(sectionFields), defaultValues(beamFields), defaultValues(torsionFields)) : null),
    [sectionTool, beamTool, torsionTool, shearTool, sectionFields, beamFields, torsionFields],
  );
  const meta = useMemo(() => shapeMeta(sectionTool), [sectionTool]);

  const [state, setState] = useState<StructuralState | null>(null);
  const [stored, setStored] = useState<Partial<Record<Tab, Stored>>>({});
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [removedShape, setRemovedShape] = useState(false); // an old link carried the removed drawn polygon
  const written = useRef<string | null | undefined>(undefined); // last `i` this page put in the URL
  const runId = useRef(0);

  // initial state, and again when a different shared link is opened while on the page
  useEffect(() => {
    if (!defaults || urlI === written.current) return;
    written.current = urlI;
    const decoded = decodeInputs(urlI);
    const next = mergeState(defaults, decoded);
    // a link without custom materials starts from the custom materials this browser used last
    const saved = loadCustomMaterials();
    setRemovedShape(hasRemovedShape(decoded));
    setState(saved && !("customMaterials" in decoded) && !("customMaterial" in decoded) ? { ...next, customMaterials: saved } : next);
  }, [defaults, urlI]);

  const encoded = state && defaults ? encodeInputs(stateDiff(state, defaults), {}) : "";

  // keep the URL in step with the inputs
  useEffect(() => {
    if (!state || encoded === (written.current ?? "")) return;
    const from = urlI;
    const id = setTimeout(() => {
      // skip if a link was opened meanwhile; keep the current tab (it may have changed)
      const now = new URLSearchParams(location.hash.split("?")[1] ?? "");
      if (now.get("i") !== from) return;
      written.current = encoded || null;
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (encoded) next.set("i", encoded);
        else next.delete("i");
        return next;
      }, { replace: true });
    }, 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encoded]);

  const inputsFor = useCallback((t: Tab, s: StructuralState) => (
    t === "section" ? sectionInputs(s) : t === "beam" ? beamInputs(s) : t === "torsion" ? torsionInputs(s)
      : t === "poles" ? polesInputs(s) : shearInputs(s)), []);

  const blocked = useMemo(() => {
    if (!state) return true;
    if (tab === "beam") {
      return determinacy(state.beam.left_support, state.beam.right_support).status === "mechanism"
        || Object.keys(loadErrors(state.beam)).length > 0 || designError(state) !== null;
    }
    if (tab === "torsion") return torsionError(state.torsion, state.shear, state.section.shape, state.section) !== null;
    if (tab === "poles") return !hasMembers(state.poles);
    if (tab === "shear") return (state.shear.source === "beam" ? designError(state) : shearError(state.shear)) !== null;
    return customSectionError(state.section) !== null;
  }, [state, tab]);

  const calculate = useCallback(async (t: Tab, s: StructuralState) => {
    const inputs = inputsFor(t, s);
    const id = ++runId.current;
    setBusy(true);
    const res = await run(TOOL_OF[t], inputs);
    if (id !== runId.current) return; // a newer edit superseded this run
    setBusy(false);
    setStored((prev) => ({ ...prev, [t]: { res, key: JSON.stringify(inputs) } }));
  }, [inputsFor, run]);

  // live results: recalculate shortly after each edit once Python is ready
  const ready = progress.stage === "ready";
  const key = state ? JSON.stringify(inputsFor(tab, state)) : "";
  useEffect(() => {
    if (!state || !ready || blocked || stored[tab]?.key === key) return;
    const id = setTimeout(() => void calculate(tab, state), 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tab, ready, blocked]);

  if (!schema || !sectionTool || !beamTool || !torsionTool || !poleTool || !shearTool || !state || !defaults) {
    return <div className="flex items-center gap-2 text-muted"><Spinner /> Loading tools…</div>;
  }

  const tool = tab === "section" ? sectionTool : tab === "beam" ? beamTool : tab === "torsion" ? torsionTool : tab === "poles" ? poleTool : shearTool;
  const current = stored[tab];
  const response = current?.res ?? null;
  const stale = current ? current.key !== key : false;
  const Icon = SECTION_META.structural.icon;

  const update: Update = (patch) => setState((s) => (s ? { ...s, ...(typeof patch === "function" ? patch(s) : patch) } : s));
  const setTab = (t: Tab) => setParams(encoded ? { tab: t, i: encoded } : { tab: t }, { replace: false });

  const link = () => `${location.origin}${location.pathname}#/structural?tab=${tab}${encoded ? `&i=${encoded}` : ""}`;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("Copy this link", link());
    }
  };
  const exportReport = () => {
    if (!response?.ok) return;
    const fields = tab === "section" ? sectionFields : tab === "beam" ? beamFields : tab === "torsion" ? torsionFields : tab === "poles" ? poleFields : shearFields;
    const values = inputsFor(tab, state);
    // torsion: list only the inputs that were sent (the drawn section, free-mode force and the legacy torque are not always used)
    const shown = tab === "torsion" ? fields.filter((f) => f.name in values && f.name !== "torque") : fields;
    const base = markdownReport({ tool, fields: shown, values, results: response.result.fields, system: units, version: schema.version, link: link() });
    const md = tab === "poles" ? `${base}${poleReportExtra(parsePoleResult(response.result.fields))}` : base;
    download(`${tool.id}.md`, md, "text/markdown");
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <Icon className={cn("h-4 w-4", SECTION_META.structural.text)} />
          <span>{schema.sections.structural} · Structural designer</span>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight">{TAB_TITLE[tab] ?? tool.name}</h1>
            <p className="max-w-3xl text-muted">{tool.description}</p>
          </div>
          <div className="flex rounded-xl border border-border bg-surface p-1 text-sm" role="tablist">
            {TABS.map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} data-testid={`tab-${t}`}
                className={cn("rounded-lg px-3 py-1.5 transition sm:px-4", tab === t ? "bg-primary text-on-primary shadow-sm" : "text-muted hover:text-ink")}
                onClick={() => setTab(t)}>
                {TAB_LABEL[t]}
              </button>
            ))}
          </div>
        </div>
      </header>

      {removedShape && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm" role="status" data-testid="removed-shape-notice">
          <span>The drawn polygon was removed; use Custom cross section.</span>
          <button type="button" className="rounded p-0.5 text-muted hover:text-ink" aria-label="Dismiss" data-testid="removed-shape-dismiss" onClick={() => setRemovedShape(false)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {tab === "section"
        ? <SectionTab state={state} defaults={defaults} update={update} meta={meta} profiles={choices?.profiles ?? []} metals={choices?.materials.metal ?? []} response={response} units={units} />
        : tab === "beam"
          ? <BeamTab state={state} update={update} response={response} units={units} onEditSection={() => setTab("section")} />
          : tab === "torsion"
            ? <TorsionTab state={state} update={update} response={response} units={units} onEditSection={() => setTab("section")} onEditShear={() => setTab("shear")} />
            : tab === "poles"
              ? <PolesTab state={state} update={update} response={blocked ? null : response} stale={stale} blocked={blocked} />
              : <ShearFlowTab state={state} update={update} response={response} units={units}
                beamResponse={stored.beam && stored.beam.key === JSON.stringify(beamInputs(state)) ? stored.beam.res : null} />}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={busy || blocked} data-testid="calculate" onClick={() => void calculate(tab, state)}>
          {busy ? <Spinner /> : <Calculator className="h-4 w-4" />}
          {busy ? (ready ? "Calculating…" : "Waiting for Python…") : "Calculate"}
        </button>
        <button type="button" className="btn-ghost" onClick={() => { setState(defaults); setStored({}); }}>
          <RotateCcw className="h-4 w-4" /> Reset
        </button>
        <button type="button" className="btn-ghost" onClick={copyLink}>
          {copied ? <Check className="h-4 w-4 text-ok" /> : <Link2 className="h-4 w-4" />} {copied ? "Copied" : "Copy link"}
        </button>
        <button type="button" className="btn-ghost" onClick={exportReport} disabled={!response?.ok || blocked}>
          <FileDown className="h-4 w-4" /> Report
        </button>
        <span className="text-xs text-muted">
          {blocked ? (tab === "poles" ? "Draw at least one bar to see results." : `Fix the ${tab} inputs above to see results.`)
            : !ready && progress.stage !== "error" ? `Python is loading (${progress.percent}%); results appear when it is ready.`
            : response?.ok ? `Updates live as you edit · ${response.elapsed_ms} ms${stale ? " · updating…" : ""}` : "Updates live as you edit"}
        </span>
      </div>

      <footer className="flex items-start gap-2 text-xs text-muted">
        <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span><span className="font-medium">Reference:</span> {tool.reference}</span>
      </footer>
    </div>
  );
}

// ---------------- shared bits ----------------

function fieldMap(fields: ResultField[]): Record<string, ResultField> {
  return Object.fromEntries(fields.map((f) => [f.name, f]));
}

// ---------------- section tab ----------------

function SectionTab({ state, defaults, update, meta, profiles, metals, response, units }: {
  state: StructuralState; defaults: StructuralState; update: Update; meta: ReturnType<typeof shapeMeta>;
  profiles: string[]; metals: string[]; response: RunResponse | null; units: Units;
}) {
  const shape = state.section.shape;
  const fields = meta.fields[shape] ?? [];
  const small = unitConv("m", units);
  const errors: Record<string, string> = {};
  if (response && !response.ok) for (const f of response.error.fields ?? []) errors[f.loc[f.loc.length - 1]] = f.msg;
  const customErr = customSectionError(state.section);
  const shown = customErr ? null : response; // walls that are not a valid section are not sent: the warning is in the editor
  const chart = shown?.ok ? shown.charts.find((c) => c.id === "section") : undefined;
  const composite = sectionMaterials(state).length > 1;
  const designErr = designError(state);
  // position of the property table and drawing (component state, starts at the left end x = 0)
  const [xPick, setXPick] = useState(0);
  const L = state.beam.length > 0 ? state.beam.length : 0;
  const xAt = Math.min(Math.max(xPick, 0), L);
  const designRes = useToolRun(DESIGN_TOOL, designErr ? null : designInputs(state, xAt));
  const design = !designErr && designRes?.ok ? designRes : null;
  const atX = design?.result.fields.find((f) => f.name === "at_x")?.value as Record<string, unknown> | undefined;
  const atChart = design?.charts.find((c) => c.id === "section_at_x");
  // the table shows the beam_design values at x (same field names as section_properties), labels from section_properties
  const tableFields = shown?.ok
    ? shown.result.fields.map((f) => (atX && f.name in atX ? { ...f, value: atX[f.name] } : f))
    : [];
  const wallMaterials = [
    { value: "", label: "(main)" }, ...metals.map((m) => ({ value: m, label: m })), ...state.customMaterials.map((m) => ({ value: m.name, label: m.name })),
  ];

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="space-y-6">
      <BeamPresetsBar state={state} defaults={defaults} update={update} />
      <BeamCard state={state} update={update} metals={metals} units={units} />
      <SectionAlongCard state={state} update={update} meta={meta} />
      <SectionsCard state={state} update={update} meta={meta} profiles={profiles} units={units} errors={errors} />

      {shape === "thin_walled" && (
        <Card title="Custom cross section" aside={
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="walls-copy-shear"
            onClick={() => update((st) => ({ section: { ...st.section, nodes: st.shear.nodes, walls: st.shear.walls } }))}>
            Copy from Shear-flow tab
          </button>
        }>
          <ShearFlowEditor
            value={thinWalledGeometry(state.section)} onChange={(g) => update((st) => ({ section: { ...st.section, nodes: g.nodes, walls: g.walls } }))}
            centroid={null} lengthConv={small} modulusConv={unitConv("Pa", units)}
            snapChoices={snapChoices(units)} error={customErr} hideG materialOptions={wallMaterials} />
        </Card>
      )}

      <HolesCard state={state} update={update} units={units} />
      </div>

      <div className="space-y-6">

      <Card title={shown?.ok ? `Section · ${String(fieldMap(shown.result.fields).designation?.value ?? "")}` : "Section"}>
        {customErr && <p className="text-sm text-muted" data-testid="poly-incomplete">{customErr} Finish drawing to see the section properties.</p>}
        {!shown && !customErr && <p className="text-sm text-muted">The section appears here once Python is ready.</p>}
        {shown && !shown.ok && <ErrorBox message={shown.error.message} />}
        {shown?.ok && (
          <div className="mb-4">
            <BeamSlider L={L} value={xAt} onChange={setXPick} {...designOutline(designRes)} units={units} testId="design-x" valueTestId="design-x-value"
              label="Section at position x along the beam" />
          </div>
        )}
        {shown?.ok && (
          <div className="grid grid-cols-1 items-start gap-5 2xl:grid-cols-2" data-testid="results">
            {(atChart ?? chart) && <SectionDrawing chart={(atChart ?? chart)!} length={fmtWith(small)}
              dims={state.design.varies ? undefined : fields.filter(([n]) => n !== "profile").map(([n, l]) => ({ label: l.split(" ").pop()!, value: fmtWith(small)(state.section[n] as number) }))} />}
            <PropertyTable fields={tableFields} units={units} composite={composite} />
          </div>
        )}
        {shown?.ok && composite && (
          <p className="mt-4 text-xs text-muted" data-testid="composite-note">
            Transformed section, perfect bond between materials. A, I and J are equivalent values in the main material ({state.material});
            EI, EA and GJ are the true stiffnesses of the whole section.
          </p>
        )}
      </Card>

      <BeamPreviewCard response={designRes} error={designErr} units={units} />
      </div>
    </div>
  );
}

const HIDDEN = new Set(["shape", "designation"]);

/** Result shown only for sections of several materials (otherwise it equals the area above). */
const COMPOSITE_ONLY = new Set(["A_geom"]);

function PropertyTable({ fields, units, composite }: { fields: ResultField[]; units: Units; composite: boolean }) {
  const small = unitConv("m", units);
  return (
    <table className="w-full text-sm" data-testid="property-table">
      <tbody>
        {/* null = NaN from Python (e.g. torsion constants of a drawn polygon): shown as n/a */}
        {fields.filter((f) => f.summary && (typeof f.value === "number" || f.value === null) && !HIDDEN.has(f.name) && (composite || !COMPOSITE_ONLY.has(f.name))).map((f) => {
          const conv = f.unit === "m" ? small : unitConv(f.unit, units);
          const na = typeof f.value !== "number";
          return (
            <tr key={f.name} className="border-b border-border last:border-0" data-testid={`result-${f.name}`}>
              <td className="py-1.5 pr-3 text-muted">{f.name === "A_geom" ? "Geometric area Σ Aᵢ" : f.label}</td>
              <td className="py-1.5 text-right font-mono font-semibold">{na ? "n/a" : formatNumber(conv.fromSI(f.value as number))}</td>
              <td className="py-1.5 pl-2 text-xs text-muted">{f.unit && !na ? conv.unit : ""}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------- beam tab ----------------

const SUPPORT_LABEL: Record<SupportKind, string> = { fixed: "Fixed", pinned: "Pinned", roller: "Roller", free: "Free" };
const LOAD_LABEL: Record<LoadKind, string> = { point: "Point load P", udl: "UDL w", moment: "Moment M" };
const LOAD_HINT: Record<LoadKind, string> = { point: "down +", udl: "down +", moment: "CCW +" };

function BeamTab({ state, update, response, units, onEditSection }: {
  state: StructuralState; update: Update; response: RunResponse | null; units: Units; onEditSection: () => void;
}) {
  const beam = state.beam;
  const setBeam = (p: Partial<BeamValues> | ((b: BeamValues) => Partial<BeamValues>)) =>
    update((s) => ({ beam: { ...s.beam, ...(typeof p === "function" ? p(s.beam) : p) } }));
  const setLoad = (i: number, p: Partial<Load>) => setBeam((b) => ({ loads: b.loads.map((l, j) => (j === i ? { ...l, ...p } : l)) }));
  const addLoad = (kind: LoadKind) => {
    const x = kind === "udl" ? 0 : kind === "moment" ? beam.length * 0.75 : beam.length / 2;
    setBeam((b) => ({ loads: [...b.loads, { kind, value: kind === "moment" ? 5e3 : 10e3, x, x_end: null }] }));
  };
  const det = determinacy(beam.left_support, beam.right_support, beam.theory);
  const lerr = loadErrors(beam);
  const span = unitConv("m", units);
  const fmt: FbdFormat = {
    force: fmtWith(unitConv("N", units)), udl: fmtWith(unitConv("N/m", units)),
    moment: fmtWith(unitConv("N·m", units)), length: (v) => `${formatNumber(span.fromSI(v), 3)} ${span.unit}`,
  };
  const r = response?.ok ? fieldMap(response.result.fields) : null;
  const reactions: Reactions | null = r && det.status !== "mechanism"
    ? { Ay: r.Ay?.value as number | null, MA: r.MA?.value as number | null, By: r.By?.value as number | null, MB: r.MB?.value as number | null }
    : null;
  const sectionName = sectionLabel(state.section);
  const geoErr = designError(state);
  const varying = state.design.varies || state.design.holes.length > 0;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card title="Loading" aside={
          <button type="button" className="text-xs text-primary-ink hover:underline" onClick={onEditSection}>
            Section: <span className="font-medium capitalize">{sectionName}</span>{varying ? " (varies along the beam)" : ""} · {sectionMaterials(state).join(" / ")} (edit)
          </button>}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="label">Span L</span>
              <button type="button" className="input text-left" data-testid="loading-length" onClick={onEditSection} title="Edit the span in tab 1 · Beam design">
                <span className="font-mono">{formatNumber(span.fromSI(beam.length), 4)} {span.unit}</span>
                <span className="ml-2 text-xs text-primary-ink">edit in Beam design</span>
              </button>
            </div>
            <div>
              <span className="label">Beam theory</span>
              <div className="flex rounded-lg border border-border p-0.5 text-xs" role="group" aria-label="Beam theory">
                {(["EB", "TB"] as const).map((t) => (
                  <button key={t} type="button" aria-pressed={beam.theory === t} data-testid={`theory-${t}`}
                    className={cn("flex-1 rounded-md px-2 py-1.5 transition", beam.theory === t ? "bg-primary text-on-primary" : "text-muted hover:text-ink")}
                    onClick={() => setBeam({ theory: t })}>
                    {t === "EB" ? "Euler-Bernoulli" : "Timoshenko"}
                  </button>
                ))}
              </div>
            </div>
            {(["left_support", "right_support"] as const).map((side) => (
              <div key={side}>
                <span className="label">{side === "left_support" ? "Left support (x = 0)" : "Right support (x = L)"}</span>
                <div className="grid grid-cols-4 gap-1 rounded-lg border border-border p-0.5 text-xs" role="radiogroup" aria-label={side}>
                  {SUPPORTS.map((s) => (
                    <button key={s} type="button" role="radio" aria-checked={beam[side] === s} data-testid={`${side}-${s}`}
                      className={cn("rounded-md px-1 py-1.5 transition", beam[side] === s ? "bg-primary text-on-primary" : "text-muted hover:text-ink")}
                      onClick={() => setBeam({ [side]: s })}>
                      {SUPPORT_LABEL[s]}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-muted">Loads</span>
              <div className="flex gap-1">
                {(["point", "udl", "moment"] as const).map((k) => (
                  <button key={k} type="button" className="btn-ghost px-2 py-1 text-xs" data-testid={`add-${k}`} onClick={() => addLoad(k)}>
                    <Plus className="h-3.5 w-3.5" /> {k === "udl" ? "UDL" : k === "point" ? "Point" : "Moment"}
                  </button>
                ))}
              </div>
            </div>
            {beam.loads.length === 0 && <p className="rounded-lg bg-bg p-3 text-xs text-muted">No loads: add a point load, UDL or moment.</p>}
            <div className="space-y-2">
              {beam.loads.map((l, i) => (
                <div key={i} className="rounded-lg bg-bg p-3" data-testid={`load-${i}`}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <select className="input w-auto py-1 text-xs" value={l.kind} aria-label={`Load ${i + 1} type`} data-testid={`load-${i}-kind`}
                      onChange={(e) => setLoad(i, { kind: e.target.value as LoadKind })}>
                      {(["point", "udl", "moment"] as const).map((k) => <option key={k} value={k}>{LOAD_LABEL[k]}</option>)}
                    </select>
                    <button type="button" className="rounded p-1 text-muted hover:text-fail" aria-label={`Remove load ${i + 1}`} onClick={() => setBeam((b) => ({ loads: b.loads.filter((_, j) => j !== i) }))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className={cn("grid gap-2", l.kind === "udl" ? "grid-cols-3" : "grid-cols-2")}>
                    <NumberInput label={`Value (${LOAD_HINT[l.kind]})`} value={l.value} conv={unitConv(LOAD_UNITS[l.kind], units)} testId={`load-${i}-value`} onChange={(v) => setLoad(i, { value: v ?? 0 })} />
                    <NumberInput label={l.kind === "udl" ? "From x" : "At x"} value={l.x} conv={span} min={0} testId={`load-${i}-x`} onChange={(v) => setLoad(i, { x: v ?? 0 })} />
                    {l.kind === "udl" && (
                      <NumberInput label="To x" value={l.x_end} conv={span} nullable placeholder="end (L)" testId={`load-${i}-x_end`} onChange={(v) => setLoad(i, { x_end: v })} />
                    )}
                  </div>
                  {lerr[i] && <p className="mt-1 text-xs text-fail">{lerr[i]}</p>}
                </div>
              ))}
            </div>
          </div>
        </Card>

        <Card title="Free-body diagram">
          <DeterminacyBanner det={det} />
          <div className="mt-3 overflow-x-auto rounded-xl border border-border bg-bg/60 p-2">
            <FbdDiagram beam={beam} fmt={fmt} reactions={reactions} />
          </div>
          <p className="mt-2 text-xs text-muted">
            <span className="text-primary-ink">■</span> applied loads · <span className="text-structural">■</span> UDL ·{" "}
            <span className="text-thermo">■</span> moments · <span className="text-ok">■</span> reactions (after calculation)
          </p>
        </Card>
      </div>

      {geoErr && <p className="text-sm text-fail" data-testid="beam-section-error">{geoErr} Edit the beam in tab 1.</p>}
      {Object.keys(lerr).length > 0 && !geoErr && (
        <p className="text-sm text-fail" data-testid="beam-load-error">Results are hidden until the loads above are valid.</p>
      )}
      {/* inputs with an error are not recalculated: hide the last results rather than show another beam's numbers */}
      <BeamResults response={det.status === "mechanism" || geoErr || Object.keys(lerr).length > 0 ? null : response} state={state} units={units} />
    </div>
  );
}

function DeterminacyBanner({ det }: { det: ReturnType<typeof determinacy> }) {
  const style = det.status === "mechanism" ? "border-fail/40 bg-fail/10 text-fail"
    : det.status === "indeterminate" ? "border-warn/40 bg-warn/10 text-ink" : "border-ok/40 bg-ok/10 text-ink";
  const IconC = det.status === "mechanism" ? TriangleAlert : det.status === "indeterminate" ? CircleAlert : CircleCheck;
  return (
    <div className={cn("flex gap-3 rounded-xl border p-3", style)} data-testid="determinacy" data-status={det.status} data-degree={det.degree}>
      <IconC className={cn("mt-0.5 h-5 w-5 shrink-0", det.status === "mechanism" ? "text-fail" : det.status === "indeterminate" ? "text-warn" : "text-ok")} />
      <div className="text-sm">
        <div className="font-semibold">{det.title}</div>
        <div className="text-muted">{det.detail}</div>
        {det.status !== "mechanism" && <div className="mt-1 text-xs">Method: <span className="font-medium">{det.method}</span></div>}
      </div>
    </div>
  );
}

function Stat({ label, value, sub, testId }: { label: string; value: string; sub?: string; testId?: string }) {
  return (
    <div className="rounded-xl border border-border px-3 py-2" data-testid={testId}>
      <div className="truncate text-xs text-muted" title={label}>{label}</div>
      <div className="font-mono text-base font-semibold">{value}</div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** Utilisation bar colour: green below 80 %, amber below 100 %, red above. */
const utilBarColor = (u: number | null) => (u === null ? "bg-muted" : u < 0.8 ? "bg-ok" : u < 1 ? "bg-warn" : "bg-fail");

function BeamResults({ response, state, units }: { response: RunResponse | null; state: StructuralState; units: Units }) {
  if (!response) return null;
  if (!response.ok) return <ErrorBox message={response.error.message} />;
  const r = fieldMap(response.result.fields);
  const num = (n: string) => (typeof r[n]?.value === "number" ? (r[n].value as number) : null);
  const show = (n: string, c: Conversion) => {
    const v = num(n);
    return v === null ? "—" : `${formatNumber(c.fromSI(v))} ${c.unit}`;
  };
  const span = unitConv("m", units);
  const at = (n: string) => (num(n) === null ? undefined : `at x = ${formatNumber(span.fromSI(num(n)!), 3)} ${span.unit}`);
  const force = unitConv("N", units);
  const moment = unitConv("N·m", units);
  const util = num("utilisation");
  const utilColor = utilBarColor(util);
  const parts = parseStressParts(r.stress_parts?.value);
  const composite = isComposite(parts);
  const stress = unitConv("Pa", units);
  const partOf = (nameField: string) => parts.find((p) => p.name === r[nameField]?.value);
  const tcSub = (xField: string, partField: string) => [at(xField), composite ? String(r[partField]?.value ?? "") : ""].filter(Boolean).join(" · ");
  const reactions = [
    { n: "Ay", label: "R_A (left vertical)", c: force }, { n: "MA", label: "M_A (left moment)", c: moment },
    { n: "By", label: "R_B (right vertical)", c: force }, { n: "MB", label: "M_B (right moment)", c: moment },
  ].filter((x) => num(x.n) !== null);

  return (
    <div className="space-y-6" data-testid="results">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card title="Reactions (up +, CCW +)">
          <div className="grid grid-cols-2 gap-2">
            {reactions.map((x) => (
              <Stat key={x.n} label={x.label} value={show(x.n, x.c)} testId={`result-${x.n}`} />
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">{String(r.method?.value ?? "")}</p>
        </Card>
        <Card title="Peak values">
          <div className="grid grid-cols-2 gap-2">
            <Stat label="Max |deflection|" value={show("max_deflection", unitConv("m", units))} sub={at("x_max_deflection")} testId="result-max_deflection" />
            <Stat label="Max |moment|" value={show("max_moment", moment)} sub={at("x_max_moment")} testId="result-max_moment" />
            <Stat label="Max |shear|" value={show("max_shear", force)} sub={at("x_max_shear")} testId="result-max_shear" />
            <Stat label="Section" value={String(r.section?.value ?? "—")} />
          </div>
        </Card>
        <Card title="Bending stress">
          <div className="grid grid-cols-2 gap-2">
            <Stat label="Max bending stress" value={show("max_bending_stress", unitConv("Pa", units))} sub={at("x_max_moment")} testId="result-max_bending_stress" />
            <Stat label={composite ? "Yield strength fy (main material)" : "Yield strength fy"} value={show("yield_strength", unitConv("Pa", units))} />
          </div>
          <div className="mt-3" data-testid="result-utilisation">
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-muted">Utilisation {composite ? "(max of tension, compression)" : "σ / fy"}</span>
              <span className={cn("font-mono font-semibold", util !== null && util >= 1 && "text-fail")}>{util === null ? "—" : `${formatNumber(util * 100, 3)} %`}</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-bg">
              <div className={cn("h-full rounded-full transition-all", utilColor)} style={{ width: `${Math.min(100, (util ?? 0) * 100)}%` }} />
            </div>
            {util !== null && util >= 1 && <p className="mt-1 text-xs text-fail">Bending stress exceeds yield: choose a larger section.</p>}
          </div>
        </Card>
      </div>

      <Card title="Tension / compression">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2" data-testid="tension-compression">
          {([
            { id: "tension", title: "Tension", maxField: "max_tension", xField: "x_max_tension", partField: "tension_part", utilField: "utilisation_tension", utilPart: "utilisation_tension_part", strength: "f_t" },
            { id: "compression", title: "Compression", maxField: "max_compression", xField: "x_max_compression", partField: "compression_part", utilField: "utilisation_compression", utilPart: "utilisation_compression_part", strength: "f_c" },
          ] as const).map((c) => {
            const u = num(c.utilField);
            const gov = partOf(c.utilPart);
            const f = gov ? gov[c.strength] : NaN;
            return (
              <div key={c.id} className="space-y-3" data-testid={`tc-${c.id}`}>
                <Stat label={`Max ${c.title.toLowerCase()}`} value={show(c.maxField, stress)} sub={tcSub(c.xField, c.partField)} testId={`result-${c.maxField}`} />
                <div data-testid={`result-${c.utilField}`}>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-muted">{c.id === "tension" ? "Tension utilisation σt / f_t" : "Compression utilisation |σc| / f_c"}</span>
                    <span className={cn("font-mono font-semibold", u !== null && u >= 1 && "text-fail")}>{u === null ? "—" : `${formatNumber(u * 100, 3)} %`}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-bg">
                    <div className={cn("h-full rounded-full transition-all", utilBarColor(u))} style={{ width: `${Math.min(100, (u ?? 0) * 100)}%` }} />
                  </div>
                  {gov && (
                    <p className="mt-1 text-xs text-muted" data-testid={`util-${c.id}-part`}>
                      {composite ? `Governed by ${gov.name}, ` : ""}{gov.material} {c.strength === "f_t" ? "f_t" : "f_c"} = {Number.isFinite(f) ? `${formatNumber(stress.fromSI(f))} ${stress.unit}` : "—"}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {composite && (
          <p className="mt-4 text-xs text-muted" data-testid="composite-note-beam">
            Transformed section, perfect bond between materials: σᵢ = nᵢ M (yₙ − y) / I_eq with nᵢ = Eᵢ / E of the main material ({String(r.section?.value ?? "")} section).
          </p>
        )}
      </Card>

      <StressCard key={String(num("x_max_moment"))} response={response} state={state} units={units} />

      <AlongBeamCard response={response} units={units} />

      {response.charts.some((c) => !SECTION_CHARTS.has(c.id) && !ALONG_IDS.has(c.id)) && (
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {response.charts.filter((c) => !SECTION_CHARTS.has(c.id) && !ALONG_IDS.has(c.id)).map((c) => (
            <div key={c.id} className="card p-3"><ChartView chart={c} /></div>
          ))}
        </section>
      )}
    </div>
  );
}

/** Drawn by the SVG components instead of the generic chart grid. */
const SECTION_CHARTS = new Set(["section", "bending_stress"]);

/** Capacity-vs-demand charts along the beam (Python capacity_charts), each with a one-line note. */
const ALONG_CHARTS = [
  { id: "stress_along", note: "Largest tensile and compressive bending stress over the net section at each x, against the limits f_t / f_c of the part that governs there." },
  { id: "moment_capacity", note: "Elastic moment capacity (first fibre at its limit) for sagging (+) and hogging (−). Where M(x) stays well inside the band, material is doing little." },
  { id: "shear_capacity", note: "Elastic shear capacity: τ = V·S/(I·b) at the critical height (the remaining web at an opening) reaches f_y/√3." },
  { id: "utilisation", note: "u = max(bending, shear); shaded stretches (u < 0.5) use less than half their capacity: candidates for a smaller section, a taper or web openings. Bending and shear checked separately, no combined interaction. At openings: net shear area; Vierendeel bending of the tees is not checked." },
] as const;
const ALONG_IDS: Set<string> = new Set(ALONG_CHARTS.map((c) => c.id));

function AlongBeamCard({ response, units }: { response: Extract<RunResponse, { ok: true }>; units: Units }) {
  const charts = ALONG_CHARTS.map((a) => ({ ...a, chart: response.charts.find((c) => c.id === a.id) })).filter((a) => a.chart);
  if (!charts.length) return null;
  const r = fieldMap(response.result.fields);
  const num = (n: string) => (typeof r[n]?.value === "number" ? (r[n].value as number) : null);
  const lf = num("load_factor");
  const uMean = num("u_mean");
  const under = num("mass_underused");
  const total = num("mass_total");
  const kg = unitConv("kg", units);
  const governing = String(r.governing?.value ?? "");
  const anyLoad = arr(r.u_x?.value).some((u) => u > 0);
  return (
    <Card title="Along the beam">
      <div className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="along-stats">
        <Stat label="Load factor to first yield" value={lf !== null ? `${formatNumber(lf, 3)} ×` : anyLoad ? "—" : "∞ (unloaded)"} sub="1 / max u" testId="result-load_factor" />
        <Stat label="Mean utilisation" value={uMean === null ? "—" : `${formatNumber(uMean * 100, 3)} %`} sub="mass-weighted" testId="result-u_mean" />
        <Stat label="Under-used mass (u < 0.5)" value={under === null ? "—" : `${formatNumber(kg.fromSI(under), 3)} ${kg.unit}`}
          sub={under !== null && total ? `${formatNumber((under / total) * 100, 3)} % of the beam` : undefined} testId="result-mass_underused" />
        <Stat label="Governing check" value={governing || "—"} sub="at max u" testId="result-governing" />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {charts.map((a) => (
          <div key={a.id} data-testid={`along-${a.id}`}>
            <div className="card p-3"><ChartView chart={a.chart!} /></div>
            <p className="mt-1 text-xs text-muted">{a.note}</p>
          </div>
        ))}
      </div>
    </Card>
  );
}

const arr = (v: unknown): number[] => (Array.isArray(v) ? (v as number[]) : []);

/**
 * Section and bending stress at a position x picked on the beam slider. The section drawn, its fibre distances, parts and
 * neutral axis come from structural.beam_design at x (net section there; re-run 250 ms after x settles, the last result
 * stays meanwhile); before that first result, beam_analysis' section at max |M|. σ top / bottom are beam_analysis'
 * sigma_top / sigma_bottom at x: those are already computed on the net section at each x, so they match the drawing.
 */
function StressCard({ response, state, units }: { response: Extract<RunResponse, { ok: true }>; state: StructuralState; units: Units }) {
  const r = fieldMap(response.result.fields);
  const xs = arr(r.x_internal?.value);
  const sTop = arr(r.sigma_top?.value);
  const sBot = arr(r.sigma_bottom?.value);
  const moments = arr(r.moment?.value);
  const xMax = typeof r.x_max_moment?.value === "number" ? r.x_max_moment.value : 0;
  const [pick, setPick] = useState<number | null>(null);
  const x0 = xs.length ? xs[0] : 0;
  const x1 = xs.length ? xs[xs.length - 1] : 0;
  const x = Math.min(x1, Math.max(x0, pick ?? xMax));
  const geoErr = designError(state);
  const designRes = useToolRun(DESIGN_TOOL, geoErr || xs.length < 2 ? null : designInputs(state, x), 250);
  const d = designRes?.ok ? fieldMap(designRes.result.fields) : null;
  const atChart = designRes?.ok ? designRes.charts.find((c) => c.id === "section_at_x") : undefined;
  const fromDesign = !!atChart && typeof d?.c_top?.value === "number" && typeof d?.c_bottom?.value === "number";
  const src = fromDesign ? d! : r;
  const cTop = src.c_top?.value as number;
  const cBottom = src.c_bottom?.value as number;
  const parts = parseStressParts(src.stress_parts?.value);
  const yNeutral = typeof src.y_neutral?.value === "number" ? src.y_neutral.value : NaN;
  const chart = fromDesign ? atChart : response.charts.find((c) => c.id === "section");
  const span = unitConv("m", units);
  const stress = unitConv("Pa", units);
  if (!chart || xs.length < 2 || sTop.length !== xs.length || sBot.length !== xs.length) return null;

  const s = stressAt(x, xs, sTop, sBot);
  const m = stressAt(x, xs, moments, moments).top;
  const moment = unitConv("N·m", units);
  const small = unitConv("m", units);
  const fmtStress = (pa: number) => `${formatNumber(stress.fromSI(pa))} ${stress.unit}`;

  return (
    <Card title="Bending stress across the section">
      <div className="mb-4 space-y-2">
        <BeamSlider L={x1} value={x} onChange={setPick} {...designOutline(designRes)} units={units} testId="stress-x" valueTestId="stress-x-value"
          supports={{ left: state.beam.left_support, right: state.beam.right_support }} loads={state.beam.loads} label="Position along the beam" />
        <div className="text-sm" data-testid="stress-x-readout">
          <span className="font-mono font-semibold">x = {formatNumber(span.fromSI(x), 3)} {span.unit}</span>
          <span className="ml-3 text-muted">M = <span className="font-mono text-ink">{formatNumber(moment.fromSI(m))} {moment.unit}</span></span>
          <span className="ml-3 text-muted">depth h = <span className="font-mono text-ink" data-testid="stress-section-depth">{formatNumber(small.fromSI(cTop + cBottom), 4)} {small.unit}</span></span>
          <button type="button" className="ml-3 text-xs text-primary-ink hover:underline" onClick={() => setPick(null)}>max moment</button>
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <p className="mb-1 text-center text-xs font-semibold text-muted">Cross-section</p>
          <SectionDrawing chart={chart} length={fmtWith(small)} />
        </div>
        <div>
          <p className="mb-1 text-center text-xs font-semibold text-muted">Bending stress σ at x</p>
          <StressSection chart={chart} cTop={cTop} cBottom={cBottom} sigmaTop={s.top} sigmaBottom={s.bottom} stress={fmtStress} parts={parts} yNeutral={yNeutral} />
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">
        Strong-axis bending only; Z and L sections also bend about a tilted axis. {isComposite(parts) && "Each part carries its own stress (transformed section). "}Top fibre{" "}
        <span className="font-mono text-ink" data-testid="stress-top-value">{fmtStress(s.top)}</span> ({s.top >= 0 ? "tension" : "compression"}), bottom fibre{" "}
        <span className="font-mono text-ink" data-testid="stress-bottom-value">{fmtStress(s.bottom)}</span> ({s.bottom >= 0 ? "tension" : "compression"}).
      </p>
    </Card>
  );
}

// ---------------- pole plan tab ----------------

/** Model validation problems come back as field errors ("Value error, Sleeve node ..."): show their text. */
function poleError(e: RunError): string {
  const msgs = (e.fields ?? []).map((f) => f.msg.replace(/^Value error, /, ""));
  return msgs.length ? msgs.join(" · ") : e.message;
}

function PolesTab({ state, update, response, stale, blocked }: {
  state: StructuralState; update: Update; response: RunResponse | null; stale: boolean; blocked: boolean;
}) {
  const result = useMemo(() => (response?.ok ? parsePoleResult(response.result.fields) : null), [response]);
  const onModel = useCallback((poles: StructuralState["poles"]) => update({ poles }), [update]);
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
      <Card title="Draw the system">
        <PolePlanEditor model={state.poles} onModel={onModel} result={result} stale={stale} />
        <p className="mt-3 text-xs text-muted">
          Nodes and bars snap to the grid; click a bar with the Hinge, Sleeve or a support tool to insert a node there.
          Sleeve and shear-release nodes need two collinear bars. A roller or sliding clamp is free to move along its angle (0° = horizontal).
        </p>
      </Card>
      <Card title="Pole plan">
        {blocked && <p className="text-sm text-muted" data-testid="pole-empty">Draw at least one bar, or load an example, to see the counting criterion and the pole plan.</p>}
        {!blocked && !response && <p className="text-sm text-muted">The result appears here once Python is ready.</p>}
        {!blocked && response && !response.ok && <ErrorBox message={poleError(response.error)} />}
        {result && <PolePlanPanel result={result} stale={stale} />}
      </Card>
    </div>
  );
}
