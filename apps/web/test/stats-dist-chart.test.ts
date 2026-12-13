import { setPlatformAPI } from "echarts/core";
import { describe, expect, it } from "vitest";
import { chartSvg } from "./chartSvg";

// jsdom has no canvas to measure text with: about 0.62 em per character at 11px.
setPlatformAPI({ measureText: (text: string) => ({ width: text.length * 7 }) as TextMetrics });
import type { StatResult } from "../src/api";
import { chartTokens } from "../src/components/results/EChart";
import { fmtStat } from "../src/features/stats/columns";
import { multiOption } from "../src/features/stats/p10Charts";
import { statChartOption, vbarOption, vbarShowValues } from "../src/features/stats/StatChart";

const bins = (n: number) => Array.from({ length: n }, (_, i) => `${(100 * i) / n}–${(100 * (i + 1)) / n}%`);
const values = (n: number) => Array.from({ length: n }, (_, i) => 60 + ((i * 37) % 70) + 0.7);
const series = (o: object) => (o as { series: { label: { show: boolean } }[] }).series[0];

describe("distribution chart value labels", () => {
  it("shows them for 10 bins and drops them for 50", () => {
    expect(vbarShowValues(values(10), "per_million")).toBe(true);
    expect(vbarShowValues(values(50), "per_million")).toBe(false);
    const t = chartTokens(() => "");
    expect(series(vbarOption(t, bins(10), values(10), "每百万词", "per_million")).label.show).toBe(true);
    expect(series(vbarOption(t, bins(50), values(50), "每百万词", "per_million")).label.show).toBe(false);
  });

  it("wide values need more room per bar", () => {
    expect(vbarShowValues(Array(10).fill(123456.7), "per_million")).toBe(false);
  });

  it("has all labels or none, by the width of the chart", () => {
    const at = (width: number) => series(vbarOption(chartTokens(() => ""), bins(10), values(10), "每百万词", "per_million", { width, height: 220 })).label.show;
    expect([443, 567].map(at)).toEqual([false, true]);
  });

  it("renders no value labels and thinned axis labels at 50 bins", () => {
    const v = values(50);
    const svg = chartSvg((t) => vbarOption(t, bins(50), v, "每百万词", "per_million"), 598, 220);
    const texts = Array.from(new DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("text")).map((e) => e.textContent);
    expect(texts.some((s) => v.some((x) => s === fmtStat("per_million", x)))).toBe(false);
    const axis = texts.filter((s) => s?.endsWith("%"));
    expect(axis.length).toBeGreaterThan(0);
    expect(axis.length).toBeLessThan(50);
  });

  it("keeps every value label at 10 bins", () => {
    const v = values(10);
    const svg = chartSvg((t) => vbarOption(t, bins(10), v, "每百万词", "per_million"), 598, 220);
    const texts = Array.from(new DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("text")).map((e) => e.textContent);
    // the table's two decimals (60.70), not one
    for (const x of v) expect(texts).toContain(fmtStat("per_million", x));
  });
});

describe("charts in a narrow card", () => {
  it("starts the plot under all lines of group names", () => {
    const top = (width: number) =>
      (multiOption(chartTokens(() => ""), ["2001", "2002"], Array.from({ length: 10 }, (_, i) => ({ name: `environmental ${i}`, values: [1, 2] })), "bar", "每百万词", { width, height: 280 }) as { grid: { top: number } }).grid.top;
    expect(top(567)).toBeGreaterThan(top(1400));
    expect(top(443)).toBeGreaterThan(top(567));
  });
});

// Chart labels read as the table cells beside them: the table prints fmtStat(column key, raw value).
describe("chart and table show the same value", () => {
  const t = chartTokens(() => "");
  type Opt = { series: { label: { formatter: (p: object) => string } }[]; tooltip: { formatter: (p: object) => string } };
  const stat = (method: string, columns: { key: string; label: string; type: string }[], rows: Record<string, unknown>[]) =>
    ({ id: "s", method, params: {}, columns, rows: rows.map((values, i) => ({ key: `r${i}`, values, search: null })), row_count: rows.length }) as unknown as StatResult;

  it("distribution: per million 4,719.97 in both, not 4,720.0", () => {
    const s = stat(
      "distribution",
      [
        { key: "bin", label: "区间", type: "string" },
        { key: "hits", label: "命中", type: "number" },
        { key: "tokens", label: "词数", type: "number" },
        { key: "per_million", label: "每百万词", type: "number" },
      ],
      [{ bin: "0–10%", hits: 47, tokens: 9958, per_million: 4719.97 }],
    );
    const o = statChartOption(t, s) as unknown as Opt;
    const cell = fmtStat("per_million", 4719.97);
    expect(cell).toBe("4,719.97");
    expect(o.series[0].label.formatter({ value: 4719.97, dataIndex: 0 })).toBe(cell);
    expect(o.tooltip.formatter({ dataIndex: 0 })).toBe(`0–10% · ${cell} 每百万词`);
  });

  it("frequency: the bar reads as the 每百万词 cell, with its three decimals", () => {
    const s = stat(
      "frequency",
      [
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
        { key: "per_million", label: "每百万词", type: "number" },
      ],
      [{ item: "的", freq: 26909, per_million: 4719.97 }],
    );
    const o = statChartOption(t, s) as unknown as Opt;
    expect(o.series[0].label.formatter({ dataIndex: 0 })).toBe("4,719.970");
    expect(fmtStat("per_million", 4719.97, s)).toBe("4,719.970");
  });
});
