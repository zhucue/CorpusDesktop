import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type Corpus, errorCode, type SearchScope } from "../../api";
import { Empty, ErrorAlert, Tip } from "../../components/common";
import { InsertButton } from "../../components/global/excerpts";
import { Icon } from "../../components/Icon";
import { SourceName } from "../../components/results/Kwic";
import { hitPlace, routes } from "../../components/shell/routes";
import { corpusBlock } from "../../lib/corpusReady";
import { fmt } from "../../lib/format";
import { keepView, keptView } from "../stats/kept";
import ContextInspector, { hitExcerpt } from "./ContextInspector";
import { sentenceExample } from "./examples";
import { SemanticIndexPanel } from "./SemanticIndexPanel";
import { SEMANTIC_MAX_TEXT, useSemanticIndex, type SemanticHit, type SemanticRequest, type SemanticResult } from "./semantic";

const TOP = 50;

/** One similar sentence: similarity (number and bar), the whole sentence, its source, then 上下文 and 插入. */
function SemanticRow({ hit, to, i, selected, onSelect }: { hit: SemanticHit; to?: string; i: number; selected: boolean; onSelect: () => void }) {
  const score = fmt(hit.score, 2);
  const source = `${hit.document_title} · 句 ${hit.sentence_index + 1}`;
  return (
    <li
      className={`sem-row ${selected ? "sel" : ""}`}
      style={{ ["--i" as string]: i }}
      tabIndex={0}
      aria-selected={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) onSelect();
      }}
    >
      <div className="sim" aria-label={`相似度 ${score}`} title={`相似度 ${score}`}>
        <span className="num">{score}</span>
        <span className="sim-bar" aria-hidden>
          <i style={{ ["--v" as string]: `${Math.max(0, Math.min(1, hit.score)) * 100}%` }} />
        </span>
      </div>
      <div className="sem-body">
        <p className="sem-text">{`${hit.left}${hit.match}${hit.right}`}</p>
        {hit.aligned.map((a, k) => (
          <p className="sem-al" key={k}>
            {a.language && <b>{a.language.toUpperCase()} · </b>}
            {a.text}
          </p>
        ))}
      </div>
      <div className="sem-src" title={source}>
        <SourceName to={to}>{hit.document_title}</SourceName>
        <span className="loc">句 {hit.sentence_index + 1}</span>
      </div>
      <div className="sem-acts">
        <button
          className={`pin-btn exp-btn ${selected ? "exp-on" : ""}`}
          type="button"
          aria-label="上下文"
          title="上下文"
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
        >
          <Icon name="textquote" size={14} />
          <span className="act-l">上下文</span>
        </button>
        {/* no search to go back to: the sentence typed is not a query */}
        <InsertButton input={hitExcerpt(hit, null)} label />
      </div>
    </li>
  );
}

/** The page as the user left it. */
interface Left {
  text: string;
  req: SemanticRequest | null;
  selected: string | null;
  shownScope: string;
}

/**
 * 语义检索 (contracts/p10.md §六): one sentence in, the most similar sentences of the scope out, with their cosine
 * similarity. The results are a list of whole sentences (no keyword to centre on), with the context inspector and
 * 插入 of the KWIC results.
 */
