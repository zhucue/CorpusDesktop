import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

// The real shell and breadcrumb; only the page header around them is reduced (no bar measuring in jsdom).
vi.mock("../src/components/shell/AppShell", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/components/shell/AppShell")>();
  const { ScopeCrumbs } = await import("../src/components/shell/ScopeMenu");
  return {
    ...real,
    PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
      <header>
        <h1>{title}</h1>
        <ScopeCrumbs />
        {actions}
      </header>
    ),
  };
});

import { ShellProvider } from "../src/components/shell/shell";
import { searchHref } from "../src/features/search/links";
import Search from "../src/features/search/Search";
import { resetScopeStore, setProjectScope } from "../src/lib/scope";
import { ran } from "./searchMock";

const CORPUS = { id: "c1", project_id: "p1", name: "作文", language: "zh", parallel: false, status: "ready", index_version: "v1", stats: { documents: 2, sentences: 5, tokens: 20 }, meta: {} };

afterEach(() => {
  vi.restoreAllMocks();
  resetScopeStore();
});

function mockApi() {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, body });
    const p = url.pathname;
    if (p === "/api/corpora") return json({ items: [CORPUS], total: 1 });
    if (p === "/api/projects") return json({ items: [{ id: "p1", name: "论文", role: "owner" }], total: 1 });
    if (p === "/api/projects/p1") return json({ id: "p1", name: "论文", role: "owner" });
    if (p === "/api/projects/p1/subcorpora" || p === "/api/projects/p1/layers" || p === "/api/label-sets") return json({ items: [], total: 0 });
    if (p === "/api/search/parse") return json({ ok: true, error: null, anchor: body?.query ?? "", conditions: [], tokens: [] });
    if (p === "/api/search")
      return json({ search_id: "s1", ...ran(body), parse: { ok: true, error: null, anchor: "语言", conditions: [], tokens: [] }, counts: { hits: 3, sentences: 3, documents: 1, complete: true }, sort_applied: true, items: [], page: 1, page_size: 50 });
    if (p === "/api/corpora/c1/metadata-fields") return json([]);
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: `unexpected ${method} ${p}` } }), { status: 404 });
  });
  return calls;
}

describe("breadcrumb pick on the search page", () => {
  it("picking the same corpus drops the temporary filter: the next search has no 体裁 or document position", async () => {
    const calls = mockApi();
    // the project range is already 作文 (as after the stats page)
    setProjectScope("p1", { corpus_id: "c1" });
    const temp = { corpus_id: "c1", filter: { 体裁: "paper" }, position: { bin: 1, bins: 10 } };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={[searchHref("p1", { query: "语言", scope: temp })]}>
            <Routes>
              <Route
                path="/p/:projectId/search"
                element={
                  <ShellProvider projectId="p1" openPalette={() => {}} openKeys={() => {}}>
                    <Search />
                  </ShellProvider>
                }
              />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    // from a stats link: the search runs on the temporary range
    expect(await screen.findByText(/临时筛选 · 体裁 = paper/)).toBeTruthy();
    await waitFor(() => expect(calls.find((c) => c.path === "/api/search")?.body).toMatchObject({ scope: temp, query: "语言" }));

    // the breadcrumb's 语料库 menu, the same corpus again
    fireEvent.click(await screen.findByRole("button", { name: "切换语料：作文" }));
    const menu = await waitFor(() => {
      const m = document.querySelector<HTMLElement>(".ant-dropdown-menu");
      if (!m) throw new Error("语料库 menu not open");
      return m;
    });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /作文/ }));
    await waitFor(() => expect(screen.queryByText(/临时筛选 · 体裁/)).toBeNull());

    const before = calls.filter((c) => c.path === "/api/search").length;
    fireEvent.click(screen.getByRole("button", { name: /检索/ }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/api/search").length).toBeGreaterThan(before));
    const next = calls.filter((c) => c.path === "/api/search").at(-1)!.body as { scope: Record<string, unknown> };
    expect(next.scope).toEqual({ corpus_id: "c1" });
  }, 30_000);
});
