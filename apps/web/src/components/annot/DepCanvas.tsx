import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DepGraph } from "./DepGraph";
import { layoutDeps, type DepLayout } from "./geometry";
import { scrollWithin } from "./scroll";

const FIT_MIN = 0.85;
const FIT_MAX = 1.2;
const LONG_MIN = 0.75;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Scale of the tree in the editor box. A sentence that fits at FIT_MIN or more is scaled to fill the box (and centred);
 * a longer one is scaled to the box height (LONG_MIN–FIT_MAX) and scrolls sideways (`long`).
 */
export function canvasScale(width: number, height: number, box: { w: number; h: number }): { scale: number; long: boolean } {
  if (width * FIT_MIN <= box.w) return { scale: clamp(Math.min(box.w / width, box.h / height), FIT_MIN, FIT_MAX), long: false };
  return { scale: clamp(box.h / height, LONG_MIN, FIT_MAX), long: true };
}

/** Overview strip of a long sentence: token marks and the visible window, as fractions (0–1) of the sentence width. */
export function overview(layout: DepLayout, view: { left: number; width: number; total: number }) {
  const W = layout.width;
  return {
    marks: layout.tokens.map((t) => ({ index: t.index, x: (t.x - t.w / 2) / W, w: t.w / W })),
    win: view.total > 0 ? { x: clamp(view.left / view.total, 0, 1), w: clamp(view.width / view.total, 0, 1) } : { x: 0, w: 1 },
  };
}

/** scrollLeft that centres the sentence position `f` (0–1, a click on the strip). */
export function scrollForOverview(f: number, clientWidth: number, scrollWidth: number): number {
  return clamp(f * scrollWidth - clientWidth / 2, 0, Math.max(0, scrollWidth - clientWidth));
}

type GraphProps = Omit<Parameters<typeof DepGraph>[0], "scale">;

/**
 * The dependency editor's canvas: one row of tokens that fills the editor height. Short sentences are scaled to fill
 * the box; long ones scroll sideways (wheel, the overview strip, or following the selected token) without a scroll bar.
 * The strip shows the whole sentence: unconfirmed tokens, the selected one and the visible window; click or drag it.
 */
export function DepCanvas({ pending, ...graph }: GraphProps & { pending?: number[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState({ left: 0, width: 0, total: 0 });
  const layout = useMemo(() => layoutDeps(graph.tokens, graph.arcs), [graph.tokens, graph.arcs]);
  const { scale, long } = size ? canvasScale(layout.width, layout.height, size) : { scale: 1, long: false };

  const sync = () => {
    const el = box.current;
    if (!el) return;
    const next = { left: el.scrollLeft, width: el.clientWidth, total: el.scrollWidth };
    setView((v) => (v.left === next.left && v.width === next.width && v.total === next.total ? v : next));
  };

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = Math.floor(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
      const h = Math.floor(el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
      if (w > 0 && h > 0) setSize((b) => (b && b.w === w && b.h === h ? b : { w, h }));
      sync();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // the selected token stays in view with room for its nearby arcs (a fifth of the width each side), centred after a jump
  useEffect(() => {
    const el = box.current;
    const tok = el?.querySelector(".dtk.sel");
    if (!el || !tok) return;
    scrollWithin(el, tok, "x", Math.round(el.clientWidth / 5));
    scrollWithin(el, tok, "y");
    sync();
  }, [graph.selected, scale, layout, size]);

  // a vertical wheel scrolls a long sentence sideways (unless the tree is also taller than the box)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || el.scrollHeight > el.clientHeight + 1 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const ov = long ? overview(layout, view) : null;
  const pend = new Set(pending ?? []);
  function jump(e: React.PointerEvent<HTMLDivElement>) {
    const el = box.current;
    if (!el) return;
    const r = e.currentTarget.getBoundingClientRect();
    el.scrollLeft = scrollForOverview(r.width ? (e.clientX - r.left) / r.width : 0, el.clientWidth, el.scrollWidth);
    sync();
  }

  return (
    <div className="depcanvas">
      <div className="depbox" ref={box} onScroll={sync}>
        <DepGraph {...graph} scale={scale} drawIn={false} />
      </div>
      {ov && (
        <div
          className="dep-ov"
          aria-hidden
          data-testid="dep-overview"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            jump(e);
          }}
          onPointerMove={(e) => e.buttons === 1 && jump(e)}
        >
          {ov.marks.map((m) => (
            <i
              key={m.index}
              className={m.index === graph.selected ? "sel" : pend.has(m.index) ? "pend" : ""}
              style={{ left: `${m.x * 100}%`, width: `${m.w * 100}%` }}
            />
          ))}
          <span className="dep-ov-win" style={{ left: `${ov.win.x * 100}%`, width: `${ov.win.w * 100}%` }} />
        </div>
      )}
    </div>
  );
}
