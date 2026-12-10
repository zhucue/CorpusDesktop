import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import * as echarts from "echarts/core";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, MetadataField, Project, SavedQuery, Scope, StatResult, StoplistSummary, User } from "../src/api";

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

import { searchHref } from "../src/components/global/CommandPalette";
import { SUBSTRING_BREAKDOWN_OFF } from "../src/features/search/SearchTools";
import { EvidenceProvider } from "../src/components/global/evidence";
import { loadHistory, pushHistory } from "../src/features/search/history";
import Search from "../src/features/search/Search";
import { recomputeOffReason } from "../src/features/stats/antconc";
import Stats from "../src/features/stats/Stats";
import { notifiedJobs, quietJobs, submittedJobs } from "../src/lib/data";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const apiErr = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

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
    antconc_index: { state: "ready", version: "ac1", tokens: 35401, documents: 50, built_at: "2026-12-07T00:00:00Z" },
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
    antconc_index: { state: "ready", version: "ac-zh", tokens: 24000, documents: 20, built_at: "2026-12-07T00:00:00Z" },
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
    stat_profile: "antconc",
    created_at: "2026-12-01T00:00:00Z",
  };
  if (path === "/api/auth/me") return json(OWNER);
  if (path === "/api/projects/p1") return json(project);
  if (path === "/api/projects") return json({ items: [project], total: 1 });
  if (path === "/api/corpora") return json({ items: opts.corpora ?? CORPORA, total: (opts.corpora ?? CORPORA).length });
  if (path === "/api/projects/p1/subcorpora") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/layers" || path === "/api/label-sets") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/evidence") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/stoplists") return json({ items: [STOPLIST], total: 1 });
  if (path === "/api/projects/p1/stats") return json({ items: [], total: 0 });
  if (path === "/api/projects/p1/queries") return json({ items: opts.queries ?? [], total: (opts.queries ?? []).length });
  if (path === "/api/projects/p1/jobs") return json({ items: [], total: 0, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 0 } });
  if (path === "/api/stats/reference-wordlists") return json([]);
  if (path.endsWith("/metadata-fields")) return json(META_FIELDS);
  return json({});
}

function renderWorkspace(initialEntry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App>
        <EvidenceProvider projectId="p1">
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path="/p/:projectId/stats" element={<Stats />} />
              <Route path="/p/:projectId/search" element={<Search />} />
            </Routes>
          </MemoryRouter>
        </EvidenceProvider>
      </App>
    </QueryClientProvider>,
  );
}

function clickTab(name: string) {
  const bar = document.querySelector<HTMLElement>(".stat-tabs [role=tablist]")!;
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

const NGRAM: StatResult = {
  id: "ang-1",
  project_id: "p1",
  method: "ngrams",
  params: { profile: "antconc", scope: { corpus_id: "c-en" }, n: 3, contains: "waste", min_freq: 1, min_range: 1, stoplist: STOPLIST },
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
      search_query: "municipal solid waste",
      search_profile: "antconc",
      search_scope: { corpus_id: "c-en" },
    },
  ],
  row_count: 1,
  paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
  created_at: "2026-12-09T10:00:00Z",
};

const NGRAM_EMPTY: StatResult = {
  ...NGRAM,
  id: "ang-empty",
  params: { profile: "antconc", scope: { corpus_id: "c-en" }, n: 2, min_freq: 1, min_range: 1 },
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
    profile: "antconc",
    scope: { corpus_id: "c-en" },
    node: "waste",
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
      search_query: "waste",
      search_profile: "antconc",
      search_collocate: { word: "food", window_left: 5, window_right: 5 },
      search_scope: { corpus_id: "c-en" },
    },
    {
      key: "the",
      values: { rank: 2, collocate: "the", freq: 12, freq_left: 8, freq_right: 4, range: 10, freq_scaled: 25680, likelihood: 45.2, effect: -1.42 },
      search_query: "waste",
      search_profile: "antconc",
      search_collocate: { word: "the", window_left: 5, window_right: 5 },
      search_scope: { corpus_id: "c-en" },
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
  params: { ...COLL.params, node: "unicorn" },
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
  params: { profile: "antconc", scope: { corpus_id: "c-en" }, query: "electric", by: "right1", min_freq: 1, min_range: 1 },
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
      search_query: "electric vehicles",
      search_profile: "antconc",
      search_scope: { corpus_id: "c-en" },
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
  params: { ...BREAKDOWN.params, query: "st*z" },
  totals: { tokens: 35401, docs: 50, hits: 0, counted: 0, rows_total: 0, hidden: 0, rows_visible: 0 },
  rows: [],
  row_count: 0,
  paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
};

const PLATFORM_NGRAM: StatResult = {
  id: "png-1",
  project_id: "p1",
  method: "ngrams",
  params: { scope: { corpus_id: "c-en" }, n: 2, unit: "word", min_freq: 2, top: 200 },
  scope: SCOPE_NAME,
  index_version: "v1",
  totals: { tokens: 40000 },
  columns: [
    { key: "item", label: "n-gram", type: "string" },
    { key: "freq", label: "频次", type: "number" },
  ],
  rows: [{ key: "food waste", values: { item: "food waste", freq: 200 }, search_query: '"food" "waste"', search_scope: { corpus_id: "c-en" } }],
  row_count: 1,
  created_at: "2026-12-01T10:00:00Z",
};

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

