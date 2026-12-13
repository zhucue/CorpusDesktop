import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchDefinition, StatResult } from "../src/api";

const shell = {
  projectId: "p1",
  scope: { corpus_id: "c1" } as { corpus_id: string },
  setScope: () => {},
  scopeInfo: { corpus: null, subcorpus: null, name: "UD 英文" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null,
  setOpenSaved: () => {},
  setAssistantContext: () => {},
  openPalette: () => {},
  openKeys: () => {},
};
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell }));
vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock("../src/components/global/MethodAppendix", () => ({ MethodAppendix: () => null }));

import Stats, { paramLine } from "../src/features/stats/Stats";
import { sideOf } from "../src/features/stats/P10Results";
import { columnLabel } from "../src/features/stats/StatTable";
import { readSearch } from "../src/features/search/links";

const WAIT = { timeout: 10_000 };

/** Methods beyond the six common ones: picked from 更多方法 ▾, then shown as the open tab.
 *  Role queries are scoped to the menu and the tab row: a page-wide one costs seconds in jsdom. */
async function openMethod(name: RegExp | string) {
  fireEvent.click(await screen.findByText("更多方法", {}, WAIT));
  const menu = await waitFor(() => {
    const m = [...document.querySelectorAll<HTMLElement>(".ant-dropdown-menu")].find((x) => x.textContent?.includes("文本指标"));
    if (!m) throw new Error("更多方法 menu not open");
    return m;
  }, WAIT);
  fireEvent.click(within(menu).getByRole("menuitem", { name }));
  const tabs = document.querySelector<HTMLElement>(".tools [role=tablist]")!;
  await waitFor(() => expect(within(tabs).getByRole("tab", { name, selected: true })).toBeTruthy(), WAIT);
}
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const corpora = [
  { id: "c1", name: "UD 英文", language: "en", parallel: false, status: "ready", stats: { tokens: 1000, sentences: 50, documents: 3 }, index_version: 3 },
  { id: "c2", name: "学习者中文", language: "zh", parallel: false, status: "ready", stats: { tokens: 2000, sentences: 80, documents: 4 }, index_version: 1 },
];
const vocabLists = [
  { id: "ngsl", project_id: null, name: "NGSL 1.2", language: "en", levels: ["1", "2", "3"], source: "NGSL", license: "CC BY-SA 4.0", entries: 2801, created_at: "2026-11-01T00:00:00Z" },
  { id: "hsk", project_id: "p1", name: "HSK 3.0", language: "zh", levels: ["1", "2"], source: null, license: null, entries: 500, created_at: "2026-11-02T00:00:00Z" },
];

const base = {
  project_id: "p1",
  scope: { corpus_id: "c1", subcorpus_id: null, name: "UD 英文" },
  index_version: 3,
  totals: { tokens: 1000, sentences: 50, documents: 3 },
  created_at: "2026-11-06T00:00:00Z",
};

type Call = { method: string; path: string; body: unknown };

function mockFetch(handle: (method: string, path: string, body: unknown) => unknown) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = raw instanceof FormData ? raw : raw ? JSON.parse(String(raw)) : undefined;
    calls.push({ method, path: url.pathname, body });
    const out = handle(method, url.pathname, body);
    return out instanceof Response ? out : json(out ?? {});
  });
  return calls;
}

function defaults(path: string): unknown {
  if (path === "/api/corpora") return { items: corpora, total: corpora.length };
  if (path === "/api/projects/p1") return { id: "p1", name: "P", role: "owner" };
  if (path === "/api/projects/p1/subcorpora") return { items: [], total: 0 };
  if (path === "/api/projects/p1/layers") return [{ id: "L1", kind: "dep", status: "ready", corpus_id: "c2", name: "依存预标" }];
  if (path === "/api/projects/p1/vocab-lists") return vocabLists;
  if (/^\/api\/corpora\/c\d\/metadata-fields$/.test(path))
    return [
      { field: "year", type: "number" },
      { field: "genre", type: "string", values: ["news", "fiction"] },
    ];
  return {};
}

const queued = { id: "j1", kind: "stats", state: "queued", progress: { done: 0, total: 0 }, result: null };

function SearchProbe() {
  const p = new URLSearchParams(useLocation().search);
  return (
    <div>
      <span data-testid="search">{JSON.stringify(readSearch(p).definition)}</span>
      <span data-testid="kind">{p.get("kind")}</span>
    </div>
  );
}
/** The search the page was opened with. */
const opened = () => JSON.parse(screen.getByTestId("search").textContent!) as SearchDefinition;

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/p/:projectId/stats" element={<Stats />} />
            <Route path="/p/:projectId/search" element={<SearchProbe />} />
            <Route path="/p/:projectId/annotate" element={<SearchProbe />} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

async function pick(label: string, option: string, root: HTMLElement = document.body) {
  const item = within(root).getByText(label, { selector: "label" }).closest(".ant-form-item") as HTMLElement;
  fireEvent.mouseDown(item.querySelector(".ant-select-selector")!);
  const opts = await screen.findAllByText(option, { selector: ".ant-select-item-option-content" }, WAIT);
  fireEvent.click(opts[opts.length - 1]);
}

const posted = (calls: Call[], path: string) => calls.find((c) => c.method === "POST" && c.path === path)?.body as Record<string, unknown> | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.scope = { corpus_id: "c1" };
});

