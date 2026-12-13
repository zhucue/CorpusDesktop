import { describe, expect, it } from "vitest";
import type { StatResult } from "../src/api";
import { chartTokens } from "../src/components/results/EChart";
import { networkOption, textWidth } from "../src/features/stats/StatChart";
import { nodeColor, outlineOf } from "../src/theme/chartColors";

const t = chartTokens(() => "");

function stat(values: number[]): StatResult {
  return {
    id: "s1",
    method: "collocations",
    params: { search: { definition: { query: "make", scope: { corpus_id: "c1" } } }, effect: "delta_p_node" },
    columns: [
      { key: "collocate", label: "搭配词", type: "string" },
      { key: "freq", label: "共现频次", type: "number" },
      { key: "effect", label: "ΔP 搭配词→节点", type: "number" },
    ],
    rows: values.map((v, i) => ({ key: `w${i}`, values: { collocate: `w${i}`, freq: 5, effect: v }, search: null })),
    row_count: values.length,
  } as unknown as StatResult;
}

type Style = { color: string; borderColor: string; borderWidth: number };
const styles = (o: object) => (o as { series: { data: { id: string; itemStyle: Style }[] }[] }).series[0].data.filter((n) => /^c\d+$/.test(n.id)).map((n) => n.itemStyle);
const fills = (o: object) => styles(o).map((s) => s.color);

describe("collocation network without POS", () => {
  it("spreads the shades over the drawn nodes' own range, even for small ΔP values", () => {
    const f = fills(networkOption(t, stat([0.009, 0.005, 0.001])));
    expect(new Set(f).size).toBe(3);
    expect(f[0]).toBe(nodeColor(t.chart, null, 1));
    expect(f[2]).toBe(nodeColor(t.chart, null, 0));
  });

  it("rings follow their circles and thin with the measure too", () => {
    const s = styles(networkOption(t, stat([0.009, 0.005, 0.001])));
    expect(s[0]).toMatchObject({ borderColor: outlineOf(t.chart, nodeColor(t.chart, null, 1)), borderWidth: 2 });
    expect(s[2]).toMatchObject({ borderColor: outlineOf(t.chart, nodeColor(t.chart, null, 0)), borderWidth: 1 });
  });

  it("writes the query of the search in the centre, a long one on several lines", () => {
    const search = (query: string) => ({ ...stat([3, 2, 1]), params: { search: { definition: { query, scope: { corpus_id: "c1" } } }, effect: "mi" } }) as unknown as StatResult;
    const center = (query: string, height: number) =>
      (networkOption(t, search(query), { width: 380, height }) as { series: { data: { id: string; name: string; symbolSize: number; label: { formatter?: string; overflow?: string } }[] }[] }).series[0].data.find((n) => n.id === "node")!;
    expect(center("waste", 320)).toMatchObject({ name: "waste", label: { overflow: "truncate" } });
    expect(center("waste", 320).label.formatter).toBeUndefined();
    expect(center("make/VERB $1-3 decision", 320)).toMatchObject({ name: "make/VERB $1-3 decision", label: { formatter: "make/VERB\n$1-3\ndecision" } });
    // a low band has no room for the lines: cut short, in full on hover
    expect(center("make/VERB $1-3 decision", 152)).toMatchObject({ name: "make/VERB $1-3 decision", label: { overflow: "truncate" } });
  });

  it("uses one shade when all values are equal", () => {
    const f = fills(networkOption(t, stat([0.004, 0.004, 0.004])));
    expect(new Set(f).size).toBe(1);
  });

  it.each(["翻译", "make/VERB $1-3 decision"])("keeps circles and bottom word labels non-overlapping across 1280, 1440 and 1920 chart boxes (%s)", (query) => {
    const words = ["奥德赛", "英文", "爱因斯坦", "拉丁文", "中文", "著作", "语言", "出版", "世界", "作品", "工作", "香港"];
    const scores = [10.61, 10.55, 10.52, 10.38, 9.94, 9.78, 9.13, 8.87, 8.07, 7.92, 7.91, 7.89];
    const s: StatResult = {
      id: "s2",
      method: "collocations",
      params: { search: { definition: { query, scope: { corpus_id: "c1" } } }, effect: "logdice" },
      columns: [
        { key: "collocate", label: "搭配词", type: "string" },
        { key: "freq", label: "共现频次", type: "number" },
        { key: "effect", label: "LogDice", type: "number" },
      ],
      rows: words.map((w, i) => ({ key: w, values: { collocate: w, freq: 3, effect: scores[i] }, search: null })),
      row_count: words.length,
    } as unknown as StatResult;

    type Node = { id: string; name: string; x: number; y: number; symbolSize: number; label: { position?: string; distance?: number; fontSize?: number; width?: number } };
    for (const size of [
      { width: 920, height: 152 },
      { width: 1080, height: 215 },
      { width: 380, height: 320 },
    ]) {
      const data = (networkOption(t, s, size) as { series: { data: Node[] }[] }).series[0].data;
      const center = data.find((n) => n.id === "node")!;
      const cols = data.filter((n) => /^c\d+$/.test(n.id));
      expect(cols).toHaveLength(12);
      // Circle size grows monotonically with logDice, and labels stay under their circles.
      for (let i = 1; i < cols.length; i++) {
        expect(cols[i - 1].symbolSize).toBeGreaterThanOrEqual(cols[i].symbolSize);
        expect(cols[i].label.position).toBe("bottom");
      }
      const labelBox = (n: Node) => {
        const fs = n.label.fontSize ?? 12;
        const dist = n.label.distance ?? 3;
        const hw = Math.min(n.label.width ?? 88, textWidth(n.name, fs) + 4) / 2;
        const hh = (fs + 2) / 2;
        return { x: n.x, y: n.y + n.symbolSize / 2 + dist + hh, hw, hh };
      };
      const overlaps = (ax: number, ay: number, ahw: number, ahh: number, bx: number, by: number, bhw: number, bhh: number) =>
        Math.abs(ax - bx) < ahw + bhw && Math.abs(ay - by) < ahh + bhh;

      const rc = center.symbolSize / 2;
      for (let i = 0; i < cols.length; i++) {
        const a = cols[i];
        const ra = a.symbolSize / 2;
        const la = labelBox(a);
        expect(a.x - ra).toBeGreaterThanOrEqual(0);
        expect(a.x + ra).toBeLessThanOrEqual(size.width);
        expect(a.y - ra).toBeGreaterThanOrEqual(0);
        expect(la.y + la.hh).toBeLessThanOrEqual(size.height);
        expect(Math.hypot(a.x - center.x, a.y - center.y)).toBeGreaterThanOrEqual(rc + ra);
        expect(overlaps(la.x, la.y, la.hw, la.hh, center.x, center.y, rc, rc)).toBe(false);
        for (let j = i + 1; j < cols.length; j++) {
          const b = cols[j];
          const rb = b.symbolSize / 2;
          const lb = labelBox(b);
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(ra + rb);
          expect(overlaps(la.x, la.y, la.hw, la.hh, b.x, b.y, rb, rb)).toBe(false);
          expect(overlaps(a.x, a.y, ra, ra, lb.x, lb.y, lb.hw, lb.hh)).toBe(false);
          expect(overlaps(la.x, la.y, la.hw, la.hh, lb.x, lb.y, lb.hw, lb.hh)).toBe(false);
        }
      }
    }
  });
});
