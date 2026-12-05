// Helpers shared by the structural page and its tabs: unit conversions, snap steps and the card / error box layout bits.
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { Conversion } from "../components/NumberInput";
import { cn } from "../components/ui";
import { displayUnit, toDisplay, toSI, type Units } from "../lib/units";

export function unitConv(siUnit: string, system: Units): Conversion {
  return { unit: displayUnit(siUnit, system), toSI: (v) => toSI(v, siUnit, system), fromSI: (v) => toDisplay(v, siUnit, system) };
}

const SNAP_METRIC = [0.001, 0.002, 0.005, 0.01, 0.02];
const SNAP_INCH = [0.00127, 0.00254, 0.00635, 0.0127, 0.0254]; // 0.05, 0.1, 0.25, 0.5, 1 in

/** Grid snap steps (m) of the section drawing editors: round values in the length display unit. */
export function snapChoices(units: Units): number[] {
  return ["in", "ft"].includes(displayUnit("m", units)) ? SNAP_INCH : SNAP_METRIC;
}

export function Card({ title, children, className, aside }: { title: string; children: ReactNode; className?: string; aside?: ReactNode }) {
  return (
    <section className={cn("card p-5", className)}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="flex gap-2 rounded-xl border border-fail/30 bg-fail/5 p-3 text-sm text-fail" data-testid="run-error">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

/** Small segmented switch (same look on every structural tab). */
export function Toggle<T extends string>({ label, value, options, onChange, testId }: {
  label: string; value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; testId: string;
}) {
  return (
    <div className="inline-flex rounded-lg border border-border p-0.5 text-xs" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} data-testid={`${testId}-${o.value}`} title={o.title}
          className={cn("rounded-md px-2.5 py-1 transition", value === o.value ? "bg-primary text-on-primary" : "text-muted hover:text-ink")}
          onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
