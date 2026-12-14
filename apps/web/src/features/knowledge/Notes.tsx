import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Dropdown, Popconfirm } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, errorCode, errorText, type Excerpt, type Job, type KbDocument, type KbLocator, type NoteRef, type SearchDefinition, type SearchOrder, type SearchScope } from "../../api";
import { Empty, ErrorAlert, OUTDATED_TEXT, QueryChip, Skeleton, Tip } from "../../components/common";
import { Markdown } from "../../components/common/Markdown";
import { useAllExcerpts } from "../../components/global/excerpts";
import { Icon, type IconName } from "../../components/Icon";
import { useJob, useJobCreated } from "../../lib/data";
import { fmt, fmtShortTime } from "../../lib/format";
import { queueNoticeKey, useQueueNotice } from "../../lib/jobWait";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { useConditionText } from "../search/definition";
import { searchTo } from "../search/links";
import { methodLabels } from "../stats/methodLabels";
import { useAutosave, type SaveState } from "./autosave";
import { createNote, knowledgeHref, locatorText, useKbDocument } from "./data";

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

export const refIcon: Record<NoteRef["kind"], IconName> = { search: "search", stat: "chart", excerpt: "filetext", chunk: "book", term: "term" };
const refKindLabel: Record<NoteRef["kind"], string> = { search: "检索", stat: "统计", excerpt: "摘录", chunk: "资料片段", term: "术语" };

/** The search a reference was kept with: for 检索 its whole record (counts as of then), for an example or a row of a
 *  result the definition alone. */
type KeptSearch = SearchOrder & { definition: SearchDefinition; counts?: { hits: number; complete: boolean } };
function keptSearch(r: NoteRef): KeptSearch | undefined {
  const s = r.ref?.search as (Partial<KeptSearch> & Partial<SearchDefinition>) | undefined;
  return s?.definition ? (s as KeptSearch) : s?.query && s.scope ? { definition: s as SearchDefinition } : undefined;
}

/** Where a note reference points: search, stats, the knowledge page (chunk / term). */
export function refLink(projectId: string, r: NoteRef): { to: string; state?: unknown } | null {
  const x = r.ref ?? {};
  const stat = x.stat_id ? { to: `/p/${projectId}/stats?stat=${encodeURIComponent(str(x.stat_id))}` } : null;
  const kept = keptSearch(r);
  const found = kept?.definition;
  switch (r.kind) {
    case "search":
      return found ? searchTo(projectId, found, kept) : null;
    case "stat":
      return stat;
    case "excerpt": {
      const q = str(x.search_query ?? x.query);
      return stat ?? (found ? searchTo(projectId, found, kept) : q ? searchTo(projectId, { query: q, scope: x.scope as SearchScope | undefined }) : null);
    }
    case "chunk":
      return x.document_id ? { to: knowledgeHref(projectId, { doc: str(x.document_id), chunk: str(x.chunk_id) }) } : null;
    case "term":
      return x.term_id ? { to: knowledgeHref(projectId, { tab: "terms", term: str(x.term_id), tq: str(x.term) }) } : null;
    default:
      return null;
  }
}

function refText(r: NoteRef): string {
  const x = r.ref ?? {};
  if (r.kind === "chunk") return [str(x.title), locatorText(x.locator as KbLocator | string | null)].filter(Boolean).join(" · ") || str(x.text).slice(0, 60) || "片段";
  if (r.kind === "term") return str(x.term) || "术语";
  // the text of an example marks the hit with ** for the note itself
  return str(x.text).replace(/\*\*/g, "").slice(0, 80) || str(x.source) || str(x.search_query ?? x.query) || refKindLabel[r.kind];
}

/** An item of 摘录 as a Markdown quote with its source and query, as the API writes it (kb._excerpt_block). */
export function excerptMarkdown(x: { text: string; source: string; ref: { search_query?: string } }): string {
  const quote = x.text
    .trim()
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  let tail = x.source ? `> —— ${x.source}` : "";
  if (x.ref.search_query) tail += `${tail ? "；" : "> —— "}查询式：\`${x.ref.search_query}\``;
  return tail ? `${quote}\n>\n${tail}` : quote;
}

