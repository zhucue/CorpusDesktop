import { useQuery } from "@tanstack/react-query";
import { App, Segmented } from "antd";
import { createContext, Fragment, useContext, useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { api, type Corpus } from "../../api";
import { ErrorAlert, QueryChip, Skeleton, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { routes } from "../../components/shell/routes";
import { corpusUsable } from "../../lib/corpusReady";
import { useCorpora } from "../../lib/data";
import { searchHref } from "../search/links";
import {
  CHAIN_RULES,
  ERROR_ROWS,
  FORMAT_ROWS,
  HIT_RULES,
  IMPORT_LIMITS,
  MAPPING_ROWS,
  METRIC_GROUPS,
  METRIC_NAMES,
  METRIC_NOTES,
  OVERVIEW_RULES,
  POS_HEAD,
  POS_NOTES,
  POS_ROWS,
  PRIVACY_ROWS,
  QDPX_LOST,
  QDPX_NOTES,
  QDPX_OPENED,
  QUERY_NOTES,
  QUERY_ROWS,
  ROLE_ROWS,
  SAMPLE_KEYS,
  SAMPLE_NOTES,
  SECTIONS,
  SYNTAX_HEAD,
  SYNTAX_READ,
  SYNTAX_ROWS,
  SYNTAX_SOURCES,
  SYNTAX_TITLE,
  WORD_RULES,
  type MetricGroup,
  type QueryExample,
} from "./content";
import { useIsDemo } from "../demo/demo";
import "./help.css";

type Style = "gbt7714" | "apa";

export interface HelpMetric {
  key: string;
  name: string;
  formula: string;
  references: { key: string; label: string; text: string }[];
}

export function useHelpMetrics(style: Style) {
  return useQuery({
    queryKey: ["help-metrics", style],
    queryFn: () => api.get<{ style: Style; items: HelpMetric[] }>("/help/metrics", { style }),
    staleTime: Infinity,
  });
}

function KvTable({ rows, head }: { rows: [string, string][]; head?: [string, string] }) {
  return (
    <table className="tbl help-tbl">
      {head && (
        <thead>
          <tr>
            <th>{head[0]}</th>
            <th>{head[1]}</th>
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A text of content.ts: what stands between backticks is shown as written in a query. */
function Rich({ text }: { text: string }) {
  return <>{text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</>;
}

function RuleList({ rules }: { rules: string[] }) {
  return (
    <ul className="help-notes">
      {rules.map((r) => (
        <li key={r}>
          <Rich text={r} />
        </li>
      ))}
    </ul>
  );
}

/** Where the examples are searched: the project the help was opened from, and its corpora. */
export const Searchable = createContext<{ projectId: string; corpora: Corpus[] } | null>(null);

/** The built-in corpus of one language the examples of that language have hits in: the largest. */
function exampleCorpus(corpora: Corpus[], lang: string): Corpus | undefined {
  return corpora
    .filter((c) => c.project_id == null && !c.parallel && c.language === lang && corpusUsable(c))
    .sort((a, b) => (b.stats.sentences ?? 0) - (a.stats.sentences ?? 0))[0];
}

function Example({ ex: { q, lang, match } }: { ex: QueryExample }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const searchable = useContext(Searchable);
  const corpus = searchable && lang ? exampleCorpus(searchable.corpora, lang) : undefined;
  return (
    <span className="help-ex">
      <QueryChip q={q} />
      <Tip title="复制">
        <button
          type="button"
          className="btn ghost icon xs"
          aria-label={`复制 ${q}`}
          onClick={() => {
            void navigator.clipboard?.writeText(q).then(
              () => message.success("已复制"),
              () => message.error("复制失败"),
            );
          }}
        >
          <Icon name="copy" size={14} />
        </button>
      </Tip>
      {searchable && lang && (
        <Tip title={corpus ? `在「${corpus.name}」中检索` : "在当前范围中检索"}>
          <button
            type="button"
            className="btn ghost icon xs"
            aria-label={`检索 ${q}`}
            onClick={() => navigate(searchHref(searchable.projectId, { query: q, match, ...(corpus ? { scope: { corpus_id: corpus.id } } : {}) }))}
          >
            <Icon name="search" size={14} />
          </button>
        </Tip>
      )}
    </span>
  );
}

export function QuerySection() {
  return (
    <>
      <table className="tbl help-tbl">
        <thead>
          <tr>
            <th>写法</th>
            <th>含义</th>
          </tr>
        </thead>
        <tbody>
          {QUERY_ROWS.map((r) => (
            <tr key={r.examples[0].q}>
              <td>
                <div className="help-exs">
                  {r.examples.map((ex) => (
                    <Example key={ex.q} ex={ex} />
                  ))}
                </div>
              </td>
              <td>
                <Rich text={r.meaning} />
                {r.needs && <div className="help-needs">{r.needs}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <RuleList rules={QUERY_NOTES} />
      <h3>筛选、排序与抽样</h3>
      <RuleList rules={CHAIN_RULES} />
    </>
  );
}

function CountingSection() {
  return (
    <>
      <h3>什么算一个词</h3>
      <RuleList rules={WORD_RULES} />
      <h3>命中与总词数</h3>
      <RuleList rules={HIT_RULES} />
      <h3>{SYNTAX_TITLE}</h3>
      <table className="tbl help-tbl help-syntax">
        <thead>
          <tr>
            {SYNTAX_HEAD.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SYNTAX_ROWS.map((r) => (
            <tr key={r.want}>
              <th scope="row">{r.want}</th>
              <td>
                <Rich text={r.ccl} />
              </td>
              <td>
                <Rich text={r.bcc} />
              </td>
              <td>
                <div className="help-exs">
                  {r.here.map((x) =>
                    typeof x === "string" ? (
                      <span key={x}>
                        <Rich text={x} />
                      </span>
                    ) : (
                      <Example key={x.q} ex={x} />
                    ),
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="help-source">
        取自
        {SYNTAX_SOURCES.map((s, i) => (
          <Fragment key={s.url}>
            {i > 0 && "、"}
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.name}
            </a>
          </Fragment>
        ))}
        ，{SYNTAX_READ}
      </p>
      <h3>词性标记</h3>
      <table className="tbl help-tbl">
        <thead>
          <tr>
            {POS_HEAD.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {POS_ROWS.map(([name, ...tags]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {tags.map((t, i) => (
                <td key={i}>{t}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <RuleList rules={POS_NOTES} />
    </>
  );
}

function ImportSection() {
  return (
    <>
      <table className="tbl help-tbl">
        <thead>
          <tr>
            <th>格式</th>
            <th>一个文件产生</th>
            <th>规则</th>
          </tr>
        </thead>
        <tbody>
          {FORMAT_ROWS.map((r) => (
            <tr key={r.format}>
              <th scope="row">{r.format}</th>
              <td className="nowrap">{r.unit}</td>
              <td>{r.rule}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>CSV / TSV / XLSX / JSONL 列映射</h3>
      <KvTable rows={MAPPING_ROWS} />
      <h3>语言、去重与上限</h3>
      <KvTable rows={IMPORT_LIMITS} />
    </>
  );
}

/** The measures of one statistic: what they are called, their formulas and where they come from. */
export function MetricTable({ group, metrics }: { group: MetricGroup; metrics: HelpMetric[] }) {
  return (
    <>
      <table className="tbl help-tbl">
        <thead>
          <tr>
            <th>指标</th>
            <th>公式</th>
            <th>文献</th>
          </tr>
        </thead>
        <tbody>
          {group.keys.map((k) => {
            const m = metrics.find((x) => x.key === k);
            if (!m) return null;
            return (
              <tr key={k}>
                <th scope="row" className="nowrap">
                  {METRIC_NAMES[k] ?? m.name}
                </th>
                <td>{m.formula}</td>
                <td className="nowrap">{m.references.map((r) => r.label).join("；")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {group.note && (
        <ul className="help-notes">
          <li>{group.note}</li>
        </ul>
      )}
    </>
  );
}

function AnnotateSection() {
  return (
    <>
      <h3>抽样编码</h3>
      <RuleList rules={SAMPLE_NOTES} />
      <KvTable rows={SAMPLE_KEYS} head={["键", "作用"]} />
    </>
  );
}

function ExportSection() {
  return (
    <>
      <h3>导出到其他质性分析软件</h3>
      <RuleList rules={QDPX_NOTES} />
      <KvTable rows={QDPX_LOST} head={["带不过去的", "怎么办"]} />
      <KvTable rows={QDPX_OPENED} head={["软件", "打开后的不同"]} />
    </>
  );
}

function MetricsSection() {
  const [style, setStyle] = useState<Style>("gbt7714");
  const metrics = useHelpMetrics(style);
  const byKey = new Map((metrics.data?.items ?? []).map((m) => [m.key, m]));
  const refs = new Map<string, string>();
  for (const g of METRIC_GROUPS) for (const k of g.keys) for (const r of byKey.get(k)?.references ?? []) refs.set(r.key, r.text);
  return (
    <>
      <div className="row help-style">
        <span className="small muted">文献格式</span>
        <Segmented<Style>
          size="small"
          value={style}
          onChange={setStyle}
          options={[
            { value: "gbt7714", label: "GB/T 7714" },
            { value: "apa", label: "APA" },
          ]}
        />
      </div>
      <ErrorAlert error={metrics.error} />
      {metrics.isPending ? (
        <Skeleton rows={6} />
      ) : (
        metrics.data && (
          <>
            {METRIC_GROUPS.map((g) => (
              <Fragment key={g.title}>
                <h3>{g.title}</h3>
                <MetricTable group={g} metrics={metrics.data.items} />
              </Fragment>
            ))}
            <ul className="help-notes">
              {METRIC_NOTES.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            <h3>参考文献</h3>
            <ol className="help-refs">
              {[...refs.entries()].map(([k, text]) => (
                <li key={k}>{text}</li>
              ))}
            </ol>
          </>
        )
      )}
    </>
  );
}

/** The section whose head is in the upper part of the window: the one the reader is on. */
function useActiveSection(): string {
  const [active, setActive] = useState(SECTIONS[0].id);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.id.replace(/^help-/, "");
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        const first = SECTIONS.find((s) => seen.has(s.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "0px 0px -60% 0px" },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(`help-${s.id}`);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, []);
  return active;
}

function HelpBody({ projectId }: { projectId?: string }) {
  // the demo visitor has no settings page (contracts/p12.md §7.1)
  const isDemo = useIsDemo();
  const corpora = useCorpora(projectId).data?.items ?? [];
  const body: Record<string, React.ReactNode> = {
    query: <QuerySection />,
    counting: <CountingSection />,
    word: <RuleList rules={OVERVIEW_RULES} />,
    import: <ImportSection />,
    annotate: <AnnotateSection />,
    export: <ExportSection />,
    metrics: <MetricsSection />,
    roles: <KvTable rows={ROLE_ROWS} head={["角色", "权限"]} />,
    privacy: (
      <>
        <KvTable rows={PRIVACY_ROWS} />
        {projectId && !isDemo && (
          <Link className="btn s" to={routes.privacy} state={{ back: routes.help(projectId) }}>
            <Icon name="shield" size={14} />
            数据与隐私
          </Link>
        )}
      </>
    ),
    errors: <KvTable rows={ERROR_ROWS} head={["提示", "处理"]} />,
  };
  const active = useActiveSection();
  const [picked, setPicked] = useState<string | null>(null);
  // opened from 说明 of another page: at its section
  const { hash } = useLocation();
  useEffect(() => {
    const id = hash.replace(/^#help-/, "");
    if (!id || !SECTIONS.some((s) => s.id === id)) return;
    setPicked(id);
    document.getElementById(`help-${id}`)?.scrollIntoView?.();
  }, [hash]);
  const current = picked ?? active;
  // the reader scrolling on after a pick hands the highlight back to the observer
  useEffect(() => {
    if (!picked) return;
    const release = () => setPicked(null);
    const events = ["wheel", "touchmove", "keydown"] as const;
    for (const ev of events) window.addEventListener(ev, release, { once: true, passive: true });
    return () => {
      for (const ev of events) window.removeEventListener(ev, release);
    };
  }, [picked]);
  return (
    <div className="help">
      <nav className="help-toc" aria-label="帮助目录">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`#help-${s.id}`} className={current === s.id ? "on" : undefined} aria-current={current === s.id ? "location" : undefined} onClick={() => setPicked(s.id)}>
            {s.title}
          </a>
        ))}
      </nav>
      <div className="help-main">
        <Searchable.Provider value={projectId ? { projectId, corpora } : null}>
          {SECTIONS.map((s) => (
            <section key={s.id} id={`help-${s.id}`} className="card" aria-labelledby={`help-${s.id}-h`}>
              <div className="card-head">
                <h2 id={`help-${s.id}-h`}>{s.title}</h2>
              </div>
              <div className="help-sec">{body[s.id]}</div>
            </section>
          ))}
        </Searchable.Provider>
      </div>
    </div>
  );
}

/** /p/:projectId/help inside the shell. */
export default function Help() {
  const { projectId } = useParams();
  return (
    <>
      <PageHeader title="帮助" />
      <div className="content">
        <HelpBody projectId={projectId} />
      </div>
    </>
  );
}

function lastProject(): string | null {
  try {
    return localStorage.getItem("last-project");
  } catch {
    return null;
  }
}

/** /help: the help of the last opened project; without one, the page alone (no search links). */
export function HelpStandalone() {
  const last = lastProject();
  if (last) return <Navigate to={`/p/${last}/help`} replace />;
  return (
    <div className="help-alone">
      <header className="row">
        <h1 className="grow">帮助</h1>
        <Link className="btn s" to="/">
          课题列表
        </Link>
      </header>
      <HelpBody />
    </div>
  );
}
