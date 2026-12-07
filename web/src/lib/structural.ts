// Pure logic for the structural page: state shape, determinacy, shape fields and the FBD layout.
// The calculations themselves stay in Python (structural.section_properties / structural.beam_analysis).
import { DEFAULT_POLE_MODEL, normalizeModel, POLE_TOOL, toolInputs, type PoleModel } from "./polplan";
import type { JsonSchema, ToolSchema } from "./types";

export const SECTION_TOOL = "structural.section_properties";
export const BEAM_TOOL = "structural.beam_analysis";
export const TORSION_TOOL = "structural.torsion";
export { POLE_TOOL };
export const SHEAR_TOOL = "structural.shear_flow";

export type SupportKind = "fixed" | "pinned" | "roller" | "free";
export type LoadKind = "point" | "udl" | "moment";
export type Load = { kind: LoadKind; value: number; x: number; x_end: number | null };

export type SectionValues = Record<string, unknown> & { shape: string };
export type BeamValues = {
  length: number;
  left_support: SupportKind;
  right_support: SupportKind;
  loads: Load[];
  theory: "EB" | "TB";
  n_elem: number;
};
/** Torsion end condition: fixed holds twist and warping, fork holds twist only, free holds nothing. */
export type TorsionSupport = "fixed" | "fork" | "free";
export type TorsionMode = "free" | "restrained";
export type TorsionSource = "library" | "drawn";
/** Point torque T [N·m] about +x1 at x [m]. */
export type TorqueLoad = { x: number; T: number };
export type TorsionValues = {
  length: number; position: number; mode: TorsionMode; section_source: TorsionSource; eta3: number;
  left_support: TorsionSupport; right_support: TorsionSupport; loads: TorqueLoad[]; m_t: number;
  Q2: number; Q3: number; e2: number; e3: number;
};
/** Thin-walled shear-flow tab: nodes (m, x3 pointing down) and walls i→j, plus the loads (SI). */
export type ShearNode = { x2: number; x3: number };
/** `material` (library or custom material name, "" or absent = the main material) is used by the Custom cross section only. */
export type ShearWall = { i: number; j: number; h: number; G: number; material?: string };
export type ShearGeometry = { nodes: ShearNode[]; walls: ShearWall[] };
/**
 * `source` "beam" analyses the beam-design section at `x` (m) instead of the drawn walls; `use_beam_shear` then fills Q3
 * from the Loading tab's shear force V(x). Neither of the last three is sent for a drawn section.
 */
export type ShearValues = ShearGeometry & {
  Q2: number; Q3: number; Mt: number; load_at_shear_centre: boolean; a2: number; a3: number;
  source: ShearSource; x: number; use_beam_shear: boolean;
};
export type ShearSource = "drawn" | "beam";
/** Beam-design tab: lightweighting opening through the full width; x, spacing along the span, y above the section bottom (m). */
export type HoleKind = "circle" | "rect";
export type WebHole = { kind: HoleKind; x: number; y: number; diameter: number; length: number; height: number; count: number; spacing: number };
/** Dimensions of one span section, laid over the main section (its shape, material and drawn walls always come from there). */
export type SectionDims = Record<string, unknown>;
/**
 * `shape` absent = the main section's shape. `nodes` / `walls`: the segment's own drawing when its shape is "thin_walled"
 * (segments 2 … N; segment 1 is the main section); absent = the main section's drawing, else the default channel.
 */
export type SpanSegment = {
  x_start: number; x_end: number; tapered: boolean; shape?: string; start: SectionDims; end: SectionDims; nodes?: ShearNode[]; walls?: ShearWall[];
};
export type DesignMode = "taper" | "segments";
/** Section along the span: off (`varies` false) = the main section everywhere; holes apply either way. */
export type DesignValues = { varies: boolean; mode: DesignMode; taperEnd: SectionDims; segments: SpanSegment[]; holes: WebHole[] };
/** User-defined material (SI) with a unique name; f_t / f_c null = the yield strength. */
export type CustomMaterial = {
  name: string; E: number; nu: number; rho: number; yield_strength: number; f_t: number | null; f_c: number | null;
};
export const CUSTOM_MATERIAL = "Custom";
export const DEFAULT_CUSTOM_MATERIAL: CustomMaterial = {
  name: CUSTOM_MATERIAL, E: 210e9, nu: 0.3, rho: 7850, yield_strength: 235e6, f_t: null, f_c: null,
};
/** Value of the "New custom material…" option of the material select. */
export const NEW_MATERIAL = "__new_material__";
/** Everything the page edits: the section and materials (with the custom ones) are shared by the first three tabs. */
export type StructuralState = {
  section: SectionValues; material: string; customMaterials: CustomMaterial[]; beam: BeamValues; torsion: TorsionValues; poles: PoleModel; shear: ShearValues;
  design: DesignValues;
};

const positiveOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

function normalizeCustomMaterial(v: unknown, fallback: CustomMaterial): CustomMaterial {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const n = (k: "E" | "nu" | "rho" | "yield_strength") => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : fallback[k]);
  return {
    name: typeof o.name === "string" && o.name.trim() ? o.name.trim() : fallback.name,
    E: n("E"), nu: n("nu"), rho: n("rho"), yield_strength: n("yield_strength"),
    f_t: "f_t" in o ? positiveOrNull(o.f_t) : fallback.f_t, f_c: "f_c" in o ? positiveOrNull(o.f_c) : fallback.f_c,
  };
}

/** First of "Custom", "Custom 2", "Custom 3", … (for `base` "Custom") that is not in `taken`. */
export function freeMaterialName(taken: string[], base = CUSTOM_MATERIAL): string {
  if (!taken.includes(base)) return base;
  for (let k = 2; ; k++) if (!taken.includes(`${base} ${k}`)) return `${base} ${k}`;
}

/** A list of custom materials from decoded state: malformed values fall back to the defaults, duplicate names are renamed; null if empty or not a list. */
export function normalizeCustomMaterials(v: unknown): CustomMaterial[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out: CustomMaterial[] = [];
  for (const item of v) {
    const m = normalizeCustomMaterial(item, DEFAULT_CUSTOM_MATERIAL);
    out.push({ ...m, name: freeMaterialName(out.map((o) => o.name), m.name) });
  }
  return out;
}

/** The list with a new default custom material appended, and its name. */
export function addCustomMaterial(list: CustomMaterial[]): { list: CustomMaterial[]; name: string } {
  const name = freeMaterialName(list.map((m) => m.name));
  return { list: [...list, { ...DEFAULT_CUSTOM_MATERIAL, name }], name };
}

/** Message when `name` cannot be the name of the custom material called `current` (empty, or already another material's); null otherwise. */
export function customNameError(name: string, list: CustomMaterial[], current: string, library: string[] = []): string | null {
  const n = name.trim();
  if (!n) return "Name is required";
  if (n !== current && (list.some((m) => m.name === n) || library.includes(n))) return `"${n}" is already a material name`;
  return null;
}

/** Section object with the material name of each wall passed through `f` (only walls that change are copied). */
function mapWallMaterials(section: SectionValues, f: (m: string) => string): SectionValues {
  if (!Array.isArray(section.walls)) return section;
  return { ...section, walls: (section.walls as ShearWall[]).map((w) => (f(w.material ?? "") === (w.material ?? "") ? w : { ...w, material: f(w.material ?? "") })) };
}

/** The same for the walls drawn in the segments of the beam design (the design object itself when nothing changes). */
function mapSegmentMaterials(design: DesignValues, f: (m: string) => string): DesignValues {
  let changed = false;
  const segments = design.segments.map((g) => {
    if (!g.walls) return g;
    const walls = g.walls.map((w) => (f(w.material ?? "") === (w.material ?? "") ? w : { ...w, material: f(w.material ?? "") }));
    if (walls.every((w, i) => w === g.walls![i])) return g;
    changed = true;
    return { ...g, walls };
  });
  return changed ? { ...design, segments } : design;
}

/** Renaming a custom material carries the main material and the walls that use it along. */
export function renameCustomMaterial(s: StructuralState, from: string, to: string): Partial<StructuralState> {
  if (from === to) return {};
  const rename = (m: string) => (m === from ? to : m);
  const design = mapSegmentMaterials(s.design, rename);
  return {
    customMaterials: s.customMaterials.map((m) => (m.name === from ? { ...m, name: to } : m)),
    material: s.material === from ? to : s.material,
    section: mapWallMaterials(s.section, rename),
    ...(design !== s.design ? { design } : {}),
  };
}

/** Deleting a custom material (never the last one): walls that used it fall back to the main material, the main material to `fallback`. */
export function deleteCustomMaterial(s: StructuralState, name: string, fallback: string): Partial<StructuralState> {
  if (s.customMaterials.length <= 1) return {};
  const drop = (m: string) => (m === name ? "" : m);
  const design = mapSegmentMaterials(s.design, drop);
  return {
    customMaterials: s.customMaterials.filter((m) => m.name !== name),
    material: s.material === name ? fallback : s.material,
    section: mapWallMaterials(s.section, drop),
    ...(design !== s.design ? { design } : {}),
  };
}

/** Nodes and walls of a "thin_walled" section object (the Python channel where they are missing). */
export function thinWalledGeometry(section: SectionValues): ShearGeometry {
  const fallback = shearPreset("channel");
  return {
    nodes: Array.isArray(section.nodes) ? (section.nodes as ShearNode[]) : fallback.nodes,
    walls: Array.isArray(section.walls) ? (section.walls as ShearWall[]) : fallback.walls,
  };
}

/** Names of the materials the section is made of, in order of first use: one unless the Custom cross section gives walls their own. */
export function sectionMaterials(s: StructuralState): string[] {
  if (s.section.shape !== "thin_walled") return [s.material];
  const names = [...new Set(thinWalledGeometry(s.section).walls.map((w) => w.material || s.material))];
  return names.length ? names : [s.material];
}

/** Custom materials that the section refers to (main material and walls): their values travel in a shared link. */
export function usedCustomNames(s: StructuralState): string[] {
  const custom = new Set(s.customMaterials.map((m) => m.name));
  return [...new Set([...sectionMaterials(s), ...segmentMaterials(s)])].filter((n) => custom.has(n));
}

/** Materials of the walls drawn in the custom segments 2 … N. */
function segmentMaterials(s: StructuralState): string[] {
  return s.design.segments.flatMap((g, k) =>
    k > 0 && segmentShape(g, s.section.shape) === "thin_walled" ? segmentGeometry(s, k).walls.map((w) => w.material || s.material) : []);
}

/** Short name of the section for headings: the profile, or the shape in words. */
export function sectionLabel(section: SectionValues): string {
  if (section.shape === "profile") return String(section.profile);
  return section.shape === "thin_walled" ? "custom cross section" : section.shape.replace(/_/g, " ");
}

const CUSTOM_MATERIALS_KEY = "aa-custom-materials";
const OLD_CUSTOM_MATERIAL_KEY = "aa-custom-material"; // before named materials: one material, always "Custom"

/** Custom materials the user last had (localStorage; the old single material becomes the entry "Custom"), or null. */
export function loadCustomMaterials(): CustomMaterial[] | null {
  try {
    const raw = localStorage.getItem(CUSTOM_MATERIALS_KEY);
    if (raw) return normalizeCustomMaterials(JSON.parse(raw));
    const old = localStorage.getItem(OLD_CUSTOM_MATERIAL_KEY);
    return old ? [{ ...normalizeCustomMaterial(JSON.parse(old), DEFAULT_CUSTOM_MATERIAL), name: CUSTOM_MATERIAL }] : null;
  } catch {
    return null;
  }
}

export function saveCustomMaterials(list: CustomMaterial[]): void {
  try {
    localStorage.setItem(CUSTOM_MATERIALS_KEY, JSON.stringify(list));
  } catch {
    /* private mode: just not remembered */
  }
}

