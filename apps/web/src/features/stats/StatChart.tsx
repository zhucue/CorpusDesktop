import { forwardRef, useCallback, useState } from "react";
import type { StatResult } from "../../api";
import { baseOption, EChart, mixColor, type ChartTokens, type EChartHandle, type EChartsOption } from "../../components/results/EChart";
import { posCat } from "../../lib/pos";
import { distColumns, distRows, fmtStat, measureKey, num, rowLabel } from "./columns";

/** Display names of collocation measures (engine.stats.MEASURE_LABELS). */
export const MEASURE_LABELS: Record<string, string> = { logdice: "logDice", mi: "MI", t: "t 值", ll: "LL", mi3: "MI3", delta_p: "ΔP", z: "z 值", dice: "Dice" };

/** Rough rendered width of a label: CJK characters are about one em, others about 0.6 em. */
export function textWidth(s: string, fontSize: number): number {
  let w = 0;
  for (const ch of s) w += /[⺀-￿]/.test(ch) ? fontSize : fontSize * 0.62;
  return w;
}

export function hbarOption(t: ChartTokens, labels: string[], values: number[], valueText: (i: number) => string): EChartsOption {
  // Value labels sit right of the bars: leave room for the longest one (12px mono).
  const right = 16 + Math.max(0, ...values.map((_, i) => textWidth(valueText(i), 12)));
  return {
    ...baseOption(t),
    grid: { left: 8, right, top: 4, bottom: 4, containLabel: true },
    xAxis: { type: "value", show: false, max: (v: { max: number }) => v.max },
    yAxis: {
      type: "category",
      inverse: true,
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: t.text2, fontSize: 13, width: 84, overflow: "truncate" },
    },
    tooltip: { ...(baseOption(t).tooltip as object), trigger: "item", formatter: (p: { dataIndex: number }) => `${labels[p.dataIndex]} · ${valueText(p.dataIndex)}` },
    series: [
      {
        type: "bar",
        data: values,
        barWidth: 18,
        itemStyle: { color: t.accent, borderRadius: 4 },
        showBackground: true,
        backgroundStyle: { color: t.lineSoft, borderRadius: 4 },
        label: { show: true, position: "right", color: t.text2, fontFamily: t.mono, fontSize: 12, formatter: (p: { dataIndex: number }) => valueText(p.dataIndex) },
        emphasis: { itemStyle: { color: t.accent, opacity: 0.85 } },
        animationDelay: (i: number) => i * 60,
      },
    ],
  };
}

/** Plot width the distribution chart is laid out for (the stats page chart is about 600px wide). */
const VBAR_PLOT_WIDTH = 560;

/**
 * Value labels above the distribution bars only when every label fits its bar slot at VBAR_PLOT_WIDTH;
 * otherwise none (the tooltip and the table keep every value). A narrower box still drops colliding labels (hideOverlap).
 * `key` is the plotted column: labels read as its table cells (fmtStat).
 */
export function vbarShowValues(values: (number | null)[], key: string): boolean {
  const widest = Math.max(0, ...values.map((v) => textWidth(fmtStat(key, v), 11)));
  return values.length * (widest + 8) <= VBAR_PLOT_WIDTH;
}

export function vbarOption(t: ChartTokens, labels: string[], values: (number | null)[], unit: string, key: string): EChartsOption {
  const showValues = vbarShowValues(values, key);
  return {
    ...baseOption(t),
    grid: { left: 8, right: 8, top: showValues ? 24 : 12, bottom: 4, containLabel: true },
    // Category labels: interval "auto" skips the ones that would collide.
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false }, axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 11, interval: "auto" } },
    // Without value labels the bars still need a scale: light ticks and grid lines.
    yAxis: showValues
      ? { type: "value", show: false }
      : { type: "value", splitNumber: 3, axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: t.lineSoft } }, axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10 } },
    tooltip: { ...(baseOption(t).tooltip as object), trigger: "item", formatter: (p: { dataIndex: number }) => `${labels[p.dataIndex]} · ${fmtStat(key, values[p.dataIndex])} ${unit}` },
    series: [
      {
        type: "bar",
        data: values,
        barMaxWidth: 34,
        itemStyle: { color: t.accent, borderRadius: [4, 4, 0, 0] },
        label: { show: showValues, position: "top", color: t.text2, fontFamily: t.mono, fontSize: 11, formatter: (p: { value: number }) => fmtStat(key, p.value) },
        // Needs the LabelLayout feature registered in EChart.tsx.
        labelLayout: { hideOverlap: true },
        animationDelay: (i: number) => i * 50,
      },
    ],
  };
}

