import type { AlignedCondition, Layer, StatMethod, StatResult } from "../../api";
import { kindsRead } from "../search/links";
import type { Body } from "./formParts";

type LayerKind = "pos" | "dep" | "span" | "relation";
const LAYER_NAMES: Record<LayerKind, string> = { pos: "词性层", dep: "依存层", span: "片段层", relation: "关系层" };
const KINDS = Object.keys(LAYER_NAMES) as LayerKind[];
/** A comparison may count its items on several layers of one kind. */
type Layers = Partial<Record<LayerKind, string | string[] | null>>;

/** What a count takes besides its query, range and parameters: the translation condition and the annotation layers. */
export interface CountConditions {
  aligned?: AlignedCondition | null;
  layers?: Layers | null;
}

/** One condition as its tag says it: 译文含 政策, 依存层 修订版. */
export interface ConditionTag {
  key: "aligned" | LayerKind;
  text: string;
}

export const alignedText = (a: AlignedCondition) => `译文${a.op === "+" ? "含" : "不含"} ${a.query}`;

/** Methods whose request takes the layers of a query (the others choose a layer on their own card, or none). */
export const LAYERED_METHODS: StatMethod[] = ["distribution", "breakdown", "translations"];

const UNIT_KIND: Record<string, LayerKind> = { pos: "pos", deprel: "dep", span_label: "span", relation_label: "relation" };

/** The kinds of layer a result was counted on. The search page hands over every layer in effect, read or not. */
function kindsOf(stat: StatResult): LayerKind[] {
  const p = stat.params as Body;
  if (stat.method === "frequency") return KINDS.filter((k) => k === UNIT_KIND[String(p.unit)] || (k === "pos" && !!p.pos));
  const read: LayerKind[] = kindsRead(String(p.query ?? p.node ?? ""));
  if (stat.method === "breakdown" && p.by === "pos" && !read.includes("pos")) read.unshift("pos");
  return read;
}

/** The conditions of a stored result, as its request took them. */
export function statConditions(stat: StatResult): CountConditions {
  const p = stat.params as { aligned?: AlignedCondition | null; layers?: Layers | null; query_layers?: (Layers | null)[] | null };
  if (stat.method === "compare") {
    const of = (k: LayerKind) => [...new Set((p.query_layers ?? []).flatMap((x) => x?.[k] ?? []))];
    return { layers: Object.fromEntries(KINDS.filter((k) => of(k).length).map((k) => [k, of(k)])) };
  }
  const layers = Object.fromEntries(kindsOf(stat).flatMap((k) => (p.layers?.[k] ? [[k, p.layers[k]]] : []))) as Layers;
  return { aligned: p.aligned?.query ? p.aligned : undefined, layers: Object.keys(layers).length ? layers : undefined };
}

/** The conditions as tags. A layer that is gone says so; while the project's layers load they are left out. */
export function conditionTags({ aligned, layers }: CountConditions, all: Layer[] | undefined): ConditionTag[] {
  const names = (ids: string | string[]) => [ids].flat().map((id) => all?.find((l) => l.id === id)?.name ?? "（已删除）").join("、");
  const tags: ConditionTag[] = KINDS.flatMap((k) => (all && layers?.[k] ? [{ key: k, text: `${LAYER_NAMES[k]} ${names(layers[k])}` }] : []));
  return aligned ? [{ key: "aligned", text: alignedText(aligned) }, ...tags] : tags;
}
