import { BoxplotChart, CustomChart, LineChart, ScatterChart } from "echarts/charts";
import { GraphicComponent, GridComponent, MarkLineComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { fmtFixed, fmtValue } from "../../../lib/format";
import { posLegend } from "../../../lib/pos";
import { barColors, levelColors, nodeColor } from "../../../theme/chartColors";
import {
  BAR_SHARE,
  BOX_WIDTH,
  CM,
  COLORS,
  DPI,
  type Fill,
  FONT_SIZE,
  GROUPS,
  HAN,
  INK,
  LATIN,
  LINE,
  LINE_HEIGHT,
  LINES,
  LINK_WIDTH,
  MARK_BORDER,
  MARKER_SIZE,
  MAX_BAR,
  MAX_GROUPS,
  MAX_HEIGHT,
  MIN_BAR,
  NAME_SHARE,
  NAMED_POINTS,
  NETWORK_HEIGHT,
  NODE_RING,
  PAPER,
  PATTERN_STEP,
  plain,
  PLOT_HEIGHT,
  POINT_SIZE,
  PT,
  ROW,
  SCATTER_HEIGHT,
  THIN,
  type Width,
  WIDTH_CM,
} from "./style";
import { HAN_CHAR, longestWord, wrap } from "./wrap";

echarts.use([BoxplotChart, CustomChart, LineChart, ScatterChart, GraphicComponent, GridComponent, MarkLineComponent, SVGRenderer]);

export interface Series {
  name: string;
  values: (number | null)[];
  /** The part of a stack outside its levels. */
  off?: boolean;
}

interface AxisNames {
  catName: string;
  valName: string;
}

/** Bars. `lying`: always across; `ordered` categories (文档位置, 年份): always upright, some of their names left out. */
export interface BarFigure extends AxisNames {
  kind: "bar";
  cats: string[];
  series: Series[];
  /** A value as its label says it. */
  text: (v: number) => string;
  /** The values are numbers of something: no ticks between whole numbers. */
  counts?: boolean;
  lying?: boolean;
  ordered?: boolean;
  stacked?: boolean;
}
export interface LineFigure extends AxisNames {
  kind: "line";
  cats: string[];
  series: Series[];
}
export interface BoxFigure extends AxisNames {
  kind: "box";
  /** `box`: minimum, quartiles and maximum; `note` stands under the name. */
  groups: { name: string; note: string; box: number[] | null }[];
}
export interface PointsFigure {
  kind: "points";
  /** Those to name first come first. */
  points: { x: number; y: number; name: string; hollow?: boolean }[];
  xName: string;
  /** On a log scale. */
  yName: string;
  /** Names of the solid and the hollow points, where there are both. */
  groups: [solid: string, hollow: string];
}
interface Circle {
  x: number;
  y: number;
  r: number;
}
/** `pos`: its part of speech (1–8, lib/pos); null: the words have none. */
interface Node extends Circle {
  name: string;
  value: number;
  pos: number | null;
}
export interface NetworkFigure {
  kind: "network";
  node: string;
  measure: string;
  text: (v: number) => string;
  /** Places and sizes in a canvas, the circle of the node at least `center` across. */
  layout: (size: { width: number; height: number }, center: number) => { center: Circle; nodes: Node[] };
}
export type Figure = BarFigure | LineFigure | BoxFigure | PointsFigure | NetworkFigure;

// ---------- text ----------

const RUNS = new RegExp(`[${HAN_CHAR}]+|[^${HAN_CHAR}]+`, "gu");
const STARTS_HAN = new RegExp(`^[${HAN_CHAR}]`, "u");

/** Chinese and the rest apart: each is written in its own font. */
const runs = (s: string): string[] => s.match(RUNS) ?? [];
const fontOf = (run: string) => (STARTS_HAN.test(run) ? HAN : LATIN);

// Measured at 1000 px: a small size would be rounded to whole pixels.
const runWidth = (run: string, bold = false) => (echarts.format.getTextRect(run, `${bold ? "bold " : ""}1000px ${fontOf(run)}`).width * FONT_SIZE) / 1000;
const widthOf = (s: string, bold = false) => runs(s).reduce((w, r) => w + runWidth(r, bold), 0);
const lined = (s: string, max: number, bold = false) => wrap(s, max, (line) => widthOf(line, bold));
const widest = (list: string[]) => Math.max(0, ...list.map((s) => widthOf(s)));

const FONT_FAMILY = `'Times New Roman', Times, ${HAN}`;
const TEXT = { color: INK, fontSize: FONT_SIZE, fontFamily: FONT_FAMILY };

/** A text with its middle at y. */
const textAt = (text: string, x: number, y: number, align: "left" | "center" = "left", bold = false, color = INK) => ({
  type: "text",
  x,
  y,
  style: { text, fill: color, fontSize: FONT_SIZE, fontFamily: FONT_FAMILY, textAlign: align, textVerticalAlign: "middle", ...(bold ? { fontWeight: "bold" } : {}) },
});
const lineAt = (x1: number, y1: number, x2: number, y2: number, width: number, color: string, dash: number[] = []) => ({
  type: "line",
  shape: { x1, y1, x2, y2 },
  style: { stroke: color, lineWidth: width, fill: "none", ...(dash.length ? { lineDash: dash } : {}) },
});
const circleAt = (c: Circle, { ground, outline }: Fill, ring: number) => ({
  type: "circle",
  shape: { cx: c.x, cy: c.y, r: c.r },
  style: { fill: ground, stroke: outline, lineWidth: ring },
});

// ---------- fills: the slanting lines are drawn as lines, not as an SVG pattern ----------

/** A box filled as one of the groups, in a bar and in the legend alike; its lines at the same places on the whole page. */
function filled(x: number, y: number, w: number, h: number, { ground, outline, lines }: Fill): object[] {
  const out: object[] = [{ type: "rect", shape: { x, y, width: w, height: h }, style: { fill: ground, stroke: outline, lineWidth: THIN } }];
  if (!lines) return out;
  const step = PATTERN_STEP * Math.SQRT2;
  // x + y = c
  for (let c = Math.ceil((x + y) / step) * step; c < x + y + w + h; c += step) {
    const [a, b] = [Math.max(x, c - y - h), Math.min(x + w, c - y)];
    if (b - a > 0.2) out.push(lineAt(a, c - a, b, c - b, LINE, lines));
  }
  return out;
}

function marker({ shape, color, hollow }: (typeof LINES)[number], x: number, y: number): object {
  const r = MARKER_SIZE / 2;
  const style = { fill: hollow ? PAPER : color, stroke: color, lineWidth: MARK_BORDER };
  if (shape === "circle") return { type: "circle", shape: { cx: x, cy: y, r }, style };
  if (shape === "rect") return { type: "rect", shape: { x: x - r, y: y - r, width: 2 * r, height: 2 * r }, style };
  const points = shape === "triangle" ? [[x, y - r], [x + r, y + r], [x - r, y + r]] : [[x, y - r], [x + r, y], [x, y + r], [x - r, y]];
  return { type: "polygon", shape: { points }, style };
}

// ---------- legend ----------

interface Key {
  width: number;
  draw: (i: number, x: number, middle: number) => object[];
}
const barKey = (fills: Fill[]): Key => ({ width: 18, draw: (i, x, middle) => filled(x, middle - 5, 18, 10, fills[i]) });
const lineKey: Key = {
  width: 26,
  draw: (i, x, middle) => [lineAt(x, middle, x + 26, middle, LINE, LINES[i].color, LINES[i].dash), marker(LINES[i], x + 13, middle)],
};
/** The points of the words more frequent in the target, and of those more frequent in the reference. */
const POINTS: Fill[] = [plain(COLORS.series[0]), { ground: PAPER, outline: COLORS.series[3] }];
const pointKey: Key = { width: 6, draw: (i, x, middle) => [circleAt({ x: x + 3, y: middle, r: POINT_SIZE / 2 }, POINTS[i], MARK_BORDER)] };

const KEY_LINE = 18;

/** Names of the groups above the plot, from the left, in as many lines as they need. */
function legend(names: string[], width: number, key: Key): { els: object[]; height: number } {
  const els: object[] = [];
  let [x, y, line] = [1, 0, KEY_LINE];
  names.forEach((name, i) => {
    const lines = lined(name, width - key.width - 6);
    const w = key.width + 4 + widest(lines);
    if (x > 1 && x + w > width) [x, y, line] = [1, y + line, KEY_LINE];
    els.push(...key.draw(i, x, y + KEY_LINE / 2), ...lines.map((l, n) => textAt(l, x + key.width + 4, y + KEY_LINE / 2 + n * LINE_HEIGHT)));
    line = Math.max(line, KEY_LINE + (lines.length - 1) * LINE_HEIGHT);
    x += w + 14;
  });
  return { els, height: y + line + 4 };
}
const NO_LEGEND = { els: [] as object[], height: 0 };

// ---------- axes ----------

/** From an axis to its labels, and from these to its name. */
const LABEL_GAP = 6;
const NAME_GAP = 5;

interface Scale {
  min: number;
  max: number;
  step: number;
  text: (v: number) => string;
  labels: string[];
}

function steps(min: number, max: number, step: number): Scale {
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const text = (v: number) => fmtFixed(v, digits);
  return { min, max, step, text, labels: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => text(min + i * step)) };
}
/** Round steps from lo to hi, about `count` of them, none smaller than `least`. */
function scaleOf(lo: number, hi: number, count: number, least = 0): Scale {
  const each = Math.max((hi > lo ? hi - lo : Math.abs(hi) || 1) / count, least);
  const power = 10 ** Math.floor(Math.log10(each));
  const step = [1, 2, 5, 10].map((k) => k * power).find((s) => s >= each * (1 - 1e-9))!;
  const min = Math.floor(lo / step + 1e-9) * step;
  return steps(min, Math.max(Math.ceil(hi / step - 1e-9) * step, min + step), step);
}
/** The scale of an axis across the page: as many steps as its labels have room for. */
function scaleAcross(lo: number, hi: number, room: (s: Scale) => number, least = 0): Scale {
  for (let count = 5; count > 1; count--) {
    const s = scaleOf(lo, hi, count, least);
    if ((widest(s.labels) + 7) * (s.labels.length - 1) <= room(s)) return s;
  }
  return scaleOf(lo, hi, 1, least);
}
/** Ticks of a log axis around the values: 1, 2, 5, 10 …, or powers of ten where these are too many. */
function logTicks(values: number[]): number[] {
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const around = (marks: number[]) => {
    const at = (power: number) => marks.map((m) => Number((m * 10 ** power).toPrecision(12)));
    const all = Array.from({ length: Math.ceil(Math.log10(hi)) - Math.floor(Math.log10(lo)) + 2 }, (_, i) => at(Math.floor(Math.log10(lo)) + i)).flat();
    const first = all.filter((t) => t <= lo).length - 1;
    const last = all.findIndex((t) => t >= hi);
    return all.slice(first, Math.max(last, first + 1) + 1);
  };
  const fine = around([1, 2, 5]);
  return fine.length > 8 ? around([1]) : fine;
}

