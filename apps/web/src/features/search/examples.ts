import type { StatProfile } from "../../api";

/**
 * Query box examples by corpus language and profile. The Chinese and English ones hit on every built-in corpus of
 * that language (维基百科、UD、Tatoeba); the others use common words.
 */
const EXAMPLES: Record<string, Record<StatProfile, string>> = {
  zh: { antconc: "能源 | 环保", platform: "需要/v +工作" },
  en: { antconc: "waste | st*e", platform: "take/v +place" },
  ja: { antconc: "言語 | 文化", platform: "言語/n" },
  fr: { antconc: "langue | culture", platform: "langue/n" },
  de: { antconc: "Sprache | Kultur", platform: "Sprache/n" },
  es: { antconc: "lengua | cultura", platform: "lengua/n" },
  ru: { antconc: "язык | культура", platform: "язык/n" },
};

type CorpusLike = { language?: string; meta?: { languages?: string[] } } | null | undefined;

/** The example for the corpus searched; Chinese when no corpus is chosen or its language has no example. */
export function queryExample(corpus: CorpusLike, profile: StatProfile): string {
  const langs = corpus?.meta?.languages?.length ? corpus.meta.languages : [corpus?.language ?? ""];
  const codes = langs.map((l) => (/^(cmn|zho|chi)\b/i.test(l) ? "zh" : l.toLowerCase().slice(0, 2)));
  const code = codes.includes("zh") ? "zh" : (codes.find((c) => c in EXAMPLES) ?? "zh");
  return EXAMPLES[code][profile];
}
