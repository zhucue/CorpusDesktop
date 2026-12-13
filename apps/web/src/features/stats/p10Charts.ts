import { BoxplotChart, LineChart } from "echarts/charts";
import { LegendComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { baseOption, type ChartSize, type ChartTokens, type EChartsOption } from "../../components/results/EChart";
import { fmtValue } from "../../lib/format";
import { barColors, groupColor, mixColor } from "../../theme/chartColors";

// EChart registers bar / scatter / graph; the P10 views add box plots, lines and legends.
echarts.use([BoxplotChart, LineChart, LegendComponent]);

export interface Series {
  name: string;
  values: (number | null)[];
}

/** Five-number summary for a box: min, Q1, median, Q3, max (linear interpolation, as numpy's default). */
export function fiveNumber(values: number[]): [number, number, number, number, number] | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p: number) => {
    const i = (v.length - 1) * p;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return v[lo] + (v[hi] - v[lo]) * (i - lo);
  };
  return [v[0], q(0.25), q(0.5), q(0.75), v[v.length - 1]];
}

const axisLabel = (t: ChartTokens) => ({ color: t.text3, fontFamily: t.mono, fontSize: 11 });
const tooltip = (t: ChartTokens, extra: object) => ({ ...(baseOption(t).tooltip as object), ...extra });
/** The names of the groups over the plot and where this starts: a narrow card needs more than one line of them. A single
 * group has none. A line stands as itself before its name. */
function legend(t: ChartTokens, names: string[], size: ChartSize | undefined, without: number, lined = false) {
  if (names.length < 2) return { legend: undefined, top: without };
  const mark = lined ? { itemWidth: 22 } : { icon: "roundRect", itemWidth: 10 };
  let lines = 1;
  let x = 5;
  for (const name of names) {
    const w = mark.itemWidth + 5 + echarts.format.getTextRect(name, `12px ${t.font}`).width;
    if (size && x > 5 && x + w > size.width - 5) {
      lines++;
      x = 5;
    }
    x += w + 10;
  }
  return {
    legend: { top: 0, left: 0, ...mark, itemHeight: 10, textStyle: { color: t.text2, fontSize: 12 } },
    top: 14 + 22 * lines,
  };
}
/** Names under the groups of a chart: all of them, cut to their place, where each has room for a few letters. */
const groupLabel = (t: ChartTokens, count: number, size: ChartSize | undefined) => {
  const place = size ? (size.width - 80) / count - 6 : 0;
  return { ...axisLabel(t), overflow: "truncate" as const, ...(place >= 36 ? { interval: 0, width: place } : { width: 90 }) };
};

/** One box per group of per-document values. */
export function boxplotOption(t: ChartTokens, groups: { name: string; values: number[] }[], metric: string, size?: ChartSize): EChartsOption {
  const boxes = groups.map((g) => fiveNumber(g.values));
  return {
    ...baseOption(t),
    grid: { left: 8, right: 16, top: 16, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: groups.map((g) => g.name), axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false }, axisLabel: groupLabel(t, groups.length, size) },
    yAxis: { type: "value", scale: true, axisLine: { show: false }, splitLine: { lineStyle: { color: t.lineSoft } }, axisLabel: axisLabel(t) },
    tooltip: tooltip(t, {
      trigger: "item",
      formatter: (p: { dataIndex: number }) => {
        const b = boxes[p.dataIndex];
        const g = groups[p.dataIndex];
        if (!b) return `${g.name} · 无数据`;
        const f = (x: number) => fmtValue(x);
        return `${g.name} · ${metric}<br/>${g.values.length} 篇<br/>最小 ${f(b[0])} · Q1 ${f(b[1])}<br/>中位 ${f(b[2])}<br/>Q3 ${f(b[3])} · 最大 ${f(b[4])}`;
      },
    }),
    series: [
      {
        type: "boxplot",
        data: boxes.map((b) => b ?? []),
        boxWidth: [12, 40],
        itemStyle: { color: t.chart.box.fill, borderColor: t.chart.box.line, borderWidth: 1.5 },
      },
    ],
  };
}

