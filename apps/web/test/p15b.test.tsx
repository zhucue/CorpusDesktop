import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useSyncExternalStore } from "react";
import { type InitialEntry, MemoryRouter, Route, Routes, useLocation } from "react-router";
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
  scopeInfo: { corpus: null, subcorpus: null, name: "语料" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null,
  setOpenSaved: () => {},
  setAssistantContext: () => {},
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

import fixture from "../../../tests/fixtures/p15/searches.json";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { loadHistory, pushHistory } from "../src/features/search/history";
import { readSearch, savedQueryParams, searchHref, type SearchOrder, useOpenSearch } from "../src/features/search/links";
import Search from "../src/features/search/Search";
import Stats from "../src/features/stats/Stats";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const OWNER = { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: false };
const AT = "2026-12-13T00:00:00Z";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.scope = { corpus_id: "en" };
});

const CORPORA = [
  ["zh", "语言样例", "zh", false],
  ["en", "大小写样例", "en", false],
  ["parallel", "平行语料", "en", true],
].map(([id, name, language, parallel]) => ({ id, project_id: "p1", name, language, parallel, status: "ready", index_version: "v1", stats: { documents: 2, sentences: 5, tokens: 20 }, meta: parallel ? { languages: ["en", "zh"] } : {} }));
const layer = (id: string, corpus_id: string, name: string, kind: string) => ({ id, project_id: "p1", corpus_id, name, kind, status: "ready", label_set_id: "ls1", progress: {}, documents: {}, created_at: AT, updated_at: AT, meta: {} });
const LAYERS = [...Object.entries(fixture.layers).map(([kind, l]) => layer(kind, l.corpus, l.name, kind)), layer("pos2", "parallel", "平行词性校对", "pos")];

type Call = { path: string; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Answer = (path: string, body: any) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The project's server. A search finds `hits` of it; what `more` answers comes first. */
function mockApi(more: Answer = () => undefined, hits: (d: SearchDefinition) => number = () => 2) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname.replace(/^\/api/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) calls.push({ path, body });
    const own = more(path, body);
    if (own !== undefined) return own instanceof Response ? own : json(own);
    if (path === "/auth/me") return json(OWNER);
    if (path === "/corpora") return json({ items: CORPORA, total: CORPORA.length });
    if (path === "/projects/p1") return json({ id: "p1", name: "联调", role: "owner" });
    if (path === "/projects/p1/layers") return json({ items: LAYERS, total: LAYERS.length });
    if (path.endsWith("/metadata-fields")) return json([]);
    const cross = !!body?.aligned || /\{/.test(body?.query ?? "");
    const parse = { ok: true, error: null, anchor: body?.query, conditions: [], tokens: [], no_cross_default: cross };
    if (path === "/search/parse") return json(parse);
    if (path === "/search") {
      const settled = ran(body, cross);
      const n = hits(settled.definition);
      return json({
        search_id: `s${calls.length}`,
        ...settled,
        parse,
        counts: { hits: n, sentences: n, documents: 1, complete: true },
        sort_applied: true,
        items: [{ hit_id: "d1:0-2", document_id: "d1", document_title: "样例", sentence_index: 0, left: "", match: "命中", right: " 之后", start_cp: 0, end_cp: 2, metadata: {}, aligned: [] }],
        page: 1,
        page_size: 50,
      });
    }
    return json({ items: [], total: 0 });
  });
  return calls;
}

let address = "";
function Address() {
  const l = useLocation();
  address = l.pathname + l.search;
  return null;
}
/** Signed in, as the app guarantees before it shows a page. */
function signedIn() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], OWNER);
  return client;
}
const page = (at: InitialEntry, more?: React.ReactNode) =>
  render(
    <QueryClientProvider client={signedIn()}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[at]}>
            <Address />
            {more}
            <Routes>
              <Route path="/p/:projectId/search" element={<Search />} />
              <Route path="/p/:projectId/stats" element={<Stats />} />
            </Routes>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
