import { describe, expect, it } from "vitest";
import {
  addSegment, beamGeometry, beamInputs, beamShearQ3, defaultState, deleteCustomMaterial, deletePreset, designError, designInputs, interpAt, mergePresets,
  mergeState, nearestDrawing, parsePresets, parseUsedModel, presetOf, presetState, removeSegment, renameCustomMaterial, resizeSegments, segmentError,
  serializePresets, shearInputs, shearPreset, spanSections, stateDiff, upsertPreset, usedCustomNames, type BeamValues, type SpanSegment, type StructuralState,
} from "./structural";

const beam = (p: Partial<BeamValues> = {}): BeamValues => ({
  length: 4, left_support: "fixed", right_support: "pinned", theory: "EB", n_elem: 200,
  loads: [{ kind: "point", value: 10e3, x: 2, x_end: null }], ...p,
});
const section = { shape: "i_beam", width: 0.1, height: 0.2, thickness: 0.01, web_thickness: 0.006 };
// the schema defaults of beam_analysis carry the new (empty) geometry lists: they must not end up in the beam state
const defaults = defaultState({ ...section, material: "Steel" }, { section, material: "Steel", span_sections: [], web_holes: [], ...beam() });
const seg = (x_start: number, x_end: number, p: Partial<SpanSegment> = {}): SpanSegment => ({ x_start, x_end, tapered: false, start: {}, end: {}, ...p });
const hole = { kind: "circle" as const, x: 1, y: 0.11, diameter: 0.08, length: 0.15, height: 0.08, count: 1, spacing: 0 };
const withDesign = (p: Partial<StructuralState["design"]>): StructuralState => ({ ...defaults, design: { ...defaults.design, ...p } });

