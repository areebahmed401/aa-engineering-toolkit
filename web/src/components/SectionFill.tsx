// Filled cross-section path shared by the section drawing and the stress view. One solid outline (all library
// shapes, the drawn polygon) with holes uses a single evenodd path, whatever the holes' winding. Several solids
// (drawn walls: one overlapping strip per wall, all wound the same way) fill nonzero so overlaps at the joints
// stay solid; their holes (none today) are cut out with a mask.
import type { SVGProps } from "react";
import { polygonPath, type Point } from "../lib/structural";

type Props = {
  outer: Point[][]; holes: Point[][]; // already in pixel space
  maskId: string; box: [w: number, h: number];
} & Omit<SVGProps<SVGPathElement>, "d" | "fillRule" | "mask">;

export function SectionFill({ outer, holes, maskId, box, ...rest }: Props) {
  if (outer.length <= 1) return <path d={[...outer, ...holes].map(polygonPath).join(" ")} fillRule="evenodd" {...rest} />;
  const d = outer.map(polygonPath).join(" ");
  if (!holes.length) return <path d={d} fillRule="nonzero" {...rest} />;
  return (
    <>
      <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={box[0]} height={box[1]}>
        <rect x={0} y={0} width={box[0]} height={box[1]} fill="white" />
        <path d={holes.map(polygonPath).join(" ")} fill="black" fillRule="evenodd" />
      </mask>
      <path d={d} fillRule="nonzero" mask={`url(#${maskId})`} {...rest} />
    </>
  );
}