function scatterOption(t: ChartTokens, stat: StatResult): EChartsOption {
  const pts = stat.rows
    .map((r) => ({ name: rowLabel(stat, r), lr: num(r.values.log_ratio), ll: num(r.values.ll) }))
    .filter((p) => p.lr != null && p.ll != null);
  return {
    ...baseOption(t),
    // outerBoundsContain "all": the grid also makes room for the axis names (containLabel leaves them out).
    grid: { left: 8, right: 16, top: 12, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" },
    xAxis: {
      type: "value",
      name: "Log Ratio",
      nameLocation: "center",
      nameGap: 24,
      nameTextStyle: { color: t.text3, fontSize: 11 },
      axisLine: { lineStyle: { color: t.line } },
      splitLine: { lineStyle: { color: t.lineSoft } },
      // true minus sign, as the table
      axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10, formatter: (v: number) => (v < 0 ? `−${-v}` : String(v)) },
    },
    yAxis: { type: "log", name: "LL", nameTextStyle: { color: t.text3, fontSize: 11 }, axisLine: { show: false }, splitLine: { lineStyle: { color: t.lineSoft } }, axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10 } },
    tooltip: { ...(baseOption(t).tooltip as object), trigger: "item", formatter: (p: { dataIndex: number }) => `${pts[p.dataIndex].name} · LL ${fmtStat("ll", pts[p.dataIndex].ll)} · LR ${fmtStat("log_ratio", pts[p.dataIndex].lr)}` },
    series: [
      {
        type: "scatter",
        data: pts.map((p) => [p.lr, Math.max(p.ll!, 0.01)]),
        symbolSize: 9,
        itemStyle: { color: t.accent, opacity: 0.85 },
        // A halo in the card colour keeps a word readable where it crosses a neighbouring point.
        label: {
          show: true,
          position: "right",
          color: t.text2,
          fontSize: 11,
          textBorderColor: t.surface,
          textBorderWidth: 3,
          formatter: (p: { dataIndex: number }) => (p.dataIndex < 12 ? pts[p.dataIndex].name : ""),
        },
        // hideOverlap only weighs labels against labels. Rows come sorted by the measure: on a collision the earlier
        // (stronger) word keeps its label.
        labelLayout: { hideOverlap: true },
        animationDelay: (i: number) => 200 + i * 45,
        animationEasing: "backOut",
      },
    ],
  };
}

export function networkOption(t: ChartTokens, stat: StatResult, measure: string): EChartsOption {
  const rows = stat.rows.slice(0, 12);
  const node = String((stat.params as { node?: string }).node ?? "节点");
  const vals = rows.map((r) => num(r.values[measureKey(measure)]) ?? 0);
  const max = Math.max(...vals, 1);
  const min = Math.min(...vals, 0);
  const tagOf = (r: (typeof rows)[number]) => (typeof r.values.pos === "string" && r.values.pos ? r.values.pos : null);
  // With POS tags the nodes take the POS colours; without, one hue whose fill deepens with the measure, scaled to the
  // drawn nodes' own range (ΔP values sit within 0.001–0.01); all equal → one shade.
  const hasPos = rows.some((r) => tagOf(r) != null);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const shade = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  // Circles grow to hold their word (up to a cap); longer words are cut with an ellipsis, never drawn outside.
  const fit = (label: string, fontSize: number, base: number, cap: number) => {
    const size = Math.min(cap, Math.max(base, textWidth(label, fontSize) + 14));
    return { size, label: { fontSize, width: size - 8, overflow: "truncate" as const, ellipsis: "…" } };
  };
  const center = fit(node, 14, 60, 92);
  // ids, not names, identify graph nodes: a collocate can share the node's word form (the → The).
  const nodes = [
    { id: "node", name: node, x: 0, y: 0, symbolSize: center.size, fixed: true, itemStyle: { color: t.accent }, label: { ...center.label, color: "#fff", fontWeight: 700 } },
    ...rows.map((r, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / rows.length + 0.35;
      const k = (vals[i] - min) / (max - min || 1);
      const rad = 120 + (1 - k) * 80;
      const c = posCat(tagOf(r)) - 1;
      const freq = num(r.values.freq) ?? 1;
      const name = rowLabel(stat, r);
      const f = fit(name, 12, 34 + Math.min(26, Math.sqrt(freq)), 76);
      // at most 35% of the series colour: the label colour keeps ≥ 4.5:1 on the deepest fill, light and dark
      const s = shade(vals[i]);
      const fill = hasPos ? t.paletteBg[c] : mixColor(t.paletteBg[c], t.palette[c], 0.35 * s);
      // the ring fades and thins with the measure as well, so weak nodes recede (the fill range is narrow in dark mode)
      const ring = hasPos ? t.palette[c] : mixColor(t.paletteBg[c], t.palette[c], 0.4 + 0.6 * s);
      return {
        id: `c${i}`,
        name,
        x: Math.cos(a) * rad * 1.25,
        y: Math.sin(a) * rad * 0.85,
        symbolSize: f.size,
        itemStyle: { color: fill, borderColor: ring, borderWidth: hasPos ? 1.5 : 1 + s },
        label: { ...f.label, color: t.paletteFg[c], fontWeight: 600 },
        value: vals[i],
      };
    }),
  ];
  const mLabel = MEASURE_LABELS[measure] ?? measure;
  return {
    ...baseOption(t),
    tooltip: { ...(baseOption(t).tooltip as object), formatter: (p: { dataType: string; name: string; value?: number }) => (p.dataType === "node" && p.value != null ? `${p.name} · ${mLabel} ${fmtStat(measureKey(measure), p.value)}` : p.name) },
    series: [
      {
        type: "graph",
        layout: "none",
        roam: false,
        data: nodes,
        label: { show: true },
        links: rows.map((_, i) => ({ source: "node", target: `c${i}`, lineStyle: { width: 1 + ((vals[i] - min) / (max - min || 1)) * 5, color: t.accent, opacity: 0.4 } })),
        emphasis: { focus: "adjacency", lineStyle: { opacity: 1 } },
        animationDelay: (i: number) => 450 + i * 60,
        animationEasing: "backOut",
      },
    ],
  };
}