const stroke = { color: INK, width: THIN };
const AXIS = { axisLine: { show: true, onZero: false, lineStyle: stroke }, axisTick: { show: true, length: 3, lineStyle: stroke }, splitLine: { show: false } };
const LABEL = { ...TEXT, margin: LABEL_GAP, lineHeight: LINE_HEIGHT, hideOverlap: false };
/** The name of an axis beyond labels that take `labels` px. */
const named = (name: string, labels: number) => ({ name, nameLocation: "middle", nameGap: LABEL_GAP + labels + NAME_GAP, nameMoveOverlap: false, nameTextStyle: TEXT });
const valueAxis = (s: Scale, name: string, labels: number) => ({
  type: "value",
  min: s.min,
  max: s.max,
  interval: s.step,
  ...AXIS,
  axisLabel: { ...LABEL, showMinLabel: true, showMaxLabel: true, formatter: s.text },
  ...named(name, labels),
});
/** Writes every `every`-th of the names. */
const categoryAxis = (data: string[], name: string, labels: number, every = 1) => ({
  type: "category",
  data,
  ...AXIS,
  axisTick: { show: false },
  axisLabel: { ...LABEL, interval: every - 1 },
  ...named(name, labels),
});
/** Room an axis takes: its labels, then its name. */
const axisRoom = (labels: number, name: string) => LABEL_GAP + labels + (name ? NAME_GAP + LINE_HEIGHT : 0) + 1;

