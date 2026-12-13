import { App } from "antd";
import { createContext, useContext } from "react";
import { Link } from "react-router";
import { api, errorText, type ExcerptInput, type JobKind, type JobState, type Scope, type SearchDefinition, type SearchOrder, type StatRow } from "../../api";
import { useSearchText } from "../../features/search/definition";
import { searchTo, useOpenSearch } from "../../features/search/links";
import { rowLabel } from "../../features/stats/columns";
import { COOC_TIP, distributionBy, KEYWORD_ORDER, measureDigits, measureLabel, NO_DOCUMENT_CHART, NO_SEARCH } from "../../features/stats/measures";
import { useAllRows, useStatResult } from "../../features/stats/useStatJob";
import { useJob } from "../../lib/data";
import { fmt, fmtFixed, fmtValue } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { barColors } from "../../theme/chartColors";
import { useChartColors } from "../../theme/theme";
import { Empty, JobStateTag, OUTDATED_TEXT, Progress, Tip } from "../common";
import { InsertButton } from "../global/excerpts";
import { InsertFigure } from "../global/InsertFigure";
import { rowInput, useTableTitle } from "../global/tableTitle";
import { jobKindLabels } from "../global/TaskTray";
import { Icon, type IconName } from "../Icon";
import { jobKindIcon } from "../iconSets";
import { routes } from "../shell/routes";
import { KwicTable as KwicRows, spanOfId } from "./Kwic";
import { ChartExport } from "./paper/ChartExport";

/** Where result cards link to: the project and the session scope. */
export const ResultContext = createContext<{ projectId: string; scope: Scope | null }>({ projectId: "", scope: null });

/** A row of a card with its key in the result; cards of before have none. */
export interface RowKey {
  key?: string;
}

/** Opens the example sentences of a row: the search is the one the result has for it (近义词对比: one for A, one for B). */
export function useOpenRow(statId: string): (r: RowKey, side?: "search" | "search_b") => void {
  const { projectId } = useContext(ResultContext);
  const { message } = App.useApp();
  const openSearch = useOpenSearch(projectId);
  return async (r, side = "search") => {
    try {
      const { [side]: search } = await api.get<Pick<StatRow, "search" | "search_b">>(`/stats/${statId}/rows/search`, { key: r.key });
      if (search) openSearch(search);
      else message.info(NO_SEARCH);
    } catch (e) {
      message.error(errorText(e));
    }
  };
}

/** 前 20 项，共 37 项: how many of the result's rows the card shows. `total` is missing on cards of before. */
const rowsShown = (shown: number, total: number | undefined) => (total != null && total > shown ? `前 ${fmt(shown)} 项，共 ${fmt(total)} 项` : `${fmt(shown)} 项`);

/** 例句 at the end of a card row. */
export function RowLink({ row, open }: { row: RowKey; open: (r: RowKey) => void }) {
  const button = (
    <button className="back" type="button" disabled={!row.key} onClick={() => open(row)}>
      例句
      <Icon name="right" size={14} />
    </button>
  );
  return row.key ? (
    button
  ) : (
    <Tip title={OUTDATED_TEXT}>
      <span className="tip-host">{button}</span>
    </Tip>
  );
}

/** 插入 of the rows of a card: a table of that row, with the columns of the result's page. `narrow`: the icon alone. */
export function useRowInsert(statId: string, narrow?: boolean): (r: RowKey, label: string) => React.ReactNode {
  const { projectId } = useContext(ResultContext);
  const { data } = useStatResult(statId || null);
  const stat = data?.outdated ? undefined : data;
  const title = useTableTitle(projectId, stat);
  return (r, label) =>
    stat && r.key ? (
      <InsertButton label={!narrow} input={rowInput(stat, { key: r.key, values: {} }, { title, label })} />
    ) : (
      (data?.outdated || !r.key) && <InsertButton label={!narrow} off={OUTDATED_TEXT} input={{ kind: "text", ref: {}, text: label, source: "" }} />
    );
}

