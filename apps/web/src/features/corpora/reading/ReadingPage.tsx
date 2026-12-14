import { useQuery } from "@tanstack/react-query";
import { Select } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { api, ApiError, type DocumentDetail, type DocumentRef } from "../../../api";
import { Empty, ErrorAlert, Skeleton, Tip } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { ReadingText, segmentOf, segmentsOf, useSentences, type LineRange, type ReadingHandle } from "../../../components/reading";
import { PageHeader } from "../../../components/shell/AppShell";
import { routes } from "../../../components/shell/routes";
import { useTableView, viewQuery } from "../../../components/table";
import { useCorpus, useProjectId } from "../../../lib/data";
import { fmt } from "../../../lib/format";
import { useKeptScroll, type BackState, type FromTable } from "../../../lib/keptScroll";
import { languageText } from "../CorpusMeta";
import { documentsPath, tableParams } from "../documents/data";
import type { Frame } from "../documents/Documents";
import { translationLanguages } from "./language";
import LayersMenu from "./LayersMenu";
import MetaLine from "./MetaLine";
import "./reading.css";

/** A sentence number in the address; null when there is none. */
const numberIn = (params: URLSearchParams, name: string) => (/^\d+$/.test(params.get(name) ?? "") ? Number(params.get(name)) : null);

/** 上一篇, 下一篇: named on hover, grey at either end. */
function Neighbour({ label, icon, to, title, state }: { label: string; icon: "left" | "right"; to: string | undefined; title: string | undefined; state: unknown }) {
  if (!to)
    return (
      <button type="button" className="btn s icon" aria-label={label} disabled>
        <Icon name={icon} />
      </button>
    );
  return (
    <Tip title={title}>
      <Link className="btn s icon" to={to} state={state} aria-label={`${label}：${title}`}>
        <Icon name={icon} />
      </Link>
    </Tip>
  );
}

/**
 * A whole document to read (contracts/p20.md §2.2). `back`: the page above the corpora. In a project (`projectId`) its
 * layers lead on to 标注; 管理后台 reads built-in corpora.
 */
