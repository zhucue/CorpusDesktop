import { queryOptions, useQuery } from "@tanstack/react-query";
import { api, type AlignedSentence, type DocSentence, type Page } from "../../api";

/** Sentences drawn at once: a longer document is read in segments (contracts/p20.md §2.8). */
export const SEGMENT = 5000;

/** The first sentence of the segment that holds sentence `idx`. */
export const segmentOf = (idx: number) => Math.floor(idx / SEGMENT) * SEGMENT;

/** The segments of a document, each from its first sentence to the one after its last. */
export const segmentsOf = (total: number): { from: number; to: number }[] =>
  Array.from({ length: Math.ceil(total / SEGMENT) }, (_, i) => ({ from: i * SEGMENT, to: Math.min((i + 1) * SEGMENT, total) }));

/** One segment of a document, in one request. The text of a document never changes. */
export const sentencesQuery = (corpusId: string, documentId: string, from: number) =>
  queryOptions({
    queryKey: ["doc-sentences", documentId, from],
    queryFn: () => api.get<Page<DocSentence>>(`/corpora/${corpusId}/documents/${documentId}/sentences`, { from, limit: SEGMENT }),
    staleTime: Infinity,
  });

export const useSentences = (corpusId: string, documentId: string, from: number, enabled = true) => useQuery({ ...sentencesQuery(corpusId, documentId, from), enabled });

/** What stands beside or under each sentence: its translations, without those the sentence before has too. Sentences
 * that share one translation show it once, at the first of them. */
export function translationsOf(sentences: DocSentence[]): AlignedSentence[][] {
  const key = (a: AlignedSentence) => `${a.document_id}:${a.sentence_index}`;
  let before = new Set<string>();
  return sentences.map((s) => {
    const shown = s.aligned.filter((a) => !before.has(key(a)));
    before = new Set(s.aligned.map(key));
    return shown;
  });
}
