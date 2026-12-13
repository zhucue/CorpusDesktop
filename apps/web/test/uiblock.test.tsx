import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultContext } from "../src/components/results/cards";
import UiBlock, { parseJsonBlock } from "../src/openui/UiBlock";

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>{node}</ResultContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("UiBlock", () => {
  it("detects the JSON fallback only for {component, props}", () => {
    expect(parseJsonBlock('{"component":"Callout","props":{"tone":"info","text":"x"}}')).toHaveLength(1);
    expect(parseJsonBlock('root = Callout("info", "x")')).toBeNull();
    expect(parseJsonBlock('{"a":1}')).toBeNull();
  });

  it("renders the JSON fallback through the registered components", () => {
    const block = JSON.stringify({
      component: "KwicTable",
      props: {
        search_id: "s1",
        query: "翻译/v",
        scope_name: "UD 中文",
        counts: { hits: 1284, sentences: 1190, documents: 7 },
        rows: [{ hit_id: "d1:3-5", left: "这本书已经被", match: "翻译", right: "成三十多种语言。", source: "zh#1120394", aligned: "The book has been translated." }],
        total: 1284,
        definition: { query: "翻译/v", scope: { corpus_id: "c1" }, match: "word", no_cross: true, case_sensitive: false, script_variants: false },
        index_version: "v1",
      },
    });
    wrap(<UiBlock lang={block} />);
    expect(screen.getByText("KWIC")).toBeTruthy();
    expect(screen.getByText("1,284 命中")).toBeTruthy();
    expect(screen.getByTestId("kwic-match").textContent).toBe("翻译");
    expect(screen.getByText(/The book has been translated/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /打开完整结果/ });
    expect(decodeURIComponent(link.getAttribute("href")!).replace(/\+/g, " ")).toBe("/p/p1/search?q=翻译/v&nc=1&corpus=c1");
  });

  it("reports unknown components", () => {
    wrap(<UiBlock lang='{"component":"Nope","props":{}}' />);
    expect(screen.getByText("未注册的组件：Nope")).toBeTruthy();
  });

  it.each([
    ["one window, as the collocation card had", 'root = CollocationTable("s", "waste", 5, "logdice", [{collocate: "reduce", freq: 12, score: 9.1}])'],
    ["one window and a total", 'root = CollocationTable("s", "waste", 5, "logdice", [{collocate: "reduce", freq: 12, score: 9.1}], 37)'],
    ["rows with other fields", 'root = KeywordTable("s", "甲", "乙", "ll4", [{word: "waste", freq: 3, keyness: 9.1}])'],
    ["inside a layout", 'root = Stack([card])\ncard = CollocationTable("s", "waste", 5, "logdice", [{collocate: "reduce", freq: 12, score: 9.1}], 37)'],
    ["a JSON card without what it needs", '{"component":"CollocationTable","props":{"stat_id":"s","node":"waste","window":5,"measure":"logdice","rows":[]}}'],
    ["a JSON card that cannot be drawn", '{"component":"CollocationTable","props":{"stat_id":"s","node":"waste","window_left":5,"window_right":5,"measure":"ll4","rows":37}}'],
  ])("a card that does not fit today's says so in one line: %s", async (_, lang) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("旧版本结果，请重新检索或重算")).toBeTruthy();
    expect(container.textContent!.trim()).toBe("旧版本结果，请重新检索或重算");
  });

  // contracts/p15-a.md 第七节: the program cannot be read, which says nothing about the version of the result
  it.each([
    ["no card at all", "root = "],
    ["a sentence in place of the card", "抱歉，画不出来"],
    ["JSON cut short", '{"component":"CollocationTable","props":{'],
    ["its rows are never written", 'root = CollocationTable("s", "waste", 4, 4, "ll4", rows, 37)'],
    ["several rows written as one object", 'root = CollocationTable("s", "waste", 4, 4, "ll4", {collocate: "reduce", freq: 12, score: 9.1, collocate: "food", freq: 8, score: 7}, 37)'],
    ["a quote left open", 'root = CollocationTable("s", "waste, 4, 4, "ll4", [{collocate: "reduce", freq: 12, score: 9.1}], 37)'],
  ])("a card whose code is wrong asks to be written again: %s (B86)", async (_, lang) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("结果卡未能显示，请重新生成")).toBeTruthy();
    expect(container.textContent!.trim()).toBe("结果卡未能显示，请重新生成");
  });

  it("a card with a slip in an optional field or one row stays; while it is written, nothing is said", async () => {
    const card = 'root = CollocationTable("s", "waste", 5, 5, "ll4", [{collocate: "reduce", freq: 12, score: 9.1}, {collocate: "food"}], "37")';
    const { unmount } = wrap(<UiBlock lang={card} />);
    expect(await screen.findByText("reduce")).toBeTruthy();
    expect(screen.queryByText("旧版本结果，请重新检索或重算")).toBeNull();
    unmount();
    wrap(<UiBlock lang={'root = CollocationTable("s", "wa'} streaming />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("旧版本结果，请重新检索或重算")).toBeNull();
  });

  it("a card written to its end is judged once it is finished; another one after it is drawn", async () => {
    const old = 'root = CollocationTable("s", "waste", 5, "logdice", [{collocate: "reduce", freq: 12, score: 9.1}], 37)';
    const now = 'root = CollocationTable("s", "waste", 5, 5, "ll4", [{collocate: "reduce", freq: 12, score: 9.1}], 37)';
    let show: (v: { lang: string; streaming: boolean }) => void = () => {};
    const Live = () => {
      const [v, setV] = useState({ lang: old, streaming: true });
      show = setV;
      return <UiBlock {...v} />;
    };
    wrap(<Live />);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText("旧版本结果，请重新检索或重算")).toBeNull();
    act(() => show({ lang: old, streaming: false }));
    expect(await screen.findByText("旧版本结果，请重新检索或重算")).toBeTruthy();
    act(() => show({ lang: now, streaming: false }));
    expect(await screen.findByText("reduce")).toBeTruthy();
    expect(screen.queryByText("旧版本结果，请重新检索或重算")).toBeNull();
  });

  it("renders OpenUI Lang through the official renderer", async () => {
    wrap(<UiBlock lang={'root = Callout("warning", "结果只含前 50 行")'} />);
    expect(await screen.findByText("结果只含前 50 行")).toBeTruthy();
    expect(document.querySelector(".callout.warning")).toBeTruthy();
  });
});

