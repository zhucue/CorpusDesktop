import { useQuery } from "@tanstack/react-query";
import { Drawer } from "antd";
import { useState } from "react";
import { api, type MetadataField } from "../../api";
import { ErrorAlert, Skeleton, Tip } from "../../components/common";
import { QdpxExport } from "../../components/global/QdpxExport";
import { Icon } from "../../components/Icon";
import { useCorpus, useProjectId } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { DemoGuard } from "../demo/demo";
import { rowIndexField } from "../search/fields";
import { SemanticIndexPanel } from "../search/SemanticIndexPanel";
import { fmt, fmtCount, fmtRelative, fmtTime, fmtVersion } from "../../lib/format";
import { CorpusMetaList, corpusProfile } from "./CorpusMeta";
import { StatusCell } from "./StatusCell";
import { segmentationLabel } from "./zhSegment";

/** 详情 of a corpus: size, segmentation, source and license, semantic index, fields. */
export default function CorpusDrawer({ corpusId, onClose }: { corpusId: string | null; onClose: () => void }) {
  const corpus = useCorpus(corpusId ?? undefined);
  const projectId = useProjectId();
  const exporter = useExportJob(projectId);
  const [qdpx, setQdpx] = useState(false);
  const c = corpus.data;
  const noExport = c?.status === "importing" ? "正在导入，完成后可导出" : c && !c.stats.documents ? "还没有文档" : null;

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
          <MetadataFields corpusId={c.id} />
        </div>
      )}
    </Drawer>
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
            <td className="mono" style={{ whiteSpace: "nowrap" }}>{f.field}</td>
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
