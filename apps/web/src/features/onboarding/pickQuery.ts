import { api, type SearchResult } from "../../api";

/** Prefill candidates, most instructive first; the last ones hit in almost any text of the language. */
export function queryCandidates(language: string | undefined): string[] {
  return language === "en"
    ? ["translate/v", "translation", "language", "people", "the"]
    : ["翻译/v +文化", "翻译", "文化", "语言", "我们", "的"];
}

/**
 * First candidate with a hit in the corpus (one-row searches), so the first search is never empty.
 * Used by onboarding step 3.
 * A candidate the corpus rejects (no POS for a /v query) is skipped; when every request failed the last error is
 * thrown and onboarding prefills the first candidate.
 */
export async function pickQuery(corpusId: string, language: string | undefined): Promise<string> {
  const cands = queryCandidates(language);
  let answered = false;
  let failure: unknown = null;
  for (const q of cands) {
    try {
      const r = await api.post<SearchResult>("/search", { scope: { corpus_id: corpusId }, query: q, context: { unit: "char", size: 10 }, sort: "position", page: 1, page_size: 1 });
      answered = true;
      if (r.items.length > 0 || r.counts.hits > 0) return q;
    } catch (e) {
      failure = e;
    }
  }
  if (!answered && failure) throw failure;
  return cands[0];
}