export default function SemanticSearch({ projectId, scope, corpus }: { projectId: string; scope: SearchScope | null; corpus: Corpus | null | undefined }) {
  const qc = useQueryClient();
  const scopeKey = JSON.stringify(scope);
  const [left] = useState(() => keptView<Left>(qc, projectId, "semantic"));
  const [text, setText] = useState(left?.text ?? "");
  const [req, setReq] = useState<SemanticRequest | null>(left?.req ?? null);
  const [selected, setSelected] = useState<string | null>(left?.selected ?? null);
  // A new scope clears the results and context of the old one (B03); the sentence stays for a rerun.
  const [shownScope, setShownScope] = useState(left?.shownScope ?? scopeKey);
  if (shownScope !== scopeKey) {
    setShownScope(scopeKey);
    setReq(null);
    setSelected(null);
  }
  useEffect(() => keepView(qc, projectId, "semantic", { text, req, selected, shownScope } satisfies Left));
  const index = useSemanticIndex(corpus?.id);
  const result = useQuery({
    queryKey: ["semantic-search", req],
    queryFn: () => api.post<SemanticResult>("/search/semantic", req),
    enabled: !!req,
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    retry: false,
  });
  const ready = !!index.data?.searchable;
  const block = corpusBlock(corpus);
  const items = result.data?.items ?? [];
  const selectedHit = items.find((h) => h.hit_id === selected) ?? null;
  const t = text.trim();
  const length = Array.from(text).length;

  function run() {
    if (!scope || !t || !ready || block) return;
    setReq({ scope, text: t, top: TOP });
    setSelected(null);
  }

  return (
    <>
      <section className="card query-card" aria-label="语义检索">
        <form
          className="row"
          style={{ gap: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <label htmlFor="sem-q" className="sr-only">
            句子
          </label>
          <div className="sem-field">
            <input
              id="sem-q"
              className="query-input sem-input"
              value={text}
              maxLength={SEMANTIC_MAX_TEXT}
              onChange={(e) => setText(e.target.value)}
              autoComplete="off"
              placeholder={sentenceExample(corpus)}
            />
            {length > 0 && (
              <span className="sem-count num" aria-label={`${length} / ${SEMANTIC_MAX_TEXT} 字`}>
                {length}/{SEMANTIC_MAX_TEXT}
              </span>
            )}
          </div>
          <Tip title={block?.text}>
            <span className="tip-host">
              <button className="btn p lg" type="submit" disabled={!scope || !t || !ready || !!block || result.isFetching}>
                {result.isFetching ? <span className="spin" /> : <Icon name="search" />}
                检索
              </button>
            </span>
          </Tip>
        </form>
        {!scope && (
          <div className="alert info">
            <Icon name="info" size={14} />
            <span>先选择范围</span>
          </div>
        )}
        {corpus && <SemanticIndexPanel corpusId={corpus.id} projectId={projectId} />}
      </section>

      {(result.data || result.error || result.isFetching) && (
        <section className="results-row insp-host">
          <div className="card grow" style={{ display: "flex", flexDirection: "column" }}>
            <div className="card-head kwic-head">
              <h2 className="sec-title">相似句</h2>
              {result.data && <span className="small muted tnum">{fmt(items.length)} 句 · 按相似度排序</span>}
              {result.data?.status === "stale" && <span className="tag t-warn">语义索引已过期</span>}
            </div>
            <ErrorAlert error={result.error} style={{ margin: 16 }}>
              {errorCode(result.error) === "UNAVAILABLE" && (
                <button className="btn xs" type="button" onClick={() => void result.refetch()}>
                  重试
                </button>
              )}
            </ErrorAlert>
            {result.isFetching && !result.data ? (
              <div className="col" style={{ padding: 16 }}>
                {Array.from({ length: 6 }, (_, i) => (
                  <span key={i} className="skel h20" />
                ))}
              </div>
            ) : result.data && items.length === 0 ? (
              <Empty icon="searchx" text="范围内没有相似句" />
            ) : (
              result.data && (
                <ol className="sem-list stagger" aria-label="相似句" style={{ opacity: result.isFetching ? 0.55 : 1 }}>
                  {items.map((h, i) => (
                    <SemanticRow
                      key={h.hit_id}
                      hit={h}
                      to={corpus ? routes.document(projectId, corpus.id, h.document_id, hitPlace(h)) : undefined}
                      i={i}
                      selected={selected === h.hit_id}
                      onSelect={() => setSelected(h.hit_id)}
                    />
                  ))}
                </ol>
              )
            )}
          </div>
          <ContextInspector
            hit={selectedHit}
            terms={[]}
            excerpt={selectedHit && req ? hitExcerpt(selectedHit, null) : null}
            projectId={projectId}
            parallel={!!corpus?.parallel}
            onClose={() => setSelected(null)}
          />
        </section>
      )}
    </>
  );
}
