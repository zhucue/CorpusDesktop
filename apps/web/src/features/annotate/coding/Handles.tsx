import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DocSentence, DocumentSpan } from "../../../api";
import { cpAtPoint, graphemeBounds } from "../../../components/annot/spans";
import type { ReadingHandle } from "../../../components/reading";
import { sentenceAt } from "./model";

interface Ends {
  start: number;
  end: number;
}

/** The place in the text under the pointer, between two characters; null beside the text. */
function pointAt(scroller: HTMLElement, sentences: DocSentence[], x: number, y: number): number | null {
  const under = (px: number) => document.elementFromPoint(px, y)?.closest<HTMLElement>("[data-line]");
  const view = scroller.getBoundingClientRect();
  if (x < view.left || x > view.right) return null;
  const line = under(x);
  const text = line?.querySelector<HTMLElement>("[data-text]");
  if (!line || !text || !scroller.contains(line)) return null;
  const cp = cpAtPoint(text, x, y);
  if (cp === null) return null;
  const s = sentences[Number(line.dataset.line) - sentences[0].idx];
  // combining characters stay whole
  const at = cp - s.start_cp;
  const bounds = graphemeBounds(s.text);
  return s.start_cp + bounds.reduce((best, b) => (Math.abs(b - at) < Math.abs(best - at) ? b : best), bounds[0] ?? 0);
}

/** An end that would stand on a space goes back to the text: a span neither begins nor ends with one. */
function trimmed(sentences: DocSentence[], { start, end }: Ends): Ends | null {
  const chars = (s: DocSentence) => [...s.text];
  let a = start;
  let b = end;
  for (;;) {
    const s = sentenceAt(sentences, a);
    if (a >= s.end_cp) a = sentences[s.idx - sentences[0].idx + 1]?.start_cp ?? b;
    else if (/\s/.test(chars(s)[a - s.start_cp])) a++;
    else break;
    if (a >= b) return null;
  }
  for (;;) {
    const s = sentenceAt(sentences, b - 1);
    if (b > s.end_cp) b = s.end_cp;
    else if (/\s/.test(chars(s)[b - 1 - s.start_cp])) b--;
    else break;
    if (b <= a) return null;
  }
  return { start: a, end: b };
}

/**
 * The two ends of the selected span, to drag (contracts/p20.md §2.6). The text follows while they are dragged (`onDrag`);
 * letting go saves.
 */
export function Handles({ text, sentences, span, drawn, onDrag, onSave }: {
  text: RefObject<ReadingHandle | null>;
  sentences: DocSentence[];
  span: Pick<DocumentSpan, "id"> & Ends;
  /** Changes whenever the marks do. */
  drawn: unknown;
  onDrag: (ends: Ends | null) => void;
  onSave: (ends: Ends) => void;
}) {
  const at = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState<Record<"start" | "end", { x: number; y: number; h: number } | null>>({ start: null, end: null });
  const [held, setHeld] = useState<"start" | "end" | null>(null);

  useLayoutEffect(() => {
    const box = at.current?.parentElement;
    if (!box) return;
    const measure = () => {
      const origin = box.getBoundingClientRect();
      const edge = (cp: number, side: "left" | "right") => {
        const s = sentenceAt(sentences, cp);
        const boxes = [...box.querySelectorAll(`[data-line="${s.idx}"] [data-mark="${CSS.escape(span.id)}"] [data-cp]`)].flatMap((part) => [...part.getClientRects()]).filter((r) => r.width > 0);
        const r = side === "left" ? boxes[0] : boxes[boxes.length - 1];
        return r && sentences[0].start_cp <= cp && cp < sentences[sentences.length - 1].end_cp ? { x: r[side] - origin.left, y: r.top - origin.top, h: r.height } : null;
      };
      const next = { start: edge(span.start, "left"), end: edge(span.end - 1, "right") };
      setPlaces((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [sentences, span.id, span.start, span.end, drawn]);

  const latest = useRef({ span, sentences, onDrag, onSave });
  latest.current = { span, sentences, onDrag, onSave };
  useEffect(() => {
    const scroller = text.current?.scroller;
    if (!held || !scroller) return;
    const was = { start: latest.current.span.start, end: latest.current.span.end };
    let now: Ends = was;
    const move = (e: PointerEvent) => {
      const { sentences, onDrag } = latest.current;
      const cp = pointAt(scroller, sentences, e.clientX, e.clientY);
      if (cp === null) return;
      const next = held === "start" ? { start: Math.min(cp, was.end - 1), end: was.end } : { start: was.start, end: Math.max(cp, was.start + 1) };
      if (next.start === now.start && next.end === now.end) return;
      now = next;
      onDrag(now);
    };
    const finish = (save: boolean) => {
      setHeld(null);
      const ends = save ? trimmed(latest.current.sentences, now) : null;
      latest.current.onDrag(null);
      if (ends && (ends.start !== was.start || ends.end !== was.end)) latest.current.onSave(ends);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key, true);
    document.documentElement.classList.add("cd-dragging");
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key, true);
      document.documentElement.classList.remove("cd-dragging");
    };
  }, [held, text]);

  return (
    <div ref={at} className={`cd-handles${held ? " held" : ""}`}>
      {(["start", "end"] as const).map((side) => {
        const p = places[side];
        return (
          p && (
            <span
              key={side}
              className={side}
              role="separator"
              aria-label={side === "start" ? "拖动起点" : "拖动终点"}
              style={{ left: p.x, top: p.y, height: p.h }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                setHeld(side);
              }}
              onMouseDown={(e) => e.preventDefault()}
            />
          )
        );
      })}
    </div>
  );
}
