import type { ThemeMode } from "./theme";

/**
 * The colours of the charts, on the page (both themes) and in the figures for papers (the light ones).
 * `series` and `ramp` were chosen with a palette checker: 3:1 against the ground at least (the pale end of the ramp 2:1),
 * every two of the eight apart to eyes with red-green colour blindness as well. Check again after a change.
 */
export interface ChartColors {
  /** The groups in turn; the first seven also the parts of speech in the order of lib/pos. */
  series: string[];
  /** What has no group of its own: words outside the lists, the other parts of speech. */
  other: string;
  /** One hue from little to much. */
  ramp: string[];
  /** The word in the middle of a network, under white text. */
  node: string;
  box: { fill: string; line: string };
  /** The outline of a fill leans towards it. */
  outline: string;
}

export const CHART_COLORS: Record<ThemeMode, ChartColors> = {
  light: {
    series: ["#3971C8", "#2A9F8F", "#BE8413", "#D34555", "#A983D0", "#4D760D", "#7F3923", "#90478C"],
    other: "#A3A7AE",
    ramp: ["#75BAF0", "#3D8BE1", "#2658BA", "#182E6E"],
    node: "#182E6E",
    box: { fill: "#CFE3FA", line: "#2658BA" },
    outline: "#101828",
  },
  dark: {
    series: ["#6493E5", "#12AB96", "#C68E22", "#F36278", "#6858B9", "#2F7638", "#C13B10", "#B1398B"],
    other: "#7E8794",
    ramp: ["#314D82", "#3974C5", "#5AA3EC", "#A8D8FB"],
    node: "#2563C9",
    box: { fill: "#1D3357", line: "#5AA3EC" },
    outline: "#FFFFFF",
  },
};

/** `a` moved toward `b` by w (0–1); both #RRGGBB. Anything else returns `a`. */
export function mixColor(a: string, b: string, w: number): string {
  const rgb = (s: string) => (/^#[0-9a-f]{6}$/i.test(s) ? [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) : null);
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * w).toString(16).padStart(2, "0")).join("")}`;
}

/** The ramp at t: 0 little, 1 much. */
export function depth({ ramp }: ChartColors, t: number): string {
  const at = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
  const i = Math.min(Math.floor(at), ramp.length - 2);
  return mixColor(ramp[i], ramp[i + 1], at - i);
}

/** The group at i. `again`: the colours have run out, so it is also drawn with slanting lines or dashes. */
export const groupColor = ({ series }: ChartColors, i: number) => ({ color: series[i % series.length], again: i >= series.length });

/** Levels in their order, the first the palest. */
export const levelColors = (c: ChartColors, count: number): string[] => Array.from({ length: count }, (_, i) => depth(c, count > 1 ? i / (count - 1) : 0.5));

/** The bars of a single group, on the page, in the cards and in the figures: the larger the value, the deeper. How they
 * are coloured is decided here only. */
export function barColors(c: ChartColors, values: (number | null)[]): string[] {
  const max = Math.max(...values.map((v) => v ?? 0));
  return values.map((v) => depth(c, max > 0 ? 0.8 * ((v ?? 0) / max) : 0));
}

/** A collocate by its part of speech (1–8, lib/pos), or, without one, by the strength of its tie (0–1). */
export const nodeColor = (c: ChartColors, pos: number | null, strength: number): string =>
  pos ? (c.series.slice(0, 7)[pos - 1] ?? c.other) : depth(c, 0.1 + 0.65 * strength);

/** The same colour a step further, for outlines and links. */
export const outlineOf = (c: ChartColors, fill: string): string => mixColor(fill, c.outline, 0.3);