// ---------- the figures ----------

interface Plan {
  height: number;
  option: echarts.EChartsCoreOption & { graphic: object[] };
  /** The names beside points: placed once the plot is laid out. */
  names?: (at: (x: number, y: number) => [number, number]) => object[];
}

type BarApi = { value: (dim: number) => number; coord: (v: [number, number]) => [number, number] };

/** Bars, lines and boxes over categories: upright where every name fits on one line and the bars are wide enough, else
 * across. null: the categories do not fit at this width. */
function categoryPlan(fig: BarFigure | LineFigure | BoxFigure, width: Width): Plan | null {
  const W = WIDTH_CM[width] * CM;
  const bar = fig.kind === "bar" ? fig : null;
  const box = fig.kind === "box";
  const names = box ? fig.groups.map((g) => g.name) : fig.cats;
  const notes = box ? fig.groups.map((g) => g.note) : [];
  const series = box ? [] : fig.series;
  if (series.length > MAX_GROUPS) return null;
  const groups = bar && !bar.stacked ? series.length : 1;
  const levels = levelColors(COLORS, series.filter((s) => !s.off).length);
  const fills = bar?.stacked ? series.map((s) => plain(s.off ? COLORS.other : levels.shift()!)) : GROUPS;
  const ordered = fig.kind === "line" || !!bar?.ordered;
  const top = series.length > 1 ? legend(series.map((s) => s.name), W, bar ? barKey(fills) : lineKey) : NO_LEGEND;
  const values = (box ? fig.groups.flatMap((g) => g.box ?? []) : series.flatMap((s) => s.values)).filter((v) => v != null);
  const lo = box && values.length ? Math.min(...values) : 0;
  const hi = Math.max(lo, ...values);
  const least = bar?.counts ? 1 : 0;
  // the values of a single group are written at the ends of its bars
  const single = bar && groups === 1 && !bar.stacked ? barColors(COLORS, series[0].values).map(plain) : null;
  const ends = bar && groups === 1 && !bar.stacked ? series[0].values.map((v) => (v == null ? "" : bar.text(v))) : [];

  const drawn = (lying: boolean, thick: number, withEnds: boolean): object[] => {
    if (box)
      return [{ type: "boxplot", clip: false, data: fig.groups.map((g) => g.box ?? []), boxWidth: BOX_WIDTH, itemStyle: { color: COLORS.box.fill, borderColor: COLORS.box.line, borderWidth: LINE } }];
    if (!bar)
      return series.map((s, i) => {
        const { color, shape, hollow, dash } = LINES[i];
        return {
          type: "line",
          data: s.values,
          connectNulls: false,
          clip: false,
          symbol: shape,
          symbolSize: MARKER_SIZE,
          showAllSymbol: true,
          lineStyle: { color, width: LINE, type: dash.length ? dash : "solid" },
          itemStyle: { color: hollow ? PAPER : color, borderColor: color, borderWidth: MARK_BORDER },
        };
      });
    const each = thick / groups;
    const below = (si: number, ci: number) => (bar.stacked ? series.slice(0, si).reduce((sum, s) => sum + (s.values[ci] ?? 0), 0) : 0);
    const data = series.flatMap((s, si) => s.values.flatMap((v, ci) => (v == null ? [] : [[ci, below(si, ci), below(si, ci) + v, si]])));
    const renderItem = (_: unknown, api: BarApi) => {
      const [ci, from, to, si] = [0, 1, 2, 3].map((d) => api.value(d));
      const [a, b] = [from, to].map((v) => api.coord(lying ? [v, ci] : [ci, v]));
      const off = (bar.stacked ? 0 : si * each) - thick / 2;
      const [x, y, w, h] = lying ? [a[0], a[1] + off, b[0] - a[0], each] : [a[0] + off, b[1], each, a[1] - b[1]];
      const end = lying ? textAt(ends[ci], x + w + 4, y + h / 2) : textAt(ends[ci], x + w / 2, y - 8, "center");
      return { type: "group", children: [...filled(x, y, w, h, single ? single[ci] : fills[si]), ...(withEnds ? [end] : [])] };
    };
    return [{ type: "custom", clip: false, renderItem, data, encode: lying ? { x: [1, 2], y: 0 } : { x: 0, y: [1, 2] } }];
  };

  if (!bar?.lying) {
    const s = scaleOf(lo, hi, width === "full" ? 5 : 4, least);
    const labels = widest(s.labels);
    const left = axisRoom(labels, fig.valName);
    const slot = (W - left - 4) / names.length;
    const name = widest([...names, ...notes]);
    const min = groups > 1 ? groups * MIN_BAR.grouped : box ? BOX_WIDTH[0] : MIN_BAR.single;
    if (slot * BAR_SHARE >= min && (ordered || name + 6 <= slot)) {
      const wide = names.map((n) => widthOf(n));
      const every = [1, 2, 5, 10, 20, 50, 100].find((n) => n > names.length || wide.every((w, i) => i % n || i + n >= wide.length || (w + wide[i + n]) / 2 + 4 <= n * slot)) ?? names.length;
      // the last name written may reach beyond its bar
      const last = names.length - 1 - ((names.length - 1) % every);
      const right = Math.max(4, wide[last] / 2 - (names.length - last - 0.5) * slot + 6);
      const withEnds = ends.length > 0 && widest(ends) + 4 <= slot;
      const lines = notes.length ? 2 : 1;
      const grid = { left, right, top: top.height + (withEnds ? 16 : 8), bottom: axisRoom(lines * LINE_HEIGHT, fig.catName), outerBoundsMode: "none" };
      return {
        height: grid.top + PLOT_HEIGHT[width] + grid.bottom,
        option: {
          grid,
          graphic: top.els,
          xAxis: categoryAxis(names.map((n, i) => (notes.length ? `${n}\n${notes[i]}` : n)), fig.catName, lines * LINE_HEIGHT, every),
          yAxis: valueAxis(s, fig.valName, labels),
          series: drawn(false, Math.min(slot * BAR_SHARE, groups * MAX_BAR[width]), withEnds),
        },
      };
    }
    if (ordered) return null;
  }

  const lines = names.map((n, i) => [...lined(n, W * NAME_SHARE), ...(notes.length ? [notes[i]] : [])]);
  const nameWidth = widest(lines.flat());
  const left = axisRoom(nameWidth, fig.catName);
  const right = (s: Scale) => Math.max(4, ends.length ? widest(ends) + 6 : 0, widthOf(s.labels[s.labels.length - 1]) / 2 + 1);
  const s = bar?.stacked ? steps(0, 100, width === "full" ? 20 : 25) : scaleAcross(lo, hi, (x) => W - left - right(x), least);
  const row = Math.max(box ? ROW.box : groups > 1 ? groups * ROW.bar + ROW.gap : ROW.single, Math.max(...lines.map((l) => l.length)) * LINE_HEIGHT + 4);
  // the name of the categories stands upright beside the rows
  const plot = Math.max(names.length * row, widthOf(fig.catName) + 4);
  const grid = { left, right: right(s), top: top.height + 4, bottom: axisRoom(LINE_HEIGHT, fig.valName), outerBoundsMode: "none" };
  return {
    height: grid.top + plot + grid.bottom,
    option: {
      grid,
      graphic: top.els,
      xAxis: valueAxis(s, fig.valName, LINE_HEIGHT),
      yAxis: { ...categoryAxis(lines.map((l) => l.join("\n")), fig.catName, nameWidth), inverse: true },
      series: drawn(true, groups > 1 ? groups * ROW.bar : ROW.single * BAR_SHARE, ends.length > 0),
    },
  };
}

