import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import * as echarts from "echarts/core";
import { useSyncExternalStore } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, Project, ReferenceWordlist, Role, Scope, StatResult, StoplistSummary, User } from "../src/api";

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
import Settings from "../src/features/settings/Settings";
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
    antconc_index: { state: "ready", version: "ac1", tokens: 35401, documents: 50, built_at: "2026-12-07T00:00:00Z", updating: false, progress: null, error: null },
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
    antconc_index: { state: "ready", version: "ac2", tokens: 440000, documents: 1000, built_at: "2026-12-07T00:00:00Z", updating: false, progress: null, error: null },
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
    antconc_index: { state: "ready", version: "ac3", tokens: 25000, documents: 20, built_at: "2026-12-07T00:00:00Z", updating: false, progress: null, error: null },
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
  if (pathname === "/api/projects/p1") return json({ id: "p1", name: "测试", role, stat_profile: "antconc" });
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

describe("P13 slice 1 — profile switch & project default", () => {
  it("project owner switches default stat_profile in Settings; viewer sees read-only profile", async () => {
    let proj: Project = { id: "p1", name: "测试项目", role: "owner", stat_profile: "antconc", created_at: "2026-12-01T00:00:00Z" };
    const patches: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/me") return json(proj.role === "owner" ? OWNER : VIEWER);
      if (url.pathname === "/api/projects/p1" && method === "GET") return json(proj);
      if (url.pathname === "/api/projects/p1" && method === "PATCH") {
        const b = JSON.parse(String(init?.body));
        patches.push(b);
        proj = { ...proj, ...b };
        return json(proj);
      }
      if (url.pathname === "/api/projects/p1/members") return json({ items: [], total: 0 });
      if (url.pathname === "/api/projects/p1/stoplists") return json({ items: [] });
      if (url.pathname === "/api/projects/p1/audit") return json({ items: [], total: 0 });
      if (url.pathname === "/api/me/deleted-projects") return json({ items: [], total: 0 });
      return json({});
    });

    const first = renderPage("/p/p1/settings", <Settings />, "/p/:projectId/settings");
    const card = await screen.findByLabelText("默认统计口径", {}, WAIT);
    expect(within(card).getByText(/只计字母组成的词/)).toBeTruthy();
    fireEvent.click(within(card).getByText("平台口径"));
    await waitFor(() => expect(patches).toEqual([{ stat_profile: "platform" }]), WAIT);
    expect(await within(card).findByText(/按平台分词结果计数/, {}, WAIT)).toBeTruthy();
    first.unmount();

    proj = { id: "p1", name: "测试项目", role: "viewer", stat_profile: "antconc", created_at: "2026-12-01T00:00:00Z" };
    renderPage("/p/p1/settings", <Settings />, "/p/:projectId/settings");
    const roCard = await screen.findByLabelText("默认统计口径", {}, WAIT);
    expect(roCard.querySelector(".ant-segmented")).toBeNull();
    expect(within(roCard).getByText("AntConc 口径")).toBeTruthy();
  }, SLOW);

  it("shows profile switch only on 频次 and 关键词, preserves touched shared params, and resets untouched defaults", async () => {
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST") {
        posts.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
        return json({ id: "j1", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText("单位", { selector: "label" })).toBeNull();
    expect(screen.queryByText("显示", { selector: "label" })).toBeNull();
    expect(screen.queryByText("排除标点和数字")).toBeNull();

    // n-gram, 搭配, 命中分解 now show the profile switch too; 分布 remains platform-only
    for (const tabName of ["n-gram", "搭配", "命中分解"]) {
      clickTab(tabName);
      await waitFor(() => expect(document.querySelector(".profile-bar")).not.toBeNull(), WAIT);
    }
    clickTab("分布");
    await waitFor(() => expect(document.querySelector(".profile-bar")).toBeNull(), WAIT);

    // Switch to 关键词: default AntConc has min_freq=1; pick BE06, then switch to 平台口径 -> BE06 clears, min_freq becomes 3
    clickTab("关键词");
    await waitFor(() => expect(document.querySelector(".profile-bar")).not.toBeNull(), WAIT);
    const dd = await openSelect("参照");
    fireEvent.click(await within(dd).findByText(/BE06 英国英语 · 500 篇 · 1,181,501 词/, {}, WAIT));
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("平台口径"));
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
    await waitFor(() => expect(minFreqInput().value).toBe("3"), WAIT);
    expect(submitBtn().disabled).toBe(true);

    // Touch min_freq to 5, switch back to AntConc 口径 -> touched min_freq=5 stays, untouched likelihood resets to ll4
    fireEvent.change(minFreqInput(), { target: { value: "5" } });
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("AntConc 口径"));
    await waitFor(() => expect(minFreqInput().value).toBe("5"), WAIT);
    const dd2 = await openSelect("参照");
    fireEvent.click(await within(dd2).findByText(/BE06 英国英语/, {}, WAIT));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.some((p) => p.path === "/api/stats/keywords")).toBe(true), WAIT);
    expect(posts.find((p) => p.path === "/api/stats/keywords")!.body).toMatchObject({
      profile: "antconc",
      target: { corpus_id: "c-en" },
      reference: { wordlist: "be06" },
      likelihood: "ll4",
      threshold: "p05_bonf",
      effect: "dice",
      min_freq: 5,
      min_range: 1,
    });
  }, SLOW);
});

