import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, type ContextResult, type ExcerptInput, type Hit, type Layer, type SearchRef } from "../../api";
import { AlignGraph } from "../../components/annot/AlignGraph";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { InsertButton } from "../../components/global/excerpts";
import { Icon } from "../../components/Icon";
import { markTerms } from "../../components/results/Kwic";
import { hitPlace, routes } from "../../components/shell/routes";
import { useAlignPair } from "../annotate/spanData";
import { tokenForms } from "../annotate/spanModel";
import { metadataText } from "../../lib/format";
import { fieldLabel, internalField } from "./fields";

function Sentence({ text, highlight, terms }: { text: string; highlight: [number, number] | null; terms: string[] }) {
  if (!highlight) return <>{markTerms(text, terms)}</>;
  // highlight offsets are code points; Array.from splits by code point
  const chars = Array.from(text);
  const [s, e] = highlight;
  return (
    <>
      {markTerms(chars.slice(0, s).join(""), terms)}
      <strong className="hit">{chars.slice(s, e).join("")}</strong>
      {markTerms(chars.slice(e).join(""), terms)}
    </>
  );
}

function readableUrl(u: string): string {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
}

/** A hit for 插入. `search`: the search it was found by, as returned; null for a hit of the semantic search, which no
 * query finds. */
export function hitExcerpt(hit: Hit, search: SearchRef | null): ExcerptInput {
  return {
    kind: "example",
    ref: { hit_id: hit.hit_id, document_id: hit.document_id, start_cp: hit.start_cp, end_cp: hit.end_cp, sentence_index: hit.sentence_index, ...(search ? { search } : {}) },
    text: `${hit.left}${hit.match}${hit.right}`.replace(/\s+/g, " ").trim(),
  };
}

/** Why a hit that runs across a sentence end (the server says so per hit) cannot be kept as an example. */
export const CROSS_SENTENCE_OFF = "命中跨句，术语例句和摘录只收单句";

/** 句 17, or 句 17–18 of a hit that runs on. */
export const sentenceNumbers = ({ sentence_index: first, sentence_end_index: last = first }: Hit) => (last > first ? `${first + 1}–${last + 1}` : `${first + 1}`);

/** 双语对照 with word links from a word alignment layer of the hit's corpus; plain text for the translations without
 * links, those of the sentences the hit runs on into among them. */
function Bilingual({ hit, layer, projectId }: { hit: Hit; layer: Layer | null; projectId?: string }) {
  const pairs = useAlignPair(layer?.id ?? "", hit.document_id, hit.sentence_index, !!layer);
  const linked = (pairs.data ?? []).filter((p) => p.tgt && p.alignments.some((a) => a.level !== "sentence" && a.status !== "rejected"));
  const plain = hit.aligned.filter((a) => !linked.some((p) => p.tgt!.text === a.text));
  if (!plain.length && !linked.length) return null;
  return (
    <div className="insp-body">
      <div className="row">
        <h2 className="sec-title grow">双语对照</h2>
        {layer && linked.length > 0 && projectId && (
          <Link className="btn xs" to={`/p/${projectId}/annotate?${new URLSearchParams({ layer: layer.id, doc: hit.document_id, s: String(hit.sentence_index) }).toString()}`}>
            <Icon name="external" size={14} />
            在标注中校对
          </Link>
        )}
      </div>
      <ErrorAlert error={pairs.error} />
      {linked.map((p) => (
        <AlignGraph
          key={`${p.tgt!.document_id}:${p.tgt!.sentence_index}`}
          src={tokenForms(p.src.tokens)}
          tgt={tokenForms(p.tgt!.tokens)}
          links={p.alignments.filter((a) => a.level !== "sentence").map((a) => ({ key: String(a.id), src: a.src_tokens, tgt: a.tgt_tokens, status: a.status }))}
        />
      ))}
      {plain.map((a, i) => (
        <p className="sm" key={i}>
          <span className="tag t-gray mono" style={{ marginRight: 6 }}>
            {a.language}
          </span>
          {a.text}
        </p>
      ))}
    </div>
  );
}

