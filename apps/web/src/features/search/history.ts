import type { AlignedCondition, CollocateCondition, SearchScope, SearchSort, User } from "../../api";
import { alignedText } from "../stats/conditions";
import type { LayerChoice } from "./links";

export interface HistoryEntry {
  query: string;
  scope: SearchScope;
  scopeName: string;
  hits: number | null;
  at: string;
  match?: "word" | "substring";
  /** Only a choice of the user; left out = the default for the query. */
  no_cross?: boolean | null;
  script_variants?: boolean;
  case_sensitive?: boolean;
  sort?: SearchSort;
  sort_mode?: "freq" | "alpha" | null;
  seed?: number | null;
  collocate?: CollocateCondition | null;
  aligned?: AlignedCondition | null;
  /** The annotation layers chosen; left out = the corpus's default ones. */
  layers?: LayerChoice;
  /** Set when stored. Entries without it counted words differently and are dropped. */
  schema?: number;
}

/** Whose history: members keep theirs per project in this browser; the shared demo account only per tab. */
export type HistoryOwner = Pick<User, "id" | "is_demo">;

const MAX = 20;
const SCHEMA = 2;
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
    return Array.isArray(v) ? (v as HistoryEntry[]).filter((h) => h?.schema === SCHEMA) : null;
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

type Conditions = Pick<HistoryEntry, "query" | "scope" | "match" | "no_cross" | "script_variants" | "case_sensitive" | "collocate" | "aligned" | "layers">;

export function sameHistoryEntry(a: Conditions, b: Conditions): boolean {
  return (
    a.query === b.query &&
    JSON.stringify(a.scope) === JSON.stringify(b.scope) &&
    (a.match ?? "word") === (b.match ?? "word") &&
    (a.no_cross ?? null) === (b.no_cross ?? null) &&
    !!a.script_variants === !!b.script_variants &&
    !!a.case_sensitive === !!b.case_sensitive &&
    JSON.stringify(a.collocate ?? null) === JSON.stringify(b.collocate ?? null) &&
    JSON.stringify(a.aligned ?? null) === JSON.stringify(b.aligned ?? null) &&
    JSON.stringify(a.layers ?? null) === JSON.stringify(b.layers ?? null)
  );
}

/** The conditions of an entry besides its query, as shown beside its range. */
export function conditionNames(e: Pick<HistoryEntry, "match" | "no_cross" | "script_variants" | "case_sensitive" | "collocate" | "aligned" | "layers">): string[] {
  return [
    e.match === "substring" ? "按字符匹配" : "",
    e.case_sensitive ? "区分大小写" : "",
    e.no_cross == null ? "" : e.no_cross ? "不跨句、不跨标点" : "可跨句、跨标点",
    e.script_variants ? "简繁通查" : "",
    e.collocate?.word ? `搭配「${e.collocate.word}」` : "",
    e.aligned?.query ? alignedText(e.aligned) : "",
    e.layers ? "指定标注层" : "",
  ].filter(Boolean);
}

/** Most recent first; deduplicated by query, scope and conditions. */
export function pushHistory(owner: HistoryOwner | undefined, projectId: string, entry: HistoryEntry): HistoryEntry[] {
  const same = (h: HistoryEntry) => sameHistoryEntry(h, entry);
  const prev = loadHistory(owner, projectId);
  const old = prev.find(same);
  const next = [{ ...entry, schema: SCHEMA, hits: entry.hits ?? old?.hits ?? null }, ...prev.filter((h) => !same(h))].slice(0, MAX);
  if (owner) write(area(owner), key(owner, projectId), next);
  return next;
}
