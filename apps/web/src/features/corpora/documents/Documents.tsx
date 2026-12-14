import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText, type Corpus, type Doc, type DocumentPage, type DocumentPatch, type Job, type MetadataField } from "../../../api";
import { Empty, ErrorAlert, INDEX_PENDING_TEXT, Skeleton, Tip } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { BarLabel } from "../../../components/shell/barLabel";
import { routes } from "../../../components/shell/routes";
import { EditTable, replaceRow, TableSearch, useTableView, viewQuery, type CellChange, type EditColumn, type EditTableHandle, type Selection } from "../../../components/table";
import { subcorpusFilter } from "../../../lib/conditions";
import { useCorpora, useCorpus, useJobCreated, useProjectId } from "../../../lib/data";
import { fmt, fmtCount, sizeText } from "../../../lib/format";
import { useKeptScroll, type FromTable } from "../../../lib/keptScroll";
import { DemoGuard, useIsDemo } from "../../demo/demo";
import "../corpora.css";
import CorpusDrawer from "../CorpusDrawer";
import { DeleteConfirm, type DeleteTarget } from "../DeleteConfirm";
import { StatusCell } from "../StatusCell";
import UploadDialog from "../UploadDialog";
import AddField from "./AddField";
import BatchEdit from "./BatchEdit";
import { cellText, documentsPath, tableParams, useChanged, useFields, type FieldInfo } from "./data";
import "./documents.css";
import PasteColumn, { type PasteRequest } from "./PasteColumn";
import { fieldNameProblem, readPasted } from "./paste";
import SaveSubcorpus from "./SaveSubcorpus";

/** The page around the table: the topbar of a project, or 管理后台. */
export type Frame = (page: { title: ReactNode; actions: ReactNode; children: ReactNode }) => ReactNode;

const isList = (v: unknown) => v !== null && typeof v === "object";
/** A value as the server compares it in a text field: numbers among them as text, a list as its JSON. */
const asText = (v: unknown): string | null => {
  const json = (x: unknown): string =>
    Array.isArray(x) ? `[${x.map(json).join(", ")}]` : isList(x) ? `{${Object.entries(x as object).map(([k, y]) => `${JSON.stringify(k)}: ${json(y)}`).join(", ")}}` : JSON.stringify(x);
  return v == null ? null : typeof v === "object" ? json(v) : String(v);
};

/** 120–200 px: a number column takes the least, a text its name or its longest value in use. */
function fieldWidth(f: FieldInfo): number {
  if (f.number) return 120;
  const px = (text: string) => Array.from(text).reduce((n, ch) => n + (ch > "\u2e80" ? 13 : 7.5), 0);
  const longest = f.options ? Math.max(0, ...f.options.map(px)) : 136;
  return Math.round(Math.min(200, Math.max(120, px(f.label) + 64, longest + 28)));
}

/** Room for the largest number there can be, from `least` px on. */
const numberWidth = (least: number, most: number | null | undefined) => Math.max(least, Math.ceil(fmtCount(most).length * 8.2 + 26));

/** The index is rebuilt after edits while searches go on with the old one: said beside the name, so that the table does
 * not move down under the pointer with the first edit. */
const refreshing = (c: Corpus) => !!c.updating && !!c.index_pending;

/** A corpus that is being imported or indexed for the first time, or whose last job failed: what the 状态 column of 语料
 * says, with 重试. */
