import { createContext, useContext } from "react";
import { Link, useNavigate } from "react-router";
import type { CollocateCondition, EvidenceInput, JobKind, JobState, Scope, SearchScope } from "../../api";
import { countedLayers, type SearchLink, searchLink } from "../../features/search/links";
import { COOC_TIP, measureDigits, measureLabel, noLinkTip } from "../../features/stats/measures";
import { useStatResult } from "../../features/stats/useStatJob";
import { useJob } from "../../lib/data";
import { fmt, fmtFixed, fmtValue } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { Empty, JobStateTag, OUTDATED_TEXT, Progress, Tip } from "../common";
import { PinButton } from "../global/evidence";
import { jobKindLabels } from "../global/TaskTray";
import { Icon, type IconName } from "../Icon";
import { jobKindIcon } from "../iconSets";
import { KwicTable as KwicRows, spanOfId } from "./Kwic";

/** Where result cards link to: the project and the session scope. */
export const ResultContext = createContext<{ projectId: string; scope: Scope | null }>({ projectId: "", scope: null });

/** The search of a card row, copied from the statistics row; null: no search lists the same hits. */
export interface RowSearch {
  search_query?: string | null;
  search_scope?: Record<string, unknown>;
}

/** Opens a row's example sentences, in the row's own range when it has one. */
export function useOpenRow() {
  const { projectId, scope } = useContext(ResultContext);
  const navigate = useNavigate();
  return (r: RowSearch, rest?: Pick<SearchLink, "aligned" | "collocate" | "layers">) => {
    if (r.search_query) navigate(`/p/${projectId}/search?${searchLink({ query: r.search_query, scope: (r.search_scope as SearchScope | undefined) ?? scope, ...rest, layers: countedLayers(r.search_query, rest?.layers) })}`);
  };
}

/** Why a card's row (by its item) has no example link: as the statistics page says, or the result is of an older version. */
export function useNoLinkTip(statId: string, rows: RowSearch[]): (item: string) => string | undefined {
  const stat = useStatResult(rows.some((r) => !r.search_query) ? statId : undefined).data;
  return (item) => (!stat ? undefined : stat.outdated ? OUTDATED_TEXT : noLinkTip(stat, item));
}

/** 例句 at the end of a card row. */
export function RowLink({ row, tip, onOpen }: { row: RowSearch; tip?: string; onOpen: () => void }) {
  const button = (
    <button className="back" type="button" disabled={!row.search_query} onClick={onOpen}>
      例句
      <Icon name="right" size={14} />
    </button>
  );
  return !row.search_query && tip ? (
    <Tip title={tip}>
      <span className="tip-host">{button}</span>
    </Tip>
  ) : (
    button
  );
}

/** Props of a row or bar that opens its examples as a whole; without a search it is not clickable. */
function rowButton(r: RowSearch, open: (r: RowSearch) => void, tip?: string) {
  if (!r.search_query) return { title: tip };
  return {
    role: "button",
    tabIndex: 0,
    title: "打开例句",
    style: { cursor: "pointer" },
    onClick: () => open(r),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      open(r);
    },
  };
}

export function Card({
  icon,
  title,
  meta,
  right,
  pin,
  children,
  foot,
  component,
}: {
  icon: IconName;
  title: string;
  meta?: React.ReactNode;
  right?: React.ReactNode;
  pin?: EvidenceInput;
  children: React.ReactNode;
  foot?: React.ReactNode;
  component: string;
}) {
  return (
    <div className="ou" data-component={component}>
      <div className="ou-head">
        <span className="ou-ic">
          <Icon name={icon} />
        </span>
        <span className="ou-title">{title}</span>
        {meta && <span className="ou-meta">{meta}</span>}
        <div className="grow" />
        {right && <span className="ou-meta">{right}</span>}
        {pin && <PinButton input={pin} />}
      </div>
      {children}
      {foot && <div className="ou-foot">{foot}</div>}
    </div>
  );
}

