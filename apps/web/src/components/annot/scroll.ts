/**
 * Scroll `el` into view inside `container` only (never the page), keeping `pad` px clear of the edges: by as little as
 * needed when it is partly visible (J/K and arrow steps), to the middle when it is out of view (a jump, a deep link,
 * another layer). An element taller than the container shows its start.
 */
export function scrollWithin(container: HTMLElement | null, el: Element | null | undefined, axis: "x" | "y" = "y", pad = axis === "y" ? 16 : 24) {
  if (!container || !el) return;
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const [lo, hi, rlo, rhi] = axis === "y" ? [c.top, c.bottom, r.top, r.bottom] : [c.left, c.right, r.left, r.right];
  let d = 0;
  if (rhi - rlo > hi - lo - 2 * pad) d = rlo - lo - pad;
  else if (rhi <= lo || rlo >= hi) d = (rlo + rhi) / 2 - (lo + hi) / 2;
  else if (rlo < lo + pad) d = rlo - lo - pad;
  else if (rhi > hi - pad) d = rhi - hi + pad;
  if (!d) return;
  if (axis === "y") container.scrollTop += d;
  else container.scrollLeft += d;
}