describe("文本指标", () => {
  it("posts metrics, group and window", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : defaults(path)));
    renderAt("/p/p1/stats");
    await openMethod(/文本指标/);
    await screen.findByText("STTR 窗口（词）", { selector: "label" }, WAIT);
    await pick("按元数据分组", "体裁");
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/text_metrics")).toBeTruthy(), WAIT);
    const body = posted(calls, "/api/stats/text_metrics")!;
    expect(body).toMatchObject({ project_id: "p1", scope: { corpus_id: "c1" }, group_by: "genre", sttr_window: 1000 });
    expect(body.metrics).toEqual(["words", "sentences", "ttr", "sttr", "mtld", "lexical_density", "mean_sentence_length", "mean_dependency_distance", "flesch_reading_ease", "flesch_kincaid_grade"]);
  }, SLOW);

  it("shows documents, the group summary, notes and formula headers", async () => {
    const stat: StatResult = {
      ...base,
      id: "tm1",
      method: "text_metrics",
      params: { scope: { corpus_id: "c1" }, group_by: "genre", sttr_window: 1000 },
      totals: {
        ...base.totals,
        groups: {
          words: [
            { value: "news", documents: 2, mean: 450, sd: 70.71 },
            { value: "（无）", documents: 1, mean: 80, sd: null },
          ],
          ttr: [
            { value: "news", documents: 2, mean: 0.5, sd: 0.05 },
            { value: "（无）", documents: 1, mean: 0.6, sd: null },
          ],
          mtld: [
            { value: "news", documents: 2, mean: 70, sd: 4.2 },
            { value: "（无）", documents: 0, mean: null, sd: null },
          ],
        },
        notes: ["1 篇词数 < 100，STTR、MTLD 为空"],
      },
      columns: [
        { key: "title", label: "标题", type: "string" },
        { key: "group", label: "genre", type: "string" },
        { key: "words", label: "词数（不含标点）", type: "number" },
        { key: "ttr", label: "TTR", type: "number" },
        { key: "mtld", label: "MTLD", type: "number" },
      ],
      rows: [
        { key: "d1", values: { title: "Doc 1", group: "news", words: 500, ttr: 0.45, mtld: 67 }, search: null },
        { key: "d2", values: { title: "Doc 2", group: "news", words: 400, ttr: 0.55, mtld: 73 }, search: null },
        { key: "d3", values: { title: "Doc 3", group: "（无）", words: 80, ttr: 0.6, mtld: null }, search: null },
      ],
      row_count: 3,
    };
    mockFetch((_m, path) => (path === "/api/stats/tm1" ? stat : defaults(path)));
    const { container } = renderAt("/p/p1/stats?stat=tm1");
    expect(await screen.findByText("Doc 1", {}, WAIT)).toBeTruthy();
    expect(screen.getByText("1 篇词数 < 100，STTR、MTLD 为空")).toBeTruthy();
    const summary = screen.getByRole("table", { name: "分组汇总" });
    const cells = [...summary.querySelectorAll("tbody td")].map((c) => c.textContent);
    expect(cells).toContain("0.5000 ± 0.0500");
    expect(cells).toContain("70.00 ± 4.20");
    expect(screen.getByText(/STTR 窗口 1,000 词/)).toBeTruthy();
    const tips = Array.from(container.querySelectorAll("th .col-tip")).map((x) => x.textContent);
    expect(tips).toContain("TTR");
    expect(tips).toContain("MTLD");
    // per-document rows have no example link
    expect(container.querySelector(".stat-tbl .numlink")).toBeNull();
    expect(screen.getByText(/箱线图 · TTR/)).toBeTruthy();

    // 导出图表 draws the metric chosen for the chart
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "图表指标" }));
    fireEvent.click(await screen.findByText("MTLD", { selector: ".ant-select-item-option-content" }, WAIT));
    expect(await screen.findByText(/箱线图 · MTLD/, {}, WAIT)).toBeTruthy();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    fireEvent.click(within(container.querySelector("header")!).getByText("导出图表"));
    fireEvent.click(await screen.findByText("SVG", {}, WAIT));
    expect(await screen.findByText(/^建议图题：按体裁分组的 MTLD/, {}, WAIT)).toBeTruthy();
  }, SLOW);
});

