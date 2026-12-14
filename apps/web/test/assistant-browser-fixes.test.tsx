import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { Fragment, useState } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantContext } from "../src/components/shell/shell";

const shell = {
  projectId: "p1",
  scope: { corpus_id: "c2" } as { corpus_id: string } | null,
  setScope: () => {},
  scopeInfo: { corpus: null, subcorpus: null, name: "UD 英文 EWT" },
  assistantOpen: true,
  setAssistantOpen: () => {},
  assistantContext: null as AssistantContext | null,
  setOpenSaved: () => {},
  setAssistantContext: () => {},
  openPalette: () => {},
  openKeys: () => {},
};
vi.mock("../src/components/shell/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/components/shell/shell")>()),
  useShell: () => shell,
  useOptionalShell: () => shell,
}));

import { pageKey } from "../src/components/shell/shell";
import AssistantDrawer from "../src/features/assistant/AssistantDrawer";
import AssistantPanel from "../src/features/assistant/AssistantPanel";

// jsdom has no scrolling
Element.prototype.scrollTo = () => {};

const WAIT = { timeout: 10_000 };
const SLOW = 20_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.assistantContext = null;
  shell.scope = { corpus_id: "c2" };
  shell.projectId = "p1";
});

function wrap(path: string, node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

/** The assistant page as the shell mounts it: a new conversation navigates to its URL, keyed like AppShell. */
function Page() {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  return (
    <AssistantPanel
      projectId="p1"
      sessionId={sessionId ?? null}
      onSessionCreated={(s) => navigate(`/p/p1/assistant/${s.id}`, { replace: true })}
      scope={{ corpus_id: "c2" }}
    />
  );
}
function Shell() {
  const loc = useLocation();
  return (
    <Fragment key={pageKey(loc.pathname)}>
      <Routes>
        <Route path="/p/:projectId/assistant" element={<Page />} />
        <Route path="/p/:projectId/assistant/:sessionId" element={<Page />} />
      </Routes>
    </Fragment>
  );
}

describe("B15 concurrent run limit", () => {
  it("keeps the page when a new conversation gets its URL", () => {
    expect(pageKey("/p/p1/assistant/s9")).toBe("/p/p1/assistant");
    expect(pageKey("/p/p1/assistant")).toBe("/p/p1/assistant");
    expect(pageKey("/p/p1/corpora/c1")).toBe("/p/p1/corpora/c1");
  });

  it(
    "shows the backend message, keeps the question, and sends again once another run stopped",
    async () => {
      const session = { id: "s9", project_id: "p1", owner_id: "u1", title: "比较", scope: { corpus_id: "c2" }, state: "running", created_at: "", updated_at: "", message_count: 2 };
      let limited = true;
      const posts: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://x");
        const method = init?.method ?? "GET";
        if (method === "POST") posts.push(url.pathname);
        if (url.pathname === "/agent/health") return json({ ok: true, model_id: "m" });
        // a new conversation starts with its first question in one request; a refusal creates nothing
        if (url.pathname === "/agent/sessions" && method === "POST") {
          if (limited) return json({ error: { code: "TOO_MANY_RUNS", message: "已有 2 个对话在运行，请等待完成或停止后再试" } }, 429);
          const done = { message: { id: "m1", role: "assistant", content: "好的", parts: [{ type: "text", text: "好的" }], tool_calls: [], created_at: "2026-11-07T00:00:00Z" } };
          return new Response(`event: session\ndata: ${JSON.stringify(session)}\n\nevent: start\ndata: {"message_id":"m1"}\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (url.pathname === "/agent/sessions") return json({ items: limited ? [] : [session], total: limited ? 0 : 1 });
        if (url.pathname === "/agent/sessions/s9") return json({ ...session, messages: [] });
        return json({});
      });
      wrap("/p/p1/assistant", <Shell />);
      const box = (await screen.findByLabelText("向助手提问", {}, WAIT)) as HTMLTextAreaElement;
      await waitFor(() => expect(box.disabled).toBe(false), WAIT);
      fireEvent.change(box, { target: { value: "比较 big 和 large 的用法" } });
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      expect(await screen.findByText("已有 2 个对话在运行，请等待完成或停止后再试", {}, WAIT)).toBeTruthy();
      const after = screen.getByLabelText("向助手提问") as HTMLTextAreaElement;
      expect(after.value).toBe("比较 big 和 large 的用法");
      expect(posts).toEqual(["/agent/sessions"]);

      limited = false;
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      expect(await screen.findByText("好的", {}, WAIT)).toBeTruthy();
      expect(posts).toEqual(["/agent/sessions", "/agent/sessions"]);
      expect(screen.queryByText("已有 2 个对话在运行，请等待完成或停止后再试")).toBeNull();
    },
    SLOW,
  );
});

describe("the drawer asks on the range of the page", () => {
  it(
    "each answer names its own range; the input names that of the page",
    async () => {
      localStorage.setItem("drawer-session:p1", JSON.stringify("s1"));
      const session = { id: "s1", project_id: "p1", owner_id: "u1", title: "翻译", scope: { corpus_id: "c1" }, state: "idle", created_at: "", updated_at: "", message_count: 2 };
      const asked: unknown[] = [];
      const messages: unknown[] = [
        { id: "m1", role: "user", content: "翻译有多少", parts: [], tool_calls: [], created_at: "", scope: { corpus_id: "c1" } },
        { id: "m2", role: "assistant", content: "84 处", parts: [{ type: "text", text: "84 处" }], tool_calls: [], created_at: "", scope: { corpus_id: "c1" } },
      ];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), "http://x").pathname;
        if (path === "/api/corpora")
          return json({
            items: [
              { id: "c1", name: "Tatoeba 中文侧" },
              { id: "c2", name: "UD 英文 EWT" },
            ],
            total: 2,
          });
        if (path === "/api/projects/p1/subcorpora") return json({ items: [], total: 0 });
        if (path === "/agent/health") return json({ ok: true, model_id: "m" });
        if (path === "/agent/sessions") return json({ items: [session], total: 1 });
        if (path === "/agent/sessions/s1")
          return json({ ...session, messages });
        if (path === "/agent/sessions/s1/messages") {
          asked.push(JSON.parse(String(init?.body)));
          const message = { id: "m4", role: "assistant", content: "3 处", parts: [{ type: "text", text: "3 处" }], tool_calls: [], created_at: "", scope: { corpus_id: "c2" } };
          messages.push({ ...message, id: "m3", role: "user", content: "translate 呢", parts: [] }, message);
          return new Response(`event: start\ndata: {"message_id":"m4"}\n\nevent: done\ndata: ${JSON.stringify({ message })}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
        }
        return json({});
      });
      // the search page still holds the old Tatoeba search; the breadcrumb already set EWT
      shell.assistantContext = { label: "当前检索 · 84 命中", scope: { corpus_id: "c1" }, search: { definition: { query: "翻译", scope: { corpus_id: "c1" } }, search_id: "x1", index_version: "v1" } };
      shell.scope = { corpus_id: "c2" };
      wrap("/p/p1/search", <AssistantDrawer onClose={() => {}} />);
      const ranges = () => [...document.querySelectorAll(".msg-range")].map((r) => r.textContent);
      await waitFor(() => expect(ranges()).toEqual(["Tatoeba 中文侧 · 不限子库"]), WAIT);
      expect(document.querySelector(".composer-bar .pill")?.textContent).toBe("UD 英文 EWT · 不限子库");
      expect(screen.queryByText(/会话范围|当前页面：|按当前范围新对话/)).toBeNull();

      fireEvent.change(screen.getByLabelText("向助手提问"), { target: { value: "translate 呢" } });
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      expect(await screen.findByText("3 处", {}, WAIT)).toBeTruthy();
      expect(asked).toMatchObject([{ content: "translate 呢", scope: { corpus_id: "c2" } }]);
      expect(ranges()).toEqual(["Tatoeba 中文侧 · 不限子库", "UD 英文 EWT · 不限子库"]);
    },
    SLOW,
  );
});

