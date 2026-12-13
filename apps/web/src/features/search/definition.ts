import type { Layer, SearchDefinition, SearchRef, SearchResult } from "../../api";
import { useLayers } from "../annotate/data";
import { positionText } from "./fields";

const LAYER_NAMES = { pos: "词性", dep: "依存", span: "片段" } as const;

/** The search of a page of results, as the other tools take it. */
export const searchRef = (r: Pick<SearchResult, "definition" | "search_id" | "index_version">): SearchRef => ({
  definition: r.definition,
  search_id: r.search_id,
  index_version: r.index_version,
});

/** The conditions of a search as they stand after its query (contracts/p15-a.md §2.1); what is not set is left out.
 * `layers`: those of the project, undefined while they load. */
export function conditionText(d: SearchDefinition, layers?: Pick<Layer, "id" | "name">[]): string {
  const named = (["pos", "dep", "span"] as const).flatMap((k) => {
    const id = d.layers?.[k];
    if (!id) return [];
    const name = layers?.find((l) => l.id === id)?.name;
    return [`${LAYER_NAMES[k]}${name ? `「${name}」` : layers ? "（标注层已删除）" : ""}`];
  });
  const c = d.collocate;
  return [
    d.match === "substring" ? "按字符匹配" : "",
    d.case_sensitive ? "区分大小写" : "",
    d.no_cross ? "不跨句、不跨标点" : "",
    d.script_variants ? "简繁通查" : "",
    d.aligned ? `译文${d.aligned.op === "+" ? "含" : "不含"} ${d.aligned.query}` : "",
    named.length ? `标注层：${named.join("、")}` : "",
    c ? `搭配${c.unit === "lemma" ? "词元" : "词"}「${c.word}${c.pos ? `/${c.pos}` : ""}」· 左 ${c.window_left} — 右 ${c.window_right}` : "",
    "position" in d.scope && d.scope.position ? positionText(d.scope.position) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The query of a search and its conditions, in one line. */
export function useSearchText(projectId: string, d: SearchDefinition | null | undefined): string {
  const layers = useLayers(d?.layers ? projectId : undefined).data;
  if (!d) return "";
  return [d.query, conditionText(d, layers)].filter(Boolean).join(" · ");
}
