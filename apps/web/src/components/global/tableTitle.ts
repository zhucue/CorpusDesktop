import type { ExcerptInput, Layer, SearchDefinition, SearchResult, StatResult, StatRow } from "../../api";
import { useLayers } from "../../features/annotate/data";
import { captionParts, conditionsOf, useDocumentTitles, type DocumentTitles } from "../../features/search/definition";
import { fieldLabel } from "../../features/search/fields";
import { rowName, SKETCHES } from "../../features/stats/columns";
import { itemText, statSearch } from "../../features/stats/conditions";
import { KEYWORD_ORDER } from "../../features/stats/measures";
import { shownColumns } from "../../features/stats/StatTable";

/** Names for the conditions of searches. */
interface Names {
  layers?: Pick<Layer, "id" | "name">[];
  documents?: DocumentTitles;
}

const MAX_TITLE = 200;
const UNITS: Record<string, string> = { word: "词形", lemma: "词元", pos: "词性", deprel: "依存关系", span_label: "片段标签", relation_label: "关系标签", left1: "左一词", right1: "右一词" };

/** Joins the parts of a title, with a space between Chinese and what is not. */
export function say(...parts: string[]): string {
  return parts.reduce((a, b) => a + (/[㐀-鿿][A-Za-z0-9]|[A-Za-z0-9%)\]][㐀-鿿]/.test(a.slice(-1) + b.charAt(0)) ? " " : "") + b, "");
}

const title = (what: string, inside: (string | false | null | undefined)[]) => {
  const text = inside.filter(Boolean).join("，");
  return (text ? `${what}（${text}）` : what).slice(0, MAX_TITLE);
};

const quoted = (query: unknown) => `“${String(query ?? "")}”`;

/** What the table of a result is called in 摘录: its content and its parameters in brackets, like the captions of the
 * figures (contracts/p17.md 2.3). The range is in the source below the table. */
export function tableTitle(stat: StatResult, names: Names = {}): string {
  const p = stat.params as Record<string, unknown>;
  const search = statSearch(stat);
  const query = quoted(search?.query);
  const field = (by: string) => UNITS[by] ?? fieldLabel(by.replace(/^meta:/, ""));
  const stoplist = (p.stoplist as { name?: string } | null | undefined)?.name;
  const more = [
    p.case_sensitive === true && "区分大小写",
    typeof p.pos === "string" && p.pos && `词性 ${p.pos}`,
    stoplist && `停用词表「${stoplist}」`,
    ...(search ? captionParts(conditionsOf(search, names)) : []),
  ];
  switch (stat.method) {
    case "frequency":
      return title(say(field(String(p.unit ?? "word")), "频次"), more);
    case "ngrams":
      return title(say(`${p.n ?? 2}-gram`, "频次"), more);
    case "collocations":
      return title(say(query, "的搭配词"), [`左 ${stat.totals.window_left ?? p.window_left ?? 5} 右 ${stat.totals.window_right ?? p.window_right ?? 5}`, "按 LL 排序", ...more]);
    case "keywords": {
      const negative = !!(stat.totals.negative || p.show_negative);
      const reference = (p.reference as { name?: string } | undefined)?.name;
      const given = Array.isArray(p.items) && p.items.length > 0;
      return title(say(stat.scope.name, "的", given ? "指定词" : negative ? "负关键词" : "关键词"), [reference && `参照语料 ${reference}`, KEYWORD_ORDER[given ? String(p.sort ?? "items") : "likelihood"], ...more]);
    }
    case "distribution": {
      const by = String(p.by ?? "position");
      return title(say(query, "在", by === "document" ? "每篇文档中" : by === "position" ? "文档各位置" : `各${field(by)}`, "的分布"), more);
    }
    case "breakdown":
      return title(say(query, "的命中分解"), [`按${field(String(p.by ?? "word"))}`, ...more]);
    case "translations":
      return title(say(query, "的候选译法"), [`按 ${p.measure === "ll" ? "LL" : "Dice"} 排序`, ...more]);
    case "text_metrics":
      return title("各篇文档的文本指标", [typeof p.group_by === "string" && `按${fieldLabel(p.group_by)}分组`, ...more]);
    case "vocab_profile": {
      const by = String(p.by ?? "corpus");
      return title(say(by === "corpus" ? "" : by === "document" ? "各篇文档的" : `各${field(by)}的`, "词汇等级"), [(p.vocab_list as { name?: string } | undefined)?.name, ...more]);
    }
    case "compare": {
      // an item is called after its query, or by a name of its own
      const items = (p.items as Record<string, unknown>[]).map((x, i) => {
        const name = itemText(x, i);
        return name === ((x.search as { definition: SearchDefinition } | undefined)?.definition.query ?? x.query) ? quoted(name) : name;
      });
      return title(say(items.length > 4 ? `${items.length} 项` : items.join("、"), "的频次对比"), [typeof p.by === "string" && p.by && `按${fieldLabel(p.by)}`, ...more]);
    }
    case "word_sketch":
      return title(say(quoted(p.lemma), "的词汇画像"), ["按 logDice 排序", ...more]);
    case "sketch_diff":
      return title(say(quoted(p.lemma_a), "与", quoted(p.lemma_b), "的搭配对比"), more);
  }
}

/** The same for a page of hits. */
export function searchTableTitle(result: Pick<SearchResult, "definition" | "sample" | "sampled">, names: Names = {}): string {
  // of fewer hits than asked for the sample is all of them
  const sample = result.sample && result.sampled != null ? { ...result.sample, size: result.sampled } : null;
  return title(say(quoted(result.definition.query), "的索引行"), captionParts(conditionsOf(result.definition, { ...names, sample })));
}

/** tableTitle with the names of the layers and documents its searches name; "" without a result. */
export function useTableTitle(projectId: string, stat: StatResult | undefined): string {
  const search: SearchDefinition | undefined = stat && statSearch(stat);
  const layers = useLayers(search?.layers ? projectId : undefined).data;
  const documents = useDocumentTitles(projectId, [search?.scope]);
  return stat ? tableTitle(stat, { layers, documents }) : "";
}

/** Keys of the columns a table starts with: those on the page; 词汇画像 and 近义词对比 have all, as in their XLSX. */
export const insertedColumns = (stat: StatResult) => (SKETCHES.includes(stat.method) ? stat.columns : shownColumns(stat)).map((c) => c.key);

/** What 插入 of one row inserts: a table of that row. `title`: that of the whole table (useTableTitle); `columns`: the
 * keys on the page, left out insertedColumns; `label`: the row's name, where the row itself is not at hand. */
export function rowInput(stat: StatResult, row: Pick<StatRow, "key" | "values">, { title, columns, label = rowName(stat, row) }: { title: string; columns?: string[]; label?: string }): ExcerptInput {
  return {
    kind: "table",
    ref: { stat_id: stat.id, row_key: row.key },
    columns: columns ?? insertedColumns(stat),
    title: `${title.slice(0, Math.max(0, MAX_TITLE - label.length - 1))}：${label}`.slice(0, MAX_TITLE),
    text: label,
  };
}