type Box = [x0: number, y0: number, x1: number, y1: number];
const meet = (a: Box, b: Box, pad = 0) => a[0] < b[2] + pad && b[0] < a[2] + pad && a[1] < b[3] && b[1] < a[3];
const inside = (a: Box, b: Box) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
const distance = (b: Box, x: number, y: number) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]));

function pointsPlan(fig: PointsFigure, width: Width): Plan {
  const W = WIDTH_CM[width] * CM;
  const height = SCATTER_HEIGHT[width];
  const both = fig.points.some((p) => p.hollow) && fig.points.some((p) => !p.hollow);
  const top = both ? legend(fig.groups, W, pointKey) : NO_LEGEND;
  const ticks = logTicks(fig.points.map((p) => p.y));
  const tickText = (v: number) => fmtValue(v, 4);
  const labels = widest(ticks.map(tickText));
  const left = axisRoom(labels, fig.yName);
  const right = (s: Scale) => Math.max(8, widthOf(s.labels[s.labels.length - 1]) / 2 + 1);
  const xs = fig.points.map((p) => p.x);
  const s = scaleAcross(Math.min(...xs), Math.max(...xs), (x) => W - left - right(x));
  const grid = { left, right: right(s), top: top.height + 8, bottom: axisRoom(LINE_HEIGHT, fig.xName), outerBoundsMode: "none" };
  const plot: Box = [left + 2, grid.top - 6, W - 1, height - grid.bottom - 1];
  const zero = s.min < 0 && s.max > 0;
  const zeroLine = { silent: true, symbol: "none", label: { show: false }, lineStyle: { type: [3 * PT, 2 * PT], color: INK, width: THIN }, data: [{ xAxis: 0 }] };
  return {
    height,
    option: {
      grid,
      graphic: top.els,
      xAxis: valueAxis(s, fig.xName, LINE_HEIGHT),
      yAxis: {
        type: "log",
        min: ticks[0],
        max: ticks[ticks.length - 1],
        ...AXIS,
        axisTick: { ...AXIS.axisTick, customValues: ticks },
        axisLabel: { ...LABEL, customValues: ticks, formatter: tickText },
        ...named(fig.yName, labels),
      },
      series: [
        {
          type: "scatter",
          clip: false,
          data: fig.points.map((p) => ({ value: [p.x, p.y], itemStyle: { color: POINTS[+!!p.hollow].ground, borderColor: POINTS[+!!p.hollow].outline } })),
          symbolSize: POINT_SIZE,
          itemStyle: { borderWidth: MARK_BORDER, opacity: 1 },
          ...(zero ? { markLine: zeroLine } : {}),
        },
      ],
    },
    // The first words in turn, right, left, above or below their points (there they may start or end at the point), on no
    // point and no other word and nearest to their own point; a word without such a place is left out.
    names: (at) => {
      const r = POINT_SIZE / 2 + 0.5;
      const centers = fig.points.map((p) => at(p.x, p.y));
      const taken = centers.map(([x, y]): Box => [x - r, y - r, x + r, y + r]);
      const zeroAt = at(0, ticks[0])[0];
      if (zero) taken.push([zeroAt - 1, plot[1], zeroAt + 1, plot[3]]);
      return fig.points.slice(0, NAMED_POINTS).flatMap((p, i) => {
        const [x, y] = centers[i];
        const w = widthOf(p.name);
        // letters are lower than their font size
        const half = FONT_SIZE / 2 - 1;
        const [above, below] = [y - 7 - half, y + 7 + half];
        const places = [[x + 6, y], [x - 6 - w, y], ...[x - w / 2, x - 3, x + 3 - w].flatMap((a) => [[a, above], [a, below]])];
        const place = places
          .map(([a, m]): Box => [a, m - half, a + w, m + half])
          .find((b) => inside(b, plot) && !taken.some((t) => meet(b, t)) && centers.every(([u, v]) => distance(b, u, v) >= distance(b, x, y) - 0.5));
        if (!place) return [];
        taken.push(place);
        return [textAt(p.name, place[0], place[1] + half)];
      });
    },
  };
}

