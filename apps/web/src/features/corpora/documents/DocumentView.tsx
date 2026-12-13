import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Modal } from "antd";
import { useState } from "react";
import { api, type Doc, type DocSentence, type Page } from "../../../api";
import { Empty, ErrorAlert, Skeleton } from "../../../components/common";
import { fmt, fmtCount } from "../../../lib/format";
import { fieldLabel, rowIndexField } from "../../search/fields";
import { languageText } from "../CorpusMeta";
import { documentsPath } from "./data";

const LIMIT = 50;

/** One document: its metadata and stored sentences (the import's sentence split); aligned sentences in parallel corpora. */
function DocumentText({ doc }: { doc: Doc }) {
  const [from, setFrom] = useState(0);
  const sentences = useQuery({
    queryKey: ["doc-sentences", doc.id, from],
    queryFn: () => api.get<Page<DocSentence>>(`${documentsPath(doc.corpus_id)}/${doc.id}/sentences`, { from, limit: LIMIT }),
    placeholderData: keepPreviousData,
  });
  const meta = Object.entries(doc.metadata).filter(([k]) => !rowIndexField(k));
  const total = sentences.data?.total ?? 0;
  return (
    <div className="col gap-12">
      <dl className="kv doc-kv">
        <dt>语言</dt>
        <dd>{doc.language ? languageText(doc.language) : "—"}</dd>
        <dt>规模</dt>
        <dd className="tnum">
          {fmt(doc.sentences)} 句 · {fmtCount(doc.tokens)} 词
        </dd>
        {meta.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>{fieldLabel(k)}</dt>
            <dd>{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
          </div>
        ))}
      </dl>
      <ErrorAlert error={sentences.error} />
      {sentences.isPending && <Skeleton rows={4} />}
      {sentences.data && total === 0 && <Empty icon="filetext" text="没有句子" />}
      {sentences.data && total > 0 && (
        <>
          <ol className="doc-sents" aria-label="句子">
            {sentences.data.items.map((s) => (
              <li key={s.idx}>
                <span className="ds-n num">{s.idx + 1}</span>
                <span className="ds-t">
                  {s.text}
                  {s.aligned.map((a, i) => (
                    <span className="ds-a" key={i}>
                      <b>{languageText(a.language)}</b> {a.text}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ol>
          {total > LIMIT && (
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <span className="small muted tnum">
                第 {fmt(from + 1)}–{fmt(Math.min(from + LIMIT, total))} 句，共 {fmt(total)} 句
              </span>
              <button className="btn xs" type="button" disabled={from === 0} onClick={() => setFrom(from - LIMIT)}>
                上一页
              </button>
              <button className="btn xs" type="button" disabled={from + LIMIT >= total} onClick={() => setFrom(from + LIMIT)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The reading window a title opens. */
export default function DocumentView({ doc, onClose }: { doc: Doc | null; onClose: () => void }) {
  return (
    <Modal title={doc?.title} open={!!doc} footer={null} onCancel={onClose} width={760} destroyOnHidden>
      {doc && <DocumentText doc={doc} />}
    </Modal>
  );
}