describe("P3 annotation components", () => {
  const TREE = [
    'root = DependencyTree("doc1", 3, tokens, arcs, [3])',
    'tokens = [{index: 1, form: "他们", pos: "r"}, {index: 2, form: "翻译", pos: "v"}, {index: 3, form: "这本书", pos: "n"}, {index: 4, form: "。", pos: "x"}]',
    'arcs = [{head: 2, dep: 1, label: "nsubj"}, {head: 0, dep: 2, label: "root"}, {head: 2, dep: 3, label: "obj"}, {head: 2, dep: 4, label: "punct"}]',
  ].join("\n");

  it("a job that has just been queued has no total yet", async () => {
    wrap(<UiBlock lang={'root = JobStatus("72080415-28d2", "export", "queued", {done: 0, total: null, message: "导出检索结果（CSV）已排队"})'} />);
    expect(await screen.findByText("导出检索结果（CSV）已排队")).toBeTruthy();
    expect(screen.queryByText(/旧版本结果/)).toBeNull();
  });

  it("renders DependencyTree from OpenUI Lang with arcs, root tick and highlight", async () => {
    wrap(<UiBlock lang={TREE} />);
    expect(await screen.findByText("依存树")).toBeTruthy();
    const svg = document.querySelector("svg.depsvg")!;
    expect(svg.getAttribute("aria-label")).toBe("依存树：他们 翻译 这本书 。");
    const arcs = [...svg.querySelectorAll(".darc")].map((g) => `${g.getAttribute("data-dep")}>${g.getAttribute("data-head")}`);
    expect(arcs.sort()).toEqual(["1>2", "2>0", "3>2", "4>2"]);
    expect(svg.querySelector(".darc.root text")!.textContent).toBe("root");
    expect(svg.querySelector(".dtk.hl .dtk-form")!.textContent).toBe("这本书");
    const link = screen.getByRole("link", { name: /在标注中打开/ });
    expect(link.getAttribute("href")).toBe("/p/p1/annotate?doc=doc1&s=3");
  });

  it("renders AnnotationDiff from OpenUI Lang", async () => {
    wrap(
      <UiBlock
        lang={'root = AnnotationDiff("L9", "doc1", 3, [{form: "被", model: "ADP", human: "AUX", status: "modified"}, {form: "书", model: "NOUN", human: "NOUN", status: "confirmed"}])'}
      />,
    );
    expect(await screen.findByText("预标差异")).toBeTruthy();
    expect(screen.getByText("1 处改动")).toBeTruthy();
    // the changed token: pre-annotation struck above the human value
    const chg = document.querySelector(".dtok.chg")!;
    expect(chg.querySelector("b")!.textContent).toBe("被");
    expect(chg.querySelector('s[data-row="model"]')!.textContent).toBe("ADP");
    expect(chg.querySelector('[data-row="human"]')!.textContent).toBe("AUX");
    expect(screen.getByRole("link", { name: /在标注中打开/ }).getAttribute("href")).toBe("/p/p1/annotate?layer=L9&doc=doc1&s=3");
  });
});
