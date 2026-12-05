import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applySectionPreset, copySection, defaultState, deleteSectionPreset, loadSectionPresets, mergeMaterials, mergeSectionPresets, parsePresets,
  parseSectionPresets, presetOf, saveSectionPresets, sectionPresetOf, serializePresets, spanSections, upsertSectionPreset,
  type CustomMaterial, type SectionPreset, type SpanSegment, type StructuralState,
} from "./structural";

const section = { shape: "i_beam", width: 0.1, height: 0.2, thickness: 0.01, web_thickness: 0.006 };
const defaults = defaultState({ ...section, material: "Steel" }, { section, material: "Steel" });
const seg = (x_start: number, x_end: number, p: Partial<SpanSegment> = {}): SpanSegment => ({ x_start, x_end, tapered: false, start: {}, end: {}, ...p });
const mat = (name: string, E = 70e9): CustomMaterial => ({ name, E, nu: 0.3, rho: 2700, yield_strength: 250e6, f_t: null, f_c: null });
const drawing = (w: number, material?: string) => ({
  nodes: [{ x2: 0, x3: 0 }, { x2: w, x3: 0 }, { x2: w, x3: 0.1 }],
  walls: [{ i: 0, j: 1, h: 0.002, G: 81e9, ...(material ? { material } : {}) }, { i: 1, j: 2, h: 0.003, G: 81e9 }],
});
const withSegments = (segments: SpanSegment[], p: Partial<StructuralState> = {}): StructuralState => ({
  ...defaults, ...p, design: { ...defaults.design, varies: true, mode: "segments", segments },
});
const apply = (s: StructuralState, p: Partial<StructuralState>): StructuralState => ({ ...s, ...p });
const sent = (s: StructuralState, k: number) => spanSections(s)[k] as { start: Record<string, unknown>; end: Record<string, unknown> | null };

describe("copySection", () => {
  const s = withSegments([
    seg(0, 1, { tapered: true, end: { height: 0.1 } }),
    seg(1, 2, { shape: "rectangle", start: { width: 0.05, height: 0.08 } }),
    seg(2, 4, { shape: "circle", start: { radius: 0.04 }, tapered: true, end: { radius: 0.02 } }),
  ]);

  it("copies shape, dimensions and taper between segments but not x_start / x_end", () => {
    const out = apply(s, copySection(s, 1, 2));
    expect(out.design.segments[2]).toMatchObject({ x_start: 2, x_end: 4, shape: "rectangle", tapered: false, end: {}, start: { width: 0.05, height: 0.08, thickness: 0.01 } });
    expect(sent(out, 2).start).toMatchObject({ shape: "rectangle", width: 0.05, height: 0.08 });
    expect(out.design.segments[1]).toEqual(s.design.segments[1]); // the source is untouched
    expect(out.section).toBe(s.section);
    // a taper travels too (its end resolved over the main section)
    const tapered = apply(s, copySection(s, 2, 1));
    expect(tapered.design.segments[1]).toMatchObject({ x_start: 1, x_end: 2, shape: "circle", tapered: true });
    expect(sent(tapered, 1)).toMatchObject({ start: { shape: "circle", radius: 0.04 }, end: { shape: "circle", radius: 0.02 } });
  });

  it("copying into segment 1 writes the main section and its taper end", () => {
    const out = apply(s, copySection(s, 2, 0));
    expect(out.section).toMatchObject({ shape: "circle", radius: 0.04 });
    expect(out.design.segments[0]).toMatchObject({ x_start: 0, x_end: 1, tapered: true, start: {}, end: { radius: 0.02 } });
    expect(out.design.segments[0]).not.toHaveProperty("shape");
    expect(sent(out, 0)).toMatchObject({ start: { shape: "circle", radius: 0.04 }, end: { shape: "circle", radius: 0.02 } });
  });

  it("copying from segment 1 reads the main section (a copy, not a reference)", () => {
    const out = apply(s, copySection(s, 0, 1));
    expect(out.design.segments[1]).toMatchObject({ x_start: 1, x_end: 2, shape: "i_beam", tapered: true });
    expect(sent(out, 1)).toMatchObject({ start: section, end: { ...section, height: 0.1 } });
    expect(out.design.segments[1].start).not.toBe(out.section);
  });

  it("copies a Custom cross section with its wall materials, and the drawing is independent", () => {
    const custom = withSegments([
      seg(0, 1), seg(1, 2, { shape: "thin_walled", ...drawing(0.08, "Alu") }), seg(2, 4, { shape: "circle", start: { radius: 0.03 } }),
    ], { section: { shape: "thin_walled", ...drawing(0.05, "Brass") }, customMaterials: [mat("Alu"), mat("Brass", 100e9)] });
    const into = apply(custom, copySection(custom, 1, 2));
    expect(into.design.segments[2]).toMatchObject({ x_start: 2, x_end: 4, shape: "thin_walled", ...drawing(0.08, "Alu") });
    expect(into.design.segments[2].walls).not.toBe(custom.design.segments[1].walls);
    expect(sent(into, 2).start).toMatchObject({ shape: "thin_walled", ...drawing(0.08, "Alu") });
    // from the main section (wall materials too), into another custom segment: its old drawing is replaced
    const fromMain = apply(custom, copySection(custom, 0, 1));
    expect(fromMain.design.segments[1]).toMatchObject({ shape: "thin_walled", ...drawing(0.05, "Brass") });
    // into the main section from a custom segment
    const intoMain = apply(custom, copySection(custom, 1, 0));
    expect(intoMain.section).toMatchObject({ shape: "thin_walled", ...drawing(0.08, "Alu") });
    // a custom segment's drawing is dropped when a plain section is copied over it
    const plain = apply(custom, copySection(custom, 2, 1));
    expect(plain.design.segments[1]).toMatchObject({ shape: "circle" });
    expect(plain.design.segments[1]).not.toHaveProperty("nodes");
    expect(plain.design.segments[1]).not.toHaveProperty("walls");
  });

  it("does nothing for the same or a missing segment", () => {
    expect(copySection(s, 1, 1)).toEqual({});
    expect(copySection(s, 5, 1)).toEqual({});
    expect(copySection(s, 1, 5)).toEqual({});
  });
});

