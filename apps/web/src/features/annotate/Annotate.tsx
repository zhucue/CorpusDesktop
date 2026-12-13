import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { App, Dropdown, Popconfirm } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText, type Job, type Layer, type LayerDocument, type LayerKind } from "../../api";
import { Empty, ErrorAlert, exportTip, Skeleton, Tip } from "../../components/common";
import { QdpxExport } from "../../components/global/QdpxExport";
import { Icon } from "../../components/Icon";
import { layerIcon } from "../../components/iconSets";
import { PageHeader } from "../../components/shell/AppShell";
import { useOpenRequest } from "../../components/shell/openRequest";
import { BarLabel } from "../../components/shell/barLabel";
import { routes } from "../../components/shell/routes";
import { useFoldedSide, useShell } from "../../components/shell/shell";
import { canEdit, useCorpora, useJob, useJobCreated, useMe, useProject, useProjectId } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { canWriteLayer, listOf, useLabelSets, useLayers } from "./data";
import { failedRetryBody, layerPct, modelName } from "./model";
import NewLayerDialog, { kindLabels } from "./NewLayerDialog";
import { AgreementTab, KappaGauge, meanKappa, useAgreement } from "./Agreement";
import { scrollWithin } from "./Stream";
import AlignWorkspace from "./AlignWorkspace";
import { CodingPage } from "./coding/CodingPage";
import { readAgain } from "./coding/edits";
import { Seg } from "./coding/Seg";
import SampleTable from "./SampleTable";
import { sampleOf } from "./spanData";
import { SpanDiffTab, StatsTab } from "./Tabs";
import Workspace from "./Workspace";
import { DemoGuard, useIsDemo } from "../demo/demo";
import "./annotate.css";

/** A layer of drawn hits: one file with all of them, the others with those that have a code. */
const SAMPLE_EXPORTS = [
  { scope: "编码表，含排除和未编码的", formats: ["xlsx"] },
  { scope: "只含已编码的例句", formats: ["brat", "json"] },
];
const FORMAT_NAMES: Record<string, string> = { conllu: "CoNLL-U", brat: "Standoff（.ann）", json: "JSON", tmx: "TMX", xlsx: "XLSX 统计" };
const EXPORTS: Record<LayerKind, string[]> = { pos: ["conllu", "json"], dep: ["conllu", "json"], span: ["brat", "json", "xlsx"], relation: ["brat", "json"], alignment: ["tmx", "json"] };
/** What an export of the layer contains (services/worker/annot_tasks.EXPORT_SCOPE). */
export const EXPORT_SCOPE: Record<LayerKind, string> = {
  pos: "已确认、已修改的词取人工值；未校对的词取系统层自动值（语料自带，或自动标注的结果）",
  dep: "已确认、已修改的词取人工值；未校对的词取系统层自动值（语料自带，或自动标注的结果）",
  span: "已确认、已修改的片段；多人层为各标注者一致或已仲裁的片段；不含未校对的建议",
  relation: "已确认、已修改的关系及其端点片段，端点未确认时一并导出并标为未确认；多人层为一致或已仲裁的关系",
  alignment: "已确认、已修改的对齐和未校对的导入句对；多人层为一致或已仲裁的结果",
};
const formatName = (layer: Layer, format: string) => (format === "xlsx" && sampleOf(layer) ? "XLSX 编码表和汇总" : (FORMAT_NAMES[format] ?? format));
const FORMAT_NOTE: Record<string, string> = { conllu: "sent_id = 文档名-句号", tmx: "词对序号从 1 起", brat: "码点偏移" };
const COLLAPSE_KEY = "annotate.layers.collapsed";

/** The question before a layer is deleted. */
const deleteText = (layer: Layer) => ({ title: `删除标注层「${layer.name}」？`, text: "该层的全部标注一并删除。" });

/** The pages of a span or relation layer (?tab=). */
type View = "edit" | "diff" | "stats" | "agreement";
const VIEWS: [View, string][] = [
  ["edit", "阅读编码"],
  ["diff", "预标差异"],
  ["stats", "统计"],
  ["agreement", "一致性"],
];

