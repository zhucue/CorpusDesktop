import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentApi, ApiError, buildInit, errorFromResponse, type AgentHealth, type AgentSession, type AgentSessionDetail, type Page, type Scope, type SearchRef, type SearchScope } from "../../api";
import { TOOL_INVALIDATES } from "../../components/global/tools";
import { applyEvent, fromMessage, markStopped, newChain, type ChainMessage } from "./chain";
import { readSse } from "./sse";

/** `context` of POST /agent/sessions/{id}/messages (contracts/p15-a.md §七): seen by the model, not shown. */
export interface AgentPageContext {
  page: "overview" | "word" | "corpora" | "search" | "stats" | "annotate" | "knowledge" | "results" | "jobs" | "assistant" | "settings" | "help";
  label: string;
  /** The range on the page; on the search page the one searched, with its temporary filter. */
  scope: SearchScope | null;
  /** The word of 一词概览. */
  word?: string;
  /** The search on screen, as it was returned. */
  search?: SearchRef;
  /** At most 20. */
  hit_ids?: string[];
}

/**
 * A new conversation's stream ended before the server named the conversation: the question may or may not have been
 * stored. Not sent again by itself; the session list shows whether it was.
 */
const connectionLost = () => new ApiError(0, "CONNECTION_LOST", "连接中断，发送结果未确认，请在对话列表中查看");

/** `scope` of a reply: the range its turn ran on. */
export type ChatItem = { kind: "user"; id: string; content: string } | { kind: "ai"; m: ChainMessage; scope?: Scope | null };

export function useAgentHealth() {
  return useQuery({
    queryKey: ["agent-health"],
    queryFn: () => agentApi.get<AgentHealth>("/health"),
    staleTime: 60_000,
    retry: false,
    meta: { background: true },
  });
}

export function useSessions(projectId: string, enabled = true) {
  return useQuery({
    queryKey: ["agent-sessions", projectId],
    queryFn: () => agentApi.get<Page<AgentSession>>("/sessions", { project_id: projectId }),
    enabled,
    // The session turns idle just after the stream ends: keep polling while one is marked running.
    refetchInterval: (q) => (q.state.data?.items.some((s) => s.state === "running") ? 3000 : false),
    meta: { background: true },
  });
}

/** GET /agent/sessions/{id} or, for a demo visitor, GET /agent/demo/sessions/{id}. */
export const detailKey = (demo: boolean, sessionId: string | null) => [demo ? "agent-demo-session" : "agent-session", sessionId];

export function itemsFrom(detail: AgentSessionDetail): ChatItem[] {
  const items = detail.messages.map((m) =>
    m.role === "user" ? ({ kind: "user", id: m.id, content: m.content } as ChatItem) : ({ kind: "ai", m: fromMessage(m), scope: m.scope } as ChatItem),
  );
  // A run still going on the server (another tab, a dropped stream): its message is running even before any tool starts.
  // A demo snapshot taken during a run: that last reply is cut off (contracts/p12.md §7.2).
  const last = items.at(-1);
  if (detail.state !== "idle" && last?.kind === "ai") items[items.length - 1] = { ...last, m: { ...last.m, status: detail.state } };
  return items;
}

/**
 * A streamed run: a question (a new conversation's first one included), regenerate or confirm. `owned` while the view
 * that started it shows it; `reading` once the server accepted it and the stream is read.
 */
interface Run {
  abort: AbortController;
  owned: boolean;
  reading: boolean;
  /** 停止 pressed before the new conversation had an id: cancelled as soon as it has one. */
  stop: boolean;
}

/**
 * One agent conversation. Streams POST /agent/sessions/{id}/messages (a new conversation: POST /agent/sessions with
 * the first question); when the stream drops without `done`/`error` it reloads GET /agent/sessions/{id} and polls
 * while the server still runs the turn.
 */
