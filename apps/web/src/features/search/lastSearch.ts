import type { QueryClient } from "@tanstack/react-query";
import type { User } from "../../api";

/**
 * The search page as it was left, per signed-in user and project, for the life of the tab: going back to 检索 (nav,
 * palette) shows the same search, conditions, page and results instead of an empty page. A reload reopens the
 * search from its link instead.
 */
const views = new WeakMap<QueryClient, Map<string, unknown>>();

function key(qc: QueryClient, projectId: string): string | null {
  const me = qc.getQueryData<User>(["me"]);
  return me?.id ? `${me.id}\0${projectId}` : null;
}

export function savedSearchView<T>(qc: QueryClient, projectId: string): T | undefined {
  const k = key(qc, projectId);
  return k ? (views.get(qc)?.get(k) as T | undefined) : undefined;
}

export function saveSearchView(qc: QueryClient, projectId: string, view: unknown) {
  const k = key(qc, projectId);
  if (!k) return;
  let m = views.get(qc);
  if (!m) views.set(qc, (m = new Map()));
  m.set(k, view);
}

