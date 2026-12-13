import type { Doc } from "../../../api";
import { fieldLabel, rowIndexField } from "../../search/fields";

/* 粘贴一列 (contracts/p19.md §2.2): copied spreadsheet cells become one new value per document. */

export const MAX_ROWS = 5000;

/** The copied cells, line by line. A cell holding tabs, line breaks or quotes comes quoted, its quotes doubled. */
export function readCells(text: string): string[][] {
  const lines: string[][] = [[]];
  const cell = /(?:"((?:[^"]|"")*)"(?=[\t\r\n]|$)|([^\t\r\n]*))(\t|\r\n|\r|\n|$)/y;
  while (cell.lastIndex <= text.length) {
    const [, quoted, plain, end] = cell.exec(text)!;
    lines[lines.length - 1].push((quoted?.replace(/""/g, '"') ?? plain).trim());
    if (!end) break;
    if (end !== "\t") lines.push([]);
  }
  // the line break after the last copied row
  if (lines.length > 1 && lines[lines.length - 1].every((c) => !c)) lines.pop();
  return lines;
}

/** The new values: from the pasted-into cell downwards, or looked up by title. */
export type Pasted = { kind: "column"; values: string[] } | { kind: "titles"; pairs: [title: string, value: string][] };

/** What was copied, without a header row that names the field; or why it cannot be pasted. */
export function readPasted(text: string, field: string): Pasted | { problem: string } {
  const lines = readCells(text);
  // empty columns at the right end do not count
  const width = lines.reduce((n, l) => Math.max(n, l.join("\t").trimEnd().split("\t").length), 1);
  if (width > 2) return { problem: "只能粘贴一列值，或标题和值两列" };
  const head = lines[0][width - 1] ?? "";
  const rows = head === field || head === fieldLabel(field) ? lines.slice(1) : lines;
  if (!rows.length) return { problem: "粘贴的内容里没有值" };
  if (rows.length > MAX_ROWS) return { problem: "一次最多粘贴 5,000 行" };
  return width === 1 ? { kind: "column", values: rows.map(([v]) => v) } : { kind: "titles", pairs: rows.map(([title, value = ""]) => [title, value]) };
}

export interface PasteRow {
  doc: Doc;
  /** As copied; "" leaves the document as it is. */
  text: string;
}

export interface PastePlan {
  rows: PasteRow[];
  /** Titles no document has. */
  unmatched: string[];
  /** Titles that came more than once: the last value counts. */
  repeated: string[];
  /** Values below the last document. */
  left: number;
}

export function planPaste(pasted: Pasted, docs: Doc[]): PastePlan {
  if (pasted.kind === "column") {
    const { values } = pasted;
    return { rows: docs.slice(0, values.length).map((doc, i) => ({ doc, text: values[i] })), unmatched: [], repeated: [], left: Math.max(0, values.length - docs.length) };
  }
  const byTitle = new Map<string, Doc[]>();
  for (const d of docs) byTitle.set(d.title, [...(byTitle.get(d.title) ?? []), d]);
  const values = new Map<string, string>();
  const repeated = new Set<string>();
  for (const [title, value] of pasted.pairs) {
    if (!title) continue;
    if (values.has(title)) repeated.add(title);
    values.set(title, value);
  }
  const found = [...values].map(([title, text]) => ({ title, text, docs: byTitle.get(title) }));
  return {
    rows: found.flatMap(({ docs = [], text }) => docs.map((doc) => ({ doc, text }))),
    unmatched: found.filter((f) => !f.docs).map((f) => f.title),
    repeated: [...repeated],
    left: 0,
  };
}

/** Why a name cannot be a new column (contracts/p14.md 0.7); null when it can. `docs`: the rows on the page. */
export function fieldNameProblem(name: string, shown: string[], docs: Doc[]): string | null {
  if (!name) return "请填写字段名";
  if (rowIndexField(name)) return docs.some((d) => name in d.metadata) ? `「${name}」与文档已有的行号字段重名，请换一个名称` : `「${name}」是行号字段名，保存后不显示，请换一个名称`;
  if (shown.some((f) => f === name || fieldLabel(f) === name)) return `字段「${name}」重复`;
  return null;
}
