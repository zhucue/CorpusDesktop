import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { Fragment } from "react";
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ApiError, errorText, type AgentSession, type AgentSessionDetail } from "../src/api";
import { pageKey } from "../src/components/shell/shell";
import AssistantPanel from "../src/features/assistant/AssistantPanel";
import { useAgentChat, useSessions, type ChatItem } from "../src/features/assistant/useAgentChat";

// jsdom has no scrolling
Element.prototype.scrollTo = () => {};

const at = "2026-12-01T00:00:00Z";
const detail = (id: string, question: string, answer: string): AgentSessionDetail => ({
  id,
  project_id: "p1",
  owner_id: "u1",
  title: question,
  scope: null,
  state: "idle",
  created_at: at,
  updated_at: at,
  message_count: 2,
  messages: [
    { id: `${id}-q`, role: "user", content: question, parts: [], tool_calls: [], created_at: at },
    { id: `${id}-a`, role: "assistant", content: answer, parts: [{ type: "text", text: answer }], tool_calls: [], created_at: at },
  ],
});
const sessions: Record<string, AgentSessionDetail> = { s1: detail("s1", "问题 A", "回答 A"), s2: detail("s2", "问题 B", "回答 B") };
const shown = (items: ChatItem[]) => items.map((it) => (it.kind === "user" ? it.content : it.m.id));
const A = ["问题 A", "s1-a"];
const B = ["问题 B", "s2-a"];

describe("B27 switching conversations A → B → A", () => {
  for (const demo of [false, true]) {
    it(`${demo ? "demo visitor" : "member"}: A shows its messages again from the cache and after the refetch`, async () => {
      const base = demo ? "/agent/demo/sessions/" : "/agent/sessions/";
      const gets: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), "http://x").pathname;
        gets.push(path);
        const s = path.startsWith(base) ? sessions[path.slice(base.length)] : undefined;
        return new Response(JSON.stringify(s ?? { error: { code: "NOT_FOUND", message: path } }), {
          status: s ? 200 : 404,
          headers: { "Content-Type": "application/json" },
        });
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result, rerender } = renderHook(({ sid }: { sid: string }) => useAgentChat({ projectId: "p1", sessionId: sid, scope: null, demo }), {
        initialProps: { sid: "s1" },
        wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
      });
      await waitFor(() => expect(shown(result.current.items)).toEqual(A));

      rerender({ sid: "s2" });
      await waitFor(() => expect(shown(result.current.items)).toEqual(B));

      rerender({ sid: "s1" });
      // A is cached: it shows at once, and the background refetch (same JSON) leaves it in place.
      expect(shown(result.current.items)).toEqual(A);
      const key = [demo ? "agent-demo-session" : "agent-session", "s1"];
      await waitFor(() => {
        expect(gets.filter((p) => p === `${base}s1`)).toHaveLength(2);
        expect(client.getQueryState(key)?.fetchStatus).toBe("idle");
      });
      expect(shown(result.current.items)).toEqual(A);
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBeNull();
    });
  }
});

describe("A read before, then refused (404) when the reader comes back", () => {
  for (const demo of [false, true]) {
    it(`${demo ? "demo visitor" : "member"}: none of A's cached messages show next to the error, and the cache drops them`, async () => {
      const base = demo ? "/agent/demo/sessions/" : "/agent/sessions/";
      let removed = false;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), "http://x").pathname;
        const id = path.startsWith(base) ? path.slice(base.length) : "";
        const s = id === "s1" && removed ? undefined : sessions[id];
        return new Response(JSON.stringify(s ?? { error: { code: "NOT_FOUND", message: "会话不存在" } }), {
          status: s ? 200 : 404,
          headers: { "Content-Type": "application/json" },
        });
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result, rerender } = renderHook(({ sid }: { sid: string }) => useAgentChat({ projectId: "p1", sessionId: sid, scope: null, demo }), {
        initialProps: { sid: "s1" },
        wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
      });
      await waitFor(() => expect(shown(result.current.items)).toEqual(A));
      rerender({ sid: "s2" });
      await waitFor(() => expect(shown(result.current.items)).toEqual(B));

      // A is deleted or taken out of the demo while the reader is on B
      removed = true;
      rerender({ sid: "s1" });
      await waitFor(() => expect((result.current.loadError as ApiError | null)?.status).toBe(404));
      expect(result.current.items).toEqual([]);
      expect(result.current.running).toBe(false);
      const key = [demo ? "agent-demo-session" : "agent-session", "s1"];
      expect(client.getQueryData(key)).toBeUndefined();

      // coming back again shows nothing of A, not even before the next refused read
      rerender({ sid: "s2" });
      await waitFor(() => expect(shown(result.current.items)).toEqual(B));
      rerender({ sid: "s1" });
      expect(result.current.items).toEqual([]);
      await waitFor(() => expect(client.getQueryState(key)?.fetchStatus).toBe("idle"));
      expect(result.current.items).toEqual([]);
      expect((result.current.loadError as ApiError | null)?.status).toBe(404);
    });
  }
});

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