function StatLink({ statId, label = "在统计中打开" }: { statId: string; label?: string }) {
  const { projectId } = useContext(ResultContext);
  return (
    <Link className="btn xs" to={`/p/${projectId}/stats?stat=${encodeURIComponent(statId)}`}>
      <Icon name="external" size={14} />
      {label}
    </Link>
  );
}

function cardPin(component: string, text: string): EvidenceInput {
  return { kind: "text", ref: {}, text, source: `助手 · ${component}` };
}

/* ---------- KwicTable ---------- */
export interface KwicTableProps {
  search_id: string;
  query: string;
  scope_name: string;
  counts: { hits: number; sentences: number; documents: number };
  rows: { hit_id: string; left: string; match: string; right: string; source: string; aligned?: string; score?: number }[];
  total: number;
  /** semantic: search.semantic results (contracts/p10.md §六) — query is the input sentence, rows carry the cosine similarity. */
  mode?: "query" | "semantic";
  /** The conditions the search was run with. */
  match?: "word" | "substring";
  no_cross?: boolean;
  script_variants?: boolean;
}

export function KwicTableCard(p: KwicTableProps) {
  const { projectId, scope } = useContext(ResultContext);
  const semantic = p.mode === "semantic";
  const rows = p.rows ?? [];
  return (
    <Card
      component="KwicTable"
      icon={semantic ? "brain" : "textsearch"}
      title={semantic ? "语义检索" : "KWIC"}
      meta={p.query}
      right={semantic ? `${fmt(rows.length)} 句` : `${fmt(p.counts?.hits ?? p.total)} 命中`}
      foot={
        semantic ? undefined : (
          <Link
            className="btn xs"
            to={`/p/${projectId}/search?${searchLink({ query: p.query, scope, match: p.match, no_cross: p.no_cross, script_variants: p.script_variants, layers: countedLayers(p.query) })}`}
          >
            <Icon name="external" size={14} />
            打开完整结果
          </Link>
        )
      }
    >
      <KwicRows
        compact
        rows={rows.map((r) => ({
          id: r.hit_id,
          left: r.left,
          match: r.match,
          right: r.right,
          span: spanOfId(r.hit_id),
          source: r.source,
          locator: r.score != null ? `相似度 ${fmtValue(r.score, 3)}` : undefined,
          aligned: r.aligned ? [{ language: "", text: r.aligned }] : undefined,
          evidence: {
            kind: "hit",
            ref: { hit_id: r.hit_id, ...(semantic ? {} : { search_query: p.query }), scope: scope ?? undefined },
            text: `${r.left}${r.match}${r.right}`,
            source: `${r.source} · ${p.scope_name}`,
          },
        }))}
      />
      {rows.length === 0 && <Empty icon="searchx" text={semantic ? "没有相近的句子" : "没有命中"} />}
    </Card>
  );
}

/* ---------- FreqChart ---------- */
export interface FreqChartProps {
  stat_id: string;
  title: string;
  unit: string;
  rows: ({ label: string; value: number; per_million?: number } & RowSearch)[];
  top: number;
}

