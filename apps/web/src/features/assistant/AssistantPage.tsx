import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Drawer, Popconfirm } from "antd";
import { useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { agentApi, errorText, type AgentSession, type AgentSessionDetail, type Scope, type ToolCall } from "../../api";
import { Empty, ErrorAlert } from "../../components/common";
import { TOOL_VIEW } from "../../components/global/tools";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { routes } from "../../components/shell/routes";
import { useShell, useViewportWidth } from "../../components/shell/shell";
import { describeScope, useCorpora, useProjectId, useSubcorpora } from "../../lib/data";
import { dayGroup, fmt, fmtCount, fmtRelative, fmtShortTime } from "../../lib/format";
import { useDemoInfo, useIsDemo } from "../demo/demo";
import { knowledgeHref } from "../knowledge/data";
import { searchTo, type SearchLink, type SearchOrder } from "../search/links";
import "./assistant.css";
import AssistantPanel, { HealthNotice, useRangeText } from "./AssistantPanel";
import { resultText } from "./chain";
import { detailKey, useSessions, type AgentPageContext, type ChatItem } from "./useAgentChat";

/** The search of a corpus.search call, on the range of its turn where it names none, with the rows it drew. */
function citedSearch(projectId: string, { args, result_ref }: ToolCall, turn: Scope | null | undefined) {
  const { sort, sort_mode, seed, sample, context: _, ...asked } = args as SearchLink & SearchOrder & { context?: unknown };
  const scope = asked.scope ?? turn;
  return searchTo(projectId, { ...asked, ...(scope ? { scope } : {}) }, result_ref?.order ?? { sort, sort_mode, seed, sample });
}

function refLink(projectId: string, ref: ToolCall["result_ref"]): string | null {
  if (!ref) return null;
  switch (ref.kind) {
    case "stat":
      return routes.stat(projectId, ref.id);
    case "job":
      return routes.jobs(projectId, ref.id);
    case "layer":
      return routes.layer(projectId, ref.id);
    case "corpus":
      return routes.corpus(projectId, ref.id);
    case "subcorpus":
      return routes.corpora(projectId);
    case "excerpt":
    case "evidence":
      return routes.excerpts(projectId);
    case "query":
      return routes.savedQuery(projectId, ref.id);
    case "note":
    case "kb_document":
    case "document":
      return knowledgeHref(projectId, { doc: ref.id });
    case "term":
      return knowledgeHref(projectId, { tab: "terms", term: ref.id });
    default:
      return null;
  }
}

function SessionList({ projectId, current }: { projectId: string; current: string | null }) {
  const sessions = useSessions(projectId);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const del = useMutation({
    mutationFn: (id: string) => agentApi.del(`/sessions/${id}`),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ["agent-sessions", projectId] });
      if (id === current) navigate(`/p/${projectId}/assistant`);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const items = [...(sessions.data?.items ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  let group = "";
  return (
    <nav className="convs" aria-label="对话列表">
      <button className="btn p" type="button" style={{ margin: "0 2px 8px" }} onClick={() => navigate(`/p/${projectId}/assistant`)}>
        <Icon name="plus" size={14} />
        新对话
      </button>
      <ErrorAlert error={sessions.error} />
      {sessions.isSuccess && items.length === 0 && <Empty icon="messages" text="暂无对话" />}
      {items.map((s) => {
        const g = dayGroup(s.updated_at);
        const head = g !== group ? <div className="conv-group">{(group = g)}</div> : null;
        return (
          <div key={s.id}>
            {head}
            <div className={`list-item conv ${s.id === current ? "on" : ""}`} role="button" tabIndex={0} onClick={() => navigate(`/p/${projectId}/assistant/${s.id}`)} onKeyDown={(e) => e.key === "Enter" && navigate(`/p/${projectId}/assistant/${s.id}`)}>
              <span className="li-title ellipsis">{s.title || "新对话"}</span>
              <span className="li-meta">
                {s.state === "running" ? (
                  <>
                    <span className="dot pulse" style={{ color: "var(--accent)" }} />
                    运行中
                  </>
                ) : (
                  <>
                    {fmtShortTime(s.updated_at)} · {s.message_count} 条消息
                  </>
                )}
              </span>
              <Popconfirm title="删除这个对话？" okText="删除" cancelText="取消" onConfirm={() => del.mutate(s.id)}>
                <button className="btn ghost icon danger conv-del" type="button" aria-label="删除对话" onClick={(e) => e.stopPropagation()}>
                  <Icon name="trash" size={14} />
                </button>
              </Popconfirm>
            </div>
          </div>
        );
      })}
    </nav>
  );
}

/** Demo visitor: only the chosen conversations, by title; no 新对话, no delete. */
function DemoSessionList({ projectId, current }: { projectId: string; current: string | null }) {
  const navigate = useNavigate();
  const info = useDemoInfo();
  const convs = info.data?.conversations ?? [];
  return (
    <nav className="convs" aria-label="对话列表">
      <ErrorAlert error={info.error} />
      {info.isSuccess && convs.length === 0 && <Empty icon="messages" text="暂无演示对话" />}
      {convs.map((c) => (
        <div
          key={c.id}
          className={`list-item conv ${c.id === current ? "on" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => navigate(`/p/${projectId}/assistant/${c.id}`)}
          onKeyDown={(e) => e.key === "Enter" && navigate(`/p/${projectId}/assistant/${c.id}`)}
        >
          <span className="li-title ellipsis">{c.title || "未命名对话"}</span>
        </div>
      ))}
    </nav>
  );
}

/** Demo visitor (contracts/p12.md §1.2): a chosen conversation in full, read only. */
function DemoAssistantPage() {
  const projectId = useProjectId();
  const { sessionId } = useParams();
  const shell = useShell();
  const info = useDemoInfo();
  const convs = info.data?.conversations ?? [];
  const current = convs.find((c) => c.id === sessionId)?.id ?? convs[0]?.id ?? null;
  // the conversation's own range (the same cached request the panel reads), not the one picked on other pages
  const detail = useQuery({
    queryKey: detailKey(true, current),
    queryFn: () => agentApi.get<AgentSessionDetail>(`/demo/sessions/${current}`),
    enabled: !!current,
    meta: { background: true },
  });
  const scope = detail.data?.scope ?? shell.scope;
  const [items, setItems] = useState<ChatItem[]>([]);
  const onItems = useCallback((x: ChatItem[]) => setItems(x), []);
  const rail = useRailLayout();
  return (
    <div className="asst-page">
      <PageHeader title="全部对话" actions={rail.button} />
      <div className={`asst ${rail.docked ? "" : "no-rail"}`}>
        <DemoSessionList projectId={projectId} current={current} />
        <section className="chat-col" aria-label="对话">
          {info.isPending ? null : <AssistantPanel demo projectId={projectId} sessionId={current} scope={scope} onItems={onItems} />}
        </section>
        {rail.wrap(<Rail projectId={projectId} scope={scope} items={items} />)}
      </div>
    </div>
  );
}

/** Below 1360 the right column (当前范围, 引用结果) leaves the grid and opens as a drawer from the topbar. */
const RAIL_DOCKED = 1360;

function useRailLayout() {
  const docked = useViewportWidth() >= RAIL_DOCKED;
  const [open, setOpen] = useState(false);
  const button = docked ? undefined : (
    <BarLabel label="上下文">
      <button className={`btn s ${open ? "on" : ""}`} type="button" aria-expanded={open} aria-controls="asst-rail" onClick={() => setOpen(!open)}>
        <Icon name="columns" size={14} />
        <span className="lbl">上下文</span>
      </button>
    </BarLabel>
  );
  const wrap = (rail: React.ReactElement) =>
    docked ? (
      rail
    ) : (
      <Drawer open={open} onClose={() => setOpen(false)} title="上下文" width={320} rootClassName="rail-drawer" styles={{ body: { padding: 0 } }}>
        {rail}
      </Drawer>
    );
  return { docked, button, wrap };
}

function Rail({ projectId, scope, items }: { projectId: string; scope: Scope | null; items: ChatItem[] }) {
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const info = describeScope(scope, corpora.data?.items ?? [], subs.data?.items ?? []);
  const calls = items.flatMap((i) => (i.kind === "ai" ? i.m.tools.map((c) => ({ ...c, turn: i.scope })) : []));
  const cited = calls.filter((c) => c.state === "succeeded" && c.result_ref);
  const stats = info.subcorpus?.stats ?? info.corpus?.stats;
  return (
    <aside className="rail" id="asst-rail" aria-label="上下文">
      <section>
        <h2>
          <Icon name="library" size={14} />
          当前范围
        </h2>
        {info.corpus ? (
          <dl className="kv" style={{ gridTemplateColumns: "64px 1fr" }}>
            <dt>语料</dt>
            <dd>{info.corpus.name}</dd>
            <dt>子库</dt>
            <dd>{info.subcorpus?.name ?? "不限子库"}</dd>
            {stats && (
              <>
                <dt>句</dt>
                <dd className="num">{fmt(stats.sentences)}</dd>
                <dt>词</dt>
                <dd className="num">{fmtCount(stats.tokens)}</dd>
              </>
            )}
            {info.corpus.meta?.indexed_at && (
              <>
                <dt>索引更新</dt>
                <dd>{fmtRelative(info.corpus.meta.indexed_at)}</dd>
              </>
            )}
          </dl>
        ) : (
          <div className="muted sm">未选择</div>
        )}
      </section>
      <section>
        <h2>
          <Icon name="quote" size={14} />
          引用结果
        </h2>
        {cited.length === 0 && <div className="muted sm">暂无</div>}
        {cited.map((c, i) => {
          const href = refLink(projectId, c.result_ref);
          const link = c.name === "corpus.search" ? citedSearch(projectId, c, c.turn) : href && { to: href };
          const result = resultText(c);
          return (
            <div className="ev" key={c.id}>
              <span className="cite">{i + 1}</span>
              <div style={{ minWidth: 0 }}>
                <div className="small muted row" style={{ gap: 4 }}>
                  <Icon name={TOOL_VIEW[c.name]?.icon ?? "tool"} size={12} /> {TOOL_VIEW[c.name]?.title ?? c.name}
                </div>
                <div className="ellipsis">{link ? <Link {...link}>{result || "打开"}</Link> : result}</div>
              </div>
            </div>
          );
        })}
      </section>
    </aside>
  );
}

export default function AssistantPage() {
  return useIsDemo() ? <DemoAssistantPage /> : <MemberAssistantPage />;
}

function MemberAssistantPage() {
  const projectId = useProjectId();
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const shell = useShell();
  const sessions = useSessions(projectId);
  const session = sessions.data?.items.find((s) => s.id === sessionId);
  const [items, setItems] = useState<ChatItem[]>([]);
  const onItems = useCallback((x: ChatItem[]) => setItems(x), []);
  // the range picked beside the input, of the conversation it was picked in; before that the one of its last reply
  const [picked, setPicked] = useState<{ id: string | undefined; scope: Scope } | null>(null);
  const last = [...items].reverse().find((i) => i.kind === "ai");
  const scope = (picked?.id === sessionId ? picked?.scope : sessionId ? ((last?.kind === "ai" ? last.scope : null) ?? session?.scope) : null) ?? shell.scope;
  // names the range to the model too: it would otherwise go by the page of an earlier question asked in the drawer
  const label = useRangeText(projectId)(scope) || "当前范围";
  const context = useMemo<AgentPageContext>(() => ({ page: "assistant", label, scope }), [label, scope]);

  const onCreated = useMemo(() => (s: AgentSession) => navigate(`/p/${projectId}/assistant/${s.id}`, { replace: true }), [navigate, projectId]);
  const rail = useRailLayout();

  return (
    <div className="asst-page">
      <PageHeader title="全部对话" actions={rail.button} />
      <div className={`asst ${rail.docked ? "" : "no-rail"}`}>
        <SessionList projectId={projectId} current={sessionId ?? null} />
        <section className="chat-col" aria-label="对话">
          <div style={{ padding: "16px 32px 0", maxWidth: 884, margin: "0 auto", width: "100%" }}>
            <HealthNotice />
          </div>
          <AssistantPanel
            projectId={projectId}
            sessionId={sessionId ?? null}
            onSessionCreated={onCreated}
            scope={scope}
            context={context}
            onScopeChange={(s) => setPicked({ id: sessionId, scope: s })}
            onItems={onItems}
          />
        </section>
        {rail.wrap(<Rail projectId={projectId} scope={scope} items={items} />)}
      </div>
    </div>
  );
}
