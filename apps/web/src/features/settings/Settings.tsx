import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Input, Modal, Spin } from "antd";
import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { api, errorText, type AuditEntry, type Page, type Project } from "../../api";
import { Empty, ErrorAlert, RelTime, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { adminSection, routes, type SettingsTab } from "../../components/shell/routes";
import { canEdit, useProject, useProjectId } from "../../lib/data";
import { fmt } from "../../lib/format";
import { useDemoInfo, useIsDemo } from "../demo/demo";
import "../stats/stats.css";
import { StoplistEditDialog, StoplistManageDialog, useStoplists } from "../stats/stoplists";
import { VocabListsPanel } from "../stats/VocabLists";
import { demoStateReady, useFreshOnOpen } from "./AdminDemo";
import { AuditTable } from "./audit";
import { Members } from "./Members";
import { MAX_PROJECT_NAME } from "./project";
import "./settings.css";

/** 账号, 数据与隐私 and 管理 were tabs here: where their addresses are now, null for a tab that stayed. */
function movedTo(params: URLSearchParams): string | null {
  const tab = params.get("tab");
  if (tab === "account") return routes.account;
  if (tab === "privacy") return routes.privacy;
  if (tab === "users") return routes.admin();
  if (tab === "admin") return routes.admin(adminSection(params.get("admin")));
  return null;
}

/** GET /projects/{id}/usage: what deleting the project removes. */
interface ProjectUsage {
  corpora: number;
  layers: number;
  notes: number;
  kb_documents: number;
  terms: number;
  excerpts?: number;
  members: number;
}

const USAGE_LABELS: [keyof ProjectUsage, string, string][] = [
  ["corpora", "语料库", "个"],
  ["layers", "标注层", "个"],
  ["notes", "笔记", "篇"],
  ["kb_documents", "文献与规范", "篇"],
  ["terms", "术语", "条"],
  ["excerpts", "摘录", "条"],
  ["members", "成员", "人"],
];

/** Name (owner renames) and delete with the counts of what goes with the project. */
function ProjectCard({ project, isOwner }: { project: Project; isOwner: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [name, setName] = useState(project.name);
  const [deleting, setDeleting] = useState(false);
  // deleting the demo project stops the demo: the sentence needs the demo state as of now (contracts/p12.md §7.2)
  const demo = useDemoInfo(false);
  useFreshOnOpen(demo, deleting);
  const isDemoProject = demo.data?.open === true && demo.data.project_id === project.id;
  const usage = useQuery({
    queryKey: ["project-usage", project.id],
    queryFn: () => api.get<ProjectUsage>(`/projects/${project.id}/usage`),
    enabled: deleting,
  });
  const rename = useMutation({
    mutationFn: () => api.patch<Project>(`/projects/${project.id}`, { name: name.trim() }),
    onSuccess: (p) => {
      qc.setQueryData(["project", project.id], p);
      void qc.invalidateQueries({ queryKey: ["projects"] });
      message.success("已改名");
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/projects/${project.id}`),
    onSuccess: () => {
      try {
        localStorage.removeItem("last-project");
      } catch {
        /* storage unavailable */
      }
      qc.clear();
      message.success(`已删除课题「${project.name}」`);
      navigate("/", { replace: true });
    },
  });
  const changed = name.trim() !== project.name && name.trim().length > 0;
  return (
    <section className="card" aria-label="课题">
      <div className="card-head">
        <h2>课题</h2>
      </div>
      <form
        className="proj-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed) rename.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="proj-name" className="row between">
            课题名称
            {isOwner && (
              <span className="small muted num">
                {Array.from(name).length} / {MAX_PROJECT_NAME}
              </span>
            )}
          </label>
          <div className="row">
            <Input id="proj-name" value={name} maxLength={MAX_PROJECT_NAME} disabled={!isOwner} onChange={(e) => setName(e.target.value)} />
            {isOwner && (
              <button className="btn p" type="submit" disabled={!changed || rename.isPending}>
                保存
              </button>
            )}
          </div>
        </div>
      </form>
      {isOwner && (
        <div className="danger-zone">
          <div className="grow" />
          <button className="btn s danger quiet" type="button" onClick={() => setDeleting(true)}>
            <Icon name="trash" size={14} />
            删除课题
          </button>
        </div>
      )}
      <Modal
        title={`删除课题「${project.name}」？`}
        open={deleting}
        onCancel={() => setDeleting(false)}
        okText="删除"
        cancelText="取消"
        // the demo sentence must be known before deleting (contracts/p12.md §7.1)
        okButtonProps={{ danger: true, loading: remove.isPending || demo.isFetching, disabled: !usage.data || !demoStateReady(demo) }}
        onOk={() => remove.mutate()}
        destroyOnHidden
        width={440}
      >
        <div className="col" style={{ gap: 12 }}>
          <span className="sm">以下内容会一并删除，7 天内可由负责人或管理员恢复：</span>
          {usage.isPending ? (
            <Spin />
          ) : (
            usage.data && (
              <table className="tbl mid">
                <tbody>
                  {USAGE_LABELS.filter(([k]) => usage.data[k] != null).map(([k, label, unit]) => (
                    <tr key={k}>
                      <td className="sm">{label}</td>
                      <td className="r num">
                        {fmt(usage.data[k])} {unit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}
          {isDemoProject && <span className="sm">该课题是示例课题，操作后将不再公开。</span>}
          <ErrorAlert error={demo.error}>
            <button className="btn xs" type="button" disabled={demo.isFetching} onClick={() => void demo.refetch()}>
              重试
            </button>
          </ErrorAlert>
          <ErrorAlert error={usage.error ?? remove.error} />
        </div>
      </Modal>
    </section>
  );
}

/** 停用词表卡（frontend-design.md 4.16.4），打开统计页的同一个管理对话框。 */
function StoplistCard({ projectId, editable }: { projectId: string; editable: boolean }) {
  const list = useStoplists(projectId);
  const [managing, setManaging] = useState(false);
  const [creating, setCreating] = useState(false);
  const items = list.data ?? [];

  return (
    <section className="card" aria-label="停用词表">
      <div className="card-head">
        <h2>停用词表</h2>
        {list.data && (
          <span className="small muted num">
            {fmt(items.length)} <span className="unit">份</span>
          </span>
        )}
        <div className="grow" />
        <button className="btn s" type="button" onClick={() => setManaging(true)}>
          管理
        </button>
      </div>
      <ErrorAlert error={list.error} style={{ margin: 16 }}>
        <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {list.isPending && !list.error && <Skeleton rows={2} />}
      {list.data && items.length === 0 && (
        <Empty icon="filter" text="暂无停用词表">
          {editable && (
            <button className="btn s" type="button" onClick={() => setCreating(true)}>
              <Icon name="plus" size={14} />
              新建停用词表
            </button>
          )}
        </Empty>
      )}
      {items.length > 0 && (
        <table className="tbl mid">
          <thead>
            <tr>
              <th>名称</th>
              <th className="r">词数</th>
              <th className="r">更新时间</th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id}>
                <td className="ellipsis" style={{ maxWidth: 160 }} title={s.name}>
                  {s.name}
                </td>
                <td className="r num">{fmt(s.count)}</td>
                <td className="r">
                  <RelTime at={s.updated_at} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <StoplistManageDialog open={managing} onClose={() => setManaging(false)} projectId={projectId} editable={editable} />
      <StoplistEditDialog open={creating} target="new" projectId={projectId} onClose={() => setCreating(false)} />
    </section>
  );
}

const AUDIT_PAGE = 20;

/** GET /projects/{id}/audit: the project's own entries, for its owners. */
function ProjectAudit({ projectId }: { projectId: string }) {
  const [page, setPage] = useState(1);
  const audit = useQuery({
    queryKey: ["project-audit", projectId, page],
    queryFn: () => api.get<Page<AuditEntry>>(`/projects/${projectId}/audit`, { page, page_size: AUDIT_PAGE }),
  });
  return (
    <section className="card" aria-label="审计">
      <div className="card-head">
        <h2>审计</h2>
        <span className="small muted num">{fmt(audit.data?.total ?? 0)} <span className="unit">条</span></span>
        <div className="grow" />
      </div>
      <ErrorAlert error={audit.error} style={{ margin: 16 }} />
      <AuditTable items={audit.data?.items} total={audit.data?.total ?? 0} page={page} pageSize={AUDIT_PAGE} loading={audit.isPending} onPage={setPage} />
    </section>
  );
}

const TABS: [SettingsTab, string][] = [
  ["project", "课题"],
  ["members", "成员"],
  ["stoplists", "停用词表"],
  ["wordlists", "词表"],
  ["audit", "审计"],
];

/** 课题设置 (contracts/p16.md 4.8): every member opens it; what each may change is up to the role. 审计 is the owners'. */
export default function Settings() {
  const projectId = useProjectId();
  const project = useProject();
  const isDemo = useIsDemo();
  const [params, setParams] = useSearchParams();
  const isOwner = project.data?.role === "owner";
  const editable = canEdit(project.data) && !isDemo;
  const moved = movedTo(params);
  if (moved) return <Navigate to={moved} replace />;
  const tabs = TABS.filter(([k]) => k !== "audit" || isOwner);
  const tab = tabs.find(([k]) => k === params.get("tab"))?.[0] ?? "project";
  return (
    <>
      <PageHeader title="课题设置" />
      <div className="content">
        <div className="set-tabs" role="tablist" aria-label="课题设置">
          {tabs.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })}>
              {label}
            </button>
          ))}
        </div>
        <div className="set-panel" role="tabpanel">
          {tab === "project" && project.data && <ProjectCard key={project.data.id} project={project.data} isOwner={isOwner} />}
          {tab === "members" && <Members projectId={projectId} isOwner={isOwner} />}
          {tab === "stoplists" && <StoplistCard projectId={projectId} editable={editable} />}
          {tab === "wordlists" && (
            <section className="card" aria-label="词表">
              <div className="card-head">
                <h2>词汇等级词表</h2>
              </div>
              <div className="set-body">
                <VocabListsPanel projectId={projectId} editable={editable} />
              </div>
            </section>
          )}
          {tab === "audit" && <ProjectAudit projectId={projectId} />}
        </div>
      </div>
    </>
  );
}