describe("regenerate names the reply it replaces", () => {
  it("sends the reply's id; when another window added messages (409) the list stays and the reason shows", async () => {
    const posts: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://x").pathname;
      if (init?.method === "POST" && path === "/agent/sessions/s1/messages") {
        posts.push(JSON.parse(String(init.body)));
        return json({ error: { code: "CONVERSATION_CHANGED", message: "对话已有新消息，未重新生成" } }, 409);
      }
      if (path === "/agent/sessions/s1") return json(sessions.s1);
      return json({ error: { code: "NOT_FOUND", message: path } }, 404);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAgentChat({ projectId: "p1", sessionId: "s1", scope: null }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(shown(result.current.items)).toEqual(A));
    let accepted = true;
    await act(async () => {
      accepted = await result.current.regenerate("s1-a");
    });
    expect(accepted).toBe(false);
    expect(posts).toEqual([{ regenerate: true, message_id: "s1-a" }]);
    expect(shown(result.current.items)).toEqual(A);
    expect(errorText(result.current.error)).toBe("对话已有新消息，未重新生成");
  });
});

/** The assistant page as the shell mounts it (one panel across conversations, the list beside it); the project comes
 * from the address. */
function Page() {
  const { projectId = "", sessionId } = useParams();
  const navigate = useNavigate();
  useSessions(projectId);
  return (
    <AssistantPanel
      projectId={projectId}
      sessionId={sessionId ?? null}
      onSessionCreated={(s) => navigate(`/p/${projectId}/assistant/${s.id}`, { replace: true })}
      scope={null}
    />
  );
}
/** Links to B, to a new conversation and to another page (the assistant unmounts), and the address shown. */
function Shell({ project }: { project: string }) {
  const loc = useLocation();
  return (
    <>
      <Link to={`/p/${project}/assistant/s2`}>打开 B</Link>
      <Link to={`/p/${project}/assistant/s9`}>打开新对话</Link>
      <Link to={`/p/${project}/assistant`}>新对话</Link>
      <Link to={`/p/${project}/search`}>检索页</Link>
      <output data-testid="path">{loc.pathname}</output>
      <Fragment key={pageKey(loc.pathname)}>
        <Routes>
          <Route path="/p/:projectId/assistant" element={<Page />} />
          <Route path="/p/:projectId/assistant/:sessionId" element={<Page />} />
          <Route path="/p/:projectId/search" element={<p>检索</p>} />
        </Routes>
      </Fragment>
    </>
  );
}

/** An SSE response the test writes to; `cancelled` once the reader stops reading. */
function sseStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
    cancel: () => {
      state.cancelled = true;
    },
  });
  return {
    state,
    response: () => new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    push: (event: string, data: unknown) => controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    end: () => controller.close(),
  };
}

const s9: AgentSession = { id: "s9", project_id: "p1", owner_id: "u1", title: "新对话的问题", scope: null, state: "running", created_at: at, updated_at: at, message_count: 2 };
const listedB: AgentSession = { id: "s2", project_id: "p1", owner_id: "u1", title: "问题 B", scope: null, state: "idle", created_at: at, updated_at: at, message_count: 2 };

/**
 * The assistant page for `project` with a fake agent service: each POST /agent/sessions (a first question) waits for
 * the next `answer` (or `fail`: no answer at all); B (s2) and the new conversation (s9, once created) can be read.
 */
