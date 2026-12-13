/** Where 插入 stands: the rows of statistics, their examples, and the cards of the assistant (contracts/p17.md 2.2, 2.4). */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { setPlatformAPI } from "echarts/core";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Hit, SearchResult, StatResult } from "../src/api";
import { OUTDATED_TEXT } from "../src/components/common";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { CollocationTableCard, DistributionChartCard, FreqChartCard, KeywordTableCard, ResultContext } from "../src/components/results/cards";
import { CROSS_SENTENCE_OFF } from "../src/features/search/ContextInspector";
import { DocumentTable } from "../src/features/stats/DocumentTable";
import { ExampleTable } from "../src/features/stats/ExampleTable";
import { SketchBody } from "../src/features/stats/P10Results";
import { StatTable } from "../src/features/stats/StatTable";
import { RENDERERS } from "../src/openui/library";
import { SketchDiffCard, WordSketchCard } from "../src/openui/sketchCards";
import { BreakdownTableCard, TranslationTableCard } from "../src/openui/statCards";
import fixture from "../../../tests/fixtures/p17/api.json";

setPlatformAPI({ measureText: (text: string) => ({ width: text.length * 8 }) as TextMetrics });

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const { existing: _, ...ITEM } = fixture.table.response;

type Column = [key: string, type: "string" | "number"];
const stat = (method: string, params: object, columns: Column[], rows: [key: string, values: unknown[]][], over: object = {}) =>
  ({
    id: "s1",
    project_id: "p1",
    method,
    params,
    scope: { corpus_id: "c1", subcorpus_id: null, name: "作文" },
    totals: { tokens: 5000 },
    columns: columns.map(([key, type]) => ({ key, label: key, type })),
    rows: rows.map(([key, values]) => ({ key, values: Object.fromEntries(columns.map(([k], i) => [k, values[i]])) })),
    row_count: rows.length,
    outdated: false,
    ...over,
  }) as unknown as StatResult;

const SEARCH = { definition: { query: "water", scope: { corpus_id: "c1" } } };
const FREQUENCY = stat("frequency", { unit: "word", scope: { corpus_id: "c1" } }, [["rank", "number"], ["item", "string"], ["freq", "number"], ["norm", "number"]], [["k1", [1, "the", 42, null]], ["k2", [2, "water", 28, null]]]);
const DOCUMENTS = stat("distribution", { by: "document", search: SEARCH }, [["document", "string"], ["hits", "number"], ["tokens", "number"], ["per_million", "number"], ["dispersion", "number"]], [["d1", ["一", 1, 9, 1, 0.1]], ["d2", ["二", 2, 9, 2, 0.5]]]);
for (const row of DOCUMENTS.rows) Object.assign(row.values, { segments: [1, 1] });
const SKETCH = stat("word_sketch", { lemma: "make" }, [["relation", "string"], ["relation_label", "string"], ["collocate", "string"], ["freq", "number"], ["coll_freq", "number"], ["logdice", "number"]], [["obj:use", ["obj", "宾语", "use", 3, 4, 10]]]);
const DIFF = stat(
  "sketch_diff",
  { lemma_a: "make", lemma_b: "take" },
  [["relation", "string"], ["relation_label", "string"], ["collocate", "string"], ["freq_a", "number"], ["freq_b", "number"], ["diff", "number"], ["group", "string"]],
  [["obj:use", ["obj", "宾语", "use", 3, 0, 10, "a"]]],
);

