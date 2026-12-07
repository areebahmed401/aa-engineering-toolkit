import { describe, expect, it } from "vitest";
import { defaultState, presetOf, presetState, spanSections, type SpanSegment, type StructuralState } from "./structural";

const section = { shape: "i_beam", width: 0.1, height: 0.2, thickness: 0.01, web_thickness: 0.006 };
const defaults = defaultState({ ...section, material: "Steel" }, { section, material: "Steel" });
const seg = (x_start: number, x_end: number, p: Partial<SpanSegment> = {}): SpanSegment => ({ x_start, x_end, tapered: false, start: {}, end: {}, ...p });
const drawing = (w: number) => ({
  nodes: [{ x2: 0, x3: 0 }, { x2: w, x3: 0 }, { x2: w, x3: 0.1 }],
  walls: [{ i: 0, j: 1, h: 0.002, G: 81e9 }, { i: 1, j: 2, h: 0.003, G: 81e9 }],
});
const beamOf = (main: Record<string, unknown>, segments: SpanSegment[]): StructuralState => ({
  ...defaults, section: { ...defaults.section, ...main } as StructuralState["section"], beam: { ...defaults.beam, length: 3 },
  design: { ...defaults.design, varies: true, mode: "segments", segments },
});
// what reaches Python for each segment: its shape and its drawing (or its height)
const sent = (s: StructuralState) => spanSections(s).map((g) => {
  const st = (g as { start: Record<string, unknown> }).start;
  return [st.shape, JSON.stringify(st.nodes ?? st.height)];
});
const restored = (s: StructuralState) => ({ ...defaults, ...presetState(defaults, JSON.parse(JSON.stringify(presetOf(s)))) });

describe("a preset restores every segment", () => {
  it("segments with their own shapes and dimensions", () => {
    const s = beamOf({}, [seg(0, 1), seg(1, 2, { shape: "rectangle", start: { width: 0.05, height: 0.08 } }), seg(2, 3, { start: { height: 0.3 } })]);
    expect(sent(restored(s))).toEqual(sent(s));
  });

  it("drawn segments that name the Custom shape", () => {
    const s = beamOf({ shape: "thin_walled", ...drawing(0.0325) },
      [seg(0, 1), seg(1, 2, { shape: "thin_walled", ...drawing(0.06) }), seg(2, 3, { shape: "thin_walled", ...drawing(0.09) })]);
    expect(sent(restored(s))).toEqual(sent(s));
  });

  it("drawn segments that take the Custom shape from the main section (no shape of their own)", () => {
    const s = beamOf({ shape: "thin_walled", ...drawing(0.0325) }, [seg(0, 1), seg(1, 2, drawing(0.06)), seg(2, 3, drawing(0.09))]);
    const out = sent(restored(s));
    expect(out).toEqual(sent(s));
    expect(new Set(out.map((o) => o[1])).size).toBe(3); // three different drawings, not three copies of segment 1
  });
});
