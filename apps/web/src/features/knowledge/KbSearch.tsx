import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, type KbKind, type KbSearchHit, type KbSearchResult, type Term } from "../../api";
import { Empty, ErrorAlert } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { Icon } from "../../components/Icon";
import { kbDocIcon } from "../../components/iconSets";
import { fmt } from "../../lib/format";
import { useMeaningOff } from "../settings/system";
import { kindLabels, knowledgeHref, locatorText } from "./data";
import { Marked, queryWords, snippetParts } from "./highlight";

type Mode = "hybrid" | "vector" | "keyword";
const MODES: [Mode, string][] = [
  ["hybrid", "综合"],
  ["vector", "按意思"],
  ["keyword", "按字面"],
];

/** The results by the tabs of the page; a web page is literature. */
const GROUPS: [string, KbKind[]][] = [
  ["文献", ["literature", "url"]],
  ["规范", ["guideline"]],
  ["笔记", ["note"]],
];

function warningOf(w: KbSearchResult["warning"]): { code: string; message: string } | null {
  if (!w) return null;
  const code = typeof w === "string" ? w : w.code;
  const message = typeof w === "string" ? "" : (w.message ?? "");
  return { code, message: code === "EMBED_UNAVAILABLE" ? "按意思检索还未就绪，已按字面检索" : message || code };
}

const RELEVANCE: Record<NonNullable<KbSearchHit["relevance"]>, [string, string]> = {
  high: ["高", "t-ok"],
  medium: ["中", "t-info"],
  low: ["低", "t-gray"],
};

export function termLabel(t: Pick<Term, "term" | "translations">): string {
  const tr = t.translations?.[0]?.text;
  return tr ? `${t.term} / ${tr}` : t.term;
}

/** One chunk found: where it is from, the passage with the words marked, its relevance, 打开文档位置 and 钉住. */
function Hit({ projectId, h, i, words }: { projectId: string; h: KbSearchHit; i: number; words: string[] }) {
  const navigate = useNavigate();
  const loc = locatorText(h.chunk.locator);
  return (
    <div className="kb-hit" style={{ ["--i" as string]: i }} data-testid="kb-hit">
      <span className="cite">{i + 1}</span>
      <div style={{ minWidth: 0 }}>
        <div className="row">
          <b style={{ fontWeight: 600 }}>{h.document.title}</b>
          {h.document.kind === "url" && (
            <span className="tag t-gray">
              <Icon name={kbDocIcon(h.document.kind, h.document.source, h.document.title)} size={12} />
              {kindLabels.url}
            </span>
          )}
        </div>
        {loc && <div className="src mono">{loc}</div>}
        <p className="snippet">
          <Marked parts={snippetParts(h.chunk.text, h.highlight, words)} />
        </p>
      </div>
      <div className="score">
        {h.relevance && (
          <div className="sbar">
            相关度
            <span className={`tag ${RELEVANCE[h.relevance][1]}`}>{RELEVANCE[h.relevance][0]}</span>
          </div>
        )}
        <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
          <button className="btn xs" type="button" onClick={() => navigate(knowledgeHref(projectId, { doc: h.document.id, chunk: h.chunk.id }))}>
            <Icon name="external" size={14} />
            打开文档位置
          </button>
          <PinButton
            input={{
              // evidence ref.document_id names a corpus document; a knowledge chunk is cited by its source text
              kind: "text",
              ref: {},
              text: h.chunk.text,
              source: [h.document.title, loc].filter(Boolean).join(" · "),
            }}
          />
        </div>
      </div>
    </div>
  );
}

function Group({ name, n, children }: { name: string; n: number; children: React.ReactNode }) {
  return (
    <section aria-label={name}>
      <h3 className="kb-group">
        {name} <span className="num muted small">{fmt(n)}</span>
      </h3>
      {children}
    </section>
  );
}

