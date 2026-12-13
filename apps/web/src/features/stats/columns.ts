import type { SearchDefinition, StatColumn, StatMethod, StatResult, StatRow } from "../../api";
import { fmtFixed, fmtValue } from "../../lib/format";
import { COOC_TIP, measureDigits, statEffect } from "./measures";

/** Methods that count the documents of each row: their form has 最低文档数. */
export const RANGE_METHODS: StatMethod[] = ["frequency", "keywords", "ngrams", "collocations", "breakdown"];
/** Methods whose result is a table in pages with every row kept: ranks, hidden stop words, 3 decimals. */
export const PAGED_METHODS: StatMethod[] = [...RANGE_METHODS, "translations"];

/** Find a column by key or label pattern; the contract fixes labels but not keys. */
export function findColumn(columns: StatColumn[], keys: RegExp, labels?: RegExp): StatColumn | undefined {
  return columns.find((c) => keys.test(c.key)) ?? (labels ? columns.find((c) => labels.test(c.label)) : undefined);
}

export function num(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

export function firstNumberColumn(columns: StatColumn[]): StatColumn | undefined {
  return columns.find((c) => c.type === "number");
}

export interface DistRow {
  label: string;
  hits: number | null;
  tokens: number | null;
  perMillion: number | null;
  /** its hits, as a search */
  search: SearchDefinition | null;
}

/** The columns a distribution result reads: hits, tokens, per million and the label. */
export function distColumns(stat: Pick<StatResult, "columns">) {
  return {
    hits: findColumn(stat.columns, /^hits$|hit/i, /命中/) ?? firstNumberColumn(stat.columns),
    tokens: findColumn(stat.columns, /^tokens$|token|words/i, /词数/),
    pm: findColumn(stat.columns, /per_?million|pm/i, /每百万/),
    label: stat.columns.find((c) => c.type === "string"),
  };
}

export function distRows(stat: StatResult): DistRow[] {
  const { hits, tokens, pm, label } = distColumns(stat);
  return stat.rows.map((r) => ({
    label: String((label && r.values[label.key]) ?? r.key),
    hits: num(hits ? r.values[hits.key] : null),
    tokens: num(tokens ? r.values[tokens.key] : null),
    perMillion: num(pm ? r.values[pm.key] : null),
    search: r.search ?? null,
  }));
}

/** Label shown for a row: the first string column, falling back to the row key. */
export function rowLabel(stat: Pick<StatResult, "columns">, row: Pick<StatRow, "key" | "values">): string {
  const c = stat.columns.find((x) => x.type === "string");
  const v = c ? row.values[c.key] : null;
  return v != null && v !== "" ? String(v) : row.key;
}

/** One row for each collocate of a relation. */
export const SKETCHES: StatMethod[] = ["word_sketch", "sketch_diff"];

/** What a row is about: its label, in 词汇画像 and 近义词对比 the collocate. */
export const rowName = (stat: Pick<StatResult, "method" | "columns">, row: Pick<StatRow, "key" | "values">): string =>
  SKETCHES.includes(stat.method) ? String(row.values.collocate ?? row.key) : rowLabel(stat, row);

/** One-line formula shown when hovering a column header; the effect size of a result is in EFFECT_TIPS. */
export const COLUMN_TIPS: Record<string, string> = {
  per_million: "频次 / 总词数 × 1,000,000",
  target_pm: "目标频次 / 目标总词数 × 1,000,000",
  ref_pm: "参照频次 / 参照总词数 × 1,000,000",
  pct: "该项命中 / 全部命中 × 100",
  part_range: "出现该项的部分数",
  part_range_pct: "出现该项的部分数 / 部分总数 × 100",
  dp: "DP = ½ Σ|vᵢ − sᵢ|，vᵢ = 部分频次 / 总频次，sᵢ = 部分词数 / 范围词数；0 为均匀，越大越集中",
  dp_norm: "DPnorm = DP / (1 − min sᵢ)",
  dispersion: "每篇等分 10 段，看各段命中是否均匀：1 最均匀，0 表示只在一段。Juilland's D，同 AntConc Plot",
  juilland_d: "D = 1 − CV / √(n − 1)，CV 为各部分相对频率 fᵢ / 部分词数的变异系数",
  ll: "四项式对数似然 G² = 2 Σ Oᵢⱼ ln(Oᵢⱼ / Eᵢⱼ)（2×2 列联表四格求和）",
  log_ratio: "log₂(目标每百万 / 参照每百万)，0 次按 0.5 平滑",
  log_ratio_ci_low: "Log Ratio 95% 区间下限，SE = √(1/a + 1/b)",
  log_ratio_ci_high: "Log Ratio 95% 区间上限，SE = √(1/a + 1/b)",
  logdice: "logDice = 14 + log₂(2O / (f节点 + f搭配))",
  dice: "Dice = 2a / (n + b)，a 共现句数，n 命中句数，b 目标侧含该词句数",
  // P10 text metrics (contracts/p10.md §一)
  ttr: "TTR = 词种数 / 词数",
  sttr: "STTR：按 STTR 窗口词数分段，各段 TTR 的均值；最后不足一段的不计；词数 < 100 为空",
  mtld: "MTLD：顺序累计 TTR 降到 0.72 记一个因子，词数 / 因子数，正反两向取均值（McCarthy & Jarvis 2010）；词数 < 100 为空",
  lexical_density: "实词数 / 词数；实词 = NOUN、PROPN、VERB、ADJ、ADV（中文为 n、v、a、d）",
  mean_sentence_length: "词数 / 句数",
  mean_dependency_distance: "有依存的句子中 |head − i| 的均值，不含根；无依存为空",
  flesch_reading_ease: "206.835 − 1.015 × 词数/句数 − 84.6 × 音节数/词数（英文）",
  flesch_kincaid_grade: "0.39 × 词数/句数 + 11.8 × 音节数/词数 − 15.59（英文）",
  // P10 vocab profile and compare
  coverage: "该等级词次 / 词数 × 100",
  doc_freq_pct: "有命中的篇数 / 总篇数 × 100",
  logdice_a: "logDice = 14 + log₂(2O / (f节点 + f搭配))，节点为 A",
  logdice_b: "logDice = 14 + log₂(2O / (f节点 + f搭配))，节点为 B",
  diff: "logDice A − logDice B",
  norm_range: "NormRange = 文档数 / 范围文档数",
  target_norm_range: "NormRange = 目标文档数 / 目标文档总数",
  ref_norm_range: "NormRange = 参照文档数 / 参照文档总数",
};

/** Formulas of the effect sizes of the Keyword table (contracts/p15.md §6.2). */
const KEYWORD_EFFECT_TIPS: Record<string, string> = {
  dice: "Dice = 2 · O₁₁ / (R₁ + C₁)，O₁₁ 为目标频次，R₁ 为目标总词数，C₁ 为两侧频次之和",
  log_ratio: "Log Ratio = log₂((O₁₁ / R₁) / (O₂₁ / R₂))，参照频次为 0 时以 0.5 代入",
  pct_diff: "%DIFF = (O₁₁ / R₁ − O₂₁ / R₂) / (O₂₁ / R₂) × 100，参照频次为 0 时以 0.5 代入",
  odds_ratio: "Odds Ratio = (O₁₁ / (R₁ − O₁₁)) / (O₂₁ / (R₂ − O₂₁))，参照频次为 0 时以 0.5 代入",
};

/** The same for the Collocate table, on the contingency table scaled by the window. */
const COLLOCATION_EFFECT_TIPS: Record<string, string> = {
  mi: "MI = log₂(O₁₁ / E₁₁)",
  mi3: "MI3 = log₂(O₁₁³ / E₁₁)",
  t: "T = (O₁₁ − E₁₁) / √O₁₁",
  z: "Z = (O₁₁ − E₁₁) / √E₁₁",
  dice: "Dice = 2 · O₁₁ / (R₁ + C₁)",
  logdice: "LogDice = 14 + log₂(2 · O₁₁ / (R₁ + C₁))",
  delta_p_node: "ΔP 搭配词→节点 = O₁₁ / C₁ − O₁₂ / C₂，有搭配词时出现节点的概率差",
  delta_p_coll: "ΔP 节点→搭配词 = O₁₁ / R₁ − O₂₁ / R₂，有节点时出现搭配词的概率差",
};

/** Hover formula of a column header, by the likelihood and effect size the result was computed with. */
export function columnTip(stat: Pick<StatResult, "method" | "params" | "totals">, col: StatColumn): string | undefined {
  if (col.key === "per_million" && stat.method === "ngrams") {
    return "频次 / n-gram 总数 × 1,000,000";
  }
  if (col.key === "freq" && stat.method === "collocations") return COOC_TIP;
  if (col.key === "likelihood") {
    const kind = stat.totals?.likelihood ?? (stat.params as { likelihood?: string } | null)?.likelihood;
    return kind === "ll2" ? "二项式对数似然 G² = 2 [O₁₁ ln(O₁₁ / E₁₁) + O₂₁ ln(O₂₁ / E₂₁)]" : COLUMN_TIPS.ll;
  }
  if (col.key === "effect") {
    const effect = statEffect(stat);
    if (stat.method !== "collocations") return KEYWORD_EFFECT_TIPS[effect];
    const formula = COLLOCATION_EFFECT_TIPS[effect];
    return formula && `${formula}（按窗口 左 + 右 放大后的列联表）`;
  }
  return COLUMN_TIPS[col.key];
}

/** Text metric keys in display order with their labels (contracts/p10.md §一). */
export const TEXT_METRICS: { key: string; label: string }[] = [
  { key: "ttr", label: "TTR" },
  { key: "sttr", label: "STTR" },
  { key: "mtld", label: "MTLD" },
  { key: "lexical_density", label: "词汇密度" },
  { key: "mean_sentence_length", label: "平均句长" },
  { key: "mean_dependency_distance", label: "平均依存距离" },
  { key: "flesch_reading_ease", label: "Flesch Reading Ease" },
  { key: "flesch_kincaid_grade", label: "Flesch-Kincaid Grade" },
];

/** Count columns (whole numbers): shown without decimals. hits_1… are the per-item counts of 对比 by a field. */
const COUNT_COLUMNS = new Set([
  "rank",
  "freq",
  "freq_left",
  "freq_right",
  "freq_scaled",
  "counted",
  "coll_freq",
  "doc_freq",
  "range",
  "part_range",
  "target_range",
  "ref_range",
  "doc_count",
  "hits",
  "tokens",
  "types",
  "words",
  "sentences",
  "documents",
  "target_freq",
  "ref_freq",
  "cooc",
  "freq_a",
  "freq_b",
]);

/** Measures between 0 and 1 that differ from the third decimal on. */
const SMALL_COLUMNS = new Set(["ttr", "sttr", "lexical_density"]);

/** Decimals of a numeric column on the page: counts 0, the methods in pages 3 (ΔP 4), other measures 2 (small ones 4). */
export function columnDigits(key: string, stat?: Pick<StatResult, "method" | "params" | "totals">): number {
  if (COUNT_COLUMNS.has(key) || /^hits_\d+$/.test(key)) return 0;
  if (SMALL_COLUMNS.has(key)) return 4;
  if (!stat || !PAGED_METHODS.includes(stat.method)) return 2;
  return key === "effect" ? measureDigits(statEffect(stat)) : 3;
}

/**
 * Page text of a stat value: one fixed number of decimals per column so decimal points line up, a true minus sign
 * for negatives. `value` (对比 by a numeric field such as 年份) is the group's own value: its own precision, true minus.
 * Display only: XLSX exports and the API keep the raw numbers.
 */
export function fmtStat(key: string, v: unknown, stat?: Pick<StatResult, "method" | "params" | "totals">): string {
  const n = num(v);
  if (n == null) return v == null ? "" : String(v);
  if (key === "value") return fmtValue(n, 10).replace(/,/g, "");
  return fmtFixed(n, columnDigits(key, stat));
}
