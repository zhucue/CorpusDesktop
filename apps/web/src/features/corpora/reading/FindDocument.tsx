import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, type ContextResult, type DocSentence, type Page } from "../../../api";
import { Empty, ErrorAlert, Skeleton } from "../../../components/common";
import { segmentOf, sentencesQuery } from "../../../components/reading";
import { PageHeader } from "../../../components/shell/AppShell";
import { routes, type Place } from "../../../components/shell/routes";
import { useProjectId } from "../../../lib/data";

/** The sentences that hold the code points `start` to `end` of a document. */
async function sentencesAt(qc: QueryClient, corpusId: string, documentId: string, total: number, [start, end]: [number, number]): Promise<Place> {
  let from = segmentOf(Math.max(0, total - 1));
  while (from > 0) {
    const first = (await api.get<Page<DocSentence>>(`/corpora/${corpusId}/documents/${documentId}/sentences`, { from, limit: 1 })).items[0];
    if (first && first.start_cp <= start) break;
    from = segmentOf(from - 1);
  }
  const { items } = await qc.fetchQuery(sentencesQuery(corpusId, documentId, from));
  const held = items.filter((x) => x.end_cp > start && x.start_cp < end);
  return { s: held[0]?.idx, e: held.at(-1)?.idx };
}

/**
 * /p/{id}/corpora/documents/{documentId}: a document named where its corpus is not known, as by a hit of the assistant
 * or an example in 摘录. `at` is the hit in the text. Goes on to the reading page (contracts/p20.md §2.1).
 */
export default function FindDocument() {
  const projectId = useProjectId();
  const { documentId = "" } = useParams();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const search = params.toString();
  const found = useQuery({
    queryKey: ["find-document", documentId, search],
    queryFn: async () => {
      const { document: doc } = await api.get<ContextResult>("/search/context", { document_id: documentId, sentence_index: 0, before: 0, after: 0 });
      const at = /^(\d+)-(\d+)$/.exec(params.get("at") ?? "");
      const number = (name: string) => (params.has(name) ? Number(params.get(name)) : undefined);
      const place = at ? await sentencesAt(qc, doc.corpus_id, documentId, doc.sentences, [Number(at[1]), Number(at[2])]) : { s: number("s"), e: number("e") };
      return routes.document(projectId, doc.corpus_id, documentId, place);
    },
    staleTime: Infinity,
  });
  if (found.data) return <Navigate to={found.data} replace />;
  const gone = found.error instanceof ApiError && found.error.status === 404;
  return (
    <>
      <PageHeader title={<Link to={routes.corpora(projectId)}>语料</Link>} />
      <div className="content">
        {gone ? (
          <Empty icon="filetext" text="文档不存在或已删除">
            <Link className="btn s" to={routes.corpora(projectId)}>
              回到语料
            </Link>
          </Empty>
        ) : found.error ? (
          <ErrorAlert error={found.error}>
            <button type="button" className="btn xs" onClick={() => void found.refetch()}>
              重试
            </button>
          </ErrorAlert>
        ) : (
          <Skeleton rows={12} />
        )}
      </div>
    </>
  );
}
