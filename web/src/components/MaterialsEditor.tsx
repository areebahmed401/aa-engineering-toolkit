// Fields of the selected custom material (name, E, ν, ρ, yield, tensile and compressive strength) and its delete button.
// Shown in its own "Custom materials" card, independent of which material is the main one.
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { customNameError, type CustomMaterial } from "../lib/structural";
import type { UnitSystem } from "../lib/units";
import { stressConv, unitConv } from "../pages/structuralShared";
import { NumberInput, type Conversion } from "./NumberInput";
import { cn } from "./ui";

/** Young's modulus in GPa (Msi). */
export const modulusConv = (system: UnitSystem): Conversion => {
  const f = system === "SI" ? 1e9 : 6.894757293168e9;
  return { unit: system === "SI" ? "GPa" : "Msi", toSI: (v) => v * f, fromSI: (v) => v / f };
};

const PLAIN: Conversion = { unit: "", toSI: (v) => v, fromSI: (v) => v };

type Props = {
  materials: CustomMaterial[];
  selected: string; // name of the custom material shown
  library: string[]; // library material names (not allowed as custom names)
  units: UnitSystem;
  onChange: (name: string, patch: Partial<CustomMaterial>) => void;
  onRename: (from: string, to: string) => void;
  onDelete: (name: string) => void;
};

/** Name box: a name is applied as soon as it is valid; an invalid one is flagged and reverts on blur. */
function NameField({ name, materials, library, onRename }: { name: string; materials: CustomMaterial[]; library: string[]; onRename: (to: string) => void }) {
  const [text, setText] = useState(name);
  useEffect(() => setText((t) => (t.trim() === name ? t : name)), [name]);
  const error = customNameError(text, materials, name, library);
  return (
    <div>
      <label className="label" htmlFor="custom-material-name">Name</label>
      <input id="custom-material-name" className={cn("input", error && "border-fail focus:border-fail focus:ring-fail/20")} value={text}
        data-testid="field-custom-name" maxLength={40}
        onChange={(e) => {
          setText(e.target.value);
          if (!customNameError(e.target.value, materials, name, library)) onRename(e.target.value.trim());
        }}
        onBlur={() => error && setText(name)} />
      {error && <p className="mt-1 text-xs text-fail" data-testid="custom-name-error">{error}</p>}
    </div>
  );
}

export function MaterialsEditor({ materials, selected, library, units, onChange, onRename, onDelete }: Props) {
  const m = materials.find((x) => x.name === selected);
  if (!m) return null;
  const set = (patch: Partial<CustomMaterial>) => onChange(m.name, patch);
  const stress = stressConv(units);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <NameField name={m.name} materials={materials} library={library} onRename={(to) => onRename(m.name, to)} />
      <NumberInput label="Young's modulus E" value={m.E} conv={modulusConv(units)} positive testId="field-custom-E" onChange={(v) => set({ E: v ?? 0 })} />
      <NumberInput label="Poisson's ratio ν" value={m.nu} conv={PLAIN} positive testId="field-custom-nu" onChange={(v) => set({ nu: v ?? 0 })} />
      <NumberInput label="Density ρ" value={m.rho} conv={unitConv("kg/m^3", units)} positive testId="field-custom-rho" onChange={(v) => set({ rho: v ?? 0 })} />
      <NumberInput label="Yield strength fy" value={m.yield_strength} conv={stress} positive testId="field-custom-yield" onChange={(v) => set({ yield_strength: v ?? 0 })} />
      <NumberInput label="Tensile strength f_t" value={m.f_t} conv={stress} positive nullable placeholder="= fy" testId="field-custom-ft" onChange={(v) => set({ f_t: v })} />
      <NumberInput label="Compressive strength f_c" value={m.f_c} conv={stress} positive nullable placeholder="= fy" testId="field-custom-fc" onChange={(v) => set({ f_c: v })} />
      <div className="flex items-end">
        <button type="button" className="btn-ghost text-xs" disabled={materials.length <= 1} data-testid="custom-material-delete"
          title={materials.length <= 1 ? "The last custom material stays" : "Delete this material; walls that use it switch to the main material"}
          onClick={() => onDelete(m.name)}>
          <Trash2 className="h-3.5 w-3.5" /> Delete material
        </button>
      </div>
    </div>
  );
}