/** True when a decoded link still carries the removed drawn-polygon section. */
export const hasRemovedShape = (partial: Record<string, unknown>): boolean =>
  !!partial.section && typeof partial.section === "object" && (partial.section as Record<string, unknown>).shape === "custom";

/** Message for drawn walls that are not a valid section; null otherwise. */
export function customSectionError(section: SectionValues): string | null {
  return section.shape === "thin_walled" ? shearError(thinWalledGeometry(section)) : null;
}

/** Material part of the tool inputs: the main material's name and the whole list of custom materials. */
function materialInputs(s: StructuralState): Record<string, unknown> {
  return { material: s.material, custom_materials: s.customMaterials };
}

/** Section object for the tools; the Custom cross section always carries its nodes and walls. */
function sectionObject(s: StructuralState): SectionValues {
  return s.section.shape === "thin_walled" ? { ...s.section, ...thinWalledGeometry(s.section) } : s.section;
}

const TORSION_DEFAULTS: TorsionValues = {
  length: 1, position: 1, mode: "restrained", section_source: "library", eta3: 1, left_support: "fixed", right_support: "free",
  loads: [{ x: 1, T: 200 }], m_t: 0, Q2: 0, Q3: 0, e2: 0, e3: 0,
};
export const TORSION_SUPPORTS: TorsionSupport[] = ["fixed", "fork", "free"];

function normalizeLoads(v: unknown): TorqueLoad[] | null {
  if (!Array.isArray(v)) return null;
  return v.filter((l): l is TorqueLoad => !!l && typeof (l as TorqueLoad).x === "number" && typeof (l as TorqueLoad).T === "number")
    .map((l) => ({ x: l.x, T: l.T }));
}

/** Torsion defaults from the tool schema; the default load is the schema's torque at x = L. */
function torsionFromSchema(schema: Record<string, unknown>): TorsionValues {
  const base = { ...TORSION_DEFAULTS } as Record<string, unknown>;
  for (const k of Object.keys(TORSION_DEFAULTS)) if (k !== "loads" && schema[k] !== undefined) base[k] = schema[k];
  const listed = normalizeLoads(schema.loads);
  base.loads = listed && listed.length ? listed : [{ x: base.length as number, T: typeof schema.torque === "number" ? schema.torque : 200 }];
  return base as unknown as TorsionValues;
}

/**
 * Torsion state from a (possibly partial) decoded link. Old links carried { length, torque, position } for a cantilever
 * under an end torque: they have no `loads`, so they become fixed–free, restrained, one torque at x = L.
 */
function mergeTorsion(defaults: TorsionValues, p: unknown): TorsionValues {
  if (!p || typeof p !== "object") return defaults;
  const t = p as Record<string, unknown>;
  const known: Record<string, unknown> = {};
  for (const k of Object.keys(defaults)) if (t[k] !== undefined) known[k] = t[k];
  if ("loads" in t) return { ...defaults, ...known, loads: normalizeLoads(t.loads) ?? defaults.loads } as TorsionValues;
  const length = typeof t.length === "number" ? t.length : defaults.length;
  const torque = typeof t.torque === "number" ? t.torque : 200;
  return { ...defaults, ...known, loads: [{ x: length, T: torque }], mode: "restrained", left_support: "fixed", right_support: "free" } as TorsionValues;
}

export const SUPPORTS: SupportKind[] = ["fixed", "pinned", "roller", "free"];
export const LOAD_UNITS: Record<LoadKind, string> = { point: "N", udl: "N/m", moment: "N·m" };

// ---------------- shapes ----------------

export type ShapeMeta = {
  shapes: string[]; // in the order of the Python Literal
  fields: Record<string, [name: string, label: string][]>;
  labels: Record<string, string>;
};

type ShapeSchema = JsonSchema & { shape_fields?: ShapeMeta["fields"]; shape_labels?: ShapeMeta["labels"] };

/** Shape → relevant dimensions (ordered), read from the "shape_fields" hint the Python schema carries. */
export function shapeMeta(tool: ToolSchema | undefined): ShapeMeta {
  const shape = tool?.inputs.properties?.shape as ShapeSchema | undefined;
  const fields = shape?.shape_fields ?? {};
  const shapes = (shape?.enum?.map(String) ?? Object.keys(fields)).filter((s) => s in fields);
  return { shapes, fields, labels: shape?.shape_labels ?? {} };
}

// ---------------- state <-> tool inputs ----------------

export function sectionInputs(s: StructuralState): Record<string, unknown> {
  return { ...sectionObject(s), ...materialInputs(s) };
}

export function beamInputs(s: StructuralState): Record<string, unknown> {
  return { section: sectionObject(s), ...materialInputs(s), ...s.beam, ...designExtras(s) };
}

/**
 * Inputs of structural.torsion. Always sends `loads` (and torque 0, the tool's legacy fallback when the list is empty);
 * the drawn section is sent only when it is the source, the off-shear-centre force only in free mode.
 */
export function torsionInputs(s: StructuralState): Record<string, unknown> {
  const { Q2, Q3, e2, e3, eta3, section_source, ...rest } = s.torsion;
  const drawn = section_source === "drawn";
  return {
    ...(drawn ? {} : { section: sectionObject(s) }),
    ...materialInputs(s),
    ...rest, torque: 0, section_source,
    ...(drawn ? { nodes: s.shear.nodes, walls: s.shear.walls, eta3 } : {}),
    ...(rest.mode === "free" ? { Q2, Q3, e2, e3 } : {}),
  };
}

/** The pole-plan tab has its own model (no section or material). */
export function polesInputs(s: StructuralState): Record<string, unknown> {
  return { ...toolInputs(s.poles) };
}

/** The shear-flow tab has its own drawn thin-walled section, or takes the beam-design section at x. */
export function shearInputs(s: StructuralState): Record<string, unknown> {
  const { source, x, use_beam_shear: _u, nodes, walls, ...loads } = s.shear;
  if (source !== "beam") return { nodes, walls, ...loads };
  return { ...loads, source: "beam", beam: beamGeometry(s), x: Math.min(Math.max(x, 0), s.beam.length) };
}

/** Page defaults from the tools' schema defaults. */
export function defaultState(
  sectionDefaults: Record<string, unknown>, beamDefaults: Record<string, unknown>, torsionDefaults: Record<string, unknown> = {},
  poles: PoleModel = DEFAULT_POLE_MODEL,
): StructuralState {
  const { section, material, custom_material: _bc, custom_materials: beamCustoms, span_sections: _ss, web_holes: _wh, ...beam } = beamDefaults;
  const { section: _s, material: _m, custom_material: _c, custom_materials: _cs, ...torsion } = torsionDefaults;
  return {
    section: { ...(section as SectionValues) },
    material: String(material ?? sectionDefaults.material ?? "Steel"),
    customMaterials: normalizeCustomMaterials(sectionDefaults.custom_materials ?? beamCustoms) ?? [{ ...DEFAULT_CUSTOM_MATERIAL }],
    beam: beam as unknown as BeamValues,
    torsion: torsionFromSchema(torsion),
    poles,
    shear: defaultShear(),
    design: defaultDesign(),
  };
}

/** Merge a (possibly partial) decoded URL state onto the defaults. */
export function mergeState(defaults: StructuralState, partial: Record<string, unknown>): StructuralState {
  const p = partial as Partial<StructuralState> & { customMaterial?: unknown };
  // the removed drawn polygon (shape "custom") falls back to the default section; its points and holes are never kept
  const { points: _pts, holes: _holes, ...sec } = (hasRemovedShape(partial) ? {} : (p.section ?? {})) as SectionValues;
  const folded = foldFirstSegment({ ...defaults.section, ...sec }, normalizeDesign(p.design, defaults.design));
  return {
    section: folded.section,
    material: typeof p.material === "string" ? p.material : defaults.material,
    // old links carry one "customMaterial": it becomes the entry "Custom"
    customMaterials: normalizeCustomMaterials(p.customMaterials)
      ?? (p.customMaterial ? [{ ...normalizeCustomMaterial(p.customMaterial, DEFAULT_CUSTOM_MATERIAL), name: CUSTOM_MATERIAL }] : defaults.customMaterials),
    beam: { ...defaults.beam, ...(p.beam ?? {}) },
    torsion: mergeTorsion(defaults.torsion, p.torsion),
    poles: normalizeModel(p.poles) ?? defaults.poles,
    shear: { ...defaults.shear, ...(p.shear ?? {}) },
    design: folded.design,
  };
}

/** Only the parts that differ from the defaults (keeps shared URLs short). */
export function stateDiff(state: StructuralState, defaults: StructuralState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const diff = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const d: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(a)) if (JSON.stringify(v) !== JSON.stringify(b[k])) d[k] = v;
    return d;
  };
  const sec = diff(state.section, defaults.section);
  const beam = diff(state.beam as unknown as Record<string, unknown>, defaults.beam as unknown as Record<string, unknown>);
  if (Object.keys(sec).length) out.section = sec;
  if (state.material !== defaults.material) out.material = state.material;
  // the custom materials always travel when the section uses one, so a link never picks up the receiver's saved values
  if (usedCustomNames(state).length) out.customMaterials = state.customMaterials;
  if (Object.keys(beam).length) out.beam = beam;
  const torsion = diff(state.torsion as unknown as Record<string, unknown>, defaults.torsion as unknown as Record<string, unknown>);
  // `loads` always travels with any torsion change: its absence marks an old { length, torque, position } link
  if (Object.keys(torsion).length) out.torsion = { ...torsion, loads: state.torsion.loads };
  if (JSON.stringify(state.poles) !== JSON.stringify(defaults.poles)) out.poles = state.poles;
  const shear = diff(state.shear as unknown as Record<string, unknown>, defaults.shear as unknown as Record<string, unknown>);
  if (Object.keys(shear).length) out.shear = shear;
  if (JSON.stringify(state.design) !== JSON.stringify(defaults.design)) out.design = state.design;
  return out;
}

