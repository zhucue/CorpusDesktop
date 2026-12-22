import { useMutation } from "@tanstack/react-query";
import { App } from "antd";
import { useEffect, useRef, useState } from "react";
import { api, errorText, type Job } from "../api";
import { quietJobs, useJob, useJobCreated } from "./data";
import { JobDownloadLink, useJobDownload } from "./download";
import { queueNoticeKey, useQueueNotice } from "./jobWait";

/**
 * Export as a background job: toast "已开始导出", poll it, download the file when it finishes (with a 下载 link in
 * the completion toast). Leaving the page hands the job back to the task tray, which toasts with the link.
 */
export function useExportJob(projectId: string) {
  const { message, notification } = App.useApp();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const download = useJobDownload();
  const pending = useRef<string | null>(null);
  pending.current = jobId;
  const alive = useRef(true);

  const start = useMutation({
    /** onRefused: the caller shows the error itself when it returns true. */
    /** started: the toast when the job is queued, instead of 已开始导出 {label}. */
    mutationFn: (req: { url: string; body: object; label: string; started?: string; onStarted?: () => void; onRefused?: (e: unknown) => boolean }) => api.post<Job>(req.url, req.body),
    onSuccess: (j, req) => {
      // closed before the job was created: the task tray announces it instead
      if (alive.current) {
        quietJobs.add(j.id);
        setJobId(j.id);
      }
      jobCreated(projectId);
      req.onStarted?.();
      message.info({ key: queueNoticeKey(j.id), content: req.started ?? `已开始导出 ${req.label}` });
    },
    onError: (e, req) => {
      if (!req.onRefused?.(e)) message.error(errorText(e));
    },
  });

  // a queued export says where it stands (the button only spins)
  useQueueNotice(jobId ? job.data : null, `导出 ${start.variables?.label ?? ""}`.trim());

  useEffect(() => {
    const j = job.data;
    if (!j || j.id !== jobId || j.state === "queued" || j.state === "running") return;
    setJobId(null);
    if (j.state === "succeeded") {
      const name = typeof j.result?.filename === "string" ? j.result.filename : "";
      void download(j.id, name);
      notification.success({
        message: "导出完成",
        description: (
          <JobDownloadLink jobId={j.id} filename={name}>
            下载 {name}
          </JobDownloadLink>
        ),
        placement: "top",
        duration: 6,
      });
    } else notification.error({ message: "导出失败", description: j.error?.message ?? "任务已取消", placement: "top", duration: 6 });
  }, [job.data, jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (pending.current) quietJobs.delete(pending.current);
    };
  }, []);

  return { start: start.mutate, busy: start.isPending || !!jobId };
}
