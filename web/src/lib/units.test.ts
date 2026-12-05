import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUnits, saveUnits, UNITS_KEY } from "./prefs";
import {
  displayUnit, formatNumber, inputString, presetMap, QUANTITIES, toDisplay, toSI, unitFor,
  UNITS_IMPERIAL as Imperial, UNITS_SI as SI, type Units,
} from "./units";

const custom = (map: Record<string, string>, base?: "SI" | "Imperial"): Units => ({ preset: "Custom", custom: map, ...(base ? { base } : {}) });

describe("unit conversion", () => {
  it("converts absolute temperature with an offset", () => {
    expect(toDisplay(373.15, "K", SI)).toBeCloseTo(100);
    expect(toDisplay(373.15, "K", Imperial)).toBeCloseTo(212);
    expect(toSI(32, "K", Imperial)).toBeCloseTo(273.15);
  });

  it("converts temperature differences without an offset", () => {
    expect(toDisplay(10, "ΔK", SI)).toBeCloseTo(10);
    expect(toDisplay(10, "ΔK", Imperial)).toBeCloseTo(18);
    expect(displayUnit("ΔK", Imperial)).toBe("Δ°F");
  });

  it("round-trips every allowed display unit of every quantity type", () => {
    for (const q of QUANTITIES) {
      for (const u of q.units) {
        const units = custom({ [q.key]: u });
        expect(displayUnit(q.key, units)).toBe(u);
        for (const x of [1234.5, 0.0123, 300]) {
          expect(toSI(toDisplay(x, q.key, units), q.key, units)).toBeCloseTo(x, 6);
        }
      }
    }
  });

  it("uses the SI preset: mm, MPa, kN, kN·m", () => {
    expect(displayUnit("m", SI)).toBe("mm");
    expect(toDisplay(1.5, "m", SI)).toBeCloseTo(1500);
    expect(toDisplay(101325, "Pa", SI)).toBeCloseTo(0.101325);
    expect(toDisplay(10e3, "N", SI)).toBeCloseTo(10);
    expect(toDisplay(5e3, "N·m", SI)).toBeCloseTo(5);
    expect(toDisplay(1e-6, "m^4", SI)).toBeCloseTo(1e6); // mm⁴
    expect(displayUnit("N·m^2", SI)).toBe("kN·m²");
    expect(displayUnit("m/s", SI)).toBe("m/s");
  });

  it("uses the Imperial preset: in, psi, lbf, lbf·in", () => {
    expect(toDisplay(0.0254, "m", Imperial)).toBeCloseTo(1);
    expect(toDisplay(101325, "Pa", Imperial)).toBeCloseTo(14.696, 3);
    expect(toDisplay(10e3, "N", Imperial)).toBeCloseTo(2248.09, 1);
    expect(displayUnit("N·m", Imperial)).toBe("lbf·in");
    expect(toDisplay(0.0254 ** 4, "m^4", Imperial)).toBeCloseTo(1);
    expect(toDisplay(0.0254 ** 6, "m^6", Imperial)).toBeCloseTo(1);
  });

  it("presets map every quantity type to one of its allowed units", () => {
    for (const p of ["SI", "Imperial"] as const) {
      const map = presetMap(p);
      for (const q of QUANTITIES) expect(q.units).toContain(map[q.key]);
      expect(Object.keys(map).sort()).toEqual(QUANTITIES.map((q) => q.key).sort());
    }
  });

  it("custom rows override the preset; unknown or removed entries fall back to the base preset", () => {
    const u = custom({ Pa: "GPa", m: "cm", N: "furlong-force", gone: "x" }, "Imperial");
    expect(displayUnit("Pa", u)).toBe("GPa");
    expect(toDisplay(2e9, "Pa", u)).toBeCloseTo(2);
    expect(displayUnit("m", u)).toBe("cm");
    expect(displayUnit("N", u)).toBe("lbf"); // unknown choice → Imperial base
    expect(displayUnit("N·m", u)).toBe("lbf·in"); // missing row → Imperial base
    expect(displayUnit("N·m", custom({}))).toBe("kN·m"); // no base → SI
  });

  it("passes unknown units through", () => {
    expect(toDisplay(5, "furlong", Imperial)).toBe(5);
    expect(displayUnit("furlong", SI)).toBe("furlong");
    expect(unitFor("", SI).unit).toBe("");
  });
});

describe("formatting", () => {
  it("formats to ~4 significant figures", () => {
    expect(formatNumber(0.0743895)).toBe("0.07439");
    expect(formatNumber(1028.49)).toBe("1028");
    expect(formatNumber(2.5e-6)).toBe("2.500e-6");
    expect(formatNumber(null)).toBe("—");
    expect(formatNumber(true)).toBe("yes");
    expect(formatNumber("text")).toBe("text");
  });

  it("shows large values as whole numbers up to 1e6, then in exponent form", () => {
    expect(formatNumber(25000.4)).toBe("25000");
    expect(formatNumber(-123456.7)).toBe("-123457");
    expect(formatNumber(1.2346e7)).toBe("1.235e7");
  });

  it("shows input values in display units without float noise", () => {
    expect(inputString(453.15, "K", SI)).toBe("180");
    expect(inputString(3e5, "Pa", SI)).toBe("0.3");
    expect(inputString(0.3, "m", SI)).toBe("300");
  });

  it("shows battery units", () => {
    expect(displayUnit("Ah", SI)).toBe("A·h");
    expect(toDisplay(0.0234, "ohm", SI)).toBeCloseTo(23.4);
    expect(toDisplay(3600, "s", SI)).toBeCloseTo(60);
    expect(toDisplay(5000, "J", SI)).toBeCloseTo(5);
  });
});

describe("temperature offset noise", () => {
  it("shows 0 °C / 32 °F for 273.15 K with float noise", () => {
    expect(formatNumber(toDisplay(273.15 - 1.1e-13, "K", SI))).toBe("0");
    expect(formatNumber(toDisplay(273.15 - 1.1e-13, "K", Imperial))).toBe("32");
  });
});

describe("units setting storage", () => {
  let store: Record<string, string>;
  beforeEach(() => {
    store = {};
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v; },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("defaults to SI", () => {
    expect(loadUnits()).toEqual(SI);
  });

  it("migrates the old SI / Imperial switch", () => {
    store["aa-units"] = "Imperial";
    expect(loadUnits().preset).toBe("Imperial");
    store["aa-units"] = "SI";
    expect(loadUnits().preset).toBe("SI");
  });

  it("keeps a custom setting across a reload", () => {
    store["aa-units"] = "Imperial"; // the new key wins over the old one
    const u = custom({ ...presetMap("SI"), Pa: "GPa", m: "cm" }, "SI");
    saveUnits(u);
    expect(JSON.parse(store[UNITS_KEY]).preset).toBe("Custom");
    const back = loadUnits();
    expect(back).toEqual(u);
    expect(displayUnit("Pa", back)).toBe("GPa");
  });

  it("ignores a broken saved value", () => {
    store[UNITS_KEY] = "{not json";
    expect(loadUnits()).toEqual(SI);
    store[UNITS_KEY] = JSON.stringify({ preset: "Metric", custom: {} });
    expect(loadUnits()).toEqual(SI);
  });
});
