import { LegendComponent, MarkLineComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { forwardRef, useCallback, useState } from "react";
import type { StatResult, StatRow } from "../../api";
import { baseOption, EChart, type ChartSize, type ChartTokens, type EChartHandle, type EChartsOption } from "../../components/results/EChart";
import { longestWord, wrap } from "../../components/results/paper/wrap";
import { fmtValue } from "../../lib/format";
import { posCat } from "../../lib/pos";
import { barColors, nodeColor, outlineOf } from "../../theme/chartColors";
import { distColumns, distRows, fmtStat, num, rowLabel } from "./columns";
import { statSearch } from "./conditions";
import { effectLabel, statEffect } from "./measures";

// EChart registers bar / scatter / graph; the keyword scatter of chosen words adds its legend and the dashed line at 0.
echarts.use([LegendComponent, MarkLineComponent]);

/** Names of the measures of 译法. */
export const MEASURE_LABELS: Record<string, string> = { ll: "LL", dice: "Dice" };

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
  const colors = barColors(t.chart, values);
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
        itemStyle: { color: (p: { dataIndex: number }) => colors[p.dataIndex], borderRadius: 4 },
        showBackground: true,
        backgroundStyle: { color: t.lineSoft, borderRadius: 4 },
        label: { show: true, position: "right", color: t.text2, fontFamily: t.mono, fontSize: fs, formatter: (p: { dataIndex: number }) => valueText(p.dataIndex) },
        emphasis: { itemStyle: { color: "inherit", opacity: 0.85 } },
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
  const colors = barColors(t.chart, values);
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
        itemStyle: { color: (p: { dataIndex: number }) => colors[p.dataIndex], borderRadius: [4, 4, 0, 0] },
        label: { show: showValues, position: "top", color: t.text2, fontFamily: t.mono, fontSize: 11, formatter: (p: { value: number }) => fmtStat(key, p.value) },
        // Needs the LabelLayout feature registered in EChart.tsx.
        labelLayout: { hideOverlap: true },
        animationDelay: (i: number) => i * 50,
      },
    ],
  };
}

/** Effect sizes with a point of no difference: the words more frequent in the reference lie left of 0. */
const SIGNED_EFFECTS = new Set(["log_ratio", "pct_diff"]);

const POINT_R = 4.5;
const WORD_SIZE = 11;
const WORDS_SHOWN = 12;
type Spot = { dx: number; dy: number; align: "left" | "center" | "right"; verticalAlign: "top" | "middle" | "bottom" };
/** Where a word can stand around its point, in the order tried; dx and dy lead from the centre of the point to the
 * edge or corner of the word that faces it. */
const SPOTS: Spot[] = [
  { dx: 8, dy: 0, align: "left", verticalAlign: "middle" },
  { dx: -8, dy: 0, align: "right", verticalAlign: "middle" },
  { dx: 5, dy: -4, align: "left", verticalAlign: "bottom" },
  { dx: 5, dy: 4, align: "left", verticalAlign: "top" },
  { dx: -5, dy: -4, align: "right", verticalAlign: "bottom" },
  { dx: -5, dy: 4, align: "right", verticalAlign: "top" },
  { dx: 0, dy: -6, align: "center", verticalAlign: "bottom" },
  { dx: 0, dy: 6, align: "center", verticalAlign: "top" },
];

/** The spot of each word, in the order given (the strongest first): the first one where it lies inside the plot and
 * on no point and no other word. null: there is none, or enough words are shown; its point names it on hover. */
export function placeWords(points: { x: number; y: number; w: number }[], inside: (x: number, y: number) => boolean): (Spot | null)[] {
  const h = WORD_SIZE + 2;
  const boxes: [number, number, number, number][] = [];
  return points.map((p) => {
    if (boxes.length >= WORDS_SHOWN) return null;
    for (const s of SPOTS) {
      const x0 = p.x + s.dx - (s.align === "left" ? 0 : s.align === "right" ? p.w : p.w / 2);
      const y0 = p.y + s.dy - (s.verticalAlign === "top" ? 0 : s.verticalAlign === "bottom" ? h : h / 2);
      const [x1, y1] = [x0 + p.w, y0 + h];
      if (!inside(x0, y0) || !inside(x1, y1)) continue;
      if (points.some((o) => Math.hypot(Math.max(x0 - o.x, 0, o.x - x1), Math.max(y0 - o.y, 0, o.y - y1)) < POINT_R + 1)) continue;
      if (boxes.some(([a0, b0, a1, b1]) => x0 < a1 + 3 && a0 < x1 + 3 && y0 < b1 && b0 < y1)) continue;
      boxes.push([x0, y0, x1, y1]);
      return s;
    }
    return null;
  });
}

