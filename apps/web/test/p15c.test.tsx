import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useSyncExternalStore } from "react";
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, KbDocument, NoteRef, Scope, SearchDefinition, StatResult, StatRow } from "../src/api";

const shellListeners = new Set<() => void>();
const shell = {
  projectId: "p1",
  scope: { corpus_id: "parallel" } as Scope,
  setScope: (s: Scope) => {
    shell.scope = s;
    shellListeners.forEach((l) => l());
  },
  pickScope: () => {},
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
function useShellMock() {
  useSyncExternalStore(
    (l) => {
      shellListeners.add(l);
      return () => shellListeners.delete(l);
    },
    () => shell.scope,
  );
  return shell;
}
vi.mock("../src/components/shell/shell", () => ({ useShell: useShellMock, useOptionalShell: useShellMock }));
vi.mock("../src/components/shell/AppShell", () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
// jsdom draws no charts: which rows it is given
vi.mock("../src/features/stats/StatChart", async (original) => ({
  ...(await original<typeof import("../src/features/stats/StatChart")>()),
  StatChart: ({ stat }: { stat: StatResult }) => <div data-testid="chart">{stat.rows.map((r) => r.key).join(" ")}</div>,
}));

import { ExcerptsProvider } from "../src/components/global/excerpts";
import { ResultContext } from "../src/components/results/cards";
import Help from "../src/features/help/Help";
import { QUERY_ROWS, SYNTAX_ROWS } from "../src/features/help/content";
import { NoteEditor } from "../src/features/knowledge/Notes";
import { queryExample, queryExamples } from "../src/features/search/examples";
import { readSearch } from "../src/features/search/links";
import Stats, { paramLine } from "../src/features/stats/Stats";
import { BreakdownTableCard, TranslationTableCard } from "../src/openui/statCards";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const AT = "2026-12-13T00:00:00Z";
const OWNER = { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: false };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const corpus = (id: string, name: string, language: string, sentences: number, more: Partial<Corpus> = {}) =>
  ({ id, project_id: null, name, language, parallel: false, status: "ready", index_version: "v1", stats: { documents: 2, sentences, tokens: 20 }, meta: {}, ...more }) as Corpus;
const CORPORA = [
  corpus("parallel", "平行语料", "en", 10, { project_id: "p1", parallel: true, meta: { languages: ["en", "zh"] } }),
  corpus("own", "自己的中文", "zh", 9000, { project_id: "p1" }),
  corpus("ud", "UD 中文", "zh", 50),
  corpus("wiki", "维基百科中文", "zh", 400),
  corpus("wiki-new", "还没建好", "zh", 900, { status: "indexing" }),
  corpus("tatoeba", "Tatoeba", "en", 700, { parallel: true }),
];

type Call = { path: string; query: URLSearchParams; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
function mockApi(more: (c: Call) => unknown = () => undefined) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const c = { path: url.pathname.replace(/^\/api/, ""), query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const own = more(c);
    if (own !== undefined) return own instanceof Response ? own : json(own);
    if (c.path === "/auth/me") return json(OWNER);
    if (c.path === "/corpora") return json({ items: CORPORA, total: CORPORA.length });
    if (c.path === "/projects/p1") return json({ id: "p1", name: "联调", role: "owner" });
    if (c.path === "/projects/p1/stoplists") return json([{ id: "sl1", project_id: "p1", name: "英文功能词", count: 2, updated_at: AT, updated_by: null }]);
    if (c.path === "/projects/p1/layers") return json({ items: [{ id: "pos1", project_id: "p1", corpus_id: "parallel", kind: "pos", name: "人工校对", status: "ready", progress: {} }], total: 1 });
    if (c.path.endsWith("/metadata-fields")) return json([]);
    return json({ items: [], total: 0 });
  });
  return calls;
}

function Address() {
  const l = useLocation();
  return <output data-testid="address">{l.pathname + l.search}</output>;
}
const opened = () => readSearch(new URLSearchParams(screen.getByTestId("address").textContent!.split("?")[1]));
function show(node: React.ReactNode, at = "/p/p1/stats") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], OWNER);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[at]}>
            <Address />
            <ResultContext.Provider value={{ projectId: "p1", scope: null }}>
              <Routes>
                <Route path="/p/:projectId/search" element={null} />
                <Route path="/p/:projectId/help" element={<Help />} />
                <Route path="/p/:projectId/*" element={node} />
              </Routes>
            </ResultContext.Provider>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.scope = { corpus_id: "parallel" };
});

