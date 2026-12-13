import type { Corpus, DocSentence } from "../../../api";
import { langCode } from "../zhSegment";

const NAMES: Record<string, string> = { zh: "中文", en: "英文", ja: "日文", ko: "韩文", fr: "法文", de: "德文", es: "西班牙文", it: "意大利文", pt: "葡萄牙文", ru: "俄文", ar: "阿拉伯文" };

/** 英文 for en and eng; an unknown code as it is. */
export const textLanguage = (code: string): string => NAMES[langCode(code)] ?? code;

/** The languages beside a document of a parallel corpus: those of its translations, else the other ones of the corpus. */
export function translationLanguages(language: string, sentences: DocSentence[], corpus: Corpus): string {
  const seen = new Set(sentences.flatMap((s) => s.aligned.map((a) => textLanguage(a.language))));
  if (!seen.size) for (const l of corpus.meta?.languages ?? []) if (textLanguage(l) !== textLanguage(language)) seen.add(textLanguage(l));
  return [...seen].join("、") || "译文";
}
