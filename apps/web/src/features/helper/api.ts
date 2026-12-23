import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";
import type { CheckSummary } from "../replicate/checks";

/** The desktop helper (contracts/p13-3.md): a paired Windows computer that runs AntConc for its owner. */

export interface HelperLibrary {
  name: string;
  scope_name: string;
  content_version: string;
  built_at: string;
}

export interface HelperDevice {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  online: boolean;
  helper_version: string | null;
  windows: string | null;
  antconc: { path: string; version: string; sha256: string } | null;
  libraries: HelperLibrary[];
}

export type BatchState = "queued" | "running" | "paused" | "stopping" | "stopped" | "done";
export type ItemState = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type ItemStep = "corpus" | "build" | "settings" | "run" | "export" | "upload";

export interface ManifestSummary {
  antconc_version: string;
  captured_at: string;
  scale: number;
  window: { logical: [number, number] | string; physical: [number, number] | string };
  corpora: { role: "target" | "reference"; name: string; files: number; tokens: number }[];
  tool: string;
  settings: { area: string; control: string; value: string }[];
}

export interface BatchItem {
  id: string;
  position: number;
  name: string;
  tool: string | null;
  state: ItemState;
  step: ItemStep | null;
  attempts: number;
  started_at: string | null;
  finished_at: string | null;
  failure: { code: string; message: string } | null;
  artifacts: { screenshot: string; export: string; manifest: ManifestSummary } | null;
  check: { id: string; state: string; summary: CheckSummary | null } | null;
  check_error: string | null;
  /** what the item runs: opens 查看手动复现步骤 */
  source: { kind: "stat"; stat_id: string } | { kind: "search"; search: Record<string, unknown> };
}

export interface Batch {
  id: string;
  project_id: string;
  name: string;
  state: BatchState;
  created_at: string;
  finished_at: string | null;
  device: { id: string; name: string; online: boolean; last_seen_at: string | null };
  counts: Record<ItemState, number>;
  pause: { code: string; message: string } | null;
  items?: BatchItem[];
  /** only in the account-wide list */
  project_name?: string;
}

export const BATCH_TAG: Record<BatchState, string> = { queued: "t-gray", running: "t-run", paused: "t-warn", stopping: "t-warn", stopped: "t-gray", done: "t-ok" };
/** items that ran to an end: succeeded or failed; cancelled ones are counted apart (· 取消 n) */
export const finished = (b: Batch) => b.counts.succeeded + b.counts.failed;
export const total = (b: Batch) => finished(b) + b.counts.cancelled + b.counts.queued + b.counts.running;
/** "· 失败 n · 取消 n" after "n / m 项完成" */
export const countNotes = (b: Batch) => [b.counts.failed > 0 && `失败 ${b.counts.failed.toLocaleString("en-US")}`, b.counts.cancelled > 0 && `取消 ${b.counts.cancelled.toLocaleString("en-US")}`].filter(Boolean) as string[];

/** One line of a batch: a statistic, a saved search, or the search open in the drawer. */
export type BatchItemInput = { stat_id: string } | { saved_query_id: string } | { search: Record<string, unknown> };
export interface PreflightRow {
  index: number;
  name: string;
  ok: boolean;
  reason: string | null;
}

export const BATCH_STATE: Record<BatchState, string> = {
  queued: "等待运行",
  running: "运行中",
  paused: "已暂停",
  stopping: "正在停止",
  stopped: "已停止",
  done: "已完成",
};
export const ITEM_STATE: Record<ItemState, string> = {
  queued: "等待",
  running: "运行中",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};
export const STEP: Record<ItemStep, string> = {
  corpus: "准备语料文件",
  build: "建库与载入",
  settings: "选工具与设置",
  run: "运行",
  export: "导出",
  upload: "上传结果",
};

/** Still changing: the page reads it again every 3 seconds. */
export const batchLive = (s: BatchState) => s === "queued" || s === "running" || s === "stopping";
export const batchEnded = (s: BatchState) => s === "stopped" || s === "done";

export const helperKeys = {
  devices: ["helper-devices"] as const,
  batches: (projectId: string) => ["helper-batches", projectId] as const,
  batch: (id: string) => ["helper-batch", id] as const,
  mine: ["helper-batches", "mine"] as const,
};

export function useDevices(enabled = true) {
  return useQuery({
    queryKey: helperKeys.devices,
    queryFn: () => api.get<HelperDevice[]>("/helper/devices"),
    enabled,
    // online goes by the last minute
    refetchInterval: 15_000,
    meta: { background: true },
  });
}

export function useBatches(projectId: string, enabled = true) {
  return useQuery({
    queryKey: helperKeys.batches(projectId),
    queryFn: () => api.get<Batch[]>(`/projects/${projectId}/helper-batches`),
    enabled,
    refetchInterval: (q) => (Array.isArray(q.state.data) && q.state.data.some((b) => batchLive(b.state)) ? 5000 : false),
    meta: { background: true },
  });
}

/** every batch of mine across projects I can still read (账号 › 桌面助手 · 运行记录) */
export function useMyBatches() {
  return useQuery({
    queryKey: helperKeys.mine,
    queryFn: () => api.get<Batch[]>("/helper-batches"),
    refetchInterval: (q) => (Array.isArray(q.state.data) && q.state.data.some((b) => batchLive(b.state)) ? 5000 : false),
    meta: { background: true },
  });
}

export function useBatch(id: string) {
  return useQuery({
    queryKey: helperKeys.batch(id),
    queryFn: () => api.get<Batch>(`/helper-batches/${id}`),
    refetchInterval: (q) => (q.state.data && batchLive(q.state.data.state) ? 3000 : false),
    meta: { background: true },
  });
}

/** "上次连接 n 分钟前" for a helper seen more than a minute ago. */
export function lastSeen(at: string | null, now = Date.now()): string {
  if (!at) return "从未连接";
  const min = Math.max(1, Math.round((now - Date.parse(at)) / 60_000));
  if (min < 60) return `上次连接 ${min} 分钟前`;
  const h = Math.round(min / 60);
  return h < 48 ? `上次连接 ${h} 小时前` : `上次连接 ${Math.round(h / 24)} 天前`;
}

export const helperRoutes = {
  list: (projectId: string) => `/p/${projectId}/helper`,
  batch: (projectId: string, batchId: string) => `/p/${projectId}/helper/${batchId}`,
  settings: "/account/helper",
};