/* ---------- 候选译法 ---------- */

const definition: SearchDefinition = { query: "意思", scope: { corpus_id: "parallel" }, match: "word", case_sensitive: false, script_variants: false, no_cross: false };
const row = (order: number, item: string, cooc: number, target_freq: number, dice: number, hidden = false): StatRow => ({
  key: item,
  order,
  hidden,
  values: { item, cooc, pct: (cooc / 4) * 100, target_freq, dice, ll: 1 },
  search: { ...definition, aligned: { op: "+", query: `"${item}"` }, no_cross: false },
});
/** contracts/p15-c.md 3.1: ten sentences with a translation, four of them with a hit. */
const ROWS = [row(1, "meaning", 3, 3, 6 / 7), row(2, "the", 3, 6, 0.6, true), row(3, "word", 1, 2, 1 / 3)];

function result(rows: StatRow[], showHidden = false): StatResult {
  const visible = rows.filter((r) => !r.hidden);
  const shown = showHidden ? rows : visible;
  return {
    id: "st1",
    project_id: "p1",
    method: "translations",
    scope: { corpus_id: "parallel", subcorpus_id: null, name: "平行语料" },
    index_version: "v1",
    created_at: AT,
    params: { search: { definition }, unit: "word", measure: "dice", min_freq: 1, stoplist: { id: "sl1", name: "英文功能词", words: ["the", "of"], count: 2 } },
    totals: { tokens: 60, hit_sentences: 4, aligned_sentences: 4, unaligned: 0, rows_total: rows.length, hidden: rows.length - visible.length, rows_visible: visible.length },
    columns: [
      { key: "item", label: "译文词", type: "string" },
      { key: "cooc", label: "共现句数", type: "number" },
      { key: "pct", label: "占命中句 %", type: "number" },
      { key: "target_freq", label: "目标侧句数", type: "number" },
      { key: "dice", label: "Dice", type: "number" },
      { key: "ll", label: "LL", type: "number" },
    ],
    rows: shown,
    row_count: visible.length,
    paging: { page: 1, page_size: 100, total: shown.length, show_hidden: showHidden },
  } as unknown as StatResult;
}
const table = () => [...document.querySelectorAll(".stat-tbl tbody tr")].map((tr) => [...tr.querySelectorAll("td")].slice(0, 6).map((td) => td.textContent));
const NOTE = "按对齐句内共现排序，需核对例句";

