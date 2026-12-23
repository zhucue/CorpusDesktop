import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Checkbox, Pagination, Segmented, Select } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { MAX_PAGE_SIZE, api, errorText, type Page, type ResultAction, type SavedItem, type StatListItem, type StatOrigin } from "../../api";
import { Empty, ErrorAlert, Skeleton, Tip } from "../../components/common";
import { JobLine } from "../../components/global/TaskTray";
import { Icon, type IconName } from "../../components/Icon";
import { savedIcon, statIcon } from "../../components/iconSets";
import { PageHeader } from "../../components/shell/AppShell";
import { routes, savedHref } from "../../components/shell/routes";
import { isActiveJob, useMe, useProjectId, useProjectJobs } from "../../lib/data";
import { fitColumns, useWidth, type Fit } from "../../lib/columns";
import { fmtShortTime, fmtTime } from "../../lib/format";
import { useIsDemo } from "../demo/demo";
import type { BatchItemInput } from "../helper/api";
import { RunDialog } from "../helper/RunDialog";
import { useDocumentTitles, type DocumentTitles } from "../search/definition";
import "../settings/settings.css";
import { statRanges } from "../stats/conditions";
import { refreshSaved, useSaved } from "./data";
import { resultName, resultRange } from "./name";
import { NameDialog } from "./NameDialog";
import "./results.css";

const PAGE_SIZE = 50;
const DAY = 86_400_000;
const ORIGINS: Record<StatOrigin, string> = { stats: "统计页", search: "检索页分析", overview: "一词概览", agent: "助手" };

/** One line of either list. */
interface Row {
  kind: SavedItem["kind"];
  id: string;
  icon: IconName;
  name: string;
  saved: boolean;
  outdated?: boolean;
  time: string;
  scope: string;
  summary: string;
  /** Who made or saved it, and where a result comes from. */
  person: string;
  origin?: string;
  actions: ResultAction[];
  to: string;
}

/** 3 项 for 对比, whose rows may be years; the count of the server for the others. */
const statSummary = (s: StatListItem) => {
  const items = s.method === "compare" && (s.params as { items?: unknown[] } | null)?.items;
  return items ? `${items.length} 项` : (s.summary ?? "");
};

const statRow = (projectId: string, s: StatListItem, documents: DocumentTitles): Row => ({
  kind: "stat",
  id: s.id,
  icon: statIcon[s.method],
  name: s.name ?? resultName(s),
  saved: !!s.name,
  outdated: s.outdated,
  time: s.created_at,
  scope: resultRange(s, documents),
  summary: statSummary(s),
  person: s.created_by_name ?? "",
  origin: s.origin ? ORIGINS[s.origin] : "—",
  actions: s.actions ?? [],
  to: routes.stat(projectId, s.id),
});

const savedRow = (projectId: string, s: SavedItem): Row => ({
  kind: s.kind,
  id: s.id,
  icon: s.method ? statIcon[s.method] : savedIcon.query,
  name: s.name,
  saved: true,
  time: s.saved_at,
  scope: s.scope.name,
  summary: s.summary,
  person: s.saved_by_name,
  actions: s.actions,
  to: savedHref(projectId, s),
});

const path = (r: Row) => (r.kind === "query" ? `/queries/${r.id}` : `/stats/${r.id}`);

interface Column extends Fit {
  key: "select" | "time" | "name" | "scope" | "summary" | "person" | "origin" | "actions";
  title?: string;
  /** None: the name takes the rest. */
  width?: number | string;
}

const RECENT: Column[] = [
  { key: "select", width: 44, min: 44 },
  { key: "time", title: "时间", width: 120, min: 120 },
  { key: "name", title: "名称", min: 200 },
  { key: "scope", title: "范围", width: "19%", min: 150, drop: 3 },
  { key: "summary", title: "结果", width: 184, min: 184 },
  { key: "person", title: "发起人", width: 84, min: 84, drop: 2 },
  { key: "origin", title: "来源", width: 96, min: 96, drop: 1 },
  { key: "actions", width: 108, min: 108 },
];
const SAVED: Column[] = RECENT.flatMap((c) => (c.key === "origin" ? [] : c.key === "person" ? [{ ...c, title: "保存人", width: 110, min: 110 }] : [c]));