const searches = (calls: Call[]) => calls.filter((c) => c.path === "/search").map((c) => c.body);
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label)!;
/** Looked up directly: a role query over the page costs seconds in jsdom. */
const menuItem = (label: string) =>
  waitFor(() => {
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((x) => x.textContent?.trim() === label);
    expect(item).toBeTruthy();
    return item!;
  }, WAIT);
const labelled = (label: string) => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
const counted = () => waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
const queryBox = () => (screen.getByLabelText("查询式") as HTMLInputElement).value;
const read = (href: string) => readSearch(new URLSearchParams(href.split("?")[1]));

/* ------------------------------------------------------------------ 验收 4 */

/** The shared searches, and the conditions of §七 they do not have. */
const KEPT: { name: string; definition: SearchDefinition; order?: SearchOrder }[] = [
  ...fixture.searches.map((s) => ({ name: s.name, definition: ran(s.definition as SearchDefinition).definition })),
  { name: "filter", definition: ran({ query: "a", scope: { corpus_id: "en", filter: { 体裁: ["小说", "散文"], 年份: { gte: 2010, lte: 2020 }, 期: 3, 页: { gte: 5 } } } }).definition },
  { name: "subcorpus part", definition: ran({ query: "a", scope: { subcorpus_id: "sub1", document_id: "d1", position: { bin: 1, bins: 10 } } }).definition, order: { sort: "left3", sort_mode: "alpha" } },
  {
    name: "conditions without a translation",
    definition: ran({ query: "a&b=c+1", scope: { corpus_id: "parallel" }, aligned: { op: "-", query: "意思 | 100%" }, collocate: { word: "place", window_left: 0, window_right: 10, unit: "lemma", pos: "NOUN" } }).definition,
    order: { sort: "random", sort_mode: "freq", seed: 42 },
  },
];

