import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Form, Input, Modal, Select, Table } from "antd";
import { useState } from "react";
import { api, errorText, type Corpus, type CorpusMeta, type Job } from "../../api";
import { Empty, ErrorAlert, Progress, RelTime, Tip } from "../../components/common";
import { jobKindLabels, progressText } from "../../components/global/TaskTray";
import { Icon } from "../../components/Icon";
import { isActiveJob, useBuiltinJobs, useCorpora } from "../../lib/data";
import { fmt, fmtCount } from "../../lib/format";
import "../corpora/corpora.css";
import CorpusDrawer from "../corpora/CorpusDrawer";
import { corpusProfile, metaEntries, metaFromForm } from "../corpora/CorpusMeta";
import { StatusCell } from "../corpora/StatusCell";
import { languageOptions } from "../corpora/UploadDialog";

type BuiltinForm = { name: string; language: string; description?: string } & Partial<Record<keyof CorpusMeta, string>>;

function NewBuiltin({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Corpus) => void }) {
  const [form] = Form.useForm<BuiltinForm>();
  const create = useMutation({
    mutationFn: ({ name, language, description, ...m }: BuiltinForm) => api.post<Corpus>("/corpora", { name, language, description, meta: metaFromForm(m) }),
    onSuccess: onCreated,
  });
  return (
    <Modal
      title="新建内置语料"
      open
      onCancel={onClose}
      okText="新建"
      cancelText="取消"
      okButtonProps={{ loading: create.isPending }}
      onOk={() => form.submit()}
      centered
      rootClassName="modal-scroll"
    >
      <Form form={form} layout="vertical" onFinish={(v) => create.mutate(v)} initialValues={{ language: "zh" }} requiredMark={false}>
        <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, message: "请输入名称" }]}>
          <Input maxLength={100} />
        </Form.Item>
        <Form.Item name="language" label="语言">
          <Select options={languageOptions} />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea rows={2} />
        </Form.Item>
        <Form.Item name="license" label="许可">
          <Input maxLength={200} placeholder="CC BY 2.0 FR" />
        </Form.Item>
        <Form.Item name="attribution" label="署名">
          <Input.TextArea rows={2} maxLength={2000} />
        </Form.Item>
        <Form.Item name="source_url" label="来源链接">
          <Input maxLength={1000} placeholder="https://" />
        </Form.Item>
        <Form.Item name="version" label="版本">
          <Input maxLength={200} />
        </Form.Item>
        <ErrorAlert error={create.error} />
      </Form>
    </Modal>
  );
}

/** What runs on a corpus and how far it is; a queued job's place is under the corpus's state. */
function JobProgress({ job }: { job: Job }) {
  const { done, total } = job.progress;
  return (
    <div className="col" style={{ gap: 5 }}>
      <span className="small tnum">
        {jobKindLabels[job.kind]} {progressText(job)}
      </span>
      {job.state === "running" && <Progress done={done} total={total} state={job.state} thin />}
    </div>
  );
}

/** 内置语料: the corpora every project can use, with their imports and indexes; a row opens the corpus drawer. */
export default function AdminCorpora() {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const corpora = useCorpora(undefined, true);
  const jobs = useBuiltinJobs(true);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["corpora", undefined] });
    void qc.invalidateQueries({ queryKey: ["jobs", "builtin"] });
  };
  const act = useMutation({
    mutationFn: (path: string) => api.post<Job>(path),
    onSuccess: refresh,
    onError: (e) => message.error(errorText(e)),
  });
  const active = (c: Corpus) => (jobs.data?.items ?? []).filter((j) => j.corpus_id === c.id && isActiveJob(j)).sort((a, b) => Number(b.state === "running") - Number(a.state === "running"))[0];
  const button = (label: string, path: string) => (
    <button className="btn xs" type="button" disabled={act.isPending} onClick={() => act.mutate(path)}>
      {label}
    </button>
  );
  return (
    <section className="card" aria-label="内置语料">
      <div className="card-head">
        <h2>内置语料</h2>
        <span className="small muted num">
          {fmt(corpora.data?.total ?? 0)} <span className="unit">个</span>
        </span>
        <div className="grow" />
        <button className="btn s p" type="button" onClick={() => setCreating(true)}>
          <Icon name="plus" size={14} />
          新建内置语料
        </button>
      </div>
      <ErrorAlert error={corpora.error} style={{ margin: 16 }}>
        <button className="btn xs" type="button" disabled={corpora.isFetching} onClick={() => void corpora.refetch()}>
          重试
        </button>
      </ErrorAlert>
      <Table<Corpus>
        className="corp"
        scroll={{ x: 960 }}
        rowKey="id"
        loading={corpora.isPending}
        dataSource={corpora.data?.items}
        pagination={false}
        locale={{ emptyText: <Empty icon="db" text="还没有内置语料" /> }}
        onRow={(c) => ({ onClick: () => setOpen(c.id), style: { cursor: "pointer" } })}
        columns={[
          {
            title: "名称",
            render: (_, c) => (
              <div className="cname">
                <span>{c.name}</span>
                {c.parallel && <span className="tag t-info">平行</span>}
              </div>
            ),
          },
          {
            title: "许可",
            width: 120,
            ellipsis: true,
            render: (_, c) => {
              const rows = metaEntries(c.meta);
              if (!rows.length) return <span className="muted">—</span>;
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
          { title: "语言 · 词性", width: 140, render: (_, c) => <span className="small">{corpusProfile(c).join(" · ")}</span> },
          { title: "文档", width: 84, align: "right", className: "num-col", render: (_, c) => fmt(c.stats.documents) },
          { title: "词", width: 104, align: "right", className: "num-col", render: (_, c) => fmtCount(c.stats.tokens) },
          { title: "状态", width: 132, render: (_, c) => <StatusCell c={c} /> },
          {
            title: "进度",
            width: 150,
            render: (_, c) => {
              const job = active(c);
              return job ? <JobProgress job={job} /> : null;
            },
          },
          { title: "索引更新", width: 92, render: (_, c) => (c.meta?.indexed_at ? <RelTime at={c.meta.indexed_at} /> : <span className="muted">—</span>) },
          {
            title: "",
            width: 72,
            align: "right",
            render: (_, c) => {
              const job = active(c);
              return (
                <span onClick={(e) => e.stopPropagation()}>
                  {job
                    ? button("取消", `/jobs/${job.id}/cancel`)
                    : c.status === "stale"
                      ? button("重建", `/corpora/${c.id}/reindex`)
                      : (c.status === "failed" || (!c.updating && !!c.error)) && button("重试", `/corpora/${c.id}/retry`)}
                </span>
              );
            },
          },
        ]}
      />
      {creating && (
        <NewBuiltin
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            refresh();
            // its files are uploaded in the drawer
            setOpen(c.id);
          }}
        />
      )}
      <CorpusDrawer corpusId={open} onClose={() => setOpen(null)} />
    </section>
  );
}