/** Props of a row or bar that opens its examples as a whole. */
export function rowButton(r: RowKey, open: (r: RowKey) => void) {
  if (!r.key) return { title: OUTDATED_TEXT };
  return {
    role: "button",
    tabIndex: 0,
    title: "打开例句",
    style: { cursor: "pointer" },
    onClick: () => open(r),
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key !== "Enter" && e.key !== " ") || e.target !== e.currentTarget) return;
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
  insert,
  children,
  foot,
  component,
}: {
  icon: IconName;
  title: string;
  meta?: React.ReactNode;
  right?: React.ReactNode;
  /** 插入 of a card that shows one sentence. */
  insert?: ExcerptInput;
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
        {(right || insert) && (
          <span className="ou-end">
            {right && <span className="ou-count">{right}</span>}
            {insert && <InsertButton label input={insert} />}
          </span>
        )}
        <span className="ou-title">{title}</span>
        {meta && <span className="ou-meta">{meta}</span>}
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

/** 插入图 and 导出图表 ▾ of a card with a chart: drawn from the result itself, not from the numbers written on the card.
 * `rows`: the ones it shows of them, where it does not show all. */
export function CardChartTools({ statId, rows }: { statId: string; rows?: RowKey[] }) {
  const { projectId } = useContext(ResultContext);
  const first = useStatResult(statId || null);
  const { data: stat, error } = useAllRows(first.data);
  const failed = first.error ?? error;
  const off =
    rows?.some((r) => !r.key) || stat?.outdated
      ? OUTDATED_TEXT
      : failed
        ? errorText(failed)
        : !stat
          ? "正在读取结果"
          : stat.method === "distribution" && (stat.params as { by?: string }).by === "document"
            ? NO_DOCUMENT_CHART
            : rows?.some((r) => !stat.rows.some((x) => x.key === r.key))
              ? `卡中有的行不在结果的前 ${fmt(stat.rows.length)} 项里`
              : null;
  const shown = rows?.map((r) => r.key ?? "");
  return (
    <>
      <InsertFigure stat={stat} off={off} small rows={shown} />
      <ChartExport stat={stat} projectId={projectId} off={off} small rows={shown} />
    </>
  );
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
  /** The search as corpus.search returned it, with its own range; cards of before have none. */
  definition?: Record<string, unknown>;
  index_version?: string;
  /** Of the rows, as in the search; left out by cards of before. */
  order?: SearchOrder;
}

/** Hits of a search of the assistant: opening all of them and inserting one go back to that very search. */
export function KwicTableCard(p: KwicTableProps) {
  const { projectId } = useContext(ResultContext);
  const semantic = p.mode === "semantic";
  const rows = p.rows ?? [];
  const given = p.definition as SearchDefinition | undefined;
  const definition = !semantic && given?.query && given.scope ? given : undefined;
  const search = definition && { definition, ...(p.search_id ? { search_id: p.search_id } : {}), ...(p.index_version ? { index_version: p.index_version } : {}) };
  const text = useSearchText(projectId, definition, p.order?.sample);
  const off = semantic || definition ? undefined : OUTDATED_TEXT;
  return (
    <Card
      component="KwicTable"
      icon={semantic ? "brain" : "textsearch"}
      title={semantic ? "语义检索" : "KWIC"}
      meta={
        <span title={text || undefined}>
          {p.query}
          {definition && <span className="ou-cond">{text.slice(definition.query.length)}</span>}
        </span>
      }
      right={semantic ? `${fmt(rows.length)} 句` : `${fmt(p.counts?.hits ?? p.total)} 命中`}
      foot={
        semantic ? undefined : definition ? (
          <Link className="btn xs" {...searchTo(projectId, definition, p.order)}>
            <Icon name="external" size={14} />
            打开完整结果
          </Link>
        ) : (
          <Tip title={off}>
            <span className="tip-host">
              <button className="btn xs" type="button" disabled>
                <Icon name="external" size={14} />
                打开完整结果
              </button>
            </span>
          </Tip>
        )
      }
    >
      <KwicRows
        compact
        wrap={semantic}
        rows={rows.map((r) => ({
          id: r.hit_id,
          left: r.left,
          match: r.match,
          right: r.right,
          span: spanOfId(r.hit_id),
          source: r.source,
          to: routes.findDocument(projectId, r.hit_id.split(":")[0], { at: spanOfId(r.hit_id) }),
          locator: r.score != null ? `相似度 ${fmtValue(r.score, 3)}` : undefined,
          aligned: r.aligned ? [{ language: "", text: r.aligned }] : undefined,
          actionsOff: off,
          excerpt: { kind: "example", ref: { hit_id: r.hit_id, ...(search ? { search } : {}) }, text: `${r.left}${r.match}${r.right}` },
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
  rows: ({ label: string; value: number; per_million?: number } & RowKey)[];
  top: number;
  /** Rows of the whole result. */
  total?: number;
}

export function FreqChartCard(p: FreqChartProps) {
  const open = useOpenRow(p.stat_id);
  const insert = useRowInsert(p.stat_id, true);
  // bar length is the value: longest first, whatever order the rows came in
  const rows = [...(p.rows ?? [])].sort((a, b) => b.value - a.value).slice(0, p.top || 10);
  const max = Math.max(...rows.map((r) => r.value), 1);
  const colors = barColors(useChartColors(), rows.map((r) => r.value));
  return (
    <Card
      component="FreqChart"
      icon="chartbar"
      title={p.title || "频次"}
      meta={p.unit}
      right={p.total == null ? `前 ${fmt(rows.length)} 项` : rowsShown(rows.length, p.total)}
      foot={
        <>
          <StatLink statId={p.stat_id} />
          <CardChartTools statId={p.stat_id} rows={rows} />
        </>
      }
    >
      <div className="ou-body">
        {rows.length === 0 ? (
          <Empty icon="barchart" text="无结果" />
        ) : (
          <div className="hbars">
            {rows.map((r, i) => {
              const button = rowButton(r, open);
              return (
                <div className="hbar" key={i} {...button} style={{ ["--i" as string]: i, ...button.style }}>
                  <span className="lab" title={r.label}>
                    {r.label}
                  </span>
                  <span className="track">
                    <i style={{ ["--v" as string]: `${((r.value / max) * 100).toFixed(1)}%`, background: colors[i] }} />
                  </span>
                  <span className="val">
                    {fmtValue(r.value)}
                    {r.per_million != null ? ` · ${fmtFixed(r.per_million, 3)}` : ""}
                  </span>
                  <span className="ins">{insert(r, r.label)}</span>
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
  rows: ({ collocate: string; freq: number; score: number } & RowKey)[];
  /** Rows of the whole result. */
  total?: number;
}

export function CollocationTableCard(p: CollocationTableProps) {
  const open = useOpenRow(p.stat_id);
  const insert = useRowInsert(p.stat_id);
  return (
    <Card
      component="CollocationTable"
      icon="chartnetwork"
      title="搭配"
      meta={
        <>
          {p.node} · 左 {p.window_left} — 右 {p.window_right} · <span className="ou-cond nowrap">{KEYWORD_ORDER.likelihood}</span>
        </>
      }
      right={rowsShown(p.rows?.length ?? 0, p.total)}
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
                <td className="r acts">
                  <RowLink row={r} open={open} />
                  {insert(r, r.collocate)}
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
  rows: ({ word: string; target_freq: number; reference_freq: number; score: number } & RowKey)[];
  /** Rows of the whole result. */
  total?: number;
}

export function KeywordTableCard(p: KeywordTableProps) {
  const open = useOpenRow(p.stat_id);
  const insert = useRowInsert(p.stat_id);
  const order = KEYWORD_ORDER[String(useStatResult(p.stat_id).data?.params.sort)];
  return (
    <Card
      component="KeywordTable"
      icon="chartscatter"
      title="关键词"
      meta={
        <>
          {p.target} 对 {p.reference}
          {order && (
            <>
              {" · "}
              <span className="ou-cond nowrap">{order}</span>
            </>
          )}
        </>
      }
      right={rowsShown(p.rows?.length ?? 0, p.total)}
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
              <th />
            </tr>
          </thead>
          <tbody className="stagger">
            {(p.rows ?? []).map((r, i) => {
              const button = rowButton(r, open);
              return (
                <tr key={i} {...button} style={{ ["--i" as string]: i, ...button.style }}>
                  <td className="mono">{r.word}</td>
                  <td className="r num">{fmt(r.target_freq)}</td>
                  <td className="r num">{fmt(r.reference_freq)}</td>
                  <td className="r num">{fmtFixed(r.score, measureDigits(p.measure))}</td>
                  <td className="r acts">{insert(r, r.word)}</td>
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
  const insert = useRowInsert(p.stat_id, true);
  // the bars are written without their keys: found by their names in the result
  const stat = useAllRows(useStatResult(p.stat_id || null).data).data;
  const keys = new Map(stat?.rows.map((r) => [rowLabel(stat, r), r.key]));
  const max = Math.max(...rows.map((r) => r.per_million ?? 0), 1e-9);
  const colors = barColors(useChartColors(), rows.map((r) => r.per_million ?? 0));
  return (
    <Card
      component="DistributionChart"
      icon="barchart"
      title="分布"
      meta={`${distributionBy(p.field)} · 每百万词`}
      foot={
        <>
          <StatLink statId={p.stat_id} />
          <CardChartTools statId={p.stat_id} />
        </>
      }
    >
      <div className="ou-body">
        <div className="hbars dist">
          {rows.map((r, i) => (
            <div className="hbar" key={i} style={{ ["--i" as string]: i }} title={`${r.bin} · ${fmt(r.hits)} 命中 · ${fmtFixed(r.per_million ?? 0, 1)} 每百万`}>
              <span className="lab">{r.bin}</span>
              <span className="track">
                <i style={{ ["--v" as string]: `${(((r.per_million ?? 0) / max) * 100).toFixed(1)}%`, background: colors[i] }} />
              </span>
              <span className="val">{fmtFixed(r.per_million ?? 0, 1)}</span>
              <span className="ins">{keys.has(r.bin) && insert({ key: keys.get(r.bin) }, r.bin)}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/* ---------- ExcerptCard ---------- */
export interface ExcerptCardProps {
  text: string;
  source: string;
}

/** The text of an item as stored: the match wrapped in **…**, aligned translations on their own lines. */
function excerptText(text: string) {
  return String(text ?? "")
    .split("\n")
    .map((line, i) => (
      <div key={i}>{line.split(/\*\*(.+?)\*\*/).map((piece, j) => (j % 2 ? <strong key={j}>{piece}</strong> : piece))}</div>
    ));
}

/** An item the assistant has put into 摘录; in conversations of before it is an EvidenceCard. */
export function ExcerptCardView(p: ExcerptCardProps) {
  return (
    <Card component="ExcerptCard" icon="filetext" title="摘录" right="已加入">
      <div className="ou-body col" style={{ gap: 4 }}>
        <div className="sm" style={{ lineHeight: 1.7 }}>
          {excerptText(p.text)}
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
  progress: { done: number; total?: number | null; message: string };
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
        {state === "running" && <Progress done={progress.done} total={progress.total ?? null} state={state} />}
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

