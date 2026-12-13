import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "antd";
import { describe, expect, it, vi } from "vitest";
import type { SearchDefinition } from "../src/api";
import { ResultContext } from "../src/components/results/cards";
import { readSearch } from "../src/features/search/links";
import UiBlock from "../src/openui/UiBlock";

// jsdom has no canvas for ECharts text measuring; the chart host is checked by its label.
vi.mock("../src/components/results/EChart", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/components/results/EChart")>()),
  EChart: ({ label }: { label?: string }) => <div role="img" aria-label={label} />,
}));

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={["/p/p1/assistant"]}>
          <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>
            {node}
            <Where />
          </ResultContext.Provider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const where = () => new URL(screen.getByTestId("where").textContent!, "http://x");
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const OUTDATED = "旧版本结果，请重新检索或重算";

/** The searches of the rows of a result, by their keys (contracts/p15-b.md §3.2, 第八节); `b`: 近义词对比, those with B. */
function mockRows(searches: Record<string, SearchDefinition | null>, stat?: unknown, b: Record<string, SearchDefinition | null> = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), "http://x");
    const key = url.searchParams.get("key");
    if (/\/stats\/[^/]+\/rows\/search$/.test(url.pathname) && key) return json({ search: searches[key], ...(key in b ? { search_b: b[key] } : {}) });
    return stat ? json(stat) : json({ error: { code: "NOT_FOUND", message: "统计结果不存在" } }, 404);
  });
}
/** The search the page was opened with. */
const opened = () => waitFor(() => {
  expect(where().pathname).toBe("/p/p1/search");
  return readSearch(where().searchParams).definition;
});

