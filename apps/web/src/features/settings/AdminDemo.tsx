import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Checkbox, Input, Modal } from "antd";
import { useEffect, useState } from "react";
import { api, type AdminDemo, type AdminProject } from "../../api";
import { Empty, ErrorAlert, Monogram, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { fmt, fmtRelative, personName } from "../../lib/format";
import { useSessions } from "../assistant/useAgentChat";
import { DEFAULT_SIGNUP_HINT } from "../demo/demo";

const MAX_CONVERSATIONS = 3;
const HINT_MAX = 500;

/** GET /admin/demo: the demo project (null when off), its chosen conversations and the saved 获取账号 text. */
export function useAdminDemo() {
  return useQuery({ queryKey: ["admin-demo"], queryFn: () => api.get<AdminDemo>("/admin/demo") });
}

/** After any change: the card, the project table (tag, counts) and the public entry (login page, /demo). */
function useDemoRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["admin-demo"] });
    void qc.invalidateQueries({ queryKey: ["admin-projects"] });
    void qc.invalidateQueries({ queryKey: ["demo-info"] });
  };
}

/**
 * The three confirm dialogs (删除课题, 改派负责人, 设为 / 更换示例) read the demo state again each time they open and
 * confirm only on that read (contracts/p12.md §7.2).
 */
