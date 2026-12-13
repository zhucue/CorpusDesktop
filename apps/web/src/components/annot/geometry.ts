/**
 * Dependency arc layout (port of buildDep in doc/ui-design/app.js).
 * Token indices are 1-based as in contracts/p3.md; head 0 marks the root.
 */

export interface GraphToken {
  index: number;
  form: string;
  pos?: string | null;
}

export interface GraphArc {
  dep: number;
  head: number;
  label: string;
  suggested?: boolean;
}

export interface LaidToken extends GraphToken {
  x: number; // centre
  w: number;
}

export interface LaidArc extends GraphArc {
  lvl: number;
  xd: number; // dependent end (arrow)
  xh: number; // head end (drag handle)
  mx: number; // label centre
  my: number; // label baseline area (apex)
  lw: number; // label box width
  path: string;
}

export interface LaidRoot {
  dep: number;
  label: string;
  suggested?: boolean;
  x: number;
  path: string;
}

export interface DepLayout {
  width: number;
  height: number;
  y0: number; // token baseline: arcs end just above it
  top: number;
  tokens: LaidToken[];
  arcs: LaidArc[];
  roots: LaidRoot[];
}

export const GAP = 14;
const PAD = 8;
const UNIT = 24;
const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;

/** Approximate rendered width at 15 px (CJK full width, Latin ~0.58 em). */
export function textWidth(s: string, px = 15): number {
  let w = 0;
  for (const ch of s) w += CJK.test(ch) ? px : px * 0.58;
  return w;
}

export function layoutDeps(tokens: GraphToken[], arcs: GraphArc[], opts: { posRow?: boolean } = {}): DepLayout {
  const laid: LaidToken[] = [];
  let x = PAD;
  for (const t of tokens) {
    const w = Math.max(44, textWidth(t.form) + 20, t.pos ? t.pos.length * 7.2 + 14 : 0);
    laid.push({ ...t, x: x + w / 2, w });
    x += w + GAP;
  }
  const width = Math.max(x - GAP + PAD, 60);
  const pos = new Map(laid.map((t) => [t.index, t]));

  const real = arcs.filter((a) => a.head !== 0 && a.head !== a.dep && pos.has(a.dep) && pos.has(a.head));
  const rootArcs = arcs.filter((a) => a.head === 0 && pos.has(a.dep));

  type Work = GraphArc & { lo: number; hi: number; xd: number; xh: number; mx: number; lw: number; lvl: number };
  const work: Work[] = real.map((a) => {
    const left = a.dep < a.head;
    const xd = pos.get(a.dep)!.x + (left ? 5 : -5);
    const xh = pos.get(a.head)!.x + (left ? -5 : 5);
    return { ...a, lo: Math.min(a.dep, a.head), hi: Math.max(a.dep, a.head), xd, xh, mx: (xd + xh) / 2, lw: a.label.length * 6.8 + 8, lvl: 1 };
  });

  stackArcs(work);
  const maxLvl = Math.max(1, ...work.map((a) => a.lvl));
  const top = 8;
  const y0 = (rootArcs.length ? 52 : 30) + maxLvl * UNIT;
  const height = y0 + (opts.posRow === false ? 30 : 46);

  const laidArcs: LaidArc[] = work.map((a) => {
    const h = 14 + a.lvl * UNIT;
    const cy = y0 - h * 1.33;
    const path = `M${r(a.xd)} ${y0 - 2} C${r(a.xd)} ${r(cy)} ${r(a.xh)} ${r(cy)} ${r(a.xh)} ${y0 - 2}`;
    return { dep: a.dep, head: a.head, label: a.label, suggested: a.suggested, lvl: a.lvl, xd: a.xd, xh: a.xh, mx: a.mx, my: y0 - h - 2, lw: a.lw, path };
  });
  const roots: LaidRoot[] = rootArcs.map((a) => {
    const rx = pos.get(a.dep)!.x;
    return { dep: a.dep, label: a.label || "root", suggested: a.suggested, x: rx, path: `M${r(rx)} ${top} L${r(rx)} ${y0 - 2}` };
  });
  return { width, height, y0, top, tokens: laid, arcs: laidArcs, roots };
}

export interface StackItem {
  lo: number;
  hi: number;
  mx: number; // label centre
  lw: number; // label width
  lvl: number;
}

/**
 * Arc levels (1 = lowest), set in place: outer arcs sit above the arcs they contain; labels on the same level
 * that would overlap move up one level. Shared by dependency arcs and span relation arcs.
 */
export function stackArcs<T extends StackItem>(items: T[]): T[] {
  const placed: T[] = [];
  for (const a of [...items].sort((p, q) => p.hi - p.lo - (q.hi - q.lo) || p.lo - q.lo)) {
    let lvl = 1;
    for (const p of placed) if (p.lo >= a.lo && p.hi <= a.hi) lvl = Math.max(lvl, p.lvl + 1);
    const clash = (l: number) => placed.some((p) => p.lvl === l && Math.abs(p.mx - a.mx) < (p.lw + a.lw) / 2 + 4);
    while (clash(lvl)) lvl++;
    a.lvl = lvl;
    placed.push(a);
  }
  return items;
}

const r = (n: number) => Math.round(n * 10) / 10;

/* ---------- relations between spans (SpanText, the coding page) ---------- */

