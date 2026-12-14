import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import * as echarts from "echarts/core";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, MetadataField, Project, SavedQuery, Scope, SearchDefinition, StatResult, StoplistSummary, User } from "../src/api";

const shellListeners = new Set<() => void>();
const notifyShell = () => shellListeners.forEach((l) => l());
const shellStore = {
  scope: { corpus_id: "c-en" } as Scope,
  scopePicks: 0,
};
const shell = {
  projectId: "p1",
  get scope() {
    return shellStore.scope;
  },
  set scope(s: Scope) {
    shellStore.scope = s;
    notifyShell();
  },
  get scopePicks() {
    return shellStore.scopePicks;
  },
  setScope: (s: Scope) => {
    shellStore.scope = s;
    notifyShell();
  },
  pickScope: (s: Scope) => {
    shellStore.scope = s;
    shellStore.scopePicks += 1;
    notifyShell();
  },
  scopeInfo: { corpus: null, subcorpus: null, name: "EEB 英文" },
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
      shellListeners.add(l);
      return () => shellListeners.delete(l);
    },
    () => `${JSON.stringify(shellStore.scope)}#${shellStore.scopePicks}`,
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
vi.mock("../src/components/global/MethodAppendix", () => ({
  MethodAppendix: (p: { projectId: string; statIds?: string[] }) => (
    <div data-testid="appendix">{p.projectId}:{(p.statIds ?? []).join(",")}</div>
  ),
}));

import { readSearch, savedQueryParams, searchHref } from "../src/features/search/links";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { loadHistory, pushHistory } from "../src/features/search/history";
import Search from "../src/features/search/Search";
import Stats from "../src/features/stats/Stats";
import { notifiedJobs, quietJobs, submittedJobs } from "../src/lib/data";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const apiErr = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
/** The refusal of a query with two words in one place (contracts/p15.md §5.3). */
const notWord = (field: string) =>
  json(
    {
      error: {
        code: "QUERY_NOT_WORD",
        message: "第 1 个字符：「well-known」计为 well、known 共 2 个词，请分开写",
        details: { field, position: 0, suggestion: "well known" },
      },
    },
    422,
  );

const OWNER: User = { id: "u1", email: "owner@test.edu", display_name: "负责人", is_admin: false };

const CORPORA: Corpus[] = [
  {
    id: "c-en",
    project_id: "p1",
    name: "EEB 英文",
    language: "en",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { tokens: 40000, sentences: 1500, documents: 50 },
    meta: { indexed_at: "2026-12-07T00:00:00Z" },
    index_version: "v1",
    created_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "c-zh",
    project_id: "p1",
    name: "环保中文",
    language: "zh",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { tokens: 30000, sentences: 1200, documents: 20 },
    meta: { languages: ["zh"], indexed_at: "2026-12-07T00:00:00Z" },
    index_version: "v1",
    created_at: "2026-12-01T00:00:00Z",
  },
];

const META_FIELDS: MetadataField[] = [{ field: "genre", type: "string", values: ["report", "news"] }];

const STOPLIST: StoplistSummary = {
  id: "sl-1",
  project_id: "p1",
  name: "环保署 57 词",
  count: 57,
  updated_at: "2026-12-08T00:00:00Z",
  updated_by: { id: OWNER.id, display_name: OWNER.display_name },
};

function commonGet(path: string, opts: { corpora?: Corpus[]; queries?: SavedQuery[] } = {}) {
  const project: Project = {
    id: "p1",
    name: "测试项目",
    role: "owner",
    created_at: "2026-12-01T00:00:00Z",
  };
  if (path === "/api/auth/me") return json(OWNER);
  if (path === "/api/projects/p1") return json(project);
  if (path === "/api/projects") return json({ items: [project], total: 1 });
  if (path === "/api/corpora") return json({ items: opts.corpora ?? CORPORA, total: (opts.corpora ?? CORPORA).length });
  if (path === "/api/projects/p1/subcorpora") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/layers" || path === "/api/label-sets") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/excerpts") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/stoplists") return json({ items: [STOPLIST], total: 1 });
  if (path === "/api/projects/p1/stats") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/queries") return json({ items: opts.queries ?? [], total: (opts.queries ?? []).length });
  if (path === "/api/projects/p1/jobs") return json({ items: [], total: 0, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 0 } });
  if (path === "/api/stats/reference-wordlists") return json([]);
  if (path.endsWith("/metadata-fields")) return json(META_FIELDS);
  return json({});
}

/** In-app navigation as the command palette does it: the page stays mounted, only the address changes. */
let navigateTo: (to: string) => void = () => {
  throw new Error("no router mounted");
};
/** The address shown, as a reload or a shared link would open it. */
let address = "";
function NavProbe() {
  const nav = useNavigate();
  const loc = useLocation();
  navigateTo = (to) => void nav(to);
  address = loc.pathname + loc.search;
  return null;
}

function renderWorkspace(initialEntry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[initialEntry]}>
            <NavProbe />
            <Routes>
              <Route path="/p/:projectId/stats" element={<Stats />} />
              <Route path="/p/:projectId/search" element={<Search />} />
              <Route path="/p/:projectId/annotate" element={<div data-testid="coding" />} />
            </Routes>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
}

function clickTab(name: string) {
  const bar = document.querySelector<HTMLElement>(".tools [role=tablist]")!;
  fireEvent.click(within(bar).getByRole("tab", { name: new RegExp(name) }));
}

const submitStatsBtn = () => document.querySelector<HTMLButtonElement>("button.params-run")!;

async function openSelect(label: string): Promise<HTMLElement> {
  const item = screen.getByText(label, { selector: "label" }).closest(".ant-form-item")!;
  fireEvent.mouseDown(item.querySelector(".ant-select-selector")!);
  return waitFor(() => {
    const dds = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown")).filter(
      (d) => !d.classList.contains("ant-select-dropdown-hidden"),
    );
    if (!dds.length) throw new Error(`dropdown for ${label} not open`);
    return dds[dds.length - 1];
  }, WAIT);
}

/** The visible option of an open dropdown (antd also renders an accessible copy of each option). */
function option(dd: HTMLElement, title: string): HTMLElement {
  const el = dd.querySelector<HTMLElement>(`.ant-select-item-option[title="${title}"]`);
  if (!el) throw new Error(`option ${title} not found`);
  return el;
}

const succeeded = (id: string, statId: string) => ({ id, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: statId } });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  notifiedJobs.clear();
  quietJobs.clear();
  submittedJobs.clear();
  shellStore.scope = { corpus_id: "c-en" };
  shellStore.scopePicks = 0;
});

/* ------------------------------------------------------------------ fixtures */

const SCOPE_NAME = { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" };

/** The search a result counted, as the server keeps it (contracts/p15-b.md §3.1). */
const counted = (query: string, corpus_id = "c-en", more: Partial<SearchDefinition> = {}) => ({ search: { definition: ran({ query, scope: { corpus_id }, ...more }).definition } });

const NGRAM: StatResult = {
  id: "ang-1",
  project_id: "p1",
  method: "ngrams",
  params: { scope: { corpus_id: "c-en" }, n: 3, contains: "waste", min_freq: 1, min_range: 1, stoplist: STOPLIST },
  scope: SCOPE_NAME,
  index_version: "v1",
  totals: { tokens: 35401, ngram_tokens: 35301, types: 29100, docs: 50, rows_total: 2, hidden: 1, rows_visible: 1 },
  columns: [
    { key: "rank", label: "名次", type: "number" },
    { key: "ngram", label: "n-gram", type: "string" },
    { key: "freq", label: "频次", type: "number" },
    { key: "range", label: "文档数", type: "number" },
    { key: "per_million", label: "每百万", type: "number" },
    { key: "norm_range", label: "NormRange", type: "number" },
  ],
  rows: [
    {
      key: "municipal solid waste",
      hidden: false,
      order: 2,
      values: { rank: 2, ngram: "municipal solid waste", freq: 64, range: 27, per_million: 1812.98, norm_range: 0.54 },
      search: { query: "municipal solid waste", scope: { corpus_id: "c-en" } },
    },
  ],
  row_count: 1,
  paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
  created_at: "2026-12-09T10:00:00Z",
};

const NGRAM_EMPTY: StatResult = {
  ...NGRAM,
  id: "ang-empty",
  params: { scope: { corpus_id: "c-en" }, n: 2, min_freq: 1, min_range: 1 },
  totals: { tokens: 0, ngram_tokens: 0, types: 0, docs: 1, rows_total: 0, hidden: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};

const COLL: StatResult = {
  id: "ac-pos",
  project_id: "p1",
  method: "collocations",
  params: {
    ...counted("waste"),
    window_left: 5,
    window_right: 5,
    min_freq: 1,
    min_range: 1,
    likelihood: "ll4",
    threshold: "p05_bonf",
    effect: "mi",
  },
  scope: SCOPE_NAME,
  index_version: "v1",
  totals: {
    tokens: 35401,
    node_hits: 497,
    window_left: 5,
    window_right: 5,
    scale: 10,
    likelihood: "ll4",
    threshold: "p05_bonf",
    effect: "mi",
    m: 180,
    critical: 14.321,
    rows_total: 2,
    hidden: 0,
    rows_visible: 2,
  },
  columns: [
    { key: "rank", label: "名次", type: "number" },
    { key: "collocate", label: "搭配词", type: "string" },
    { key: "freq", label: "共现", type: "number" },
    { key: "freq_left", label: "左频次", type: "number" },
    { key: "freq_right", label: "右频次", type: "number" },
    { key: "range", label: "文档数", type: "number" },
    { key: "freq_scaled", label: "Freq(Scaled)", type: "number" },
    { key: "likelihood", label: "LL", type: "number" },
    { key: "effect", label: "MI", type: "number" },
  ],
  rows: [
    {
      key: "food",
      values: { rank: 1, collocate: "food", freq: 238, freq_left: 214, freq_right: 24, range: 46, freq_scaled: 2650, likelihood: 982.41, effect: 2.681 },
      search: { query: "waste", collocate: { word: "food", window_left: 5, window_right: 5 }, scope: { corpus_id: "c-en" } },
    },
    {
      key: "the",
      values: { rank: 2, collocate: "the", freq: 12, freq_left: 8, freq_right: 4, range: 10, freq_scaled: 25680, likelihood: 45.2, effect: -1.42 },
      search: { query: "waste", collocate: { word: "the", window_left: 5, window_right: 5 }, scope: { corpus_id: "c-en" } },
    },
  ],
  row_count: 2,
  paging: { page: 1, page_size: 100, total: 2, show_hidden: false },
  created_at: "2026-12-09T10:00:00Z",
};

const COLL_NEG: StatResult = {
  ...COLL,
  id: "ac-neg",
  rows: [COLL.rows[1]],
  row_count: 1,
  totals: { ...COLL.totals, rows_total: 1, rows_visible: 1 },
  paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
};
const COLL_NO_NODE: StatResult = {
  ...COLL,
  id: "ac-nonode",
  params: { ...COLL.params, ...counted("unicorn") },
  totals: { ...COLL.totals, node_hits: 0, rows_total: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};
const COLL_EMPTY: StatResult = {
  ...COLL,
  id: "ac-empty",
  totals: { ...COLL.totals, node_hits: 15, rows_total: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};

const BREAKDOWN: StatResult = {
  id: "abd-1",
  project_id: "p1",
  method: "breakdown",
  params: { ...counted("electric"), by: "right1", min_freq: 1, min_range: 1 },
  scope: SCOPE_NAME,
  index_version: "v1",
  totals: { tokens: 35401, docs: 50, hits: 42, counted: 40, rows_total: 2, hidden: 0, rows_visible: 2 },
  columns: [
    { key: "rank", label: "名次", type: "number" },
    { key: "item", label: "项", type: "string" },
    { key: "freq", label: "频次", type: "number" },
    { key: "range", label: "文档数", type: "number" },
    { key: "per_million", label: "每百万", type: "number" },
    { key: "pct", label: "占比", type: "number" },
  ],
  rows: [
    {
      key: "vehicles",
      values: { rank: 1, item: "vehicles", freq: 30, range: 18, per_million: 847.434, pct: 75 },
      search: { query: "electric vehicles", scope: { corpus_id: "c-en" } },
    },
  ],
  row_count: 1,
  paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
  created_at: "2026-12-09T10:00:00Z",
};
const BREAKDOWN_EDGE: StatResult = {
  ...BREAKDOWN,
  id: "abd-edge",
  params: { ...BREAKDOWN.params, by: "left1" },
  totals: { tokens: 35401, docs: 50, hits: 3, counted: 0, rows_total: 0, hidden: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};
const BREAKDOWN_ZERO: StatResult = {
  ...BREAKDOWN,
  id: "abd-zero",
  params: { ...BREAKDOWN.params, ...counted("st*z") },
  totals: { tokens: 35401, docs: 50, hits: 0, counted: 0, rows_total: 0, hidden: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};

/** A shown result, then a resubmission whose job fails on the server, then a retry that succeeds (POSTs recorded). */
function mockFailedJob(method: string, shown: StatResult, next: StatResult, posts: Record<string, unknown>[]) {
  const queued = (id: string) => ({ id, kind: "stats", state: "queued", progress: { done: 0, total: null }, result: null, error: null });
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    if ((init?.method ?? "GET") === "POST" && url.pathname === `/api/stats/${method}`) {
      posts.push(JSON.parse(String(init?.body)));
      return json(queued(posts.length === 1 ? "j-fail" : "j-ok"));
    }
    if (url.pathname === "/api/jobs/j-fail")
      return json({ ...queued("j-fail"), state: "failed", error: { code: "STATS_INVALID", message: "统计任务失败：磁盘已满" } });
    if (url.pathname === "/api/jobs/j-ok") return json(succeeded("j-ok", next.id));
    const m = /^\/api\/stats\/([^/]+)$/.exec(url.pathname);
    const hit = m && [shown, next].find((x) => x.id === m[1]);
    if (hit) return json(hit);
    return commonGet(url.pathname);
  });
}

const buttonText = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);

/** Resubmits the shown result's parameters; the server job fails, the shown result stays, and 计算 runs it again. */
async function failThenRetry(posts: Record<string, unknown>[], kept: string, fresh: string) {
  fireEvent.click(buttonText("调整参数")!);
  fireEvent.click(submitStatsBtn());
  expect(await screen.findByText("统计任务失败：磁盘已满", {}, WAIT)).toBeTruthy();
  expect(posts).toHaveLength(1);
  expect(document.querySelector(".stat-tbl")?.textContent).toContain(kept);
  expect(submitStatsBtn().disabled).toBe(false);
  fireEvent.click(submitStatsBtn());
  await waitFor(() => expect(posts).toHaveLength(2), WAIT);
  expect(posts[1]).toEqual(posts[0]);
  await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain(fresh), WAIT);
  expect(screen.queryByText("统计任务失败：磁盘已满")).toBeNull();
}

/** fetch mock serving stored results by id; `post` handles POSTs (return undefined to fall through). */
function mockStats(results: StatResult[], post?: (path: string, body: Record<string, unknown>) => Response | undefined) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    if ((init?.method ?? "GET") === "POST" && post) {
      const r = post(url.pathname, init?.body ? JSON.parse(String(init.body)) : {});
      if (r) return r;
    }
    const m = /^\/api\/stats\/([^/]+)$/.exec(url.pathname);
    const hit = m && results.find((s) => s.id === m[1]);
    if (hit) return json(hit);
    const job = /^\/api\/jobs\/(j-[^/]+)$/.exec(url.pathname);
    if (job) return json(succeeded(job[1], results[0].id));
    return commonGet(url.pathname);
  });
}

