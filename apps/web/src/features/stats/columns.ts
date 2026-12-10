import type { SearchScope, StatColumn, StatProfile, StatResult, StatRow } from "../../api";
import { fmtFixed, fmtValue } from "../../lib/format";

export function statProfile(stat: Pick<StatResult, "params">): StatProfile {
  return (stat.params as { profile?: unknown } | null)?.profile === "antconc" ? "antconc" : "platform";
}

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
  query: string | null;
  scope: SearchScope;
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
    query: r.search_query,
    scope: r.search_scope,
  }));
}

/** Label shown for a row: the first string column, falling back to the row key. */
export function rowLabel(stat: Pick<StatResult, "columns">, row: StatRow): string {
  const c = stat.columns.find((x) => x.type === "string");
  const v = c ? row.values[c.key] : null;
  return v != null && v !== "" ? String(v) : row.key;
}

/** One-line formula shown when hovering a column header (contracts/p8.md §二、§三、§四). */
export const COLUMN_TIPS: Record<string, string> = {
  per_million: "频次 / 范围词数 × 1,000,000",
  target_pm: "目标频次 / 目标总词数 × 1,000,000",
  ref_pm: "参照频次 / 参照总词数 × 1,000,000",
  pct: "该项命中 / 全部命中 × 100",
  range: "出现该项的部分数",
  range_pct: "range / 部分总数 × 100",
  dp: "DP = ½ Σ|vᵢ − sᵢ|，vᵢ = 部分频次 / 总频次，sᵢ = 部分词数 / 范围词数；0 为均匀，越大越集中",
  dp_norm: "DPnorm = DP / (1 − min sᵢ)",
  juilland_d: "D = 1 − CV / √(n − 1)，CV 为各部分相对频率 fᵢ / 部分词数的变异系数",
  ll: "对数似然比 G²（2×2 列联表）",
  log_ratio: "log₂(目标每百万 / 参照每百万)，0 次按 0.5 平滑",
  pct_diff: "%DIFF = (目标每百万 − 参照每百万) / 参照每百万 × 100，参照为 0 时按 0.5 平滑",
  odds_ratio: "OR = (a / (A − a)) / (b / (B − b))，a、b 为目标、参照频次，A、B 为两库词数",
  log_ratio_ci_low: "Log Ratio 95% 区间下限，SE = √(1/a + 1/b)",
  log_ratio_ci_high: "Log Ratio 95% 区间上限，SE = √(1/a + 1/b)",
  bonferroni: "按检验词型数做 Bonferroni 校正后的显著性（0.05 / 0.01 / 0.001）",
  logdice: "logDice = 14 + log₂(2O / (f节点 + f搭配))",
  mi: "MI = log₂(O / E)",
  mi3: "MI3 = log₂(O³ / E)",
  t: "t = (O − E) / √O",
  z: "z = (O − E) / √E",
  delta_p_node: "ΔP = P(搭配词 | 节点) − P(搭配词 | 非节点)",
  delta_p_coll: "ΔP = P(节点 | 搭配词) − P(节点 | 非搭配词)",
  dice: "Dice = 2a / (n + b)，a 共现句数，n 命中句数，b 目标侧含该词句数",
  // P10 text metrics (contracts/p10.md §一)
  ttr: "TTR = 词种数 / 词数（不含标点）",
  sttr: "STTR：按 STTR 窗口词数分段，各段 TTR 的均值；最后不足一段的不计；词数 < 100 为空",
  mtld: "MTLD：顺序累计 TTR 降到 0.72 记一个因子，词数 / 因子数，正反两向取均值（McCarthy & Jarvis 2010）；词数 < 100 为空",
  lexical_density: "实词数 / 词数；实词 = NOUN、PROPN、VERB、ADJ、ADV（jieba n、v、a、d）",
  mean_sentence_length: "词数 / 句数",
  mean_dependency_distance: "有依存的句子中 |head − i| 的均值，不含根；无依存为空",
  flesch_reading_ease: "206.835 − 1.015 × 词数/句数 − 84.6 × 音节数/词数（英文）",
  flesch_kincaid_grade: "0.39 × 词数/句数 + 11.8 × 音节数/词数 − 15.59（英文）",
  // P10 vocab profile and compare
  coverage: "该等级词次 / 词数 × 100",
  doc_freq_pct: "有命中的文档数 / 文档数 × 100",
  logdice_a: "logDice = 14 + log₂(2O / (f节点 + f搭配))，节点为 A",
  logdice_b: "logDice = 14 + log₂(2O / (f节点 + f搭配))，节点为 B",
  diff: "logDice A − logDice B",
  norm_range: "NormRange = 文档数 / 范围文档数",
  target_norm_range: "NormRange = 目标文档数 / 目标文档总数",
  ref_norm_range: "NormRange = 参照文档数 / 参照文档总数",
};

