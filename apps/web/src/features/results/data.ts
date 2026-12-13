import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { api, type Page, type SavedItem } from "../../api";

export interface SavedFilter {
  page?: number;
  page_size?: number;
  kind?: SavedItem["kind"];
  /** Saved by this member. */
  user?: string;
}

/** The first saved items, as the sidebar and 概览 list them: one request for both. */
export const SAVED_SHOWN = 8;

/** Saved searches and statistics in one list: the user's own first, then the others', newest first in each. */
export function useSaved(projectId: string | undefined, filter: SavedFilter = { page_size: SAVED_SHOWN }) {
  return useQuery({
    queryKey: ["saved", projectId, filter],
    queryFn: () => api.get<Page<SavedItem>>(`/projects/${projectId}/saved`, { ...filter }),
    enabled: !!projectId,
    placeholderData: (prev, q) => (q?.queryKey[1] === projectId ? keepPreviousData(prev) : undefined),
    meta: { background: true },
  });
}

/** After an item was saved, renamed, deleted or counted again: every list of them, and the results they come from. */
export function refreshSaved(qc: QueryClient, projectId: string) {
  for (const key of ["saved", "queries", "stats-list"]) void qc.invalidateQueries({ queryKey: [key, projectId] });
  void qc.invalidateQueries({ queryKey: ["stat"] });
}