describe("a search kept in an address, the history and a saved query (contracts/p15-b.md §2.5, 第七节)", () => {
  it.each(KEPT)("$name: every condition is read back as it was", ({ definition, order }) => {
    const link = read(searchHref("p1", definition, order));
    expect(link).toEqual({ definition, order: { sort: "right3", sort_mode: "freq", ...order }, long: false, broken: false });

    pushHistory(OWNER, "p1", { definition, ...order, scopeName: "语料", hits: 2, at: AT });
    expect(loadHistory(OWNER, "p1")[0]).toMatchObject({ definition, ...order, hits: 2 });

    const saved = { id: "q1", project_id: "p1", name: "a", definition, ...order, outdated: false, created_at: AT } as SavedQuery;
    expect(readSearch(savedQueryParams(saved))).toEqual(link);
  });

  it.each([
    ["a condition of before", "q=a&corpus=en&aligned=%7B%7D"],
    ["a wrong value", "q=a&corpus=en&nc=2"],
    ["a window without its word", "q=a&corpus=en&win=5,5"],
    ["a part that does not exist", "q=a&corpus=en&part=11/10"],
    ["conditions without a range", "q=a&cs=1"],
  ])("%s: fills in what can be read, says so and does not search", async (_, query) => {
    const calls = mockApi();
    page(`/p/p1/search?${query}`);
    expect(await screen.findByText("这个链接的条件不完整，请核对后检索", {}, WAIT)).toBeTruthy();
    expect(queryBox()).toBe("a");
    await new Promise((r) => setTimeout(r, 300));
    expect(searches(calls)).toEqual([]);
    expect(document.querySelector(".sum-counts")).toBeNull();
  }, SLOW);

  const LONG = ran({ query: Array.from({ length: 700 }, (_, i) => `word${i}`).join("|"), scope: { corpus_id: "en" }, case_sensitive: true }).definition;

  it("too long for an address: it has the range only; this browser opens it again, another one says what to do", async () => {
    const href = searchHref("p1", LONG);
    expect(href).toMatch(/^\/p\/p1\/search\?corpus=en&long=\d+$/);
    let calls = mockApi();
    const other = page(href);
    expect(await screen.findByText("这次检索的条件太长，链接里放不下，请让对方保存后再打开", {}, WAIT)).toBeTruthy();
    expect(searches(calls)).toEqual([]);
    other.unmount();

    pushHistory(OWNER, "p1", { definition: LONG, scopeName: "大小写样例", hits: 2, at: AT });
    calls = mockApi();
    page(href);
    await counted();
    expect(searches(calls)).toHaveLength(1);
    expect(ran(searches(calls)[0]).definition).toEqual(LONG);
  }, SLOW);

  it("two searches too long for an address, in the same corpus: each opens, from a link or by its address", async () => {
    const other = { ...LONG, query: LONG.query.replace("word0", "other") };
    expect(searchHref("p1", other)).not.toBe(searchHref("p1", LONG));
    const calls = mockApi();
    const Links = () => {
      const open = useOpenSearch("p1");
      return (
        <>
          <button onClick={() => open(LONG)}>first</button>
          <button onClick={() => open(other)}>other</button>
        </>
      );
    };
    const { unmount } = page("/p/p1/search", <Links />);
    const asked = (n: number, d: SearchDefinition) =>
      waitFor(() => {
        expect(searches(calls)).toHaveLength(n);
        expect(ran(searches(calls)[n - 1]).definition).toEqual(d);
        expect(queryBox()).toBe(d.query);
      }, WAIT);
    fireEvent.click(await screen.findByText("first", {}, WAIT));
    await asked(1, LONG);
    await counted();
    fireEvent.click(screen.getByText("other"));
    await asked(2, other);
    await waitFor(() => expect(loadHistory(OWNER, "p1")).toHaveLength(2), WAIT);
    unmount();
    page(searchHref("p1", LONG));
    await asked(3, LONG);
  }, SLOW);

  it("a long saved query is opened by its number", async () => {
    const saved = { id: "q1", project_id: "p1", name: "长查询", definition: LONG, sort: "left3", outdated: false, created_at: AT } as SavedQuery;
    expect(savedQueryParams(saved).toString()).toBe("saved=q1");
    const calls = mockApi((path) => (path === "/projects/p1/queries" ? { items: [saved], total: 1 } : undefined));
    page("/p/p1/search?saved=q1");
    await counted();
    expect(searches(calls)).toHaveLength(1);
    expect(searches(calls)[0]).toMatchObject({ sort: "left3" });
    expect(ran(searches(calls)[0]).definition).toEqual(LONG);
  }, SLOW);

  it("an annotation layer deleted since: its condition is asked for as it was, and the page says what the server says", async () => {
    const gone = "所用的词性标注层已删除，请重新选择";
    const calls = mockApi((path, body) => (path === "/search" && body.layers?.pos === "deleted" ? json({ error: { code: "INVALID_LAYER", message: gone } }, 422) : undefined));
    page(searchHref("p1", { query: "The{pos=DET}", scope: { corpus_id: "en" }, layers: { pos: "deleted" } }));
    expect(await screen.findByText(gone, {}, WAIT)).toBeTruthy();
    expect(searches(calls).map((b) => b.layers)).toEqual([{ pos: "deleted" }]);
    expect(queryBox()).toBe("The{pos=DET}");
  }, SLOW);
});

/* ------------------------------------------------------------------ 验收 1, 2, 7 */

