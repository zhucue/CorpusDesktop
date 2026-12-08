import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Segmented, Switch, Table } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, codeBeside, errorText, type Job, type Page, type User } from "../../api";
import { Empty, ErrorAlert, JobStateTag, Progress, RelTime, Sparkline, Tip } from "../../components/common";
import { hasDownload, jobDuration, jobKindLabels, progressText } from "../../components/global/TaskTray";
import { queueText } from "../../lib/jobWait";
import { Icon, type IconName } from "../../components/Icon";
import { jobKindIcon, jobStateIcon } from "../../components/iconSets";
import { PageHeader } from "../../components/shell/AppShell";
import { canEdit, isActiveJob, useJob, useMe, useProject, useProjectId } from "../../lib/data";
import { JobDownloadLink } from "../../lib/download";
import { DemoGuard } from "../demo/demo";
import { fmt, fmtDuration, fmtTime } from "../../lib/format";
import "./jobs.css";

const PAGE_SIZE = 50;
export type JobFilter = "all" | "running" | "failed" | "mine";
type Act = "cancel" | "retry";

export function filterJobs(items: Job[], filter: JobFilter, meId: string | undefined): Job[] {
  // 运行中 lists running jobs only, as its summary count does; queued ones have their own count
  if (filter === "running") return items.filter((j) => j.state === "running");
  if (filter === "failed") return items.filter((j) => j.state === "failed");
  if (filter === "mine") return items.filter((j) => !!meId && j.owner_id === meId);
  return items;
}

/** Cancel / retry: the creator, project owners and editors; platform admins for built-in corpus jobs. */
export function canManageJob(j: Job, me: User | undefined, projectEditable: boolean): boolean {
  if (!me) return false;
  if (j.owner_id && j.owner_id === me.id) return true;
  return j.project_id ? projectEditable : me.is_admin;
}

const canCancel = (j: Job, manage: boolean) => manage && isActiveJob(j);
const canRetry = (j: Job, manage: boolean) => manage && (j.state === "failed" || j.state === "cancelled");
const hasActions = (j: Job, manage: boolean) => canCancel(j, manage) || canRetry(j, manage) || hasDownload(j);

function Actions({ job, manage, onAct, pending }: { job: Job; manage: boolean; onAct: (a: Act) => void; pending: boolean }) {
  return (
    <span className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
      {canCancel(job, manage) && (
        <button className="btn xs" type="button" disabled={pending} onClick={() => onAct("cancel")}>
          取消
        </button>
      )}
      {canRetry(job, manage) && (
        <button className="btn xs" type="button" disabled={pending} onClick={() => onAct("retry")}>
          <Icon name="retry" size={14} />
          重试
        </button>
      )}
      {hasDownload(job) && (
        <DemoGuard action="export">
          <JobDownloadLink className="btn xs" jobId={job.id} filename={job.result?.filename}>
            <Icon name="download" size={14} />
            下载
          </JobDownloadLink>
        </DemoGuard>
      )}
    </span>
  );
}

function resultText(j: Job): React.ReactNode {
  if (!j.result) return null;
  if (j.kind === "export" || typeof j.result.filename === "string") return j.result.rows != null ? `${j.result.filename ?? ""} · ${fmt(j.result.rows)} 行` : (j.result.filename ?? "");
  if (j.kind === "import" && j.result.documents != null) return `${fmt(Number(j.result.documents))} 篇 · ${fmt(Number(j.result.sentences ?? 0))} 句 · ${fmt(Number(j.result.tokens ?? 0))} 词`;
  if (j.kind === "index" && j.result.documents != null) return `${fmt(Number(j.result.documents))} 篇 · ${fmt(Number(j.result.tokens ?? 0))} 词`;
  if (j.kind === "kb_extract") return `新增 ${fmt(Number(j.result.created ?? 0))} 条草稿，跳过 ${fmt(Number(j.result.skipped ?? 0))} 条`;
  if (j.kind === "stats" && j.result.stat_id) return <Link to={`/p/${j.project_id}/stats?stat=${j.result.stat_id}`} onClick={(e) => e.stopPropagation()}>查看结果</Link>;
  return null;
}

