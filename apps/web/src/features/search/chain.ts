import type { SearchOrder, SearchSample } from "../../api";

/* The parts of a search as the capsules above its hits have them (contracts/p21.md 2.5): main query › filters › order ›
 * sample, and their wording everywhere conditions are written. */

export interface SentenceCondition {
  op: "+" | "-";
  text: string;
}

/** The main query and its + and - conditions, each as typed. A condition starts with + or - after a space, outside
 * "…", {…} and […], as the server reads it (engine/query). */
export function splitQuery(query: string): { main: string; conditions: SentenceCondition[] } {
  const parts = [""];
  const ops: SentenceCondition["op"][] = [];
  for (const [piece] of query.trim().matchAll(/"[^"]*"|\{[^}]*\}|\[[^\]]*\]|\s+[+-]|[^]/g)) {
    const op = /^\s+([+-])$/.exec(piece)?.[1] as SentenceCondition["op"] | undefined;
    if (op) {
      ops.push(op);
      parts.push("");
    } else parts[parts.length - 1] += piece;
  }
  const [main, ...texts] = parts.map((p) => p.trim());
  return { main, conditions: texts.map((text, i) => ({ op: ops[i], text })) };
}

export const joinQuery = (main: string, conditions: SentenceCondition[]) => [main, ...conditions.map((c) => `${c.op}${c.text}`)].join(" ");

/** The order and the sample a record of a search has, as by default where it says nothing. */
export const orderOf = ({ sort, sort_mode, seed, sample }: SearchOrder = {}): SearchOrder => ({
  sort: sort ?? "right3",
  sort_mode: sort_mode ?? "freq",
  seed: (sort === "random" ? seed : null) ?? null,
  sample: sample ?? null,
});

/** The order and the sample as the API takes them. */
export const orderBody = ({ sort, sort_mode, seed, sample }: SearchOrder) => ({
  sort: sort ?? "right3",
  ...(byNeighbour(sort) && sort_mode ? { sort_mode } : {}),
  ...(sort === "random" && seed != null ? { seed } : {}),
  ...(sample ? { sample } : {}),
});

/** The orders by neighbouring words, which can list the patterns by frequency or alphabet. */
export const byNeighbour = (s: SearchOrder["sort"]) => !s || s === "right3" || s === "left3";

/** 同句含 policy */
export const sentenceText = (c: SentenceCondition) => `${c.op === "+" ? "同句含" : "同句不含"} ${c.text}`;

/** 排序 右 3 词 · 频次 */
export function orderText({ sort, sort_mode, seed }: SearchOrder): string {
  if (sort === "position") return "排序 出处";
  if (sort === "random") return `排序 随机${seed != null ? ` · 种子 ${seed}` : ""}`;
  return `排序 ${sort === "left3" ? "左" : "右"} 3 词 · ${sort_mode === "alpha" ? "字母" : "频次"}`;
}

/** 抽样 100 条 · 种子 42; without the seed until one is drawn. */
export const sampleText = ({ size, seed }: SearchSample) => `抽样 ${size} 条${seed != null ? ` · 种子 ${seed}` : ""}`;
