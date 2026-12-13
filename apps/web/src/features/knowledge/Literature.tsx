import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Drawer, Modal, Popconfirm } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, errorText, type Job, type KbChunk, type KbDocument, type Page } from "../../api";
import { Empty, ErrorAlert, Progress, Skeleton } from "../../components/common";
import { Markdown } from "../../components/common/Markdown";
import { Icon } from "../../components/Icon";
import { kbDocIcon } from "../../components/iconSets";
import { useJob, useJobCreated } from "../../lib/data";
import { fmt, fmtBytes, fmtShortTime, fmtTime } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { promptDemo, useIsDemo } from "../demo/demo";
import { SendNotice, useModelHost } from "./SendNotice";
import {
  ACCEPT_KB,
  MAX_KB_BYTES,
  docType,
  importJobOf,
  importJobs,
  isBusyDoc,
  kindLabels,
  locatorText,
  statusView,
  uploadKbFiles,
  useKbDocument,
} from "./data";

const EXT = /\.(pdf|docx|md|markdown|txt)$/i;

export function DocStatusTag({ doc }: { doc: KbDocument }) {
  const v = statusView[doc.status] ?? { label: doc.status, cls: "t-gray" };
  return (
    <span className={`tag ${v.cls}`} title={doc.error ?? undefined}>
      {v.busy && <span className="spin" style={{ width: 9, height: 9 }} />}
      {v.label}
    </span>
  );
}

/** Status cell: tag plus the import job's place in the queue, or its progress while it runs. */
function DocStatus({ doc }: { doc: KbDocument }) {
  const busy = isBusyDoc(doc);
  const job = useJob(busy ? importJobOf(doc) : null, 2000);
  const p = job.data?.progress;
  return (
    <div className="col" style={{ gap: 4, alignItems: "flex-start" }}>
      <DocStatusTag doc={doc} />
      {/* the tag already says 排队中 for a queued document: only the place */}
      {busy && <JobWait job={job.data} place={doc.status === "queued"} className="small muted" />}
      {busy && p && job.data?.state === "running" && (
        <div style={{ width: 110 }}>
          <Progress done={p.done} total={p.total} state={job.data?.state} thin />
        </div>
      )}
    </div>
  );
}

type StageState = "" | "done" | "run" | "fail";

/** 解析 → 分段 → 向量化 from the document status (failure lands on the stage that had no output). */
function stagesOf(doc: KbDocument): StageState[] {
  switch (doc.status) {
    case "parsing":
      return ["run", "", ""];
    case "embedding":
      return ["done", "done", "run"];
    case "ready":
      return ["done", "done", "done"];
    case "failed":
      return doc.chunk_count > 0 ? ["done", "done", "fail"] : ["fail", "", ""];
    default:
      return ["", "", ""];
  }
}

