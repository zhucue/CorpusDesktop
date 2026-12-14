import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { vi } from "vitest";
import Routed from "../src/App";
import AppShell from "../src/components/shell/AppShell";
import { queryDefaults } from "../src/lib/queryClient";
import { ThemeProvider } from "../src/theme/theme";

export const P = "p1";
export const at = (path: string) => `/p/${P}/${path}`;

const list = (items: unknown[], total = items.length) => ({ items, total, page: 1, page_size: 50 });

export const corpus = (over: Record<string, unknown> = {}) => ({
  id: "c1", project_id: P, name: "新闻英文", language: "en", tagset: "upos", annotation_source: "stanza", parallel: false, status: "ready", index_version: "v1",
  created_at: "2026-12-01T00:00:00Z", stats: { documents: 12, sentences: 30, tokens: 4500 }, meta: {}, ...over,
});
export const layer = (over: Record<string, unknown> = {}) => ({
  id: "l1", name: "词性校对", kind: "pos", mode: "single", status: "ready", corpus_id: "c1", corpus_name: "新闻英文", updated_at: "2026-12-02T00:00:00Z",
  progress: { total: 10, confirmed: 2, modified: 1, rejected: 1, failed_sentences: [] }, ...over,
});
export const savedItem = (id: string, name: string, kind: "query" | "stat", summary: string) => ({
  id, kind, name, summary, scope: { name: "新闻英文", corpus_id: "c1", subcorpus_id: null }, saved_by: "u1", saved_by_name: "周敏", saved_at: "2026-12-02T00:00:00Z", actions: [],
});
export const job = (over: Record<string, unknown> = {}) => ({
  id: "j1", project_id: P, corpus_id: "c1", owner_id: "u1", kind: "stats", state: "running", summary: "搭配 · 新闻英文", progress: { done: 3, total: 10, message: "正在统计" },
  result: null, error: null, created_at: "2026-12-02T00:00:00Z", started_at: "2026-12-02T00:00:01Z", finished_at: null, ...over,
});

export const SAVED = [savedItem("s1", "work 搭配", "stat", "820 个搭配词"), savedItem("q1", "work 用例", "query", "12 次 · 9 句")];

/** The API of one project. `over` answers a path ("/corpora", "/projects/p1/saved") in its own way: a value, a Response, or a promise of one. */
export function mockShellApi(over: Record<string, unknown | (() => unknown)> = {}, user: { role?: string; is_admin?: boolean } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const project = { id: P, name: "新闻语言", role: user.role ?? "owner", created_at: "2026-12-01T00:00:00Z" };
  const known: Record<string, unknown> = {
    "/auth/me": { id: "u1", email: "zhou@example.edu", display_name: "周敏", is_admin: !!user.is_admin },
    "/projects": list([project, { ...project, id: "p2", name: "翻译练习", role: "viewer" }]),
    [`/projects/${P}`]: project,
    [`/projects/${P}/members`]: list([{ user_id: "u1", email: "zhou@example.edu", role: "owner" }, { user_id: "u2", email: "lin@example.edu", role: "viewer" }]),
    "/corpora": list([corpus()]),
    [`/projects/${P}/layers`]: list([layer()]),
    [`/projects/${P}/saved`]: list(SAVED),
    [`/projects/${P}/kb/documents`]: list([{ id: "d1", kind: "literature", title: "语料库语言学" }, { id: "d2", kind: "note", title: "笔记一" }]),
    [`/projects/${P}/kb/terms`]: list([], 7),
    "/corpora/c1/metadata-fields": [],
    "/me/deleted-projects": [],
  };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname.replace("/api", "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const mine = over[path] ?? over[`${method} ${path}`];
    const v = typeof mine === "function" ? await mine() : mine;
    if (v instanceof Response) return v;
    return json(v ?? known[path] ?? list([]));
  });
  return calls;
}

export const failed = (message: string, status = 500) => () => new Response(JSON.stringify({ error: { code: "internal", message } }), { status, headers: { "Content-Type": "application/json" } });

function Where() {
  const l = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{l.pathname + l.search}</output>
      <output data-testid="state">{JSON.stringify(l.state)}</output>
      <button type="button" data-testid="back" onClick={() => navigate(-1)} />
    </>
  );
}

function renderIn(path: string, routes: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retry: false }, mutations: queryDefaults.mutations } });
  return render(
    // the router outermost, as in main.tsx: messages hold links
    <MemoryRouter initialEntries={["/password", path]}>
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          {() => (
            <App>
              <Where />
              {routes}
            </App>
          )}
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** The real shell around `page`, with the address and its state written out for the test. */
export const renderShell = (path: string, page: React.ReactNode = null) =>
  renderIn(
    path,
    <Routes>
      <Route path="/p/:projectId" element={<AppShell />}>
        <Route path="*" element={page} />
      </Route>
      <Route path="*" element={null} />
    </Routes>,
  );

/** All of the app's own routes. */
export const renderApp = (path: string) => renderIn(path, <Routed />);
