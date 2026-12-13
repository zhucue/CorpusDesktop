import { queryOptions, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Checkbox, Form, Modal, Select } from "antd";
import { useState } from "react";
import { api, ApiError, errorText, type LayerKind } from "../../api";
import { useLayers } from "../../features/annotate/data";
import { useCorpus, useSubcorpora } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt } from "../../lib/format";
import { readJson, writeJson } from "../../lib/storage";
import { Tip } from "../common";
import { Icon } from "../Icon";
import { routes } from "../shell/routes";

/** 导出 .qdpx（contracts/p18.md 2.2）：一个语料的文档与片段标注，到其他质性分析软件里接着编码。 */

const SOFTWARE = [
  { key: "maxqda", name: "MAXQDA", next: "其他" },
  // NVivo gets the same file as 其他 (contracts/p18.md 4.2): to try next is the one written differently
  { key: "nvivo", name: "NVivo", next: "MAXQDA" },
  { key: "atlas", name: "ATLAS.ti", next: "其他" },
  { key: "qualcoder", name: "QualCoder" },
  { key: "other", name: "其他" },
] as const;
type Software = (typeof SOFTWARE)[number]["key"];
const LAST = "qdpx.software";

const KINDS: [LayerKind, string][] = [
  ["relation", "关系"],
  ["pos", "词性"],
  ["dep", "依存"],
  ["alignment", "对齐"],
];

type Documents = "coded" | "all" | { subcorpus_id: string };

interface Preview {
  documents: number;
  characters: number;
  codes: number;
  segments: number;
  skipped: { suggested: number; uncoded: number; outside: number };
}

/** 422: the selection holds no document, which is an answer and no failure to try again. */
const nothing = (e: unknown) => e instanceof ApiError && e.status === 422;

/** What an export of the selection holds; read again each time the dialog opens. */
const previewOf = (projectId: string, corpusId: string, documents: Documents, layerIds: string[]) =>
  queryOptions({
    queryKey: ["qdpx", projectId, corpusId, documents, layerIds],
    queryFn: async (): Promise<Preview> => {
      const read = (d: Documents) => api.post<Preview>(`/projects/${projectId}/qdpx/preview`, { corpus_id: corpusId, documents: d, layer_ids: layerIds });
      try {
        return await read(documents);
      } catch (e) {
        if (documents !== "coded" || !nothing(e)) throw e;
        // nothing coded yet: what the layers hold instead (suggestions, samples) still says why
        return { ...(await read("all")), documents: 0, characters: 0, segments: 0 };
      }
    },
    staleTime: 10_000,
    gcTime: 0,
  });

