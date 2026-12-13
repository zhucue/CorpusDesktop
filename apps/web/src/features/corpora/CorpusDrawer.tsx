import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Drawer, Form, Input, Modal, Select, Table, Tabs, type UploadFile } from "antd";
import { useState } from "react";
import { Link } from "react-router";
import { api, errorText, type Doc, type DocSentence, type Job, type MetadataField, type Page } from "../../api";
import { Empty, ErrorAlert, Skeleton, Tip } from "../../components/common";
import { QdpxExport } from "../../components/global/QdpxExport";
import { Icon } from "../../components/Icon";
import { canEdit, useCorpus, useJobCreated, useMe, useProject, useProjectId } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { DemoGuard } from "../demo/demo";
import { rowIndexField } from "../search/fields";
import { SemanticIndexPanel } from "../search/SemanticIndexPanel";
import { fmt, fmtCount, fmtRelative, fmtTime, fmtVersion, metadataText } from "../../lib/format";
import { CorpusMetaList, corpusProfile, languageText } from "./CorpusMeta";
import { DeleteConfirm, type DeleteTarget } from "./DeleteConfirm";
import { draftFrom, emptyMeta, MetadataInput, metadataFromDraft, metaDraftRule, type MetaDraft } from "./MetadataInput";
import { ImportModeField, PairFields, PAIRS_HINT, usePairImport } from "./PairImport";
import { StatusCell } from "./StatusCell";
import { TableMappingFields, useTableMapping } from "./TableMapping";
import { AUTO_LANGUAGE, FilePicker, FORMATS_HINT, uploadFiles, uploadLanguageOptions } from "./UploadDialog";
import { segmentationLabel, useZhSegmentation, ZhSegmentationFields } from "./zhSegment";

const PAGE_SIZE = 50;
const SENTENCE_PAGE = 50;

export default function CorpusDrawer({ corpusId, onClose }: { corpusId: string | null; onClose: () => void }) {
  const corpus = useCorpus(corpusId ?? undefined);
  const project = useProject();
  const me = useMe();
  const projectId = useProjectId();
  const exporter = useExportJob(projectId);
  const [qdpx, setQdpx] = useState(false);
  const c = corpus.data;
  const noExport = c?.status === "importing" ? "正在导入，完成后可导出" : c && !c.stats.documents ? "还没有文档" : null;
  const editable = !!c && ((canEdit(project.data) && c.project_id !== null) || (c.project_id === null && !!me.data?.is_admin));

  return (
    <Drawer
      open={!!corpusId}
      onClose={onClose}
      width={640}
      title={
        c && (
          <span className="row">
            <span>{c.name}</span>
            {c.project_id === null ? <span className="tag t-gray">内置</span> : <span className="tag t-line">课题</span>}
            {c.parallel && <span className="tag t-info">平行</span>}
          </span>
        )
      }
      destroyOnHidden
    >
      {corpus.isPending && <Skeleton />}
      <ErrorAlert error={corpus.error} />
      {c && (
        <div className="col gap-20">
          <div className="counts-row">
            {c.parallel && c.stats.pairs != null ? (
              <div title={`${fmt(c.stats.documents)} 个文档（每种语言一个）`}>
                <div className="stat-label">句对</div>
                <div className="count">
                  {fmt(c.stats.pairs)}
                  <span className="unit">对</span>
                </div>
              </div>
            ) : (
              <div>
                <div className="stat-label">文档</div>
                <div className="count">
                  {fmt(c.stats.documents)}
                  <span className="unit">篇</span>
                </div>
              </div>
            )}
            <div>
              <div className="stat-label">句</div>
              <div className="count">
                {fmt(c.stats.sentences)}
                <span className="unit">句</span>
              </div>
            </div>
            <div>
              <div className="stat-label">词</div>
              <div className="count">
                {fmtCount(c.stats.tokens)}
                <span className="unit">词</span>
              </div>
            </div>
          </div>
          {c.segmentation && (
            <dl className="kv corp-meta" aria-label="分词">
              <dt>分词</dt>
              <dd>{segmentationLabel(c.segmentation)}</dd>
            </dl>
          )}
          <div className="row">
            <StatusCell c={c} />
            <div className="grow" />
            <span className="small muted">
              {corpusProfile(c).join(" · ")}
              {c.index_version != null && (
                <span title={`索引版本 ${fmtVersion(c.index_version)}${c.meta?.indexed_at ? ` · ${fmtTime(c.meta.indexed_at)}` : ""}`}>
                  {" "}· 索引更新 {c.meta?.indexed_at ? fmtRelative(c.meta.indexed_at) : "已建"}
                </span>
              )}{" "}
              · 创建于 {fmtTime(c.created_at)}
            </span>
            {projectId && (
              <DemoGuard action="export">
                <Tip title={noExport}>
                  <span className="tip-host">
                    <button className="btn s" type="button" disabled={!!noExport || exporter.busy} onClick={() => setQdpx(true)}>
                      <Icon name="download" size={14} />
                      导出 .qdpx
                    </button>
                  </span>
                </Tip>
              </DemoGuard>
            )}
          </div>
          {qdpx && <QdpxExport projectId={projectId} corpusId={c.id} exporter={exporter} onClose={() => setQdpx(false)} />}
          {c.description && <p className="sm sub">{c.description}</p>}
          <CorpusMetaList meta={c.meta} />
          {(c.status === "ready" || c.status === "stale") && <SemanticIndexPanel corpusId={c.id} projectId={projectId} />}
          <Tabs
            items={[
              { key: "docs", label: "文档", children: <Documents corpusId={c.id} editable={editable} /> },
              ...(editable ? [{ key: "upload", label: "上传", children: <UploadTab corpusId={c.id} /> }] : []),
              { key: "meta", label: "元数据", children: <MetadataFields corpusId={c.id} /> },
            ]}
          />
        </div>
      )}
    </Drawer>
  );
}

