import { useQueries } from "@tanstack/react-query";
import { api, errorCode, type Doc, type Filter, type Layer, type SearchDefinition, type SearchOrder, type SearchRef, type SearchResult, type SearchSample, type SearchScope } from "../../api";
import { filterParts, filterText, windowText } from "../../lib/conditions";
import { describeScope, useCorpora, useSubcorpora } from "../../lib/data";
import { useLayers } from "../annotate/data";
import { orderBody, sampleText } from "./chain";
import { positionText } from "./fields";

const LAYER_NAMES = { pos: "词性", dep: "依存", span: "片段" } as const;

/** The search of a page of results, as the other tools take it. */
export const searchRef = (r: Pick<SearchResult, "definition" | "search_id" | "index_version">): SearchRef => ({
  definition: r.definition,
  search_id: r.search_id,
  index_version: r.index_version,
});

/** The search with the order and the sample its rows are in, as the assistant goes back to it. */
export const orderedRef = (r: Parameters<typeof searchRef>[0], order: SearchOrder): SearchRef & SearchOrder => ({
  ...searchRef(r),
  ...orderBody(order),
});

/** One condition of a search as it reads beside the query. */
export interface Condition {
  key: "match" | "case" | "cross" | "variants" | "aligned" | "layers" | "collocate" | "document" | "position" | "sample" | `filter:${string}`;
  text: string;
}

/** Documents by their id: the title, null when the document is gone, undefined while it loads. */
export type DocumentTitles = Record<string, string | null | undefined>;

/**
 * The conditions of a search as they stand after its query (contracts/p15-a.md §2.1, contracts/p15-b.md §2.1); what is
 * not set is left out. `layers`: those of the project, undefined while they load. `crossDefault`: 不跨句、不跨标点 of the
 * query when it is left open: given, only a choice that differs from it is named. `sample`: the rows drawn from its hits,
 * where those are what is written about.
 */
export function conditionsOf(
  d: SearchDefinition,
  { layers, documents, crossDefault, sample }: { layers?: Pick<Layer, "id" | "name">[]; documents?: DocumentTitles; crossDefault?: boolean | null; sample?: SearchSample | null },
): Condition[] {
  const named = (["pos", "dep", "span"] as const).flatMap((k) => {
    const id = d.layers?.[k];
    if (!id) return [];
    const name = layers?.find((l) => l.id === id)?.name;
    return [`${LAYER_NAMES[k]}${name ? `「${name}」` : layers ? "（标注层已删除）" : ""}`];
  });
  const cross = d.no_cross != null && (crossDefault === undefined ? d.no_cross : crossDefault != null && d.no_cross !== crossDefault);
  const title = d.scope.document_id ? documents?.[d.scope.document_id] : undefined;
  const list: [Condition["key"], string | false | undefined][] = [
    ["match", d.match === "substring" && "按字符匹配"],
    ["case", d.case_sensitive && "区分大小写"],
    ["cross", cross && (d.no_cross ? "不跨句、不跨标点" : "可跨句、可跨标点")],
    ["variants", d.script_variants && "简繁通查"],
    ["aligned", d.aligned && `译文${d.aligned.op === "+" ? "含" : "不含"} ${d.aligned.query}`],
    ["layers", named.length > 0 && `标注层：${named.join("、")}`],
    ["collocate", d.collocate && windowText(d.collocate)],
    ...filterParts("filter" in d.scope ? d.scope.filter : undefined).map(([field, text]): [Condition["key"], string] => [`filter:${field}`, text]),
    ["document", d.scope.document_id && `文档 ${title === null ? "（文档已删除）" : (title ?? "…")}`],
    ["position", d.scope.position && positionText(d.scope.position)],
    ["sample", !!sample && sampleText(sample)],
  ];
  return list.flatMap(([key, text]) => (text ? [{ key, text }] : []));
}

/** A range by its name and what narrows it, as the server writes the source of a table (services/api/search.py scope_text). */
export function scopeText(scope: SearchScope | undefined, name: string, documents: DocumentTitles = {}): string {
  const filter = filterText(scope && "filter" in scope ? scope.filter : undefined);
  const title = scope?.document_id ? documents[scope.document_id] : undefined;
  return [
    name,
    filter && `（临时筛选：${filter}）`,
    scope?.document_id && `（文档 ${title === null ? "（文档已删除）" : (title ?? "…")}）`,
    scope?.position && `（${positionText(scope.position)}）`,
  ]
    .filter(Boolean)
    .join("");
}

