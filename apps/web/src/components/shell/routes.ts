import type { SavedItem, Scope, StatMethod } from "../../api";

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

type Params = Record<string, string | undefined>;

const query = (params: Params) => {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return q && `?${q}`;
};
const page = (projectId: string, name: string, params: Params = {}) => `/p/${projectId}/${name}${query(params)}`;

/** Where a document opens: at sentence `s`, or from `s` to `e`, both from 0. */
export interface Place {
  s?: number;
  e?: number;
}
/** The sentences of a hit. */
export const hitPlace = (h: { sentence_index: number; sentence_end_index?: number | null }): Place => ({ s: h.sentence_index, e: h.sentence_end_index ?? undefined });
const place = ({ s, e }: Place): Params => ({ s: s?.toString(), e: e === s ? undefined : e?.toString() });

export const routes = {
  home: "/",
  login: "/login",
  onboarding: "/onboarding",
  onboardingStep: (projectId: string, step: 2 | 3) => `/onboarding?project=${projectId}&step=${step}`,
  account: "/account",
  privacy: "/account/privacy",
  helper: "/account/helper",
  admin: (section: AdminSection = "users") => `/admin/${section}`,
  adminCorpus: (corpusId: string, table: Params = {}) => `/admin/corpora/${corpusId}${query(table)}`,
  adminDocument: (corpusId: string, documentId: string, at: Place = {}, table: Params = {}) => `/admin/corpora/${corpusId}/documents/${documentId}${query({ ...place(at), ...table })}`,

  overview: (projectId: string) => page(projectId, "overview"),
  corpora: (projectId: string, tab?: "builtin") => page(projectId, "corpora", { tab }),
  /** `table`: the search, filter, sort and page of the document table (tableParams). */
  corpus: (projectId: string, corpusId: string, table: Params = {}) => page(projectId, `corpora/${corpusId}`, table),
  /** The reading page (contracts/p20.md §2.1). Opened from the document table, `table` carries its view: 上一篇 and
   * 下一篇 follow it, and the corpus name leads back to it. */
  document: (projectId: string, corpusId: string, documentId: string, at: Place = {}, table: Params = {}) =>
    page(projectId, `corpora/${corpusId}/documents/${documentId}`, { ...place(at), ...table }),
  /** The same where the corpus is not known: the page finds it. `at`: a hit by its code points, where its sentence is
   * not known either. */
  findDocument: (projectId: string, documentId: string, { at, ...rest }: Place & { at?: [start: number, end: number] } = {}) =>
    page(projectId, `corpora/documents/${documentId}`, { ...place(rest), at: at?.join("-") }),
  /** 一词概览; with a word and a range it computes them. */
  word: (projectId: string, word?: string, scope?: Scope) => {
    const { corpus_id: corpus, subcorpus_id: sub } = { ...scope } as { corpus_id?: string; subcorpus_id?: string };
    return page(projectId, "word", { q: word, corpus, sub });
  },
  search: (projectId: string) => page(projectId, "search"),
  savedQuery: (projectId: string, queryId: string) => page(projectId, "search", { saved: queryId }),
  stats: (projectId: string, tool?: StatMethod) => page(projectId, "stats", { tool }),
  stat: (projectId: string, statId: string) => page(projectId, "stats", { stat: statId }),
  results: (projectId: string, tab?: "saved") => page(projectId, "results", { tab }),
  annotate: (projectId: string) => page(projectId, "annotate"),
  layer: (projectId: string, layerId: string, documentId?: string, at: Place = {}) => page(projectId, "annotate", { layer: layerId, doc: documentId, ...place(at) }),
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