/** Whether the line from a to b runs through a box or along its edge. */
function crosses(a: Circle, b: Circle, box: Box): boolean {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y));
  return Array.from({ length: n + 1 }, (_, i) => [a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n]).some(
    ([x, y]) => x > box[0] - 2 && x < box[2] + 2 && y > box[1] - 2 && y < box[3] + 2,
  );
}

/** Black or white, whichever reads better on a ground. */
function readable(ground: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(ground.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? INK : PAPER;
}

/** Collocates around their node, as on the screen. A word stands in its circle where it fits, else outside on the side
 * away from the node, on no line, no circle and no other word. */
function networkPlan(fig: NetworkFigure): Plan {
  const W = WIDTH_CM.full * CM;
  const word = lined(fig.node, Math.min(3.6 * CM, Math.max(2.4 * CM, longestWord(fig.node, (s) => widthOf(s, true)))), true);
  const across = Math.hypot(Math.max(...word.map((l) => widthOf(l, true))), word.length * LINE_HEIGHT) + 10;
  const { center, nodes } = fig.layout({ width: W, height: NETWORK_HEIGHT }, across);
  const values = nodes.map((n) => n.value);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const strength = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  const thick = (v: number) => LINK_WIDTH[0] + strength(v) * (LINK_WIDTH[1] - LINK_WIDTH[0]);
  const kinds = [...new Set(nodes.flatMap((n) => n.pos ?? []))].sort((a, b) => a - b);
  const fillOf = (n: { pos: number | null; value: number }) => plain(nodeColor(COLORS, n.pos, strength(n.value)));

  const page: Box = [1, 1, W - 1, NETWORK_HEIGHT - 1];
  const words: Box[] = [];
  const onCircle = (b: Box, c: Circle) => distance(b, c.x, c.y) < c.r + 1.5;
  const free = (b: Box) => inside(b, page) && !words.some((w) => meet(b, w, 4)) && ![center, ...nodes].some((c) => onCircle(b, c)) && !nodes.some((n) => crosses(center, n, b));
  // the boxes of the words outside their circles; `clear`: in a free place
  const outside = nodes.map((n): { box: Box; clear: boolean } | null => {
    const w = widthOf(n.name);
    if (Math.hypot(w, FONT_SIZE) <= 2 * n.r - 2) return null;
    const away = Math.atan2(n.y - center.y, n.x - center.x);
    const place = (turn: number, gap: number): Box => {
      const x = n.x + Math.cos(away + turn) * (n.r + gap + w / 2);
      const y = n.y + Math.sin(away + turn) * (n.r + gap + FONT_SIZE / 2);
      return [x - w / 2, y - FONT_SIZE / 2, x + w / 2, y + FONT_SIZE / 2];
    };
    const turns = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5].map((k) => (k * Math.PI) / 9);
    const found = [3, 8, 14, 22].flatMap((gap) => turns.map((t) => place(t, gap))).find(free);
    const box = found ?? place(0, 3);
    words.push(box);
    return { box, clear: !!found };
  });

  // the page is as high as what is drawn
  const circles = [center, ...nodes];
  const up = 4 - Math.min(...circles.map((c) => c.y - c.r), ...words.map((b) => b[1]));
  const bottom = up + Math.max(...circles.map((c) => c.y + c.r), ...words.map((b) => b[3]));
  const at = <T extends Circle>(c: T): T => ({ ...c, y: c.y + up });
  const node = at(center);
  const drawn = nodes.map(at);
  const names = drawn.flatMap((n, i) => {
    const out = outside[i];
    if (!out) return [textAt(n.name, n.x, n.y, "center", false, readable(fillOf(n).ground))];
    const [x0, y0, x1] = out.box;
    // no free place: the word is written all the same, on white
    const ground = { type: "rect", shape: { x: x0 - 1, y: y0 + up, width: x1 - x0 + 2, height: FONT_SIZE }, style: { fill: PAPER } };
    return [...(out.clear ? [] : [ground]), textAt(n.name, x0, y0 + up + FONT_SIZE / 2)];
  });

  // under the network: what the lines say, with the weakest and the strongest, and the parts of speech
  let middle = bottom + 8 + KEY_LINE / 2;
  const key: object[] = [];
  let x = 1;
  const write = (text: string, gap: number) => {
    key.push(textAt(text, x, middle));
    x += widthOf(text) + gap;
  };
  write(`${kinds.length ? "线宽" : "线宽和颜色深浅"}表示 ${fig.measure}：`, 2);
  for (const value of hi > lo ? [lo, hi] : [hi]) {
    const fill = fillOf({ pos: null, value });
    if (kinds.length) key.push(lineAt(x, middle, x + 28, middle, thick(value), INK));
    else key.push(lineAt(x, middle, x + 28, middle, thick(value), fill.outline), circleAt({ x: x + 28, y: middle, r: 5 }, fill, THIN));
    x += kinds.length ? 33 : 37;
    write(fig.text(value), 14);
  }
  for (const pos of kinds) {
    const name = posLegend[pos - 1][1].split(" ")[0];
    if (x + 14 + widthOf(name) > W) [x, middle] = [1, middle + KEY_LINE];
    key.push(circleAt({ x: x + 5, y: middle, r: 5 }, fillOf({ pos, value: hi }), THIN));
    x += 14;
    write(name, 12);
  }
  return {
    height: middle + KEY_LINE / 2,
    option: {
      graphic: [
        ...drawn.map((n) => lineAt(node.x, node.y, n.x, n.y, thick(n.value), fillOf(n).outline)),
        ...drawn.map((n) => circleAt(n, fillOf(n), THIN)),
        circleAt(node, plain(COLORS.node), NODE_RING),
        ...word.map((l, i) => textAt(l, node.x, node.y + (i - (word.length - 1) / 2) * LINE_HEIGHT, "center", true, PAPER)),
        ...names,
        ...key,
      ],
    },
  };
}

