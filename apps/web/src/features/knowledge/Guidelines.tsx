import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Input, Modal, Popconfirm, Select } from "antd";
import { useRef, useState } from "react";
import { api, errorCode, errorText, type KbDocument } from "../../api";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { Markdown, withoutTitleHeading } from "../../components/common/Markdown";
import { Icon } from "../../components/Icon";
import { fmtShortTime } from "../../lib/format";
import { useLabelSets } from "../annotate/data";
import { labelSetName } from "../annotate/model";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { useKbDocument } from "./data";

/** What the editor holds: title, body and linked label set. */
type GuideDraft = { title: string; body: string; labelSet: string | undefined };

function GuideEditor({ doc, editable }: { doc: KbDocument; editable: boolean }) {
  const isDemo = useIsDemo();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const labelSets = useLabelSets(doc.project_id);
  const [title, setTitle] = useState(doc.title);
  const [body, setBody] = useState(doc.body ?? "");
  const [labelSet, setLabelSet] = useState<string | undefined>(doc.meta?.label_set_id || undefined);
  const [editing, setEditing] = useState(false);
  // the updated_at the editor's content is based on (409 GUIDELINE_CONFLICT when someone saved since)
  const version = useRef(doc.updated_at);
  // the editor's own draft once a save met a newer version; kept to merge from after loading the latest
  const [conflict, setConflict] = useState<(GuideDraft & { loaded: boolean }) | null>(null);
  // editing is locked while the latest version loads; the draft is read when it arrives
  const [loadingLatest, setLoadingLatest] = useState(false);
  const draft = useRef<GuideDraft>({ title, body, labelSet });
  draft.current = { title, body, labelSet };
  const dirty = title !== doc.title || body !== (doc.body ?? "") || (labelSet ?? "") !== (doc.meta?.label_set_id ?? "");
  function startEdit() {
    version.current = doc.updated_at;
    setTitle(doc.title);
    setBody(doc.body ?? "");
    setLabelSet(doc.meta?.label_set_id || undefined);
    setConflict(null);
    setEditing(true);
  }
  const save = useMutation({
    mutationFn: () =>
      api.patch<KbDocument>(`/kb/documents/${doc.id}`, {
        title: title.trim() || "未命名规范",
        body,
        meta: { ...doc.meta, label_set_id: labelSet ?? null },
        base_updated_at: version.current,
      }),
    onSuccess: (d) => {
      version.current = d.updated_at;
      // what the server stored (the editor is locked while the request runs)
      qc.setQueryData<KbDocument>(["kb-doc", doc.id], (old) => ({ ...(old ?? doc), ...d }));
      void qc.invalidateQueries({ queryKey: ["kb-docs", doc.project_id] });
      message.success("已保存");
      setConflict(null);
      setEditing(false);
    },
    onError: (e) => {
      if (errorCode(e) === "GUIDELINE_CONFLICT") setConflict({ ...draft.current, loaded: false });
      else message.error(errorText(e));
    },
  });
  /** The latest version replaces the editor's content; the user's draft (title, body, label set) stays in the conflict box. */
  async function loadLatest() {
    setLoadingLatest(true);
    try {
      const latest = await api.get<KbDocument>(`/kb/documents/${doc.id}`);
      const mine = draft.current;
      version.current = latest.updated_at;
      setTitle(latest.title);
      setBody(latest.body ?? "");
      setLabelSet(latest.meta?.label_set_id || undefined);
      qc.setQueryData<KbDocument>(["kb-doc", doc.id], latest);
      setConflict({ ...mine, loaded: true });
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setLoadingLatest(false);
    }
  }
  // nothing typed while the latest version loads or a save runs is lost or reported saved without being sent
  const locked = loadingLatest || save.isPending;
  async function copyLocal() {
    if (!conflict) return;
    try {
      await navigator.clipboard.writeText(conflict.loaded ? conflict.body : body);
      message.success("已复制本地内容");
    } catch (e) {
      message.error(errorText(e));
    }
  }
  const del = useMutation({
    mutationFn: () => api.del(`/kb/documents/${doc.id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["kb-docs", doc.project_id] }),
    onError: (e) => void message.error(errorText(e)),
  });
  const ls = (labelSets.data ?? []).find((l) => l.id === (editing ? labelSet : doc.meta?.label_set_id));
  const setName = (id: string | undefined) => {
    const l = (labelSets.data ?? []).find((x) => x.id === id);
    return l ? `「${labelSetName(l)}」` : "未关联";
  };

  return (
    <article className="card">
      <div className="card-head">
        {editing ? (
          <input className="note-title" value={title} aria-label="规范标题" readOnly={locked} onChange={(e) => setTitle(e.target.value)} />
        ) : (
          <h2 className="grow" style={{ textTransform: "none", letterSpacing: 0, fontSize: 14, color: "var(--text)" }}>
            {doc.title}
          </h2>
        )}
        {(editable || isDemo) && !editing && (
          <DemoGuard action="knowledge">
            <button className="btn xs" type="button" onClick={startEdit}>
              <Icon name="edit" size={14} />
              编辑
            </button>
          </DemoGuard>
        )}
        {editable && (
          <Popconfirm title="删除这份规范？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={() => del.mutate()}>
            <button className="btn xs ghost danger" type="button" aria-label="删除规范">
              <Icon name="trash" size={14} />
            </button>
          </Popconfirm>
        )}
      </div>
      {editing && conflict && (
        <div className="card-pad col" style={{ gap: 8, paddingBottom: 0 }}>
          <div className="alert err" role="alert">
            <span className="grow">{conflict.loaded ? "已载入最新版本，你的内容在下方，合并后再保存" : "规范已被他人更新，请载入最新版本后合并"}</span>
            <button className="btn xs" type="button" onClick={() => void copyLocal()}>
              <Icon name="copy" size={14} />
              复制本地内容
            </button>
            {conflict.loaded ? (
              <button className="btn xs" type="button" onClick={() => setConflict(null)}>
                关闭
              </button>
            ) : (
              <button className="btn xs" type="button" disabled={loadingLatest} onClick={() => void loadLatest()}>
                {loadingLatest && <span className="spin" />}
                载入最新版本
              </button>
            )}
          </div>
          {conflict.loaded && (
            <>
              <div className="row" style={{ gap: 8 }}>
                <span className="label">你的标题</span>
                <span className="grow sm">{conflict.title.trim() || "未命名规范"}</span>
                <button className="btn xs" type="button" aria-label="使用你的标题" disabled={locked || conflict.title === title} onClick={() => setTitle(conflict.title)}>
                  使用
                </button>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="label">你的标签集</span>
                <span className="grow sm">{setName(conflict.labelSet)}</span>
                <button
                  className="btn xs"
                  type="button"
                  aria-label="使用你的标签集"
                  disabled={locked || (conflict.labelSet ?? "") === (labelSet ?? "")}
                  onClick={() => setLabelSet(conflict.labelSet)}
                >
                  使用
                </button>
              </div>
              <textarea className="md-input" aria-label="你的正文" readOnly rows={8} value={conflict.body} />
            </>
          )}
        </div>
      )}
      <div className="card-pad col gap-12">
        <div className="row">
          <span className="label">标签集</span>
          {editing ? (
            <Select
              size="small"
              allowClear
              style={{ width: 240 }}
              placeholder="不关联"
              value={labelSet}
              onChange={setLabelSet}
              disabled={locked}
              loading={labelSets.isPending}
              options={(labelSets.data ?? []).map((l) => ({ value: l.id, label: `${labelSetName(l)}（${l.labels.length} 个标签）` }))}
              aria-label="关联标签集"
            />
          ) : (
            <span className="sm">{ls ? `「${labelSetName(ls)}」· ${ls.labels.length} 个标签` : <span className="muted">未关联</span>}</span>
          )}
        </div>
        {editing ? (
          <div className="md-split">
            <textarea className="md-input" aria-label="规范正文" value={body} placeholder="Markdown" readOnly={locked} onChange={(e) => setBody(e.target.value)} />
            <div className="md-preview">{body.trim() ? <Markdown text={body} /> : <span className="muted sm">预览</span>}</div>
          </div>
        ) : doc.body?.trim() ? (
          <Markdown text={withoutTitleHeading(doc.body, doc.title)} />
        ) : (
          <span className="muted sm">空规范</span>
        )}
      </div>
      {editing && (
        <div className="card-foot">
          <span className="small muted">更新于 {fmtShortTime(doc.updated_at)}</span>
          <div className="grow" />
          <button
            className="btn s"
            type="button"
            onClick={() => {
              setConflict(null);
              setEditing(false);
            }}
          >
            取消
          </button>
          <button className="btn s p" type="button" disabled={!dirty || save.isPending || (!!conflict && !conflict.loaded)} onClick={() => save.mutate()}>
            保存
          </button>
        </div>
      )}
    </article>
  );
}

function GuidePane({ id, editable }: { id: string; editable: boolean }) {
  const doc = useKbDocument(id);
  // read again in vain, the text stays, and what is being written in it
  return (
    <div className="col" style={{ gap: 12 }}>
      <ErrorAlert error={doc.error} />
      {doc.data ? <GuideEditor key={doc.data.id} doc={doc.data} editable={editable} /> : !doc.error && <div className="card"><Skeleton rows={6} /></div>}
    </div>
  );
}

export default function GuidelinesTab({
  projectId,
  docs,
  editable,
  selected,
  onSelect,
}: {
  projectId: string;
  docs: KbDocument[];
  editable: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const isDemo = useIsDemo();
  const labelSets = useLabelSets(projectId);
  const guides = docs.filter((d) => d.kind === "guideline");
  const current = selected && guides.some((g) => g.id === selected) ? selected : (guides[0]?.id ?? null);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSet, setNewSet] = useState<string | undefined>();
  const create = useMutation({
    mutationFn: () =>
      api.post<KbDocument>(`/projects/${projectId}/kb/documents`, {
        kind: "guideline",
        title: newName.trim(),
        body: "",
        meta: newSet ? { label_set_id: newSet } : {},
      }),
    onSuccess: (d) => {
      qc.setQueryData<KbDocument[]>(["kb-docs", projectId], (old) => (old ? [d, ...old] : old));
      void qc.invalidateQueries({ queryKey: ["kb-docs", projectId] });
      onSelect(d.id);
      setNaming(false);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  function openNaming() {
    setNewName("");
    setNewSet(undefined);
    setNaming(true);
  }
  return (
    <section className="kb-split">
      <div className="card" style={{ padding: 10 }}>
        {(editable || isDemo) && (
          <DemoGuard action="knowledge">
            <button className="btn s soft" type="button" style={{ width: "100%", marginBottom: 6 }} onClick={openNaming}>
              <Icon name="plus" size={14} />
              新建规范
            </button>
          </DemoGuard>
        )}
        {guides.length === 0 && <Empty icon="scrolltext" text="暂无规范" />}
        {guides.map((g) => {
          const ls = (labelSets.data ?? []).find((l) => l.id === g.meta?.label_set_id);
          return (
            <button key={g.id} className={`list-item ${g.id === current ? "on" : ""}`} type="button" style={{ width: "100%" }} onClick={() => onSelect(g.id)}>
              <span className="grow" style={{ textAlign: "left" }}>
                <span className="li-title ellipsis" style={{ display: "block" }}>
                  {g.title}
                </span>
                <span className="small muted">{ls ? `标签集「${labelSetName(ls)}」· ${ls.labels.length} 个标签` : "未关联标签集"}</span>
              </span>
            </button>
          );
        })}
      </div>
      {current ? <GuidePane key={current} id={current} editable={editable} /> : (editable || isDemo) && <Empty icon="scrolltext" text="新建一份标注规范，或在文献详情中把导入的 Markdown 设为规范" />}
      <Modal
        title="新建规范"
        open={naming}
        onCancel={() => setNaming(false)}
        okText="创建"
        cancelText="取消"
        onOk={() => create.mutate()}
        okButtonProps={{ disabled: !newName.trim(), loading: create.isPending }}
        destroyOnHidden
        width={440}
      >
        <div className="col" style={{ gap: 12 }}>
          <div className="field">
            <label htmlFor="g-name">名称</label>
            <Input id="g-name" value={newName} maxLength={200} autoFocus onChange={(e) => setNewName(e.target.value)} onPressEnter={() => newName.trim() && create.mutate()} />
          </div>
          <div className="field">
            <label htmlFor="g-set">标签集</label>
            <Select
              id="g-set"
              allowClear
              placeholder="不关联"
              value={newSet}
              onChange={setNewSet}
              loading={labelSets.isPending}
              options={(labelSets.data ?? []).map((l) => ({ value: l.id, label: `${labelSetName(l)}（${l.labels.length} 个标签）` }))}
            />
          </div>
        </div>
      </Modal>
    </section>
  );
}
