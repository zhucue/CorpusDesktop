import type { Corpus, DocSentence } from "../../../api";
import { languageText } from "../CorpusMeta";

/** The languages beside a document of a parallel corpus: those of its translations, else the other ones of the corpus. */
export function translationLanguages(language: string, sentences: DocSentence[], corpus: Corpus): string {
  const seen = new Set(sentences.flatMap((s) => s.aligned.map((a) => languageText(a.language))));
  if (!seen.size) for (const l of corpus.meta?.languages ?? []) if (languageText(l) !== languageText(language)) seen.add(languageText(l));
  return [...seen].join("、") || "译文";
}
