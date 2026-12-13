import type { ExcerptRef, StatResult, TableContent } from "../../api";
import { fmtFixed } from "../../lib/format";
import { fmtStat } from "../stats/columns";
import { columnLabel } from "../stats/StatTable";

const SHARES = new Set(["sample_pct", "ci_low", "ci_high"]);

/** What a table was made from, as far as its cells go by it. */
export type CellSource = Pick<ExcerptRef, "method" | "params" | "totals" | "sample">;
const statOf = (ref: CellSource) => ({ method: ref.method, params: ref.params ?? {}, totals: ref.totals ?? {} }) as StatResult;

/** A value of a table in 摘录 as the page of its result shows it, and as the Word export writes it (engine/numbers.py):
 * both are tested with tests/fixtures/p17/numbers.json. Only a column of numbers is formatted: a year or a title among
 * words stays as it is. */
export function cellText({ key, type }: Pick<TableContent["columns"][number], "key" | "type">, value: string | number | boolean | null, ref: CellSource): string {
  if (value == null || (value === "" && (ref.method || type === "number"))) return "—";
  // 偏向 of 近义词对比 names its side
  if (ref.method === "sketch_diff" && key === "group") return String({ a: ref.params?.lemma_a, b: ref.params?.lemma_b, common: "共同" }[String(value)] ?? value);
  if (type !== "number") return String(value);
  // 每篇文档 is written with the decimals of AntConc's Plot
  if (ref.method === "distribution" && ref.params?.by === "document" && (key === "per_million" || key === "dispersion")) return fmtFixed(Number(value), 3);
  // without a method: the number of a hit
  if (ref.method) return fmtStat(key, value, statOf(ref));
  return SHARES.has(key) ? `${fmtFixed(Number(value) * 100, 1)}%` : fmtFixed(Number(value), 0);
}

/** A column's name as on the page of its result. */
export const headText = (c: { key: string; label: string }, ref: CellSource): string => (ref.method ? columnLabel(statOf(ref), { ...c, type: "string" }) : c.label);