/** Inputs from an old `#/tool/<id>?i=` link turned into the page's state shape. */
export function fromToolInputs(toolId: string, values: Record<string, unknown>): Record<string, unknown> {
  if (toolId === SECTION_TOOL) {
    const { material, custom_material, custom_materials, ...section } = values;
    return {
      ...(Object.keys(section).length ? { section } : {}), ...(material !== undefined ? { material } : {}),
      ...(custom_material !== undefined ? { customMaterial: custom_material } : {}),
      ...(custom_materials !== undefined ? { customMaterials: custom_materials } : {}),
    };
  }
  if (toolId === POLE_TOOL) return Object.keys(values).length ? { poles: values } : {};
  if (toolId === SHEAR_TOOL) return Object.keys(values).length ? { shear: values } : {};
  const { section, material, custom_material, custom_materials, ...rest } = values;
  const key = toolId === TORSION_TOOL ? "torsion" : "beam";
  return {
    ...(section !== undefined ? { section } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(custom_material !== undefined ? { customMaterial: custom_material } : {}),
    ...(custom_materials !== undefined ? { customMaterials: custom_materials } : {}),
    ...(Object.keys(rest).length ? { [key]: rest } : {}),
  };
}

/** Messages per point torque whose position lies outside the member. */
export function torqueLoadErrors(t: TorsionValues): Record<number, string> {
  const out: Record<number, string> = {};
  t.loads.forEach((l, i) => {
    if (!(l.x >= 0) || l.x > t.length) out[i] = "Position must be within the length";
  });
  return out;
}

/** Closed cells of a drawn section (walls − nodes + connected parts); 0 means an open section. */
export function drawnCellCount(g: ShearGeometry): number {
  return Math.max(0, g.walls.length - g.nodes.length + componentCount(g.nodes.length, g.walls));
}

/** Client-side checks before calling structural.torsion (Python repeats them): returns an error message or null. */
export function torsionError(t: TorsionValues, shear?: ShearGeometry, sectionShape?: string, section?: SectionValues): string | null {
  if (!(t.length > 0)) return "Length must be positive";
  if (!(t.position >= 0) || t.position > t.length) return "Position must be within the length";
  if (t.left_support === "free" && t.right_support === "free") return "At least one end must be supported (fixed or fork)";
  const bad = Object.keys(torqueLoadErrors(t))[0];
  if (bad !== undefined) return `Torque ${Number(bad) + 1}: position must be within the length`;
  if (t.section_source === "drawn" && shear) {
    const e = shearError(shear);
    if (e) return `Drawn section: ${e}`;
  }
  if (t.section_source === "library" && sectionShape === "thin_walled" && section) {
    const e = customSectionError(section);
    if (e) return `Custom cross section (tab 1): ${e}`;
  }
  return null;
}

// ---------------- torsion result ----------------

export type TorsionResult = {
  twist: number; twist_deg: number; twist_saint_venant: number; max_shear_stress: number; alpha: number;
  saint_venant_share: number; mode: string; J_T: number; W_T: number; C_T: number; omega_max: number; mu: number;
  twist_rate_sv: number; theta_max: number; x_theta_max: number; M_sv_max: number; M_b_max: number; B_max: number;
  sigma_w_max: number; tau_sv_max: number; T_left: number; T_right: number; note: string; steps: ShearStep[];
};

/** Typed view of the structural.torsion result fields (null values, i.e. NaN from Python, become NaN). */
export function parseTorsionResult(fields: { name: string; value: unknown }[]): TorsionResult {
  const f = Object.fromEntries(fields.map((x) => [x.name, x.value]));
  const n = (k: string) => numOr(f[k]);
  const steps = (Array.isArray(f.steps) ? (f.steps as Record<string, unknown>[]) : []).map((s) => ({
    label: String(s.label ?? ""), value: numOr(s.value), unit: String(s.unit ?? ""),
  }));
  return {
    twist: n("twist"), twist_deg: n("twist_deg"), twist_saint_venant: n("twist_saint_venant"), max_shear_stress: n("max_shear_stress"),
    alpha: n("alpha"), saint_venant_share: n("saint_venant_share"), mode: String(f.mode ?? ""), J_T: n("J_T"), W_T: n("W_T"), C_T: n("C_T"),
    omega_max: n("omega_max"), mu: n("mu"), twist_rate_sv: n("twist_rate_sv"), theta_max: n("theta_max"), x_theta_max: n("x_theta_max"),
    M_sv_max: n("M_sv_max"), M_b_max: n("M_b_max"), B_max: n("B_max"), sigma_w_max: n("sigma_w_max"), tau_sv_max: n("tau_sv_max"),
    T_left: n("T_left"), T_right: n("T_right"), note: typeof f.note === "string" ? f.note : "", steps,
  };
}

/** Plain-words reading of α = L √(G J_T / (E C_T)); null when α is not finite (C_T = 0). */
export function alphaHint(alpha: number): string | null {
  if (!Number.isFinite(alpha)) return null;
  if (alpha < 1) return "α < 1: mostly warping torsion";
  if (alpha > 10) return "α > 10: almost pure Saint-Venant torsion";
  return "1 ≤ α ≤ 10: Saint-Venant and warping torsion both matter";
}

// ---------------- determinacy (mirrors structural.loads.static_determinacy) ----------------

const REACTIONS: Record<SupportKind, number> = { fixed: 2, pinned: 1, roller: 1, free: 0 };

export type Determinacy = {
  degree: number;
  status: "determinate" | "indeterminate" | "mechanism";
  title: string;
  detail: string;
  method: string;
};

function equilibriumHandles(l: SupportKind, r: SupportKind): boolean {
  const simple = (s: SupportKind) => s === "pinned" || s === "roller";
  return (simple(l) && simple(r)) || (l === "fixed" && r === "free") || (l === "free" && r === "fixed");
}

export function determinacy(left: SupportKind, right: SupportKind, theory: "EB" | "TB" = "EB"): Determinacy {
  const unknowns = REACTIONS[left] + REACTIONS[right];
  const degree = unknowns - 2;
  const counts = `${unknowns} reaction${unknowns === 1 ? "" : "s"}, 2 equations (ΣFy, ΣM)`;
  if (degree < 0) {
    return {
      degree, status: "mechanism", title: "Mechanism: the beam cannot carry load",
      detail: `${counts}. Add or stiffen a support.`, method: "None",
    };
  }
  if (degree === 0) {
    const eq = theory === "EB" && equilibriumHandles(left, right);
    return {
      degree, status: "determinate", title: "Statically determinate",
      detail: `${counts}: equilibrium alone gives the reactions.`,
      method: eq ? "Equilibrium + double integration" : `FEM (${theory === "TB" ? "Timoshenko" : "Euler-Bernoulli"})`,
    };
  }
  return {
    degree, status: "indeterminate", title: `Statically indeterminate to degree ${degree}`,
    detail: `${counts}: compatibility is needed, so the beam is solved by FEM.`,
    method: `FEM (${theory === "TB" ? "Timoshenko" : "Euler-Bernoulli"})`,
  };
}

/** Client-side checks on the loads (Python repeats them); returns messages per load index. */
export function loadErrors(beam: BeamValues): Record<number, string> {
  const out: Record<number, string> = {};
  beam.loads.forEach((l, i) => {
    if (!(l.x >= 0) || l.x > beam.length) out[i] = "Position must be within the span";
    else if (l.kind === "udl" && l.x_end !== null && (l.x_end > beam.length || l.x_end <= l.x)) out[i] = "UDL end must be after its start and within the span";
  });
  return out;
}

// ---------------- free-body diagram layout ----------------

export type Reactions = { Ay?: number | null; MA?: number | null; By?: number | null; MB?: number | null };

export type FbdArrow = { x: number; yTail: number; yHead: number; label: string; reaction?: boolean };
export type FbdUdl = { x1: number; x2: number; yTop: number; down: boolean; label: string; arrows: number[] };
export type FbdMoment = { x: number; ccw: boolean; label: string; reaction?: boolean };
export type FbdLayout = {
  width: number;
  height: number;
  beamY: number;
  x0: number;
  x1: number;
  supports: { side: "left" | "right"; kind: SupportKind; x: number }[];
  points: FbdArrow[];
  udls: FbdUdl[];
  moments: FbdMoment[];
  reactions: FbdArrow[];
  reactionMoments: FbdMoment[];
  ticks: { x: number; label: string }[];
};

export type FbdFormat = { force: (n: number) => string; udl: (n: number) => string; moment: (n: number) => string; length: (n: number) => string };

const FBD = { width: 720, height: 310, beamY: 170, x0: 64, x1: 656, maxArrow: 70, minArrow: 32, maxUdl: 40, minUdl: 20 };

/** Positions (SVG units) of everything drawn on the FBD. Loads are scaled within their own kind. */
export function fbdLayout(beam: BeamValues, fmt: FbdFormat, reactions?: Reactions | null): FbdLayout {
  const { width, height, beamY, x0, x1 } = FBD;
  const L = beam.length > 0 ? beam.length : 1;
  const sx = (x: number) => x0 + (Math.min(Math.max(x, 0), L) / L) * (x1 - x0);
  const scale = (v: number, max: number, lo: number, hi: number) => (max > 0 ? lo + (hi - lo) * (Math.abs(v) / max) : lo);

  const points = beam.loads.filter((l) => l.kind === "point" && Number.isFinite(l.value) && l.value !== 0);
  const udls = beam.loads.filter((l) => l.kind === "udl" && Number.isFinite(l.value) && l.value !== 0);
  const moments = beam.loads.filter((l) => l.kind === "moment" && Number.isFinite(l.value) && l.value !== 0);
  const pMax = Math.max(0, ...points.map((l) => Math.abs(l.value)));
  const wMax = Math.max(0, ...udls.map((l) => Math.abs(l.value)));

  const udlBlocks: FbdUdl[] = udls.map((l) => {
    const a = sx(l.x);
    const b = sx(l.x_end ?? L);
    const h = scale(l.value, wMax, FBD.minUdl, FBD.maxUdl);
    const n = Math.max(2, Math.round((b - a) / 28) + 1);
    const arrows = Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
    return { x1: a, x2: b, yTop: beamY - 4 - h, down: l.value > 0, label: fmt.udl(Math.abs(l.value)), arrows };
  });

  const pointArrows: FbdArrow[] = points.map((l) => {
    const x = sx(l.x);
    const len = scale(l.value, pMax, FBD.minArrow, FBD.maxArrow);
    // a point load inside a UDL block sits on top of the block so both stay readable
    const base = Math.min(beamY - 4, ...udlBlocks.filter((u) => x >= u.x1 - 1 && x <= u.x2 + 1).map((u) => u.yTop - 2));
    const down = l.value > 0; // down-positive: tail above pointing down; upward load: tail above pointing up
    return { x, yTail: down ? base - len : base, yHead: down ? base : base - len, label: fmt.force(Math.abs(l.value)) };
  });

  const momentArcs: FbdMoment[] = moments.map((l) => ({ x: sx(l.x), ccw: l.value > 0, label: fmt.moment(Math.abs(l.value)) }));

  const supports = [
    { side: "left" as const, kind: beam.left_support, x: x0 },
    { side: "right" as const, kind: beam.right_support, x: x1 },
  ];

  const reactionArrows: FbdArrow[] = [];
  const reactionMoments: FbdMoment[] = [];
  if (reactions) {
    const forces = [
      { v: reactions.Ay, x: x0 },
      { v: reactions.By, x: x1 },
    ].filter((r): r is { v: number; x: number } => typeof r.v === "number" && Number.isFinite(r.v) && Math.abs(r.v) > 1e-9);
    const rMax = Math.max(0, ...forces.map((r) => Math.abs(r.v)));
    for (const r of forces) {
      const len = scale(r.v, rMax, FBD.minArrow, FBD.maxArrow - 10);
      const base = beamY + 42; // below the support symbols
      // reactions are positive upward
      reactionArrows.push(r.v > 0
        ? { x: r.x, yTail: base + len, yHead: base, label: fmt.force(Math.abs(r.v)), reaction: true }
        : { x: r.x, yTail: base, yHead: base + len, label: fmt.force(Math.abs(r.v)), reaction: true });
    }
    for (const [v, x] of [[reactions.MA, x0], [reactions.MB, x1]] as const) {
      if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1e-9) {
        reactionMoments.push({ x, ccw: v > 0, label: fmt.moment(Math.abs(v)), reaction: true });
      }
    }
  }

  const xs = new Set<number>([0, L]);
  for (const l of beam.loads) {
    if (Number.isFinite(l.x)) xs.add(Math.min(Math.max(l.x, 0), L));
    if (l.kind === "udl" && l.x_end !== null && Number.isFinite(l.x_end)) xs.add(Math.min(Math.max(l.x_end, 0), L));
  }
  const ticks = [...xs].sort((a, b) => a - b).map((x) => ({ x: sx(x), label: fmt.length(x) }));

  return {
    width, height, beamY, x0, x1, supports, points: pointArrows, udls: udlBlocks, moments: momentArcs,
    reactions: reactionArrows, reactionMoments, ticks,
  };
}

