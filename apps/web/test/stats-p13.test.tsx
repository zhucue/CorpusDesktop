import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import * as echarts from "echarts/core";
import { useSyncExternalStore } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, ReferenceWordlist, Role, Scope, StatResult, StoplistSummary, User } from "../src/api";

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
  MethodAppendix: (p: { projectId: string; statIds?: string[]; onClose: () => void }) => (
    <div data-testid="appendix">{p.projectId}:{(p.statIds ?? []).join(",")}</div>
  ),
}));

import { EvidenceProvider } from "../src/components/global/evidence";
import { TaskTray } from "../src/components/global/TaskTray";
import Stats from "../src/features/stats/Stats";
import { parseStoplistWords } from "../src/features/stats/stoplists";
import { notifiedJobs, quietJobs, submittedJobs } from "../src/lib/data";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const apiErr = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

const OWNER: User = { id: "u1", email: "owner@test.edu", display_name: "负责人", is_admin: false };
const VIEWER: User = { id: "u2", email: "viewer@test.edu", display_name: "查看者", is_admin: false };
const ANNOTATOR: User = { id: "u3", email: "ann@test.edu", display_name: "标注者", is_admin: false };
const EDITOR: User = { id: "u4", email: "ed@test.edu", display_name: "编辑者", is_admin: false };

const baseCorpora: Corpus[] = [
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
    id: "c-ref",
    project_id: null,
    name: "维基百科英文",
    language: "en",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { tokens: 500000, sentences: 20000, documents: 1000 },
    index_version: "v1",
    created_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "c-zh",
    project_id: "p1",
    name: "鲁迅原作",
    language: "zh",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { tokens: 30000, sentences: 1200, documents: 20 },
    index_version: "v1",
    created_at: "2026-12-01T00:00:00Z",
  },
];

const readyBe06: ReferenceWordlist[] = [
  { id: "be06", name: "BE06", language: "en", files: 500, tokens: 1181501, types: 41664, status: "ready", version: "be06-v1" },
];
const unreadyBe06: ReferenceWordlist[] = [
  { id: "be06", name: "BE06", language: "en", files: 500, tokens: 1181501, types: null, status: "not_imported", version: null },
];

function commonGet(
  pathname: string,
  opts?: {
    role?: Role;
    corpora?: Corpus[];
    wordlists?: ReferenceWordlist[];
    stoplists?: StoplistSummary[];
    stats?: StatResult[];
    jobs?: unknown[];
  },
): Response {
  const role = opts?.role ?? "owner";
  const user = role === "owner" ? OWNER : role === "editor" ? EDITOR : role === "annotator" ? ANNOTATOR : VIEWER;
  if (pathname === "/api/me" || pathname === "/api/auth/me") return json(user);
  if (pathname === "/api/projects/p1") return json({ id: "p1", name: "测试", role });
  if (pathname === "/api/corpora") {
    const list = opts?.corpora ?? baseCorpora;
    return json({ items: list, total: list.length });
  }
  if (pathname === "/api/projects/p1/subcorpora") return json({ items: [], total: 0 });
  if (pathname === "/api/projects/p1/layers") return json([]);
  if (pathname === "/api/projects/p1/stoplists") return json({ items: opts?.stoplists ?? [] });
  if (pathname === "/api/projects/p1/stats") {
    const listItems = (opts?.stats ?? []).map(({ rows: _rows, paging: _paging, ...rest }) => rest);
    return json({ items: listItems, total: listItems.length });
  }
  if (pathname === "/api/projects/p1/jobs") return json({ items: opts?.jobs ?? [], total: (opts?.jobs ?? []).length });
  if (pathname === "/api/projects/p1/evidence") return json({ items: [], total: 0 });
  if (pathname === "/api/stats/reference-wordlists") return json(opts?.wordlists ?? readyBe06);
  if (pathname.endsWith("/metadata-fields")) return json([]);
  return json({});
}

function renderPage(path: string, node: React.ReactNode, routePath = "/p/:projectId/stats", existingClient?: QueryClient) {
  const client = existingClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={routePath} element={<EvidenceProvider projectId="p1">{node}</EvidenceProvider>} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

function clickTab(label: string) {
  const tabRow = document.querySelector<HTMLElement>(".stat-tabs [role=tablist]")!;
  fireEvent.click(within(tabRow).getByText(label));
}

function submitBtn(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('.params-foot button[type="submit"]')!;
}

async function openSelect(label: string): Promise<HTMLElement> {
  const card = document.querySelector<HTMLElement>(".stat-body form") ?? document.body;
  const item = within(card).getByText(label, { selector: "label" }).closest(".ant-form-item") as HTMLElement;
  fireEvent.mouseDown(item.querySelector(".ant-select-selector")!);
  return waitFor(() => {
    const dds = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    if (!dds.length) throw new Error(`dropdown ${label} not open`);
    return dds[dds.length - 1];
  }, WAIT);
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  quietJobs.clear();
  submittedJobs.clear();
  notifiedJobs.clear();
  shellStore.scope = { corpus_id: "c-en" };
  shellStore.scopePicks = 0;
});

/** An index of EEB 英文 that is not there yet, or whose build failed. */
const indexing = (done: number): Partial<Corpus> => ({ status: "indexing", index_version: null, index_progress: { state: "running", done, total: 50, unit: "篇" } });
const indexFailed = (error: string): Partial<Corpus> => ({ status: "failed", index_version: null, index_progress: null, error });
const withEnglish = (change: Partial<Corpus>): Corpus[] => baseCorpora.map((c) => (c.id === "c-en" ? { ...c, ...change } : c));
const formItem = (label: string) => screen.getByText(label, { selector: ".params label" }).closest<HTMLElement>(".ant-form-item")!;

describe("P15 — one form per method", () => {
  /** Every POST recorded; the jobs stay queued. */
  function recordPosts() {
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST") {
        posts.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
        return json({ id: `j-${posts.length}`, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      return commonGet(url.pathname);
    });
    return posts;
  }

  it("computes frequency with AntConc's defaults; the added options keep to what the server takes", async () => {
    const posts = recordPosts();
    renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("选择参数后点击计算", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText("部分", { selector: "label" })).toBeNull();
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      path: "/api/stats/frequency",
      body: { project_id: "p1", scope: { corpus_id: "c-en" }, unit: "word", min_freq: 1, min_range: 1, case_sensitive: false, dispersion: false },
    });

    // 离散度 brings 部分; a unit that is not a word takes neither 区分大小写 nor a stoplist
    fireEvent.click(screen.getByRole("checkbox", { name: "离散度" }));
    expect(await screen.findByText("部分", { selector: "label" }, WAIT)).toBeTruthy();
    fireEvent.click(await within(await openSelect("单位")).findByTitle("词性", {}, WAIT));
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "区分大小写" })).toBeNull(), WAIT);
    expect(screen.queryByText("停用词表", { selector: "label" })).toBeNull();
    await waitFor(() => expect(submitBtn().disabled).toBe(false), WAIT);
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts).toHaveLength(2), WAIT);
    expect(posts[1].body).toEqual({ project_id: "p1", scope: { corpus_id: "c-en" }, unit: "pos", min_freq: 1, min_range: 1, dispersion: true, parts: "document" });
  }, SLOW);

  it("compares with BE06 by word form only, and turns the thresholds off for 指定词", async () => {
    const posts = recordPosts();
    renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("关键词");
    await screen.findByRole("textbox", { name: "目标" }, WAIT);
    expect(submitBtn().disabled).toBe(true);
    const unit = () => formItem("单位").querySelector(".ant-select")!;
    const caseBox = () => screen.getByRole("checkbox", { name: "区分大小写" }) as HTMLInputElement;
    fireEvent.click(await within(await openSelect("单位")).findByTitle("词元", {}, WAIT));
    fireEvent.click(caseBox());
    fireEvent.click(await within(await openSelect("参照")).findByText(/BE06 英国英语 · 500 篇 · 1,181,501 词/, {}, WAIT));
    await waitFor(() => expect(unit().textContent).toContain("词形"), WAIT);
    expect(unit().classList.contains("ant-select-disabled")).toBe(true);
    expect([caseBox().disabled, caseBox().checked]).toEqual([true, false]);
    fireEvent.mouseEnter(caseBox().closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("BE06 只有词形");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      path: "/api/stats/keywords",
      body: {
        project_id: "p1",
        target: { corpus_id: "c-en" },
        reference: { wordlist: "be06" },
        unit: "word",
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        show_negative: false,
        min_freq: 1,
        min_range: 1,
        case_sensitive: false,
      },
    });
  }, SLOW);

  it("填入参数 on a result of an earlier version fills the card with what still exists and leaves 计算 to the user", async () => {
    const old: StatResult = {
      id: "old-coll",
      project_id: "p1",
      method: "collocations",
      params: { scope: { corpus_id: "c-en" }, node: "waste", window: 4, unit: "lemma", min_freq: 3, measures: ["logdice", "ll"], exclude_punct: true, top: 200 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v0",
      outdated: true,
      totals: {},
      columns: [],
      rows: [],
      row_count: 0,
      created_at: "2026-11-01T10:00:00Z",
    };
    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST") {
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-1", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname === "/api/stats/old-coll") return json(old);
      return commonGet(url.pathname);
    });
    const { container } = renderPage("/p/p1/stats?stat=old-coll", <Stats />);
    expect(await screen.findByText("旧版本结果，请重新检索或重算", {}, WAIT)).toBeTruthy();
    expect(container.querySelector(".stat-tbl")).toBeNull();
    expect(screen.queryByText("方法说明")).toBeNull();
    expect(within(container.querySelector("header")!).getByText("导出图表").closest("button")!.disabled).toBe(true);
    const node = () => formItem("节点").querySelector("input")!;
    expect(node().value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "填入参数" }));
    await waitFor(() => expect(node().value).toBe("waste"), WAIT);
    expect(posts).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(submitBtn()));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toEqual({
      project_id: "p1",
      search: { definition: { query: "waste", scope: { corpus_id: "c-en" } } },
      window_left: 4,
      window_right: 4,
      unit: "lemma",
      likelihood: "ll4",
      threshold: "p05_bonf",
      effect: "logdice",
      min_freq: 3,
      min_range: 1,
    });
  }, SLOW);

  it("填入参数 on a result whose corpus is deleted says so and leaves the range to the user, the current corpus included", async () => {
    const old = {
      id: "old-gone",
      project_id: "p1",
      method: "breakdown",
      params: { scope: { corpus_id: "c-gone" }, query: "stone", by: "word" },
      scope: { corpus_id: "c-gone", subcorpus_id: null, name: "旧语料" },
      index_version: "v0",
      outdated: true,
      totals: {},
      columns: [],
      rows: [],
      row_count: 0,
      created_at: "2026-11-01T10:00:00Z",
    } as StatResult;
    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST") {
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-1", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname === "/api/stats/old-gone") return json(old);
      return commonGet(url.pathname, { stats: [old] });
    });
    renderPage("/p/p1/stats?stat=old-gone", <Stats />);
    expect(await screen.findByText("原语料已删除", {}, WAIT)).toBeTruthy();
    const range = () => document.querySelector(".card.params label[for=scope]")!.closest(".ant-form-item")!.querySelector(".ant-select")!;
    fireEvent.click(screen.getByRole("button", { name: "填入参数" }));
    await waitFor(() => expect(formItem("查询式").querySelector("input")!.value).toBe("stone"), WAIT);
    await waitFor(() => expect(range().textContent).toBe("选择范围"), WAIT);
    await waitFor(() => expect(range().contains(document.activeElement)).toBe(true));
    fireEvent.click(submitBtn());
    expect(await screen.findByText("请选择范围", {}, WAIT)).toBeTruthy();
    expect(posts).toHaveLength(0);

    // the corpus at the top, picked on the card
    fireEvent.click(await within(await openSelect("范围")).findByText("EEB 英文", {}, WAIT));
    await waitFor(() => expect(range().textContent).toContain("EEB 英文"), WAIT);
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]).toMatchObject({ search: { definition: { query: "stone", scope: { corpus_id: "c-en" } } } });

    // the list names an old result in short, the whole sentence on hover
    fireEvent.click(screen.getByText("统计结果").closest("button")!);
    const label = await screen.findByText("旧版本", {}, WAIT);
    fireEvent.mouseEnter(label);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("旧版本结果，请重新检索或重算");
  }, SLOW);

  it("draws the bars of every n-gram page against the most frequent one (B76)", async () => {
    const pageOf = (page: number) =>
      ({
        id: "ng",
        project_id: "p1",
        method: "ngrams",
        params: { scope: { corpus_id: "c-en" }, n: 2, unit: "word" },
        scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
        index_version: "v1",
        totals: { tokens: 40000, types: 200, ngram_tokens: 39000, rows_total: 200, rows_visible: 200 },
        columns: [
          { key: "rank", label: "名次", type: "number" },
          { key: "item", label: "n-gram", type: "string" },
          { key: "freq", label: "频次", type: "number" },
        ],
        rows: [{ key: `k${page}`, values: { rank: page === 1 ? 1 : 101, item: page === 1 ? "of the" : "the waste", freq: page === 1 ? 200 : 50 } }],
        row_count: 200,
        paging: { page, page_size: 100, total: 200, show_hidden: false },
        created_at: "2026-12-13T00:00:00Z",
      }) as unknown as StatResult;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      return url.pathname === "/api/stats/ng" ? json(pageOf(Number(url.searchParams.get("page") ?? 1))) : commonGet(url.pathname);
    });
    const { container } = renderPage("/p/p1/stats?stat=ng", <Stats />);
    const bar = () => container.querySelector<HTMLElement>(".cell-bar i")!.style.getPropertyValue("--v");
    await screen.findByText("of the", {}, WAIT);
    expect(bar()).toBe("100%");
    fireEvent.click(container.querySelector(".ant-pagination-item-2")!);
    await screen.findByText("the waste", {}, WAIT);
    expect(bar()).toBe("25%");
  }, SLOW);
});