/** Keyword scatter: the chosen effect size × LL. A keyword list holds one side only; chosen words (指定词) can lie on
 *  both, in two colours. */
export function scatterOption(t: ChartTokens, stat: StatResult, size: ChartSize = { width: 480, height: 320 }): EChartsOption {
  const minus = (v: number) => fmtValue(v, 6);
  type Datum = { value: [number, number]; name: string; rowKey: string; i: number };
  const effect = statEffect(stat);
  const xName = effectLabel(effect);
  const p = stat.params as { show_negative?: boolean; items?: string[] | null } | null;
  const pts = stat.rows
    .map((r) => ({ r, name: rowLabel(stat, r), eff: num(r.values.effect), ll: num(r.values.likelihood) }))
    .filter((x) => x.eff != null && x.ll != null)
    .map((x, i) => ({ ...x, i }));
  const chosen = !!p?.items?.length;
  const less = chosen ? pts.filter((x) => (num(x.r.values.target_pm) ?? 0) < (num(x.r.values.ref_pm) ?? 0)) : [];
  const more = less.length ? pts.filter((x) => !less.includes(x)) : pts;
  const both = more.length > 0 && less.length > 0;
  const negative = !!(stat.totals?.negative || p?.show_negative);
  const at = (x: (typeof pts)[number]): [number, number] => [x.eff!, Math.max(x.ll!, 0.01)];
  let spots: (Spot | null)[] = [];
  const labelOf = (i: number) => {
    const s = spots[i];
    // the position is taken from the top left corner of the point's box
    return s ? { label: { show: true, position: [POINT_R + s.dx, POINT_R + s.dy], align: s.align, verticalAlign: s.verticalAlign } } : {};
  };
  const series = (list: typeof pts, name: string, color: string, divider: boolean) => ({
    type: "scatter" as const,
    name,
    data: list.map((x): Datum => ({ value: at(x), name: x.name, rowKey: x.r.key, i: x.i, ...labelOf(x.i) })),
    symbolSize: 2 * POINT_R,
    itemStyle: { color, opacity: 0.85 },
    // A halo in the card colour keeps a word readable on a grid line.
    label: { show: false, color: t.text2, fontSize: WORD_SIZE, textBorderColor: t.surface, textBorderWidth: 3, formatter: (d: { data: Datum }) => d.data.name },
    ...(divider ? { markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { type: "dashed" as const, color: t.text3, width: 1 }, data: [{ xAxis: 0 }] } } : {}),
    animationDelay: (i: number) => 200 + i * 45,
    animationEasing: "backOut" as const,
  });
  const divided = both && SIGNED_EFFECTS.has(effect);
  const option = () => ({
    ...baseOption(t),
    legend: both ? { top: 0, right: 0, itemWidth: 10, itemHeight: 10, icon: "circle", textStyle: { color: t.text2, fontSize: 12 }, data: ["目标多", "参照多"] } : undefined,
    // outerBoundsContain "all": the grid also makes room for the axis names (containLabel leaves them out).
    grid: { left: 8, right: 16, top: both ? 14 : 8, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" },
    xAxis: {
      type: "value",
      name: xName,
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
      // the top just above the strongest word: left alone, the axis runs to the next power of ten
      max: (v: { max: number }) => [1, 2, 5, 10].map((k) => k * 10 ** Math.floor(Math.log10(v.max))).find((x) => x > v.max * 1.05) ?? null,
      name: "LL",
      nameLocation: "end",
      nameGap: 10,
      nameTextStyle: { color: t.text3, fontSize: 11, align: "left" },
      // at the left edge, not on an effect of 0
      axisLine: { show: false, onZero: false },
      splitLine: { lineStyle: { color: t.lineSoft } },
      axisLabel: { color: t.text3, fontFamily: t.mono, fontSize: 10 },
    },
    tooltip: {
      ...(baseOption(t).tooltip as object),
      trigger: "item",
      formatter: (d: { data?: Datum }) => {
        const x = d.data ? pts[d.data.i] : null;
        return x ? `${x.name} · LL ${fmtStat("likelihood", x.ll, stat)} · ${xName} ${fmtStat("effect", x.eff, stat)}` : "";
      },
    },
    series: chosen
      ? [...(more.length ? [series(more, "目标多", t.chart.series[0], divided)] : []), ...(less.length ? [series(less, "参照多", t.chart.series[3], false)] : [])]
      : [series(more, negative ? "负关键词" : "关键词", negative ? t.chart.series[3] : t.chart.series[0], false)],
  });
  // The words are placed on the pixels of the same chart laid out without them.
  const layout = echarts.init(null, undefined, { renderer: "svg", ssr: true, ...size });
  try {
    layout.setOption({ ...option(), animation: false });
    spots = placeWords(
      pts.map((x) => {
        const [px, py] = layout.convertToPixel({ gridIndex: 0 }, at(x));
        return { x: px, y: py, w: echarts.format.getTextRect(x.name, `${WORD_SIZE}px ${t.font}`).width + 2 };
      }),
      (x, y) => layout.containPixel({ gridIndex: 0 }, [x, y]),
    );
  } finally {
    layout.dispose();
  }
  return option();
}