describe("the drawer on the page of a corpus or a layer", () => {
  it.each(["/p/p1/corpora/c1", "/p/p1/annotate?layer=l1"])("asks about that corpus, not the one searched last: %s", async (path) => {
    const corpora = [
      { id: "c1", name: "Tatoeba 中文侧", status: "ready" },
      { id: "c2", name: "UD 英文 EWT", status: "ready" },
    ];
    const answers: Record<string, unknown> = { "/api/corpora": { items: corpora, total: 2 }, "/api/projects/p1/layers": { items: [{ id: "l1", corpus_id: "c1", status: "ready" }], total: 1 }, "/agent/health": { ok: true, model_id: "m" } };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => json(answers[new URL(String(input), "http://x").pathname] ?? { items: [], total: 0 }));
    wrap(path, <AssistantDrawer onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector(".composer-bar .pill")?.textContent).toBe("Tatoeba 中文侧 · 不限子库"), WAIT);
  }, SLOW);
});

describe("the drawer kept open while switching project (第四轮 #1)", () => {
  /** The shell's project, switched from A to B by a button while the drawer stays open. */
  function ProjectSwitch() {
    const [project, setProject] = useState("pA");
    shell.projectId = project;
    return (
      <>
        <button type="button" onClick={() => setProject("pB")}>
          切到项目 B
        </button>
        <AssistantDrawer onClose={() => {}} />
      </>
    );
  }
  const stream = (session: Record<string, unknown>, answer: string) =>
    new Response(
      [
        `event: session\ndata: ${JSON.stringify(session)}\n\n`,
        `event: start\ndata: {"message_id":"${session.id}-a"}\n\n`,
        `event: done\ndata: ${JSON.stringify({ message: { id: `${session.id}-a`, role: "assistant", content: answer, parts: [{ type: "text", text: answer }], tool_calls: [], created_at: "2026-12-06T00:00:00Z" } })}\n\n`,
      ].join(""),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  const conversation = (id: string, project: string) => ({ id, project_id: project, owner_id: "u1", title: "", scope: { corpus_id: "c2" }, state: "running", created_at: "", updated_at: "", message_count: 2 });

  for (const outcome of ["refused", "accepted"] as const) {
    it(
      `A's first question ${outcome} after B is open: B's input, error and next question are B's own`,
      async () => {
        let answerA: (r: Response) => void = () => {};
        const posts: { path: string; body: { project_id?: string } }[] = [];
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input), "http://x");
          const method = init?.method ?? "GET";
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          if (method === "POST") posts.push({ path: url.pathname, body });
          if (url.pathname.startsWith("/api/")) return json({ items: [], total: 0 });
          if (url.pathname === "/agent/health") return json({ ok: true, model_id: "m" });
          if (url.pathname === "/agent/sessions" && method === "POST") {
            if (body.project_id === "pA") return new Promise<Response>((resolve) => (answerA = resolve));
            return stream(conversation("sB", "pB"), "B 的回答。");
          }
          if (url.pathname === "/agent/sessions") return json({ items: [], total: 0 });
          if (url.pathname === "/agent/sessions/sB") return json({ ...conversation("sB", "pB"), state: "idle", messages: [] });
          return json({ error: { code: "NOT_FOUND", message: "会话不存在" } }, 404);
        });
        wrap("/p/pA/search", <ProjectSwitch />);
        let box = (await screen.findByLabelText("向助手提问", {}, WAIT)) as HTMLTextAreaElement;
        await waitFor(() => expect(box.disabled).toBe(false), WAIT);
        fireEvent.change(box, { target: { value: "A 的问题" } });
        fireEvent.keyDown(box, { key: "Enter" });
        await waitFor(() => expect(posts.map((p) => p.body.project_id)).toEqual(["pA"]), WAIT);

        fireEvent.click(screen.getByRole("button", { name: "切到项目 B" }));
        await waitFor(() => {
          box = screen.getByLabelText("向助手提问") as HTMLTextAreaElement;
          expect(box.disabled).toBe(false);
          expect(box.value).toBe("");
        }, WAIT);
        fireEvent.change(box, { target: { value: "B 的草稿" } });

        answerA(
          outcome === "refused"
            ? json({ error: { code: "TOO_MANY_RUNS", message: "已有 2 个对话在运行，请等待完成或停止后再试" } }, 429)
            : stream(conversation("sA", "pA"), "A 的回答。"),
        );
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(box.value).toBe("B 的草稿");
        expect(document.body.textContent).not.toContain("已有 2 个对话在运行");
        expect(document.body.textContent).not.toContain("A 的问题");
        expect(document.body.textContent).not.toContain("A 的回答。");
        expect(localStorage.getItem("drawer-session:pB")).toBeNull();

        // B's next question starts B's own conversation
        fireEvent.keyDown(box, { key: "Enter" });
        await waitFor(() => expect(posts).toHaveLength(2), WAIT);
        expect(posts[1].path).toBe("/agent/sessions");
        expect(posts[1].body.project_id).toBe("pB");
        expect(await screen.findByText("B 的回答。", {}, WAIT)).toBeTruthy();
        expect(JSON.parse(localStorage.getItem("drawer-session:pB")!)).toBe("sB");
        expect(localStorage.getItem("drawer-session:pA")).toBeNull();
      },
      SLOW,
    );
  }
});
