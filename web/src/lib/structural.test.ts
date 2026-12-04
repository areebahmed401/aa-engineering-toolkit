import { describe, expect, it, vi } from "vitest";
import {
  addCustomMaterial, addNode, addWall, alphaHint, customNameError, customSectionError, DEFAULT_CUSTOM_MATERIAL, deleteCustomMaterial, hasRemovedShape, isComposite, loadCustomMaterials,
  parseStressParts, partStresses, renameCustomMaterial, saveCustomMaterials, sectionLabel, sectionMaterials, usedCustomNames, type CustomMaterial, type StressPart, alongWall, awayFrom, BEAM_TOOL, beamInputs, cleanNoise, clipLine, componentCount, declutter, defaultState, deleteNode, deleteWall, determinacy, drawnCellCount,
  fbdLayout, fitSection, flowDirection, flowLabelCandidates, flowPoint, flowRegions, flowScale, fromToolInputs, hasWall, hatchLines, leftNormal,
  loadErrors, makeView, maxAbs, mergeState, momentArc, moveNode, neutralAxis, nextFreeWall, nodeNear, outerNormal, parseShearResult, parseTorsionResult, SECTION_TOOL, sectionInputs,
  seriesValues, shapeMeta, SHEAR_PRESETS, SHEAR_TOOL, shearError, shearInputs, shearPreset, snapPoint, snapTo, stateDiff, stressAt,
  thinWalledGeometry, TORSION_TOOL, torqueLoadErrors, torsionError, torsionInputs, wallArrows, wallNear, wallStrokePx, wallThicknessPx, type BeamValues, type FbdFormat, type ShearGeometry,
} from "./structural";
import type { ToolSchema } from "./types";

const fmt: FbdFormat = { force: (n) => `${n} N`, udl: (n) => `${n} N/m`, moment: (n) => `${n} N·m`, length: (n) => `${n} m` };
const beam = (p: Partial<BeamValues> = {}): BeamValues => ({
  length: 4, left_support: "fixed", right_support: "pinned", theory: "EB", n_elem: 200,
  loads: [{ kind: "point", value: 10e3, x: 2, x_end: null }], ...p,
});

describe("determinacy", () => {
  it("matches static_determinacy for every support pair", () => {
    expect(determinacy("fixed", "free")).toMatchObject({ degree: 0, status: "determinate" });
    expect(determinacy("pinned", "roller")).toMatchObject({ degree: 0, status: "determinate" });
    expect(determinacy("fixed", "pinned")).toMatchObject({ degree: 1, status: "indeterminate" });
    expect(determinacy("fixed", "fixed")).toMatchObject({ degree: 2, status: "indeterminate" });
    expect(determinacy("pinned", "free")).toMatchObject({ degree: -1, status: "mechanism" });
    expect(determinacy("free", "free")).toMatchObject({ degree: -2, status: "mechanism" });
  });

  it("names the method the Python side will use", () => {
    expect(determinacy("pinned", "pinned").method).toMatch(/Equilibrium/);
    expect(determinacy("pinned", "pinned", "TB").method).toMatch(/Timoshenko/);
    expect(determinacy("fixed", "pinned").method).toMatch(/FEM/);
  });
});

describe("loads", () => {
  it("flags positions outside the span", () => {
    const b = beam({ loads: [
      { kind: "point", value: 1, x: 5, x_end: null },
      { kind: "udl", value: 1, x: 1, x_end: 0.5 },
      { kind: "udl", value: 1, x: 1, x_end: null },
    ] });
    expect(Object.keys(loadErrors(b))).toEqual(["0", "1"]);
  });
});