function planOf(fig: Figure, width: Width): Plan | null {
  if (fig.kind === "points") return pointsPlan(fig, width);
  if (fig.kind === "network") return width === "full" ? networkPlan(fig) : null;
  return categoryPlan(fig, width);
}

/** Whether a figure is offered at a width: with all its categories on the page; a network on the full width only. */
export function fits(fig: Figure, width: Width): boolean {
  const plan = planOf(fig, width);
  return !!plan && plan.height <= MAX_HEIGHT[width];
}

export interface Drawing {
  svg: string;
  /** In px, 1/96 inch. */
  width: number;
  height: number;
}

/** The figure as an SVG document of the width of the page. */
export function paperSvg(fig: Figure, width: Width): Drawing {
  const plan = planOf(fig, width);
  if (!plan) throw new Error("类别太多，一页放不下");
  const size = { width: WIDTH_CM[width] * CM, height: plan.height };
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, ...size });
  try {
    chart.setOption({ animation: false, textStyle: TEXT, ...plan.option });
    if (plan.names) chart.setOption({ graphic: [...plan.option.graphic, ...plan.names((x, y) => chart.convertToPixel({ gridIndex: 0 }, [x, y]) as [number, number])] });
    return { svg: tidy(chart.renderToSVGString(), size), ...size };
  } finally {
    chart.dispose();
  }
}

