import type { Job } from "../api";
import { fmt } from "./format";

/** At most this many import warnings are listed (task notice and jobs page alike). */
export const IMPORT_WARNINGS_SHOWN = 3;

/** "导入完成：2 篇，对齐 806 行" for line-aligned import; "导入完成：3 篇，跳过重复 2 篇（a.csv #4、b.txt）" from an import job result, with the duplicate note when the server gives one. */
export function importSummary(job: Job): string {
  const r = job.result ?? {};
  const docs = Number(r.documents ?? 0);
  const skipped = Number(r.skipped_duplicates ?? 0);
  const names = Array.isArray(r.duplicates) ? (r.duplicates as string[]) : [];
  const dupMsg = typeof r.duplicate_message === "string" ? r.duplicate_message : "";
  const suffix = names.length ? `（${names.slice(0, 3).join("、")}${skipped > 3 ? " 等" : ""}）` : "";
  if (docs === 0 && dupMsg) return `${dupMsg}${suffix}`;
  let text = `导入完成：${fmt(docs)} 篇`;
  if (r.aligned_lines != null) text += `，对齐 ${fmt(Number(r.aligned_lines))} 行`;
  if (skipped) text += `，跳过重复 ${fmt(skipped)} 篇${suffix}`;
  if (dupMsg) text += `；${dupMsg}`;
  return text;
}

const allWarnings = (job: Job): string[] => (Array.isArray(job.result?.warnings) ? (job.result.warnings as string[]) : []);

/** The import's warnings, first IMPORT_WARNINGS_SHOWN, then "等 n 条警告"; empty without warnings. */
export function importWarnings(job: Job): string[] {
  const all = allWarnings(job);
  const shown = all.slice(0, IMPORT_WARNINGS_SHOWN);
  return all.length > shown.length ? [...shown, `等 ${fmt(all.length)} 条警告`] : shown;
}

/** How many warnings the import has (the jobs list shows "n 条警告" beside the result). */
export const importWarningCount = (job: Job): number => allWarnings(job).length;

/** Whether the import changed nothing because all of it was already stored. */
export const importOnlyDuplicates = (job: Job) => Number(job.result?.documents ?? 0) === 0 && typeof job.result?.duplicate_message === "string";
