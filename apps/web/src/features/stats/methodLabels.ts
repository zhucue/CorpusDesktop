import type { StatMethod } from "../../api";

/** Names of the statistics methods (统计页 tabs, saved results, task list). */
export const methodLabels: Record<StatMethod, string> = {
  frequency: "频次",
  ngrams: "n-gram",
  collocations: "搭配",
  keywords: "关键词",
  distribution: "分布",
  breakdown: "命中分解",
  translations: "候选译法",
  text_metrics: "文本指标",
  vocab_profile: "词汇等级",
  compare: "对比",
  word_sketch: "词汇画像",
  sketch_diff: "近义词对比",
};