function StateLine({ c, editable }: { c: Corpus; editable: boolean }) {
  const { message } = App.useApp();
  const changed = useChanged(c.id);
  const jobCreated = useJobCreated();
  const projectId = useProjectId();
  const again = useMutation({
    mutationFn: (what: "retry" | "reindex") => api.post<Job>(`/corpora/${c.id}/${what}`),
    onSuccess: () => {
      jobCreated(projectId);
      changed(false);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const busy = c.status === "importing" || c.status === "indexing" || (!!c.updating && !refreshing(c));
  const failed = !busy && !c.updating && (c.status === "failed" || !!c.error);
  const stale = !busy && !failed && !c.updating && c.status === "stale";
  if (!busy && !failed && !stale) return null;
  return (
    <div className="doc-state" role="status">
      <StatusCell c={c} />
      {editable && (failed || stale) && (
        <button type="button" className="btn xs" disabled={again.isPending} onClick={() => again.mutate(failed ? "retry" : "reindex")}>
          {failed ? "重试" : "重建索引"}
        </button>
      )}
    </div>
  );
}

/** The documents of a corpus as a table edited in place (contracts/p19.md §2.2). In a project (`projectId`) built-in
 * corpora are read only; 管理后台 edits them. */
export default function Documents({ corpusId, projectId, back, canWrite, frame }: { corpusId: string; projectId?: string; back: { to: string; label: string }; canWrite: boolean; frame: Frame }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const demo = useIsDemo();
  const corpus = useCorpus(corpusId);
  const corpora = useCorpora(projectId, true);
  const c = corpus.data;
  // visitors of the demo project see the controls and are told to sign in
  const may = canWrite || demo;
  const editable = may && !!c && (c.project_id !== null || !projectId);

  const [view, setView] = useTableView();
  const metadata = useQuery({ queryKey: ["metadata-fields", corpusId], queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`) });
  const [fields, addField] = useFields(metadata.data);
  // sorted by a field whose last value is gone
  const lost = !!metadata.data && fields.some((f) => f.empty && view.sort?.replace(/^-/, "") === `meta:${f.field}`);
  const query = viewQuery(lost ? { ...view, sort: null } : view);
  const docs = useQuery({
    queryKey: ["documents", corpusId, query],
    queryFn: () => api.get<DocumentPage>(documentsPath(corpusId), query),
    placeholderData: (before: DocumentPage | undefined) => before,
  });
  const rows = docs.data?.items;
  const total = docs.data?.total ?? 0;
  const words = docs.data?.words ?? null;
  const size = sizeText({ documents: total, tokens: words });
  const changed = useChanged(corpusId);

  // deleting the last document of the last page
  const pages = Math.max(1, Math.ceil(total / view.pageSize));
  useEffect(() => {
    if (docs.data && !docs.isPlaceholderData && view.page > pages) setView({ page: pages });
  }, [docs.data, docs.isPlaceholderData, view.page, pages, setView]);

  // An import brought documents, or an index build counted the words: read again. A build after an edit does not, the
  // edited rows stay where they are.
  const table = useRef<EditTableHandle>(null);
  const before = useRef<Corpus>(undefined);
  useEffect(() => {
    const last = before.current;
    before.current = c;
    if (last && c && (last.stats.documents !== c.stats.documents || (words === null && last.index_version !== c.index_version))) table.current?.whenIdle(() => changed(true));
  }, [c, words, changed]);

  const reload = () => {
    if (metadata.error) void metadata.refetch();
    void docs.refetch().then((r) => r.data && r.error && message.error(errorText(r.error)));
  };

  /* ---------- one cell ---------- */
  const save = async ({ row, key, value, base }: CellChange<Doc>) => {
    const field = key.slice(5);
    const body = key === "title" ? { title: value, base: { title: base } } : { set: { [field]: value }, base: { [field]: base } };
    const saved = await api.patch<Doc>(`${documentsPath(corpusId)}/${row.id}`, body as DocumentPatch);
    if (key !== "title") changed(false);
    return saved;
  };
  const putRow = (row: Doc) => qc.setQueriesData<DocumentPage>({ queryKey: ["documents", corpusId] }, (page) => replaceRow(page, row));

  /* ---------- windows ---------- */
  const [details, setDetails] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [batch, setBatch] = useState<Selection | null>(null);
  const [paste, setPaste] = useState<PasteRequest | null>(null);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`${documentsPath(corpusId)}/${id}`),
    onSuccess: (_, id) => {
      table.current?.removed(id);
      setDeleting(null);
      changed(true);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const onPasteLines = ({ row, key }: { row: Doc; key: string }, text: string) => {
    const field = fields.find((f) => key === `meta:${f.field}`);
    if (!field) return void message.error("标题只能逐篇修改");
    const pasted = readPasted(text, field.field);
    if ("problem" in pasted) message.error(pasted.problem);
    else setPaste({ field, from: row, pasted });
  };

  /* ---------- columns ---------- */
  const card = useRef<HTMLElement>(null);
  const [added, setAdded] = useState<string | null>(null);
  const firstRow = rows?.[0]?.id;
  // a new column is there to be filled
  useEffect(() => {
    if (!added) return;
    setAdded(null);
    if (firstRow) table.current?.edit(firstRow, `meta:${added}`);
  }, [added, firstRow]);
  const latest = useRef(rows);
  latest.current = rows;

  // a document opens with the view of the table, and comes back to the table as it was left
  const [params] = useSearchParams();
  const opens = useCallback(
    (id: string) => (projectId ? routes.document(projectId, corpusId, id, {}, tableParams(params)) : routes.adminDocument(corpusId, id, {}, tableParams(params))),
    [projectId, corpusId, params],
  );
  const { entry } = useKeptScroll(() => card.current?.querySelector<HTMLElement>(".ant-table-body"), !!c && !!rows && !metadata.isPending);

  const sentencesWidth = numberWidth(72, c?.stats.sentences);
  const wordsWidth = numberWidth(84, c?.stats.tokens);
  const columns = useMemo<EditColumn<Doc>[]>(
    () => [
      {
        key: "title",
        title: "标题",
        width: 260,
        grow: true,
        fixed: true,
        sort: "title",
        value: (d) => d.title,
        render: (d, title) => (
          <Link className="doc-title" to={opens(d.id)} state={{ table: entry } satisfies FromTable}>
            {String(title ?? "")}
          </Link>
        ),
        edit: { type: "text", trigger: "pencil", maxLength: 500, check: (v) => (v ? null : "请填写标题") },
      },
      ...fields.map(
        (f): EditColumn<Doc> => ({
          key: `meta:${f.field}`,
          title: f.label,
          width: fieldWidth(f),
          align: f.number ? "right" : undefined,
          value: (d) => d.metadata[f.field] ?? null,
          text: cellText,
          edit: (d) => (isList(d.metadata[f.field] ?? null) ? null : f.number ? { type: "number" } : { type: "text", options: f.options, maxLength: 1000 }),
          ...(!f.empty && {
            sort: `meta:${f.field}`,
            filter: f.number
              ? { type: "number" as const, field: f.field }
              : { type: f.options ? ("values" as const) : ("text" as const), field: f.field, options: f.options?.map((value) => ({ value })), value: (d: Doc) => asText(d.metadata[f.field]) },
          }),
        }),
      ),
      ...(editable
        ? [
            {
              key: "add",
              label: "添加字段",
              title: (
                <DemoGuard action="documents">
                  <AddField
                    problem={(name) => fieldNameProblem(name, fields.map((f) => f.field), latest.current ?? [])}
                    onAdd={(name) => {
                      addField(name);
                      setAdded(name);
                    }}
                  />
                </DemoGuard>
              ),
              width: 44,
              value: () => null,
            },
          ]
        : []),
      { key: "sentences", title: "句", width: sentencesWidth, align: "right", sort: "sentences", value: (d) => d.sentences, text: (v) => fmt(v as number) },
      { key: "tokens", title: "词", width: wordsWidth, align: "right", sort: "tokens", value: (d) => d.tokens, text: (v) => fmtCount(v as number | null) },
      ...(editable
        ? [
            {
              key: "delete",
              title: "",
              label: "删除",
              width: 44,
              value: () => null,
              render: (d: Doc) => (
                <DemoGuard action="documents">
                  <button type="button" className="btn ghost icon xs danger et-hover" aria-label={`删除文档「${d.title}」`} title="删除文档" onClick={() => setDeleting({ kind: "document", id: d.id, name: d.title })}>
                    <Icon name="trash" size={14} />
                  </button>
                </DemoGuard>
              ),
            },
          ]
        : []),
    ],
    [fields, editable, addField, sentencesWidth, wordsWidth, opens, entry],
  );

  const kept = subcorpusFilter(view.filter, view.q);
  const filtered = !!view.q || Object.keys(view.filter).length > 0;
  const upload = (
    <DemoGuard action="upload">
      <button type="button" className="btn s" onClick={() => setUploading(true)}>
        上传
      </button>
    </DemoGuard>
  );
  const unread = (
    <ErrorAlert error={corpus.error}>
      <button type="button" className="btn xs" onClick={() => void corpus.refetch()}>
        重试
      </button>
    </ErrorAlert>
  );

  return (
    <>
      {frame({
        title: (
          <span className="title-path">
            <Link to={back.to}>{back.label}</Link>
            <Icon name="right" size={14} />
            <span className="name ellipsis" title={c?.name}>
              {c?.name}
            </span>
            {c?.parallel && <span className="tag t-info">平行</span>}
            {c && refreshing(c) && (
              <Tip title={INDEX_PENDING_TEXT}>
                <span className="tag t-run" role="status">
                  <span className="dot pulse" />
                  更新中
                </span>
              </Tip>
            )}
          </span>
        ),
        actions: c && (
          <>
            <BarLabel label="详情">
              <button type="button" className="btn s" onClick={() => setDetails(true)}>
                <Icon name="info" size={14} />
                <span className="lbl">详情</span>
              </button>
            </BarLabel>
            {editable && (
              <DemoGuard action="upload">
                <BarLabel label="上传">
                  <button type="button" className="btn s p" onClick={() => setUploading(true)}>
                    <Icon name="upload" size={14} />
                    <span className="lbl">上传</span>
                  </button>
                </BarLabel>
              </DemoGuard>
            )}
          </>
        ),
        children: !c && corpus.error ? (
          unread
        ) : (
          <>
            {unread}
            {c && <StateLine c={c} editable={editable && !demo} />}
            <section className="card doc-card" aria-label="文档" ref={card}>
              {c ? (
                <EditTable<Doc>
                  ref={table}
                  label="文档"
                  unit="篇"
                  columns={columns}
                  rows={metadata.isPending ? undefined : rows}
                  total={total}
                  rowId={(d) => d.id}
                  rowName={(d) => d.title}
                  loading={docs.isFetching}
                  error={(docs.data ? null : docs.error) ?? (metadata.data ? null : metadata.error)}
                  onReload={reload}
                  view={view}
                  onView={setView}
                  meetsSearch={(d, q) => d.title.toLowerCase().includes(q.toLowerCase())}
                  editable={editable}
                  onSave={save}
                  onRow={putRow}
                  onPasteLines={onPasteLines}
                  guard={demo ? (cell) => <DemoGuard action="documents">{cell}</DemoGuard> : undefined}
                  batch={(selection) => (
                    <DemoGuard action="documents">
                      <button type="button" className="btn s" onClick={() => setBatch(selection)}>
                        批量修改
                      </button>
                    </DemoGuard>
                  )}
                  toolbar={<TableSearch placeholder="标题包含" value={view.q} onSearch={(q) => setView({ q })} />}
                  actions={
                    docs.data && (
                      <>
                        <span className="doc-size tnum" aria-live="polite">
                          {size}
                        </span>
                        {projectId && may && filtered && (
                          <DemoGuard action="documents">
                            <Tip title={kept.problem}>
                              <span className="tip-host">
                                <button
                                  type="button"
                                  className="btn s"
                                  disabled={!!kept.problem || !total}
                                  onClick={() => {
                                    // the size in the dialog is that of the saved range, also after edits on this page
                                    void docs.refetch();
                                    setSaving(true);
                                  }}
                                >
                                  存为子库
                                </button>
                              </span>
                            </Tip>
                          </DemoGuard>
                        )}
                      </>
                    )
                  }
                  empty={
                    c.status === "importing" ? (
                      <Empty icon="filetext" text="导入完成后显示文档" />
                    ) : c.status === "indexing" || c.updating ? (
                      <Empty icon="filetext" text="正在建索引" />
                    ) : c.stats.documents > 0 ? (
                      // they are being read
                      <></>
                    ) : (
                      <Empty icon="filetext" text="这个语料库还没有文档">
                        {editable && upload}
                      </Empty>
                    )
                  }
                  noMatch="没有符合条件的文档"
                />
              ) : (
                <Skeleton rows={12} />
              )}
            </section>
          </>
        ),
      })}
      <CorpusDrawer corpusId={details ? corpusId : null} onClose={() => setDetails(false)} />
      <UploadDialog open={uploading} projectId={projectId} corpora={corpora.data?.items ?? []} corpusId={corpusId} isAdmin={!projectId} onClose={() => setUploading(false)} />
      <DeleteConfirm target={deleting} pending={remove.isPending} onConfirm={() => deleting && remove.mutate(deleting.id)} onClose={() => setDeleting(null)} />
      {saving && projectId && kept.filter && <SaveSubcorpus projectId={projectId} corpusId={corpusId} filter={kept.filter} size={size} onClose={() => setSaving(false)} />}
      {batch && (
        <BatchEdit
          corpusId={corpusId}
          fields={fields}
          rows={rows ?? []}
          selection={batch}
          view={view}
          onClose={() => setBatch(null)}
          onDone={() => {
            batch.clear();
            setBatch(null);
            changed(true);
          }}
        />
      )}
      {paste && (
        <PasteColumn
          corpusId={corpusId}
          request={paste}
          rows={rows ?? []}
          view={view}
          onClose={() => setPaste(null)}
          onDone={() => {
            setPaste(null);
            changed(true);
          }}
        />
      )}
    </>
  );
}
