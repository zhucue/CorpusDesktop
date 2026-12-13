/**
 * Query box examples by corpus language. The Chinese and English ones hit on every built-in corpus of that
 * language (维基百科、UD、Tatoeba); the others use common words.
 */
const EXAMPLES: Record<string, string> = {
  zh: "需要/v +工作",
  en: "take/v +place",
  ja: "言語/n",
  fr: "langue/n",
  de: "Sprache/n",
  es: "lengua/n",
  ru: "язык/n",
};

type CorpusLike = { language?: string; meta?: { languages?: string[] } } | null | undefined;

/** The language of the corpus searched; Chinese when no corpus is chosen or its language has no example. */
function exampleLanguage(corpus: CorpusLike): string {
  const langs = corpus?.meta?.languages?.length ? corpus.meta.languages : [corpus?.language ?? ""];
  const codes = langs.map((l) => (/^(cmn|zho|chi)\b/i.test(l) ? "zh" : l.toLowerCase().slice(0, 2)));
  return codes.includes("zh") ? "zh" : (codes.find((c) => c in EXAMPLES) ?? "zh");
}

export const queryExample = (corpus: CorpusLike): string => EXAMPLES[exampleLanguage(corpus)];

/** The same as one plain word. */
export const wordExample = (corpus: CorpusLike): string =>
  exampleLanguage(corpus) === "en" ? "waste" : exampleLanguage(corpus) === "zh" ? "文化" : queryExample(corpus).replace(/\/.*/, "");