function Pipe({ doc, size, editable, onRetry, compact = false }: { doc: KbDocument; size?: number; editable: boolean; onRetry: () => void; compact?: boolean }) {
  const job = useJob(isBusyDoc(doc) ? importJobOf(doc) : null, 2000);
  const st = stagesOf(doc);
  const p = job.data?.progress;
  const nums = [
    doc.meta?.pages ? `${doc.meta.pages} 页` : "",
    doc.chunk_count ? fmt(doc.chunk_count) : "",
    doc.status === "ready" ? fmt(doc.chunk_count) : doc.status === "embedding" && p ? (p.total ? `${fmt(p.done)}/${fmt(p.total)}` : fmt(p.done)) : "",
  ];
  const names = ["解析", "分段", "向量化"];
  return (
    <div className={`pipe ${compact ? "compact" : ""}`}>
      <div className="row between sm" style={{ minWidth: 0 }}>
        <b style={{ fontWeight: 500 }} className="ellipsis" title={doc.title}>
          {doc.title}
        </b>
        {size != null && <span className="tnum small muted nowrap">{fmtBytes(size)}</span>}
      </div>
      <div className="stages">
        {st.map((s, i) => (
          <span key={i} className={`stage ${s}`}>
            {s === "done" && <Icon name="check" size={12} />}
            {s === "run" && <span className="spin" style={{ width: 10, height: 10 }} />}
            {s === "fail" && <Icon name="x" size={12} />}
            {s === "" && <Icon name="clock" size={12} />}
            {s === "fail" ? `${names[i]}失败` : names[i]}
            {s !== "fail" && nums[i] && <span className="num">{nums[i]}</span>}
          </span>
        ))}
      </div>
      {isBusyDoc(doc) && <JobWait job={job.data} className="small muted" />}
      {doc.status === "failed" && (
        <div className="row small pipe-err">
          <Icon name="alert" size={14} />
          <span className={`grow ${compact ? "ellipsis" : ""}`} title={compact ? (doc.error ?? undefined) : undefined}>
            {doc.error || "导入失败"}
          </span>
          {editable && (
            <button className="btn xs" type="button" onClick={onRetry}>
              <Icon name="retry" size={14} />
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function useReimport(projectId: string) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  return useMutation({
    mutationFn: (id: string) => api.post<Job>(`/kb/documents/${id}/reimport`),
    onSuccess: (job, id) => {
      importJobs.set(id, job.id);
      jobCreated(projectId);
      void qc.invalidateQueries({ queryKey: ["kb-docs", projectId] });
      void qc.invalidateQueries({ queryKey: ["kb-doc", id] });
      message.success("已重新导入");
    },
    onError: (e) => void message.error(errorText(e)),
  });
}

const isLiterature = (d: KbDocument) => d.kind === "literature" || d.kind === "url";

/** Files and web links submitted from the 导入 dialog or dropped on the page; `recent` lists what was started here. */
function useKbImport(projectId: string) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [recent, setRecent] = useState<string[]>([]);

  const done = (list: KbDocument[]) => {
    for (const d of list) if (d.job_id) importJobs.set(d.id, d.job_id);
    setRecent((r) => [...list.map((d) => d.id), ...r]);
    qc.setQueryData<KbDocument[]>(["kb-docs", projectId], (old) => (old ? [...list, ...old.filter((x) => !list.some((d) => d.id === x.id))] : old));
    void qc.invalidateQueries({ queryKey: ["kb-docs", projectId] });
    jobCreated(projectId);
  };

  const upload = useMutation({
    mutationFn: (files: File[]) => uploadKbFiles(projectId, files),
    onSuccess: (list, files) => {
      const s: Record<string, number> = {};
      list.forEach((d, i) => {
        const f = files.find((x) => x.name === d.source || x.name === d.title) ?? files[i];
        if (f) s[d.id] = f.size;
      });
      setSizes((o) => ({ ...o, ...s }));
      done(list);
      message.success(`已提交 ${list.length} 个文件`);
    },
    onError: (e) => void message.error(errorText(e)),
  });

  const addUrl = useMutation({
    mutationFn: (u: string) => api.post<KbDocument>(`/projects/${projectId}/kb/documents`, { url: u }),
    onSuccess: (d) => {
      done([d]);
      message.success("已提交网页导入");
    },
    onError: (e) => void message.error(errorText(e)),
  });

  function pick(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const bad = files.filter((f) => !EXT.test(f.name));
    const big = files.filter((f) => EXT.test(f.name) && f.size > MAX_KB_BYTES);
    if (bad.length) message.error(`不支持的文件格式：${bad.map((f) => f.name).join("、")}`);
    if (big.length) message.error(`文件超过 50 MB：${big.map((f) => f.name).join("、")}`);
    const ok = files.filter((f) => EXT.test(f.name) && f.size <= MAX_KB_BYTES);
    if (ok.length) upload.mutate(ok);
  }

  return { upload, addUrl, pick, sizes, recent };
}

type KbImport = ReturnType<typeof useKbImport>;

/** 导入 (top bar, or files dropped on the page): dropzone, web link, and the pipelines of what was submitted here. */
function ImportDialog({ open, onClose, imp, docs, editable, onRetry }: { open: boolean; onClose: () => void; imp: KbImport; docs: KbDocument[]; editable: boolean; onRetry: (id: string) => void }) {
  const { message } = App.useApp();
  const [drag, setDrag] = useState(false);
  const [url, setUrl] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const shown = imp.recent.map((id) => docs.find((d) => d.id === id)).filter((d): d is KbDocument => !!d && isLiterature(d)).slice(0, 8);
  return (
    <Modal
      title="导入文献"
      open={open}
      onCancel={onClose}
      centered
      rootClassName="modal-scroll"
      width={560}
      footer={
        <button className="btn" type="button" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="col gap-12">
        <label
          className={`dropzone ${drag ? "drag" : ""}`}
          htmlFor="kb-file"
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            imp.pick(e.dataTransfer.files);
          }}
        >
          {imp.upload.isPending ? <span className="spin" /> : <Icon name="upload" size={20} />}
          <b style={{ fontWeight: 600, color: "var(--text)" }}>拖入文件或点击选择</b>
          <span className="small muted">PDF · DOCX · Markdown · TXT，单个 ≤ 50 MB</span>
          <input
            id="kb-file"
            ref={input}
            type="file"
            className="sr-only"
            multiple
            accept={ACCEPT_KB}
            onChange={(e) => {
              imp.pick(e.target.files);
              if (input.current) input.current.value = "";
            }}
          />
        </label>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const u = url.trim();
            if (!/^https?:\/\/\S+$/i.test(u)) {
              message.error("请输入以 http:// 或 https:// 开头的网页链接");
              return;
            }
            imp.addUrl.mutate(u, { onSuccess: () => setUrl("") });
          }}
        >
          <label htmlFor="kb-url" className="sr-only">
            网页链接
          </label>
          <input className="input s" id="kb-url" placeholder="或粘贴网页链接" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn s" type="submit" disabled={!url.trim() || imp.addUrl.isPending}>
            添加
          </button>
        </form>
        {shown.length > 0 && (
          <div>
            {shown.map((d) => (
              <Pipe key={d.id} doc={d} size={imp.sizes[d.id]} editable={editable} onRetry={() => onRetry(d.id)} />
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Above the table while imports run or have failed: one compact line per document. */
function ImportStrip({ docs, sizes, editable, onRetry }: { docs: KbDocument[]; sizes: Record<string, number>; editable: boolean; onRetry: (id: string) => void }) {
  const shown = docs.filter((d) => isLiterature(d) && (isBusyDoc(d) || d.status === "failed")).slice(0, 6);
  if (!shown.length) return null;
  return (
    <div className="card kb-strip" aria-label="导入进度">
      {shown.map((d) => (
        <Pipe key={d.id} compact doc={d} size={sizes[d.id]} editable={editable} onRetry={() => onRetry(d.id)} />
      ))}
    </div>
  );
}

/**
 * 文献: the import strip and the full-width table. 导入 opens the dialog; files dropped anywhere on the page open it
 * and start uploading (a demo visitor gets the sign-in prompt instead).
 */
export function LiteratureTab({
  projectId,
  docs,
  loading,
  error,
  canAdd,
  importOpen,
  onImportOpen,
  onOpen,
}: {
  projectId: string;
  docs: KbDocument[];
  loading: boolean;
  error: unknown;
  canAdd: boolean;
  importOpen: boolean;
  onImportOpen: (open: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const imp = useKbImport(projectId);
  const reimport = useReimport(projectId);
  const isDemo = useIsDemo();
  const [over, setOver] = useState(false);
  const dropTo = useRef<(files: FileList) => void>(() => {});
  dropTo.current = (files) => {
    if (isDemo) {
      promptDemo("kb-import");
      return;
    }
    onImportOpen(true);
    imp.pick(files);
  };
  const accepts = canAdd || isDemo;

  useEffect(() => {
    if (!accepts) return;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      // the dialog's own dropzone has taken it
      if (e.defaultPrevented || !hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer?.files.length) dropTo.current(e.dataTransfer.files);
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [accepts]);

  return (
    <section role="tabpanel" id="kb-p-lit" className="kb-lit">
      {over && !importOpen && (
        <div className="kb-drop" aria-hidden>
          <Icon name="upload" size={20} />
          松开即导入文献
        </div>
      )}
      <ImportStrip docs={docs} sizes={imp.sizes} editable={canAdd} onRetry={(id) => reimport.mutate(id)} />
      <DocTable docs={docs} loading={loading} error={error} onOpen={onOpen} canAdd={canAdd} />
      {canAdd && <ImportDialog open={importOpen} onClose={() => onImportOpen(false)} imp={imp} docs={docs} editable={canAdd} onRetry={(id) => reimport.mutate(id)} />}
    </section>
  );
}

export function DocTable({ docs, onOpen, loading, error, canAdd }: { docs: KbDocument[]; onOpen: (id: string) => void; loading: boolean; error: unknown; canAdd: boolean }) {
  const literature = docs.filter(isLiterature);
  return (
    <div className="card">
      <div className="card-head">
        <h2>文献</h2>
        <div className="grow" />
        <span className="small muted num">{fmt(literature.length)} <span className="unit">篇</span></span>
      </div>
      <ErrorAlert error={error} style={{ margin: 16 }} />
      {loading ? (
        <Skeleton rows={5} />
      ) : literature.length === 0 ? (
        <Empty icon="bookopentext" text={canAdd ? "还没有文献，拖入文件或粘贴网页链接导入" : "还没有文献"} />
      ) : (
        <table className="tbl mid">
          <thead>
            <tr>
              <th>标题</th>
              <th>类型</th>
              <th className="r">片段</th>
              <th>导入</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody className="stagger">
            {literature.map((d, i) => (
              <tr key={d.id} style={{ ["--i" as string]: i, cursor: "pointer" }} onClick={() => onOpen(d.id)}>
                <td>
                  <button type="button" className="linkish" onClick={() => onOpen(d.id)}>
                    {d.title}
                  </button>
                </td>
                <td className="mono small">
                  <span className="row gap-4">
                    <Icon name={kbDocIcon(d.kind, d.source, d.title)} size={14} className="muted" />
                    {docType(d)}
                  </span>
                </td>
                <td className="r num">{d.chunk_count ? fmt(d.chunk_count) : <span className="muted">—</span>}</td>
                <td className="mono small muted nowrap">{fmtShortTime(d.created_at)}</td>
                <td>
                  <DocStatus doc={d} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ---------- drawer ---------- */

function useChunks(docId: string | null) {
  return useInfiniteQuery({
    queryKey: ["kb-chunks", docId],
    queryFn: async ({ pageParam }) => {
      const r = await api.get<KbChunk[] | Page<KbChunk>>(`/kb/documents/${docId}/chunks`, { page: pageParam });
      return Array.isArray(r) ? { items: r, total: null as number | null } : { items: r.items ?? [], total: r.total ?? null };
    },
    initialPageParam: 1,
    getNextPageParam: (last, all, lastPage) => {
      const loaded = all.reduce((n, p) => n + p.items.length, 0);
      return last.total != null && last.items.length > 0 && loaded < last.total ? lastPage + 1 : undefined;
    },
    enabled: !!docId,
  });
}

function Summary({ doc, editable }: { doc: KbDocument; editable: boolean }) {
  const qc = useQueryClient();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId, 1500);
  const start = useMutation({
    mutationFn: () => api.post<Job>(`/kb/documents/${doc.id}/summarize`),
    onSuccess: (j) => {
      setJobId(j.id);
      jobCreated(doc.project_id);
    },
  });
  const state = job.data?.state;
  useEffect(() => {
    if (state === "succeeded") {
      void qc.invalidateQueries({ queryKey: ["kb-doc", doc.id] });
      void qc.invalidateQueries({ queryKey: ["kb-docs", doc.project_id] });
    }
  }, [state, qc, doc.id, doc.project_id]);
  const running = start.isPending || state === "queued" || state === "running";
  const summary = doc.meta?.summary;
  const modelHost = useModelHost(editable);
  return (
    <section className="col" style={{ gap: 8 }}>
      <div className="row">
        <span className="label grow">摘要</span>
        {summary && Number(doc.meta?.summary_parts ?? 1) > 1 && <span className="tag t-gray">按 {fmt(Number(doc.meta?.summary_parts))} 段摘要</span>}
        {summary && doc.meta?.summary_source === "model" && <span className="tag t-info">模型生成</span>}
        {editable && doc.status === "ready" && (
          // with a configured model the click asks first, naming where the text goes
          <Popconfirm
            title={summary ? "重新生成摘要？" : "生成摘要？"}
            description={<SendNotice what="文献文本" host={modelHost} />}
            okText="生成"
            cancelText="取消"
            disabled={!modelHost || running}
            onConfirm={() => start.mutate()}
          >
            <button className="btn xs" type="button" disabled={running} onClick={() => !modelHost && start.mutate()}>
              {state === "queued" ? <Icon name="hourglass" size={14} /> : running ? <span className="spin" style={{ width: 10, height: 10 }} /> : <Icon name="spark" size={14} />}
              {state === "queued" ? "排队中" : running ? "生成中" : summary ? "重新生成" : "生成摘要"}
            </button>
          </Popconfirm>
        )}
      </div>
      {/* waiting behind other jobs: the button reads 排队中, its place below */}
      <JobWait job={job.data} place className="small muted" />
      <ErrorAlert error={start.error} />
      {state === "failed" && <div className="alert err">{job.data?.error?.message ?? "摘要失败"}</div>}
      {summary && doc.meta?.summary_truncated === true && typeof doc.meta?.summary_note === "string" && <div className="alert warn">{doc.meta.summary_note}</div>}
      {summary ? <Markdown text={summary} /> : !running && <span className="muted sm">暂无摘要</span>}
    </section>
  );
}

/**
 * Type and status tags with the 编辑 action on one line, then the details list; 标题 / 作者 / 年份 for citing are
 * edited in place (title and meta.author / meta.year).
 */
function DocDetails({ doc, editable, tags, source, after }: { doc: KbDocument; editable: boolean; tags: React.ReactNode; source: React.ReactNode; after: React.ReactNode }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const [author, setAuthor] = useState(String(doc.meta?.author ?? ""));
  const [year, setYear] = useState(doc.meta?.year != null ? String(doc.meta.year) : "");
  const badYear = !!year.trim() && !/^\d{4}$/.test(year.trim());
  const save = useMutation({
    mutationFn: () =>
      api.patch<KbDocument>(`/kb/documents/${doc.id}`, {
        title: title.trim() || doc.title,
        meta: { author: author.trim() || null, year: year.trim() ? Number(year.trim()) : null },
      }),
    onSuccess: (d) => {
      qc.setQueryData<KbDocument>(["kb-doc", doc.id], (old) => (old ? { ...old, ...d } : d));
      void qc.invalidateQueries({ queryKey: ["kb-docs", doc.project_id] });
      setEditing(false);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 6 }}>
        {tags}
        <div className="grow" />
        {editable && !editing && (
          <button className="btn xs ghost" type="button" onClick={() => setEditing(true)}>
            <Icon name="edit" size={14} />
            编辑标题、作者、年份
          </button>
        )}
      </div>
      <dl className="kv">
        {source}
        {editing ? (
          <>
            <dt>标题</dt>
            <dd>
              <input className="input s" aria-label="标题" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
            </dd>
            <dt>作者</dt>
            <dd>
              <input className="input s" aria-label="作者" value={author} maxLength={200} onChange={(e) => setAuthor(e.target.value)} />
            </dd>
            <dt>年份</dt>
            <dd className="row" style={{ gap: 8 }}>
              <input className="input s" aria-label="年份" style={{ width: 90 }} value={year} inputMode="numeric" onChange={(e) => setYear(e.target.value)} />
              {badYear && <span className="small" style={{ color: "var(--err)" }}>四位数年份</span>}
              <div className="grow" />
              <button className="btn xs" type="button" onClick={() => setEditing(false)}>
                取消
              </button>
              <button className="btn xs p" type="button" disabled={badYear || save.isPending} onClick={() => save.mutate()}>
                保存
              </button>
            </dd>
          </>
        ) : (
          <>
            <dt>作者</dt>
            <dd>{doc.meta?.author ? String(doc.meta.author) : <span className="muted">—</span>}</dd>
            <dt>年份</dt>
            <dd className="num">{doc.meta?.year != null ? String(doc.meta.year) : <span className="muted">—</span>}</dd>
          </>
        )}
        {after}
      </dl>
    </div>
  );
}

export function DocDrawer({
  docId,
  chunkId,
  editable,
  onClose,
  onOpenGuideline,
}: {
  docId: string | null;
  chunkId?: string | null;
  editable: boolean;
  onClose: () => void;
  onOpenGuideline?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const doc = useKbDocument(docId);
  const d = doc.data;
  const chunks = useChunks(d && d.status === "ready" ? d.id : null);
  const reimport = useReimport(d?.project_id ?? "");
  const del = useMutation({
    mutationFn: () => api.del(`/kb/documents/${docId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["kb-docs"] });
      message.success("已删除");
      onClose();
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const asGuideline = useMutation({
    mutationFn: () => api.patch<KbDocument>(`/kb/documents/${docId}`, { kind: "guideline" }),
    onSuccess: (g) => {
      qc.setQueryData<KbDocument[]>(["kb-docs", g.project_id], (old) => old?.map((x) => (x.id === g.id ? { ...x, ...g } : x)));
      void qc.invalidateQueries({ queryKey: ["kb-docs"] });
      qc.removeQueries({ queryKey: ["kb-doc", g.id] });
      message.success("已设为规范");
      onOpenGuideline?.(g.id);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const list = chunks.data?.pages.flatMap((p) => p.items) ?? [];
  const found = !!chunkId && list.some((c) => String(c.id) === chunkId); // ids are JSON numbers (bigint), the URL param a string

  // Load pages until the target chunk shows up, then scroll to it.
  useEffect(() => {
    if (!chunkId || found || !chunks.hasNextPage || chunks.isFetchingNextPage) return;
    void chunks.fetchNextPage();
  }, [chunkId, found, chunks]);
  useEffect(() => {
    if (!found) return;
    const t = setTimeout(() => document.getElementById(`chunk-${chunkId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 250);
    return () => clearTimeout(t);
  }, [found, chunkId]);

  return (
    <Drawer
      open={!!docId}
      onClose={onClose}
      width={640}
      destroyOnHidden
      title={
        d && (
          <span className="ellipsis" style={{ display: "block" }} title={d.title}>
            {d.title}
          </span>
        )
      }
      extra={
        d &&
        editable && (
          <span className="row" style={{ gap: 6 }}>
            {d.kind === "literature" && /\.(md|markdown|txt)$/i.test(d.source) && (
              <Popconfirm
                title="把这篇文档设为标注规范？"
                description="移到“规范”分区，可编辑正文并关联标签集"
                okText="设为规范"
                cancelText="取消"
                onConfirm={() => asGuideline.mutate()}
              >
                <button className="btn s" type="button" disabled={asGuideline.isPending || isBusyDoc(d)}>
                  <Icon name="scrolltext" size={14} />
                  设为规范
                </button>
              </Popconfirm>
            )}
            {(d.kind === "literature" || d.kind === "url") && (
              <button className="btn s" type="button" disabled={reimport.isPending || isBusyDoc(d)} onClick={() => reimport.mutate(d.id)}>
                <Icon name="retry" size={14} />
                重新导入
              </button>
            )}
            <Popconfirm title="删除这篇文档及其片段？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={() => del.mutate()}>
              <button className="btn s danger quiet" type="button">
                <Icon name="trash" size={14} />
                删除
              </button>
            </Popconfirm>
          </span>
        )
      }
    >
      {doc.isPending && <Skeleton />}
      <ErrorAlert error={doc.error} />
      {d && (
        <div className="col gap-20">
          <DocDetails
            doc={d}
            editable={editable}
            tags={
              <>
                <span className="tag t-gray">
                  <Icon name={kbDocIcon(d.kind, d.source, d.title)} size={12} />
                  {kindLabels[d.kind]}
                </span>
                <DocStatusTag doc={d} />
              </>
            }
            source={
              <>
                <dt>来源</dt>
                <dd className="mono small">{/^https?:\/\//i.test(d.source) ? <a href={d.source} target="_blank" rel="noreferrer">{d.source}</a> : d.source}</dd>
              </>
            }
            after={
              <>
                {d.meta?.pages != null && (
                  <>
                    <dt>页数</dt>
                    <dd className="num">{fmt(d.meta.pages)}</dd>
                  </>
                )}
                <dt>片段</dt>
                <dd className="num">{fmt(d.chunk_count)}</dd>
                <dt>导入</dt>
                <dd className="num">{fmtTime(d.created_at)}</dd>
              </>
            }
          />
          {d.status === "failed" && (
            <div className="alert err" role="alert">
              <Icon name="alert" size={14} />
              <span>{d.error || "导入失败"}</span>
            </div>
          )}
          {isBusyDoc(d) && (
            <div className="alert info">
              <span className="spin" style={{ width: 12, height: 12 }} />
              <span>
                正在处理，<Link to={`/p/${d.project_id}/jobs`}>查看任务</Link>
              </span>
            </div>
          )}
          <Summary doc={d} editable={editable} />
          <section className="col" style={{ gap: 8 }}>
            <div className="row">
              <span className="label grow">片段</span>
              <span className="small muted num">{fmt(d.chunk_count)}</span>
            </div>
            <ErrorAlert error={chunks.error} />
            {chunks.isPending && d.status === "ready" && <Skeleton rows={3} />}
            {list.length === 0 && !chunks.isPending && d.text_preview && <p className="sm sub" style={{ whiteSpace: "pre-wrap" }}>{d.text_preview}</p>}
            {list.map((c) => (
              <div key={c.id} id={`chunk-${c.id}`} className={`chunk ${String(c.id) === chunkId ? "on" : ""}`}>
                <div className="row small muted">
                  <span className="mono">#{c.ordinal + 1}</span>
                  <span className="mono grow ellipsis">{locatorText(c.locator)}</span>
                </div>
                <p>{c.text}</p>
              </div>
            ))}
            {chunks.hasNextPage && (
              <button className="btn s" type="button" disabled={chunks.isFetchingNextPage} onClick={() => void chunks.fetchNextPage()}>
                加载更多
              </button>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