describe("P13 slice 1 — AntConc frequency, pagination, empty scope & index states", () => {
  const makeFreq = (page: number): StatResult => ({
    id: "af1",
    project_id: "p1",
    method: "frequency",
    params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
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
        ? [{ key: "energy", values: { rank: 101, item: "energy", freq: 42, range: 15, per_million: 1186.4071, norm_range: 0.3 }, search_query: "energy", search_scope: { corpus_id: "c-en" } }]
        : [{ key: "the", values: { rank: 1, item: "the", freq: 1000, range: 48, per_million: 28247.7896, norm_range: 0.96 }, search_query: "the", search_scope: { corpus_id: "c-en" } }],
    row_count: 200000,
    paging: { page, page_size: 100, total: 200000, show_hidden: false },
    created_at: "2026-12-08T10:00:00Z",
  });

  it("renders AntConc frequency columns, 3-decimal values, TTR %, truncation note, and server pagination", async () => {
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

  it("shows empty-words message and TTR — when scope has 0 AntConc words", async () => {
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
    expect(await screen.findByText("范围内没有可计数的词（AntConc 口径只计字母组成的词）", {}, WAIT)).toBeTruthy();
    expect(document.querySelector(".res-meta")?.textContent).toContain("TTR —");
  }, SLOW);

  it("blocks AntConc 计算 while antconc_index is building, and shows role-aware rebuild action when failed", async () => {
    let indexState: "building" | "failed" = "building";
    let role: "owner" | "viewer" = "viewer";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      const list = baseCorpora.map((c) =>
        c.id === "c-en"
          ? {
              ...c,
              antconc_index:
                indexState === "building"
                  ? { state: "building" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: { done: 12, total: 50, unit: "篇" }, error: null }
                  : { state: "failed" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: null, error: "磁盘空间不足" },
            }
          : c,
      );
      return commonGet(url.pathname, { role, corpora: list });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText(/「EEB 英文」正在生成 AntConc 口径索引（12 \/ 50 篇），完成后可计算/, {}, WAIT)).toBeTruthy();
    expect(submitBtn().disabled).toBe(true);
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("平台口径"));
    await waitFor(() => expect(submitBtn().disabled).toBe(false), WAIT);
    first.unmount();

    indexState = "failed";
    const second = renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText(/「EEB 英文」的 AntConc 口径索引生成失败：磁盘空间不足/, {}, WAIT)).toBeTruthy();
    expect(screen.getByText("请联系项目编辑者重建索引")).toBeTruthy();
    second.unmount();

    role = "owner";
    renderPage("/p/p1/stats", <Stats />);
    expect(await screen.findByText("重建索引", { selector: "button" }, WAIT)).toBeTruthy();
  }, SLOW);

  it("refreshes corpus view on 409 ANTCONC_INDEX_PENDING/FAILED and clears old error across building → ready, scope switch, or profile switch", async () => {
    let indexState: "missing" | "building" | "ready" | "failed" = "missing";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/frequency") {
        if (indexState === "missing") {
          indexState = "building";
          return apiErr(409, "ANTCONC_INDEX_PENDING", "正在为该语料生成 AntConc 词序列，请稍候。");
        }
        if (indexState === "failed") {
          return apiErr(409, "ANTCONC_INDEX_FAILED", "该语料的 AntConc 词序列生成失败");
        }
        return json({ id: "j-ok", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null });
      }
      const list = baseCorpora.map((c) =>
        c.id === "c-en"
          ? {
              ...c,
              antconc_index:
                indexState === "missing"
                  ? undefined
                  : indexState === "building"
                    ? { state: "building" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: { done: 20, total: 50, unit: "篇" }, error: null }
                    : indexState === "failed"
                      ? { state: "failed" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: null, error: "词序列写入失败" }
                      : { state: "ready" as const, version: "ac1", tokens: 35401, documents: 50, built_at: "2026-12-08T00:00:00Z", updating: false, progress: null, error: null },
            }
          : c,
      );
      return commonGet(url.pathname, { corpora: list });
    });

    const { client } = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    expect(submitBtn().disabled).toBe(false);

    // 1) First POST hits missing index -> 409 triggers corpora refetch -> building progress banner appears & button disables
    fireEvent.click(submitBtn());
    expect(await screen.findByText(/「EEB 英文」正在生成 AntConc 口径索引（20 \/ 50 篇），完成后可计算/, {}, WAIT)).toBeTruthy();
    expect(submitBtn().disabled).toBe(true);
    expect(screen.queryByText("正在为该语料生成 AntConc 词序列，请稍候。")).toBeNull();

    // 2) Next poll transitions building -> ready: progress disappears, old 409 does NOT reappear, 计算 is enabled
    indexState = "ready";
    await client.invalidateQueries({ queryKey: ["corpora", "p1"] });
    await waitFor(() => expect(submitBtn().disabled).toBe(false), WAIT);
    expect(screen.queryByText(/正在生成 AntConc 口径索引/)).toBeNull();
    expect(screen.queryByText("正在为该语料生成 AntConc 词序列，请稍候。")).toBeNull();

    // 3) Simulate 409 ANTCONC_INDEX_FAILED -> corpora refreshes to failed -> switching corpus or profile clears notice/error
    indexState = "failed";
    fireEvent.click(submitBtn());
    expect(await screen.findByText(/「EEB 英文」的 AntConc 口径索引生成失败：词序列写入失败/, {}, WAIT)).toBeTruthy();

    const scopeDd = await openSelect("范围");
    fireEvent.click(await within(scopeDd).findByText(/鲁迅原作/, {}, WAIT));
    await waitFor(() => expect(screen.queryByText(/词序列写入失败/)).toBeNull(), WAIT);
    expect(screen.queryByText("该语料的 AntConc 词序列生成失败")).toBeNull();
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

