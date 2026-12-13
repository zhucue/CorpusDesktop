import { Popover } from "antd";
import { useEffect, useRef, useState } from "react";
import type { AgentSession, Scope } from "../../api";
import { Empty, ErrorAlert } from "../../components/common";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { ResultContext } from "../../components/results/cards";
import { describeScope, useCorpora, useSubcorpora } from "../../lib/data";
import { useEndDemo } from "../demo/demo";
import { reducedMotion } from "../../theme/motion";
import { AiMessage } from "./ChainView";
import { useAgentChat, useAgentHealth, type AgentPageContext, type ChatItem } from "./useAgentChat";
import "./assistant.css";

export function HealthNotice({ compact }: { compact?: boolean }) {
  const health = useAgentHealth();
  if (health.isPending || health.data?.ok) return null;
  if (health.error)
    return (
      <ErrorAlert error={health.error} style={compact ? { margin: "0 0 8px" } : undefined}>
        <span className="small">助手服务不可用</span>
      </ErrorAlert>
    );
  return (
    <div className="alert warn" role="alert" style={compact ? { margin: "0 0 8px" } : undefined}>
      <Icon name="alert" size={14} />
      <span>
        {health.data?.reason === "MODEL_NOT_CONFIGURED" ? "未配置对话模型，助手暂不可用" : "助手暂不可用"}
        {health.data?.reason && <span className="err-code">{health.data.reason}</span>}
      </span>
    </div>
  );
}

/** Demo visitor: one line in place of the question box, with 登录 (ends the demo session first). */
function DemoComposer() {
  const endDemo = useEndDemo();
  return (
    <div className="composer">
      <div className="composer-box demo-ask">
        <span className="grow">登录后可向助手提问</span>
        <button className="btn s p" type="button" onClick={() => void endDemo()}>
          登录
        </button>
      </div>
    </div>
  );
}

/** Conversation + composer, shared by the assistant page and the 420 px drawer. */
/** A range as the answers and the input name it: EEB 英文 · 不限子库; empty while the lists load. */
export function useRangeText(projectId: string): (s: Scope | null) => string {
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  return (s) => {
    if (!s) return "未选择范围";
    const { corpus, subcorpus } = describeScope(s, corpora.data?.items ?? [], subs.data?.items ?? []);
    if (corpus) return `${corpus.name} · ${subcorpus?.name ?? "不限子库"}`;
    return corpora.isSuccess && subs.isSuccess ? "范围已删除" : "";
  };
}