/** SVG path of a ~270° arc around (cx, cy) with its end point and tangent, for moment symbols. */
export function momentArc(cx: number, cy: number, r: number, ccw: boolean): { d: string; head: [number, number][] } {
  // screen y points down, so a counter-clockwise moment runs with decreasing screen angle
  const start = (ccw ? 225 : -45) * (Math.PI / 180);
  const sweep = (ccw ? -270 : 270) * (Math.PI / 180);
  const end = start + sweep;
  const p = (a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [sx0, sy0] = p(start);
  const [ex, ey] = p(end);
  const d = `M ${sx0.toFixed(2)} ${sy0.toFixed(2)} A ${r} ${r} 0 1 ${ccw ? 0 : 1} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
  // arrowhead along the tangent at the end point
  const dir = ccw ? -1 : 1;
  const tx = -Math.sin(end) * dir;
  const ty = Math.cos(end) * dir;
  const nx = -ty;
  const ny = tx;
  const s = 7;
  const head: [number, number][] = [
    [ex + tx * s, ey + ty * s],
    [ex - tx * 2 + nx * s * 0.6, ey - ty * 2 + ny * s * 0.6],
    [ex - tx * 2 - nx * s * 0.6, ey - ty * 2 - ny * s * 0.6],
  ];
  return { d, head };
}

// ---------------- section drawing ----------------

export type Point = [number, number];

/** Fit polygons (metres, y up) into a w×h box with a margin; returns a mapper to SVG coordinates (y down). */
export function fitSection(polys: Point[][], w: number, h: number, margin: number) {
  const all = polys.flat();
  const minX = Math.min(...all.map((p) => p[0]));
  const maxX = Math.max(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1]));
  const maxY = Math.max(...all.map((p) => p[1]));
  const s = Math.min((w - 2 * margin) / (maxX - minX || 1), (h - 2 * margin) / (maxY - minY || 1));
  const ox = (w - s * (maxX - minX)) / 2;
  const oy = (h - s * (maxY - minY)) / 2;
  const map = (p: Point): Point => [ox + (p[0] - minX) * s, h - oy - (p[1] - minY) * s];
  return { map, bounds: { minX, maxX, minY, maxY }, scale: s };
}

export function polygonPath(points: Point[]): string {
  return points.map((p, i) => `${i ? "L" : "M"} ${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(" ") + " Z";
}

// ---------------- bending stress at a station ----------------

/** Fibre stresses at x, linearly interpolated between the solver's stations (clamped at the ends). */
export function stressAt(x: number, xs: number[], top: number[], bottom: number[]): { top: number; bottom: number } {
  const n = Math.min(xs.length, top.length, bottom.length);
  if (n === 0) return { top: NaN, bottom: NaN };
  if (n === 1 || x <= xs[0]) return { top: top[0], bottom: bottom[0] };
  if (x >= xs[n - 1]) return { top: top[n - 1], bottom: bottom[n - 1] };
  let i = 1;
  while (i < n - 1 && xs[i] < x) i++;
  const span = xs[i] - xs[i - 1];
  const f = span > 0 ? (x - xs[i - 1]) / span : 0;
  return { top: top[i - 1] + f * (top[i] - top[i - 1]), bottom: bottom[i - 1] + f * (bottom[i] - bottom[i - 1]) };
}

// ---------------- thin-walled shear flow: geometry, presets, validation ----------------

export const SHEAR_H = 0.002; // m, default wall thickness
export const SHEAR_G = 81e9; // Pa, default shear modulus

const mm = (v: number) => v / 1000;
const r9 = (v: number) => Number(v.toFixed(9));

/** Build a section from mid-line nodes (mm, x3 down) and wall links i→j. */
function geom(pts: [number, number][], links: [number, number][], h = SHEAR_H): ShearGeometry {
  return {
    nodes: pts.map(([x2, x3]) => ({ x2: r9(mm(x2)), x3: r9(mm(x3)) })),
    walls: links.map(([i, j]) => ({ i, j, h, G: SHEAR_G })),
  };
}

/** Ring of `segments` straight walls on a circle of radius r (mm); `gap` degrees of slit at the top (0 = closed). */
function ring(r: number, segments: number, gap: number): ShearGeometry {
  const closed = gap <= 0;
  const count = closed ? segments : segments + 1;
  const step = (360 - gap) / segments;
  const pts: [number, number][] = [];
  for (let k = 0; k < count; k++) {
    const a = ((-90 + gap / 2 + k * step) * Math.PI) / 180;
    pts.push([r + r * Math.cos(a), r + r * Math.sin(a)]);
  }
  const links: [number, number][] = Array.from({ length: segments }, (_, k) => [k, (k + 1) % count]);
  return geom(pts, links);
}

export const SHEAR_PRESETS: { id: string; label: string }[] = [
  { id: "channel", label: "Channel" },
  { id: "i_section", label: "I-section" },
  { id: "z_section", label: "Z-section" },
  { id: "equal_angle", label: "Equal angle" },
  { id: "closed_box", label: "Closed box" },
  { id: "slit_tube", label: "Slit circular tube" },
  { id: "closed_tube", label: "Closed circular tube" },
  { id: "two_cell_box", label: "Two-cell box" },
];

/** Preset mid-line sections (50 to 200 mm, h = 2 mm). Axes: x2 right, x3 down. */
export function shearPreset(id: string): ShearGeometry {
  switch (id) {
    case "i_section":
      return geom([[0, 0], [50, 0], [100, 0], [0, 200], [50, 200], [100, 200]], [[0, 1], [1, 2], [1, 4], [3, 4], [4, 5]]);
    case "z_section":
      return geom([[0, 0], [50, 0], [50, 100], [100, 100]], [[0, 1], [1, 2], [2, 3]]);
    case "equal_angle":
      return geom([[0, 0], [0, 80], [80, 80]], [[0, 1], [1, 2]]);
    case "closed_box":
      return geom([[0, 0], [100, 0], [100, 60], [0, 60]], [[0, 1], [1, 2], [2, 3], [3, 0]]);
    case "slit_tube":
      return ring(50, 24, 15);
    case "closed_tube":
      return ring(50, 24, 0);
    case "two_cell_box":
      return geom([[0, 0], [60, 0], [120, 0], [120, 60], [60, 60], [0, 60]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
    default: // channel (matches the Python default)
      return geom([[50, 0], [0, 0], [0, 100], [50, 100]], [[0, 1], [1, 2], [2, 3]]);
  }
}

export function defaultShear(): ShearValues {
  return { ...shearPreset("channel"), Q2: 0, Q3: 1000, Mt: 0, load_at_shear_centre: true, a2: 0, a3: 0, source: "drawn", x: 0.5, use_beam_shear: true };
}

/** Number of connected components of the wall graph (union-find). */
export function componentCount(nodeCount: number, walls: { i: number; j: number }[]): number {
  const parent = Array.from({ length: nodeCount }, (_, k) => k);
  const root = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  for (const w of walls) {
    if (w.i >= 0 && w.i < nodeCount && w.j >= 0 && w.j < nodeCount) parent[root(w.i)] = root(w.j);
  }
  return new Set(Array.from({ length: nodeCount }, (_, k) => root(k))).size;
}

/** Client-side checks before calling structural.shear_flow (Python repeats them); message or null. */
export function shearError(g: ShearGeometry): string | null {
  const n = g.nodes.length;
  if (n < 2) return "Need at least 2 nodes.";
  if (g.walls.length < 1) return "Add at least one wall.";
  for (let k = 0; k < n; k++) {
    if (!Number.isFinite(g.nodes[k].x2) || !Number.isFinite(g.nodes[k].x3)) return `Node ${k}: coordinates must be numbers.`;
  }
  const seen = new Map<string, number>();
  for (let k = 0; k < g.walls.length; k++) {
    const { i, j, h, G } = g.walls[k];
    if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < 0 || i >= n || j >= n) return `Wall ${k}: node index out of range (0 to ${n - 1}).`;
    if (i === j) return `Wall ${k}: runs from node ${i} to itself.`;
    const a = g.nodes[i];
    const b = g.nodes[j];
    if (Math.hypot(a.x2 - b.x2, a.x3 - b.x3) < 1e-9) return `Wall ${k}: nodes ${i} and ${j} coincide.`;
    const key = `${Math.min(i, j)}-${Math.max(i, j)}`;
    if (seen.has(key)) return `Wall ${k} duplicates wall ${seen.get(key)} (nodes ${i} and ${j}).`;
    seen.set(key, k);
    if (!(h > 0)) return `Wall ${k}: thickness h must be > 0.`;
    if (!(G > 0)) return `Wall ${k}: shear modulus G must be > 0.`;
  }
  if (componentCount(n, g.walls) > 1) return "Section is not connected: every node must be joined to the others by walls.";
  return null;
}

// ---------------- editing helpers (pure) ----------------

/** Round to the nearest multiple of `step` (float noise removed). */
export function snapTo(v: number, step: number): number {
  return step > 0 ? r9(Math.round(v / step) * step) : v;
}

export function snapPoint(p: Point, step: number): Point {
  return [snapTo(p[0], step), snapTo(p[1], step)];
}

/** Index of the node nearest to p within `tol` (same unit as p), or -1. */
export function nodeNear(nodes: ShearNode[], p: Point, tol: number): number {
  let best = -1;
  let bestD = tol;
  nodes.forEach((n, k) => {
    const d = Math.hypot(n.x2 - p[0], n.x3 - p[1]);
    if (d <= bestD) {
      best = k;
      bestD = d;
    }
  });
  return best;
}

/** Distance from point p to segment a-b. */
export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const f = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + f * dx), p[1] - (a[1] + f * dy));
}

/** Index of the wall nearest to p within `tol`, or -1. */
export function wallNear(g: ShearGeometry, p: Point, tol: number): number {
  let best = -1;
  let bestD = tol;
  g.walls.forEach((w, k) => {
    const a = g.nodes[w.i];
    const b = g.nodes[w.j];
    if (!a || !b) return;
    const d = distToSegment(p, [a.x2, a.x3], [b.x2, b.x3]);
    if (d <= bestD) {
      best = k;
      bestD = d;
    }
  });
  return best;
}

export function addNode(g: ShearGeometry, p: Point): { geometry: ShearGeometry; index: number } {
  return { geometry: { ...g, nodes: [...g.nodes, { x2: p[0], x3: p[1] }] }, index: g.nodes.length };
}

export const hasWall = (g: ShearGeometry, a: number, b: number) => g.walls.some((w) => (w.i === a && w.j === b) || (w.i === b && w.j === a));

/** Wall a→b; unchanged when it would run to itself or duplicate an existing wall. */
export function addWall(g: ShearGeometry, a: number, b: number, h: number, G = SHEAR_G): ShearGeometry {
  if (a === b || hasWall(g, a, b)) return g;
  return { ...g, walls: [...g.walls, { i: a, j: b, h, G }] };
}

/** Free node pair for the "add wall" row button: prefers the last two nodes. */
export function nextFreeWall(g: ShearGeometry): [number, number] | null {
  const n = g.nodes.length;
  if (n >= 2 && !hasWall(g, n - 2, n - 1)) return [n - 2, n - 1];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (!hasWall(g, a, b)) return [a, b];
  return null;
}

export function moveNode(g: ShearGeometry, k: number, p: Point): ShearGeometry {
  if (!g.nodes[k] || (g.nodes[k].x2 === p[0] && g.nodes[k].x3 === p[1])) return g;
  return { ...g, nodes: g.nodes.map((n, m) => (m === k ? { x2: p[0], x3: p[1] } : n)) };
}

/** Remove a node with its walls; later node indices shift down by one. */
export function deleteNode(g: ShearGeometry, k: number): ShearGeometry {
  const shift = (m: number) => (m > k ? m - 1 : m);
  return {
    ...g,
    nodes: g.nodes.filter((_, m) => m !== k),
    walls: g.walls.filter((w) => w.i !== k && w.j !== k).map((w) => ({ ...w, i: shift(w.i), j: shift(w.j) })),
  };
}

