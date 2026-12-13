import type { SavedQuery, SearchRequest, SearchScope } from "../../api";

/** The annotation layer per kind: null is the index, a kind left out the corpus's default layer. */
export type LayerChoice = { pos?: string | null; dep?: string | null; span?: string | null };

/** A search as its link carries it; what is left out is the default. */
export type SearchLink = Partial<Pick<SearchRequest, "match" | "no_cross" | "script_variants" | "sort" | "sort_mode" | "seed" | "aligned" | "collocate">> & {
  query: string;
  scope?: SearchScope | null;
  layers?: LayerChoice;
};

/** The kinds of annotation layer a query reads: {pos=…}, {dep=…} and [标签]. */
export function kindsRead(query: string): ("pos" | "dep" | "span")[] {
  const inBraces = (["pos", "dep"] as const).filter((k) => new RegExp(`\\{[^{}]*\\b${k}\\s*=`).test(query));
  return /\[[^\]]+\]/.test(query) ? [...inBraces, "span"] : inBraces;
}

/** The layers of a search already counted (a statistics row, a card of the assistant). A kind the query reads and the
 * count does not name was read from the index: null says so, or the search page puts in the corpus's default layer.
 * Labels are only on a layer, which is always named. */
export function countedLayers(query: string, layers?: LayerChoice | null): LayerChoice {
  const index = kindsRead(query).filter((k) => k !== "span");
  return { ...Object.fromEntries(index.map((k) => [k, null])), ...layers };
}

/** The query string that opens a search: reload and sharing list the same hits in the same order. */
export function searchLink(s: SearchLink): URLSearchParams {
  const p = new URLSearchParams({ q: s.query });
  if (s.scope) p.set("scope", JSON.stringify(s.scope));
  if (s.match === "substring") p.set("match", "substring");
  if (s.no_cross != null) p.set("nc", s.no_cross ? "1" : "0");
  if (s.script_variants) p.set("variants", "1");
  if (s.sort && s.sort !== "right3") p.set("sort", s.sort);
  if (s.sort_mode && s.sort_mode !== "freq") p.set("sort_mode", s.sort_mode);
  if (s.sort === "random" && s.seed != null) p.set("seed", String(s.seed));
  if (s.aligned?.query) p.set("aligned", JSON.stringify(s.aligned));
  if (s.collocate?.word) p.set("collocate", JSON.stringify(s.collocate));
  if (s.layers && Object.keys(s.layers).length) p.set("layers", JSON.stringify(s.layers));
  return p;
}

/** A saved query; one saved before words were counted this way only fills in its query and range. */
export function savedQueryLink(s: SavedQuery): URLSearchParams {
  const { query, scope, match, no_cross, script_variants, sort, sort_mode, seed, collocate } = s;
  if (!s.outdated) return searchLink({ query, scope, match, no_cross, script_variants, sort, sort_mode: sort_mode ?? undefined, seed: seed ?? undefined, collocate: collocate ?? undefined });
  const p = searchLink({ query, scope });
  p.set("outdated", "1");
  return p;
}