const NS = "http://www.w3.org/2000/svg";
const XML = "http://www.w3.org/XML/1998/namespace";
const round = (v: number, digits: number) => String(+v.toFixed(digits));

/**
 * The SVG of ECharts as Word reads it: its size in cm and no ground; every run of text in one font, at its own place and
 * on its own baseline; no styles, clips or attributes for web pages.
 */
function tidy(raw: string, size: { width: number; height: number }): string {
  const source = new DOMParser().parseFromString(raw.includes("xmlns=") ? raw : raw.replace("<svg", `<svg xmlns="${NS}"`), "image/svg+xml").documentElement;
  const doc = document.implementation.createDocument(NS, "svg", null);
  const svg = doc.documentElement;
  svg.setAttribute("width", `${round(size.width / CM, 4)}cm`);
  svg.setAttribute("height", `${round(size.height / CM, 4)}cm`);
  svg.setAttribute("viewBox", `0 0 ${round(size.width, 3)} ${round(size.height, 3)}`);

  const addText = (el: Element, parent: Element) => {
    const bold = /\bbold\b/.test(el.getAttribute("style") ?? "");
    const list = runs(el.textContent ?? "");
    const widths = list.map((r) => runWidth(r, bold));
    const total = widths.reduce((a, b) => a + b, 0);
    const anchor = el.getAttribute("text-anchor");
    // a move goes into the place; only the name of an upright axis keeps its turn
    const transform = el.getAttribute("transform");
    const move = /^translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)$/.exec(transform ?? "");
    let x = Number(el.getAttribute("x") ?? 0) + Number(move?.[1] ?? 0) - (anchor === "middle" ? total / 2 : anchor === "end" ? total : 0);
    // ECharts puts the middle of a text at y: the baseline is 0.35 of the size below
    const y = Number(el.getAttribute("y") ?? 0) + Number(move?.[2] ?? 0) + 0.35 * FONT_SIZE;
    list.forEach((run, i) => {
      const t = doc.createElementNS(NS, "text");
      t.setAttribute("x", round(x, 2));
      t.setAttribute("y", round(y, 2));
      t.setAttribute("font-family", fontOf(run));
      t.setAttribute("font-size", String(FONT_SIZE));
      if (bold) t.setAttribute("font-weight", "bold");
      t.setAttribute("fill", el.getAttribute("fill") ?? INK);
      if (transform && !move) t.setAttribute("transform", transform);
      if (/^\s|\s$/.test(run)) t.setAttributeNS(XML, "xml:space", "preserve");
      t.textContent = run;
      parent.appendChild(t);
      x += widths[i];
    });
  };
  const add = (el: Element, parent: Element) => {
    if (el.tagName === "text") return addText(el, parent);
    if (el.tagName === "style" || el.tagName === "defs") return;
    // the boxes ECharts puts around texts are not seen
    if (el.tagName !== "g" && el.getAttribute("fill") === "none" && !el.getAttribute("stroke")) return;
    const copy = doc.createElementNS(NS, el.tagName);
    for (const a of Array.from(el.attributes)) if (/^(d|points|cx|cy|r|fill|stroke|stroke-.+|transform)$/.test(a.name)) copy.setAttribute(a.name, a.value);
    for (const c of Array.from(el.children)) add(c, copy);
    if (el.tagName !== "g" || copy.childNodes.length) parent.appendChild(copy);
  };
  for (const c of Array.from(source.children)) add(c, svg);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(doc)}`;
}

// ---------- PNG ----------

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** The PNG with its resolution in it (a pHYs chunk after IHDR), so that Word shows it at its real size. */
export function withDpi(png: Uint8Array): Uint8Array {
  const perMetre = Math.round(DPI / 0.0254);
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);
  view.setUint32(8, perMetre);
  view.setUint32(12, perMetre);
  chunk[16] = 1;
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, 33));
  out.set(chunk, 33);
  out.set(png.subarray(33), 33 + chunk.length);
  return out;
}

/** The drawing as a PNG of 600 dpi on white. */
export async function paperPng({ svg, width, height }: Drawing): Promise<Blob> {
  const w = Math.round((width / 96) * DPI);
  const h = Math.round((height / 96) * DPI);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/(<svg[^>]*?) width="[^"]*" height="[^"]*"/, `$1 width="${w}" height="${h}"`))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const png = await new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("浏览器没有生成 PNG"))), "image/png"));
  return new Blob([withDpi(new Uint8Array(await png.arrayBuffer())) as BlobPart], { type: "image/png" });
}