/* ------------------------------------------------------------------ stats */

describe("P13 UI B — n-gram", () => {
  it("submits n-gram parameters with a stoplist and shows the result", async () => {
    const posts: Record<string, unknown>[] = [];
    mockStats([NGRAM], (path, body) => {
      if (path !== "/api/stats/ngrams") return undefined;
      posts.push(body);
      return json(succeeded("j-ng", "ang-1"));
    });

    const v = renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("n-gram");
    expect(screen.queryByText("显示", { selector: "label" })).toBeNull();
    expect(screen.queryByText("排除标点和数字")).toBeNull();
    fireEvent.click(option(await openSelect("n"), "3"));
    const field = (label: string) => screen.getByText(label, { selector: "label" }).closest(".ant-form-item")!.querySelector("input")!;
    // one word only, and a POS for each of the n places
    fireEvent.change(field("包含词"), { target: { value: "food waste" } });
    fireEvent.change(field("词性模式"), { target: { value: "VERB NOUN" } });
    fireEvent.click(submitStatsBtn());
    expect(await screen.findByText("只能填一个词，不含数字和标点", {}, WAIT)).toBeTruthy();
    expect(screen.getByText("请填 3 个词性，不限的位置写 *")).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.change(field("包含词"), { target: { value: "waste" } });
    fireEvent.change(field("词性模式"), { target: { value: "" } });
    fireEvent.click(await within(await openSelect("停用词表")).findByText(/环保署 57 词/, {}, WAIT));
    fireEvent.click(submitStatsBtn());

    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      project_id: "p1",
      scope: { corpus_id: "c-en" },
      n: 3,
      unit: "word",
      contains: "waste",
      min_freq: 1,
      min_range: 1,
      case_sensitive: false,
      stoplist_id: "sl-1",
    });

    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("municipal solid waste"), WAIT);
    const meta = document.querySelector(".res-basis")?.textContent ?? "";
    expect(meta).toContain("35,401 词（不含标点和数字）");
    expect(meta).toContain("3-gram 35,301 个");
    expect(meta).toContain("种数 29,100");
    expect(meta).toContain("文档内跨句、跨标点");
    expect(document.querySelector(".res-stop")!.textContent).toContain("停用词表「环保署 57 词」隐藏 1 项，总词数不变");
    const cells = Array.from(v.container.querySelectorAll(".stat-tbl tbody tr td")).map((td) => td.textContent?.trim());
    expect(cells.slice(0, 6)).toEqual(["2", "municipal solid waste", "64", "27", "1,812.980", "0.540"]);
  }, SLOW);

  it("shows the empty state of a scope without countable words", async () => {
    mockStats([NGRAM_EMPTY]);
    renderWorkspace("/p/p1/stats?stat=ang-empty");
    expect(await screen.findByText("范围内没有可计数的词", {}, WAIT)).toBeTruthy();
    const meta = document.querySelector(".res-basis")?.textContent ?? "";
    expect(meta).toContain("0 词");
    expect(meta).toContain("种数 0");
  }, SLOW);

  it("keeps the shown n-gram result when the server job fails, and runs it again", async () => {
    const posts: Record<string, unknown>[] = [];
    const next: StatResult = { ...NGRAM, id: "ang-2", rows: [{ ...NGRAM.rows[0], key: "zero waste policy", values: { ...NGRAM.rows[0].values, ngram: "zero waste policy" } }] };
    mockFailedJob("ngrams", NGRAM, next, posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("municipal solid waste"), WAIT);
    await failThenRetry(posts, "municipal solid waste", "zero waste policy");
    expect(posts[0]).toMatchObject({ n: 3, contains: "waste" });
  }, SLOW);

});