export function useFreshOnOpen(query: { refetch: () => unknown }, open: boolean) {
  useEffect(() => {
    if (open) void query.refetch();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}
export const demoStateReady = (q: { data: unknown; isFetching: boolean; isError: boolean }) => !!q.data && !q.isFetching && !q.isError;

/** The demo state did not load: confirm buttons wait for it, this offers 重试. */
export function DemoStateError({ demo }: { demo: ReturnType<typeof useAdminDemo> }) {
  return (
    <ErrorAlert error={demo.error}>
      <button className="btn xs" type="button" disabled={demo.isFetching} onClick={() => void demo.refetch()}>
        重试
      </button>
    </ErrorAlert>
  );
}

/** 设为示例 / 更换: PUT /admin/demo; the body says what becomes public, and which project stops being public. */
export function SetDemoDialog({ project, demo, onClose }: { project: AdminProject | null; demo: ReturnType<typeof useAdminDemo>; onClose: () => void }) {
  const current = demo.data?.project?.name ?? null;
  const { message } = App.useApp();
  const refresh = useDemoRefresh();
  useFreshOnOpen(demo, !!project);
  const set = useMutation({
    mutationFn: (p: AdminProject) => api.put<AdminDemo>("/admin/demo", { project_id: p.id }),
    onSuccess: (_, p) => {
      refresh();
      message.success(`已将「${p.name}」设为示例课题`);
      onClose();
    },
  });
  return (
    <Modal
      title={project ? `将「${project.name}」设为示例课题？` : ""}
      open={!!project}
      onCancel={() => {
        set.reset();
        onClose();
      }}
      okText="确认公开"
      cancelText="取消"
      okButtonProps={{ loading: set.isPending || demo.isFetching, disabled: !demoStateReady(demo) }}
      onOk={() => project && set.mutate(project)}
      destroyOnHidden
      width={480}
    >
      <div className="col" style={{ gap: 12 }}>
        <span className="sm">
          公开后，无需登录即可浏览该课题的全部语料、统计结果、标注层、摘录（含备注）、资料中的文献与笔记、选出的助手对话，以及成员的姓名与邮箱。
          {current && `原示例课题「${current}」将不再公开。`}
        </span>
        <DemoStateError demo={demo} />
        <ErrorAlert error={set.error} />
      </div>
    </Modal>
  );
}

function StopDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const refresh = useDemoRefresh();
  const stop = useMutation({
    mutationFn: () => api.del("/admin/demo"),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal
      title="停用示例课题？"
      open={open}
      onCancel={() => {
        stop.reset();
        onClose();
      }}
      okText="停用"
      cancelText="取消"
      okButtonProps={{ danger: true, loading: stop.isPending }}
      onOk={() => stop.mutate()}
      destroyOnHidden
      width={440}
    >
      <div className="col" style={{ gap: 12 }}>
        <span className="sm">停用后访客无法再浏览该课题，登录页不再显示示例入口。</span>
        <ErrorAlert error={stop.error} />
      </div>
    </Modal>
  );
}

/** The 获取账号 text as saved: "" stands for the default. */
const hintValue = (h: string | null) => {
  const t = (h ?? "").trim();
  return t === DEFAULT_SIGNUP_HINT ? "" : t;
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Conversations (the admin's own in the demo project) and the 获取账号 text → PATCH /admin/demo with only the fields
 * that differ from what is loaded (contracts/p12.md §7.2): a box checked and unchecked again is no change, and a field
 * the admin has not edited shows the latest load, so saving one field never writes back another admin's older value.
 */
function DemoConfig({ demo }: { demo: AdminDemo & { project: NonNullable<AdminDemo["project"]> } }) {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const refresh = useDemoRefresh();
  const sessions = useSessions(demo.project.id);
  const mine = [...(sessions.data?.items ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  // the admin's edits; null = as loaded
  const [convEdit, setConvEdit] = useState<string[] | null>(null);
  const [hintEdit, setHintEdit] = useState<string | null>(null);
  const hint = hintEdit ?? demo.signup_hint ?? DEFAULT_SIGNUP_HINT;
  // only the admin's own conversations can be chosen; one deleted since it was chosen no longer counts
  const chosen = (convEdit ?? demo.conversation_ids).filter((id) => !sessions.data || mine.some((s) => s.id === id));
  const convsChanged = convEdit !== null && !sameSet(convEdit, demo.conversation_ids);
  const hintChanged = hintEdit !== null && hintValue(hintEdit) !== hintValue(demo.signup_hint);
  const save = useMutation({
    mutationFn: () =>
      api.patch<AdminDemo>("/admin/demo", {
        ...(convsChanged ? { conversation_ids: chosen } : {}),
        ...(hintChanged ? { signup_hint: hintValue(hint) } : {}),
      }),
    onSuccess: (d) => {
      qc.setQueryData(["admin-demo"], d);
      setConvEdit(null);
      setHintEdit(null);
      refresh();
      message.success("已保存");
    },
  });
  const toggle = (id: string, on: boolean) =>
    setConvEdit((p) => {
      const base = p ?? demo.conversation_ids;
      return on ? [...base.filter((x) => x !== id), id] : base.filter((x) => x !== id);
    });

  return (
    <div className="col" style={{ gap: 12 }}>
    <div className="demo-config">
      <section className="demo-convs" aria-label="演示对话">
        <div className="row between">
          <h3>演示对话</h3>
          <span className="small muted tnum">
            已选 {chosen.length} / {MAX_CONVERSATIONS}
          </span>
        </div>
        <ErrorAlert error={sessions.error} />
        {sessions.isPending ? (
          <Skeleton rows={3} />
        ) : mine.length === 0 ? (
          !sessions.error && <Empty icon="messages" text="暂无助手对话" />
        ) : (
          <div className="demo-conv-list">
            {mine.map((s) => {
              const on = chosen.includes(s.id);
              return (
                <label key={s.id} className="demo-conv">
                  <Checkbox checked={on} disabled={!on && chosen.length >= MAX_CONVERSATIONS} onChange={(e) => toggle(s.id, e.target.checked)} />
                  <span className="grow ellipsis">{s.title || "新对话"}</span>
                  <span className="small muted tnum">
                    {fmt(s.message_count)} 条消息 · {fmtRelative(s.updated_at)}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </section>
      <section className="demo-hint-edit" aria-label="获取账号说明">
        <div className="row between">
          <label htmlFor="demo-hint" className="h3">
            获取账号说明
          </label>
          <button className="btn xs ghost" type="button" onClick={() => setHintEdit(DEFAULT_SIGNUP_HINT)}>
            恢复默认
          </button>
        </div>
        <Input.TextArea id="demo-hint" value={hint} maxLength={HINT_MAX} showCount autoSize={{ minRows: 4, maxRows: 8 }} onChange={(e) => setHintEdit(e.target.value)} />
      </section>
    </div>
    <ErrorAlert error={save.error} />
    {/* one 保存 for both columns */}
    <div className="demo-foot">
      <button className="btn p" type="button" disabled={save.isPending || (!convsChanged && !hintChanged)} onClick={() => save.mutate()}>
        {save.isPending && <span className="spin" />}
        保存
      </button>
    </div>
    </div>
  );
}

/** 管理 · 课题, above the project table (contracts/p12.md §1.3). */
export function DemoCard({ demo, replacing, onReplace }: { demo: ReturnType<typeof useAdminDemo>; replacing: boolean; onReplace: () => void }) {
  const [stopping, setStopping] = useState(false);
  const d = demo.data;
  const p = d?.project ?? null;
  return (
    <section className="card" aria-label="示例课题">
      <div className="card-head">
        <h2>示例课题</h2>
        {d && (p ? <span className="tag t-ok">已公开</span> : <span className="tag t-gray">未设置</span>)}
        <div className="grow" />
        {p && (
          <>
            <a className="btn s ghost" href="/demo" target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={14} />
              打开示例
            </a>
            <button className={`btn s ${replacing ? "on" : ""}`} type="button" aria-pressed={replacing} onClick={onReplace}>
              更换
            </button>
            <button className="btn s danger quiet" type="button" onClick={() => setStopping(true)}>
              停用
            </button>
          </>
        )}
      </div>
      {demo.isPending ? (
        <Skeleton rows={2} />
      ) : demo.error ? (
        <ErrorAlert error={demo.error} style={{ margin: 16 }}>
          <button className="btn xs" type="button" disabled={demo.isFetching} onClick={() => void demo.refetch()}>
            重试
          </button>
        </ErrorAlert>
      ) : !p ? (
        <div className="set-body sm muted">在下方课题表中选择一个由你担任负责人的课题，设为示例。</div>
      ) : (
        <div className="set-body col" style={{ gap: 16 }}>
          <div className="demo-proj">
            <Monogram name={p.name} size="lg" />
            <div className="col" style={{ gap: 2, minWidth: 0 }}>
              <span className="row" style={{ gap: 8, minWidth: 0 }}>
                <b className="ellipsis">{p.name}</b>
                <span className="small muted">{personName(p.owner_name, p.owner_email)}</span>
              </span>
              <span className="small muted tnum">
                {fmt(p.corpora)} 个语料库 · {fmt(p.layers)} 个标注层 · {fmt(p.documents)} 篇文献与笔记 · {fmt(p.members)} 名成员 ·{" "}
                {fmt(p.queries)} 条保存的检索
              </span>
              {p.queries === 0 && <span className="small">还没有保存的检索，访客打开检索时检索框为空</span>}
            </div>
          </div>
          <DemoConfig key={p.id} demo={{ ...d!, project: p }} />
        </div>
      )}
      <StopDialog open={stopping} onClose={() => setStopping(false)} />
    </section>
  );
}
