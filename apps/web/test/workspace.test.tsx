import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useSyncExternalStore } from "react";
import { MemoryRouter, type NavigateFunction, Route, Routes, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SavedQuery, Scope, SearchDefinition, StatResult } from "../src/api";

const listeners = new Set<() => void>();
const shell = {
  projectId: "p1",
  scope: { corpus_id: "en" } as Scope,
  setScope: (s: Scope) => {
    shell.scope = s;
    listeners.forEach((l) => l());
  },
  pickScope: (s: Scope) => shell.setScope(s),
  scopePicks: 0,
  scopeInfo: { corpus: null, subcorpus: null, name: "EEB 英文" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null as unknown,
  setAssistantContext: (c: unknown) => {
    shell.assistantContext = c;
  },
  openSaved: null as string | null,
  setOpenSaved: (id: string | null) => {
    shell.openSaved = id;
  },
  openPalette: () => {},
  openKeys: () => {},
};
function useMockShell() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => JSON.stringify(shell.scope),
  );
  return shell;
}
vi.mock("../src/components/shell/shell", () => ({ useShell: useMockShell, useOptionalShell: useMockShell }));
vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));

import { ExcerptsProvider } from "../src/components/global/excerpts";
import { markTerms } from "../src/components/results/Kwic";
import { searchHref } from "../src/features/search/links";
import Search from "../src/features/search/Search";
import Stats from "../src/features/stats/Stats";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const AT = "2026-12-13T00:00:00Z";
const OWNER = { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: false };
const CORPUS = { id: "en", project_id: "p1", name: "EEB 英文", language: "en", parallel: false, status: "ready", index_version: "v1", stats: { documents: 50, sentences: 1, tokens: 35401 }, meta: {} };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.scope = { corpus_id: "en" };
  shell.assistantContext = null;
  shell.openSaved = null;
});

type Call = { method: string; path: string; query: URLSearchParams; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The project's server; what `more` answers comes first. */
function mockApi(more: (c: Call) => unknown = () => undefined) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const c: Call = { method: init?.method ?? "GET", path: url.pathname.replace(/^\/api/, ""), query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const own = more(c);
    if (own !== undefined) return own instanceof Response ? own : json(own);
    if (c.path === "/auth/me") return json(OWNER);
    if (c.path === "/corpora") return json({ items: [CORPUS], total: 1 });
    if (c.path === "/projects/p1") return json({ id: "p1", name: "联调", role: "owner" });
    if (c.path.endsWith("/metadata-fields")) return json([]);
    const parse = { ok: true, error: null, anchor: c.body?.query, conditions: [], tokens: [], no_cross_default: false };
    if (c.path === "/search/parse") return json(parse);
    if (c.path === "/search")
      return json({
        search_id: `s${calls.length}`,
        ...ran(c.body),
        seed: c.body.seed ?? null,
        parse,
        counts: { hits: 12, sentences: 11, documents: 7, complete: true },
        sort_applied: true,
        items: [{ hit_id: "d1:0-5", document_id: "d1", document_title: "EEB_01", sentence_index: 3, left: "the ", match: "water", right: " supply", start_cp: 0, end_cp: 5, metadata: {}, aligned: [] }],
        page: 1,
        page_size: c.body.page_size ?? 50,
      });
    return json({ items: [], total: 0 });
  });
  return calls;
}

let navigate: NavigateFunction;
function Nav() {
  navigate = useNavigate();
  return null;
}
const go = (to: string) => act(() => void navigate(to));

function page(at: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], OWNER);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[at]}>
            <Nav />
            <Routes>
              <Route path="/p/:projectId/search" element={<Search />} />
              <Route path="/p/:projectId/stats" element={<Stats />} />
              <Route path="/p/:projectId/corpora" element={<p>语料页</p>} />
            </Routes>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
}

const button = (label: string | RegExp) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof label === "string" ? b.textContent?.trim() === label : label.test(b.textContent ?? "")));
const press = async (label: string | RegExp) => fireEvent.click(await waitFor(() => button(label) ?? Promise.reject(new Error(`no button ${label}`)), WAIT));
const searches = (calls: Call[]) => calls.filter((c) => c.path === "/search").map((c) => c.body);
const counted = () => waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);