describe("P13 UI B — collocations", () => {
  it("shows the server's reason under a refused node and refuses a 0 — 0 window, then submits the parameters", async () => {
    const posts: Record<string, unknown>[] = [];
    mockStats([COLL], (path, body) => {
      if (path !== "/api/stats/collocations") return undefined;
      if ((body.search as { definition: SearchDefinition }).definition.query === "well-known") return notWord("search.definition.query");
      posts.push(body);
      return json(succeeded("j-coll", "ac-pos"));
    });

    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("搭配");
    const nodeInput = () => screen.getByPlaceholderText("take/v +place") as HTMLInputElement;

    fireEvent.change(nodeInput(), { target: { value: "well-known" } });
    fireEvent.click(submitStatsBtn());
    const reason = await screen.findByText(/「well-known」计为 well、known 共 2 个词，请分开写/, {}, WAIT);
    expect(reason.closest(".ant-form-item")?.contains(nodeInput())).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "改为「well known」" }));
    expect(nodeInput().value).toBe("well known");
    expect(posts).toHaveLength(0);

    // one 窗口 field (左 — 右); both 0 is refused
    fireEvent.change(nodeInput(), { target: { value: "waste" } });
    expect(screen.getByText("显著性", { selector: "label" })).toBeTruthy();
    const winL = screen.getByRole("spinbutton", { name: "左窗口" });
    const winR = screen.getByRole("spinbutton", { name: "右窗口" });
    fireEvent.change(winL, { target: { value: "0" } });
    fireEvent.change(winR, { target: { value: "0" } });
    expect(await screen.findByText("左右窗口不能都为 0", {}, WAIT)).toBeTruthy();
    fireEvent.click(submitStatsBtn());
    await new Promise((r) => setTimeout(r, 300));
    expect(posts).toHaveLength(0);

    fireEvent.change(winR, { target: { value: "5" } });
    await waitFor(() => expect(screen.queryByText("左右窗口不能都为 0")).toBeNull(), WAIT);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      project_id: "p1",
      search: { definition: { query: "waste", scope: { corpus_id: "c-en" } } },
      window_left: 0,
      window_right: 5,
      unit: "word",
      likelihood: "ll4",
      threshold: "p05_bonf",
      effect: "mi",
      min_freq: 1,
      min_range: 1,
    });
  }, SLOW);

  it("shows the table without Freq(Scaled), the co-occurrence of each row opening its search and a network of positive collocates only", async () => {
    mockStats([COLL]);
    const v = renderWorkspace("/p/p1/stats?stat=ac-pos");
    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("food"), WAIT);
    const headers = Array.from(v.container.querySelectorAll(".stat-tbl thead th")).map((th) => th.textContent?.trim());
    expect(headers).toEqual(["名次", "搭配词", "共现", "左频次", "右频次", "文档数", "LL", "MI", ""]);
    expect(screen.queryByText("右侧")).toBeNull();
    expect(v.container.querySelectorAll(".stat-tbl .numlink")).toHaveLength(2);
    const meta = document.querySelector(".res-basis")?.textContent ?? "";
    expect(meta).toContain("节点 497 次");
    expect(document.querySelector(".res-head h2")!.textContent).toContain("waste");
    expect(meta).toContain("窗口：左 5 — 右 5，文档内跨句、跨标点");
    expect(meta).toContain("p < 0.05 + Bonferroni（180 个搭配词，LL ≥ 14.321）");
    const chartDom = v.container.querySelector<HTMLElement>('[aria-label="collocations 图表"]')!;
    const inst = echarts.getInstanceByDom(chartDom)!;
    const nodes = ((inst.getOption() as { series: { data: { id: string; name: string }[] }[] }).series[0].data ?? []).filter((d) => d.id.startsWith("c"));
    expect(nodes.map((n) => n.name)).toEqual(["food"]);
  }, SLOW);

  it("says 没有正关联的搭配词 on the network when every collocate is negative; the bar view shows co-occurrence", async () => {
    mockStats([COLL_NEG]);
    const v = renderWorkspace("/p/p1/stats?stat=ac-neg");
    expect(await screen.findByText("没有正关联的搭配词", {}, WAIT)).toBeTruthy();
    expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("the");
    fireEvent.click(screen.getByRole("tab", { name: "条形" }));
    await waitFor(() => expect(screen.queryByText("没有正关联的搭配词")).toBeNull(), WAIT);
    expect(v.container.querySelector('[aria-label="collocations 图表"]')).not.toBeNull();
  }, SLOW);

  it("charts the table page on screen", async () => {
    const paged: StatResult = {
      ...COLL_NEG,
      id: "ac-paged",
      totals: { ...COLL.totals, rows_total: 150, rows_visible: 150 },
      paging: { page: 1, page_size: 100, total: 150, show_hidden: false },
    };
    const page2: StatResult = { ...paged, rows: [COLL.rows[0]], paging: { page: 2, page_size: 100, total: 150, show_hidden: false } };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/ac-paged") return json(url.searchParams.get("page") === "2" ? page2 : paged);
      return commonGet(url.pathname);
    });
    const v = renderWorkspace("/p/p1/stats?stat=ac-paged");
    expect(await screen.findByText("没有正关联的搭配词", {}, WAIT)).toBeTruthy();
    fireEvent.click(document.querySelector<HTMLElement>(".res-pager .ant-pagination-item-2")!);
    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("food"), WAIT);
    await waitFor(() => expect(screen.queryByText("没有正关联的搭配词")).toBeNull(), WAIT);
    const inst = echarts.getInstanceByDom(v.container.querySelector<HTMLElement>('[aria-label="collocations 图表"]')!)!;
    const names = ((inst.getOption() as { series: { data: { id: string; name: string }[] }[] }).series[0].data ?? []).filter((d) => d.id.startsWith("c")).map((d) => d.name);
    expect(names).toEqual(["food"]);
  }, SLOW);

  it("keeps the shown collocation result when the server job fails, and runs it again", async () => {
    const posts: Record<string, unknown>[] = [];
    const next: StatResult = { ...COLL, id: "ac-2", rows: [{ ...COLL.rows[0], key: "plastic", values: { ...COLL.rows[0].values, collocate: "plastic" } }], row_count: 1 };
    mockFailedJob("collocations", COLL, next, posts);
    renderWorkspace("/p/p1/stats?stat=ac-pos");
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("food"), WAIT);
    await failThenRetry(posts, "food", "plastic");
    expect(posts[0]).toMatchObject({ search: { definition: { query: "waste", scope: { corpus_id: "c-en" } } }, window_left: 5, window_right: 5 });
  }, SLOW);

  it("explains a node without hits", async () => {
    mockStats([COLL_NO_NODE]);
    renderWorkspace("/p/p1/stats?stat=ac-nonode");
    expect(await screen.findByText("范围内没有「unicorn」", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("explains an empty table under the threshold and window", async () => {
    mockStats([COLL_EMPTY]);
    renderWorkspace("/p/p1/stats?stat=ac-empty");
    expect(await screen.findByText("在当前门槛与窗口（左 5 — 右 5）下没有搭配词", {}, WAIT)).toBeTruthy();
  }, SLOW);
});

describe("P13 UI B — breakdown", () => {
  it("submits a metadata breakdown, shows the result and a failed resubmission", async () => {
    let fail = false;
    const posts: Record<string, unknown>[] = [];
    mockStats([BREAKDOWN], (path, body) => {
      if (path !== "/api/stats/breakdown") return undefined;
      if (fail) return apiErr(500, "STAT_FAILED", "分解计算失败");
      posts.push(body);
      return json(succeeded("j-bd", "abd-1"));
    });

    const v = renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("命中分解");
    fireEvent.change(await screen.findByPlaceholderText("st*e、* * * waste", {}, WAIT), { target: { value: "electric" } });
    const byDd = await openSelect("分解方式");
    expect(option(byDd, "左一词")).toBeTruthy();
    expect(option(byDd, "右一词")).toBeTruthy();
    expect(option(byDd, "按词元")).toBeTruthy();
    expect(option(byDd, "按词性")).toBeTruthy();
    fireEvent.click(option(byDd, "体裁"));
    fireEvent.click(submitStatsBtn());

    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    // 区分大小写 does not apply to a metadata field
    expect(posts[0]).toEqual({ project_id: "p1", search: { definition: { query: "electric", scope: { corpus_id: "c-en" } } }, by: "meta:genre", min_freq: 1, min_range: 1 });
    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("vehicles"), WAIT);
    const meta = document.querySelector(".res-basis")?.textContent ?? "";
    expect(document.querySelector(".res-head h2")!.textContent).toContain("electric · 右一词");
    expect(meta).toContain("命中 42 次");
    expect(meta).toContain("计入 40 次（没有右一词的不计）");
    expect(meta).toContain("2 种");
    expect(v.container.querySelector('[aria-label="breakdown 图表"]')).not.toBeNull();

    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "调整参数" }));
    fireEvent.click(submitStatsBtn());
    expect(await screen.findByText("分解计算失败", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("shows the server's reason under a query it refuses; 改为「…」 fills the query and leaves 计算 to the user", async () => {
    const posts: Record<string, unknown>[] = [];
    mockStats([BREAKDOWN], (path, body) => {
      if (path !== "/api/stats/breakdown") return undefined;
      posts.push(body);
      return posts.length === 1 ? notWord("search.definition.query") : json(succeeded("j-bd", "abd-1"));
    });
    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("命中分解");
    const input = (await screen.findByPlaceholderText("st*e、* * * waste", {}, WAIT)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "well-known" } });
    fireEvent.click(submitStatsBtn());
    const reason = await screen.findByText(/「well-known」计为 well、known 共 2 个词，请分开写/, {}, WAIT);
    expect(reason.closest(".ant-form-item")?.contains(input)).toBe(true);
    // said once, under the query
    expect(document.querySelector(".alert.err")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "改为「well known」" }));
    await waitFor(() => expect(input.value).toBe("well known"), WAIT);
    await waitFor(() => expect(screen.queryByText(/共 2 个词/)).toBeNull(), WAIT);
    expect(posts).toHaveLength(1);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(2), WAIT);
    expect(posts[1]).toMatchObject({ search: { definition: { query: "well known" } } });
  }, SLOW);

  it("explains hits that all lack the neighbour", async () => {
    mockStats([BREAKDOWN_EDGE]);
    renderWorkspace("/p/p1/stats?stat=abd-edge");
    expect(await screen.findByText("3 次命中都没有左一词", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("says 当前门槛下没有结果 when a threshold above 1 removed every item", async () => {
    mockStats([{ ...BREAKDOWN_EDGE, id: "abd-thr", params: { ...BREAKDOWN_EDGE.params, min_freq: 2 } }]);
    renderWorkspace("/p/p1/stats?stat=abd-thr");
    expect(await screen.findByText("当前门槛下没有结果", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText(/都没有左一词/)).toBeNull();
  }, SLOW);

  it("a distribution without hits says so as a breakdown does: no rows, no chart (B69)", async () => {
    const stat: StatResult = {
      id: "ad-0",
      project_id: "p1",
      method: "distribution",
      params: { ...counted("zzz"), by: "position", bins: 10 },
      scope: SCOPE_NAME,
      index_version: "v1",
      totals: { tokens: 40000, documents: 50, hits: 0 },
      columns: [
        { key: "bin", label: "文档位置", type: "string" },
        { key: "hits", label: "命中数", type: "number" },
      ],
      rows: [0, 1].map((i) => ({ key: String(i), values: { bin: `${i}0%`, hits: 0 }, search: { query: "zzz", scope: { corpus_id: "c-en" } } })),
      row_count: 2,
      created_at: "2026-12-09T10:00:00Z",
    };
    mockWorkspace([stat], []);
    renderWorkspace("/p/p1/stats?stat=ad-0");
    expect(await screen.findByText("范围内没有「zzz」", {}, WAIT)).toBeTruthy();
    expect(document.querySelector(".stat-tbl")).toBeNull();
    expect(document.querySelector(".beside-card")).toBeNull();
    expect(document.querySelector(".res-count")!.textContent).toBe("0 项");
    expect((screen.getByText("导出图表").closest("button") as HTMLButtonElement).disabled).toBe(true);
  }, SLOW);

  it("explains a query without hits", async () => {
    mockStats([BREAKDOWN_ZERO]);
    renderWorkspace("/p/p1/stats?stat=abd-zero");
    expect(await screen.findByText("范围内没有「st*z」", {}, WAIT)).toBeTruthy();
  }, SLOW);
});

/* ------------------------------------------------------------------ 表中数字进检索 */

const KWIC_ITEM = {
  hit_id: "h1",
  document_id: "d1",
  document_title: "EEB_01",
  sentence_index: 0,
  left: "reduce food  ",
  match: "waste ",
  right: "  in estates",
  start_cp: 10,
  end_cp: 15,
  metadata: {},
  aligned: [],
};

/** fetch mock: stored results by id, /search/parse ok, /search answered by `answer` (bodies recorded). */
function mockWorkspace(
  results: StatResult[],
  bodies: Record<string, unknown>[],
  answer: (b: Record<string, unknown>) => Response = (b) =>
    json({
      search_id: `sid-${bodies.length}`,
      ...ran(b),
      no_cross: b.no_cross ?? false,
      parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
      counts: { hits: 190, sentences: 185, documents: 42, complete: true },
      sort_applied: true,
      items: [KWIC_ITEM],
      page: 1,
      page_size: 50,
    }),
  extra?: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined,
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    const e = extra?.(url.pathname, init);
    if (e) return e;
    const m = /^\/api\/stats\/([^/]+)$/.exec(url.pathname);
    const hit = m && results.find((s) => s.id === m[1]);
    if (hit) return json(hit);
    if (url.pathname === "/api/search/parse") {
      const b = JSON.parse(String(init?.body));
      return json({ ok: true, error: null, anchor: b.query ?? "", conditions: [], tokens: [], no_cross_default: false });
    }
    if (url.pathname === "/api/search") {
      const b = JSON.parse(String(init?.body));
      bodies.push(b);
      return answer(b);
    }
    return commonGet(url.pathname);
  });
}

describe("P13 UI B — the number of a row opens its search", () => {
  it("opens a frequency row with the default order and context", async () => {
    const freq: StatResult = {
      id: "sf-ac",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" } },
      scope: SCOPE_NAME,
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, rows_visible: 1 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "recycling", values: { rank: 1, item: "recycling", freq: 531 }, search: { query: "recycling", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T10:00:00Z",
    };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([freq], bodies);
    renderWorkspace("/p/p1/stats?stat=sf-ac");
    fireEvent.click(await screen.findByRole("button", { name: "531" }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ query: "recycling", context: { unit: "word", size: 10 }, sort: "right3", sort_mode: "freq" });
  }, SLOW);

  it("opens a collocation row with the structured collocate condition", async () => {
    const coll: StatResult = {
      ...COLL,
      id: "scoll-ac",
      params: { ...COLL.params, window_left: 5, window_right: 3 },
      totals: { ...COLL.totals, window_left: 5, window_right: 3, rows_total: 1, rows_visible: 1 },
      rows: [{ ...COLL.rows[0], search: { ...COLL.rows[0].search!, collocate: { word: "food", window_left: 5, window_right: 3 } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([coll], bodies);
    const v = renderWorkspace("/p/p1/stats?stat=scoll-ac");
    await waitFor(() => expect(v.container.querySelector(".stat-tbl .numlink")).not.toBeNull(), WAIT);
    fireEvent.click(v.container.querySelector(".stat-tbl .numlink")!);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ query: "waste", collocate: { word: "food", window_left: 5, window_right: 3 } });
    // the condition is a capsule above the hits, the query stays the node
    expect(await screen.findByText("左 1–5、右 1–3 含 food", { selector: ".chain .clip-text" }, WAIT)).toBeTruthy();
    expect(queryInput().value).toBe("waste");
    await waitFor(() => expect(document.querySelector(".sum-counts")?.textContent).toContain("190次·185句·42篇"), WAIT);
    // the text as returned, spaces included; the space after the hit is not part of it (contracts/p15.md 5.2)
    expect(v.container.querySelector(".kwic .lww")).toBeNull();
    expect(v.container.querySelector(".kwic .lcw span")?.textContent).toBe("reduce food  ");
    expect(screen.getByTestId("kwic-match").textContent).toBe("waste");
    expect(v.container.querySelector(".kwic .rc .rt")?.textContent).toBe("   in estates");

    fireEvent.click(screen.getByRole("button", { name: "去掉“左 1–5、右 1–3 含 food”" }));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "waste" });
    expect(bodies[1]).not.toHaveProperty("collocate");
  }, SLOW);
});

/* ------------------------------------------------------------------ search page */

function zeroOrPage(bodies: Record<string, unknown>[], expirePage2: { on: boolean }) {
  return (b: Record<string, unknown>) => {
    if (expirePage2.on && b.page === 2 && b.search_id) return apiErr(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索");
    if (b.query === "能源" && b.match === "word") {
      return json({
        search_id: "sid-zero",
        ...ran(b),
        parse: { ok: true, error: null, anchor: "能源", conditions: [], tokens: [] },
        counts: { hits: 0, sentences: 0, documents: 0, complete: true, substring_hits: 42 },
        sort_applied: true,
        items: [],
        page: 1,
        page_size: 50,
      });
    }
    return json({
      search_id: `sid-${bodies.length}`,
      ...ran(b),
      no_cross: b.no_cross ?? false,
      parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
      counts: { hits: 75, sentences: 70, documents: 12, complete: true },
      sort_applied: true,
      // a short page keeps the DOM small; the counts (75 hits) still make two pages
      items: Array.from({ length: 3 }, (_, idx) => ({
        ...KWIC_ITEM,
        hit_id: `h-${idx}`,
        document_title: "环保报告",
        sentence_index: idx,
        left: "发展新",
        match: String(b.query),
        right: "技术应用",
      })),
      page: b.page ?? 1,
      page_size: 50,
    });
  };
}

const queryInput = () => screen.getByLabelText("查询式") as HTMLInputElement;
/** The page on screen has returned for the request in effect (not the previous page kept while loading). */
const settled = () =>
  waitFor(() => expect(document.querySelector(".kwic-scroll")?.getAttribute("style") ?? "").toContain("opacity: 1"), WAIT);
// Role queries over the whole workspace are slow; these look the controls up directly.
const exportBtn = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith("导出"))!;
const retryBtn = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "重新检索");
/** Opens 导出 ▾ and returns the 命中 CSV entry. */
async function exportItem(): Promise<HTMLElement> {
  fireEvent.click(exportBtn());
  let item: HTMLElement | undefined;
  await waitFor(() => {
    item = [...document.querySelectorAll<HTMLElement>('.ant-dropdown:not(.ant-dropdown-hidden) [role="menuitem"]')].find((e) =>
      e.textContent?.includes("命中 CSV"),
    );
    expect(item).toBeTruthy();
  }, WAIT);
  return item!;
}
/** An expired search: 导出 itself is off and says why on hover (contracts/p14.md 0.4). */
async function expectExportExpired() {
  await waitFor(() => expect(exportBtn().disabled).toBe(true), WAIT);
  fireEvent.mouseEnter(exportBtn().closest(".tip-host")!);
  expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("检索结果已失效，请重新检索");
}
const EN_URL = "/p/p1/search?q=waste&corpus=c-en";
const matchSeg = () => document.querySelector<HTMLElement>('[aria-label="匹配方式"]');
const matchSelected = () => matchSeg()?.querySelector(".ant-segmented-item-selected")?.textContent;

describe("P13 UI B — Search", () => {
  it("matches whole words by default, and offers 改为按字符匹配 when only substrings match", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace("/p/p1/search");
    await waitFor(() => expect(matchSelected()).toBe("整词匹配"), WAIT);
    expect(screen.getByRole("switch", { name: "简繁通查" }).getAttribute("aria-checked")).toBe("false");

    fireEvent.change(queryInput(), { target: { value: "能源" } });
    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    expect(await screen.findByText(/按整词匹配没有命中「能源」/, {}, WAIT)).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(bodies[0]).toMatchObject({ match: "word", context: { unit: "word", size: 10 }, sort: "right3" });

    fireEvent.click(screen.getByRole("button", { name: "改为按字符匹配" }));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "能源", match: "substring" }), WAIT);
    expect(matchSelected()).toBe("按字符匹配");
  }, SLOW);

  it("says how many hits the other script has; 打开简繁通查 searches both and shows the query as searched", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, (b) =>
      json({
        search_id: `sid-${bodies.length}`,
        ...ran(b, true),
        no_cross: true,
        parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [], no_cross_default: true },
        counts: { hits: b.script_variants ? 37 : 0, sentences: 30, documents: 9, complete: true },
        sort_applied: true,
        script_variants: b.script_variants === true,
        searched_query: b.script_variants ? "发展|發展" : b.query,
        other_script: b.script_variants ? null : { query: "發展", hits: 37 },
        items: b.script_variants ? [{ ...KWIC_ITEM, match: "發展" }] : [],
        page: 1,
        page_size: 50,
      }),
    );
    renderWorkspace("/p/p1/search?q=%E5%8F%91%E5%B1%95&corpus=c-zh");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    // left to the server: no choice of the user is sent
    expect(bodies[0].no_cross ?? null).toBeNull();
    expect(bodies[0].script_variants ?? false).toBe(false);
    const open = await screen.findByRole("button", { name: "打开简繁通查" }, WAIT);
    expect(open.parentElement!.textContent).toContain("「發展」另有 37 条");
    fireEvent.click(open);
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "发展", script_variants: true }), WAIT);
    expect(screen.getByRole("switch", { name: "简繁通查" }).getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(document.querySelector(".query-card")!.textContent).toContain("发展|發展"), WAIT);
    expect(screen.queryByRole("button", { name: "打开简繁通查" })).toBeNull();
  }, SLOW);

  it("shows a refused translation condition under its own box and the reading of the main query beside it", async () => {
    const parallel = { ...CORPORA[0], id: "c-par", name: "平行语料", parallel: true, language: "en" };
    shellStore.scope = { corpus_id: "c-par" };
    const bodies: Record<string, unknown>[] = [];
    const message = "标点、数字和符号不计为词，无法检索";
    mockWorkspace([], bodies, undefined, (path, init) => {
      if (path === "/api/corpora") return json({ items: [...CORPORA, parallel], total: 3 });
      if (path !== "/api/search/parse") return undefined;
      const b = JSON.parse(String(init?.body)) as { query: string; aligned?: { query: string } | null };
      const refused = { ok: false, anchor: "", conditions: [], tokens: [] };
      if (b.aligned?.query === "2022") return json({ ...refused, error: { field: "aligned.query", code: "QUERY_NOT_WORD", position: 0, message } });
      if (b.query === "2022") return json({ ...refused, error: { code: "QUERY_NOT_WORD", position: 0, message } });
      return json({ ok: true, error: null, anchor: b.query, conditions: [], tokens: [], no_cross_default: true });
    });
    renderWorkspace("/p/p1/search");
    fireEvent.change(await screen.findByLabelText("译文条件查询式", {}, WAIT), { target: { value: "2022" } });
    fireEvent.change(queryInput(), { target: { value: "policy" } });
    const box = () => screen.getByLabelText("译文条件查询式").closest<HTMLElement>(".col")!;
    await waitFor(() => expect(within(box()).getByRole("alert").textContent).toContain(message), WAIT);
    const submit = () => document.querySelector<HTMLButtonElement>('.query-card form button[type="submit"]')!;
    await waitFor(() => expect(submit().disabled).toBe(true), WAIT);
    const line = () => document.querySelector(".q-tools .parse")!;
    await waitFor(() => expect(line().textContent).toContain("policy"), WAIT);
    expect(line().querySelector(".bad")).toBeNull();
    expect(queryInput().className).not.toContain("bad");
    expect(bodies).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("译文条件查询式"), { target: { value: "政策" } });
    await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
    expect(within(box()).queryByRole("alert")).toBeNull();
  }, SLOW);

  it("抽样并开始编码 opens the coding page: the new layer becoming the default does not search again", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const bodies: Record<string, unknown>[] = [];
    const layer = (id: string, at: string) => ({ id, project_id: "p1", corpus_id: "c-en", kind: "span", name: id, status: "ready", created_at: at, updated_at: at });
    const layers = [layer("L0", "2026-12-01T00:00:00Z")];
    const samples: unknown[] = [];
    mockWorkspace([], bodies, undefined, (path, init) => {
      if (path === "/api/projects/p1/layers") return json({ items: [...layers], total: layers.length });
      if (path === "/api/label-sets") return json({ items: [{ id: "ls1", project_id: null, name: "偏误集", kind: "span", language: null, labels: [] }], total: 1 });
      if (path === "/api/projects/p1/samples") {
        samples.push(JSON.parse(String(init?.body)));
        layers.unshift(layer("L1", "2026-12-12T00:00:00Z"));
        return json({ layer_id: "L1", total: 190, sampled: 100, seed: 7 }, 201);
      }
      return undefined;
    });
    renderWorkspace(EN_URL);
    await settled();
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "waste", layers: { span: "L0" } }), WAIT);
    const searched = bodies.length;

    fireEvent.click(screen.getByRole("button", { name: /^分析/ }));
    fireEvent.click(await within(await screen.findByRole("menu", undefined, WAIT)).findByRole("menuitem", { name: /抽样编码/ }, WAIT));
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    fireEvent.mouseDown(dialog.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByTitle("偏误集", {}, WAIT));
    fireEvent.click(within(dialog).getByRole("button", { name: /抽样并开始编码/ }));
    expect(await screen.findByTestId("coding", {}, WAIT)).toBeTruthy();
    expect(samples).toHaveLength(1);
    // the sample is drawn from the search on screen, sent back as /search returned it
    const { page: _page, ...search } = bodies.at(-1)!;
    expect(samples[0]).toMatchObject({ search: { ...ran(search), search_id: "sid-1" }, n: 100, layer: { label_set_id: "ls1" } });
    // the layer list has come back with the new layer by now
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId("coding")).toBeTruthy();
    expect(bodies).toHaveLength(searched);
  }, SLOW);

  it("sorts by 左 1–3 and 按字母, and exports bound to the search on screen", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const bodies: Record<string, unknown>[] = [];
    const exports: Record<string, unknown>[] = [];
    const queued = { id: "j-exp", project_id: "p1", kind: "export", state: "queued", progress: { done: 0, total: null, message: "" }, result: null, error: null, created_at: "", finished_at: null };
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path === "/api/search/export") {
        exports.push(JSON.parse(String(init?.body)));
        return json(queued);
      }
      if (path === "/api/jobs/j-exp") return json(queued);
      return undefined;
    });
    renderWorkspace("/p/p1/search?q=waste&corpus=c-en");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    // matching by character is for Chinese
    expect(matchSeg()).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /^排序/ }, WAIT));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "左 3 词（左 1 › 左 2 › 左 3）" }, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ sort: "left3", sort_mode: "freq" }), WAIT);
    fireEvent.click(screen.getByRole("button", { name: /^排序/ }));
    fireEvent.click(await screen.findByText("按字母", {}, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ sort: "left3", sort_mode: "alpha" }), WAIT);
    const sid = `sid-${bodies.length}`;
    await settled();

    fireEvent.click(screen.getByRole("button", { name: /^导出/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "命中 CSV" }, WAIT));
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ search_id: sid, query: "waste", sort: "left3", sort_mode: "alpha", format: "csv" });
  }, SLOW);

  it("asks for a new search when paging an expired search", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: true }));
    renderWorkspace("/p/p1/search?q=waste&corpus=c-en");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }, WAIT));
    expect(await screen.findByText("检索结果已失效，请重新检索", {}, WAIT)).toBeTruthy();
    expect(bodies).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "重新检索" }));
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ page: 1 });
    expect(bodies[2]).not.toHaveProperty("search_id");
  }, SLOW);

  it("shows an index failure with 重建索引 and disables 检索", async () => {
    const failed: Corpus = { ...CORPORA[0], status: "failed", error: "磁盘空间不足", index_version: null };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => commonGet(new URL(String(input), "http://x").pathname, { corpora: [failed] }));
    renderWorkspace("/p/p1/search");
    expect(await screen.findByText("「EEB 英文」建索引失败：磁盘空间不足", {}, WAIT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重建索引" })).toBeTruthy();
    fireEvent.change(queryInput(), { target: { value: "waste" } });
    expect((screen.getByRole("button", { name: /^检索$/ }) as HTMLButtonElement).disabled).toBe(true);
  }, SLOW);
});

