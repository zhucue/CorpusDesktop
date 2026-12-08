import { App } from "antd";
import { useEffect, useRef, type ReactNode } from "react";
import type { Job } from "../api";
import { Icon } from "../components/Icon";
import { fmt } from "./format";

/**
 * Where a queued job stands, shown the same way wherever a user waits on one (task tray, jobs page, stats, search,
 * corpora, knowledge base, annotation, assistant cards, onboarding). Only the server's `queue_ahead` is used: jobs of
 * the same lane ahead of this one. Once the job runs, each place shows its own progress again.
 */
type Queued = Pick<Job, "queue_ahead">;

/** A queued job's place: 前面还有 2 个任务 / 下一个执行; empty when the server gives none. */
export function queueText(j: Queued): string {
  if (j.queue_ahead == null) return "";
  return j.queue_ahead > 0 ? `前面还有 ${fmt(j.queue_ahead)} 个任务` : "下一个执行";
}

/** 排队中 · 前面还有 2 个任务 / 排队中 · 下一个执行 / 排队中. */
export function queueLabel(j: Queued): string {
  const place = queueText(j);
  return place ? `排队中 · ${place}` : "排队中";
}

/**
 * One waiting line: a queued job shows its queue label, anything else the page's own text (`children`: progress,
 * 计算中 …). `place`: only the place, where a state tag beside it already says 排队中. Digits in tabular figures,
 * as in the task tray.
 */
export function JobWait({ job, place, className, children }: { job: (Queued & Pick<Job, "state">) | null | undefined; place?: boolean; className?: string; children?: ReactNode }) {
  if (job?.state !== "queued") return <>{children}</>;
  const text = place ? queueText(job) : queueLabel(job);
  return text ? <span className={`tnum ${className ?? ""}`}>{text}</span> : null;
}

/** Message key of a job's queue notice: a start toast given the same key is replaced by it, never shown beside it. */
export const queueNoticeKey = (jobId: string) => `queue-${jobId}`;

/**
 * Waits that have only a busy button on the page (exports, 分解 / 统计译法 from the result bar): while the job is
 * queued, a notice at the top says where it stands, e.g. "导出 CSV · 排队中 · 前面还有 2 个任务". It closes once the job
 * runs or ends, or the page is left (the task tray keeps the job).
 */
export function useQueueNotice(job: (Queued & Pick<Job, "id" | "state">) | null | undefined, what: string) {
  const { message } = App.useApp();
  const key = job ? queueNoticeKey(job.id) : null;
  const text = job?.state === "queued" ? `${what} · ${queueLabel(job)}` : null;
  // only a notice this hook opened is closed: a start toast under the same key keeps its own timeout
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current && shown.current !== (text ? key : null)) {
      message.destroy(shown.current);
      shown.current = null;
    }
    if (key && text) {
      message.open({ key, content: <span className="tnum">{text}</span>, icon: <Icon name="hourglass" size={14} className="queue-ic" />, duration: 0 });
      shown.current = key;
    }
  }, [key, text, message]);
  useEffect(
    () => () => {
      if (shown.current) message.destroy(shown.current);
    },
    [message],
  );
}