describe("P13 UI B — AntConc n-gram", () => {
  it("submits AntConc n-gram parameters with a stoplist and shows the result", async () => {
    const posts: Record<string, unknown>[] = [];
    mockStats([NGRAM], (path, body) => {
      if (path !== "/api/stats/ngrams") return undefined;
      posts.push(body);
      return json(succeeded("j-ng", "ang-1"));
    });

    const v = renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("n-gram");
    await waitFor(() => expect(document.querySelector(".profile-bar")).not.toBeNull(), WAIT);
    // AntConc: no POS pattern, unit, 显示 or 排除标点
    expect(screen.queryByText("词性模式", { selector: "label" })).toBeNull();
    expect(screen.queryByText("单位", { selector: "label" })).toBeNull();
    expect(screen.queryByText("显示", { selector: "label" })).toBeNull();
    expect(screen.queryByText("排除标点和数字")).toBeNull();
    fireEvent.click(option(await openSelect("n"), "3"));
    fireEvent.change(screen.getByPlaceholderText("waste"), { target: { value: "waste" } });
    fireEvent.click(await within(await openSelect("停用词表")).findByText(/环保署 57 词/, {}, WAIT));
    fireEvent.click(submitStatsBtn());

    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      project_id: "p1",
      profile: "antconc",
      scope: { corpus_id: "c-en" },
      n: 3,
      contains: "waste",
      min_freq: 1,
      min_range: 1,
      stoplist_id: "sl-1",
    });

    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("municipal solid waste"), WAIT);
    const meta = document.querySelector(".res-meta")?.textContent ?? "";
    expect(meta).toContain("3-gram 35,301 个");
    expect(meta).toContain("种数 29,100");
    expect(meta).toContain("文档内跨句、跨标点");
    expect(meta).toContain("停用词表「环保署 57 词」隐藏 1 项，总词数不变");
    const cells = Array.from(v.container.querySelectorAll(".stat-tbl tbody tr td")).map((td) => td.textContent?.trim());
    expect(cells.slice(0, 6)).toEqual(["2", "municipal solid waste", "64", "27", "1,812.980", "0.540"]);
    expect(document.querySelector(".res-head .tag.t-info")?.textContent).toBe("AntConc 口径");
  }, SLOW);

  it("shows the empty state of a scope without countable words", async () => {
    mockStats([NGRAM_EMPTY]);
    renderWorkspace("/p/p1/stats?stat=ang-empty");
    expect(await screen.findByText("范围内没有可计数的词（AntConc 口径只计字母组成的词）", {}, WAIT)).toBeTruthy();
    const meta = document.querySelector(".res-meta")?.textContent ?? "";
    expect(meta).toContain("0 词次");
    expect(meta).toContain("TTR —");
  }, SLOW);

  it("recomputes an old platform n-gram result into a new AntConc result and keeps the old one", async () => {
    const recomputed: StatResult = { ...NGRAM, id: "ang-rc" };
    const posts: { path: string; body: unknown }[] = [];
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/png-1/recompute") {
        posts.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
        return json(succeeded("j-rc", "ang-rc"));
      }
      if (url.pathname === "/api/jobs/j-rc") return json(succeeded("j-rc", "ang-rc"));
      if (url.pathname === "/api/stats/png-1") return json(PLATFORM_NGRAM);
      if (url.pathname === "/api/stats/ang-rc") {
        fetched.push(url.pathname);
        return json(recomputed);
      }
      return commonGet(url.pathname);
    });
    const first = renderWorkspace("/p/p1/stats?stat=png-1");
    const btn = (await screen.findByRole("button", { name: "按 AntConc 口径重算" }, WAIT)) as HTMLButtonElement;
    expect(document.querySelector(".res-head .tag.t-gray")?.textContent).toBe("平台口径");
    fireEvent.click(btn);
    await waitFor(() => expect(posts).toEqual([{ path: "/api/stats/png-1/recompute", body: { profile: "antconc" } }]), WAIT);
    // the new result has its own id and shows in the AntConc profile
    await waitFor(() => expect(document.querySelector(".res-head .tag.t-info")?.textContent).toBe("AntConc 口径"), WAIT);
    expect(fetched).toContain("/api/stats/ang-rc");
    expect(first.container.querySelector(".stat-tbl")?.textContent).toContain("municipal solid waste");
    first.unmount();
    // the old platform result still opens
    renderWorkspace("/p/p1/stats?stat=png-1");
    await waitFor(() => expect(document.querySelector(".res-head .tag.t-gray")?.textContent).toBe("平台口径"), WAIT);
    expect(document.querySelector(".stat-tbl")?.textContent).toContain("food waste");
  }, SLOW);
});