describe("P13 UI B — history and saved queries", () => {
  it("keeps history entries apart by their conditions and drops those of the earlier version", () => {
    localStorage.setItem(
      `search-history:${OWNER.id}:p1`,
      JSON.stringify([{ query: "waste", scope: { corpus_id: "c-en" }, scopeName: "EEB 英文", hits: 480, at: "2026-12-01T00:00:00Z" }]),
    );
    expect(loadHistory(OWNER, "p1")).toEqual([]);
    const base = { scopeName: "EEB 英文", sort: "right3" as const, sort_mode: "freq" as const };
    const of = (more: Partial<SearchDefinition> = {}) => counted("waste", "c-en", more).search.definition;
    pushHistory(OWNER, "p1", { ...base, hits: 497, at: "2026-12-09T01:00:00Z", definition: of() });
    pushHistory(OWNER, "p1", { ...base, hits: 238, at: "2026-12-09T02:00:00Z", definition: of({ collocate: { word: "food", window_left: 5, window_right: 5 } }) });
    pushHistory(OWNER, "p1", { ...base, hits: 450, at: "2026-12-09T02:30:00Z", definition: of({ no_cross: true }) });
    expect(loadHistory(OWNER, "p1").map((h) => h.hits)).toEqual([450, 238, 497]);
    // the same query, scope and conditions is kept once
    pushHistory(OWNER, "p1", { ...base, hits: 500, at: "2026-12-09T03:00:00Z", definition: of() });
    expect(loadHistory(OWNER, "p1").map((h) => h.hits)).toEqual([500, 450, 238]);
  });

  it("links saved queries with their criteria", () => {
    const href = searchHref("p1", {
      query: "waste",
      scope: { corpus_id: "c-en" },
      match: "substring",
      no_cross: false,
      collocate: { word: "food", window_left: 5, window_right: 5 },
    }, { sort: "left3", sort_mode: "alpha" });
    const p = new URLSearchParams(href.split("?")[1]);
    expect(p.get("nc")).toBe("0");
    expect(p.get("match")).toBe("substring");
    expect(p.get("sort")).toBe("left3");
    expect(p.get("sort_mode")).toBe("alpha");
    expect([p.get("corpus"), p.get("near"), p.get("win")]).toEqual(["c-en", "food", "5,5"]);
  });

  it("opens a saved query with its criteria, saves them again, and opens a history entry with its own", async () => {
    localStorage.setItem(
      `search-history:${OWNER.id}:p1`,
      JSON.stringify([{ definition: counted("waste", "c-en", { no_cross: true }).search.definition, scopeName: "EEB 英文", hits: 480, at: "2026-12-01T00:00:00Z", sort: "position", schema: 3 }]),
    );
    const bodies: Record<string, unknown>[] = [];
    const saved: Record<string, unknown>[] = [];
    mockWorkspace(
      [],
      bodies,
      (b) =>
        json({
          search_id: "sid-h",
          ...ran(b),
          no_cross: b.no_cross ?? false,
          parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
          counts: { hits: 10, sentences: 10, documents: 5, complete: true },
          sort_applied: true,
          items: [KWIC_ITEM],
          page: 1,
          page_size: 50,
        }),
      (path, init) => {
        if (path !== "/api/projects/p1/queries" || (init?.method ?? "GET") !== "POST") return undefined;
        const b = JSON.parse(String(init?.body));
        saved.push(b);
        return json({ id: "sq-1", project_id: "p1", ...b, created_at: "2026-12-09T03:00:00Z" });
      },
    );
    const collocate = { word: "food", window_left: 5, window_right: 5 };
    const href = searchHref("p1", { query: "waste", scope: { corpus_id: "c-en" }, match: "word", collocate }, { sort: "left3", sort_mode: "alpha" });
    renderWorkspace(href);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ query: "waste", sort: "left3", sort_mode: "alpha", collocate: { word: "food", window_left: 5, window_right: 5 } });

    fireEvent.click(await screen.findByRole("button", { name: "保存" }, WAIT));
    const modal = await screen.findByRole("dialog", { name: "保存" }, WAIT);
    expect(within(modal).getByRole<HTMLInputElement>("textbox").value).toBe("waste");
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "食物垃圾搭配" } });
    fireEvent.click(within(modal).getByRole("button", { name: /保.?存/ }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0]).toEqual({
      name: "食物垃圾搭配",
      definition: { ...counted("waste").search.definition, collocate: { ...collocate, unit: "word" } },
      sort: "left3",
      sort_mode: "alpha",
      search_id: "sid-h",
    });

    fireEvent.click(screen.getByRole("button", { name: "查询历史" }));
    fireEvent.click(await screen.findByRole("button", { name: /480 次/ }, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "waste", sort: "position", no_cross: true }), WAIT);
    expect(bodies.at(-1)).not.toHaveProperty("collocate");
    expect((screen.getByRole("checkbox", { name: "不跨句、不跨标点" }) as HTMLInputElement).checked).toBe(true);
  }, SLOW);

  it("fills in the query and range of a saved query of the earlier version and says so, without searching", async () => {
    const bodies: Record<string, unknown>[] = [];
    const old = { id: "sq-0", project_id: "p1", name: "旧查询", definition: { query: "waste", scope: { corpus_id: "c-en" } }, outdated: true, created_at: "2026-11-01T00:00:00Z" } as SavedQuery;
    mockWorkspace([], bodies, undefined, (path) => (path === "/api/projects/p1/queries" ? json({ items: [old], total: 1 }) : undefined));
    renderWorkspace(`/p/p1/search?${savedQueryParams(old)}`);
    expect(await screen.findByText("旧版本结果，请重新检索或重算", {}, WAIT)).toBeTruthy();
    expect(queryInput().value).toBe("waste");
    await new Promise((r) => setTimeout(r, 300));
    expect(bodies).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await waitFor(() => expect(screen.queryByText("旧版本结果，请重新检索或重算")).toBeNull(), WAIT);
  }, SLOW);
});