/** A statistics server: what is posted is the result, whole, under the search as settled. */
function statsApi(result: (method: string, body: any) => Partial<StatResult>, hits?: (d: SearchDefinition) => number) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const made: StatResult[] = [];
  const calls = mockApi((path, body) => {
    const post = /^\/stats\/([a-z_]+)$/.exec(path)?.[1];
    if (post && body) {
      const { search, project_id: _, ...rest } = body;
      const definition = ran(search.definition, !!search.definition.aligned).definition;
      made.push({
        id: `st${made.length + 1}`,
        project_id: "p1",
        method: post,
        scope: { corpus_id: definition.scope && "corpus_id" in definition.scope ? definition.scope.corpus_id : "", subcorpus_id: null, name: "平行语料" },
        index_version: "v1",
        created_at: AT,
        row_count: 1,
        ...result(post, body),
        params: { ...rest, search: { definition } },
      } as StatResult);
      return { id: `j${made.length}`, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null };
    }
    const job = /^\/jobs\/j(\d+)$/.exec(path)?.[1];
    if (job) return { id: `j${job}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: `st${job}` } };
    return made.find((s) => path === `/stats/${s.id}`);
  }, hits);
  return calls;
}
const posts = (calls: Call[], method: string) => calls.filter((c) => c.path === `/stats/${method}`).map((c) => c.body);
const tags = () => [...document.querySelectorAll(".cond-row .filter-chip")].map((t) => t.textContent?.trim());

describe("a search counted on the statistics page (contracts/p15-b.md §2.1, §2.2)", () => {
  const breakdown = (_: string, body: { search: { definition: SearchDefinition } }): Partial<StatResult> => ({
    totals: { tokens: 400, docs: 3, hits: body.search.definition.aligned ? 2 : 5, counted: 2, rows_total: 1, hidden: 0, rows_visible: 1 } as unknown as StatResult["totals"],
    columns: [
      { key: "rank", label: "名次", type: "number" },
      { key: "value", label: "左一词", type: "string" },
      { key: "freq", label: "频次", type: "number" },
    ],
    rows: [{ key: "energy", values: { rank: 1, value: "energy", freq: 1 }, search: { ...body.search.definition, query: "energy policy{pos=NOUN}" } }],
    paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
  });

  it("分解 takes every condition; each is taken off on its own, and a row opens with those left", async () => {
    const calls = statsApi(breakdown, (d) => (d.aligned ? 2 : 5));
    const definition: SearchDefinition = { query: "policy{pos=NOUN}", scope: { corpus_id: "parallel" }, aligned: { op: "+", query: "政策" }, layers: { pos: "pos2" } };
    page(searchHref("p1", definition));
    await counted();
    const whole = ran(definition, true).definition;
    fireEvent.click(button("分析"));
    fireEvent.mouseEnter(await menuItem("分解"));
    fireEvent.click(await menuItem("按左一词"));
    await waitFor(() => expect(posts(calls, "breakdown")).toHaveLength(1), WAIT);
    expect(posts(calls, "breakdown")[0]).toMatchObject({ by: "left1", search: { definition: whole, index_version: "v1" } });

    // the result names the conditions it was counted with, and has the hits of the search
    await waitFor(() => expect(document.querySelector(".res-basis")?.textContent).toContain("译文含 政策"), WAIT);
    expect(document.querySelector(".res-basis")!.textContent).toContain("标注层：词性「平行词性校对」");
    fireEvent.click(button("调整参数"));
    await waitFor(() => expect(tags()).toEqual(["译文含 政策", "标注层：词性「平行词性校对」"]), WAIT);
    fireEvent.click(labelled("去掉 译文含 政策"));
    await waitFor(() => expect(tags()).toEqual(["标注层：词性「平行词性校对」"]), WAIT);
    // taking one off does not count by itself
    expect(posts(calls, "breakdown")).toHaveLength(1);
    fireEvent.click(document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!);
    await waitFor(() => expect(posts(calls, "breakdown")).toHaveLength(2), WAIT);
    const { aligned: _, ...without } = definition;
    const again = posts(calls, "breakdown")[1];
    expect(again.by).toBe("left1");
    expect(again.search.definition).toMatchObject(without);
    expect(again.search.definition).not.toHaveProperty("aligned");

    await waitFor(() => expect(document.querySelector(".res-basis")?.textContent).not.toContain("译文含"), WAIT);
    await waitFor(() => expect(document.querySelector(".stat-tbl .numlink")).not.toBeNull(), WAIT);
    fireEvent.click(document.querySelector(".stat-tbl .numlink")!);
    await waitFor(() => expect(searches(calls)).toHaveLength(2), WAIT);
    expect(searches(calls)[1]).toMatchObject({ query: "energy policy{pos=NOUN}", scope: { corpus_id: "parallel" }, layers: { pos: "pos2" } });
    expect(searches(calls)[1]).not.toHaveProperty("aligned");
  }, 60_000);

  it.each([
    ["breakdown", (search: unknown) => ({ by: "word", min_freq: 1, min_range: 1, search })],
    ["collocations", (search: unknown) => ({ window_left: 5, window_right: 5, threshold: "p05_bonf", min_freq: 5, search })],
    ["compare", (search: unknown) => ({ test: "chi2", items: [{ label: "甲", search }, { label: "乙", search }] })],
  ])("%s after the corpus has changed: 重算 searches again, and does not hold to the index of before", async (method, params) => {
    const definition = ran({ query: "energy", scope: { corpus_id: "en" } }).definition;
    const old = {
      id: "old",
      project_id: "p1",
      method,
      scope: { corpus_id: "en", subcorpus_id: null, name: "大小写样例" },
      index_version: "v0",
      created_at: AT,
      row_count: 0,
      params: params({ definition, index_version: "v0" }),
      totals: { hits: 1, node_freq: 1, tokens: 9, docs: 1, threshold: "p05_bonf", rows_total: 0, hidden: 0, rows_visible: 0 },
      columns: [],
      rows: [],
      paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
    };
    const calls = mockApi((path, body) => (path === "/stats/old" ? old : path.startsWith("/stats/") && body ? json({ error: { code: "STOP", message: "已记录请求" } }, 422) : undefined));
    page("/p/p1/stats?stat=old");
    fireEvent.click(await screen.findByText("重算", { selector: "button" }, WAIT));
    await waitFor(() => expect(posts(calls, method)).toHaveLength(1), WAIT);
    const [sent] = posts(calls, method);
    expect((sent.items ?? [sent]).map((x: { search: unknown }) => x.search)).toEqual((sent.items ?? [sent]).map(() => ({ definition })));
  }, SLOW);

  const settled = { id: "old", project_id: "p1", scope: { corpus_id: "en", subcorpus_id: null, name: "大小写样例" }, index_version: "v1", created_at: AT, row_count: 1, totals: { tokens: 9 }, columns: [{ key: "item", label: "词", type: "string" }], rows: [{ key: "a", values: { item: "a" } }] };
  const other = { definition: ran({ query: "a", scope: { corpus_id: "zh" } }).definition };
  // contracts/p17.md 2.6: the corpora 摘录 judges the tables of a result by
  it.each([
    ["the reference", "keywords", { target: { corpus_id: "en" }, reference: { corpus_id: "zh", name: "语言样例" }, sort: "likelihood", snapshot: { reference: { corpus_id: "zh", index_version: "v0" } } }],
    ["the second item", "compare", { test: "chi2", items: [{ label: "甲", search: other }, { label: "乙", search: other }], item_scopes: ["大小写样例", "语言样例"], snapshot: { items: [{ corpus_id: "en", index_version: "v1" }, { corpus_id: "zh", index_version: "v0" }] } }],
  ])("重算 is there when %s alone has changed, and not when nothing has", async (_, method, params) => {
    const now = JSON.parse(JSON.stringify(params).replaceAll("v0", "v1"));
    const served = { ...settled, method, params: now };
    const calls = mockApi((path, body) => (path === "/stats/old" ? served : path.startsWith("/stats/") && body ? json({ error: { code: "STOP", message: "已记录请求" } }, 422) : undefined));
    const shown = page("/p/p1/stats?stat=old");
    await waitFor(() => expect(document.querySelector(".res-head")).toBeTruthy(), WAIT);
    expect(screen.queryByText("重算", { selector: "button" })).toBeNull();
    shown.unmount();

    served.params = params;
    page("/p/p1/stats?stat=old");
    fireEvent.click(await screen.findByText("重算", { selector: "button" }, WAIT));
    await waitFor(() => expect(posts(calls, method)).toHaveLength(1), WAIT);
    expect(posts(calls, method)[0]).not.toHaveProperty("snapshot");
  }, SLOW);

  it("a deleted result opened from 摘录 is calculated again from what 摘录 has of it; by itself it only says it is gone", async () => {
    const gone = (path: string, body: unknown) =>
      path === "/stats/old" ? json({ error: { code: "NOT_FOUND", message: "没有" } }, 404) : path === "/stats/frequency" && body ? json({ error: { code: "STOP", message: "已记录请求" } }, 422) : undefined;
    mockApi(gone);
    const shown = page("/p/p1/stats?stat=old");
    expect(await screen.findByText("统计结果不存在或已删除", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText("重算", { selector: "button" })).toBeNull();
    shown.unmount();

    const calls = mockApi(gone);
    const ngrams = page({ pathname: "/p/p1/stats", search: "?stat=old", state: { method: "ngrams", params: { scope: { corpus_id: "en" }, unit: "word", n: 3, min_freq: 7, min_range: 1 } } });
    // the card is on its method and parameters
    await waitFor(() => expect(screen.getByRole("tab", { name: "n-gram" }).getAttribute("aria-selected")).toBe("true"), WAIT);
    await waitFor(() => expect([...document.querySelectorAll<HTMLInputElement>(".params input")].map((i) => i.value)).toContain("7"), WAIT);
    ngrams.unmount();
    page({ pathname: "/p/p1/stats", search: "?stat=old", state: { method: "frequency", params: { scope: { corpus_id: "en", filter: { 年份: 2021 } }, unit: "lemma", min_freq: 3, min_range: 1, snapshot: { tokens: 9 } } } });
    fireEvent.click(await screen.findByText("重算", { selector: "button" }, WAIT));
    await waitFor(() => expect(posts(calls, "frequency")).toHaveLength(1), WAIT);
    expect(posts(calls, "frequency")[0]).toEqual({ project_id: "p1", scope: { corpus_id: "en", filter: { 年份: 2021 } }, unit: "lemma", min_freq: 3, min_range: 1 });
  }, SLOW);

  it("the search page has 插入表格 left of 导出, the result page 插入表格 left of 导出 and 插入图 in the chart's head", async () => {
    mockApi((path) => (path === "/stats/old" ? { ...settled, method: "frequency", params: { unit: "word", scope: { corpus_id: "en" } }, columns: [...settled.columns, { key: "freq", label: "频次", type: "number" }], rows: [{ key: "a", values: { item: "a", freq: 3 } }] } : undefined));
    const order = () => [...document.querySelectorAll("button")].map((b) => b.textContent!.trim()).filter((t) => /^(插入表格|导出|插入图)$/.test(t));
    const shown = page(searchHref("p1", ran({ query: "a", scope: { corpus_id: "en" } }).definition));
    await counted();
    await waitFor(() => expect(order()).toEqual(["插入表格", "导出"]), WAIT);
    shown.unmount();
    page("/p/p1/stats?stat=old");
    await waitFor(() => expect(order()).toEqual(["插入表格", "导出", "插入图"]), WAIT);
  }, SLOW);

  it("a new statistic has no conditions", async () => {
    const calls = statsApi(breakdown);
    page("/p/p1/stats");
    fireEvent.click(await screen.findByRole("tab", { name: /命中分解/ }, WAIT));
    const input = await screen.findByPlaceholderText("st*e、* * * waste", {}, WAIT);
    expect(tags()).toEqual([]);
    fireEvent.change(input, { target: { value: "cat" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!);
    await waitFor(() => expect(posts(calls, "breakdown")).toHaveLength(1), WAIT);
    expect(posts(calls, "breakdown")[0].search).toEqual({ definition: { query: "cat", scope: { corpus_id: "en" } } });
  }, SLOW);

  it("每篇文档: a row for each document with a hit, its number opens that document alone", async () => {
    const DOCS = [
      ["d1", "白光", 365, 5000, 73000, 0.8124, [40, 30, 35, 36, 40, 38, 36, 40, 35, 35]],
      ["d2", "文档 10", 3, 900, 3333.333, 0, [3, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
      ["d3", "文档 9", 2, 800, 2500, 0.5, [1, 0, 0, 0, 1, 0, 0, 0, 0, 0]],
    ] as const;
    const calls = statsApi((_, body) => ({
      totals: { hits: 370, tokens: 9000, documents: 53, documents_hit: 3 } as unknown as StatResult["totals"],
      columns: [
        { key: "document", label: "文档", type: "string" },
        { key: "hits", label: "命中", type: "number" },
        { key: "tokens", label: "词数", type: "number" },
        { key: "per_million", label: "每百万词", type: "number" },
        { key: "dispersion", label: "离散度", type: "number" },
      ],
      rows: DOCS.map(([key, document, hits, tokens, per_million, dispersion, segments], i) => ({
        key,
        values: { document, hits, tokens, per_million, dispersion, segments: [...segments] },
        plot: [i, 199],
        search: { ...body.search.definition, scope: { ...body.search.definition.scope, document_id: key } },
      })) as unknown as StatResult["rows"],
      row_count: 3,
      paging: { page: 1, page_size: 100, total: 3, show_hidden: false },
    }));
    page(searchHref("p1", { query: "cat", scope: { corpus_id: "en" }, case_sensitive: true }));
    await counted();
    fireEvent.click(button("分析"));
    fireEvent.click(await menuItem("每篇文档的分布"));
    await waitFor(() => expect(posts(calls, "distribution")).toHaveLength(1), WAIT);
    expect(posts(calls, "distribution")[0]).toMatchObject({ by: "document", search: { definition: { query: "cat", case_sensitive: true }, index_version: "v1" } });

    const rows = () => [...document.querySelectorAll(".stat-tbl tbody tr")].map((r) => [...r.children].slice(0, 5).map((c) => c.textContent));
    await waitFor(() => expect(rows()).toHaveLength(3), WAIT);
    expect(rows()).toEqual([
      ["白光", "365", "5,000", "73,000.000", "0.812"],
      ["文档 9", "2", "800", "2,500.000", "0.500"],
      ["文档 10", "3", "900", "3,333.333", "0.000"],
    ]);
    expect(document.querySelector(".res-basis")!.textContent).toContain("3 篇有命中（共 53 篇）");
    expect(document.querySelector(".stat-tbl tbody tr:nth-child(2) svg")!.getAttribute("aria-label")).toBe("十段各 1、0、0、0、1、0、0、0、0、0 次");
    fireEvent.click(within(document.querySelector<HTMLElement>(".stat-tbl thead")!).getByRole("button", { name: "文档" }));
    expect(rows().map((r) => r[0])).toEqual(["白光", "文档 9", "文档 10"]);

    fireEvent.click(screen.getByRole("button", { name: "365" }));
    await waitFor(() => expect(searches(calls)).toHaveLength(2), WAIT);
    expect(searches(calls)[1]).toMatchObject({ query: "cat", case_sensitive: true, scope: { corpus_id: "en", document_id: "d1" } });
    expect(read(address).definition.scope).toEqual({ corpus_id: "en", document_id: "d1" });
  }, SLOW);

  it.each([
    ["distribution", "已只看文档的一段，分布要看整篇，请先清除文档位置"],
    ["collocations", "已只看文档的一段，搭配要在整篇里数，请先清除文档位置"],
    ["breakdown", null],
  ])("a part of the documents in %s: 计算 is off with the reason (§3.3)", async (method, reason) => {
    const definition = ran({ query: "cat", scope: { corpus_id: "en", position: { bin: 0, bins: 2 } } }).definition;
    const stat = { id: "st0", project_id: "p1", method, params: { search: { definition }, by: method === "distribution" ? "document" : "word" }, scope: { corpus_id: "en", subcorpus_id: null, name: "大小写样例" }, index_version: "v1", totals: { tokens: 10, docs: 1, hits: 0, node_hits: 0, documents: 1, documents_hit: 0 }, columns: [], rows: [], row_count: 0, paging: { page: 1, page_size: 100, total: 0, show_hidden: false }, created_at: AT };
    mockApi((path) => (path === "/stats/st0" ? stat : undefined));
    page("/p/p1/stats?stat=st0");
    await waitFor(() => expect(button("调整参数")).toBeTruthy(), WAIT);
    fireEvent.click(button("调整参数"));
    await waitFor(() => expect(tags()).toEqual(["文档位置 0–50%"]), WAIT);
    const submit = document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!;
    await waitFor(() => expect(submit.disabled).toBe(reason != null), WAIT);
    expect(document.querySelectorAll(".cond-row .filter-chip.warn")).toHaveLength(reason ? 1 : 0);
    if (!reason) return;
    fireEvent.mouseEnter(submit.closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe(reason);
  }, SLOW);
});