describe("候选译法 (contracts/p15-c.md 2.1, 3.1)", () => {
  const answer = (rows: StatRow[]) =>
    mockApi(({ path, query, body }) => {
      if (path === "/stats/st1") return result(rows, query.get("show_hidden") === "true");
      if (path === "/stats/translations" && body) return { id: "j1", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st1" } };
      return undefined;
    });

  it("hides the words of the stop list without changing the other rows, and shows them at their place", async () => {
    answer(ROWS);
    show(<Stats />, "/p/p1/stats?stat=st1");
    await waitFor(() => expect(table()).toEqual([
      ["1", "meaning", "3", "75.000", "3", "0.857"],
      ["3", "word", "1", "25.000", "2", "0.333"],
    ]), WAIT);
    const meta = document.querySelector(".res-basis")!.textContent!;
    expect(document.querySelector(".res-stop")!.textContent).toContain("停用词表「英文功能词」隐藏 1 项，其余各行的数不变");
    expect(meta).toContain("命中句 4");
    expect(screen.getByText(NOTE)).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: "显示已隐藏项" }));
    await waitFor(() => expect(table()[1]).toEqual(["2", "the停用词", "3", "75.000", "6", "0.600"]), WAIT);
    expect(document.querySelector("tr.row-hidden")!.textContent).toContain("the");
    // 前 10 never has the hidden words
    expect(screen.getByTestId("chart").textContent).toBe("meaning word");
  }, SLOW);

  it("says when the stop list holds every word, and has no note over an empty table", async () => {
    answer([row(1, "the", 3, 6, 0.6, true), row(2, "of", 2, 4, 0.5, true)]);
    show(<Stats />, "/p/p1/stats?stat=st1");
    expect(await screen.findByText("全部 2 项都在停用词表「英文功能词」中，已隐藏", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  }, SLOW);

  it("计算 sends the stop list chosen, and no number of rows", async () => {
    const calls = answer(ROWS);
    show(<Stats />, "/p/p1/stats?stat=st1");
    fireEvent.click(await screen.findByRole("button", { name: /调整参数/ }, WAIT));
    expect(document.querySelector(".params")!.textContent).not.toContain("显示");
    await waitFor(() => expect(document.querySelector(".params")!.textContent).toContain("英文功能词 · 2 词"), WAIT);
    fireEvent.click(document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!);
    await waitFor(() => expect(calls.some((c) => c.path === "/stats/translations")).toBe(true), WAIT);
    const body = calls.find((c) => c.path === "/stats/translations")!.body;
    expect(body).toMatchObject({ project_id: "p1", unit: "word", measure: "dice", min_freq: 1, stoplist_id: "sl1" });
    expect(body).not.toHaveProperty("top");
    expect(body).not.toHaveProperty("min_range");
  }, SLOW);

  it("the assistant's card names the stop list and carries the note", async () => {
    answer(ROWS);
    show(<TranslationTableCard stat_id="st1" query="意思" measure="dice" rows={[{ item: "meaning", cooc: 3, pct: 75, score: 6 / 7, key: "meaning" }]} />);
    const card = document.querySelector<HTMLElement>(".ou")!;
    expect(within(card).getByText("候选译法")).toBeTruthy();
    expect(within(card).getByText(NOTE)).toBeTruthy();
    expect(card.textContent).toContain("0.857");
    await waitFor(() => expect(card.querySelector(".ou-head")!.textContent).toContain("停用词表「英文功能词」隐藏 1 项"), WAIT);
  });
});

/* ---------- 帮助 ---------- */