function newConversationPage(project: string, start = `/p/${project}/assistant`) {
  const waiting: { resolve: (r: Response) => void; reject: (e: unknown) => void }[] = [];
  const settled: ((w: (typeof waiting)[number]) => void)[] = [];
  const settle = (how: (w: (typeof waiting)[number]) => void) => {
    const w = waiting.shift();
    if (w) how(w);
    else settled.push(how);
  };
  const answer = (r: Response) => settle((w) => w.resolve(r));
  const fail = (e: unknown) => settle((w) => w.reject(e));
  const posts: { path: string; body: unknown }[] = [];
  const state = { s9: null as AgentSessionDetail | null, s9Reads: 0, lists: 0 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname;
    const method = init?.method ?? "GET";
    if (method === "POST") posts.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === "/agent/health") return json({ ok: true, model_id: "m" });
    if (path === "/agent/sessions" && method === "POST") {
      return new Promise<Response>((resolve, reject) => {
        const w = { resolve, reject };
        const how = settled.shift();
        if (how) how(w);
        else waiting.push(w);
      });
    }
    if (path === "/agent/sessions") {
      state.lists += 1;
      return json({ items: state.s9 ? [s9, listedB] : [listedB], total: state.s9 ? 2 : 1 });
    }
    if (path === "/agent/sessions/s2") return json(sessions.s2);
    if (path === "/agent/sessions/s9" && state.s9) {
      state.s9Reads += 1;
      return json(state.s9);
    }
    return json({ error: { code: "NOT_FOUND", message: "会话不存在" } }, 404);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[start]}>
          <Shell project={project} />
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
  const box = () => screen.getByLabelText("向助手提问") as HTMLTextAreaElement;
  const ask = async (text: string) => {
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.keyDown(box(), { key: "Enter" });
  };
  const log = () => document.querySelector(".chat-log")!;
  const path = () => screen.getByTestId("path").textContent;
  return { answer, fail, posts, state, box, ask, log, path };
}

const refusal = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const firstQuestion = (s9Detail: AgentSessionDetail) => ({ ...s9Detail, messages: s9Detail.messages.slice(0, 1) });
const s9Running: AgentSessionDetail = {
  ...s9,
  messages: [
    { id: "s9-q", role: "user", content: "新对话的问题", parts: [], tool_calls: [], created_at: at },
    { id: "s9-a", role: "assistant", content: "", parts: [], tool_calls: [], created_at: at },
  ],
};

