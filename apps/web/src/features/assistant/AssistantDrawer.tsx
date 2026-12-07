import { useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Scope } from "../../api";
import { Icon } from "../../components/Icon";
import { ErrorAlert, Tip } from "../../components/common";
import { useShell } from "../../components/shell/shell";
import { describeScope, useCorpora, useSubcorpora } from "../../lib/data";
import { readJson, writeJson } from "../../lib/storage";
import { useDemoInfo, useIsDemo } from "../demo/demo";
import "./assistant.css";
import AssistantPanel from "./AssistantPanel";
import { useSessions, type AgentPageContext } from "./useAgentChat";

const CONTEXT_PAGES: AgentPageContext["page"][] = ["search", "stats", "annotate", "knowledge", "corpora"];
const MAX_HITS = 20;

const scopeKey = (s: Scope | null | undefined) => (!s ? "" : "subcorpus_id" in s ? `s:${s.subcorpus_id}` : `c:${s.corpus_id}`);

/**
 * 420 px side panel: the member's conversations, or for a demo visitor the chosen demo conversations. The member's
 * drawer is mounted per project: switching project leaves the old one like any other page, its late answers are dropped.
 */
export default function AssistantDrawer({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  return useIsDemo() ? <DemoDrawer onClose={onClose} /> : <MemberDrawer key={shell.projectId} onClose={onClose} />;
}

/**
 * Demo visitor (contracts/p12.md §1.2): no 新对话; "演示对话" under the head; the conversation read only,
 * chips below it to switch; the question box disabled with 登录.
 */
function DemoDrawer({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  const navigate = useNavigate();
  const info = useDemoInfo();
  const convs = info.data?.conversations ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const current = convs.find((c) => c.id === picked)?.id ?? convs[0]?.id ?? null;
  const chips =
    convs.length > 0 ? (
      <div className="demo-chips" role="tablist" aria-label="演示对话">
        {convs.map((c) => (
          <button key={c.id} type="button" role="tab" className={`demo-chip ${c.id === current ? "on" : ""}`} aria-selected={c.id === current} title={c.title} onClick={() => setPicked(c.id)}>
            <span className="ellipsis">{c.title || "未命名对话"}</span>
          </button>
        ))}
      </div>
    ) : null;

  return (
    <aside className="asst-drawer" aria-label="助手">
      <div className="drawer-head">
        <Icon name="spark" />
        <h2 className="grow">助手</h2>
        <Tip title="在助手页打开">
          <button className="btn ghost icon" type="button" aria-label="在助手页打开" onClick={() => navigate(`/p/${shell.projectId}/assistant${current ? `/${current}` : ""}`)}>
            <Icon name="external" />
          </button>
        </Tip>
        <Tip title="关闭">
          <button className="btn ghost icon" type="button" aria-label="关闭助手" onClick={onClose}>
            <Icon name="x" />
          </button>
        </Tip>
      </div>
      <div className="demo-sub small muted">演示对话</div>
      {info.isPending ? (
        <div className="col" style={{ gap: 10, padding: 18 }}>
          <span className="skel h20" style={{ width: "60%" }} />
          <span className="skel h20" />
        </div>
      ) : info.error ? (
        <div style={{ padding: 18 }}>
          <ErrorAlert error={info.error} />
        </div>
      ) : (
        <AssistantPanel compact demo projectId={shell.projectId} sessionId={current} scope={shell.scope} scopeLabel={shell.scopeInfo.name} beforeComposer={chips} />
      )}
    </aside>
  );
}

/**
 * Each question carries the page context (page, label, scope; on the search page also the query, search_id
 * and selected hits); a session keeps its own scope, and a mismatch with the page is shown.
 */
function MemberDrawer({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  const navigate = useNavigate();
  const pageId = useLocation().pathname.split("/")[3]; // /p/{project}/{page}
  const key = `drawer-session:${shell.projectId}`;
  const [sessionId, setSessionId] = useState<string | null>(() => readJson<string | null>(key, null));
  const corpora = useCorpora(shell.projectId);
  const subs = useSubcorpora(shell.projectId);
  const sessions = useSessions(shell.projectId);
  // The page context counts only while it is about the scope the page shows: after the breadcrumb switches
  // corpus with no new search, the old search is not sent and the session mismatch shows (B16).
  const ctx = shell.assistantContext && scopeKey(shell.assistantContext.scope) === scopeKey(shell.scope) ? shell.assistantContext : null;
  const scope = shell.scope;
  const label = ctx?.label ?? shell.scopeInfo.name;
  const nameOf = (s: Scope | null) => describeScope(s, corpora.data?.items ?? [], subs.data?.items ?? []).name || "未选择范围";

  const page = CONTEXT_PAGES.find((p) => p === pageId);
  const context = useMemo<AgentPageContext | null>(() => {
    if (!page) return null;
    const base: AgentPageContext = { page, label: label || nameOf(scope), scope };
    if (page !== "search" || !ctx?.query) return base;
    return {
      ...base,
      query: ctx.query,
      ...(ctx.search_id ? { search_id: ctx.search_id } : {}),
      ...(ctx.hit_ids?.length ? { hit_ids: ctx.hit_ids.slice(0, MAX_HITS) } : {}),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, label, scope, ctx, corpora.data, subs.data]);

  const session = sessionId ? sessions.data?.items.find((s) => s.id === sessionId) : undefined;
  const mismatch = !!session && scopeKey(session.scope) !== scopeKey(scope);
  const newSession = () => {
    setSessionId(null);
    writeJson(key, null);
  };

  return (
    <aside className="asst-drawer" aria-label="助手">
      <div className="drawer-head">
        <Icon name="spark" />
        <h2 className="grow">助手</h2>
        <Tip title="新对话">
          <button className="btn ghost icon" type="button" aria-label="新对话" onClick={newSession}>
            <Icon name="plus" />
          </button>
        </Tip>
        <Tip title="在助手页打开">
          <button className="btn ghost icon" type="button" aria-label="在助手页打开" onClick={() => navigate(`/p/${shell.projectId}/assistant${sessionId ? `/${sessionId}` : ""}`)}>
            <Icon name="external" />
          </button>
        </Tip>
        <Tip title="关闭">
          <button className="btn ghost icon" type="button" aria-label="关闭助手" onClick={onClose}>
            <Icon name="x" />
          </button>
        </Tip>
      </div>
      {mismatch && (
        <div className="alert warn" role="status" style={{ margin: "0 12px 8px" }}>
          <Icon name="alert" size={14} />
          <span className="grow sm">
            会话范围：{nameOf(session.scope)}；当前页面：{nameOf(scope)}
          </span>
          <button className="btn xs" type="button" onClick={newSession}>
            按当前范围新对话
          </button>
        </div>
      )}
      <AssistantPanel
        compact
        projectId={shell.projectId}
        sessionId={sessionId}
        onSessionCreated={(s) => {
          setSessionId(s.id);
          writeJson(key, s.id);
        }}
        scope={scope}
        scopeLabel={session ? nameOf(session.scope) : label}
        context={context}
      />
    </aside>
  );
}
