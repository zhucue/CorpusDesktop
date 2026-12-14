import type { Role } from "./types";

// Codes whose backend message carries the specifics (position, field, format) keep it after the label;
// `server` codes show the backend message as is (limits and counts are in it) and fall back to the label.
const codeLabels: Record<string, { label: string; detail?: boolean; server?: boolean }> = {
  LLM_QUOTA_EXCEEDED: { label: "本月模型用量已达上限，请联系管理员", server: true },
  TOO_MANY_RUNS: { label: "运行中的对话过多，请等待完成或停止后再试", server: true },
  PURGED: { label: "课题已超过恢复期限，无法恢复", server: true },
  EXPORT_EXPIRED: { label: "导出文件已过期，请重新导出", server: true },
  LANGUAGE_UNSUPPORTED: { label: "暂只支持中文与英文语料", server: true },
  RATE_LIMITED: { label: "请求过于频繁，请稍后再试", server: true },
  CORPUS_NOT_READY: { label: "语料库尚未就绪", server: true },
  SEARCH_EXPIRED: { label: "检索结果已失效，请重新检索", server: true },
  JOB_IN_PROGRESS: { label: "任务仍在进行" },
  JOB_FINISHED: { label: "任务已结束" },
  LAST_OWNER: { label: "不能移除最后一位负责人" },
  QUERY_INVALID: { label: "查询式无效", detail: true },
  INVALID_FILTER: { label: "筛选条件无效", detail: true },
  UNSUPPORTED_FORMAT: { label: "不支持的文件格式", detail: true },
  PARSE_ERROR: { label: "文件解析失败", detail: true },
  INVALID_MAPPING: { label: "列映射无效", detail: true },
  TOO_LARGE: { label: "文件超过 500 MB", server: true },
  SESSION_BUSY: { label: "这个对话正在运行" },
  MODEL_NOT_CONFIGURED: { label: "未配置对话模型" },
  LABEL_SET_IN_USE: { label: "标签集正被标注层使用" },
  EMBED_UNAVAILABLE: { label: "按意思检索还未就绪，已按字面检索" },
  ACCOUNT_DISABLED: { label: "账号已停用，请联系管理员" },
  PASSWORD_CHANGE_REQUIRED: { label: "请先修改密码" },
  WRONG_PASSWORD: { label: "原密码不正确" },
  LAST_ADMIN: { label: "至少保留一位可用的管理员" },
  CANNOT_DISABLE_SELF: { label: "不能停用自己的账号" },
  USER_EXISTS: { label: "该邮箱已有账号" },
};

export function codeLabel(code: string, message: string): string {
  const known = codeLabels[code];
  if (!known) return message;
  if (known.server) return message || known.label;
  return known.detail && message && message !== known.label ? `${known.label}：${message}` : known.label;
}

/** Where a query error belongs and how to rewrite the query (contracts/p15.md §5.3). */
export interface ErrorDetails {
  /** The request field: query, aligned.query, node, items.0.query, queries.0. */
  field?: string;
  position?: number;
  suggestion?: string | null;
  /** Worksheets of a workbook whose chosen one cannot be read. */
  sheets?: string[];
  /** EDIT_CONFLICT: the row as it is now, in the shape the endpoint answers with. */
  current?: unknown;
  /** FIELD_TYPE in a batch: the documents whose value does not fit the column. */
  document_ids?: string[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: ErrorDetails | null,
  ) {
    super(codeLabel(code, message));
  }
}

type Query = Record<string, string | number | string[] | undefined>;

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined && one !== "") params.append(k, String(one));
  const s = params.toString();
  return s ? `${path}?${s}` : path;
}

/** Searches, statistics, previews and exports go by POST and change nothing. */
const READS = /^\/(search|stats|imports)(\/|$)|\/(export|qdpx|method-appendix|preview|estimate|lookup|kb\/search)(\/|$)/;
/** Gateway errors and failed connections (backend restarting, no network): one Chinese message saying whether a write
 * was lost. */
const UNAVAILABLE_STATUS = new Set([502, 503, 504]);
export function unavailableText(method = "GET", path = ""): string {
  const why = navigator.onLine ? "服务暂时不可用" : "网络已断开";
  return method === "GET" || (method === "POST" && READS.test(path)) ? `${why}，请稍后重试` : `${why}，本次修改未保存，请重试`;
}

export async function errorFromResponse(res: Response, method?: string, path?: string): Promise<ApiError> {
  let code = "http_error";
  let message = `${res.status} ${res.statusText}`;
  let details: ErrorDetails | null = null;
  try {
    const data = await res.json();
    if (data?.error) {
      code = data.error.code ?? code;
      message = data.error.message ?? message;
      details = data.error.details ?? null;
    }
  } catch {
    /* non-JSON body */
  }
  if (res.status === 413 && code === "http_error") {
    code = "TOO_LARGE";
    message = "";
  }
  if (res.status === 429 && code === "http_error") {
    code = "RATE_LIMITED";
    message = "";
  }
  if (code === "http_error" && UNAVAILABLE_STATUS.has(res.status)) return new ApiError(res.status, "UNAVAILABLE", unavailableText(method, path));
  return new ApiError(res.status, code, message, details);
}

export function buildInit(method: string, body?: unknown): RequestInit {
  const init: RequestInit = { method, credentials: "include", headers: {} };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  return init;
}

function redirectToLogin() {
  if (window.location.pathname === "/login") return;
  const next = window.location.pathname + window.location.search;
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

/** A temporary password blocks every other endpoint (403 PASSWORD_CHANGE_REQUIRED): go to the change page. */
function redirectToPassword() {
  if (window.location.pathname === "/password") return;
  const next = window.location.pathname + window.location.search;
  window.location.assign(`/password?next=${encodeURIComponent(next)}`);
}

export async function request<T>(method: string, path: string, body?: unknown, query?: Query, base = "/api"): Promise<T> {
  let res: Response;
  try {
    res = await fetch(withQuery(`${base}${path}`, query), buildInit(method, body));
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "UNAVAILABLE", unavailableText(method, path));
  }
  if (res.status === 401 && path !== "/auth/login" && path !== "/auth/me") redirectToLogin();
  if (!res.ok) {
    const err = await errorFromResponse(res, method, path);
    if (err.code === "PASSWORD_CHANGE_REQUIRED") redirectToPassword();
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>("GET", path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  del: (path: string) => request<void>("DELETE", path),
};

/** The agent service is mounted at /agent (nginx and the Vite proxy forward it). */
export const agentApi = {
  get: <T>(path: string, query?: Query) => request<T>("GET", path, undefined, query, "/agent"),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}, undefined, "/agent"),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body, undefined, "/agent"),
  del: (path: string) => request<void>("DELETE", path, undefined, undefined, "/agent"),
};

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function errorCode(e: unknown): string | null {
  return e instanceof ApiError && e.code !== "http_error" ? e.code : null;
}

/** The code worth showing next to a message: only when the message itself is not Chinese text (frontend-design.md 错误显示). */
export function codeBeside(message: string, code: string | null | undefined): string | null {
  return code && !/[一-鿿]/.test(message) ? code : null;
}

export function errorCodeHint(e: unknown): string | null {
  return codeBeside(errorText(e), errorCode(e));
}

export const MAX_PAGE_SIZE = 200;

export const roleLabels: Record<Role, string> = {
  owner: "负责人",
  editor: "编辑者",
  annotator: "标注者",
  viewer: "查看者",
};
