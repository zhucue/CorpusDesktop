import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type SearchDefinition, type SearchOrder, type SearchRequest, type StatResult, type StatRow } from "../../api";
import { orderBody } from "../search/chain";
import { type SearchPage, useCountPoll } from "../search/countPoll";
import { isExpired } from "../search/SearchTools";
import { num, rowName } from "./columns";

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
  const label = rowName(stat, row);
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

/** The first examples of a search, as the search page lists them in that order. Not kept among the recent searches.
 * Another `run` searches again, and what a run found stays as long as the tab is open. */
export function useExamples(search: SearchDefinition | null, order: SearchOrder, run = 0) {
  const first: SearchRequest | null = search && { ...search, context: { unit: "word", size: 10 }, ...orderBody(order), page: 1, page_size: SHOWN };
  const qc = useQueryClient();
  const queryKey = ["examples", first, run];
  const key = JSON.stringify(queryKey);
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  const post = (body: SearchRequest | null) => api.post<SearchPage>("/search", body);
  const page = useQuery({
    queryKey,
    queryFn: () => post(first),
    enabled: !!first,
    staleTime: Infinity,
    gcTime: run ? Infinity : undefined,
    retry: false,
  });
  const fail = (error: unknown) => setFailed({ key, error });
  const { counts, error } = useCountPoll({
    req: first,
    result: page.data,
    placeholder: false,
    post,
    // the page keeps its final counts, and once counted it is read again in its order
    settled: (_, counts) => qc.setQueryData<SearchPage>(queryKey, (p) => p && { ...p, counts }),
    refetch: (next) => void post(next).then((p) => qc.setQueryData(queryKey, p), fail),
    expired: fail,
    isExpired,
  });
  return {
    page: page.data,
    counts,
    loading: page.isPending,
    error: (failed?.key === key ? failed.error : null) ?? page.error ?? error,
    retry: () => {
      setFailed(null);
      void page.refetch();
    },
  };
}
