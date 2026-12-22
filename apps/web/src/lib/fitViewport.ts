import { useEffect, useState } from "react";

/**
 * Keeps the inspector inside the window: its height is what is left below its top (it sticks under the topbar once
 * the page scrolls), so the head and the 插入 bar stay visible and the body scrolls.
 */
export function useFitViewport(on: boolean) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!el || !on) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = Math.max(el.getBoundingClientRect().top, 0);
        el.style.maxHeight = `${Math.max(240, window.innerHeight - top - 16)}px`;
      });
    };
    fit();
    window.addEventListener("scroll", fit, true);
    window.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", fit, true);
      window.removeEventListener("resize", fit);
      el.style.maxHeight = "";
    };
  }, [el, on]);
  return setEl;
}
