import { useNavigate } from "react-router";
import type { AlignedCondition, CollocateCondition, Filter, FilterValue, SavedQuery, SearchDefinition, SearchOrder, SearchScope, SearchSort } from "../../api";
import { byNeighbour, orderOf } from "./chain";

export type { SearchOrder };

/** The annotation layer per kind: null is the index, a kind left out the corpus's default layer. */
export type LayerChoice = { pos?: string | null; dep?: string | null; span?: string | null };

/** A search to open. One with a range is whole: a layer it does not name is the index. Without one, the query alone is
 * searched in the range chosen. */
export type SearchLink = Partial<SearchDefinition>;

const LAYER_KINDS = ["pos", "dep", "span"] as const;
const SORTS: SearchSort[] = ["right3", "left3", "position", "random"];

/** The kinds of annotation layer a query (with its translation condition) reads: {pos=…}, {dep=…} and [标签]. */
export function kindsRead(query: string, aligned?: AlignedCondition | null): ("pos" | "dep" | "span")[] {
  if (aligned?.query) return [...new Set([...kindsRead(query), ...kindsRead(aligned.query)])];
  const inBraces = (["pos", "dep"] as const).filter((k) => new RegExp(`\\{[^{}]*\\b${k}\\s*=`).test(query));
  return /\[[^\]]+\]/.test(query) ? [...inBraces, "span"] : inBraces;
}

/** The layers of a whole search for the search page: a kind the query reads and the search does not name is the index,
 * or the page would put in the corpus's default layer. Labels are only on a layer, which is always named. */
export function countedLayers(d: Pick<SearchDefinition, "query" | "aligned" | "layers">): LayerChoice {
  const index = kindsRead(d.query, d.aligned).filter((k) => k !== "span");
  return { ...Object.fromEntries(index.map((k) => [k, null])), ...d.layers };
}

/* ---------- addresses (contracts/p15-b.md 第七节) ---------- */

/** Longer addresses are cut off on the way: they carry the range, and a number that differs from search to search. */
const MAX_LENGTH = 6000;
const numberOf = (s: string) => {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return String(h);
};

