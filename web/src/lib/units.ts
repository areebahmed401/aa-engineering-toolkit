// Display units. Python works in SI; the UI converts at the edges. Each SI unit string written by Python is a
// quantity type with a list of allowed display units; the units setting picks one per quantity type
// (presets SI / Imperial, or Custom: a choice per row).

export type Preset = "SI" | "Imperial" | "Custom";
export type BasePreset = Exclude<Preset, "Custom">;
/** The toolkit-wide units setting. `custom` (SI unit key -> display unit) is only read when preset is Custom;
 * rows it doesn't name fall back to `base` (the preset Custom was started from). */
export type Units = { preset: Preset; custom: Record<string, string>; base?: BasePreset };

export const UNITS_SI: Units = { preset: "SI", custom: {} };
export const UNITS_IMPERIAL: Units = { preset: "Imperial", custom: {} };

export type Conv = { unit: string; toSI: (v: number) => number; fromSI: (v: number) => number };

export type QuantityGroup = "Geometry" | "Mechanics" | "Thermal" | "Flow" | "Electrical" | "Other";
export const GROUPS: QuantityGroup[] = ["Geometry", "Mechanics", "Thermal", "Flow", "Electrical", "Other"];

type Quantity = { label: string; group: QuantityGroup; options: Conv[]; SI: string; Imperial: string };

// Offset conversions leave float noise (273.15 K - 273.15 → -1e-13): treat it as exactly zero.
const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);

const lin = (unit: string, factor: number): Conv => ({ unit, toSI: (v) => v * factor, fromSI: (v) => v / factor });
const same = (unit: string): Conv => lin(unit, 1);

const IN = 0.0254;
const FT = 0.3048;
const LBF = 4.448221615;
const LB = 0.45359237;
const PSI = 6894.757293168;
const BTU = 1055.05585;

const q = (label: string, group: QuantityGroup, SI: string, Imperial: string, options: Conv[]): Quantity => ({ label, group, SI, Imperial, options });

