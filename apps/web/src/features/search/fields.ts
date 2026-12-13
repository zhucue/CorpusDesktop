import type { MetadataField, ScopePosition } from "../../api";

/** Chinese names of common document metadata fields (QA Q26 / Q34); other fields keep their own name. */
const LABELS: Record<string, string> = {
  position: "文档位置",
  year: "年份",
  date: "日期",
  pub_date: "发布日期",
  publish_date: "发布日期",
  revision_time: "修订时间",
  decade: "年代",
  period: "时期",
  genre: "体裁",
  type: "类型",
  category: "类别",
  topic: "主题",
  register: "语域",
  source: "来源",
  author: "作者",
  level: "水平",
  grade: "年级",
  gender: "性别",
  native_language: "母语",
  l1: "母语",
  score: "分数",
  split: "数据划分",
  lang: "语言",
  language: "语言",
  tatoeba_lang: "语言",
  url: "链接",
  page_title: "页面标题",
  title: "标题",
  matched_terms: "匹配词",
};

export const fieldLabel = (field: string) => LABELS[field] ?? field;

/** Row numbers a table export carries along (dataset idx, pandas index): not shown wherever metadata is listed. */
export function rowIndexField(field: string): boolean {
  return /^(idx|index|__index_level_\d+__|unnamed: ?\d+)$/i.test(field);
}

/** Bookkeeping fields with no research value: row numbers, ids, keys, hashes, import parts, dump names. */
export function internalField(field: string): boolean {
  return rowIndexField(field) || /(^|_)(id|ids|key|hash|uuid)$/i.test(field) || ["part", "dump", "tatoeba_lang", "record_key"].includes(field);
}

/** Time-like fields first, then genre-like, then the rest. */
function rank(field: string): number {
  if (/year|年|date|日期|decade|period|time|时期/i.test(field)) return 0;
  if (/genre|体裁|type|类型|category|类别|topic|主题|register|level|grade/i.test(field)) return 1;
  return 2;
}

/** Distribution fields: numbers and enumerable strings with more than one value, ordered time / genre first;
 * ids, links, titles and single-valued fields are left out; 文档位置 last. */
export function distributionFields(fields: MetadataField[]): string[] {
  const usable = fields.filter((f) => {
    if (internalField(f.field) || ["url", "title", "page_title"].includes(f.field)) return false;
    if (f.values) return f.values.length > 1;
    return f.type === "number";
  });
  return [...usable.map((f) => f.field).sort((a, b) => rank(a) - rank(b)), "position"];
}

/** Temporary filter chip text: field names in Chinese, plain values (no JSON quotes); a distribution row's document-position part. */
export function filterText(filter: Record<string, unknown>, position?: ScopePosition): string {
  const parts = Object.entries(filter).map(([k, v]) => {
    if (Array.isArray(v)) return `${fieldLabel(k)} = ${v.join("、")}`;
    if (v && typeof v === "object") {
      const r = v as { gte?: number; lte?: number };
      return `${fieldLabel(k)} ${r.gte ?? ""}–${r.lte ?? ""}`;
    }
    return `${fieldLabel(k)} = ${String(v)}`;
  });
  if (position) parts.push(positionText(position));
  return parts.join("，");
}

/** 文档位置 10–20%. */
export function positionText(p: ScopePosition): string {
  const pct = (k: number) => Number(((100 * k) / p.bins).toPrecision(6));
  return `文档位置 ${pct(p.bin)}–${pct(p.bin + 1)}%`;
}
