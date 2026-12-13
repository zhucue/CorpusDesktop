import type { AlignedCondition, CollocateCondition, SavedQuery, SearchDefinition, SearchRequest, SearchScope } from "../../api";

/** The annotation layer per kind: null is the index, a kind left out the corpus's default layer. */
export type LayerChoice = { pos?: string | null; dep?: string | null; span?: string | null };

/** A search as its link carries it: its definition and order; what is left out is the default. */
export type SearchLink = Partial<Pick<SearchRequest, "match" | "no_cross" | "script_variants" | "case_sensitive" | "sort" | "sort_mode" | "seed">> & {
  query: string;
  scope?: SearchScope | null;
  aligned?: AlignedCondition | null;
  collocate?: CollocateCondition | null;
  layers?: LayerChoice;
};

/** The kinds of annotation layer a query (with its translation condition) reads: {pos=…}, {dep=…} and [标签]. */
export function kindsRead(query: string, aligned?: AlignedCondition | null): ("pos" | "dep" | "span")[] {
  if (aligned?.query) return [...new Set([...kindsRead(query), ...kindsRead(aligned.query)])];
  const inBraces = (["pos", "dep"] as const).filter((k) => new RegExp(`\\{[^{}]*\\b${k}\\s*=`).test(query));
  return /\[[^\]]+\]/.test(query) ? [...inBraces, "span"] : inBraces;
}

/** The layers of a search already counted (a statistics row, a card of the assistant). A kind the query reads and the
 * count does not name was read from the index: null says so, or the search page puts in the corpus's default layer.
 * Labels are only on a layer, which is always named. */
export function countedLayers(query: string, layers?: LayerChoice | null, aligned?: AlignedCondition | null): LayerChoice {
  const index = kindsRead(query, aligned).filter((k) => k !== "span");
  return { ...Object.fromEntries(index.map((k) => [k, null])), ...layers };
}

/** A search already run (a card of the assistant, pinned evidence), to open it again as it was. */
export const countedSearch = (d: SearchDefinition): SearchLink => ({ ...d, layers: countedLayers(d.query, d.layers, d.aligned) });

/** The search a statistics row (or a card's row) gives, as it is given: opened, it finds the hits the row counts. */
export interface RowSearch {
  search_query?: string | null;
  search_scope?: SearchScope | Record<string, unknown>;
  search_case_sensitive?: boolean;
  search_no_cross?: boolean;
  search_layers?: LayerChoice | null;
  search_collocate?: CollocateCondition | Record<string, unknown> | null;
  search_aligned?: AlignedCondition | null;
}

/** null: no search lists the hits of the row. */
export function rowSearch(r: RowSearch): SearchLink | null {
  if (!r.search_query) return null;
  return {
    query: r.search_query,
    scope: r.search_scope as SearchScope | undefined,
    case_sensitive: r.search_case_sensitive,
    no_cross: r.search_no_cross,
    aligned: r.search_aligned,
    collocate: r.search_collocate as CollocateCondition | null | undefined,
    layers: countedLayers(r.search_query, r.search_layers, r.search_aligned),
  };
}

/** The search page with a search: the one place links to it are made. */
export const searchHref = (projectId: string, s: SearchLink) => `/p/${projectId}/search?${searchLink(s).toString()}`;

/** The query string that opens a search: reload and sharing list the same hits in the same order. */
export function searchLink(s: SearchLink): URLSearchParams {
  const p = new URLSearchParams({ q: s.query });
  if (s.scope) p.set("scope", JSON.stringify(s.scope));
  if (s.match === "substring") p.set("match", "substring");
  if (s.no_cross != null) p.set("nc", s.no_cross ? "1" : "0");
  if (s.case_sensitive) p.set("cs", "1");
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
  const { query, scope, match, no_cross, script_variants, case_sensitive, sort, sort_mode, seed, collocate } = s;
  if (!s.outdated) return searchLink({ query, scope, match, no_cross, script_variants, case_sensitive, sort, sort_mode: sort_mode ?? undefined, seed: seed ?? undefined, collocate: collocate ?? undefined });
  const p = searchLink({ query, scope });
  p.set("outdated", "1");
  return p;
}
