import { CHART_COLORS, groupColor, mixColor, outlineOf } from "../../../theme/chartColors";

/** Every size of the figures for papers (contracts/p15-d.md §4), and how they use the colours of the charts. Layout unit:
 * px = 1/96 inch. */
export const CM = 96 / 2.54;
export const PT = 96 / 72;

/** Widths in cm: half the page, the full page. */
export const WIDTH_CM = { half: 7.5, full: 15 };
export type Width = keyof typeof WIDTH_CM;
/** A figure taller than this is not offered at the width. */
export const MAX_HEIGHT = { half: 10 * CM, full: 20 * CM };
export const DPI = 600;

export const FONT_SIZE = 9 * PT;
export const LINE_HEIGHT = 14;
export const LATIN = "'Times New Roman', Times, serif";
export const HAN = "SimSun, 宋体, 'Songti SC', STSong, serif";

export const INK = "#000000";
export const PAPER = "#FFFFFF";
export const COLORS = CHART_COLORS.light;

/** Axes, ticks, outlines and patterns. */
export const THIN = 0.5 * PT;
/** Lines and box plots. */
export const LINE = 1 * PT;
/** The outline of markers and points. */
export const MARK_BORDER = 0.75 * PT;

export interface Fill {
  ground: string;
  outline: string;
  /** The colour of slanting lines over the ground. */
  lines?: string;
}
export const plain = (ground: string): Fill => ({ ground, outline: outlineOf(COLORS, ground) });
const striped = (color: string): Fill => ({ ground: mixColor(color, PAPER, 0.8), outline: outlineOf(COLORS, color), lines: color });
/** More groups than these do not go into one figure: a colour each, then the first two again with slanting lines. */
export const MAX_GROUPS = 10;
const COLOR_OF = Array.from({ length: MAX_GROUPS }, (_, i) => groupColor(COLORS, i));
export const GROUPS: Fill[] = COLOR_OF.map(({ color, again }) => (again ? striped : plain)(color));
export const PATTERN_STEP = 3 * PT;

/** Lines: a colour each, then the first two again in dashes. The markers differ in their shape or are hollow. */
const SHAPES = ["circle", "triangle", "rect", "diamond"];
export const LINES = COLOR_OF.map(({ color, again }, i) => ({
  color,
  shape: SHAPES[i % SHAPES.length],
  hollow: Math.floor(i / SHAPES.length) % 2 === 1,
  dash: again ? [4 * PT, 2 * PT] : [],
}));
export const MARKER_SIZE = 6;

/** Height of the plot with upright bars, lines and boxes; of a whole scatter; the room a network is laid
 * out in, of which the page keeps what it takes. */
export const PLOT_HEIGHT = { half: 4.5 * CM, full: 6.5 * CM };
export const SCATTER_HEIGHT = { half: 6.5 * CM, full: 9 * CM };
export const NETWORK_HEIGHT = 8 * CM;

/** Rows of a figure across the page: a single bar; each bar of several groups and the space around them; a box. */
export const ROW = { single: 0.5 * CM, bar: 0.25 * CM, gap: 0.2 * CM, box: 0.9 * CM };
/** Upright bars: the narrowest of a single group and of several (their patterns need room), the widest. */
export const MIN_BAR = { single: 0.1 * CM, grouped: 0.2 * CM };
export const MAX_BAR = { half: 0.6 * CM, full: 0.9 * CM };
/** What a bar, or the bars of all groups, take of the room of their category. */
export const BAR_SHARE = 0.75;
/** Narrowest and widest box. */
export const BOX_WIDTH = [10, 34];
/** Names left of the rows take this share of the width at most, then wrap. */
export const NAME_SHARE = 0.3;

export const POINT_SIZE = 5;
/** Points with their words beside them at most. */
export const NAMED_POINTS = 12;

/** Lines of a network, the weakest and the strongest; the ring of the node. */
export const LINK_WIDTH = [0.5 * PT, 2.5 * PT];
export const NODE_RING = 1.5 * PT;
