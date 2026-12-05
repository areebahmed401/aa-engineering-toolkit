// Helpers for the pressure vessel builder page (asme.vessel_design): display units and the report.
import type { ResultField } from "./types";
import { displayUnit, formatNumber, toDisplay, type Units } from "./units";

export type VesselCheck = {
  item: string;
  clause: string;
  required: number;
  provided: number;
  unit: string;
  status: "PASS" | "FAIL";
};

export type VesselPart = { name: string; fields: ResultField[] };

// Vessel values follow the units setting (thickness in mm / in, pressure in MPa / psi with the presets).
export function vesselUnit(siUnit: string, system: Units): string {
  return displayUnit(siUnit, system);
}

export function vesselValue(value: unknown, siUnit: string, system: Units): string {
  return typeof value === "number" ? formatNumber(toDisplay(value, siUnit, system)) : formatNumber(value);
}

export function withUnit(value: unknown, siUnit: string, system: Units): string {
  const unit = vesselUnit(siUnit, system);
  const shown = vesselValue(value, siUnit, system);
  return unit && shown !== "—" ? `${shown} ${unit}` : shown;
}

export function field<T = unknown>(fields: ResultField[], name: string): T | undefined {
  return fields.find((f) => f.name === name)?.value as T | undefined;
}

/** Checks table, notes and disclaimer appended to the standard Markdown report. */
export function vesselReportSections(fields: ResultField[], system: Units): string {
  const checks = field<VesselCheck[]>(fields, "checks") ?? [];
  const notes = field<string[]>(fields, "notes") ?? [];
  const disclaimer = field<string>(fields, "disclaimer") ?? "";
  const lines = [
    "## Checks",
    "",
    "| Item | Clause | Required | Provided | Status |",
    "|---|---|---|---|---|",
    ...checks.map(
      (c) => `| ${c.item} | ${c.clause} | ${withUnit(c.required, c.unit, system)} | ${withUnit(c.provided, c.unit, system)} | ${c.status} |`,
    ),
  ];
  if (notes.length) lines.push("", "## Notes", "", ...notes.map((n) => `- ${n}`));
  if (disclaimer) lines.push("", `> ${disclaimer}`);
  return lines.join("\n") + "\n";
}
