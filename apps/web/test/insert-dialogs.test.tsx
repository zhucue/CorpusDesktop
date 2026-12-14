/** 插入表格 and 插入图 (contracts/p17.md 2.3, 2.4): what is suggested, what is sent, where they are not offered. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { setPlatformAPI } from "echarts/core";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

// jsdom draws no canvas: the file itself is checked in the browser
vi.mock("../src/components/results/paper/draw", async (importOriginal) => ({ ...(await importOriginal<object>()), paperPng: async () => new Blob(["png"], { type: "image/png" }) }));

import type { SearchResult, StatResult } from "../src/api";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { InsertFigure } from "../src/components/global/InsertFigure";
import { InsertTable, type TableSource } from "../src/components/global/InsertTable";
import type { SampleSummary } from "../src/features/annotate/spanData";
import fixture from "../../../tests/fixtures/p17/api.json";

setPlatformAPI({ measureText: (text: string) => ({ width: text.length * 8 }) as TextMetrics });

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const { existing: _, ...ITEM } = fixture.table.response;

const COLUMNS = [
  { key: "rank", label: "名次", type: "number" },
  { key: "item", label: "词", type: "string" },
  { key: "freq", label: "频次", type: "number" },
  { key: "range", label: "文档数", type: "number" },
];
const rowsOf = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ key: `w${from + i}`, values: { rank: from + i, item: `w${from + i}`, freq: 1000 - from - i, range: 3 } }));
const frequency = (total: number, over: object = {}) =>
  ({
    id: "s1",
    project_id: "p1",
    method: "frequency",
    params: { unit: "word", scope: { corpus_id: "c1" } },
    scope: { corpus_id: "c1", subcorpus_id: null, name: "作文" },
    totals: { tokens: 5000 },
    columns: COLUMNS,
    rows: rowsOf(1, Math.min(total, 100)),
    row_count: total,
    outdated: false,
    ...(total > 100 ? { paging: { page: 1, page_size: 100, total } } : {}),
    ...over,
  }) as unknown as StatResult;

const D = "00000000-0000-4000-8000-000000000003";
const hits = (n: number) =>
  ({
    search_id: "q1",
    definition: { query: "language", scope: { corpus_id: "c1" } },
    index_version: "v1",
    counts: { hits: 120 },
    page: 2,
    page_size: 50,
    seed: 7,
    items: Array.from({ length: n }, (_, i) => ({ hit_id: `${D}:${i}-${i + 1}`, document_id: D, document_title: "a", sentence_index: i, start_cp: i, end_cp: i + 1, left: "The", match: "language", right: "is", metadata: {}, aligned: [] })),
  }) as unknown as SearchResult;

const summary = (exhaustive: boolean): SampleSummary => ({
  total_hits: 10, sampled: 4, reviewed: 4, valid: 4, rejected: 0, seed: 7, exhaustive, estimate_valid: 10,
  labels: [{ label: "lit", name: "字面", count: 3, pct: 0.75, ci_low: exhaustive ? null : 0.3, ci_high: exhaustive ? null : 0.95, estimate: exhaustive ? 3 : 8, estimate_low: exhaustive ? null : 3, estimate_high: exhaustive ? null : 10 }],
});

function show(node: React.ReactNode, { role = "owner", refuse = false } = {}) {
  const posted: { path: string; body: any }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const path = url.pathname.replace("/api", "");
    if (init?.method === "POST") {
      posted.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
      return refuse ? json({ error: { code: "RESULT_OUTDATED", message: "结果已过期" } }, 409) : json({ ...ITEM, project_id: "p1", existing: false });
    }
    if (path === "/projects/p1") return json({ id: "p1", name: "P", role });
    if (path === "/corpora") return json({ items: [{ id: "c1", project_id: "p1", name: "作文", stats: {} }], total: 1 });
    if (path === "/stats/s1") {
      const page = Number(url.searchParams.get("page") ?? 1);
      return json({ ...frequency(130), rows: rowsOf((page - 1) * 100 + 1, page === 1 ? 100 : 30) });
    }
    return json({ items: [], total: 0 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <App>
          <ExcerptsProvider projectId="p1">{node}</ExcerptsProvider>
        </App>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return posted;
}
async function open(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }, WAIT));
  return within(await screen.findByRole("dialog", { name }, WAIT));
}
const submit = () => fireEvent.click(screen.getAllByRole("button", { name: /^插\s*入$/ }).at(-1)!);
const table = () => [...document.querySelectorAll(".ins-preview tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));

afterEach(() => vi.restoreAllMocks());

describe("插入表格", () => {
  it("suggests a title and the first ten rows, and sends the columns and rows chosen", async () => {
    const posted = show(<InsertTable source={{ stat: frequency(25) }} />);
    const dialog = await open("插入表格");
    expect((dialog.getByLabelText("表题") as HTMLTextAreaElement).value).toBe("词形频次");
    expect(dialog.getAllByRole("tab").map((t) => t.textContent)).toEqual(["前 10 行", "前 20 行", "全部 25 行", "自选"]);
    expect(table()).toHaveLength(10);
    expect(dialog.getByText("频次 · 作文 · 总词数 5,000")).toBeTruthy();
    expect((dialog.getByRole("checkbox", { name: "词" }) as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(dialog.getByRole("checkbox", { name: "文档数" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "名次" }));
    // two are left: neither can go
    expect((dialog.getByRole("checkbox", { name: "频次" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole("tab", { name: "前 20 行" }));
    fireEvent.change(dialog.getByLabelText("表题"), { target: { value: "表 1 词频" } });
    expect(table()[0]).toEqual(["w1", "999"]);
    submit();
    await waitFor(() => expect(posted).toEqual([{ path: "/projects/p1/excerpts", body: { kind: "table", stat_id: "s1", row_keys: rowsOf(1, 20).map((r) => r.key), columns: ["item", "freq"], title: "表 1 词频" } }]), WAIT);
    expect(await screen.findByRole("link", { name: "打开摘录" }, WAIT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤销" })).toBeTruthy();
  }, SLOW);

  it("自选 starts at the page on screen, keeps the rows of other pages, and sends them in the order of the result", async () => {
    const posted = show(<InsertTable source={{ stat: frequency(130), page: 2 }} />);
    const dialog = await open("插入表格");
    await waitFor(() => expect(dialog.getAllByRole("tab").map((t) => t.textContent)).toEqual(["前 10 行", "前 20 行", "前 50 行", "自选"]), WAIT);
    fireEvent.click(dialog.getByRole("tab", { name: "自选" }));
    fireEvent.click(await dialog.findByRole("checkbox", { name: "选择第 102 行" }, WAIT));
    fireEvent.click(dialog.getByRole("listitem", { name: "1" }));
    fireEvent.click(await dialog.findByRole("checkbox", { name: "选择第 3 行" }, WAIT));
    expect(dialog.getByText("已选 2 行")).toBeTruthy();
    submit();
    await waitFor(() => expect(posted[0]?.body.row_keys).toEqual(["w3", "w102"]), WAIT);
  }, SLOW);

  it("starts with the columns of the page in its order, then those only the export has", async () => {
    const columns = ["rank", "word", "target_freq", "target_range", "target_norm_range", "likelihood"].map((key) => ({ key, label: key, type: key === "word" ? "string" : "number" }));
    const rows = [{ key: "w", values: { rank: 1, word: "w", target_freq: 3, target_range: 2, target_norm_range: 0.5, likelihood: 9 } }];
    const posted = show(<InsertTable source={{ stat: frequency(1, { method: "keywords", params: { reference: { name: "乙" } }, columns, rows }) }} />);
    const dialog = await open("插入表格");
    const boxes = within(dialog.getByRole("group", { name: "列" })).getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.filter((b) => !b.checked)).toEqual([boxes.at(-1)]);
    submit();
    await waitFor(() => expect(posted[0]?.body.columns).toEqual(["rank", "word", "target_freq", "likelihood", "target_range"]), WAIT);
  }, SLOW);

  it.each([
    ["临时筛选", {}, { scope: { corpus_id: "c1", filter: { year: 2021 } } }, "频次 · 作文（临时筛选：年份 2021） · 总词数 5,000"],
    ["关键词", { method: "keywords", totals: { target_tokens: 280, ref_tokens: 3931 } }, { target: { corpus_id: "c1" }, reference: { corpus_id: "c2", name: "乙" } }, "关键词 · 作文（280 词）；参照：乙（3,931 词）"],
    ["对比", { method: "compare", totals: {} }, { items: [1, 2, 3].map((i) => ({ label: `${i}`, search: { definition: { query: "a", scope: { corpus_id: `c${i}` } } } })), item_scopes: ["作文", "作文", "新闻"] }, "对比 · 作文、新闻"],
  ])("the line under the table names the whole range: %s", async (_, over, params, line) => {
    show(<InsertTable source={{ stat: frequency(5, { ...over, params }) }} />);
    await open("插入表格");
    expect(document.querySelector(".ins-line")!.textContent).toBe(line);
  }, SLOW);

  it("自选 stops at 50 rows, and nothing chosen cannot be inserted", async () => {
    show(<InsertTable source={{ stat: frequency(60) }} />);
    const dialog = await open("插入表格");
    fireEvent.click(dialog.getByRole("tab", { name: "自选" }));
    const insert = screen.getAllByRole<HTMLButtonElement>("button", { name: /^插\s*入$/ }).at(-1)!;
    expect(insert.disabled).toBe(true);
    const boxes = () => [...document.querySelectorAll<HTMLInputElement>(".ins-preview tbody input")];
    expect(boxes()).toHaveLength(60);
    for (let i = 0; i < 50; i++) fireEvent.click(boxes()[i]);
    expect(insert.disabled).toBe(false);
    expect(dialog.getByText("已选 50 行，最多 50 行")).toBeTruthy();
    expect(boxes().map((b) => b.disabled)).toEqual(Array.from({ length: 60 }, (_, i) => i >= 50));
  }, SLOW);

  it("of a search: rows of the page shown, with the order and context they were asked for with", async () => {
    const posted = show(<InsertTable source={{ result: hits(12), request: { context: { unit: "word", size: 8 }, sort: "random", sort_mode: undefined, seed: 7 } }} />);
    const dialog = await open("插入表格");
    expect((dialog.getByLabelText("表题") as HTMLTextAreaElement).value).toBe("“language”的索引行");
    expect(dialog.getAllByRole("tab").map((t) => t.textContent)).toEqual(["本页前 10 行", "本页全部 12 行", "自选"]);
    expect(dialog.queryByRole("checkbox", { name: "译文" })).toBeNull();
    expect(table()[0]).toEqual(["51", "The", "language", "is", "a · 句 1"]);
    // B171: both passages have the same width, the others what they hold
    const widths = () => [...document.querySelectorAll<HTMLElement>(".ins-preview .three.hits th")].map((h) => h.style.width);
    expect(widths()).toEqual(["", "50%", "", "50%", ""]);
    submit();
    await waitFor(() => expect(posted[0]?.body).toEqual({
      kind: "table",
      search: { definition: { query: "language", scope: { corpus_id: "c1" } }, search_id: "q1", index_version: "v1", context: { unit: "word", size: 8 }, sort: "random", seed: 7, page: 2, page_size: 50 },
      hit_ids: hits(10).items.map((h) => h.hit_id),
      columns: ["n", "left", "match", "right", "source"],
      title: "“language”的索引行",
    }), WAIT);
  }, SLOW);

  it("of a sample larger than the hits: the title has as many rows as there are", async () => {
    show(<InsertTable source={{ result: { ...hits(4), sample: { size: 10, seed: 7 }, sampled: 4 }, request: { context: { unit: "word", size: 8 }, sort: "right3", sample: { size: 10, seed: 7 } } }} />);
    const dialog = await open("插入表格");
    expect((dialog.getByLabelText("表题") as HTMLTextAreaElement).value).toBe("“language”的索引行（抽样 4 条 · 种子 7）");
  }, SLOW);

  it("of a sample: whole, with counts for one of every hit and the intervals for a part", async () => {
    const posted = show(<InsertTable source={{ layer: { id: "l1", name: "用法" }, summary: summary(false) }} />);
    const dialog = await open("插入表格");
    expect(dialog.queryByRole("tab")).toBeNull();
    expect([...document.querySelectorAll(".ins-preview th")].map((x) => x.textContent)).toEqual(["标签", "条数", "占有效例句", "占比 95% 区间下限", "占比 95% 区间上限", "估计全库条数", "条数 95% 区间下限", "条数 95% 区间上限"]);
    expect(table()).toEqual([["字面", "3", "75.0%", "30.0%", "95.0%", "8", "3", "10"]]);
    expect(dialog.getByText("抽样编码 · 用法 · 占有效例句（共 4 条）")).toBeTruthy();
    submit();
    await waitFor(() => expect(posted[0]?.body).toEqual({ kind: "table", layer_id: "l1", title: "用法的编码汇总（抽样 4 条）" }), WAIT);
  }, SLOW);

  // B174
  it("the source of a sample not reviewed yet says so, and a name that ends in Latin letters keeps a space", async () => {
    show(<InsertTable source={{ layer: { id: "l1", name: "抽样 the" }, summary: { ...summary(false), sampled: 5, reviewed: 2, valid: 2 } }} />);
    const dialog = await open("插入表格");
    expect(dialog.getByText("抽样编码 · 抽样 the · 占有效例句（共 2 条，基于已审阅 2 / 5 条）")).toBeTruthy();
    expect((dialog.getByLabelText("表题") as HTMLTextAreaElement).value).toBe("抽样 the 的编码汇总（抽样 5 条）");
  }, SLOW);

  it("a sample of every hit has counts alone", async () => {
    show(<InsertTable source={{ layer: { id: "l1", name: "用法" }, summary: summary(true) }} />);
    const dialog = await open("插入表格");
    expect([...document.querySelectorAll(".ins-preview th")].map((x) => x.textContent)).toEqual(["标签", "条数", "占有效例句", "全库条数"]);
    expect((dialog.getByLabelText("表题") as HTMLTextAreaElement).value).toBe("用法的编码汇总（全部 4 条）");
  }, SLOW);

  it("stays open with the reason when it is refused", async () => {
    show(<InsertTable source={{ stat: frequency(5) }} />, { refuse: true });
    const dialog = await open("插入表格");
    submit();
    expect(await dialog.findByText(/结果已过期/, {}, WAIT)).toBeTruthy();
    expect(dialog.getByLabelText("表题")).toBeTruthy();
  }, SLOW);

  it("is not there without rows, for a result of before and for a viewer; greyed while it cannot be", async () => {
    const sources: (TableSource | null)[] = [null, { stat: frequency(0) }, { stat: frequency(5, { outdated: true }) }, { result: hits(0), request: { context: { unit: "word", size: 8 }, sort: "position" } }];
    show(<>{sources.map((s, i) => <InsertTable key={i} source={s} />)}<InsertTable source={{ stat: frequency(5) }} off="正在统计" /></>);
    const buttons = await screen.findAllByRole<HTMLButtonElement>("button", { name: "插入表格" }, WAIT);
    expect(buttons.map((b) => b.disabled)).toEqual([true]);
  }, SLOW);

  it("a viewer has neither", async () => {
    show(<><InsertTable source={{ stat: frequency(5) }} /><InsertFigure stat={frequency(5)} /></>, { role: "viewer" });
    await waitFor(() => expect(screen.queryAllByRole("button")).toEqual([]), WAIT);
  }, SLOW);
});

describe("插入图", () => {
  it("suggests the caption of the figure and uploads it in the width chosen", async () => {
    const posted = show(<InsertFigure stat={frequency(5)} />);
    const dialog = await open("插入图");
    expect((dialog.getByLabelText("图题") as HTMLTextAreaElement).value).toContain("作文");
    expect(dialog.getByRole("tab", { name: "整页 15 cm" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(dialog.getByRole("tab", { name: "半页 7.5 cm" }));
    fireEvent.change(dialog.getByLabelText("图题"), { target: { value: "图 1" } });
    submit();
    await waitFor(() => expect(posted).toHaveLength(1), WAIT);
    expect(posted[0].path).toBe("/projects/p1/excerpts/figure");
    const form = posted[0].body as FormData;
    expect([form.get("stat_id"), form.get("width"), form.get("title"), (form.get("file") as File).type]).toEqual(["s1", "half", "图 1", "image/png"]);
    expect(await screen.findByRole("link", { name: "打开摘录" }, WAIT)).toBeTruthy();
  }, SLOW);

  it("is greyed without a chart", async () => {
    show(<InsertFigure stat={frequency(0)} />);
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "插入图" }, WAIT)).disabled).toBe(true);
  }, SLOW);
});
