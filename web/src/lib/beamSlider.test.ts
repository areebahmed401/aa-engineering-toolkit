import { describe, expect, it } from "vitest";
import { keyStep, pxToX, sliderTicks, snapX, trackY, xToPx, type XY } from "./beamSlider";

const rect = (x0: number, x1: number, y0: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

describe("beam slider geometry", () => {
  it("maps x to pixels and back on a padded track", () => {
    expect(xToPx(0, 2, 800, 20)).toBe(20);
    expect(xToPx(2, 2, 800, 20)).toBe(780);
    expect(xToPx(1, 2, 800, 20)).toBe(400);
    expect(pxToX(400, 2, 800, 20)).toBeCloseTo(1);
    expect(pxToX(xToPx(0.37, 2, 800, 20), 2, 800, 20)).toBeCloseTo(0.37, 12);
    // clamped to the span
    expect(xToPx(5, 2, 800, 20)).toBe(780);
    expect(pxToX(-50, 2, 800, 20)).toBe(0);
    expect(pxToX(5000, 2, 800, 20)).toBe(2);
    expect(pxToX(300, 0, 800, 20)).toBe(0);
  });

  it("lists ticks at segment boundaries and hole edges, not at the ends", () => {
    const elevation = [rect(0, 1, 0, 0.3), rect(1, 2, 0.1, 0.3)];
    const circle: XY[] = Array.from({ length: 16 }, (_, k) => [0.5 + 0.04 * Math.cos((k * Math.PI) / 8), 0.15 + 0.04 * Math.sin((k * Math.PI) / 8)]);
    const ticks = sliderTicks(elevation, [circle], 2);
    expect(ticks.map((t) => t.kind)).toEqual(["hole", "hole", "segment"]);
    expect(ticks[0].x).toBeCloseTo(0.46);
    expect(ticks[1].x).toBeCloseTo(0.54);
    expect(ticks[2].x).toBe(1);
    // one segment, no holes: no ticks; a hole edge on a segment boundary is listed once, as the boundary
    expect(sliderTicks([rect(0, 2, 0, 0.2)], [], 2)).toEqual([]);
    expect(sliderTicks(elevation, [rect(0.8, 1, 0.1, 0.2)], 2)).toEqual([{ x: 0.8, kind: "hole" }, { x: 1, kind: "segment" }]);
  });

  it("snaps within 1.5 % of L to the nearest tick", () => {
    const ticks = [{ x: 1, kind: "segment" as const }, { x: 1.02, kind: "hole" as const }];
    expect(snapX(1.025, ticks, 2)).toBe(1.02); // nearest of the two
    expect(snapX(0.975, ticks, 2)).toBe(1);
    expect(snapX(0.96, ticks, 2)).toBe(0.96); // 0.04 > 0.03 = 1.5 % of 2 m
    expect(snapX(0.5, [], 2)).toBe(0.5);
  });

  it("steps with the keyboard: L/200, Shift L/20, Home/End, clamped", () => {
    expect(keyStep("ArrowRight", false, 1, 2)).toBeCloseTo(1.01);
    expect(keyStep("ArrowUp", false, 1, 2)).toBeCloseTo(1.01);
    expect(keyStep("ArrowLeft", false, 1, 2)).toBeCloseTo(0.99);
    expect(keyStep("ArrowRight", true, 1, 2)).toBeCloseTo(1.1);
    expect(keyStep("ArrowDown", true, 1, 2)).toBeCloseTo(0.9);
    expect(keyStep("PageUp", false, 1, 2)).toBeCloseTo(1.1);
    expect(keyStep("Home", false, 1, 2)).toBe(0);
    expect(keyStep("End", false, 1, 2)).toBe(2);
    expect(keyStep("ArrowRight", true, 1.95, 2)).toBe(2);
    expect(keyStep("ArrowLeft", false, 0, 2)).toBe(0);
    expect(keyStep("a", false, 1, 2)).toBeNull();
  });

  it("fills the track height with the beam depth, top up", () => {
    const y = trackY([rect(0, 1, 0, 0.3), rect(1, 2, 0.1, 0.3)], 20, 56);
    expect(y(0.3)).toBe(20);
    expect(y(0)).toBe(76);
    expect(y(0.15)).toBeCloseTo(48);
  });
});
