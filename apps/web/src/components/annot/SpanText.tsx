import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AnnotStatus } from "../../api";
import { ARC_LEVEL, layRelations, type RelationArc } from "./geometry";
import { RelationArcs, type FlowRelation } from "./RelationArcs";
import { cpLength, cpSlice, glueStart, segmentText, spanLevels, tagAnchor } from "./spans";
import "./annot.css";

/** A run of text in the flow; `cp` is the code point of its first character. */
export interface FlowPiece {
  key: string;
  cp: number;
  text: string;
}

export interface FlowSpan {
  id: string;
  start: number;
  end: number;
  label: string;
  status: AnnotStatus;
  /** Colour index 1–8. */
  color: number;
}

const NO_RELATIONS: FlowRelation[] = [];

/**
 * Text with span underlines (stacked when nested or overlapping), a label tag after each span and relation arcs above
 * it: the span card of the assistant. Spans are made and changed on the coding page.
 */
export function SpanText({ pieces, spans, relations = NO_RELATIONS, className, label }: { pieces: FlowPiece[]; spans: FlowSpan[]; relations?: FlowRelation[]; className?: string; label?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [arcs, setArcs] = useState<{ arcs: RelationArc<FlowRelation>[]; levels: number }>({ arcs: [], levels: 0 });
  const levels = useMemo(() => spanLevels(spans), [spans]);
  const byId = useMemo(() => new Map(spans.map((s) => [s.id, s])), [spans]);

  /* relation arcs follow the rendered text */
  const measure = useCallback(() => {
    const root = box.current;
    if (!root) return;
    const r0 = root.getBoundingClientRect();
    const firstLine = (id: string) => {
      const rects = [...root.querySelectorAll(`[data-sid="${id.replace(/"/g, '\\"')}"]`)].flatMap((el) => {
        const rs = [...el.getClientRects()];
        return rs.length ? rs : [el.getBoundingClientRect()];
      });
      if (!rects.length) return null;
      const top = Math.min(...rects.map((r) => r.top));
      const line = rects.filter((r) => r.top - top < 4);
      const left = Math.min(...line.map((r) => r.left));
      const right = Math.max(...line.map((r) => r.right));
      return { x: (left + right) / 2 - r0.left, y: top - r0.top, left: left - r0.left, right: right - r0.left };
    };
    const next = layRelations(
      relations.filter((r) => r.status !== "rejected"),
      firstLine,
    );
    setArcs((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [relations]);

  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const tag = (s: FlowSpan) => (
    <span key={`t${s.id}`} className={`stag ${s.status}`} data-c={s.color} data-tag={s.id}>
      {s.label}
    </span>
  );

  return (
    <div ref={box} className={`spanbox ${className ?? ""}`} style={{ paddingTop: 14 + arcs.levels * ARC_LEVEL + (arcs.levels ? 12 : 0) }}>
      <div className="span-flow" role="document" aria-label={label}>
        {pieces.map((p, pi) => {
          const len = cpLength(p.text);
          const chars = [...p.text];
          const local = spans.filter((s) => s.end > p.cp && s.start < p.cp + len).map((s) => ({ ...s, start: Math.max(s.start, p.cp) - p.cp, end: Math.min(s.end, p.cp + len) - p.cp }));
          // label tags of spans ending in this piece, placed after the word the span ends in (inner span first)
          const tagsAt = new Map<number, FlowSpan[]>();
          for (const s of [...spans].sort((x, y) => x.end - y.end || y.start - x.start)) {
            if (s.end <= p.cp || s.end > p.cp + len) continue;
            const at = tagAnchor(chars, s.end - p.cp);
            tagsAt.set(at, [...(tagsAt.get(at) ?? []), s]);
          }
          const cuts = [...tagsAt.keys()].flatMap((at) => [at, glueStart(chars, at) ?? at]);
          const segs = segmentText(len, local, levels, cuts);
          const prevEnd = pi > 0 ? pieces[pi - 1].cp + cpLength(pieces[pi - 1].text) : p.cp;
          return (
            <Fragment key={p.key}>
              {pi > 0 && p.cp > prevEnd && " "}
              {segs.map((g) => {
                let node: React.ReactNode = <span data-cp={p.cp + g.start}>{cpSlice(p.text, g.start, g.end)}</span>;
                for (const id of [...g.ids].reverse()) {
                  const s = byId.get(id)!;
                  node = (
                    <span className={`smk ${s.status}`} data-sid={id} data-c={s.color || undefined} style={{ ["--lv" as string]: levels.get(id) ?? 0 }}>
                      {node}
                    </span>
                  );
                }
                const ends = tagsAt.get(g.end);
                // the tags stay on the line of the word (or short text) before them
                return ends && g.end - g.start <= 24 ? (
                  <span key={g.start} className="sglue">
                    {node}
                    {ends.map(tag)}
                  </span>
                ) : (
                  <Fragment key={g.start}>
                    {node}
                    {ends?.map(tag)}
                  </Fragment>
                );
              })}
            </Fragment>
          );
        })}
      </div>
      {arcs.arcs.length > 0 && (
        <svg className="rel-svg" aria-hidden>
          <RelationArcs arcs={arcs.arcs} drawn />
        </svg>
      )}
    </div>
  );
}
