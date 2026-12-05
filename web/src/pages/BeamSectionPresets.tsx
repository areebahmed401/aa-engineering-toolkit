// Section presets of tab 1 · Beam design: one section (shape, dimensions, drawn walls, the custom materials it uses) saved
// in this browser, separate from the setup presets. Every section (the main section card, each segment) shows the same list.
import { Save, Trash2 } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import {
  applySectionPreset, deleteSectionPreset, parseSectionPresets, saveCustomMaterials, saveSectionPresets, sectionPresetOf, SECTION_PRESETS_KEY,
  upsertSectionPreset, type SectionPreset, type StructuralState,
} from "../lib/structural";
import type { Update } from "./BeamDesignControls";

// the saved list is shared by every section's controls (and the setup presets' Export / Import): a tiny store over localStorage
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
const rawList = (): string => {
  try {
    return localStorage.getItem(SECTION_PRESETS_KEY) ?? "";
  } catch {
    return "";
  }
};

/** The section presets saved in this browser; re-read whenever any section's controls change them. */
export function useSectionPresets(): [SectionPreset[], (list: SectionPreset[]) => void] {
  const raw = useSyncExternalStore(subscribe, rawList);
  const list = useMemo(() => (raw ? (parseSectionPresets(raw) ?? []) : []), [raw]);
  return [list, (next) => {
    saveSectionPresets(next);
    listeners.forEach((f) => f());
  }];
}

/** "Section preset" select, "Save section as preset…" and delete for segment `k` (0 = the main section); `prefix` makes the test ids. */
export function SectionPresetControls({ state, k, update, prefix }: { state: StructuralState; k: number; update: Update; prefix: string }) {
  const [presets, setPresets] = useSectionPresets();
  const [current, setCurrent] = useState("");
  const [naming, setNaming] = useState<string | null>(null); // the name being typed for "Save section as preset…"
  const [confirm, setConfirm] = useState(false); // the typed name exists: ask before overwriting
  const [message, setMessage] = useState<string | null>(null);
  const id = `${prefix}-section-preset`;

  const load = (name: string) => {
    setCurrent(name);
    setMessage(null);
    const p = presets.find((x) => x.name === name);
    if (!p) return;
    update((s) => {
      const patch = applySectionPreset(s, k, p);
      if (patch.customMaterials) saveCustomMaterials(patch.customMaterials);
      return patch;
    });
  };
  const save = (force: boolean) => {
    const name = (naming ?? "").trim();
    const preset = name ? sectionPresetOf(state, k, name) : null;
    if (!preset) return;
    if (!force && presets.some((p) => p.name === name)) return setConfirm(true);
    setPresets(upsertSectionPreset(presets, preset));
    setCurrent(name);
    setNaming(null);
    setConfirm(false);
    setMessage(`Saved "${name}".`);
  };

  return (
    <div className="mt-2 space-y-2" data-testid={id}>
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto min-w-[9rem] flex-1 py-1 text-xs" value={current} aria-label="Section preset" data-testid={`${id}-select`}
          onChange={(e) => load(e.target.value)}>
          <option value="">{presets.length ? "Section preset…" : "No section presets"}</option>
          {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid={`${id}-save`}
          onClick={() => { setNaming(current); setConfirm(false); setMessage(null); }}>
          <Save className="h-3.5 w-3.5" /> Save section as preset…
        </button>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid={`${id}-delete`} disabled={!current} aria-label="Delete section preset"
          onClick={() => { setPresets(deleteSectionPreset(presets, current)); setMessage(`Deleted "${current}".`); setCurrent(""); }}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {naming !== null && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); save(confirm); }}>
          <input className="input w-auto flex-1 py-1 text-xs" autoFocus placeholder="Section preset name" aria-label="Section preset name" value={naming} data-testid={`${id}-name`}
            onChange={(e) => { setNaming(e.target.value); setConfirm(false); }} />
          {confirm ? (
            <>
              <span className="text-xs text-warn" data-testid={`${id}-overwrite-note`}>"{naming.trim()}" exists.</span>
              <button type="submit" className="btn-primary px-2 py-1 text-xs" data-testid={`${id}-overwrite`}>Overwrite</button>
            </>
          ) : (
            <button type="submit" className="btn-primary px-2 py-1 text-xs" disabled={!naming.trim()} data-testid={`${id}-save-confirm`}>Save</button>
          )}
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => { setNaming(null); setConfirm(false); }}>Cancel</button>
        </form>
      )}
      {message && <p className="text-xs text-muted" data-testid={`${id}-message`}>{message}</p>}
    </div>
  );
}