/** Names what is being saved in the dialog, whose field starts with `proposed`. */
async function nameIt(proposed: string, name: string) {
  const field = await screen.findByLabelText<HTMLInputElement>("名称", undefined, WAIT);
  expect(field.value).toBe(proposed);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(within(field.closest<HTMLElement>(".ant-modal")!).getByRole("button", { name: /保.?存/ }));
}

/* ------------------------------------------------------------------ 保存 (contracts/p16.md 4.3) */

describe("保存 of a search", () => {
  const water: SearchDefinition = { query: "water", scope: { corpus_id: "en" } };

  it("保存, then 已保存 with its name; a changed query is 另存为 and makes a new one", async () => {
    const stored: SavedQuery[] = [];
    const calls = mockApi(({ method, path, body }) => {
      if (path !== "/projects/p1/queries") return undefined;
      if (method === "GET") return { items: stored, total: stored.length };
      stored.unshift({ id: `q${stored.length + 1}`, project_id: "p1", ...body, index_version: "v1", outdated: false, created_at: AT } as SavedQuery);
      return stored[0];
    });
    page(searchHref("p1", water));
    await counted();
    await press("保存");
    await nameIt("water", "水");
    await waitFor(() => expect(document.querySelector(".sum-save")?.textContent).toBe("水已保存"), WAIT);
    expect(calls.find((c) => c.method === "POST" && c.path === "/projects/p1/queries")!.body).toEqual({
      name: "水",
      definition: ran(water).definition,
      sort: "right3",
      sort_mode: "freq",
      search_id: expect.stringMatching(/^s\d+$/),
    });
    expect(shell.openSaved).toBe("q1");

    fireEvent.change(screen.getByLabelText("查询式"), { target: { value: "energy" } });
    await press("检索");
    await press("另存为");
    expect(shell.openSaved).toBeNull();
    await nameIt("水", "能源");
    await waitFor(() => expect(document.querySelector(".sum-save")?.textContent).toBe("能源已保存"), WAIT);
    expect(stored.map((q) => [q.id, q.name, q.definition.query])).toEqual([["q2", "能源", "energy"], ["q1", "水", "water"]]);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  }, SLOW);

  it("a saved one counted on an earlier index gets the count on screen, once", async () => {
    const saved = { id: "q1", project_id: "p1", name: "水", definition: ran(water).definition, sort: "right3", sort_mode: "freq", index_version: "v0", outdated: false, created_at: AT } as SavedQuery;
    const calls = mockApi(({ path }) => (path === "/projects/p1/queries" ? { items: [saved], total: 1 } : path === "/queries/q1" ? saved : undefined));
    page("/p/p1/search?saved=q1");
    const patches = () => calls.filter((c) => c.method === "PATCH");
    await waitFor(() => expect(patches()).toHaveLength(1), WAIT);
    expect(patches()[0]).toMatchObject({ path: "/queries/q1", body: { search_id: expect.stringMatching(/^s\d+$/) } });
    await new Promise((r) => setTimeout(r, 200));
    expect(patches()).toHaveLength(1);
  }, SLOW);

  it("the assistant gets the order the rows are in", async () => {
    const calls = mockApi();
    const context = () => shell.assistantContext as { search?: Record<string, unknown> } | null;
    page(searchHref("p1", water, { sort: "left3", sort_mode: "alpha" }));
    await counted();
    await waitFor(() => expect(context()?.search).toMatchObject({ definition: { query: "water" }, sort: "left3", sort_mode: "alpha" }), WAIT);
    expect(context()!.search).not.toHaveProperty("seed");
    go(searchHref("p1", water, { sort: "random" }));
    await waitFor(() => expect(context()?.search).toMatchObject({ sort: "random", seed: expect.any(Number) }), WAIT);
    expect(context()!.search!.seed).toBe(searches(calls).at(-1).seed);
  }, SLOW);
});

/* ------------------------------------------------------------------ 统计结果 (4.3, 4.4) */