/** Stacked bars (one series per level), horizontal: one bar per category. Values are percentages. */
export function stackedOption(t: ChartTokens, categories: string[], series: Series[], colors: string[], size?: ChartSize): EChartsOption {
  const { top, ...names } = legend(t, series.map((s) => s.name), size, 8);
  return {
    ...baseOption(t),
    ...names,
    grid: { left: 8, right: 16, top, bottom: 4, containLabel: true },
    xAxis: { type: "value", max: (v: { max: number }) => Math.max(100, Math.ceil(v.max)), axisLine: { show: false }, splitLine: { lineStyle: { color: t.lineSoft } }, axisLabel: { ...axisLabel(t), formatter: "{value}%" } },
    yAxis: { type: "category", inverse: true, data: categories, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: t.text2, fontSize: 12, width: 110, overflow: "truncate" } },
    tooltip: tooltip(t, {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (ps: { seriesName: string; value: number | null; marker: string; name: string }[]) =>
        [ps[0]?.name ?? "", ...ps.filter((p) => p.value != null).map((p) => `${p.marker}${p.seriesName} ${fmtValue(p.value, 1)}%`)].join("<br/>"),
    }),
    series: series.map((s, i) => ({
      type: "bar",
      name: s.name,
      stack: "total",
      data: s.values,
      barMaxWidth: 22,
      itemStyle: { color: colors[i % colors.length], borderColor: t.surface, borderWidth: 1 },
      emphasis: { focus: "series" },
      animationDelay: (j: number) => j * 40,
    })),
  };
}

/** The colours of a series of 对比, as in the figures for papers: a single group of bars deepens with its values; groups
 * beyond the colours have slanting lines, or dashes between hollow points. */
export function seriesStyle(t: ChartTokens, series: Series[], i: number, kind: "line" | "bar") {
  const { color, again } = groupColor(t.chart, i);
  if (kind === "line") return { lineStyle: { width: 2, color, type: again ? "dashed" : "solid" }, itemStyle: { color: again ? t.surface : color, borderColor: again ? color : t.surface, borderWidth: 2 } };
  if (series.length === 1) {
    const colors = barColors(t.chart, series[0].values);
    return { itemStyle: { color: (p: { dataIndex: number }) => colors[p.dataIndex] } };
  }
  if (!again) return { itemStyle: { color } };
  return { itemStyle: { color: mixColor(color, t.surface, 0.8), decal: { symbol: "rect", color, dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: -Math.PI / 4 } } };
}

/** Several series over shared categories: lines (ordered numeric field) or grouped bars. */
export function multiOption(t: ChartTokens, categories: string[], series: Series[], kind: "line" | "bar", unit: string, size?: ChartSize): EChartsOption {
  const { top, ...names } = legend(t, series.map((s) => s.name), size, 16, kind === "line");
  return {
    ...baseOption(t),
    ...names,
    // outerBoundsContain "all": the y-axis name (unit) stays inside the grid box instead of above its top edge.
    grid: { left: 8, right: 16, top, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "all" },
    xAxis: { type: "category", data: categories, boundaryGap: kind === "bar", axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false }, axisLabel: kind === "bar" ? groupLabel(t, categories.length, size) : { ...axisLabel(t), width: 90, overflow: "truncate" } },
    // a low chart has room for few steps
    yAxis: { type: "value", splitNumber: size ? Math.min(5, Math.max(1, Math.floor((size.height - top - 40) / 28))) : 5, name: unit, nameTextStyle: { color: t.text3, fontSize: 11 }, axisLine: { show: false }, splitLine: { lineStyle: { color: t.lineSoft } }, axisLabel: axisLabel(t) },
    tooltip: tooltip(t, {
      trigger: "axis",
      axisPointer: kind === "line" ? { type: "line", lineStyle: { color: t.line } } : { type: "shadow" },
      formatter: (ps: { seriesName: string; value: number | null; marker: string; name: string }[]) =>
        [ps[0]?.name ?? "", ...ps.map((p) => `${p.marker}${p.seriesName} ${p.value == null ? "—" : fmtValue(p.value, 1)}`)].join("<br/>"),
    }),
    series: series.map((s, i) => {
      const { itemStyle, ...style } = seriesStyle(t, series, i, kind);
      return kind === "line"
        ? { type: "line", name: s.name, data: s.values, connectNulls: false, symbol: "circle", symbolSize: 8, ...style, itemStyle }
        : { type: "bar", name: s.name, data: s.values, barMaxWidth: 26, barGap: "10%", itemStyle: { ...itemStyle, borderRadius: [4, 4, 0, 0] }, animationDelay: (j: number) => j * 40 };
    }),
  };
}