describe("P13 slice 1 — AntConc keywords, BE06 unready/greyed, negative tag & threshold relax", () => {
  it("disables unimported BE06 in AntConc profile and greys ready BE06 in platform profile", async () => {
    let be06 = unreadyBe06;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      return commonGet(url.pathname, { wordlists: be06 });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("关键词");
    const dd1 = await openSelect("参照");
    const opt1 = (await within(dd1).findByText("BE06（尚未导入）", {}, WAIT)).closest(".ant-select-item-option")!;
    expect(opt1.classList.contains("ant-select-item-option-disabled")).toBe(true);
    first.unmount();

    be06 = readyBe06;
    renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("关键词");
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("平台口径"));
    const dd2 = await openSelect("参照");
    const opt2 = (await within(dd2).findByText(/BE06 英国英语/, {}, WAIT)).closest(".ant-select-item-option")!;
    expect(opt2.classList.contains("ant-select-item-option-disabled")).toBe(true);
  }, SLOW);

  it("warns on cross-language comparison, shows 负关键词 tag, and relaxes strict empty threshold to p05", async () => {
    shell.scope = { corpus_id: "c-zh" };
    const posts: Record<string, unknown>[] = [];
    const emptyKw: StatResult = {
      id: "kw-empty",
      project_id: "p1",
      method: "keywords",
      params: { profile: "antconc", target: { corpus_id: "c-zh" }, reference: { wordlist: "be06", name: "BE06" }, likelihood: "ll4", threshold: "p05_bonf", effect: "log_ratio", show_negative: true, min_freq: 1, min_range: 1 },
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
          search_query: "people",
          search_scope: { corpus_id: "c-zh" },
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
    expect(posts[0]).toMatchObject({ profile: "antconc", threshold: "p05", show_negative: true, reference: { wordlist: "be06" } });

    // Once the relaxed result arrives, 调整参数 → 计算 must reuse the relaxed threshold ("p05")
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("people"), WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(2), WAIT);
    expect(posts[1]).toMatchObject({ profile: "antconc", threshold: "p05", show_negative: true, reference: { wordlist: "be06" } });
  }, SLOW);

  it("renders 目标 read-only on 关键词, allows full corpus A as reference when target is a filtered subset of A, and submits threshold all for platform items", async () => {
    const subKw: StatResult = {
      id: "kw-sub",
      project_id: "p1",
      method: "keywords",
      params: {
        profile: "antconc",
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
        profile: "platform",
        target: { corpus_id: "c-en" },
        reference: { corpus_id: "c-ref", name: "维基百科英文" },
        unit: "word",
        likelihood: "ll2",
        threshold: "p05",
        measure: "ll",
        items: ["waste", "water"],
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 40000, reference: { tokens: 500000, sentences: 20000, documents: 1000 }, critical: 3.84 },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "ll", label: "LL", type: "number" },
      ],
      rows: [{ key: "waste", values: { item: "waste", ll: 1.2 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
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

    // 目标 is read-only (no Select) and shows the filtered subset
    const targetBox = await screen.findByRole("textbox", { name: "目标" }, WAIT);
    expect(targetBox.getAttribute("aria-readonly")).toBe("true");
    expect(targetBox.textContent).toContain("EEB 英文 · 临时筛选");
    expect(targetBox.closest(".ant-form-item")!.querySelector(".ant-select")).toBeNull();

    // Full corpus "EEB 英文" IS selectable as reference because target has a non-empty filter
    const dd = await openSelect("参照");
    const fullCorpusOpt = (await within(dd).findByText(/^EEB 英文/, {}, WAIT)).closest(".ant-select-item-option")!;
    expect(fullCorpusOpt.classList.contains("ant-select-item-option-disabled")).toBe(false);

    // Switch to platform profile, pick threshold p < 0.05, then fill 指定词对比 -> submits threshold: "all" and subtitle omits threshold
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("平台口径"));
    const thDd = await openSelect("显著性");
    fireEvent.click(await within(thDd).findByText("p < 0.05（LL ≥ 3.84）", {}, WAIT));
    const itemsField = screen.getByText("指定词对比", { selector: "label" }).closest(".ant-form-item")!;
    fireEvent.mouseDown(itemsField.querySelector(".ant-select-selector")!);
    fireEvent.change(itemsField.querySelector("input")!, { target: { value: "waste water " } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(1), WAIT);
    expect(posts[0]).toMatchObject({ profile: "platform", threshold: "all", items: ["waste", "water"] });

    // Result subtitle for items mode omits threshold even if stored params had threshold: "p05"
    await waitFor(() => expect(document.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    const metaText = document.querySelector(".res-meta")?.textContent ?? "";
    expect(metaText).toContain("指定 2 词");
    expect(metaText).not.toContain("p < 0.05");
  }, SLOW);
});

describe("P13 slice 1 — stoplists, hidden rows & recompute button", () => {
  it("parses stoplist words case-insensitively and toggles hidden rows with preserved ranks and （已删除） label", async () => {
    expect(parseStoplistWords("The, of，AND\nthe  ")).toEqual(["the", "of", "and"]);

    const makeWithStop = (showHidden: boolean): StatResult => ({
      id: "af-stop",
      project_id: "p1",
      method: "frequency",
      params: {
        profile: "antconc",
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
            { key: "the", hidden: true, order: 1, values: { rank: 1, item: "the", freq: 1000 }, search_query: "the", search_scope: { corpus_id: "c-en" } },
            { key: "waste", hidden: false, order: 2, values: { rank: 2, item: "waste", freq: 300 }, search_query: "waste", search_scope: { corpus_id: "c-en" } },
            { key: "water", hidden: false, order: 3, values: { rank: 2, item: "water", freq: 300 }, search_query: "water", search_scope: { corpus_id: "c-en" } },
            { key: "policy", hidden: false, order: 4, values: { rank: 4, item: "policy", freq: 150 }, search_query: "policy", search_scope: { corpus_id: "c-en" } },
          ]
        : [
            { key: "waste", hidden: false, order: 2, values: { rank: 2, item: "waste", freq: 300 }, search_query: "waste", search_scope: { corpus_id: "c-en" } },
            { key: "water", hidden: false, order: 3, values: { rank: 2, item: "water", freq: 300 }, search_query: "water", search_scope: { corpus_id: "c-en" } },
            { key: "policy", hidden: false, order: 4, values: { rank: 4, item: "policy", freq: 150 }, search_query: "policy", search_scope: { corpus_id: "c-en" } },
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

  it("filters platform hidden stopword rows client-side with preserved ranks, selects the right row on scatter click, and plots current page keywords", async () => {
    const platKw: StatResult = {
      id: "pk-stop",
      project_id: "p1",
      method: "keywords",
      params: {
        profile: "platform",
        target: { corpus_id: "c-en" },
        reference: { corpus_id: "c-ref", name: "维基百科英文" },
        unit: "word",
        measure: "ll",
        stoplist: { id: "sl-1", name: "常用词", count: 1, updated_at: "2026-12-08T00:00:00Z" },
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 40000, reference: { tokens: 500000, sentences: 20000, documents: 1000 }, hidden: 1, rows_total: 3, rows_visible: 2 },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "ll", label: "LL", type: "number" },
        { key: "log_ratio", label: "Log Ratio", type: "number" },
      ],
      rows: [
        { key: "the", hidden: true, values: { item: "the", ll: 180, log_ratio: 1.5 }, search_query: '"the"', search_scope: { corpus_id: "c-en" } },
        { key: "waste", hidden: false, values: { item: "waste", ll: 95, log_ratio: 2.4 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } },
        { key: "water", hidden: false, values: { item: "water", ll: 48, log_ratio: 1.1 }, search_query: '"water"', search_scope: { corpus_id: "c-en" } },
      ],
      row_count: 3,
      created_at: "2026-12-08T10:00:00Z",
    };

    const makeAntconcKw = (page: number): StatResult => ({
      id: "ak-paged",
      project_id: "p1",
      method: "keywords",
      params: { profile: "antconc", target: { corpus_id: "c-en" }, reference: { wordlist: "be06", name: "BE06" }, likelihood: "ll4", threshold: "p05_bonf", effect: "dice" },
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
          ? [{ key: "omega", values: { rank: 101, word: "omega", likelihood: 22.5, effect: 0.012 }, search_query: "omega", search_scope: { corpus_id: "c-en" } }]
          : [{ key: "alpha", values: { rank: 1, word: "alpha", likelihood: 150.2, effect: 0.085 }, search_query: "alpha", search_scope: { corpus_id: "c-en" } }],
      row_count: 120,
      paging: { page, page_size: 100, total: 120, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/stats/pk-stop") return json(platKw);
      if (url.pathname === "/api/stats/ak-paged") return json(makeAntconcKw(Number(url.searchParams.get("page") ?? "1")));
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
    const optShown = inst.getOption() as { series: { data: { rowKey: string; name: string }[] }[] };
    expect(optShown.series[0].data.map((d) => d.rowKey)).toEqual(["the", "waste", "water"]);
    (inst as unknown as { trigger: (ev: string, p: unknown) => void }).trigger("click", {
      dataIndex: 0,
      seriesType: "scatter",
      data: optShown.series[0].data[0],
    });
    await waitFor(() => expect(first.container.querySelector("tr.sel")?.textContent).toContain("the"), WAIT);
    first.unmount();

    // AntConc paginated keywords: page 2 scatter uses page 2's rows ("omega")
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
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 2, min_range: 1, stoplist: stopSummary },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 10, hidden: 3, rows_visible: 7 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { rank: 4, item: "waste", freq: 300 }, search_query: "waste", search_scope: { corpus_id: "c-en" } }],
      row_count: 7,
      paging: { page: 1, page_size: 100, total: 7, show_hidden: false },
      created_at: "2026-12-08T10:00:00Z",
    };
    const savedNoStop: StatResult = {
      ...savedWithStop,
      id: "sf-without",
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 7, min_range: 1 },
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
    expect(freqPosts[0]).toMatchObject({ profile: "antconc", min_freq: 7 });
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

  it("disables 按 AntConc 口径重算 on non-convertible platform results and enables recompute with version note on convertible ones", async () => {
    const platWord: StatResult = {
      id: "pf-word",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word", exclude_punct: true, case_sensitive: false, min_freq: 1, top: 200 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401 },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "waste", values: { item: "waste", freq: 300 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      created_at: "2026-12-01T10:00:00Z",
    };
    const platLemma: StatResult = { ...platWord, id: "pf-lemma", params: { ...platWord.params, unit: "lemma" } };
    const recomputed: StatResult = {
      ...platWord,
      id: "af-new",
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1, recomputed_from: "pf-word" },
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1, notes: ["语料已更新，按当前版本重算"] },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "waste", values: { rank: 1, item: "waste", freq: 300 }, search_query: "waste", search_scope: { corpus_id: "c-en" } }],
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    };

    const recomputeCalls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/pf-word/recompute") {
        recomputeCalls.push(url.pathname);
        return json({ id: "j-rec", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-new" } });
      }
      if (url.pathname === "/api/jobs/j-rec") return json({ id: "j-rec", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-new" } });
      if (url.pathname === "/api/stats/pf-word") return json(platWord);
      if (url.pathname === "/api/stats/pf-lemma") return json(platLemma);
      if (url.pathname === "/api/stats/af-new") return json(recomputed);
      return commonGet(url.pathname);
    });

    const first = renderPage("/p/p1/stats?stat=pf-lemma", <Stats />);
    const offBtn = await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT);
    expect(offBtn.hasAttribute("disabled")).toBe(true);
    first.unmount();

    renderPage("/p/p1/stats?stat=pf-word", <Stats />);
    const onBtn = await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT);
    expect(onBtn.hasAttribute("disabled")).toBe(false);
    fireEvent.click(onBtn);
    expect(await screen.findByText("语料已更新，按当前版本重算", {}, WAIT)).toBeTruthy();
    expect(recomputeCalls).toEqual(["/api/stats/pf-word/recompute"]);
  }, SLOW);

  it("displays server error message when recompute returns 422 RECOMPUTE_UNSUPPORTED", async () => {
    const platWord: StatResult = {
      id: "pf-gone",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word" },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401 },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "waste", values: { item: "waste", freq: 300 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      created_at: "2026-12-01T10:00:00Z",
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/pf-gone/recompute") {
        return apiErr(422, "RECOMPUTE_UNSUPPORTED", "目标语料已删除");
      }
      if (url.pathname === "/api/stats/pf-gone") return json(platWord);
      return commonGet(url.pathname);
    });

    renderPage("/p/p1/stats?stat=pf-gone", <Stats />);
    fireEvent.click(await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT));
    expect(await screen.findByText("目标语料已删除", {}, WAIT)).toBeTruthy();
  }, SLOW);

  it("issues a fresh POST every time recompute is clicked across leaving and re-entering the stats page", async () => {
    const platWord: StatResult = {
      id: "pf-repeat",
      project_id: "p1",
      method: "frequency",
      params: { scope: { corpus_id: "c-en" }, unit: "word", exclude_punct: true, case_sensitive: false, min_freq: 1, top: 200 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401 },
      columns: [{ key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { item: "waste", freq: 300 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      created_at: "2026-12-01T10:00:00Z",
    };
    const makeRecomputed = (n: number): StatResult => ({
      ...platWord,
      id: `af-rec-${n}`,
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1, recomputed_from: "pf-repeat" },
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1, notes: [`第 ${n} 次重算结果`] },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { rank: 1, item: "waste", freq: 300 + n }, search_query: "waste", search_scope: { corpus_id: "c-en" } }],
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    });

    let postCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/pf-repeat/recompute") {
        postCount += 1;
        return json({ id: `j-rep-${postCount}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: `af-rec-${postCount}` } });
      }
      if (url.pathname.startsWith("/api/jobs/j-rep-")) {
        const n = Number(url.pathname.split("-").pop());
        return json({ id: `j-rep-${n}`, kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: `af-rec-${n}` } });
      }
      if (url.pathname === "/api/stats/pf-repeat") return json(platWord);
      if (url.pathname.startsWith("/api/stats/af-rec-")) return json(makeRecomputed(Number(url.pathname.split("-").pop())));
      return commonGet(url.pathname);
    });

    // Share one QueryClient across unmount (leaving stats page) and remount (returning to stats page)
    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const firstVisit = renderPage("/p/p1/stats?stat=pf-repeat", <Stats />, "/p/:projectId/stats", sharedClient);
    fireEvent.click(await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT));
    expect(await screen.findByText("第 1 次重算结果", {}, WAIT)).toBeTruthy();
    expect(postCount).toBe(1);
    firstVisit.unmount();

    const secondVisit = renderPage("/p/p1/stats?stat=pf-repeat", <Stats />, "/p/:projectId/stats", sharedClient);
    fireEvent.click(await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT));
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
      params: { profile: "platform", scope: { corpus_id: "c-en" }, unit: "word", exclude_punct: true, case_sensitive: false, min_freq: 1, top: 200 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401 },
      columns: [{ key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "waste", values: { item: "waste", freq: 300 }, search_query: '"waste"', search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    fireEvent.click(submitBtn());
    await waitFor(() => expect(oView.container.querySelector(".stat-tbl")?.textContent).toContain("waste"), WAIT);
    oView.unmount();

    // Viewer: no PinButton, can still recompute, NEVER sees delete on owner's result, STILL sees delete on own historical result
    role = "viewer";
    const vView = renderPage("/p/p1/stats?stat=s-owner", <Stats />);
    const recomputeBtn = await screen.findByText("按 AntConc 口径重算", { selector: "button" }, WAIT);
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
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "freq_unique_word", values: { rank: 1, item: "freq_unique_word", freq: 99 }, search_query: "freq_unique_word", search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

    // 1) Submit on 频次, immediately switch to 关键词 BEFORE POST responds, then resolve POST
    fireEvent.click(submitBtn());
    clickTab("关键词");
    await screen.findByRole("textbox", { name: "目标" }, WAIT);
    post1.resolve(json({ id: "j-tab", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st-freq-only" } }));

    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByText("freq_unique_word")).toBeNull();
    expect(screen.getByText("选择参数后点击计算（当前为 AntConc 口径）")).toBeTruthy();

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
        profile: "antconc",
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

    // 2) Re-open kw-sub-2 (target has filter on c-en), then re-pick the SAME corpus c-en in top breadcrumb -> clears filter
    shellStore.scope = { corpus_id: "c-en" };
    renderPage("/p/p1/stats?stat=kw-sub-2", <Stats />);
    await screen.findByText(/下没有关键词/, {}, WAIT);
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect((await screen.findByRole("textbox", { name: "目标" }, WAIT)).textContent).toBe("EEB 英文 · 临时筛选");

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
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "the", values: { rank: 1, item: "the", freq: 100 }, search_query: "the", search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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

  it("preserves original platform result on recompute 409 ANTCONC_INDEX_PENDING/FAILED, shows progress or rebuild action, and recomputes once ready", async () => {
    const platWord: StatResult = {
      id: "pf-idx",
      project_id: "p1",
      created_by: OWNER.id,
      method: "frequency",
      params: { profile: "platform", scope: { corpus_id: "c-en" }, unit: "word", exclude_punct: true, case_sensitive: false, min_freq: 1, top: 200 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401 },
      columns: [{ key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "orig_plat_word", values: { item: "orig_plat_word", freq: 300 }, search_query: '"orig_plat_word"', search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      created_at: "2026-12-01T10:00:00Z",
    };
    const acDone: StatResult = {
      ...platWord,
      id: "af-idx-done",
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 1, min_range: 1, recomputed_from: "pf-idx" },
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "new_antconc_word", values: { rank: 1, item: "new_antconc_word", freq: 300 }, search_query: "new_antconc_word", search_scope: { corpus_id: "c-en" } }],
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
    };

    let indexState: "missing" | "building" | "ready" | "failed" = "missing";
    let role: Role = "owner";
    let recomputePosts = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/pf-idx/recompute") {
        recomputePosts += 1;
        if (indexState === "missing") {
          indexState = "building";
          return apiErr(409, "ANTCONC_INDEX_PENDING", "正在为该语料生成 AntConc 词序列，请稍候。");
        }
        if (indexState === "failed") {
          return apiErr(409, "ANTCONC_INDEX_FAILED", "该语料的 AntConc 词序列生成失败");
        }
        return json({ id: "j-rec-ok", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-idx-done" } });
      }
      if (url.pathname === "/api/jobs/j-rec-ok") {
        return json({ id: "j-rec-ok", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "af-idx-done" } });
      }
      if (url.pathname === "/api/stats/pf-idx") return json(platWord);
      if (url.pathname === "/api/stats/af-idx-done") return json(acDone);
      const list = baseCorpora.map((c) =>
        c.id === "c-en"
          ? {
              ...c,
              antconc_index:
                indexState === "missing"
                  ? undefined
                  : indexState === "building"
                    ? { state: "building" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: { done: 12, total: 50, unit: "篇" }, error: null }
                    : indexState === "failed"
                      ? { state: "failed" as const, version: null, tokens: null, documents: null, built_at: null, updating: false, progress: null, error: "磁盘空间不足" }
                      : { state: "ready" as const, version: "ac1", tokens: 35401, documents: 50, built_at: "2026-12-08T00:00:00Z", updating: false, progress: null, error: null },
            }
          : c,
      );
      return commonGet(url.pathname, { role, corpora: list });
    });

    const { container, client, unmount } = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("orig_plat_word"), WAIT);

    // 1) Click recompute -> 409 triggers corpora refresh -> building banner shows AND original platform result stays on screen
    fireEvent.click(screen.getByText("按 AntConc 口径重算", { selector: "button" }));
    expect(await screen.findByText(/「EEB 英文」正在生成 AntConc 口径索引（12 \/ 50 篇），完成后可计算/, {}, WAIT)).toBeTruthy();
    expect(container.querySelector(".stat-tbl")?.textContent).toContain("orig_plat_word");
    expect(screen.getByText("按 AntConc 口径重算", { selector: "button" }).hasAttribute("disabled")).toBe(true);

    // 2) Poll reaches ready -> banner clears, recompute button re-enables, clicking it produces the new AntConc result
    indexState = "ready";
    await client.invalidateQueries({ queryKey: ["corpora", "p1"] });
    await waitFor(() => expect(screen.getByText("按 AntConc 口径重算", { selector: "button" }).hasAttribute("disabled")).toBe(false), WAIT);
    expect(screen.queryByText(/正在生成 AntConc 口径索引/)).toBeNull();
    fireEvent.click(screen.getByText("按 AntConc 口径重算", { selector: "button" }));
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("new_antconc_word"), WAIT);
    expect(recomputePosts).toBe(2);
    unmount();

    // 3) Recompute hitting ANTCONC_INDEX_FAILED keeps original result and shows role-aware 重建索引 action
    indexState = "failed";
    role = "owner";
    const failOwner = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(failOwner.container.querySelector(".stat-tbl")?.textContent).toContain("orig_plat_word"), WAIT);
    fireEvent.click(screen.getByText("按 AntConc 口径重算", { selector: "button" }));
    expect(await screen.findByText(/「EEB 英文」的 AntConc 口径索引生成失败：磁盘空间不足/, {}, WAIT)).toBeTruthy();
    expect(failOwner.container.querySelector(".stat-tbl")?.textContent).toContain("orig_plat_word");
    expect(screen.getByText("重建索引", { selector: "button" })).toBeTruthy();
    failOwner.unmount();

    role = "viewer";
    const failViewer = renderPage("/p/p1/stats?stat=pf-idx", <Stats />);
    await waitFor(() => expect(failViewer.container.querySelector(".stat-tbl")?.textContent).toContain("orig_plat_word"), WAIT);
    fireEvent.click(screen.getByText("按 AntConc 口径重算", { selector: "button" }));
    expect(await screen.findByText(/「EEB 英文」的 AntConc 口径索引生成失败：磁盘空间不足/, {}, WAIT)).toBeTruthy();
    expect(screen.getByText("请联系项目编辑者重建索引")).toBeTruthy();
    failViewer.unmount();
  }, SLOW);
});

describe("P13 round-3 review regressions — simplified snapshot rule, fast off-page notifications & B37", () => {
  it("keeps new platform defaults when switching profile while an AntConc keyword job is running", async () => {
    let jobDone = false;
    const acKwDone: StatResult = {
      id: "kw-ac-done",
      project_id: "p1",
      created_by: OWNER.id,
      method: "keywords",
      params: {
        profile: "antconc",
        target: { corpus_id: "c-en" },
        reference: { corpus_id: "c-zh", name: "鲁迅原作" },
        likelihood: "ll4",
        threshold: "p05_bonf",
        effect: "dice",
        min_freq: 1,
        min_range: 1,
      },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { target_tokens: 35401, target_types: 2877, target_docs: 50, ref_tokens: 25000, ref_types: 3000, ref_docs: 20, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 2877, critical: 19.654, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "word", label: "词", type: "string" }, { key: "likelihood", label: "LL", type: "number" }, { key: "effect", label: "Dice", type: "number" }],
      rows: [{ key: "policy", values: { rank: 1, word: "policy", likelihood: 22.4, effect: 0.012 }, search_query: "policy", search_scope: { corpus_id: "c-en" } }],
      row_count: 1,
      paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
      created_at: "2026-12-09T06:00:00Z",
    };

    const posts: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://x");
      if ((init?.method ?? "GET") === "POST" && url.pathname === "/api/stats/keywords") {
        posts.push(JSON.parse(String(init?.body)));
        return json({ id: `j-prof-${posts.length}`, kind: "stats", state: "running", progress: { done: 0, total: 10 }, result: null });
      }
      if (url.pathname === "/api/jobs/j-prof-1") {
        return json(
          jobDone
            ? { id: "j-prof-1", kind: "stats", state: "succeeded", progress: { done: 10, total: 10 }, result: { stat_id: "kw-ac-done" } }
            : { id: "j-prof-1", kind: "stats", state: "running", progress: { done: 4, total: 10 }, result: null },
        );
      }
      if (url.pathname === "/api/jobs/j-prof-2") {
        return json({ id: "j-prof-2", kind: "stats", state: "running", progress: { done: 1, total: 10 }, result: null });
      }
      if (url.pathname === "/api/stats/kw-ac-done") return json(acKwDone);
      return commonGet(url.pathname);
    });

    const { container, client } = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    clickTab("关键词");
    const refDd = await openSelect("参照");
    fireEvent.click(await within(refDd).findByText(/鲁迅原作/, {}, WAIT));

    // Submit AntConc keywords (min_freq=1, likelihood=ll4, threshold=p05_bonf)
    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(1), WAIT);
    expect(posts[0]).toMatchObject({ profile: "antconc", min_freq: 1, likelihood: "ll4", threshold: "p05_bonf" });

    // While j-prof-1 is still running, switch to 平台口径 -> UI switches untouched defaults to 3 / 二项式 LL / 全部显示
    fireEvent.click(within(document.querySelector<HTMLElement>(".profile-bar")!).getByText("平台口径"));
    const minFreqInput = () =>
      screen.getByText("最低频次", { selector: "label" }).closest(".ant-form-item")!.querySelector<HTMLInputElement>("input")!;
    await waitFor(() => expect(minFreqInput().value).toBe("3"), WAIT);
    expect(screen.getByText("似然公式", { selector: "label" }).closest(".ant-form-item")?.textContent).toContain("二项式 LL");
    expect(screen.getByText("显著性", { selector: "label" }).closest(".ant-form-item")?.textContent).toContain("全部显示");

    // Let j-prof-1 finish -> result renders in ResultView, form is NOT overwritten by the finished AntConc result
    jobDone = true;
    await client.invalidateQueries({ queryKey: ["job", "j-prof-1"] });
    await waitFor(() => expect(container.querySelector(".stat-tbl")?.textContent).toContain("policy"), WAIT);

    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    expect(minFreqInput().value).toBe("3");
    expect(screen.getByText("似然公式", { selector: "label" }).closest(".ant-form-item")?.textContent).toContain("二项式 LL");
    expect(screen.getByText("显著性", { selector: "label" }).closest(".ant-form-item")?.textContent).toContain("全部显示");

    fireEvent.click(submitBtn());
    await waitFor(() => expect(posts.length).toBe(2), WAIT);
    expect(posts[1]).toMatchObject({
      profile: "platform",
      min_freq: 3,
      likelihood: "ll2",
      threshold: "all",
    });
  }, SLOW);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
      { label: "A", scope: { corpus_id: "c-en" }, query: "big" },
      { label: "B", scope: { corpus_id: "c-en" }, query: "large" },
    ]);
  }, SLOW);

  it("restores both summary and next submitted parameters when reopening the same historical result from drawer", async () => {
    const savedKw: StatResult = {
      id: "kw-reopen",
      project_id: "p1",
      created_by: OWNER.id,
      method: "keywords",
      params: {
        profile: "antconc",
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
      rows: [{ key: "waste", values: { rank: 1, word: "waste", likelihood: 25.1, effect: 0.015 }, search_query: "waste", search_scope: { corpus_id: "c-en" } }],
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
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 7, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "fast_word", values: { rank: 1, item: "fast_word", freq: 55 }, search_query: "fast_word", search_scope: { corpus_id: "c-en" } }],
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

    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: 23, min_range: 1 },
      scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
      index_version: "v1",
      totals: { tokens: 35401, types: 2877, ttr: 0.0813, docs: 50, rows_total: 997, hidden: 0, rows_visible: 997 },
      columns: [{ key: "rank", label: "名次", type: "number" }, { key: "item", label: "词", type: "string" }, { key: "freq", label: "频次", type: "number" }],
      rows: [{ key: "alpha_b37", values: { rank: 1, item: "alpha_b37", freq: 120 }, search_query: "alpha_b37", search_scope: { corpus_id: "c-en" } }],
      row_count: 997,
      paging: { page: 1, page_size: 100, total: 997, show_hidden: false },
      created_at: "2026-12-09T06:10:00Z",
    };
    const viewerFreq2: StatResult = {
      ...viewerFreq1,
      id: "s-b37-2",
      row_count: 412,
      rows: [{ key: "beta_b37", values: { rank: 1, item: "beta_b37", freq: 88 }, search_query: "beta_b37", search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
    expect(screen.getByText("选择参数后点击计算（当前为 AntConc 口径）")).toBeTruthy();
  }, SLOW);
});

describe("P13 round-4 review regressions — single shownStatId per method across link re-click, re-entry, completion & delete", () => {
  function makeReviewStat(id: string, minimum: number): StatResult {
    return {
      id,
      project_id: "p1",
      created_by: VIEWER.id,
      method: "frequency",
      params: { profile: "antconc", scope: { corpus_id: "c-en" }, min_freq: minimum, min_range: 1 },
      scope: { corpus_id: "c-en", name: "EEB 英文", subcorpus_id: null },
      index_version: "v1",
      totals: { tokens: 100, types: 2, docs: 5, rows_total: 1, rows_visible: 1, hidden: 0 },
      columns: [
        { key: "rank", label: "名次", type: "number" },
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: id, values: { rank: 1, item: id, freq: 52 }, search_query: id, search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    expect(screen.getByText("选择参数后点击计算（当前为 AntConc 口径）")).toBeTruthy();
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
        profile: "antconc",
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
      rows: [{ key: "waste", values: { rank: 1, word: "waste", likelihood: 42.1, effect: 0.015 }, search_query: "waste", search_scope: { corpus_id: "c-en" } }],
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
      if (path === "/api/projects/p2") return json({ id: "p2", name: "乙项目", role: "owner", stat_profile: "antconc" });
      return commonGet(path.replace("/projects/p2/", "/projects/p1/"), { stats: [earlier, later] });
    });

    const first = renderPage("/p/p1/stats", <Stats />);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    await reviewOpenEarlier();
    fireEvent.click(screen.getByText("调整参数", { selector: "button" }));
    fireEvent.change(reviewMin(), { target: { value: "19" } });
    first.unmount();

    // Project B has its own independent empty state
    const second = renderPage("/p/p2/stats", <Stats />, undefined, first.client);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
    expect(reviewTable()).toBeUndefined();
    expect(reviewMin().value).toBe("1");

    // Edit in new session, then switch ["me"] directly to another user (VIEWER) -> also clears previous user's state
    fireEvent.change(reviewMin(), { target: { value: "31" } });
    relogged.unmount();
    first.client.setQueryData(["me"], VIEWER);
    renderPage("/p/p1/stats", <Stats />, undefined, first.client);
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
      await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);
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
        expect(screen.getByText("选择参数后点击计算（当前为 AntConc 口径）")).toBeTruthy();
      }
    },
    SLOW,
  );

  it("R5-5: awaited pending job survives QueryClient cache garbage collection while away and displays its result on return", async () => {
    const api = reviewApi(false);
    const { client } = reviewRoute();
    client.setQueryDefaults(["job"], { gcTime: 500 });
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
    await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", {}, WAIT);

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
