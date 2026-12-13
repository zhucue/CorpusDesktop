import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type SearchDefinition, type SearchRequest, type StatResult, type StatRow } from "../../api";
import { type SearchPage, useCountPoll } from "../search/countPoll";
import { isExpired } from "../search/SearchTools";
import { num, rowLabel } from "./columns";

/** One search of a row: most rows have one, a row of 对比 or 近义词对比 one for each item or word. */
export interface RowSearch {
  label: string;
  /** null: the row cannot be written as a query */
  search: SearchDefinition | null;
}

/** A row of a result and the searches its examples come from. */
export interface RowExamples {
  key: string;
  label: string;
  searches: RowSearch[];
}

export function rowExamples(stat: StatResult, row: StatRow): RowExamples {
  const sketch = stat.method === "word_sketch" || stat.method === "sketch_diff";
  const label = sketch ? String(row.values.collocate ?? row.key) : rowLabel(stat, row);
  const p = stat.params as { lemma_a?: string; lemma_b?: string };
  const searches =
    stat.method === "sketch_diff"
      ? // a word the collocate does not occur with has nothing to show
        [
          { label: p.lemma_a ?? "", search: row.search ?? null, count: num(row.values.freq_a) },
          { label: p.lemma_b ?? "", search: row.search_b ?? null, count: num(row.values.freq_b) },
        ].filter((x) => x.count)
      : (row.searches ?? [{ label, search: row.search ?? null }]);
  return { key: row.key, label, searches };
}

/** The examples shown beside a result: as many as fit without turning pages. */
const SHOWN = 10;

/** The first examples of a search, in the order the search page lists them. Not kept among the recent searches. */
export function useExamples(search: SearchDefinition | null) {
  const first: SearchRequest | null = search && { ...search, context: { unit: "word", size: 10 }, sort: "right3", sort_mode: "freq", page: 1, page_size: SHOWN };
  const key = JSON.stringify(first);
  // once counted, the page is read again in its order
  const [counted, setCounted] = useState<{ key: string; req: SearchRequest } | null>(null);
  const [expired, setExpired] = useState<{ key: string; error: unknown } | null>(null);
  const req = counted?.key === key ? counted.req : first;
  const page = useQuery({
    queryKey: ["examples", req],
    queryFn: () => api.post<SearchPage>("/search", req),
    enabled: !!req,
    placeholderData: (prev) => (counted?.key === key ? prev : undefined),
    staleTime: Infinity,
    retry: false,
  });
  const { counts, error } = useCountPoll({
    req,
    result: page.data,
    placeholder: page.isPlaceholderData,
    post: (body) => api.post<SearchPage>("/search", body),
    refetch: (next) => setCounted({ key, req: next }),
    expired: (e) => setExpired({ key, error: e }),
    isExpired,
  });
  return {
    page: page.data,
    counts,
    loading: page.isPending,
    error: (expired?.key === key ? expired.error : null) ?? page.error ?? error,
    retry: () => {
      setExpired(null);
      setCounted(null);
      void page.refetch();
    },
  };
}