/** Hover formula of a column header, sensitive to the result's profile, likelihood and effect (frontend-design.md 4.16.5). */
export function columnTip(stat: Pick<StatResult, "method" | "params" | "totals">, col: StatColumn): string | undefined {
  const profile = statProfile(stat);
  const p = stat.params as { likelihood?: string; effect?: string } | null;
  if (col.key === "range" && profile === "antconc") return undefined;
  if (col.key === "per_million" && profile === "antconc" && stat.method === "ngrams") {
    return "频次 / n-gram 总数 × 1,000,000，n-gram 总数 = Σ max(0, 文档词数 − n + 1)";
  }
  if (col.key === "likelihood" || (col.key === "ll" && stat.method === "keywords" && p?.likelihood)) {
    const kind = stat.totals?.likelihood ?? p?.likelihood ?? (profile === "antconc" ? "ll4" : "ll2");
    return kind === "ll4"
      ? "四项式对数似然 G² = 2 Σ Oᵢⱼ ln(Oᵢⱼ / Eᵢⱼ)（2×2 列联表四格求和）"
      : "二项式对数似然 G² = 2 [O₁₁ ln(O₁₁ / E₁₁) + O₂₁ ln(O₂₁ / E₂₁)]";
  }
  if (col.key === "effect") {
    const eff = stat.totals?.effect ?? p?.effect ?? (stat.method === "collocations" ? "mi" : "dice");
    if (stat.method === "collocations") {
      if (eff === "mi") return "MI = log₂(O₁₁ / E₁₁)（按窗口比例 S = L + R 放大后的列联表）";
      if (eff === "t") return "T = (O₁₁ − E₁₁) / √O₁₁（按窗口比例 S = L + R 放大后的列联表）";
      if (eff === "logdice") return "LogDice = 14 + log₂(2 · O₁₁ / (R₁ + C₁))";
      return "Dice = 2 · O₁₁ / (R₁ + C₁)，O₁₁ 为共现频次，R₁ = 节点频次 × 窗口宽度，C₁ = 搭配词频次 × 窗口宽度（窗口宽度 = L + R）";
    }
    return eff === "log_ratio"
      ? "Log Ratio = log₂((O₁₁ / R₁) / (O₂₁ / R₂))，参照频次为 0 时以 0.5 代入"
      : "Dice = 2 · O₁₁ / (R₁ + C₁)，O₁₁ 为目标频次，R₁ 为目标总词数，C₁ 为两侧频次之和";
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

/** Decimals of a numeric column on the page: counts 0; AntConc profile 3 (zero-padded); ΔP 4; other measures 2. */
export function columnDigits(key: string, profile: StatProfile = "platform"): number {
  if (COUNT_COLUMNS.has(key) || /^hits_\d+$/.test(key)) return 0;
  if (profile === "antconc") return 3;
  if (key.startsWith("delta_p")) return 4;
  return 2;
}

/**
 * Page text of a stat value: one fixed number of decimals per column so decimal points line up, a true minus sign
 * for negatives. `value` (对比 by a numeric field such as 年份) is the group's own value: its own precision, true minus.
 * Display only: CSV / XLSX exports and the API keep the raw numbers.
 */
export function fmtStat(key: string, v: unknown, profile: StatProfile = "platform"): string {
  const n = num(v);
  if (n == null) return v == null ? "" : String(v);
  if (key === "value") return fmtValue(n, 10).replace(/,/g, "");
  return fmtFixed(n, columnDigits(key, profile));
}

/** Row value key of a collocation measure: ΔP has two columns, sorted by the node → collocate one. */
export function measureKey(m: string): string {
  return m === "delta_p" ? "delta_p_node" : m;
}