/** Metadata without the row numbers a table export carries along (shown nowhere); `withoutId` also drops `id` (preview column). */
export function researchFields(m: Record<string, unknown> | null | undefined, withoutId = false): Record<string, unknown> {
  return Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => !rowIndexField(k) && !(withoutId && /^id$/i.test(k))));
}

/** The row-number fields of a document's metadata, kept as they are when the shown fields are edited. */
function rowIndexFields(m: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => rowIndexField(k)));
}

function Documents({ corpusId, editable }: { corpusId: string; editable: boolean }) {
  const projectId = useProjectId();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState("");
  const [editing, setEditing] = useState<Doc | null>(null);
  const [viewing, setViewing] = useState<Doc | null>(null);
  const docs = useQuery({
    queryKey: ["documents", corpusId, q, page],
    queryFn: () => api.get<Page<Doc>>(`/corpora/${corpusId}/documents`, { q, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["documents", corpusId] });
    qc.invalidateQueries({ queryKey: ["corpus", corpusId] });
    qc.invalidateQueries({ queryKey: ["corpora", projectId] });
  };
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const remove = useMutation({
    mutationFn: (docId: string) => api.del(`/corpora/${corpusId}/documents/${docId}`),
    onSuccess: () => {
      setDeleting(null);
      refresh();
    },
    onError: (e) => message.error(errorText(e)),
  });

  return (
    <>
      <div className="docs-tools">
        <Input
          placeholder="按标题筛选，回车"
          aria-label="按标题筛选"
          allowClear
          size="small"
          prefix={<Icon name="search" size={14} className="muted" />}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            // cleared: the full list again
            if (!e.target.value && q) {
              setQ("");
              setPage(1);
            }
          }}
          onPressEnter={() => {
            setQ(typed.trim());
            setPage(1);
          }}
          style={{ width: 240 }}
        />
        <div className="grow" />
        <span className="small muted num">{fmt(docs.data?.total ?? 0)} <span className="unit">篇</span></span>
      </div>
      <ErrorAlert error={docs.error} style={{ marginBottom: 12 }} />
      <Table<Doc>
        rowKey="id"
        size="small"
        loading={docs.isFetching}
        dataSource={docs.data?.items}
        locale={{ emptyText: "暂无文档" }}
        onRow={(d) => ({ onClick: () => setViewing(d), style: { cursor: "pointer" } })}
        pagination={{ current: page, pageSize: PAGE_SIZE, total: docs.data?.total ?? 0, showSizeChanger: false, onChange: setPage, size: "small" }}
        columns={[
          { title: "标题", dataIndex: "title", ellipsis: true },
          { title: "句", width: 80, align: "right", className: "num-col", render: (_, d) => fmt(d.sentences) },
          { title: "词", width: 90, align: "right", className: "num-col", render: (_, d) => fmtCount(d.tokens) },
          { title: "元数据", ellipsis: true, render: (_, d) => <span className="small muted">{metadataText(researchFields(d.metadata, true)) || "—"}</span> },
          {
            title: "",
            width: 76,
            render: (_, d) =>
              editable && (
                <span className="row" style={{ gap: 2 }} onClick={(e) => e.stopPropagation()}>
                  <Tip title="编辑文档">
                    <button className="btn ghost icon" type="button" aria-label={`编辑文档「${d.title}」`} onClick={() => setEditing(d)}>
                      <Icon name="edit" size={14} />
                    </button>
                  </Tip>
                  <Tip title="删除文档">
                    <button className="btn ghost icon danger" type="button" aria-label={`删除文档「${d.title}」`} onClick={() => setDeleting({ kind: "document", id: d.id, name: d.title })}>
                      <Icon name="trash" size={14} />
                    </button>
                  </Tip>
                </span>
              ),
          },
        ]}
      />
      <DeleteConfirm target={deleting} pending={remove.isPending} onConfirm={() => deleting && remove.mutate(deleting.id)} onClose={() => setDeleting(null)} />
      <Modal title={viewing?.title} open={!!viewing} footer={null} onCancel={() => setViewing(null)} width={760} destroyOnHidden>
        {viewing && <DocumentView doc={viewing} />}
      </Modal>
      <Modal title="编辑文档" open={!!editing} footer={null} onCancel={() => setEditing(null)} destroyOnHidden>
        {editing && (
          <EditDocument
            doc={editing}
            onDone={() => {
              setEditing(null);
              refresh();
            }}
          />
        )}
      </Modal>
    </>
  );
}

