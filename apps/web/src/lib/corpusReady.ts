import type { Corpus, IndexProgress, SearchScope, Subcorpus } from "../api";
import { describeScope } from "./data";
import { fmt } from "./format";

/** A corpus with an index to search: a rebuild keeps the old one in use until the new one is ready. */
export const corpusUsable = (c: Pick<Corpus, "status">) => c.status === "ready" || c.status === "stale";

/** When its texts last changed: indexed, or created while it has no index. */
export const changedAt = (c: Corpus) => c.meta?.indexed_at ?? c.created_at;

/** 28 / 50 篇; empty before the size is known. */
export const indexDone = (p: IndexProgress) => (p.total ? `${fmt(p.done ?? 0)} / ${fmt(p.total)} ${p.unit ?? "篇"}` : "");

/** State of a corpus without an index, as the pickers show it beside the name; null when it can be used. */
export function corpusState(c: Corpus): string | null {
  if (corpusUsable(c)) return null;
  const p = c.index_progress;
  if (p) return p.state === "queued" ? "排队中" : `建索引 ${indexDone(p)}`.trim();
  return { empty: "空", importing: "导入中", indexing: "建索引", failed: "失败" }[c.status as string] ?? null;
}

export interface CorpusBlock {
  corpus: Corpus;
  /** wait: it will become usable by itself; build / import: its last job failed; none: never built; empty: no documents. */
  kind: "wait" | "build" | "import" | "none" | "empty";
  /** The sentence the API answers with (409 CORPUS_NOT_READY). */
  text: string;
}

/** Why a corpus cannot be searched or counted yet; null when it can. */
export function corpusBlock(c: Corpus | null | undefined): CorpusBlock | null {
  if (!c || corpusUsable(c)) return null;
  const make = (kind: CorpusBlock["kind"], state: string): CorpusBlock => ({ corpus: c, kind, text: `「${c.name}」${state}` });
  const later = "，完成后可检索和计算";
  const p = c.index_progress;
  if (p?.state === "queued") return make("wait", `等待建索引${later}`);
  if (p) {
    const done = indexDone(p);
    return make("wait", `正在建索引${done ? `（${done}）` : ""}${later}`);
  }
  if (c.status === "importing") return make("wait", `正在导入${later}`);
  if (c.status === "empty") return make("empty", "还没有文档");
  if (!c.error) return make("none", "还没有索引，请重建索引");
  // a first import that failed left no documents to index
  return c.stats.documents ? make("build", `建索引失败：${c.error}`) : make("import", `导入失败：${c.error}`);
}

/** One entry per corpus that is not usable yet, in the order given. */
export function corpusBlocks(list: (Corpus | null | undefined)[]): CorpusBlock[] {
  const seen = new Set<string>();
  return list.flatMap((c) => {
    if (!c || seen.has(c.id)) return [];
    seen.add(c.id);
    const b = corpusBlock(c);
    return b ? [b] : [];
  });
}

/** What keeps a range from being used now, for the hover text of a disabled entry. */
export function scopeBlock(scope: SearchScope | null | undefined, corpora: Corpus[], subcorpora: Subcorpus[]): CorpusBlock | null {
  return corpusBlock(describeScope(scope, corpora, subcorpora).corpus);
}