/** A failed job's code, shown only beside a message that is not Chinese (an upstream one). */
function ErrCode({ job }: { job: Job }) {
  const code = job.error ? codeBeside(job.error.message, job.error.code) : null;
  return code ? <span className="err-code">{code}</span> : null;
}

function Inspector({ id, projectId, manage, onAct, onClose, pending }: { id: string; projectId: string; manage: (j: Job) => boolean; onAct: (job: Job, a: Act) => void; onClose: () => void; pending: boolean }) {
  const job = useJob(id, 2000);
  const hist = useRef<number[]>([]);
  useEffect(() => {
    hist.current = [];
  }, [id]);
  const j = job.data;
  if (j && isActiveJob(j) && hist.current[hist.current.length - 1] !== j.progress.done) hist.current = [...hist.current, j.progress.done].slice(-12);
  const speed = hist.current.map((v, i, a) => (i ? v - a[i - 1] : 0)).slice(1);
  return (
    <aside className="inspector" aria-label="任务详情">
      <div className="card-head">
        <h2 className="sec-title grow">任务详情</h2>
        <span className="mono small muted">#{id.slice(0, 8)}</span>
        <button className="btn ghost icon xs" type="button" aria-label="关闭任务详情" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <ErrorAlert error={job.error} style={{ margin: 16 }} />
      {j && (
        <>
          <div className="insp-body">
            <div className="row">
              <span className="jtype">
                <span className="ji">
                  <Icon name={jobKindIcon[j.kind] ?? "clock"} />
                </span>
                {jobKindLabels[j.kind] ?? j.kind}
              </span>
              {j.project_id === null && <span className="tag t-gray">内置</span>}
              <div className="grow" />
              <JobStateTag state={j.state} />
            </div>
            {/* a bar only while running: a queued job has no progress yet */}
            {j.state === "running" && <Progress done={j.progress.done} total={j.progress.total} state={j.state} />}
            <div className="row small muted">
              <span className="tnum grow">{progressText(j)}</span>
              {isActiveJob(j) && j.progress.total ? <span className="num">{Math.round((j.progress.done / j.progress.total) * 100)}%</span> : null}
            </div>
            {j.error && (
              <div className="alert err">
                <Icon name="alert" size={14} />
                <span>
                  {j.error.message}
                  <ErrCode job={j} />
                </span>
              </div>
            )}
          </div>
          <div className="insp-body">
            <dl className="kv">
              <dt>编号</dt>
              <dd className="mono">{j.id}</dd>
              {j.summary && (
                <>
                  <dt>对象与参数</dt>
                  <dd>{j.summary}</dd>
                </>
              )}
              {j.owner_email && (
                <>
                  <dt>发起人</dt>
                  <dd>{j.owner_email}</dd>
                </>
              )}
              {j.progress.message && (
                <>
                  <dt>当前</dt>
                  <dd>{j.progress.message}</dd>
                </>
              )}
              <dt>开始</dt>
              <dd className="mono">{fmtTime(j.created_at)}</dd>
              {j.finished_at && (
                <>
                  <dt>结束</dt>
                  <dd className="mono">{fmtTime(j.finished_at)}</dd>
                  <dt>用时</dt>
                  <dd className="mono">{fmtDuration(Date.parse(j.finished_at) - Date.parse(j.created_at))}</dd>
                </>
              )}
              {(j.kind === "export" || j.kind === "kb_extract" || typeof j.result?.filename === "string") && j.result && (
                <>
                  <dt>产物</dt>
                  <dd>{resultText(j)}</dd>
                </>
              )}
              {j.kind === "stats" && j.result?.stat_id && (
                <>
                  <dt>结果</dt>
                  <dd>
                    <Link to={`/p/${projectId}/stats?stat=${j.result.stat_id}`}>打开统计结果</Link>
                  </dd>
                </>
              )}
            </dl>
            {isActiveJob(j) && speed.length > 1 && (
              <div className="row">
                <span className="small muted grow">处理速度</span>
                <Sparkline values={speed} w={120} h={24} label="处理速度" />
              </div>
            )}
          </div>
          {hasActions(j, manage(j)) && (
            <div className="insp-foot">
              <Actions job={j} manage={manage(j)} pending={pending} onAct={(a) => onAct(j, a)} />
            </div>
          )}
        </>
      )}
    </aside>
  );
}

