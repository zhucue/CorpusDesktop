import { Dropdown } from "antd";
import { useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Scope } from "../../api";
import { Icon } from "../../components/Icon";
import { ErrorAlert, Tip } from "../../components/common";
import { useShell } from "../../components/shell/shell";
import { corpusUsable } from "../../lib/corpusReady";
import { useCorpora } from "../../lib/data";
import { fmtShortTime } from "../../lib/format";
import { readJson, writeJson } from "../../lib/storage";
import { useLayers } from "../annotate/data";
import { useDemoInfo, useIsDemo } from "../demo/demo";
import "./assistant.css";
import AssistantPanel from "./AssistantPanel";
import { useSessions, type AgentPageContext } from "./useAgentChat";

const CONTEXT_PAGES: AgentPageContext["page"][] = ["overview", "word", "corpora", "search", "stats", "annotate", "knowledge", "results", "jobs", "settings", "help"];
const MAX_HITS = 20;
/** Conversations under 历史. */
const RECENT = 10;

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
        <Tip title="全部对话">
          <button className="btn ghost icon" type="button" aria-label="全部对话" onClick={() => navigate(`/p/${shell.projectId}/assistant${current ? `/${current}` : ""}`)}>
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
        <AssistantPanel compact demo projectId={shell.projectId} sessionId={current} scope={shell.scope} beforeComposer={chips} />
      )}
    </aside>
  );
}

/**
 * Each question runs on the page's range at that moment (contracts/p16.md 4.7) and carries the page context: the page
 * and its label; on 一词概览 the word, on the search page the search on screen and the selected hits.
 */
function MemberDrawer({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  const navigate = useNavigate();
  const at = useLocation();
  const [, , , pageId, itemId] = at.pathname.split("/"); // /p/{project}/{page}/{item}
  const key = `drawer-session:${shell.projectId}`;
  const [sessionId, setSessionId] = useState<string | null>(() => readJson<string | null>(key, null));
  const sessions = useSessions(shell.projectId);
  // The search page gives its search only while it is on the search's range (B16). The search of a distribution part
  // has a range of its own, so it is not compared with the shell's here.
  const ctx = shell.assistantContext;
  // The page of a corpus or of a layer is about that corpus, whatever range was searched last.
  const corpora = useCorpora(shell.projectId).data?.items;
  const layerId = pageId === "annotate" ? new URLSearchParams(at.search).get("layer") : null;
  const layer = useLayers(shell.projectId).data?.find((l) => l.id === layerId);
  const about = pageId === "corpora" ? itemId : layer?.corpus_id;
  const viewed = about ? corpora?.find((c) => c.id === about && corpusUsable(c)) : undefined;
  const scope = useMemo<Scope | null>(() => (viewed ? { corpus_id: viewed.id } : shell.scope), [viewed?.id, shell.scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = ctx?.label ?? viewed?.name ?? shell.scopeInfo.name;

  const page = CONTEXT_PAGES.find((p) => p === pageId);
  const context = useMemo<AgentPageContext | null>(() => {
    if (!page) return null;
    const base: AgentPageContext = { page, label: label || "未选择范围", scope };
    if (page === "word" && ctx?.word) return { ...base, scope: ctx.scope, word: ctx.word };
    if (page !== "search" || !ctx) return base;
    return {
      ...base,
      scope: ctx.scope ?? scope,
      ...(ctx.search ? { search: ctx.search } : {}),
      ...(ctx.hit_ids?.length ? { hit_ids: ctx.hit_ids.slice(0, MAX_HITS) } : {}),
    };
  }, [page, label, scope, ctx]);

  const open = (id: string | null) => {
    setSessionId(id);
    writeJson(key, id);
  };
  const recent = [...(sessions.data?.items ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, RECENT);

  return (
    <aside className="asst-drawer" aria-label="助手">
      <div className="drawer-head">
        <Icon name="spark" />
        <h2 className="grow">助手</h2>
        <Dropdown
          trigger={["click"]}
          placement="bottomRight"
          overlayClassName="asst-recent"
          menu={{
            items: recent.length
              ? recent.map((s) => ({ key: s.id, label: <span className="ellipsis" title={s.title}>{s.title || "新对话"}</span>, extra: fmtShortTime(s.updated_at) }))
              : [{ key: "none", label: "暂无对话", disabled: true }],
            selectable: true,
            selectedKeys: sessionId ? [sessionId] : [],
            onClick: ({ key: id }) => open(id),
          }}
        >
          <button className="btn s ghost" type="button" aria-haspopup="menu">
            历史
            <Icon name="down" size={12} />
          </button>
        </Dropdown>
        <Tip title="新对话">
          <button className="btn ghost icon" type="button" aria-label="新对话" onClick={() => open(null)}>
            <Icon name="plus" />
          </button>
        </Tip>
        <Tip title="全部对话">
          <button className="btn ghost icon" type="button" aria-label="全部对话" onClick={() => navigate(`/p/${shell.projectId}/assistant${sessionId ? `/${sessionId}` : ""}`)}>
            <Icon name="external" />
          </button>
        </Tip>
        <Tip title="关闭">
          <button className="btn ghost icon" type="button" aria-label="关闭助手" onClick={onClose}>
            <Icon name="x" />
          </button>
        </Tip>
      </div>
      <AssistantPanel
        compact
        projectId={shell.projectId}
        sessionId={sessionId}
        onSessionCreated={(s) => open(s.id)}
        onSessionGone={() => open(null)}
        scope={scope}
        context={context}
        prefill={shell.assistantPrefill ?? undefined}
      />
    </aside>
  );
}
