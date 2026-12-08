import { describe, expect, it } from "vitest";
import type { StatResult } from "../src/api";
import { chartTokens, mixColor } from "../src/components/results/EChart";
import { networkOption, textWidth } from "../src/features/stats/StatChart";

const t = chartTokens(() => "");

function stat(values: number[]): StatResult {
  return {
    id: "s1",
    method: "collocations",
    params: { node: "make" },
    columns: [
      { key: "collocate", label: "搭配词", type: "string" },
      { key: "freq", label: "共现频次", type: "number" },
      { key: "delta_p_node", label: "ΔP 节点→搭配词", type: "number" },
    ],
    rows: values.map((v, i) => ({ key: `w${i}`, values: { collocate: `w${i}`, freq: 5, delta_p_node: v }, search_query: null, search_scope: { corpus_id: "c1" } })),
    row_count: values.length,
  } as unknown as StatResult;
}

type Style = { color: string; borderColor: string; borderWidth: number };
const styles = (o: object) => (o as { series: { data: { id: string; itemStyle: Style }[] }[] }).series[0].data.filter((n) => /^c\d+$/.test(n.id)).map((n) => n.itemStyle);
const fills = (o: object) => styles(o).map((s) => s.color);

describe("collocation network without POS", () => {
  it("spreads the shades over the drawn nodes' own range, even for small ΔP values", () => {
    const f = fills(networkOption(t, stat([0.009, 0.005, 0.001]), "delta_p"));
    expect(new Set(f).size).toBe(3);
    expect(f[0]).toBe(mixColor(t.paletteBg[0], t.palette[0], 0.8));
    expect(f[2]).toBe(mixColor(t.paletteBg[0], t.palette[0], 0.2));
  });

  it("rings fade and thin with the measure too", () => {
    const s = styles(networkOption(t, stat([0.009, 0.005, 0.001]), "delta_p"));
    expect(s[0]).toMatchObject({ borderColor: mixColor(t.paletteBg[0], t.palette[0], 1), borderWidth: 2 });
    expect(s[2]).toMatchObject({ borderColor: mixColor(t.paletteBg[0], t.palette[0], 0.6), borderWidth: 1 });
  });

  it("uses one shade when all values are equal", () => {
    const f = fills(networkOption(t, stat([0.004, 0.004, 0.004]), "delta_p"));
    expect(new Set(f).size).toBe(1);
  });

  it("keeps circles and bottom word labels non-overlapping across 1280, 1440 and 1920 chart boxes", () => {
    const words = ["奥德赛", "英文", "爱因斯坦", "拉丁文", "中文", "著作", "语言", "出版", "世界", "作品", "工作", "香港"];
    const scores = [10.61, 10.55, 10.52, 10.38, 9.94, 9.78, 9.13, 8.87, 8.07, 7.92, 7.91, 7.89];
    const s: StatResult = {
      id: "s2",
      method: "collocations",
      params: { node: "翻译" },
      columns: [
        { key: "collocate", label: "搭配词", type: "string" },
        { key: "freq", label: "共现频次", type: "number" },
        { key: "logdice", label: "logDice", type: "number" },
      ],
      rows: words.map((w, i) => ({ key: w, values: { collocate: w, freq: 3, logdice: scores[i] }, search_query: null, search_scope: { corpus_id: "c1" } })),
      row_count: words.length,
    } as unknown as StatResult;

    type Node = { id: string; name: string; x: number; y: number; symbolSize: number; label: { position?: string; distance?: number; fontSize?: number; width?: number } };
    for (const size of [
      { width: 920, height: 152 },
      { width: 1080, height: 215 },
      { width: 380, height: 320 },
    ]) {
      const data = (networkOption(t, s, "logdice", size) as { series: { data: Node[] }[] }).series[0].data;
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
