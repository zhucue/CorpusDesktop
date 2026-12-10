import { LegendComponent, MarkLineComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { forwardRef, useCallback, useState } from "react";
import type { StatResult } from "../../api";
import { baseOption, EChart, mixColor, type ChartSize, type ChartTokens, type EChartHandle, type EChartsOption } from "../../components/results/EChart";
import { fmtValue } from "../../lib/format";
import { posCat } from "../../lib/pos";
import { effectLabel } from "./antconc";
import { distColumns, distRows, fmtStat, measureKey, num, rowLabel, statProfile } from "./columns";

// EChart registers bar / scatter / graph; the keyword scatter adds its legend and the dashed line at Log Ratio 0.
echarts.use([LegendComponent, MarkLineComponent]);

/** Display names of collocation measures (engine.stats.MEASURE_LABELS). */
export const MEASURE_LABELS: Record<string, string> = { logdice: "logDice", mi: "MI", t: "t 值", ll: "LL", mi3: "MI3", delta_p: "ΔP", z: "z 值", dice: "Dice" };

/** Rough rendered width of a label: CJK characters are about one em, others about 0.6 em. */
export function textWidth(s: string, fontSize: number): number {
  let w = 0;
  for (const ch of s) w += /[⺀-￿]/.test(ch) ? fontSize : fontSize * 0.62;
  return w;
}

export function hbarOption(t: ChartTokens, labels: string[], values: number[], valueText: (i: number) => string, size?: ChartSize): EChartsOption {
  const fs = size && size.height > 0 && size.height < 200 ? 11 : 12;
  // Value labels sit right of the bars: leave room for the longest one.
  const right = 16 + Math.max(0, ...values.map((_, i) => textWidth(valueText(i), fs)));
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
      axisLabel: { color: t.text2, fontSize: fs, interval: 0, width: 84, overflow: "truncate" },
    },
    tooltip: { ...(baseOption(t).tooltip as object), trigger: "item", formatter: (p: { dataIndex: number }) => `${labels[p.dataIndex]} · ${valueText(p.dataIndex)}` },
    series: [
      {
        type: "bar",
        data: values,
        barMaxWidth: 18,
        barCategoryGap: "28%",
        itemStyle: { color: t.accent, borderRadius: 4 },
        showBackground: true,
        backgroundStyle: { color: t.lineSoft, borderRadius: 4 },
        label: { show: true, position: "right", color: t.text2, fontFamily: t.mono, fontSize: fs, formatter: (p: { dataIndex: number }) => valueText(p.dataIndex) },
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

/** Keyword scatter: AntConc profile plots effect (Dice or Log Ratio) × LL; platform profile plots Log Ratio × LL
 *  with two colours ("目标多" / "参照多") and a dashed line at Log Ratio 0. */
export function scatterOption(t: ChartTokens, stat: StatResult): EChartsOption {
  const profile = statProfile(stat);
  const minus = (v: number) => fmtValue(v, 6);
  type Datum = { value: [number, number]; name: string; rowKey: string; i: number };

  if (profile === "antconc") {
    const effectKind = stat.totals?.effect ?? (stat.params as { effect?: string })?.effect ?? "dice";
    const xName = effectKind === "log_ratio" ? "Log Ratio" : "Dice";
    const negative = !!(stat.totals?.negative || (stat.params as { show_negative?: boolean })?.show_negative);
    const pts = stat.rows
      .map((r) => ({ r, name: rowLabel(stat, r), eff: num(r.values.effect), ll: num(r.values.likelihood) }))
      .filter((p) => p.eff != null && p.ll != null)
      .map((p, i) => ({ ...p, i }));
    const color = negative ? t.palette[3] : t.accent;
    return {
      ...baseOption(t),
      grid: { left: 8, right: 16, top: 28, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" },
      xAxis: {
        type: "value",
        name: xName,
        nameLocation: "center",
        nameGap: 24,
        nameTextStyle: { color: t.text3, fontSize: 11 },
        axisLine: { lineStyle: { color: t.line } },
        splitLine: { lineStyle: { color: t.lineSoft } },
        axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10, formatter: minus },
      },
      yAxis: {
        type: "log",
        name: "LL",
        nameLocation: "end",
        nameGap: 10,
        nameTextStyle: { color: t.text3, fontSize: 11, align: "left" },
        axisLine: { show: false, onZero: false },
        splitLine: { lineStyle: { color: t.lineSoft } },
        axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10 },
      },
      tooltip: {
        ...(baseOption(t).tooltip as object),
        trigger: "item",
        formatter: (p: { data?: Datum }) => {
          const d = p.data ? pts[p.data.i] : null;
          return d ? `${d.name} · LL ${fmtStat("likelihood", d.ll, "antconc")} · ${xName} ${fmtStat("effect", d.eff, "antconc")}` : "";
        },
      },
      series: [
        {
          type: "scatter" as const,
          name: negative ? "负关键词" : "关键词",
          data: pts.map((p): Datum => ({ value: [p.eff!, Math.max(p.ll!, 0.01)], name: p.name, rowKey: p.r.key, i: p.i })),
          symbolSize: 9,
          itemStyle: { color, opacity: 0.85 },
          label: {
            show: true,
            position: "right" as const,
            color: t.text2,
            fontSize: 11,
            textBorderColor: t.surface,
            textBorderWidth: 3,
            formatter: (p: { data: Datum }) => (p.data.i < 12 ? p.data.name : ""),
          },
          labelLayout: { moveOverlap: "shiftY" as const, hideOverlap: true },
          animationDelay: (i: number) => 200 + i * 45,
          animationEasing: "backOut" as const,
        },
      ],
    };
  }

  const pts = stat.rows
    .map((r) => ({ r, name: rowLabel(stat, r), lr: num(r.values.log_ratio), ll: num(r.values.ll) }))
    .filter((p) => p.lr != null && p.ll != null)
    .map((p, i) => ({ ...p, i }));
  const more = pts.filter((p) => p.lr! >= 0);
  const less = pts.filter((p) => p.lr! < 0);
  const both = more.length > 0 && less.length > 0;
  const series = (list: typeof pts, name: string, color: string, divider: boolean) => ({
    type: "scatter" as const,
    name,
    data: list.map((p): Datum => ({ value: [p.lr!, Math.max(p.ll!, 0.01)], name: p.name, rowKey: p.r.key, i: p.i })),
    symbolSize: 9,
    itemStyle: { color, opacity: 0.85 },
    // A halo in the card colour keeps a word readable where it crosses a neighbouring point.
    label: {
      show: true,
      position: "right" as const,
      color: t.text2,
      fontSize: 11,
      textBorderColor: t.surface,
      textBorderWidth: 3,
      formatter: (p: { data: Datum }) => (p.data.i < 12 ? p.data.name : ""),
    },
    // Labels that collide move apart vertically first; those still overlapping hide. Rows come sorted by the
    // measure: on a collision the earlier (stronger) word keeps its label.
    labelLayout: { moveOverlap: "shiftY" as const, hideOverlap: true },
    ...(divider ? { markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { type: "dashed" as const, color: t.text3, width: 1 }, data: [{ xAxis: 0 }] } } : {}),
    animationDelay: (i: number) => 200 + i * 45,
    animationEasing: "backOut" as const,
  });
  return {
    ...baseOption(t),
    legend: both ? { top: 0, right: 0, itemWidth: 10, itemHeight: 10, icon: "circle", textStyle: { color: t.text2, fontSize: 12 }, data: ["目标多", "参照多"] } : undefined,
    // outerBoundsContain "all": the grid also makes room for the axis names (containLabel leaves them out).
    grid: { left: 8, right: 16, top: both ? 36 : 28, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" },
    xAxis: {
      type: "value",
      name: "Log Ratio",
      nameLocation: "center",
      nameGap: 24,
      nameTextStyle: { color: t.text3, fontSize: 11 },
      axisLine: { lineStyle: { color: t.line } },
      splitLine: { lineStyle: { color: t.lineSoft } },
      // true minus sign, as the table
      axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10, formatter: minus },
    },
    yAxis: {
      type: "log",
      name: "LL",
      nameLocation: "end",
      nameGap: 10,
      nameTextStyle: { color: t.text3, fontSize: 11, align: "left" },
      // at the left edge, not on Log Ratio 0
      axisLine: { show: false, onZero: false },
      splitLine: { lineStyle: { color: t.lineSoft } },
      axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10 },
    },
    tooltip: {
      ...(baseOption(t).tooltip as object),
      trigger: "item",
      formatter: (p: { data?: Datum }) => {
        const d = p.data ? pts[p.data.i] : null;
        return d ? `${d.name} · LL ${fmtStat("ll", d.ll)} · LR ${fmtStat("log_ratio", d.lr)}` : "";
      },
    },
    series: [series(more, "目标多", t.accent, both), ...(less.length ? [series(less, "参照多", t.palette[3], !more.length)] : [])],
  };
}