export function FreqChartCard(p: FreqChartProps) {
  const open = useOpenRow();
  // bar length is the value: longest first, whatever order the rows came in
  const rows = [...(p.rows ?? [])].sort((a, b) => b.value - a.value).slice(0, p.top || 10);
  const max = Math.max(...rows.map((r) => r.value), 1);
  const noLink = useNoLinkTip(p.stat_id, rows);
  return (
    <Card
      component="FreqChart"
      icon="chartbar"
      title={p.title || "频次"}
      meta={p.unit}
      right={`前 ${rows.length}${p.rows?.length > rows.length ? ` / ${p.rows.length}` : ""}`}
      pin={cardPin("FreqChart", `${p.title} · ${rows.map((r) => r.label).slice(0, 3).join("、")}`)}
      foot={<StatLink statId={p.stat_id} />}
    >
      <div className="ou-body">
        {rows.length === 0 ? (
          <Empty icon="barchart" text="无结果" />
        ) : (
          <div className="hbars">
            {rows.map((r, i) => {
              const button = rowButton(r, open, noLink(r.label));
              return (
                <div className="hbar" key={i} {...button} style={{ ["--i" as string]: i, ...button.style }}>
                  <span className="lab">{r.label}</span>
                  <span className="track">
                    <i style={{ ["--v" as string]: `${((r.value / max) * 100).toFixed(1)}%` }} />
                  </span>
                  <span className="val">
                    {fmtValue(r.value)}
                    {r.per_million != null ? ` · ${fmtFixed(r.per_million, 3)}` : ""}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}

/* ---------- CollocationTable ---------- */
export interface CollocationTableProps {
  stat_id: string;
  node: string;
  window_left: number;
  window_right: number;
  /** The likelihood or effect size `score` holds. */
  measure: string;
  rows: ({ collocate: string; freq: number; score: number; search_collocate?: Record<string, unknown> } & RowSearch)[];
}

export function CollocationTableCard(p: CollocationTableProps) {
  const open = useOpenRow();
  const noLink = useNoLinkTip(p.stat_id, p.rows ?? []);
  return (
    <Card
      component="CollocationTable"
      icon="chartnetwork"
      title="搭配"
      meta={`${p.node} · 左 ${p.window_left} — 右 ${p.window_right} · ${measureLabel(p.measure)}`}
      right={`${fmt(p.rows?.length ?? 0)} 项`}
      pin={cardPin("CollocationTable", `${p.node} 搭配 · ${(p.rows ?? []).slice(0, 3).map((r) => r.collocate).join("、")}`)}
      foot={<StatLink statId={p.stat_id} />}
    >
      <div className="ou-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
        <table className="tbl mid">
          <thead>
            <tr>
              <th>搭配词</th>
              <th className="r">
                <Tip title={COOC_TIP}>
                  <span className="col-tip">共现</span>
                </Tip>
              </th>
              <th className="r">{measureLabel(p.measure)}</th>
              <th />
            </tr>
          </thead>
          <tbody className="stagger">
            {(p.rows ?? []).map((r, i) => (
              <tr key={i} style={{ ["--i" as string]: i }}>
                <td style={{ fontWeight: 500 }}>{r.collocate}</td>
                <td className="r num">{fmt(r.freq)}</td>
                <td className="r num" style={{ color: "var(--accent)", fontWeight: 600 }}>
                  {fmtFixed(r.score, measureDigits(p.measure))}
                </td>
                <td className="r">
                  <RowLink row={r} tip={noLink(r.collocate)} onOpen={() => open(r, { collocate: r.search_collocate as unknown as CollocateCondition | undefined })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- KeywordTable ---------- */
export interface KeywordTableProps {
  stat_id: string;
  target: string;
  reference: string;
  /** The likelihood or effect size `score` holds. */
  measure: string;
  rows: ({ word: string; target_freq: number; reference_freq: number; score: number } & RowSearch)[];
}

export function KeywordTableCard(p: KeywordTableProps) {
  const open = useOpenRow();
  const noLink = useNoLinkTip(p.stat_id, p.rows ?? []);
  return (
    <Card
      component="KeywordTable"
      icon="chartscatter"
      title="关键词"
      meta={`${p.target} 对 ${p.reference}`}
      right={measureLabel(p.measure)}
      pin={cardPin("KeywordTable", `关键词 · ${(p.rows ?? []).slice(0, 3).map((r) => r.word).join("、")}`)}
      foot={<StatLink statId={p.stat_id} />}
    >
      <div className="ou-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
        <table className="tbl mid">
          <thead>
            <tr>
              <th>词</th>
              <th className="r">目标</th>
              <th className="r">参照</th>
              <th className="r">{measureLabel(p.measure)}</th>
            </tr>
          </thead>
          <tbody className="stagger">
            {(p.rows ?? []).map((r, i) => {
              const button = rowButton(r, open, noLink(r.word));
              return (
                <tr key={i} {...button} style={{ ["--i" as string]: i, ...button.style }}>
                  <td className="mono">{r.word}</td>
                  <td className="r num">{fmt(r.target_freq)}</td>
                  <td className="r num">{fmt(r.reference_freq)}</td>
                  <td className="r num">{fmtFixed(r.score, measureDigits(p.measure))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- DistributionChart ---------- */
export interface DistributionChartProps {
  stat_id: string;
  field: string;
  rows: { bin: string; hits: number; per_million: number }[];
}

export function DistributionChartCard(p: DistributionChartProps) {
  const rows = p.rows ?? [];
  const max = Math.max(...rows.map((r) => r.per_million ?? 0), 1e-9);
  return (
    <Card component="DistributionChart" icon="barchart" title="分布" meta={`${p.field === "position" ? "文档位置" : p.field} · 每百万词`} foot={<StatLink statId={p.stat_id} />}>
      <div className="ou-body">
        <div className="vbars">
          {rows.map((r, i) => (
            <div className="vbar" key={i} style={{ ["--i" as string]: i }} title={`${r.bin} · ${fmt(r.hits)} 命中 · ${fmtFixed(r.per_million ?? 0, 1)} 每百万`}>
              <em>{fmtFixed(r.per_million ?? 0, 1)}</em>
              <i style={{ ["--v" as string]: `${(((r.per_million ?? 0) / max) * 82).toFixed(1)}%` }} />
              <span>{r.bin}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/* ---------- EvidenceCard ---------- */
export interface EvidenceCardProps {
  evidence_id: string;
  text: string;
  source: string;
}

/** Evidence text as stored: the match wrapped in **…**, aligned translations on their own lines. */
function evidenceText(text: string) {
  return String(text ?? "")
    .split("\n")
    .map((line, i) => (
      <div key={i}>{line.split(/\*\*(.+?)\*\*/).map((piece, j) => (j % 2 ? <strong key={j}>{piece}</strong> : piece))}</div>
    ));
}

export function EvidenceCardView(p: EvidenceCardProps) {
  return (
    <Card component="EvidenceCard" icon="basket" title="证据" right="已钉住">
      <div className="ou-body col" style={{ gap: 4 }}>
        <div className="sm" style={{ lineHeight: 1.7 }}>
          {evidenceText(p.text)}
        </div>
        <span className="mono small muted">{p.source}</span>
      </div>
    </Card>
  );
}

/* ---------- JobStatus ---------- */
export interface JobStatusProps {
  job_id: string;
  kind: string;
  state: string;
  progress: { done: number; total: number | null; message: string };
}

export function JobStatusCard(p: JobStatusProps) {
  const { projectId } = useContext(ResultContext);
  const live = useJob(p.job_id, 2000);
  const state = (live.data?.state ?? p.state) as JobState;
  const progress = live.data?.progress ?? p.progress ?? { done: 0, total: null, message: "" };
  return (
    <Card
      component="JobStatus"
      icon={jobKindIcon[p.kind as JobKind] ?? "clock"}
      title={`${jobKindLabels[p.kind] ?? p.kind}任务`}
      meta={`#${p.job_id.slice(0, 8)}`}
      right={<JobStateTag state={state} />}
      foot={
        <Link className="btn xs" to={`/p/${projectId}/jobs?job=${encodeURIComponent(p.job_id)}`}>
          <Icon name="external" size={14} />
          打开任务
        </Link>
      }
    >
      <div className="ou-body col" style={{ gap: 6 }}>
        {/* a bar only while it runs: a queued job shows its place, a finished one its state tag and counts */}
        {state === "running" && <Progress done={progress.done} total={progress.total} state={state} />}
        <div className="row small muted">
          <span className="tnum grow">
            <JobWait job={{ state, queue_ahead: live.data?.queue_ahead }}>{progress.total ? `${fmt(progress.done)} / ${fmt(progress.total)}` : `已处理 ${fmt(progress.done)}`}</JobWait>
          </span>
          <span>{live.data?.error?.message ?? progress.message}</span>
        </div>
      </div>
    </Card>
  );
}

/* ---------- Callout ---------- */
export interface CalloutProps {
  tone: "info" | "warning";
  text: string;
}

export function CalloutView(p: CalloutProps) {
  return (
    <div className={`callout ${p.tone === "warning" ? "warning" : "info"}`} role="note">
      <Icon name={p.tone === "warning" ? "alert" : "info"} size={14} />
      <span>{p.text}</span>
    </div>
  );
}

