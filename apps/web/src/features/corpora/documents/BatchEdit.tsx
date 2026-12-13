import { useMutation, useQuery } from "@tanstack/react-query";
import { App, AutoComplete, Checkbox, Input, Modal, Select } from "antd";
import { useEffect, useState } from "react";
import { api, type CellValue, type Doc, type DocumentBatch, type DocumentBatchResult } from "../../../api";
import { ErrorAlert } from "../../../components/common";
import type { Selection, TableView } from "../../../components/table";
import { fmt } from "../../../lib/format";
import { metaValue } from "../MetadataInput";
import { documentsPath, type FieldInfo } from "./data";
import { fieldNameProblem } from "./paste";

const NEW = "\0new";

/** 批量修改 (contracts/p19.md §2.2): one value in one field of the chosen documents, or of all that meet the conditions. */
export default function BatchEdit({
  corpusId,
  fields,
  rows,
  selection,
  view,
  onDone,
  onClose,
}: {
  corpusId: string;
  fields: FieldInfo[];
  /** The documents on the page. */
  rows: Doc[];
  selection: Selection;
  view: TableView;
  onDone: () => void;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [choice, setChoice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [clear, setClear] = useState(false);
  const chosen = fields.find((f) => f.field === choice);
  const field = choice === NEW ? name.trim() : choice;
  const badName = choice === NEW ? fieldNameProblem(name.trim(), fields.map((f) => f.field), rows) : null;
  const value: CellValue = clear ? null : metaValue(text);
  const notNumber = !!chosen?.number && typeof value === "string" && value !== "";
  const ready = !!field && !badName && !notNumber && value !== "";

  const body: DocumentBatch | null = ready ? { field, value, ...(selection.all ? { filter: view.filter, ...(view.q && { q: view.q }) } : { document_ids: selection.ids }) } : null;
  // counted once the typing pauses
  const wanted = JSON.stringify(body);
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const t = setTimeout(() => setAsked(wanted), 300);
    return () => clearTimeout(t);
  }, [wanted]);
  const count = useQuery({
    queryKey: ["batch-preview", corpusId, asked],
    queryFn: () => api.patch<DocumentBatchResult>(documentsPath(corpusId), { ...(JSON.parse(asked) as DocumentBatch), dry_run: true }),
    enabled: asked !== "null" && asked === wanted,
    staleTime: 0,
    gcTime: 0,
  });
  const found = asked === wanted ? count.data : undefined;
  const n = found?.updated ?? selection.count;

  const apply = useMutation({
    mutationFn: () => api.patch<DocumentBatchResult>(documentsPath(corpusId), body),
    onSuccess: (r) => {
      message.success(`已修改 ${fmt(r.updated)} 篇`);
      onDone();
    },
  });
  const submit = () => {
    if (found && !apply.isPending) apply.mutate();
  };

  return (
    <Modal
      title="批量修改"
      open
      width={480}
      centered
      okText={`应用到 ${fmt(n)} 篇`}
      cancelText="取消"
      okButtonProps={{ disabled: !found?.updated, loading: apply.isPending }}
      onOk={submit}
      onCancel={onClose}
    >
      <div className="col gap-16">
        <div className="field">
          <label htmlFor="batch-field">字段</label>
          <Select
            id="batch-field"
            aria-label="字段"
            placeholder="选择字段"
            autoFocus
            value={choice ?? undefined}
            options={[...fields.map((f) => ({ value: f.field, label: f.label })), { value: NEW, label: "新字段…" }]}
            onChange={(v) => {
              setChoice(v);
              setText("");
            }}
          />
          {choice === NEW && (
            <>
              <Input aria-label="字段名" placeholder="字段名" autoFocus autoComplete="off" value={name} maxLength={100} status={name && badName ? "error" : undefined} onChange={(e) => setName(e.target.value)} />
              {name && badName && (
                <span className="field-err" role="alert">
                  {badName}
                </span>
              )}
            </>
          )}
        </div>
        <div className="field">
          <label htmlFor="batch-value">填入的值</label>
          <div className="row">
            <AutoComplete
              id="batch-value"
              className="grow"
              aria-label="填入的值"
              value={text}
              disabled={clear}
              maxLength={1000}
              status={notNumber ? "error" : undefined}
              options={(chosen?.options ?? []).filter((o) => o !== text && o.toLowerCase().includes(text.toLowerCase())).map((o) => ({ value: o }))}
              onChange={(v: string) => setText(v ?? "")}
            />
            <Checkbox checked={clear} onChange={(e) => setClear(e.target.checked)}>
              清空
            </Checkbox>
          </div>
          {notNumber && (
            <span className="field-err" role="alert">
              「{chosen.label}」这一列都是数字，请填数字或清空
            </span>
          )}
        </div>
        <p className="sm tnum" role="status">
          {fmt(n)} 篇{!!found?.overwrites && `，其中 ${fmt(found.overwrites)} 篇已有值，会被${clear ? "清空" : "覆盖"}`}
        </p>
        <ErrorAlert error={apply.error ?? count.error} />
      </div>
    </Modal>
  );
}