/** One document: its metadata and stored sentences (the import's sentence split); aligned sentences in parallel corpora. */
function DocumentView({ doc }: { doc: Doc }) {
  const [page, setPage] = useState(1);
  const sentences = useQuery({
    queryKey: ["doc-sentences", doc.id, page],
    queryFn: () => api.get<Page<DocSentence>>(`/corpora/${doc.corpus_id}/documents/${doc.id}/sentences`, { page, page_size: SENTENCE_PAGE }),
    placeholderData: keepPreviousData,
  });
  const meta = Object.entries(researchFields(doc.metadata));
  const total = sentences.data?.total ?? 0;
  return (
    <div className="col gap-12">
      <dl className="kv doc-kv">
        <dt>语言</dt>
        <dd>{doc.language ? languageText(doc.language) : "—"}</dd>
        <dt>规模</dt>
        <dd className="num">
          {fmt(doc.sentences)} 句 · {fmtCount(doc.tokens)} 词
        </dd>
        {meta.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt className="mono">{k}</dt>
            <dd>{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
          </div>
        ))}
      </dl>
      <ErrorAlert error={sentences.error} />
      {sentences.isPending && <Skeleton rows={4} />}
      {sentences.data && total === 0 && <Empty icon="filetext" text="没有句子" />}
      {sentences.data && total > 0 && (
        <>
          <ol className="doc-sents" aria-label="句子">
            {sentences.data.items.map((s) => (
              <li key={s.idx}>
                <span className="ds-n num">{s.idx + 1}</span>
                <span className="ds-t">
                  {s.text}
                  {s.aligned.map((a, i) => (
                    <span className="ds-a" key={i}>
                      <b>{languageText(a.language)}</b> {a.text}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ol>
          {total > SENTENCE_PAGE && (
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <span className="small muted tnum">
                第 {fmt((page - 1) * SENTENCE_PAGE + 1)}–{fmt(Math.min(page * SENTENCE_PAGE, total))} 句，共 {fmt(total)} 句
              </span>
              <button className="btn xs" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              <button className="btn xs" type="button" disabled={page * SENTENCE_PAGE >= total} onClick={() => setPage(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function EditDocument({ doc, onDone }: { doc: Doc; onDone: () => void }) {
  const hidden = rowIndexFields(doc.metadata);
  // a field named like a row number would vanish from view (or replace the hidden one): asked to rename instead
  const rowNameRule = {
    validator: (_: unknown, v: MetaDraft | undefined) => {
      let keys: string[];
      try {
        keys = Object.keys(metadataFromDraft(v));
      } catch {
        return Promise.resolve(); // metaDraftRule reports it
      }
      const k = keys.find(rowIndexField);
      if (!k) return Promise.resolve();
      return Promise.reject(new Error(k in hidden ? `「${k}」与文档已有的行号字段重名，请换一个名称` : `「${k}」是行号字段名，保存后不显示，请换一个名称`));
    },
  };
  const save = useMutation({
    mutationFn: (v: { title: string; metadata?: MetaDraft }) =>
      api.patch<Doc>(`/corpora/${doc.corpus_id}/documents/${doc.id}`, {
        title: v.title.trim(),
        // the hidden row numbers keep their stored values
        metadata: { ...metadataFromDraft(v.metadata), ...hidden },
      }),
    onSuccess: onDone,
  });
  return (
    <Form layout="vertical" onFinish={save.mutate} initialValues={{ title: doc.title, metadata: draftFrom(researchFields(doc.metadata)) }} requiredMark={false}>
      <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, message: "请输入标题" }]}>
        <Input />
      </Form.Item>
      <Form.Item name="metadata" label="元数据" rules={[metaDraftRule, rowNameRule]}>
        <MetadataInput />
      </Form.Item>
      <ErrorAlert error={save.error} style={{ marginBottom: 12 }} />
      <button className="btn p" type="submit" disabled={save.isPending}>
        保存
      </button>
    </Form>
  );
}

function UploadTab({ corpusId }: { corpusId: string }) {
  const projectId = useProjectId();
  const corpus = useCorpus(corpusId);
  const qc = useQueryClient();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [form] = Form.useForm<{ language?: string; metadata?: MetaDraft }>();
  const languageChoice = Form.useWatch("language", form) ?? AUTO_LANGUAGE;
  const [files, setFiles] = useState<UploadFile[]>([]);
  const rawFiles = files.map((f) => f.originFileObj as File).filter(Boolean);
  const pair = usePairImport(files, setFiles);
  const table = useTableMapping(pair.active ? [] : rawFiles);
  const zhSeg = useZhSegmentation(pair.active ? pair.zhFiles : rawFiles, pair.active ? pair.zhLanguage : languageChoice, table, corpus.data?.language, pair.zhSamples);
  const upload = useMutation({
    mutationFn: (v: { language?: string; metadata?: MetaDraft }) =>
      uploadFiles(
        corpusId,
        rawFiles,
        pair.active ? undefined : zhSeg.submitLanguage,
        metadataFromDraft(v.metadata),
        table.mapping,
        {
          pairs: pair.body(),
          segmentation: zhSeg.submitSegmentation,
          zhScript: zhSeg.submitZhScript,
        },
      ),
    onSuccess: (job: Job) => {
      setFiles([]);
      pair.reset();
      jobCreated(projectId, job.id);
      qc.invalidateQueries({ queryKey: ["corpus", corpusId] });
      qc.invalidateQueries({ queryKey: ["corpora", projectId] });
      message.success(
        <span>
          已创建导入任务 #{job.id.slice(0, 8)}
          {projectId && (
            <>
              ，<Link to={`/p/${projectId}/jobs`}>查看任务</Link>
            </>
          )}
        </span>,
      );
    },
  });
  return (
    <Form form={form} layout="vertical" onFinish={(v) => pair.ready && !zhSeg.detecting && upload.mutate(v)} initialValues={{ language: AUTO_LANGUAGE, metadata: emptyMeta() }}>
      <ImportModeField state={pair} />
      <Form.Item>
        <FilePicker files={files} setFiles={pair.changeFiles} hint={pair.active ? PAIRS_HINT : FORMATS_HINT} list={!pair.active} />
      </Form.Item>
      <PairFields state={pair} />
      <TableMappingFields state={table} />
      {!pair.active && (
        <Form.Item name="language" label="语言">
          <Select options={uploadLanguageOptions} aria-label="语言" />
        </Form.Item>
      )}
      <ZhSegmentationFields state={zhSeg} />
      <Form.Item name="metadata" label="元数据（应用到本批全部文档）" rules={[metaDraftRule]}>
        <MetadataInput />
      </Form.Item>
      <ErrorAlert error={upload.error} style={{ marginBottom: 12 }} />
      <button className="btn p" type="submit" disabled={upload.isPending || files.length === 0 || !table.ready || !pair.ready || zhSeg.detecting}>
        <Icon name="upload" size={14} />
        {pair.checking ? "正在检查…" : zhSeg.detecting ? "正在识别…" : "上传"}
      </button>
    </Form>
  );
}

function MetadataFields({ corpusId }: { corpusId: string }) {
  const fields = useQuery({
    queryKey: ["metadata-fields", corpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`),
  });
  if (fields.isPending) return <Skeleton rows={3} />;
  if (fields.error) return <ErrorAlert error={fields.error} />;
  const shown = fields.data.filter((f) => !rowIndexField(f.field));
  if (!shown.length) return <div className="empty sm">没有元数据字段</div>;
  return (
    <table className="tbl mid">
      <thead>
        <tr>
          <th>字段</th>
          <th>类型</th>
          <th>取值</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((f) => (
          <tr key={f.field}>
            <td className="mono">{f.field}</td>
            <td>
              <span className="tag t-gray">{f.type === "number" ? "数值" : "文本"}</span>
            </td>
            <td className="small sub">{f.values?.length ? (f.values ?? []).slice(0, 12).join("、") + (f.values.length > 12 ? " …" : "") : <span className="muted">—</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