export function deleteWall(g: ShearGeometry, k: number): ShearGeometry {
  return { ...g, walls: g.walls.filter((_, m) => m !== k) };
}

// ---------------- shear-flow plot geometry ----------------

/** Fit of world points (metres, x3 down) into a w×h box: no flip, so SVG y is x3. */
export type View = { s: number; toPx: (p: Point) => Point; toWorld: (p: Point) => Point };

export function makeView(points: Point[], w: number, h: number, margin: number, minExtent = 0.02): View {
  const xs = points.map((p) => p[0]).filter(Number.isFinite);
  const ys = points.map((p) => p[1]).filter(Number.isFinite);
  const minX = xs.length ? Math.min(...xs) : 0;
  const maxX = xs.length ? Math.max(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxY = ys.length ? Math.max(...ys) : 0;
  const ex = Math.max(maxX - minX, minExtent);
  const ey = Math.max(maxY - minY, minExtent);
  const s = Math.min((w - 2 * margin) / ex, (h - 2 * margin) / ey);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    s,
    toPx: ([x, y]) => [w / 2 + (x - cx) * s, h / 2 + (y - cy) * s],
    toWorld: ([u, v]) => [(u - w / 2) / s + cx, (v - h / 2) / s + cy],
  };
}

/** Line width (px) for a wall of thickness h: proportional to h, clamped so thin walls stay visible. */
export function wallStrokePx(h: number, scale: number): number {
  return Math.min(8, Math.max(1.5, h * scale * 0.5));
}

/** Unit normal to the left of a→b as seen on screen (x2 right, x3 down). */
export function leftNormal(a: Point, b: Point): Point {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  return [dy / l, -dx / l];
}

/** Drawn wall thickness (px): the real thickness at plot scale, but never thinner than `min` so 2 mm walls stay visible. */
export function wallThicknessPx(h: number, scale: number, min = 6): number {
  return Math.max(min, h * scale);
}

/**
 * Unit normal of wall a→b that points away from the centroid S (sign of n·(mid − S)), so the |t| diagram is drawn outside.
 * A wall through S has no outside: use the normal with positive x2 (right), or +x3 (down) for a horizontal wall.
 */
export function outerNormal(a: Point, b: Point, S: Point, extent: number): Point {
  const n = leftNormal(a, b);
  const flip: Point = [0 - n[0], 0 - n[1]]; // `0 -` keeps -0 out
  const d = n[0] * ((a[0] + b[0]) / 2 - S[0]) + n[1] * ((a[1] + b[1]) / 2 - S[1]);
  if (Math.abs(d) >= 1e-6 * extent) return d > 0 ? n : flip;
  if (Math.abs(n[0]) > 1e-9) return n[0] > 0 ? n : flip;
  return n[1] > 0 ? n : flip;
}

/** Offset (m per unit of t) so that the largest |t| reaches `frac` of the section's larger extent. */
export function flowScale(tMax: number, extent: number, frac = 0.15): number {
  return tMax > 0 && extent > 0 ? (frac * extent) / tMax : 0;
}

export type FlowRegion = { positive: boolean; points: Point[] };

/**
 * Polygons between a wall's mid-line and the |t| curve (mid-line offset along `normal` by k·|t|, so always on the
 * side `normal` points to), split where t changes sign (a butterfly: two lobes on the same side).
 */
export function flowRegions(x2: number[], x3: number[], t: number[], k: number, normal: Point): FlowRegion[] {
  const n = Math.min(x2.length, x3.length, t.length);
  if (n < 2 || !k) return [];
  const [nx, ny] = normal;
  const eps = 1e-9 * Math.max(0, ...t.slice(0, n).map(Math.abs));
  const sign = (v: number) => (v > eps ? 1 : v < -eps ? -1 : 0);
  const base = (i: number): Point => [x2[i], x3[i]];
  const off = (i: number): Point => [x2[i] + nx * k * Math.abs(t[i]), x3[i] + ny * k * Math.abs(t[i])];
  type Run = { positive: boolean; curve: Point[]; line: Point[] };
  const out: FlowRegion[] = [];
  const st: { cur: Run | null } = { cur: null };
  const close = () => {
    if (st.cur && st.cur.curve.length >= 2) out.push({ positive: st.cur.positive, points: [...st.cur.curve, ...st.cur.line.reverse()] });
    st.cur = null;
  };
  for (let i = 0; i < n; i++) {
    const sg = sign(t[i]);
    const sp = i > 0 ? sign(t[i - 1]) : 0;
    if (sg * sp < 0 && st.cur) {
      const f = t[i - 1] / (t[i - 1] - t[i]);
      const c: Point = [x2[i - 1] + f * (x2[i] - x2[i - 1]), x3[i - 1] + f * (x3[i] - x3[i - 1])];
      st.cur.curve.push(c);
      st.cur.line.push(c);
      close();
      st.cur = { positive: sg > 0, curve: [c], line: [c] };
    }
    if (sg === 0) {
      if (st.cur) {
        st.cur.curve.push(base(i));
        st.cur.line.push(base(i));
        close();
      }
      continue;
    }
    if (!st.cur) {
      st.cur = { positive: sg > 0, curve: [], line: [] };
      if (sp === 0 && i > 0) {
        st.cur.curve.push(base(i - 1));
        st.cur.line.push(base(i - 1));
      }
    }
    st.cur.curve.push(off(i));
    st.cur.line.push(base(i));
  }
  close();
  return out;
}

/** Point on the |t| curve at sample i (offset along `normal`). */
export function flowPoint(x2: number[], x3: number[], t: number[], k: number, i: number, normal: Point): Point {
  return [x2[i] + normal[0] * k * Math.abs(t[i]), x3[i] + normal[1] * k * Math.abs(t[i])];
}

/** Point and linearly interpolated t at fraction f (0..1) of the wall's arc length. */
export function alongWall(x2: number[], x3: number[], t: number[], f: number): { p: Point; t: number } {
  const n = Math.min(x2.length, x3.length, t.length);
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(x2[i] - x2[i - 1], x3[i] - x3[i - 1]));
  const target = Math.min(1, Math.max(0, f)) * cum[n - 1];
  let i = 1;
  while (i < n - 1 && cum[i] < target) i++;
  const seg = cum[i] - cum[i - 1];
  const u = seg > 0 ? (target - cum[i - 1]) / seg : 0;
  return { p: [x2[i - 1] + u * (x2[i] - x2[i - 1]), x3[i - 1] + u * (x3[i] - x3[i - 1])], t: t[i - 1] + u * (t[i] - t[i - 1]) };
}

/**
 * Hatch lines of the |t| diagram: from the mid-line to the curve, perpendicular to the wall, evenly spaced along the wall
 * (about `spacing` apart, at least `minIntervals` + 1 lines). Zero-length lines (|t| ≈ 0) are skipped.
 */
export function hatchLines(x2: number[], x3: number[], t: number[], k: number, normal: Point, spacing: number, minIntervals = 5): [Point, Point][] {
  const n = Math.min(x2.length, x3.length, t.length);
  if (n < 2 || !k) return [];
  const len = Math.hypot(x2[n - 1] - x2[0], x3[n - 1] - x3[0]);
  if (!(len > 0)) return [];
  const count = Math.max(minIntervals, Math.round(len / Math.max(spacing, 1e-12)));
  const out: [Point, Point][] = [];
  for (let m = 0; m <= count; m++) {
    const { p, t: tv } = alongWall(x2, x3, t, m / count);
    const d = k * Math.abs(tv);
    if (d < 1e-3 * len) continue;
    out.push([p, [p[0] + normal[0] * d, p[1] + normal[1] * d]]);
  }
  return out;
}

export type FlowArrow = { at: Point; dir: Point };

/** Direction arrows on the mid-line at the given fractions of the wall; none where |t| < minFrac·vMax. */
export function wallArrows(x2: number[], x3: number[], t: number[], vMax: number, fracs = [0.25, 0.5, 0.75], minFrac = 0.02): FlowArrow[] {
  const n = Math.min(x2.length, x3.length, t.length);
  if (n < 2 || !(vMax > 0)) return [];
  const a: Point = [x2[0], x3[0]];
  const b: Point = [x2[n - 1], x3[n - 1]];
  const out: FlowArrow[] = [];
  for (const f of fracs) {
    const { p, t: tv } = alongWall(x2, x3, t, f);
    if (Math.abs(tv) >= minFrac * vMax) out.push({ at: p, dir: flowDirection(a, b, tv) });
  }
  return out;
}

/**
 * Direction (unit, x2 right / x3 down, pointing right or else down) of the neutral axis through S for shear forces Q2, Q3.
 * The accompanying bending is M2 = Q3, M3 = −Q2 (per unit length), and σ ∝ (M2 J33 + M3 J23) x3 − (M3 J22 + M2 J23) x2 = 0.
 * Null without a shear force.
 */
export function neutralAxis(J22: number, J33: number, J23: number, Q2: number, Q3: number): Point | null {
  const a = Q3 * J33 - Q2 * J23;
  const b = Q3 * J23 - Q2 * J22;
  const l = Math.hypot(a, b);
  if (!(l > 0) || !Number.isFinite(l)) return null;
  const flip = a < -1e-9 * l || (Math.abs(a) <= 1e-9 * l && b < 0) ? -1 : 1;
  return [(flip * a) / l || 0, (flip * b) / l || 0];
}

/** End points of the line through `c` along `dir`, clipped to the box [minX, minY, maxX, maxY] grown by `pad`. */
export function clipLine(c: Point, dir: Point, box: [number, number, number, number], pad: number): [Point, Point] {
  const lo = [box[0] - pad, box[1] - pad];
  const hi = [box[2] + pad, box[3] + pad];
  let tMin = -Infinity;
  let tMax = Infinity;
  for (let ax = 0; ax < 2; ax++) {
    if (Math.abs(dir[ax]) < 1e-12) continue;
    const t1 = (lo[ax] - c[ax]) / dir[ax];
    const t2 = (hi[ax] - c[ax]) / dir[ax];
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMin > tMax) return [c, c];
  return [[c[0] + dir[0] * tMin, c[1] + dir[1] * tMin], [c[0] + dir[0] * tMax, c[1] + dir[1] * tMax]];
}

/** Flow direction (unit, screen frame) = wall direction i→j times the sign of t. */
export function flowDirection(a: Point, b: Point, t: number): Point {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const sg = t < 0 ? -1 : 1;
  return [(sg * (b[0] - a[0])) / l || 0, (sg * (b[1] - a[1])) / l || 0]; // `|| 0` turns -0 into 0
}

export type FlowLabel = { wall: number; index: number; value: number; priority: number };

/** Label candidates: the extreme of each wall (priority 0) and its ends (1); values under minFrac·max are skipped. */
export function flowLabelCandidates(values: number[][], vMax: number, minFrac = 0.05): FlowLabel[] {
  const out: FlowLabel[] = [];
  values.forEach((v, wall) => {
    if (!v.length) return;
    const last = v.length - 1;
    let ex = 0;
    v.forEach((x, i) => {
      if (Math.abs(x) > Math.abs(v[ex])) ex = i;
    });
    const add = (index: number, priority: number) => {
      if (Math.abs(v[index]) >= minFrac * vMax && Math.abs(v[index]) > 0) out.push({ wall, index, value: v[index], priority });
    };
    if (ex > 0 && ex < last) add(ex, 0);
    add(0, 1);
    add(last, 1);
  });
  return out.sort((a, b) => a.priority - b.priority || Math.abs(b.value) - Math.abs(a.value));
}

/** Greedy de-clutter: keep items (already in priority order) at least `minDist` apart. */
export function declutter<T extends { x: number; y: number }>(items: T[], minDist: number): T[] {
  const kept: T[] = [];
  for (const it of items) if (kept.every((k) => Math.hypot(k.x - it.x, k.y - it.y) >= minDist)) kept.push(it);
  return kept;
}

