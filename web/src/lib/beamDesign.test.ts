import { describe, expect, it } from "vitest";
import {
  addSegment, beamGeometry, beamInputs, beamShearQ3, defaultState, designError, designInputs, interpAt, mergeState, parseUsedModel,
  removeSegment, segmentError, shearInputs, spanSections, stateDiff, type BeamValues, type SpanSegment, type StructuralState,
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

  it("builds segments over the main section; profiles and drawn walls never taper", () => {
    const s = withDesign({ varies: true, mode: "segments", segments: [seg(0, 1, { tapered: true, start: { height: 0.3 }, end: { height: 0.2 } }), seg(1, 4)] });
    expect(spanSections(s)).toEqual([
      { x_start: 0, x_end: 1, start: { ...defaults.section, height: 0.3 }, end: { ...defaults.section, height: 0.2 } },
      { x_start: 1, x_end: 4, start: defaults.section, end: null },
    ]);
    const prof = { ...s, section: { shape: "profile", profile: "IPE 200" }, design: { ...s.design, mode: "taper" as const } };
    // taper is not possible for a profile: the segments are used, each constant
    expect(spanSections(prof).map((g) => g.end)).toEqual([null, null]);
    expect((spanSections(prof)[0].start as Record<string, unknown>).shape).toBe("profile");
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