/** 360 px context inspector: neighbouring sentences, aligned text, document metadata, index version, 插入. */
export default function ContextInspector({
  hit,
  terms,
  excerpt,
  off,
  alignLayer = null,
  projectId,
  parallel = false,
  onClose,
}: {
  hit: Hit | null;
  terms: string[];
  /** What 插入 inserts; null: no button. */
  excerpt: ExcerptInput | null;
  /** Why it cannot be inserted now. */
  off?: string | null;
  /** Ready word alignment layer whose source is the hit's corpus. */
  alignLayer?: Layer | null;
  projectId?: string;
  /** Parallel corpus: neighbouring sentences are usually unrelated pairs, so only the hit's sentence at first. */
  parallel?: boolean;
  onClose?: () => void;
}) {
  const around = parallel ? 0 : 1;
  const [before, setBefore] = useState(around);
  const [after, setAfter] = useState(around);
  useEffect(() => {
    setBefore(around);
    setAfter(around);
  }, [hit?.hit_id, around]);
  // 后 n 句 counts from the last sentence of the hit
  const through = Math.min(20, after + (hit?.sentence_end_index ?? hit?.sentence_index ?? 0) - (hit?.sentence_index ?? 0));
  const ctx = useQuery({
    queryKey: ["context", hit?.hit_id, before, through],
    queryFn: () =>
      api.get<ContextResult>("/search/context", {
        document_id: hit!.document_id,
        sentence_index: hit!.sentence_index,
        start_cp: hit!.start_cp,
        end_cp: hit!.end_cp,
        before,
        after: through,
      }),
    enabled: !!hit,
    placeholderData: keepPreviousData,
  });

  const fit = useFitViewport(!!hit);
  const shown = [before > 0 && `前 ${before} 句`, after > 0 && `后 ${after} 句`].filter(Boolean).join(" · ");

  return (
    <aside ref={fit} className={`inspector ctx ${hit ? "" : "no-hit"}`} aria-label="上下文">
      <div className="card-head">
        <h2 className="sec-title grow">上下文</h2>
        {hit && (
          <span className="small muted">句 {sentenceNumbers(hit)}</span>
        )}
        {hit && onClose && (
          <button className="btn ghost icon xs" type="button" aria-label="关闭上下文" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {!hit ? (
        <Empty icon="textquote" text="选择一行查看上下文" />
      ) : (
        <>
          <div className="insp-scroll">
          <div className="insp-body">
            <div className="row">
              <button className="btn s" type="button" onClick={() => setBefore((n) => Math.min(20, n + 1))}>
                <Icon name="plus" size={14} />
                前一句
              </button>
              <button className="btn s" type="button" onClick={() => setAfter((n) => Math.min(20, n + 1))}>
                <Icon name="plus" size={14} />
                后一句
              </button>
              <div className="grow" />
              {shown && <span className="small muted tnum">{shown}</span>}
            </div>
            <ErrorAlert error={ctx.error} />
            {ctx.isPending && <Skeleton rows={3} />}
            {ctx.data?.sentences.map((s) => (
              <p key={s.index} className={s.highlight ? "cur" : "side-s"}>
                <Sentence text={s.text} highlight={s.highlight} terms={terms} />
              </p>
            ))}
          </div>
          <Bilingual hit={hit} layer={alignLayer} projectId={projectId} />
          <div className="insp-body">
            <dl className="kv">
              <dt>文档</dt>
              <dd>
                {projectId && ctx.data?.document.id === hit.document_id ? (
                  <Link to={routes.document(projectId, ctx.data.document.corpus_id, hit.document_id, hitPlace(hit))}>
                    {hit.document_title}
                  </Link>
                ) : (
                  hit.document_title
                )}
              </dd>
              <dt>句序号</dt>
              <dd className="mono">{sentenceNumbers(hit)}</dd>
              {/* research metadata only: ids, keys and import bookkeeping stay out (QA Q34) */}
              {Object.entries(ctx.data?.document.metadata ?? hit.metadata)
                .filter(([k, v]) => !internalField(k) && v !== null && v !== "")
                .map(([k, v]) => (
                  <span key={k} style={{ display: "contents" }}>
                    <dt>{fieldLabel(k)}</dt>
                    <dd className="ellipsis" title={String(v)}>
                      {k === "url" && typeof v === "string" && /^https?:\/\//.test(v) ? (
                        <a href={v} target="_blank" rel="noreferrer">
                          {readableUrl(v)}
                        </a>
                      ) : typeof v === "object" ? (
                        metadataText(v as Record<string, unknown>)
                      ) : (
                        String(v)
                      )}
                    </dd>
                  </span>
                ))}
            </dl>
          </div>
          </div>
          {excerpt && (
            <div className="insp-foot">
              <InsertButton input={excerpt} label off={off} className="insp-ins" />
            </div>
          )}
        </>
      )}
    </aside>
  );
}

/**
 * Keeps the inspector inside the window: its height is what is left below its top (it sticks under the topbar once
 * the page scrolls), so the head and the 插入 bar stay visible and the body scrolls.
 */
function useFitViewport(on: boolean) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!el || !on) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = Math.max(el.getBoundingClientRect().top, 0);
        el.style.maxHeight = `${Math.max(240, window.innerHeight - top - 16)}px`;
      });
    };
    fit();
    window.addEventListener("scroll", fit, true);
    window.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", fit, true);
      window.removeEventListener("resize", fit);
      el.style.maxHeight = "";
    };
  }, [el, on]);
  return setEl;
}