export function useAgentChat({
  projectId,
  sessionId,
  scope,
  context,
  onSessionCreated,
  demo = false,
}: {
  projectId: string;
  sessionId: string | null;
  /** The range of the next question. */
  scope: Scope | null;
  /** The page context, attached to every new question. */
  context?: AgentPageContext | null;
  onSessionCreated?: (s: AgentSession) => void;
  /** Demo visitor: one of the chosen conversations, read through GET /agent/demo/sessions/{id} (contracts/p12.md §1.4). */
  demo?: boolean;
}) {
  const qc = useQueryClient();
  const [items, setItems] = useState<ChatItem[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [remoteRunning, setRemoteRunning] = useState(false);
  const active = useRef<Run | null>(null);
  const current = useRef<string | null>(sessionId);
  /** False once unmounted (another page, sign-out): a late answer touches nothing. */
  const mounted = useRef(true);

  /**
   * The view no longer follows its run, as when leaving a running conversation: a stream being read stops (the server
   * keeps running the turn); a request not answered yet finishes in `streamRun` without touching this view.
   */
  const leave = useCallback(() => {
    const run = active.current;
    if (!run) return;
    run.owned = false;
    if (run.reading) run.abort.abort();
    active.current = null;
    setRunning(false);
  }, []);

  const detail = useQuery({
    queryKey: detailKey(demo, sessionId),
    queryFn: () => agentApi.get<AgentSessionDetail>(demo ? `/demo/sessions/${sessionId}` : `/sessions/${sessionId}`),
    enabled: !!sessionId && !running,
    refetchInterval: remoteRunning && !demo ? 2000 : false,
    meta: { background: true },
  });
  // 403 / 404: the conversation is gone or no longer readable (deleted, taken out of the demo, access removed).
  const denied = detail.error instanceof ApiError && (detail.error.status === 403 || detail.error.status === 404);

  // Load history when the session changes or after a reload; skip while we stream locally.
  // The reset comes first in the same effect: a conversation already cached loads in this run, and the
  // refetch returns the same object, so a reset after the load would leave the list empty.
  useEffect(() => {
    // Switching to another session leaves the local run (the server keeps running it);
    // a session created by send() itself is already current and keeps streaming.
    if (sessionId !== current.current) {
      current.current = sessionId;
      leave();
      setError(null);
      setItems([]);
      setRemoteRunning(false);
    }
    if (!sessionId) {
      setItems([]);
      return;
    }
    if (denied) {
      // A failed refetch keeps the last good copy next to the error: show none of it (messages, citations,
      // actions) and drop it, so no later state brings it back.
      setItems([]);
      setRemoteRunning(false);
      if (detail.data) qc.getQueryCache().find({ queryKey: detailKey(demo, sessionId), exact: true })?.setState({ data: undefined, dataUpdatedAt: 0 });
      return;
    }
    if (detail.data && detail.data.id === sessionId && !active.current) {
      const loaded = itemsFrom(detail.data);
      // Keep live timing (thinking duration) for messages streamed in this view.
      setItems((prev) =>
        loaded.map((it) => {
          if (it.kind !== "ai") return it;
          const old = prev.find((p) => p.kind === "ai" && p.m.id === it.m.id);
          return old && old.kind === "ai" && old.m.answerAt ? { ...it, m: { ...it.m, startedAt: old.m.startedAt, answerAt: old.m.answerAt } } : it;
        }),
      );
      // a demo conversation is a snapshot: it never polls nor offers 停止
      setRemoteRunning(!demo && detail.data.state === "running");
    }
  }, [detail.data, denied, sessionId, demo, qc, leave]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      leave();
    };
  }, [leave]);

  /** A write tool that succeeded (normal turn or confirm-execute run) refreshes what it changed: badge, lists, jobs. */
  const invalidateFor = useCallback(
    (raw: string) => {
      try {
        const call = JSON.parse(raw) as { name?: string; state?: string };
        if (call.state !== "succeeded" || !call.name) return;
        for (const key of TOOL_INVALIDATES[call.name] ?? []) qc.invalidateQueries({ queryKey: key });
      } catch {
        /* malformed event: applyEvent ignores it too */
      }
    },
    [qc],
  );

  /**
   * Streams one run. `sid` null: a new conversation, named by the stream's `session` event. `prepare` adds the
   * placeholders, the reply with its range. False when the request is refused before the turn starts (an HTTP error:
   * 409 SESSION_BUSY, 429, 503 MODEL_NOT_CONFIGURED…) and this view still shows where it was sent from (that conversation, or a new one): nothing
   * was stored, the list goes back to how it was, the error shows and the caller puts the question back. Without an
   * answer (network) or a conversation id, the result is unknown: CONNECTION_LOST, the question is not put back. What
   * comes back after the view moved on is dropped; the session list is refreshed either way.
   */
  const streamRun = useCallback(
    async (sid: string | null, url: string, payload: unknown, prepare: (list: ChatItem[], placeholder: ChatItem & { kind: "ai" }) => ChatItem[]): Promise<boolean> => {
      const from = sid;
      const localId = `local-${Date.now()}`;
      const run: Run = { abort: new AbortController(), owned: true, reading: false, stop: false };
      active.current = run;
      setRunning(true);
      let chain: ChainMessage = { ...newChain(Date.now()), id: localId };
      let before: ChatItem[] | null = null;
      setItems((list) => {
        before = list;
        return prepare(list, { kind: "ai", m: chain });
      });
      let accepted = true;
      let finished = false;
      try {
        const res = await fetch(url, {
          ...buildInit("POST", payload),
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          signal: run.abort.signal,
        });
        if (!res.ok || !res.body) throw await errorFromResponse(res);
        if (!run.owned) {
          // The view was left before the answer: the server runs the turn; opening the conversation follows it.
          finished = true;
          await res.body.cancel();
          return accepted;
        }
        run.reading = true;
        await readSse(
          res.body,
          (ev) => {
            if (ev.event === "session") {
              let s: AgentSession | undefined;
              try {
                s = JSON.parse(ev.data) as AgentSession;
              } catch {
                /* cut off: the stream ends without a conversation (connectionLost) */
              }
              if (!s?.id) return;
              sid = current.current = s.id;
              if (run.stop) agentApi.post(`/sessions/${s.id}/cancel`).catch(setError);
              qc.invalidateQueries({ queryKey: ["agent-sessions", projectId] });
              onSessionCreated?.(s);
              return;
            }
            const prevId = chain.id;
            chain = applyEvent(chain, ev, Date.now());
            if (ev.event === "done" || ev.event === "error") finished = true;
            if (ev.event === "tool_result") invalidateFor(ev.data);
            const next = chain;
            setItems((list) => list.map((it) => (it.kind === "ai" && it.m.id === prevId ? { ...it, m: next } : it)));
          },
          run.abort.signal,
        );
        if (!sid) throw connectionLost();
      } catch (e) {
        if (!run.abort.signal.aborted) {
          const here = mounted.current && current.current === from;
          if (!run.reading && e instanceof ApiError) {
            // an explicit refusal (an HTTP error answer): nothing was stored, the question can be sent again
            if (here) {
              accepted = false;
              setError(e);
              // queued after `prepare`, so `before` is set even when the refusal comes back before React rendered it
              if (run.owned) setItems((list) => before ?? list);
            }
          } else if (!run.reading || !sid) {
            // No answer (the network failed before the headers), or a new conversation's stream that ended before naming
            // it: the question may or may not be stored. The local copies go; the lists show what the server has.
            if (here) {
              setError(connectionLost());
              if (run.owned) setItems((list) => before ?? list);
            }
          } else if (run.owned) {
            setError(e);
            setItems((list) => list.map((it) => (it.kind === "ai" && it.m.id === chain.id && it.m.status === "running" ? { ...it, m: { ...it.m, status: "error" } } : it)));
          }
          finished = true;
        }
      } finally {
        if (active.current === run) {
          active.current = null;
          setRunning(false);
        }
        qc.invalidateQueries({ queryKey: ["agent-sessions", projectId] });
        if (sid) {
          // Stream dropped without a final event: reload the session and follow it while it runs.
          if (run.owned && !finished && current.current === sid) setRemoteRunning(true);
          qc.invalidateQueries({ queryKey: ["agent-session", sid] });
        }
      }
      return accepted;
    },
    [projectId, qc, invalidateFor, onSessionCreated],
  );

  const send = useCallback(
    async (content: string): Promise<boolean> => {
      const text = content.trim();
      if (!text || active.current) return false;
      setError(null);
      const sid = current.current;
      const ask = { content: text, scope, ...(context ? { context } : {}) };
      const userId = `u-${Date.now()}`;
      const prepare = (list: ChatItem[], ai: ChatItem & { kind: "ai" }): ChatItem[] => [...list, { kind: "user", id: userId, content: text }, { ...ai, scope }];
      // A new conversation starts with its first question in one request (contracts/p2.md 会话接口).
      return sid
        ? streamRun(sid, `/agent/sessions/${sid}/messages`, ask, prepare)
        : streamRun(null, "/agent/sessions", { project_id: projectId, ...ask }, prepare);
    },
    [projectId, scope, context, streamRun],
  );

  /**
   * Re-ask the last question on its own range: its old answer (and any confirm runs after it) is replaced, not
   * repeated. `replyId`: the reply clicked; when another window has added messages since, the server refuses (409 CONVERSATION_CHANGED).
   */
  const regenerate = useCallback(async (replyId?: string): Promise<boolean> => {
    const sid = current.current;
    if (!sid || active.current) return false;
    setError(null);
    return streamRun(sid, `/agent/sessions/${sid}/messages`, replyId ? { regenerate: true, message_id: replyId } : { regenerate: true }, (list, ai) => {
      const at = list.map((it) => it.kind).lastIndexOf("user");
      const old = list[at + 1];
      const again = old?.kind === "ai" ? { ...ai, scope: old.scope } : ai;
      return [...list.slice(0, at + 1 || list.length), again];
    });
  }, [streamRun]);

  /** Answer the confirm card: decline updates the card; execute runs the proposed calls in a new streamed turn. */
  const confirm = useCallback(
    async (ids: string[], action: "execute" | "decline"): Promise<void> => {
      const sid = current.current;
      if (!sid || active.current || !ids.length) return;
      setError(null);
      const mark = (list: ChatItem[]) =>
        list.map((it) =>
          it.kind === "ai" && it.m.tools.some((t) => ids.includes(t.id))
            ? ({
                ...it,
                m: { ...it.m, tools: it.m.tools.map((t) => (ids.includes(t.id) ? { ...t, state: action === "execute" ? "confirmed" : "declined" } : t)) },
              } as ChatItem)
            : it,
        );
      if (action === "decline") {
        try {
          await agentApi.post(`/sessions/${sid}/confirm`, { tool_call_ids: ids, action });
          setItems(mark);
        } catch (e) {
          setError(e);
        }
        qc.invalidateQueries({ queryKey: ["agent-session", sid] });
        return;
      }
      await streamRun(sid, `/agent/sessions/${sid}/confirm`, { tool_call_ids: ids, action }, (list, ai) => {
        const asked = list.find((it) => it.kind === "ai" && it.m.tools.some((t) => ids.includes(t.id)));
        return [...mark(list), asked?.kind === "ai" ? { ...ai, scope: asked.scope } : ai];
      });
    },
    [qc, streamRun],
  );

  const stop = useCallback(async () => {
    if (demo) return;
    const sid = current.current;
    const a = active.current;
    if (a) {
      // a new conversation without an id yet is cancelled when its `session` event names it
      a.stop = true;
      setItems((list) => list.map((it) => (it.kind === "ai" && it.m.status === "running" ? { ...it, m: markStopped(it.m, Date.now()) } : it)));
    }
    if (sid) {
      try {
        await agentApi.post(`/sessions/${sid}/cancel`);
      } catch (e) {
        setError(e);
      }
    }
    // The server ends the stream with a normal `done`; the remote poll picks up a detached run.
    if (!a) qc.invalidateQueries({ queryKey: ["agent-session", sid] });
  }, [qc, demo]);

  return {
    items,
    running: running || remoteRunning,
    streaming: running,
    error,
    loading: !!sessionId && detail.isPending,
    loadError: detail.error,
    /** The conversation was deleted, or cannot be read any more. */
    gone: !!sessionId && denied,
    send,
    regenerate,
    confirm,
    stop,
  };
}