describe("beam design: defaults and inputs", () => {
  it("defaults to a constant beam without holes and sends today's inputs", () => {
    expect(defaults.design).toEqual({ varies: false, mode: "taper", taperEnd: {}, segments: [], holes: [] });
    expect(defaults.beam).not.toHaveProperty("span_sections");
    expect(defaults.beam).not.toHaveProperty("web_holes");
    expect(beamInputs(defaults)).not.toHaveProperty("span_sections");
    expect(beamInputs(defaults)).not.toHaveProperty("web_holes");
    expect(spanSections(defaults)).toEqual([]);
    expect(designError(defaults)).toBeNull();
    // segments kept while switched off are not sent
    expect(spanSections(withDesign({ mode: "segments", segments: [seg(0, 4)] }))).toEqual([]);
  });

  it("sends holes whether or not the section varies", () => {
    const s = withDesign({ holes: [hole] });
    expect(beamInputs(s)).toMatchObject({ web_holes: [hole], length: 4 });
    expect(beamInputs(s)).not.toHaveProperty("span_sections");
    expect(designInputs(s, 9)).toMatchObject({ web_holes: [hole], x: 4, length: 4 }); // x clamped to the span
    expect(beamGeometry(s)).not.toHaveProperty("left_support");
  });

  it("builds one tapered segment 0 … L from the main section and the end dimensions", () => {
    const s = withDesign({ varies: true, mode: "taper", taperEnd: { height: 0.1, shape: "circle" } });
    expect(spanSections(s)).toEqual([{ x_start: 0, x_end: 4, start: defaults.section, end: { ...defaults.section, height: 0.1 } }]);
    expect(beamInputs(s).span_sections).toEqual(spanSections(s));
  });

  it("gives each segment after the first its own shape; a shape that cannot taper is sent constant", () => {
    const s = withDesign({ varies: true, mode: "segments", segments: [
      seg(0, 1),
      seg(1, 2, { shape: "rectangular_tube", tapered: true, start: { height: 0.3 }, end: { height: 0.2 } }),
      seg(2, 4, { shape: "profile", tapered: true, start: { profile: "IPE 300" } }),
    ] });
    const [, a, b] = spanSections(s);
    expect(a).toMatchObject({ start: { shape: "rectangular_tube", height: 0.3 }, end: { shape: "rectangular_tube", height: 0.2 } });
    expect(b).toMatchObject({ start: { shape: "profile", profile: "IPE 300" }, end: null });
    // the shape survives a shared link
    const back = mergeState(defaults, JSON.parse(JSON.stringify(stateDiff(s, defaults))));
    expect(back.design.segments.map((g) => g.shape)).toEqual([undefined, "rectangular_tube", "profile"]);
  });

  it("segment 1 is the main section, with its own taper end; profiles and drawn walls never taper", () => {
    const s = withDesign({ varies: true, mode: "segments", segments: [seg(0, 1, { tapered: true, start: { height: 0.3 }, end: { height: 0.2 } }), seg(1, 4)] });
    expect(spanSections(s)).toEqual([
      { x_start: 0, x_end: 1, start: defaults.section, end: { ...defaults.section, height: 0.2 } },
      { x_start: 1, x_end: 4, start: defaults.section, end: null },
    ]);
    // segment 1's shape is the main shape whatever the segment says
    const own = withDesign({ varies: true, mode: "segments", segments: [seg(0, 4, { shape: "circle", start: { radius: 1 } })] });
    expect(spanSections(own)[0].start).toEqual(defaults.section);
    const prof = { ...s, section: { shape: "profile", profile: "IPE 200" }, design: { ...s.design, mode: "taper" as const } };
    // taper is not possible for a profile: the segments are used, each constant
    expect(spanSections(prof).map((g) => g.end)).toEqual([null, null]);
    expect((spanSections(prof)[0].start as Record<string, unknown>).shape).toBe("profile");
  });

  it("old links whose segment 1 had its own section open with that section as the main section", () => {
    const g0 = { x_start: 0, x_end: 2, tapered: true, shape: "rectangular_tube", start: { height: 0.3, width: 0.1, thickness: 0.005 }, end: { height: 0.2 } };
    const old = { design: { varies: true, mode: "segments", segments: [g0, seg(2, 4)] } };
    const s = mergeState(defaults, JSON.parse(JSON.stringify(old)));
    expect(s.section).toMatchObject({ shape: "rectangular_tube", height: 0.3, width: 0.1, thickness: 0.005 });
    expect(s.design.segments[0]).toEqual({ x_start: 0, x_end: 2, tapered: true, start: {}, end: { height: 0.2 } });
    // the beam is the one the old link described
    expect(spanSections(s)[0]).toMatchObject({ start: { shape: "rectangular_tube", height: 0.3 }, end: { shape: "rectangular_tube", height: 0.2 } });
    // and it round-trips unchanged from now on
    expect(mergeState(defaults, JSON.parse(JSON.stringify(stateDiff(s, defaults))))).toEqual(s);
    // segments that are not in use only drop segment 1's own section; the main section stays
    const off = mergeState(defaults, { design: { ...old.design, varies: false } });
    expect(off.section).toEqual(defaults.section);
    expect(off.design.segments[0].start).toEqual({});
    expect(off.design.segments[0]).not.toHaveProperty("shape");
  });

  it("round-trips the design through the link, and old links open as before", () => {
    const changed = withDesign({ varies: true, mode: "segments", segments: [seg(0, 2), seg(2, 4, { tapered: true, end: { height: 0.1 } })], holes: [hole] });
    const diff = stateDiff(changed, defaults);
    expect(Object.keys(diff)).toEqual(["design"]);
    expect(mergeState(defaults, JSON.parse(JSON.stringify(diff)))).toEqual(changed);
    expect(stateDiff(defaults, defaults)).toEqual({});
    expect(mergeState(defaults, { beam: { length: 6 } }).design).toEqual(defaults.design);
    expect(mergeState(defaults, { design: "junk" }).design).toEqual(defaults.design);
    expect(mergeState(defaults, { design: { holes: [{ kind: "x", count: 2.6 }] } }).design.holes[0]).toMatchObject({ kind: "circle", count: 3 });
  });
});

