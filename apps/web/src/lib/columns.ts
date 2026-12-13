import { useCallback, useState } from "react";

/** The width of the element the ref is put on, followed as it changes; Infinity before it is known. */
export function useWidth(): [(el: HTMLElement | null) => (() => void) | undefined, number] {
  const [width, setWidth] = useState(Infinity);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setWidth(el.clientWidth || Infinity);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export interface Fit {
  /** The least width the column can be read at. */
  min: number;
  /** The column may go when the table is too narrow, 1 first; a column without it always stays. */
  drop?: number;
}

/** The columns a table has room for. */
export function fitColumns<C extends Fit>(columns: C[], width: number): C[] {
  const shown = [...columns];
  for (const c of columns.filter((x) => x.drop).sort((a, b) => a.drop! - b.drop!)) {
    if (shown.reduce((n, x) => n + x.min, 0) <= width) break;
    shown.splice(shown.indexOf(c), 1);
  }
  return shown;
}