/** Every condition and the order as parameters; what is as by default is left out. */
function parameters(d: SearchLink, order: SearchOrder = {}): URLSearchParams {
  const p = new URLSearchParams();
  const set = (name: string, value: string | number | null | undefined | false) => {
    if (value != null && value !== false && value !== "") p.set(name, String(value));
  };
  set("q", d.query);
  set("match", d.match === "substring" && "substring");
  if (d.no_cross != null) p.set("nc", d.no_cross ? "1" : "0");
  set("variants", d.script_variants && 1);
  set("cs", d.case_sensitive && 1);
  const sc = d.scope;
  if (sc) {
    if ("subcorpus_id" in sc) set("sub", sc.subcorpus_id);
    else set("corpus", sc.corpus_id);
    set("doc", sc.document_id);
    set("part", sc.position && `${sc.position.bin + 1}/${sc.position.bins}`);
    for (const [field, value] of Object.entries(("filter" in sc && sc.filter) || {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (typeof value === "object" && !Array.isArray(value)) p.append(`n.${field}`, `${value.gte ?? ""}..${value.lte ?? ""}`);
      else for (const v of [value].flat()) p.append(`${typeof v === "number" ? "n" : "f"}.${field}`, String(v));
    }
  }
  set(d.aligned?.op === "-" ? "notr" : "tr", d.aligned?.query);
  const c = d.collocate;
  if (c) {
    set("near", c.word);
    set("win", `${c.window_left},${c.window_right}`);
    set("near_unit", c.unit === "lemma" && "lemma");
    set("near_pos", c.pos);
  }
  for (const k of LAYER_KINDS) set(`${k}_layer`, d.layers?.[k]);
  set("sort", order.sort !== "right3" && order.sort);
  set("sort_mode", byNeighbour(order.sort) && order.sort_mode === "alpha" && "alpha");
  set("seed", order.sort === "random" && order.seed != null && order.seed);
  set("sample", order.sample && [order.sample.size, order.sample.seed].filter((n) => n != null).join(","));
  return p;
}

/** The address of a search: opened, it lists the same hits in the same order. */
export function searchParams(d: SearchLink, order?: SearchOrder): URLSearchParams {
  const p = parameters(d, order);
  const whole = p.toString();
  if (whole.length <= MAX_LENGTH) return p;
  const range = parameters({ scope: d.scope });
  range.set("long", numberOf(whole));
  return range;
}

/** The search page with a search: the one place links to it are made. */
export const searchHref = (projectId: string, d: SearchLink, order?: SearchOrder) => `/p/${projectId}/search?${searchParams(d, order)}`.replace(/\?$/, "");

/** What a link of the page itself hands over besides the address, which cannot hold every search. */
export const searchTo = (projectId: string, d: SearchLink, order?: SearchOrder) => ({ to: searchHref(projectId, d, order), state: { search: { definition: d, order: orderOf(order) } } });

/** Opens a search on the search page, also one that does not fit into an address. */
export function useOpenSearch(projectId: string): (d: SearchLink, order?: SearchOrder) => void {
  const navigate = useNavigate();
  return (d, order) => {
    const { to, state } = searchTo(projectId, d, order);
    navigate(to, { state });
  };
}

/** The address of a saved query. One saved before searches were kept whole, or too long for an address, is read back by
 * its number. */
export function savedQueryParams(s: SavedQuery): URLSearchParams {
  const p = searchParams(s.definition, s);
  return s.outdated || p.has("long") ? new URLSearchParams({ saved: s.id }) : p;
}

/** The same hits, whatever the order: the same conditions on the same range. */
export const sameSearch = (a: SearchLink, b: SearchLink) => parameters(a).toString() === parameters(b).toString();

/** The same rows of the same hits: their order and the sample. */
export const sameOrder = (a: SearchOrder, b: SearchOrder) => parameters({}, a).toString() === parameters({}, b).toString();

/** What an address asks for. */
export interface ReadSearch {
  definition: SearchLink;
  order: SearchOrder;
  /** A saved query, by its number. */
  saved?: string;
  /** The search did not fit. */
  long: boolean;
  /** A parameter is missing, wrong or not known: what can be read is there, and nothing is searched with it. */
  broken: boolean;
}

const number = (s: string) => (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s) ? Number(s) : null);

/** Reads an address back: the inverse of searchParams. */
export function readSearch(p: URLSearchParams): ReadSearch {
  let broken = false;
  const left = new Set(p.keys());
  /** A parameter given at most once, and readable. */
  const read = <T>(name: string, value: (s: string) => T | null | undefined): T | undefined => {
    left.delete(name);
    const all = p.getAll(name);
    const v = all.length ? value(all[0]) : undefined;
    if (all.length > 1 || (all.length === 1 && v == null)) broken = true;
    return v ?? undefined;
  };
  const text = (s: string) => s.trim() || null;
  const flag = (s: string) => (s === "1" ? true : null);
  const oneOf =
    <T extends string>(...values: T[]) =>
    (s: string) =>
      values.find((v) => v === s);

  const query = read("q", text);
  const match = read("match", oneOf("substring"));
  const no_cross = read("nc", (s) => (s === "1" ? true : s === "0" ? false : null));
  const script_variants = read("variants", flag);
  const case_sensitive = read("cs", flag);

  const corpus = read("corpus", text);
  const sub = read("sub", text);
  const document_id = read("doc", text);
  const position = read("part", (s) => {
    const [, k, bins] = /^(\d+)\/(\d+)$/.exec(s)?.map(Number) ?? [];
    return k >= 1 && k <= bins ? { bin: k - 1, bins } : null;
  });
  const filter: Filter = {};
  for (const name of [...left].filter((n) => /^[fn]\../.test(n))) {
    left.delete(name);
    const field = name.slice(2);
    const all = p.getAll(name);
    const range = name[0] === "n" ? /^(.*)\.\.(.*)$/.exec(all[0]) : null;
    let value: FilterValue;
    if (range && all.length === 1) {
      const [gte, lte] = [range[1], range[2]].map((s) => (s ? number(s) : undefined));
      if (gte === null || lte === null || (gte === undefined && lte === undefined)) broken = true;
      value = { ...(gte != null ? { gte } : {}), ...(lte != null ? { lte } : {}) };
    } else {
      const list: (string | number | null)[] = name[0] === "n" ? all.map(number) : all;
      if (list.includes(null)) broken = true;
      const values = list.filter((v) => v != null);
      value = values.length === 1 ? values[0] : values;
    }
    if (field in filter) broken = true;
    else if (typeof value !== "object" || Object.keys(value).length) filter[field] = value;
  }
  const filtered = Object.keys(filter).length > 0;
  let scope: SearchScope | undefined;
  if (corpus || sub) {
    scope = {
      ...(sub ? { subcorpus_id: sub } : { corpus_id: corpus!, ...(filtered ? { filter } : {}) }),
      ...(document_id ? { document_id } : {}),
      ...(position ? { position } : {}),
    };
    if (sub && (corpus || filtered)) broken = true;
  } else if (filtered || document_id || position) broken = true;

  const tr = read("tr", text);
  const notr = read("notr", text);
  if (tr && notr) broken = true;
  const aligned: AlignedCondition | undefined = tr ? { op: "+", query: tr } : notr ? { op: "-", query: notr } : undefined;

  const word = read("near", text);
  const win = read("win", (s) => {
    const [, l, r] = /^(\d+),(\d+)$/.exec(s)?.map(Number) ?? [];
    return l <= 10 && r <= 10 && l + r > 0 ? [l, r] : null;
  });
  const unit = read("near_unit", oneOf("lemma"));
  const pos = read("near_pos", text);
  if (!word !== !win || (!word && (unit || pos))) broken = true;
  const collocate: CollocateCondition | undefined = word && win ? { word, window_left: win[0], window_right: win[1], unit: unit ?? "word", ...(pos ? { pos } : {}) } : undefined;

  const layers = Object.fromEntries(LAYER_KINDS.map((k) => [k, read(`${k}_layer`, text)]).filter(([, id]) => id)) as NonNullable<SearchDefinition["layers"]>;

  const sort = read("sort", oneOf(...SORTS));
  const sort_mode = read("sort_mode", oneOf("alpha", "freq"));
  const seed = read("seed", (s) => (/^\d+$/.test(s) ? Number(s) : null));
  const sample = read("sample", (s) => {
    const [, size, drawn] = /^(\d{1,3})(?:,(\d{1,10}))?$/.exec(s) ?? [];
    return Number(size) >= 1 && Number(size) <= 500 ? { size: Number(size), ...(drawn ? { seed: Number(drawn) } : {}) } : null;
  });

  const saved = read("saved", text);
  const long = read("long", text) != null;
  if (left.size > 0) broken = true;

  const definition: SearchLink = {
    ...(scope ? { scope } : {}),
    ...(query
      ? {
          query,
          match: match ?? "word",
          script_variants: !!script_variants,
          case_sensitive: !!case_sensitive,
          ...(no_cross !== undefined ? { no_cross } : {}),
          ...(aligned ? { aligned } : {}),
          ...(Object.keys(layers).length ? { layers } : {}),
          ...(collocate ? { collocate } : {}),
        }
      : {}),
  };
  const order: SearchOrder = { sort: sort ?? "right3", sort_mode: sort_mode ?? "freq", ...(seed !== undefined ? { seed } : {}), ...(sample ? { sample } : {}) };
  // conditions belong to a query, and to the range they were searched on
  const conditions = [...p.keys()].some((n) => !/^(q|corpus|sub|doc|part|long|saved|[fn]\..*)$/.test(n));
  if (conditions && !(query && scope)) broken = true;
  if ((saved && [...p.keys()].length > 1) || (long && query)) broken = true;
  return { definition, order, ...(saved ? { saved } : {}), long, broken };
}