/** Minimum separation vector to push box A away from box B when they overlap (including `pad`). */
function boxPush(ax: number, ay: number, ahw: number, ahh: number, bx: number, by: number, bhw: number, bhh: number, pad: number): [number, number] | null {
  const ox = ahw + bhw + pad - Math.abs(ax - bx);
  const oy = ahh + bhh + pad - Math.abs(ay - by);
  if (ox <= 0 || oy <= 0) return null;
  if (ox < oy) return [ax >= bx ? ox : -ox, 0];
  return [0, ay >= by ? oy : -oy];
}

/** Collocates around their node: those with a positive effect size, closer and larger the stronger. The places and
 * sizes are in pixels of the canvas; the figure for papers draws the same ones (components/results/paper), where the
 * circle of the node is at least `centerSize` across. */
export function networkLayout(stat: StatResult, size?: ChartSize, centerSize = 0) {
  const rows = stat.rows.filter((r) => (num(r.values.effect) ?? 0) > 0).slice(0, 12);
  const node = statSearch(stat)?.query ?? "节点";
  const vals = rows.map((r) => num(r.values.effect) ?? 0);
  const max = Math.max(...vals, 1);
  const min = Math.min(...vals, 0);
  // Scaled to the drawn nodes' own range (ΔP values sit within 0.001–0.01); all equal → one shade.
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

  // The centre grows to hold the node word (up to a cap); a longer query stands on several lines in a circle of up to
  // 0.45 of the height, and is cut short only where that is too small. Collocate circles are sized by the measure, not
  // by their word: the word sits under its circle.
  const fontSize = Math.round(12 + 2 * scale);
  const cap = Math.round(52 + 24 * scale);
  const wanted = textWidth(node, fontSize) + 12;
  const oneLine = Math.min(cap, Math.max(Math.round(28 + 24 * scale), wanted));
  const small = (s: string) => textWidth(s, 12);
  const lines = wrap(node, Math.max(84, longestWord(node, small)), small);
  const across = Math.ceil(Math.hypot(Math.max(...lines.map(small)), lines.length * 15) + 8);
  const center =
    !centerSize && wanted > cap && across <= H * 0.45
      ? { size: Math.max(oneLine, across), label: { fontSize: 12, lineHeight: 15, formatter: lines.join("\n") } }
      : { size: Math.max(oneLine, centerSize), label: { fontSize, width: oneLine - 6, overflow: "truncate" as const, ellipsis: "…" } };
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
  return { node, vals, min, max, W, H, center: { x: cx, y: cy, ...center }, collocates: draft, labelFont, labelDist, labelMaxW };
}

/** The part of speech of a collocate, where the list was counted with one. */
export const collocatePos = (r: StatRow) => (typeof r.values.pos === "string" && r.values.pos ? r.values.pos : null);

