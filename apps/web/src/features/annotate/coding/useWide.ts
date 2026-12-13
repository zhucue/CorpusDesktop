import { useLayoutEffect, useState, type RefObject } from "react";

/** The text keeps this width beside the cards; below it they lie over it (contracts/p20.md §2.4). */
const LEAST = 540;

/** Whether the three columns stand side by side in the width the page has. */
export function useWide(page: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = page.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const style = getComputedStyle(el);
      const taken = parseFloat(style.getPropertyValue("--cd-left")) + parseFloat(style.getPropertyValue("--cd-cards"));
      setWide(!(el.clientWidth - taken < LEAST));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [page]);
  return wide;
}