/** The first line of a span on the page: its centre, its top and its ends. */
export interface RelationEnd {
  x: number;
  y: number;
  left: number;
  right: number;
}

export interface RelationLike {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface RelationArc<T extends RelationLike> {
  relation: T;
  path: string;
  /** Centre of the label, and its width. */
  mx: number;
  my: number;
  lw: number;
  /** Where the arrow stands. */
  x2: number;
  y2: number;
  /** First label of a shared arc: the ground behind the whole group of labels. */
  bg?: { x: number; w: number };
}

/** The height one more arc above a line takes. */
export const ARC_LEVEL = 20;
const MIN_ARC = 40;
const LABEL_GAP = 4;

/**
 * Arc end points: span centres, except for spans whose centres are close (nested spans such as book ⊂ three book),
 * whose arcs start and end at the facing edges so they keep a width and their labels do not stack on one spot.
 */
export function anchors(a: { x: number; left: number; right: number }, b: { x: number; left: number; right: number }): [number, number] {
  if (Math.abs(a.x - b.x) >= MIN_ARC) return [a.x, b.x];
  const inset = (s: { left: number; right: number }) => Math.min(8, (s.right - s.left) / 4);
  // keep the direction: the end that is further right moves right, the other left
  if (a.x > b.x || (a.x === b.x && a.right - a.left < b.right - b.left)) return [a.right - inset(a), b.left + inset(b)];
  return [a.left + inset(a), b.right - inset(b)];
}

/** Width of the label of a relation, as drawn at 11 px. */
export const relationLabelWidth = (label: string) => [...label].reduce((w, ch) => w + (/[⺀-￿]/.test(ch) ? 11 : 6.8), 0) + 10;

/** Relations between the same two spans in the same direction share one arc, their labels side by side on it. */
export function sharedArcs<T extends RelationLike>(relations: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const x of relations) {
    const k = `${x.from}>${x.to}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  return [...groups.values()];
}

/**
 * Arcs above the text between two spans each. `place` finds a span on the page; `levelOf` gives the level an arc has
 * (1 the lowest), without it the arcs are stacked by their width. Returns the arcs and the highest level.
 */
export function layRelations<T extends RelationLike>(
  relations: T[],
  place: (id: string) => RelationEnd | null,
  levelOf?: (shared: T[]) => number,
): { arcs: RelationArc<T>[]; levels: number } {
  const work = sharedArcs(relations).flatMap((rs) => {
    const a = place(rs[0].from);
    const b = place(rs[0].to);
    if (!a || !b) return [];
    const [ax, bx] = anchors(a, b);
    const widths = rs.map((x) => relationLabelWidth(x.label));
    const lw = widths.reduce((x, y) => x + y, 0) + LABEL_GAP * (rs.length - 1);
    return [{ rs, widths, ax, bx, ay: a.y - 3, by: b.y - 3, lo: Math.min(ax, bx), hi: Math.max(ax, bx), mx: (ax + bx) / 2, lw, lvl: levelOf?.(rs) ?? 1 }];
  });
  if (!levelOf) stackArcs(work);
  const arcs = work.flatMap(({ rs, widths, ax, bx, ay, by, lw, lvl }) => {
    const h = 10 + lvl * ARC_LEVEL;
    const top = Math.min(ay, by) - h * 1.33;
    const path = `M${r(ax)} ${r(ay)} C${r(ax)} ${r(top)} ${r(bx)} ${r(top)} ${r(bx)} ${r(by)}`;
    // the labels stand on the highest point of the arc: its middle when both ends are on one line
    const t = highest(ay, top, by);
    const mx = bezier(t, ax, ax, bx, bx);
    const my = bezier(t, ay, top, top, by);
    let left = mx - lw / 2;
    return rs.map((relation, k): RelationArc<T> => {
      const arc = { relation, path, mx: left + widths[k] / 2, my, lw: widths[k], x2: bx, y2: by, bg: k === 0 && rs.length > 1 ? { x: mx - lw / 2, w: lw } : undefined };
      left += widths[k] + LABEL_GAP;
      return arc;
    });
  });
  return { arcs, levels: Math.max(0, ...work.map((w) => w.lvl)) };
}

const bezier = (t: number, a: number, b: number, c: number, d: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;

/** Where a curve from `a` over `top` to `b` is highest. */
function highest(a: number, top: number, b: number): number {
  if (Math.abs(a - b) < 1) return 0.5;
  let best = 0.5;
  for (let t = 0.05; t < 1; t += 0.05) if (bezier(t, a, top, top, b) < bezier(best, a, top, top, b)) best = t;
  return best;
}

/** Token whose slot (box plus half the gap on each side) contains x; null outside the token row. */
export function tokenAt(layout: DepLayout, x: number): number | null {
  for (const t of layout.tokens) if (x >= t.x - t.w / 2 - GAP / 2 && x <= t.x + t.w / 2 + GAP / 2) return t.index;
  return null;
}

/**
 * New head for `dep` when its arc's head end is dropped at x.
 * Returns null when nothing changes: dropped outside the tokens, on the dependent itself, or on the current head.
 */
export function headFromDrop(layout: DepLayout, dep: number, currentHead: number, x: number): number | null {
  const t = tokenAt(layout, x);
  if (t == null || t === dep || t === currentHead) return null;
  return t;
}
