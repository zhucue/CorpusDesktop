import type { AnnotStatus } from "../../api";
import type { RelationArc } from "./geometry";
import "./annot.css";

export interface FlowRelation {
  id: string;
  from: string;
  to: string;
  label: string;
  status: AnnotStatus;
}

interface Props {
  arcs: RelationArc<FlowRelation>[];
  /** They are drawn as the text appears. */
  drawn?: boolean;
  selected?: string | null;
  /** Drawn heavier, as the selected one; drawn finer. */
  strong?: (r: FlowRelation) => boolean;
  thin?: (r: FlowRelation) => boolean;
  onSelect?: (r: FlowRelation) => void;
}

/** Arcs with their arrows, then the labels on top: a shared arc never runs over the labels of its group. */
export function RelationArcs({ arcs, drawn, selected, strong, thin, onSelect }: Props) {
  const cls = (r: FlowRelation) => `rarc ${r.status}${thin?.(r) ? " thin" : ""}${r.id === selected || strong?.(r) ? " on" : ""}`;
  return (
    <>
      {arcs.map(({ relation: r, path, x2, y2 }, i) => (
        <g key={r.id} className={cls(r)} data-rel={r.id}>
          <path className={drawn ? "draw" : undefined} style={{ ["--i" as string]: i }} pathLength={drawn && r.status !== "suggested" ? 1 : undefined} d={path} />
          <polygon points={`${x2 - 4},${y2 - 7} ${x2 + 4},${y2 - 7} ${x2},${y2}`} />
        </g>
      ))}
      {arcs.map(({ relation: r, mx, my, lw, bg }) => (
        <g key={r.id} className={cls(r)}>
          {bg && <rect className="rbg" x={bg.x} y={my - 9} width={bg.w} height={16} rx={4} />}
          <g
            className={`rlab${onSelect ? " click" : ""}`}
            onClick={onSelect && ((e) => (e.stopPropagation(), onSelect(r)))}
            onMouseDown={(e) => e.preventDefault()}
            role={onSelect ? "button" : undefined}
            aria-label={onSelect ? `${r.label}，选择关系` : undefined}
          >
            <rect x={mx - lw / 2} y={my - 9} width={lw} height={16} rx={4} />
            <text x={mx} y={my + 3} textAnchor="middle">
              {r.label}
            </text>
          </g>
        </g>
      ))}
    </>
  );
}