describe("a new conversation starts with its first question in one request", () => {
  it("the composer stays locked until the stream ends: a second send does not start a second conversation (复核 #6)", async () => {
    const page = newConversationPage("p6");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    expect(page.posts[0]).toEqual({ path: "/agent/sessions", body: { project_id: "p6", scope: null, content: "新对话的问题" } });
    // the creation is still pending: Enter again, with another question, sends nothing
    await page.ask("第二个问题");
    fireEvent.keyDown(page.box(), { key: "Enter" });
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    expect(page.posts).toHaveLength(1);

    const stream = sseStream();
    page.answer(stream.response());
    stream.push("session", s9);
    stream.push("start", { message_id: "s9-a" });
    await waitFor(() => expect(page.path()).toBe("/p/p6/assistant/s9"));
    expect(page.posts).toHaveLength(1);
    const answered = { ...s9Running.messages[1], content: "回答。", parts: [{ type: "text" as const, text: "回答。" }] };
    page.state.s9 = { ...s9Running, state: "idle", messages: [s9Running.messages[0], answered] };
    stream.push("text", { delta: "回答。", part: 0 });
    stream.push("done", { message: answered });
    stream.end();
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeTruthy());
    expect([...page.log().querySelectorAll(".msg-user")].map((e) => e.textContent)).toEqual(["新对话的问题"]);
    expect(page.log().textContent).toContain("回答。");
    expect(page.posts).toHaveLength(1);
    // the second question is still in the box
    expect(page.box().value).toBe("第二个问题");
  });

  it("leaving the page mid-start: no navigation later, the stream is not read, and the server's turn goes on (复核 #3)", async () => {
    const page = newConversationPage("p3");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "检索页" }));
    expect(await screen.findByText("检索")).toBeTruthy();

    const stream = sseStream();
    page.state.s9 = s9Running;
    page.answer(stream.response());
    stream.push("session", s9);
    await waitFor(() => expect(stream.state.cancelled).toBe(true));
    await act(async () => {});
    expect(page.path()).toBe("/p/p3/search");
    expect(page.posts.map((p) => p.path)).toEqual(["/agent/sessions"]);
  });

  it("creation fails while the user is on B with a draft: B keeps its draft and messages, the refusal is dropped and the list refreshed (复核 #3, #4)", async () => {
    const page = newConversationPage("p4");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "打开 B" }));
    expect(await screen.findByText("回答 B")).toBeTruthy();
    await waitFor(() => expect(page.box().disabled).toBe(false));
    fireEvent.change(page.box(), { target: { value: "B 的草稿" } });
    const lists = page.state.lists;

    page.answer(refusal(500, "INTERNAL", "服务内部错误"));
    await waitFor(() => expect(page.state.lists).toBeGreaterThan(lists));
    await act(async () => {});
    expect(page.path()).toBe("/p/p4/assistant/s2");
    expect(page.box().value).toBe("B 的草稿");
    expect([...page.log().querySelectorAll(".msg-user")].map((e) => e.textContent)).toEqual(["问题 B"]);
    expect(document.body.textContent).not.toContain("服务内部错误");
    // nor does the new conversation get it back later
    fireEvent.click(screen.getByRole("link", { name: "新对话" }));
    await waitFor(() => expect(page.path()).toBe("/p/p4/assistant"));
    expect(page.box().value).toBe("B 的草稿");
    expect(document.body.textContent).not.toContain("服务内部错误");
  });

  it("left for B and back to the new conversation before the refusal: the question comes back with the reason (复核 #4, 第三轮 #5)", async () => {
    const page = newConversationPage("p8");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "打开 B" }));
    expect(await screen.findByText("回答 B")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "新对话" }));
    await waitFor(() => expect(page.path()).toBe("/p/p8/assistant"));

    page.answer(refusal(429, "TOO_MANY_RUNS", "已有 2 个对话在运行，请等待完成或停止后再试"));
    expect(await screen.findByText("已有 2 个对话在运行，请等待完成或停止后再试")).toBeTruthy();
    expect(page.box().value).toBe("新对话的问题");
    expect(page.log().querySelectorAll(".msg-user")).toHaveLength(0);
  });

  it("a rejection that comes back after the user left the page touches nothing: no conversation, no question, no error (复核 #4)", async () => {
    const page = newConversationPage("p5");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "检索页" }));
    expect(await screen.findByText("检索")).toBeTruthy();
    page.answer(refusal(429, "TOO_MANY_RUNS", "已有 2 个对话在运行，请等待完成或停止后再试"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    fireEvent.click(screen.getByRole("link", { name: "新对话" }));
    await waitFor(() => expect(page.path()).toBe("/p/p5/assistant"));
    await waitFor(() => expect(page.box().disabled).toBe(false));
    expect(page.box().value).toBe("");
    expect(document.body.textContent).not.toContain("已有 2 个对话在运行");
  });

  for (const [name, broken] of [
    ["an empty body", (page: ReturnType<typeof newConversationPage>) => page.answer(new Response("", { status: 200, headers: { "Content-Type": "text/event-stream" } }))],
    [
      "a first event cut off",
      (page: ReturnType<typeof newConversationPage>) =>
        page.answer(new Response('event: session\ndata: {"id":"s9","project_id":"p1","ti', { status: 200, headers: { "Content-Type": "text/event-stream" } })),
    ],
    ["no answer at all (network down before the headers)", (page: ReturnType<typeof newConversationPage>) => page.fail(new TypeError("Failed to fetch"))],
  ] as const) {
    it(`a first question whose result is unknown (${name}): the local copies go, the broken connection shows above the composer, the next question starts the list (第三轮 #4, 第四轮 #2 #3)`, async () => {
      const project = `p9-${name.length}`;
      const page = newConversationPage(project);
      await page.ask("新对话的问题");
      await waitFor(() => expect(page.posts).toHaveLength(1));
      const lists = page.state.lists;
      broken(page);
      expect(await screen.findByText("连接中断，发送结果未确认，请在对话列表中查看")).toBeTruthy();
      await waitFor(() => expect(page.state.lists).toBeGreaterThan(lists));
      expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
      // no question or failed reply left behind, so no 重新生成 that could not run; the question is not put back
      expect(page.log().querySelectorAll(".msg-user, .msg-ai")).toHaveLength(0);
      expect(screen.queryByRole("button", { name: /重新生成/ })).toBeNull();
      expect(page.box().value).toBe("");
      expect(page.path()).toBe(`/p/${project}/assistant`);
      await act(async () => {});
      expect(page.posts).toHaveLength(1);

      // the next question starts a conversation of its own, shown from that question
      await page.ask("第二个问题");
      await waitFor(() => expect(page.posts).toHaveLength(2));
      expect(page.posts[1].body).toEqual({ project_id: project, scope: null, content: "第二个问题" });
      const stream = sseStream();
      page.state.s9 = {
        ...s9,
        project_id: project,
        title: "第二个问题",
        state: "idle",
        messages: [
          { id: "s9-q", role: "user", content: "第二个问题", parts: [], tool_calls: [], created_at: at },
          { id: "s9-a", role: "assistant", content: "第二个回答。", parts: [{ type: "text", text: "第二个回答。" }], tool_calls: [], created_at: at },
        ],
      };
      page.answer(stream.response());
      stream.push("session", { ...s9, project_id: project, title: "第二个问题" });
      stream.push("start", { message_id: "s9-a" });
      stream.push("text", { delta: "第二个回答。", part: 0 });
      stream.push("done", { message: { id: "s9-a", role: "assistant", content: "第二个回答。", parts: [{ type: "text", text: "第二个回答。" }], tool_calls: [], created_at: at } });
      stream.end();
      await waitFor(() => expect(page.path()).toBe(`/p/${project}/assistant/s9`));
      await waitFor(() => expect(page.log().textContent).toContain("第二个回答。"));
      expect([...page.log().querySelectorAll(".msg-user")].map((e) => e.textContent)).toEqual(["第二个问题"]);
      expect(page.log().querySelectorAll(".msg-ai")).toHaveLength(1);
      expect(screen.queryByText("连接中断，发送结果未确认，请在对话列表中查看")).toBeNull();
    });
  }

  it("an explicit refusal (HTTP 429) still puts the question back, unlike a lost connection (第四轮 #3)", async () => {
    const page = newConversationPage("p10");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    page.answer(refusal(429, "LLM_QUOTA_EXCEEDED", "本月模型用量已达上限（1000 token），请联系管理员"));
    expect(await screen.findByText("本月模型用量已达上限（1000 token），请联系管理员")).toBeTruthy();
    expect(page.box().value).toBe("新对话的问题");
    expect(page.log().querySelectorAll(".msg-user, .msg-ai")).toHaveLength(0);
  });

  it("opening the new conversation right after leaving it shows the turn running and follows it to the answer (复核 #5)", async () => {
    const page = newConversationPage("p7");
    await page.ask("新对话的问题");
    await waitFor(() => expect(page.posts).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "打开 B" }));
    expect(await screen.findByText("回答 B")).toBeTruthy();

    // the server stored the turn with the conversation and answered; this view no longer reads it
    const stream = sseStream();
    page.state.s9 = s9Running;
    page.answer(stream.response());
    stream.push("session", s9);
    await waitFor(() => expect(stream.state.cancelled).toBe(true));
    expect(page.path()).toBe("/p/p7/assistant/s2");

    fireEvent.click(screen.getByRole("link", { name: "打开新对话" }));
    await waitFor(() => expect([...page.log().querySelectorAll(".msg-user")].map((e) => e.textContent)).toEqual(["新对话的问题"]));
    expect(screen.getByRole("button", { name: "停止" })).toBeTruthy();
    // the run ends on the server: the poll brings the answer
    const reads = page.state.s9Reads;
    page.state.s9 = {
      ...s9Running,
      state: "idle",
      messages: [s9Running.messages[0], { ...s9Running.messages[1], content: "后台的回答。", parts: [{ type: "text", text: "后台的回答。" }] }],
    };
    await waitFor(() => expect(page.log().textContent).toContain("后台的回答。"), { timeout: 6000 });
    expect(page.state.s9Reads).toBeGreaterThan(reads);
    expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();
    expect(firstQuestion(page.state.s9).messages).toHaveLength(1);
  }, 15_000);
});
