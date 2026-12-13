import { useMutation, useQuery } from "@tanstack/react-query";
import { App, Input, Modal, Table } from "antd";
import { useMemo, useState } from "react";
import { api, type Doc, type DocumentBatch, type DocumentBatchResult } from "../../../api";
import { ClipText, ErrorAlert, Skeleton } from "../../../components/common";
import type { TableView } from "../../../components/table";
import { Icon } from "../../../components/Icon";
import { fmt } from "../../../lib/format";
import { metaValue } from "../MetadataInput";
import { documentsPath, readDocuments, type FieldInfo } from "./data";
import { planPaste, type Pasted } from "./paste";

const TOO_LONG = 1000;

/** What was pasted into a cell of the documents table. */
export interface PasteRequest {
  field: FieldInfo;
  /** The document of the cell, from which a single column goes on downwards. */
  from: Doc;
  pasted: Pasted;
}

/** A value the field does not take. */
const refused = (field: FieldInfo, text: string) => !!text && (field.number ? typeof metaValue(text) !== "number" : text.length > TOO_LONG);

const names = (titles: string[]) => titles.join("、");

/** 粘贴一列 (contracts/p19.md §2.2): every document with its present and its new value, checked before anything is written. */
export default function PasteColumn({ corpusId, request, rows, view, onDone, onClose }: { corpusId: string; request: PasteRequest; rows: Doc[]; view: TableView; onDone: () => void; onClose: () => void }) {
  const { field, from, pasted } = request;
  const plan = useQuery({
    queryKey: ["paste-plan", corpusId],
    queryFn: async () => {
      const here = new Set(rows.map((d) => d.id));
      if (pasted.kind === "titles") {
        // a row edited on this page may no longer meet the conditions; it is still in view
        const docs = await readDocuments(corpusId, view);
        return planPaste(pasted, [...rows, ...docs.filter((d) => !here.has(d.id))]);
      }
      const below = rows.slice(rows.findIndex((d) => d.id === from.id));
      const missing = pasted.values.length - below.length;
      const next = missing > 0 ? (await readDocuments(corpusId, view, (view.page - 1) * view.pageSize, rows.length + missing)).filter((d) => !here.has(d.id)) : [];
      return planPaste(pasted, [...below, ...next]);
    },
    staleTime: Infinity,
    gcTime: 0,
  });
  const { message } = App.useApp();
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [gone, setGone] = useState<string[]>([]);
  // those to put right come first and keep their place while that is done
  const found = plan.data;
  const wrong = useMemo(() => new Set(found?.rows.filter((r) => refused(field, r.text)).map((r) => r.doc.id)), [found, field]);
  const all = useMemo(() => (found ? [...found.rows.filter((r) => wrong.has(r.doc.id)), ...found.rows.filter((r) => !wrong.has(r.doc.id))] : []), [found, wrong]);
  const lines = all.filter((r) => !gone.includes(r.doc.id)).map((r) => ({ ...r, text: (texts[r.doc.id] ?? r.text).trim() }));
  const filled = lines.filter((r) => r.text);
  const bad = filled.filter((r) => refused(field, r.text)).length;
  // the notices take their room from the list, so that the dialog stays inside a 720 px window
  const notices = [wrong.size, found?.unmatched.length, found?.repeated.length, found?.left].filter(Boolean).length;
  const apply = useMutation({
    mutationFn: () => {
      const body: DocumentBatch = { field: field.field, values: filled.map((r) => [r.doc.id, metaValue(r.text)]) };
      return api.patch<DocumentBatchResult>(documentsPath(corpusId), body);
    },
    onSuccess: (r) => {
      message.success(`已修改 ${fmt(r.updated)} 篇`);
      onDone();
    },
  });
  const now = (d: Doc) => {
    const v = d.metadata[field.field];
    return v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  return (
    <Modal
      title={`粘贴到“${field.label}”`}
      open
      width={720}
      centered
      footer={found ? undefined : null}
      okText={`应用到 ${fmt(filled.length)} 篇`}
      cancelText="取消"
      okButtonProps={{ disabled: !filled.length || bad > 0, loading: apply.isPending }}
      onOk={() => apply.mutate()}
      onCancel={onClose}
      rootClassName="modal-scroll"
    >
      {!found ? (
        plan.error ? (
          <ErrorAlert error={plan.error}>
            <button type="button" className="btn xs" onClick={() => void plan.refetch()}>
              重试
            </button>
          </ErrorAlert>
        ) : (
          <Skeleton rows={6} />
        )
      ) : (
        <div className="col gap-12">
          {found.unmatched.length > 0 && (
            <div className="alert warn" role="alert">
              <Icon name="alert" size={14} />
              <div className="paste-names">
                <b>{fmt(found.unmatched.length)} 个标题没有对应的文档</b>
                <span>{names(found.unmatched)}</span>
              </div>
            </div>
          )}
          {found.repeated.length > 0 && (
            <div className="alert warn" role="alert">
              <Icon name="alert" size={14} />
              <div className="paste-names">
                <b>{fmt(found.repeated.length)} 个标题出现多次，取最后一次的值</b>
                <span>{names(found.repeated)}</span>
              </div>
            </div>
          )}
          {found.left > 0 && (
            <div className="alert warn" role="alert">
              <Icon name="alert" size={14} />
              <div className="grow">最后 {fmt(found.left)} 行没有对应的文档</div>
            </div>
          )}
          {bad > 0 && (
            <div className="alert err" role="alert">
              <Icon name="alert" size={14} />
              <div className="grow">{field.number ? `「${field.label}」这一列都是数字，请改正或去掉标红的 ${fmt(bad)} 行` : `每格最多 1,000 字，请改正或去掉标红的 ${fmt(bad)} 行`}</div>
            </div>
          )}
          {found.rows.length > 0 && (
            <>
              <p className="sm">{pasted.kind === "titles" ? `按标题对上 ${fmt(found.rows.length)} 篇` : `从「${from.title}」起依次往下 ${fmt(found.rows.length)} 篇`}</p>
              <Table
                className="paste-table"
                size="small"
                virtual
                rowKey={(r) => r.doc.id}
                dataSource={lines}
                pagination={false}
                scroll={{ x: 670, y: Math.max(216, 360 - 72 * Math.max(0, notices - 1)) }}
                columns={[
                  { title: "标题", width: 290, render: (_, r) => <ClipText>{r.doc.title}</ClipText> },
                  { title: "原值", width: 150, render: (_, r) => <ClipText>{now(r.doc) || <span className="muted">空</span>}</ClipText> },
                  {
                    title: "新值",
                    width: 190,
                    render: (_, { doc, text }) =>
                      wrong.has(doc.id) ? (
                        <Input
                          size="small"
                          aria-label={`「${doc.title}」的新值`}
                          status={refused(field, text) ? "error" : undefined}
                          value={texts[doc.id] ?? text}
                          onChange={(e) => setTexts((t) => ({ ...t, [doc.id]: e.target.value }))}
                        />
                      ) : (
                        <ClipText>{text || <span className="muted">不改</span>}</ClipText>
                      ),
                  },
                  {
                    title: "",
                    width: 40,
                    render: (_, { doc }) => (
                      <button type="button" className="btn ghost icon xs" aria-label={`去掉「${doc.title}」`} onClick={() => setGone((g) => [...g, doc.id])}>
                        <Icon name="x" size={14} />
                      </button>
                    ),
                  },
                ]}
              />
            </>
          )}
          <ErrorAlert error={apply.error} />
        </div>
      )}
    </Modal>
  );
}
