// Presets bar of tab 1 · Beam design: named snapshots of the beam design and its loading, kept in this browser
// (localStorage), with export to and import from a .json file.
import { FileDown, FileUp, RotateCcw, Save, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { download } from "../lib/report";
import {
  deletePreset, loadPresets, mergePresets, mergeSectionPresets, parsePresets, parseSectionPresets, presetOf, presetState, savePresets, upsertPreset,
  serializePresets, type BeamPreset, type StructuralState,
} from "../lib/structural";
import { useSectionPresets } from "./BeamSectionPresets";

type Update = (patch: Partial<StructuralState> | ((s: StructuralState) => Partial<StructuralState>)) => void;

export function BeamPresetsBar({ state, defaults, update }: { state: StructuralState; defaults: StructuralState; update: Update }) {
  const [presets, setPresets] = useState<BeamPreset[]>(loadPresets);
  const [sectionPresets, setSectionPresets] = useSectionPresets(); // saved from the sections; they travel in the Export file
  const [current, setCurrent] = useState("");
  const [naming, setNaming] = useState<string | null>(null); // the name being typed for "Save as…"
  const [confirm, setConfirm] = useState(false); // the typed name exists: ask before overwriting
  const [message, setMessage] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const store = (list: BeamPreset[]) => {
    setPresets(list);
    savePresets(list);
  };
  const load = (name: string) => {
    setCurrent(name);
    setMessage(null);
    const p = presets.find((x) => x.name === name);
    if (p) {
      update(presetState(defaults, p.state));
      setMessage(`Loaded "${name}".`);
    }
  };
  const save = (force: boolean) => {
    const name = (naming ?? "").trim();
    if (!name) return;
    if (!force && presets.some((p) => p.name === name)) return setConfirm(true);
    store(upsertPreset(presets, { name, state: presetOf(state) }));
    setCurrent(name);
    setNaming(null);
    setConfirm(false);
    setMessage(`Saved "${name}".`);
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    const sections = parseSectionPresets(text) ?? [];
    const list = parsePresets(text) ?? (sections.length ? [] : null); // an old file has no section presets
    if (!list) return setMessage(`${f.name} is not a presets file.`);
    store(mergePresets(presets, list));
    if (sections.length) setSectionPresets(mergeSectionPresets(sectionPresets, sections));
    const n = (c: number, what: string) => `${c} ${what}${c === 1 ? "" : "s"}`;
    setMessage(`Imported ${n(list.length, "preset")}${sections.length ? ` and ${n(sections.length, "section preset")}` : ""}.`);
  };

  return (
    <div className="card space-y-2 p-3" data-testid="presets">
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto min-w-[10rem] flex-1 py-1.5 text-sm" value={current} aria-label="Presets" data-testid="preset-select"
          onChange={(e) => load(e.target.value)}>
          <option value="">{presets.length ? "Load a preset…" : "No saved presets"}</option>
          {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        {/* picking the selected name again fires no change event: this reloads it after edits */}
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="preset-reload" disabled={!current} onClick={() => load(current)}>
          <RotateCcw className="h-3.5 w-3.5" /> Reload
        </button>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="preset-save" onClick={() => { setNaming(current); setConfirm(false); setMessage(null); }}>
          <Save className="h-3.5 w-3.5" /> Save as…
        </button>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="preset-delete" disabled={!current}
          onClick={() => { store(deletePreset(presets, current)); setMessage(`Deleted "${current}".`); setCurrent(""); }}>
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </button>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="preset-export" disabled={!presets.length && !sectionPresets.length}
          onClick={() => download("beam-presets.json", serializePresets(presets, sectionPresets), "application/json")}>
          <FileDown className="h-3.5 w-3.5" /> Export
        </button>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="preset-import" onClick={() => file.current?.click()}>
          <FileUp className="h-3.5 w-3.5" /> Import
        </button>
        <input ref={file} type="file" accept=".json,application/json" className="hidden" data-testid="preset-file"
          onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      {naming !== null && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); save(confirm); }}>
          <input className="input w-auto flex-1 py-1.5 text-sm" autoFocus placeholder="Preset name" aria-label="Preset name" value={naming} data-testid="preset-name"
            onChange={(e) => { setNaming(e.target.value); setConfirm(false); }} />
          {confirm ? (
            <>
              <span className="text-xs text-warn" data-testid="preset-overwrite-note">"{naming.trim()}" exists.</span>
              <button type="submit" className="btn-primary px-2 py-1 text-xs" data-testid="preset-overwrite">Overwrite</button>
            </>
          ) : (
            <button type="submit" className="btn-primary px-2 py-1 text-xs" disabled={!naming.trim()} data-testid="preset-save-confirm">Save</button>
          )}
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => { setNaming(null); setConfirm(false); }}>Cancel</button>
        </form>
      )}
      {message && <p className="text-xs text-muted" data-testid="preset-message">{message}</p>}
      <p className="text-xs text-muted">A preset keeps this tab and the Loading tab (section, materials, span, supports, loads), saved in this browser; Export / Import move presets (and the section presets saved from the sections below) between browsers.</p>
    </div>
  );
}