/** What was found, by the four tabs of the page: literature, terms, guidelines and notes, each with its count. */
export function KbHits({ projectId, q, result }: { projectId: string; q: string; result: KbSearchResult }) {
  const navigate = useNavigate();
  const warn = warningOf(result.warning);
  const terms = result.terms ?? [];
  const items = result.items ?? [];
  const words = [...queryWords(q), ...terms.map((t) => t.term)];
  const [showLow, setShowLow] = useState(false);
  const low = items.filter((h) => h.relevance === "low");
  // low-relevance hits fold away unless they are all there is
  const shown = showLow || low.length === items.length ? items : items.filter((h) => h.relevance !== "low");
  const groups = GROUPS.map(([name, kinds]) => [name, shown.filter((h) => kinds.includes(h.document.kind))] as const);
  const order = groups.flatMap(([, hits]) => hits);
  const [literature, ...rest] = groups.map(
    ([name, hits]) =>
      hits.length > 0 && (
        <Group key={name} name={name} n={hits.length}>
          <div className="hits">
            {hits.map((h) => (
              <Hit key={h.chunk.id} projectId={projectId} h={h} i={order.indexOf(h)} words={words} />
            ))}
          </div>
        </Group>
      ),
  );
  return (
    <div className="col" style={{ gap: 14 }}>
      {warn && (
        <div className="alert warn" role="alert">
          <Icon name="alert" size={14} />
          <span>
            {warn.message}
            <span className="err-code">{warn.code}</span>
          </span>
        </div>
      )}
      {literature}
      {terms.length > 0 && (
        <Group name="术语" n={terms.length}>
          <div className="row wrap kb-terms-row">
            {terms.map((t) => (
              <button key={t.id} type="button" className="chip ui" onClick={() => navigate(knowledgeHref(projectId, { tab: "terms", term: t.id, tq: t.term }))}>
                {termLabel(t)}
                {t.status === "draft" && <span className="small muted">草稿</span>}
              </button>
            ))}
          </div>
        </Group>
      )}
      {rest}
      {items.length + terms.length === 0 && <Empty icon="searchx" text="没有匹配的资料" />}
      {low.length > 0 && low.length < items.length && (
        <button className="btn s ghost" type="button" style={{ alignSelf: "flex-start" }} onClick={() => setShowLow((v) => !v)}>
          <Icon name={showLow ? "up" : "down"} size={14} />
          {showLow ? "收起低相关结果" : `另有 ${low.length} 条低相关结果`}
        </button>
      )}
    </div>
  );
}

export default function KbSearch({ projectId }: { projectId: string }) {
  const [q, setQ] = useState("");
  const off = useMeaningOff();
  const [chosen, setMode] = useState<Mode>("hybrid");
  const mode = off ? "keyword" : chosen;
  const [req, setReq] = useState<{ q: string; mode: Mode } | null>(null);
  const search = useQuery({
    queryKey: ["kb-search", projectId, req],
    queryFn: () => api.post<KbSearchResult>(`/projects/${projectId}/kb/search`, { q: req!.q, mode: req!.mode, top_k: 8 }),
    enabled: !!req,
    staleTime: 60_000,
  });

  function run(m = mode) {
    const t = q.trim();
    if (t) setReq({ q: t, mode: m });
  }

  return (
    <section className="card card-pad col gap-12" aria-label="检索资料">
      <form
        className="row"
        style={{ gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <label htmlFor="kq" className="sr-only">
          检索资料
        </label>
        <input
          id="kq"
          data-slash
          className="input"
          style={{ height: 42, fontSize: 15 }}
          value={q}
          placeholder="检索文献、术语、规范、笔记"
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="seg-mini" role="tablist" aria-label="检索方式">
          {MODES.map(([v, l]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={mode === v}
              disabled={v !== "keyword" && !!off}
              title={v === "keyword" ? undefined : (off ?? undefined)}
              onClick={() => {
                setMode(v);
                if (req) run(v);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <button className="btn p" type="submit" style={{ height: 42 }} disabled={!q.trim()}>
          <Icon name="search" size={14} />
          检索
        </button>
      </form>
      <ErrorAlert error={search.error} />
      {search.isFetching && !search.data && (
        <div className="hits">
          {[0, 1, 2].map((i) => (
            <div className="kb-hit" key={i}>
              <span className="skel" style={{ width: 18, height: 18, borderRadius: 9 }} />
              <div className="col" style={{ gap: 8 }}>
                <span className="skel" style={{ width: "40%" }} />
                <span className="skel" style={{ width: "95%", height: 10 }} />
                <span className="skel" style={{ width: "80%", height: 10 }} />
              </div>
              <span className="skel" style={{ height: 8 }} />
            </div>
          ))}
        </div>
      )}
      {search.data && req && (
        <div style={{ opacity: search.isFetching ? 0.55 : 1, transition: "opacity 200ms" }}>
          <KbHits key={`${req.q}|${req.mode}`} projectId={projectId} q={req.q} result={search.data} />
        </div>
      )}
    </section>
  );
}