describe("help examples (contracts/p15-c.md 2.2)", () => {
  it("open in the largest built-in corpus of their language; one without a corpus in the current range", async () => {
    mockApi(({ path }) => (path === "/help/metrics" ? { style: "gbt7714", items: [] } : undefined));
    show(null, "/p/p1/help");
    const [first] = await screen.findAllByRole("button", { name: "检索 语言/n" });
    fireEvent.mouseEnter(first);
    expect(await screen.findByText("在「维基百科中文」中检索", {}, WAIT)).toBeTruthy();
    fireEvent.click(first);
    expect(opened().definition).toMatchObject({ query: "语言/n", scope: { corpus_id: "wiki" } });
  });

  it("without a built-in corpus in the current range; by characters where the rule says so; labels are only copied", async () => {
    mockApi(({ path }) => (path === "/help/metrics" ? { style: "gbt7714", items: [] } : undefined));
    const { unmount } = show(null, "/p/p1/help");
    fireEvent.click((await screen.findAllByRole("button", { name: "检索 go to" }))[0]);
    expect(opened().definition).toMatchObject({ query: "go to" });
    expect(opened().definition).not.toHaveProperty("scope");
    unmount();

    show(null, "/p/p1/help");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "复制 go[时态]" })).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "检索 go[时态]" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "检索 自己的语言" }));
    expect(opened().definition).toMatchObject({ query: "自己的语言", match: "substring" });
  });

  it("every example has its language, except those that need labels", () => {
    const examples = [...QUERY_ROWS.flatMap((r) => r.examples), ...SYNTAX_ROWS.flatMap((r) => r.here.filter((x) => typeof x !== "string"))];
    expect(examples.filter((e) => !e.lang).map((e) => e.q)).toEqual(["[偏误:时态]", "go[时态]"]);
    expect(examples.filter((e) => e.lang !== (/\p{Script=Han}|^\/|v"/u.test(e.q) ? "zh" : "en") && e.lang).map((e) => e.q)).toEqual([]);
  });

  it("a parallel corpus with Chinese has the Chinese examples; the query box shows the first", () => {
    expect(queryExamples({ language: "en", meta: { languages: ["en", "zh"] } })).toEqual(["需要/v +工作", "语言", "的"]);
    expect(queryExamples({ language: "fr" })).toEqual(["langue/n", "de"]);
    expect(queryExample({ language: "en" })).toBe("take/v +place");
  });
});

/* ---------- 笔记的引用 ---------- */

describe("what a note cites (contracts/p15-c.md 2.3)", () => {
  const kept: SearchDefinition = { ...definition, query: "energy", aligned: { op: "+", query: "能源" }, layers: { pos: "pos1" }, collocate: { word: "policy", window_left: 5, window_right: 5, unit: "word" } };
  const search = (ref: Record<string, unknown>): NoteRef => ({ kind: "search", ref }) as NoteRef;
  const note = (refs: NoteRef[]) =>
    ({ id: "n1", project_id: "p1", kind: "note", title: "笔记", body: "", status: "ready", refs, created_at: AT, updated_at: AT }) as unknown as KbDocument;
  const rows = () => [...document.querySelectorAll<HTMLElement>(".ref-row")];

  it("a search reads as its query, conditions and count, and opens with all of them", async () => {
    mockApi();
    show(
      <NoteEditor
        editable
        note={note([
          search({ search: { definition: kept, counts: { hits: 86, sentences: 80, documents: 9, complete: true }, index_version: "v1" }, conditions: "…" }),
          search({ search: { definition, counts: { hits: 50, sentences: 1, documents: 1, complete: false } } }),
          search({ query: "旧查询", scope: { corpus_id: "wiki" } }),
        ])}
      />,
      "/p/p1/kb",
    );
    await waitFor(() => expect(rows()[0].textContent).toBe("检索energy · 译文含 能源 · 标注层：词性「人工校对」 · 搭配词「policy」· 左 5 — 右 5· 86 次"), WAIT);
    expect(rows()[1].textContent).toBe("检索意思· 计数未完成");
    // kept before searches were recorded whole: nothing to open
    expect(rows()[2].querySelector("a")).toBeNull();
    fireEvent.mouseEnter(rows()[2].querySelector(".ellipsis")!);
    expect(await screen.findByText("旧版本结果，请重新检索或重算", {}, WAIT)).toBeTruthy();
    fireEvent.click(rows()[0].querySelector("a")!);
    expect(opened().definition).toEqual(kept);
  });

  it("a statistic reads as its method and the row's item", async () => {
    mockApi();
    const stat = (ref: Record<string, unknown>): NoteRef => ({ kind: "stat", ref }) as NoteRef;
    const refs = [
      stat({ stat_id: "st1", method: "translations", row_key: "meaning", row_label: "meaning" }),
      stat({ stat_id: "st2", method: "frequency" }),
      stat({ stat_id: "st3", method: "text_metrics", row_key: "3db59eb3-4f5e-456d-bc72-225c4b70d6dc", row_label: "EEB_01" }),
      // kept before the row had its name
      stat({ stat_id: "st4", method: "vocab_profile", row_key: "3db59eb3-4f5e-456d-bc72-225c4b70d6dc" }),
    ];
    show(<NoteEditor editable note={note(refs)} />, "/p/p1/kb");
    expect(rows().map((r) => r.textContent)).toEqual(["统计候选译法 · meaning", "统计频次", "统计文本指标 · EEB_01", "统计词汇等级"]);
    expect(rows()[0].querySelector("a")!.getAttribute("href")).toBe("/p/p1/stats?stat=st1");
  });
});

/* ---------- 统计页：doc/reviews/2026-12-13-p15-b-ui-review.md ---------- */

describe("a statistic keeps its range and conditions (B97, B98, B108, B115)", () => {
  function Back() {
    const navigate = useNavigate();
    return <button onClick={() => navigate(-1)}>后退</button>;
  }
  it("计算 puts the new result into the address, and going back from another one shows it again", async () => {
    mockApi(({ path, body }) => {
      if (path === "/stats/st1") return result(ROWS);
      if (path === "/stats/st2") return { ...result(ROWS.slice(0, 1)), id: "st2" };
      if (path === "/stats/translations" && body) return { id: "j1", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "st2" } };
      return undefined;
    });
    show(<><Link to="/p/p1/stats?stat=st1">原结果</Link><Back /><Stats /></>, "/p/p1/stats?stat=st1");
    fireEvent.click(await screen.findByRole("button", { name: /调整参数/ }, WAIT));
    fireEvent.click(document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!);
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/p/p1/stats?tool=translations&stat=st2"), WAIT);
    await waitFor(() => expect(table()).toHaveLength(1), WAIT);

    fireEvent.click(screen.getByRole("link", { name: "原结果" }));
    await waitFor(() => expect(table()).toHaveLength(2), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "后退" }));
    await waitFor(() => expect(table()).toHaveLength(1), WAIT);
    expect(screen.getByTestId("address").textContent).toBe("/p/p1/stats?tool=translations&stat=st2");
  }, SLOW);

  const energy = (scope: Scope, label = "A") => ({ label, search: { definition: { ...definition, query: "energy", scope }, index_version: "v1" } });
  it("对比 names every range, and an item without a name of its own by its query", () => {
    const compare = (items: unknown[], item_scopes: string[]) =>
      ({ ...result([]), method: "compare", scope: { corpus_id: "parallel", subcorpus_id: "s1", name: "早期八篇" }, params: { items, item_scopes } }) as unknown as StatResult;
    const [early, late] = [{ subcorpus_id: "s1" }, { subcorpus_id: "s2" }];
    expect(paramLine(compare([energy(early, "早期"), energy(late, "晚期")], ["早期八篇", "晚期八篇"]))).toBe("早期八篇 / 晚期八篇 · 早期 / 晚期");
    expect(paramLine(compare([energy(early), energy(late, "B")], ["早期八篇", "晚期八篇"]))).toBe("早期八篇 / 晚期八篇 · energy");
  });

  it("按此范围继续 brings the conditions back, and 计算 counts with them", async () => {
    shell.scope = { corpus_id: "own" };
    const search = { ...definition, query: "energy", layers: { pos: "pos1" }, aligned: { op: "+" as const, query: "能源" } };
    const stat = { ...result([]), method: "breakdown", params: { search: { definition: search, index_version: "v1" }, by: "word" }, totals: { tokens: 60, hits: 4, counted: 4, rows_total: 0 } } as unknown as StatResult;
    const calls = mockApi(({ path }) => (path === "/stats/st1" ? stat : undefined));
    show(<Stats />, "/p/p1/stats?stat=st1");
    fireEvent.click(await screen.findByRole("button", { name: /调整参数/ }, WAIT));
    expect(await screen.findByText("原结果的标注层、译文条件没有带入", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "按此范围继续" }));
    const card = () => document.querySelector(".params")!.textContent;
    await waitFor(() => expect(card()).toContain("标注层：词性「人工校对」"), WAIT);
    expect(card()).toContain("译文含 能源");
    expect(card()).not.toContain("没有带入");
    fireEvent.click(document.querySelector<HTMLButtonElement>('.params button[type="submit"]')!);
    await waitFor(() => expect(calls.some((c) => c.path === "/stats/breakdown")).toBe(true), WAIT);
    expect(calls.find((c) => c.path === "/stats/breakdown")!.body.search.definition).toMatchObject({ query: "energy", scope: { corpus_id: "parallel" }, layers: { pos: "pos1" }, aligned: { op: "+", query: "能源" } });
  }, SLOW);

  it("the assistant's card of 分解 names the translation condition", async () => {
    const stat = { ...result([]), method: "breakdown", params: { search: { definition: { ...definition, aligned: { op: "+", query: "政策" } }, index_version: "v1" }, by: "left1" } };
    mockApi(({ path }) => (path === "/stats/st1" ? stat : undefined));
    show(<BreakdownTableCard stat_id="st1" query="policy" by="left1" rows={[]} />);
    expect(await screen.findByText(/译文含 政策/, {}, WAIT)).toBeTruthy();
  });
});
