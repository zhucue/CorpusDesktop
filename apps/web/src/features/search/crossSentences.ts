import { useQueries } from "@tanstack/react-query";
import { api, type Hit } from "../../api";

/** A sentence a hit runs on into, after the one it starts in. */
export interface LaterSentence {
  index: number;
  /** the part of the hit in it, in code points of the sentence */
  highlight: [number, number];
  aligned: Hit["aligned"];
}

interface StoredSentence {
  start_cp: number;
  end_cp: number;
}

async function laterSentences(corpusId: string, hit: Hit, parallel: boolean): Promise<LaterSentence[]> {
  const at = `/corpora/${corpusId}/documents/${hit.document_id}/sentences`;
  const out: LaterSentence[] = [];
  for (let i = hit.sentence_index + 1; ; i++) {
    const s = await api.get<StoredSentence>(`${at}/${i}`);
    if (!(s.start_cp < hit.end_cp)) return out;
    const aligned = parallel ? ((await api.get<{ items: { aligned: Hit["aligned"] }[] }>(at, { page: i + 1, page_size: 1 })).items[0]?.aligned ?? []) : [];
    out.push({ index: i, highlight: [0, Math.min(hit.end_cp, s.end_cp) - s.start_cp], aligned });
    if (hit.end_cp <= s.end_cp) return out;
  }
}

/** A search hit names the sentence it starts in only, with its translation: the sentences it runs on into, by hit id. */
export function useLaterSentences(hits: Hit[], corpusId: string | undefined, parallel: boolean): Map<string, LaterSentence[]> {
  const cross = corpusId ? hits.filter((h) => h.cross_sentence) : [];
  const found = useQueries({
    queries: cross.map((h) => ({
      queryKey: ["later-sentences", corpusId, h.hit_id, parallel],
      queryFn: () => laterSentences(corpusId!, h, parallel),
      staleTime: Infinity,
      meta: { background: true },
    })),
  });
  return new Map(cross.flatMap((h, i) => (found[i]?.data?.length ? [[h.hit_id, found[i].data!] as const] : [])));
}

/** 句 17, or 句 17–18 of a hit that runs on. */
export const sentenceNumbers = (hit: Hit, later?: LaterSentence[]) => `${hit.sentence_index + 1}${later?.length ? `–${later[later.length - 1].index + 1}` : ""}`;
