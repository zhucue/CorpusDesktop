import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { App, Tooltip } from "antd";
import { useEffect, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router";
import type { Job } from "../../api";
import { isActiveJob, notifiedJobs, quietJobs, submittedJobs, useBuiltinJobs, useMe, useProjectJobs } from "../../lib/data";
import { JobDownloadLink, jobDownloadUrl } from "../../lib/download";
import { fmt, fmtDuration } from "../../lib/format";
import { importOnlyDuplicates, importSummary, importWarnings } from "../../lib/importResult";
import { queueLabel } from "../../lib/jobWait";
import { Empty, Progress, Sparkline } from "../common";
import { Icon } from "../Icon";
import { jobKindIcon } from "../iconSets";
import { DemoGuard } from "../../features/demo/demo";

export const jobKindLabels: Record<string, string> = {
  import: "导入",
  index: "建索引",
  export: "导出",
  stats: "统计",
  preannotate: "预标注",
  kb_import: "文献导入",
  kb_summarize: "文献摘要",
  kb_extract: "术语抽取",
  embed_corpus: "语义索引",
  antconc_index: "AntConc 口径索引",
};

/** Jobs with a file to download (exports; knowledge-base exports may use their own kind). */
export const hasDownload = (j: Job) => j.state === "succeeded" && (j.kind === "export" || typeof j.result?.filename === "string");

/** What the job works on: "频次 · 语料名" for statistics, "导入 · 语料：文件" etc.; the step when there is no summary. */
export function jobTitle(j: Job): string {
  const label = jobKindLabels[j.kind] ?? j.kind;
  // stats summaries name their method; an AntConc index summary already starts with its label
  if (j.summary && j.summary !== j.kind) return j.kind === "stats" || j.summary.startsWith(label) ? j.summary : `${label} · ${j.summary}`;
  return `${label}${j.progress.message ? ` · ${j.progress.message}` : ""}`;
}

/** Unit of done/total: reported by the job, or the "（字符）" suffix older jobs put in the message. */
export function progressUnit(j: Job): string {
  return j.progress.unit ?? /（(.+?)）$/.exec(j.progress.message)?.[1] ?? "";
}

export function progressText(j: Job): string {
  if (j.state === "queued") return queueLabel(j);
  if (j.state === "succeeded") return "已完成";
  if (j.state === "cancelled") return "已取消";
  const { done, total } = j.progress;
  const unit = progressUnit(j);
  const u = unit ? ` ${unit}` : "";
  return total ? `${fmt(done)} / ${fmt(total)}${u}` : `已处理 ${fmt(done)}${u}`;
}

/**
 * A failed job's message. Jobs that failed before the worker named system errors in Chinese still carry the raw
 * OS text ("[Errno 2] No such file or directory: '/data/uploads/…'"): it is replaced, the server path never shown.
 */
export function jobErrorText(error: { message?: string | null } | null | undefined): string {
  const m = error?.message ?? "";
  const os = /\[Errno (\d+)\][\s\S]*$/.exec(m);
  if (!os) return m;
  return m.slice(0, os.index) + (os[1] === "2" ? "原文件已不存在，请重新上传" : "服务器读写文件失败，请重试");
}

/** A count on the 60 px rail's corner badge: 99+ beyond two digits, so the badge stays inside the rail. */
export const railCount = (n: number): string => (n > 99 ? "99+" : String(n));

/** Creation to finish ("2.1 秒"); empty until the job has finished. */
export function jobDuration(j: Job): string {
  return j.finished_at ? fmtDuration(Date.parse(j.finished_at) - Date.parse(j.created_at)) : "";
}

/** Where a finished job's result opens: statistics result, download, or the job's detail. */
export function jobLink(j: Job, projectId: string): { to?: string; href?: string } {
  if (hasDownload(j)) return { href: jobDownloadUrl(j.id) };
  if (j.kind === "stats" && j.result?.stat_id) return { to: `/p/${projectId}/stats?stat=${j.result.stat_id}` };
  return { to: `/p/${projectId}/jobs?job=${j.id}` };
}

/** 任务 at the foot of the sidebar: progress ring and running count; `rail` is the 60 px icon rail (label in a tip). */
export function TaskTray({ projectId, open, onToggle, rail = false }: { projectId: string; open: boolean; onToggle: () => void; rail?: boolean }) {
  const jobs = useProjectJobs(projectId);
  const me = useMe();
  const builtin = useBuiltinJobs(!!me.data?.is_admin);
  const { notification } = App.useApp();
  const qc = useQueryClient();
  // Platform admins also see built-in corpus jobs, newest first together with the project's.
  const items = useMemo(() => {
    const own = jobs.data?.items ?? [];
    const extra = builtin.data?.items ?? [];
    if (!extra.length) return own;
    return [...own, ...extra].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }, [jobs.data, builtin.data]);
  const active = items.filter(isActiveJob);
  const running = active.filter((j) => j.state === "running");
  const queued = active.length - running.length;
  const prev = useRef<Map<string, Job["state"]> | null>(null);
  const speed = useRef(new Map<string, number[]>());
  // on the jobs page the list itself shows the finish: no 查看任务 notice over it
  const onJobsPage = useRef(false);
  onJobsPage.current = useLocation().pathname.endsWith("/jobs");

  // Toast when a job we saw running (or submitted in this session) reaches a final state; each job notifies at most once.
  useEffect(() => {
    if (!jobs.data) return;
    const before = prev.current;
    const now = new Map(items.map((j) => [j.id, j.state]));
    for (const j of items) {
      if (isActiveJob(j)) continue;
      const was = before?.get(j.id);
      const transitioned = !!was && (was === "queued" || was === "running");
      const firstSeenFinishedOwn = !was && submittedJobs.has(j.id);
      if (!transitioned && !firstSeenFinishedOwn) continue;
      if (notifiedJobs.has(j.id)) continue;
      notifiedJobs.add(j.id);
      if (quietJobs.has(j.id)) continue;
      const title = jobKindLabels[j.kind] ?? j.kind;
      if (j.state === "succeeded" && !hasDownload(j) && onJobsPage.current) continue;
      // an import tells what came in, skipped duplicates and the server's warnings, one notice per job
      if (j.state === "succeeded" && j.kind === "import") {
        const warnings = importWarnings(j);
        notification[warnings.length ? "warning" : importOnlyDuplicates(j) ? "info" : "success"]({
          key: j.id,
          message: importSummary(j),
          description: (
            <>
              {warnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
              <Link to={`/p/${projectId}/jobs`}>查看任务</Link>
            </>
          ),
          placement: "bottomRight",
          duration: warnings.length ? 10 : 6,
        });
        continue;
      }
      if (j.state === "succeeded")
        notification.success({
          message: `${title}完成`,
          description:
            hasDownload(j) ? (
              // notices render outside the app's query provider; the guard reads the session from it
              <QueryClientProvider client={qc}>
                <DemoGuard action="export">
                  <JobDownloadLink jobId={j.id} filename={j.result?.filename}>
                    下载 {j.result?.filename ?? ""}
                  </JobDownloadLink>
                </DemoGuard>
              </QueryClientProvider>
            ) : (
              <Link to={`/p/${projectId}/jobs`}>查看任务</Link>
            ),
          placement: "bottomRight",
          duration: 4,
        });
      else if (j.state === "failed")
        notification.error({ message: `${title}失败`, description: jobErrorText(j.error), placement: "bottomRight", duration: 6 });
    }
    prev.current = now;
    for (const j of running) {
      const h = speed.current.get(j.id) ?? [];
      if (h[h.length - 1] !== j.progress.done) h.push(j.progress.done);
      speed.current.set(j.id, h.slice(-8));
    }
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const withTotal = running.filter((j) => j.progress.total);
  const pct = withTotal.length
    ? (withTotal.reduce((s, j) => s + j.progress.done / (j.progress.total || 1), 0) / withTotal.length) * 100
    : running.length
      ? 0
      : 100;
  const shown = [...active, ...items.filter((j) => !isActiveJob(j)).slice(0, Math.max(0, 4 - active.length))];
  const anyFailed = items.slice(0, 5).some((j) => j.state === "failed");
  // running and queued are counted apart: "1 个运行中（40%） · 1 个排队"; the badge counts what the label names
  const label = running.length ? "运行中的任务" : queued ? "排队中的任务" : "最近任务";
  const count = running.length || queued;
  const tip =
    [running.length ? `${running.length} 个运行中${withTotal.length ? `（${Math.round(pct)}%）` : ""}` : "", queued ? `${queued} 个排队` : ""].filter(Boolean).join(" · ") ||
    "最近任务";

  return (
    <div className="side-tool-host">
      <div className={`side-panel ${open ? "open" : ""}`} id="tray-panel" role="dialog" aria-label="任务">
        <div className="dp-head">
          <b className="grow tnum">{tip}</b>
          <Link className="btn xs ghost" to={`/p/${projectId}/jobs`}>
            全部任务
          </Link>
        </div>
        <div className="dp-body">
          {shown.length === 0 && <Empty icon="inbox" text="暂无任务" />}
          {shown.map((j) => {
            const deltas = (speed.current.get(j.id) ?? []).map((v, i, a) => (i ? v - a[i - 1] : 0)).slice(1);
            return (
              <div className="job-mini" key={j.id}>
                <div className="row">
                  <Icon name={jobKindIcon[j.kind] ?? "clock"} size={14} className="muted" />
                  {(() => {
                    const l = jobLink(j, projectId);
                    const t = jobTitle(j);
                    return l.href ? (
                      <DemoGuard action="export">
                        <JobDownloadLink className="grow ellipsis" jobId={j.id} filename={j.result?.filename} title={t}>
                          {t}
                        </JobDownloadLink>
                      </DemoGuard>
                    ) : (
                      <Link className="grow ellipsis" to={l.to!} title={t}>
                        {t}
                      </Link>
                    );
                  })()}
                  {j.project_id === null && <span className="tag t-gray">内置</span>}
                  <span className="mono small muted">#{j.id.slice(0, 8)}</span>
                </div>
                {/* a bar only while a job runs: a queued one shows its place, a finished one its state and time */}
                {j.state === "running" && <Progress done={j.progress.done} total={j.progress.total} state={j.state} thin />}
                <div className="row small muted">
                  <span className="tnum grow ellipsis">
                    {j.state === "failed" ? jobErrorText(j.error) || "失败" : j.state === "running" && j.progress.message ? `${j.progress.message} · ${progressText(j)}` : progressText(j)}
                  </span>
                  {j.state === "running" && deltas.length > 1 && <Sparkline values={deltas} w={48} h={14} label="处理速度" />}
                  {j.state === "running" && j.progress.total ? <span className="num">{Math.round((j.progress.done / j.progress.total) * 100)}%</span> : null}
                  {j.state === "succeeded" && jobDuration(j) ? <span className="tnum">{jobDuration(j)}</span> : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {/* the rail keeps the ring (clock when idle) and the running count; the label moves to the tip */}
      <Tooltip title={rail ? tip : null} placement="right" mouseEnterDelay={0.3}>
        <button className={`side-tool ${open ? "on" : ""}`} type="button" aria-expanded={open} aria-controls="tray-panel" aria-label={tip} onClick={onToggle}>
          {running.length > 0 || (anyFailed && !queued) ? (
            // without a total the ring turns (indeterminate); a recent failure with nothing running stays red
            <svg className={`ring ${anyFailed && !running.length ? "err" : ""} ${running.length && !withTotal.length ? "indet" : ""}`} viewBox="0 0 24 24" aria-hidden>
              <circle className="bg" cx="12" cy="12" r="9" />
              <circle className="fg" cx="12" cy="12" r="9" pathLength={100} strokeDasharray={100} strokeDashoffset={running.length && !withTotal.length ? 75 : (100 - pct).toFixed(1)} />
            </svg>
          ) : (
            <Icon name={queued ? "hourglass" : "clock"} size={18} />
          )}
          <span className="nav-txt">{label}</span>
          {count > 0 && <span className="cnt">{rail ? railCount(count) : count}</span>}
        </button>
      </Tooltip>
    </div>
  );
}