/** Minimum separation vector to push box A away from box B when they overlap (including `pad`). */
function boxPush(ax: number, ay: number, ahw: number, ahh: number, bx: number, by: number, bhw: number, bhh: number, pad: number): [number, number] | null {
  const ox = ahw + bhw + pad - Math.abs(ax - bx);
  const oy = ahh + bhh + pad - Math.abs(ay - by);
  if (ox <= 0 || oy <= 0) return null;
  if (ox < oy) return [ax >= bx ? ox : -ox, 0];
  return [0, ay >= by ? oy : -oy];
}

export function networkOption(t: ChartTokens, stat: StatResult, measure: string, size?: ChartSize): EChartsOption {
  const profile = statProfile(stat);
  const valKey = profile === "antconc" ? "effect" : measureKey(measure);
  const baseRows = profile === "antconc" ? stat.rows.filter((r) => (num(r.values[valKey]) ?? 0) > 0) : stat.rows;
  const rows = baseRows.slice(0, 12);
  const node = String((stat.params as { node?: string }).node ?? "节点");
  const vals = rows.map((r) => num(r.values[valKey]) ?? 0);
  const max = Math.max(...vals, 1);
  const min = Math.min(...vals, 0);
  const tagOf = (r: (typeof rows)[number]) => (typeof r.values.pos === "string" && r.values.pos ? r.values.pos : null);
  // With POS tags the nodes take the POS colours; without, one hue whose fill deepens with the measure, scaled to the
  // drawn nodes' own range (ΔP values sit within 0.001–0.01); all equal → one shade.
  const hasPos = rows.some((r) => tagOf(r) != null);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const shade = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);

  // Lay out directly in the canvas's pixel coordinates ([0..W] × [0..H]), so circle diameters and label boxes share
  // one scale and can be separated without overlap on both tall side cards (1920) and short wide bands (1280).
  const W = Math.max(260, size?.width ?? 420);
  const H = Math.max(148, size?.height ?? 300);
  const scale = Math.min(1, Math.max(0.72, H / 260));
  const cx = W / 2;
  const cy = Math.max(36, (H - 12) / 2);
  const labelFont = H < 190 ? 11 : 12;
  const labelDist = 3;
  const labelH = labelFont + 3;
  const labelMaxW = 88;

  // The centre grows to hold the node word (up to a cap). Collocate circles are sized by the measure, not by their
  // word: the word sits under its circle.
  const fit = (label: string, fontSize: number, base: number, cap: number) => {
    const sz = Math.min(cap, Math.max(base, textWidth(label, fontSize) + 12));
    return { size: sz, label: { fontSize, width: sz - 6, overflow: "truncate" as const, ellipsis: "…" } };
  };
  const center = fit(node, Math.round(12 + 2 * scale), Math.round(28 + 24 * scale), Math.round(52 + 24 * scale));
  const rc = center.size / 2;

  const ryOuter = Math.max(42, Math.min(cy - 11, H - cy - labelDist - labelH - 10));
  const ryInner = Math.min(ryOuter * 0.72, Math.max(rc + 14, ryOuter * 0.6));
  const rxOuter = Math.max(64, Math.min(W / 2 - 48, Math.max(ryOuter * 1.18, Math.min(ryOuter * 2.75, W * 0.3))));
  const rxInner = rxOuter * 0.65;

  // High-score nodes carry larger circles on a tighter orbit, so give them a wider angular share around the ring.
  const weights = rows.map((_, i) => 1 + 0.55 * shade(vals[i]));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = -Math.PI / 2 + 0.42;
  const angles = rows.map((_, i) => {
    if (i > 0) cursor += (((weights[i - 1] + weights[i]) / 2) / weightSum) * 2 * Math.PI;
    return cursor;
  });

  const draft = rows.map((r, i) => {
    const a = angles[i];
    const k = (vals[i] - min) / (max - min || 1);
    const rx = rxInner + (1 - k) * (rxOuter - rxInner);
    const ry = ryInner + (1 - k) * (ryOuter - ryInner);
    const s = shade(vals[i]);
    const symbolSize = Math.round((13 + 17 * s) * scale * 10) / 10;
    const name = rowLabel(stat, r);
    const tx = cx + Math.cos(a) * rx;
    const ty = cy + Math.sin(a) * ry;
    return { r, i, name, s, symbolSize, rad: symbolSize / 2, lw: Math.min(labelMaxW, textWidth(name, labelFont) + 6) / 2, tx, ty, x: tx, y: ty };
  });

  const lh = labelH / 2;
  const labelY = (n: (typeof draft)[number]) => n.y + n.rad + labelDist + lh;
  const clamp = (n: (typeof draft)[number]) => {
    const hw = Math.max(n.rad, n.lw) + 4;
    n.x = Math.max(hw, Math.min(W - hw, n.x));
    n.y = Math.max(n.rad + 3, Math.min(H - n.rad - labelDist - labelH - 2, n.y));
  };

  // Relax circles and their bottom labels so neither overlaps a neighbour, the centre node, or the chart frame.
  for (let iter = 0; iter < 90; iter++) {
    if (iter < 55) {
      const pull = 0.08 * (1 - iter / 55);
      for (const n of draft) {
        n.x += (n.tx - n.x) * pull;
        n.y += (n.ty - n.y) * pull;
      }
    }
    for (let i = 0; i < draft.length; i++) {
      const a = draft[i];
      for (let j = i + 1; j < draft.length; j++) {
        const b = draft[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const minD = a.rad + b.rad + 6;
        if (d < minD) {
          const push = ((minD - d) / d) * 0.5;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
        const p1 = boxPush(a.x, labelY(a), a.lw, lh, b.x, b.y, b.rad, b.rad, 4);
        if (p1) {
          a.x += p1[0] * 0.5;
          a.y += p1[1] * 0.5;
          b.x -= p1[0] * 0.5;
          b.y -= p1[1] * 0.5;
        }
        const p2 = boxPush(a.x, a.y, a.rad, a.rad, b.x, labelY(b), b.lw, lh, 4);
        if (p2) {
          a.x += p2[0] * 0.5;
          a.y += p2[1] * 0.5;
          b.x -= p2[0] * 0.5;
          b.y -= p2[1] * 0.5;
        }
        const p3 = boxPush(a.x, labelY(a), a.lw, lh, b.x, labelY(b), b.lw, lh, 5);
        if (p3) {
          a.x += p3[0] * 0.5;
          a.y += p3[1] * 0.5;
          b.x -= p3[0] * 0.5;
          b.y -= p3[1] * 0.5;
        }
      }
    }
    for (const n of draft) {
      const dx = n.x - cx;
      const dy = n.y - cy;
      const d = Math.hypot(dx, dy) || 0.01;
      const minC = rc + n.rad + 8;
      if (d < minC) {
        n.x = cx + (dx / d) * minC;
        n.y = cy + (dy / d) * minC;
      }
      const pc = boxPush(n.x, labelY(n), n.lw, lh, cx, cy, rc, rc, 4);
      if (pc) {
        n.x += pc[0];
        n.y += pc[1];
      }
      clamp(n);
    }
  }

  const collocates = draft.map((n) => {
    const c = posCat(tagOf(n.r)) - 1;
    // the word sits outside, so the fill may deepen further with the measure (POS colours: one fill per tag); the
    // ring fades and thins with it from 60% of the series colour, so it stays visible on the dark surface
    const fill = hasPos ? mixColor(t.paletteBg[c], t.palette[c], 0.45) : mixColor(t.paletteBg[c], t.palette[c], 0.2 + 0.6 * n.s);
    const ring = hasPos ? t.palette[c] : mixColor(t.paletteBg[c], t.palette[c], 0.6 + 0.4 * n.s);
    return {
      id: `c${n.i}`,
      rowKey: n.r.key,
      name: n.name,
      x: n.x,
      y: n.y,
      symbolSize: n.symbolSize,
      itemStyle: { color: fill, borderColor: ring, borderWidth: hasPos ? 1.5 : 1 + n.s },
      label: {
        position: "bottom" as const,
        distance: labelDist,
        fontSize: labelFont,
        width: labelMaxW,
        overflow: "truncate" as const,
        ellipsis: "…",
        color: t.text,
        fontWeight: 600,
        textBorderColor: t.surface,
        textBorderWidth: 3,
      },
      value: vals[n.i],
    };
  });
  // Anchor the view coordinate system to [0..W] × [0..H] so (x, y) are exact pixel positions.
  const pads = [
    [0, 0],
    [W, H],
  ].map(([x, y], i) => ({ id: `pad${i}`, name: "", x, y, symbolSize: 0, label: { show: false }, tooltip: { show: false } }));
  // ids, not names, identify graph nodes: a collocate can share the node's word form (the → The).
  const nodes = [
    { id: "node", name: node, x: cx, y: cy, symbolSize: center.size, fixed: true, itemStyle: { color: t.accent }, label: { ...center.label, color: "#fff", fontWeight: 700 } },
    ...collocates,
    ...pads,
  ];
  const mLabel =
    profile === "antconc"
      ? effectLabel(stat.totals?.effect ?? (stat.params as { effect?: string } | null)?.effect ?? measure)
      : (MEASURE_LABELS[measure] ?? measure);
  return {
    ...baseOption(t),
    tooltip: {
      ...(baseOption(t).tooltip as object),
      formatter: (p: { dataType: string; name: string; value?: number }) =>
        p.dataType === "node" && p.value != null ? `${p.name} · ${mLabel} ${fmtStat(valKey, p.value, profile)}` : p.name,
    },
    series: [
      {
        type: "graph",
        layout: "none",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        roam: false,
        data: nodes,
        label: { show: true },
        labelLayout: { hideOverlap: true },
        links: rows.map((_, i) => ({ source: "node", target: `c${i}`, lineStyle: { width: 1 + ((vals[i] - min) / (max - min || 1)) * 4.5, color: t.accent, opacity: 0.4 } })),
        emphasis: { focus: "adjacency", lineStyle: { opacity: 1 } },
        animationDelay: (i: number) => 450 + i * 60,
        animationEasing: "backOut",
      },
    ],
  };
}

/** Options of the chart beside the result table, per method; value labels read as the table's cells (fmtStat). */
export function statChartOption(t: ChartTokens, stat: StatResult, measure?: string, view?: "network" | "bar", size?: ChartSize): EChartsOption {
  if (stat.method === "keywords") return scatterOption(t, stat);
  if (stat.method === "distribution") {
    const d = distRows(stat);
    const c = distColumns(stat);
    const usePm = d.some((r) => r.perMillion != null);
    const key = (usePm ? c.pm : c.tokens)?.key ?? "tokens";
    return vbarOption(t, d.map((r) => r.label), d.map((r) => (usePm ? r.perMillion : r.tokens)), usePm ? "每百万词" : "词", key);
  }
  if (stat.method === "collocations") {
    const profile = statProfile(stat);
    if (profile === "antconc") {
      const eff = String(stat.totals?.effect ?? (stat.params as { effect?: string } | null)?.effect ?? measure ?? "mi");
      if (view !== "bar") return networkOption(t, stat, eff, size);
      const rows = stat.rows.slice(0, 10);
      const vals = rows.map((r) => num(r.values.freq) ?? 0);
      const effName = effectLabel(eff);
      return hbarOption(
        t,
        rows.map((r) => rowLabel(stat, r)),
        vals,
        (i) => `${fmtStat("freq", vals[i], "antconc")} · ${effName} ${fmtStat("effect", rows[i].values.effect, "antconc")}`,
        size,
      );
    }
    const m = measure ?? "logdice";
    if (view !== "bar") return networkOption(t, stat, m, size);
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values[measureKey(m)]) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat(measureKey(m), vals[i])} · ${fmtStat("freq", rows[i].values.freq)}`, size);
  }
  if (stat.method === "translations") {
    const m = measure ?? "dice";
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values[m]) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat(m, vals[i])} · ${fmtStat("cooc", rows[i].values.cooc)}`, size);
  }
  if (stat.method === "breakdown") {
    const profile = statProfile(stat);
    const rows = stat.rows.slice(0, 10);
    const hitKey = stat.columns.some((c) => c.key === "hits") ? "hits" : "freq";
    const vals = rows.map((r) => num(r.values[hitKey]) ?? 0);
    return hbarOption(
      t,
      rows.map((r) => rowLabel(stat, r)),
      vals,
      (i) => `${fmtStat(hitKey, vals[i], profile)} · ${fmtStat("pct", rows[i].values.pct, profile)}%`,
      size,
    );
  }
  const profile = statProfile(stat);
  const rows = stat.rows.slice(0, 10);
  const key = stat.columns.some((c) => c.key === "per_million") ? "per_million" : "freq";
  const vals = rows.map((r) => num(r.values[key]) ?? 0);
  // the table's decimals: 4,719.97 in platform, 3 decimals in AntConc
  return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => fmtStat(key, vals[i], profile), size);
}

