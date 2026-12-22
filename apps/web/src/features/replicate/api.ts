import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";

/** The steps to reproduce a result in AntConc (contracts/p13-2.md §4.1). The server writes every sentence. */
export type RecipeValue = { area: string; control: string; label: string; value: string };
export type RecipeStep = { id: "corpus" | "build" | "settings" | "run" | "export"; title: string; lines: string[]; values: RecipeValue[] };
export type RecipeDownload = { scope: Record<string, unknown>; index_version: string; doc_sig: string; name: string };
export type RecipeCorpus = {
  role: "target" | "reference";
  name: string;
  files: number;
  tokens: number;
  get: "download" | "online";
  text?: "segmented" | "conllu" | "plain";
  download?: RecipeDownload;
  online_name?: string;
};
export type RecipeExpect = {
  panel: { role: "target" | "reference"; files: number; tokens: number }[];
  status: { label: string; value: string }[];
  columns: string[];
  rows: string[][];
};
export type Recipe = {
  version: number;
  source: { kind: "stat" | "search"; name: string; created_at?: string; stat_id?: string; search_key?: string; index_version?: string; doc_sig?: string; sort?: string; sort_mode?: string };
  method: string;
  tool: string | null;
  antconc_versions: string[];
  supported: boolean;
  reason: string | null;
  checkable: boolean;
  check_reason: string | null;
  corpora: RecipeCorpus[];
  stoplist: { name: string; words: string[] } | null;
  steps: RecipeStep[];
  expect: RecipeExpect | null;
  text: string | null;
};

/**
 * What the drawer reproduces: a statistic (S1), or the search on the page (S2). A search is sent as the export takes
 * it, without its format and search_id (contracts/p13-2.md §4.2); `key` tells two searches apart.
 */
export type RecipeTarget = { kind: "stat"; statId: string } | { kind: "search"; body: Record<string, unknown>; key: string };

export function useRecipe(target: RecipeTarget, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["recipe", target.kind === "stat" ? target.statId : target.key],
    queryFn: () => (target.kind === "stat" ? api.get<Recipe>(`/stats/${target.statId}/recipe`) : api.post<Recipe>("/search/recipe", target.body)),
    retry: false,
    gcTime: 0,
  });
}

/**
 * The package of steps: a GET for a statistic, a POST with the search for a search. The search carries the version
 * and documents of the steps on screen, so the package is of the same hits or refused (SEARCH_EXPIRED).
 */
export function packageRequest(target: RecipeTarget, source?: Recipe["source"]): { url: string; init?: RequestInit } {
  if (target.kind === "stat") return { url: `/api/stats/${target.statId}/recipe/package` };
  const body = { ...target.body, ...(source?.index_version ? { index_version: source.index_version, doc_sig: source.doc_sig } : {}) };
  return { url: "/api/search/recipe/package", init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } };
}