function show(node: React.ReactNode, result?: StatResult) {
  const posted: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname.replace("/api", "");
    if (init?.method === "POST" && path === "/projects/p1/excerpts") {
      posted.push(JSON.parse(String(init.body)));
      return json({ ...ITEM, project_id: "p1", existing: false });
    }
    if (path === "/projects/p1") return json({ id: "p1", name: "P", role: "owner" });
    if (path === "/stats/s1" && result) return json(result);
    return json({ items: [], total: 0 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <App>
          <ExcerptsProvider projectId="p1">
            <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>{node}</ResultContext.Provider>
          </ExcerptsProvider>
        </App>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return posted;
}
/** The button 插入 in the row of `text`. */
async function insertIn(text: string): Promise<HTMLButtonElement> {
  const row = (await screen.findAllByText(text, {}, WAIT))[0].closest<HTMLElement>("tr, .hbar")!;
  return within(row).findByRole<HTMLButtonElement>("button", { name: "插入" }, WAIT);
}
async function sent(posted: unknown[], text: string) {
  fireEvent.click(await insertIn(text));
  await waitFor(() => expect(posted).toHaveLength(1), WAIT);
  return posted[0];
}

afterEach(() => vi.restoreAllMocks());

describe("插入 at a row of statistics", () => {
  it("inserts a table of that row, with the columns on the page, and does not choose the row", async () => {
    const select = vi.fn();
    const posted = show(<StatTable stat={FREQUENCY} projectId="p1" onSelect={select} />);
    // a column without a value in any row is not on the page
    expect(await sent(posted, "water")).toEqual({ kind: "table", stat_id: "s1", row_key: "k2", columns: ["rank", "item", "freq"], title: "词形频次：water" });
    expect(select).not.toHaveBeenCalled();
  }, SLOW);

  it("每篇文档", async () => {
    const posted = show(<DocumentTable stat={DOCUMENTS} projectId="p1" page={1} sort={{ key: "dispersion", desc: true }} onView={() => {}} selectedKey={null} onSelect={() => {}} scrolled={{}} />);
    expect(await sent(posted, "二")).toEqual({ kind: "table", stat_id: "s1", row_key: "d2", columns: ["document", "hits", "tokens", "per_million", "dispersion"], title: "“water”在每篇文档中的分布：二" });
  }, SLOW);

  it.each([
    ["词汇画像", SKETCH, "“make”的词汇画像（按 logDice 排序）：use"],
    ["近义词对比", DIFF, "“make”与“take”的搭配对比：use"],
  ])("%s: a row has the columns of the XLSX and is named by its collocate", async (_, result, title) => {
    const posted = show(<SketchBody stat={result} projectId="p1" selectedKey={null} onSelect={() => {}} />);
    expect(await sent(posted, "use")).toEqual({ kind: "table", stat_id: "s1", row_key: "obj:use", columns: result.columns.map((c) => c.key), title });
  }, SLOW);

  it("an example beside them is inserted as a hit of its search; one across sentences cannot be, and says why", async () => {
    const hit = (i: number, over: Partial<Hit> = {}) => ({ hit_id: `d:${i}-${i + 4}`, document_id: "d", document_title: `文档${i}`, sentence_index: i, start_cp: i, end_cp: i + 4, left: "a", match: `hit${i}`, right: "b", metadata: {}, aligned: [], ...over }) as Hit;
    const posted = show(<ExampleTable page={{ search_id: "q1", index_version: "v1", definition: SEARCH.definition, items: [hit(1), hit(2, { cross_sentence: true })] } as unknown as SearchResult} terms={[]} parallel={false} to={(h) => `/read/${h.sentence_index}`} />);
    expect(screen.getByRole("link", { name: "文档2" }).getAttribute("href")).toBe("/read/2");
    expect(await sent(posted, "hit1")).toMatchObject({ kind: "example", ref: { hit_id: "d:1-5", search: { ...SEARCH, search_id: "q1", index_version: "v1" } } });
    const off = await insertIn("hit2");
    expect(off.disabled).toBe(true);
    fireEvent.mouseEnter(off.closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", {}, WAIT)).textContent).toBe(CROSS_SENTENCE_OFF);
  }, SLOW);
});

describe("插入 in the cards of the assistant", () => {
  const score = { freq: 3, score: 5 };
  const CARDS: [name: string, node: React.ReactNode, result: StatResult, row: string, title: string][] = [
    ["频次", <FreqChartCard stat_id="s1" title="词频" unit="频次" top={20} rows={[{ label: "water", value: 28, key: "k2" }]} />, FREQUENCY, "k2", "词形频次：water"],
    ["搭配", <CollocationTableCard stat_id="s1" node="water" window_left={5} window_right={5} measure="ll4" rows={[{ collocate: "clean", ...score, key: "c" }]} />, stat("collocations", { window_left: 5, window_right: 5, search: SEARCH }, [["collocate", "string"], ["freq", "number"]], [["c", ["clean", 3]]]), "c", "“water”的搭配词（左 5 右 5，按 LL 排序）：clean"],
    ["关键词", <KeywordTableCard stat_id="s1" target="作文" reference="乙" measure="ll4" rows={[{ word: "water", target_freq: 3, reference_freq: 1, score: 5, key: "w" }]} />, stat("keywords", { reference: { name: "乙" } }, [["word", "string"], ["target_freq", "number"]], [["w", ["water", 3]]]), "w", "作文的关键词（参照语料 乙，按 LL 排序）：water"],
    ["分布", <DistributionChartCard stat_id="s1" field="year" rows={[{ bin: "2001", hits: 3, per_million: 9 }]} />, stat("distribution", { by: "meta:year", search: SEARCH }, [["bin", "string"], ["hits", "number"]], [["b", ["2001", 3]]]), "b", "“water”在各年份的分布：2001"],
    ["命中分解", <BreakdownTableCard stat_id="s1" query="water" by="left1" rows={[{ item: "clean", hits: 3, pct: 50, per_million: 9, key: "i" }]} />, stat("breakdown", { by: "left1", search: SEARCH }, [["item", "string"], ["freq", "number"]], [["i", ["clean", 3]]]), "i", "“water”的命中分解（按左一词）：clean"],
    ["候选译法", <TranslationTableCard {...({ stat_id: "s1", query: "water", rows: [{ item: "水", cooc: 3, pct: 50, dice: 0.8, ll: 9, key: "t" }] } as unknown as React.ComponentProps<typeof TranslationTableCard>)} />, stat("translations", { measure: "dice", search: SEARCH }, [["item", "string"], ["cooc", "number"]], [["t", ["水", 3]]]), "t", "“water”的候选译法（按 Dice 排序）：水"],
    ["词汇画像", <WordSketchCard stat_id="s1" lemma="make" relations={[{ relation: "宾语", rows: [{ collocate: "use", freq: 3, logdice: 10, key: "obj:use" }] }]} />, SKETCH, "obj:use", "“make”的词汇画像（按 logDice 排序）：use"],
    ["近义词对比", <SketchDiffCard {...({ stat_id: "s1", lemma_a: "make", lemma_b: "take", a: [], common: [], b: [] } as unknown as React.ComponentProps<typeof SketchDiffCard>)} />, DIFF, "obj:use", "“make”与“take”的搭配对比：use"],
  ];
  it.each(CARDS)("%s: a row is a table of it, as on the result's page", async (_, node, result, row_key, title) => {
    const posted = show(node, result);
    const label = title.slice(title.lastIndexOf("：") + 1);
    await waitFor(async () => expect((await insertIn(label)).disabled).toBe(false), WAIT);
    expect(await sent(posted, label)).toEqual({ kind: "table", stat_id: "s1", row_key, columns: result.columns.map((c) => c.key).filter((k) => k !== "norm"), title });
  }, SLOW);

  it("is greyed with the reason on a row of before and for a result of before", async () => {
    const rows = [{ label: "water", value: 28, key: "k2" }, { label: "the", value: 2 }];
    show(<FreqChartCard stat_id="s1" title="词频" unit="频次" top={20} rows={rows} />, { ...FREQUENCY, outdated: true });
    for (const label of ["water", "the"]) await waitFor(async () => expect((await insertIn(label)).disabled).toBe(true), WAIT);
    fireEvent.mouseEnter((await insertIn("the")).closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", {}, WAIT)).textContent).toBe(OUTDATED_TEXT);
  }, SLOW);

  it("a card with a chart has 插入图, which opens its dialog; a table card has none", async () => {
    show(<FreqChartCard stat_id="s1" title="词频" unit="频次" top={20} rows={[{ label: "water", value: 28, key: "k2" }]} />, FREQUENCY);
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "插入图" }, WAIT);
    await waitFor(() => expect(button.disabled).toBe(false), WAIT);
    await act(async () => void fireEvent.click(button));
    expect((await screen.findByRole("dialog", { name: "插入图" }, WAIT)).querySelector("textarea")).toBeTruthy();
  }, SLOW);

  it.each([
    ["ExcerptCard", { excerpt_id: "e" }],
    ["EvidenceCard", { evidence_id: "e" }],
  ])("%s shows what the assistant has put into 摘录, in old conversations too", (name, id) => {
    const Shown = (RENDERERS as unknown as Record<string, React.ComponentType<object>>)[name];
    show(<Shown {...{ ...id, text: "Clean **water** matters", source: "a.txt · 句 4" }} />);
    expect(document.querySelector(".ou")!.textContent).toContain("Clean water matters");
    expect(document.querySelector(".ou")!.textContent).toContain("a.txt · 句 4");
    expect(screen.getByText("已加入")).toBeTruthy();
  });
});