/** Items at least `minDist` away from every point in `pts`. */
export function awayFrom<T extends { x: number; y: number }>(items: T[], pts: Point[], minDist: number): T[] {
  return items.filter((it) => pts.every((p) => Math.hypot(p[0] - it.x, p[1] - it.y) >= minDist));
}

/** Float noise (about 1e-20, -0) shown as 0. */
export function cleanNoise(v: number, scale: number): number {
  return Math.abs(v) < 1e-12 * scale ? 0 : v;
}

// ---------------- shear-flow result ----------------

export type ShearWallData = {
  wall: number; i: number; j: number; h: number; G: number; length: number;
  s: number[]; x2: number[]; x3: number[];
  t_cut: number[]; t0: number[]; t_torque: number[]; t_total: number[]; tau: number[];
};
export type ShearStep = { label: string; value: number; unit: string };
export type ShearResult = {
  A: number; x2S: number; x3S: number; J22: number; J33: number; J23: number; phi_deg: number;
  x2_SC: number; x3_SC: number; e2: number; e3: number; n_cells: number; torque_SC: number; J_T: number;
  t_max: number; t_max_wall: number; t_max_s: number; tau_max: number; tau_torsion_open: number; note: string;
  cut_walls: number[]; steps: ShearStep[]; walls: ShearWallData[];
};

export type FlowSeries = "t_cut" | "t0" | "t_torque" | "t_total";
export type FlowQuantity = "t" | "tau";

const numOr = (v: unknown): number => (typeof v === "number" ? v : NaN);
const numArr = (v: unknown): number[] => (Array.isArray(v) ? v.map(numOr) : []);

/** Typed view of the structural.shear_flow result fields; null when the walls are missing. */
export function parseShearResult(fields: { name: string; value: unknown }[]): ShearResult | null {
  const f = Object.fromEntries(fields.map((x) => [x.name, x.value]));
  if (!Array.isArray(f.walls) || !f.walls.length) return null;
  const walls = (f.walls as Record<string, unknown>[]).map((w) => ({
    wall: numOr(w.wall), i: numOr(w.i), j: numOr(w.j), h: numOr(w.h), G: numOr(w.G), length: numOr(w.length),
    s: numArr(w.s), x2: numArr(w.x2), x3: numArr(w.x3), t_cut: numArr(w.t_cut), t0: numArr(w.t0),
    t_torque: numArr(w.t_torque), t_total: numArr(w.t_total), tau: numArr(w.tau),
  }));
  const steps = (Array.isArray(f.steps) ? (f.steps as Record<string, unknown>[]) : []).map((s) => ({
    label: String(s.label ?? ""), value: numOr(s.value), unit: String(s.unit ?? ""),
  }));
  const n = (k: string) => numOr(f[k]);
  return {
    A: n("A"), x2S: n("x2S"), x3S: n("x3S"), J22: n("J22"), J33: n("J33"), J23: n("J23"), phi_deg: n("phi_deg"),
    x2_SC: n("x2_SC"), x3_SC: n("x3_SC"), e2: n("e2"), e3: n("e3"), n_cells: n("n_cells"), torque_SC: n("torque_SC"),
    J_T: n("J_T"), t_max: n("t_max"), t_max_wall: n("t_max_wall"), t_max_s: n("t_max_s"), tau_max: n("tau_max"),
    tau_torsion_open: n("tau_torsion_open"), note: typeof f.note === "string" ? f.note : "",
    cut_walls: numArr(f.cut_walls), steps, walls,
  };
}

/** Per-wall sample values of one flow series, as t (N/m) or τ = t/h (Pa); noise cleaned against the series maximum. */
export function seriesValues(walls: ShearWallData[], series: FlowSeries, quantity: FlowQuantity): number[][] {
  const raw = walls.map((w) => w[series].map((t) => (quantity === "tau" ? t / w.h : t)));
  const scale = Math.max(0, ...raw.flat().map((v) => (Number.isFinite(v) ? Math.abs(v) : 0)));
  return raw.map((a) => a.map((v) => cleanNoise(v, scale)));
}

export const maxAbs = (values: number[][]): number => Math.max(0, ...values.flat().filter(Number.isFinite).map(Math.abs));

// ---------------- bending stress per material part (Custom cross section with several materials) ----------------

/** One part of the section for the bending stresses (heights from the section bottom; n = E_i / E of the main material). */
export type StressPart = { name: string; material: string; n: number; y_min: number; y_max: number; f_t: number; f_c: number };

/** Parts from the beam result's `stress_parts` (a missing strength, null from Python, becomes NaN). */
export function parseStressParts(v: unknown): StressPart[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is Record<string, unknown> => !!p && typeof p === "object").map((p) => ({
    name: String(p.name ?? ""), material: String(p.material ?? ""), n: numOr(p.n), y_min: numOr(p.y_min), y_max: numOr(p.y_max),
    f_t: numOr(p.f_t), f_c: numOr(p.f_c),
  }));
}

/** More than one material: the stress view then draws every part with its own stress range. */
export const isComposite = (parts: StressPart[]): boolean => new Set(parts.map((p) => p.material)).size > 1;

/**
 * Stress at the top and bottom of each part at one station, tension +. With K = M / I_eq, σ = n K (y_n − y);
 * K follows from the stress of the outer top fibre (the part reaching the top, the stiffer one on a tie).
 */
export function partStresses(parts: StressPart[], sigmaTop: number, yNeutral: number): { part: StressPart; top: number; bottom: number }[] {
  if (!parts.length) return [];
  const topPart = parts.reduce((a, b) => (b.y_max > a.y_max || (b.y_max === a.y_max && Math.abs(b.n) > Math.abs(a.n)) ? b : a));
  const d = yNeutral - topPart.y_max;
  const k = Math.abs(d) > 1e-12 && topPart.n !== 0 ? sigmaTop / (topPart.n * d) : 0;
  return parts.map((part) => ({ part, top: part.n * k * (yNeutral - part.y_max), bottom: part.n * k * (yNeutral - part.y_min) }));
}

// ---------------- beam design: section along the span, lightweighting holes ----------------

export const DESIGN_TOOL = "structural.beam_design";