describe("state", () => {
  const sectionDefaults = { shape: "i_beam", width: 0.1, material: "Steel" };
  const beamDefaults = { section: { shape: "i_beam", width: 0.1 }, material: "Steel", ...beam() };
  const defaults = defaultState(sectionDefaults, beamDefaults);

  it("builds tool inputs from the shared state", () => {
    expect(sectionInputs(defaults)).toEqual({ shape: "i_beam", width: 0.1, material: "Steel", custom_materials: [DEFAULT_CUSTOM_MATERIAL] });
    expect(beamInputs(defaults)).toMatchObject({ section: { shape: "i_beam" }, material: "Steel", length: 4, left_support: "fixed" });
  });

  it("encodes only changes and merges them back", () => {
    const changed = { ...defaults, section: { ...defaults.section, width: 0.2 }, beam: { ...defaults.beam, length: 6 } };
    const diff = stateDiff(changed, defaults);
    expect(diff).toEqual({ section: { width: 0.2 }, beam: { length: 6 } });
    expect(mergeState(defaults, diff)).toEqual(changed);
    expect(stateDiff(defaults, defaults)).toEqual({});
  });

  it("converts old tool links", () => {
    expect(fromToolInputs(SECTION_TOOL, { shape: "circle", material: "Aluminium 6061-T6" }))
      .toEqual({ section: { shape: "circle" }, material: "Aluminium 6061-T6" });
    expect(fromToolInputs(BEAM_TOOL, { length: 3, section: { shape: "rectangle" } }))
      .toEqual({ section: { shape: "rectangle" }, beam: { length: 3 } });
    expect(fromToolInputs(BEAM_TOOL, {})).toEqual({});
  });

  it("keeps old section/beam URLs decoding the same and adds torsion defaults", () => {
    expect(defaults.torsion).toMatchObject({
      length: 1, position: 1, mode: "restrained", section_source: "library", left_support: "fixed", right_support: "free",
      loads: [{ x: 1, T: 200 }], m_t: 0,
    });
    expect(mergeState(defaults, { section: { width: 0.2 }, beam: { length: 6 } })).toEqual({
      ...defaults, section: { ...defaults.section, width: 0.2 }, beam: { ...defaults.beam, length: 6 },
    });
  });

  it("takes the default torque from the tool schema as a load at x = L", () => {
    const custom = defaultState(sectionDefaults, beamDefaults, { section: {}, material: "Steel", length: 3, torque: 10, position: 3, loads: [] });
    expect(custom.torsion.loads).toEqual([{ x: 3, T: 10 }]);
    expect(custom.torsion.mode).toBe("restrained");
  });

  it("round-trips torsion values (loads always travel with a change) and builds torsion inputs", () => {
    const changed = {
      ...defaults, material: "Aluminium 6061-T6",
      torsion: { ...defaults.torsion, length: 2, position: 1.5, mode: "free" as const, left_support: "fork" as const, right_support: "fork" as const, e3: 0.01 },
    };
    const diff = stateDiff(changed, defaults);
    expect(diff).toEqual({
      material: "Aluminium 6061-T6",
      torsion: { length: 2, position: 1.5, mode: "free", left_support: "fork", right_support: "fork", e3: 0.01, loads: [{ x: 1, T: 200 }] },
    });
    expect(mergeState(defaults, diff)).toEqual(changed);
    expect(torsionInputs(changed)).toEqual({
      section: defaults.section, material: "Aluminium 6061-T6", custom_materials: [DEFAULT_CUSTOM_MATERIAL], length: 2, position: 1.5, mode: "free", section_source: "library",
      left_support: "fork", right_support: "fork", loads: [{ x: 1, T: 200 }], m_t: 0, torque: 0, Q2: 0, Q3: 0, e2: 0, e3: 0.01,
    });
  });

  it("sends the drawn section (and eta3) only when it is the source, the off-centre force only in free mode", () => {
    const drawn = { ...defaults, torsion: { ...defaults.torsion, section_source: "drawn" as const, eta3: 1.2 } };
    const inputs = torsionInputs(drawn);
    expect(inputs).toMatchObject({ section_source: "drawn", eta3: 1.2, nodes: defaults.shear.nodes, walls: defaults.shear.walls });
    expect(inputs).not.toHaveProperty("section");
    expect(inputs).not.toHaveProperty("Q2");
    const lib = torsionInputs(defaults);
    expect(lib).not.toHaveProperty("nodes");
    expect(lib).not.toHaveProperty("eta3");
  });

  it("migrates an old { length, torque, position } link to a fixed-free restrained cantilever", () => {
    const merged = mergeState(defaults, { torsion: { length: 2, torque: 50, position: 1 } });
    expect(merged.torsion).toEqual({
      ...defaults.torsion, length: 2, position: 1, loads: [{ x: 2, T: 50 }], mode: "restrained", left_support: "fixed", right_support: "free",
    });
    expect(merged.torsion).not.toHaveProperty("torque");
    // only the length changed: the old default torque of 200 N·m sits at the new tip
    expect(mergeState(defaults, { torsion: { length: 3 } }).torsion.loads).toEqual([{ x: 3, T: 200 }]);
    // new links carry loads, so they are not migrated
    expect(mergeState(defaults, { torsion: { length: 3, loads: [{ x: 1, T: 5 }], mode: "free" } }).torsion)
      .toMatchObject({ length: 3, loads: [{ x: 1, T: 5 }], mode: "free", left_support: "fixed" });
  });

  it("converts old torsion links", () => {
    expect(fromToolInputs(TORSION_TOOL, { section: { shape: "c_beam" }, material: "Steel", length: 2, torque: 50 }))
      .toEqual({ section: { shape: "c_beam" }, material: "Steel", torsion: { length: 2, torque: 50 } });
    expect(fromToolInputs(TORSION_TOOL, {})).toEqual({});
  });

  it("checks position, supports and torque positions before calling Python", () => {
    const t = defaults.torsion;
    expect(torsionError(t)).toBeNull();
    expect(torsionError({ ...t, length: 2, position: 2 })).toBeNull();
    expect(torsionError({ ...t, length: 2, position: 2.5 })).toMatch(/within/);
    expect(torsionError({ ...t, length: 0, position: 0 })).toMatch(/positive/);
    expect(torsionError({ ...t, left_support: "free", right_support: "free" })).toMatch(/at least one end/i);
    expect(torsionError({ ...t, left_support: "free", right_support: "fork" })).toBeNull();
    expect(torsionError({ ...t, loads: [{ x: 0.5, T: 1 }, { x: 2, T: 1 }] })).toMatch(/Torque 2/);
    expect(torqueLoadErrors({ ...t, loads: [{ x: -1, T: 1 }, { x: 1, T: 1 }] })).toEqual({ 0: "Position must be within the length" });
    expect(torsionError({ ...t, section_source: "drawn" }, defaults.shear)).toBeNull();
    expect(torsionError({ ...t, section_source: "drawn" }, { nodes: [], walls: [] })).toMatch(/^Drawn section/);
    expect(torsionError(t, { nodes: [], walls: [] })).toBeNull(); // the drawn section only matters when it is the source
  });

  it("detects closed cells of a drawn section from the node/wall graph", () => {
    expect(drawnCellCount(shearPreset("channel"))).toBe(0);
    expect(drawnCellCount(shearPreset("closed_tube"))).toBe(1);
    expect(drawnCellCount(shearPreset("two_cell_box"))).toBe(2);
  });

  it("reads the torsion result and words alpha", () => {
    const r = parseTorsionResult([
      { name: "twist", value: 0.01 }, { name: "alpha", value: null }, { name: "mode", value: "free" }, { name: "note", value: "n" },
      { name: "steps", value: [{ label: "J_T", value: 1e-8, unit: "m^4" }, { label: "ω", value: null, unit: "m^2" }] },
    ] as { name: string; value: unknown }[]);
    expect(r.twist).toBe(0.01);
    expect(r.alpha).toBeNaN();
    expect(r).toMatchObject({ mode: "free", note: "n" });
    expect(r.steps[0]).toEqual({ label: "J_T", value: 1e-8, unit: "m^4" });
    expect(r.steps[1].value).toBeNaN();
    expect(alphaHint(0.5)).toMatch(/warping/);
    expect(alphaHint(20)).toMatch(/Saint-Venant/);
    expect(alphaHint(3)).toMatch(/both/);
    expect(alphaHint(NaN)).toBeNull();
  });

  it("reads shape fields from the schema hint", () => {
    const fields = { rectangle: [["width", "Width b"], ["height", "Height h"]], circle: [["radius", "Radius r"]] };
    const tool = { inputs: { properties: { shape: { enum: ["rectangle", "circle"], shape_fields: fields, shape_labels: { circle: "Circle" } } } } } as unknown as ToolSchema;
    expect(shapeMeta(tool)).toEqual({ shapes: ["rectangle", "circle"], fields, labels: { circle: "Circle" } });
    expect(shapeMeta(undefined)).toEqual({ shapes: [], fields: {}, labels: {} });
  });
});

