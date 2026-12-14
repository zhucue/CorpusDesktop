import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router";
import {
  ApiError,
  MAX_PAGE_SIZE,
  api,
  type Corpus,
  type Job,
  type Page,
  type Project,
  type SavedQuery,
  type Scope,
  type SearchScope,
  type Subcorpus,
  type User,
} from "../api";

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: () => api.get<User>("/auth/me"),
    retry: false,
    staleTime: Infinity,
  });
}

export function useProjects() {
  return useQuery({
    queryKey: ["projects"],
    queryFn: () => api.get<Page<Project>>("/projects", { page_size: MAX_PAGE_SIZE }),
  });
}

export function useProjectId(): string {
  return useParams().projectId!;
}

export function useProject() {
  const id = useProjectId();
  // 管理后台 opens the corpus drawer outside a project
  return useQuery({ queryKey: ["project", id], queryFn: () => api.get<Project>(`/projects/${id}`), enabled: !!id });
}

export function canEdit(p?: Project): boolean {
  return p?.role === "owner" || p?.role === "editor";
}

/** Why an action is off for the roles canEdit leaves out. */
export const EDITORS_ONLY = "编辑者和负责人可用";

/** Who may add to 摘录 (services/api/excerpts.py): owner, editor, annotator. */
export function canPin(p?: Project): boolean {
  return p?.role === "owner" || p?.role === "editor" || p?.role === "annotator";
}

/** Why an action is off for a viewer, whom canPin and canWriteTerms leave out. */
export const MEMBERS_ONLY = "标注者、编辑者和负责人可用";

/** Term write access such as adding a term example (services/api/kb.py EDIT): the same roles as canPin. */
export const canWriteTerms = canPin;

const busy = (c: Corpus) =>
  c.status === "importing" ||
  c.status === "indexing" ||
  !!c.updating ||
  !!c.index_pending ||
  !!c.index_progress;

/** The corpora a project can search; without a project the built-in ones (`enabled`: 管理后台). */
export function useCorpora(projectId: string | undefined, enabled = !!projectId) {
  return useQuery({
    queryKey: ["corpora", projectId],
    queryFn: () => api.get<Page<Corpus>>("/corpora", { project_id: projectId, page_size: MAX_PAGE_SIZE }),
    enabled,
    refetchInterval: (q) => (q.state.data?.items?.some(busy) ? 3000 : false),
    meta: { background: true },
  });
}

export function useCorpus(id: string | undefined) {
  return useQuery({
    queryKey: ["corpus", id],
    queryFn: () => api.get<Corpus>(`/corpora/${id}`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && busy(q.state.data) ? 3000 : false),
  });
}

export function useSubcorpora(projectId: string | undefined) {
  return useQuery({
    queryKey: ["subcorpora", projectId],
    queryFn: () => api.get<Page<Subcorpus>>(`/projects/${projectId}/subcorpora`, { page_size: MAX_PAGE_SIZE }),
    enabled: !!projectId,
  });
}

export function useSavedQueries(projectId: string | undefined) {
  return useQuery({
    queryKey: ["queries", projectId],
    queryFn: () => api.get<Page<SavedQuery>>(`/projects/${projectId}/queries`, { page_size: MAX_PAGE_SIZE }),
    enabled: !!projectId,
  });
}

const activeJob = (j: Job) => j.state === "queued" || j.state === "running";
export const isActiveJob = activeJob;

/** Project job list shared by the task tray and the jobs page; polls every 2 s while something runs. */
export function useProjectJobs(projectId: string | undefined) {
  return useQuery({
    queryKey: ["jobs", projectId, "tray"],
    queryFn: () => api.get<Page<Job>>(`/projects/${projectId}/jobs`, { page: 1, page_size: 50 }),
    enabled: !!projectId,
    refetchInterval: (q) => (q.state.data?.items?.some(activeJob) ? 2000 : false),
    meta: { background: true },
  });
}

/** Built-in corpus jobs (platform admins). Import scripts start them outside the page, so poll slowly while idle. */
export function useBuiltinJobs(enabled: boolean) {
  return useQuery({
    queryKey: ["jobs", "builtin", "tray"],
    queryFn: () => api.get<Page<Job>>("/jobs", { builtin: 1, page: 1, page_size: 50 }),
    enabled,
    refetchInterval: (q) => (q.state.data?.items?.some(activeJob) ? 2000 : 30000),
    meta: { background: true },
  });
}

/** Jobs started in the background of a page (e.g. the search distribution): the tray lists them without a toast. */
export const quietJobs = new Set<string>();

