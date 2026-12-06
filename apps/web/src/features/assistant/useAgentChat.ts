import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentApi, buildInit, errorFromResponse, type AgentHealth, type AgentSession, type AgentSessionDetail, type Page, type Scope } from "../../api";
import { TOOL_INVALIDATES } from "../../components/global/tools";
import { applyEvent, fromMessage, markStopped, newChain, type ChainMessage } from "./chain";
import { readSse } from "./sse";

/** `context` of POST /agent/sessions/{id}/messages (contracts/p7.md §三): seen by the model, not shown. */
export interface AgentPageContext {
  page: "search" | "stats" | "annotate" | "knowledge" | "corpora";
  label: string;
  query?: string;
  search_id?: string;
  /** At most 20. */
  hit_ids?: string[];
  scope: Scope | null;
}

export type ChatItem ={ kind: "user"; id: string; content: string } | { kind: "ai"; m: ChainMessage };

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

export function itemsFrom(detail: AgentSessionDetail): ChatItem[] {
  const items = detail.messages.map((m) =>
    m.role === "user" ? ({ kind: "user", id: m.id, content: m.content } as ChatItem) : ({ kind: "ai", m: fromMessage(m) } as ChatItem),
  );
  // A run still going on the server (another tab, a dropped stream): its message is running even before any tool starts.
  // A demo snapshot taken during a run: that last reply is cut off (contracts/p12.md §7.2).
  const last = items.at(-1);
  if (detail.state !== "idle" && last?.kind === "ai") items[items.length - 1] = { kind: "ai", m: { ...last.m, status: detail.state } };
  return items;
}