describe("fbdLayout", () => {
  it("places loads along the beam and points arrows by sign", () => {
    const f = fbdLayout(beam({ loads: [
      { kind: "point", value: 10e3, x: 2, x_end: null },
      { kind: "point", value: -5e3, x: 4, x_end: null },
      { kind: "udl", value: 2e3, x: 0, x_end: 2 },
      { kind: "moment", value: -3e3, x: 1, x_end: null },
    ] }), fmt);
    const mid = (f.x0 + f.x1) / 2;
    expect(f.points[0].x).toBeCloseTo(mid);
    expect(f.points[0].yHead).toBeGreaterThan(f.points[0].yTail); // downward
    expect(f.points[1].yHead).toBeLessThan(f.points[1].yTail); // upward
    // the smaller load gets the shorter arrow
    expect(Math.abs(f.points[1].yHead - f.points[1].yTail)).toBeLessThan(Math.abs(f.points[0].yHead - f.points[0].yTail));
    expect(f.udls[0]).toMatchObject({ x1: f.x0, down: true });
    expect(f.udls[0].x2).toBeCloseTo(mid);
    expect(f.udls[0].arrows.length).toBeGreaterThan(2);
    expect(f.moments[0]).toMatchObject({ ccw: false, label: "3000 N·m" });
    expect(f.ticks.map((t) => t.label)).toEqual(["0 m", "1 m", "2 m", "4 m"]);
    expect(f.supports.map((s) => s.kind)).toEqual(["fixed", "pinned"]);
  });

  it("UDL with no end runs to the beam end; zero loads are skipped", () => {
    const f = fbdLayout(beam({ loads: [{ kind: "udl", value: 1, x: 1, x_end: null }, { kind: "point", value: 0, x: 1, x_end: null }] }), fmt);
    expect(f.udls[0].x2).toBe(f.x1);
    expect(f.points).toHaveLength(0);
  });

  it("draws reactions (up +) only once they are known", () => {
    expect(fbdLayout(beam(), fmt).reactions).toHaveLength(0);
    const f = fbdLayout(beam(), fmt, { Ay: 6875, MA: 3750, By: 3125, MB: null });
    expect(f.reactions).toHaveLength(2);
    expect(f.reactions.every((r) => r.yHead < r.yTail)).toBe(true);
    expect(f.reactions.map((r) => r.label)).toEqual(["6875 N", "3125 N"]);
    expect(f.reactionMoments).toEqual([expect.objectContaining({ x: f.x0, ccw: true })]);
  });
});

describe("geometry helpers", () => {
  it("momentArc ends where the arrowhead starts", () => {
    for (const ccw of [true, false]) {
      const { d, head } = momentArc(100, 100, 20, ccw);
      const [, ex, ey] = d.match(/ ([\d.]+) ([\d.]+)$/)!.map(Number);
      const dist = Math.hypot(head[1][0] - ex, head[1][1] - ey);
      expect(dist).toBeLessThan(10);
      expect(Math.hypot(ex - 100, ey - 100)).toBeCloseTo(20, 1);
    }
  });

  it("fitSection keeps the aspect ratio and flips y", () => {
    const { map } = fitSection([[[0, 0], [0.1, 0], [0.1, 0.2], [0, 0.2]]], 200, 200, 10);
    const [x0, y0] = map([0, 0]);
    const [x1, y1] = map([0.1, 0.2]);
    expect(y1).toBeLessThan(y0);
    expect((y0 - y1) / (x1 - x0)).toBeCloseTo(2);
  });
});

describe("stressAt", () => {
  const xs = [0, 1, 3];
  const top = [10, 20, -20];
  const bottom = [-10, -20, 20];
  it("returns the end values at and beyond the ends", () => {
    expect(stressAt(0, xs, top, bottom)).toEqual({ top: 10, bottom: -10 });
    expect(stressAt(-1, xs, top, bottom)).toEqual({ top: 10, bottom: -10 });
    expect(stressAt(3, xs, top, bottom)).toEqual({ top: -20, bottom: 20 });
    expect(stressAt(9, xs, top, bottom)).toEqual({ top: -20, bottom: 20 });
  });
  it("interpolates linearly between stations and keeps signs opposite", () => {
    expect(stressAt(0.5, xs, top, bottom)).toEqual({ top: 15, bottom: -15 });
    const m = stressAt(2, xs, top, bottom);
    expect(m.top).toBeCloseTo(0);
    expect(m.bottom).toBeCloseTo(0);
    expect(stressAt(2.5, xs, top, bottom).top).toBeLessThan(0);
  });
  it("copes with empty input", () => {
    expect(stressAt(1, [], [], []).top).toBeNaN();
  });
});