// SI unit (as written by the Python package) -> quantity type with its allowed display units and preset choices
const TABLE: Record<string, Quantity> = {
  // geometry
  m: q("Length", "Geometry", "mm", "in", [lin("mm", 1e-3), lin("cm", 1e-2), same("m"), lin("in", IN), lin("ft", FT)]),
  "m^2": q("Area", "Geometry", "mm²", "in²", [lin("mm²", 1e-6), lin("cm²", 1e-4), same("m²"), lin("in²", IN ** 2), lin("ft²", FT ** 2)]),
  "m^3": q("Volume / section modulus", "Geometry", "mm³", "in³",
    [lin("mm³", 1e-9), lin("cm³", 1e-6), lin("L", 1e-3), same("m³"), lin("in³", IN ** 3), lin("ft³", FT ** 3)]),
  "m^4": q("Second moment of area", "Geometry", "mm⁴", "in⁴", [lin("mm⁴", 1e-12), lin("cm⁴", 1e-8), same("m⁴"), lin("in⁴", IN ** 4)]),
  "m^6": q("Warping constant", "Geometry", "mm⁶", "in⁶", [lin("mm⁶", 1e-18), lin("cm⁶", 1e-12), same("m⁶"), lin("in⁶", IN ** 6)]),
  rad: q("Angle (rad)", "Geometry", "rad", "rad", [same("rad"), lin("°", Math.PI / 180)]),
  deg: q("Angle (°)", "Geometry", "°", "°", [same("°")]),
  "rad/m": q("Rate of twist", "Geometry", "rad/m", "rad/m",
    [same("rad/m"), lin("rad/mm", 1e3), lin("°/m", Math.PI / 180), lin("rad/in", 1 / IN), lin("rad/ft", 1 / FT)]),
  // mechanics
  Pa: q("Stress / pressure", "Mechanics", "MPa", "psi",
    [same("Pa"), lin("kPa", 1e3), lin("MPa", 1e6), lin("GPa", 1e9), lin("bar", 1e5), lin("psi", PSI), lin("ksi", PSI * 1e3), lin("Msi", PSI * 1e6)]),
  N: q("Force", "Mechanics", "kN", "lbf", [same("N"), lin("kN", 1e3), lin("MN", 1e6), lin("lbf", LBF), lin("kip", LBF * 1e3)]),
  "N·m": q("Moment / torque", "Mechanics", "kN·m", "lbf·in", [
    same("N·m"), lin("kN·m", 1e3), lin("N·mm", 1e-3), lin("lbf·ft", LBF * FT), lin("lbf·in", LBF * IN), lin("kip·in", LBF * 1e3 * IN), lin("kip·ft", LBF * 1e3 * FT),
  ]),
  "N/m": q("Line load / shear flow", "Mechanics", "kN/m", "lbf/ft",
    [same("N/m"), lin("kN/m", 1e3), lin("N/mm", 1e3), lin("lbf/ft", LBF / FT), lin("lbf/in", LBF / IN), lin("kip/ft", LBF * 1e3 / FT)]),
  "N·m/m": q("Distributed torque", "Mechanics", "kN·m/m", "lbf·in/in",
    [same("N·m/m"), lin("kN·m/m", 1e3), lin("lbf·ft/ft", LBF), lin("lbf·in/in", LBF)]),
  "N·m^2": q("Bending stiffness / bimoment", "Mechanics", "kN·m²", "lbf·ft²",
    [same("N·m²"), lin("kN·m²", 1e3), lin("N·mm²", 1e-6), lin("lbf·ft²", LBF * FT ** 2), lin("lbf·in²", LBF * IN ** 2), lin("kip·in²", LBF * 1e3 * IN ** 2)]),
  kg: q("Mass", "Mechanics", "kg", "lb", [lin("g", 1e-3), same("kg"), lin("t", 1e3), lin("lb", LB)]),
  "kg/m": q("Mass per length", "Mechanics", "kg/m", "lb/ft", [same("kg/m"), lin("lb/ft", LB / FT), lin("lb/in", LB / IN)]),
  "kg/m^3": q("Density", "Mechanics", "kg/m³", "lb/ft³", [same("kg/m³"), lin("g/cm³", 1e3), lin("lb/ft³", LB / FT ** 3), lin("lb/in³", LB / IN ** 3)]),
  // thermal
  K: q("Temperature", "Thermal", "°C", "°F", [
    { unit: "°C", toSI: (v) => v + 273.15, fromSI: (v) => snap(v - 273.15) },
    same("K"),
    { unit: "°F", toSI: (v) => (v - 32) / 1.8 + 273.15, fromSI: (v) => snap((v - 273.15) * 1.8 + 32) },
  ]),
  "ΔK": q("Temperature difference", "Thermal", "Δ°C", "Δ°F", [same("Δ°C"), same("ΔK"), lin("Δ°F", 1 / 1.8)]),
  "J/kg": q("Specific energy / enthalpy", "Thermal", "kJ/kg", "Btu/lb", [same("J/kg"), lin("kJ/kg", 1e3), lin("MJ/kg", 1e6), lin("Btu/lb", 2326)]),
  "J/(kg·K)": q("Specific heat / entropy", "Thermal", "kJ/(kg·K)", "Btu/(lb·°F)", [same("J/(kg·K)"), lin("kJ/(kg·K)", 1e3), lin("Btu/(lb·°F)", 4186.8)]),
  W: q("Power / heat rate", "Thermal", "kW", "Btu/h", [same("W"), lin("kW", 1e3), lin("MW", 1e6), lin("Btu/h", 0.29307107), lin("hp", 745.69987158)]),
  J: q("Energy", "Thermal", "kJ", "Btu", [same("J"), lin("kJ", 1e3), lin("MJ", 1e6), lin("kW·h", 3.6e6), lin("Btu", BTU)]),
  "W/m": q("Heat rate per length", "Thermal", "W/m", "Btu/(h·ft)", [same("W/m"), lin("kW/m", 1e3), lin("Btu/(h·ft)", 0.96152)]),
  "W/(m²·K)": q("Heat transfer coefficient", "Thermal", "W/(m²·K)", "Btu/(h·ft²·°F)",
    [same("W/(m²·K)"), lin("kW/(m²·K)", 1e3), lin("Btu/(h·ft²·°F)", 5.678263)]),
  "W/(m·K)": q("Thermal conductivity", "Thermal", "W/(m·K)", "Btu/(h·ft·°F)", [same("W/(m·K)"), lin("Btu/(h·ft·°F)", 1.730735)]),
  "m·K/W": q("Thermal resistance per length", "Thermal", "m·K/W", "h·ft·°F/Btu", [same("m·K/W"), lin("h·ft·°F/Btu", 1 / 0.96152 / 1.8)]),
  "1/K": q("Thermal expansion", "Thermal", "1/K", "1/K", [same("1/K"), lin("1/°F", 1.8)]),
  // flow
  "m/s": q("Velocity", "Flow", "m/s", "ft/s", [same("m/s"), lin("km/h", 1 / 3.6), lin("ft/s", FT)]),
  "m^3/s": q("Volume flow", "Flow", "m³/h", "gpm",
    [same("m³/s"), lin("m³/h", 1 / 3600), lin("L/s", 1e-3), lin("L/min", 1e-3 / 60), lin("gpm", 6.30901964e-5), lin("cfm", FT ** 3 / 60)]),
  "kg/s": q("Mass flow", "Flow", "kg/s", "lb/s", [same("kg/s"), lin("kg/h", 1 / 3600), lin("t/h", 1 / 3.6), lin("lb/s", LB), lin("lb/h", LB / 3600)]),
  "m^3/kg": q("Specific volume", "Flow", "m³/kg", "ft³/lb", [same("m³/kg"), lin("L/kg", 1e-3), lin("ft³/lb", FT ** 3 / LB)]),
  "Pa·s": q("Dynamic viscosity", "Flow", "mPa·s", "cP", [same("Pa·s"), lin("mPa·s", 1e-3), lin("cP", 1e-3)]),
  "kg/kg": q("Mass fraction", "Flow", "kg/kg", "lb/lb", [same("kg/kg"), lin("g/kg", 1e-3), same("lb/lb")]),
  "kg/mol": q("Molar mass", "Flow", "g/mol", "lb/lbmol", [lin("g/mol", 1e-3), same("kg/mol"), lin("lb/lbmol", 1e-3)]),
  // electrical (battery, materials)
  A: q("Current", "Electrical", "A", "A", [same("A")]),
  V: q("Voltage", "Electrical", "V", "V", [same("V")]),
  Ah: q("Charge", "Electrical", "A·h", "A·h", [lin("mA·h", 1e-3), same("A·h")]),
  Wh: q("Stored energy", "Electrical", "W·h", "W·h", [same("W·h"), lin("kW·h", 1e3)]),
  ohm: q("Resistance", "Electrical", "mΩ", "mΩ", [lin("mΩ", 1e-3), same("Ω")]),
  "W/cell": q("Power per cell", "Electrical", "W/cell", "W/cell", [same("W/cell")]),
  "Ω·m": q("Resistivity", "Electrical", "Ω·m", "Ω·m", [same("Ω·m"), lin("µΩ·cm", 1e-8)]),
  "S/m": q("Conductivity", "Electrical", "S/m", "S/m", [same("S/m"), lin("MS/m", 1e6)]),
  // other
  s: q("Time", "Other", "min", "min", [same("s"), lin("min", 60), lin("h", 3600)]),
  USD: q("Cost", "Other", "USD", "USD", [same("USD")]),
};