export function defaultDesign(): DesignValues {
  return { varies: false, mode: "taper", taperEnd: {}, segments: [], holes: [] };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** A stored drawing (nodes and walls); null when either is missing or has a malformed entry (the whole drawing is then dropped). */
function cleanDrawing(nodes: unknown, walls: unknown): ShearGeometry | null {
  if (!Array.isArray(nodes) || !Array.isArray(walls)) return null;
  const ns: ShearNode[] = [];
  for (const n of nodes) {
    if (!isObj(n) || !Number.isFinite(n.x2) || !Number.isFinite(n.x3)) return null;
    ns.push({ x2: n.x2 as number, x3: n.x3 as number });
  }
  const ws: ShearWall[] = [];
  for (const w of walls) {
    if (!isObj(w) || !Number.isFinite(w.i) || !Number.isFinite(w.j) || !Number.isFinite(w.h)) return null;
    if (w.G !== undefined && !Number.isFinite(w.G)) return null;
    if (w.material !== undefined && typeof w.material !== "string") return null;
    ws.push({ i: w.i as number, j: w.j as number, h: w.h as number, G: (w.G as number | undefined) ?? SHEAR_G, ...(w.material !== undefined ? { material: w.material as string } : {}) });
  }
  return { nodes: ns, walls: ws };
}

/** Design state from a (possibly partial) decoded link; malformed entries fall back to the defaults. */
export function normalizeDesign(v: unknown, defaults: DesignValues): DesignValues {
  if (!isObj(v)) return defaults;
  const segments = Array.isArray(v.segments)
    ? v.segments.filter(isObj).map((g) => {
      // only a drawn segment keeps its drawing; no shape = the main section's shape, which may be the drawn one
      const drawing = g.shape === "thin_walled" || g.shape === undefined ? cleanDrawing(g.nodes, g.walls) : null;
      return {
        x_start: finite(g.x_start, 0), x_end: finite(g.x_end, 0), tapered: g.tapered === true,
        ...(typeof g.shape === "string" ? { shape: g.shape } : {}),
        start: isObj(g.start) ? g.start : {}, end: isObj(g.end) ? g.end : {},
        ...(drawing ?? {}),
      };
    })
    : defaults.segments;
  const holes = Array.isArray(v.holes)
    ? v.holes.filter(isObj).map((h): WebHole => ({
      kind: h.kind === "rect" ? "rect" : "circle", x: finite(h.x, 0), y: finite(h.y, 0.1), diameter: finite(h.diameter, 0.05),
      length: finite(h.length, 0.1), height: finite(h.height, 0.05), count: Math.max(1, Math.round(finite(h.count, 1))), spacing: finite(h.spacing, 0),
    }))
    : defaults.holes;
  return {
    varies: typeof v.varies === "boolean" ? v.varies : defaults.varies,
    mode: v.mode === "segments" || v.mode === "taper" ? v.mode : defaults.mode,
    taperEnd: isObj(v.taperEnd) ? v.taperEnd : defaults.taperEnd,
    segments, holes,
  };
}

/** Profiles and drawn walls cannot taper: only constant segments. */
export const canTaper = (shape: string): boolean => shape !== "profile" && shape !== "thin_walled";

/** The main section's own dimensions (no shape or drawn walls), as a starting point for a span section. */
export function sectionDims(section: SectionValues): SectionDims {
  const { shape: _s, nodes: _n, walls: _w, ...dims } = section;
  return { ...dims };
}

/** Main section with `dims` laid over it. */
function withDims(main: SectionValues, dims: SectionDims, shape: string = main.shape): SectionValues {
  return { ...main, ...sectionDims({ ...dims, shape }), shape };
}

/** Shape of segment `g`: its own choice, or the main section's. */
export const segmentShape = (g: SpanSegment, mainShape: string): string => g.shape ?? mainShape;

/**
 * Nodes and walls of a custom (thin_walled) segment: segment 1 is the main section; the others use their own drawing, or
 * (none stored: an old link, a fresh segment) the main section's when it is drawn, else the default channel.
 */
export function segmentGeometry(s: StructuralState, k: number): ShearGeometry {
  const g = s.design.segments[k];
  if (k > 0 && g?.nodes && g.walls) return { nodes: g.nodes, walls: g.walls };
  return thinWalledGeometry(s.section);
}

const copyGeometry = (g: ShearGeometry): ShearGeometry => ({ nodes: g.nodes.map((n) => ({ ...n })), walls: g.walls.map((w) => ({ ...w })) });
/** `{ nodes, walls }` copies of a segment's own drawing, or nothing (for spreading into a copy of the segment). */
const ownDrawing = (g: SpanSegment): Partial<SpanSegment> => (g.nodes && g.walls ? copyGeometry({ nodes: g.nodes, walls: g.walls }) : {});

/**
 * Drawing a segment gets when its shape becomes "thin_walled": a copy of the nearest earlier custom section (the main
 * section counts as segment 1), else the nearest later one, else the default channel.
 */
export function nearestDrawing(s: StructuralState, k: number): ShearGeometry {
  const custom = (j: number) => (j === 0 ? s.section.shape : segmentShape(s.design.segments[j], s.section.shape)) === "thin_walled";
  const n = s.design.segments.length;
  for (let j = k - 1; j >= 0; j--) if (custom(j)) return copyGeometry(segmentGeometry(s, j));
  for (let j = k + 1; j < n; j++) if (custom(j)) return copyGeometry(segmentGeometry(s, j));
  return copyGeometry(shearPreset("channel"));
}

/** Tapered (`varies continuously`) only when the user chose it and the shape can taper; otherwise segments. */
export const designMode = (s: StructuralState): DesignMode => (s.design.mode === "taper" && canTaper(s.section.shape) ? "taper" : "segments");

/** span_sections of the tools: empty for a constant beam. */
export function spanSections(s: StructuralState): Record<string, unknown>[] {
  const d = s.design;
  if (!d.varies) return [];
  const main = sectionObject(s);
  if (designMode(s) === "taper") return [{ x_start: 0, x_end: s.beam.length, start: main, end: withDims(main, d.taperEnd) }];
  return d.segments.map((g, k) => {
    // segment 1 is the main section itself; only its taper end is its own
    if (k === 0) return { x_start: g.x_start, x_end: g.x_end, start: main, end: g.tapered && canTaper(main.shape) ? withDims(main, g.end) : null };
    const shape = segmentShape(g, main.shape);
    return {
      x_start: g.x_start, x_end: g.x_end,
      start: shape === "thin_walled" ? { ...withDims(main, g.start, shape), ...segmentGeometry(s, k) } : withDims(main, g.start, shape), // a drawn segment: its own nodes and walls
      end: g.tapered && canTaper(shape) ? withDims(main, g.end, shape) : null,
    };
  });
}

/** span_sections and web_holes, only when there are any (a constant beam without holes sends today's inputs). */
function designExtras(s: StructuralState): Record<string, unknown> {
  const span = spanSections(s);
  return { ...(span.length ? { span_sections: span } : {}), ...(s.design.holes.length ? { web_holes: s.design.holes } : {}) };
}

/** BeamGeometryInputs: section, materials, span, span sections and holes. */
export function beamGeometry(s: StructuralState): Record<string, unknown> {
  return { section: sectionObject(s), ...materialInputs(s), length: s.beam.length, ...designExtras(s) };
}

/** Inputs of structural.beam_design (property table at x). */
export function designInputs(s: StructuralState, x = 0): Record<string, unknown> {
  return { ...beamGeometry(s), x: Math.min(Math.max(x, 0), s.beam.length) };
}

/** Segments must run in order and cover 0 … L without gaps or overlaps; message or null. */
export function segmentError(segments: SpanSegment[], L: number): string | null {
  if (!segments.length) return "Add at least one segment.";
  const tol = 1e-9 * Math.max(1, Math.abs(L));
  for (let k = 0; k < segments.length; k++) {
    const g = segments[k];
    if (!(g.x_end > g.x_start)) return `Segment ${k + 1}: the end must lie after the start.`;
    if (k === 0 && Math.abs(g.x_start) > tol) return "The first segment must start at x = 0.";
    if (k > 0) {
      const prev = segments[k - 1].x_end;
      if (g.x_start > prev + tol) return `Gap between segments ${k} and ${k + 1}: segment ${k + 1} must start where segment ${k} ends.`;
      if (g.x_start < prev - tol) return `Segments ${k} and ${k + 1} overlap: segment ${k + 1} must start where segment ${k} ends.`;
    }
  }
  if (Math.abs(segments[segments.length - 1].x_end - L) > tol) return "The last segment must end at the span L.";
  return null;
}

/** Problems of the beam geometry the client can see (drawn section, segment coverage); message or null. */
export function designError(s: StructuralState): string | null {
  if (!(s.beam.length > 0)) return "The span L must be positive.";
  const custom = customSectionError(s.section);
  if (custom) return custom;
  if (!s.design.varies || designMode(s) !== "segments") return null;
  const covered = segmentError(s.design.segments, s.beam.length);
  if (covered) return covered;
  for (let k = 1; k < s.design.segments.length; k++) {
    if (segmentShape(s.design.segments[k], s.section.shape) !== "thin_walled") continue;
    const drawn = shearError(segmentGeometry(s, k));
    if (drawn) return `Segment ${k + 1}: ${drawn}`;
  }
  return null;
}

/** Segment 1 without its own shape, dimensions and drawing (they are the main section's). */
function asMainSegment(g: SpanSegment): SpanSegment {
  const { shape: _s, nodes: _n, walls: _w, ...rest } = g;
  return { ...rest, start: {} };
}

/**
 * Segment 1 is the main section. Links from before that rule gave segment 1 its own shape and dimensions over the main
 * section: when the segments are in use they become the main section (the beam stays the same), otherwise they are dropped.
 */
export function foldFirstSegment(section: SectionValues, design: DesignValues): { section: SectionValues; design: DesignValues } {
  const [g0, ...rest] = design.segments;
  if (!g0 || (g0.shape === undefined && !Object.keys(g0.start).length)) return { section, design };
  const active = design.varies && (design.mode === "segments" || !canTaper(section.shape));
  const shape = segmentShape(g0, section.shape);
  const own = shape === "thin_walled" && g0.nodes && g0.walls ? { nodes: g0.nodes, walls: g0.walls } : {}; // its own drawing, too
  return {
    section: active ? { ...withDims(section, g0.start, shape), ...own } : section,
    design: { ...design, segments: [asMainSegment(g0), ...rest] },
  };
}

/**
 * `n` (1 … 20) segments splitting 0 … L into equal lengths. Existing segments keep their shape, dimensions and taper by
 * index; new ones copy the last (segment 1 = the main section: its copy gets `mainDims`).
 */
export function resizeSegments(segments: SpanSegment[], n: number, L: number, mainDims: SectionDims): SpanSegment[] {
  const count = Math.min(20, Math.max(1, Math.round(Number.isFinite(n) ? n : 1)));
  const at = (x: number) => Number(x.toPrecision(12));
  const out: SpanSegment[] = [];
  for (let k = 0; k < count; k++) {
    let g = segments[k];
    if (!g) {
      const last = out[k - 1]; // undefined only for segment 1 of an empty list
      g = !last ? { x_start: 0, x_end: 0, tapered: false, start: {}, end: {} }
        : k - 1 === 0 ? { ...last, start: { ...mainDims }, end: last.tapered ? { ...mainDims, ...last.end } : { ...mainDims } }
          : { ...last, start: { ...last.start }, end: { ...last.end }, ...ownDrawing(last) };
    }
    out.push({ ...g, x_start: at((L * k) / count), x_end: at((L * (k + 1)) / count) });
  }
  out[0] = asMainSegment(out[0]);
  return out;
}

/** Segments with one more: the last one split at its middle (or one segment 0 … L when there are none). */
export function addSegment(segments: SpanSegment[], L: number, dims: SectionDims): SpanSegment[] {
  if (!segments.length) return [{ x_start: 0, x_end: L, tapered: false, start: { ...dims }, end: { ...dims } }];
  const last = segments[segments.length - 1];
  const mid = Number(((last.x_start + last.x_end) / 2).toPrecision(12));
  return [...segments.slice(0, -1), { ...last, x_end: mid }, { ...last, x_start: mid, start: { ...last.start }, end: { ...last.end }, ...ownDrawing(last) }];
}

/** Segments without number k; its neighbour takes over its length so the span stays covered. */
export function removeSegment(segments: SpanSegment[], k: number): SpanSegment[] {
  const out = segments.filter((_, j) => j !== k);
  if (!out.length) return out;
  const g = segments[k];
  if (k === 0) out[0] = { ...out[0], x_start: g.x_start };
  else out[k - 1] = { ...out[k - 1], x_end: g.x_end };
  return out;
}

/** What one segment (1 = the main section) is, resolved over the main section the way the tools get it. */
type SegmentSection = { shape: string; start: SectionDims; end: SectionDims; tapered: boolean; drawing: ShearGeometry | null };

function segmentSection(s: StructuralState, k: number): SegmentSection | null {
  const g = s.design.segments[k];
  const main = s.section;
  const shape = k === 0 ? main.shape : g ? segmentShape(g, main.shape) : null;
  if (shape === null) return null;
  const tapered = !!g?.tapered && canTaper(shape);
  return {
    shape, tapered,
    start: sectionDims({ ...main, ...(k > 0 && g ? g.start : {}), shape }),
    end: tapered && g ? sectionDims({ ...main, ...g.end, shape }) : {},
    drawing: shape === "thin_walled" ? copyGeometry(segmentGeometry(s, k)) : null,
  };
}

/**
 * State patch that gives segment `to` the section of segment `from` (0-based): shape, dimensions (start and end, tapered)
 * and, for a Custom cross section, nodes and walls with their materials; never x_start / x_end. Segment 1 is the main
 * section: copying into it writes `state.section` (and the taper end on the first segment), copying from it reads `state.section`.
 */
export function copySection(s: StructuralState, from: number, to: number): Partial<StructuralState> {
  const src = from === to ? null : segmentSection(s, from);
  const target = s.design.segments[to];
  if (!src || !target) return {};
  const { nodes: _n, walls: _w, ...rest } = target;
  const segment: SpanSegment = to === 0
    ? { ...rest, tapered: src.tapered, end: { ...src.end } } // its start stays empty: the main section is the start
    : { ...rest, shape: src.shape, tapered: src.tapered, start: { ...src.start }, end: { ...src.end }, ...(src.drawing ?? {}) };
  const design = { ...s.design, segments: s.design.segments.map((g, j) => (j === to ? segment : g)) };
  return to === 0 ? { section: { ...s.section, ...src.start, shape: src.shape, ...(src.drawing ?? {}) }, design } : { design };
}

// ---------------- section presets: one section (not the whole setup) saved in this browser ----------------

/** A saved section: shape and dimensions (nodes and walls for a Custom cross section) and the custom materials it uses. */
export type SectionPreset = { name: string; section: SectionValues; materials: CustomMaterial[] };

export const SECTION_PRESETS_KEY = "aa-section-presets";

/** The section of segment `k` (0 = the main section) as a preset; its materials are the custom ones its walls use (and the main material for the main section). */
export function sectionPresetOf(s: StructuralState, k: number, name: string): SectionPreset | null {
  const src = segmentSection(s, k);
  if (!src) return null;
  const used = new Set([...(k === 0 ? [s.material] : []), ...(src.drawing?.walls ?? []).map((w) => w.material ?? "")]);
  return {
    name: name.trim(),
    section: JSON.parse(JSON.stringify({ shape: src.shape, ...src.start, ...(src.drawing ?? {}) })),
    materials: JSON.parse(JSON.stringify(s.customMaterials.filter((m) => used.has(m.name)))),
  };
}

const sameMaterial = (a: CustomMaterial, b: CustomMaterial): boolean =>
  a.E === b.E && a.nu === b.nu && a.rho === b.rho && a.yield_strength === b.yield_strength && a.f_t === b.f_t && a.f_c === b.f_c;

/**
 * `incoming` materials added to `list`: the same name and values is reused; the same name with other values is added under
 * a free suffixed name ("Alu 2"; a suffixed copy with equal values from an earlier load is reused). `rename` maps each
 * incoming name to the name it has in the new list.
 */
export function mergeMaterials(list: CustomMaterial[], incoming: CustomMaterial[]): { list: CustomMaterial[]; rename: Record<string, string> } {
  const out = [...list];
  const rename: Record<string, string> = {};
  for (const m of incoming) {
    const family = new RegExp(`^${m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?$`);
    const same = out.find((x) => x.name === m.name && sameMaterial(x, m)) ?? out.find((x) => family.test(x.name) && sameMaterial(x, m));
    if (same) rename[m.name] = same.name;
    else if (!out.some((x) => x.name === m.name)) { out.push({ ...m }); rename[m.name] = m.name; }
    else {
      const name = freeMaterialName(out.map((x) => x.name), m.name);
      out.push({ ...m, name });
      rename[m.name] = name;
    }
  }
  return { list: out, rename };
}

/**
 * State patch that applies a section preset to segment `k` (0 = the main section, written to `state.section`): the preset's
 * custom materials are added to the list first (see mergeMaterials) and its walls follow any renaming. The preset is one
 * section: a taper of that segment is switched off.
 */
export function applySectionPreset(s: StructuralState, k: number, preset: SectionPreset): Partial<StructuralState> {
  const merged = mergeMaterials(s.customMaterials, preset.materials);
  const { shape } = preset.section;
  const dims = sectionDims(preset.section);
  const drawing = shape === "thin_walled" ? cleanDrawing(preset.section.nodes, preset.section.walls) : null;
  const walls = drawing?.walls.map((w) => (w.material && merged.rename[w.material] ? { ...w, material: merged.rename[w.material] } : { ...w }));
  const geometry = drawing && walls ? { nodes: drawing.nodes.map((n) => ({ ...n })), walls } : {};
  const patch: Partial<StructuralState> = merged.list.length !== s.customMaterials.length ? { customMaterials: merged.list } : {};
  const segments = s.design.segments;
  if (k === 0) {
    const design = segments.length ? { ...s.design, segments: segments.map((g, j) => (j === 0 ? { ...g, tapered: false, end: {} } : g)) } : s.design;
    return { ...patch, section: { ...s.section, ...dims, shape, ...geometry }, design };
  }
  if (!segments[k]) return patch;
  const { nodes: _n, walls: _w, ...rest } = segments[k];
  const segment: SpanSegment = { ...rest, shape, tapered: false, start: { ...dims }, end: {}, ...geometry };
  return { ...patch, design: { ...s.design, segments: segments.map((g, j) => (j === k ? segment : g)) } };
}

/** A stored section preset with malformed parts dropped; null when it has no name, no shape or (Custom cross section) no valid drawing. */
function cleanSectionPreset(v: unknown): SectionPreset | null {
  if (!isObj(v) || typeof v.name !== "string" || !v.name.trim() || !isObj(v.section) || typeof v.section.shape !== "string" || !v.section.shape) return null;
  const section: SectionValues = { shape: v.section.shape };
  for (const [key, val] of Object.entries(v.section)) {
    if (key === "shape" || key === "nodes" || key === "walls") continue;
    if ((typeof val === "number" && Number.isFinite(val)) || typeof val === "string") section[key] = val;
  }
  if (section.shape === "thin_walled") {
    const drawing = cleanDrawing(v.section.nodes, v.section.walls);
    if (!drawing) return null;
    Object.assign(section, drawing);
  }
  const materials: CustomMaterial[] = [];
  for (const m of Array.isArray(v.materials) ? v.materials : []) {
    if (!isObj(m) || typeof m.name !== "string" || !m.name.trim()) continue;
    const clean = normalizeCustomMaterial(m, DEFAULT_CUSTOM_MATERIAL);
    if (!materials.some((x) => x.name === clean.name)) materials.push(clean);
  }
  return { name: v.name.trim(), section, materials };
}

/**
 * Section presets from stored or imported JSON: a bare list (the stored form) or the setup presets' export file (its
 * `sectionPresets`; an old file without them gives an empty list). Malformed entries are skipped, a repeated name keeps
 * the last; null if it is not a list.
 */
export function parseSectionPresets(v: unknown): SectionPreset[] | null {
  let data = v;
  if (typeof v === "string") {
    try {
      data = JSON.parse(v);
    } catch {
      return null;
    }
  }
  const list = Array.isArray(data) ? data : isObj(data) ? (data.sectionPresets === undefined ? [] : data.sectionPresets) : null;
  if (!Array.isArray(list)) return null;
  let out: SectionPreset[] = [];
  for (const item of list) {
    const p = cleanSectionPreset(item);
    if (p) out = upsertSectionPreset(out, p);
  }
  return out;
}

/** The list with `preset` added, or replacing the one of the same name in place. */
export function upsertSectionPreset(list: SectionPreset[], preset: SectionPreset): SectionPreset[] {
  const i = list.findIndex((p) => p.name === preset.name);
  return i < 0 ? [...list, preset] : list.map((p, j) => (j === i ? preset : p));
}

/** Imported section presets merged into the list: an imported name replaces the existing one. */
export const mergeSectionPresets = (list: SectionPreset[], imported: SectionPreset[]): SectionPreset[] => imported.reduce(upsertSectionPreset, list);

export const deleteSectionPreset = (list: SectionPreset[], name: string): SectionPreset[] => list.filter((p) => p.name !== name);

/** Section presets saved in this browser (empty when there are none or they cannot be read). */
export function loadSectionPresets(): SectionPreset[] {
  try {
    const raw = localStorage.getItem(SECTION_PRESETS_KEY);
    return raw ? (parseSectionPresets(raw) ?? []) : [];
  } catch {
    return [];
  }
}

export function saveSectionPresets(list: SectionPreset[]): void {
  try {
    localStorage.setItem(SECTION_PRESETS_KEY, JSON.stringify(list));
  } catch {
    /* private mode: just not remembered */
  }
}

/** Linear interpolation of `ys` over ascending `xs` at x (clamped to the ends). */
export function interpAt(x: number, xs: number[], ys: number[]): number {
  if (!xs.length || xs.length !== ys.length) return NaN;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let k = 1;
  while (xs[k] < x) k++;
  const x0 = xs[k - 1];
  const x1 = xs[k];
  return x1 === x0 ? ys[k] : ys[k - 1] + ((ys[k] - ys[k - 1]) * (x - x0)) / (x1 - x0);
}

/**
 * Q3 of structural.shear_flow (+x3 down, on the positive cut face) from the beam_analysis shear force V at x.
 * beam_analysis: V from a left free body (V = R_A − loads left of the cut, V = dM/dx with sagging M positive), so the
 * force the right part exerts on the left part's positive face is V downward, i.e. +x3: Q3 = +V.
 */
export function beamShearQ3(x: number, xInternal: number[], shear: number[]): number {
  return interpAt(x, xInternal, shear);
}

/** The thin-walled model structural.shear_flow analysed (nodes_used [[x2, x3]], walls_used [[i, j, h]]); null if absent. */
export function parseUsedModel(fields: { name: string; value: unknown }[]): ShearGeometry | null {
  const f = Object.fromEntries(fields.map((x) => [x.name, x.value]));
  if (!Array.isArray(f.nodes_used) || !Array.isArray(f.walls_used) || !f.walls_used.length) return null;
  const nodes = (f.nodes_used as unknown[]).map((p) => (Array.isArray(p) ? { x2: numOr(p[0]), x3: numOr(p[1]) } : { x2: NaN, x3: NaN }));
  const walls = (f.walls_used as unknown[]).filter(Array.isArray)
    .map((w) => ({ i: numOr((w as unknown[])[0]), j: numOr((w as unknown[])[1]), h: numOr((w as unknown[])[2]), G: SHEAR_G }));
  return { nodes, walls };
}

// ---------------- presets: the beam design and its loading, saved in this browser ----------------

/** State parts a preset holds: tab 1 (section, materials, design along the span) and tab 2 (span, supports, loads). */
export const PRESET_PARTS = ["section", "material", "customMaterials", "beam", "design"] as const;
export type PresetPart = (typeof PRESET_PARTS)[number];
/** A named preset; `state` is stored as saved and normalised when it is loaded (see presetState). */
export type BeamPreset = { name: string; state: Record<string, unknown> };

const PRESETS_KEY = "aa-beam-presets";
const PRESET_FILE_KIND = "aa-beam-presets";

/** The preset parts of the state, as a plain copy. */
export function presetOf(s: StructuralState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(Object.fromEntries(PRESET_PARTS.map((k) => [k, s[k]]))));
}