describe("shear flow: state and presets", () => {
  const sectionDefaults = { shape: "i_beam", material: "Steel" };
  const beamDefaults = { section: { shape: "i_beam" }, material: "Steel", ...beam() };
  const defaults = defaultState(sectionDefaults, beamDefaults);

  it("defaults to the Python channel and builds the tool inputs unchanged", () => {
    expect(defaults.shear.nodes).toEqual([{ x2: 0.05, x3: 0 }, { x2: 0, x3: 0 }, { x2: 0, x3: 0.1 }, { x2: 0.05, x3: 0.1 }]);
    expect(defaults.shear.walls).toEqual([{ i: 0, j: 1, h: 0.002, G: 81e9 }, { i: 1, j: 2, h: 0.002, G: 81e9 }, { i: 2, j: 3, h: 0.002, G: 81e9 }]);
    const { source: _s, x: _x, use_beam_shear: _u, ...drawn } = defaults.shear;
    expect(shearInputs(defaults)).toEqual(drawn); // the beam-source fields are not sent for a drawn section
    expect(defaults.shear).toMatchObject({ Q2: 0, Q3: 1000, Mt: 0, load_at_shear_centre: true });
  });

  it("round-trips shear changes through the share link and old tool links", () => {
    const box = shearPreset("closed_box");
    const changed = { ...defaults, shear: { ...defaults.shear, Q3: 500, load_at_shear_centre: false, a2: 0.02, walls: box.walls, nodes: box.nodes } };
    const diff = stateDiff(changed, defaults);
    expect(Object.keys(diff)).toEqual(["shear"]);
    expect(Object.keys(diff.shear as object).sort()).toEqual(["Q3", "a2", "load_at_shear_centre", "nodes", "walls"]);
    expect(mergeState(defaults, JSON.parse(JSON.stringify(diff)))).toEqual(changed);
    expect(stateDiff(defaults, defaults)).toEqual({});
    expect(fromToolInputs(SHEAR_TOOL, { Q3: 5 })).toEqual({ shear: { Q3: 5 } });
    expect(fromToolInputs(SHEAR_TOOL, {})).toEqual({});
  });

  it("presets are valid sections of the right topology and size", () => {
    for (const p of SHEAR_PRESETS) {
      const g = shearPreset(p.id);
      expect(shearError(g), p.id).toBeNull();
      const cells = g.walls.length - g.nodes.length + 1;
      expect(cells, p.id).toBe({ closed_box: 1, closed_tube: 1, two_cell_box: 2 }[p.id] ?? 0);
      const xs = g.nodes.map((n) => n.x2);
      const ys = g.nodes.map((n) => n.x3);
      const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      expect(ext, p.id).toBeGreaterThanOrEqual(0.05);
      expect(ext, p.id).toBeLessThanOrEqual(0.2);
      expect(g.walls.every((w) => w.h === 0.002 && w.G === 81e9)).toBe(true);
    }
    expect(shearPreset("slit_tube").walls).toHaveLength(24);
    expect(shearPreset("slit_tube").nodes).toHaveLength(25);
    expect(shearPreset("closed_tube").walls).toHaveLength(24);
  });
});

describe("shear flow: validation and editing", () => {
  const g = (): ShearGeometry => shearPreset("channel");
  const wall = (i: number, j: number, h = 0.002) => ({ i, j, h, G: 81e9 });

  it("reports the problems the tool would reject", () => {
    expect(shearError({ nodes: [{ x2: 0, x3: 0 }], walls: [] })).toMatch(/2 nodes/);
    expect(shearError({ ...g(), walls: [] })).toMatch(/at least one wall/);
    expect(shearError({ ...g(), walls: [wall(1, 1)] })).toMatch(/to itself/);
    expect(shearError({ ...g(), walls: [wall(0, 1), wall(1, 0)] })).toMatch(/duplicates wall 0/);
    expect(shearError({ ...g(), walls: [wall(0, 9)] })).toMatch(/out of range/);
    expect(shearError({ ...g(), walls: [wall(0, 1, 0), wall(1, 2), wall(2, 3)] })).toMatch(/thickness/);
    expect(shearError({ ...g(), walls: [wall(0, 1)] })).toMatch(/not connected/);
    expect(shearError(g())).toBeNull();
  });

  it("counts connected components", () => {
    expect(componentCount(4, [{ i: 0, j: 1 }, { i: 2, j: 3 }])).toBe(2);
    expect(componentCount(4, [{ i: 0, j: 1 }, { i: 1, j: 2 }, { i: 3, j: 2 }])).toBe(1);
  });

  it("snaps, finds nodes and walls, and refuses duplicate walls", () => {
    expect(snapTo(0.0123, 0.005)).toBe(0.01);
    expect(snapTo(0.0126, 0.005)).toBe(0.015);
    expect(snapPoint([0.0049, -0.0026], 0.005)).toEqual([0.005, -0.005]);
    const geo = g();
    expect(nodeNear(geo.nodes, [0.001, 0.001], 0.005)).toBe(1);
    expect(nodeNear(geo.nodes, [0.03, 0.03], 0.005)).toBe(-1);
    expect(wallNear(geo, [0, 0.05], 0.003)).toBe(1);
    expect(wallNear(geo, [0.03, 0.05], 0.003)).toBe(-1);
    expect(addWall(geo, 0, 1, 0.002)).toBe(geo);
    expect(addWall(geo, 1, 0, 0.002)).toBe(geo);
    expect(addWall(geo, 2, 2, 0.002)).toBe(geo);
    expect(addWall(geo, 0, 3, 0.003).walls[3]).toEqual({ i: 0, j: 3, h: 0.003, G: 81e9 });
    expect(hasWall(geo, 3, 2)).toBe(true);
    expect(nextFreeWall(geo)).toEqual([0, 2]);
    expect(nextFreeWall({ nodes: [{ x2: 0, x3: 0 }, { x2: 1, x3: 0 }], walls: [wall(0, 1)] })).toBeNull();
  });

  it("deleting a node removes its walls and reindexes the rest", () => {
    const out = deleteNode(g(), 1);
    expect(out.nodes).toHaveLength(3);
    expect(out.walls).toEqual([wall(1, 2)]);
    expect(deleteWall(g(), 0).walls.map((w) => w.i)).toEqual([1, 2]);
    expect(addNode(g(), [0.1, 0.1]).index).toBe(4);
    expect(moveNode(g(), 0, [0.01, 0.02]).nodes[0]).toEqual({ x2: 0.01, x3: 0.02 });
  });
});