describe("词汇等级", () => {
  it("names the group column by its field's Chinese name", () => {
    const stat = { method: "vocab_profile", params: { by: "period" } } as unknown as StatResult;
    expect(columnLabel(stat, { key: "item", label: "period", type: "string" })).toBe("时期");
    expect(columnLabel(stat, { key: "item", label: "文档", type: "string" })).toBe("文档");
  });

  it("defaults to a list in the corpus language and posts list and by", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : defaults(path)));
    renderAt("/p/p1/stats");
    await openMethod(/词汇等级/);
    await screen.findByText("NGSL 1.2（内置） · 英语", {}, WAIT);
    await pick("按", "每篇");
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/vocab_profile")).toBeTruthy(), WAIT);
    expect(posted(calls, "/api/stats/vocab_profile")).toMatchObject({ scope: { corpus_id: "c1" }, list_id: "ngsl", by: "document" });
  }, SLOW);

  it("管理词表 lists, uploads and deletes project lists", async () => {
    const calls = mockFetch((m, path) => {
      if (m === "POST" && path === "/api/projects/p1/vocab-lists") return { ...vocabLists[1], id: "new", name: "AWL" };
      if (m === "DELETE") return new Response(null, { status: 204 });
      return defaults(path);
    });
    renderAt("/p/p1/stats");
    await openMethod(/词汇等级/);
    fireEvent.click(await screen.findByRole("button", { name: /管理词表/ }, WAIT));
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    expect(await within(dialog).findByText("NGSL · CC BY-SA 4.0", {}, WAIT)).toBeTruthy();
    expect(within(dialog).getByText("2,801")).toBeTruthy();
    // the built-in list cannot be deleted
    expect(within(dialog).queryByRole("button", { name: "删除 NGSL 1.2" })).toBeNull();

    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "AWL" } });
    const file = new File(["analyse,1\nconcept,1\n"], "awl.csv", { type: "text/csv" });
    fireEvent.change(within(dialog).getByLabelText("词表文件"), { target: { files: [file] } });
    fireEvent.click(within(dialog).getByRole("button", { name: /上传/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/api/projects/p1/vocab-lists")).toBe(true), WAIT);
    const form = calls.find((c) => c.method === "POST" && c.path === "/api/projects/p1/vocab-lists")!.body as FormData;
    expect(form.get("name")).toBe("AWL");
    expect(form.get("language")).toBe("zh");
    expect((form.get("file") as File).name).toBe("awl.csv");

    fireEvent.click(within(dialog).getByRole("button", { name: "删除 HSK 3.0" }));
    fireEvent.click(await screen.findByRole("button", { name: /^删.?除$/ }, WAIT));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/vocab-lists/hsk")).toBe(true), WAIT);
  }, SLOW);

  it("level rows go back to the search; the off-list row is kept", async () => {
    const stat: StatResult = {
      ...base,
      id: "vp1",
      method: "vocab_profile",
      params: { scope: { corpus_id: "c1" }, list_id: "ngsl", by: "corpus" },
      totals: { ...base.totals, words: 1000, levels: ["1", "2", "表外"], off_list: [{ item: "zyx", freq: 7, search_query: '"zyx"' }] },
      columns: [
        { key: "level", label: "等级", type: "string" },
        { key: "tokens", label: "词次", type: "number" },
        { key: "types", label: "词种", type: "number" },
        { key: "coverage", label: "词次覆盖率 %", type: "number" },
      ],
      rows: [
        { key: "1", values: { level: "1", tokens: 700, types: 300, coverage: 70 }, search: { query: "{lemma=the|be}", scope: { corpus_id: "c1" } } },
        { key: "2", values: { level: "2", tokens: 200, types: 150, coverage: 20 }, search: null },
        { key: "表外", values: { level: "表外", tokens: 100, types: 90, coverage: 10 }, search: null },
      ],
      row_count: 3,
    };
    mockFetch((_m, path) => (path === "/api/stats/vp1" ? stat : defaults(path)));
    renderAt("/p/p1/stats?stat=vp1");
    expect((await screen.findAllByText("表外", {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.getByText("等级覆盖率 · 词次 %")).toBeTruthy();
    fireEvent.click(within(screen.getByLabelText("表外词")).getByRole("button", { name: "7" }));
    expect(opened()).toMatchObject({ query: '"zyx"', scope: { corpus_id: "c1" } });
  }, SLOW);

  it("level rows go back to the search", async () => {
    const stat: StatResult = {
      ...base,
      id: "vp0",
      method: "vocab_profile",
      params: { scope: { corpus_id: "c1" }, list_id: "ngsl", by: "corpus" },
      totals: { ...base.totals, levels: ["1", "表外"] },
      columns: [
        { key: "level", label: "等级", type: "string" },
        { key: "tokens", label: "词次", type: "number" },
        { key: "coverage", label: "词次覆盖率 %", type: "number" },
      ],
      rows: [{ key: "1", values: { level: "1", tokens: 700, coverage: 70 }, search: { query: '"the"|"be"', scope: { corpus_id: "c1" } } }],
      row_count: 1,
    };
    mockFetch((_m, path) => (path === "/api/stats/vp0" ? stat : defaults(path)));
    renderAt("/p/p1/stats?stat=vp0");
    fireEvent.click(await screen.findByRole("button", { name: "700" }, WAIT));
    expect(opened().query).toBe('"the"|"be"');
  }, SLOW);

  // A saved result can name a list the project has since deleted.
  const gone = "04a66280-a60f-43f4-9f00-000000000000";
  const goneStat = (vocab_list?: object): StatResult => ({
    ...base,
    id: "vp9",
    method: "vocab_profile",
    params: { scope: { corpus_id: "c1" }, list_id: gone, by: "corpus", ...(vocab_list ? { vocab_list } : {}) },
    totals: { ...base.totals, levels: ["1", "表外"] },
    columns: [
      { key: "level", label: "等级", type: "string" },
      { key: "tokens", label: "词次", type: "number" },
    ],
    rows: [{ key: "1", values: { level: "1", tokens: 700 }, search: null }],
    row_count: 1,
  });
  const leaksGone = () => (document.body.textContent ?? "").includes(gone) || document.querySelectorAll(`[title*="${gone.slice(0, 8)}"]`).length > 0;
  const listField = () => screen.getByText("词表", { selector: "label" }).closest(".ant-form-item") as HTMLElement;
  /** Opens the 词表 menu; returns its options once the existing lists are in it. */
  async function openListMenu() {
    fireEvent.mouseDown(listField().querySelector(".ant-select-selector")!);
    const first = (await screen.findAllByText("NGSL 1.2（内置） · 英语", { selector: ".ant-select-item-option-content" }, WAIT)).at(-1)!;
    return Array.from(first.closest(".ant-select-item-option")!.parentElement!.querySelectorAll(".ant-select-item-option"));
  }

  it("a deleted list shows its saved name, collapsed and open never its id; 计算 asks for an existing list", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : path === "/api/stats/vp9" ? goneStat({ id: gone, name: "旧词表", language: "en", builtin: false }) : defaults(path)));
    renderAt("/p/p1/stats?stat=vp9");
    expect(await screen.findByText("旧词表 · 英语", { selector: ".ant-select-selection-item" }, WAIT)).toBeTruthy();
    // the menu offers the existing lists only
    const opts = await openListMenu();
    expect(opts.map((o) => o.textContent)).toEqual(["NGSL 1.2（内置） · 英语", "HSK 3.0 · 中文"]);
    expect(opts.map((o) => o.getAttribute("title"))).toEqual(["NGSL 1.2（内置） · 英语", "HSK 3.0 · 中文"]);
    expect(leaksGone()).toBe(false);
    fireEvent.keyDown(listField().querySelector("input")!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    expect(await screen.findByText("词表「旧词表」已删除，请另选词表", {}, WAIT)).toBeTruthy();
    expect(posted(calls, "/api/stats/vocab_profile")).toBeUndefined();
    await pick("词表", "NGSL 1.2（内置） · 英语");
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/vocab_profile")).toMatchObject({ list_id: "ngsl" }), WAIT);
  }, SLOW);

  it("an older result without the saved list shows 已删除的词表, never the id", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : path === "/api/stats/vp9" ? goneStat() : defaults(path)));
    renderAt("/p/p1/stats?stat=vp9");
    expect(await screen.findByText("已删除的词表", { selector: ".ant-select-selection-item" }, WAIT)).toBeTruthy();
    await openListMenu();
    expect(leaksGone()).toBe(false);
    fireEvent.keyDown(listField().querySelector("input")!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    expect(await screen.findByText("该词表已删除，请另选词表", {}, WAIT)).toBeTruthy();
    expect(posted(calls, "/api/stats/vocab_profile")).toBeUndefined();
  }, SLOW);

  it("by document: a coverage column per level", async () => {
    const stat: StatResult = {
      ...base,
      id: "vp2",
      method: "vocab_profile",
      params: { scope: { corpus_id: "c1" }, list_id: "ngsl", by: "document" },
      totals: { ...base.totals, levels: ["1", "2", "表外"] },
      columns: [
        { key: "item", label: "文档", type: "string" },
        { key: "words", label: "词数", type: "number" },
        { key: "level_1", label: "1 %", type: "number" },
        { key: "level_2", label: "2 %", type: "number" },
        { key: "off_list", label: "表外 %", type: "number" },
      ],
      rows: [{ key: "d1", values: { item: "Doc 1", words: 300, level_1: 80.5, level_2: 12, off_list: 7.5 }, search: null }],
      row_count: 1,
    };
    mockFetch((_m, path) => (path === "/api/stats/vp2" ? stat : defaults(path)));
    const { container } = renderAt("/p/p1/stats?stat=vp2");
    expect(await screen.findByText("80.50", {}, WAIT)).toBeTruthy();
    expect(screen.getByText("表外 %")).toBeTruthy();
    // the result's meta line (the folded parameter line says it too)
    expect(within(container.querySelector<HTMLElement>(".res-basis")!).getByText(/按每篇/)).toBeTruthy();
  }, SLOW);
});