describe("P13 UI B — recompute eligibility of n-gram, collocations and breakdown", () => {
  it("mirrors the server's conversion rules", () => {
    const coll = (params: Record<string, unknown>): StatResult => ({ ...PLATFORM_NGRAM, method: "collocations", params });
    const bd = (params: Record<string, unknown>): StatResult => ({ ...PLATFORM_NGRAM, method: "breakdown", params });
    expect(recomputeOffReason(PLATFORM_NGRAM)).toBeNull();
    expect(recomputeOffReason({ ...PLATFORM_NGRAM, params: { ...PLATFORM_NGRAM.params, pos_pattern: ["NOUN", "NOUN"] } })).toBe("该结果用了词性条件");
    expect(recomputeOffReason(coll({ scope: { corpus_id: "c-en" }, node: "waste", window: 5, unit: "word" }))).toBeNull();
    expect(recomputeOffReason(coll({ scope: { corpus_id: "c-en" }, node: "waste/n", window: 5, unit: "word" }))).toBe("节点含 AntConc 口径不支持的词性或同句等条件");
    expect(recomputeOffReason(coll({ scope: { corpus_id: "c-en" }, node: "waste", window: 12, unit: "word" }))).toBe("窗口超过 10 词");
    expect(recomputeOffReason(bd({ scope: { corpus_id: "c-en" }, query: "st*e", by: "meta:genre" }))).toBeNull();
    expect(recomputeOffReason(bd({ scope: { corpus_id: "c-en" }, query: "st*e", by: "pos" }))).toBe(
      "该结果按词性分解，AntConc 口径只按词形、左一词、右一词或元数据分解",
    );
    expect(recomputeOffReason(bd({ scope: { corpus_id: "c-en" }, query: "电/n", by: "word" }))).toBe("查询式含 AntConc 口径不支持的词性或条件");
  });
});

describe("P13 UI B — AntConc collocations", () => {
  it("refuses an unsupported node and a 0 — 0 window, then submits the AntConc parameters", async () => {
    const posts: Record<string, unknown>[] = [];
    mockStats([COLL], (path, body) => {
      if (path !== "/api/stats/collocations") return undefined;
      posts.push(body);
      return json(succeeded("j-coll", "ac-pos"));
    });

    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("搭配");
    const nodeInput = () => screen.getByPlaceholderText("waste / st*e") as HTMLInputElement;

    // unsupported syntax: the field says so and offers the platform profile
    fireEvent.change(nodeInput(), { target: { value: "waste/n" } });
    expect(await screen.findByText("AntConc 口径不支持词性等条件", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "切换到平台口径" }));
    await waitFor(() => expect(screen.getByText("窗口 ±", { selector: "label" })).toBeTruthy(), WAIT);
    expect((screen.getByPlaceholderText("翻译/v") as HTMLInputElement).value).toBe("waste/n");

    // back to AntConc: one 窗口 field (左 — 右); both 0 is refused
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("AntConc 口径"));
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
    expect(posts[0]).toMatchObject({
      profile: "antconc",
      node: "waste",
      window_left: 0,
      window_right: 5,
      likelihood: "ll4",
      threshold: "p05_bonf",
      effect: "mi",
      min_freq: 1,
      min_range: 1,
    });
    expect(posts[0]).not.toHaveProperty("window");
    expect(posts[0]).not.toHaveProperty("measures");
  }, SLOW);

  it("shows the table without Freq(Scaled), one 回到例句 per row and a network of positive collocates only", async () => {
    mockStats([COLL]);
    const v = renderWorkspace("/p/p1/stats?stat=ac-pos");
    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("food"), WAIT);
    const headers = Array.from(v.container.querySelectorAll(".stat-tbl thead th")).map((th) => th.textContent?.trim());
    expect(headers).toEqual(["名次", "搭配词", "共现", "左频次", "右频次", "文档数", "LL", "MI", ""]);
    expect(screen.queryByText("右侧")).toBeNull();
    expect(screen.getAllByRole("button", { name: /回到例句/ })).toHaveLength(2);
    const meta = document.querySelector(".res-meta")?.textContent ?? "";
    expect(meta).toContain("节点「waste」497 次");
    expect(meta).toContain("窗口 左 5 — 右 5");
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

describe("P13 UI B — AntConc breakdown", () => {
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("命中分解");
    fireEvent.change(await screen.findByPlaceholderText(/对应 AntConc 的 Cluster/, {}, WAIT), { target: { value: "electric" } });
    const byDd = await openSelect("分解方式");
    expect(option(byDd, "左一词")).toBeTruthy();
    expect(option(byDd, "右一词")).toBeTruthy();
    expect(byDd.querySelector('.ant-select-item-option[title="词元"]')).toBeNull();
    fireEvent.click(option(byDd, "体裁"));
    fireEvent.click(submitStatsBtn());

    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toMatchObject({ profile: "antconc", query: "electric", by: "meta:genre", min_freq: 1, min_range: 1 });
    expect(posts[0]).not.toHaveProperty("top");
    await waitFor(() => expect(v.container.querySelector(".stat-tbl")?.textContent).toContain("vehicles"), WAIT);
    const meta = document.querySelector(".res-meta")?.textContent ?? "";
    expect(meta).toContain("「electric」右一词");
    expect(meta).toContain("命中 42 次");
    expect(meta).toContain("计入 40 次（文档首尾无邻词的不计）");
    expect(meta).toContain("2 种");
    expect(v.container.querySelector('[aria-label="breakdown 图表"]')).not.toBeNull();

    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "调整参数" }));
    fireEvent.click(submitStatsBtn());
    expect(await screen.findByText("分解计算失败", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("refuses an unsupported query with 切换到平台口径", async () => {
    mockStats([BREAKDOWN]);
    renderWorkspace("/p/p1/stats");
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("命中分解");
    fireEvent.change(await screen.findByPlaceholderText(/对应 AntConc 的 Cluster/, {}, WAIT), { target: { value: "电/n" } });
    expect(await screen.findByText("AntConc 口径不支持词性等条件", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "切换到平台口径" }));
    await waitFor(() => expect(screen.getByText("按", { selector: "label" })).toBeTruthy(), WAIT);
    expect((screen.getByPlaceholderText("翻译/v") as HTMLInputElement).value).toBe("电/n");
  }, SLOW);

  it("explains hits that all sit at document edges", async () => {
    mockStats([BREAKDOWN_EDGE]);
    renderWorkspace("/p/p1/stats?stat=abd-edge");
    expect(await screen.findByText("3 次命中都在文档首尾，没有左一词", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("says 当前门槛下没有结果 when a threshold above 1 removed every item", async () => {
    mockStats([{ ...BREAKDOWN_EDGE, id: "abd-thr", params: { ...BREAKDOWN_EDGE.params, min_freq: 2 } }]);
    renderWorkspace("/p/p1/stats?stat=abd-thr");
    expect(await screen.findByText("当前门槛下没有结果", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText(/都在文档首尾/)).toBeNull();
  }, SLOW);

  it("explains a query without hits", async () => {
    mockStats([BREAKDOWN_ZERO]);
    renderWorkspace("/p/p1/stats?stat=abd-zero");
    expect(await screen.findByText("范围内没有「st*z」", {}, WAIT)).toBeTruthy();
  }, SLOW);
});

/* ------------------------------------------------------------------ 回到例句 */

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
      profile: b.profile ?? "platform",
      parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
      counts: b.profile === "antconc" ? { hits: 190, documents: 42, complete: true } : { hits: 508, sentences: 490, documents: 41, complete: true },
      sort_applied: true,
      items: [KWIC_ITEM],
      page: 1,
      page_size: 50,
    }),
  extra?: (path: string, init?: RequestInit) => Response | undefined,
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
      return json({ ok: true, error: null, anchor: b.query ?? "", conditions: [], tokens: [] });
    }
    if (url.pathname === "/api/search") {
      const b = JSON.parse(String(init?.body));
      bodies.push(b);
      return answer(b);
    }
    return commonGet(url.pathname);
  });
}