export default function AssistantPanel({
  projectId,
  sessionId,
  onSessionCreated,
  onSessionGone,
  scope,
  onScopeChange,
  compact,
  prefill,
  onItems,
  context,
  demo = false,
  beforeComposer,
}: {
  projectId: string;
  sessionId: string | null;
  onSessionCreated?: (s: AgentSession) => void;
  /** The conversation was deleted: the drawer starts a new one, 全部对话 says so. */
  onSessionGone?: () => void;
  /** The range of the next question. */
  scope: Scope | null;
  /** Given where the reader picks it beside the input (全部对话); the drawer shows that of the page. */
  onScopeChange?: (s: Scope) => void;
  compact?: boolean;
  prefill?: string;
  onItems?: (items: ChatItem[]) => void;
  /** Drawer: the page the question is asked from. */
  context?: AgentPageContext | null;
  /** Demo visitor: a chosen conversation, read only; the composer only offers 登录 (contracts/p12.md §1.2). */
  demo?: boolean;
  /** Between the conversation and the composer (the demo drawer's conversation chips). */
  beforeComposer?: React.ReactNode;
}) {
  const health = useAgentHealth();
  const chat = useAgentChat({ projectId, sessionId, scope, context, onSessionCreated, demo });
  const rangeText = useRangeText(projectId);
  const scopeLabel = rangeText(scope);
  const [text, setText] = useState(prefill ?? "");
  const [scopeOpen, setScopeOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const disabled = demo || !health.data?.ok;

  useEffect(() => {
    onItems?.(chat.items);
  }, [chat.items, onItems]);
  useEffect(() => {
    if (chat.gone) onSessionGone?.();
  }, [chat.gone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the bottom only while the reader is at (or within 40 px of) it; otherwise offer 回到底部.
  const pinned = useRef(true);
  // Set by 回到底部 until a smooth scroll reaches the bottom, so its intermediate scroll events don't unpin.
  const jumping = useRef(false);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const follow = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      else setAway(el.scrollHeight - el.clientHeight > 40);
    };
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 40;
      if (jumping.current) {
        if (!atBottom) return;
        jumping.current = false;
      }
      pinned.current = atBottom;
      setAway(!atBottom);
    };
    const obs = new MutationObserver(follow);
    obs.observe(el, { childList: true, subtree: true, characterData: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    resize?.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      obs.disconnect();
      resize?.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  function toBottom(smooth = true) {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    jumping.current = smooth && !reducedMotion();
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
  }

  // Esc stops the run; a demo conversation is a read-only snapshot, nothing to stop (contracts/p12.md §7.1)
  useEffect(() => {
    if (demo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && chat.running && !document.querySelector(".ant-modal-wrap")) void chat.stop();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [chat, demo]);

  async function submit() {
    if (disabled || chat.running || !text.trim()) return;
    const sent = text;
    setText("");
    toBottom(false);
    // refused while this view still shows where it was sent from: the question comes back, before anything typed since
    if (!(await chat.send(sent))) setText((typed) => (typed.trim() ? `${sent}\n${typed}` : sent));
  }

  const lastUser = [...chat.items].reverse().find((i) => i.kind === "user");
  /** The question item `i` answers, as the title of its note. */
  const questionOf = (i: number) => {
    const asked = chat.items.slice(0, i).reverse().find((x) => x.kind === "user");
    const text = asked?.kind === "user" ? asked.content.replace(/\s+/g, " ").trim() : "";
    return text.length > 40 ? `${text.slice(0, 40)}…` : text || "助手回答";
  };
  /** The reply right after item `i` (a confirm card's execution run). */
  const replyAfter = (i: number) => {
    const after = chat.items[i + 1];
    return after?.kind === "ai" ? after.m : undefined;
  };

  return (
    <ResultContext.Provider value={{ projectId, scope }}>
      <div className={`chat ${compact ? "compact" : ""}`}>
        <div className="chat-body">
          <div className="chat-scroll" ref={scroller}>
            <div className="chat-log" aria-live="polite">
              {chat.loading && <span className="skel h20" style={{ width: "60%" }} />}
              <ErrorAlert error={chat.loadError} />
              {demo
                ? !sessionId && (
                    <div style={{ paddingTop: 44 }}>
                      <Empty icon="messages" text="暂无演示对话" />
                    </div>
                  )
                : chat.items.length === 0 &&
                  !chat.loading &&
                  !compact && (
                    <div style={{ paddingTop: 44 }}>
                      <Empty icon="sparkles" text={`针对「${scopeLabel || "当前范围"}」提问，可检索、统计并生成图表`} />
                    </div>
                  )}
              {chat.items.map((it, i) =>
                it.kind === "user" ? (
                  <div className="msg-user" key={it.id + i}>
                    {it.content}
                  </div>
                ) : (
                  <AiMessage
                    key={it.m.id || i}
                    m={it.m}
                    range={it.scope === undefined ? undefined : rangeText(it.scope)}
                    next={replyAfter(i)}
                    noteTitle={questionOf(i)}
                    onRegenerate={i === chat.items.length - 1 && lastUser?.kind === "user" && !disabled && !chat.running ? () => void chat.regenerate(it.m.id) : undefined}
                    onConfirm={i === chat.items.length - 1 && !disabled && !chat.running ? chat.confirm : undefined}
                  />
                ),
              )}
              <ErrorAlert error={chat.error} />
            </div>
          </div>
          <button className="to-bottom" type="button" data-show={away} tabIndex={away ? 0 : -1} aria-hidden={!away} onClick={() => toBottom()}>
            回到底部
            <Icon name="arrowdown" size={14} />
          </button>
        </div>
        {beforeComposer}
        {demo ? (
          <DemoComposer />
        ) : (
          <div className="composer">
            {compact && <HealthNotice compact />}
            <form
              className="composer-box"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <label htmlFor={compact ? "ask-mini" : "ask"} className="sr-only">
                向助手提问
              </label>
              <textarea
                id={compact ? "ask-mini" : "ask"}
                rows={2}
                value={text}
                disabled={disabled}
                data-slash={compact ? undefined : true}
                placeholder={
                  disabled ? "助手不可用" : compact ? (context?.search ? "针对当前结果提问" : `针对「${scopeLabel || "当前范围"}」提问`) : "向助手提问，Enter 发送，Shift+Enter 换行"
                }
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <div className="row composer-bar">
                {onScopeChange ? (
                  <Popover
                    open={scopeOpen}
                    onOpenChange={setScopeOpen}
                    trigger="click"
                    content={
                      <ScopeSelect
                        projectId={projectId}
                        value={scope}
                        onChange={(s) => {
                          onScopeChange(s);
                          setScopeOpen(false);
                        }}
                      />
                    }
                  >
                    <button className="pill" type="button" title="范围只影响新消息">
                      <Icon name="db" size={14} />
                      <span>{scopeLabel}</span>
                    </button>
                  </Popover>
                ) : (
                  <span className="pill" title={scopeLabel}>
                    <Icon name="db" size={14} />
                    <span>{scopeLabel}</span>
                  </span>
                )}
                <div className="grow" />
                {chat.running ? (
                  <button className="send stop" type="button" aria-label="停止" onClick={() => void chat.stop()}>
                    <Icon name="stop" />
                  </button>
                ) : (
                  <button className="send" type="submit" aria-label="发送" disabled={disabled || !text.trim()}>
                    <Icon name="send" />
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>
    </ResultContext.Provider>
  );
}