describe("对比", () => {
  it("posts 2 items, called by their queries, with their searches; 两组比较 only for two items", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : defaults(path)));
    renderAt("/p/p1/stats");
    await openMethod("对比");
    fireEvent.change(await screen.findByLabelText("第 1 项查询式", {}, WAIT), { target: { value: "big" } });
    fireEvent.change(screen.getByLabelText("第 2 项查询式"), { target: { value: "large" } });
    await pick("检验", "两组比较");
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/compare")).toBeTruthy(), WAIT);
    expect(posted(calls, "/api/stats/compare")).toEqual({
      project_id: "p1",
      items: [
        { label: "big", search: { definition: { scope: { corpus_id: "c1" }, query: "big" } } },
        { label: "large", search: { definition: { scope: { corpus_id: "c1" }, query: "large" } } },
      ],
      by: null,
      test: "groups",
    });

    // a third item turns the two-item test off
    fireEvent.click(screen.getByRole("button", { name: /添加一项/ }));
    expect(await screen.findByLabelText("第 3 项查询式", {}, WAIT)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("无", { selector: ".ant-select-selection-item" })).toBeTruthy(), WAIT);
    fireEvent.mouseDown(screen.getByText("检验", { selector: "label" }).closest(".ant-form-item")!.querySelector(".ant-select-selector")!);
    const off = async (label: string) => {
      const option = (await screen.findAllByText(label, { selector: ".ant-select-item-option-content" }, WAIT)).at(-1)!.closest(".ant-select-item-option")!;
      return [option.classList.contains("ant-select-item-option-disabled"), option.getAttribute("title")];
    };
    expect(await off("两组比较")).toEqual([true, "恰好两项时可用"]);
    expect(await off("秩相关 Spearman")).toEqual([true, "先在「按字段」选一个数值字段"]);
  }, SLOW);

  it("shows how the two items differ and the test the system chose (contracts/p15-b.md §2.4, §6.1)", async () => {
    const search = (query: string) => ({ definition: { query, scope: { corpus_id: "c1" }, match: "word" as const, case_sensitive: false, script_variants: false, no_cross: false } });
    const compare = (id: string, comparison: object, test?: object): StatResult => ({
      ...base,
      id,
      method: "compare",
      params: { items: [{ label: "big", search: search("big") }, { label: "large", search: search("large") }], by: null, test: "groups" },
      totals: { ...base.totals, items: 2, comparison, test } as unknown as StatResult["totals"],
      columns: [
        { key: "label", label: "项", type: "string" },
        { key: "hits", label: "命中", type: "number" },
      ],
      rows: [
        { key: "big", values: { label: "big", hits: 30 }, search: search("big").definition },
        { key: "large", values: { label: "large", hits: 12 }, search: search("large").definition },
      ],
      row_count: 2,
    });
    const overlap = "两组文档有部分重叠，只做描述性对比";
    const few = "文档太少（3 篇、8 篇），每组至少 5 篇才检验。篇数少时近似的 p 值不可靠，可导出整洁数据，在 SPSS 或 R 中看精确显著性。";
    const stats: Record<string, StatResult> = {
      disjoint: compare("disjoint", { documents: "disjoint", ll: 17.4447, log_ratio: -1.2224, significance: null, ratio: null, parallel: false }, { method: "mann_whitney", u: 0.5, z: -3.3253, p: 0.00088, r: 0.83133, n: 16, n1: 8, n2: 8, reason: null }),
      same: compare("same", { documents: "same", ratio: 1.63265, ll: null, log_ratio: null, parallel: false }, { method: "wilcoxon", v: 26.5, z: -2.1199, p: 0.034, r: 0.8013, n: 7, zeros: 1, reason: null }),
      overlap: compare("overlap", { documents: "overlap", ratio: null, ll: null, log_ratio: null, parallel: false }, { method: null, reason: overlap }),
      few: compare("few", { documents: "disjoint", ll: 18.1547, log_ratio: -2.0704, significance: null, ratio: null, parallel: false }, { method: "mann_whitney", n: 11, n1: 3, n2: 8, reason: few }),
      parallel: compare("parallel", { documents: "disjoint", ll: 3, log_ratio: 0.5, significance: null, ratio: null, parallel: true }),
    };
    mockFetch((_m, path) => stats[path.split("/").pop()!] ?? defaults(path));
    const lines = async (id: string) => {
      const { unmount } = renderAt(`/p/p1/stats?stat=${id}`);
      const card = await screen.findByLabelText("检验结果", {}, WAIT);
      const text = [...card.querySelectorAll(".test-line")].map((l) => (l.children.length ? [...l.children].map((c) => c.textContent).join(" | ") : l.textContent));
      const tip = card.querySelectorAll(".test-line")[1]?.querySelectorAll(".tv")[3];
      let r: string | null = null;
      if (tip) {
        fireEvent.mouseEnter(tip);
        r = (await screen.findByRole("tooltip", undefined, WAIT)).textContent;
      }
      unmount();
      return { text, r };
    };
    expect(await lines("disjoint")).toEqual({
      text: ["两项差异 | LL17.44 | Log Ratio−1.22", "Mann-Whitney 检验 | U0.5 | Z−3.325 | p< 0.001 | r0.831 | n16 篇（8 / 8）"],
      r: "r = |Z| / √n，n 为 16 篇",
    });
    expect(await lines("same")).toEqual({
      text: ["两项差异 | 频率比1.63", "Wilcoxon 符号秩检验 | V26.5 | Z−2.120 | p0.034 | r0.801 | n7 对（另有 1 对相同，未计入）"],
      r: "r = |Z| / √n，n 为 7 对",
    });
    // documents in both groups: said once, with no p and no LL
    expect((await lines("overlap")).text).toEqual([`两项差异 | ${overlap}`]);
    expect((await lines("few")).text).toEqual(["两项差异 | LL18.15 | Log Ratio−2.07", `Mann-Whitney 检验 | ${few}`]);
    expect((await lines("parallel")).text).toEqual(["两项差异 | LL3.00 | Log Ratio0.50", "两项分别来自原文和译文，不是独立样本"]);
    renderAt("/p/p1/stats?stat=same");
    fireEvent.click(await screen.findByRole("button", { name: "30" }, WAIT));
    expect(opened()).toEqual(search("big").definition);
  }, 60_000);

  it("shows Spearman per item", async () => {
    const stat: StatResult = {
      ...base,
      id: "cmp2",
      method: "compare",
      params: { items: ["a", "b"].map((query) => ({ label: query.toUpperCase(), search: { definition: { query, scope: { corpus_id: "c1" } } } })), by: "year", test: "spearman" },
      totals: { ...base.totals, test: { method: "spearman", field: "year", items: [{ label: "A", rho: 0.61, p: 0.0004, n: 30 }, { label: "B", rho: -0.2, p: 0.29, n: 30 }] } },
      columns: [
        { key: "value", label: "year", type: "number" },
        { key: "hits_1", label: "A 命中数", type: "number" },
        { key: "per_million_1", label: "A 每百万词", type: "number" },
        { key: "hits_2", label: "B 命中数", type: "number" },
        { key: "per_million_2", label: "B 每百万词", type: "number" },
      ],
      rows: [2000, 2010].map((y, i) => ({
        key: String(y),
        values: { value: y, hits_1: 3 + i, per_million_1: 10 + i * 10, hits_2: 2, per_million_2: 5 - i },
        search: null,
        searches: [
          { label: "A", search: { query: "a", scope: { corpus_id: "c1", filter: { year: y } } } },
          { label: "B", search: { query: "b", scope: { corpus_id: "c1", filter: { year: y } } } },
        ],
      })),
      row_count: 2,
    };
    mockFetch((_m, path) => (path === "/api/stats/cmp2" ? stat : defaults(path)));
    renderAt("/p/p1/stats?stat=cmp2");
    const table = await screen.findByRole("table", { name: "Spearman" }, WAIT);
    expect(within(table).getByText("0.61")).toBeTruthy();
    expect(within(table).getByText("< 0.001")).toBeTruthy();
    expect(within(table).getByText("−0.20")).toBeTruthy();
    expect(screen.getByText("每百万词 · 按 年份")).toBeTruthy();
    // each item's hits open that item narrowed to the value
    fireEvent.click(screen.getByRole("button", { name: "4" }));
    expect(opened()).toMatchObject({ query: "a", scope: { corpus_id: "c1", filter: { year: 2010 } } });
  }, SLOW);
});