function Retry({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="row sm" role="alert">
      <span style={{ color: "var(--error)" }}>{errorText(error)}</span>
      <button className="btn xs" type="button" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

export function QdpxExport({
  projectId,
  corpusId,
  layerId,
  exporter,
  onClose,
}: {
  projectId: string;
  corpusId: string;
  /** The layer it was opened from: ticked, with the documents coded in it. */
  layerId?: string;
  /** Of the page below: it waits for the file after the dialog has closed. */
  exporter: ReturnType<typeof useExportJob>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const corpus = useCorpus(corpusId);
  const allLayers = useLayers(projectId);
  const subcorpora = useSubcorpora(projectId);
  const [software, setSoftware] = useState(() => SOFTWARE.find((s) => s.key === readJson<string | null>(LAST, null)));
  const [picked, setPicked] = useState<string[]>(layerId ? [layerId] : []);
  const [chosen, setChosen] = useState<Documents>(layerId ? "coded" : "all");
  const [refused, setRefused] = useState<{ key: string; error: unknown } | null>(null);

  const onCorpus = (allLayers.data ?? []).filter((l) => l.corpus_id === corpusId || l.tgt_corpus_id === corpusId);
  const layers = onCorpus.filter((l) => l.kind === "span");
  const layerIds = layers.filter((l) => picked.includes(l.id)).map((l) => l.id);
  const documents = chosen === "coded" && !layerIds.length ? "all" : chosen;
  const subs = (subcorpora.data?.items ?? []).filter((s) => s.corpus_id === corpusId);

  const known = allLayers.isSuccess;
  const summary = useQuery({ ...previewOf(projectId, corpusId, documents, layerIds), enabled: known });
  const coded = useQuery({ ...previewOf(projectId, corpusId, "coded", layerIds), enabled: known && layerIds.length > 0 }).data;
  const counts = useQueries({ queries: layers.map((l) => previewOf(projectId, corpusId, "coded", [l.id])) });

  const p = summary.data;
  const loading = !p && (summary.isPending || summary.isFetching) && !allLayers.error;
  const none = p ? !p.documents : nothing(summary.error);
  const others = KINDS.filter(([k]) => onCorpus.some((l) => l.kind === k)).map(([, name]) => name);
  const lost = [
    p?.skipped.suggested ? `未校对的建议 ${fmt(p.skipped.suggested)} 处` : "",
    p?.skipped.uncoded ? `没编码或已排除的抽样 ${fmt(p.skipped.uncoded)} 条` : "",
    p?.skipped.outside ? `标在所选文档以外的片段 ${fmt(p.skipped.outside)} 处` : "",
    others.length ? `${others.join("、").replace(/、([^、]+)$/, "与$1")}标注` : "",
    corpus.data?.parallel ? "译文与原文的对齐（两边各为一篇文档）" : "",
  ].filter(Boolean);

  const size = (n: number | undefined) => (n == null ? "" : `（${fmt(n)} 篇）`);
  const body = { corpus_id: corpusId, documents, layer_ids: layerIds, software: software?.key };
  const key = JSON.stringify(body);
  const run = () => {
    setRefused(null);
    exporter.start({
      url: `/projects/${projectId}/qdpx`,
      body,
      label: ".qdpx",
      onStarted: onClose,
      onRefused: (error) => {
        setRefused({ key, error });
        return true;
      },
    });
  };
  const off = !software ? "先选用哪款软件打开" : none ? "没有可导出的文档" : null;

  return (
    <Modal
      title="导出 .qdpx"
      open
      centered
      rootClassName="modal-scroll"
      width={600}
      onCancel={onClose}
      footer={
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {refused?.key === key && (
            <span className="sm grow" role="alert" style={{ color: "var(--error)", textAlign: "left" }}>
              导出失败：{errorText(refused.error)}
            </span>
          )}
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <Tip title={off}>
            <span className="tip-host">
              <button className="btn p" type="button" disabled={!!off || !p || exporter.busy} onClick={run}>
                {exporter.busy ? <span className="spin" /> : <Icon name="download" size={14} />}
                导出
              </button>
            </span>
          </Tip>
        </div>
      }
    >
      <p className="sm sub" style={{ margin: "0 0 16px" }}>
        单向导出，在其他软件里继续编的码带不回平台。
      </p>
      <Form layout="vertical" component="div">
        <Form.Item label="用哪款软件打开" style={{ marginBottom: 16 }}>
          <div className="seg-mini" role="tablist" aria-label="用哪款软件打开">
            {SOFTWARE.map((s) => (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={software === s}
                onClick={() => {
                  writeJson(LAST, s.key satisfies Software);
                  setSoftware(s);
                }}
              >
                {s.name}
              </button>
            ))}
          </div>
          {software && software.key !== "other" && (
            <div className="sm sub" style={{ marginTop: 8 }}>
              {"next" in software
                ? `未用 ${software.name} 核对过，打开后先看一篇的第一段和最后一段；片段逐段错位时，改选“${software.next}”再导出。`
                : "已用 QualCoder 4.0 核对。"}
            </div>
          )}
        </Form.Item>
        <div className="row" style={{ gap: 12, marginBottom: 16 }}>
          <span>语料</span>
          {corpus.error ? <Retry error={corpus.error} onRetry={() => void corpus.refetch()} /> : (corpus.data?.name ?? <span className="skel" style={{ width: 160 }} />)}
        </div>
        <Form.Item label="文档" style={{ marginBottom: 16 }}>
          <Select
            aria-label="文档"
            value={typeof documents === "string" ? documents : documents.subcorpus_id}
            onChange={(v) => setChosen(v === "coded" || v === "all" ? v : { subcorpus_id: v })}
            options={[
              { value: "coded", label: `有编码的文档${size(layerIds.length ? coded?.documents : undefined)}`, disabled: !layerIds.length },
              { value: "all", label: `全部文档${size(corpus.data?.stats.documents)}` },
              ...(subs.length ? [{ label: "子库", options: subs.map((s) => ({ value: s.id, label: `${s.name}${size(s.stats.documents)}` })) }] : []),
            ]}
          />
        </Form.Item>
        <Form.Item label="标注层" style={{ marginBottom: 16 }}>
          {allLayers.error ? (
            <Retry error={allLayers.error} onRetry={() => void allLayers.refetch()} />
          ) : !known ? (
            <span className="skel" style={{ width: 240 }} />
          ) : !layers.length ? (
            "这个语料没有片段标注"
          ) : (
            <div className="col" style={{ gap: 6, maxHeight: 148, overflowY: "auto" }}>
              {layers.map((l, i) => (
                <Checkbox key={l.id} checked={picked.includes(l.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, l.id] : picked.filter((id) => id !== l.id))}>
                  {l.name}
                  {counts[i].data && <span className="sub">　{fmt(counts[i].data.segments)} 处</span>}
                </Checkbox>
              ))}
            </div>
          )}
        </Form.Item>
      </Form>
      <div className="col sm" style={{ gap: 10, borderTop: "1px solid var(--line-soft)", paddingTop: 14 }} aria-live="polite" aria-busy={loading}>
        {loading ? (
          <span className="skel h20" style={{ width: 320 }} />
        ) : none ? (
          <div>没有可导出的文档</div>
        ) : p ? (
          <div style={{ fontSize: 14, fontWeight: 500 }}>
            {[`${fmt(p.documents)} 篇`, `${fmt(p.characters)} 字`, ...(layerIds.length ? [`${fmt(p.codes)} 个编码`, `${fmt(p.segments)} 处片段`] : [])].join(" · ")}
          </div>
        ) : (
          summary.error && <Retry error={summary.error} onRetry={() => void qc.refetchQueries({ queryKey: ["qdpx"], predicate: (q) => q.state.status === "error" })} />
        )}
        {(p || none) && lost.length > 0 && (
          <div>
            <div className="sub">不会带过去</div>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }} aria-label="不会带过去">
              {lost.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        )}
        <a href={`${routes.help(projectId)}#help-export`} target="_blank" rel="noreferrer" style={{ alignSelf: "flex-start" }}>
          打开后有什么不同
        </a>
      </div>
    </Modal>
  );
}
