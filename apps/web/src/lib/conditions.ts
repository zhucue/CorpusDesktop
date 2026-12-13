import type { Filter, TableCondition, TableFilter } from "../api";
import { fieldLabel } from "../features/search/fields";

/* Conditions on document metadata or term fields as text, in one wording everywhere (contracts/p19.md §2.3): sub-corpus
 * cards, the range menu, a temporary filter, the chips above a table. The assistant (services/agent filterText) and the
 * method appendix (engine filter_text) write the same; all are checked against tests/fixtures/p19/api.json. */

/** How one value reads; 空 for an empty cell. */
const valueText = (v: string | number | null) => (v === null ? "空" : String(v));

/** The value part of a condition: 1990–1999, 1990 起, 1999 止, 新闻、小说, 空, 包含“王”. Numbers print plain (years). */
export function conditionValue(condition: TableCondition, text: (v: string | number | null) => string = valueText): string {
  if (Array.isArray(condition)) return condition.map(text).join("、");
  if (typeof condition !== "object") return text(condition);
  if ("contains" in condition) return `包含“${condition.contains}”`;
  const { gte, lte } = condition;
  if (lte == null) return `${gte} 起`;
  if (gte == null) return `${lte} 止`;
  return `${gte}–${lte}`;
}

/** One text per field, in the filter's order: ["年份 1990–1999", "体裁 新闻、小说"]. */
export const filterTexts = (filter: TableFilter | null | undefined): string[] =>
  Object.entries(filter ?? {}).map(([field, condition]) => `${fieldLabel(field)} ${conditionValue(condition)}`);

/** 年份 1990–1999 · 体裁 新闻、小说; "" without conditions. */
export const filterText = (filter: TableFilter | null | undefined): string => filterTexts(filter).join(" · ");

/** A sub-corpus takes values and ranges only. The filter to save, or why it cannot be saved; `q` is the title search,
 * which counts as 包含. */
export function subcorpusFilter(filter: TableFilter, q = ""): { filter: Filter; problem?: undefined } | { filter?: undefined; problem: string } {
  const conditions = Object.values(filter);
  if (q.trim() || conditions.some((c) => typeof c === "object" && "contains" in c)) return { problem: "“包含”条件不能存为子库" };
  if (conditions.some((c) => Array.isArray(c) && (c as unknown[]).includes(null))) return { problem: "“空”条件不能存为子库" };
  return { filter: filter as Filter };
}

/** Whether a value still meets a condition, as the list endpoints decide it; a list of values needs one that does. */
export function meetsCondition(condition: TableCondition, value: unknown): boolean {
  const values = Array.isArray(value) && value.length ? value : [value];
  return values.some((raw) => {
    const v = raw === undefined || raw === "" || (Array.isArray(raw) && !raw.length) ? null : raw;
    if (Array.isArray(condition)) return (condition as unknown[]).includes(v);
    if (typeof condition !== "object") return v === condition;
    if (v === null) return false;
    if ("contains" in condition) return String(v).toLowerCase().includes(condition.contains.toLowerCase());
    return (condition.gte == null || Number(v) >= condition.gte) && (condition.lte == null || Number(v) <= condition.lte);
  });
}