const sketch: StatResult = {
  ...base,
  id: "ws1",
  method: "word_sketch",
  params: { scope: { corpus_id: "c1" }, lemma: "make", pos: "VERB", min_freq: 2, top: 25 },
  totals: {
    ...base.totals,
    lemma: "make",
    examples: "sentence",
    node_freq: 40,
    relations: [
      { key: "object", label: "宾语", freq: 17, rows: 2 },
      { key: "subject", label: "主语", freq: 8, rows: 1 },
      { key: "pp:with", label: "with + N", freq: 0, rows: 0 },
    ],
  },
  columns: [
    { key: "relation_label", label: "关系", type: "string" },
    { key: "collocate", label: "搭配词", type: "string" },
    { key: "freq", label: "共现频次", type: "number" },
    { key: "coll_freq", label: "该关系中搭配词频次", type: "number" },
    { key: "logdice", label: "logDice", type: "number" },
  ],
  rows: [
    {
      key: "object\tdecision",
      values: { relation: "object", relation_label: "宾语", collocate: "decision", freq: 12, coll_freq: 14, logdice: 10.5 },
      search: { query: '"decision"{dep=obj} + "made"', scope: { corpus_id: "c1" }, layers: { dep: "L9" } },
    },
    { key: "object\tsense", values: { relation: "object", relation_label: "宾语", collocate: "sense", freq: 5, coll_freq: 6, logdice: 9.1 }, search: null },
    { key: "subject\twe", values: { relation: "subject", relation_label: "主语", collocate: "we", freq: 8, coll_freq: 30, logdice: 8.2 }, search: null },
  ],
  row_count: 3,
};

