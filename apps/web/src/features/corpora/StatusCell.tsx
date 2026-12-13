import type { Corpus, Job } from "../../api";
import { CorpusStatusTag } from "../../components/common";
import { indexDone } from "../../lib/corpusReady";
import { isActiveJob, useBuiltinJobs, useMe, useProjectId, useProjectJobs } from "../../lib/data";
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

export function StatusCell({ c }: { c: Corpus }) {
  const live = c.status === "ready" || c.status === "stale";
  const job = useCorpusJob(c);
  // waiting behind other jobs: the busy tag (导入中 / 建索引 / 更新中) reads 排队中 until the job runs, with its place
  // below. An index build nobody started is in no task list; the corpus itself says where it stands.
  const progress = c.index_progress;
  const queued = (job?.state ?? progress?.state) === "queued";
  const building = c.status === "indexing" && progress?.state === "running" ? indexDone(progress) : "";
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
      {building && <span className="state-msg">{building}</span>}
      {c.status === "failed" && c.error && <span className="state-msg err-text">{c.error}</span>}
      {live && !c.updating && c.error && <span className="state-msg err-text">上次更新失败：{c.error}</span>}
      {c.status === "stale" && !c.updating && <span className="state-msg">文档已变更，需重建索引</span>}
    </div>
  );
}