describe("beam design: segment coverage", () => {
  it("accepts segments covering 0 … L in order", () => {
    expect(segmentError([seg(0, 1), seg(1, 2.5), seg(2.5, 4)], 4)).toBeNull();
  });

  it("names gaps, overlaps, a late start, an early end and empty segments", () => {
    expect(segmentError([], 4)).toMatch(/at least one/);
    expect(segmentError([seg(0.5, 4)], 4)).toMatch(/start at x = 0/);
    expect(segmentError([seg(0, 1), seg(1.2, 4)], 4)).toMatch(/Gap between segments 1 and 2/);
    expect(segmentError([seg(0, 2), seg(1.5, 4)], 4)).toMatch(/overlap/);
    expect(segmentError([seg(0, 3)], 4)).toMatch(/end at the span L/);
    expect(segmentError([seg(0, 2), seg(2, 2), seg(2, 4)], 4)).toMatch(/Segment 2: the end must lie after the start/);
    expect(designError(withDesign({ varies: true, mode: "segments", segments: [seg(0, 3)] }))).toMatch(/span L/);
  });

  it("adds by splitting the last segment and removes by widening a neighbour", () => {
    const one = addSegment([], 4, { height: 0.2 });
    expect(one).toEqual([seg(0, 4, { start: { height: 0.2 }, end: { height: 0.2 } })]);
    const two = addSegment(one, 4, {});
    expect(two.map((g) => [g.x_start, g.x_end])).toEqual([[0, 2], [2, 4]]);
    expect(segmentError(two, 4)).toBeNull();
    const three = addSegment(two, 4, {});
    expect(removeSegment(three, 1).map((g) => [g.x_start, g.x_end])).toEqual([[0, 3], [3, 4]]);
    expect(removeSegment(three, 0).map((g) => [g.x_start, g.x_end])).toEqual([[0, 3], [3, 4]]);
  });
});

