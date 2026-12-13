import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, InputNumber, Modal, Popconfirm, Radio, Select } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText, type Job, type KbDocument, type Scope, type Term, type TermBatch, type TermPage, type TermPatch, type TermSelection } from "../../api";
import { Empty, ErrorAlert } from "../../components/common";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { useOptionalShell } from "../../components/shell/shell";
import { EditTable, TableSearch, useTableView, viewQuery, withCondition, type CellChange, type EditColumn, type EditTableHandle, type Selection } from "../../components/table";
import { scopeBlock } from "../../lib/corpusReady";
import { canEdit, canWriteTerms, notifiedJobs, quietJobs, useCorpora, useJob, useJobCreated, useMe, useProject, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { JobWait, queueNoticeKey, useQueueNotice } from "../../lib/jobWait";
import { languageOptions, languageText } from "../corpora/CorpusMeta";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { setExampleTerm, termPages, termQuery, usePutTerm } from "./data";
import { SendNotice, useModelHost } from "./SendNotice";
import TermDomain from "./TermDomain";
import { TermDrawer } from "./TermDrawer";
import { FIRST, TranslationsEditor, type Place } from "./TermTranslations";

/* ---------- 抽取术语, 导出 ---------- */

function ExtractDialog({
  projectId,
  open,
  docs,
  onClose,
  onStarted,
}: {
  projectId: string;
  open: boolean;
  docs: KbDocument[];
  onClose: () => void;
  onStarted: (job: Job) => void;
}) {
  const shell = useOptionalShell();
  const [source, setSource] = useState<"corpus" | "literature">("corpus");
  const [scope, setScope] = useState<Scope | null>(shell?.scope ?? null);
  const [method, setMethod] = useState<"pos_pattern" | "model">("pos_pattern");
  const [top, setTop] = useState(100);
  const [docIds, setDocIds] = useState<string[]>([]);
  const lit = docs.filter((d) => (d.kind === "literature" || d.kind === "url") && d.status === "ready");
  const start = useMutation({
    mutationFn: () =>
      api.post<Job>(
        `/projects/${projectId}/kb/terms/extract`,
        source === "corpus" ? { source, scope, method, top } : { source, document_ids: docIds, method: "model" },
      ),
    onSuccess: (job) => {
      onStarted(job);
      onClose();
    },
  });
  const corpora = useCorpora(projectId);
  const subcorpora = useSubcorpora(projectId);
  const block = source === "corpus" ? scopeBlock(scope, corpora.data?.items ?? [], subcorpora.data?.items ?? []) : null;
  const ok = source === "corpus" ? !!scope && !block : docIds.length > 0;
  const modelHost = useModelHost(open);
  return (
    <Modal title="抽取术语" open={open} onCancel={onClose} okText="开始抽取" cancelText="取消" onOk={() => start.mutate()} okButtonProps={{ disabled: !ok, loading: start.isPending, title: block?.text }} destroyOnHidden>
      <div className="col" style={{ gap: 14 }}>
        <div className="field">
          <span className="label">来源</span>
          <Radio.Group value={source} onChange={(e) => setSource(e.target.value)}>
            <Radio.Button value="corpus">语料</Radio.Button>
            <Radio.Button value="literature">文献</Radio.Button>
          </Radio.Group>
        </div>
        {source === "corpus" ? (
          <>
            <div className="field">
              <span className="label">范围</span>
              <ScopeSelect projectId={projectId} value={scope} onChange={setScope} width={320} />
            </div>
            <div className="field">
              <span className="label">方法</span>
              <Radio.Group value={method} onChange={(e) => setMethod(e.target.value)}>
                <Radio value="pos_pattern">词性模式</Radio>
                <Radio value="model">对话模型</Radio>
              </Radio.Group>
            </div>
            <div className="field">
              <span className="label">候选数</span>
              <InputNumber min={1} max={500} value={top} onChange={(v) => setTop(v ?? 100)} />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <span className="label">文献</span>
              <Select
                mode="multiple"
                value={docIds}
                onChange={setDocIds}
                placeholder={lit.length ? "选择文献" : "没有可检索的文献"}
                options={lit.map((d) => ({ value: d.id, label: d.title }))}
                optionFilterProp="label"
              />
            </div>
            <div className="small muted">方法：对话模型</div>
          </>
        )}
        {source === "literature" ? <SendNotice what="文献文本" host={modelHost} /> : method === "model" && <SendNotice what="候选术语列表" host={modelHost} />}
        <ErrorAlert error={start.error} />
      </div>
    </Modal>
  );
}

/** 抽取完成 message with why terms were skipped or none came out (kb_extract result). */
export function extractSummary(r: Record<string, unknown>): string {
  const n = (k: string) => Number(r[k] ?? 0);
  const parts = [`新增 ${fmt(n("created"))} 条待确认`];
  const existing = Array.isArray(r.skipped_existing) ? (r.skipped_existing as string[]) : [];
  if (n("skipped")) parts.push(`跳过 ${fmt(n("skipped"))} 条（术语表中已有${existing.length ? `：${existing.slice(0, 5).join("、")}${existing.length > 5 ? " 等" : ""}` : ""}）`);
  if (r.pool === 0) parts.push(`范围内没有出现 ${fmt(n("min_freq") || 2)} 次及以上的词性模式组合`);
  else if (r.pool != null && n("candidates") < n("pool")) parts.push(`模型从 ${fmt(n("pool"))} 条候选中保留 ${fmt(n("candidates"))} 条`);
  if (r.segments != null) parts.push(`文献按 ${fmt(n("segments"))} 段读取`);
  // documents longer than the segment limit: only their first segments were read
  if (Array.isArray(r.truncated)) parts.push(...(r.truncated as string[]));
  return `抽取完成：${parts.join("；")}`;
}

/** Watches an extraction job and tells its result, with 查看 for the terms it added. */
function ExtractWatcher({ jobId, onDone, onAdded, onShow }: { jobId: string; onDone: () => void; onAdded: () => void; onShow: () => void }) {
  const job = useJob(jobId, 1500);
  const show = useRef(onShow);
  show.current = onShow;
  const { message } = App.useApp();
  const state = job.data?.state;
  // told here: no second notice by the task tray, which tells those that finish after the page was left
  useEffect(() => {
    quietJobs.add(jobId);
    return () => void quietJobs.delete(jobId);
  }, [jobId]);
  useEffect(() => {
    if (!state || state === "queued" || state === "running") return;
    notifiedJobs.add(jobId);
    if (state === "succeeded") {
      const r = job.data?.result ?? {};
      const text = extractSummary(r);
      const key = `extract-${jobId}`;
      const open = () => {
        show.current();
        message.destroy(key);
      };
      if (Number(r.created ?? 0) > 0)
        message.success({
          key,
          duration: 8,
          content: (
            <>
              {text}
              <button type="button" className="btn xs" style={{ marginLeft: 12 }} onClick={open}>
                查看
              </button>
            </>
          ),
        });
      else message.warning(text, 8);
      onAdded();
    } else if (state === "failed") message.error(`抽取失败：${job.data?.error?.message ?? ""}`);
    onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  const queued = state === "queued";
  return (
    <span className={`tag ${queued ? "t-gray" : "t-run"}`}>
      {!queued && <span className="spin" style={{ width: 9, height: 9 }} />}
      <JobWait job={job.data}>抽取中{job.data?.progress.total ? ` ${fmt(job.data.progress.done)} / ${fmt(job.data.progress.total)}` : ""}</JobWait>
    </span>
  );
}

export type TermFormat = "csv" | "xlsx" | "tbx";
export const TERM_FORMATS: { key: TermFormat; label: string }[] = [
  { key: "csv", label: "CSV" },
  { key: "xlsx", label: "XLSX" },
  { key: "tbx", label: "TBX" },
];

export function useTermExport(projectId: string) {
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const m = useMutation({
    mutationFn: (format: TermFormat) => api.post<Job>(`/projects/${projectId}/kb/terms/export`, { format }),
    onSuccess: (j) => {
      setJobId(j.id);
      jobCreated(projectId);
      message.success({
        key: queueNoticeKey(j.id),
        content: (
          <span>
            已创建导出任务，<Link to={`/p/${projectId}/jobs`}>查看任务</Link>
          </span>
        ),
      });
    },
    onError: (e) => void message.error(errorText(e)),
  });
  // a queued export says where it stands; the task tray takes it from there
  useQueueNotice(jobId ? job.data : null, `导出 ${(m.variables ?? "").toUpperCase()}`.trim());
  return m;
}

/* ---------- the table ---------- */

/** A row added here and not saved yet: it becomes a term once 术语 is filled. */
const isNew = (t: Term) => t.id.startsWith("new-");
const newRow = (id: string, projectId: string): Term => ({
  id,
  project_id: projectId,
  term: "",
  language: "",
  translations: [],
  definition: null,
  domain: null,
  examples: [],
  source: "manual",
  status: "draft",
  created_by: "",
  confirmed_by: null,
  created_at: "",
  updated_at: "",
});

const NONE: Term[] = [];
/** Whether a condition on the status leaves one status alone. */
const only = (condition: unknown, status: Term["status"]) => Array.isArray(condition) && condition.length === 1 && condition[0] === status;

const STATUS: [Term["status"] | null, string][] = [
  [null, "全部"],
  ["draft", "待确认"],
  ["confirmed", "已确认"],
];

/** 术语 (contracts/p19.md §2.5): the terms of the project as a table edited in place. */
export default function TermsTab({ projectId, docs, openTermId, onOpenTerm }: { projectId: string; docs: KbDocument[]; openTermId: string | null; onOpenTerm: (id: string | null) => void }) {
  const qc = useQueryClient();
  const { message, modal } = App.useApp();
  const demo = useIsDemo();
  const project = useProject();
  const me = useMe();
  // visitors of the demo project see the controls and are told to sign in
  const may = canWriteTerms(project.data) || demo;
  const mayDeleteAll = canEdit(project.data) || demo;
  const jobCreated = useJobCreated();
  const [creating, setCreating] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractJob, setExtractJob] = useState<string | null>(null);
  const [domainFor, setDomainFor] = useState<Selection | null>(null);
  const table = useRef<EditTableHandle>(null);

  const [view, setView] = useTableView();
  // a link to a term names it: the table shows its row behind the drawer
  const [params, setParams] = useSearchParams();
  const named = params.get("tq");
  useEffect(() => {
    if (named === null) return;
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const k of ["tq", "filter", "sort", "page"]) next.delete(k);
        next.set("q", named);
        return next;
      },
      { replace: true },
    );
  }, [named, setParams]);
  useEffect(() => setExampleTerm(null), []);

  const query = viewQuery(view);
  const terms = useQuery({
    queryKey: [...termPages(projectId), query],
    queryFn: () => api.get<TermPage>(`/projects/${projectId}/kb/terms`, query),
    placeholderData: (before: TermPage | undefined) => before,
    enabled: named === null,
  });
  const data = terms.data;
  const items = data?.items;

  /* ---------- rows added here: at the top until other conditions are chosen ---------- */
  const at = JSON.stringify(query);
  const [fresh, setFresh] = useState<{ at: string; rows: Term[] }>({ at, rows: NONE });
  // gone with them, also when the user comes back
  if (fresh.at !== at && fresh.rows.length) setFresh({ at, rows: NONE });
  const added = fresh.at === at ? fresh.rows : NONE;
  const changeAdded = (change: (rows: Term[]) => Term[]) => setFresh((now) => ({ at, rows: change(now.at === at ? now.rows : NONE) }));
  // a row keeps its key when the term is saved and gets an id: the cells next to it may be open
  const keys = useRef(new Map<string, string>());
  const rowId = useCallback((t: Term) => keys.current.get(t.id) ?? t.id, []);
  const rows = useMemo(() => items && [...added, ...items.filter((t) => !added.some((a) => rowId(a) === rowId(t)))], [added, items, rowId]);
  const numbered = useRef(0);
  // new rows on their way to the server: the next term is another one
  const sending = useRef(new Set<string>());
  const create = () => {
    const open = added.find((t) => isNew(t) && !sending.current.has(t.id));
    const id = open?.id ?? `new-${++numbered.current}`;
    if (!open) changeAdded((list) => [newRow(id, projectId), ...list]);
    setCreating(id);
  };
  /** In a row added here Enter goes 术语, 译名, then to the next new term; it never runs on into the terms that were
   * there, where the next word typed would replace one. */
  const isAdded = (t: Term) => added.some((a) => rowId(a) === rowId(t));
  const enterTo = (t: Term, key: string) => {
    if (!isAdded(t) || t.translations.length) return undefined;
    return key === "term" ? "translations" : key === "translations" ? create : undefined;
  };
  useEffect(() => {
    if (!creating) return;
    setCreating(null);
    table.current?.edit(creating, "term");
  }, [creating]);

  // every row seen, for what is chosen on other pages
  const seen = useRef(new Map<string, Term>());
  for (const t of rows ?? []) seen.current.set(rowId(t), t);

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / view.pageSize));
  useEffect(() => {
    if (data && !terms.isPlaceholderData && view.page > pages) setView({ page: pages });
  }, [data, terms.isPlaceholderData, view.page, pages, setView]);

  /** Terms were added, or are gone or changed together: everything is read again, a row not saved yet stays. */
  const reread = () => {
    changeAdded((list) => list.filter(isNew));
    void qc.invalidateQueries({ queryKey: ["kb-terms", projectId] });
  };

  /* ---------- one cell ---------- */
  const putTerm = usePutTerm(projectId);
  const putRow = (t: Term) => {
    changeAdded((list) => list.map((x) => (rowId(x) === rowId(t) ? t : x)));
    putTerm(t);
  };
  const save = async ({ row, key, value, base }: CellChange<Term>): Promise<Term> => {
    if (isNew(row)) {
      if (key !== "term") throw new Error("请先填好术语");
      sending.current.add(row.id);
      const t = await api.post<Term>(`/projects/${projectId}/kb/terms`, { term: value }).finally(() => sending.current.delete(row.id));
      keys.current.set(t.id, row.id);
      // counted here, also where it does not meet the search: it stands in the table. Reading the page again would move
      // the rows edited on it
      qc.setQueryData<TermPage>([...termPages(projectId), query], (p) => p && { ...p, items: [t, ...p.items], total: p.total + 1, counts: { ...p.counts, draft: p.counts.draft + 1 } });
      void qc.invalidateQueries({ queryKey: ["kb-terms", projectId], predicate: (q) => q.queryKey[2] !== "table" });
      return t;
    }
    // what the server filled in for a term added here was not on the page when its next cell opened
    const before = keys.current.has(row.id) ? row[key as keyof Term] : base;
    return api.patch<Term>(`/kb/terms/${row.id}`, { [key]: value, base: { [key]: before } } as TermPatch);
  };

  const remove = useMutation({
    mutationFn: (t: Term) => api.del(`/kb/terms/${t.id}`),
    onSuccess: (_, t) => {
      table.current?.removed(rowId(t));
      reread();
      message.success("已删除");
    },
    onError: (e) => void message.error(errorText(e)),
  });

  /* ---------- chosen rows ---------- */
  const chosenTerms = (s: Selection) => s.ids.flatMap((id) => seen.current.get(id) ?? []);
  const search = view.q ? { q: view.q } : {};
  const selectionOf = (s: Selection): TermSelection => (s.all ? { filter: view.filter, ...search } : { term_ids: chosenTerms(s).map((t) => t.id) });
  const draftsIn = (s: Selection) => (!s.all ? chosenTerms(s).filter((t) => t.status === "draft").length : only(view.filter.status, "confirmed") ? 0 : (data?.counts.draft ?? 0));
  const change = (chosen: TermSelection, set: TermBatch["set"]) => api.patch<{ updated: number }>(`/projects/${projectId}/kb/terms`, { ...chosen, set });
  const confirm = useMutation({
    mutationFn: (s: Selection) =>
      change(s.all ? { filter: { ...view.filter, status: ["draft"] }, ...search } : { term_ids: chosenTerms(s).flatMap((t) => (t.status === "draft" ? [t.id] : [])) }, { status: "confirmed" }),
    onSuccess: ({ updated }, s) => {
      message.success(`已确认 ${fmt(updated)} 条`);
      s.clear();
      reread();
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const deleteChosen = (s: Selection) =>
    modal.confirm({
      title: `删除 ${fmt(s.count)} 条术语？`,
      content: "例句会一并删除。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          const { deleted } = await api.post<{ deleted: number }>(`/projects/${projectId}/kb/terms/delete`, selectionOf(s));
          message.success(`已删除 ${fmt(deleted)} 条`);
          s.clear();
          reread();
        } catch (e) {
          message.error(errorText(e));
        }
      },
    });

  /* ---------- columns ---------- */
  const start = useRef<Place>(FIRST);
  // the columns stay the same while the page draws: what their buttons do is read when pressed
  const acts = {
    open: onOpenTerm,
    remove: remove.mutate,
    drop: (t: Term) => {
      table.current?.removed(t.id);
      changeAdded((list) => list.filter((x) => x.id !== t.id));
    },
    reread,
  };
  const act = useRef(acts);
  act.current = acts;
  const inUse = [...new Set([...(data?.domains ?? []), ...(rows ?? []).flatMap((t) => t.domain ?? [])])].sort((a, b) => a.localeCompare(b, "zh")).join("\n");
  const domains = useMemo(() => (inUse ? inUse.split("\n") : []), [inUse]);
  const meId = me.data?.id;
  const columns = useMemo<EditColumn<Term>[]>(
    () => [
      {
        key: "term",
        title: "术语",
        width: 200,
        fixed: true,
        sort: "term",
        value: (t) => t.term || null,
        render: (_, v) => <span className="term-name">{String(v ?? "")}</span>,
        edit: { type: "text", maxLength: 200, check: (v) => (v ? null : "请填写术语") },
      },
      {
        key: "language",
        title: "语言",
        width: 80,
        value: (t) => t.language || null,
        text: (v) => (v ? languageText(String(v)) : ""),
        edit: { type: "select", options: languageOptions },
        filter: { type: "values", options: languageOptions, empty: false },
      },
      {
        key: "translations",
        title: "译名",
        width: 220,
        value: (t) => t.translations,
        text: (v) => ((v ?? []) as Term["translations"]).map((t) => t.text).join("；"),
        render: (_, v) =>
          ((v ?? []) as Term["translations"]).map((t, line) => (
            <span key={line} onMouseDown={() => (start.current = { line, field: "text" })}>
              {line > 0 && "；"}
              {t.text}
            </span>
          )),
        edit: (t) => ({ type: "custom", editor: ({ draft, setDraft }) => <TranslationsEditor draft={draft} setDraft={setDraft} language={t.language} start={start} /> }),
      },
      {
        key: "translation_language",
        title: "译名语言",
        width: 104,
        opens: "translations",
        value: (t) => t.translations.map((x) => x.language),
        text: (v) => [...new Set(v as string[])].map(languageText).join("；"),
        render: (_, v) =>
          [...new Set(v as string[])].map((code, i) => (
            <span key={code} onMouseDown={() => (start.current = { line: (v as string[]).indexOf(code), field: "language" })}>
              {i > 0 && "；"}
              {languageText(code)}
            </span>
          )),
        filter: { type: "values", options: languageOptions },
      },
      {
        key: "domain",
        title: "领域",
        width: 120,
        sort: "domain",
        value: (t) => t.domain,
        edit: { type: "text", options: domains, maxLength: 200 },
        filter: domains.length && domains.length <= 20 ? { type: "values", options: domains.map((value) => ({ value })) } : { type: "text" },
      },
      { key: "definition", title: "定义", width: 280, grow: true, value: (t) => t.definition, edit: { type: "textarea", maxLength: 5000, minWidth: 360 }, filter: { type: "text" } },
      {
        key: "status",
        title: "状态",
        width: 96,
        fixed: "right",
        wrap: true,
        value: (t) => t.status,
        filter: { type: "values", hidden: true },
        render: (t, v) => {
          if (isNew(t)) return null;
          const done = v === "confirmed";
          if (!may) return <span className={`tag ${done ? "t-ok" : "t-gray"}`}>{done ? "已确认" : "待确认"}</span>;
          return (
            <DemoGuard action="terms">
              <button
                type="button"
                className={done ? "tag t-ok term-done" : "btn xs"}
                aria-label={done ? `「${t.term}」已确认，改回待确认` : `确认「${t.term}」`}
                title={done ? "改回待确认" : undefined}
                // the second click of a double click would take it back
                onClick={(e) => e.detail < 2 && table.current?.save(rowId(t), "status", done ? "draft" : "confirmed")}
              >
                {done ? "已确认" : "确认"}
              </button>
            </DemoGuard>
          );
        },
      },
      {
        key: "examples",
        title: "例句",
        width: 64,
        fixed: "right",
        align: "right",
        value: (t) => t.examples.length,
        render: (t, v) =>
          !isNew(t) && (
            <button type="button" className="linkish term-n" aria-label={`「${t.term}」的例句，${fmt(v as number)} 条`} onClick={() => act.current.open(t.id)}>
              {fmt(v as number)}
            </button>
          ),
      },
      ...(may
        ? [
            {
              key: "delete",
              title: "",
              label: "删除",
              width: 44,
              fixed: "right" as const,
              value: () => null,
              render: (t: Term) => {
                if (!isNew(t) && !mayDeleteAll && t.created_by !== meId) return null;
                const icon = (
                  <button
                    type="button"
                    className="btn ghost icon xs danger et-hover"
                    aria-label={t.term ? `删除术语「${t.term}」` : "删除空行"}
                    title={t.term ? "删除术语" : "删除空行"}
                    onClick={isNew(t) ? () => act.current.drop(t) : undefined}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                );
                if (isNew(t)) return icon;
                if (demo) return <DemoGuard action="terms">{icon}</DemoGuard>;
                return (
                  <Popconfirm title="删除这条术语？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" placement="topRight" onConfirm={() => act.current.remove(t)}>
                    {icon}
                  </Popconfirm>
                );
              },
            },
          ]
        : []),
    ],
    [domains, may, mayDeleteAll, meId, demo, rowId],
  );

  /* ---------- the term in the address ---------- */
  const one = useQuery({ ...termQuery(openTermId), placeholderData: () => rows?.find((t) => t.id === openTermId) });

  const status = only(view.filter.status, "draft") ? "draft" : only(view.filter.status, "confirmed") ? "confirmed" : null;
  const counts = data?.counts;
  const count = (key: Term["status"] | null) => counts && fmt(key ? counts[key] : counts.draft + counts.confirmed);

  return (
    <section className="card term-tab" aria-label="术语">
      <EditTable<Term>
        ref={table}
        label="术语"
        unit="条"
        columns={columns}
        rows={rows}
        total={total}
        rowId={rowId}
        rowName={(t) => t.term || "新术语"}
        loading={terms.isFetching}
        error={data ? null : terms.error}
        onReload={() => {
          changeAdded((list) => list.filter(isNew));
          void terms.refetch().then((r) => r.data && r.error && message.error(errorText(r.error)));
        }}
        view={view}
        onView={setView}
        meetsSearch={(t, q) => [t.term, ...t.translations.map((x) => x.text)].some((text) => text.toLowerCase().includes(q.toLowerCase()))}
        editable={may}
        onSave={save}
        onRow={putRow}
        enterTo={enterTo}
        goesOn={(from, to) => !isAdded(from) || isAdded(to)}
        guard={demo ? (cell) => <DemoGuard action="terms">{cell}</DemoGuard> : undefined}
        selectable={(t) => !isNew(t)}
        batch={(s) => (
          <>
            {draftsIn(s) > 0 && (
              <DemoGuard action="terms">
                <button type="button" className="btn s p" disabled={confirm.isPending} onClick={() => confirm.mutate(s)}>
                  确认 {fmt(draftsIn(s))} 条
                </button>
              </DemoGuard>
            )}
            <DemoGuard action="terms">
              <button type="button" className="btn s" onClick={() => setDomainFor(s)}>
                改领域
              </button>
            </DemoGuard>
            <DemoGuard action="terms">
              <button type="button" className="btn s danger" onClick={() => deleteChosen(s)}>
                删除 {fmt(s.count)} 条
              </button>
            </DemoGuard>
          </>
        )}
        toolbar={
          <>
            <TableSearch placeholder="术语或译名包含" value={view.q} onSearch={(q) => setView({ q })} />
            <div className="seg-mini" role="tablist" aria-label="状态">
              {STATUS.map(([key, label]) => (
                <button key={label} type="button" role="tab" aria-selected={status === key} onClick={() => setView({ filter: withCondition(view.filter, "status", key ? [key] : undefined) })}>
                  {label} {count(key)}
                </button>
              ))}
            </div>
          </>
        }
        actions={
          <>
            {extractJob && <ExtractWatcher jobId={extractJob} onDone={() => setExtractJob(null)} onAdded={() => table.current?.whenIdle(() => act.current.reread())} onShow={() => setView({ q: "", filter: { status: ["draft"] }, sort: null })} />}
            {may && (
              <>
                <DemoGuard action="terms">
                  <button className="btn s" type="button" onClick={() => setExtracting(true)} disabled={!!extractJob}>
                    抽取术语
                  </button>
                </DemoGuard>
                <DemoGuard action="terms">
                  <button className="btn s p" type="button" onClick={create} disabled={!rows}>
                    新建术语
                  </button>
                </DemoGuard>
              </>
            )}
          </>
        }
        empty={<Empty icon="term" text={may ? "还没有术语，可新建或从语料、文献抽取" : "还没有术语"} />}
        noMatch="没有匹配的术语"
      />
      <TermDrawer open={!!openTermId} term={openTermId ? (one.data ?? null) : null} error={one.error} editable={may} onClose={() => onOpenTerm(null)} onChange={putRow} />
      {domainFor && (
        <TermDomain
          projectId={projectId}
          domains={domains}
          count={domainFor.count}
          chosen={domainFor.all ? null : chosenTerms(domainFor)}
          view={view}
          onApply={(domain) => change(selectionOf(domainFor), { domain })}
          onDone={(updated) => {
            message.success(`已修改 ${fmt(updated)} 条`);
            domainFor.clear();
            setDomainFor(null);
            reread();
          }}
          onClose={() => setDomainFor(null)}
        />
      )}
      <ExtractDialog
        projectId={projectId}
        open={extracting}
        docs={docs}
        onClose={() => setExtracting(false)}
        onStarted={(job) => {
          setExtractJob(job.id);
          jobCreated(projectId);
        }}
      />
    </section>
  );
}
