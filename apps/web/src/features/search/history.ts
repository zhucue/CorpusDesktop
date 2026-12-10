import type { AlignedCondition, CollocateCondition, SearchRequest, SearchScope, StatProfile, User } from "../../api";

export interface HistoryEntry {
  query: string;
  scope: SearchScope;
  scopeName: string;
  hits: number | null;
  at: string;
  profile?: StatProfile;
  match?: "word" | "substring";
  sort?: SearchRequest["sort"];
  sort_mode?: "freq" | "alpha" | null;
  seed?: number | null;
  collocate?: CollocateCondition | null;
  aligned?: AlignedCondition | null;
}

/** Whose history: members keep theirs per project in this browser; the shared demo account only per tab. */
export type HistoryOwner = Pick<User, "id" | "is_demo">;

const MAX = 20;
const key = (owner: HistoryOwner, projectId: string) => `search-history:${owner.id}:${projectId}`;
/** Before history was per user it was kept per project only. */
const legacyKey = (projectId: string) => `search-history:${projectId}`;

// Demo visitors share one account: sessionStorage keeps each visitor's searches to their own tab, away from members'.
function area(owner: HistoryOwner): Storage | null {
  try {
    return owner.is_demo ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function read(store: Storage | null, k: string): HistoryEntry[] | null {
  try {
    const v: unknown = JSON.parse(store?.getItem(k) ?? "null");
    return Array.isArray(v) ? (v as HistoryEntry[]) : null;
  } catch {
    return null;
  }
}

/** False when the browser refused (storage full or off). */
function write(store: Storage | null, k: string, v: HistoryEntry[]): boolean {
  try {
    store?.setItem(k, JSON.stringify(v));
    return !!store;
  } catch {
    return false;
  }
}

/**
 * The owner's history in the project. A member's first open of a project takes over the entries kept in the old
 * per-project form and removes them once copied, so no other account sees them; a failed copy leaves them for the
 * next open (contracts/p12.md §7.2). Demo visitors never read those.
 */
export function loadHistory(owner: HistoryOwner | undefined, projectId: string): HistoryEntry[] {
  if (!owner) return [];
  const store = area(owner);
  const own = read(store, key(owner, projectId));
  if (own || owner.is_demo || !store) return own ?? [];
  const legacy = read(store, legacyKey(projectId));
  if (!legacy) return [];
  if (write(store, key(owner, projectId), legacy)) store.removeItem(legacyKey(projectId));
  return legacy;
}

export function sameHistoryEntry(
  a: Pick<HistoryEntry, "query" | "scope" | "profile" | "match" | "collocate" | "aligned">,
  b: Pick<HistoryEntry, "query" | "scope" | "profile" | "match" | "collocate" | "aligned">,
): boolean {
  return (
    a.query === b.query &&
    JSON.stringify(a.scope) === JSON.stringify(b.scope) &&
    (a.profile ?? "platform") === (b.profile ?? "platform") &&
    (a.match ?? "word") === (b.match ?? "word") &&
    JSON.stringify(a.collocate ?? null) === JSON.stringify(b.collocate ?? null) &&
    JSON.stringify(a.aligned ?? null) === JSON.stringify(b.aligned ?? null)
  );
}

/** Most recent first; deduplicated by query + scope + profile + match + conditions (collocate / aligned). */
export function pushHistory(owner: HistoryOwner | undefined, projectId: string, entry: HistoryEntry): HistoryEntry[] {
  const same = (h: HistoryEntry) => sameHistoryEntry(h, entry);
  const prev = loadHistory(owner, projectId);
  const old = prev.find(same);
  const next = [{ ...entry, hits: entry.hits ?? old?.hits ?? null }, ...prev.filter((h) => !same(h))].slice(0, MAX);
  if (owner) write(area(owner), key(owner, projectId), next);
  return next;
}
