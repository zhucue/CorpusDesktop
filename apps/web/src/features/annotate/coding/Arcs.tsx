import { useLayoutEffect, useRef, useState } from "react";
import type { DocumentSpan } from "../../../api";
import { layRelations, type RelationArc, type RelationEnd } from "../../../components/annot/geometry";
import { RelationArcs, type FlowRelation } from "../../../components/annot/RelationArcs";
import { pairKey } from "./model";

/**
 * Relations over the text (contracts/p20.md §2.5). Only those within a screen of what is in view are measured and drawn;
 * scrolling on by half a screen does it again.
 */
export function Arcs({ relations, spans, level, first, drawn, selected, onSelect }: {
  relations: FlowRelation[];
  spans: ReadonlyMap<string, DocumentSpan>;
  level: ReadonlyMap<string, number>;
  /** The number of the first sentence of the segment. */
  first: number;
  /** Changes whenever the marks do. */
  drawn: unknown;
  selected: { span: string; relation: string | null } | null;
  onSelect: (r: FlowRelation) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [arcs, setArcs] = useState<RelationArc<FlowRelation>[]>([]);
  const measured = useRef(0);
  useLayoutEffect(() => {
    // not by the handle of the text: that is set after this effect when the text opens
    const box = svg.current!.parentElement!;
    const scroller = box.parentElement!;
    const measure = () => {
      measured.current = scroller.scrollTop;
      const origin = box.getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      const lines = box.querySelectorAll<HTMLElement>("[data-line]");
      if (!relations.length || !lines.length) return setArcs((old) => (old.length ? [] : old));
      // the sentences within a screen of the view
      const bound = (y: number) => {
        let [lo, hi] = [0, lines.length - 1];
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (lines[mid].getBoundingClientRect().bottom < y) lo = mid + 1;
          else hi = mid;
        }
        return lo + first;
      };
      const from = bound(view.top - view.height);
      const to = bound(view.bottom + view.height);
      const near = relations.filter((r) => {
        const [a, b] = [spans.get(r.from)?.sentence_index, spans.get(r.to)?.sentence_index];
        return a !== undefined && b !== undefined && Math.max(a, b) >= from && Math.min(a, b) <= to;
      });
      const places = new Map<string, RelationEnd | null>();
      const place = (id: string) => {
        let at = places.get(id);
        if (at === undefined) {
          const parts = lines[spans.get(id)!.sentence_index - first]?.querySelectorAll(`[data-mark="${CSS.escape(id)}"] [data-cp]`) ?? [];
          const boxes = [...parts].flatMap((part) => [...part.getClientRects()]).filter((r) => r.width > 0);
          const top = Math.min(...boxes.map((r) => r.top));
          const line = boxes.filter((r) => r.top - top < 4);
          const left = Math.min(...line.map((r) => r.left)) - origin.left;
          const right = Math.max(...line.map((r) => r.right)) - origin.left;
          at = boxes.length ? { x: (left + right) / 2, y: top - origin.top, left, right } : null;
          places.set(id, at);
        }
        return at;
      };
      setArcs(layRelations(near, place, (shared) => level.get(pairKey(shared[0])) ?? 1).arcs);
    };
    measure();
    if (!relations.length) return;
    let frame = 0;
    const scrolled = () => {
      if (Math.abs(scroller.scrollTop - measured.current) < scroller.clientHeight / 2) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    scroller.addEventListener("scroll", scrolled, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", scrolled);
      ro?.disconnect();
    };
  }, [relations, spans, level, first, drawn]);
  const strong = (r: FlowRelation) => !!selected && !selected.relation && (r.from === selected.span || r.to === selected.span);
  const crossing = new Set(relations.filter((r) => spans.get(r.from)?.sentence_index !== spans.get(r.to)?.sentence_index).map((r) => r.id));
  return (
    <svg ref={svg} className="rel-svg cd-arcs" aria-hidden={!arcs.length}>
      <RelationArcs arcs={arcs} selected={selected?.relation} strong={strong} thin={(r) => crossing.has(r.id)} onSelect={onSelect} />
    </svg>
  );
}