describe("P13 UI B — results bound to the search on screen", () => {
  it("turns 导出 off when paging finds the search expired; 重新检索 exports the new search", async () => {
    const bodies: Record<string, unknown>[] = [];
    const exports: Record<string, unknown>[] = [];
    const queued = { id: "j-exp", project_id: "p1", kind: "export", state: "queued", progress: { done: 0, total: null, message: "" }, result: null, error: null, created_at: "", finished_at: null };
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: true }), (path, init) => {
      if (path === "/api/search/export") {
        exports.push(JSON.parse(String(init?.body)));
        return json(queued);
      }
      if (path === "/api/jobs/j-exp") return json(queued);
      return undefined;
    });
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    // paging finds the search expired: the hits export is off, only 重新检索 is offered
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("检索结果已失效，请重新检索", {}, WAIT)).toBeTruthy();
    await expectExportExpired();
    fireEvent.click(exportBtn());
    expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)")).toBeNull();
    expect(exports).toHaveLength(0);

    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ search_id: "sid-3", query: "waste" });
  }, SLOW);

  it("offers only 重新检索 after the export itself finds the search expired, and exports the new search", async () => {
    const bodies: Record<string, unknown>[] = [];
    const exports: Record<string, unknown>[] = [];
    let exportExpired = true;
    const queued = { id: "j-exp", project_id: "p1", kind: "export", state: "queued", progress: { done: 0, total: null, message: "" }, result: null, error: null, created_at: "", finished_at: null };
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path === "/api/search/export") {
        exports.push(JSON.parse(String(init?.body)));
        return exportExpired ? apiErr(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索") : json(queued);
      }
      if (path === "/api/jobs/j-exp") return json(queued);
      return undefined;
    });
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ search_id: "sid-1" });
    await waitFor(() => expect(retryBtn()).toBeTruthy(), WAIT);
    await expectExportExpired();

    exportExpired = false;
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(2), WAIT);
    expect(exports[1]).toMatchObject({ search_id: "sid-2", query: "waste" });
  }, SLOW);

  it("keeps a random order's seed when only the context changes", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace(`${EN_URL}&sort=random&seed=42`);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ sort: "random", seed: 42, context: { unit: "word", size: 10 } });
    await settled();
    fireEvent.click(screen.getByRole("tab", { name: "40 字" }));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ sort: "random", seed: 42, context: { unit: "char", size: 40 } });
  }, SLOW);

  it("分解 counts a search matching characters inside words too (contracts/p15-b.md §3.3)", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace("/p/p1/search?q=%E8%83%BD%E6%BA%90&corpus=c-zh&match=substring");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ match: "substring" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: /^分析/ }));
    const item = await within(await screen.findByRole("menu", undefined, WAIT)).findByRole("menuitem", { name: /分解/ }, WAIT);
    expect(item.getAttribute("aria-disabled")).not.toBe("true");
  }, SLOW);

  it("greys 术语 and 钉住 on the hits the server marks as running across a sentence end", async () => {
    const bodies: Record<string, unknown>[] = [];
    const contexts: string[] = [];
    const items = [
      { ...KWIC_ITEM, hit_id: "h-cross", left: "Reduce ", match: "waste. Food ", right: "matters.", start_cp: 7, end_cp: 18, cross_sentence: true },
      // a sentence end at a line break without punctuation: the newline is a space in the 10-word context
      { ...KWIC_ITEM, hit_id: "h-newline", left: "Cheluva-Narayana Swamy ", match: "Temple The ", right: "principal temple", start_cp: 2043, end_cp: 2053, sentence_index: 20, cross_sentence: true },
      { ...KWIC_ITEM, hit_id: "h-one", left: "less ", match: "waste food ", right: "today", start_cp: 40, end_cp: 50, sentence_index: 1, cross_sentence: false },
    ];
    mockWorkspace(
      [],
      bodies,
      (b) =>
        json({
          search_id: "sid-x",
          ...ran(b),
          parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
          counts: { hits: 3, documents: 2, complete: true },
          sort_applied: true,
          items,
          page: 1,
          page_size: 50,
        }),
      (path) => {
        if (path !== "/api/search/context") return undefined;
        contexts.push(path);
        return json({ document: { id: "d1", title: "EEB_01" }, sentences: [] });
      },
    );
    renderWorkspace("/p/p1/search?q=waste%20food&corpus=c-en");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    // greyed as soon as the page shows: no per-row check to wait for
    const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`)!;
    for (const id of ["h-cross", "h-newline"]) {
      // 钉住 is 插入 since contracts/p17.md 2.2
      expect(row(id).querySelector<HTMLButtonElement>('button[aria-label="插入"]')?.disabled).toBe(true);
      expect(row(id).querySelector<HTMLButtonElement>('button[aria-label="加入术语例句"]')?.disabled).toBe(true);
    }
    expect(row("h-one").querySelector<HTMLButtonElement>('button[aria-label="插入"]')?.disabled).toBe(false);
    expect(row("h-one").querySelector<HTMLButtonElement>('button[aria-label="加入术语例句"]')?.disabled).toBe(false);
    // the page asks nothing per row
    await new Promise((r) => setTimeout(r, 200));
    expect(contexts).toHaveLength(0);
  }, SLOW);

  it("replays a saved collocate query of another range with its condition, and saves it again", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const bodies: Record<string, unknown>[] = [];
    const saved: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path !== "/api/projects/p1/queries" || (init?.method ?? "GET") !== "POST") return undefined;
      const b = JSON.parse(String(init?.body));
      saved.push(b);
      return json({ id: "sq-2", project_id: "p1", ...b, created_at: "2026-12-09T03:00:00Z" });
    });
    const collocate = { word: "政策", window_left: 5, window_right: 5 };
    renderWorkspace(searchHref("p1", { query: "环保", scope: { corpus_id: "c-zh" }, match: "word", collocate }));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ query: "环保", scope: { corpus_id: "c-zh" }, collocate });
    // the shared range follows the replay without dropping the restored condition
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-zh" }), WAIT);
    await settled();
    expect(screen.getByText("左 1–5、右 1–5 含 政策", { selector: ".chain .clip-text" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "环保", scope: { corpus_id: "c-zh" }, collocate });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const modal = await screen.findByRole("dialog", { name: "保存" }, WAIT);
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "环保政策" } });
    fireEvent.click(within(modal).getByRole("button", { name: /保.?存/ }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0]).toMatchObject({ definition: { query: "环保", scope: { corpus_id: "c-zh" }, collocate } });

    // another range of the user's is searched without the condition
    act(() => shell.pickScope({ corpus_id: "c-en" }));
    fireEvent.click(await screen.findByRole("button", { name: /^检索$/ }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ query: "环保", scope: { corpus_id: "c-en" } });
    expect(bodies[2]).not.toHaveProperty("collocate");
    await waitFor(() => expect(screen.queryByText(/含 政策/, { selector: ".chain .clip-text" })).toBeNull(), WAIT);
  }, SLOW);

  it("opens a distribution part's examples under the same conditions and restores the search", async () => {
    const bodies: Record<string, unknown>[] = [];
    const distPosts: Record<string, unknown>[] = [];
    const dist: StatResult = {
      id: "sd-1",
      project_id: "p1",
      method: "distribution",
      params: { ...counted("waste"), by: "position", bins: 10 },
      scope: SCOPE_NAME,
      index_version: "v1",
      totals: { tokens: 40000 },
      columns: [
        { key: "bin", label: "区间", type: "string" },
        { key: "hits", label: "命中", type: "number" },
      ],
      rows: [
        {
          key: "0",
          values: { bin: "0–10%", hits: 12, per_million: 300 },
          search: { query: "waste", scope: { corpus_id: "c-en", position: { bin: 0, bins: 10 } } },
        },
      ],
      row_count: 1,
      created_at: "2026-12-09T10:00:00Z",
    };
    mockWorkspace([dist], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path === "/api/stats/distribution" && init?.method === "POST") {
        distPosts.push(JSON.parse(String(init.body)));
        return json(succeeded("j-dist", "sd-1"));
      }
      if (path === "/api/jobs/j-dist") return json(succeeded("j-dist", "sd-1"));
      return undefined;
    });
    renderWorkspace(`${EN_URL}&sort=left3`);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    await computeDistribution("文档位置");
    await waitFor(() => expect(distPosts).toHaveLength(1), WAIT);
    expect(distPosts[0]).toMatchObject({ by: "position", search: { definition: { query: "waste", scope: { corpus_id: "c-en" } }, index_version: "v1" } });
    const part = await waitFor(() => {
      const p = distPart("0–10%");
      expect(p).not.toBeNull();
      return p!;
    }, WAIT);
    fireEvent.click(part);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "waste", scope: { corpus_id: "c-en", position: { bin: 0, bins: 10 } }, match: "word", sort: "left3" });
    expect(bodies[1]).not.toHaveProperty("collocate");

    fireEvent.click(part);
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ query: "waste", scope: { corpus_id: "c-en" }, sort: "left3" });
    expect(bodies[2]).not.toHaveProperty("scope.position");
  }, SLOW);
});

/* ------------------------------------------------------------------ distribution parts */

const ZH_Q = "能源 | 環保";
const ZH_SCOPE = { corpus_id: "c-zh" };
const ZH_PART_SCOPE = { corpus_id: "c-zh", position: { bin: 0, bins: 10 } };

function distStat(id: string, by: string, query: string, scope: { corpus_id: string }, rows: StatResult["rows"]): StatResult {
  return {
    id,
    project_id: "p1",
    method: "distribution",
    params: { ...counted(query, scope.corpus_id), by, bins: 10 },
    scope: { ...scope, subcorpus_id: null, name: "范围" },
    index_version: "v1",
    totals: { tokens: 30000 },
    columns: [
      { key: "bin", label: "区间", type: "string" },
      { key: "hits", label: "命中", type: "number" },
    ],
    rows,
    row_count: rows.length,
    created_at: "2026-12-10T10:00:00Z",
  };
}

/** Search answers: pages of a two-page result, or the two examples of a distribution part. */
function distSearch(bodies: Record<string, unknown>[]) {
  return (b: Record<string, unknown>) => {
    const part = !!(b.scope as { position?: unknown }).position;
    return json({
      search_id: `sid-${bodies.length}`,
      ...ran(b),
      no_cross: b.no_cross ?? false,
      parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
      script_variants: b.script_variants === true,
      searched_query: b.query,
      counts: part ? { hits: 2, sentences: 2, documents: 2, complete: true } : { hits: 75, sentences: 70, documents: 12, complete: true },
      sort_applied: true,
      items: Array.from({ length: part ? 2 : 3 }, (_, idx) => ({ ...KWIC_ITEM, hit_id: `h-${idx}`, sentence_index: idx, match: "能源" })),
      page: b.page ?? 1,
      page_size: 50,
      ...(b.seed != null ? { seed: b.seed } : {}),
    });
  };
}

/** Distribution jobs by what they are split by: POST /stats/distribution → j-dist-<by> → the stat of it. */
function distJobs(distPosts: Record<string, unknown>[], stats: Record<string, StatResult>) {
  return (path: string, init?: RequestInit) => {
    if (path === "/api/stats/distribution" && init?.method === "POST") {
      const b = JSON.parse(String(init.body));
      distPosts.push(b);
      return json(succeeded(`j-dist-${b.by}`, stats[b.by].id));
    }
    const m = /^\/api\/jobs\/j-dist-(.+)$/.exec(path);
    if (m) return json(succeeded(`j-dist-${m[1]}`, stats[m[1]].id));
    return undefined;
  };
}

/** Picks a field in 分布 [字段 ▾] and presses 计算. */
async function computeDistribution(label: string) {
  fireEvent.mouseDown(document.querySelector(".sum-dist .ant-select-selector")!);
  const dd = await waitFor(() => {
    const open = [...document.querySelectorAll<HTMLElement>(".ant-select-dropdown")].filter((d) => !d.classList.contains("ant-select-dropdown-hidden"));
    expect(open.length).toBeGreaterThan(0);
    return open[open.length - 1];
  }, WAIT);
  fireEvent.click(option(dd, label));
  const calc = await waitFor(() => {
    const b = [...document.querySelectorAll<HTMLButtonElement>(".sum-dist button")].find((x) => x.textContent?.trim() === "计算");
    expect(b).toBeTruthy();
    return b!;
  }, WAIT);
  fireEvent.click(calc);
}

// Controls looked up directly: role queries re-read every stylesheet the earlier tests injected (jsdom
// getComputedStyle), which made this group take seconds per query in a full run.
const distPart = (label: string) => document.querySelector<HTMLButtonElement>(`.distbar button[aria-label^="${label} "]`);
const clearPartBtn = () => document.querySelector<HTMLButtonElement>('.dist-row .filter-chip button[aria-label="清除筛选"]');
const ctxTab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="语境长度"] button')].find((b) => b.textContent === label)!;

describe("P13 UI B — distribution parts", () => {
  it("opens a Chinese part with the distribution's own query, and restores the search on its page", async () => {
    shellStore.scope = ZH_SCOPE;
    const bodies: Record<string, unknown>[] = [];
    const distPosts: Record<string, unknown>[] = [];
    const pos = distStat("sd-zh", "position", ZH_Q, ZH_SCOPE, [
      { key: "0", values: { bin: "0–10%", hits: 2, per_million: 300 }, search: { query: ZH_Q, scope: ZH_PART_SCOPE }},
      { key: "1", values: { bin: "10–20%", hits: 1, per_million: 150 }, search: { query: ZH_Q, scope: { ...ZH_PART_SCOPE, position: { bin: 1, bins: 10 } } } },
    ]);
    mockWorkspace([pos], bodies, distSearch(bodies), distJobs(distPosts, { position: pos }));
    renderWorkspace(searchHref("p1", { query: ZH_Q, scope: ZH_SCOPE }, { sort: "random", seed: 42 }));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    fireEvent.click(ctxTab("40 字"));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    await settled();
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!);
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ page: 2, sort: "random", seed: 42, context: { unit: "char", size: 40 } });
    await settled();

    await computeDistribution("文档位置");
    await waitFor(() => expect(distPosts).toHaveLength(1), WAIT);
    expect(distPosts[0]).toMatchObject({ by: "position", search: { definition: { query: ZH_Q, scope: ZH_SCOPE } } });
    await waitFor(() => expect(distPart("0–10%")).not.toBeNull(), WAIT);
    fireEvent.click(distPart("0–10%")!);

    // the examples use the part's own query and range, under the conditions the distribution counted with
    await waitFor(() => expect(bodies).toHaveLength(4), WAIT);
    expect(bodies[3]).toMatchObject({ query: ZH_Q, scope: ZH_PART_SCOPE, match: "word", page: 1 });
    expect(bodies[3]).not.toHaveProperty("script_variants");
    expect(bodies[3]).not.toHaveProperty("search_id");
    expect(bodies[3]).not.toHaveProperty("collocate");
    await settled();
    // the address and the history have the part, so a reload or a shared link counts the same hits
    const part = { query: ZH_Q, scope: ZH_PART_SCOPE };
    await waitFor(() => expect(readSearch(new URLSearchParams(address.split("?")[1])).definition).toMatchObject(part), WAIT);
    expect(loadHistory(OWNER, "p1")[0].definition).toMatchObject(part);
    expect(document.querySelector('[aria-label="简繁通查"]')?.getAttribute("aria-checked")).toBe("false");
    // opening the part does not recompute the distribution: the part still says 2
    await new Promise((r) => setTimeout(r, 300));
    expect(distPosts).toHaveLength(1);
    expect(distPart("0–10%")?.getAttribute("aria-label")).toBe("0–10% 2 次");

    // 清除筛选 restores the search: context, order, seed and the page it was on
    fireEvent.click(clearPartBtn()!);
    await waitFor(() => expect(bodies).toHaveLength(5), WAIT);
    expect(bodies[4]).toMatchObject({ query: ZH_Q, scope: ZH_SCOPE, context: { unit: "char", size: 40 }, sort: "random", seed: 42, page: 2 });
    expect(bodies[4]).not.toHaveProperty("search_id");
    expect(bodies[4]).not.toHaveProperty("script_variants");
    await settled();
    await waitFor(() => expect(address).not.toContain("part="), WAIT);
    expect(document.querySelector(".card-foot .num")?.textContent).toMatch(/^51–/);
    expect(clearPartBtn()).toBeNull();
    expect(distPosts).toHaveLength(1);
  }, SLOW);

  it("undoes an open part before computing another field, so the search is never left filtered without 清除筛选", async () => {
    const bodies: Record<string, unknown>[] = [];
    const distPosts: Record<string, unknown>[] = [];
    const EN_PART = { corpus_id: "c-en", position: { bin: 0, bins: 10 } };
    const pos = distStat("sd-en", "position", "waste", { corpus_id: "c-en" }, [
      { key: "0", values: { bin: "0–10%", hits: 23, per_million: 300 }, search: { query: "waste", scope: EN_PART }},
    ]);
    const genre = distStat("sd-genre", "meta:genre", "waste", { corpus_id: "c-en" }, []);
    mockWorkspace([pos, genre], bodies, distSearch(bodies), distJobs(distPosts, { position: pos, "meta:genre": genre }));
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    await computeDistribution("文档位置");
    await waitFor(() => expect(distPart("0–10%")).not.toBeNull(), WAIT);
    fireEvent.click(distPart("0–10%")!);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "waste", scope: EN_PART });
    await settled();
    expect(clearPartBtn()).not.toBeNull();

    await computeDistribution("体裁");
    // the part is undone first: the search over the whole range runs again
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ query: "waste", scope: { corpus_id: "c-en" }, page: 1 });
    await waitFor(() => expect(distPosts).toHaveLength(2), WAIT);
    expect(distPosts[1]).toMatchObject({ by: "meta:genre", search: { definition: { query: "waste", scope: { corpus_id: "c-en" } } } });
    expect(await screen.findByText("无体裁数据", {}, WAIT)).toBeTruthy();
    await settled();
    expect(clearPartBtn()).toBeNull();
  }, SLOW);
});

describe("P13 UI B — results bound to the search they came from", () => {
  it("keeps a new search usable when an earlier search's export answers SEARCH_EXPIRED late", async () => {
    const bodies: Record<string, unknown>[] = [];
    const exports: Record<string, unknown>[] = [];
    let answer: (r: Response) => void = () => {};
    const late = new Promise<Response>((r) => (answer = r));
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path !== "/api/search/export") return undefined;
      exports.push(JSON.parse(String(init?.body)));
      return late;
    });
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ search_id: "sid-1", query: "waste" });

    // a new search while the export is still being submitted
    fireEvent.change(queryInput(), { target: { value: "supply" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.query-card form button[type="submit"]')!);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "supply" });
    await settled();

    await act(async () => answer(apiErr(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")));
    // only a notice: the search on screen is not the one the export was started from
    await waitFor(() => expect(document.querySelector(".ant-message")?.textContent).toContain("检索结果已失效，请重新检索"), WAIT);
    // the submission has settled (the menu opens again) before the page is judged
    await waitFor(() => expect(exportBtn().disabled).toBe(false), WAIT);
    expect(retryBtn()).toBeUndefined();
    expect(document.querySelector(".results-row .alert.err")).toBeNull();
    const pins = [...document.querySelectorAll<HTMLButtonElement>('tr[data-row] button[aria-label="插入"]')];
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.every((b) => !b.disabled)).toBe(true);
    expect((await exportItem()).getAttribute("aria-disabled")).not.toBe("true");
  }, SLOW);

  it("a row names the range of its search as a term example; with another range picked it waits for 检索 (contracts/p15.md 4.5)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const examples: Record<string, unknown>[] = [];
    const term = {
      id: "t1",
      project_id: "p1",
      term: "waste",
      language: "en",
      translations: [],
      definition: "",
      domain: "",
      examples: [],
      source: "manual",
      status: "confirmed",
      created_by: OWNER.id,
      confirmed_by: OWNER.id,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path === "/api/projects/p1/kb/terms") return json({ items: [term], total: 1 });
      if (path === "/api/search/context") return json({ document: { id: "d1", title: "环保报告" }, sentences: [{ index: 0, text: "Reduce food waste.", highlight: null }] });
      if (path === "/api/kb/terms/t1/examples" && init?.method === "POST") {
        examples.push(JSON.parse(String(init.body)));
        return json(term);
      }
      return undefined;
    });
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    // the user picks another range; the English rows stay on screen, greyed, and say why on hover
    const addTerm = () => document.querySelector<HTMLButtonElement>('tr[data-row="h-0"] button[aria-label="加入术语例句"]')!;
    act(() => shell.pickScope({ corpus_id: "c-zh" }));
    await waitFor(() => expect(document.querySelector(".query-input")?.getAttribute("placeholder")).toBe("需要/v +工作"), WAIT);
    expect(bodies).toHaveLength(1);
    expect(addTerm().disabled).toBe(true);
    fireEvent.mouseEnter(addTerm().closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("范围或查询式已改，请重新检索");

    act(() => shell.pickScope({ corpus_id: "c-en" }));
    await waitFor(() => expect(addTerm().disabled).toBe(false), WAIT);
    expect(bodies).toHaveLength(1);
    fireEvent.click(addTerm());
    const pop = await waitFor(() => {
      const p = document.querySelector<HTMLElement>(".ant-popover:not(.ant-popover-hidden) .ant-select-selector");
      expect(p).not.toBeNull();
      return p!;
    }, WAIT);
    fireEvent.mouseDown(pop);
    const dd = await waitFor(() => {
      const open = [...document.querySelectorAll<HTMLElement>(".ant-select-dropdown")].filter((d) => !d.classList.contains("ant-select-dropdown-hidden"));
      expect(open.length).toBeGreaterThan(0);
      expect(open[open.length - 1].querySelector('.ant-select-item-option[title="waste"]')).not.toBeNull();
      return open[open.length - 1];
    }, WAIT);
    fireEvent.click(option(dd, "waste"));
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>(".ant-popover button")].find((b) => b.textContent?.trim() === "加入")!);
    await waitFor(() => expect(examples).toHaveLength(1), WAIT);
    expect(examples[0]).toMatchObject({ document_id: "d1", source: "环保报告 · 句 1 · EEB 英文" });
  }, SLOW);
});

/* ------------------------------------------------------------------ browser test B41, B42 */

const CHARACTER_MATCH_ONLY = "按字符匹配只用于单个、不带通配符的中文词";

describe("P13 UI B — fixes after the browser test", () => {
  it("hides 术语 on hit rows from a viewer, as it hides 钉住; an editor keeps both (B41)", async () => {
    const items = [
      { ...KWIC_ITEM, hit_id: "h-one", cross_sentence: false },
      { ...KWIC_ITEM, hit_id: "h-cross", left: "Reduce ", match: "waste. Food ", right: "matters.", start_cp: 7, end_cp: 18, sentence_index: 1, cross_sentence: true },
    ];
    const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`)!;
    const termBtn = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label="加入术语例句"]');
    const pinBtn = (id: string) => row(id).querySelector<HTMLButtonElement>('button[aria-label="插入"]');
    async function open(role: Project["role"]) {
      const bodies: Record<string, unknown>[] = [];
      const spy = mockWorkspace(
        [],
        bodies,
        (b) =>
          json({
            search_id: "sid-role",
            ...ran(b),
            parse: { ok: true, error: null, anchor: "waste", conditions: [], tokens: [] },
            counts: { hits: 2, documents: 1, complete: true },
            sort_applied: true,
            items,
            page: 1,
            page_size: 50,
          }),
        (path) => (path === "/api/projects/p1" ? json({ id: "p1", name: "测试项目", role, created_at: "2026-12-01T00:00:00Z" }) : undefined),
      );
      const v = renderWorkspace(EN_URL);
      await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
      await settled();
      return { v, spy };
    }

    const viewer = await open("viewer");
    // the role has arrived once 钉住 is gone (the evidence basket reads the same project)
    await waitFor(() => expect(pinBtn("h-one")).toBeNull(), WAIT);
    expect(termBtn("h-one")).toBeNull();
    // nor the greyed copy on a hit across a sentence end
    expect(termBtn("h-cross")).toBeNull();
    expect(document.querySelector(".kwic .act-term")).toBeNull();
    viewer.v.unmount();
    viewer.spy.mockRestore();

    await open("editor");
    await waitFor(() => expect(pinBtn("h-one")?.disabled).toBe(false), WAIT);
    expect(termBtn("h-one")?.disabled).toBe(false);
    expect(termBtn("h-cross")?.disabled).toBe(true);
  }, SLOW);

  it("replays a saved character query of another range without a parse error while its parse is pending (B42)", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const bodies: Record<string, unknown>[] = [];
    const parses: Record<string, unknown>[] = [];
    const held: { release?: () => void } = {};
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path !== "/api/search/parse") return undefined;
      const b = JSON.parse(String(init?.body));
      parses.push(b);
      // as the server: character matching takes one plain string with Han characters only
      if (b.match === "substring" && !/\p{Script=Han}/u.test(String(b.query))) {
        return json({ ok: false, anchor: "", conditions: [], tokens: [], error: { position: 0, message: CHARACTER_MATCH_ONLY, code: "VALIDATION_ERROR" } });
      }
      const ok = json({ ok: true, error: null, anchor: b.query ?? "", conditions: [], tokens: [] });
      // the saved query's parse is held until the test lets it answer
      if (b.query === "佛得") return new Promise<Response>((resolve) => (held.release = () => resolve(ok)));
      return ok;
    });
    renderWorkspace("/p/p1/search?q=water&corpus=c-en");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    const line = () => document.querySelector(".q-tools .parse")?.textContent ?? "";
    await waitFor(() => expect(line()).toContain("可检索"), WAIT);

    // the command palette opens the saved Chinese query on this English search
    act(() => navigateTo(searchHref("p1", { query: "佛得", scope: { corpus_id: "c-zh" }, match: "substring" }, { sort: "random", seed: 830232689 })));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ query: "佛得", match: "substring", sort: "random", seed: 830232689, scope: { corpus_id: "c-zh" } });
    await waitFor(() => expect(parses.some((b) => b.query === "佛得")).toBe(true), WAIT);
    expect(held.release).toBeTypeOf("function");
    // pending: the line says so, 检索 stays usable, nothing from the previous query or range shows
    expect(line()).toContain("解析中");
    expect(document.body.textContent).not.toContain(CHARACTER_MATCH_ONLY);
    await waitFor(() => expect((screen.getByRole("button", { name: /^检索$/ }) as HTMLButtonElement).disabled).toBe(false), WAIT);
    expect(queryInput().className).not.toContain("bad");
    expect(document.body.textContent).not.toContain(CHARACTER_MATCH_ONLY);
    // the character check only ever saw the query with its own range
    expect(parses.filter((b) => b.match === "substring")).toEqual([{ query: "佛得", match: "substring", scope: { corpus_id: "c-zh" } }]);

    await act(async () => held.release!());
    await waitFor(() => expect(line()).toContain("可检索"), WAIT);
    expect(document.body.textContent).not.toContain(CHARACTER_MATCH_ONLY);
  }, SLOW);
});

