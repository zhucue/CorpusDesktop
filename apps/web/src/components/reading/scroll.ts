import { lineNumber } from "./selection";

/** Sentences `from` to `to`, both included. */
export interface LineRange {
  from: number;
  to: number;
}

export const lineAt = (text: HTMLElement, idx: number) => text.querySelector<HTMLElement>(`[data-line="${idx}"]`);

/** The part of the screen the text shows in, below the names of the columns. */
function viewOf(scroller: HTMLElement, text: HTMLElement): { top: number; bottom: number } {
  const { top, bottom } = scroller.getBoundingClientRect();
  return { top: top + ((text.previousElementSibling as HTMLElement | null)?.offsetHeight ?? 0), bottom };
}

/** Puts the sentences in the middle of the view; more of them than fit begin at its top. */
function centre(scroller: HTMLElement, text: HTMLElement, { from, to }: LineRange) {
  const first = lineAt(text, from);
  if (!first) return;
  const view = viewOf(scroller, text);
  const start = first.getBoundingClientRect().top;
  const end = (lineAt(text, to) ?? first).getBoundingClientRect().bottom;
  scroller.scrollTop += start - view.top - Math.max(16, (view.bottom - view.top - (end - start)) / 2);
}

/** Brings an element of the text to the middle of the view, unless it stands in it already, clear of the edges. */
export function intoView(scroller: HTMLElement, text: HTMLElement, el: Element | null) {
  if (!el) return;
  const view = viewOf(scroller, text);
  const { top, bottom } = el.getBoundingClientRect();
  if (top >= view.top + EDGE && bottom <= view.bottom - EDGE) return;
  scroller.scrollTop += top - view.top - Math.max(EDGE, (view.bottom - view.top - (bottom - top)) / 2);
}
const EDGE = 48;

/** How long the page may still settle under an opened text: fonts, the sidebar folding. */
const SETTLES = 1000;

/** Goes to the sentences and keeps them in the middle while the page settles, until the user scrolls. Returns the end of it. */
export function followTarget(scroller: HTMLElement, text: HTMLElement, target: LineRange): () => void {
  centre(scroller, text, target);
  if (typeof ResizeObserver === "undefined") return () => {};
  const ro = new ResizeObserver(() => centre(scroller, text, target));
  ro.observe(text);
  ro.observe(scroller);
  const stop = () => {
    ro.disconnect();
    clearTimeout(timer);
    for (const type of ["wheel", "pointerdown", "keydown", "touchmove"]) scroller.removeEventListener(type, stop);
  };
  const timer = setTimeout(stop, SETTLES);
  for (const type of ["wheel", "pointerdown", "keydown", "touchmove"]) scroller.addEventListener(type, stop, { passive: true });
  return stop;
}

/** The current sentence while it is in view, else the first whose beginning is. */
export function lineInView(scroller: HTMLElement, text: HTMLElement, current: LineRange | null | undefined): number | null {
  const view = viewOf(scroller, text);
  const inside = (line: HTMLElement | null) => {
    const top = line?.getBoundingClientRect().top;
    return top !== undefined && top >= view.top && top < view.bottom;
  };
  if (current && inside(lineAt(text, current.from))) return current.from;
  const lines = text.querySelectorAll<HTMLElement>("[data-line]");
  if (!lines.length) return null;
  let [lo, hi] = [0, lines.length - 1];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].getBoundingClientRect().top < view.top) lo = mid + 1;
    else hi = mid;
  }
  return lineNumber(lines[lo]);
}
