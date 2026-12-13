import type { CollocationEffect, KeywordEffect, StatLikelihood, StatResult, StatThreshold } from "../../api";
import { fmt } from "../../lib/format";
import { fieldLabel } from "../search/fields";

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

/** The order of a keyword list, by params.sort: with words given, theirs. */
export const KEYWORD_ORDER: Record<string, string> = { likelihood: "按 LL 排序", items: "按指定次序" };

/** Why 分布 by document has nothing to draw, on the page and under its card. */
export const NO_DOCUMENT_CHART = "每篇文档的分布没有图表";

/** Why a row has no example link (contracts/p15-a.md §2.7): tags of punctuation, neighbours across a sentence end… */
export const NO_SEARCH = "这一行写不成检索式，不能回到例句";

/** What a count of 词汇画像 or 近义词对比 opens: no query says the relation, so the sentences with both words. */
export const sketchExamples = (stat: Pick<StatResult, "totals"> | null | undefined) =>
  stat?.totals.examples === "sentence" ? "按同句查找，可能多于表中次数" : "打开例句";

/** 共现 of a collocation table: its number opens a search, which counts in another way. */
export const COOC_TIP = "按搭配词计次；同一处命中在例句里只列一次，所以点开的条数可能较少";

/** An empty collocation table, and an empty list of words or n-grams. */
export const noCollocates = ({ totals, params }: Pick<StatResult, "totals" | "params">) =>
  `在当前门槛与窗口（左 ${totals.window_left ?? params.window_left ?? 5} — 右 ${totals.window_right ?? params.window_right ?? 5}）下没有搭配词`;
export const emptyList = ({ totals }: Pick<StatResult, "totals">) => `当前条件下无结果（共 ${fmt(totals.tokens ?? totals.target_tokens ?? 0)} 词）`;

/** Above a table of 候选译法: its words are counted in aligned sentences, not matched to the word they translate. */
export const TRANSLATIONS_NOTE = "按对齐句内共现排序，需核对例句";

/** What a distribution is split by; the metadata fields come after these. */
export const DISTRIBUTION_BY = [
  { value: "document", label: "每篇文档" },
  { value: "position", label: "文档位置" },
];
/** 每篇文档, 文档位置 or the name of the metadata field. */
export const distributionBy = (by: unknown) => DISTRIBUTION_BY.find((o) => o.value === by)?.label ?? fieldLabel(String(by ?? "").replace(/^meta:/, ""));