describe("section presets: saving, parsing, deleting", () => {
  const s = withSegments([seg(0, 1), seg(1, 4, { shape: "rectangle", start: { width: 0.05, height: 0.08 } })], { material: "Alu", customMaterials: [mat("Alu"), mat("Other", 1e9)] });

  it("keeps the shape, dimensions and (main section) the custom main material", () => {
    const p = sectionPresetOf(s, 1, " S2 ")!;
    expect(p).toMatchObject({ name: "S2", section: { shape: "rectangle", width: 0.05, height: 0.08 }, materials: [] });
    expect(p.section).not.toHaveProperty("nodes");
    const main = sectionPresetOf(s, 0, "M")!;
    expect(main).toMatchObject({ section: section, materials: [mat("Alu")] });
    expect(sectionPresetOf(s, 7, "x")).toBeNull();
  });

  it("keeps the custom materials the walls use", () => {
    const c = withSegments([seg(0, 1), seg(1, 4, { shape: "thin_walled", ...drawing(0.08, "Other") })], { customMaterials: [mat("Alu"), mat("Other", 1e9)] });
    const p = sectionPresetOf(c, 1, "C")!;
    expect(p.section).toMatchObject({ shape: "thin_walled", ...drawing(0.08, "Other") });
    expect(p.materials).toEqual([mat("Other", 1e9)]);
  });

  it("round-trips through JSON and drops bad input", () => {
    const a = sectionPresetOf(s, 1, "a")!;
    const b = sectionPresetOf(s, 0, "b")!;
    expect(parseSectionPresets(JSON.stringify([a, b]))).toEqual([a, b]);
    expect(parseSectionPresets([a, { ...a, section: { ...a.section, width: 0.1 } }])).toEqual([{ ...a, section: { ...a.section, width: 0.1 } }]); // repeated name: the last wins
    expect(parseSectionPresets("{nope")).toBeNull();
    expect(parseSectionPresets(7)).toBeNull();
    expect(parseSectionPresets({ sectionPresets: 3 })).toBeNull();
    expect(parseSectionPresets({ presets: [] })).toEqual([]); // an old export file
    const bad = [
      null, 3, { name: "", section: { shape: "circle" } }, { name: "x" }, { name: "x", section: { radius: 1 } }, { name: "x", section: { shape: "" } },
      { name: "no drawing", section: { shape: "thin_walled" } },
      { name: "bad walls", section: { shape: "thin_walled", nodes: [{ x2: 0, x3: 0 }], walls: [{ i: 0, j: "a", h: 1 }] } },
      { name: "junk dims", section: { shape: "circle", radius: 0.05, width: "x", height: Infinity, nodes: "n", extra: { a: 1 } }, materials: [1, null, { name: "" }, { name: "M", E: "huge", nu: 0.25 }, { name: "M" }] },
    ];
    const out = parseSectionPresets(bad)!;
    expect(out).toHaveLength(1);
    expect(out[0].section).toEqual({ shape: "circle", radius: 0.05, width: "x" });
    expect(out[0].materials).toHaveLength(1);
    expect(out[0].materials[0]).toMatchObject({ name: "M", nu: 0.25, E: 210e9 });
  });

  it("upserts, merges imports and deletes", () => {
    const a = sectionPresetOf(s, 1, "a")!;
    const b = sectionPresetOf(s, 0, "b")!;
    const a2 = { ...a, section: { ...a.section, width: 0.2 } };
    expect(upsertSectionPreset([a, b], a2)).toEqual([a2, b]);
    expect(mergeSectionPresets([a], [b, a2]).map((p) => p.name)).toEqual(["a", "b"]);
    expect(mergeSectionPresets([a], [b, a2])[0]).toEqual(a2);
    expect(deleteSectionPreset([a, b], "a")).toEqual([b]);
  });

  describe("in localStorage", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("saves and loads under aa-section-presets, and survives broken storage", () => {
      const store: Record<string, string> = {};
      vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
      expect(loadSectionPresets()).toEqual([]);
      const a = sectionPresetOf(s, 1, "a")!;
      saveSectionPresets([a]);
      expect(Object.keys(store)).toEqual(["aa-section-presets"]);
      expect(loadSectionPresets()).toEqual([a]);
      store["aa-section-presets"] = "{broken";
      expect(loadSectionPresets()).toEqual([]);
      vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } });
      expect(loadSectionPresets()).toEqual([]);
      expect(() => saveSectionPresets([a])).not.toThrow();
    });
  });
});

