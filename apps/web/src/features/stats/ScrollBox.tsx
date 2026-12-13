import { useLayoutEffect, useRef } from "react";

/** How far each scrolling part of a result was scrolled, [down, right] by its name. */
export type Scrolled = Record<string, [number, number]>;

/** The page as a whole, kept the same way under "page". */
export function usePageScroll(scrolled: Scrolled) {
  useLayoutEffect(() => {
    const page = document.documentElement;
    page.scrollTop = scrolled.page?.[0] ?? 0;
    const onScroll = () => (scrolled.page = [page.scrollTop, page.scrollLeft]);
    window.addEventListener("scroll", onScroll);
    return () => window.removeEventListener("scroll", onScroll);
  }, [scrolled]);
}

/** A scrolling part of a result: it comes back where it was left. */
export function ScrollBox({ name, scrolled, className, children }: { name: string; scrolled: Scrolled; className: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const at = scrolled[name];
    if (!at || !ref.current) return;
    [ref.current.scrollTop, ref.current.scrollLeft] = at;
    // only where it is put up: the part is left to the user then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className={className} ref={ref} onScroll={(e) => e.target === e.currentTarget && (scrolled[name] = [e.currentTarget.scrollTop, e.currentTarget.scrollLeft])}>
      {children}
    </div>
  );
}
