/**
 * Example queries by corpus language, the most telling first; the last one hits in almost any text. The Chinese and
 * English ones hit on every built-in corpus of that language (维基百科、UD、Tatoeba).
 */
const EXAMPLES: Record<string, string[]> = {
  zh: ["需要/v +工作", "语言", "的"],
  en: ["take/v +place", "language", "the"],
  ja: ["言語/n", "の"],
  fr: ["langue/n", "de"],
  de: ["Sprache/n", "und"],
  es: ["lengua/n", "de"],
  ru: ["язык/n", "и"],
};

type CorpusLike = { language?: string; meta?: { languages?: string[] } } | null | undefined;

/** The language of the corpus searched; Chinese when no corpus is chosen or its language has no example. */
function exampleLanguage(corpus: CorpusLike): string {
  const langs = corpus?.meta?.languages?.length ? corpus.meta.languages : [corpus?.language ?? ""];
  const codes = langs.map((l) => (/^(cmn|zho|chi)\b/i.test(l) ? "zh" : l.toLowerCase().slice(0, 2)));
  return codes.includes("zh") ? "zh" : (codes.find((c) => c in EXAMPLES) ?? "zh");
}

/** All the examples of the corpus searched: the first search tries them in turn. */
export const queryExamples = (corpus: CorpusLike): string[] => EXAMPLES[exampleLanguage(corpus)];

/** The one shown in an empty query box. */
export const queryExample = (corpus: CorpusLike): string => queryExamples(corpus)[0];

const SENTENCES: Record<string, string> = {
  zh: "我喜欢读书",
  en: "I like reading",
  ja: "私は本を読むのが好きです",
  fr: "J'aime lire",
  de: "Ich lese gern",
  es: "Me gusta leer",
  ru: "Я люблю читать",
};

/** A sentence for 语义检索. */
export const sentenceExample = (corpus: CorpusLike): string => SENTENCES[exampleLanguage(corpus)];

/** The same as one plain word. */
export const wordExample = (corpus: CorpusLike): string =>
  exampleLanguage(corpus) === "en" ? "waste" : exampleLanguage(corpus) === "zh" ? "文化" : queryExample(corpus).replace(/\/.*/, "");
