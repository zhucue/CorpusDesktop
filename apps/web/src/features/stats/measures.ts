import type { CollocationEffect, KeywordEffect, StatLikelihood, StatResult, StatThreshold } from "../../api";

export const LIKELIHOOD_OPTIONS: { value: StatLikelihood; label: string }[] = [
  { value: "ll4", label: "四项式 LL" },
  { value: "ll2", label: "二项式 LL" },
];

export const EFFECT_OPTIONS: { value: KeywordEffect; label: string }[] = [
  { value: "dice", label: "Dice" },
  { value: "log_ratio", label: "Log Ratio" },
  { value: "pct_diff", label: "%DIFF" },
  { value: "odds_ratio", label: "Odds Ratio" },
];

export const COLLOCATION_EFFECT_OPTIONS: { value: CollocationEffect; label: string }[] = [
  { value: "mi", label: "MI" },
  { value: "mi3", label: "MI3" },
  { value: "t", label: "T" },
  { value: "z", label: "Z" },
  { value: "dice", label: "Dice" },
  { value: "logdice", label: "LogDice" },
  { value: "delta_p_coll", label: "ΔP 节点→搭配词" },
  { value: "delta_p_node", label: "ΔP 搭配词→节点" },
];

export const THRESHOLD_OPTIONS: { value: StatThreshold; label: string; short: string }[] = [
  { value: "p05_bonf", label: "p < 0.05 + Bonferroni", short: "p < 0.05 + Bonferroni" },
  { value: "p01_bonf", label: "p < 0.01 + Bonferroni", short: "p < 0.01 + Bonferroni" },
  { value: "p001_bonf", label: "p < 0.001 + Bonferroni", short: "p < 0.001 + Bonferroni" },
  { value: "p0001_bonf", label: "p < 0.0001 + Bonferroni", short: "p < 0.0001 + Bonferroni" },
  { value: "p05", label: "p < 0.05（LL ≥ 3.84）", short: "p < 0.05" },
  { value: "p01", label: "p < 0.01（LL ≥ 6.63）", short: "p < 0.01" },
  { value: "p001", label: "p < 0.001（LL ≥ 10.83）", short: "p < 0.001" },
  { value: "p0001", label: "p < 0.0001（LL ≥ 15.14）", short: "p < 0.0001" },
  { value: "all", label: "全部显示", short: "全部显示" },
];

export const likelihoodLabel = (v: unknown) => (v === "ll2" ? "二项式 LL" : "四项式 LL");
export const thresholdShortLabel = (v: unknown) => THRESHOLD_OPTIONS.find((o) => o.value === v)?.short ?? String(v ?? "");
export const effectLabel = (v: unknown) => [...EFFECT_OPTIONS, ...COLLOCATION_EFFECT_OPTIONS].find((o) => o.value === v)?.label ?? String(v ?? "");
/** Column name of the measure an assistant card ranks by: a likelihood or an effect size. */
export const measureLabel = (v: unknown) => (v === "ll4" || v === "ll2" || v === "ll" ? "LL" : effectLabel(v));

/** The effect size a keyword or collocation result was computed with. */
export function statEffect(stat: Pick<StatResult, "method" | "params" | "totals">): string {
  const p = stat.params as { effect?: string } | null;
  return String(stat.totals?.effect ?? p?.effect ?? (stat.method === "collocations" ? "mi" : "dice"));
}

/** Decimals of a measure on the page: ΔP values are small. */
export const measureDigits = (effect: unknown) => (String(effect).startsWith("delta_p") ? 4 : 3);

/** POS tags that only mark punctuation: no word has them. */
const PUNCT_TAGS = new Set(["PUNCT", "w"]);

/** Why a row (by its item) has no example link: a search merges upper and lower case, and a POS finds the tags below it
 * (n: nr, ns…). Undefined where the row has nothing to say. */
export function noLinkTip(stat: Pick<StatResult, "params">, item: string): string | undefined {
  const p = stat.params as { case_sensitive?: unknown; unit?: unknown; by?: unknown } | null;
  if (p?.case_sensitive === true) return "检索不分大小写，命中会多于本行，不能回到例句";
  if (p?.unit !== "pos" && p?.by !== "pos") return undefined;
  return item.split(" ").some((tag) => PUNCT_TAGS.has(tag)) ? "标点不算词，不能检索" : "检索这个词性会连同下级词性一起查到，命中会多于本行";
}

/** 共现 of a collocation table: its number opens a search, which counts in another way. */
export const COOC_TIP = "按搭配词计次；同一处命中在例句里只列一次，所以点开的条数可能较少";
