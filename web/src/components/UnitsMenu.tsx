// Header units control: SI / Imperial / Custom presets and a "Customise…" dialog with a display unit per quantity type.
import { Settings2, X } from "lucide-react";
import { useRef } from "react";
import { usePrefs } from "../lib/prefs";
import { GROUPS, presetMap, QUANTITIES, unitFor, type BasePreset, type Preset, type Units } from "../lib/units";
import { cn } from "./ui";

/** The full per-quantity map currently in effect (start of a Custom setting). */
function currentMap(units: Units): Record<string, string> {
  return Object.fromEntries(QUANTITIES.map((q) => [q.key, unitFor(q.key, units).unit]));
}

function basePreset(units: Units): BasePreset {
  return units.preset === "Custom" ? (units.base ?? "SI") : units.preset;
}

export function UnitsMenu() {
  const { units, setUnits } = usePrefs();
  const dialog = useRef<HTMLDialogElement>(null);

  const choosePreset = (p: Preset) => {
    if (p === units.preset) return;
    // back to Custom: the rows chosen before, else a copy of the preset in use
    if (p === "Custom") {
      const kept = Object.keys(units.custom).length > 0;
      setUnits({ preset: "Custom", custom: kept ? units.custom : currentMap(units), base: kept ? (units.base ?? "SI") : basePreset(units) });
    }
    else setUnits({ preset: p, custom: units.custom, base: units.base });
  };
  const setRow = (key: string, unit: string) =>
    setUnits({ preset: "Custom", custom: { ...currentMap(units), [key]: unit }, base: basePreset(units) });
  const reset = (p: BasePreset) => setUnits({ preset: p, custom: presetMap(p), base: p });

  return (
    <div className="flex items-center gap-1">
      <div className="flex rounded-lg border border-white/15 p-0.5 text-xs" role="group" aria-label="Units">
        {(["SI", "Imperial", "Custom"] as const).map((p) => (
          <button
            key={p}
            type="button"
            data-testid={`units-${p}`}
            className={cn("rounded-md px-2 py-1 transition", units.preset === p ? "bg-primary text-on-primary" : "text-white/70 hover:text-white")}
            onClick={() => choosePreset(p)}
            aria-pressed={units.preset === p}
          >
            {p}
          </button>
        ))}
      </div>
      <button type="button" className="btn border border-white/15 p-2 text-white hover:bg-white/10" aria-label="Customise units" title="Customise units…"
        data-testid="units-customise" onClick={() => dialog.current?.showModal()}>
        <Settings2 className="h-4 w-4" />
      </button>
      <dialog ref={dialog} aria-labelledby="units-dialog-title" data-testid="units-dialog"
        className="w-[min(40rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/40"
        onClick={(e) => { if (e.target === dialog.current) dialog.current?.close(); }}>
        <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3">
          <h2 id="units-dialog-title" className="text-sm font-semibold">Display units</h2>
          <button type="button" className="btn p-1.5 text-muted hover:bg-bg hover:text-ink" aria-label="Close" data-testid="units-close"
            onClick={() => dialog.current?.close()}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">
          <p className="mb-3 text-xs text-muted">
            Calculations run in SI; these units are for inputs, results, charts and reports. Changing a row switches to Custom.
          </p>
          {GROUPS.map((g) => (
            <fieldset key={g} className="mb-4">
              <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{g}</legend>
              <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                {QUANTITIES.filter((q) => q.group === g).map((q) => (
                  <label key={q.key} className="flex items-center justify-between gap-2 text-sm">
                    <span>{q.label}</span>
                    <select className="input w-36 py-1 text-xs" value={unitFor(q.key, units).unit} disabled={q.units.length < 2}
                      data-testid={`unit-row-${q.key}`} onChange={(e) => setRow(q.key, e.target.value)}>
                      {q.units.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
          <button type="button" className="btn-ghost text-xs" data-testid="units-reset-SI" onClick={() => reset("SI")}>Reset to SI</button>
          <button type="button" className="btn-ghost text-xs" data-testid="units-reset-Imperial" onClick={() => reset("Imperial")}>Reset to Imperial</button>
          <button type="button" className="btn-primary text-xs" onClick={() => dialog.current?.close()}>Done</button>
        </div>
      </dialog>
    </div>
  );
}