const rowOf = (word: string, freq: number, search: SearchDefinition | null = { query: word, scope: { corpus_id: "en" } }) => ({ key: word, values: { rank: 1, item: word, freq }, search });
const frequency = (id: string, over: Partial<StatResult> = {}): StatResult => ({
  id,
  project_id: "p1",
  created_by: "u1",
  method: "frequency",
  params: { scope: { corpus_id: "en" }, unit: "word", case_sensitive: false, min_freq: 1, min_range: 1 },
  scope: { corpus_id: "en", subcorpus_id: null, name: "EEB 英文" },
  index_version: "v1",
  totals: { tokens: 35401, types: 2877, ttr: 0.08, docs: 50, rows_total: 150, hidden: 0, rows_visible: 150 },
  columns: [
    { key: "rank", label: "名次", type: "number" },
    { key: "item", label: "词", type: "string" },
    { key: "freq", label: "频次", type: "number" },
  ],
  rows: [rowOf("water", 12), rowOf("%", 9, null)],
  row_count: 150,
  paging: { page: 1, page_size: 100, total: 150, show_hidden: false },
  created_at: AT,
  actions: ["save", "delete"],
  ...over,
});
/** A server with these results; PATCH names one and answers without its rows. */
function statsApi(results: StatResult[], more: (c: Call) => unknown = () => undefined) {
  return mockApi((c) => {
    const own = more(c);
    if (own !== undefined) return own;
    const stat = results.find((s) => c.path === `/stats/${s.id}`);
    if (!stat) return undefined;
    if (c.method === "PATCH") {
      stat.name = c.body.name;
      return { id: stat.id, project_id: "p1", method: stat.method, name: stat.name, actions: stat.actions };
    }
    const at = Number(c.query.get("page") ?? 1);
    return at === 1 ? stat : { ...stat, rows: [rowOf("river", 3)], paging: { ...stat.paging!, page: at } };
  });
}
const headState = () => document.querySelector(".res-head")?.textContent;
const tableText = () => document.querySelector(".stat-tbl")?.textContent;
const row = (word: string) => waitFor(() => [...document.querySelectorAll<HTMLElement>(".stat-tbl tbody tr")].find((r) => r.textContent?.includes(word)) ?? Promise.reject(new Error(`no row ${word}`)), WAIT);
const side = () => document.querySelector<HTMLElement>(".beside-card")!;

describe("保存 of a statistic", () => {
  it("保存 names the result on screen; calculated again with other parameters it is 另存为 of the new one", async () => {
    const done = { id: "j1", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st2" } };
    const calls = statsApi([frequency("st1"), frequency("st2", { params: { scope: { corpus_id: "en" }, unit: "word", min_freq: 5, min_range: 1 } })], ({ method, path }) =>
      path === "/jobs/j1" || (method === "POST" && path === "/stats/frequency") ? done : undefined,
    );
    page("/p/p1/stats?stat=st1");
    const proposed = (await waitFor(() => document.querySelector(".res-head h2") ?? Promise.reject(new Error("no head")), WAIT)).textContent!;
    expect(proposed).toContain("频次");
    await press("保存");
    await nameIt(proposed, "常用词");
    await waitFor(() => expect(headState()).toContain("已保存"), WAIT);
    const name = document.querySelector(".res-head h2")!;
    expect(name.textContent).toBe("常用词");
    // cut off in its narrow head, it shows whole on hover
    Object.defineProperty(name, "scrollWidth", { value: 200 });
    fireEvent.mouseEnter(name);
    await waitFor(() => expect(document.querySelector(".ant-tooltip")?.textContent).toBe("常用词"), WAIT);
    expect(shell.openSaved).toBe("st1");
    // the rows stay
    expect(tableText()).toContain("water");

    await press("调整参数");
    fireEvent.change(screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector("input")!, { target: { value: "5" } });
    await press("计算");
    await press("另存为");
    await nameIt("常用词", "常用词 5 次起");
    await waitFor(() => expect(headState()).toContain("常用词 5 次起"), WAIT);
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.path, c.body.name])).toEqual([["/stats/st1", "常用词"], ["/stats/st2", "常用词 5 次起"]]);
  }, SLOW);
});