describe("词汇画像", () => {
  it("posts lemma, pos and the Chinese dependency layer", async () => {
    shell.scope = { corpus_id: "c2" };
    const calls = mockFetch((m, path) => (m === "POST" ? queued : defaults(path)));
    renderAt("/p/p1/stats");
    await openMethod(/词汇画像/);
    fireEvent.change(await screen.findByPlaceholderText("make", {}, WAIT), { target: { value: "打" } });
    await pick("词性", "动词 VERB");
    await pick("依存层", "依存预标");
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/word_sketch")).toBeTruthy(), WAIT);
    expect(posted(calls, "/api/stats/word_sketch")).toEqual({ project_id: "p1", scope: { corpus_id: "c2" }, lemma: "打", pos: "VERB", min_freq: 2, top: 25, layers: { dep: "L1" } });
  }, SLOW);

  it("shows one card per relation; a count opens its examples and says how they are found", async () => {
    mockFetch((_m, path) => (path === "/api/stats/ws1" ? sketch : defaults(path)));
    renderAt("/p/p1/stats?stat=ws1");
    const obj = await screen.findByRole("region", { name: "宾语" }, WAIT);
    expect(within(obj).getByText("10.50")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "主语" })).getByText("we")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "with + N" })).getByText("无")).toBeTruthy();
    // no link when the query cannot be expressed, and the reason on hover
    expect(within(obj).queryByRole("button", { name: "5" })).toBeNull();
    expect(within(obj).getByText("5").title).toBe("这一行写不成检索式，不能回到例句");
    expect(within(obj).getByRole("button", { name: "12" }).title).toBe("按同句查找，可能多于表中次数");
    fireEvent.click(within(obj).getByRole("button", { name: "12" }));
    expect(opened()).toMatchObject({ query: '"decision"{dep=obj} + "made"', layers: { dep: "L9" } });
  }, SLOW);

  it("appends relation code when two cards share a Chinese relation title, and collapses open params", async () => {
    const dupSketch: StatResult = {
      ...sketch,
      id: "ws-dup",
      totals: {
        ...sketch.totals,
        relations: [
          { key: "advmod", label: "修饰语（advmod）", freq: 15, rows: 1 },
          { key: "prt", label: "修饰语（compound:prt）", freq: 2, rows: 1 },
          { key: "object", label: "宾语（obj）", freq: 17, rows: 1 },
        ],
      },
      rows: [
        { key: "advmod\thow", values: { relation: "advmod", relation_label: "修饰语（advmod）", collocate: "how", freq: 11, logdice: 9.91 }, search: null },
        { key: "prt\tup", values: { relation: "prt", relation_label: "修饰语（compound:prt）", collocate: "up", freq: 10, logdice: 9.96 }, search: null },
        { key: "object\tchange", values: { relation: "object", relation_label: "宾语（obj）", collocate: "change", freq: 15, logdice: 10.44 }, search: null },
      ],
    };
    mockFetch((_m, path) => (path === "/api/stats/ws-dup" ? dupSketch : defaults(path)));
    renderAt("/p/p1/stats?stat=ws-dup");
    expect(await screen.findByRole("region", { name: "修饰语 · advmod" }, WAIT)).toBeTruthy();
    expect(screen.getByRole("region", { name: "修饰语 · compound:prt" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "宾语" })).toBeTruthy();

    // Expand parameter card with 调整参数, then fold it back with 收起 without recomputing
    fireEvent.click(screen.getByRole("button", { name: /调整参数/ }));
    const foldBtn = await screen.findByRole("button", { name: /收起/ }, WAIT);
    fireEvent.click(foldBtn);
    expect(await screen.findByRole("button", { name: /调整参数/ }, WAIT)).toBeTruthy();

    // AntConc keyword params without unit/measure omit empty fragments (no double dots)
    const acKw = {
      ...base,
      id: "ac1",
      method: "keywords" as const,
      scope: { corpus_id: "c1", subcorpus_id: null, name: "维基百科英文 1000 篇" },
      params: { profile: "antconc", reference: { wordlist: "be06", name: "BE06" }, min_freq: 1 },
      columns: [],
      rows: [],
      row_count: 0,
    };
    expect(paramLine(acKw)).toBe("维基百科英文 1000 篇 对 BE06 · 最低频次 1");
  }, SLOW);

  it("NO_DEPENDENCIES shows the backend message and a link to the annotate page", async () => {
    shell.scope = { corpus_id: "c2" };
    mockFetch((m, path) =>
      m === "POST" ? json({ error: { code: "NO_DEPENDENCIES", message: "该语料没有依存标注，请先在标注页建依存层" } }, 422) : defaults(path),
    );
    renderAt("/p/p1/stats");
    await openMethod(/词汇画像/);
    fireEvent.change(await screen.findByPlaceholderText("make", {}, WAIT), { target: { value: "打" } });
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    expect(await screen.findByText("该语料没有依存标注，请先在标注页建依存层", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "去标注页建依存层" }));
    expect(screen.getByTestId("kind").textContent).toBe("dep");
  }, SLOW);
});