/**
 * One agent conversation. Streams POST /agent/sessions/{id}/messages; when the stream drops without
 * `done`/`error` it reloads GET /agent/sessions/{id} and polls while the server still runs the turn.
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
  scope: Scope | null;
  /** The drawer's page context, attached to every new question. */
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
  const active = useRef<{ id: string; abort: AbortController } | null>(null);
  const current = useRef<string | null>(sessionId);

  const detail = useQuery({
    queryKey: [demo ? "agent-demo-session" : "agent-session", sessionId],
    queryFn: () => agentApi.get<AgentSessionDetail>(demo ? `/demo/sessions/${sessionId}` : `/sessions/${sessionId}`),
    enabled: !!sessionId && !running,
    refetchInterval: remoteRunning && !demo ? 2000 : false,
    meta: { background: true },
  });

  // Load history when the session changes or after a reload; skip while we stream locally.
  useEffect(() => {
    if (!sessionId) {
      setItems([]);
      return;
    }
    if (detail.data && detail.data.id === sessionId && !active.current) {
      const loaded = itemsFrom(detail.data);
      // Keep live timing (thinking duration) for messages streamed in this view.
      setItems((prev) =>
        loaded.map((it) => {
          if (it.kind !== "ai") return it;
          const old = prev.find((p) => p.kind === "ai" && p.m.id === it.m.id);
          return old && old.kind === "ai" && old.m.answerAt ? { kind: "ai", m: { ...it.m, startedAt: old.m.startedAt, answerAt: old.m.answerAt } } : it;
        }),
      );
      // a demo conversation is a snapshot: it never polls nor offers 停止
      setRemoteRunning(!demo && detail.data.state === "running");
    }
  }, [detail.data, sessionId, demo]);

  // Switching to another session aborts the local stream (the server keeps running it);
  // a session created by send() itself is already current and keeps streaming.
  useEffect(() => {
    if (sessionId === current.current) return;
    current.current = sessionId;
    active.current?.abort.abort();
    active.current = null;
    setError(null);
    setItems([]);
    setRemoteRunning(false);
  }, [sessionId]);
  useEffect(() => () => active.current?.abort.abort(), []);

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
   * Streams one run (POST messages or confirm). `prepare` adds the placeholders; when the request is rejected
   * before streaming (409 SESSION_BUSY, 503 MODEL_NOT_CONFIGURED…) the list goes back to how it was.
   */
  const streamRun = useCallback(
    async (sid: string, path: string, payload: unknown, prepare: (list: ChatItem[], placeholder: ChatItem) => ChatItem[]): Promise<boolean> => {
      const localId = `local-${Date.now()}`;
      const abort = new AbortController();
      active.current = { id: localId, abort };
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
        const res = await fetch(`/agent/sessions/${sid}/${path}`, {
          ...buildInit("POST", payload),
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          signal: abort.signal,
        });
        if (!res.ok || !res.body) throw await errorFromResponse(res);
        await readSse(
          res.body,
          (ev) => {
            const prevId = chain.id;
            chain = applyEvent(chain, ev, Date.now());
            if (ev.event === "done" || ev.event === "error") finished = true;
            if (ev.event === "tool_result") invalidateFor(ev.data);
            const next = chain;
            setItems((list) => list.map((it) => (it.kind === "ai" && it.m.id === prevId ? { kind: "ai", m: next } : it)));
          },
          abort.signal,
        );
      } catch (e) {
        if (!abort.signal.aborted) {
          setError(e);
          if (chain.id === localId) {
            accepted = false;
            const restore = before;
            if (restore) setItems(restore);
          } else {
            setItems((list) => list.map((it) => (it.kind === "ai" && it.m.id === chain.id && it.m.status === "running" ? { kind: "ai", m: { ...it.m, status: "error" } } : it)));
          }
          finished = true;
        }
      } finally {
        active.current = null;
        setRunning(false);
        qc.invalidateQueries({ queryKey: ["agent-sessions", projectId] });
        // Stream dropped without a final event: reload the session and follow it while it runs.
        if (!finished && current.current === sid) setRemoteRunning(true);
        qc.invalidateQueries({ queryKey: ["agent-session", sid] });
      }
      return accepted;
    },
    [projectId, qc, invalidateFor],
  );

  const send = useCallback(
    async (content: string): Promise<boolean> => {
      const text = content.trim();
      if (!text || active.current) return false;
      setError(null);
      let sid = current.current;
      try {
        if (!sid) {
          const s = await agentApi.post<AgentSession>("/sessions", { project_id: projectId, scope, title: text.replace(/\s+/g, " ").slice(0, 40) });
          sid = s.id;
          current.current = s.id;
          qc.invalidateQueries({ queryKey: ["agent-sessions", projectId] });
          onSessionCreated?.(s);
        }
      } catch (e) {
        setError(e);
        return false;
      }
      const userId = `u-${Date.now()}`;
      const payload = context ? { content: text, context } : { content: text };
      return streamRun(sid, "messages", payload, (list, ai) => [...list, { kind: "user", id: userId, content: text }, ai]);
    },
    [projectId, scope, context, qc, onSessionCreated, streamRun],
  );

  /** Re-ask the last question: its old answer (and any confirm runs after it) is replaced, not repeated. */
  const regenerate = useCallback(async (): Promise<boolean> => {
    const sid = current.current;
    if (!sid || active.current) return false;
    setError(null);
    return streamRun(sid, "messages", { regenerate: true }, (list, ai) => {
      const at = list.map((it) => it.kind).lastIndexOf("user");
      if (at < 0) return [...list, ai];
      return [...list.slice(0, at + 1), ai];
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
                kind: "ai",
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
      await streamRun(sid, "confirm", { tool_call_ids: ids, action }, (list, ai) => [...mark(list), ai]);
    },
    [qc, streamRun],
  );

  const stop = useCallback(async () => {
    if (demo) return;
    const sid = current.current;
    const a = active.current;
    if (a) {
      setItems((list) => list.map((it) => (it.kind === "ai" && it.m.status === "running" ? { kind: "ai", m: markStopped(it.m, Date.now()) } : it)));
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
    send,
    regenerate,
    confirm,
    stop,
  };
}