export default function Jobs() {
  const projectId = useProjectId();
  const project = useProject();
  const me = useMe();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<JobFilter>("all");
  const [builtinOn, setBuiltinOn] = useState(false);
  const isAdmin = !!me.data?.is_admin;
  const builtin = isAdmin && builtinOn;
  const editable = canEdit(project.data);
  const manage = (j: Job) => canManageJob(j, me.data, editable);
  const selected = params.get("job");
  const jobs = useQuery({
    queryKey: builtin ? ["jobs", "builtin", "page", page] : ["jobs", projectId, "page", page],
    queryFn: () =>
      builtin
        ? api.get<Page<Job>>("/jobs", { builtin: 1, page, page_size: PAGE_SIZE })
        : api.get<Page<Job>>(`/projects/${projectId}/jobs`, { page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some(isActiveJob) ? 2000 : false),
    meta: { background: true },
  });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: Act }) => api.post<Job>(`/jobs/${id}/${action}`),
    onSuccess: (j, v) => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      qc.invalidateQueries({ queryKey: ["job"] });
      qc.invalidateQueries({ queryKey: ["corpora", projectId] });
      if (v.action === "retry") setParams({ job: j.id });
    },
    onError: (e) => message.error(errorText(e)),
  });

  const all = jobs.data?.items ?? [];
  const today = new Date().toDateString();
  const sums: [string, number, IconName, string][] = [
    ["运行中", all.filter((j) => j.state === "running").length, jobStateIcon.running, "t-run"],
    ["排队", all.filter((j) => j.state === "queued").length, jobStateIcon.queued, "t-gray"],
    ["失败", all.filter((j) => j.state === "failed").length, jobStateIcon.failed, "t-err"],
    ["今日完成", all.filter((j) => j.state === "succeeded" && j.finished_at && new Date(j.finished_at).toDateString() === today).length, jobStateIcon.succeeded, "t-ok"],
  ];
  const shown = filterJobs(all, filter, me.data?.id);

  return (
    <>
      <PageHeader
        title="任务"
        crumbs={1}
        busy={all.some(isActiveJob)}
        actions={
          <>
            {isAdmin && (
              <label className="row small" style={{ gap: 6, cursor: "pointer" }}>
                <Switch
                  size="small"
                  checked={builtinOn}
                  onChange={(v) => {
                    setBuiltinOn(v);
                    setPage(1);
                  }}
                />
                内置语料任务
              </label>
            )}
            <Segmented<JobFilter>
              size="small"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "全部" },
                { value: "running", label: "运行中" },
                { value: "failed", label: "失败" },
                { value: "mine", label: "我发起的" },
              ]}
            />
          </>
        }
      />
      <div className="content">
        <section className="grid-4" aria-label="概况">
          {sums.map(([label, n, icon, cls]) => (
            <div className="card sumcard" key={label}>
              <span className={`si tag ${cls}`}>
                <Icon name={icon} />
              </span>
              <div>
                <div className="stat-label">{label}</div>
                <div className="count">{fmt(n)}</div>
              </div>
            </div>
          ))}
        </section>
        {/* the detail inspector slides in over the table only (app.css .insp-host) */}
        <div className="insp-host">
          <section className="card" style={{ minWidth: 0 }}>
            <ErrorAlert error={jobs.error} style={{ margin: 16 }} />
            <Table<Job>
              className="jobs"
              rowKey="id"
              // fits a 1280 px window without scrolling (table ≈ 990 px); 对象与参数 takes the rest
              scroll={{ x: 940 }}
              loading={jobs.isPending}
              dataSource={shown}
              locale={{ emptyText: <Empty icon="inbox" text={builtin ? "暂无内置语料任务" : "暂无任务"} /> }}
              rowClassName={(j) => (j.id === selected ? "ant-table-row-selected" : "")}
              onRow={(j) => ({ onClick: () => setParams({ job: j.id }), style: { cursor: "pointer" } })}
              expandable={{
                showExpandColumn: false,
                expandedRowKeys: shown.filter((j) => j.state === "failed" && j.error).map((j) => j.id),
                expandedRowRender: (j) => (
                  <div className="err-line">
                    <Icon name="alert" size={14} />
                    {j.error?.message}
                    <ErrCode job={j} />
                  </div>
                ),
              }}
              pagination={{ current: page, pageSize: PAGE_SIZE, total: jobs.data?.total ?? 0, showSizeChanger: false, onChange: setPage, hideOnSinglePage: true }}
              columns={[
                {
                  title: "类型",
                  width: 130,
                  render: (_, j) => (
                    <span className="jtype">
                      <span className="ji">
                        <Icon name={jobKindIcon[j.kind] ?? "clock"} />
                      </span>
                      <span className="jt-name">
                        {jobKindLabels[j.kind] ?? j.kind}
                        <span className="mono small muted">#{j.id.slice(0, 8)}</span>
                      </span>
                    </span>
                  ),
                },
                {
                  title: "对象与参数",
                  ellipsis: { showTitle: false },
                  render: (_, j) =>
                    j.summary ? (
                      <Tip title={j.summary}>
                        <span className="jsum">{j.summary}</span>
                      </Tip>
                    ) : null,
                },
                { title: "状态", width: 96, render: (_, j) => <JobStateTag state={j.state} /> },
                {
                  title: "进度",
                  width: 200,
                  render: (_, j) => {
                    // a bar only while running (a queued job has no progress yet); a finished job shows its result and time (状态 already says 已完成)
                    if (j.state === "succeeded") {
                      const r = resultText(j);
                      const d = jobDuration(j);
                      return (
                        <div className="jprog">
                          <div className="row done">
                            {r && <span className="ellipsis">{r}</span>}
                            {r && d && <span aria-hidden="true">·</span>}
                            {d && <span className="tnum">{d}</span>}
                          </div>
                        </div>
                      );
                    }
                    // 状态 already says 已取消
                    if (j.state === "cancelled") return null;
                    // queued: only the place (状态 says 排队中); the tray keeps its full text
                    const text = j.state === "queued" ? queueText(j) : j.state === "running" && j.progress.message ? `${j.progress.message} · ${progressText(j)}` : progressText(j);
                    return (
                      <div className="jprog">
                        {j.state === "running" && <Progress done={j.progress.done} total={j.progress.total} state={j.state} />}
                        <div className="row">
                          <span className="tnum ellipsis">{text}</span>
                          {isActiveJob(j) && j.progress.total ? <span className="num">{Math.round((j.progress.done / j.progress.total) * 100)}%</span> : null}
                        </div>
                      </div>
                    );
                  },
                },
                {
                  title: "发起人",
                  width: 120,
                  ellipsis: { showTitle: false },
                  render: (_, j) =>
                    j.owner_email ? (
                      <Tip title={j.owner_email}>
                        <span className="small">{j.owner_id && j.owner_id === me.data?.id ? "我" : j.owner_email}</span>
                      </Tip>
                    ) : null,
                },
                // 104: room for a date (2026/10/28) once a job is 30 days old
                { title: "开始", width: 104, render: (_, j) => <RelTime at={j.created_at} /> },
                // one action at most (取消 / 重试 / 下载), and only while a row has one; not fixed: a fixed column covered 开始
                ...(shown.some((j) => hasActions(j, manage(j)))
                  ? [{ title: "", width: 92, render: (_: unknown, j: Job) => <Actions job={j} manage={manage(j)} pending={act.isPending} onAct={(a) => act.mutate({ id: j.id, action: a })} /> }]
                  : []),
              ]}
            />
          </section>
          {selected && <Inspector id={selected} projectId={projectId} manage={manage} pending={act.isPending} onAct={(j, a) => act.mutate({ id: j.id, action: a })} onClose={() => setParams({})} />}
        </div>
      </div>
    </>
  );
}