/** What is ticked for 用桌面助手运行 (contracts/p13-3.md 6.2), across both lists; at most a batch of 50. */
export const BATCH_MAX = 50;
const rowKey = (r: Pick<Row, "kind" | "id">) => `${r.kind}:${r.id}`;
interface Selection {
  picked: Map<string, Row>;
  toggle: (r: Row) => void;
}

function Table({ rows, columns, onName, onDelete, select }: { rows: Row[]; columns: Column[]; onName: (r: Row) => void; onDelete: (r: Row) => void; select?: Selection }) {
  const [ref, width] = useWidth();
  const shown = fitColumns(select ? columns : columns.filter((c) => c.key !== "select"), width);
  const cell = (r: Row, key: Column["key"]) => {
    switch (key) {
      case "select": {
        const on = !!select?.picked.has(rowKey(r));
        const full = (select?.picked.size ?? 0) >= BATCH_MAX;
        return (
          <td key={key}>
            {!r.outdated && (
              <span className="rs-sel">
                <Checkbox checked={on} disabled={!on && full} aria-label={`选择「${r.name}」`} onChange={() => select?.toggle(r)} />
              </span>
            )}
          </td>
        );
      }
      case "time":
        return (
          <td key={key} title={fmtTime(r.time)}>
            {fmtShortTime(r.time)}
          </td>
        );
      case "name":
        return (
          <td key={key}>
            <Link className="rs-name" to={r.to} title={r.name}>
              <Icon name={r.icon} size={14} />
              <span className="ellipsis">{r.name}</span>
              {r.outdated && <span className="tag t-gray">旧版本</span>}
            </Link>
          </td>
        );
      case "actions":
        return (
          <td key={key}>
            <span className="rs-act">
              {r.actions.includes("save") && (
                <button className="btn xs" type="button" onClick={() => onName(r)} aria-label={`${r.saved ? "改名" : "保存"}「${r.name}」`}>
                  {r.saved ? "改名" : "保存"}
                </button>
              )}
              {r.actions.includes("delete") && (
                <Tip title="删除">
                  <button className="btn ghost icon danger" type="button" aria-label={`删除「${r.name}」`} onClick={() => onDelete(r)}>
                    <Icon name="trash" size={14} />
                  </button>
                </Tip>
              )}
            </span>
          </td>
        );
      default:
        return (
          <td key={key} title={r[key]}>
            {r[key]}
          </td>
        );
    }
  };
  return (
    <div className="rs-scroll" ref={ref}>
      <table className="rs-tbl">
        <colgroup>
          {shown.map((c) => (
            <col key={c.key} style={{ width: c.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {shown.map((c) => (
              <th key={c.key}>{c.title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>{shown.map((c) => cell(r, c.key))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The card both lists share: skeleton, why it could not be read with 重试, its rows and pages. */
function List({
  list,
  rows,
  columns,
  empty,
  page,
  onPage,
  select,
}: {
  list: { data?: Page<unknown>; error: unknown; isFetching: boolean; refetch: () => unknown };
  rows: Row[];
  columns: Column[];
  empty: string;
  page: number;
  onPage: (page: number) => void;
  select?: Selection;
}) {
  const projectId = useProjectId();
  const qc = useQueryClient();
  const { modal, message } = App.useApp();
  const [naming, setNaming] = useState<Row | null>(null);
  const remove = useMutation({
    mutationFn: (r: Row) => api.del(path(r)),
    onSuccess: (_, r) => {
      qc.removeQueries({ queryKey: ["stat", r.id] });
      refreshSaved(qc, projectId);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const total = list.data?.total ?? 0;
  // the last row of the last page was deleted
  const beyond = !!list.data && rows.length === 0 && page > 1;
  useEffect(() => {
    if (beyond) onPage(1);
  }, [beyond]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="card">
      <ErrorAlert error={list.error} style={{ margin: 16 }}>
        <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {beyond || (!list.data && !list.error) ? <Skeleton rows={8} /> : list.data && rows.length === 0 ? <Empty icon="clock" text={empty} /> : null}
      {rows.length > 0 && (
        <Table
          rows={rows}
          columns={columns}
          select={select}
          onName={setNaming}
          onDelete={(r) =>
            modal.confirm({
              title: `删除「${r.name}」？`,
              content: "其他成员也将看不到它。",
              okText: "删除",
              cancelText: "取消",
              okButtonProps: { danger: true },
              onOk: () => remove.mutate(r),
            })
          }
        />
      )}
      {total > PAGE_SIZE && (
        <div className="rs-foot">
          <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={total} showSizeChanger={false} onChange={onPage} />
        </div>
      )}
      {naming && (
        <NameDialog
          title={naming.saved ? "改名" : "保存"}
          name={naming.name}
          save={async (name) => {
            await api.patch(path(naming), { name });
            refreshSaved(qc, projectId);
          }}
          onClose={() => setNaming(null)}
        />
      )}
    </section>
  );
}

/** Statistics that are not in the list yet: running, waiting, or failed within a day. */
function Unfinished({ mine }: { mine: boolean }) {
  const projectId = useProjectId();
  const me = useMe();
  const qc = useQueryClient();
  const jobs = useProjectJobs(projectId);
  const stats = (jobs.data?.items ?? []).filter((j) => j.kind === "stats");
  const active = stats.filter(isActiveJob).map((j) => j.id);

  // one that has finished is a result now
  const before = useRef<string[]>([]);
  const key = active.join();
  useEffect(() => {
    if (before.current.some((id) => !active.includes(id))) refreshSaved(qc, projectId);
    before.current = active;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = stats.filter((j) => (isActiveJob(j) || (j.state === "failed" && Date.now() - Date.parse(j.finished_at ?? j.created_at) < DAY)) && (!mine || j.owner_id === me.data?.id));
  if (!shown.length) return null;
  return (
    <section className="card rs-open" aria-label="没完成的统计">
      {shown.map((j) => (
        <JobLine key={j.id} job={j} projectId={projectId} />
      ))}
    </section>
  );
}

function Recent({ mine, select }: { mine: boolean; select?: Selection }) {
  const projectId = useProjectId();
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ["stats-list", projectId, { page, mine }],
    queryFn: () => api.get<Page<StatListItem>>(`/projects/${projectId}/stats`, { page, page_size: PAGE_SIZE, ...(mine ? { mine: 1 } : {}) }),
    placeholderData: keepPreviousData,
    meta: { background: true },
  });
  const items = list.data?.items ?? [];
  const documents = useDocumentTitles(projectId, items.flatMap((s) => statRanges(s).map(([scope]) => scope)));
  return (
    <>
      {page === 1 && <Unfinished mine={mine} />}
      <List
        list={list}
        rows={items.map((s) => statRow(projectId, s, documents))}
        columns={RECENT}
        empty={mine ? "你还没有统计结果" : "还没有统计结果"}
        page={page}
        onPage={setPage}
        select={select}
      />
    </>
  );
}

interface Filter {
  kind?: SavedItem["kind"];
  user?: string;
}

function Saved({ filter, select }: { filter: Filter; select?: Selection }) {
  const projectId = useProjectId();
  const [page, setPage] = useState(1);
  const list = useSaved(projectId, { page, page_size: PAGE_SIZE, ...filter });
  return (
    <List
      list={list}
      rows={(list.data?.items ?? []).map((s) => savedRow(projectId, s))}
      columns={SAVED}
      empty={filter.kind || filter.user ? "没有符合条件的检索与统计" : "还没有保存的检索与统计"}
      page={page}
      onPage={setPage}
      select={select}
    />
  );
}

/** 全部类型 / 检索 / 统计, and who saved it: 我, then the others who saved something. */
function SavedFilter({ value, onChange }: { value: Filter; onChange: (f: Filter) => void }) {
  const me = useMe();
  const all = useSaved(useProjectId(), { page_size: MAX_PAGE_SIZE });
  const others = new Map((all.data?.items ?? []).filter((s) => s.saved_by !== me.data?.id).map((s) => [s.saved_by, s.saved_by_name]));
  return (
    <>
      <Select
        size="small"
        aria-label="类型"
        style={{ width: 108 }}
        value={value.kind ?? ""}
        options={[
          { value: "", label: "全部类型" },
          { value: "query", label: "检索" },
          { value: "stat", label: "统计" },
        ]}
        onChange={(v) => onChange({ ...value, kind: (v || undefined) as Filter["kind"] })}
      />
      <Select
        size="small"
        aria-label="保存人"
        style={{ width: 128 }}
        popupMatchSelectWidth={false}
        value={value.user ?? ""}
        options={[{ value: "", label: "全部成员" }, ...(me.data ? [{ value: me.data.id, label: "我" }] : []), ...[...others].map(([id, name]) => ({ value: id, label: name }))]}
        onChange={(v) => onChange({ ...value, user: v || undefined })}
      />
    </>
  );
}

const TABS = [
  ["recent", "最近结果"],
  ["saved", "保存的"],
] as const;

/** 最近结果 and 保存的 (contracts/p16.md 4.5): every statistic of the project, and what its members saved. */
export default function Results() {
  const [params, setParams] = useSearchParams();
  const isDemo = useIsDemo();
  const tab = params.get("tab") === "saved" ? "saved" : "recent";
  const [mine, setMine] = useState(false);
  const [filter, setFilter] = useState<Filter>({});
  const projectId = useProjectId();
  const [picked, setPicked] = useState<Map<string, Row>>(new Map());
  const [running, setRunning] = useState<BatchItemInput[] | null>(null);
  // demo visitors cannot run the desktop helper (contracts/p13-3.md 6.2)
  const select: Selection | undefined = isDemo
    ? undefined
    : {
        picked,
        toggle: (r) =>
          setPicked((m) => {
            const next = new Map(m);
            if (next.has(rowKey(r))) next.delete(rowKey(r));
            else if (next.size < BATCH_MAX) next.set(rowKey(r), r);
            return next;
          }),
      };
  const run = () => setRunning([...picked.values()].map((r): BatchItemInput => (r.kind === "query" ? { saved_query_id: r.id } : { stat_id: r.id })));
  return (
    <>
      <PageHeader title="最近结果" />
      <div className="content">
        <div className="rs-bar">
          <div className="set-tabs" role="tablist" aria-label="最近结果">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams(k === "saved" ? { tab: k } : {}, { replace: true })}>
                {label}
              </button>
            ))}
          </div>
          {/* demo visitors share one account and save nothing */}
          {!isDemo &&
            (tab === "saved" ? (
              <SavedFilter value={filter} onChange={setFilter} />
            ) : (
              <Segmented
                size="small"
                value={mine ? "mine" : "all"}
                onChange={(v) => setMine(v === "mine")}
                options={[
                  { value: "mine", label: "我的" },
                  { value: "all", label: "全部" },
                ]}
              />
            ))}
        </div>
        {picked.size > 0 && (
          <div className="rs-picked" role="region" aria-label="已选">
            <span className="tnum">已选 {picked.size} 项</span>
            <button className="btn s p" type="button" onClick={run}>
              <Icon name="monitor" size={14} />
              用桌面助手运行
            </button>
            <button className="btn s ghost" type="button" onClick={() => setPicked(new Map())}>
              清除
            </button>
          </div>
        )}
        {/* another filter starts from the first page */}
        {tab === "saved" ? <Saved key={`${filter.kind}:${filter.user}`} filter={filter} select={select} /> : <Recent key={String(mine)} mine={mine} select={select} />}
      </div>
      {running && (
        <RunDialog
          projectId={projectId}
          items={running}
          onClose={() => {
            setRunning(null);
          }}
        />
      )}
    </>
  );
}
