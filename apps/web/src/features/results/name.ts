import type { SearchDefinition, SearchScope, StatListItem } from "../../api";
import { windowText } from "../../lib/conditions";
import { captionParts, conditionsOf, type DocumentTitles } from "../search/definition";
import { fieldLabel } from "../search/fields";
import { plainQuery } from "../search/script";
import { defaultLabel, statRanges, statSearch } from "../stats/conditions";
import { DISTRIBUTION_BY } from "../stats/measures";
import { methodLabels } from "../stats/methodLabels";

const UNITS: Record<string, string> = { word: "词形", lemma: "词元", pos: "词性", deprel: "依存关系", span_label: "片段标签", relation_label: "关系标签" };
const BREAKDOWNS: Record<string, string> = { word: "按词形", lemma: "按词元", pos: "按词性", left1: "左一词", right1: "右一词" };
const DISTRIBUTIONS = Object.fromEntries(DISTRIBUTION_BY.map((o) => [o.value, o.label]));

const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
/** 按年份, 按 genre for a metadata field; everything else has a name of its own. */
const by = (split: string, names: Record<string, string>) => {
  const field = split && fieldLabel(split.replace(/^meta:/, ""));
  return names[split] ?? (field && `按${/^\w/.test(field) ? " " : ""}${field}`);
};

type Item = { label?: string; query?: string; search?: { definition: SearchDefinition } };

/** A range with what narrows it: 学习者作文（年份 2021–2023 · 年级 大一、大二）. */
function narrowed(scope: SearchScope | undefined, name: string, documents?: DocumentTitles): string {
  const parts = scope ? captionParts(conditionsOf({ query: "", scope }, { documents })) : [];
  return parts.length ? `${name}（${parts.join(" · ")}）` : name;
}

/** The query and the words asked for around it: water · 左 1–5、右 1–5 含 we. */
const searched = (query: unknown, d: SearchDefinition | undefined) => [plainQuery(text(d?.query ?? query)), d?.collocate && windowText(d.collocate)].filter(Boolean).join(" · ");

/** What 对比 sets side by side: the queries, or one query with the names or ranges it was counted under. */
function compared(items: Item[], scopes: string[]): string[] {
  const queries = [...new Set(items.map((i) => searched(i.query, i.search?.definition)).filter(Boolean))];
  if (queries.length !== 1) return [queries.join(" / ")];
  const query = plainQuery(text(items[0].search?.definition.query ?? items[0].query));
  const label = (i: Item, n: number) => (text(i.label) && text(i.label) !== defaultLabel(n) ? text(i.label) : (scopes[n] ?? ""));
  // Its own labels start with the query (itemNames of the form): 甲 / 乙, not energy · 甲 / energy · 乙.
  const own = items.map((i, n) => label(i, n).replace(`${query} · `, ""));
  return [queries[0], [...new Set(own.filter((l) => l !== query))].join(" / ")];
}

/** What tells a result from the others of its method: the word or query, the window, what it is split by. */
function keyParams(s: Pick<StatListItem, "method" | "params" | "scope">): string[] {
  const p = (s.params ?? {}) as Record<string, unknown>;
  const query = searched(p.query ?? p.node, statSearch(s));
  switch (s.method) {
    case "frequency":
      return [UNITS[text(p.unit)] ?? ""];
    case "ngrams":
      return [`${text(p.n)} ${p.unit === "lemma" ? "词元" : "词"}`, text(p.contains) && `含 ${text(p.contains)}`];
    case "collocations":
      return [query, `左 ${text(p.window_left ?? p.window)} 右 ${text(p.window_right ?? p.window)}`];
    case "keywords":
      return statRanges(s).slice(1).map((range) => `对 ${narrowed(...range)}`);
    case "distribution":
      return [query, by(text(p.by), DISTRIBUTIONS)];
    case "breakdown":
      return [query, by(text(p.by), BREAKDOWNS)];
    case "translations":
      return [query];
    case "text_metrics":
      return [by(text(p.group_by), {})];
    case "vocab_profile":
      return [text((p.vocab_list as { name?: string } | null)?.name)];
    case "compare":
      return compared((p.items as Item[] | undefined) ?? [], (p.item_scopes as string[] | undefined) ?? []);
    case "word_sketch":
      return [text(p.lemma)];
    case "sketch_diff":
      return [`${text(p.lemma_a)} 对 ${text(p.lemma_b)}`];
  }
}

/** The name of a result nobody named: 搭配 · water · 左 5 右 5. Also what 保存 proposes. */
export function resultName(s: Pick<StatListItem, "method" | "params" | "scope">): string {
  return [methodLabels[s.method], ...keyParams(s)].filter(Boolean).join(" · ");
}

/** The range a result was computed on, 对比 all of them; the reference of 关键词 is in its name. */
export function resultRange(s: Pick<StatListItem, "method" | "params" | "scope">, documents?: DocumentTitles): string {
  const ranges = statRanges(s).slice(0, s.method === "keywords" ? 1 : undefined);
  return [...new Set(ranges.map((range) => narrowed(...range, documents)))].join(" / ");
}