export function networkOption(t: ChartTokens, stat: StatResult, size?: ChartSize): EChartsOption {
  const { node, vals, min, max, W, H, center, collocates: draft, labelFont, labelDist, labelMaxW } = networkLayout(stat, size);
  // With POS tags the nodes take the POS colours; without, one hue whose fill deepens with the measure.
  const hasPos = draft.some((n) => collocatePos(n.r) != null);
  const fillOf = (n: (typeof draft)[number]) => nodeColor(t.chart, hasPos ? posCat(collocatePos(n.r)) : null, n.s);
  const collocates = draft.map((n) => {
    const fill = fillOf(n);
    return {
      id: `c${n.i}`,
      rowKey: n.r.key,
      name: n.name,
      x: n.x,
      y: n.y,
      symbolSize: n.symbolSize,
      itemStyle: { color: fill, borderColor: outlineOf(t.chart, fill), borderWidth: hasPos ? 1.5 : 1 + n.s },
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
    { id: "node", name: node, x: center.x, y: center.y, symbolSize: center.size, fixed: true, itemStyle: { color: t.chart.node }, label: { ...center.label, color: "#fff", fontWeight: 700 } },
    ...collocates,
    ...pads,
  ];
  const mLabel = effectLabel(statEffect(stat));
  return {
    ...baseOption(t),
    tooltip: {
      ...(baseOption(t).tooltip as object),
      formatter: (p: { dataType: string; name: string; value?: number }) =>
        p.dataType === "node" && p.value != null ? `${p.name} · ${mLabel} ${fmtStat("effect", p.value, stat)}` : p.name,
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
        links: draft.map((n, i) => ({ source: "node", target: `c${i}`, lineStyle: { width: 1 + ((vals[i] - min) / (max - min || 1)) * 4.5, color: fillOf(n), opacity: 0.6 } })),
        emphasis: { focus: "adjacency", lineStyle: { opacity: 1 } },
        animationDelay: (i: number) => 450 + i * 60,
        animationEasing: "backOut",
      },
    ],
  };
}

/** Options of the chart beside the result table, per method; value labels read as the table's cells (fmtStat). */
export function statChartOption(t: ChartTokens, stat: StatResult, measure?: string, view?: "network" | "bar", size?: ChartSize): EChartsOption {
  if (stat.method === "keywords") return scatterOption(t, stat, size);
  if (stat.method === "distribution") {
    const d = distRows(stat);
    const c = distColumns(stat);
    const usePm = d.some((r) => r.perMillion != null);
    const key = (usePm ? c.pm : c.tokens)?.key ?? "tokens";
    return vbarOption(t, d.map((r) => r.label), d.map((r) => (usePm ? r.perMillion : r.tokens)), usePm ? "每百万词" : "词", key);
  }
  if (stat.method === "collocations") {
    if (view !== "bar") return networkOption(t, stat, size);
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values.freq) ?? 0);
    const effName = effectLabel(statEffect(stat));
    return hbarOption(
      t,
      rows.map((r) => rowLabel(stat, r)),
      vals,
      (i) => `${fmtStat("freq", vals[i], stat)} · ${effName} ${fmtStat("effect", rows[i].values.effect, stat)}`,
      size,
    );
  }
  if (stat.method === "translations") {
    const m = measure ?? "dice";
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values[m]) ?? 0);
    return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => `${fmtStat(m, vals[i], stat)} · ${fmtStat("cooc", rows[i].values.cooc)}`, size);
  }
  if (stat.method === "breakdown") {
    const rows = stat.rows.slice(0, 10);
    const vals = rows.map((r) => num(r.values.freq) ?? 0);
    return hbarOption(
      t,
      rows.map((r) => rowLabel(stat, r)),
      vals,
      (i) => `${fmtStat("freq", vals[i], stat)} · ${fmtStat("pct", rows[i].values.pct, stat)}%`,
      size,
    );
  }
  const rows = stat.rows.slice(0, 10);
  const key = stat.columns.some((c) => c.key === "per_million") ? "per_million" : "freq";
  const vals = rows.map((r) => num(r.values[key]) ?? 0);
  return hbarOption(t, rows.map((r) => rowLabel(stat, r)), vals, (i) => fmtStat(key, vals[i], stat), size);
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