export function ProgressRing({ pct, ok }: { pct: number; ok?: boolean }) {
  return (
    <span className={`pring ${ok ? "ok" : ""}`} style={{ ["--v" as string]: pct }} role="img" aria-label={`完成 ${pct}%`}>
      <svg viewBox="0 0 40 40" aria-hidden>
        <circle className="bg" cx="20" cy="20" r="16" />
        <circle className="fg" cx="20" cy="20" r="16" pathLength={100} />
      </svg>
      <b>{pct}%</b>
    </span>
  );
}

function LayerItem({
  layer,
  on,
  canManage,
  onSelect,
  onDelete,
  onRetry,
}: {
  layer: Layer;
  on: boolean;
  canManage: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onRetry: (body?: object) => void;
}) {
  const busy = layer.status === "preannotating" || layer.status === "created";
  const job = useJob(busy ? layer.job_id : null, 2000);
  const pct = layerPct(layer.progress);
  const done = layer.progress.confirmed + layer.progress.modified + layer.progress.rejected;
  const jp = job.data?.progress;
  const multi = layer.mode === "multi";
  const agreement = useAgreement(layer.id, multi && layer.status === "ready");
  return (
    <div className={`layer-item ${on ? "on" : ""} ${canManage ? "manage" : ""}`}>
      <button
        className={`layer ${on ? "on" : ""}`}
        type="button"
        aria-current={on ? "true" : undefined}
        onClick={onSelect}
        aria-label={`${layer.name}，${pct}%`}
        title={`${layer.name}
${kindLabels[layer.kind]} · ${layer.corpus_name} · ${modelName(layer.source_model)}`}
      >
        <span className="layer-row">
          <ProgressRing pct={pct} ok={pct === 100} />
          {/* the name gets its own line; kind and corpus (or the pre-annotation state) with the count below */}
          <span className="grow col" style={{ gap: 2, minWidth: 0 }}>
            <span className="li-title">{layer.name}</span>
            <span className="row between small muted" style={{ gap: 6 }}>
              {busy && job.data?.state === "queued" ? (
                <JobWait job={job.data} className="ellipsis" />
              ) : busy ? (
                <span className="row gap-4">
                  <span className="spin" style={{ width: 10, height: 10, color: "var(--accent)" }} />
                  预标中{jp?.total ? ` ${fmt(jp.done)} / ${fmt(jp.total)}${jp.unit ? ` ${jp.unit}` : ""}` : ""}
                </span>
              ) : layer.status === "failed" ? (
                <span className="err-text">预标失败</span>
              ) : (
                <span className="li-meta">
                  <Icon name={layerIcon[layer.kind]} size={12} />
                  {/* the kind never gives way; the corpus name takes the ellipsis */}
                  <span className="li-kind">{kindLabels[layer.kind]}</span>
                  <span className="ellipsis">
                    · {layer.corpus_name}
                    {multi ? ` · ${layer.annotators?.length ?? 0} 名标注者` : ""}
                  </span>
                </span>
              )}
              <span className="num" style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
                {fmt(done)} / {fmt(layer.progress.total)}
              </span>
            </span>
          </span>
        </span>
        {multi && agreement.data && (
          <span className="layer-gauge">
            <KappaGauge value={meanKappa(agreement.data)} annotators={agreement.data.annotators.length} />
          </span>
        )}
      </button>
      {!!layer.progress.failed_sentences?.length && layer.status !== "failed" && (
        <div className="layer-err">
          <span className="grow">{layer.progress.failed_sentences.length} 句预标失败</span>
          {canManage && !busy && failedRetryBody(layer.progress.failed_sentences) && (
            <button className="btn xs" type="button" onClick={() => onRetry(failedRetryBody(layer.progress.failed_sentences)!)}>
              <Icon name="retry" size={14} />
              重试这些句
            </button>
          )}
        </div>
      )}
      {layer.status === "failed" && (
        <div className="layer-err">
          <span className="grow">{layer.error ?? "预标任务失败"}</span>
          {canManage && (
            <button className="btn xs" type="button" onClick={() => onRetry()}>
              <Icon name="retry" size={14} />
              重试
            </button>
          )}
        </div>
      )}
      {canManage && (
        <Popconfirm title={deleteText(layer).title} description={deleteText(layer).text} okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={onDelete}>
          <button className="btn ghost icon xs danger layer-del" type="button" aria-label={`删除 ${layer.name}`}>
            <Icon name="trash" size={14} />
          </button>
        </Popconfirm>
      )}
    </div>
  );
}

