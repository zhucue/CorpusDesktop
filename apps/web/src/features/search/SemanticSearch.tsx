import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Corpus, type SearchScope } from "../../api";
import { Empty, ErrorAlert, Tip } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { Icon } from "../../components/Icon";
import { corpusBlock } from "../../lib/corpusReady";
import { fmt } from "../../lib/format";
import ContextInspector, { hitEvidence } from "./ContextInspector";
import { SemanticIndexPanel } from "./SemanticIndexPanel";
import { SEMANTIC_MAX_TEXT, useSemanticIndex, type SemanticHit, type SemanticRequest, type SemanticResult } from "./semantic";

const TOP = 50;

/** Evidence of a semantic hit: the whole sentence; no query to go back to (the text is not a query). */
function semanticEvidence(hit: SemanticHit, scope: SearchScope, corpusName: string) {
  const ev = hitEvidence(hit, "", scope, corpusName);
  return { ...ev, ref: { ...ev.ref, search_query: undefined } };
}

/** One similar sentence: similarity (number and bar), the whole sentence, its source, then 上下文 and 钉住. */
function SemanticRow({ hit, i, selected, onSelect, evidence }: { hit: SemanticHit; i: number; selected: boolean; onSelect: () => void; evidence: ReturnType<typeof semanticEvidence> }) {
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
        <span className="src-n">{hit.document_title}</span>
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
        <PinButton input={evidence} label />
      </div>
    </li>
  );
}

/**
 * 语义检索 (contracts/p10.md §六): one sentence in, the most similar sentences of the scope out, with their cosine
 * similarity. The results are a list of whole sentences (no keyword to centre on), with the context inspector and
 * evidence pins of the KWIC results.
 */
export default function SemanticSearch({ projectId, scope, corpus }: { projectId: string; scope: SearchScope | null; corpus: Corpus | null | undefined }) {
  const [text, setText] = useState("");
  const [req, setReq] = useState<SemanticRequest | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // A new scope clears the results and context of the old one (B03); the sentence stays for a rerun.
  const scopeKey = JSON.stringify(scope);
  const [shownScope, setShownScope] = useState(scopeKey);
  if (shownScope !== scopeKey) {
    setShownScope(scopeKey);
    setReq(null);
    setSelected(null);
  }
  const index = useSemanticIndex(corpus?.id);
  const result = useQuery({
    queryKey: ["semantic-search", req],
    queryFn: () => api.post<SemanticResult>("/search/semantic", req),
    enabled: !!req,
    staleTime: Infinity,
    retry: false,
  });
  const ready = !!index.data?.searchable;
  const block = corpusBlock(corpus);
  const corpusName = corpus?.name ?? "";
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
              placeholder="我喜欢读书"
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
            <ErrorAlert error={result.error} style={{ margin: 16 }} />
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
                      i={i}
                      selected={selected === h.hit_id}
                      onSelect={() => setSelected(h.hit_id)}
                      evidence={semanticEvidence(h, req!.scope, corpusName)}
                    />
                  ))}
                </ol>
              )
            )}
          </div>
          <ContextInspector
            hit={selectedHit}
            terms={[]}
            evidence={selectedHit && req ? semanticEvidence(selectedHit, req.scope, corpusName) : null}
            projectId={projectId}
            parallel={!!corpus?.parallel}
            onClose={() => setSelected(null)}
          />
        </section>
      )}
    </>
  );
}
