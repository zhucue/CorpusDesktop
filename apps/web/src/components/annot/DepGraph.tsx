import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { posCat } from "../../lib/pos";
import { headFromDrop, layoutDeps, tokenAt, type GraphArc, type GraphToken } from "./geometry";
import "./annot.css";

/** `fit`: one row scales to the box between these bounds; a sentence that would need less than FIT_MIN wraps into rows. */
const FIT_MIN = 0.85;
const FIT_MAX = 1.2;

/**
 * Dependency arcs above a token row (SVG). Arcs draw in on mount (remount with a new key to replay);
 * suggested arcs are dashed. Interactive when handlers are given: click a token, click a relation label,
 * drag an arc's head end (or the root tick's top) onto another token to change the head.
 * With `fit` the drawing follows its parent box (the editor): one row scaled to the box, or for a long sentence rows that
 * wrap at the box width (an arc to a head in another row becomes a tick labelled "relation → head"), so nothing is cut
 * at the side and the height is used.
 */
export function DepGraph({
  tokens,
  arcs,
  selected,
  highlight,
  onSelectToken,
  onSelectArc,
  onHeadChange,
  posColor,
  label,
  fit,
}: {
  tokens: GraphToken[];
  arcs: GraphArc[];
  selected?: number | null;
  highlight?: number[];
  onSelectToken?: (index: number) => void;
  onSelectArc?: (dep: number) => void;
  onHeadChange?: (dep: number, head: number) => void;
  posColor?: boolean;
  label?: string;
  fit?: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = fit ? svg.current?.parentElement : null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = Math.floor(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
      const h = Math.floor(el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
      if (w > 0 && h > 0) setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const single = useMemo(() => layoutDeps(tokens, arcs), [tokens, arcs]);
  const { layout, scale } = useMemo(() => {
    if (!fit || !box) return { layout: single, scale: 1 };
    if (single.width * FIT_MIN <= box.w) return { layout: single, scale: Math.min(FIT_MAX, Math.max(FIT_MIN, Math.min(box.w / single.width, box.h / single.height))) };
    // rows: at full size, or a little smaller when that fits the height; otherwise full size and the editor scrolls down
    for (const s of [1, 0.95, 0.9, FIT_MIN]) {
      const rows = layoutDeps(tokens, arcs, { maxWidth: box.w / s });
      if (rows.height * s <= box.h) return { layout: rows, scale: s };
    }
    return { layout: layoutDeps(tokens, arcs, { maxWidth: box.w }), scale: 1 };
  }, [fit, box, single, tokens, arcs]);
  const [drag, setDrag] = useState<{ dep: number; head: number; from: number; fromY: number; x: number; y: number } | null>(null);
  const hl = new Set(highlight ?? []);
  const n = layout.arcs.length;
  // Arcs draw in one after another on mount; later changes (a new head, a confirmation) redraw only that arc, at once.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), 900 + n * 90);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rootI = settled ? 0 : n;

  function point(e: React.PointerEvent): { x: number; y: number } {
    const box = svg.current!.getBoundingClientRect();
    const k = box.width ? layout.width / box.width : 1;
    return { x: (e.clientX - box.left) * k, y: (e.clientY - box.top) * k };
  }

  function startDrag(e: React.PointerEvent, dep: number, head: number, from: number, fromY: number) {
    if (!onHeadChange) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = point(e);
    setDrag({ dep, head, from, fromY, ...p });
  }

  const target = drag ? tokenAt(layout, drag.x, drag.y) : null;

  return (
    <svg
      ref={svg}
      className={`depsvg ${onHeadChange ? "editable" : ""} ${onSelectToken ? "clickable" : ""} ${posColor ? "poscolor" : ""}`}
      width={layout.width * scale}
      height={layout.height * scale}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={label ?? `依存树：${tokens.map((t) => t.form).join(" ")}`}
      onPointerMove={drag ? (e) => setDrag({ ...drag, ...point(e) }) : undefined}
      onPointerUp={
        drag
          ? (e) => {
              const p = point(e);
              const head = headFromDrop(layout, drag.dep, drag.head, p.x, p.y);
              setDrag(null);
              if (head != null) onHeadChange?.(drag.dep, head);
            }
          : undefined
      }
      onPointerCancel={() => setDrag(null)}
    >
      {layout.tokens.map((t) => {
        return (
          <g
            key={`t${t.index}`}
            className={`dtk ${selected === t.index ? "sel" : ""} ${hl.has(t.index) ? "hl" : ""} ${target === t.index ? "drop" : ""}`}
            data-index={t.index}
            onClick={onSelectToken ? () => onSelectToken(t.index) : undefined}
            onMouseDown={(e) => e.preventDefault()}
          >
            <rect className="dtk-bg" x={t.x - t.w / 2} y={t.y0 + 2} width={t.w} height={42} rx={8}/>
            <text className="dtk-form" x={t.x} y={t.y0 + 22} textAnchor="middle">
              {t.form}
            </text>
            {t.pos && (
              <text className="dtk-pos" x={t.x} y={t.y0 + 38} textAnchor="middle" data-c={posCat(t.pos)}>
                {t.pos}
              </text>
            )}
          </g>
        );
      })}
      {[...layout.arcs]
        .sort((a, b) => b.lvl - a.lvl)
        .map((a, i) => {
          const o = settled ? 0 : n - 1 - i;
          const active = selected === a.dep;
          return (
            <g key={`a${a.dep}-${a.head}-${a.suggested ? "s" : "c"}`} className={`darc ${a.suggested ? "sugg" : ""} ${active ? "on" : ""} ${drag?.dep === a.dep ? "dragging" : ""}`} data-dep={a.dep} data-head={a.head}>
              <path className="arc draw" style={{ ["--i" as string]: o }} pathLength={a.suggested ? undefined : 1} d={a.path} />
              <polygon className="arrow" style={{ ["--i" as string]: o }} points={`${a.xd - 4},${a.y0 - 9} ${a.xd + 4},${a.y0 - 9} ${a.xd},${a.y0 - 1}`} />
              <g
                className={`rel ${onSelectArc ? "click" : ""}`}
                style={{ ["--i" as string]: o }}
                onClick={onSelectArc ? () => onSelectArc(a.dep) : undefined}
                onMouseDown={(e) => e.preventDefault()}
                role={onSelectArc ? "button" : undefined}
                aria-label={onSelectArc ? `${a.label}，改关系` : undefined}
              >
                <rect className="rel-bg" x={a.mx - a.lw / 2} y={a.my - 9} width={a.lw} height={14} rx={3} />
                <text x={a.mx} y={a.my + 2} textAnchor="middle">
                  {a.label}
                </text>
              </g>
              {onHeadChange && (
                <circle className="handle" cx={a.xh} cy={a.y0 - 3} r={5} onPointerDown={(e) => startDrag(e, a.dep, a.head, a.xd, a.y0 - 2)}>
                  <title>拖到另一个词以改中心词</title>
                </circle>
              )}
            </g>
          );
        })}
      {layout.roots.map((r0) => (
        <g key={`r${r0.dep}-${r0.head}-${r0.suggested ? "s" : "c"}`} className={`darc root ${r0.suggested ? "sugg" : ""} ${selected === r0.dep ? "on" : ""}`} data-dep={r0.dep} data-head={r0.head}>
          <path className="arc draw" style={{ ["--i" as string]: rootI }} pathLength={r0.suggested ? undefined : 1} d={r0.path} />
          <polygon className="arrow" style={{ ["--i" as string]: rootI }} points={`${r0.x - 4},${r0.y0 - 9} ${r0.x + 4},${r0.y0 - 9} ${r0.x},${r0.y0 - 1}`} />
          <g
            className={`rel ${onSelectArc ? "click" : ""}`}
            style={{ ["--i" as string]: rootI }}
            onClick={onSelectArc ? () => onSelectArc(r0.dep) : undefined}
            onMouseDown={(e) => e.preventDefault()}
            role={onSelectArc ? "button" : undefined}
            aria-label={onSelectArc ? `${r0.label}，改关系` : undefined}
          >
            <rect className="rel-bg" x={r0.lx} y={r0.top + 2} width={r0.lw} height={14} rx={3} />
            <text x={r0.lx + 4} y={r0.top + 13}>
              {r0.label}
            </text>
          </g>
          {onHeadChange && (
            <circle className="handle" cx={r0.x} cy={r0.top} r={5} onPointerDown={(e) => startDrag(e, r0.dep, r0.head, r0.x, r0.y0 - 2)}>
              <title>拖到另一个词以改中心词</title>
            </circle>
          )}
        </g>
      ))}
      {drag && (
        <path
          className="drag-line"
          d={`M${drag.from} ${drag.fromY} Q${(drag.from + drag.x) / 2} ${Math.min(drag.y, drag.fromY) - 30} ${drag.x} ${drag.y}`}
        />
      )}
    </svg>
  );
}