describe("近义词对比", () => {
  it("posts both lemmas and rejects the same lemma", async () => {
    const calls = mockFetch((m, path) => (m === "POST" ? queued : defaults(path)));
    renderAt("/p/p1/stats");
    await openMethod(/近义词对比/);
    fireEvent.change(await screen.findByPlaceholderText("big", {}, WAIT), { target: { value: "big" } });
    fireEvent.change(screen.getByPlaceholderText("large"), { target: { value: "big" } });
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    expect(await screen.findByText("与词元 A 相同", {}, WAIT)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("large"), { target: { value: "large" } });
    fireEvent.click(screen.getByRole("button", { name: /计算/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/sketch_diff")).toBeTruthy(), WAIT);
    expect(posted(calls, "/api/stats/sketch_diff")).toMatchObject({ scope: { corpus_id: "c1" }, lemma_a: "big", lemma_b: "large", min_freq: 2, top: 25 });
  }, SLOW);

  it("splits each relation into 偏 A / 共同 / 偏 B", async () => {
    const row = (c: string, fa: number, fb: number, diff: number, group: string) => ({
      key: `amod_of\t${c}`,
      values: { relation: "amod_of", relation_label: "所修饰的词（amod）", collocate: c, freq_a: fa, freq_b: fb, logdice_a: 8, logdice_b: 8 - diff, diff, group },
      search: fa ? { query: `"${c}" + "big"`, scope: { corpus_id: "c1" } } : null,
      search_b: fb && c !== "house" ? { query: `"${c}" + "large"`, scope: { corpus_id: "c1" } } : null,
    });
    const stat: StatResult = {
      ...base,
      id: "sd1",
      method: "sketch_diff",
      params: { scope: { corpus_id: "c1" }, lemma_a: "big", lemma_b: "large", min_freq: 2, top: 25 },
      totals: { ...base.totals, examples: "sentence", relations: [{ key: "amod_of", label: "所修饰的词（amod）", freq_a: 16, freq_b: 21, rows: 4 }] },
      columns: [
        { key: "relation", label: "关系", type: "string" },
        { key: "collocate", label: "搭配词", type: "string" },
        { key: "freq_a", label: "频次 A", type: "number" },
        { key: "freq_b", label: "频次 B", type: "number" },
        { key: "diff", label: "diff", type: "number" },
      ],
      rows: [row("deal", 9, 0, 6, "a"), row("house", 4, 5, 0.3, "common"), row("number", 1, 9, -2.5, "b"), row("scale", 0, 7, -5, "b")],
      row_count: 4,
    };
    mockFetch((_m, path) => (path === "/api/stats/sd1" ? stat : defaults(path)));
    renderAt("/p/p1/stats?stat=sd1");
    const rel = await screen.findByRole("region", { name: "所修饰的词" }, WAIT);
    // the UD code is on hover
    expect(within(rel).getByRole("heading", { name: "所修饰的词" }).getAttribute("title")).toBe("amod");
    const colA = within(rel).getByLabelText("偏 big");
    const common = within(rel).getByLabelText("共同");
    const colB = within(rel).getByLabelText("偏 large");
    expect(within(colA).getByText("deal")).toBeTruthy();
    expect(within(common).getByText("house")).toBeTruthy();
    expect(within(colB).getByText("scale")).toBeTruthy();
    expect(within(colB).getByText("number")).toBeTruthy();
    expect(within(colB).getByText("−5.00")).toBeTruthy();
    expect(sideOf(stat.rows[3])).toBe("b");
    // each count opens its own examples; none, or no search with just as many hits: no link
    const counts = (col: HTMLElement) => [...col.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].slice(1, 3).map((c) => [c.textContent, !!c.querySelector("button")]));
    expect(counts(colA)).toEqual([[["9", true], ["0", false]]]);
    expect(counts(common)).toEqual([[["4", true], ["5", false]]]);
    expect(counts(colB)).toEqual([[["0", false], ["7", true]], [["1", true], ["9", true]]]);
    expect(within(common).getByRole("button", { name: "4" }).title).toBe("按同句查找，可能多于表中次数");
    expect(within(common).getByText("5").title).toBe("这一行写不成检索式，不能回到例句");
    expect(colA.querySelector("tbody td:nth-child(3) [title]")).toBeNull();
    fireEvent.click(within(colB).getByRole("button", { name: "9" }));
    expect(opened().query).toBe('"number" + "large"');
  }, SLOW);
});

describe("导出整洁数据", () => {
  it("opens with the query on the card, and keeps what was entered since", async () => {
    mockFetch((_, path) => defaults(path));
    renderAt("/p/p1/stats");
    fireEvent.click(within(await waitFor(() => document.querySelector<HTMLElement>(".tools [role=tablist]")!, WAIT)).getByText("分布"));
    const query = (await screen.findAllByLabelText("查询式", {}, WAIT))[0];
    fireEvent.change(query, { target: { value: "big" } });
    const open = async () => {
      fireEvent.click(screen.getByRole("button", { name: /导出整洁数据/ }));
      return (await within(await screen.findByRole("dialog", {}, WAIT)).findByLabelText("第 1 个查询式")) as HTMLInputElement;
    };
    await waitFor(async () => expect((await open()).value).toBe("big"), WAIT);
    fireEvent.change(await open(), { target: { value: "small" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /取.?消/ }));
    expect((await open()).value).toBe("small");
  }, SLOW);

  it("starts an export job with range, searches, metrics and format; several lines pasted are a row each", async () => {
    const calls = mockFetch((m, path) => (m === "POST" && path === "/api/stats/tidy_export" ? { id: "e1", kind: "export", state: "queued", progress: { done: 0, total: 0 }, result: null } : defaults(path)));
    renderAt("/p/p1/stats");
    fireEvent.click(await screen.findByRole("button", { name: /导出整洁数据/ }, WAIT));
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    expect(within(dialog).queryByRole("button", { name: /^删除第/ })).toBeNull();
    fireEvent.paste(within(dialog).getByLabelText("第 1 个查询式"), { clipboardData: { getData: () => "big\n\n large \n" } });
    await waitFor(() => expect((within(dialog).getByLabelText("第 2 个查询式") as HTMLInputElement).value).toBe("large"), WAIT);
    // a row added and left empty is not sent
    fireEvent.click(within(dialog).getByRole("button", { name: /添加查询/ }));
    expect(await within(dialog).findByLabelText("第 3 个查询式", {}, WAIT)).toBeTruthy();
    fireEvent.click(within(dialog).getByText("附文本指标"));
    fireEvent.click(within(dialog).getByText("XLSX"));
    fireEvent.click(within(dialog).getByRole("button", { name: /导.?出/ }));
    await waitFor(() => expect(posted(calls, "/api/stats/tidy_export")).toBeTruthy(), WAIT);
    expect(posted(calls, "/api/stats/tidy_export")).toEqual({ project_id: "p1", scope: { corpus_id: "c1" }, searches: ["big", "large"].map((query) => ({ definition: { scope: { corpus_id: "c1" }, query } })), metrics: true, format: "xlsx" });
  }, SLOW);

  it("another corpus: every query loses the conditions it cannot have there, the first as well as the last", async () => {
    const layer = { id: "L1", project_id: "p1", corpus_id: "c1", name: "词性校对", kind: "pos", status: "ready", label_set_id: "ls1", progress: {}, documents: {}, meta: {} };
    const search = (query: string) => ({ query, match: "word", script_variants: false, case_sensitive: false, layers: { pos: "L1" }, scope: { corpus_id: "c1" } });
    const saved = ["big{pos=ADJ}", "large{pos=ADJ}"].map((query, i) => ({ id: `q${i}`, project_id: "p1", name: `形容词${i + 1}`, definition: search(query), sort: "right3", outdated: false, created_at: "2026-12-13T00:00:00Z" }));
    mockFetch((_, path) =>
      path === "/api/projects/p1/layers" ? { items: [layer], total: 1 } : path === "/api/projects/p1/queries" ? { items: saved, total: 2 } : defaults(path),
    );
    renderAt("/p/p1/stats");
    fireEvent.click(await screen.findByRole("button", { name: /导出整洁数据/ }, WAIT));
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: /添加查询/ }));
    const rows = () => [...dialog.querySelectorAll<HTMLElement>(".tidy-query")];
    await waitFor(() => expect(rows()).toHaveLength(2), WAIT);
    for (const i of [0, 1]) {
      fireEvent.click(within(rows()[i]).getByRole("button", { name: "最近检索" }));
      fireEvent.click(await screen.findByText(`形容词${i + 1}`, {}, WAIT));
      await waitFor(() => expect(rows()[i].textContent).toContain("标注层：词性「词性校对」"), WAIT);
    }
    fireEvent.mouseDown(dialog.querySelector(".tidy-scope .ant-select-selector")!);
    fireEvent.click(await waitFor(() => [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((o) => o.textContent?.includes("学习者中文"))!, WAIT));
    await waitFor(() => expect(rows().map((r) => r.querySelector(".cond-row")?.textContent)).toEqual(Array(2).fill("已换语料，去掉了标注层条件")), WAIT);
  }, SLOW);

  it("holds 10 queries at most, and says which one the server refused", async () => {
    const calls = mockFetch((m, path) =>
      m === "POST" && path === "/api/stats/tidy_export"
        ? json({ error: { code: "QUERY_SYNTAX", message: "词位不完整", details: { field: "searches.1.definition.query" } } }, 422)
        : defaults(path),
    );
    renderAt("/p/p1/stats");
    fireEvent.click(await screen.findByRole("button", { name: /导出整洁数据/ }, WAIT));
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    fireEvent.paste(within(dialog).getByLabelText("第 1 个查询式"), { clipboardData: { getData: () => Array.from({ length: 11 }, (_, i) => `q${i}`).join("\n") } });
    expect(await screen.findByText("最多 10 个查询式，多出的 1 个没有填入", {}, WAIT)).toBeTruthy();
    expect(within(dialog).getAllByLabelText(/^第 \d+ 个查询式$/)).toHaveLength(10);
    expect((within(dialog).getByRole("button", { name: /添加查询/ }) as HTMLButtonElement).disabled).toBe(true);
    for (let i = 10; i > 2; i--) fireEvent.click(within(dialog).getByRole("button", { name: `删除第 ${i} 个查询式` }));
    await waitFor(() => expect(within(dialog).getAllByLabelText(/^第 \d+ 个查询式$/)).toHaveLength(2), WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: /导.?出/ }));
    const message = await within(dialog).findByText("词位不完整", {}, WAIT);
    expect((message.closest(".tidy-query")!.querySelector("input") as HTMLInputElement).value).toBe("q1");
    expect(posted(calls, "/api/stats/tidy_export")).toBeTruthy();
  }, SLOW);
});