/** The conditions as parts of a caption: those on metadata, which belong together, as one. */
export function captionParts(conditions: Condition[]): string[] {
  const onFilter = conditions.filter((c) => c.key.startsWith("filter:"));
  return conditions.flatMap((c) => (c === onFilter[0] ? [onFilter.map((x) => x.text).join(" · ")] : onFilter.includes(c) ? [] : [c.text]));
}

/** The conditions in one line. */
export const conditionText = (d: SearchDefinition, layers?: Pick<Layer, "id" | "name">[], documents?: DocumentTitles, sample?: SearchSample | null) =>
  conditionsOf(d, { layers, documents, sample })
    .map((c) => c.text)
    .join(" · ");

/** The search without one of its conditions. */
export function withoutCondition<T extends Partial<SearchDefinition>>(d: T, key: Condition["key"]): T {
  const next: Partial<SearchDefinition> = { ...d };
  if (key === "match") delete next.match;
  else if (key === "case") delete next.case_sensitive;
  else if (key === "cross") delete next.no_cross;
  else if (key === "variants") delete next.script_variants;
  else if (key === "aligned" || key === "layers" || key === "collocate") delete next[key];
  else if (next.scope) {
    const scope: SearchScope & { filter?: Filter } = { ...next.scope };
    if (key === "document") delete scope.document_id;
    else if (key === "position") delete scope.position;
    else {
      const { [key.slice("filter:".length)]: _gone, ...rest } = scope.filter ?? {};
      if (Object.keys(rest).length) scope.filter = rest;
      else delete scope.filter;
    }
    next.scope = scope;
  }
  return next as T;
}

/** The corpus or subcorpus of a range, without what narrows it. */
export const baseOf = (s: SearchScope) => ("subcorpus_id" in s ? { subcorpus_id: s.subcorpus_id } : { corpus_id: s.corpus_id });

/** The titles of the single documents searches are narrowed to. */
export function useDocumentTitles(projectId: string, scopes: (SearchScope | null | undefined)[]): DocumentTitles {
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subs = useSubcorpora(projectId).data?.items ?? [];
  const wanted = new Map<string, string>();
  for (const s of scopes) {
    const corpus = s?.document_id && ("corpus_id" in s ? s.corpus_id : describeScope(s, corpora, subs).corpus?.id);
    if (corpus) wanted.set(s.document_id!, corpus);
  }
  const ids = [...wanted.keys()];
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ["document", wanted.get(id), id],
      queryFn: () => api.get<Doc>(`/corpora/${wanted.get(id)}/documents/${id}`),
      staleTime: 5 * 60 * 1000,
      retry: false,
      meta: { background: true },
    })),
    combine: (results) => Object.fromEntries(ids.map((id, i) => [id, results[i].data?.title ?? (errorCode(results[i].error) === "NOT_FOUND" ? null : undefined)])),
  });
}

/** Names the conditions of searches, with the names of their layers and documents. */
export function useConditions(projectId: string, searches: (SearchDefinition | null | undefined)[]): (d: SearchDefinition, sample?: SearchSample | null) => string[] {
  const layers = useLayers(searches.some((d) => d?.layers) ? projectId : undefined).data;
  const documents = useDocumentTitles(projectId, searches.map((d) => d?.scope));
  return (d, sample) => conditionsOf(d, { layers, documents, sample }).map((c) => c.text);
}

/** The conditions of searches, each search's in one line. */
export function useConditionText(projectId: string, searches: (SearchDefinition | null | undefined)[]): (d: SearchDefinition, sample?: SearchSample | null) => string {
  const conditions = useConditions(projectId, searches);
  return (d, sample) => conditions(d, sample).join(" · ");
}

/** The query of a search and its conditions, in one line. */
export function useSearchText(projectId: string, d: SearchDefinition | null | undefined, sample?: SearchSample | null): string {
  const text = useConditionText(projectId, [d]);
  return d ? [d.query, text(d, sample)].filter(Boolean).join(" · ") : "";
}