const TABLE_ALIASES: Record<string, string> = { "W/(m2·K)": "W/(m²·K)" };

/** Quantity types for the settings panel, in table order. */
export const QUANTITIES: { key: string; label: string; group: QuantityGroup; units: string[] }[] = Object.entries(TABLE).map(
  ([key, row]) => ({ key, label: row.label, group: row.group, units: row.options.map((o) => o.unit) }),
);

/** Display unit name of every quantity type for a preset (the start of a Custom setting). */
export function presetMap(preset: BasePreset): Record<string, string> {
  return Object.fromEntries(Object.entries(TABLE).map(([k, row]) => [k, row[preset]]));
}

/** The display conversion for an SI unit under the units setting (unknown units pass through). */
export function unitFor(siUnit: string, units: Units): Conv {
  const key = TABLE_ALIASES[siUnit] ?? siUnit;
  const row = TABLE[key];
  if (!row) return same(siUnit);
  const base: BasePreset = units.preset === "Custom" ? (units.base ?? "SI") : units.preset;
  const want = units.preset === "Custom" ? units.custom[key] : undefined;
  return row.options.find((o) => o.unit === want) ?? row.options.find((o) => o.unit === row[base]) ?? row.options[0];
}

export const conversion = unitFor;

export function displayUnit(siUnit: string, units: Units): string {
  return unitFor(siUnit, units).unit;
}

export function toDisplay(value: number, siUnit: string, units: Units): number {
  return unitFor(siUnit, units).fromSI(value);
}

export function toSI(value: number, siUnit: string, units: Units): number {
  return unitFor(siUnit, units).toSI(value);
}

/** Format a number with ~4 significant figures, switching to exponent form for very large/small values. */
export function formatNumber(value: unknown, digits = 4): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "number") return String(value);
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-3) return value.toExponential(digits - 1).replace("e+", "e");
  // 10^digits .. 1e6 (e.g. 25000 mm): whole number rather than toPrecision's "2.500e+4"
  if (abs >= 10 ** digits) return String(Math.round(value));
  const s = value.toPrecision(digits);
  return s.includes(".") && !s.includes("e") ? s.replace(/\.?0+$/, "") : s;
}

/** Value for an input box: display units, trimmed to a sensible precision. */
export function inputString(siValue: number, siUnit: string, units: Units): string {
  const v = toDisplay(siValue, siUnit, units);
  return String(Number.parseFloat(v.toPrecision(8)));
}

/** Short name of the setting for reports ("SI", "Imperial", "custom"). */
export function unitsLabel(units: Units): string {
  return units.preset === "Custom" ? "custom" : units.preset;
}
