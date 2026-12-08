import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { DepGraph } from "../src/components/annot/DepGraph";
import { canvasScale, overview, scrollForOverview } from "../src/components/annot/DepCanvas";
import { layoutDeps } from "../src/components/annot/geometry";
import { scrollWithin } from "../src/components/annot/scroll";

const sentence = (n: number) => {
  const tokens = Array.from({ length: n }, (_, i) => ({ index: i + 1, form: "词语", pos: "NOUN" }));
  const arcs = tokens.map((t) => ({ dep: t.index, head: t.index === 1 ? 0 : 1, label: "dep" }));
  return layoutDeps(tokens, arcs);
};

describe("dependency canvas", () => {
  it("scales a short sentence to fill the box and a long one, in one scrolling row, to the box height", () => {
    const short = sentence(5);
    const s = canvasScale(short.width, short.height, { w: 800, h: 400 });
    expect(s.long).toBe(false);
    expect(s.scale).toBeGreaterThan(1);
    const long = sentence(80);
    const l = canvasScale(long.width, long.height, { w: 800, h: long.height * 2 });
    expect(l).toEqual({ scale: 1.2, long: true });
    // smaller to fit the height, never below 0.75
    expect(canvasScale(long.width, long.height, { w: 800, h: long.height * 0.9 }).scale).toBeCloseTo(0.9);
    expect(canvasScale(long.width, long.height, { w: 800, h: 10 }).scale).toBe(0.75);
  });

  it("maps tokens and the visible window onto the overview strip, and a click on it to a centred scroll position", () => {
    const L = sentence(40);
    const ov = overview(L, { left: 500, width: 1000, total: 4000 });
    expect(ov.win).toEqual({ x: 0.125, w: 0.25 });
    expect(ov.marks).toHaveLength(40);
    for (let i = 1; i < ov.marks.length; i++) expect(ov.marks[i].x).toBeGreaterThan(ov.marks[i - 1].x + ov.marks[i - 1].w - 1e-9);
    expect(ov.marks[39].x + ov.marks[39].w).toBeLessThanOrEqual(1);
    expect(scrollForOverview(0.5, 1000, 4000)).toBe(1500);
    expect(scrollForOverview(0, 1000, 4000)).toBe(0);
    expect(scrollForOverview(1, 1000, 4000)).toBe(3000);
  });
});

describe("dependency tree without draw-in", () => {
  it("shows the arcs of a newly opened sentence at once and draws only an arc changed later", () => {
    const tokens = [
      { index: 1, form: "她", pos: "PRON" },
      { index: 2, form: "翻译", pos: "VERB" },
      { index: 3, form: "展板", pos: "NOUN" },
    ];
    const arcs = [
      { dep: 1, head: 2, label: "nsubj" },
      { dep: 2, head: 0, label: "root" },
      { dep: 3, head: 2, label: "obj" },
    ];
    const { container, rerender } = render(createElement(DepGraph, { tokens, arcs, drawIn: false }));
    const drawn = () => [...container.querySelectorAll(".darc:not(.still)")].map((g) => g.getAttribute("data-dep"));
    expect(container.querySelectorAll(".darc.still")).toHaveLength(3);
    expect(drawn()).toEqual([]);
    rerender(createElement(DepGraph, { tokens, arcs: [arcs[0], arcs[1], { dep: 3, head: 1, label: "obj" }], drawIn: false }));
    expect(drawn()).toEqual(["3"]);
  });
});

describe("scrollWithin", () => {
  const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 10, width: right - left, height: 10 }) as DOMRect;
  const box = (scrollLeft: number) => {
    const c = { scrollLeft, getBoundingClientRect: () => rect(0, 1000) } as unknown as HTMLElement;
    return c;
  };
  const el = (l: number, r: number) => ({ getBoundingClientRect: () => rect(l, r) }) as unknown as Element;

  it("centres a token that is out of view and nudges one near the edge by as little as needed", () => {
    const far = box(0);
    scrollWithin(far, el(3000, 3040), "x", 200);
    expect(far.scrollLeft).toBe(2520); // token centre 3020 to the box centre 500
    const near = box(100);
    scrollWithin(near, el(900, 940), "x", 200);
    expect(near.scrollLeft).toBe(240); // right edge 940 to 800
    const inside = box(100);
    scrollWithin(inside, el(400, 440), "x", 200);
    expect(inside.scrollLeft).toBe(100);
  });
});