export function Reading({ corpusId, documentId, projectId, back, frame }: { corpusId: string; documentId: string; projectId?: string; back: { to: string; label: string }; frame: Frame }) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation() as { state: FromTable | null };
  const table = tableParams(params);
  // 上一篇 and 下一篇 follow the order of the table the document was opened from
  const { q, filter, sort } = viewQuery(useTableView()[0]);
  const corpus = useCorpus(corpusId);
  const doc = useQuery({
    queryKey: ["document", documentId, q, filter, sort],
    queryFn: () => api.get<DocumentDetail>(`${documentsPath(corpusId)}/${documentId}`, { q, filter, sort }),
  });

  /* ---------- where in the document ---------- */
  const s = numberIn(params, "s");
  const e = numberIn(params, "e");
  // a segment chosen by hand stands in the address too, so that a reload stays in it; it is read from its beginning
  const chosen = numberIn(params, "from");
  const from = segmentOf(chosen ?? s ?? 0);
  const setFrom = (idx: number) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        next.set("from", String(idx));
        return next;
      },
      { replace: true, state },
    );
  const sentences = useSentences(corpusId, documentId, from);
  const items = sentences.data?.items;
  const total = sentences.data?.total ?? doc.data?.sentences ?? 0;
  const segments = segmentsOf(total);
  const following = segments.find((x) => x.from > from);
  // an address from before the document was replaced by a shorter one
  const beyond = !!items && !items.length && total > 0;
  useEffect(() => {
    if (beyond) setFrom(segmentOf(total - 1));
  });
  const target = useMemo<LineRange | null>(() => (s === null ? null : { from: s, to: Math.max(s, e ?? s) }), [s, e]);
  // the sentences it opened at stay marked until another one is clicked
  const [clicked, setClicked] = useState<{ in: LineRange | null; at: LineRange } | null>(null);
  const current = clicked && clicked.in === target ? clicked.at : target;
  const onCurrent = useCallback((idx: number) => setClicked({ in: target, at: { from: idx, to: idx } }), [target]);

  const gone = [doc.error, sentences.error].some((x) => x instanceof ApiError && x.status === 404);
  const failed = [corpus, doc, sentences].filter((q) => q.error && !q.data);
  const text = useRef<ReadingHandle>(null);
  const { top } = useKeptScroll(() => text.current?.scroller, !gone && !failed.length && !!items?.length && !!corpus.data);

  /* ---------- links ---------- */
  const linkTo = (d: DocumentRef | null | undefined) => (d ? (projectId ? routes.document(projectId, corpusId, d.id, {}, table) : routes.adminDocument(corpusId, d.id, {}, table)) : undefined);
  const tableHref = projectId ? routes.corpus(projectId, corpusId, table) : routes.adminCorpus(corpusId, table);
  const name = corpus.data?.name;

  const beside = !!corpus.data?.parallel;

  let body: ReactNode;
  if (gone)
    body = (
      <Empty icon="filetext" text="文档不存在或已删除">
        {corpus.error ? (
          <Link className="btn s" to={back.to}>
            回到{back.label}
          </Link>
        ) : (
          <Link className="btn s" to={tableHref}>
            回到{name}
          </Link>
        )}
      </Empty>
    );
  else if (failed.length)
    body = (
      <div className="rp-wait">
        <div>
          <ErrorAlert error={failed[0].error}>
            <button type="button" className="btn xs" onClick={() => failed.forEach((q) => void q.refetch())}>
              重试
            </button>
          </ErrorAlert>
        </div>
      </div>
    );
  else if (!items || !corpus.data || beyond)
    body = (
      <div className="rp-wait">
        <div>
          <Skeleton rows={12} />
        </div>
      </div>
    );
  else if (!total) body = <Empty icon="filetext" text="没有句子" />;
  else
    body = (
      <ReadingText
        key={from}
        ref={text}
        sentences={items}
        language={doc.data?.language}
        target={top === undefined && chosen === null ? target : null}
        current={current}
        onCurrent={onCurrent}
        translation={beside ? "beside" : undefined}
        head={
          beside && (
            <div className="rd-head">
              <span>{languageText(doc.data?.language ?? "")}</span>
              <span>{translationLanguages(doc.data?.language ?? "", items, corpus.data)}</span>
            </div>
          )
        }
        foot={
          following && (
            <div className="rp-foot">
              <button type="button" className="btn s" onClick={() => setFrom(following.from)}>
                下一段
              </button>
            </div>
          )
        }
      />
    );

  return frame({
    title: (
      <span className="title-path">
        <Link to={back.to}>{back.label}</Link>
        <Icon name="right" size={14} />
        <Link className="ellipsis" to={tableHref} state={{ entry: state?.table } satisfies BackState} title={name}>
          {name}
        </Link>
        {doc.data && !gone && (
          <>
            <Icon name="right" size={14} />
            <span className="name ellipsis" title={doc.data.title}>
              {doc.data.title}
            </span>
          </>
        )}
      </span>
    ),
    actions: projectId && !gone && <LayersMenu projectId={projectId} documentId={documentId} sentence={() => text.current?.inView() ?? s} />,
    children: (
      <article className={`rp${beside ? " wide" : ""}${total >= 10_000 ? " long" : ""}`}>
        {!gone && (
          <header className="rp-head">
            <div className="rp-title">
              <h2 title={doc.data?.title}>{doc.data?.title ?? <span className="skel h20" />}</h2>
              <nav aria-label="文档">
                <Neighbour label="上一篇" icon="left" to={linkTo(doc.data?.prev)} title={doc.data?.prev?.title} state={state} />
                <Neighbour label="下一篇" icon="right" to={linkTo(doc.data?.next)} title={doc.data?.next?.title} state={state} />
              </nav>
            </div>
            <div className="rp-sub">
              {doc.data && <MetaLine corpusId={corpusId} doc={doc.data} />}
              {segments.length > 1 && (
                <Select
                  size="small"
                  variant="borderless"
                  aria-label="句子范围"
                  popupMatchSelectWidth={false}
                  placement="bottomRight"
                  value={from}
                  onChange={setFrom}
                  options={segments.map((x) => ({ value: x.from, label: `第 ${fmt(x.from + 1)}–${fmt(x.to)} 句` }))}
                />
              )}
            </div>
          </header>
        )}
        {body}
      </article>
    ),
  });
}

const frame: Frame = ({ title, actions, children }) => (
  <>
    <PageHeader title={title} actions={actions} />
    <div className="content fill">{children}</div>
  </>
);

/** /p/{id}/corpora/{corpusId}/documents/{documentId} */
export default function ReadingPage() {
  const projectId = useProjectId();
  const { corpusId = "", documentId = "" } = useParams();
  return <Reading key={documentId} corpusId={corpusId} documentId={documentId} projectId={projectId} back={{ to: routes.corpora(projectId), label: "语料" }} frame={frame} />;
}