/** A span or relation layer: 阅读编码 over the whole page, or one of the pages beside it (contracts/p20.md §2.4, §2.7). */
function CodingLayer({ view, onView, ...props }: React.ComponentProps<typeof CodingPage> & { view: View; onView: (params: { tab?: string; doc?: string; s?: string }) => void }) {
  const { layer, projectId, canManage } = props;
  const [params] = useSearchParams();
  const sets = useLabelSets(projectId);
  const qc = useQueryClient();
  // a pre-annotation has begun or ended: all the pages show what came of it
  const status = useRef(layer.status);
  useEffect(() => {
    if (status.current !== layer.status) readAgain(qc, projectId);
    status.current = layer.status;
  }, [layer.status, qc, projectId]);
  useFoldedSide();
  if (view === "edit") return <CodingPage {...props} />;
  if (view === "diff")
    return <SpanDiffTab layer={layer} projectId={projectId} canManage={canManage} document={params.get("doc")} onDocument={(doc) => onView({ tab: "diff", doc })} onOpen={(doc, s) => onView({ doc, s: String(s) })} />;
  if (view === "stats") return <StatsTab layer={layer} />;
  return <AgreementTab layer={layer} labels={sets.data?.find((s) => s.id === layer.label_set_id)?.labels ?? []} canAdjudicate={canManage} />;
}

