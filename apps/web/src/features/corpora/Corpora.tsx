import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Table, type TableColumnType } from "antd";
import { useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { api, errorText, type Corpus, type Job } from "../../api";
import { ErrorAlert, RelTime, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useOpenRequest } from "../../components/shell/openRequest";
import { routes } from "../../components/shell/routes";
import { useShell } from "../../components/shell/shell";
import { fitColumns, useWidth, type Fit } from "../../lib/columns";
import { changedAt, corpusUsable } from "../../lib/corpusReady";
import { canEdit, useCorpora, useJobCreated, useMe, useProject, useProjectId } from "../../lib/data";
import { fmt, fmtCount } from "../../lib/format";
import { DemoGuard, useIsDemo } from "../demo/demo";
import "../settings/settings.css";
import "./corpora.css";
import CorpusDrawer from "./CorpusDrawer";
import { DeleteConfirm, type DeleteTarget } from "./DeleteConfirm";
import { corpusLanguages, metaEntries, scriptLabels, tagsetLabels } from "./CorpusMeta";
import { StatusCell } from "./StatusCell";
import Subcorpora from "./Subcorpora";
import UploadDialog from "./UploadDialog";

const isFailed = (c: Corpus) => c.status === "failed" || (!c.updating && !!c.error);
const isBusy = (c: Corpus) => c.status === "importing" || c.status === "indexing" || !!c.updating;

/** The project's corpora as the list shows them: the failed ones first, then those being read, then the last changed. */
export const listOrder = (a: Corpus, b: Corpus) =>
  Number(isFailed(b)) - Number(isFailed(a)) || Number(isBusy(b)) - Number(isBusy(a)) || changedAt(b).localeCompare(changedAt(a));

export default function Corpora() {
  const projectId = useProjectId();
  const { corpusId } = useParams();
  const navigate = useNavigate();
  const project = useProject();
  const corpora = useCorpora(projectId);
  const me = useMe();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const { setScope } = useShell();
  const jobCreated = useJobCreated();
  const [params] = useSearchParams();
  const [uploading, setUploading] = useState(false);
  const [creatingSub, setCreatingSub] = useState(false);
  const editable = canEdit(project.data);
  const isAdmin = !!me.data?.is_admin;
  // demo visitors see 新建子库 / 上传语料 and are told to sign in (contracts/p12.md §1.2)
  const isDemo = useIsDemo();

  const items = corpora.data?.items ?? [];
  const own = items.filter((c) => c.project_id !== null).sort(listOrder);
  const builtin = items.filter((c) => c.project_id === null);
  // the tab of the address, or that of the corpus opened
  const tab = params.get("tab") === "builtin" || builtin.some((c) => c.id === corpusId) ? "builtin" : "own";
  const tabs: ["own" | "builtin", string, Corpus[]][] = [
    ["own", "课题语料", own],
    ["builtin", "内置语料", builtin],
  ];
  const shown = tab === "builtin" ? builtin : own;
  // 查看 of the failed imports on the overview points at them here
  const pointFailed = !!(useLocation().state as { failed?: boolean } | null)?.failed;
  const [box, width] = useWidth();
  const canManage = (c: Corpus) => (c.project_id !== null ? editable : isAdmin);
  const canSub = items.some(corpusUsable);
  // 重试 or 重建 beside 删除
  const actWidth = shown.some((c) => canManage(c) && (isFailed(c) || c.status === "stale")) ? 124 : 72;
  const noOwn = corpora.isSuccess && tab === "own" && own.length === 0;
  const listPath = (k: typeof tab) => routes.corpora(projectId, k === "builtin" ? k : undefined);

  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/corpora/${id}`),
    onSuccess: () => {
      setDeleting(null);
      qc.invalidateQueries({ queryKey: ["corpora", projectId] });
      // its subcorpora went with it, and its jobs cannot be run again
      qc.invalidateQueries({ queryKey: ["subcorpora", projectId] });
      qc.invalidateQueries({ queryKey: ["jobs", projectId] });
    },
    onError: (e) => message.error(errorText(e)),
  });
  const reindex = useMutation({
    mutationFn: (id: string) => api.post<Job>(`/corpora/${id}/reindex`),
    onSuccess: () => {
      message.success("已创建索引任务");
      jobCreated(projectId);
      qc.invalidateQueries({ queryKey: ["corpora", projectId] });
    },
    onError: (e) => message.error(errorText(e)),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.post<Job>(`/corpora/${id}/retry`),
    onSuccess: () => {
      message.success("已重新排队");
      jobCreated(projectId);
      qc.invalidateQueries({ queryKey: ["corpora", projectId] });
    },
    onError: (e) => message.error(errorText(e)),
  });
  const canUpload = editable || isAdmin;
  useOpenRequest({ upload: () => setUploading(true), subcorpus: () => setCreatingSub(true) });

  return (
    <>
      <PageHeader
        title="语料"
        actions={
          <>
            {(editable || isDemo) && (
              <DemoGuard action="upload">
                <BarLabel label="新建子库">
                  <button className="btn s" type="button" onClick={() => setCreatingSub(true)} disabled={!canSub}>
                    <Icon name="filter" size={14} />
                    <span className="lbl">新建子库</span>
                  </button>
                </BarLabel>
              </DemoGuard>
            )}
            {(canUpload || isDemo) && (
              <DemoGuard action="upload">
                <BarLabel label="上传语料">
                  <button className="btn s p" type="button" onClick={() => setUploading(true)}>
                    <Icon name="upload" size={14} />
                    <span className="lbl">上传语料</span>
                  </button>
                </BarLabel>
              </DemoGuard>
            )}
          </>
        }
      />
      <div className="content">
        <div className="set-tabs" role="tablist" aria-label="语料">
          {tabs.map(([k, label, list]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => navigate(listPath(k), { replace: true })}>
              {label}
              {corpora.isSuccess && <span className="num muted small">{fmt(list.length)}</span>}
            </button>
          ))}
        </div>
        {noOwn ? (
          <section className="card empty-hero dotgrid" aria-label="新课题">
            <span className="eh-ic">
              <Icon name="db" />
            </span>
            <h3>课题还没有语料</h3>
            <div className="row">
              {canUpload && (
                <button className="btn p" type="button" onClick={() => setUploading(true)}>
                  <Icon name="upload" size={14} />
                  上传语料
                </button>
              )}
              {builtin.length > 0 && (
                <button className="btn" type="button" onClick={() => navigate(listPath("builtin"))}>
                  <Icon name="db" size={14} />
                  查看内置语料
                </button>
              )}
            </div>
            {builtin.length > 0 && (
              <div className="samples">
                {builtin.slice(0, 3).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="card sample lift"
                    onClick={() => {
                      setScope({ corpus_id: c.id });
                      navigate(`/p/${projectId}/search`);
                    }}
                  >
                    <b className="ellipsis">{c.name}</b>
                    <span className="small muted tnum">
                      {fmt(c.stats.sentences)} 句 · {fmtCount(c.stats.tokens)} 词 · {corpusLanguages(c)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : (
          <section className="card" aria-label={tab === "builtin" ? "内置语料" : "课题语料"} ref={box}>
            <ErrorAlert error={corpora.error} style={{ margin: 16 }} />
            <Table<Corpus>
              className="corp"
              // the columns that always stay
              scroll={{ x: 524 }}
              rowKey="id"
              loading={corpora.isPending}
              dataSource={shown}
              rowClassName={(c) => (pointFailed && isFailed(c) ? "row-new" : "")}
              pagination={false}
              locale={{ emptyText: <span className="muted">{tab === "builtin" ? "还没有内置语料" : "还没有语料"}</span> }}
              onRow={(c) => ({ onClick: () => navigate(routes.corpus(projectId, c.id)), style: { cursor: "pointer" } })}
              columns={fitColumns<TableColumnType<Corpus> & Fit>([
                {
                  title: "名称",
                  min: 160,
                  render: (_, c) => (
                    <div className="cname">
                      <span>{c.name}</span>
                      {c.parallel && <span className="tag t-info">平行</span>}
                    </div>
                  ),
                },
                {
                  title: "许可",
                  width: 108,
                  min: 108,
                  drop: 1,
                  ellipsis: true,
                  render: (_, c) => {
                    const rows = metaEntries(c.meta);
                    if (!rows.length) return null;
                    return (
                      <Tip
                        title={rows.map(([k, label, v]) => (
                          <div key={k}>
                            {label}：{v}
                          </div>
                        ))}
                      >
                        <span className="small">{c.meta?.license?.trim() || "见署名"}</span>
                      </Tip>
                    );
                  },
                },
                {
                  title: "语言 · 词性",
                  width: 136,
                  min: 136,
                  drop: 4,
                  render: (_, c) => (
                    <span className="col" style={{ gap: 2 }}>
                      <span>{corpusLanguages(c)}</span>
                      {(c.meta?.script || c.meta?.tagset) && (
                        <span className="small muted">{[c.meta.script && (scriptLabels[c.meta.script] ?? c.meta.script), c.meta.tagset && (tagsetLabels[c.meta.tagset] ?? c.meta.tagset)].filter(Boolean).join(" · ")}</span>
                      )}
                    </span>
                  ),
                },
                {
                  title: "文档",
                  width: 100,
                  min: 100,
                  drop: 5,
                  align: "right",
                  className: "num-col",
                  render: (_, c) =>
                    c.parallel && c.stats.pairs != null ? (
                      <Tip title={`${fmt(c.stats.documents)} 个文档（每种语言一个）`}>
                        <span>
                          {fmt(c.stats.pairs)} <span className="unit">句对</span>
                        </span>
                      </Tip>
                    ) : (
                      fmt(c.stats.documents)
                    ),
                },
                { title: "句", width: 84, min: 84, drop: 3, align: "right", className: "num-col", render: (_, c) => fmt(c.stats.sentences) },
                { title: "词", width: 92, min: 92, align: "right", className: "num-col", render: (_, c) => fmtCount(c.stats.tokens) },
                { title: "状态", width: 148, min: 148, render: (_, c) => <StatusCell c={c} /> },
                {
                  title: "索引更新",
                  width: 92,
                  min: 92,
                  drop: 2,
                  render: (_, c) =>
                    c.index_version == null ? (
                      <span className="muted">—</span>
                    ) : c.meta?.indexed_at ? (
                      <RelTime at={c.meta.indexed_at} />
                    ) : (
                      <span>已建</span>
                    ),
                },
                {
                  title: "",
                  width: actWidth,
                  min: actWidth,
                  align: "right",
                  fixed: "right",
                  render: (_, c) => {
                    if (!canManage(c)) return null;
                    return (
                      <span className="row" style={{ justifyContent: "flex-end", gap: 4 }} onClick={(e) => e.stopPropagation()}>
                        {c.status === "stale" && (
                          <button className="btn xs" type="button" onClick={() => reindex.mutate(c.id)} disabled={reindex.isPending}>
                            重建
                          </button>
                        )}
                        {isFailed(c) && (
                          <button className="btn xs" type="button" onClick={() => retry.mutate(c.id)} disabled={retry.isPending}>
                            重试
                          </button>
                        )}
                        {c.project_id !== null && (
                          <Tip title="删除语料库">
                            <button className="btn ghost icon danger" type="button" aria-label={`删除语料库「${c.name}」`} onClick={() => setDeleting({ kind: "corpus", id: c.id, name: c.name })}>
                              <Icon name="trash" size={14} />
                            </button>
                          </Tip>
                        )}
                      </span>
                    );
                  },
                },
              ], width)}
            />
          </section>
        )}

        <Subcorpora corpora={items} editable={editable} canCreate={canSub} creating={creatingSub} setCreating={setCreatingSub} />
      </div>

      <UploadDialog open={uploading} projectId={projectId} corpora={items} corpusId={corpusId} isAdmin={isAdmin} onClose={() => setUploading(false)} />
      <CorpusDrawer corpusId={corpusId ?? null} onClose={() => navigate(listPath(tab))} />
      <DeleteConfirm target={deleting} pending={remove.isPending} onConfirm={() => deleting && remove.mutate(deleting.id)} onClose={() => setDeleting(null)} />
    </>
  );
}
