import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type Job, type Page, type SearchOrder } from "../../api";
import { searchParams } from "../search/links";

/** 核对 AntConc (contracts/p13-2.md §5.1, §8.6). */
export type CheckState = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export type CauseCode = "likelihood_formula" | "likelihood_formula_partial" | "page_only" | "stoplist" | "thresholds" | "segmentation" | "sort" | "unknown";

export interface CheckSummary {
  antconc_rows: number;
  platform_rows: number;
  same: number;
  case_only: number;
  diff: number;
  antconc_only: number;
  platform_only: number;
  undecided: number;
  range: {
    stoplist: { name: string; hidden: number } | null;
    truncated: { kept: number; not_compared: number; boundary: number } | null;
    unmapped_files: number;
  };
  causes: { code: CauseCode; rows: number; conclusive: boolean; other?: string | null }[];
}

export type CheckTarget =
  | { kind: "stat"; stat_id: string; name: string }
  | { kind: "search"; name: string; search_key: string; search: Record<string, unknown> };

export interface CheckRecord {
  id: string;
  created_at: string;
  file_name: string;
  tool: string;
  target: CheckTarget;
  state: CheckState;
  error: { code?: string; message: string } | null;
  job: Job | null;
  summary: CheckSummary | null;
}

export type CheckListItem = Pick<CheckRecord, "id" | "created_at" | "file_name" | "tool" | "state" | "summary"> & { sort?: string | null; sort_mode?: string | null };

export type RowStatus = "same" | "diff" | "antconc_only" | "platform_only" | "undecided" | "kpf" | "context" | "order";
export type Cell = string | number | null;

export interface CheckRow {
  status: RowStatus;
  cause: CauseCode | null;
  key: string | null;
  antconc: Record<string, Cell> | null;
  platform: Record<string, Cell> | null;
  diff: Record<string, number> | null;
  line: number | null;
}

export type RowFilter = "all" | "diff" | "antconc_only" | "platform_only" | "same";

export const isRunning = (s: CheckState | undefined) => s === "queued" || s === "running";

export function useCheck(id: string | null) {
  return useQuery({
    queryKey: ["antconc-check", id],
    queryFn: () => api.get<CheckRecord>(`/antconc-checks/${id}`),
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (isRunning(q.state.data?.state) ? 1000 : false),
  });
}

export function useCheckRows(id: string | null, filter: RowFilter, cause: CauseCode | null, page: number, enabled: boolean) {
  return useQuery({
    queryKey: ["antconc-check-rows", id, filter, cause, page],
    queryFn: () => api.get<Page<CheckRow>>(`/antconc-checks/${id}/rows`, { filter, ...(cause ? { cause } : {}), page, page_size: 100 }),
    enabled: !!id && enabled,
    placeholderData: keepPreviousData,
  });
}

/** The uploader's own records on this result or search, newest first. */
export function useCheckList(projectId: string, by: { stat_id: string } | { search_key: string } | null) {
  return useQuery({
    queryKey: ["antconc-checks", projectId, by],
    queryFn: () => api.get<CheckListItem[]>(`/projects/${projectId}/antconc-checks`, by!),
    enabled: !!by,
  });
}

/** Where a search check came from: the request of POST /search/recipe, handed over by the search page. */
export type CheckLinkState = { recipe?: Record<string, unknown> };

/** The check page's address: of a statistic, of a search (its search page parameters), or of one record. */
export const checkHref = {
  stat: (projectId: string, statId: string) => `/p/${projectId}/check?stat=${statId}`,
  search: (projectId: string, definition: Record<string, unknown>, order: SearchOrder) => `/p/${projectId}/check?${searchParams(definition, order)}`,
  record: (projectId: string, checkId: string) => `/p/${projectId}/check?check=${checkId}`,
};

/** The search page's request back as a definition and its order (for 打开结果 and the address). */
export function splitSearch(body: Record<string, unknown>) {
  const { sort, sort_mode, seed, sample, project_id: _p, index_version: _v, doc_sig: _d, created_at: _c, ...definition } = body;
  return { definition, order: { sort, sort_mode, seed, sample } as SearchOrder };
}


/** A search check's stored request as POST /search/recipe takes it again: bound to the version it was checked on. */
export function recipeOfCheck(search: Record<string, unknown>, projectId: string): Record<string, unknown> {
  const { created_at: _c, ...rest } = search;
  return { ...rest, project_id: projectId };
}
