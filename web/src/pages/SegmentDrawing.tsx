// Wall editor of one Custom cross section segment of the beam design (segments 2 … N): its own nodes and walls,
// independent of the main section and of the other segments. Collapsible, open the first time.
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { modulusConv } from "../components/MaterialsEditor";
import { ShearFlowEditor } from "../components/ShearFlowEditor";
import { useEngine } from "../lib/engine";
import { segmentGeometry, shearError, type ShearGeometry, type StructuralState } from "../lib/structural";
import type { UnitSystem } from "../lib/units";
import type { Update } from "./BeamDesignControls";
import { smallLength } from "./structuralShared";

const SNAP_SI = [0.001, 0.002, 0.005, 0.01, 0.02];
const SNAP_IMPERIAL = [0.00127, 0.00254, 0.00635, 0.0127, 0.0254]; // 0.05, 0.1, 0.25, 0.5, 1 in

export function SegmentDrawing({ state, k, update, units }: { state: StructuralState; k: number; update: Update; units: UnitSystem }) {
  const { choices } = useEngine();
  const [open, setOpen] = useState(true);
  const geometry = segmentGeometry(state, k);
  const metals = choices?.materials.metal ?? [];
  const materialOptions = [
    { value: "", label: "(main)" }, ...metals.map((m) => ({ value: m, label: m })), ...state.customMaterials.map((m) => ({ value: m.name, label: m.name })),
  ];
  const setDrawing = (g: ShearGeometry) =>
    update((s) => ({ design: { ...s.design, segments: s.design.segments.map((x, j) => (j === k ? { ...x, nodes: g.nodes, walls: g.walls } : x)) } }));

  return (
    <div className="mt-2 rounded-lg border border-border bg-surface" data-testid={`segment-${k}-drawing`}>
      <button type="button" className="flex w-full items-center gap-1 px-3 py-2 text-xs font-semibold text-muted hover:text-ink" aria-expanded={open}
        data-testid={`segment-${k}-drawing-toggle`} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Edit drawing
      </button>
      {open && (
        <div className="border-t border-border p-3">
          <ShearFlowEditor value={geometry} onChange={setDrawing} centroid={null} lengthConv={smallLength(units)} modulusConv={modulusConv(units)}
            snapChoices={units === "SI" ? SNAP_SI : SNAP_IMPERIAL} error={shearError(geometry)} hideG materialOptions={materialOptions} />
        </div>
      )}
    </div>
  );
}