describe("P10 OpenUI components (OpenUI Lang through the renderer)", () => {
  it("WordSketch: one column per relation; a row opens its examples by its key", async () => {
    const lang = [
      'root = WordSketch("stat-ws", "make", relations, "VERB")',
      'relations = [{relation: "宾语", rows: [{collocate: "decision", freq: 40, logdice: 11.2, key: "obj:decision"}, {collocate: "mistake", freq: 12, logdice: 9.5, key: "obj:mistake"}]}, {relation: "主语", rows: [{collocate: "we", freq: 9, logdice: 8.2}]}]',
    ].join("\n");
    const search = { query: "{lemma=make} []{0,3} {lemma=decision}", scope: { corpus_id: "c9" }, layers: { dep: "layer-dep" }, no_cross: true };
    mockRows({ "obj:decision": search, "obj:mistake": null });
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("词汇画像")).toBeTruthy();
    expect(screen.getByText("make · VERB")).toBeTruthy();
    expect(screen.getByText("2 栏")).toBeTruthy();
    expect(screen.getByText("宾语")).toBeTruthy();
    expect(screen.getByText("主语")).toBeTruthy();
    const row = screen.getByText("decision").closest("tr")!;
    expect(within(row).getByText("40")).toBeTruthy();
    // scores to two decimals
    expect(within(row).getByText("11.20")).toBeTruthy();
    // a row of an old conversation has no key and is not a link
    const old = screen.getByText("we").closest("tr")!;
    expect([old.getAttribute("role"), old.title]).toEqual([null, OUTDATED]);
    // one no search lists says so
    fireEvent.click(screen.getByText("mistake").closest("tr")!);
    expect(await screen.findByText("这一行写不成检索式，不能回到例句")).toBeTruthy();
    expect(where().pathname).toBe("/p/p1/assistant");
    fireEvent.click(row);
    expect(await opened()).toMatchObject(search);
    expect(screen.getByRole("link", { name: /在统计中打开/ }).getAttribute("href")).toBe("/p/p1/stats?stat=stat-ws");
  });

  it("SketchDiff: three columns 偏 A / 共同 / 偏 B; each count opens the examples of its own word", async () => {
    const lang = [
      'root = SketchDiff("stat-sd", "big", "large", a, common, b)',
      'a = [{relation: "修饰", collocate: "deal", freq_a: 12, freq_b: 0, diff: 9.1, key: "amod:deal"}]',
      "common = []",
      'b = [{relation: "修饰", collocate: "number", freq_a: 0, freq_b: 20, diff: -10.2}, {relation: "修饰", collocate: "part", freq_a: 2, freq_b: 30, diff: -3, key: "amod:part"}]',
    ].join("\n");
    const search = { query: "{lemma=big} {lemma=part}", scope: { corpus_id: "c1" }, layers: { dep: "layer-dep" } };
    const searchB = { ...search, query: "{lemma=large} {lemma=part}" };
    mockRows({ "amod:part": search, "amod:deal": null }, undefined, { "amod:part": searchB, "amod:deal": null });
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("近义词对比")).toBeTruthy();
    const columns = [...document.querySelectorAll(".sk-col")] as HTMLElement[];
    expect(columns.map((c) => c.querySelector(".sk-col-h span")!.textContent)).toEqual(["偏 big", "共同", "偏 large"]);
    expect(within(columns[1]).getByText("无")).toBeTruthy();
    const number = within(columns[2]).getByText("number").closest("tr")!;
    expect(within(number).getByText("20")).toBeTruthy();
    // the true minus sign, two decimals
    expect(within(number).getByText("−10.20")).toBeTruthy();
    expect(number.title).toBe(OUTDATED);
    expect(within(number).queryByRole("button")).toBeNull();
    // no hit, no link
    const deal = within(columns[0]).getByText("deal").closest("tr")!;
    expect(within(deal).getAllByRole("button").map((b) => b.textContent)).toEqual(["12"]);
    fireEvent.click(within(deal).getByRole("button", { name: "12" }));
    expect(await screen.findByText("这一行写不成检索式，不能回到例句")).toBeTruthy();
    const part = within(columns[2]).getByText("part").closest("tr")!;
    fireEvent.click(within(part).getByRole("button", { name: "30" }));
    expect(await opened()).toMatchObject(searchB);
    fireEvent.click(within(part).getByRole("button", { name: "2" }));
    await waitFor(async () => expect(await opened()).toMatchObject(search));
  });

  it("SketchDiff shows every row of the stored result, not only the rows the model copied (B14)", async () => {
    const row = (collocate: string, group: string, fa: number, fb: number, diff: number) => ({
      key: `${group}:${collocate}`,
      values: { relation: "amod", relation_label: "修饰", collocate, freq_a: fa, freq_b: fb, diff, group },
      search: fa ? { query: collocate, scope: { corpus_id: "c1" } } : null,
      search_b: collocate === "house" ? null : { query: collocate, scope: { corpus_id: "c1" } },
    });
    const rows = [row("deal", "a", 12, 0, 9.1), row("house", "common", 5, 6, -0.3), ...Array.from({ length: 17 }, (_, i) => row(`w${i}`, "b", 0, 2, -(1 + i)))];
    const search = { query: "{lemma=large} {lemma=w16}", scope: { corpus_id: "c1" }, layers: { dep: "layer-dep" } };
    const fetch = mockRows({ "b:w16": null }, { id: "stat-sd", method: "sketch_diff", params: {}, scope: {}, totals: {}, columns: [], rows, row_count: rows.length }, { "b:w16": search });
    try {
      // the model copied one row per side
      const lang = [
        'root = SketchDiff("stat-sd", "big", "large", a, [], b)',
        'a = [{relation: "修饰", collocate: "deal", freq_a: 12, freq_b: 0, diff: 9.1}]',
        'b = [{relation: "修饰", collocate: "w0", freq_a: 0, freq_b: 2, diff: -1}]',
      ].join("\n");
      wrap(<UiBlock lang={lang} />);
      expect(await screen.findByText("19 项")).toBeTruthy();
      expect(String(fetch.mock.calls[0][0])).toContain("/stats/stat-sd");
      const columns = [...document.querySelectorAll(".sk-col")] as HTMLElement[];
      expect(columns.map((c) => c.querySelectorAll("tr").length)).toEqual([1, 1, 17]);
      // B: most distinctive first
      const first = columns[2].querySelector("tr")!;
      expect(within(first).getByText("w16")).toBeTruthy();
      // a side the result has no search for is not a link
      expect(within(columns[1]).getAllByRole("button").map((b) => b.textContent)).toEqual(["5"]);
      fireEvent.click(within(first).getByRole("button", { name: "2" }));
      expect(await opened()).toMatchObject(search);
    } finally {
      fetch.mockRestore();
    }
  });

  it("SketchDiff falls back to the model's rows when the result is gone and says they are part of it (B14)", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "统计结果不存在" } }), { status: 404, headers: { "Content-Type": "application/json" } }),
    );
    try {
      const lang = [
        'root = SketchDiff("stat-gone", "big", "large", a, [], b, {a: 15, common: 1, b: 15}, null)',
        'a = [{relation: "修饰", collocate: "deal", freq_a: 12, freq_b: 0, diff: 9.1}]',
        'b = [{relation: "修饰", collocate: "w0", freq_a: 0, freq_b: 2, diff: -1}]',
      ].join("\n");
      wrap(<UiBlock lang={lang} />);
      expect(await screen.findByText("显示 2 / 共 31")).toBeTruthy();
      expect(screen.getByText("deal")).toBeTruthy();
    } finally {
      fetch.mockRestore();
    }
  });

  it("CompareChart: series legend and chart host", async () => {
    const lang = 'root = CompareChart("stat-cmp", "big / large", "每百万词", ["2001", "2002"], [{name: "big", values: [120.5, 98]}, {name: "large", values: [80, null]}], "line")';
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("big / large")).toBeTruthy();
    expect(screen.getByText("每百万词")).toBeTruthy();
    const legend = document.querySelector(".cmp-legend")!;
    expect([...legend.querySelectorAll("span")].map((s) => s.textContent)).toEqual(["big", "large"]);
    expect(screen.getByRole("img", { name: "big / large：big、large" })).toBeTruthy();
  });

  it("KwicTable in semantic mode shows the similarity and no full-results link", async () => {
    const lang =
      'root = KwicTable("", "我喜欢读书", "UD 中文", {hits: 2, sentences: 2, documents: 1}, [{hit_id: "d1:0-5", left: "", match: "我爱看书。", right: "", source: "文档 1", score: 0.873}, {hit_id: "d1:6-11", left: "", match: "他喜欢阅读。", right: "", source: "文档 1", score: 0.81}], 2, {}, "", "semantic")';
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("语义检索")).toBeTruthy();
    expect(screen.getByText("2 句")).toBeTruthy();
    expect(screen.getByText("相似度 0.873")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /打开完整结果/ })).toBeNull();
  });

  it("KwicTable without mode stays the query KWIC card", async () => {
    const lang =
      'root = KwicTable("s1", "翻译", "UD 中文", {hits: 3, sentences: 3, documents: 1}, [{hit_id: "d1:3-5", left: "已经被", match: "翻译", right: "成英文。", source: "文档 1"}], 3, {query: "翻译", scope: {corpus_id: "c1"}}, "v1", "query")';
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("KWIC")).toBeTruthy();
    expect(screen.getByText("3 命中")).toBeTruthy();
    expect(screen.queryByText(/相似度/)).toBeNull();
    expect(screen.getByRole("link", { name: /打开完整结果/ })).toBeTruthy();
  });

  it("CollocationTable: node, window and order in the head, the measure over its column; a row opens the node with its window condition", async () => {
    const lang = [
      'root = CollocationTable("stat-co", "waste", 5, 5, "mi", rows)',
      'rows = [{collocate: "reduce", freq: 12, score: 6.4321, key: "reduce"}]',
    ].join("\n");
    const search: SearchDefinition = { query: "waste", scope: { corpus_id: "c9" }, collocate: { word: "reduce", window_left: 5, window_right: 5, unit: "word" } };
    mockRows({ reduce: search });
    wrap(<UiBlock lang={lang} />);
    await waitFor(() => expect(document.querySelector(".ou-meta")?.textContent).toBe("waste · 左 5 — 右 5 · 按 LL 排序"));
    expect(screen.getByRole("columnheader", { name: "MI" })).toBeTruthy();
    expect(screen.getByText("6.432")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /例句/ }));
    expect(await opened()).toMatchObject(search);
  });

  it("CollocationTable: the likelihood as measure heads its column LL", async () => {
    wrap(<UiBlock lang={'root = CollocationTable("stat-ll", "waste", 5, 5, "ll4", [{collocate: "reduce", freq: 12, score: 88.1234}])'} />);
    expect(await screen.findByRole("columnheader", { name: "LL" })).toBeTruthy();
    expect(screen.getByText("88.123")).toBeTruthy();
  });

  it("KeywordTable: target, reference and order in the head, the effect size asked for in its rows", async () => {
    const lang = [
      'root = KeywordTable("stat-kw", "EEB 英文", "BE06", "dice", rows)',
      'rows = [{word: "waste", target_freq: 300, reference_freq: 2, score: 0.0167, key: "waste"}]',
    ].join("\n");
    mockRows({ waste: { query: "waste", scope: { corpus_id: "c1" } } }, { id: "stat-kw", method: "keywords", scope: { name: "EEB 英文" }, params: { sort: "likelihood" }, totals: {}, columns: [], rows: [] });
    wrap(<UiBlock lang={lang} />);
    await waitFor(() => expect(document.querySelector(".ou-meta")?.textContent).toBe("EEB 英文 对 BE06 · 按 LL 排序"));
    const row = screen.getByText("waste").closest("tr")!;
    expect(within(row).getByText("0.017")).toBeTruthy();
    fireEvent.click(row);
    expect(await opened()).toMatchObject({ query: "waste", scope: { corpus_id: "c1" } });
  });

  it("a CollocationTable of an earlier conversation, with one window, leaves the rest of the answer readable", async () => {
    wrap(<UiBlock lang={'root = CollocationTable("stat-old", "waste", 5, "logdice", [{collocate: "reduce", freq: 12, score: 9.1}])'} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("where")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});