describe("P13 UI B — 回到例句 carries the row's profile", () => {
  it("opens an AntConc frequency row in the AntConc profile", async () => {
    const freq: StatResult = {
      id: "sf-ac",
      project_id: "p1",
      method: "frequency",
      params: { profile: "antconc", scope: { corpus_id: "c-en" } },
      scope: SCOPE_NAME,
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, rows_visible: 1 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "recycling", values: { rank: 1, item: "recycling", freq: 531 }, search_query: "recycling", search_profile: "antconc", search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T10:00:00Z",
    };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([freq], bodies);
    renderWorkspace("/p/p1/stats?stat=sf-ac");
    fireEvent.click(await screen.findByRole("button", { name: /回到例句/ }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", query: "recycling", context: { unit: "word", size: 10 }, sort: "right3", sort_mode: "freq" });
  }, SLOW);

  it("opens a platform keywords row in the platform profile", async () => {
    const kw: StatResult = {
      id: "skw-pl",
      project_id: "p1",
      method: "keywords",
      params: { profile: "platform", target: { corpus_id: "c-en" }, reference: { corpus_id: "c-zh" } },
      scope: SCOPE_NAME,
      index_version: "v1",
      totals: { tokens: 40000 },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "target_freq", label: "目标频次", type: "number" },
      ],
      rows: [{ key: "green", values: { item: "green", target_freq: 508 }, search_query: '"green"', search_profile: "platform", search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      created_at: "2026-12-09T10:00:00Z",
    };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([kw], bodies);
    renderWorkspace("/p/p1/stats?stat=skw-pl");
    fireEvent.click(await screen.findByRole("button", { name: /回到例句/ }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "platform", query: '"green"', context: { unit: "char", size: 40 }, sort: "position" });
    expect(bodies[0]).not.toHaveProperty("match");
  }, SLOW);

  it("opens an AntConc collocation row with the structured collocate condition", async () => {
    const coll: StatResult = {
      ...COLL,
      id: "scoll-ac",
      params: { ...COLL.params, window_left: 5, window_right: 3 },
      totals: { ...COLL.totals, window_left: 5, window_right: 3, rows_total: 1, rows_visible: 1 },
      rows: [{ ...COLL.rows[0], search_collocate: { word: "food", window_left: 5, window_right: 3 } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([coll], bodies);
    const v = renderWorkspace("/p/p1/stats?stat=scoll-ac");
    fireEvent.click(await screen.findByRole("button", { name: /回到例句/ }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", query: "waste", collocate: { word: "food", window_left: 5, window_right: 3 } });
    // the condition is a clearable chip, the query stays the node
    expect(await screen.findByText(/搭配词「food」· 左 5 — 右 3/, {}, WAIT)).toBeTruthy();
    expect(queryInput().value).toBe("waste");
    // AntConc counts: hits and documents only
    await waitFor(() => expect(document.querySelector(".sum-counts")?.textContent).toContain("190次·42篇"), WAIT);
    expect(document.querySelector(".sum-counts")?.textContent).not.toContain("句");
    // KWIC columns as returned, not re-split
    expect(v.container.querySelector(".kwic .lww")).toBeNull();
    expect(v.container.querySelector(".kwic .lcw span")?.textContent).toBe("reduce food  ");
    expect(screen.getByTestId("kwic-match").textContent).toBe("waste ");
    expect(v.container.querySelector(".kwic .rc .rt")?.textContent).toBe("  in estates");

    fireEvent.click(screen.getByRole("button", { name: "清除搭配条件" }));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ profile: "antconc", query: "waste" });
    expect(bodies[1]).not.toHaveProperty("collocate");
  }, SLOW);
});

/* ------------------------------------------------------------------ search page */

function zeroOrPage(bodies: Record<string, unknown>[], expirePage2: { on: boolean }) {
  return (b: Record<string, unknown>) => {
    if (expirePage2.on && b.page === 2 && b.search_id) return apiErr(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索");
    if (b.profile === "antconc" && b.query === "能源" && b.match === "word") {
      return json({
        search_id: "sid-zero",
        profile: "antconc",
        parse: { ok: true, error: null, anchor: "能源", conditions: [], tokens: [] },
        counts: { hits: 0, documents: 0, complete: true, substring_hits: 42 },
        sort_applied: true,
        items: [],
        page: 1,
        page_size: 50,
      });
    }
    return json({
      search_id: `sid-${bodies.length}`,
      profile: b.profile ?? "platform",
      parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
      counts: b.profile === "antconc" ? { hits: 75, documents: 12, complete: true } : { hits: 80, sentences: 70, documents: 12, complete: true },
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
const EN_URL = "/p/p1/search?q=waste&scope=%7B%22corpus_id%22%3A%22c-en%22%7D&profile=antconc";
const profileSeg = () => within(document.querySelector<HTMLElement>(".q-profile-tools")!);

describe("P13 UI B — Search in the AntConc profile", () => {
  it("shows the AntConc chips and the 整词匹配 switch, and offers 改为按字符匹配 when only substrings match", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace("/p/p1/search");
    await waitFor(() => expect(screen.getByRole("switch", { name: "整词匹配" })).toBeTruthy(), WAIT);
    const chips = Array.from(document.querySelectorAll(".q-tools .chip")).map((c) => c.textContent?.trim());
    expect(chips).toEqual(["*", "?", "|"]);
    expect(screen.queryByText("更多语法")).toBeNull();
    expect(screen.queryByRole("switch", { name: "简繁通查" })).toBeNull();

    fireEvent.change(queryInput(), { target: { value: "能源" } });
    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    expect(await screen.findByText(/按整词匹配没有命中「能源」/, {}, WAIT)).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(bodies[0]).toMatchObject({ profile: "antconc", match: "word", context: { unit: "word", size: 10 }, sort: "right3" });

    fireEvent.click(screen.getByRole("button", { name: "改为按字符匹配" }));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ profile: "antconc", query: "能源", match: "substring" }), WAIT);
    expect(screen.getByRole("switch", { name: "整词匹配" }).getAttribute("aria-checked")).toBe("false");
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
    renderWorkspace("/p/p1/search?q=waste&scope=%7B%22corpus_id%22%3A%22c-en%22%7D&profile=antconc");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(screen.queryByRole("switch", { name: "整词匹配" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "词性着色" })).toBeNull();
    expect(screen.queryByPlaceholderText("结果内筛选")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /^排序/ }, WAIT));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "左 1 › 左 2 › 左 3" }, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ sort: "left3", sort_mode: "freq" }), WAIT);
    fireEvent.click(screen.getByRole("button", { name: /^排序/ }));
    fireEvent.click(await screen.findByText("按字母", {}, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ sort: "left3", sort_mode: "alpha" }), WAIT);
    const sid = `sid-${bodies.length}`;
    await settled();

    fireEvent.click(screen.getByRole("button", { name: /^导出/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "命中 CSV" }, WAIT));
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ profile: "antconc", search_id: sid, query: "waste", sort: "left3", sort_mode: "alpha", format: "csv" });
  }, SLOW);

  it("asks for a new search when paging an expired AntConc search", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: true }));
    renderWorkspace("/p/p1/search?q=waste&scope=%7B%22corpus_id%22%3A%22c-en%22%7D&profile=antconc");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }, WAIT));
    expect(await screen.findByText("检索结果已失效", {}, WAIT)).toBeTruthy();
    expect(bodies).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "重新检索" }));
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ profile: "antconc", page: 1 });
    expect(bodies[2]).not.toHaveProperty("search_id");
  }, SLOW);

  it("keeps re-searching an expired platform search without search_id", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: true }));
    renderWorkspace("/p/p1/search?q=waste&scope=%7B%22corpus_id%22%3A%22c-en%22%7D");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "platform", sort: "position" });
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }, WAIT));
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[1]).toMatchObject({ page: 2 });
    expect(bodies[1]).toHaveProperty("search_id");
    expect(bodies[2]).toMatchObject({ profile: "platform", page: 2 });
    expect(bodies[2]).not.toHaveProperty("search_id");
    expect(screen.queryByRole("button", { name: "重新检索" })).toBeNull();
  }, SLOW);

  it("switches profile keeping the query, and offers the platform profile for unsupported syntax", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace("/p/p1/search");
    await waitFor(() => expect(screen.getByRole("switch", { name: "整词匹配" })).toBeTruthy(), WAIT);
    fireEvent.change(queryInput(), { target: { value: "环保" } });
    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", query: "环保" });

    fireEvent.click(profileSeg().getByText("平台口径"));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ profile: "platform", query: "环保", sort: "position", context: { unit: "char", size: 40 } }), WAIT);
    expect(queryInput().value).toBe("环保");
    expect(screen.queryByRole("switch", { name: "整词匹配" })).toBeNull();
    expect(screen.getByRole("switch", { name: "简繁通查" })).toBeTruthy();

    fireEvent.change(queryInput(), { target: { value: "语言/n" } });
    const before = bodies.length;
    fireEvent.click(profileSeg().getByText("AntConc 口径"));
    expect(await screen.findByText("AntConc 口径不支持词性等条件", {}, WAIT)).toBeTruthy();
    expect(bodies).toHaveLength(before);
    fireEvent.click(screen.getByRole("button", { name: "切换到平台口径" }));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ profile: "platform", query: "语言/n" }), WAIT);
  }, SLOW);

  it("shows the AntConc index failure with 重建索引 and disables 检索", async () => {
    const failed: Corpus = { ...CORPORA[0], antconc_index: { state: "failed", error: "磁盘空间不足" } };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => commonGet(new URL(String(input), "http://x").pathname, { corpora: [failed] }));
    renderWorkspace("/p/p1/search");
    expect(await screen.findByText(/「EEB 英文」的 AntConc 口径索引生成失败：磁盘空间不足/, {}, WAIT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重建索引" })).toBeTruthy();
    fireEvent.change(queryInput(), { target: { value: "waste" } });
    expect((screen.getByRole("button", { name: /^检索$/ }) as HTMLButtonElement).disabled).toBe(true);
  }, SLOW);
});