/** 插入摘录: the examples and texts of 摘录, read when the list opens. */
function InsertExcerpt({ projectId, onPick }: { projectId: string; onPick: (x: Excerpt) => void }) {
  const [open, setOpen] = useState(false);
  const all = useAllExcerpts(projectId, open);
  const items = (all.data ?? []).filter((x) => x.kind === "example" || x.kind === "text");
  const none = all.error ? errorText(all.error) : all.data ? "摘录里没有例句和文字" : "正在读取…";
  return (
    <Dropdown
      trigger={["click"]}
      open={open}
      onOpenChange={setOpen}
      menu={{
        style: { maxHeight: 320, overflowY: "auto" },
        items: items.length
          ? items.map((x) => ({ key: x.id, label: <span className="ellipsis" style={{ display: "block", maxWidth: 360 }}>{x.kind === "example" ? x.content.sentence : x.text}</span> }))
          : [{ key: "none", disabled: true, label: none }],
        onClick: ({ key }) => {
          const x = items.find((i) => i.id === key);
          if (x) onPick(x);
        },
      }}
    >
      <button className="btn xs" type="button">
        <Icon name="insert" size={14} />
        插入摘录
        <Icon name="down" size={12} />
      </button>
    </Dropdown>
  );
}

/** 引用: what the note cites, each opening where it is from. */
function NoteRefs({ projectId, refs }: { projectId: string; refs: NoteRef[] }) {
  const searches = refs.map((r) => keptSearch(r)?.definition);
  const conditions = useConditionText(projectId, searches);
  const textOf = (r: NoteRef): React.ReactNode => {
    const x = r.ref ?? {};
    if (r.kind === "search") {
      const found = keptSearch(r);
      const text = found && conditions(found.definition, found.sample);
      return (
        <>
          <QueryChip q={found?.definition.query ?? str(x.search_query ?? x.query)} />
          {text && ` · ${text}`}
        </>
      );
    }
    if (r.kind === "stat") return [methodLabels[x.method as keyof typeof methodLabels] ?? "统计结果", str(x.row_label)].filter(Boolean).join(" · ");
    return refText(r);
  };
  return (
    <div className="card-pad col" style={{ gap: 6, paddingTop: 10 }}>
      {refs.map((r, i) => {
        const link = refLink(projectId, r);
        const counts = r.kind === "search" ? keptSearch(r)?.counts : undefined;
        const text = <span className="ellipsis">{link ? <Link {...link}>{textOf(r)}</Link> : textOf(r)}</span>;
        return (
          <div className="ref-row" key={i}>
            <Icon name={refIcon[r.kind] ?? "link"} size={14} />
            <span className="tag t-gray">{refKindLabel[r.kind] ?? r.kind}</span>
            {r.kind === "search" && !link ? <Tip title={OUTDATED_TEXT}>{text}</Tip> : text}
            {counts && <span className="num nowrap">· {counts.complete ? `${fmt(counts.hits)} 次` : "计数未完成"}</span>}
          </div>
        );
      })}
    </div>
  );
}

const saveLabel: Record<SaveState, string> = { saved: "已保存", dirty: "未保存", saving: "保存中", error: "保存失败" };

