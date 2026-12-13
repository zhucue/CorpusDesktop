import { useLayoutEffect, useState } from "react";
import { useLocation } from "react-router";

/** How far down each page was scrolled when the user left it, by history entry and for the life of the tab. */
const kept = new Map<string, number>();

/** The state of a link that leads back to a page: the history entry to take up again. */
export interface BackState {
  entry?: string;
}
/** The state of a link from a table to one of its rows: the history entry of the table, for the link back. */
export interface FromTable {
  table?: string;
}

/**
 * The box a page scrolls in comes back where it was left: with the browser's 后退, or by a link that names the entry.
 * `find` is asked for the box once the page is `ready`, and again with every change of the address. `top` is set while
 * the page stands where the user had left it.
 */
export function useKeptScroll(find: () => HTMLElement | null | undefined, ready: boolean): { entry: string; top: number | undefined } {
  const { key, state } = useLocation();
  const [opened] = useState(() => ({ key, top: kept.get(key) ?? kept.get((state as BackState | null)?.entry ?? "") }));
  const top = opened.key === key ? opened.top : undefined;
  useLayoutEffect(() => {
    const box = ready ? find() : null;
    if (!box) return;
    if (top !== undefined) box.scrollTop = top;
    const keep = () => void kept.set(key, box.scrollTop);
    keep();
    // the page itself tells the window
    const teller = box === document.documentElement ? window : box;
    teller.addEventListener("scroll", keep, { passive: true });
    return () => teller.removeEventListener("scroll", keep);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- find looks in the document
  }, [ready, key]);
  return { entry: key, top };
}