describe("P13 UI B — history and saved queries", () => {
  it("keeps history entries apart by profile and conditions", () => {
    localStorage.setItem(
      `search-history:${OWNER.id}:p1`,
      JSON.stringify([{ query: "waste", scope: { corpus_id: "c-en" }, scopeName: "EEB 英文", hits: 480, at: "2026-12-01T00:00:00Z" }]),
    );
    const base = { query: "waste", scope: { corpus_id: "c-en" }, scopeName: "EEB 英文", sort: "right3" as const, sort_mode: "freq" as const };
    pushHistory(OWNER, "p1", { ...base, hits: 497, at: "2026-12-09T01:00:00Z", profile: "antconc", match: "word" });
    pushHistory(OWNER, "p1", { ...base, hits: 238, at: "2026-12-09T02:00:00Z", profile: "antconc", match: "word", collocate: { word: "food", window_left: 5, window_right: 5 } });
    expect(loadHistory(OWNER, "p1").map((h) => h.hits)).toEqual([238, 497, 480]);
    // the same query, scope, profile and conditions is kept once
    pushHistory(OWNER, "p1", { ...base, hits: 500, at: "2026-12-09T03:00:00Z", profile: "antconc", match: "word" });
    expect(loadHistory(OWNER, "p1").map((h) => h.hits)).toEqual([500, 238, 480]);
  });

  it("links saved queries with their criteria; old ones open in the platform profile", () => {
    expect(searchHref("p1", "waste", { corpus_id: "c-en" }, { profile: undefined })).toContain("profile=platform");
    const href = searchHref("p1", "waste", { corpus_id: "c-en" }, {
      profile: "antconc",
      match: "substring",
      sort: "left3",
      sort_mode: "alpha",
      collocate: { word: "food", window_left: 5, window_right: 5 },
    });
    const p = new URLSearchParams(href.split("?")[1]);
    expect(p.get("profile")).toBe("antconc");
    expect(p.get("match")).toBe("substring");
    expect(p.get("sort")).toBe("left3");
    expect(p.get("sort_mode")).toBe("alpha");
    expect(JSON.parse(p.get("collocate")!)).toEqual({ word: "food", window_left: 5, window_right: 5 });
  });

  it("opens a saved AntConc query with its criteria, saves them again, and opens an old history entry in the platform profile", async () => {
    localStorage.setItem(
      `search-history:${OWNER.id}:p1`,
      JSON.stringify([{ query: "waste", scope: { corpus_id: "c-en" }, scopeName: "EEB 英文", hits: 480, at: "2026-12-01T00:00:00Z" }]),
    );
    const bodies: Record<string, unknown>[] = [];
    const saved: Record<string, unknown>[] = [];
    mockWorkspace(
      [],
      bodies,
      (b) =>
        json({
          search_id: "sid-h",
          profile: b.profile ?? "platform",
          parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
          counts: { hits: 10, sentences: 10, documents: 5, complete: true },
          sort_applied: true,
          items: [],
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
    const href = searchHref("p1", "waste", { corpus_id: "c-en" }, {
      profile: "antconc",
      match: "word",
      sort: "left3",
      sort_mode: "alpha",
      collocate: { word: "food", window_left: 5, window_right: 5 },
    });
    renderWorkspace(href);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", query: "waste", sort: "left3", sort_mode: "alpha", collocate: { word: "food", window_left: 5, window_right: 5 } });

    fireEvent.click(screen.getByRole("button", { name: "保存查询" }));
    const modal = await screen.findByRole("dialog", { name: "保存查询" }, WAIT);
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "食物垃圾搭配" } });
    fireEvent.click(within(modal).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0]).toEqual({
      name: "食物垃圾搭配",
      query: "waste",
      scope: { corpus_id: "c-en" },
      profile: "antconc",
      match: "word",
      sort: "left3",
      sort_mode: "alpha",
      collocate: { word: "food", window_left: 5, window_right: 5 },
    });

    fireEvent.click(screen.getByRole("button", { name: "查询历史" }));
    fireEvent.click(await screen.findByRole("button", { name: /480 次/ }, WAIT));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ profile: "platform", query: "waste", sort: "position" }), WAIT);
    expect(bodies.at(-1)).not.toHaveProperty("collocate");
  }, SLOW);
});