describe("beam design: number of segments", () => {
  it("splits 0 … L into n equal segments, keeping existing ones by index and copying the last for new ones", () => {
    const main = { height: 0.2, width: 0.1 };
    const one = resizeSegments([], 1, 4, main);
    expect(one).toEqual([seg(0, 4)]);
    const two = resizeSegments(one, 2, 4, main);
    // a copy of segment 1 (the main section) gets the main dimensions
    expect(two).toEqual([seg(0, 2), seg(2, 4, { start: main, end: main })]);
    const shaped = two.map((g, k) => (k === 1 ? { ...g, shape: "rectangular_tube", tapered: true, start: { height: 0.3 }, end: { height: 0.1 } } : g));
    const four = resizeSegments(shaped, 4, 4, main);
    expect(four.map((g) => [g.x_start, g.x_end])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
    expect(four.slice(1).map((g) => g.shape)).toEqual(["rectangular_tube", "rectangular_tube", "rectangular_tube"]);
    expect(four[3]).toMatchObject({ tapered: true, start: { height: 0.3 }, end: { height: 0.1 } });
    expect(four[3].start).not.toBe(four[1].start); // copies, not shared objects
    expect(segmentError(four, 4)).toBeNull();
    const back = resizeSegments(four, 2, 4, main);
    expect(back).toEqual([seg(0, 2), { ...shaped[1], x_start: 2, x_end: 4 }]);
    // thirds stay exact enough to pass the coverage check
    expect(segmentError(resizeSegments(one, 3, 1, main), 1)).toBeNull();
  });

  it("clamps n to 1 … 20 and makes segment 1 the main section", () => {
    expect(resizeSegments([], 50, 4, {})).toHaveLength(20);
    expect(resizeSegments([], 0, 4, {})).toHaveLength(1);
    expect(resizeSegments([], Number.NaN, 4, {})).toHaveLength(1);
    expect(resizeSegments([seg(0, 4, { shape: "circle", start: { radius: 1 } })], 1, 4, {})).toEqual([seg(0, 4)]);
  });
});

describe("beam design: presets", () => {
  const designed: StructuralState = {
    ...withDesign({ varies: true, mode: "segments", segments: [seg(0, 2), seg(2, 4, { shape: "rectangular_tube" })], holes: [hole] }),
    material: "Aluminium", beam: { ...defaults.beam, length: 4, loads: [{ kind: "udl", value: 2e3, x: 0, x_end: 4 }] },
  };

  it("keeps the beam design and the loading, not the other tabs", () => {
    const p = presetOf(designed);
    expect(Object.keys(p).sort()).toEqual(["beam", "customMaterials", "design", "material", "section"]);
    expect(presetState(defaults, JSON.parse(JSON.stringify(p)))).toEqual({
      section: designed.section, material: "Aluminium", customMaterials: designed.customMaterials, beam: designed.beam, design: designed.design,
    });
  });

  it("serialises, parses and merges imports (imported names win)", () => {
    const a = { name: "a", state: presetOf(defaults) };
    const b = { name: "b", state: presetOf(designed) };
    expect(parsePresets(serializePresets([a, b]))).toEqual([a, b]);
    expect(parsePresets([a, { name: " a ", state: { material: "X" } }])).toEqual([{ name: "a", state: { material: "X" } }]);
    const a2 = { name: "a", state: { material: "Titanium" } };
    expect(mergePresets([a, b], [a2, { name: "c", state: {} }]).map((p) => [p.name, p.state.material])).toEqual([["a", "Titanium"], ["b", "Aluminium"], ["c", undefined]]);
    expect(upsertPreset([a], b).map((p) => p.name)).toEqual(["a", "b"]);
    expect(deletePreset([a, b], "a")).toEqual([b]);
  });

  it("rejects files that are not presets and survives malformed presets", () => {
    expect(parsePresets("{not json")).toBeNull();
    expect(parsePresets({ kind: "something" })).toBeNull();
    expect(parsePresets(42)).toBeNull();
    expect(parsePresets([1, null, { name: "", state: {} }, { name: "x" }, { name: "y", state: [] }])).toEqual([]);
    const junk = presetState(defaults, { section: "x", material: 3, customMaterials: "y", beam: { length: "long", left_support: "glue", loads: [{ kind: "push" }, { kind: "point", value: "a" }] }, design: [1] });
    expect(junk.section).toEqual(defaults.section);
    expect(junk.material).toBe(defaults.material);
    expect(junk.customMaterials).toEqual(defaults.customMaterials);
    expect(junk.beam).toEqual({ ...defaults.beam, loads: [{ kind: "point", value: 0, x: 0, x_end: null }] });
    expect(junk.design).toEqual(defaults.design);
    expect(presetState(defaults, null)).toEqual(presetState(defaults, {}));
  });
});

describe("beam design: a drawing per Custom cross section segment", () => {
  const drawing = (w: number, extra = {}) => ({
    nodes: [{ x2: 0, x3: 0 }, { x2: w, x3: 0 }, { x2: w, x3: 0.1 }],
    walls: [{ i: 0, j: 1, h: 0.002, G: 81e9, ...extra }, { i: 1, j: 2, h: 0.003, G: 81e9 }],
  });
  const own = (k: number, s: StructuralState) => (spanSections(s)[k].start as Record<string, unknown>);
  const mainDrawn = { ...defaults, section: { shape: "thin_walled", ...drawing(0.05) }, customMaterials: [{ ...defaults.customMaterials[0], name: "Alu" }] };
  const twoCustom: StructuralState = {
    ...mainDrawn,
    design: { ...mainDrawn.design, varies: true, mode: "segments", segments: [
      seg(0, 1), seg(1, 2, { shape: "thin_walled", ...drawing(0.08) }), seg(2, 4, { shape: "thin_walled", ...drawing(0.12, { material: "Alu" }) }),
    ] },
  };

  it("sends the main drawing for segment 1 and each custom segment's own nodes and walls", () => {
    expect(own(0, twoCustom)).toMatchObject({ shape: "thin_walled", ...drawing(0.05) });
    expect(own(1, twoCustom)).toMatchObject({ shape: "thin_walled", ...drawing(0.08) });
    expect(own(2, twoCustom)).toMatchObject({ shape: "thin_walled", ...drawing(0.12, { material: "Alu" }) });
    expect(spanSections(twoCustom).map((g) => g.end)).toEqual([null, null, null]); // drawn walls never taper
    expect(beamInputs(twoCustom).span_sections).toEqual(spanSections(twoCustom));
    expect(shearInputs({ ...twoCustom, shear: { ...twoCustom.shear, source: "beam" } }).beam).toMatchObject({ span_sections: spanSections(twoCustom) });
    expect(designError(twoCustom)).toBeNull();
    // a segment of another shape next to a drawn main section sends no drawing of its own
    const mixed = { ...twoCustom, design: { ...twoCustom.design, segments: [seg(0, 1), seg(1, 4, { shape: "circle", start: { radius: 0.05 } })] } };
    expect(own(1, mixed)).toMatchObject({ shape: "circle", radius: 0.05 });
  });

  it("starts a segment's drawing as a copy of the nearest earlier custom section, else a later one, else the channel", () => {
    const s = { ...twoCustom, design: { ...twoCustom.design, segments: [seg(0, 1), seg(1, 2), seg(2, 3, { shape: "thin_walled", ...drawing(0.12) }), seg(3, 4)] } };
    const main = nearestDrawing(s, 1);
    expect(main).toEqual(drawing(0.05)); // the main section is segment 1
    expect(main.nodes).not.toBe((s.section.nodes as unknown[])); // a copy
    expect(nearestDrawing(s, 3)).toEqual(drawing(0.12)); // the previous custom segment
    const plain = { ...defaults, design: { ...defaults.design, segments: [seg(0, 1), seg(1, 2), seg(2, 4, { shape: "thin_walled", ...drawing(0.09) })] } };
    expect(nearestDrawing(plain, 1)).toEqual(drawing(0.09)); // only a later one
    expect(nearestDrawing({ ...plain, design: { ...plain.design, segments: [seg(0, 1), seg(1, 4)] } }, 1)).toEqual(shearPreset("channel"));
  });

  it("an old link's segment without a drawing of its own keeps the main section's; otherwise the default channel", () => {
    const old = { ...mainDrawn, design: { ...mainDrawn.design, varies: true, mode: "segments" as const, segments: [seg(0, 1), seg(1, 4, { start: { thickness: 0.02 } })] } };
    expect(own(1, old)).toMatchObject({ shape: "thin_walled", ...drawing(0.05) });
    const noMain = withDesign({ varies: true, mode: "segments", segments: [seg(0, 1), seg(1, 4, { shape: "thin_walled" })] });
    expect(own(1, noMain)).toMatchObject({ shape: "thin_walled", ...shearPreset("channel") });
  });

  it("round-trips through a shared link and a preset", () => {
    const back = mergeState(defaults, JSON.parse(JSON.stringify(stateDiff(twoCustom, defaults))));
    expect(back.design).toEqual(twoCustom.design);
    expect(back.section).toMatchObject(twoCustom.section); // over the page's default dimensions
    expect(back.customMaterials).toEqual(twoCustom.customMaterials);
    expect(back.design.segments[0]).not.toHaveProperty("nodes");
    const preset = JSON.parse(JSON.stringify(presetOf(twoCustom)));
    expect(presetState(defaults, preset).design).toEqual(twoCustom.design);
    expect(parsePresets(serializePresets([{ name: "p", state: preset }]))).toEqual([{ name: "p", state: preset }]);
  });

  it("drops malformed drawings, and a drawing on a segment that is not a Custom cross section", () => {
    const bad = (extra: Record<string, unknown>) => mergeState(defaults, { design: { varies: true, mode: "segments", segments: [seg(0, 1), { ...seg(1, 4), shape: "thin_walled", ...extra }] } }).design.segments[1];
    expect(bad(drawing(0.08))).toMatchObject(drawing(0.08));
    for (const extra of [
      { nodes: "x", walls: [] }, { nodes: drawing(0.1).nodes }, { nodes: [{ x2: 0 }], walls: drawing(0.1).walls }, { nodes: [null], walls: [] },
      { nodes: drawing(0.1).nodes, walls: [{ i: 0, j: "1", h: 0.002, G: 81e9 }] }, { nodes: drawing(0.1).nodes, walls: [{ i: 0, j: 1, h: 0.002, material: 5 }] },
    ]) {
      const g = bad(extra);
      expect(g).not.toHaveProperty("nodes");
      expect(g).not.toHaveProperty("walls");
      expect(g.shape).toBe("thin_walled");
    }
    // a missing G takes the default; the other entries are kept as they are
    expect(bad({ nodes: drawing(0.1).nodes, walls: [{ i: 0, j: 1, h: 0.002 }] }).walls).toEqual([{ i: 0, j: 1, h: 0.002, G: 81e9 }]);
    const other = mergeState(defaults, { design: { segments: [seg(0, 1), { ...seg(1, 4), shape: "circle", ...drawing(0.1) }] } }).design.segments[1];
    expect(other).not.toHaveProperty("nodes");
  });

  it("folds a drawing carried by an old segment 1 into the main section, like its dimensions", () => {
    const g0 = { ...seg(0, 2), shape: "thin_walled", ...drawing(0.07) };
    const s = mergeState(defaults, JSON.parse(JSON.stringify({ design: { varies: true, mode: "segments", segments: [g0, seg(2, 4)] } })));
    expect(s.section).toMatchObject({ shape: "thin_walled", ...drawing(0.07) });
    expect(s.design.segments[0]).toEqual(seg(0, 2));
    const off = mergeState(defaults, JSON.parse(JSON.stringify({ design: { varies: false, mode: "segments", segments: [g0, seg(2, 4)] } })));
    expect(off.section).toEqual(defaults.section);
    expect(off.design.segments[0]).toEqual(seg(0, 2));
  });

  it("checks each drawn segment before Python", () => {
    const broken = { ...twoCustom, design: { ...twoCustom.design, segments: [seg(0, 1), seg(1, 2, { shape: "thin_walled", nodes: drawing(0.08).nodes, walls: [] }), seg(2, 4)] } };
    expect(designError(broken)).toMatch(/^Segment 2: Add at least one wall/);
    expect(designError({ ...broken, design: { ...broken.design, varies: false } })).toBeNull();
  });

  it("copies the drawing along when segments are added or resized", () => {
    const one = resizeSegments([seg(0, 4), seg(0, 4, { shape: "thin_walled", ...drawing(0.08) })], 3, 4, {});
    expect(one[2].walls).toEqual(drawing(0.08).walls);
    expect(one[2].walls).not.toBe(one[1].walls);
    expect(addSegment(one, 4, {})[3].nodes).toEqual(drawing(0.08).nodes);
    expect(one[0]).not.toHaveProperty("nodes");
  });

  it("counts the walls' custom materials of segments, and renames and deletes them there", () => {
    expect(usedCustomNames({ ...twoCustom, section: { shape: "i_beam" } })).toEqual(["Alu"]);
    expect(usedCustomNames({ ...twoCustom, design: { ...twoCustom.design, segments: [seg(0, 4)] } })).toEqual([]);
    const renamed = renameCustomMaterial(twoCustom, "Alu", "Zinc");
    expect(renamed.design?.segments[2].walls?.[0].material).toBe("Zinc");
    expect(renamed.design?.segments[1]).toBe(twoCustom.design.segments[1]);
    const two = { ...twoCustom, customMaterials: [...twoCustom.customMaterials, { ...twoCustom.customMaterials[0], name: "Zinc" }] };
    expect(deleteCustomMaterial(two, "Alu", "Steel").design?.segments[2].walls?.[0].material).toBe("");
    expect(renameCustomMaterial(defaults, "Custom", "Alu")).not.toHaveProperty("design");
  });
});

describe("shear flow from the beam design", () => {
  it("interpolates linearly and clamps to the ends", () => {
    expect(interpAt(0.5, [0, 1, 2], [0, 10, 30])).toBe(5);
    expect(interpAt(1.5, [0, 1, 2], [0, 10, 30])).toBe(20);
    expect(interpAt(-1, [0, 1], [3, 4])).toBe(3);
    expect(interpAt(9, [0, 1], [3, 4])).toBe(4);
    expect(interpAt(1, [], [])).toBeNaN();
  });

  it("maps beam_analysis V to Q3 = +V (x3 down)", () => {
    // cantilever fixed at x = 0, tip load P = 1 kN down: V = R_A = +P along the span; the right part pushes the
    // left part's positive face down, i.e. +x3
    expect(beamShearQ3(1, [0, 2], [1000, 1000])).toBe(1000);
    // simply supported, central load: V = +P/2 left of the load, −P/2 right of it
    expect(beamShearQ3(0.5, [0, 1, 1, 2], [500, 500, -500, -500])).toBe(500);
    expect(beamShearQ3(1.5, [0, 1, 1, 2], [500, 500, -500, -500])).toBe(-500);
  });

  it("sends the beam geometry and x for source beam; old drawn links are unchanged", () => {
    expect(defaults.shear).toMatchObject({ source: "drawn", use_beam_shear: true });
    const s = { ...withDesign({ holes: [hole] }), shear: { ...defaults.shear, source: "beam" as const, x: 7, Q3: 123 } };
    const inputs = shearInputs(s);
    expect(inputs).toMatchObject({ source: "beam", x: 4, Q3: 123, beam: beamGeometry(s) });
    expect(inputs).not.toHaveProperty("nodes");
    expect(inputs).not.toHaveProperty("use_beam_shear");
    expect(shearInputs(defaults)).not.toHaveProperty("source");
    const diff = stateDiff(s, defaults);
    expect(mergeState(defaults, JSON.parse(JSON.stringify(diff)))).toEqual(s);
    expect(mergeState(defaults, { shear: { Q3: 5 } }).shear.source).toBe("drawn");
  });

  it("reads the analysed model from the result", () => {
    expect(parseUsedModel([{ name: "nodes_used", value: [[0, 0], [0.1, 0]] }, { name: "walls_used", value: [[0, 1, 0.01]] }]))
      .toEqual({ nodes: [{ x2: 0, x3: 0 }, { x2: 0.1, x3: 0 }], walls: [{ i: 0, j: 1, h: 0.01, G: 81e9 }] });
    expect(parseUsedModel([])).toBeNull();
  });
});
