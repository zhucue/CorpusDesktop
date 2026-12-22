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
  source: { kind: "stat" | "search"; name: string; created_at?: string; stat_id?: string; search_key?: string };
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

/** What the drawer reproduces: a statistic (S1), or the search on the page (S2). */
export type RecipeTarget = { kind: "stat"; statId: string };

export function useRecipe(target: RecipeTarget) {
  return useQuery({
    queryKey: ["recipe", target.statId],
    queryFn: () => api.get<Recipe>(`/stats/${target.statId}/recipe`),
    retry: false,
    gcTime: 0,
  });
}

export const packageUrl = (target: RecipeTarget) => `/api/stats/${target.statId}/recipe/package`;