describe("P13 slice 1 — frequency, pagination, empty scope & index states", () => {
  const makeFreq = (page: number): StatResult => ({
    id: "af1",
    project_id: "p1",
    method: "frequency",
    params: { scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
    scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
    index_version: "v1",
    totals: {
      tokens: 2589176,
      types: 210500,
      ttr: 210500 / 2589176,
      docs: 50,
      rows_total: 210500,
      hidden: 0,
      rows_visible: 210500,
      truncated: true,
    },
    columns: [
      { key: "rank", label: "名次", type: "number" },
      { key: "item", label: "词", type: "string" },
      { key: "freq", label: "频次", type: "number" },
      { key: "range", label: "文档数", type: "number" },
      { key: "per_million", label: "每百万", type: "number" },
      { key: "norm_range", label: "NormRange", type: "number" },
    ],
    rows:
      page === 2
        ? [{ key: "energy", values: { rank: 101, item: "energy", freq: 42, range: 15, per_million: 1186.4071, norm_range: 0.3 }, search: { query: "energy", scope: { corpus_id: "c-en" } } }]
        : [{ key: "the", values: { rank: 1, item: "the", freq: 1000, range: 48, per_million: 28247.7896, norm_range: 0.96 }, search: { query: "the", scope: { corpus_id: "c-en" } } }],
    row_count: 200000,
    paging: { page, page_size: 100, total: 200000, show_hidden: false },
    created_at: "2026-12-08T10:00:00Z",
  });

  it("renders frequency columns, 3-decimal values, TTR %, truncation note, and server pagination", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      requestedUrls.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/api/stats/af1") return json(makeFreq(Number(url.searchParams.get("page") ?? "1")));
      return commonGet(url.pathname);
    });

    const { container } = renderPage("/p/p1/stats?stat=af1", <Stats />);
    const tbl = await waitFor(() => {
      const t = container.querySelector<HTMLElement>(".stat-tbl");
      if (!t) throw new Error("table not ready");
      return t;
    }, WAIT);
    expect(within(tbl).getByText("28,247.790")).toBeTruthy();
    expect(within(tbl).getByText("0.960")).toBeTruthy();
    expect(screen.getByText("8.13%")).toBeTruthy();
    expect(document.querySelector(".res-meta")?.textContent).toContain("已保存前 200,000 行（共 210,500 行）");
    const headers = Array.from(tbl.querySelectorAll("thead th")).map((th) => th.textContent?.trim()).filter(Boolean);
    expect(headers).toEqual(["名次", "词", "频次", "文档数", "每百万", "NormRange"]);
    expect(screen.queryByText("在 AntConc 中复现")).toBeNull();
    expect(screen.queryByText("核对 AntConc")).toBeNull();

    fireEvent.click(screen.getByTitle("2"));
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("1,186.407"), WAIT);
    expect(requestedUrls.some((u) => u.includes("/api/stats/af1?") && u.includes("page=2") && u.includes("page_size=100"))).toBe(true);
  }, SLOW);

  it("shows empty-words message and TTR — when the scope has 0 words", async () => {
    const emptyFreq: StatResult = {
      ...makeFreq(1),
      id: "af-empty",
      totals: { tokens: 0, types: 0, ttr: null, docs: 3, rows_total: 0, hidden: 0, rows_visible: 0 },
      rows: [],
      row_count: 0,
      paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/af-empty") return json(emptyFreq);
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats?stat=af-empty", <Stats />);
    expect(await screen.findByText("范围内没有可计数的词", {}, WAIT)).toBeTruthy();
    expect(document.querySelector(".res-meta")?.textContent).toContain("TTR —");
  }, SLOW);

  it("blocks 计算 while the index is being built, and shows a role-aware rebuild action when it failed", async () => {
    let indexState: "building" | "failed" = "building";
    let role: "owner" | "viewer" = "viewer";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      return commonGet(url.pathname, { role, corpora: withEnglish(indexState === "building" ? indexing(12) : indexFailed("磁盘空间不足")) });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("「EEB 英文」正在建索引（12 / 50 篇），完成后可检索和计算", {}, WAIT)).toBeTruthy();
    expect(submitBtn().disabled).toBe(true);
    first.unmount();

    indexState = "failed";
    const second = renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("「EEB 英文」建索引失败：磁盘空间不足", {}, WAIT)).toBeTruthy();
    expect(screen.getByText("请联系课题编辑者重建索引")).toBeTruthy();
    second.unmount();

    role = "owner";
    renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("重建索引", { selector: "button" }, WAIT)).toBeTruthy();
  }, SLOW);

  it("refreshes the corpus view on 409 CORPUS_NOT_READY and clears the old error across building → ready or a scope switch", async () => {
    let indexState: "missing" | "building" | "ready" | "failed" = "missing";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        if (indexState === "missing") {
          indexState = "building";
          return apiErr(409, "CORPUS_NOT_READY", "「EEB 英文」等待建索引，完成后可检索和计算");
        }
        if (indexState === "failed") {
          return apiErr(409, "CORPUS_NOT_READY", "「EEB 英文」建索引失败：写入失败");
        }
        return json({ id: "j-ok", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      const change = indexState === "building" ? indexing(20) : indexState === "failed" ? indexFailed("写入失败") : {};
      return commonGet(url.pathname, { corpora: withEnglish(change) });
    });

    const { client } = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    expect(submitBtn().disabled).toBe(false);

    // 1) First POST hits missing index -> 409 triggers corpora refetch -> building progress banner appears & button disables
    fireEvent.click(submitBtn());
    expect(await screen.findByText("「EEB 英文」正在建索引（20 / 50 篇），完成后可检索和计算", {}, WAIT)).toBeTruthy();
    expect(submitBtn().disabled).toBe(true);
    expect(screen.queryByText(/等待建索引/)).toBeNull();

    // 2) Next poll transitions building -> ready: progress disappears, old 409 does NOT reappear, 计算 is enabled
    indexState = "ready";
    await client.invalidateQueries({ queryKey: ["corpora", "p1"] });
    await waitFor(() => expect(submitBtn().disabled).toBe(false), WAIT);
    expect(screen.queryByText(/建索引/)).toBeNull();

    // 3) The build failed: corpora refreshes to failed -> switching corpus clears the notice
    indexState = "failed";
    fireEvent.click(submitBtn());
    expect(await screen.findByText("「EEB 英文」建索引失败：写入失败", {}, WAIT)).toBeTruthy();

    const scopeDd = await openSelect("范围");
    fireEvent.click(await within(scopeDd).findByText(/鲁迅原作/, {}, WAIT));
    await waitFor(() => expect(screen.queryByText(/写入失败/)).toBeNull(), WAIT);
  }, SLOW);

  it("shows error and 重试 when page 2 or show_hidden request fails, without silently falling back to page 1", async () => {
    let failPage2 = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/af1") {
        const pg = Number(url.searchParams.get("page") ?? "1");
        if (pg === 2 && failPage2) return apiErr(500, "INTERNAL_ERROR", "第二页读取失败");
        return json(makeFreq(pg));
      }
      return commonGet(url.pathname);
    });

    const { container } = renderPage("/p/p1/stats?stat=af1", <Stats />);
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("28,247.790"), WAIT);
    const chartExportBtn = () => within(container.querySelector("header")!).getByText("导出图表").closest("button")!;
    expect(chartExportBtn().disabled).toBe(false);

    fireEvent.click(screen.getByTitle("2"));
    expect(await screen.findByText("第二页读取失败", {}, WAIT)).toBeTruthy();
    // Page 1 rows must NOT remain on screen under page 2 active pagination, and 导出图表 must disable when chart is absent
    expect(container.querySelector(".stat-tbl")).toBeNull();
    expect(container.querySelector(".ant-pagination-item-2")?.classList.contains("ant-pagination-item-active")).toBe(true);
    expect(chartExportBtn().disabled).toBe(true);

    failPage2 = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("1,186.407"), WAIT);
    expect(chartExportBtn().disabled).toBe(false);
  }, SLOW);
});