/** Jobs submitted in this browser session: TaskTray notifies once even if a fast job is already finished on first poll. */
export const submittedJobs = new Set<string>();
export const notifiedJobs = new Set<string>();

export function recordSubmittedJob(jobId: string) {
  notifiedJobs.delete(jobId);
  submittedJobs.add(jobId);
}

/** Call after creating a job so the tray starts polling. */
export function useJobCreated() {
  const qc = useQueryClient();
  return (projectId: string | undefined, jobId?: string) => {
    if (jobId) recordSubmittedJob(jobId);
    qc.invalidateQueries({ queryKey: ["jobs", projectId] });
    qc.invalidateQueries({ queryKey: ["jobs", "builtin"] });
  };
}

export const jobQuery = (id: string | null | undefined, interval = 1000) =>
  queryOptions({
    queryKey: ["job", id],
    queryFn: () => api.get<Job>(`/jobs/${id}`),
    enabled: !!id,
    refetchOnMount: (q) => (!q.state.data || activeJob(q.state.data) ? "always" : false),
    refetchInterval: (q) =>
      q.state.error instanceof ApiError && q.state.error.status === 404
        ? false
        : !q.state.data || activeJob(q.state.data)
          ? interval
          : false,
    meta: { background: true },
  });

/** Poll one job until it finishes. */
export const useJob = (id: string | null | undefined, interval = 1000) => useQuery(jobQuery(id, interval));

/* ---------- scope helpers ---------- */

export const scopeKey = (s: Scope) => ("corpus_id" in s ? `corpus:${s.corpus_id}` : `subcorpus:${s.subcorpus_id}`);
export function scopeFromKey(key: string): Scope {
  const [kind, id] = key.split(":", 2);
  return kind === "corpus" ? { corpus_id: id } : { subcorpus_id: id };
}

function canonicalValue(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const obj = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, canonicalValue(obj[k])]));
}

/** Normalize a scope as the API does (services/api/stats.py _same_scope): an empty filter restricts nothing. */
export function normalizeScope(s: SearchScope | null | undefined): SearchScope | null {
  if (!s) return null;
  if ("subcorpus_id" in s && s.subcorpus_id) return { subcorpus_id: s.subcorpus_id };
  if ("corpus_id" in s && s.corpus_id) {
    const raw = "filter" in s && s.filter && typeof s.filter === "object" ? s.filter : null;
    if (raw && Object.keys(raw).length > 0) {
      return { corpus_id: s.corpus_id, filter: canonicalValue(raw) } as SearchScope;
    }
    return { corpus_id: s.corpus_id };
  }
  return null;
}

export function sameNormalizedScope(a: SearchScope | null | undefined, b: SearchScope | null | undefined): boolean {
  const na = normalizeScope(a);
  const nb = normalizeScope(b);
  if (!na || !nb) return false;
  return JSON.stringify(na) === JSON.stringify(nb);
}

export function sameScope(a: SearchScope | null | undefined, b: SearchScope | null | undefined): boolean {
  if (!a && !b) return true;
  return sameNormalizedScope(a, b);
}

export interface ScopeInfo {
  corpus: Corpus | null;
  subcorpus: Subcorpus | null;
  name: string;
}

export function describeScope(scope: SearchScope | null | undefined, corpora: Corpus[], subcorpora: Subcorpus[]): ScopeInfo {
  if (!scope) return { corpus: null, subcorpus: null, name: "" };
  if ("subcorpus_id" in scope) {
    const sub = subcorpora.find((s) => s.id === scope.subcorpus_id) ?? null;
    const corpus = sub ? (corpora.find((c) => c.id === sub.corpus_id) ?? null) : null;
    return { corpus, subcorpus: sub, name: sub ? `子库「${sub.name}」` : "子库" };
  }
  const corpus = corpora.find((c) => c.id === scope.corpus_id) ?? null;
  const filtered = "filter" in scope && !!scope.filter && Object.keys(scope.filter).length > 0;
  return { corpus, subcorpus: null, name: (corpus?.name ?? "语料库") + (filtered ? " · 临时筛选" : "") };
}

/** Lists follow the P1 `{items, total}` convention; accept a bare array too. */
export function listOf<T>(x: T[] | { items: T[] } | undefined | null): T[] {
  if (!x) return [];
  return Array.isArray(x) ? x : (x.items ?? []);
}

/** `{items, total}` or a bare array as a page. */
export function pageOf<T>(x: T[] | Page<T> | undefined | null): Page<T> {
  if (!x) return { items: [], total: 0 };
  if (Array.isArray(x)) return { items: x, total: x.length };
  return { items: x.items ?? [], total: x.total ?? x.items?.length ?? 0 };
}