/** Chart beside the result table, per method. Solid series colours only. */
export const StatChart = forwardRef<
  EChartHandle,
  { stat: StatResult; measure?: string; view?: "network" | "bar"; onPick?: (rowKey: string) => void }
>(function StatChart({ stat, measure, view, onPick }, ref) {
  const build = useCallback((t: ChartTokens, size?: ChartSize): EChartsOption => statChartOption(t, stat, measure, view, size), [stat, measure, view]);
  const onClick = useCallback(
    (p: { dataIndex: number; seriesType?: string; data?: unknown }) => {
      if (!onPick) return;
      const rk = (p.data as { rowKey?: unknown } | undefined)?.rowKey;
      if (typeof rk === "string") {
        onPick(rk);
        return;
      }
      if (stat.method === "collocations" && view !== "bar") {
        const row = p.dataIndex > 0 && p.dataIndex <= Math.min(stat.rows.length, 12) ? stat.rows[p.dataIndex - 1] : undefined;
        if (row) onPick(row.key);
        return;
      }
      const row = stat.rows[p.dataIndex];
      if (row) onPick(row.key);
    },
    [onPick, stat.method, stat.rows, view],
  );
  const height = stat.method === "collocations" && view !== "bar" ? 340 : stat.method === "keywords" ? 320 : stat.method === "distribution" ? 220 : Math.max(120, Math.min(stat.rows.length, 10) * 30);
  return <EChart ref={ref} build={build} height={height} onClick={onClick} label={`${stat.method} 图表`} />;
});

export function useChartView() {
  return useState<"network" | "bar">("network");
}
