import { App, Checkbox, Form, Modal, Segmented } from "antd";
import { useEffect, useRef, useState } from "react";
import type { Scope, TidyExportRequest } from "../../api";
import { IndexNotice } from "../../components/common/IndexNotice";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { corpusBlock } from "../../lib/corpusReady";
import { describeScope, useCorpora, useProject, useSubcorpora } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { useLayers } from "../annotate/data";
import { queryExample } from "../search/examples";
import { type QueryError, queryErrorOf, queryHelp, scopeRule } from "./formParts";
import { requestSearch, type SearchDraft, SearchInput, SearchTags, useRanges } from "./SearchField";

const MAX_QUERIES = 10;

/** The queries of a pasted text, one a line. */
export function queryLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * 导出整洁数据 (contracts/p10.md §三): one row per document, metadata as columns, q{n}_hits / q{n}_pm per query,
 * optional text metrics. Runs as an export job and downloads through the shared download (lib/download).
 */
export function TidyExportDialog({
  open,
  onClose,
  projectId,
  scope,
  current,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  scope: Scope | null;
  /** The queries on the parameter card: the dialog opens with them, unless others were entered. */
  current: SearchDraft[];
}) {
  const [form] = Form.useForm();
  const { message } = App.useApp();
  const exporter = useExportJob(projectId);
  const project = useProject();
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subs = useSubcorpora(projectId).data?.items ?? [];
  const ranges = useRanges(projectId);
  const layers = useLayers(projectId);
  const chosen = Form.useWatch("scope", form) as Scope | undefined;
  const searches = (Form.useWatch("searches", form) as SearchDraft[] | undefined) ?? [];
  const corpus = describeScope(chosen ?? null, corpora, subs).corpus;
  const block = corpusBlock(corpus)?.text;
  // the row the server refused
  const [refused, setRefused] = useState<(QueryError & { row: number }) | null>(null);
  useEffect(() => {
    if (open && scope && !form.getFieldValue("scope")) form.setFieldValue("scope", scope);
  }, [open, scope, form]);
  const taken = useRef(JSON.stringify([{ query: "" }]));
  useEffect(() => {
    if (!open || !current.length || JSON.stringify(form.getFieldValue("searches")) !== taken.current) return;
    form.setFieldValue("searches", current);
    taken.current = JSON.stringify(current);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const setRows = (rows: SearchDraft[]) => {
    form.setFieldValue("searches", rows);
    setRefused(null);
  };
  // written by itself: a new range changes several rows at once
  const setRow = (i: number, v: SearchDraft) => {
    form.setFieldValue(["searches", i], v);
    setRefused(null);
  };
  /** Several lines pasted are a row each, from the row they are pasted into. */
  const paste = (i: number, text: string) => {
    const lines = queryLines(text);
    const at = searches[i]?.query.trim() ? i + 1 : i;
    const rows = [...searches.slice(0, at), ...lines.map((query) => ({ query })), ...searches.slice(i + 1)];
    setRows(rows.slice(0, MAX_QUERIES));
    if (rows.length > MAX_QUERIES) message.warning(`最多 ${MAX_QUERIES} 个查询式，多出的 ${rows.length - MAX_QUERIES} 个没有填入`);
  };

  const submit = (v: { scope: Scope; searches: SearchDraft[]; metrics?: boolean; format: "csv" | "xlsx" }) => {
    // a row left empty is not sent
    const filled = v.searches.map((x, row) => ({ x, row })).filter(({ x }) => x?.query.trim());
    const body: TidyExportRequest = {
      project_id: projectId,
      scope: v.scope,
      format: v.format,
      metrics: !!v.metrics,
      ...(filled.length ? { searches: filled.map(({ x }) => requestSearch(x, v.scope, ranges, layers.data ?? [])) } : {}),
    };
    exporter.start({
      url: "/stats/tidy_export",
      body,
      label: `整洁数据 ${v.format.toUpperCase()}`,
      onStarted: onClose,
      onRefused: (e) => {
        const err = queryErrorOf(e);
        const row = filled[Number(/^searches\.(\d+)$/.exec(err?.field ?? "")?.[1])]?.row;
        if (!err || row == null) return false;
        setRefused({ ...err, row });
        return true;
      },
    });
  };

  return (
    <Modal title="导出整洁数据" open={open} onCancel={onClose} okText="导出" cancelText="取消" onOk={() => form.submit()} okButtonProps={{ disabled: exporter.busy || !!block, title: block }} width={560} centered rootClassName="modal-scroll" forceRender>
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={submit}
        onValuesChange={(changed) => "searches" in changed && setRefused(null)}
        initialValues={{ metrics: false, format: "csv", searches: [{ query: "" }] }}
      >
        <Form.Item name="scope" label="范围" rules={scopeRule()} className="tidy-scope">
          <ScopeSelect projectId={projectId} value={form.getFieldValue("scope")} onChange={() => {}} />
        </Form.Item>
        <IndexNotice corpora={[corpus]} projectId={projectId} project={project.data} />
        <Form.Item label="查询式">
          <div className="tidy-queries">
            <Form.List name="searches">
              {(rows) =>
                rows.map((row, i) => (
                  <div className="tidy-query" key={row.key}>
                    <Form.Item name={row.name} noStyle={refused?.row !== i} {...queryHelp(refused?.row === i ? refused : null, (query) => setRow(i, { ...searches[i], query }))}>
                      <SearchInput
                        projectId={projectId}
                        range={chosen}
                        placeholder={queryExample(corpus)}
                        aria-label={`第 ${i + 1} 个查询式`}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData("text");
                          if (queryLines(text).length < 2) return;
                          e.preventDefault();
                          paste(i, text);
                        }}
                      />
                    </Form.Item>
                    {i > 0 && (
                      <button className="btn ghost icon" type="button" aria-label={`删除第 ${i + 1} 个查询式`} onClick={() => setRows(searches.filter((_, k) => k !== i))}>
                        <Icon name="x" size={14} />
                      </button>
                    )}
                    <SearchTags projectId={projectId} value={searches[i]} onChange={(v) => setRow(i, v)} range={chosen} caseTag />
                  </div>
                ))
              }
            </Form.List>
            <button
              className="btn s"
              type="button"
              disabled={searches.length >= MAX_QUERIES}
              onClick={(e) => {
                const button = e.currentTarget;
                setRows([...searches, { query: "" }]);
                // the list grows past the dialog: the button stays under the pointer's reach
                requestAnimationFrame(() => button.scrollIntoView?.({ block: "nearest" }));
              }}
            >
              <Icon name="plus" size={14} />
              添加查询
            </button>
          </div>
        </Form.Item>
        <Form.Item name="metrics" valuePropName="checked">
          <Checkbox>附文本指标</Checkbox>
        </Form.Item>
        <Form.Item name="format" label="格式">
          <Segmented
            options={[
              { value: "csv", label: "CSV" },
              { value: "xlsx", label: "XLSX" },
            ]}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
