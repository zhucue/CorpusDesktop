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
  y0: number; // baseline of its row
  row: number;
}

export interface LaidArc extends GraphArc {
  lvl: number;
  xd: number; // dependent end (arrow)
  xh: number; // head end (drag handle)
  mx: number; // label centre
  my: number; // label baseline area (apex)
  lw: number; // label box width
  y0: number; // baseline of its row
  path: string;
}

/** A vertical tick down to the dependent: the root, or (rows wrapped) a head in another row, named in the label. */
export interface LaidRoot {
  dep: number;
  head: number; // 0 for the root
  label: string;
  suggested?: boolean;
  x: number;
  top: number;
  y0: number;
  lx: number; // label box left (flipped to the left of the tick at the row's right edge)
  lw: number;
  path: string;
}

/** One line of tokens with its arc band above: band from `top`, tokens from `y0` to `bottom`. */
export interface DepRow {
  top: number;
  y0: number;
  bottom: number;
}

export interface DepLayout {
  width: number;
  height: number;
  y0: number; // first row's token baseline: arcs end just above it
  top: number;
  tokens: LaidToken[];
  arcs: LaidArc[];
  roots: LaidRoot[];
  rows: DepRow[];
}

export const GAP = 14;
const PAD = 8;
const UNIT = 24;
const ROW_GAP = 16;
const TICK_STEP = 18;
const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;

/** Approximate rendered width at 15 px (CJK full width, Latin ~0.58 em). */
export function textWidth(s: string, px = 15): number {
  let w = 0;
  for (const ch of s) w += CJK.test(ch) ? px : px * 0.58;
  return w;
}

/** Rows the greedy wrap makes at this width. */
function wrapRows(widths: number[], maxWidth: number): number {
  let rows = 1;
  let x = PAD;
  for (const w of widths) {
    if (x > PAD && x + w + PAD > maxWidth) {
      rows++;
      x = PAD;
    }
    x += w + GAP;
  }
  return rows;
}

/** Relation label box at 11 px mono (CJK head forms in wrapped ticks are full width). */
const labelWidth = (s: string) => [...s].reduce((w, ch) => w + (CJK.test(ch) ? 11 : 6.8), 0) + 8;

/**
 * Tokens left to right with their arcs stacked above. With `maxWidth` the tokens wrap into rows that fit it (the
 * editor uses the height instead of scrolling sideways); an arc whose head sits in another row becomes a tick at the
 * dependent labelled "relation → head".
 */