describe("shear flow: plot geometry", () => {
  it("left normal follows the screen: a wall pointing right has its left side up (negative x3)", () => {
    expect(leftNormal([0, 0], [1, 0])).toEqual([0, -1]);
    const down = leftNormal([0, 0], [0, 2]);
    expect(down[0]).toBeCloseTo(1);
    expect(down[1]).toBeCloseTo(0);
  });

  it("scales the largest flow to 15 % of the extent", () => {
    expect(flowScale(200, 0.1)).toBeCloseTo(0.015 / 200);
    expect(flowScale(0, 0.1)).toBe(0);
  });

  it("offsets the |t| curve by k·|t| along the given normal and splits the diagram at sign changes", () => {
    const x2 = [0, 1, 2, 3, 4];
    const x3 = [0, 0, 0, 0, 0];
    const up: [number, number] = [0, -1];
    const same = flowRegions(x2, x3, [0, 1, 2, 1, 0], 0.1, up);
    expect(same).toHaveLength(1);
    expect(same[0].positive).toBe(true);
    expect(Math.min(...same[0].points.map((p) => p[1]))).toBeCloseTo(-0.2);
    // negative t is drawn on the same side (magnitude), only the sign flag differs
    const neg = flowRegions(x2, x3, [0, -1, -2, -1, 0], 0.1, up);
    expect(neg[0].positive).toBe(false);
    expect(Math.min(...neg[0].points.map((p) => p[1]))).toBeCloseTo(-0.2);
    expect(Math.max(...neg[0].points.map((p) => p[1]))).toBeCloseTo(0);
    const split = flowRegions(x2, x3, [-1, -1, 0, 1, 1], 0.1, up);
    expect(split.map((r) => r.positive)).toEqual([false, true]);
    expect(flowRegions(x2, x3, [1, 1, 1, 1, 1], 0, up)).toEqual([]);
    expect(flowPoint(x2, x3, [0, 0, -2, 0, 0], 0.1, 2, up)).toEqual([2, -0.2]);
  });

  it("butterfly: a wall where t changes sign gives two lobes on the same (outer) side", () => {
    const down: [number, number] = [0, 1];
    const cross = flowRegions([0, 2], [0, 0], [1, -1], 0.1, down);
    expect(cross.map((r) => r.positive)).toEqual([true, false]);
    expect(cross[0].points.some((p) => Math.abs(p[0] - 1) < 1e-12 && p[1] === 0)).toBe(true);
    for (const r of cross) {
      expect(Math.min(...r.points.map((p) => p[1]))).toBeGreaterThanOrEqual(0);
      expect(Math.max(...r.points.map((p) => p[1]))).toBeGreaterThan(0);
    }
  });

  it("outer normal points away from the centroid, with the stated fallbacks for walls through S", () => {
    // channel (open to the right), centroid right of the web, mid-height
    const S: [number, number] = [0.0125, 0.05];
    const web = outerNormal([0, 0], [0, 0.1], S, 0.1);
    expect(web[0]).toBeCloseTo(-1); // diagram left of the web
    expect(web[1]).toBeCloseTo(0);
    const top = outerNormal([0.05, 0], [0, 0], S, 0.1); // drawn right to left: the left normal would point down
    expect(top[1]).toBeCloseTo(-1); // above the top flange
    const bottom = outerNormal([0, 0.1], [0.05, 0.1], S, 0.1);
    expect(bottom[1]).toBeCloseTo(1); // below the bottom flange
    // I-section web through S: right (whichever way it is drawn); horizontal wall through S: down
    expect(outerNormal([0.05, 0], [0.05, 0.2], [0.05, 0.1], 0.2)[0]).toBeCloseTo(1);
    expect(outerNormal([0.05, 0.2], [0.05, 0], [0.05, 0.1], 0.2)[0]).toBeCloseTo(1);
    expect(outerNormal([0.1, 0.1], [0, 0.1], [0.05, 0.1], 0.2)[1]).toBeCloseTo(1);
    expect(outerNormal([0, 0.1], [0.1, 0.1], [0.05, 0.1], 0.2)[1]).toBeCloseTo(1);
    // closed box: all four walls outward whatever their drawing direction
    const box = shearPreset("closed_box");
    const c: [number, number] = [50, 30].map((v) => v / 1000) as [number, number];
    const ps = box.nodes.map((n): [number, number] => [n.x2, n.x3]);
    for (const w of box.walls) {
      const a = ps[w.i];
      const b = ps[w.j];
      const n = outerNormal(a, b, c, 0.1);
      expect(n[0] * ((a[0] + b[0]) / 2 - c[0]) + n[1] * ((a[1] + b[1]) / 2 - c[1])).toBeGreaterThan(0);
    }
  });

  it("hatch lines are perpendicular to the wall, evenly spaced, at least six, and skip zero flow", () => {
    const x2 = [0, 0.05, 0.1];
    const x3 = [0, 0, 0];
    const lines = hatchLines(x2, x3, [0, 2, 0], 0.01, [0, -1], 0.004);
    expect(lines.length).toBeGreaterThanOrEqual(6);
    const xsAt = lines.map((l) => l[0][0]);
    const step = xsAt[2] - xsAt[1];
    xsAt.slice(1).forEach((x, i) => expect(x - xsAt[i]).toBeCloseTo(step, 9));
    for (const [a, b] of lines) {
      expect(b[0]).toBeCloseTo(a[0]);
      expect(b[1]).toBeLessThan(a[1]); // outer side is up
    }
    expect(hatchLines(x2, x3, [0, 0, 0], 0.01, [0, -1], 0.004)).toEqual([]);
    expect(hatchLines(x2, x3, [1, 1, 1], 0, [0, -1], 0.004)).toEqual([]);
    expect(hatchLines([0, 0.001], [0, 0], [1, 1], 0.01, [0, -1], 0.5)).toHaveLength(6); // short wall: still six
  });

  it("interpolates along a wall by arc length", () => {
    const m = alongWall([0, 1, 3], [0, 0, 0], [0, 2, 6], 0.5);
    expect(m.p[0]).toBeCloseTo(1.5);
    expect(m.t).toBeCloseTo(3);
    expect(alongWall([0, 4], [0, 0], [1, 3], 0).t).toBe(1);
    expect(alongWall([0, 4], [0, 0], [1, 3], 1).p).toEqual([4, 0]);
  });

  it("arrows follow the sign of t times the wall direction, three per loaded wall", () => {
    expect(flowDirection([0, 0], [2, 0], 5)).toEqual([1, 0]);
    expect(flowDirection([0, 0], [2, 0], -5)).toEqual([-1, 0]);
    expect(flowDirection([0, 0], [0, 3], -1)[1]).toBe(-1);
    const x2 = [0, 1, 2];
    const x3 = [0, 0, 0];
    const pos = wallArrows(x2, x3, [1, 1, 1], 1);
    expect(pos.map((a) => a.at[0])).toEqual([0.5, 1, 1.5]);
    expect(pos.every((a) => a.dir[0] === 1 && a.dir[1] === 0)).toBe(true);
    const neg = wallArrows(x2, x3, [-1, -1, -1], 1);
    expect(neg).toHaveLength(3);
    expect(neg.every((a) => a.dir[0] === -1)).toBe(true);
    // t changes sign along the wall: the arrows flip with it; the one at t = 0 is skipped
    const mixed = wallArrows(x2, x3, [1, 0, -1], 1);
    expect(mixed.map((a) => a.dir[0])).toEqual([1, -1]);
    expect(wallArrows(x2, x3, [0, 0, 0], 1)).toEqual([]);
    expect(wallArrows(x2, x3, [0.01, 0.01, 0.01], 1)).toEqual([]);
  });

  it("neutral axis: horizontal for vertical load, vertical for horizontal load, tilted for an unsymmetric section", () => {
    // symmetric I-section (J23 = 0)
    const v = neutralAxis(2e-5, 1e-6, 0, 0, 1000);
    expect(v?.[0]).toBeCloseTo(1);
    expect(v?.[1]).toBeCloseTo(0);
    const h = neutralAxis(2e-5, 1e-6, 0, 500, 0);
    expect(h?.[0]).toBeCloseTo(0);
    expect(Math.abs(h?.[1] ?? 0)).toBeCloseTo(1);
    expect(neutralAxis(2e-5, 1e-6, 0, 0, 0)).toBeNull();
    // Z-section: J23 ≠ 0 tilts the axis away from the horizontal for a vertical load
    const tilt = neutralAxis(2e-5, 1e-6, 4e-6, 0, 1000);
    expect(tilt?.[0]).toBeGreaterThan(0);
    expect(Math.abs(tilt?.[1] ?? 0)).toBeGreaterThan(0.05);
    expect(Math.hypot(...(tilt as [number, number]))).toBeCloseTo(1);
  });

  it("clips a line to the section box, keeps labels off the markers and sets the wall thickness", () => {
    const [a, b] = clipLine([0.05, 0.1], [1, 0], [0, 0, 0.1, 0.2], 0.01);
    expect(a[0]).toBeCloseTo(-0.01);
    expect(b[0]).toBeCloseTo(0.11);
    const [c, d] = clipLine([0.05, 0.1], [0, 1], [0, 0, 0.1, 0.2], 0);
    expect(c[1]).toBeCloseTo(0);
    expect(d[1]).toBeCloseTo(0.2);
    const kept = awayFrom([{ x: 0, y: 0 }, { x: 30, y: 0 }], [[2, 0]], 10);
    expect(kept).toEqual([{ x: 30, y: 0 }]);
    expect(wallThicknessPx(0.002, 1000)).toBe(6);
    expect(wallThicknessPx(0.002, 10000)).toBe(20);
  });

  it("labels the extreme and the ends, skipping values under 5 % of the maximum", () => {
    const c = flowLabelCandidates([[0, 1, 2, 1, 0], [-100, -50, 1, 30, 100]], 100);
    expect(c.map((x) => [x.wall, x.index, x.priority])).toEqual([[1, 0, 1], [1, 4, 1]]);
    const w = flowLabelCandidates([[0, 40, 90, 40, 0]], 100);
    expect(w.map((x) => [x.index, x.priority])).toEqual([[2, 0]]);
  });

  it("declutter keeps the first of any two labels that are too close", () => {
    const kept = declutter([{ x: 0, y: 0, id: "a" }, { x: 10, y: 0, id: "b" }, { x: 50, y: 0, id: "c" }], 30);
    expect(kept.map((k) => k.id)).toEqual(["a", "c"]);
  });

  it("view maps the points into the box and back, x3 pointing down", () => {
    const view = makeView([[0, 0], [0.2, 0.1]], 400, 300, 20);
    const [x, y] = view.toPx([0.1, 0.05]);
    expect(x).toBeCloseTo(200);
    expect(y).toBeCloseTo(150);
    const [a, b] = view.toWorld(view.toPx([0.03, 0.07]));
    expect(a).toBeCloseTo(0.03);
    expect(b).toBeCloseTo(0.07);
    expect(view.toPx([0.2, 0.1])[1]).toBeGreaterThan(view.toPx([0, 0])[1]);
    expect(wallStrokePx(0.002, 1000)).toBe(1.5);
    expect(wallStrokePx(0.002, 10000)).toBe(8);
  });

  it("cleans float noise and parses the tool result", () => {
    expect(cleanNoise(1e-20, 1)).toBe(0);
    expect(Object.is(cleanNoise(-0, 1), 0)).toBe(true);
    expect(cleanNoise(3, 1)).toBe(3);
    const wall = { wall: 0, i: 0, j: 1, h: 0.002, G: 81e9, length: 1, s: [0, 1], x2: [0, 1], x3: [0, 0],
      t_cut: [0, 4], t0: [1, 1], t_torque: [0, 0], t_total: [1, 5], tau: [500, 2500] };
    const r = parseShearResult([
      { name: "walls", value: [wall] }, { name: "steps", value: [{ label: "J22", value: 2, unit: "m^4" }] },
      { name: "A", value: 3 }, { name: "tau_torsion_open", value: null }, { name: "note", value: "x" }, { name: "cut_walls", value: [0] },
    ])!;
    expect(r.A).toBe(3);
    expect(r.tau_torsion_open).toBeNaN();
    expect(r.cut_walls).toEqual([0]);
    expect(r.steps[0].unit).toBe("m^4");
    expect(parseShearResult([{ name: "A", value: 1 }])).toBeNull();
    expect(seriesValues(r.walls, "t_total", "t")).toEqual([[1, 5]]);
    expect(seriesValues(r.walls, "t_total", "tau")).toEqual([[500, 2500]]);
    expect(maxAbs(seriesValues(r.walls, "t_cut", "t"))).toBe(4);
  });
});

