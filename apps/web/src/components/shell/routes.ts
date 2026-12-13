import type { SavedItem, StatMethod } from "../../api";

/*
 * The addresses of the web pages (contracts/p16.md 第七节), written here only. A search with its conditions is opened
 * with searchHref / useOpenSearch (features/search/links), a document of 资料 with knowledgeHref (features/knowledge/data).
 */

export type SettingsTab = "project" | "members" | "stoplists" | "wordlists" | "audit";
export const ADMIN_SECTIONS = ["users", "projects", "jobs", "usage", "audit", "feedback", "system", "corpora"] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number];
/** The section an address names; 用户 without one. */
export const adminSection = (name: string | null | undefined): AdminSection => ADMIN_SECTIONS.find((s) => s === name) ?? "users";
export type KnowledgeTab = "lit" | "terms" | "guides" | "notes";

const page = (projectId: string, name: string, params: Record<string, string | undefined> = {}) => {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return `/p/${projectId}/${name}${q ? `?${q}` : ""}`;
};

export const routes = {
  home: "/",
  login: "/login",
  onboarding: "/onboarding",
  onboardingStep: (projectId: string, step: 2 | 3) => `/onboarding?project=${projectId}&step=${step}`,
  account: "/account",
  privacy: "/account/privacy",
  admin: (section: AdminSection = "users") => `/admin/${section}`,
  adminCorpus: (corpusId: string) => `/admin/corpora/${corpusId}`,

  overview: (projectId: string) => page(projectId, "overview"),
  corpora: (projectId: string, tab?: "builtin") => page(projectId, "corpora", { tab }),
  corpus: (projectId: string, corpusId: string) => page(projectId, `corpora/${corpusId}`),
  search: (projectId: string) => page(projectId, "search"),
  savedQuery: (projectId: string, queryId: string) => page(projectId, "search", { saved: queryId }),
  stats: (projectId: string, tool?: StatMethod) => page(projectId, "stats", { tool }),
  stat: (projectId: string, statId: string) => page(projectId, "stats", { stat: statId }),
  results: (projectId: string, tab?: "saved") => page(projectId, "results", { tab }),
  annotate: (projectId: string) => page(projectId, "annotate"),
  layer: (projectId: string, layerId: string) => page(projectId, "annotate", { layer: layerId }),
  knowledge: (projectId: string, tab?: KnowledgeTab) => page(projectId, "knowledge", { tab }),
  excerpts: (projectId: string) => page(projectId, "excerpts"),
  assistant: (projectId: string, sessionId?: string | null) => page(projectId, sessionId ? `assistant/${sessionId}` : "assistant"),
  jobs: (projectId: string, jobId?: string) => page(projectId, "jobs", { job: jobId }),
  help: (projectId: string) => page(projectId, "help"),
  settings: (projectId: string, tab?: SettingsTab) => page(projectId, "settings", { tab }),
};

/** The page 账号 or 管理后台 was opened from, kept in the history entry while going through their sections. */
export const backTo = (loc: { state: unknown }): string | undefined => (loc.state as { back?: string } | null)?.back;

/** Where a saved search or statistic opens (GET /projects/{id}/saved). */
export const savedHref = (projectId: string, item: Pick<SavedItem, "kind" | "id">) =>
  item.kind === "query" ? routes.savedQuery(projectId, item.id) : routes.stat(projectId, item.id);
