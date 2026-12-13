import type { SearchDefinition, User } from "../../api";
import { sameSearch, type SearchOrder } from "./links";

/** A search that was run: its definition as the server settled it, the order of its hits, and the sample of them. */
export interface HistoryEntry extends SearchOrder {
  definition: SearchDefinition;
  /** The range's name at the time, for one that is gone since. */
  scopeName: string;
  hits: number | null;
  at: string;
  /** Set when stored; entries of another form are dropped. */
  schema?: number;
}

/** Whose history: members keep theirs per project in this browser; the shared demo account only per tab. */
export type HistoryOwner = Pick<User, "id" | "is_demo">;

const MAX = 20;
const SCHEMA = 3;
const key = (owner: HistoryOwner, projectId: string) => `search-history:${owner.id}:${projectId}`;

// Demo visitors share one account: sessionStorage keeps each visitor's searches to their own tab, away from members'.
function area(owner: HistoryOwner): Storage | null {
  try {
    return owner.is_demo ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

/** The owner's history in the project, most recent first. */
export function loadHistory(owner: HistoryOwner | undefined, projectId: string): HistoryEntry[] {
  if (!owner) return [];
  try {
    const v: unknown = JSON.parse(area(owner)?.getItem(key(owner, projectId)) ?? "null");
    return Array.isArray(v) ? (v as HistoryEntry[]).filter((h) => h?.schema === SCHEMA) : [];
  } catch {
    return [];
  }
}

/** Puts a search first; one with the same definition is kept once, with its hits until the new count is in. */
export function pushHistory(owner: HistoryOwner | undefined, projectId: string, entry: HistoryEntry): HistoryEntry[] {
  const same = (h: HistoryEntry) => sameSearch(h.definition, entry.definition);
  const prev = loadHistory(owner, projectId);
  const next = [{ ...entry, schema: SCHEMA, hits: entry.hits ?? prev.find(same)?.hits ?? null }, ...prev.filter((h) => !same(h))].slice(0, MAX);
  try {
    if (owner) area(owner)?.setItem(key(owner, projectId), JSON.stringify(next));
  } catch {
    // storage full or off: the list on the page still has the search
  }
  return next;
}
