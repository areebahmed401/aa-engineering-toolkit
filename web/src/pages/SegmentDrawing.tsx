// Wall editor of one Custom cross section segment of the beam design (segments 2 … N): its own nodes and walls,
// independent of the main section and of the other segments. Collapsible, open the first time.
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { ShearFlowEditor } from "../components/ShearFlowEditor";
import { useEngine } from "../lib/engine";
import { segmentGeometry, shearError, type ShearGeometry, type StructuralState } from "../lib/structural";
import type { Units } from "../lib/units";
import type { Update } from "./BeamDesignControls";
import { snapChoices, unitConv } from "./structuralShared";


export function SegmentDrawing({ state, k, update, units }: { state: StructuralState; k: number; update: Update; units: Units }) {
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
          <ShearFlowEditor value={geometry} onChange={setDrawing} centroid={null} lengthConv={unitConv("m", units)} modulusConv={unitConv("Pa", units)}
            snapChoices={snapChoices(units)} error={shearError(geometry)} hideG materialOptions={materialOptions} />
        </div>
      )}
    </div>
  );
}
