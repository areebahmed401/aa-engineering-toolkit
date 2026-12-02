// Editor for the "Drawn polygon" section: an SVG canvas (grid, snapping) for one outline and any number of holes,
// plus an editable coordinate table of the active loop. Coordinates: z right, y up (metres in the state).
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  loopError, loopName, loopsOf, makeView, setLoop, snapPoint, type Loops, type Point, type Pt, type View,
} from "../lib/structural";
import { formatNumber } from "../lib/units";
import { cn } from "./ui";
import type { Conversion } from "./NumberInput";

type Props = {
  value: Loops;
  onChange: (v: Loops) => void;
  lengthConv: Conversion;
  snapChoices: number[]; // m
};

const W = 520;
const H = 360;
const HIT = 11; // px

/** Number box for table cells: edits an SI value in display units, keeps the text while focused. */
function Cell({ value, conv, onChange, label, testId }: { value: number; conv: Conversion; onChange: (v: number) => void; label: string; testId: string }) {
  const show = (v: number) => (Number.isFinite(v) ? String(Number.parseFloat(conv.fromSI(v).toPrecision(8))) : "");
  const [text, setText] = useState(show(value));
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!focused) {
      setText(show(value));
      setBad(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, conv.unit, focused]);
  return (
    <input aria-label={label} data-testid={testId} inputMode="decimal" value={text}
      className={cn("input w-full min-w-[4.5rem] px-2 py-1 font-mono text-xs", bad && "border-fail")}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        const n = Number(t.replace(",", "."));
        setBad(t.trim() === "" || Number.isNaN(n));
        if (t.trim() !== "" && !Number.isNaN(n)) onChange(conv.toSI(n));
      }} />
  );
}

/** Nearest point within `tol` (world units) over all loops: [loop, index] or null. The active loop is searched first, so it wins ties. */
function hitPoint(loops: Pt[][], p: Point, tol: number, active: number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestD = tol;
  const order = [active, ...loops.map((_, k) => k).filter((k) => k !== active)];
  for (const k of order) {
    for (let i = 0; i < loops[k].length; i++) {
      const d = Math.hypot(loops[k][i].z - p[0], loops[k][i].y - p[1]);
      if (d < bestD) {
        best = [k, i];
        bestD = d;
      }
    }
  }
  return best;
}

