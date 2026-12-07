import { describe, expect, it } from "vitest";
import type { StatResult } from "../src/api";
import { chartTokens, mixColor } from "../src/components/results/EChart";
import { networkOption } from "../src/features/stats/StatChart";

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
const styles = (o: object) => (o as { series: { data: { id: string; itemStyle: Style }[] }[] }).series[0].data.filter((n) => n.id !== "node").map((n) => n.itemStyle);
const fills = (o: object) => styles(o).map((s) => s.color);

describe("collocation network without POS", () => {
  it("spreads the shades over the drawn nodes' own range, even for small ΔP values", () => {
    const f = fills(networkOption(t, stat([0.009, 0.005, 0.001]), "delta_p"));
    expect(new Set(f).size).toBe(3);
    expect(f[0]).toBe(mixColor(t.paletteBg[0], t.palette[0], 0.35));
    expect(f[2]).toBe(mixColor(t.paletteBg[0], t.palette[0], 0));
  });

  it("rings fade and thin with the measure too", () => {
    const s = styles(networkOption(t, stat([0.009, 0.005, 0.001]), "delta_p"));
    expect(s[0]).toMatchObject({ borderColor: mixColor(t.paletteBg[0], t.palette[0], 1), borderWidth: 2 });
    expect(s[2]).toMatchObject({ borderColor: mixColor(t.paletteBg[0], t.palette[0], 0.4), borderWidth: 1 });
  });

  it("uses one shade when all values are equal", () => {
    const f = fills(networkOption(t, stat([0.004, 0.004, 0.004]), "delta_p"));
    expect(new Set(f).size).toBe(1);
  });
});
