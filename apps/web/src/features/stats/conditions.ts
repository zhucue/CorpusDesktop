import type { Layer, SearchDefinition, SearchScope, StatMethod, StatResult } from "../../api";
import { type Body, toScope } from "./formParts";
import type { SearchDraft } from "./SearchField";

/** The statistics that count the hits of one search (对比 and 整洁数据 take several). */
export const SEARCH_METHODS: StatMethod[] = ["distribution", "breakdown", "translations", "collocations"];

/** The search a result of one of them counted; a result of before searches were kept whole has none. */
export const statSearch = (stat: Pick<StatResult, "params">): SearchDefinition | undefined =>
  (stat.params as { search?: { definition: SearchDefinition } } | null)?.search?.definition;

/** The ranges a result was computed on, by name: 对比 has one an item. */
export function scopeNames(stat: Pick<StatResult, "method" | "params" | "scope">): string {
  const items = stat.method === "compare" ? ((stat.params as Body).item_scopes as string[] | undefined) : undefined;
  return items?.length ? [...new Set(items)].join(" / ") : stat.scope.name;
}

/** The ranges a result was computed on as they were asked for, with their filters: one an item for 对比, the one studied
 * and the reference for 关键词; a word list has none. */
export function statRanges(stat: Pick<StatResult, "method" | "params" | "scope">): [scope: SearchScope | undefined, name: string][] {
  const p = (stat.params ?? {}) as {
    scope?: SearchScope;
    target?: SearchScope;
    reference?: { name: string; wordlist?: string } & SearchScope;
    items?: { search?: { definition: SearchDefinition }; scope?: SearchScope }[];
    item_scopes?: string[];
  };
  const { name } = stat.scope;
  if (stat.method === "compare" && p.items) return p.items.map((x, i) => [x.search?.definition.scope ?? x.scope, p.item_scopes?.[i] ?? name]);
  if (stat.method === "keywords" && p.reference) return [[p.target, name], [p.reference.wordlist ? undefined : p.reference, p.reference.name]];
  return [[statSearch(stat)?.scope ?? p.scope, name]];
}

/** The name an item of 对比 had until the user gave it one, in results of before. */
export const defaultLabel = (i: number) => String.fromCharCode(65 + i);

/** An item of 对比: its label, or its query while it has none of its own. */
export function itemText(item: Body, i: number): string {
  const label = String(item.label ?? "").trim();
  const query = (item.search as { definition: SearchDefinition } | undefined)?.definition.query ?? item.query;
  return label && label !== defaultLabel(i) ? label : String(query ?? label);
}

/** The search of a result of an older version, from the fields it was kept in. */
export function olderSearch(p: Body): SearchDraft {
  const layers = Object.fromEntries(Object.entries((p.layers ?? {}) as Record<string, string | null>).filter(([, id]) => id));
  return {
    query: String(p.query ?? p.node ?? ""),
    scope: toScope(p.scope),
    ...(p.case_sensitive === true ? { case_sensitive: true } : {}),
    ...(p.aligned ? { aligned: p.aligned as SearchDefinition["aligned"] } : {}),
    ...(Object.keys(layers).length ? { layers } : {}),
  };
}

/** The main query is one bare [标签]: its hits are spans. */
const pureSpan = (query: string) => /^\s*\[[^\]]+\]\s*(\s[+-].*)?$/.test(query);

/** Why a statistic cannot count a search, in the words of the interface (contracts/p15-b.md §3.3); `key`: the condition
 * in the way. */
export function cannotCount(method: StatMethod, d: Pick<SearchDefinition, "query" | "scope">): { text: string; key?: "position" } | null {
  if (method !== "distribution" && SEARCH_METHODS.includes(method) && pureSpan(d.query)) return { text: "单独的 […] 数的是片段，不是词，请加上词或词性" };
  if (d.scope.position && method === "distribution") return { text: "已只看文档的一段，分布要看整篇，请先清除文档位置", key: "position" };
  if (d.scope.position && method === "collocations") return { text: "已只看文档的一段，搭配要在整篇里数，请先清除文档位置", key: "position" };
  return null;
}

const UNIT_LAYERS: Record<string, [kind: string, name: string]> = {
  pos: ["pos", "词性层"],
  deprel: ["dep", "依存层"],
  span_label: ["span", "片段层"],
  relation_label: ["relation", "关系层"],
};

/** The annotation layers a frequency list was counted on. One that is gone says so; while the project's layers load
 * they are left out. */
export function frequencyLayers(stat: StatResult, all: Layer[] | undefined): string[] {
  if (stat.method !== "frequency" || !all) return [];
  const p = stat.params as Body;
  const layers = (p.layers ?? {}) as Record<string, string | null>;
  const read = new Set([p.unit, p.pos && "pos"].filter((u) => !!u && UNIT_LAYERS[String(u)]).map(String));
  return [...read].flatMap((u) => {
    const [kind, name] = UNIT_LAYERS[u];
    const id = layers[kind];
    return id ? [`${name} ${all.find((l) => l.id === id)?.name ?? "（已删除）"}`] : [];
  });
}
