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
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell, useMainNarrow: () => false }));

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