const LOAD_KINDS: LoadKind[] = ["point", "udl", "moment"];

/** Beam values of a stored preset with the wrong types dropped (they fall back to the defaults). */
function cleanBeam(b: Record<string, unknown>): Partial<BeamValues> {
  const out: Partial<BeamValues> = {};
  if (typeof b.length === "number" && Number.isFinite(b.length)) out.length = b.length;
  if (SUPPORTS.includes(b.left_support as SupportKind)) out.left_support = b.left_support as SupportKind;
  if (SUPPORTS.includes(b.right_support as SupportKind)) out.right_support = b.right_support as SupportKind;
  if (b.theory === "EB" || b.theory === "TB") out.theory = b.theory;
  if (typeof b.n_elem === "number" && Number.isFinite(b.n_elem)) out.n_elem = Math.max(1, Math.round(b.n_elem));
  if (Array.isArray(b.loads)) {
    out.loads = b.loads.filter(isObj).filter((l) => LOAD_KINDS.includes(l.kind as LoadKind)).map((l) => ({
      kind: l.kind as LoadKind, value: finite(l.value, 0), x: finite(l.x, 0),
      x_end: typeof l.x_end === "number" && Number.isFinite(l.x_end) ? l.x_end : null,
    }));
  }
  return out;
}

/** The state parts a stored preset sets, laid over the page defaults; anything malformed falls back to the defaults. */
export function presetState(defaults: StructuralState, raw: unknown): Pick<StructuralState, PresetPart> {
  const r = isObj(raw) ? raw : {};
  const partial: Record<string, unknown> = {};
  if (isObj(r.section) && typeof r.section.shape === "string") partial.section = r.section;
  if (typeof r.material === "string") partial.material = r.material;
  if (Array.isArray(r.customMaterials)) partial.customMaterials = r.customMaterials;
  if (isObj(r.beam)) partial.beam = cleanBeam(r.beam);
  if (isObj(r.design)) partial.design = r.design;
  const m = mergeState(defaults, partial);
  return { section: m.section, material: m.material, customMaterials: m.customMaterials, beam: m.beam, design: m.design };
}

/** Presets from stored or imported JSON (the export file or a bare list); entries without a name or state are skipped, a repeated name keeps the last. Null if it is not a preset list. */
export function parsePresets(v: unknown): BeamPreset[] | null {
  let data = v;
  if (typeof v === "string") {
    try {
      data = JSON.parse(v);
    } catch {
      return null;
    }
  }
  const list = isObj(data) && Array.isArray(data.presets) ? data.presets : Array.isArray(data) ? data : null;
  if (!list) return null;
  let out: BeamPreset[] = [];
  for (const item of list) {
    if (!isObj(item) || typeof item.name !== "string" || !item.name.trim() || !isObj(item.state)) continue;
    out = upsertPreset(out, { name: item.name.trim(), state: item.state });
  }
  return out;
}

/** The export file (also the stored form). */
export function serializePresets(list: BeamPreset[], sectionPresets: SectionPreset[] = []): string {
  return JSON.stringify({ kind: PRESET_FILE_KIND, version: 1, presets: list, ...(sectionPresets.length ? { sectionPresets } : {}) }, null, 2);
}

/** The list with `preset` added, or replacing the one of the same name in place. */
export function upsertPreset(list: BeamPreset[], preset: BeamPreset): BeamPreset[] {
  const i = list.findIndex((p) => p.name === preset.name);
  return i < 0 ? [...list, preset] : list.map((p, j) => (j === i ? preset : p));
}

/** Imported presets merged into the list: an imported name replaces the existing one. */
export function mergePresets(list: BeamPreset[], imported: BeamPreset[]): BeamPreset[] {
  return imported.reduce(upsertPreset, list);
}

export const deletePreset = (list: BeamPreset[], name: string): BeamPreset[] => list.filter((p) => p.name !== name);

/** Presets saved in this browser (empty when there are none or they cannot be read). */
export function loadPresets(): BeamPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    return raw ? (parsePresets(raw) ?? []) : [];
  } catch {
    return [];
  }
}

export function savePresets(list: BeamPreset[]): void {
  try {
    localStorage.setItem(PRESETS_KEY, serializePresets(list));
  } catch {
    /* private mode: just not remembered */
  }
}