/* ------------------------------------------------------------------ conditions between the search and the statistics */

const PARALLEL: Corpus = { ...CORPORA[0], id: "c-par", name: "平行语料", parallel: true };
const layerOf = (id: string, kind: string, corpus_id: string, name: string, updated_at = "2026-12-01T00:00:00Z") =>
  ({ id, project_id: "p1", corpus_id, kind, name, status: "ready", created_at: updated_at, updated_at });

/** Parallel corpus and annotation layers on top of the common data. */
const withLayers = (layers: unknown[], more?: (path: string, init?: RequestInit) => Response | undefined) => (path: string, init?: RequestInit) => {
  if (path === "/api/corpora") return json({ items: [...CORPORA, PARALLEL], total: 3 });
  if (path === "/api/projects/p1/layers") return json({ items: layers, total: layers.length });
  return more?.(path, init);
};

describe("P15 — conditions a statistic was counted with", () => {
  const aligned = { op: "+" as const, query: "的" };
  const DIST: StatResult = {
    id: "ad-1",
    project_id: "p1",
    method: "distribution",
    params: { ...counted("{dep=nsubj}", "c-par", { aligned, layers: { dep: "L-dep" }, no_cross: true }), by: "position", bins: 10 },
    scope: { corpus_id: "c-par", subcorpus_id: null, name: "平行语料" },
    index_version: "v1",
    totals: { tokens: 400, documents: 2, hits: 7 },
    columns: [
      { key: "bin", label: "文档位置", type: "string" },
      { key: "hits", label: "命中数", type: "number" },
    ],
    rows: [{ key: "70", values: { bin: "70–80%", hits: 7 }, search: { query: "{dep=nsubj}", scope: { corpus_id: "c-par" }, layers: { dep: "L-dep" } } }],
    row_count: 1,
    created_at: "2026-12-09T10:00:00Z",
  };
  const LAYERS = [layerOf("L-pos", "pos", "c-par", "词性校对"), layerOf("L-dep", "dep", "c-par", "修订版")];
  /** These queries keep to the sentence by default: no condition of the user's. */
  const PARSED = { ok: true, error: null, anchor: "", conditions: [], tokens: [], no_cross_default: true };
  const tags = () => [...document.querySelectorAll(".params .cond-row .filter-chip")].map((t) => t.textContent?.trim());
  const note = () => document.querySelector(".params .cond-note")?.textContent ?? null;

  it("says them in the result; 调整参数 keeps them on the card, × drops one, and another corpus goes without", async () => {
    shellStore.scope = { corpus_id: "c-par" };
    const posts: Record<string, unknown>[] = [];
    const answers = withLayers(LAYERS, (path, init) => {
      if (path === "/api/search/parse") return json(PARSED);
      if (path !== "/api/stats/distribution") return undefined;
      posts.push(JSON.parse(String(init?.body)));
      return json(succeeded(`j-d${posts.length}`, "ad-1"));
    });
    mockWorkspace([DIST], [], undefined, answers);
    renderWorkspace("/p/p1/stats?stat=ad-1");
    await waitFor(() => expect(document.querySelector(".res-basis")?.textContent).toContain("标注层：依存「修订版」"), WAIT);
    const meta = document.querySelector(".res-basis")!.textContent!;
    expect(meta).toContain("译文含 的");
    expect(meta).not.toContain("词性校对");

    fireEvent.click(buttonText("调整参数")!);
    await waitFor(() => expect(tags()).toEqual(["译文含 的", "标注层：依存「修订版」"]), WAIT);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toMatchObject({ by: "position", search: { definition: { query: "{dep=nsubj}", scope: { corpus_id: "c-par" }, aligned, layers: { dep: "L-dep" } } } });

    await waitFor(() => expect(buttonText("调整参数")).toBeTruthy(), WAIT);
    fireEvent.click(buttonText("调整参数")!);
    fireEvent.click(await screen.findByRole("button", { name: "去掉 译文含 的" }, WAIT));
    await waitFor(() => expect(tags()).toEqual(["标注层：依存「修订版」"]), WAIT);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(2), WAIT);
    const sent = (i: number) => (posts[i].search as { definition: SearchDefinition }).definition;
    expect(sent(1)).toMatchObject({ query: "{dep=nsubj}", layers: { dep: "L-dep" } });
    expect(sent(1)).not.toHaveProperty("aligned");

    act(() => shell.pickScope({ corpus_id: "c-en" }));
    await waitFor(() => expect(tags()).toEqual([]), WAIT);
    expect(note()).toBe("已换语料，去掉了标注层条件");
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(3), WAIT);
    expect(sent(2)).toMatchObject({ scope: { corpus_id: "c-en" }, query: "{dep=nsubj}" });
    expect(sent(2)).not.toHaveProperty("aligned");
    expect(sent(2)).not.toHaveProperty("layers");
  }, SLOW);

  it("a breakdown counts again on its layer", async () => {
    shellStore.scope = { corpus_id: "c-par" };
    const posts: Record<string, unknown>[] = [];
    const stat: StatResult = { ...BREAKDOWN, id: "abd-dep", scope: DIST.scope, params: { ...BREAKDOWN.params, ...counted("{dep=nsubj}", "c-par", { layers: { dep: "L-dep" }, no_cross: true }), by: "word" } };
    const answers = withLayers(LAYERS, (path, init) => {
      if (path === "/api/search/parse") return json(PARSED);
      if (path !== "/api/stats/breakdown") return undefined;
      posts.push(JSON.parse(String(init?.body)));
      return json(succeeded("j-b", "abd-dep"));
    });
    mockWorkspace([stat], [], undefined, answers);
    renderWorkspace("/p/p1/stats?stat=abd-dep");
    await waitFor(() => expect(document.querySelector(".res-basis")?.textContent).toContain("标注层：依存「修订版」"), WAIT);
    fireEvent.click(buttonText("调整参数")!);
    await waitFor(() => expect(tags()).toEqual(["标注层：依存「修订版」"]), WAIT);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toMatchObject({ by: "word", search: { definition: { query: "{dep=nsubj}", layers: { dep: "L-dep" } } } });
  }, SLOW);

  it("the reason a calculation was refused goes away with the range it was about", async () => {
    mockStats([BREAKDOWN], (path) => (path === "/api/stats/frequency" ? apiErr(422, "VALIDATION_ERROR", "「EEB 英文」没有词性标注") : undefined));
    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    fireEvent.click(submitStatsBtn());
    expect(await screen.findByText("「EEB 英文」没有词性标注", {}, WAIT)).toBeTruthy();
    // also when another method is open meanwhile
    clickTab("n-gram");
    act(() => shell.pickScope({ corpus_id: "c-zh" }));
    clickTab("频次");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    expect(screen.queryByText("「EEB 英文」没有词性标注")).toBeNull();
  }, SLOW);
});