describe("P13 UI B — results bound to the search on screen", () => {
  it("turns the hits export off when paging finds the AntConc search expired; 重新检索 exports the new search", async () => {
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
    expect(await screen.findByText("检索结果已失效", {}, WAIT)).toBeTruthy();
    const off = await exportItem();
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(within(off).getByTitle("检索结果已失效，请重新检索")).toBeTruthy();
    fireEvent.click(off);
    expect(exports).toHaveLength(0);
    // a disabled entry keeps the menu open: close it
    fireEvent.click(exportBtn());

    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ profile: "antconc", search_id: "sid-3", query: "waste" });
  }, SLOW);

  it("offers only 重新检索 after the export itself finds the AntConc search expired, and exports the new search", async () => {
    const bodies: Record<string, unknown>[] = [];
    const exports: Record<string, unknown>[] = [];
    let exportExpired = true;
    const queued = { id: "j-exp", project_id: "p1", kind: "export", state: "queued", progress: { done: 0, total: null, message: "" }, result: null, error: null, created_at: "", finished_at: null };
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }), (path, init) => {
      if (path === "/api/search/export") {
        exports.push(JSON.parse(String(init?.body)));
        return exportExpired ? apiErr(409, "SEARCH_EXPIRED", "检索结果已失效") : json(queued);
      }
      if (path === "/api/jobs/j-exp") return json(queued);
      return undefined;
    });
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(1), WAIT);
    expect(exports[0]).toMatchObject({ profile: "antconc", search_id: "sid-1" });
    await waitFor(() => expect(retryBtn()).toBeTruthy(), WAIT);
    expect((await exportItem()).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(exportBtn());

    exportExpired = false;
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    await settled();
    fireEvent.click(await exportItem());
    await waitFor(() => expect(exports).toHaveLength(2), WAIT);
    expect(exports[1]).toMatchObject({ profile: "antconc", search_id: "sid-2", query: "waste" });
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

  it("does not offer 分解 for a search matching characters inside words", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const bodies: Record<string, unknown>[] = [];
    mockWorkspace([], bodies, zeroOrPage(bodies, { on: false }));
    renderWorkspace("/p/p1/search?q=%E8%83%BD%E6%BA%90&scope=%7B%22corpus_id%22%3A%22c-zh%22%7D&profile=antconc&match=substring");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", match: "substring" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: /^分析/ }));
    const reason = await screen.findByTitle(SUBSTRING_BREAKDOWN_OFF, {}, WAIT);
    expect(reason.closest("[aria-disabled]")?.getAttribute("aria-disabled")).toBe("true");
  }, SLOW);

  it("greys 术语 and 钉住 on a hit that runs across a sentence end", async () => {
    const bodies: Record<string, unknown>[] = [];
    const contexts: string[] = [];
    const items = [
      { ...KWIC_ITEM, hit_id: "h-cross", left: "Reduce ", match: "waste. Food ", right: "matters.", start_cp: 7, end_cp: 18 },
      { ...KWIC_ITEM, hit_id: "h-one", left: "less ", match: "waste food ", right: "today", start_cp: 40, end_cp: 50, sentence_index: 1 },
    ];
    mockWorkspace(
      [],
      bodies,
      (b) =>
        json({
          search_id: "sid-x",
          profile: "antconc",
          parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
          counts: { hits: 2, documents: 1, complete: true },
          sort_applied: true,
          items,
          page: 1,
          page_size: 50,
        }),
      (path, init) => {
        if (path !== "/api/search/context") return undefined;
        contexts.push(String(init?.method ?? "GET"));
        return json({ document: { id: "d1", title: "EEB_01" }, sentences: [{ index: 0, text: "Reduce waste.", highlight: [7, 13] }] });
      },
    );
    renderWorkspace("/p/p1/search?q=waste%20food&scope=%7B%22corpus_id%22%3A%22c-en%22%7D&profile=antconc");
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    const cross = () => document.querySelector<HTMLElement>('tr[data-row="h-cross"]')!;
    await waitFor(() => expect(cross().querySelector<HTMLButtonElement>('button[aria-label="钉住到证据篮"]')?.disabled).toBe(true), WAIT);
    expect(cross().querySelector<HTMLButtonElement>('button[aria-label="加入术语例句"]')?.disabled).toBe(true);
    // only the hit whose match holds a sentence end is checked
    expect(contexts).toHaveLength(1);
    const one = document.querySelector<HTMLElement>('tr[data-row="h-one"]')!;
    expect(one.querySelector<HTMLButtonElement>('button[aria-label="钉住到证据篮"]')?.disabled).toBe(false);
    expect(one.querySelector<HTMLButtonElement>('button[aria-label="加入术语例句"]')?.disabled).toBe(false);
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
    renderWorkspace(searchHref("p1", "环保", { corpus_id: "c-zh" }, { profile: "antconc", match: "word", sort: "right3", sort_mode: "freq", collocate }));
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    expect(bodies[0]).toMatchObject({ profile: "antconc", query: "环保", scope: { corpus_id: "c-zh" }, collocate });
    // the shared range follows the replay without dropping the restored condition
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-zh" }), WAIT);
    await settled();
    expect(screen.getByText(/搭配词「政策」· 左 5 — 右 5/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ profile: "antconc", query: "环保", scope: { corpus_id: "c-zh" }, collocate });

    fireEvent.click(screen.getByRole("button", { name: "保存查询" }));
    const modal = await screen.findByRole("dialog", { name: "保存查询" }, WAIT);
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "环保政策" } });
    fireEvent.click(within(modal).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0]).toMatchObject({ query: "环保", scope: { corpus_id: "c-zh" }, profile: "antconc", collocate });

    // the user's own range switch clears the condition
    act(() => shell.pickScope({ corpus_id: "c-en" }));
    await waitFor(() => expect(screen.queryByText(/搭配词「政策」/)).toBeNull(), WAIT);
  }, SLOW);

  it("opens a distribution part's examples in the platform profile and restores the AntConc search", async () => {
    const bodies: Record<string, unknown>[] = [];
    const distPosts: Record<string, unknown>[] = [];
    const dist: StatResult = {
      id: "sd-1",
      project_id: "p1",
      method: "distribution",
      params: { scope: { corpus_id: "c-en" }, query: "waste", field: "position", bins: 10 },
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
          search_query: "waste",
          search_scope: { corpus_id: "c-en", filter: {}, position: { bin: 0, bins: 10 } },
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
    fireEvent.click(screen.getByRole("button", { name: "计算" }));
    await waitFor(() => expect(distPosts).toHaveLength(1), WAIT);
    const part = await screen.findByRole("button", { name: /0–10%/ }, WAIT);
    fireEvent.click(part);
    await waitFor(() => expect(bodies).toHaveLength(2), WAIT);
    expect(bodies[1]).toMatchObject({ profile: "platform", query: "waste", scope: { corpus_id: "c-en", filter: {}, position: { bin: 0, bins: 10 } }, sort: "position" });
    expect(bodies[1]).not.toHaveProperty("collocate");
    expect(profileSeg().getByText("平台口径").closest(".ant-segmented-item")?.className).toContain("selected");

    fireEvent.click(part);
    await waitFor(() => expect(bodies).toHaveLength(3), WAIT);
    expect(bodies[2]).toMatchObject({ profile: "antconc", query: "waste", scope: { corpus_id: "c-en" }, sort: "left3" });
    expect(bodies[2]).not.toHaveProperty("scope.position");
    expect(profileSeg().getByText("AntConc 口径").closest(".ant-segmented-item")?.className).toContain("selected");
  }, SLOW);
});