describe("P13 slice 1 — keywords, BE06 unready, negative tag & threshold relax", () => {
  it("disables BE06 until it is imported", async () => {
    let be06 = unreadyBe06;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      return commonGet(url.pathname, { wordlists: be06 });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("关键词");
    const dd1 = await openSelect("参照");
    const opt1 = (await within(dd1).findByText("BE06（尚未导入）", {}, WAIT)).closest(".ant-select-item-option")!;
    expect(opt1.classList.contains("ant-select-item-option-disabled")).toBe(true);
    first.unmount();

    be06 = readyBe06;
    renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("关键词");
    const dd2 = await openSelect("参照");
    const opt2 = (await within(dd2).findByText(/BE06 英国英语/, {}, WAIT)).closest(".ant-select-item-option")!;
    expect(opt2.classList.contains("ant-select-item-option-disabled")).toBe(false);
  }, SLOW);

  it("judges the languages of a result by its own two sides, those of the open card by the range on top (B49)", async () => {
    const of = (id: string, reference: unknown): StatResult => ({
      id,
      project_id: "p1",
      method: "keywords",
      params: { target: { corpus_id: "c-en" }, reference, likelihood: "ll4", threshold: "p05", effect: "dice", min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 40000, ref_tokens: 500000, threshold: "p05", rows_total: 0, hidden: 0, rows_visible: 0 },
      columns: [{ key: "word", label: "词", type: "string" }],
      rows: [],
      row_count: 0,
      created_at: "2026-12-08T10:00:00Z",
    });
    const results = [of("kw-en", { corpus_id: "c-ref" }), of("kw-zh", { corpus_id: "c-zh" })];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = new URL(String(input), "http://x").pathname;
      const hit = results.find((s) => path === `/api/stats/${s.id}`);
      return hit ? json(hit) : commonGet(path);
    });
    const warning = () => screen.queryByText(/语言不同，关键词结果可能无效/)?.textContent ?? null;
    // both sides of the result are English, the range on top is Chinese
    shell.scope = { corpus_id: "c-zh" };
    const first = renderPage("/p/p1/stats?stat=kw-en", <Stats />);
    expect(await screen.findByText("调整参数", { selector: "button" }, WAIT)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("切换到此范围")).toBeTruthy(), WAIT);
    expect(warning()).toBeNull();
    // the card computes on the range on top
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    await waitFor(() => expect(warning()).toContain("目标语料（中文）与参照库（维基百科英文 英语）"), WAIT);
    first.unmount();

    shell.scope = { corpus_id: "c-zh" };
    renderPage("/p/p1/stats?stat=kw-zh", <Stats />);
    await waitFor(() => expect(warning()).toContain("目标语料（英语）与参照库（鲁迅原作 中文）"), WAIT);
  }, SLOW);

  it("warns on cross-language comparison, shows 负关键词 tag, and relaxes strict empty threshold to p05", async () => {
    shell.scope = { corpus_id: "c-zh" };
    const posts: Record<string, unknown>[] = [];
    const emptyKw: StatResult = {
      id: "kw-empty",
      project_id: "p1",
      method: "keywords",
      params: { target: { corpus_id: "c-zh" }, reference: { wordlist: "be06", name: "BE06" }, likelihood: "ll4", threshold: "p05_bonf", effect: "log_ratio", show_negative: true, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-zh", subcorpus_id: null, name: "鲁迅原作" },
      index_version: "v1",
      totals: {
        target_tokens: 25000,
        target_types: 3000,
        target_docs: 20,
        ref_tokens: 1181501,
        ref_types: 41664,
        ref_docs: 500,
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "log_ratio",
        m: 1200,
        critical: 19.6543,
        negative: true,
        rows_total: 0,
        hidden: 0,
        rows_visible: 0,
      },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "word", label: "词", type: "string" },
        { key: "target_freq", label: "目标频次", type: "number" },
        { key: "ref_freq", label: "参照频次", type: "number" },
        { key: "target_range", label: "目标文档数", type: "number" },
        { key: "ref_range", label: "参照文档数", type: "number" },
        { key: "target_pm", label: "目标每百万", type: "number" },
        { key: "ref_pm", label: "参照每百万", type: "number" },
        { key: "target_norm_range", label: "目标 NormRange", type: "number" },
        { key: "ref_norm_range", label: "参照 NormRange", type: "number" },
        { key: "likelihood", label: "LL", type: "number" },
        { key: "effect", label: "Log Ratio", type: "number" },
      ],
      rows: [],
      row_count: 0,
      paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };

    const relaxedKw: StatResult = {
      ...emptyKw,
      id: "kw-p05",
      params: { ...emptyKw.params, threshold: "p05" },
      totals: { ...emptyKw.totals, threshold: "p05", critical: 3.8415, rows_total: 1, rows_visible: 1 },
      rows: [
        {
          key: "people",
          values: { rank: 1, word: "people", target_freq: 10, ref_freq: 800, target_range: 5, ref_range: 120, target_pm: 400, ref_pm: 677.105, target_norm_range: 0.25, ref_norm_range: 0.24, likelihood: 6.12, effect: -0.759 },
          search: { query: "people", scope: { corpus_id: "c-zh" } },
        },
      ],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/keywords") {
        const b = JSON.parse(String(init?.body));
        posts.push(b);
        const jid = `j-kw-${posts.length}`;
        return json({ id: jid, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "kw-p05" } });
      }
      if (url.pathname.startsWith("/api/jobs/j-kw-")) {
        return json({ id: url.pathname.split("/").pop(), kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "kw-p05" } });
      }
      if (url.pathname === "/api/stats/kw-empty") return json(emptyKw);
      if (url.pathname === "/api/stats/kw-p05") return json(relaxedKw);
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats?stat=kw-empty", <Stats />);
    expect(await screen.findByText("在 p < 0.05 + Bonferroni（LL ≥ 19.654）下没有关键词", {}, WAIT)).toBeTruthy();
    expect(screen.getByText("负关键词")).toBeTruthy();
    expect(document.querySelector(".res-meta")?.textContent).toContain("沿用 AntConc 计数，含标点");

    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(await screen.findByText(/目标语料（中文）与参照库（BE06 英语）语言不同，关键词结果可能无效。/, {}, WAIT)).toBeTruthy();

    fireEvent.click(screen.getByText("改为 p < 0.05（不校正）", { selector: "button" }));
    await waitFor(() => expect(posts.length).toBe(1), WAIT);
    expect(posts[0]).toMatchObject({ threshold: "p05", show_negative: true, reference: { wordlist: "be06" } });

    // Once the relaxed result arrives, 调整参数 → 计算 must reuse the relaxed threshold ("p05")
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("people"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(2), WAIT);
    expect(posts[1]).toMatchObject({ threshold: "p05", show_negative: true, reference: { wordlist: "be06" } });
  }, SLOW);

  it("renders 目标 read-only on 关键词 on the project range (an opened result's filter stays off the card), and submits threshold all for 指定词", async () => {
    const subKw: StatResult = {
      id: "kw-sub",
      project_id: "p1",
      method: "keywords",
      params: {
        target: { corpus_id: "c-en", filter: { year: [2020] } },
        reference: { corpus_id: "c-ref", name: "维基百科英文" },
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        min_freq: 1,
        min_range: 1,
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: {
        target_tokens: 5000,
        target_types: 800,
        target_docs: 10,
        ref_tokens: 440000,
        ref_types: 20000,
        ref_docs: 1000,
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        m: 800,
        critical: 18.8,
        rows_total: 0,
        hidden: 0,
        rows_visible: 0,
      },
      columns: [],
      rows: [],
      row_count: 0,
      paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };
    const itemsKw: StatResult = {
      id: "kw-items",
      project_id: "p1",
      method: "keywords",
      params: {
        target: { corpus_id: "c-en" },
        reference: { corpus_id: "c-ref", name: "维基百科英文" },
        unit: "word",
        likelihood: "ll4",
        threshold: "all",
        effect: "dice",
        items: ["waste", "water"],
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_docs: 50, ref_tokens: 440000, ref_docs: 1000, critical: null, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [
        { key: "word", label: "词", type: "string" },
        { key: "likelihood", label: "LL", type: "number" },
      ],
      rows: [{ key: "waste", values: { word: "waste", likelihood: 1.2 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };

    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/keywords") {
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-items", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "kw-items" } });
      }
      if (url.pathname === "/api/jobs/j-items") {
        return json({ id: "j-items", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "kw-items" } });
      }
      if (url.pathname === "/api/stats/kw-sub") return json(subKw);
      if (url.pathname === "/api/stats/kw-items") return json(itemsKw);
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats?stat=kw-sub", <Stats />);
    await screen.findByText(/下没有关键词/, {}, WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));

    // 目标 is read-only (no Select) and shows the project range: the result's year filter is not carried in
    const targetBox = await screen.findByRole("textbox", { name: "目标" }, WAIT);
    expect(targetBox.getAttribute("aria-readonly")).toBe("true");
    expect(targetBox.textContent).toBe("EEB 英文");
    expect(targetBox.closest(".ant-form-item")!.querySelector(".ant-select")).toBeNull();

    // the target corpus itself is not offered as reference
    const dd = await openSelect("参照");
    await within(dd).findByText(/维基百科英文/, {}, WAIT);
    expect(within(dd).queryByText(/^EEB 英文/)).toBeNull();

    // Pick threshold p < 0.05, then fill 指定词 -> submits threshold: "all" and subtitle omits threshold
    const thDd = await openSelect("显著性");
    fireEvent.click(await within(thDd).findByText("p < 0.05（LL ≥ 3.84）", {}, WAIT));
    const itemsField = screen.getByText("指定词", { selector: "label" }).closest(".ant-form-item")!;
    fireEvent.mouseDown(itemsField.querySelector(".ant-select-selector")!);
    fireEvent.change(itemsField.querySelector("input")!, { target: { value: "waste water " } });
    // what does not apply to chosen words is off and says so
    for (const label of ["显著性", "最低频次", "最低文档数"])
      await waitFor(() => expect(formItem(label).querySelector("input")!.disabled).toBe(true), WAIT);
    expect((screen.getByRole("checkbox", { name: "显示负关键词" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.mouseEnter(formItem("显著性").querySelector(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("指定词时不适用");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(1), WAIT);
    expect(posts[0]).toMatchObject({ threshold: "all", items: ["waste", "water"], min_freq: 1, min_range: 1, show_negative: false });

    // Result subtitle for items mode omits threshold even if stored params had threshold: "p05"
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    const metaText = document.querySelector(".res-meta")?.textContent ?? "";
    expect(metaText).toContain("指定 2 词");
    expect(metaText).not.toContain("p < 0.05");
  }, SLOW);
});

describe("P13 slice 1 — stoplists & hidden rows", () => {
  it("parses stoplist words case-insensitively and toggles hidden rows with preserved ranks and （已删除） label", async () => {
    expect(parseStoplistWords("The, of，AND\nthe  ")).toEqual(["the", "of", "and"]);

    const makeWithStop = (showHidden: boolean): StatResult => ({
      id: "af-stop",
      project_id: "p1",
      method: "frequency",
      params: {
        scope: { corpus_id: "c-en" },
        min_freq: 1,
        min_range: 1,
        stoplist: { id: "sl-deleted", name: "环保署 57 词", count: 57, updated_at: "2026-12-08T00:00:00Z" },
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 4, hidden: 1, rows_visible: 3 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: showHidden
        ? [
            { key: "the", hidden: true, order: 1, values: { rank: 1, item: "the", freq: 1000 }, search: { query: "the", scope: { corpus_id: "c-en" } } },
            { key: "waste", hidden: false, order: 2, values: { rank: 2, item: "waste", freq: 300 }, search: { query: "waste", scope: { corpus_id: "c-en" } } },
            { key: "water", hidden: false, order: 3, values: { rank: 2, item: "water", freq: 300 }, search: { query: "water", scope: { corpus_id: "c-en" } } },
            { key: "policy", hidden: false, order: 4, values: { rank: 4, item: "policy", freq: 150 }, search: { query: "policy", scope: { corpus_id: "c-en" } } },
          ]
        : [
            { key: "waste", hidden: false, order: 2, values: { rank: 2, item: "waste", freq: 300 }, search: { query: "waste", scope: { corpus_id: "c-en" } } },
            { key: "water", hidden: false, order: 3, values: { rank: 2, item: "water", freq: 300 }, search: { query: "water", scope: { corpus_id: "c-en" } } },
            { key: "policy", hidden: false, order: 4, values: { rank: 4, item: "policy", freq: 150 }, search: { query: "policy", scope: { corpus_id: "c-en" } } },
          ],
      row_count: 4,
      paging: { page: 1, page_size: 100, total: showHidden ? 4 : 3, show_hidden: showHidden },
      created_at: "2026-12-08T10:00:00Z",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/af-stop") return json(makeWithStop(url.searchParams.get("show_hidden") === "true"));
      return commonGet(url.pathname, { role: "viewer", stoplists: [] });
    });

    const readRanksAndWords = (root: HTMLElement) =>
      Array.from(root.querySelectorAll(".stat-tbl tbody tr")).map((tr) => {
        const tds = tr.querySelectorAll("td");
        const wordNode = tds[1]?.querySelector("span > span") ?? tds[1];
        return [tds[0]?.textContent?.trim(), wordNode?.textContent?.trim()];
      });

    const { container } = renderPage("/p/p1/stats?stat=af-stop", <Stats />);
    expect(await screen.findByText(/停用词表「环保署 57 词」（已删除）隐藏/, {}, WAIT)).toBeTruthy();
    expect(readRanksAndWords(container)).toEqual([
      ["2", "waste"],
      ["2", "water"],
      ["4", "policy"],
    ]);
    expect(screen.queryByText("停用词")).toBeNull();

    fireEvent.click(container.querySelector<HTMLElement>('.switch[aria-label="显示已隐藏项"]')!);
    expect(await screen.findByText("停用词", {}, WAIT)).toBeTruthy();
    expect(readRanksAndWords(container)).toEqual([
      ["1", "the"],
      ["2", "waste"],
      ["2", "water"],
      ["4", "policy"],
    ]);
    const hiddenRows = container.querySelectorAll("tr.row-hidden");
    expect(hiddenRows).toHaveLength(1);
    expect(hiddenRows[0].textContent).toContain("the");
  }, SLOW);

  it("shows the visible rows with their ranks, selects the right row on scatter click, and plots current page keywords", async () => {
    const stopKw = (showHidden: boolean): StatResult => ({
      id: "pk-stop",
      project_id: "p1",
      method: "keywords",
      params: {
        target: { corpus_id: "c-en" },
        reference: { corpus_id: "c-ref", name: "维基百科英文" },
        unit: "word",
        effect: "log_ratio",
        stoplist: { id: "sl-1", name: "常用词", count: 1, updated_at: "2026-12-08T00:00:00Z" },
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_docs: 50, ref_tokens: 440000, ref_docs: 1000, effect: "log_ratio", hidden: 1, rows_total: 3, rows_visible: 2 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "word", label: "词", type: "string" },
        { key: "likelihood", label: "LL", type: "number" },
        { key: "effect", label: "Log Ratio", type: "number" },
      ],
      rows: [
        { key: "the", hidden: true, values: { rank: 1, word: "the", likelihood: 180, effect: 1.5 }, search: { query: "the", scope: { corpus_id: "c-en" } } },
        { key: "waste", hidden: false, values: { rank: 2, word: "waste", likelihood: 95, effect: 2.4 }, search: { query: "waste", scope: { corpus_id: "c-en" } } },
        { key: "water", hidden: false, values: { rank: 3, word: "water", likelihood: 48, effect: 1.1 }, search: { query: "water", scope: { corpus_id: "c-en" } } },
      ].filter((r) => showHidden || !r.hidden),
      row_count: 3,
      paging: { page: 1, page_size: 100, total: showHidden ? 3 : 2, show_hidden: showHidden },
      created_at: "2026-12-08T10:00:00Z",
    });

    const makePagedKw = (page: number): StatResult => ({
      id: "ak-paged",
      project_id: "p1",
      method: "keywords",
      params: { target: { corpus_id: "c-en" }, reference: { wordlist: "be06", name: "BE06" }, likelihood: "ll4", threshold: "p05_bonf", effect: "dice" },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_docs: 50, ref_tokens: 1181501, ref_docs: 500, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 500, critical: 17.9, rows_total: 120, hidden: 0, rows_visible: 120 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "word", label: "词", type: "string" },
        { key: "likelihood", label: "LL", type: "number" },
        { key: "effect", label: "Dice", type: "number" },
      ],
      rows:
        page === 2
          ? [{ key: "omega", values: { rank: 101, word: "omega", likelihood: 22.5, effect: 0.012 }, search: { query: "omega", scope: { corpus_id: "c-en" } } }]
          : [{ key: "alpha", values: { rank: 1, word: "alpha", likelihood: 150.2, effect: 0.085 }, search: { query: "alpha", scope: { corpus_id: "c-en" } } }],
      row_count: 120,
      paging: { page, page_size: 100, total: 120, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/pk-stop") return json(stopKw(url.searchParams.get("show_hidden") === "true"));
      if (url.pathname === "/api/stats/ak-paged") return json(makePagedKw(Number(url.searchParams.get("page") ?? "1")));
      return commonGet(url.pathname, {
        stoplists: [{ id: "sl-1", project_id: "p1", name: "常用词", count: 1, updated_by: { id: OWNER.id, display_name: OWNER.display_name }, updated_at: "2026-12-08T00:00:00Z" }],
      });
    });

    const first = renderPage("/p/p1/stats?stat=pk-stop", <Stats />);
    await waitFor(() => expect(first.container.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    const platRows = Array.from(first.container.querySelectorAll(".stat-tbl tbody tr"));
    expect(platRows.map((tr) => [tr.querySelectorAll("td")[0]?.textContent?.trim(), tr.querySelectorAll("td")[1]?.textContent?.trim()])).toEqual([
      ["2", "waste"],
      ["3", "water"],
    ]);

    // Trigger click on the first plotted scatter point -> must highlight "waste" (row 0 of visible table), NOT "water"
    const chartDom = first.container.querySelector<HTMLElement>('[aria-label="keywords 图表"]')!;
    const inst = echarts.getInstanceByDom(chartDom)!;
    const opt = inst.getOption() as { series: { data: { rowKey: string; name: string }[] }[] };
    expect(opt.series[0].data[0]).toMatchObject({ rowKey: "waste", name: "waste" });
    (inst as unknown as { trigger: (ev: string, p: unknown) => void }).trigger("click", {
      dataIndex: 0,
      seriesType: "scatter",
      data: opt.series[0].data[0],
    });
    await waitFor(() => expect(first.container.querySelector("tr.sel")?.textContent).toContain("waste"), WAIT);
    expect(first.container.querySelector("tr.sel")?.textContent).not.toContain("water");

    // Turn ON 显示已隐藏项 -> hidden stopword "the" appears in BOTH table and scatter chart, and clicking it selects "the"
    fireEvent.click(first.container.querySelector<HTMLElement>('.switch[aria-label="显示已隐藏项"]')!);
    await waitFor(() => expect(first.container.querySelectorAll(".stat-tbl tbody tr")).toHaveLength(3), WAIT);
    const instShown = echarts.getInstanceByDom(first.container.querySelector<HTMLElement>('[aria-label="keywords 图表"]')!)!;
    const optShown = instShown.getOption() as { series: { data: { rowKey: string; name: string }[] }[] };
    expect(optShown.series[0].data.map((d) => d.rowKey)).toEqual(["the", "waste", "water"]);
    (instShown as unknown as { trigger: (ev: string, p: unknown) => void }).trigger("click", {
      dataIndex: 0,
      seriesType: "scatter",
      data: optShown.series[0].data[0],
    });
    await waitFor(() => expect(first.container.querySelector("tr.sel")?.textContent).toContain("the"), WAIT);
    first.unmount();

    // paginated keywords: page 2 scatter uses page 2's rows ("omega")
    const second = renderPage("/p/p1/stats?stat=ak-paged", <Stats />);
    await waitFor(() => expect(second.container.querySelector(".stat-tbl")?.textContent).toContain("alpha"), WAIT);
    fireEvent.click(screen.getByTitle("2"));
    await waitFor(() => expect(second.container.querySelector(".stat-tbl")?.textContent).toContain("omega"), WAIT);
    const inst2 = echarts.getInstanceByDom(second.container.querySelector<HTMLElement>('[aria-label="keywords 图表"]')!)!;
    const opt2 = inst2.getOption() as { series: { data: { rowKey: string; name: string }[] }[] };
    expect(opt2.series[0].data.map((d) => d.rowKey)).toEqual(["omega"]);
    (inst2 as unknown as { trigger: (ev: string, p: unknown) => void }).trigger("click", {
      dataIndex: 0,
      seriesType: "scatter",
      data: opt2.series[0].data[0],
    });
    await waitFor(() => expect(second.container.querySelector("tr.sel")?.textContent).toContain("omega"), WAIT);
  }, SLOW);

  it("clears stoplist_id when opening a saved result without stoplist after one with stoplist, and preserves form across tab switches & live edits", async () => {
    const stopSummary: StoplistSummary = {
      id: "sl-1",
      project_id: "p1",
      name: "常用词",
      count: 3,
      updated_by: { id: OWNER.id, display_name: OWNER.display_name },
      updated_at: "2026-12-08T00:00:00Z",
    };
    const savedWithStop: StatResult = {
      id: "sf-with",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: 2, min_range: 1, stoplist: stopSummary },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 10, hidden: 3, rows_visible: 7 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { rank: 4, item: "waste", freq: 300 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 7,
      paging: { page: 1, page_size: 100, total: 7, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };
    const savedNoStop: StatResult = {
      ...savedWithStop,
      id: "sf-without",
      params: { scope: { corpus_id: "c-en" }, min_freq: 7, min_range: 1 },
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 10, hidden: 0, rows_visible: 10 },
      row_count: 10,
      paging: { page: 1, page_size: 100, total: 10, show_hidden: false },
      created_at: "2026-12-08T10:05:00Z",
    };

    const freqPosts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        const b = JSON.parse(String(init?.body));
        freqPosts.push(b);
        return json({ id: `jf-${freqPosts.length}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "sf-without" } });
      }
      if (url.pathname.startsWith("/api/jobs/jf-")) {
        return json({ id: url.pathname.split("/").pop(), kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "sf-without" } });
      }
      if (url.pathname === "/api/stats/sf-with") return json(savedWithStop);
      if (url.pathname === "/api/stats/sf-without") return json(savedNoStop);
      return commonGet(url.pathname, { stoplists: [stopSummary], stats: [savedWithStop, savedNoStop] });
    });

    const { client } = renderPage("/p/p1/stats?stat=sf-with", <Stats />);
    await waitFor(() => expect(document.querySelector(".res-meta")?.textContent).toContain("停用词表「常用词」"), WAIT);

    // Open 统计结果 drawer and select the result WITHOUT stoplist
    fireEvent.click(within(document.querySelector("header")!).getByText("统计结果"));
    const drawer = await waitFor(() => {
      const d = document.querySelector<HTMLElement>(".ant-drawer-body");
      if (!d) throw new Error("drawer not open");
      return d;
    }, WAIT);
    fireEvent.click(await within(drawer).findByText(/10 项/, {}, WAIT));
    fireEvent.click(await screen.findByText("调整参数", { selector: "button" }, WAIT));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(freqPosts.length).toBe(1), WAIT);
    expect(freqPosts[0]).toMatchObject({ min_freq: 7 });
    expect("stoplist_id" in freqPosts[0]).toBe(false);

    // Switch to 关键词 tab and switch back to 频次 tab -> form restores min_freq=7 from current result
    clickTab("关键词");
    await screen.findByRole("textbox", { name: "目标" }, WAIT);
    clickTab("频次");
    fireEvent.click(await screen.findByText("调整参数", { selector: "button" }, WAIT));
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
    await waitFor(() => expect(minFreqInput().value).toBe("7"), WAIT);

    // In-progress user edit to min_freq=9 is preserved across query refetches while viewing the same result
    fireEvent.change(minFreqInput(), { target: { value: "9" } });
    await client.invalidateQueries({ queryKey: ["corpora", "p1"] });
    expect(minFreqInput().value).toBe("9");
  }, SLOW);

  it("issues a fresh POST every time 重算 is clicked across leaving and re-entering the stats page", async () => {
    const oldIndex: StatResult = {
      id: "pf-repeat",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word", case_sensitive: false, min_freq: 1, min_range: 1, schema: 2, snapshot: {} },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v0",
      totals: { tokens: 35401, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { rank: 1, item: "waste", freq: 300 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-01T10:00:00Z",
    };
    const makeRecomputed = (n: number): StatResult => ({
      ...oldIndex,
      id: `af-rec-${n}`,
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1, notes: [`第 ${n} 次重算结果`] },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { rank: 1, item: "waste", freq: 300 + n }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
    });

    let postCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        postCount += 1;
        return json({ id: `j-rep-${postCount}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: `af-rec-${postCount}` } });
      }
      if (url.pathname.startsWith("/api/jobs/j-rep-")) {
        const n = Number(url.pathname.split("-").pop());
        return json({ id: `j-rep-${n}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: `af-rec-${n}` } });
      }
      if (url.pathname === "/api/stats/pf-repeat") return json(oldIndex);
      if (url.pathname.startsWith("/api/stats/af-rec-")) return json(makeRecomputed(Number(url.pathname.split("-").pop())));
      return commonGet(url.pathname);
    });

    // Share one QueryClient across unmount (leaving stats page) and remount (returning to stats page)
    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const firstVisit = renderPage("/p/p1/stats?stat=pf-repeat", <Stats />, "/p/:projectId/stats", sharedClient);
    fireEvent.click(await screen.findByText("重算", { selector: "button" }, WAIT));
    expect(await screen.findByText("第 1 次重算结果", {}, WAIT)).toBeTruthy();
    expect(postCount).toBe(1);
    firstVisit.unmount();

    const secondVisit = renderPage("/p/p1/stats?stat=pf-repeat", <Stats />, "/p/:projectId/stats", sharedClient);
    fireEvent.click(await screen.findByText("重算", { selector: "button" }, WAIT));
    expect(await screen.findByText("第 2 次重算结果", {}, WAIT)).toBeTruthy();
    expect(postCount).toBe(2);
    secondVisit.unmount();
  }, SLOW);

  it("hides 钉住 for viewer (shows for annotator+) and restricts 统计结果 delete to editor+ or result creator without session leakage", async () => {
    const ownerStat: StatResult = {
      id: "s-owner",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word", case_sensitive: false, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v0",
      totals: { tokens: 35401 },
      columns: [{ key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { item: "waste", freq: 300 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 5,
      created_at: "2026-12-08T10:00:00Z",
    };
    const viewerStat: StatResult = {
      ...ownerStat,
      id: "s-viewer",
      created_by: VIEWER.id,
      row_count: 9,
      created_at: "2026-12-08T09:00:00Z",
    };

    let role: Role = "owner";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        return json({ id: "j-own", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "s-owner" } });
      }
      if (url.pathname === "/api/jobs/j-own") {
        return json({ id: "j-own", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "s-owner" } });
      }
      if (url.pathname === "/api/stats/s-owner") return json(ownerStat);
      // Production jobs list is empty here (viewerStat has aged out of the recent 50 jobs): ownership comes solely from created_by
      return commonGet(url.pathname, { role, stats: [ownerStat, viewerStat], jobs: [] });
    });

    const openSavedDrawer = async (root: HTMLElement) => {
      fireEvent.click(within(root.querySelector("header")!).getByText("统计结果"));
      return waitFor(() => {
        const d = document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-body");
        if (!d || d.querySelectorAll(".list-item").length !== 2) throw new Error("saved drawer items not ready");
        return d;
      }, WAIT);
    };

    // Owner computes s-owner in this same JS session, then logs out (unmount + new QueryClient) and logs in as viewer
    const oView = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    fireEvent.click(submitBtn());
    await waitFor(() => expect(oView.container.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    oView.unmount();

    // Viewer: no PinButton, can still recompute, NEVER sees delete on owner's result, STILL sees delete on own historical result
    role = "viewer";
    const vView = renderPage("/p/p1/stats?stat=s-owner", <Stats />);
    const recomputeBtn = await screen.findByText("重算", { selector: "button" }, WAIT);
    expect(recomputeBtn.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByLabelText("钉住到证据篮")).toBeNull();

    const drawer = await openSavedDrawer(vView.container);
    const items = Array.from(drawer.querySelectorAll<HTMLElement>(".list-item"));
    expect(within(items[0]).queryByLabelText("删除")).toBeNull(); // owner's result (5 项)
    await waitFor(() => expect(within(items[1]).queryByLabelText("删除")).not.toBeNull(), WAIT); // viewer's own result (9 项)
    vView.unmount();

    // Annotator: sees PinButton, still cannot delete owner's result
    role = "annotator";
    const aView = renderPage("/p/p1/stats?stat=s-owner", <Stats />);
    expect(await screen.findByLabelText("钉住到证据篮", {}, WAIT)).toBeTruthy();
    const aDrawer = await openSavedDrawer(aView.container);
    expect(within(aDrawer.querySelectorAll<HTMLElement>(".list-item")[0]).queryByLabelText("删除")).toBeNull();
    aView.unmount();

    // Editor: sees PinButton AND can delete owner's result
    role = "editor";
    const eView = renderPage("/p/p1/stats?stat=s-owner", <Stats />);
    expect(await screen.findByLabelText("钉住到证据篮", {}, WAIT)).toBeTruthy();
    const eDrawer = await openSavedDrawer(eView.container);
    expect(within(eDrawer.querySelectorAll<HTMLElement>(".list-item")[0]).queryByLabelText("删除")).not.toBeNull();
    eView.unmount();
  }, SLOW);
});

describe("P13 round-2 review regressions — submission ownership, form edits, shared scope & recompute index", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it("binds in-flight POST to the submitting method tab and leaves quietJobs unset if page unmounts before POST resolves", async () => {
    const freqResult: StatResult = {
      id: "st-freq-only",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "freq_unique_word", values: { rank: 1, item: "freq_unique_word", freq: 99 }, search: { query: "freq_unique_word", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T01:00:00Z",
    };

    const post1 = deferred<Response>();
    const post2 = deferred<Response>();
    let postSeq = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        postSeq += 1;
        return postSeq === 1 ? post1.promise : post2.promise;
      }
      if (url.pathname === "/api/jobs/j-tab") {
        return json({ id: "j-tab", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st-freq-only" } });
      }
      if (url.pathname === "/api/stats/st-freq-only") return json(freqResult);
      return commonGet(url.pathname);
    });

    const view = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    // 1) Submit on 频次, immediately switch to 关键词 BEFORE POST responds, then resolve POST
    fireEvent.click(submitBtn());
    clickTab("关键词");
    await screen.findByRole("textbox", { name: "目标" }, WAIT);
    post1.resolve(json({ id: "j-tab", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st-freq-only" } }));

    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByText("freq_unique_word")).toBeNull();
    expect(screen.getByText("选择参数后点击计算")).toBeTruthy();

    // Switch back to 频次 -> result is rendered and 计算 is NOT stuck in 提交中
    clickTab("频次");
    await waitFor(() => expect(view.container.querySelector(".stat-tbl")?.textContent).toContain("freq_unique_word"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(submitBtn().disabled).toBe(false);

    // 2) Submit again, then unmount Stats BEFORE POST returns job ID -> quietJobs must NOT silence TaskTray
    fireEvent.click(submitBtn());
    view.unmount();
    post2.resolve(json({ id: "j-after-unmount", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null }));
    await new Promise((r) => setTimeout(r, 50));
    expect(quietJobs.has("j-after-unmount")).toBe(false);
  }, SLOW);

  it("keeps keyword target aligned with shared scope across tab scope changes and top-bar re-pick of same corpus", async () => {
    const subKw: StatResult = {
      id: "kw-sub-2",
      project_id: "p1",
      created_by: OWNER.id,
      method: "keywords",
      params: {
        target: { corpus_id: "c-en", filter: { year: [2020] } },
        reference: { wordlist: "be06", name: "BE06" },
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        min_freq: 1,
        min_range: 1,
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 5000, target_types: 800, target_docs: 10, ref_tokens: 1181501, ref_types: 41664, ref_docs: 500, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 800, critical: 18.8, rows_total: 0, hidden: 0, rows_visible: 0 },
      columns: [],
      rows: [],
      row_count: 0,
      paging: { page: 1, page_size: 100, total: 0, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };

    const kwPosts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/keywords") {
        kwPosts.push(JSON.parse(String(init?.body)));
        return json({ id: `j-kw2-${kwPosts.length}`, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname === "/api/stats/kw-sub-2") return json(subKw);
      return commonGet(url.pathname, { stats: [subKw] });
    });

    const view = renderPage("/p/p1/stats?stat=kw-sub-2", <Stats />);
    await screen.findByText(/下没有关键词/, {}, WAIT);

    // 1) Keep folded on 关键词, switch to 频次, change shared scope to 鲁迅原作 (c-zh), return to 关键词 -> 目标 displays 鲁迅原作 and POST sends c-zh
    clickTab("频次");
    const scopeDd = await openSelect("范围");
    fireEvent.click(await within(scopeDd).findByText(/鲁迅原作/, {}, WAIT));
    clickTab("关键词");
    fireEvent.click(await screen.findByText("调整参数", { selector: "button" }, WAIT));
    const targetBox = await screen.findByRole("textbox", { name: "目标" }, WAIT);
    expect(targetBox.textContent).toBe("鲁迅原作");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(kwPosts.length).toBe(1), WAIT);
    expect(kwPosts[0].target).toEqual({ corpus_id: "c-zh" });
    view.unmount();

    // 2) Re-open kw-sub-2 (target has a filter on c-en): the card keeps the project range, also after re-picking c-en
    shellStore.scope = { corpus_id: "c-en" };
    renderPage("/p/p1/stats?stat=kw-sub-2", <Stats />);
    await screen.findByText(/下没有关键词/, {}, WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect((await screen.findByRole("textbox", { name: "目标" }, WAIT)).textContent).toBe("EEB 英文");

    act(() => {
      shell.pickScope({ corpus_id: "c-en" });
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "目标" }).textContent).toBe("EEB 英文"), WAIT);
    fireEvent.click(submitBtn());
    await waitFor(() => expect(kwPosts.length).toBe(2), WAIT);
    expect(kwPosts[1].target).toEqual({ corpus_id: "c-en" });
  }, SLOW);

  it("preserves parameter edits made while a calculation job is still running", async () => {
    let jobDone = false;
    const freq1: StatResult = {
      id: "st-run-1",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "the", values: { rank: 1, item: "the", freq: 100 }, search: { query: "the", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T01:00:00Z",
    };

    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: `j-edit-${posts.length}`, kind: "stats", state: "running", progress: { done: 0, total: 10 }, result: null });
      }
      if (url.pathname === "/api/jobs/j-edit-1") {
        return json(
          jobDone
            ? { id: "j-edit-1", kind: "stats", state: "succeeded", progress: { done: 10, total: 10 }, result: { stat_id: "st-run-1" } }
            : { id: "j-edit-1", kind: "stats", state: "running", progress: { done: 5, total: 10 }, result: null },
        );
      }
      if (url.pathname === "/api/jobs/j-edit-2") {
        return json({ id: "j-edit-2", kind: "stats", state: "running", progress: { done: 0, total: 10 }, result: null });
      }
      if (url.pathname === "/api/stats/st-run-1") return json(freq1);
      return commonGet(url.pathname);
    });

    const { container, client } = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;

    fireEvent.click(submitBtn());
    await screen.findByText(/计算中/, {}, WAIT);

    // Edit min_freq to 9 WHILE job 1 is still running
    fireEvent.change(minFreqInput(), { target: { value: "9" } });
    expect(minFreqInput().value).toBe("9");

    // Finish job 1 (whose result had min_freq=1) -> table shows result, expanding 调整参数 MUST keep 9
    jobDone = true;
    await client.invalidateQueries({ queryKey: ["job", "j-edit-1"] });
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("the"), WAIT);

    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(minFreqInput().value).toBe("9");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(2), WAIT);
    expect(posts[1].min_freq).toBe(9);
  }, SLOW);

  it("keeps the shown result when 重算 meets 409 CORPUS_NOT_READY, shows progress or a rebuild action, and recomputes once ready", async () => {
    const oldIndex: StatResult = {
      id: "pf-idx",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word", case_sensitive: false, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v0",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "first", values: { rank: 1, item: "first", freq: 300 }, search: { query: "first", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-01T10:00:00Z",
    };
    const rerunDone: StatResult = {
      ...oldIndex,
      id: "af-idx-done",
      index_version: "v1",
      rows: [{ key: "second", values: { rank: 1, item: "second", freq: 301 }, search: { query: "second", scope: { corpus_id: "c-en" } } }],
    };

    let indexState: "missing" | "building" | "ready" | "failed" = "missing";
    let role: Role = "owner";
    let posts = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        posts += 1;
        if (indexState === "missing") {
          indexState = "building";
          return apiErr(409, "CORPUS_NOT_READY", "「EEB 英文」等待建索引，完成后可检索和计算");
        }
        if (indexState === "failed") {
          return apiErr(409, "CORPUS_NOT_READY", "「EEB 英文」建索引失败：磁盘空间不足");
        }
        return json({ id: "j-rec-ok", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-idx-done" } });
      }
      if (url.pathname === "/api/jobs/j-rec-ok") {
        return json({ id: "j-rec-ok", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-idx-done" } });
      }
      if (url.pathname === "/api/stats/pf-idx") return json(oldIndex);
      if (url.pathname === "/api/stats/af-idx-done") return json(rerunDone);
      // the corpora list still shows the index of before until the refused 重算 asks for it again
      const change = posts === 0 ? {} : indexState === "building" ? indexing(12) : indexState === "failed" ? indexFailed("磁盘空间不足") : {};
      return commonGet(url.pathname, { role, corpora: withEnglish(change) });
    });

    const { container, client, unmount } = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("first"), WAIT);

    // 1) 重算 -> 409 triggers corpora refresh -> the progress line shows AND the result stays on screen
    fireEvent.click(screen.getByText("重算", { selector: "button" }));
    expect(await screen.findByText("「EEB 英文」正在建索引（12 / 50 篇），完成后可检索和计算", {}, WAIT)).toBeTruthy();
    expect(container.querySelector(".stat-tbl")?.textContent).toContain("first");
    // nothing to recompute on until the index is there
    expect(screen.queryByText("重算", { selector: "button" })).toBeNull();

    // 2) Poll reaches ready -> the line clears, 重算 is back, clicking it produces the new result
    indexState = "ready";
    await client.invalidateQueries({ queryKey: ["corpora", "p1"] });
    await screen.findByText("重算", { selector: "button" }, WAIT);
    expect(screen.queryByText(/正在建索引/)).toBeNull();
    fireEvent.click(screen.getByText("重算", { selector: "button" }));
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("second"), WAIT);
    expect(posts).toBe(2);
    unmount();

    // 3) 重算 on a corpus whose build failed keeps the result and shows the role-aware 重建索引 action
    indexState = "failed";
    posts = 0;
    role = "owner";
    const failOwner = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(failOwner.container.querySelector(".stat-tbl")?.textContent).toContain("first"), WAIT);
    fireEvent.click(screen.getByText("重算", { selector: "button" }));
    expect(await screen.findByText("「EEB 英文」建索引失败：磁盘空间不足", {}, WAIT)).toBeTruthy();
    expect(failOwner.container.querySelector(".stat-tbl")?.textContent).toContain("first");
    expect(await screen.findByText("重建索引", { selector: "button" }, WAIT)).toBeTruthy();
    failOwner.unmount();

    role = "viewer";
    posts = 0;
    const failViewer = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(failViewer.container.querySelector(".stat-tbl")?.textContent).toContain("first"), WAIT);
    fireEvent.click(screen.getByText("重算", { selector: "button" }));
    expect(await screen.findByText("「EEB 英文」建索引失败：磁盘空间不足", {}, WAIT)).toBeTruthy();
    expect(await screen.findByText("请联系课题编辑者重建索引", {}, WAIT)).toBeTruthy();
    failViewer.unmount();
  }, SLOW);
});

describe("P13 round-3 review regressions — simplified snapshot rule, fast off-page notifications & B37", () => {
  it("preserves all labels and queries of 对比 items across method tab switches", async () => {
    const comparePosts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/compare") {
        comparePosts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-cmp", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    const openCompare = async () => {
      fireEvent.click(screen.getByText("更多方法", { selector: "button" }));
      const menu = await waitFor(() => {
        const m = document.querySelector<HTMLElement>(".ant-dropdown-menu");
        if (!m) throw new Error("更多方法 menu not open");
        return m;
      }, WAIT);
      fireEvent.click(within(menu).getByRole("menuitem", { name: /^对比$/ }));
    };

    await openCompare();
    const l1 = await screen.findByLabelText<HTMLInputElement>("第 1 项标签", {}, WAIT);
    const l2 = screen.getByLabelText<HTMLInputElement>("第 2 项标签");
    const q1 = screen.getByLabelText<HTMLInputElement>("第 1 项查询式");
    const q2 = screen.getByLabelText<HTMLInputElement>("第 2 项查询式");

    fireEvent.change(l1, { target: { value: "A" } });
    fireEvent.change(q1, { target: { value: "big" } });
    fireEvent.change(l2, { target: { value: "B" } });
    fireEvent.change(q2, { target: { value: "large" } });

    // Switch to 频次 and switch back to 更多方法 › 对比
    clickTab("频次");
    await screen.findByText("最低文档数", { selector: "label" }, WAIT);
    await openCompare();

    const l1After = await screen.findByLabelText<HTMLInputElement>("第 1 项标签", {}, WAIT);
    const l2After = screen.getByLabelText<HTMLInputElement>("第 2 项标签");
    const q1After = screen.getByLabelText<HTMLInputElement>("第 1 项查询式");
    const q2After = screen.getByLabelText<HTMLInputElement>("第 2 项查询式");
    expect([l1After.value, q1After.value, l2After.value, q2After.value]).toEqual(["A", "big", "B", "large"]);

    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(comparePosts.length).toBe(1), WAIT);
    expect(comparePosts[0].items).toEqual([
      { label: "A", search: { definition: { query: "big", scope: { corpus_id: "c-en" } } } },
      { label: "B", search: { definition: { query: "large", scope: { corpus_id: "c-en" } } } },
    ]);
  }, SLOW);

  it("restores both summary and next submitted parameters when reopening the same historical result from drawer", async () => {
    const savedKw: StatResult = {
      id: "kw-reopen",
      project_id: "p1",
      created_by: OWNER.id,
      method: "keywords",
      params: {
        target: { corpus_id: "c-en" },
        reference: { wordlist: "be06", name: "BE06" },
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        min_freq: 1,
        min_range: 1,
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_types: 2877, target_docs: 50, ref_tokens: 1181501, ref_types: 41664, ref_docs: 500, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 2877, critical: 19.654, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "word", label: "词", type: "string" }, { key: "likelihood", label: "LL", type: "number" }, { key: "effect", label: "Dice", type: "number" }],
      rows: [{ key: "waste", values: { rank: 1, word: "waste", likelihood: 25.1, effect: 0.015 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T06:00:00Z",
    };

    const kwPosts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/keywords") {
        kwPosts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-reopen", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname === "/api/stats/kw-reopen") return json(savedKw);
      return commonGet(url.pathname, { stats: [savedKw] });
    });

    const { container } = renderPage("/p/p1/stats?stat=kw-reopen", <Stats />);
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    expect(container.querySelector(".params-sum-t")?.textContent).toContain("最低频次 1");

    // Edit 最低频次 to 9 without calculating
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
    fireEvent.change(minFreqInput(), { target: { value: "9" } });
    expect(minFreqInput().value).toBe("9");

    // Reopen the EXACT SAME historical result from 统计结果 drawer
    fireEvent.click(within(container.querySelector("header")!).getByText("统计结果"));
    const drawer = await waitFor(() => {
      const d = document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-body");
      if (!d || !d.querySelector(".list-item")) throw new Error("saved drawer not ready");
      return d;
    }, WAIT);
    fireEvent.click(drawer.querySelector<HTMLElement>(".list-item")!);

    await waitFor(() => expect(container.querySelector(".params-sum-t")?.textContent).toContain("最低频次 1"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(minFreqInput().value).toBe("1");

    fireEvent.click(submitBtn());
    await waitFor(() => expect(kwPosts.length).toBe(1), WAIT);
    expect(kwPosts[0].min_freq).toBe(1);
  }, SLOW);

  it("notifies once in TaskTray when a submitted job is already succeeded or failed on first tray poll after leaving Stats", async () => {
    const fastFreq1: StatResult = {
      id: "st-fast-1",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: 7, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "fast_word", values: { rank: 1, item: "fast_word", freq: 55 }, search: { query: "fast_word", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T06:00:01Z",
    };
    let trayJobs: Record<string, unknown>[] = [];
    let postSeq = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        postSeq += 1;
        return json({ id: `j-fast-${postSeq}`, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname.startsWith("/api/jobs/j-fast-")) {
        const id = url.pathname.split("/").pop()!;
        const found = trayJobs.find((j) => j.id === id);
        return json(found ?? { id, kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      if (url.pathname === "/api/stats/st-fast-1") return json(fastFreq1);
      return commonGet(url.pathname, { jobs: trayJobs });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/p/p1/stats"]}>
          <App>
            <TaskTray projectId="p1" open={false} onToggle={() => {}} />
            <Link to="/p/p1/corpora">去语料页</Link>
            <Link to="/p/p1/stats">回统计页</Link>
            <Routes>
              <Route path="/p/:projectId/stats" element={<EvidenceProvider projectId="p1"><Stats /></EvidenceProvider>} />
              <Route path="/p/:projectId/corpora" element={<div data-testid="corpora-page">语料页</div>} />
            </Routes>
          </App>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("选择参数后点击计算", {}, WAIT);
    // Let initial empty jobs query settle so TaskTray has prev.current = empty Map
    await waitFor(() => expect(client.getQueryState(["jobs", "p1", "tray"])?.status).toBe("success"), WAIT);

    // 1) Fast-succeeding job: submit on Stats, immediately leave to /corpora, and first tray poll already returns succeeded
    trayJobs = [
      {
        id: "j-fast-1",
        kind: "stats",
        state: "succeeded",
        progress: { done: 1, total: 1 },
        result: { stat_id: "st-fast-1" },
        created_at: "2026-12-09T06:00:00Z",
        finished_at: "2026-12-09T06:00:01Z",
      },
    ];
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
    fireEvent.change(minFreqInput(), { target: { value: "7" } });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByTestId("corpora-page", {}, WAIT);
    await waitFor(() => expect(quietJobs.has("j-fast-1")).toBe(false), WAIT);
    await client.invalidateQueries({ queryKey: ["jobs", "p1"] });

    expect(await screen.findByText("统计完成", {}, WAIT)).toBeTruthy();
    expect(screen.getAllByText("统计完成")).toHaveLength(1);
    // Subsequent tray refetches must NOT notify a second time for j-fast-1
    await client.invalidateQueries({ queryKey: ["jobs", "p1"] });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getAllByText("统计完成")).toHaveLength(1);

    // 2) Return to Stats -> preserves snapshot (min_freq=7) and displays st-fast-1; then submit a fast-failing job and leave immediately
    fireEvent.click(screen.getByText("回统计页"));
    fireEvent.click(await screen.findByText("调整参数", { selector: "button" }, WAIT));
    expect(minFreqInput().value).toBe("7");
    trayJobs = [
      {
        id: "j-fast-2",
        kind: "stats",
        state: "failed",
        progress: { done: 0, total: 1 },
        error: { code: "EMPTY_WORDS", message: "目标侧无可计数词" },
        result: null,
        created_at: "2026-12-09T06:01:00Z",
        finished_at: "2026-12-09T06:01:01Z",
      },
      ...trayJobs,
    ];
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByTestId("corpora-page", {}, WAIT);
    await waitFor(() => expect(quietJobs.has("j-fast-2")).toBe(false), WAIT);
    await client.invalidateQueries({ queryKey: ["jobs", "p1"] });

    expect(await screen.findByText("统计失败", {}, WAIT)).toBeTruthy();
    expect(document.querySelector(".ant-notification")?.textContent).toContain("目标侧无可计数词");
    expect(screen.getAllByText("统计失败")).toHaveLength(1);
    await client.invalidateQueries({ queryKey: ["jobs", "p1"] });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getAllByText("统计失败")).toHaveLength(1);
  }, SLOW);

  it("B37: deleting a result in 统计结果 drawer keeps the drawer open without switching tabs, and returns to empty state if deleting the displayed result", async () => {
    const viewerFreq1: StatResult = {
      id: "s-b37-1",
      project_id: "p1",
      created_by: VIEWER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: 23, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 997, hidden: 0, rows_visible: 997 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "alpha_b37", values: { rank: 1, item: "alpha_b37", freq: 120 }, search: { query: "alpha_b37", scope: { corpus_id: "c-en" } } }],
      row_count: 997,
      paging: { page: 1, page_size: 100, total: 997, show_hidden: false },
      created_at: "2026-12-09T06:10:00Z",
    };
    const viewerFreq2: StatResult = {
      ...viewerFreq1,
      id: "s-b37-2",
      row_count: 412,
      rows: [{ key: "beta_b37", values: { rank: 1, item: "beta_b37", freq: 88 }, search: { query: "beta_b37", scope: { corpus_id: "c-en" } } }],
      created_at: "2026-12-09T06:05:00Z",
    };

    let storedStats: StatResult[] = [viewerFreq1, viewerFreq2];
    const deletedIds: string[] = [];
    const fetchedStatIds: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      const method = init?.method ?? "GET";
      if (method === "DELETE" && url.pathname.startsWith("/api/stats/")) {
        const id = url.pathname.split("/").pop()!;
        deletedIds.push(id);
        storedStats = storedStats.filter((x) => x.id !== id);
        return new Response(null, { status: 204 });
      }
      if (method === "GET" && url.pathname.startsWith("/api/stats/") && url.pathname !== "/api/stats/reference-wordlists") {
        const id = url.pathname.split("/").pop()!;
        fetchedStatIds.push(id);
        const found = storedStats.find((x) => x.id === id);
        return found ? json(found) : apiErr(404, "NOT_FOUND", "统计结果不存在");
      }
      return commonGet(url.pathname, { role: "viewer", stats: storedStats });
    });

    // 1) Cross-tab delete: open Stats as viewer, switch to 关键词, open drawer, delete s-b37-1 (frequency)
    const { container } = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("关键词");
    await screen.findByRole("textbox", { name: "目标" }, WAIT);

    fireEvent.click(within(container.querySelector("header")!).getByText("统计结果"));
    const drawer = await waitFor(() => {
      const d = document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-body");
      if (!d || d.querySelectorAll(".list-item").length !== 2) throw new Error("drawer not ready");
      return d;
    }, WAIT);

    const findPopconfirmDeleteBtn = () =>
      waitFor(() => {
        const pop = document.querySelector<HTMLElement>(".ant-popover:not(.ant-popover-hidden)");
        if (!pop) throw new Error("popconfirm not open");
        return within(pop).getByRole("button", { name: /^删\s*除$/ });
      }, WAIT);

    const firstRow = drawer.querySelectorAll<HTMLElement>(".list-item")[0];
    fireEvent.click(within(firstRow).getByLabelText("删除"));
    fireEvent.click(await findPopconfirmDeleteBtn());

    await waitFor(() => expect(deletedIds).toEqual(["s-b37-1"]), WAIT);
    await waitFor(() => expect(drawer.querySelectorAll(".list-item")).toHaveLength(1), WAIT);
    // Drawer stays open, current tab stays 关键词, and s-b37-1 was NEVER opened or fetched
    expect(document.querySelector(".ant-drawer-open")).not.toBeNull();
    expect(screen.queryByRole("textbox", { name: "目标" })).not.toBeNull();
    expect(fetchedStatIds).toEqual([]);
    expect(screen.queryByText(/统计结果不存在/)).toBeNull();

    // 2) Delete currently displayed result: open s-b37-2 from drawer, then reopen drawer and delete s-b37-2
    fireEvent.click(drawer.querySelector<HTMLElement>(".list-item")!);
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("beta_b37"), WAIT);

    fireEvent.click(within(container.querySelector("header")!).getByText("统计结果"));
    const drawer2 = await waitFor(() => {
      const d = document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-body");
      if (!d || d.querySelectorAll(".list-item").length !== 1) throw new Error("drawer2 not ready");
      return d;
    }, WAIT);
    fireEvent.click(within(drawer2.querySelector<HTMLElement>(".list-item")!).getByLabelText("删除"));
    fireEvent.click(await findPopconfirmDeleteBtn());

    await waitFor(() => expect(deletedIds).toEqual(["s-b37-1", "s-b37-2"]), WAIT);
    await waitFor(() => expect(within(drawer2).getByText("暂无统计结果")).toBeTruthy(), WAIT);
    expect(document.querySelector(".ant-drawer-open")).not.toBeNull();
    // Displayed result area behind the drawer has returned to empty state!
    expect(container.querySelector(".stat-tbl")).toBeNull();
    expect(screen.getByText("选择参数后点击计算")).toBeTruthy();
  }, SLOW);
});

describe("P13 round-4 review regressions — single shownStatId per method across link re-click, re-entry, completion & delete", () => {
  function makeReviewStat(id: string, minimum: number): StatResult {
    return {
      id,
      project_id: "p1",
      created_by: VIEWER.id,
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, min_freq: minimum, min_range: 1 },
      scope: { corpus_id: "c-en", name: "EEB 英文", subcorpus_id: null },
      index_version: "v1",
      totals: { tokens: 100, types: 2, docs: 5, rows_total: 1, rows_visible: 1, hidden: 0 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: id, values: { rank: 1, item: id, freq: 52 }, search: { query: id, scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T05:00:00Z",
    };
  }

  function reviewApi(startDone = true) {
    const earlier = makeReviewStat("earlier-word", 7);
    const later = makeReviewStat("later-word", 23);
    let stored = [earlier, later];
    let done = startDone;
    const posts: Record<string, unknown>[] = [];
    const activeJob = () => ({
      id: "review-job",
      project_id: "p1",
      kind: "stats",
      summary: "本次频次任务",
      state: done ? "succeeded" : "running",
      progress: { done: done ? 1 : 0, total: 1 },
      result: done ? { stat_id: later.id } : null,
      created_at: "2026-12-09T10:00:00Z",
    });
    const earlierJob = {
      ...activeJob(),
      id: "earlier-job",
      state: "succeeded",
      summary: "历史频次任务",
      result: { stat_id: earlier.id },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (init?.method === "POST" && p === "/api/stats/frequency") {
        posts.push(JSON.parse(String(init.body)));
        return json(activeJob());
      }
      if (p === "/api/jobs/review-job") return json(activeJob());
      if (p.startsWith("/api/stats/") && !p.endsWith("reference-wordlists")) {
        const id = p.split("/").pop();
        if (init?.method === "DELETE") {
          stored = stored.filter((s) => s.id !== id);
          return new Response(null, { status: 204 });
        }
        const found = stored.find((s) => s.id === id);
        return found ? json(found) : apiErr(404, "NOT_FOUND", "统计结果不存在");
      }
      return commonGet(p, { role: "viewer", jobs: [earlierJob], stats: stored });
    });
    return {
      posts,
      finish: () => {
        done = true;
      },
    };
  }

  function reviewRoute(path = "/p/p1/stats") {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <App>
            <TaskTray projectId="p1" open onToggle={() => {}} />
            <Link to="/p/p1/stats">回统计页</Link>
            <Link to="/p/p1/corpora">去语料页</Link>
            <Routes>
              <Route path="/p/:projectId/stats" element={<EvidenceProvider projectId="p1"><Stats /></EvidenceProvider>} />
              <Route path="/p/:projectId/corpora" element={<div>已离开</div>} />
            </Routes>
          </App>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { ...view, client };
  }

  const reviewMin = () =>
    screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
  const reviewTable = () => document.querySelector(".stat-tbl")?.textContent;

  async function reviewOpenDrawer() {
    fireEvent.click(within(document.querySelector("header")!).getByText("统计结果"));
    return waitFor(() => {
      const d = document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-body");
      if (d?.querySelectorAll(".list-item").length !== 2) throw new Error("loading");
      return d;
    }, WAIT);
  }

  async function reviewOpenEarlier() {
    const drawer = await reviewOpenDrawer();
    fireEvent.click(drawer.querySelector<HTMLElement>(".list-item")!);
    await waitFor(() => expect(reviewTable()).toContain("earlier-word"), WAIT);
  }

  it("restores parameters when clicking the exact same result link twice from TaskTray", async () => {
    const api = reviewApi();
    reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    const link = await screen.findByRole("link", { name: "历史频次任务" }, WAIT);
    fireEvent.click(link);
    await waitFor(() => expect(reviewTable()).toContain("earlier-word"), WAIT);

    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("7");
    fireEvent.change(reviewMin(), { target: { value: "19" } });
    expect(reviewMin().value).toBe("19");

    // Re-click the exact same link (`?stat=earlier-word`)
    fireEvent.click(link);
    await waitFor(() => expect(document.querySelector(".params-sum-t")?.textContent).toContain("最低频次 7"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("7");

    fireEvent.click(submitBtn());
    await waitFor(() => expect(api.posts.length).toBe(1), WAIT);
    expect(api.posts[0].min_freq).toBe(7);
  }, SLOW);

  it("keeps showing the last opened drawer result (and its snapshot) after leaving and returning to Stats", async () => {
    reviewApi();
    reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);

    await reviewOpenEarlier();
    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);

    fireEvent.click(screen.getByText("回统计页"));
    await screen.findByText("调整参数", { selector: "button" }, WAIT);
    expect(reviewTable()).toContain("earlier-word");
    expect(reviewTable()).not.toContain("later-word");
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("7");
  }, SLOW);

  it("updates only the result area without touching the form snapshot when an own job finishes after re-entry", async () => {
    const api = reviewApi(false);
    const { client } = reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toMatchObject({ id: "review-job", state: "running" }), WAIT);

    // Edit form to 1 while running, leave Stats, and return while job is still running
    fireEvent.change(reviewMin(), { target: { value: "1" } });
    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);
    fireEvent.click(screen.getByText("回统计页"));
    await screen.findByText("最低频次", { selector: "label" }, WAIT);
    expect(reviewMin().value).toBe("1");

    // Job (whose stored result has min_freq=23) completes after re-entry -> result area shows later-word, form stays 1
    api.finish();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["job", "review-job"] });
    });
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("1");
  }, SLOW);

  it("returns to empty state (without exposing an earlier completed job) when deleting the currently displayed drawer result", async () => {
    reviewApi();
    reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);

    await reviewOpenEarlier();
    const drawer = await reviewOpenDrawer();
    fireEvent.click(within(drawer.querySelector<HTMLElement>(".list-item")!).getByLabelText("删除"));
    const confirm = await waitFor(
      () => within(document.querySelector<HTMLElement>(".ant-popover:not(.ant-popover-hidden)")!).getByRole("button", { name: /^删\s*除$/ }),
      WAIT,
    );
    fireEvent.click(confirm);

    await waitFor(() => expect(drawer.querySelectorAll(".list-item")).toHaveLength(1), WAIT);
    await waitFor(() => expect(reviewTable()).toBeUndefined(), WAIT);
    expect(screen.getByText("选择参数后点击计算")).toBeTruthy();
  }, SLOW);

  it("B38: creating and auto-selecting a new stoplist in 关键词 dropdown never shows 该停用词表已删除", async () => {
    let storedStoplists: StoplistSummary[] = [];
    let createdYet = false;
    const kwPosts: Record<string, unknown>[] = [];
    const kwDone: StatResult = {
      id: "kw-b38-res",
      project_id: "p1",
      created_by: OWNER.id,
      method: "keywords",
      params: {
        target: { corpus_id: "c-en" },
        reference: { wordlist: "be06", name: "BE06" },
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        min_freq: 1,
        min_range: 1,
        stoplist: { id: "sl-b38-new", name: "B38 新建词表", count: 3 },
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_types: 2877, target_docs: 50, ref_tokens: 1181501, ref_types: 39218, ref_docs: 500, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 2877, critical: 19.654, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "word", label: "词", type: "string" }, { key: "likelihood", label: "LL", type: "number" }, { key: "effect", label: "Dice", type: "number" }],
      rows: [{ key: "waste", values: { rank: 1, word: "waste", likelihood: 42.1, effect: 0.015 }, search: { query: "waste", scope: { corpus_id: "c-en" } } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T09:00:00Z",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      const method = init?.method ?? "GET";
      if (method === "GET" && url.pathname === "/api/projects/p1/stoplists") {
        if (createdYet) await new Promise((r) => setTimeout(r, 120));
        return json({ items: storedStoplists });
      }
      if (method === "POST" && url.pathname === "/api/projects/p1/stoplists") {
        const body = JSON.parse(String(init?.body)) as { name: string; words: string };
        const words = parseStoplistWords(body.words);
        const detail = {
          id: "sl-b38-new",
          project_id: "p1",
          name: body.name,
          count: words.length,
          words,
          updated_at: "2026-12-09T09:00:00Z",
          updated_by: { id: OWNER.id, display_name: OWNER.display_name },
        };
        storedStoplists = [
          {
            id: detail.id,
            project_id: detail.project_id,
            name: detail.name,
            count: detail.count,
            updated_at: detail.updated_at,
            updated_by: detail.updated_by,
          },
        ];
        createdYet = true;
        return json(detail);
      }
      if (method === "POST" && url.pathname === "/api/stats/keywords") {
        kwPosts.push(JSON.parse(String(init?.body)));
        return json({ id: "j-kw-b38", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: kwDone.id } });
      }
      if (url.pathname === "/api/jobs/j-kw-b38") {
        return json({ id: "j-kw-b38", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: kwDone.id } });
      }
      if (url.pathname === `/api/stats/${kwDone.id}`) return json(kwDone);
      return commonGet(url.pathname, { stoplists: storedStoplists });
    });

    renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    clickTab("关键词");
    const refDd = await openSelect("参照");
    fireEvent.click(await within(refDd).findByText(/BE06 英国英语/, {}, WAIT));

    const stopDd = await openSelect("停用词表");
    fireEvent.click(within(stopDd).getByText("新建停用词表"));

    const nameInput = await screen.findByLabelText("名称", {}, WAIT);
    fireEvent.change(nameInput, { target: { value: "B38 新建词表" } });
    fireEvent.change(screen.getByLabelText("词表"), { target: { value: "the\nof\nand" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    const stopItem = screen.getByText("停用词表", { selector: "label" }).closest(".ant-form-item")!;
    await waitFor(() => expect(stopItem.textContent).toContain("B38 新建词表 · 3 词"), WAIT);
    expect(screen.queryByText(/停用词表.*已删除/)).toBeNull();
    expect(stopItem.querySelector(".ant-form-item-explain-error")).toBeNull();

    // Even after the delayed GET /stoplists refetch settles, no deleted-stoplist warning appears
    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });
    expect(screen.queryByText(/停用词表.*已删除/)).toBeNull();
    expect(stopItem.querySelector(".ant-form-item-explain-error")).toBeNull();

    fireEvent.click(submitBtn());
    await waitFor(() => expect(kwPosts.length).toBe(1), WAIT);
    expect(kwPosts[0].stoplist_id).toBe("sl-b38-new");
  }, SLOW);

  it("R5-1: clears all per-method states on logout/login (QueryClient.clear) and isolates by user while keeping per-project views", async () => {
    const earlier = makeReviewStat("earlier-word", 7);
    const later = makeReviewStat("later-word", 23);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = new URL(String(input), "http://x").pathname;
      if (path === "/api/stats/earlier-word") return json(earlier);
      if (path === "/api/projects/p2") return json({ id: "p2", name: "乙项目", role: "owner" });
      return commonGet(path.replace("/projects/p2/", "/projects/p1/"), { stats: [earlier, later] });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    await reviewOpenEarlier();
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.change(reviewMin(), { target: { value: "19" } });
    first.unmount();

    // Project B has its own independent empty state
    const second = renderPage("/p/p2/stats", <Stats />, undefined, first.client);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    expect(reviewTable()).toBeUndefined();
    expect(reviewMin().value).toBe("1");
    second.unmount();

    // Switching back to Project A in the same session restores earlier-word and 19
    const returned = renderPage("/p/p1/stats", <Stats />, undefined, first.client);
    await waitFor(() => expect(reviewTable()).toContain("earlier-word"), WAIT);
    expect(reviewMin().value).toBe("19");
    returned.unmount();

    // Logout and re-login on main.tsx's single QueryClient clear all method states
    first.client.clear();
    first.client.clear();
    first.client.setQueryData(["me"], OWNER);
    const relogged = renderPage("/p/p1/stats", <Stats />, undefined, first.client);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    expect(reviewTable()).toBeUndefined();
    expect(reviewMin().value).toBe("1");

    // Edit in new session, then switch ["me"] directly to another user (VIEWER) -> also clears previous user's state
    fireEvent.change(reviewMin(), { target: { value: "31" } });
    relogged.unmount();
    first.client.setQueryData(["me"], VIEWER);
    renderPage("/p/p1/stats", <Stats />, undefined, first.client);
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    expect(reviewTable()).toBeUndefined();
    expect(reviewMin().value).toBe("1");
  }, SLOW);

  it("R5-2: submitting an ordinary calculation does not clear the displayed result, so a failed submit retains it across return", async () => {
    const earlier = makeReviewStat("earlier-word", 7);
    const later = makeReviewStat("later-word", 23);
    let rejected = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = new URL(String(input), "http://x").pathname;
      if (path === "/api/stats/frequency" && init?.method === "POST") {
        rejected = true;
        return apiErr(503, "UNAVAILABLE", "服务暂时不可用");
      }
      if (path === "/api/stats/earlier-word") return json(earlier);
      return commonGet(path, { stats: [earlier, later] });
    });

    reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);
    await reviewOpenEarlier();
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.click(submitBtn());

    await waitFor(() => expect(rejected).toBe(true), WAIT);
    await screen.findByText(/服务暂时不可用/, {}, WAIT);
    expect(reviewTable()).toContain("earlier-word");

    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);
    fireEvent.click(screen.getByText("回统计页"));
    await screen.findByText(/服务暂时不可用/, {}, WAIT);
    expect(reviewTable()).toContain("earlier-word");
    expect(reviewMin().value).toBe("7");
  }, SLOW);

  it.each(["open", "delete"] as const)(
    "R5-3/4: explicit drawer %s after off-tab job completion clears pending task and is never overwritten",
    async (action) => {
      const earlier = makeReviewStat("earlier-word", 7);
      const later = makeReviewStat("later-word", 23);
      let done = false;
      let deleted = false;
      const reads: string[] = [];
      const job = () => ({
        id: "review-job",
        project_id: "p1",
        kind: "stats",
        state: done ? "succeeded" : "running",
        progress: { done: done ? 1 : 0, total: 1 },
        result: done ? { stat_id: later.id } : null,
      });
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const path = new URL(String(input), "http://x").pathname;
        if (path === "/api/stats/frequency" && init?.method === "POST") return json(job());
        if (path === "/api/jobs/review-job") return json(job());
        if (path === "/api/stats/later-word" && init?.method === "DELETE") {
          deleted = true;
          return new Response(null, { status: 204 });
        }
        if (path === "/api/stats/later-word" || path === "/api/stats/earlier-word") {
          reads.push(path);
          if (path.endsWith("earlier-word")) return json(earlier);
          return deleted ? apiErr(404, "NOT_FOUND", "统计结果不存在") : json(later);
        }
        return commonGet(path, { stats: done && !deleted ? [later, earlier] : [earlier] });
      });

      const { client } = reviewRoute();
      await screen.findByText("选择参数后点击计算", {}, WAIT);
      fireEvent.change(reviewMin(), { target: { value: "23" } });
      fireEvent.click(submitBtn());
      await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toMatchObject({ state: "running" }), WAIT);

      clickTab("关键词");
      await screen.findByRole("textbox", { name: "目标" }, WAIT);
      done = true;

      const drawer = await reviewOpenDrawer();
      const rows = drawer.querySelectorAll<HTMLElement>(".list-item");
      if (action === "open") {
        fireEvent.click(rows[1]);
      } else {
        fireEvent.click(within(rows[0]).getByLabelText("删除"));
        const confirm = await waitFor(
          () =>
            within(document.querySelector<HTMLElement>(".ant-popover:not(.ant-popover-hidden)")!).getByRole("button", {
              name: /^删\s*除$/,
            }),
          WAIT,
        );
        fireEvent.click(confirm);
        await waitFor(() => expect(drawer.querySelectorAll(".list-item")).toHaveLength(1), WAIT);
        fireEvent.click(document.querySelector<HTMLElement>(".ant-drawer-open .ant-drawer-close")!);
        clickTab("频次");
      }

      await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toMatchObject({ state: "succeeded" }), WAIT);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 180));
      });

      if (action === "open") {
        expect(reviewTable()).toContain("earlier-word");
        expect(reads).not.toContain("/api/stats/later-word");
      } else {
        expect(reads).not.toContain("/api/stats/later-word");
        expect(screen.queryByText(/统计结果不存在/)).toBeNull();
        expect(screen.getByText("选择参数后点击计算")).toBeTruthy();
      }
    },
    SLOW,
  );

  it("R5-5: awaited pending job survives QueryClient cache garbage collection while away and displays its result on return", async () => {
    const api = reviewApi(false);
    const { client } = reviewRoute();
    client.setQueryDefaults(["job"], { gcTime: 500 });
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toMatchObject({ id: "review-job", state: "running" }), WAIT);

    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);
    api.finish();

    // Wait for real TanStack Query cache garbage collection of ["job", "review-job"] while away from Stats
    await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toBeUndefined(), WAIT);

    fireEvent.click(screen.getByText("回统计页"));
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("23");
  }, SLOW);

  it("preserves unchanged non-default snapshot (23) across leaving, returning while running, and subsequent job completion", async () => {
    const api = reviewApi(false);
    const { client } = reviewRoute();
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(client.getQueryData(["job", "review-job"])).toMatchObject({ id: "review-job", state: "running" }), WAIT);

    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);
    fireEvent.click(screen.getByText("回统计页"));
    await screen.findByText("最低频次", { selector: "label" }, WAIT);
    expect(reviewMin().value).toBe("23");

    api.finish();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["job", "review-job"] });
    });
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(reviewMin().value).toBe("23");
  }, SLOW);

  it("R6: retains pending jobId across consecutive 503 status errors, continues polling, and immediately re-queries on return", async () => {
    const firstResult = makeReviewStat("first-recovered-word", 11);
    const secondResult = makeReviewStat("later-word", 23);
    let phase: "running" | "unavailable" | "done" = "running";
    let errors = 0;
    let reads = 0;
    let postCount = 0;
    const activeId = () => `r6-transient-${postCount}`;
    const currentStat = () => (postCount === 1 ? firstResult : secondResult);
    const makeJob = (id: string) => ({
      id,
      project_id: "p1",
      kind: "stats",
      state: phase === "done" ? "succeeded" : "running",
      progress: { done: phase === "done" ? 1 : 0, total: 1 },
      result: phase === "done" ? { stat_id: currentStat().id } : null,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/stats/frequency" && init?.method === "POST") {
        postCount += 1;
        return json(makeJob(activeId()));
      }
      if (p.startsWith("/api/jobs/r6-transient-")) {
        const id = p.split("/").pop()!;
        reads += 1;
        if (phase === "unavailable") {
          errors += 1;
          return apiErr(503, "UNAVAILABLE", "服务暂时不可用");
        }
        return json(makeJob(id));
      }
      if (p === `/api/stats/${firstResult.id}`) return json(firstResult);
      if (p === `/api/stats/${secondResult.id}`) return json(secondResult);
      const stats = postCount >= 2 && phase === "done" ? [secondResult, firstResult] : postCount === 1 && phase === "done" ? [firstResult] : [];
      return commonGet(p, { jobs: postCount > 0 ? [makeJob(activeId())] : [], stats });
    });

    const { client } = reviewRoute();
    client.setQueryDefaults(["job"], { retry: 1, retryDelay: 200 });
    await screen.findByText("选择参数后点击计算", {}, WAIT);

    // 1) In-place polling recovery: two consecutive 503s show 服务暂时不可用, then normal polling recovers and shows result
    fireEvent.click(submitBtn());
    await waitFor(() => expect(reads).toBeGreaterThan(0), WAIT);
    phase = "unavailable";
    await screen.findByText(/服务暂时不可用/, {}, WAIT);
    expect(errors).toBeGreaterThanOrEqual(2);

    phase = "done";
    await waitFor(() => expect(reviewTable()).toContain("first-recovered-word"), WAIT);
    expect(screen.queryByText(/服务暂时不可用/)).toBeNull();

    // 2) Leave-and-return recovery: two consecutive 503s, service recovers while away -> returning immediately re-queries and shows result
    errors = 0;
    phase = "running";
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.change(reviewMin(), { target: { value: "23" } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(postCount).toBe(2), WAIT);
    const readsAfterSecondSubmit = reads;
    await waitFor(() => expect(reads).toBeGreaterThan(readsAfterSecondSubmit), WAIT);

    phase = "unavailable";
    await screen.findByText(/服务暂时不可用/, {}, WAIT);
    expect(errors).toBeGreaterThanOrEqual(2);

    const readsBeforeReturn = reads;
    phase = "done";
    fireEvent.click(screen.getByText("去语料页"));
    await screen.findByText("已离开", {}, WAIT);
    fireEvent.click(screen.getByText("回统计页"));

    await waitFor(() => expect(reads).toBeGreaterThan(readsBeforeReturn), WAIT);
    await waitFor(() => expect(reviewTable()).toContain("later-word"), WAIT);
    expect(screen.queryByText(/服务暂时不可用/)).toBeNull();
  }, SLOW);
});