describe("section presets: loading and the material merge", () => {
  it("reuses a material of the same name and values, adds a new one, suffixes a clash and remaps", () => {
    const list = [mat("Alu"), mat("Brass", 100e9)];
    const m = mergeMaterials(list, [mat("Alu"), mat("Brass", 90e9), mat("New")]);
    expect(m.list.map((x) => x.name)).toEqual(["Alu", "Brass", "Brass 2", "New"]);
    expect(m.list[2]).toMatchObject({ E: 90e9 });
    expect(m.rename).toEqual({ Alu: "Alu", Brass: "Brass 2", New: "New" });
    // loading the same clashing material again reuses the suffixed copy
    const again = mergeMaterials(m.list, [mat("Brass", 90e9)]);
    expect(again.list).toHaveLength(4);
    expect(again.rename).toEqual({ Brass: "Brass 2" });
    expect(list).toHaveLength(2); // the input list is not changed
  });

  const preset = (shape: string, p: Record<string, unknown> = {}, materials: CustomMaterial[] = []): SectionPreset =>
    ({ name: "p", section: { shape, ...p } as never, materials });

  it("applies a plain section to a segment (taper off) and to the main section", () => {
    const s = withSegments([seg(0, 1, { tapered: true, end: { height: 0.1 } }), seg(1, 4, { tapered: true, shape: "circle", start: { radius: 0.05 }, end: { radius: 0.02 } })]);
    const toSeg = apply(s, applySectionPreset(s, 1, preset("rectangle", { width: 0.06, height: 0.09 })));
    expect(toSeg.design.segments[1]).toEqual(seg(1, 4, { shape: "rectangle", start: { width: 0.06, height: 0.09 } }));
    expect(toSeg.design.segments[0]).toBe(s.design.segments[0]);
    expect(toSeg.section).toBe(s.section);
    const toMain = apply(s, applySectionPreset(s, 0, preset("rectangle", { width: 0.06, height: 0.09 })));
    expect(toMain.section).toMatchObject({ shape: "rectangle", width: 0.06, height: 0.09, thickness: 0.01 });
    expect(toMain.design.segments[0]).toEqual(seg(0, 1)); // no taper any more; x range kept
    expect(toMain.design.segments[1]).toBe(s.design.segments[1]);
    expect(toMain.customMaterials).toBe(s.customMaterials);
    expect(applySectionPreset(s, 9, preset("circle", { radius: 1 }))).toEqual({});
    // a constant beam without segments: the main section only
    const constant = apply(defaults, applySectionPreset(defaults, 0, preset("circle", { radius: 0.03 })));
    expect(constant.section).toMatchObject({ shape: "circle", radius: 0.03 });
    expect(constant.design).toBe(defaults.design);
  });

  it("adds the custom materials of a custom section, remapping clashing walls", () => {
    const s = withSegments([seg(0, 1), seg(1, 4)], { customMaterials: [mat("Alu", 70e9), mat("Zinc")] });
    const p = preset("thin_walled", drawing(0.07, "Alu"), [mat("Alu", 60e9), mat("Zinc"), mat("Fresh", 5e9)]);
    p.section.walls = [...(p.section.walls as object[]), { i: 0, j: 2, h: 0.001, G: 81e9, material: "Zinc" }, { i: 0, j: 2, h: 0.001, G: 81e9, material: "Fresh" }, { i: 2, j: 0, h: 0.001, G: 81e9 }];
    const out = apply(s, applySectionPreset(s, 1, p));
    expect(out.customMaterials.map((m) => m.name)).toEqual(["Alu", "Zinc", "Alu 2", "Fresh"]);
    expect(out.customMaterials[2]).toMatchObject({ E: 60e9 });
    const walls = out.design.segments[1].walls!;
    expect(walls.map((w) => w.material)).toEqual(["Alu 2", undefined, "Zinc", "Fresh", undefined]);
    expect(out.design.segments[1]).toMatchObject({ shape: "thin_walled", x_start: 1, x_end: 4 });
    expect(out.design.segments[1].nodes).toEqual(drawing(0.07).nodes);
    // the preset itself is not changed by the remapping
    expect(p.section.walls).toHaveLength(5);
    expect((p.section.walls as { material?: string }[])[0].material).toBe("Alu");
    // main section: nodes and walls land in state.section
    const main = apply(s, applySectionPreset(s, 0, p));
    expect(main.section).toMatchObject({ shape: "thin_walled" });
    expect((main.section.walls as { material?: string }[])[0].material).toBe("Alu 2");
    // loading again reuses "Alu 2"
    const twice = apply(out, applySectionPreset(out, 1, p));
    expect(twice.customMaterials).toEqual(out.customMaterials);
  });

  it("saves a segment's section and loads it into another state", () => {
    const from = withSegments([seg(0, 1), seg(1, 4, { shape: "thin_walled", ...drawing(0.09, "Alu") })], { customMaterials: [mat("Alu")] });
    const p = parseSectionPresets(JSON.stringify([sectionPresetOf(from, 1, "S2")]))![0];
    const into = withSegments([seg(0, 2), seg(2, 4)], { customMaterials: [mat("Steelish", 1e9)] });
    const out = apply(into, applySectionPreset(into, 0, p));
    expect(out.customMaterials.map((m) => m.name)).toEqual(["Steelish", "Alu"]);
    expect(out.section).toMatchObject({ shape: "thin_walled", ...drawing(0.09, "Alu") });
  });
});

describe("export and import of the setup presets with section presets", () => {
  const s = withSegments([seg(0, 1), seg(1, 4, { shape: "rectangle", start: { width: 0.05, height: 0.08 } })]);
  const setup = { name: "setup", state: presetOf(s) };
  const sec = sectionPresetOf(s, 1, "S2")!;

  it("the export file carries the section presets and both read back", () => {
    const file = serializePresets([setup], [sec]);
    expect(parsePresets(file)).toEqual([setup]);
    expect(parseSectionPresets(file)).toEqual([sec]);
    expect(JSON.parse(file).sectionPresets).toEqual([sec]);
  });

  it("an export without section presets (or an old file) still imports", () => {
    const old = serializePresets([setup]);
    expect(JSON.parse(old)).not.toHaveProperty("sectionPresets");
    expect(parsePresets(old)).toEqual([setup]);
    expect(parseSectionPresets(old)).toEqual([]);
    expect(parseSectionPresets(JSON.stringify({ kind: "aa-beam-presets", version: 1, presets: [setup], sectionPresets: [1, { name: "" }] }))).toEqual([]);
  });
});
