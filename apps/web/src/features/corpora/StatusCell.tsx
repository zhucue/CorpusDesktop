import { Popover } from "antd";
import type { Corpus, Job } from "../../api";
import { CorpusStatusTag, ErrorAlert, Skeleton } from "../../components/common";
import { isActiveJob, useBuiltinJobs, useJob, useMe, useProjectId, useProjectJobs } from "../../lib/data";
import { fmt } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";

/** The corpus's import or index job, from the task list (the corpus status names no job): one that runs, else the
 *  queued one nearest the front. */
function useCorpusJob(c: Corpus): Job | undefined {
  const projectId = useProjectId();
  const me = useMe();
  const busy = c.status === "importing" || c.status === "indexing" || !!c.updating;
  const own = useProjectJobs(busy && c.project_id ? projectId : undefined);
  const builtin = useBuiltinJobs(busy && c.project_id === null && !!me.data?.is_admin);
  if (!busy) return undefined;
  const list = (c.project_id ? own.data?.items : builtin.data?.items) ?? [];
  const mine = list.filter((j) => isActiveJob(j) && j.corpus_id === c.id && (j.kind === "import" || j.kind === "index"));
  return mine.find((j) => j.state === "running") ?? mine.sort((a, b) => (a.queue_ahead ?? Infinity) - (b.queue_ahead ?? Infinity))[0];
}

/** Where the running import or index build stands: 分句与标注 · 45%; the stage 建索引 is what the tag says already. */
function stageText(c: Corpus, job: Job | undefined): string {
  const at = job ?? (c.status === "indexing" ? c.index_progress : null);
  if (at?.state !== "running") return "";
  const { done, total } = job?.progress ?? c.index_progress!;
  const stage = job?.progress.message || (c.updating ? "建索引" : "");
  return [stage !== "建索引" || c.updating ? stage : "", total ? `${Math.round(((done ?? 0) / total) * 100)}%` : ""].filter(Boolean).join(" · ");
}

/** The documents an import skipped and its warnings, read from its job. */
function ImportDetail({ last }: { last: NonNullable<Corpus["last_import"]> }) {
  const job = useJob(last.job_id);
  const result = job.data?.result;
  const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
  const names = list(result?.duplicates);
  if (job.error) return <ErrorAlert error={job.error} />;
  if (!job.data) return <Skeleton rows={2} />;
  return (
    <dl className="import-detail">
      {last.skipped > 0 && (
        <>
          <dt>跳过 {fmt(last.skipped)} 个，语料中已有相同正文</dt>
          {names.map((n, i) => (
            <dd key={i}>{n}</dd>
          ))}
          {last.skipped > names.length && <dd>等 {fmt(last.skipped)} 个</dd>}
        </>
      )}
      {last.warnings > 0 && (
        <>
          <dt>{fmt(last.warnings)} 条警告</dt>
          {list(result?.warnings).map((w, i) => (
            <dd key={i}>{w}</dd>
          ))}
        </>
      )}
    </dl>
  );
}

/** 跳过 2 个 · 3 条警告 of the latest import; a click lists them. The row under it opens the corpus. */
function ImportNotes({ last }: { last: NonNullable<Corpus["last_import"]> }) {
  const text = [last.skipped > 0 && `跳过 ${fmt(last.skipped)} 个`, last.warnings > 0 && `${fmt(last.warnings)} 条警告`].filter(Boolean).join(" · ");
  if (!text) return null;
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <Popover trigger="click" placement="bottomLeft" content={<ImportDetail last={last} />}>
        <button className="import-notes" type="button">
          {text}
        </button>
      </Popover>
    </span>
  );
}

export function StatusCell({ c }: { c: Corpus }) {
  const live = c.status === "ready" || c.status === "stale";
  const job = useCorpusJob(c);
  // waiting behind other jobs: the busy tag (导入中 / 建索引 / 更新中) reads 排队中 until the job runs, with its place
  // below. An index build nobody started is in no task list; the corpus itself says where it stands.
  const progress = c.index_progress;
  const queued = (job?.state ?? progress?.state) === "queued";
  const stage = stageText(c, job);
  const waitTag = <span className="tag t-gray">排队中</span>;
  return (
    <div className="state">
      <span className="row" style={{ gap: 4 }}>
        {queued && !c.updating ? waitTag : <CorpusStatusTag status={c.status} />}
        {c.updating &&
          (queued ? (
            waitTag
          ) : (
            <span className="tag t-run">
              <span className="dot pulse" />
              更新中
            </span>
          ))}
      </span>
      <JobWait job={job} place className="state-msg" />
      {stage && <span className="state-msg tnum">{stage}</span>}
      {c.status === "failed" && c.error && <span className="state-msg err-text">{c.error}</span>}
      {live && !c.updating && c.error && <span className="state-msg err-text">上次更新失败：{c.error}</span>}
      {c.status === "stale" && !c.updating && <span className="state-msg">文档已变更，需重建索引</span>}
      {live && !c.updating && c.last_import && <ImportNotes last={c.last_import} />}
    </div>
  );
}
