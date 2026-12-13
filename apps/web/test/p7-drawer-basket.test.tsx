import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const shell = {
  projectId: "p1",
  scope: { corpus_id: "c2" },
  setScope: () => {},
  scopeInfo: { corpus: null, subcorpus: null, name: "Tatoeba" },
  assistantOpen: true,
  setAssistantOpen: () => {},
  assistantContext: null,
  setOpenSaved: () => {},
  setAssistantContext: () => {},
  openPalette: () => {},
  openKeys: () => {},
};
// a small page size keeps the basket test light (the real one is 200)
vi.mock("../src/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/api")>()), MAX_PAGE_SIZE: 4 }));
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell, useMainNarrow: () => false }));

import { EvidenceBasket, EvidenceProvider } from "../src/components/global/evidence";
import AssistantDrawer from "../src/features/assistant/AssistantDrawer";

const WAIT = { timeout: 10_000 };
const SLOW = 20_000;
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function mockFetch(handle: (method: string, path: string, q: URLSearchParams) => unknown) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    return json(handle(method, url.pathname, url.searchParams));
  });
  return calls;
}

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;

function renderAt(path: string, node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("助手抽屉", () => {
  it("历史列出最近 10 个对话，点开一个，再从全部对话打开它", async () => {
    const session = (i: number) => ({ id: `s${i}`, project_id: "p1", owner_id: "u1", title: `对话 ${i}`, scope: { corpus_id: "c1" }, state: "idle", created_at: "", updated_at: `2026-12-${String(i).padStart(2, "0")}T08:00:00Z`, message_count: 2 });
    const all = Array.from({ length: 12 }, (_, i) => session(i + 1));
    mockFetch((_m, path) => {
      if (path === "/agent/health") return { ok: true, model_id: "m" };
      if (path === "/agent/sessions") return { items: all, total: 12 };
      if (path.startsWith("/agent/sessions/")) return { ...all.find((s) => path.endsWith(`/${s.id}`)), messages: [] };
      return { items: [], total: 0 };
    });
    renderAt(
      "/p/p1/search",
      <Routes>
        <Route path="/p/:projectId/search" element={<AssistantDrawer onClose={() => {}} />} />
        <Route path="/p/:projectId/assistant/:sessionId" element={<Where />} />
      </Routes>,
    );
    fireEvent.click(screen.getByRole("button", { name: "历史" }));
    const items = await waitFor(() => {
      const found = screen.getAllByRole("menuitem");
      expect(found).toHaveLength(10);
      return found;
    }, WAIT);
    expect(items[0].textContent).toContain("对话 12");
    expect(items[9].textContent).toContain("对话 3");
    fireEvent.click(items[1]);
    await waitFor(() => expect(localStorage.getItem("drawer-session:p1")).toBe(JSON.stringify("s11")), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "全部对话" }));
    expect((await screen.findByTestId("where", {}, WAIT)).textContent).toBe("/p/p1/assistant/s11");
  }, SLOW);
});

describe("evidence basket", () => {
  const item = (i: number, mine: boolean) => ({
    id: `e${i}`,
    project_id: "p1",
    kind: "text",
    ref: {},
    text: `证据 ${i}`,
    source: "笔记",
    note: null,
    created_by: mine ? "me" : "other",
    created_at: "",
  });

  it("shows 显示 n / 共 N, loads the next page and clears only the user's own items", async () => {
    const all = Array.from({ length: 6 }, (_, i) => item(i, i % 2 === 0));
    const calls = mockFetch((method, path, q) => {
      if (path === "/api/projects/p1/evidence" && method === "GET") {
        const page = Number(q.get("page") ?? 1);
        return { items: all.slice((page - 1) * 4, page * 4), total: all.length };
      }
      if (path === "/api/projects/p1/evidence" && method === "DELETE") return { deleted: 3 };
      return {};
    });
    renderAt(
      "/p/p1/search",
      <EvidenceProvider projectId="p1">
        <EvidenceBasket projectId="p1" open onToggle={() => {}} />
      </EvidenceProvider>,
    );
    expect(await screen.findByText("显示 4 / 共 6", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText("6 条", {}, WAIT)).toBeTruthy();
    expect(calls).toContain("GET /api/projects/p1/evidence?page=2&page_size=4");
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清空我钉的" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清空我钉的" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/projects/p1/evidence?mine=true"), WAIT);
    // one request for the whole clear, never item by item
    expect(calls.some((c) => c.startsWith("DELETE /api/evidence/"))).toBe(false);
  }, SLOW);
});
