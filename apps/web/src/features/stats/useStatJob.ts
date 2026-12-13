import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, Fragment, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  ApiError,
  api,
  errorCode,
  type Job,
  type StatMethod,
  type StatResult,
  type StatRow,
  type User,
} from "../../api";
import { isActiveJob, notifiedJobs, quietJobs, useJob, useJobCreated } from "../../lib/data";
import { type MethodDraft, queryErrorOf } from "./formParts";

/**
 * Start a statistics job for `body` (once per distinct url, body and runKey), poll it, then load the StatResult.
 * Used by background page widgets such as the search page distribution bar. `keep`: the same job as long as the tab is open.
 */
export function useStatJob(
  method: StatMethod,
  body: object | null,
  projectId: string,
  runKey = 0,
  opts: { quiet?: boolean | "mounted"; url?: string; keep?: boolean } = {},
) {
  const qc = useQueryClient();
  const jobCreated = useJobCreated();
  const postUrl = opts.url ?? `/stats/${method}`;
  const create = useQuery({
    queryKey: ["stat-run", postUrl, body, runKey],
    queryFn: () => api.post<Job>(postUrl, body),
    enabled: !!body,
    staleTime: Infinity,
    gcTime: opts.keep ? Infinity : 30 * 60 * 1000,
    retry: false,
    meta: { background: true },
  });
  const id = create.data?.id;
  useEffect(() => {
    if (!id) return;
    if (opts.quiet) quietJobs.add(id);
    jobCreated(projectId, opts.quiet === true ? undefined : id);
    if (opts.quiet !== "mounted") return;
    return () => {
      quietJobs.delete(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const job = useJob(id);
  const current = job.data ?? create.data;
  const statId = current?.state === "succeeded" ? (current.result?.stat_id ?? null) : null;
  useEffect(() => {
    if (statId) void qc.invalidateQueries({ queryKey: ["stats-list", projectId] });
  }, [statId, projectId, qc]);
  const stat = useStatResult(statId);
  useEffect(() => {
    if (!id || !isStatsPageMounted(projectId)) return;
    if ((statId && stat.data) || current?.state === "failed" || current?.state === "cancelled") {
      notifiedJobs.add(id);
    }
  }, [id, projectId, statId, stat.data, current?.state]);
  const running = !!body && (create.isFetching || (!!current && (current.state === "queued" || current.state === "running")) || stat.isFetching);
  const jobError = current?.state === "failed" && current.error ? new ApiError(0, current.error.code, current.error.message) : null;
  const error = create.error ?? job.error ?? stat.error ?? jobError;
  return { job: current, stat: stat.data, running, error, failed: current?.state === "failed" || current?.state === "cancelled" };
}

export interface PendingStatTask {
  token: number;
  submitting: boolean;
  jobId: string | null;
  error: unknown;
  errorAt?: number;
}

export interface MethodViewState {
  /** Complete form parameter snapshot for this method; preserved across leaving and returning to Stats. */
  draft: MethodDraft;
  /** Currently displayed StatResult ID for this method; null = empty state. */
  shownStatId: string | null;
  /** Whether the folded parameter card is expanded when `shownStatId` is displayed. */
  unfolded: boolean;
  /** The name of the saved result the shown one was calculated from with other parameters. */
  savedFrom: string | null;
  /** Currently awaited task (or its terminal submission/job error) for this method; null when not waiting. */
  pending: PendingStatTask | null;
}

export interface ProjectStatsState {
  tab: StatMethod;
  demoLanded: boolean;
  /** The project range the page was last on; undefined before the first visit. */
  range?: string;
}

interface WatchedStatJobItem {
  jobId: string;
  projectId: string;
  method: StatMethod;
}

interface StatsClientStore {
  userId: string | null;
  views: Map<string, MethodViewState>;
  pages: Map<string, ProjectStatsState>;
  /** Active stats jobs submitted in this session that have not yet reached a terminal state. */
  watchingJobs: Map<string, { projectId: string; method: StatMethod }>;
  /** StatResult IDs deleted in this session, so an off-tab completed job never displays an already-deleted result. */
  deletedStatIds: Set<string>;
  watchedSnapshots: Map<string, WatchedStatJobItem[]>;
  listeners: Set<() => void>;
}

const clientStores = new WeakMap<QueryClient, StatsClientStore>();

export function emitStatsStore(qc: QueryClient) {
  const s = clientStores.get(qc);
  if (!s) return;
  for (const fn of Array.from(s.listeners)) fn();
}

function resetStatsStoreData(qc: QueryClient, s: StatsClientStore, nextUserId: string | null = null) {
  const hadAny =
    s.views.size > 0 ||
    s.pages.size > 0 ||
    s.watchingJobs.size > 0 ||
    s.deletedStatIds.size > 0 ||
    s.userId !== nextUserId;
  for (const mv of s.views.values()) {
    if (mv.pending?.jobId) quietJobs.delete(mv.pending.jobId);
  }
  for (const jid of s.watchingJobs.keys()) quietJobs.delete(jid);
  s.userId = nextUserId;
  s.views.clear();
  s.pages.clear();
  s.watchingJobs.clear();
  s.deletedStatIds.clear();
  s.watchedSnapshots.clear();
  if (hadAny) emitStatsStore(qc);
}

function syncStoreUser(qc: QueryClient, s: StatsClientStore) {
  const curMe = qc.getQueryData<User>(["me"]);
  if (curMe?.id) {
    if (s.userId !== null && s.userId !== curMe.id) {
      resetStatsStoreData(qc, s, curMe.id);
    } else if (s.userId === null) {
      s.userId = curMe.id;
    }
  }
}

function getStatsStore(qc: QueryClient): StatsClientStore {
  let s = clientStores.get(qc);
  if (!s) {
    const initMe = qc.getQueryData<User>(["me"]);
    s = {
      userId: initMe?.id ?? null,
      views: new Map(),
      pages: new Map(),
      watchingJobs: new Map(),
      deletedStatIds: new Set(),
      watchedSnapshots: new Map(),
      listeners: new Set(),
    };
    clientStores.set(qc, s);
    const storeRef = s;

    // Rule 4: Logout and login call `qc.clear()`; clear all per-method states synchronously and isolate per user.
    const origClear = qc.clear.bind(qc);
    qc.clear = () => {
      origClear();
      resetStatsStoreData(qc, storeRef, null);
    };

    qc.getQueryCache().subscribe((ev) => {
      const q = ev.query;
      if (!q || q.queryKey.length !== 1 || q.queryKey[0] !== "me") return;
      if (ev.type === "removed") {
        resetStatsStoreData(qc, storeRef, null);
        return;
      }
      if (ev.type === "updated") {
        const meData = q.state.data as User | undefined;
        const meErr = q.state.error;
        if (meData?.id) {
          if (storeRef.userId !== null && storeRef.userId !== meData.id) {
            resetStatsStoreData(qc, storeRef, meData.id);
          } else if (storeRef.userId === null) {
            storeRef.userId = meData.id;
          }
        } else if (
          (meErr instanceof ApiError && meErr.status === 401) ||
          (storeRef.userId !== null && meData === undefined && (ev as { action?: { type?: string } }).action?.type === "reset")
        ) {
          resetStatsStoreData(qc, storeRef, null);
        }
      }
    });
  } else {
    syncStoreUser(qc, s);
  }
  return s;
}

export function clearStatsStore(qc: QueryClient) {
  const s = clientStores.get(qc);
  if (s) resetStatsStoreData(qc, s, null);
}

function subscribeStatsStore(qc: QueryClient, listener: () => void) {
  const s = getStatsStore(qc);
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
  };
}

const viewMapKey = (projectId: string, method: StatMethod) => `${projectId}\0${method}`;

export function ensureMethodView(
  qc: QueryClient,
  projectId: string,
  method: StatMethod,
  createDraft: (m: StatMethod) => MethodDraft,
): MethodViewState {
  const s = getStatsStore(qc);
  const key = viewMapKey(projectId, method);
  let cur = s.views.get(key);
  if (!cur) {
    cur = { shownStatId: null, unfolded: false, draft: createDraft(method), pending: null, savedFrom: null };
    s.views.set(key, cur);
  }
  return cur;
}

export function updateMethodView(
  qc: QueryClient,
  projectId: string,
  method: StatMethod,
  createDraft: (m: StatMethod) => MethodDraft,
  updater: (prev: MethodViewState) => MethodViewState,
): MethodViewState {
  const s = getStatsStore(qc);
  const key = viewMapKey(projectId, method);
  const prev = ensureMethodView(qc, projectId, method, createDraft);
  const next = updater(prev);
  if (prev.pending?.jobId && prev.pending.jobId !== next.pending?.jobId) {
    quietJobs.delete(prev.pending.jobId);
  }
  s.views.set(key, next);
  emitStatsStore(qc);
  return next;
}

function addWatchedJob(qc: QueryClient, jobId: string, projectId: string, method: StatMethod) {
  const s = getStatsStore(qc);
  const prev = s.watchingJobs.get(jobId);
  if (prev && prev.projectId === projectId && prev.method === method) return;
  s.watchingJobs.set(jobId, { projectId, method });
  emitStatsStore(qc);
}

function removeWatchedJob(qc: QueryClient, jobId: string) {
  const s = getStatsStore(qc);
  if (s.watchingJobs.delete(jobId)) {
    emitStatsStore(qc);
  }
}

function getWatchedForProject(qc: QueryClient, projectId: string): WatchedStatJobItem[] {
  const s = getStatsStore(qc);
  const map = new Map<string, StatMethod>();
  const prefix = `${projectId}\0`;
  for (const [k, mv] of s.views.entries()) {
    if (k.startsWith(prefix) && mv.pending?.jobId) {
      map.set(mv.pending.jobId, k.slice(prefix.length) as StatMethod);
    }
  }
  for (const [jobId, entry] of s.watchingJobs.entries()) {
    if (entry.projectId === projectId && !map.has(jobId)) {
      map.set(jobId, entry.method);
    }
  }
  const next = Array.from(map.entries()).map(([jobId, method]) => ({ jobId, projectId, method }));
  const prev = s.watchedSnapshots.get(projectId);
  if (
    prev &&
    prev.length === next.length &&
    prev.every((p, i) => p.jobId === next[i].jobId && p.method === next[i].method)
  ) {
    return prev;
  }
  s.watchedSnapshots.set(projectId, next);
  return next;
}

export function refreshProjectWatchedJobs(qc: QueryClient, projectId: string) {
  for (const item of getWatchedForProject(qc, projectId)) {
    void qc.invalidateQueries({ queryKey: ["job", item.jobId] });
  }
}

/**
 * Rule 3 (delete):
 * - Record `deletedId` in `deletedStatIds` so a background-finished job whose client poll has not caught up yet will
 *   never set `shownStatId` to the deleted result.
 * - If any method currently displays `deletedId`, clear both `shownStatId` and `pending` (returning to empty state).
 */
export function clearDeletedMethodViews(qc: QueryClient, projectId: string, deletedId: string) {
  const s = getStatsStore(qc);
  s.deletedStatIds.add(deletedId);
  const prefix = `${projectId}\0`;
  let changed = false;
  for (const [k, mv] of s.views.entries()) {
    if (!k.startsWith(prefix)) continue;
    const cachedJob = mv.pending?.jobId ? qc.getQueryData<Job>(["job", mv.pending.jobId]) : undefined;
    const pendingProducedDeleted = cachedJob?.result?.stat_id === deletedId;
    if (mv.shownStatId === deletedId || pendingProducedDeleted) {
      if (mv.pending?.jobId) quietJobs.delete(mv.pending.jobId);
      s.views.set(k, { ...mv, shownStatId: null, unfolded: false, pending: null });
      changed = true;
    }
  }
  if (changed) emitStatsStore(qc);
  refreshProjectWatchedJobs(qc, projectId);
}

/** Another range was chosen: the reason a calculation on the last one was refused goes away, on every method tab (对比
 * has ranges of its own). */
export function clearRangeErrors(qc: QueryClient, projectId: string) {
  const s = getStatsStore(qc);
  const prefix = `${projectId}\0`;
  let changed = false;
  for (const [k, mv] of s.views.entries()) {
    if (!k.startsWith(prefix) || k === viewMapKey(projectId, "compare") || !mv.pending?.error) continue;
    s.views.set(k, { ...mv, pending: null });
    changed = true;
  }
  if (changed) emitStatsStore(qc);
}

export function hasAnyShownMethodView(qc: QueryClient, projectId: string): boolean {
  const s = getStatsStore(qc);
  const prefix = `${projectId}\0`;
  for (const [k, mv] of s.views.entries()) {
    if (k.startsWith(prefix) && mv.shownStatId) return true;
  }
  return false;
}

export function useMethodView(
  projectId: string,
  method: StatMethod,
  createDraft: (m: StatMethod) => MethodDraft,
): MethodViewState {
  const qc = useQueryClient();
  const subscribe = useCallback((fn: () => void) => subscribeStatsStore(qc, fn), [qc]);
  return useSyncExternalStore(
    subscribe,
    () => ensureMethodView(qc, projectId, method, createDraft),
    () => ensureMethodView(qc, projectId, method, createDraft),
  );
}

const DEFAULT_PAGE_STATE: ProjectStatsState = { tab: "frequency", demoLanded: false };

export function ensureProjectStatsState(qc: QueryClient, projectId: string): ProjectStatsState {
  const s = getStatsStore(qc);
  let cur = s.pages.get(projectId);
  if (!cur) {
    cur = { ...DEFAULT_PAGE_STATE };
    s.pages.set(projectId, cur);
  }
  return cur;
}

export function useProjectStatsState(projectId: string) {
  const qc = useQueryClient();
  const subscribe = useCallback((fn: () => void) => subscribeStatsStore(qc, fn), [qc]);
  const state = useSyncExternalStore(
    subscribe,
    () => ensureProjectStatsState(qc, projectId),
    () => ensureProjectStatsState(qc, projectId),
  );
  const update = useCallback(
    (updater: (prev: ProjectStatsState) => ProjectStatsState) => {
      const s = getStatsStore(qc);
      const prev = ensureProjectStatsState(qc, projectId);
      const next = updater(prev);
      if (next !== prev) {
        s.pages.set(projectId, next);
        emitStatsStore(qc);
      }
    },
    [qc, projectId],
  );
  return [state, update] as const;
}

let nextSubmitToken = 0;

const mountedStatsCounts = new Map<string, number>();

export function isStatsPageMounted(projectId: string): boolean {
  return (mountedStatsCounts.get(projectId) ?? 0) > 0;
}

/**
 * Track whether the Stats page for `projectId` is currently mounted:
 * - While mounted, awaited `pending.jobId` tasks of `projectId` stay in `quietJobs` (including across method tabs).
 * - Once the user leaves the Stats page (or clears `pending` via explicit open / delete), `quietJobs` is removed so
 *   TaskTray notifies normally when the job finishes or fails.
 */
export function useStatsPageQuiet(projectId: string) {
  const qc = useQueryClient();
  useEffect(() => {
    mountedStatsCounts.set(projectId, (mountedStatsCounts.get(projectId) ?? 0) + 1);
    const s = getStatsStore(qc);
    const prefix = `${projectId}\0`;
    for (const [k, mv] of s.views.entries()) {
      if (k.startsWith(prefix) && mv.pending?.jobId) quietJobs.add(mv.pending.jobId);
    }
    return () => {
      const next = (mountedStatsCounts.get(projectId) ?? 1) - 1;
      if (next <= 0) {
        mountedStatsCounts.delete(projectId);
        const curStore = getStatsStore(qc);
        for (const [k, mv] of curStore.views.entries()) {
          if (k.startsWith(prefix) && mv.pending?.jobId) quietJobs.delete(mv.pending.jobId);
        }
        for (const [jid, entry] of curStore.watchingJobs.entries()) {
          if (entry.projectId === projectId) quietJobs.delete(jid);
        }
      } else {
        mountedStatsCounts.set(projectId, next);
      }
    };
  }, [projectId, qc]);
}

/** The corpus has no index to count on yet: its own state (index_progress, error) says why. */
const isNotReady = (err: unknown) => errorCode(err) === "CORPUS_NOT_READY";

function SingleStatJobWatcher({
  jobId,
  projectId,
  method,
  createDraft,
}: {
  jobId: string;
  projectId: string;
  method: StatMethod;
  createDraft: (m: StatMethod) => MethodDraft;
}) {
  const qc = useQueryClient();
  const createDraftRef = useRef(createDraft);
  createDraftRef.current = createDraft;
  const job = useJob(jobId);

  useEffect(() => {
    const s = getStatsStore(qc);
    const curView = ensureMethodView(qc, projectId, method, createDraftRef.current);
    const isStillPending = curView.pending?.jobId === jobId;

    if (isStillPending && isStatsPageMounted(projectId)) {
      quietJobs.add(jobId);
    }

    const data = job.data;
    if (data && !isActiveJob(data)) {
      if (data.state === "succeeded") {
        const statId = typeof data.result?.stat_id === "string" ? data.result.stat_id : null;
        void qc.invalidateQueries({ queryKey: ["stats-list", projectId] });
        if (isStillPending) {
          if (isStatsPageMounted(projectId)) notifiedJobs.add(jobId);
          quietJobs.delete(jobId);
          const wasDeleted = !!statId && s.deletedStatIds.has(statId);
          updateMethodView(qc, projectId, method, createDraftRef.current, (prev) =>
            prev.pending?.jobId !== jobId
              ? prev
              : {
                  ...prev,
                  shownStatId: statId && !wasDeleted ? statId : wasDeleted ? null : prev.shownStatId,
                  unfolded: false,
                  pending: null,
                },
          );
        } else {
          quietJobs.delete(jobId);
          void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
        }
      } else {
        if (data.error?.code === "CORPUS_NOT_READY") {
          void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
        }
        if (isStillPending) {
          if (isStatsPageMounted(projectId)) notifiedJobs.add(jobId);
          quietJobs.delete(jobId);
          const jobErr =
            data.state === "failed" && data.error
              ? new ApiError(0, data.error.code, data.error.message)
              : null;
          updateMethodView(qc, projectId, method, createDraftRef.current, (prev) =>
            prev.pending?.jobId !== jobId
              ? prev
              : {
                  ...prev,
                  pending: jobErr
                    ? {
                        ...prev.pending,
                        submitting: false,
                        jobId: null,
                        error: jobErr,
                        errorAt: job.dataUpdatedAt || Date.now(),
                      }
                    : null,
                },
          );
        } else {
          quietJobs.delete(jobId);
          void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
        }
      }
      removeWatchedJob(qc, jobId);
      return;
    }

    if (job.error && !job.isFetching && job.error instanceof ApiError && job.error.status === 404) {
      if (isStillPending) {
        quietJobs.delete(jobId);
        updateMethodView(qc, projectId, method, createDraftRef.current, (prev) =>
          prev.pending?.jobId !== jobId
            ? prev
            : {
                ...prev,
                pending: {
                  ...prev.pending,
                  submitting: false,
                  jobId: null,
                  error: job.error,
                  errorAt: Date.now(),
                },
              },
        );
      }
      removeWatchedJob(qc, jobId);
    }
  }, [job.data, job.dataUpdatedAt, job.error, job.isFetching, jobId, method, projectId, qc]);

  return null;
}

/**
 * Page-level background watcher mounted once inside `<Stats />`:
 * Polls all awaited `pending.jobId` tasks of `projectId` (across method tab switches and across returning after GC)
 * as well as any session-submitted active jobs whose `pending` was cleared by an explicit open/delete so they still
 * refresh `["stats-list", projectId]` and TaskTray upon finishing without altering `shownStatId`.
 */
export function StatsPageJobWatchers({
  projectId,
  createDraft,
}: {
  projectId: string;
  createDraft: (m: StatMethod) => MethodDraft;
}) {
  const qc = useQueryClient();
  const subscribe = useCallback((fn: () => void) => subscribeStatsStore(qc, fn), [qc]);
  const watched = useSyncExternalStore(
    subscribe,
    () => getWatchedForProject(qc, projectId),
    () => getWatchedForProject(qc, projectId),
  );
  return createElement(
    Fragment,
    null,
    ...watched.map((w) =>
      createElement(SingleStatJobWatcher, {
        key: w.jobId,
        jobId: w.jobId,
        projectId: w.projectId,
        method: w.method,
        createDraft,
      }),
    ),
  );
}

export interface SubmitStatOptions {
  url?: string;
  method?: StatMethod;
}

/**
 * Explicit submission runner for the Stats page:
 * - Rule 1: Submitting records `pending` on `(projectId, targetMethod)` WITHOUT modifying `shownStatId`. On submission
 *   or job failure, the previously displayed result stays intact.
 * - Rule 2: Only when the finished job is still that method's `pending.jobId` does it update `shownStatId` (never
 *   touching `draft`) and clear `pending`.
 */
export function useStatSubmit(
  projectId: string,
  method: StatMethod,
  createDraft: (m: StatMethod) => MethodDraft,
  opts: { quiet?: boolean | "mounted" } = {},
) {
  const qc = useQueryClient();
  const jobCreated = useJobCreated();
  const jobCreatedRef = useRef(jobCreated);
  jobCreatedRef.current = jobCreated;
  const createDraftRef = useRef(createDraft);
  createDraftRef.current = createDraft;
  const quietModeRef = useRef(opts.quiet);
  quietModeRef.current = opts.quiet;

  const view = useMethodView(projectId, method, createDraft);
  const pending = view.pending;
  const id = pending?.jobId ?? null;
  const job = useJob(id);
  const rawCurrent = id ? (job.data ?? qc.getQueryData<Job>(["job", id])) : undefined;
  const current = rawCurrent && typeof rawCurrent.id === "string" && rawCurrent.progress ? rawCurrent : undefined;

  const running =
    !!pending &&
    (pending.submitting ||
      (!!pending.jobId && (!rawCurrent || isActiveJob(rawCurrent) || rawCurrent.state === "succeeded")));
  const error = pending?.error ?? (id ? job.error : null) ?? null;
  const failed = !!pending && !pending.submitting && !pending.jobId && !!pending.error;

  const submit = (body: object, submitOpts: SubmitStatOptions = {}) => {
    const targetProjectId = projectId;
    const targetMethod = submitOpts.method ?? method;
    const postUrl = submitOpts.url ?? `/stats/${targetMethod}`;
    const token = ++nextSubmitToken;

    // Rule 1: Only record `pending`; NEVER clear or overwrite `shownStatId` on submit.
    updateMethodView(qc, targetProjectId, targetMethod, createDraftRef.current, (prev) => ({
      ...prev,
      pending: {
        token,
        submitting: true,
        jobId: null,
        error: null,
      },
    }));

    void api
      .post<Job>(postUrl, body)
      .then((createdJob) => {
        qc.setQueryData(["job", createdJob.id], createdJob);
        const s = getStatsStore(qc);
        const curView = ensureMethodView(qc, targetProjectId, targetMethod, createDraftRef.current);
        const stillPending = curView.pending?.token === token;
        const qMode = quietModeRef.current;

        if (stillPending && (qMode === true || (qMode === "mounted" && isStatsPageMounted(targetProjectId)))) {
          quietJobs.add(createdJob.id);
        }
        jobCreatedRef.current(targetProjectId, qMode === true ? undefined : createdJob.id);

        if (createdJob.state === "succeeded") {
          const immediateStatId =
            typeof createdJob.result?.stat_id === "string" ? createdJob.result.stat_id : null;
          void qc.invalidateQueries({ queryKey: ["stats-list", targetProjectId] });
          if (stillPending) {
            if (isStatsPageMounted(targetProjectId)) notifiedJobs.add(createdJob.id);
            quietJobs.delete(createdJob.id);
            const wasDeleted = !!immediateStatId && s.deletedStatIds.has(immediateStatId);
            updateMethodView(qc, targetProjectId, targetMethod, createDraftRef.current, (prev) =>
              prev.pending?.token !== token
                ? prev
                : {
                    ...prev,
                    shownStatId:
                      immediateStatId && !wasDeleted ? immediateStatId : wasDeleted ? null : prev.shownStatId,
                    unfolded: false,
                    pending: null,
                  },
            );
          } else {
            quietJobs.delete(createdJob.id);
          }
          return;
        }

        if (createdJob.state === "failed" || createdJob.state === "cancelled") {
          if (createdJob.error?.code === "CORPUS_NOT_READY") {
            void qc.invalidateQueries({ queryKey: ["corpora", targetProjectId] });
          }
          if (stillPending) {
            if (isStatsPageMounted(targetProjectId)) notifiedJobs.add(createdJob.id);
            quietJobs.delete(createdJob.id);
            const jobErr =
              createdJob.state === "failed" && createdJob.error
                ? new ApiError(0, createdJob.error.code, createdJob.error.message)
                : null;
            updateMethodView(qc, targetProjectId, targetMethod, createDraftRef.current, (prev) =>
              prev.pending?.token !== token
                ? prev
                : {
                    ...prev,
                    pending: jobErr
                      ? {
                          token,
                          submitting: false,
                          jobId: null,
                          error: jobErr,
                          errorAt: Date.now(),
                        }
                      : null,
                  },
            );
          } else {
            quietJobs.delete(createdJob.id);
          }
          return;
        }

        // Active (`queued` / `running`) job
        addWatchedJob(qc, createdJob.id, targetProjectId, targetMethod);
        if (stillPending) {
          updateMethodView(qc, targetProjectId, targetMethod, createDraftRef.current, (prev) =>
            prev.pending?.token !== token
              ? prev
              : {
                  ...prev,
                  pending: {
                    token,
                    submitting: false,
                    jobId: createdJob.id,
                    error: null,
                  },
                },
          );
        }
      })
      .catch((err: unknown) => {
        if (isNotReady(err)) {
          void qc.invalidateQueries({ queryKey: ["corpora", targetProjectId] });
        }
        updateMethodView(qc, targetProjectId, targetMethod, createDraftRef.current, (prev) =>
          prev.pending?.token !== token
            ? prev
            : {
                ...prev,
                // a refused query shows its reason under the input: the card opens
                unfolded: prev.unfolded || !!queryErrorOf(err),
                pending: {
                  token,
                  submitting: false,
                  jobId: null,
                  error: err,
                  errorAt: Date.now(),
                },
              },
        );
      });
  };

  /** The error has been answered (the query was edited, the page says why itself). */
  const clearError = () =>
    updateMethodView(qc, projectId, method, createDraftRef.current, (prev) => (prev.pending?.error ? { ...prev, pending: null } : prev));

  return {
    submit,
    clearError,
    token: pending?.token,
    job: current,
    running,
    error,
    errorAt: pending?.errorAt ?? (id && job.error ? job.errorUpdatedAt : undefined),
    failed,
  };
}

export function useStatResult(statId: string | null | undefined) {
  return useQuery({
    queryKey: ["stat", statId],
    queryFn: () => api.get<StatResult>(`/stats/${statId}`),
    enabled: !!statId,
    staleTime: Infinity,
  });
}

/** A distribution with all its rows, which come in pages: it is drawn, and put in order by its columns, as a whole. */
export function useAllRows(stat: StatResult | undefined) {
  const total = stat?.method === "distribution" ? (stat.paging?.total ?? 0) : 0;
  const more = !!stat && total > stat.rows.length;
  const all = useQuery({
    queryKey: ["stat", stat?.id, "all"],
    queryFn: async () => {
      const rows: StatRow[] = [];
      for (let page = 1; rows.length < total; page++) {
        const next = await api.get<StatResult>(`/stats/${stat!.id}`, { page, page_size: 1000 });
        if (!next.rows.length) break;
        rows.push(...next.rows);
      }
      return { ...stat!, rows };
    },
    enabled: more,
    staleTime: Infinity,
  });
  return more ? { data: all.data, error: all.error } : { data: stat, error: null };
}

export const STAT_PAGE_SIZE = 100;

/** Fetch a specific page / show_hidden slice of a result kept in pages; page 1 without hidden rows reuses ["stat", statId]. */
export function useStatPage(statId: string | null | undefined, page: number, showHidden: boolean, enabled: boolean) {
  const isDefault = page === 1 && !showHidden;
  return useQuery({
    queryKey: isDefault ? ["stat", statId] : ["stat", statId, page, showHidden],
    queryFn: () =>
      isDefault
        ? api.get<StatResult>(`/stats/${statId}`)
        : api.get<StatResult>(`/stats/${statId}`, {
            page,
            page_size: STAT_PAGE_SIZE,
            show_hidden: showHidden ? "true" : undefined,
          }),
    enabled: !!statId && enabled,
    staleTime: Infinity,
  });
}