describe("P15 — the search on screen and the conditions typed", () => {
  const searchBtn = () => document.querySelector<HTMLButtonElement>('.query-card form button[type="submit"]')!;
  const crossBox = () => screen.getByRole("checkbox", { name: "不跨句、不跨标点" }) as HTMLInputElement;
  const results = () => document.querySelector<HTMLElement>(".results-row")!;
  const type = (q: string) => fireEvent.change(queryInput(), { target: { value: q } });
  async function searchFor(q: string) {
    type(q);
    await waitFor(() => expect(searchBtn().disabled).toBe(false), WAIT);
    fireEvent.click(searchBtn());
  }
  /** The server's default of 不跨句、不跨标点: on for a query with a tag. */
  const crossDefault = (q: unknown) => String(q).includes("/");
  const parsed = (q: unknown) => ({ ok: true, error: null, anchor: q, conditions: [], tokens: [], no_cross_default: crossDefault(q) });
  const page = (b: Record<string, unknown>, n: number, hits = 190) =>
    json({
      search_id: `sid-${n}`,
      ...ran(b, crossDefault(b.query)),
      no_cross: b.no_cross ?? crossDefault(b.query),
      parse: parsed(b.query),
      counts: { hits, sentences: hits, documents: 2, complete: true },
      sort_applied: true,
      items: [KWIC_ITEM],
      page: 1,
      page_size: 50,
    });
  const parse = (path: string, init?: RequestInit) => (path === "/api/search/parse" ? json(parsed(JSON.parse(String(init?.body)).query)) : undefined);

  it("不跨句、不跨标点 in a link is no change of the user's when it is the query's default", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, (b) => page(b, bodies.length), parse);
    const { unmount } = renderWorkspace(`${EN_URL}&nc=0`);
    await settled();
    expect(bodies[0]).toMatchObject({ query: "waste", no_cross: false });
    expect(crossBox().checked).toBe(false);
    await searchFor("waste/NOUN and");
    await waitFor(() => expect(bodies.at(-1)!.query).toBe("waste/NOUN and"), WAIT);
    expect(bodies.at(-1)).not.toHaveProperty("no_cross");
    await waitFor(() => expect(crossBox().checked).toBe(true), WAIT);
    // each is kept with what it was searched with
    expect(loadHistory(OWNER, "p1").map((h) => [h.definition.query, h.definition.no_cross])).toEqual([
      ["waste/NOUN and", true],
      ["waste", false],
    ]);
    unmount();

    // another value than the default stays the user's
    const { unmount: close } = renderWorkspace(`${EN_URL}&nc=1`);
    await settled();
    await searchFor("waste");
    await searchFor("recycling");
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "recycling", no_cross: true }), WAIT);
    close();
  }, SLOW);

  it("a search counted on the index stays on it; the user's next query takes the corpus's default layer again", async () => {
    const bodies: Record<string, unknown>[] = [];
    const layers = [layerOf("L-dep", "dep", "c-en", "修订版")];
    const dep = (b?: Record<string, unknown>) => (b?.layers as { dep?: string } | undefined)?.dep ?? null;
    mockWorkspace([], bodies, (b) => page(b, bodies.length, dep(b) ? 7 : 6), withLayers(layers, parse));
    // a link with a range is whole: no layer named is the index
    renderWorkspace(searchHref("p1", { query: "{dep=nsubj}", scope: { corpus_id: "c-en" } }));
    await settled();
    const depSelect = () => document.querySelector(".layer-pick .ant-select-selection-item")?.textContent;
    // the layers have arrived by now
    await waitFor(() => expect(depSelect()).toBe("依存：系统层"), WAIT);
    expect(bodies.map(dep)).toEqual([null]);
    expect(document.querySelector(".sum-counts")!.textContent).toContain("6次");
    // a reload opens the same search
    const layerIn = () => new URL(address, "http://x").searchParams.get("dep_layer");
    expect(layerIn()).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "整句" }));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ context: { unit: "sentence" } }), WAIT);
    await settled();

    await searchFor("{dep=obj}");
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ query: "{dep=obj}", layers: { dep: "L-dep" } }), WAIT);
    await settled();
    await waitFor(() => expect(layerIn()).toBe("L-dep"), WAIT);
    expect(bodies.map(dep)).toEqual([null, null, "L-dep"]);

    // the history opens it on the index again
    fireEvent.click(screen.getByRole("button", { name: "查询历史" }));
    fireEvent.click([...document.querySelectorAll<HTMLElement>(".hist-item")].find((x) => x.textContent?.includes("nsubj"))!);
    await waitFor(() => expect(bodies.at(-1)!.query).toBe("{dep=nsubj}"), WAIT);
    await settled();
    expect(bodies.slice(3).map(dep)).toEqual([null]);
  }, SLOW);

  it("greys the results once the query or the range differs; a switch then waits for 检索, and the old conditions bring them back", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, (b) => page(b, bodies.length), parse);
    renderWorkspace(EN_URL);
    await settled();
    await waitFor(() => expect(exportBtn().disabled).toBe(false), WAIT);
    const pin = () => document.querySelector<HTMLButtonElement>(".kwic .row-acts button.pin-btn")!;
    const off = () => [results().classList.contains("res-off"), exportBtn().disabled, (document.querySelector('[aria-label="语境长度"] button') as HTMLButtonElement).disabled, pin().disabled];
    const ON = [false, false, false, false];
    const OFF = [true, true, true, true];
    expect(off()).toEqual(ON);

    type("waste/NOUN");
    expect(off()).toEqual(OFF);
    fireEvent.mouseEnter(exportBtn().closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("范围或查询式已改，请重新检索");
    type("waste");
    expect(off()).toEqual(ON);

    // a switch changed meanwhile: the results are back once it is as it was, too
    type("recycling");
    fireEvent.click(crossBox());
    expect(crossBox().checked).toBe(true);
    type("waste");
    expect(off()).toEqual(OFF);
    fireEvent.click(crossBox());
    expect(off()).toEqual(ON);

    act(() => shell.pickScope({ corpus_id: "c-zh" }));
    await waitFor(() => expect(off()).toEqual(OFF), WAIT);
    fireEvent.click(await screen.findByRole("switch", { name: "简繁通查" }, WAIT));
    expect(off()).toEqual(OFF);
    // 简繁通查 is not a condition of the English results
    act(() => shell.pickScope({ corpus_id: "c-en" }));
    await waitFor(() => expect(off()).toEqual(ON), WAIT);
    expect(screen.queryByRole("switch", { name: "简繁通查" })).toBeNull();
    act(() => shell.pickScope({ corpus_id: "c-zh" }));
    await new Promise((r) => setTimeout(r, 400));
    expect(bodies).toHaveLength(1);

    await waitFor(() => expect(searchBtn().disabled).toBe(false), WAIT);
    fireEvent.click(searchBtn());
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ scope: { corpus_id: "c-zh" }, query: "waste", script_variants: true });
    await settled();
    expect(off()).toEqual(ON);
  }, SLOW);

  it("保存 keeps every condition; the history names them (contracts/p15-b.md §2.5)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const saved: Record<string, unknown>[] = [];
    const layers = [layerOf("L-dep", "dep", "c-par", "修订版")];
    mockWorkspace([], bodies, (b) => page(b, bodies.length), withLayers(layers, (path, init) => {
      if (path !== "/api/projects/p1/queries" || init?.method !== "POST") return parse(path, init);
      const b = JSON.parse(String(init.body));
      saved.push(b);
      return json({ id: "sq-9", project_id: "p1", ...b, outdated: false, created_at: "2026-12-09T03:00:00Z" });
    }));
    const definition: SearchDefinition = { query: "{dep=nsubj}", scope: { corpus_id: "c-par" }, aligned: { op: "-", query: "政策" }, layers: { dep: "L-dep" } };
    renderWorkspace(searchHref("p1", definition));
    await settled();
    const conditions = "译文不含 政策 · 标注层：依存「修订版」";
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const modal = await screen.findByRole("dialog", { name: "保存" }, WAIT);
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "主语" } });
    fireEvent.click(within(modal).getByRole("button", { name: /保.?存/ }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0].definition).toMatchObject(definition);
    fireEvent.click(screen.getByRole("button", { name: "查询历史" }));
    expect([...document.querySelectorAll(".hist-item .meta")].slice(0, 2).map((x) => x.textContent)).toEqual([conditions, "平行语料"]);
  }, SLOW);

  it("抽样编码 is off with the reason when nothing was found (B54)", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, (b) => page(b, bodies.length, 0), parse);
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await waitFor(() => expect(buttonText("分析")!.hasAttribute("disabled")).toBe(false), WAIT);
    fireEvent.click(buttonText("分析")!);
    const item = (await screen.findByText(/抽样编码/, {}, WAIT)).closest<HTMLElement>(".ant-dropdown-menu-item")!;
    expect(item.classList.contains("ant-dropdown-menu-item-disabled")).toBe(true);
    expect(item.querySelector("[title]")!.getAttribute("title")).toBe("没有命中");
  }, SLOW);

  it("a layer made by 抽样编码 is never the default one: [标签] keeps to the layer before it unless the sample is chosen", async () => {
    const bodies: Record<string, unknown>[] = [];
    const posts: Record<string, unknown>[] = [];
    const layers = [
      layerOf("L-err", "span", "c-en", "偏误", "2026-12-01T00:00:00Z"),
      { ...layerOf("L-sample", "span", "c-en", "抽样 10", "2026-12-12T00:00:00Z"), meta: { sample: { n: 10, seed: 1 } } },
    ];
    mockWorkspace(
      [],
      bodies,
      (b) => page(b, bodies.length),
      withLayers(layers, (path, init) => {
        if (/^\/api\/stats\/(breakdown|frequency)$/.test(path)) {
          posts.push(JSON.parse(String(init?.body)));
          return json({ id: `j-${posts.length}`, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
        }
        return parse(path, init);
      }),
    );
    // the query alone is searched on the corpus's own layers
    const first = renderWorkspace(`/p/p1/search?q=${encodeURIComponent("[用词]")}`);
    await settled();
    // named in the first request already: left out, the server takes the latest layer
    expect(bodies.map((b) => b.layers)).toEqual([{ span: "L-err" }]);
    first.unmount();
    const chosen = renderWorkspace(searchHref("p1", { query: "[用词]", scope: { corpus_id: "c-en" }, layers: { span: "L-sample" } }));
    await settled();
    expect(bodies.slice(1).map((b) => b.layers)).toEqual([{ span: "L-sample" }]);
    chosen.unmount();

    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    fireEvent.click(await within(await openSelect("单位")).findByTitle("片段标签", {}, WAIT));
    await waitFor(() => expect(submitStatsBtn().disabled).toBe(false), WAIT);
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toMatchObject({ unit: "span_label", layers: { span: "L-err" } });
    clickTab("命中分解");
    fireEvent.change(await screen.findByPlaceholderText("st*e、* * * waste", {}, WAIT), { target: { value: "go[用词]" } });
    fireEvent.click(submitStatsBtn());
    await waitFor(() => expect(posts).toHaveLength(2), WAIT);
    expect(posts[1]).toMatchObject({ search: { definition: { query: "go[用词]", layers: { span: "L-err" } } } });
  }, SLOW);

  it("a hit across a sentence end names its sentences and lists all their translations, from the search alone (B56)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const cross = {
      ...KWIC_ITEM,
      hit_id: "d1:27-39",
      sentence_index: 16,
      left: "Climate change is a global ",
      match: "problem.\nThe",
      right: " plan changed in 2019.",
      start_cp: 27,
      end_cp: 39,
      text_map: [[0, 0]],
      aligned: [{ language: "zh", text: "气候变化是全球问题。" }, { language: "zh", text: "计划在2019年改变了。" }],
      cross_sentence: true,
      sentence_end_index: 17,
    };
    const asked: string[] = [];
    mockWorkspace(
      [],
      bodies,
      (b) => json({ search_id: "s1", ...ran(b), no_cross: false, parse: parsed(b.query), counts: { hits: 2, sentences: 2, documents: 1, complete: true }, sort_applied: true, items: [cross, { ...KWIC_ITEM, aligned: [{ language: "zh", text: "减少厨余。" }] }], page: 1, page_size: 50 }),
      withLayers([], (path, init) => {
        if (path.startsWith("/api/corpora/c-par/documents/")) asked.push(path);
        if (path === "/api/search/context")
          return json({
            document: { id: "d1", metadata: {} },
            sentences: [
              { index: 16, text: "Climate change is a global problem.", highlight: [27, 35] },
              { index: 17, text: "The plan changed in 2019.", highlight: [0, 3] },
            ],
          });
        return parse(path, init);
      }),
    );
    renderWorkspace(searchHref("p1", { query: "* the", scope: { corpus_id: "c-par" } }));
    const locs = () => [...document.querySelectorAll(".kwic .loc")].map((e) => e.textContent);
    await waitFor(() => expect(locs()).toEqual(["句 17–18", "句 1"]), WAIT);
    const al = () => [...document.querySelectorAll(".kwic .al")].map((e) => e.textContent);
    expect(al()).toEqual(["ZH · 气候变化是全球问题。", "ZH · 计划在2019年改变了。", "ZH · 减少厨余。"]);

    fireEvent.click(document.querySelector<HTMLElement>('tr[data-row="d1:27-39"]')!);
    const side = document.querySelector<HTMLElement>(".inspector.ctx")!;
    await waitFor(() => expect([...side.querySelectorAll(".cur .hit")].map((e) => e.textContent)).toEqual(["problem.", "The"]), WAIT);
    expect(side.querySelector(".card-head")!.textContent).toContain("句 17–18");
    expect(side.textContent).toContain("计划在2019年改变了。");
    expect(asked).toEqual([]);
  }, SLOW);

  it("语义 is off with the reason while the corpus has no index (B53)", async () => {
    const waiting = { ...CORPORA[0], status: "indexing", index_version: null, index_progress: { state: "running", done: 28, total: 50, unit: "篇" } } as Corpus;
    mockWorkspace([], [], undefined, (path) => (path === "/api/corpora" ? json({ items: [waiting, CORPORA[1]], total: 2 }) : undefined));
    renderWorkspace("/p/p1/search");
    const tab = (await screen.findByRole("tab", { name: "语义" }, WAIT)) as HTMLButtonElement;
    await waitFor(() => expect(tab.disabled).toBe(true), WAIT);
    expect(tab.title).toBe("「EEB 英文」正在建索引（28 / 50 篇），完成后可检索和计算");
  }, SLOW);
});