/** Title + Markdown body with 1 s autosave, explicit 保存, preview, refs and export. */
export function NoteEditor({ note, editable }: { note: KbDocument; editable: boolean }) {
  const isDemo = useIsDemo();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body ?? "");
  const [preview, setPreview] = useState(!editable);
  // the updated_at this editor's content is based on (409 NOTE_CONFLICT when the note changed since)
  const version = useRef(note.updated_at);
  const [conflict, setConflict] = useState<{ title: string; body: string; loaded: boolean } | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  /** The quote is in the body already: the reference only records it. */
  async function recordRef(x: Excerpt) {
    try {
      await api.post(`/kb/documents/${note.id}/refs`, { kind: "excerpt", ref: { excerpt_id: x.id }, append: false });
      void qc.invalidateQueries({ queryKey: ["kb-doc", note.id] });
    } catch (e) {
      message.error(errorText(e));
    }
  }
  function insertExcerpt(x: Excerpt) {
    const el = textRef.current;
    const at = el ? el.selectionStart : body.length;
    const before = body.slice(0, at).replace(/\s*$/, "");
    const after = body.slice(at).replace(/^\s*/, "");
    const block = excerptMarkdown(x);
    const next = `${before}${before ? "\n\n" : ""}${block}${after ? `\n\n${after}` : "\n"}`;
    setBody(next);
    auto.change({ title, body: next });
    void recordRef(x);
  }
  const auto = useAutosave(
    async (v: { title: string; body: string }) => {
      let saved: KbDocument;
      try {
        saved = await api.patch<KbDocument>(`/kb/documents/${note.id}`, { title: v.title.trim() || "未命名笔记", body: v.body, base_updated_at: version.current });
      } catch (e) {
        if (errorCode(e) === "NOTE_CONFLICT") setConflict({ ...v, loaded: false });
        throw e;
      }
      version.current = saved.updated_at;
      qc.setQueryData<KbDocument>(["kb-doc", note.id], (old) => (old ? { ...old, ...saved, body: v.body } : old));
      qc.setQueryData<KbDocument[]>(["kb-docs", note.project_id], (old) => old?.map((d) => (d.id === note.id ? { ...d, title: saved.title ?? v.title, updated_at: saved.updated_at ?? d.updated_at } : d)));
    },
    1000,
    !!conflict && !conflict.loaded,
  );
  // A newer server version (the assistant appended) replaces the content while nothing is unsaved;
  // with local edits pending the save gets 409 and the conflict box takes over.
  useEffect(() => {
    // only newer: a refetch that started before this editor's own save may land after it
    if (!(Date.parse(note.updated_at) > Date.parse(version.current)) || auto.state !== "saved" || conflict) return;
    version.current = note.updated_at;
    setTitle(note.title);
    setBody(note.body ?? "");
  }, [note.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The other version replaces the editor's content; the local one stays in the conflict box to copy from. */
  async function loadLatest() {
    const mine = { title, body };
    try {
      const latest = await api.get<KbDocument>(`/kb/documents/${note.id}`);
      auto.discard();
      version.current = latest.updated_at;
      setTitle(latest.title);
      setBody(latest.body ?? "");
      qc.setQueryData<KbDocument>(["kb-doc", note.id], latest);
      setConflict({ ...mine, loaded: true });
    } catch (e) {
      message.error(errorText(e));
    }
  }
  async function copyLocal() {
    if (!conflict) return;
    try {
      // before the other version is loaded the editor still holds the local text
      await navigator.clipboard.writeText(conflict.loaded ? conflict.body : body);
      message.success("已复制本地内容");
    } catch (e) {
      message.error(errorText(e));
    }
  }
  const [exportId, setExportId] = useState<string | null>(null);
  const exported = useJob(exportId);
  const exportJob = useMutation({
    mutationFn: async (format: "docx" | "md") => {
      await auto.flush();
      return api.post<Job>(`/kb/documents/${note.id}/export`, { format });
    },
    onSuccess: (j) => {
      setExportId(j.id);
      jobCreated(note.project_id);
      message.success({
        key: queueNoticeKey(j.id),
        content: (
          <span>
            已创建导出任务，<Link to={`/p/${note.project_id}/jobs`}>查看任务</Link>
          </span>
        ),
      });
    },
    onError: (e) => void message.error(errorText(e)),
  });
  // a queued export says where it stands; the task tray takes it from there
  useQueueNotice(exportId ? exported.data : null, `导出 ${(exportJob.variables ?? "").toUpperCase()}`.trim());
  const del = useMutation({
    mutationFn: () => api.del(`/kb/documents/${note.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["kb-docs", note.project_id] });
      message.success("已删除");
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const refs = note.refs ?? [];

  return (
    <div className="col" style={{ gap: 16 }}>
      <article className="card">
        <div className="card-head">
          {editable ? (
            <input
              className="note-title"
              value={title}
              aria-label="笔记标题"
              onChange={(e) => {
                setTitle(e.target.value);
                auto.change({ title: e.target.value, body });
              }}
            />
          ) : (
            <b className="grow">{title}</b>
          )}
          {editable && (
            <span
              className={`small nowrap ${auto.state === "error" ? "" : "muted"}`}
              style={auto.state === "error" ? { color: "var(--err)" } : undefined}
              title={`更新于 ${fmtShortTime(note.updated_at)}`}
              data-testid="save-state"
            >
              {saveLabel[auto.state]}
              {auto.state === "error" && auto.error ? `：${errorText(auto.error)}` : ""}
            </span>
          )}
          {editable && auto.state !== "saved" && (
            <button className="btn xs" type="button" disabled={auto.state === "saving"} onClick={() => void auto.flush()}>
              保存
            </button>
          )}
          {((editable && !preview) || isDemo) && (
            <DemoGuard action="excerpt">
              <InsertExcerpt projectId={note.project_id} onPick={insertExcerpt} />
            </DemoGuard>
          )}
          <div className="seg-mini" role="tablist" aria-label="视图">
            {(editable || isDemo) && (
              <DemoGuard action="knowledge">
                <button type="button" role="tab" aria-selected={!preview} onClick={() => setPreview(false)}>
                  编辑
                </button>
              </DemoGuard>
            )}
            <button type="button" role="tab" aria-selected={preview} onClick={() => setPreview(true)}>
              预览
            </button>
          </div>
          <DemoGuard action="export">
            <Dropdown
              trigger={["click"]}
              disabled={exportJob.isPending}
              menu={{
                items: [
                  { key: "docx", label: "DOCX" },
                  { key: "md", label: "Markdown" },
                ],
                onClick: ({ key }) => exportJob.mutate(key as "docx" | "md"),
              }}
            >
              <button className="btn xs" type="button" disabled={exportJob.isPending}>
                <Icon name="download" size={14} />
                导出
                <Icon name="down" size={12} />
              </button>
            </Dropdown>
          </DemoGuard>
          {editable && (
            <Popconfirm title="删除这篇笔记？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={() => del.mutate()}>
              <button className="btn xs ghost icon danger" type="button" aria-label="删除笔记">
                <Icon name="trash" size={14} />
              </button>
            </Popconfirm>
          )}
        </div>
        {conflict && (
          <div className="card-pad col" style={{ gap: 8, paddingBottom: 0 }}>
            <div className="alert err" role="alert">
              <span className="grow">{conflict.loaded ? "已载入最新版本，本地内容如下，可复制后合并" : "笔记已被更新（他人编辑或助手追加），请载入最新版本后合并"}</span>
              <button className="btn xs" type="button" onClick={() => void copyLocal()}>
                <Icon name="copy" size={14} />
                复制本地内容
              </button>
              {conflict.loaded ? (
                <button className="btn xs" type="button" onClick={() => setConflict(null)}>
                  关闭
                </button>
              ) : (
                <button className="btn xs" type="button" onClick={() => void loadLatest()}>
                  载入最新版本
                </button>
              )}
            </div>
            {conflict.loaded && <textarea className="md-input" aria-label="本地内容" readOnly rows={8} value={conflict.body} />}
          </div>
        )}
        <div className="card-pad">
          {preview ? (
            body.trim() ? <Markdown text={body} /> : <span className="muted sm">空笔记</span>
          ) : (
            <textarea
              ref={textRef}
              className="md-input"
              aria-label="笔记正文"
              rows={Math.max(16, body.split("\n").length + 2)}
              value={body}
              placeholder="Markdown"
              onChange={(e) => {
                setBody(e.target.value);
                auto.change({ title, body: e.target.value });
              }}
            />
          )}
        </div>
      </article>
      <section className="card" aria-label="引用">
        <div className="card-head">
          <h2>引用</h2>
          <div className="grow" />
          <span className="small muted num">{refs.length}</span>
        </div>
        {refs.length === 0 ? (
          <Empty icon="link" text="暂无引用。插入的摘录和助手保存的内容会出现在这里" />
        ) : (
          <NoteRefs projectId={note.project_id} refs={refs} />
        )}
      </section>
    </div>
  );
}

function NotePane({ noteId, editable }: { noteId: string; editable: boolean }) {
  const note = useKbDocument(noteId);
  // read again in vain, the note stays, and what is being written in it
  return (
    <div className="col" style={{ gap: 12 }}>
      <ErrorAlert error={note.error} />
      {note.data ? <NoteEditor key={note.data.id} note={note.data} editable={editable} /> : !note.error && <div className="card"><Skeleton rows={6} /></div>}
    </div>
  );
}

export default function NotesTab({
  projectId,
  docs,
  editable,
  selected,
  onSelect,
}: {
  projectId: string;
  docs: KbDocument[];
  editable: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const notes = docs.filter((d) => d.kind === "note").sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const current = selected && notes.some((n) => n.id === selected) ? selected : (notes[0]?.id ?? null);
  const create = useMutation({
    mutationFn: () => createNote(projectId, "未命名笔记", ""),
    onSuccess: (n) => {
      qc.setQueryData<KbDocument[]>(["kb-docs", projectId], (old) => (old ? [n, ...old] : old));
      void qc.invalidateQueries({ queryKey: ["kb-docs", projectId] });
      onSelect(n.id);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const isDemo = useIsDemo();
  return (
    <section className="kb-split">
      <div className="card" style={{ padding: 10 }}>
        {(editable || isDemo) && (
          <DemoGuard action="knowledge">
            <button className="btn s soft" type="button" style={{ width: "100%", marginBottom: 6 }} disabled={create.isPending} onClick={() => create.mutate()}>
              <Icon name="plus" size={14} />
              新建笔记
            </button>
          </DemoGuard>
        )}
        {notes.length === 0 && <Empty icon="notebookpen" text="暂无笔记" />}
        {notes.map((n) => (
          <button key={n.id} className={`list-item ${n.id === current ? "on" : ""}`} type="button" style={{ width: "100%" }} onClick={() => onSelect(n.id)}>
            <span className="grow" style={{ textAlign: "left" }}>
              <span className="li-title ellipsis" style={{ display: "block" }}>
                {n.title || "未命名笔记"}
              </span>
              <span className="small muted mono">{fmtShortTime(n.updated_at)}</span>
            </span>
          </button>
        ))}
      </div>
      {current ? <NotePane key={current} noteId={current} editable={editable} /> : (editable || isDemo) && <Empty icon="notebookpen" text="新建一篇笔记，或在助手的回答下用“笔记”保存" />}
    </section>
  );
}