describe("named custom materials", () => {
  const defaults = defaultState({ shape: "i_beam", material: "Steel" }, { section: { shape: "i_beam" }, material: "Steel", ...beam() });
  const alu: CustomMaterial = { name: "Alu", E: 70e9, nu: 0.33, rho: 2700, yield_strength: 250e6, f_t: null, f_c: 150e6 };
  const channel = shearPreset("channel");
  const walled = (walls = channel.walls) => ({ ...defaults, section: { ...defaults.section, shape: "thin_walled", nodes: channel.nodes, walls } });

  it("starts with one custom material named Custom and always sends the whole list", () => {
    expect(defaults.customMaterials).toEqual([DEFAULT_CUSTOM_MATERIAL]);
    const s = { ...defaults, customMaterials: [DEFAULT_CUSTOM_MATERIAL, alu] };
    for (const inputs of [sectionInputs(s), beamInputs(s), torsionInputs(s)]) {
      expect(inputs).toMatchObject({ material: "Steel", custom_materials: [DEFAULT_CUSTOM_MATERIAL, alu] });
      expect(inputs).not.toHaveProperty("custom_material");
    }
  });

  it("keeps the list out of the link unless the section uses a custom material, then sends all of it", () => {
    const s = { ...defaults, customMaterials: [DEFAULT_CUSTOM_MATERIAL, alu] };
    expect(stateDiff(s, defaults)).toEqual({});
    expect(usedCustomNames(s)).toEqual([]);
    const main = { ...s, material: "Alu" };
    expect(stateDiff(main, defaults)).toEqual({ material: "Alu", customMaterials: s.customMaterials });
    expect(mergeState(defaults, stateDiff(main, defaults))).toEqual(main);
    // a wall's material counts too (only for the Custom cross section)
    const walls = channel.walls.map((w, k) => (k === 1 ? { ...w, material: "Alu" } : w));
    const w = { ...walled(walls), customMaterials: s.customMaterials };
    expect(usedCustomNames(w)).toEqual(["Alu"]);
    expect(stateDiff(w, defaults)).toMatchObject({ customMaterials: s.customMaterials });
    expect(usedCustomNames({ ...w, section: { ...w.section, shape: "i_beam" } })).toEqual([]);
  });

  it("lists the materials of the Custom cross section, main material first used", () => {
    expect(sectionMaterials(defaults)).toEqual(["Steel"]);
    expect(sectionMaterials(walled())).toEqual(["Steel"]);
    const walls = channel.walls.map((w, k) => (k === 1 ? { ...w, material: "Alu" } : w));
    expect(sectionMaterials(walled(walls))).toEqual(["Steel", "Alu"]);
    expect(sectionMaterials(walled(walls.map((w) => ({ ...w, material: "Alu" }))))).toEqual(["Alu"]);
    expect(sectionMaterials({ ...walled(walls), section: { ...walled(walls).section, shape: "i_beam" } })).toEqual(["Steel"]);
  });

  it("names new materials Custom 2, Custom 3, … and checks names", () => {
    const one = [DEFAULT_CUSTOM_MATERIAL];
    const two = addCustomMaterial(one);
    expect(two.name).toBe("Custom 2");
    expect(two.list).toEqual([DEFAULT_CUSTOM_MATERIAL, { ...DEFAULT_CUSTOM_MATERIAL, name: "Custom 2" }]);
    expect(addCustomMaterial(two.list).name).toBe("Custom 3");
    expect(addCustomMaterial([{ ...DEFAULT_CUSTOM_MATERIAL, name: "Custom 2" }]).name).toBe("Custom");
    expect(customNameError("", two.list, "Custom")).toMatch(/required/);
    expect(customNameError("Custom 2", two.list, "Custom")).toMatch(/already/);
    expect(customNameError("Custom", two.list, "Custom")).toBeNull();
    expect(customNameError("Steel", two.list, "Custom", ["Steel"])).toMatch(/already/);
    expect(customNameError("Alu", two.list, "Custom")).toBeNull();
  });

  it("renames a material in the list, the main material and the walls", () => {
    const walls = channel.walls.map((w, k) => (k === 1 ? { ...w, material: "Alu" } : w));
    const s = { ...walled(walls), material: "Alu", customMaterials: [DEFAULT_CUSTOM_MATERIAL, alu] };
    const r = renameCustomMaterial(s, "Alu", "Zinc");
    expect(r.customMaterials?.map((m) => m.name)).toEqual(["Custom", "Zinc"]);
    expect(r.material).toBe("Zinc");
    expect((r.section?.walls as { material?: string }[])[1].material).toBe("Zinc");
    expect((r.section?.walls as { material?: string }[])[0]).toBe(walls[0]); // untouched walls are not copied
    expect(renameCustomMaterial(s, "Alu", "Alu")).toEqual({});
  });

  it("deletes a material: walls fall back to the main material, the main to the fallback; the last one stays", () => {
    const walls = channel.walls.map((w, k) => (k === 1 ? { ...w, material: "Alu" } : w));
    const s = { ...walled(walls), material: "Alu", customMaterials: [DEFAULT_CUSTOM_MATERIAL, alu] };
    const r = deleteCustomMaterial(s, "Alu", "Steel");
    expect(r.customMaterials).toEqual([DEFAULT_CUSTOM_MATERIAL]);
    expect(r.material).toBe("Steel");
    expect((r.section?.walls as { material?: string }[])[1].material).toBe("");
    expect(deleteCustomMaterial({ ...s, customMaterials: [alu] }, "Alu", "Steel")).toEqual({});
  });

  it("reads schema defaults and ignores malformed values", () => {
    const fromSchema = defaultState({ shape: "i_beam", custom_materials: [{ name: "Foam", E: 1e9, nu: 0.2, rho: 100, yield_strength: 1e6, f_t: null, f_c: 2e6 }] },
      { section: {}, material: "Steel" });
    expect(fromSchema.customMaterials).toEqual([{ name: "Foam", E: 1e9, nu: 0.2, rho: 100, yield_strength: 1e6, f_t: null, f_c: 2e6 }]);
    expect(mergeState(defaults, { customMaterials: [{ name: "A", E: "x", rho: 1, f_t: -5 }, { name: "A" }] }).customMaterials)
      .toEqual([{ ...DEFAULT_CUSTOM_MATERIAL, name: "A", rho: 1 }, { ...DEFAULT_CUSTOM_MATERIAL, name: "A 2" }]);
    expect(mergeState(defaults, { customMaterials: [] }).customMaterials).toEqual(defaults.customMaterials);
  });

  it("turns an old single custom material into the entry Custom", () => {
    expect(mergeState(defaults, { material: "Custom", customMaterial: { E: 70e9, rho: 2700 } }).customMaterials)
      .toEqual([{ ...DEFAULT_CUSTOM_MATERIAL, E: 70e9, rho: 2700 }]);
    expect(fromToolInputs(SECTION_TOOL, { shape: "i_beam", material: "Custom", custom_material: { rho: 1 } }))
      .toEqual({ section: { shape: "i_beam" }, material: "Custom", customMaterial: { rho: 1 } });
    expect(fromToolInputs(BEAM_TOOL, { material: "Alu", custom_materials: [alu], length: 2 }))
      .toEqual({ material: "Alu", customMaterials: [alu], beam: { length: 2 } });
  });

  it("falls back to the default section for the removed drawn polygon and says so", () => {
    const old = { section: { shape: "custom", points: [{ z: 0, y: 0 }], holes: [] }, material: "Aluminium" };
    expect(hasRemovedShape(old)).toBe(true);
    expect(hasRemovedShape({ section: { shape: "i_beam" } })).toBe(false);
    expect(hasRemovedShape({})).toBe(false);
    const merged = mergeState(defaults, old);
    expect(merged.section).toEqual(defaults.section);
    expect(merged.material).toBe("Aluminium");
    expect(mergeState(defaults, { section: { shape: "i_beam", points: [], holes: [] } }).section).toEqual(defaults.section);
  });

  it("labels the Custom cross section", () => {
    expect(sectionLabel({ shape: "thin_walled" })).toBe("custom cross section");
    expect(sectionLabel({ shape: "profile", profile: "IPE 200" })).toBe("IPE 200");
    expect(sectionLabel({ shape: "i_beam" })).toBe("i beam");
  });

  it("reads and writes the custom list from localStorage, migrating the old single material", () => {
    const store: Record<string, string> = {};
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
    try {
      expect(loadCustomMaterials()).toBeNull();
      store["aa-custom-material"] = JSON.stringify({ E: 70e9, nu: 0.3, rho: 2700, yield_strength: 250e6 });
      expect(loadCustomMaterials()).toEqual([{ ...DEFAULT_CUSTOM_MATERIAL, E: 70e9, rho: 2700, yield_strength: 250e6 }]);
      saveCustomMaterials([DEFAULT_CUSTOM_MATERIAL, alu]);
      expect(loadCustomMaterials()).toEqual([DEFAULT_CUSTOM_MATERIAL, alu]);
      store["aa-custom-materials"] = "not json";
      expect(loadCustomMaterials()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("bending stress per material part", () => {
  const parts: StressPart[] = [
    { name: "wall 0 (Steel)", material: "Steel", n: 1, y_min: 0.099, y_max: 0.1, f_t: 235e6, f_c: 235e6 },
    { name: "wall 1 (Alu)", material: "Alu", n: 1 / 3, y_min: 0, y_max: 0.1, f_t: 250e6, f_c: 150e6 },
  ];

  it("parses the result parts and treats a missing strength as NaN", () => {
    const p = parseStressParts([{ name: "a", material: "Steel", n: 1, y_min: 0, y_max: 0.1, f_t: 235e6, f_c: null }, null, "x"]);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ name: "a", material: "Steel", n: 1, f_t: 235e6 });
    expect(p[0].f_c).toBeNaN();
    expect(parseStressParts(undefined)).toEqual([]);
  });

  it("is composite only with more than one material", () => {
    expect(isComposite(parts)).toBe(true);
    expect(isComposite([parts[0], { ...parts[0], name: "wall 2 (Steel)" }])).toBe(false);
    expect(isComposite([])).toBe(false);
  });

  it("scales the stress of each part by its modular ratio around the neutral axis", () => {
    // neutral axis at 0.05 m; the top fibre (0.1 m, steel, n = 1) carries 100 MPa compression
    const rows = partStresses(parts, -100e6, 0.05);
    expect(rows[0].top).toBeCloseTo(-100e6);
    expect(rows[0].bottom).toBeCloseTo(-100e6 * (0.05 - 0.099) / (0.05 - 0.1));
    // the web's own top fibre is at the same height but carries only 1/3 of the stress: the jump at the material boundary
    expect(rows[1].top).toBeCloseTo(-100e6 / 3);
    expect(rows[1].bottom).toBeCloseTo(100e6 / 3);
    expect(partStresses([], 1, 0)).toEqual([]);
    expect(partStresses(parts, 5, 0.1)[0].top).toBe(0); // neutral axis at the top fibre: no stress to scale from
  });
});

describe("drawn walls section (shape thin_walled)", () => {
  const channel = shearPreset("channel");
  const defaults = defaultState({ shape: "i_beam", material: "Steel" }, { section: { shape: "i_beam" }, material: "Steel", ...beam() });
  const walled = { ...defaults, section: { ...defaults.section, shape: "thin_walled", nodes: channel.nodes, walls: channel.walls } };

  it("falls back to the channel and always sends nodes and walls for the drawn-walls shape", () => {
    const bare = { ...defaults, section: { ...defaults.section, shape: "thin_walled" } };
    expect(thinWalledGeometry(bare.section)).toEqual(channel);
    expect(sectionInputs(bare)).toMatchObject({ shape: "thin_walled", nodes: channel.nodes, walls: channel.walls });
    expect(beamInputs(walled).section).toMatchObject({ shape: "thin_walled", nodes: channel.nodes, walls: channel.walls });
    expect(torsionInputs(walled).section).toMatchObject({ shape: "thin_walled", nodes: channel.nodes });
    expect(sectionInputs(defaults)).not.toHaveProperty("nodes");
  });

  it("round-trips edited walls through the URL diff", () => {
    const walls = channel.walls.map((w, k) => (k === 1 ? { ...w, h: 0.004 } : w));
    const edited = { ...walled, section: { ...walled.section, walls } };
    const diff = stateDiff(edited, defaults);
    expect(diff).toMatchObject({ section: { shape: "thin_walled", walls } });
    expect(mergeState(defaults, diff)).toEqual(edited);
  });

  it("blocks sections without a wall, with bad indices or disconnected", () => {
    expect(customSectionError(walled.section)).toBeNull();
    expect(customSectionError({ ...walled.section, walls: [] })).toMatch(/at least one wall/);
    expect(customSectionError({ ...walled.section, walls: [{ i: 0, j: 9, h: 0.002, G: 81e9 }] })).toMatch(/out of range/);
    expect(customSectionError({ ...walled.section, walls: [{ ...channel.walls[0], h: 0 }] })).toMatch(/thickness/);
  });

  it("lets the torsion tab use the drawn walls from the library source", () => {
    const t = defaults.torsion;
    expect(torsionError(t, undefined, "thin_walled", walled.section)).toBeNull();
    expect(torsionError(t, undefined, "thin_walled", { ...walled.section, walls: [] })).toMatch(/^Custom cross section \(tab 1\)/);
  });
});