export function layoutDeps(tokens: GraphToken[], arcs: GraphArc[], opts: { posRow?: boolean; maxWidth?: number } = {}): DepLayout {
  const tokH = opts.posRow === false ? 30 : 46;
  const widths = tokens.map((t) => Math.max(44, textWidth(t.form) + 20, t.pos ? t.pos.length * 7.2 + 14 : 0));
  // no lone token at the end: the narrowest wrap width (down to 80 %) that keeps the same number of rows
  let wrap = opts.maxWidth;
  if (wrap) {
    const n = wrapRows(widths, wrap);
    let lo = Math.max(Math.max(...widths) + 2 * PAD, wrap * 0.8);
    let hi = wrap;
    while (n > 1 && hi - lo > 4) {
      const mid = (lo + hi) / 2;
      if (wrapRows(widths, mid) > n) lo = mid;
      else hi = mid;
    }
    wrap = hi;
  }
  const boxes: { t: GraphToken; w: number; x: number; row: number }[] = [];
  const rowRight: number[] = [];
  let row = 0;
  let x = PAD;
  tokens.forEach((t, i) => {
    const w = widths[i];
    if (wrap && x > PAD && x + w + PAD > wrap) {
      rowRight[row++] = x - GAP + PAD;
      x = PAD;
    }
    boxes.push({ t, w, x: x + w / 2, row });
    x += w + GAP;
  });
  rowRight[row] = Math.max(x - GAP + PAD, 60);
  const width = Math.max(...rowRight);
  const at = new Map(boxes.map((b) => [b.t.index, b]));

  type Work = GraphArc & { lo: number; hi: number; xd: number; xh: number; mx: number; lw: number; lvl: number; row: number };
  const work: Work[] = [];
  const ticks: { a: GraphArc; row: number; x: number; label: string }[] = [];
  for (const a of arcs) {
    const d = at.get(a.dep);
    if (!d) continue;
    if (a.head === 0) {
      ticks.push({ a, row: d.row, x: d.x, label: a.label || "root" });
      continue;
    }
    const h = at.get(a.head);
    if (!h || a.head === a.dep) continue;
    if (h.row !== d.row) {
      ticks.push({ a, row: d.row, x: d.x, label: `${a.label} → ${h.t.form}` });
      continue;
    }
    const left = a.dep < a.head;
    const xd = d.x + (left ? 5 : -5);
    const xh = h.x + (left ? -5 : 5);
    work.push({ ...a, lo: Math.min(a.dep, a.head), hi: Math.max(a.dep, a.head), xd, xh, mx: (xd + xh) / 2, lw: a.label.length * 6.8 + 8, lvl: 1, row: d.row });
  }

  const rows: DepRow[] = [];
  const laid: LaidToken[] = [];
  const laidArcs: LaidArc[] = new Array(work.length); // in input order: callers look arcs up by dependent
  const roots: LaidRoot[] = [];
  let yTop = 0;
  for (let ri = 0; ri <= row; ri++) {
    const mine = work.filter((a) => a.row === ri);
    const slot = new Map(mine.map((a) => [a, work.indexOf(a)]));
    stackArcs(mine);
    const maxLvl = Math.max(1, ...mine.map((a) => a.lvl));
    // tick labels whose boxes would overlap go one level lower
    const myTicks = ticks
      .filter((k) => k.row === ri)
      .sort((p, q) => p.x - q.x)
      .map((k) => {
        const lw = labelWidth(k.label);
        const lx = k.x + 4 + lw > rowRight[ri] - 2 && k.x - 4 - lw >= 0 ? k.x - 4 - lw : k.x + 4;
        return { ...k, lw, lx, lvl: 0 };
      });
    myTicks.forEach((k, i) => {
      while (myTicks.slice(0, i).some((p) => p.lvl === k.lvl && p.lx < k.lx + k.lw + 4 && k.lx < p.lx + p.lw + 4)) k.lvl++;
    });
    const tickLvls = myTicks.length ? Math.max(...myTicks.map((k) => k.lvl)) + 1 : 0;
    const top = yTop + 8;
    const y0 = yTop + (tickLvls ? 52 + (tickLvls - 1) * TICK_STEP : 30) + maxLvl * UNIT;
    rows.push({ top: yTop, y0, bottom: y0 + tokH });
    for (const b of boxes) if (b.row === ri) laid.push({ ...b.t, x: b.x, w: b.w, y0, row: ri });
    for (const a of mine) {
      const h = 14 + a.lvl * UNIT;
      const cy = y0 - h * 1.33;
      const path = `M${r(a.xd)} ${y0 - 2} C${r(a.xd)} ${r(cy)} ${r(a.xh)} ${r(cy)} ${r(a.xh)} ${y0 - 2}`;
      laidArcs[slot.get(a)!] = { dep: a.dep, head: a.head, label: a.label, suggested: a.suggested, lvl: a.lvl, xd: a.xd, xh: a.xh, mx: a.mx, my: y0 - h - 2, lw: a.lw, y0, path };
    }
    for (const k of myTicks) {
      const kt = top + k.lvl * TICK_STEP;
      roots.push({ dep: k.a.dep, head: k.a.head, label: k.label, suggested: k.a.suggested, x: k.x, top: kt, y0, lx: k.lx, lw: k.lw, path: `M${r(k.x)} ${kt} L${r(k.x)} ${y0 - 2}` });
    }
    yTop = y0 + tokH + ROW_GAP;
  }
  return { width, height: rows[rows.length - 1].bottom, y0: rows[0].y0, top: 8, tokens: laid, arcs: laidArcs, roots, rows };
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

/** Row nearest to y (inside its band or tokens counts as 0 away). */
function rowAt(layout: DepLayout, y: number): number {
  let best = 0;
  let dist = Infinity;
  layout.rows.forEach((row, i) => {
    const d = y < row.top ? row.top - y : y > row.bottom ? y - row.bottom : 0;
    if (d < dist) [best, dist] = [i, d];
  });
  return best;
}

/** Token whose slot (box plus half the gap on each side) contains x, in the row at y when given; null outside the tokens. */
export function tokenAt(layout: DepLayout, x: number, y?: number): number | null {
  const row = y == null ? null : rowAt(layout, y);
  for (const t of layout.tokens) if ((row == null || t.row === row) && x >= t.x - t.w / 2 - GAP / 2 && x <= t.x + t.w / 2 + GAP / 2) return t.index;
  return null;
}

/**
 * New head for `dep` when its arc's head end is dropped at x.
 * Returns null when nothing changes: dropped outside the tokens, on the dependent itself, or on the current head.
 */
export function headFromDrop(layout: DepLayout, dep: number, currentHead: number, x: number, y?: number): number | null {
  const t = tokenAt(layout, x, y);
  if (t == null || t === dep || t === currentHead) return null;
  return t;
}