/** Options of the chart beside the result table, per method; value labels read as the table's cells (fmtStat). */
export function statChartOption(t: ChartTokens, stat: StatResult, measure?: string, view?: "network" | "bar"): EChartsOption {
  if (stat.method === "keywords") return scatterOption(t, stat);
  if (stat.method === "distribution") {
    const d = distRows(stat);
    const c = distColumns(stat);
    const usePm = d.some((r) => r.perMillion != null);
    const key = (usePm ? c.pm : c.tokens)?.key ?? "tokens";
    return vbarOption(t, d.map((r) => r.label), d.map((r) => (usePm ? r.perMillion : r.tokens)), usePm ? "每百万词" : "词", key);
  }
  if (stat.method === "collocations") {
    const m = measure ?? "logdice";
    if (view !== "bar") return networkOption(t, stat, m);
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values[measureKey(m)]) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat(measureKey(m), vals[i])} · ${fmtStat("freq", rows[i].values.freq)}`);
  }
  if (stat.method === "translations") {
    const m = measure ?? "dice";
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values[m]) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat(m, vals[i])} · ${fmtStat("cooc", rows[i].values.cooc)}`);
  }
  if (stat.method === "breakdown") {
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values.hits) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat("hits", vals[i])} · ${fmtStat("pct", rows[i].values.pct)}%`);
  }
  const rows = stat.rows.slice(0, 10);
  const key = stat.columns.some((c) => c.key === "per_million") ? "per_million" : "freq";
  const vals = rows.map((r) => num(r.values[key]) ?? 0);
  // the table's decimals: 4,719.97 in both, not 4,720.0 beside it
  return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => fmtStat(key, vals[i]));
}

/** Chart beside the result table, per method. Solid series colours only. */
export const StatChart = forwardRef<
  EChartHandle,
  { stat: StatResult; measure?: string; view?: "network" | "bar"; onPick?: (i: number) => void }
>(function StatChart({ stat, measure, view, onPick }, ref) {
  const build = useCallback((t: ChartTokens): EChartsOption => statChartOption(t, stat, measure, view), [stat, measure, view]);
  const onClick = useCallback(
    (p: { dataIndex: number; seriesType?: string }) => {
      if (!onPick) return;
      if (stat.method === "collocations" && view !== "bar") {
        if (p.dataIndex > 0) onPick(p.dataIndex - 1);
      } else onPick(p.dataIndex);
    },
    [onPick, stat.method, view],
  );
  const height = stat.method === "collocations" && view !== "bar" ? 340 : stat.method === "keywords" ? 320 : stat.method === "distribution" ? 220 : Math.max(120, Math.min(stat.rows.length, 10) * 30);
  return <EChart ref={ref} build={build} height={height} onClick={onClick} label={`${stat.method} 图表`} />;
});

export function useChartView() {
  return useState<"network" | "bar">("network");
}