export default function Annotate() {
  const projectId = useProjectId();
  const project = useProject();
  const shell = useShell();
  const corpora = useCorpora(projectId);
  const layers = useLayers(projectId);
  const qc = useQueryClient();
  const { message, modal } = App.useApp();
  const jobCreated = useJobCreated();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [qdpx, setQdpx] = useState(false);
  useOpenRequest({ layer: () => setCreating(true) });
  const [layersCollapsed, setCollapsedState] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const setLayersCollapsed = (v: boolean) => {
    setCollapsedState(v);
    try {
      localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0");
    } catch {
      /* per-viewer convenience only */
    }
  };

  const role = project.data?.role;
  const canManage = canEdit(project.data);
  // demo visitors see 新建标注层 and are told to sign in (contracts/p12.md §1.2)
  const isDemo = useIsDemo();
  const showNew = canManage || isDemo;
  const me = useMe();
  const canAnnotateRole = role === "owner" || role === "editor" || role === "annotator";
  const list = layers.data ?? [];
  const layerParam = params.get("layer");
  const docParam = params.get("doc");

  // A link with only ?doc= (DependencyTree / SpanView "在标注中打开") opens the first layer that has that document,
  // layers of ?kind= first (dependency layers by default); ?kind= alone opens the first layer of that kind.
  const probe = !layerParam && !!docParam && list.length > 0;
  const kindParam = params.get("kind");
  const prefer = (k: string) => (kindParam ? (k === kindParam || (kindParam === "span" && k === "relation") ? 0 : 1) : k === "dep" ? 0 : 1);
  const ordered = useMemo(() => [...list].sort((a, b) => prefer(a.kind) - prefer(b.kind)), [list, kindParam]); // eslint-disable-line react-hooks/exhaustive-deps
  const docLists = useQueries({
    queries: (probe ? ordered : []).map((l) => ({
      queryKey: ["layer-docs", l.id],
      queryFn: async () => listOf(await api.get<LayerDocument[] | { items: LayerDocument[] }>(`/layers/${l.id}/documents`)),
    })),
  });
  const probed = probe ? ordered.find((_, i) => docLists[i]?.data?.some((d) => d.document_id === docParam)) : undefined;
  const probing = probe && !probed && docLists.some((q) => q.isPending);

  const found = layerParam ? undefined : (probed ?? (kindParam && !probing ? list.find((l) => l.kind === kindParam) : undefined));
  const layer = list.find((l) => l.id === layerParam) ?? found;
  // the address names the layer that was found: going through its documents stays on it
  useEffect(() => {
    if (!found) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete("kind");
        next.set("layer", found.id);
        return next;
      },
      { replace: true },
    );
  }, [found?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function selectLayer(id: string) {
    setParams({ layer: id }, { replace: false });
  }

  const preannotate = useMutation({
    mutationFn: ({ id, body }: { id: string; body?: object }) => api.post<Job>(`/layers/${id}/preannotate`, body ?? {}),
    onSuccess: (job) => {
      jobCreated(projectId);
      qc.invalidateQueries({ queryKey: ["layers", projectId] });
      message.success(`已提交预标注任务 #${job.id.slice(0, 8)}`);
    },
    onError: (e) => void message.error(errorText(e)),
  });

  // Same flow as search / stats exports: "已开始导出", auto-download and a 下载 toast when the job finishes.
  const exporter = useExportJob(projectId);
  const exportLayer = (layer: Layer, format: string, annotators: boolean) =>
    exporter.start({
      url: `/layers/${layer.id}/export`,
      body: { format, ...(annotators ? { annotators: true } : {}) },
      label: `${formatName(layer, format)}${annotators ? "（含各标注者原始标注）" : ""}`,
    });

  const del = useMutation({
    mutationFn: (id: string) => api.del(`/layers/${id}`),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ["layers", projectId] });
      if (layerParam === id) setParams({}, { replace: true });
      message.success("已删除标注层");
    },
    onError: (e) => void message.error(errorText(e)),
  });

  const hasCorpora = (corpora.data?.items ?? []).some((c) => c.status !== "empty");
  const currentCorpus = shell.scopeInfo.corpus?.id;

  // Beside an editor: collapsed, the list shows only the current layer; expanded it scrolls on its own (many layers never push the editor away).
  const shownLayers = layersCollapsed && layer ? list.filter((l) => l.id === layer.id) : list;
  const layerListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = layerListRef.current;
    if (!el) return;
    const keep = () => scrollWithin(el, el.querySelector(".layer.on"));
    keep();
    if (typeof ResizeObserver === "undefined") return;
    // Rows grow as their progress and failures load: keep the current layer in view until the list is scrolled by hand.
    const ro = new ResizeObserver(keep);
    for (const row of el.children) ro.observe(row);
    const stop = () => ro.disconnect();
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("pointerdown", stop);
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", stop);
      el.removeEventListener("pointerdown", stop);
    };
  }, [layer?.id, shownLayers.length]);
  const layerList = (
    <section className="card layer-card" aria-label="标注层">
      <div className="row between" style={{ padding: "2px 4px 8px" }}>
        <h2>
          标注层 <span className="small muted num">{fmt(list.length)}</span>
        </h2>
        <span className="row gap-4">
          {layer && list.length > 1 && (
            <Tip title={layersCollapsed ? "展开全部标注层" : "只显示当前层"}>
              <button className="btn ghost icon xs" type="button" aria-label={layersCollapsed ? "展开标注层" : "收起标注层"} aria-expanded={!layersCollapsed} onClick={() => setLayersCollapsed(!layersCollapsed)}>
                <Icon name={layersCollapsed ? "down" : "up"} size={14} />
              </button>
            </Tip>
          )}
          {layer && showNew && (
            <DemoGuard action="annotate">
              <Tip title="新建标注层">
                <button className="btn ghost icon xs" type="button" aria-label="新建标注层" onClick={() => setCreating(true)}>
                  <Icon name="plus" size={14} />
                </button>
              </Tip>
            </DemoGuard>
          )}
        </span>
      </div>
      <div className="col gap-4 layer-list" ref={layerListRef}>
        {shownLayers.map((l) => (
          <LayerItem
            key={l.id}
            layer={l}
            on={l.id === layer?.id}
            canManage={canManage}
            onSelect={() => selectLayer(l.id)}
            onDelete={() => del.mutate(l.id)}
            onRetry={(body) => preannotate.mutate({ id: l.id, body })}
          />
        ))}
      </div>
    </section>
  );

  const busy = layer && (layer.status === "preannotating" || layer.status === "created");
  const canAnnotate = !!layer && canWriteLayer(layer, me.data?.id, role);
  const readOnlyNote = canAnnotateRole ? "只有创建者和名单内的标注者可以修改此层" : "查看者只读";

  // a layer of 抽样编码 is one table over the whole page
  const sample = !!layer && !!sampleOf(layer);
  const coding = !!layer && (layer.kind === "span" || layer.kind === "relation") && !sample;
  const views = VIEWS.filter(([v]) => v !== "agreement" || layer?.mode === "multi");
  const view = views.find(([v]) => v === params.get("tab"))?.[0] ?? "edit";
  const openView = ({ tab, doc, s }: { tab?: string; doc?: string; s?: string }) => {
    const next = new URLSearchParams(params);
    if (tab && tab !== "edit") next.set("tab", tab);
    else next.delete("tab");
    if (doc) {
      for (const name of ["s", "e", "from"]) next.delete(name);
      next.set("doc", doc);
      if (s) next.set("s", s);
    }
    // another document of 预标差异 is no page of its own to go back from
    setParams(next, { replace: tab === view });
  };

  return (
    <>
      <PageHeader
        title={
          sample ? (
            <span className="title-path">
              <Link to={routes.annotate(projectId)}>标注</Link>
              <Icon name="right" size={14} />
              <span className="name ellipsis" title={layer.name}>
                {layer.name}
              </span>
            </span>
          ) : layer ? (
            <Link to={routes.annotate(projectId)}>标注</Link>
          ) : (
            "标注"
          )
        }
        views={coding && <Seg large label="标注层" value={view} onChange={(tab) => openView({ tab })} options={views.map(([value, label]) => ({ value, label }))} />}
        actions={
          <>
            {layer &&
              canManage &&
              !sample &&
              (layer.mode === "multi" ? (
                // Every annotator gets the same suggestions: agreement measured afterwards is no longer independent.
                <Popconfirm
                  title="多人层预标"
                  description={<span style={{ display: "block", maxWidth: 280 }}>预标会给每位标注者铺同一份模型建议，影响独立标注和一致性。</span>}
                  okText="仍然预标"
                  cancelText="取消"
                  disabled={!!busy || preannotate.isPending}
                  onConfirm={() => preannotate.mutate({ id: layer.id })}
                >
                  <BarLabel label="预标注">
                    <button className="btn s" type="button" disabled={!!busy || preannotate.isPending}>
                      <Icon name="spark" size={14} />
                      <span className="lbl">预标注</span>
                    </button>
                  </BarLabel>
                </Popconfirm>
              ) : (
                <BarLabel label="预标注">
                  <button className="btn s" type="button" disabled={!!busy || preannotate.isPending} onClick={() => preannotate.mutate({ id: layer.id })}>
                    <Icon name="spark" size={14} />
                    <span className="lbl">预标注</span>
                  </button>
                </BarLabel>
              ))}
            {layer && (
              <DemoGuard action="export">
                <Dropdown
                  trigger={["click"]}
                  disabled={exporter.busy}
                  menu={{
                    className: "export-menu",
                    style: { maxWidth: 340 },
                    items: [
                      ...(sample ? SAMPLE_EXPORTS : [{ scope: EXPORT_SCOPE[layer.kind], formats: EXPORTS[layer.kind] }]).map(({ scope, formats }) => ({
                        type: "group" as const,
                        label: <span className="export-scope">{scope}</span>,
                        children: formats.map((f) => {
                          const note = f === "tmx" && layer.level !== "word" ? undefined : FORMAT_NOTE[f];
                          return { key: f, label: note ? `${formatName(layer, f)} · ${note}` : formatName(layer, f) };
                        }),
                      })),
                      ...(layer.mode === "multi" ? [{ type: "divider" as const }, { key: "json+annotators", label: "JSON · 另附各标注者原始标注" }] : []),
                      ...(layer.kind === "span" ? [{ type: "divider" as const }, { key: "qdpx", label: "质性分析软件（.qdpx）…" }] : []),
                    ],
                    onClick: ({ key }) => (key === "qdpx" ? setQdpx(true) : exportLayer(layer, key === "json+annotators" ? "json" : key, key === "json+annotators")),
                  }}
                >
                  <BarLabel label="导出">
                    <button className="btn s" type="button" disabled={exporter.busy} title={exportTip("导出所选层")}>
                      <Icon name="download" size={14} />
                      <span className="lbl">导出</span>
                      <Icon name="down" size={14} />
                    </button>
                  </BarLabel>
                </Dropdown>
              </DemoGuard>
            )}
            {showNew && (
              <DemoGuard action="annotate">
                <BarLabel label="新建标注层">
                  <button className="btn s p" type="button" onClick={() => setCreating(true)}>
                    <Icon name="plus" size={14} />
                    <span className="lbl">新建标注层</span>
                  </button>
                </BarLabel>
              </DemoGuard>
            )}
            {(coding || sample) && canManage && (
              <Dropdown
                trigger={["click"]}
                placement="bottomRight"
                menu={{
                  items: [{ key: "delete", label: "删除标注层", danger: true }],
                  onClick: () => {
                    const { title, text } = deleteText(layer);
                    modal.confirm({ title, content: text, okText: "删除", okButtonProps: { danger: true }, cancelText: "取消", onOk: () => del.mutate(layer.id) });
                  },
                }}
              >
                <button className="btn s icon" type="button" aria-label="更多操作">
                  <Icon name="more" size={14} />
                </button>
              </Dropdown>
            )}
          </>
        }
      />
      <div className={sample || (coding && view === "edit") ? "content fill" : "content"}>
        <ErrorAlert error={layers.error} />
        {layers.isPending || probing || (!layer && !!layerParam && layers.isFetching) ? (
          <div className="card">
            <Skeleton rows={6} />
          </div>
        ) : list.length === 0 ? (
          <section className="card empty-hero dotgrid" aria-label="没有标注层">
            <span className="eh-ic">
              <Icon name="highlighter" />
            </span>
            <h3>还没有标注层</h3>
            <div className="row">
              {hasCorpora ? (
                showNew && (
                  <DemoGuard action="annotate">
                    <button className="btn p" type="button" onClick={() => setCreating(true)}>
                      <Icon name="plus" size={14} />
                      新建标注层
                    </button>
                  </DemoGuard>
                )
              ) : (
                <Link className="btn p" to={`/p/${projectId}/corpora`}>
                  <Icon name="library" size={14} />
                  先导入语料
                </Link>
              )}
            </div>
          </section>
        ) : !layer ? (
          layerParam ? (
            <Empty icon="highlighter" text="标注层不存在或已删除">
              <Link className="btn s" to={routes.annotate(projectId)}>
                全部标注层
              </Link>
            </Empty>
          ) : (
            <div className="layer-page">{layerList}</div>
          )
        ) : coding ? (
          <CodingLayer key={layer.id} view={view} onView={openView} layer={layer} layers={list} projectId={projectId} canManage={canManage} readOnlyNote={readOnlyNote} onRetry={(body) => preannotate.mutate({ id: layer.id, body })} />
        ) : sample ? (
          <SampleTable key={layer.id} layer={layer} projectId={projectId} canAnnotate={canAnnotate} readOnlyNote={canAnnotateRole ? "只有创建者可以编码" : "查看者只读"} />
        ) : layer.kind === "alignment" ? (
          <AlignWorkspace key={layer.id} layer={layer} layers={list} projectId={projectId} canAnnotate={canAnnotate} readOnlyNote={readOnlyNote} canManage={canManage} leftTop={layerList} />
        ) : (
          <Workspace key={layer.id} layer={layer} projectId={projectId} canAnnotate={canAnnotate} readOnlyNote={readOnlyNote} leftTop={layerList} />
        )}
      </div>
      <NewLayerDialog
        open={creating}
        projectId={projectId}
        initialCorpus={currentCorpus}
        onClose={() => setCreating(false)}
        onCreated={(l) => {
          setCreating(false);
          message.success(l.job_id || l.status === "created" ? `已新建标注层「${l.name}」，预标任务已提交` : `已新建标注层「${l.name}」`);
          selectLayer(l.id);
        }}
      />
      {qdpx && layer && <QdpxExport projectId={projectId} corpusId={layer.corpus_id} layerId={layer.id} exporter={exporter} onClose={() => setQdpx(false)} />}
    </>
  );
}