describe("例句 beside a result", () => {
  it("are those of the row clicked: ten in the order of 检索, counted, and opened there as a whole", async () => {
    const calls = statsApi([frequency("st1")]);
    page("/p/p1/stats?stat=st1");
    const water = await row("water");
    expect(within(side()).getByRole("tab", { name: "图" }).getAttribute("aria-selected")).toBe("true");
    expect(searches(calls)).toEqual([]);

    fireEvent.click(water);
    await waitFor(() => expect(side().querySelector(".beside-title")?.textContent).toBe("water · 12 次"), WAIT);
    expect(searches(calls)).toHaveLength(1);
    expect(searches(calls)[0]).toMatchObject({ query: "water", scope: { corpus_id: "en" }, sort: "right3", sort_mode: "freq", page: 1, page_size: 10 });
    expect(side().querySelector(".ex-tbl .kw")!.textContent).toBe("water");
    expect(water.getAttribute("aria-selected")).toBe("true");

    // a row that is no query says so, without 在检索中打开
    fireEvent.click(await row("%"));
    expect(await within(side()).findByText("这一行写不成检索式，不能回到例句", undefined, WAIT)).toBeTruthy();
    expect(button("在检索中打开")).toBeUndefined();

    fireEvent.click(await row("water"));
    await press("在检索中打开");
    await counted();
    expect((screen.getByLabelText("查询式") as HTMLInputElement).value).toBe("water");
  }, SLOW);

  it("a failed search says why, and 重试 asks again", async () => {
    let fails = true;
    const calls = statsApi([frequency("st1")], ({ path }) => (path === "/search" && fails ? json({ error: { code: "INTERNAL", message: "服务暂时不可用" } }, 500) : undefined));
    page("/p/p1/stats?stat=st1");
    fireEvent.click(await row("water"));
    expect(await within(side()).findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    fails = false;
    fireEvent.click(within(side()).getByText("重试"));
    await waitFor(() => expect(side().querySelector(".ex-tbl")).toBeTruthy(), WAIT);
    expect(searches(calls)).toHaveLength(2);
  }, SLOW);

  it("a row of 对比 has one search an item: the first, or the one chosen", async () => {
    const of = (query: string) => ({ query, scope: { corpus_id: "en", filter: { genre: "新闻" } } }) as SearchDefinition;
    const items = ["market", "energy"].map((query) => ({ label: query, search: { definition: { query, scope: { corpus_id: "en" } }, index_version: "v1" } }));
    const compare = frequency("st1", {
      method: "compare",
      params: { items, by: "genre", item_scopes: ["EEB 英文", "EEB 英文"] },
      totals: {},
      columns: [
        { key: "value", label: "体裁", type: "string" },
        { key: "hits_1", label: "market", type: "number" },
        { key: "hits_2", label: "energy", type: "number" },
      ],
      rows: [{ key: "新闻", values: { value: "新闻", hits_1: 14, hits_2: 3 }, searches: [{ label: "market", search: of("market") }, { label: "energy", search: of("energy") }] }],
      row_count: 1,
      paging: undefined,
    });
    const calls = statsApi([compare]);
    page("/p/p1/stats?stat=st1");
    fireEvent.click(await row("新闻"));
    await waitFor(() => expect(searches(calls).map((b) => b.query)).toEqual(["market"]), WAIT);
    fireEvent.mouseDown(side().querySelector(".beside-pick .ant-select-selector")!);
    fireEvent.click(await waitFor(() => [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((x) => x.textContent === "energy") ?? Promise.reject(new Error("no option")), WAIT));
    await waitFor(() => expect(searches(calls).map((b) => b.query)).toEqual(["market", "energy"]), WAIT);
    expect(searches(calls)[1]).toMatchObject(of("energy"));
  }, SLOW);
});

describe("a result left and come back to", () => {
  it("keeps its page, the chosen row and 例句", async () => {
    statsApi([frequency("st1")]);
    page("/p/p1/stats?stat=st1");
    await row("water");
    fireEvent.click(document.querySelector<HTMLElement>(".ant-pagination-item-2")!);
    fireEvent.click(await row("river"));
    await waitFor(() => expect(side().querySelector(".beside-title")?.textContent).toBe("river · 12 次"), WAIT);

    go("/p/p1/corpora");
    await screen.findByText("语料页", undefined, WAIT);
    go("/p/p1/stats");
    expect((await row("river")).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(side().querySelector(".beside-title")?.textContent).toBe("river · 12 次"), WAIT);
  }, SLOW);
});

describe("the words of a condition in an example", () => {
  const marked = (text: string, terms: string[]) => [...render(<p>{markTerms(text, terms)}</p>).container.querySelectorAll(".hit-2")].map((x) => x.textContent);
  it("are marked as whole words in any case; Chinese anywhere", () => {
    expect(marked("Waste of wasted water, WASTE", ["waste"])).toEqual(["Waste", "WASTE"]);
    expect(marked("传统文化遗产", ["文化"])).toEqual(["文化"]);
  });
});