export function PolygonEditor({ value, onChange, lengthConv, snapChoices }: Props) {
  const [active, setActive] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const [hover, setHover] = useState<Point | null>(null);
  const [snapState, setSnapState] = useState(snapChoices[2] ?? snapChoices[0]);
  const svgRef = useRef<SVGSVGElement>(null);
  const frozen = useRef<View | null>(null);
  const snap = snapChoices.includes(snapState) ? snapState : (snapChoices[2] ?? snapChoices[0]);
  const lenFmt = (m: number) => `${formatNumber(lengthConv.fromSI(m), 4)} ${lengthConv.unit}`;

  const loops = loopsOf(value);
  const act = Math.min(active, loops.length - 1);
  const pts = loops[act];
  const edit = (k: number, next: Pt[]) => onChange(setLoop(value, k, next));

  // view (y flipped so that y points up on screen): all geometry with room around it to click into
  const all = loops.flat();
  const zs = all.map((p) => p.z);
  const ys = all.map((p) => p.y);
  const ext = Math.max(0.1, zs.length ? Math.max(...zs) - Math.min(...zs) : 0, ys.length ? Math.max(...ys) - Math.min(...ys) : 0);
  const pad = 0.2 * ext;
  const box: Point[] = zs.length
    ? [[Math.min(...zs) - pad, -(Math.max(...ys) + pad)], [Math.max(...zs) + pad, -(Math.min(...ys) - pad)]]
    : [[-0.05, -0.15], [0.15, 0.05]];
  const live = makeView(box, W, H, 16, 0.1);
  const view = drag && frozen.current ? frozen.current : live;
  const px = (p: Point): Point => view.toPx([p[0], -p[1]]);
  const toWorld = (p: Point): Point => {
    const w = view.toWorld(p);
    return [w[0], -w[1]];
  };
  const pxOf = (q: Pt) => px([q.z, q.y]);

  const canvasPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = svgRef.current!.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    svgRef.current?.focus();
    const world = toWorld(canvasPoint(e));
    const hit = hitPoint(loops, world, HIT / view.s, act);
    if (hit) {
      frozen.current = view;
      svgRef.current?.setPointerCapture(e.pointerId);
      setActive(hit[0]);
      setSel(hit[1]);
      setDrag(hit);
      return;
    }
    const q = snapPoint(world, snap);
    edit(act, [...pts, { z: q[0], y: q[1] }]);
    setSel(pts.length);
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const q = snapPoint(toWorld(canvasPoint(e)), snap);
    setHover(q);
    if (drag && loops[drag[0]]?.[drag[1]]) {
      edit(drag[0], loops[drag[0]].map((p, i) => (i === drag[1] ? { z: q[0], y: q[1] } : p)));
    }
  };

  const onUp = () => {
    setDrag(null);
    frozen.current = null;
  };

  const remove = (k: number, i: number) => {
    edit(k, loops[k].filter((_, m) => m !== i));
    setSel(null);
  };

  const addHole = () => {
    onChange({ ...value, holes: [...value.holes, []] });
    setActive(value.holes.length + 1);
    setSel(null);
  };
  const deleteHole = () => {
    if (act === 0) return;
    onChange({ ...value, holes: value.holes.filter((_, i) => i !== act - 1) });
    setActive(act - 1);
    setSel(null);
  };

  // grid lines at multiples of the snap step, coarsened until they are at least 9 px apart
  const [wx0, wy1] = toWorld([0, 0]);
  const [wx1, wy0] = toWorld([W, H]);
  const mult = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((m) => m * snap * view.s >= 9) ?? 1000;
  const g = snap * mult;
  const lines = { minor: "", major: "" };
  for (let kx = Math.ceil(wx0 / g); kx <= Math.floor(wx1 / g); kx++) {
    lines[kx % 5 === 0 ? "major" : "minor"] += `M${px([kx * g, 0])[0].toFixed(1)} 0V${H}`;
  }
  for (let ky = Math.ceil(wy0 / g); ky <= Math.floor(wy1 / g); ky++) {
    lines[ky % 5 === 0 ? "major" : "minor"] += `M0 ${px([0, ky * g])[1].toFixed(1)}H${W}`;
  }
  const origin = px([0, 0]);

  const path = (l: Pt[], close: boolean) => l.map((q, i) => `${i ? "L" : "M"}${pxOf(q)[0].toFixed(1)} ${pxOf(q)[1].toFixed(1)}`).join("") + (close ? "Z" : "");
  const fill = loops.filter((l) => l.length >= 3).map((l) => path(l, true)).join(" ");
  const warnings = loops.map((l, k) => loopError(l, k)).filter((m): m is string => m !== null);
  const hint = "Click the grid to add a point to the active loop; drag a point to move it; select a point and press Delete to remove it.";

  return (
    <div className="space-y-3" data-testid="polygon-editor">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Loop being edited">
          {loops.map((_, k) => (
            <button key={k} type="button" aria-pressed={act === k} data-testid={`poly-loop-${k}`}
              className={cn("rounded-lg border px-2.5 py-1.5 text-xs transition", act === k ? "border-primary bg-primary text-on-primary" : "border-border text-muted hover:text-ink")}
              onClick={() => { setActive(k); setSel(null); }}>
              {loopName(k)}
            </button>
          ))}
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="poly-add-hole" onClick={addHole}>
            <Plus className="h-3.5 w-3.5" /> Add hole
          </button>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="poly-delete-hole" disabled={act === 0} onClick={deleteHole}>
            <Trash2 className="h-3.5 w-3.5" /> Delete hole
          </button>
        </div>
        <label className="block">
          <span className="label">Snap</span>
          <select className="input py-1 text-xs" value={snap} data-testid="poly-snap" aria-label="Grid snap step" onChange={(e) => setSnapState(Number(e.target.value))}>
            {snapChoices.map((s) => <option key={s} value={s}>{lenFmt(s)}</option>)}
          </select>
        </label>
      </div>
      <p className="text-xs text-muted">{hint}</p>

      <div className="overflow-hidden rounded-xl border border-border bg-bg/60">
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none text-ink outline-none" role="img" tabIndex={0}
          aria-label="Polygon editor canvas" data-testid="poly-canvas" style={{ touchAction: "none", cursor: drag ? "grabbing" : "crosshair" }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={() => setHover(null)}
          onKeyDown={(e) => {
            if ((e.key === "Delete" || e.key === "Backspace") && sel !== null && pts[sel]) {
              e.preventDefault();
              remove(act, sel);
            }
          }}>
          <path d={lines.minor} className="stroke-border" strokeWidth={0.6} fill="none" opacity={0.7} />
          <path d={lines.major} className="stroke-border" strokeWidth={1} fill="none" />
          <g className="text-muted" stroke="currentColor" strokeWidth={1.2} opacity={0.8}>
            <line x1={0} y1={origin[1]} x2={W} y2={origin[1]} />
            <line x1={origin[0]} y1={0} x2={origin[0]} y2={H} />
          </g>
          <text x={W - 8} y={H - 8} fontSize={11} textAnchor="end" className="fill-current text-muted">z →   y ↑</text>

          {fill && <path d={fill} fillRule="evenodd" className="fill-primary/20" data-testid="poly-fill" />}
          {loops.map((l, k) => l.length > 1 && (
            <path key={k} d={path(l, l.length >= 3)} fill="none" strokeWidth={k === act ? 2.4 : 1.6} strokeLinejoin="round"
              className={k === act ? "stroke-primary" : "stroke-current text-muted"} strokeDasharray={k > 0 ? "6 3" : undefined} />
          ))}
          {hover && <circle cx={px(hover)[0]} cy={px(hover)[1]} r={3.5} className="fill-primary/60" />}

          {loops.map((l, k) => l.map((q, i) => {
            const p = pxOf(q);
            const on = k === act;
            return (
              <g key={`${k}-${i}`} data-testid={`poly-node-${k}-${i}`}>
                <circle cx={p[0]} cy={p[1]} r={on ? 5.5 : 3.5} stroke="currentColor" strokeWidth={1.4}
                  className={on && sel === i ? "fill-primary" : "fill-surface"} />
                {on && <text x={p[0] + 8} y={p[1] - 8} fontSize={11} fontWeight={600} className="fill-current"
                  style={{ paintOrder: "stroke", stroke: "rgb(var(--surface))", strokeWidth: 3 }}>{i}</text>}
              </g>
            );
          }))}
        </svg>
      </div>
      <div className="text-right font-mono text-xs text-muted" data-testid="poly-cursor">{hover ? `z ${lenFmt(hover[0])} · y ${lenFmt(hover[1])}` : " "}</div>

      {warnings.length > 0 && (
        <div className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm" data-testid="poly-warning">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <span>{warnings.join(" ")}</span>
        </div>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-semibold text-muted">{loopName(act)}: {pts.length} point{pts.length === 1 ? "" : "s"}</span>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" data-testid="poly-add-point" aria-label="Add point"
            onClick={() => {
              const last = pts[pts.length - 1];
              edit(act, [...pts, { z: last ? last.z + snap : 0, y: last ? last.y : 0 }]);
              setSel(pts.length);
            }}>
            <Plus className="h-3.5 w-3.5" /> Point
          </button>
        </div>
        <div className="max-h-64 overflow-auto rounded-lg border border-border">
          <table className="w-full text-xs" data-testid="poly-table">
            <thead className="sticky top-0 bg-surface text-left text-muted">
              <tr><th className="px-2 py-1 font-medium">#</th><th className="px-1 py-1 font-medium">z [{lengthConv.unit}]</th><th className="px-1 py-1 font-medium">y [{lengthConv.unit}]</th><th /></tr>
            </thead>
            <tbody>
              {pts.map((q, i) => (
                <tr key={i} className={cn("border-t border-border", sel === i && "bg-primary/10")} onClick={() => setSel(i)}>
                  <td className="px-2 py-1 font-mono text-muted">{i}</td>
                  <td className="px-1 py-1"><Cell value={q.z} conv={lengthConv} label={`${loopName(act)} point ${i} z`} testId={`poly-point-${i}-z`}
                    onChange={(v) => edit(act, pts.map((p, m) => (m === i ? { ...p, z: v } : p)))} /></td>
                  <td className="px-1 py-1"><Cell value={q.y} conv={lengthConv} label={`${loopName(act)} point ${i} y`} testId={`poly-point-${i}-y`}
                    onChange={(v) => edit(act, pts.map((p, m) => (m === i ? { ...p, y: v } : p)))} /></td>
                  <td className="px-1 py-1 text-right">
                    <button type="button" className="rounded p-1 text-muted hover:text-fail" aria-label={`Delete ${loopName(act)} point ${i}`}
                      data-testid={`poly-point-${i}-delete`} onClick={() => remove(act, i)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-[11px] text-muted">The loop closes itself (last point back to the first). Holes are cut out of the outline.</p>
      </div>
    </div>
  );
}
