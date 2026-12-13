import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Excerpt, KbDocument, KbSearchResult, Term } from "../src/api";
import { ResultContext } from "../src/components/results/cards";
import { locatorText } from "../src/features/knowledge/data";
import { snippetParts } from "../src/features/knowledge/highlight";
import { KbHits } from "../src/features/knowledge/KbSearch";
import { NoteEditor } from "../src/features/knowledge/Notes";
import { TermDrawer } from "../src/features/knowledge/Terms";
import { blockMarkdown, uiBlocks } from "../src/features/knowledge/uiMarkdown";
import { COMPONENTS } from "../src/openui/library";
import UiBlock from "../src/openui/UiBlock";
import fixture from "../../../tests/fixtures/p17/api.json";

const EXCERPTS = fixture.list.response.items as unknown as Excerpt[];
const EXAMPLE = EXCERPTS.find((x) => x.kind === "example")!;

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter>
          <ResultContext.Provider value={{ projectId: "p1", scope: null }}>{node}</ResultContext.Provider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

type Call = { method: string; path: string; body: unknown };
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function mockFetch(handle: (c: Call) => unknown) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const c = { method: init?.method ?? "GET", path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return json(handle(c));
  });
  return calls;
}

afterEach(() => vi.useRealTimers());

describe("knowledge base search results", () => {
  const RESULT: KbSearchResult = {
    items: [
      {
        chunk: { id: "c1", document_id: "d1", ordinal: 4, text: "归化以目标语读者为中心；异化保留原文差异。", locator: { page: 3 } },
        document: { id: "d1", title: "文化负载词研究综述.pdf", kind: "literature", source: "a.pdf" },
        score: 0.031,
        highlight: "<mark>归化</mark>以目标语读者为中心；<mark>异化</mark>保留原文差异。",
      },
      {
        chunk: { id: "c2", document_id: "d2", ordinal: 0, text: "Domestication brings the author to the reader.", locator: { heading_path: ["2 核心概念", "2.1 定义"] } },
        document: { id: "d2", title: "Venuti 笔记.md", kind: "note", source: "" },
        score: 0.016,
        highlight: null,
      },
    ],
    terms: [
      {
        id: "t1",
        project_id: "p1",
        term: "归化",
        language: "zh",
        translations: [{ language: "en", text: "domestication" }],
        definition: "",
        domain: "翻译学",
        examples: [],
        source: "manual",
        status: "confirmed",
        created_by: "u1",
        confirmed_by: "u1",
        created_at: "",
        updated_at: "",
      },
    ],
    warning: "EMBED_UNAVAILABLE",
  };

  it("renders numbered hits with server highlights, locators, the terms row and the warning", () => {
    wrap(<KbHits projectId="p1" q="domestication 归化" result={RESULT} />);
    const hits = screen.getAllByTestId("kb-hit");
    expect(hits).toHaveLength(2);
    expect([...hits[0].querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["归化", "异化"]);
    expect(hits[0].textContent).toContain("第 3 页");
    expect(hits[0].textContent).toContain("文化负载词研究综述.pdf");
    // No server highlight: query words are marked client-side (case-insensitive).
    expect([...hits[1].querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["Domestication"]);
    expect(hits[1].textContent).toContain("2 核心概念 › 2.1 定义");
    expect(screen.getByRole("button", { name: /归化 \/ domestication/ })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("已按字面检索");
    expect([...document.querySelectorAll(".kb-group")].map((g) => g.textContent)).toEqual(["文献 1", "术语 1", "笔记 1"]);
    expect(screen.getAllByRole("button", { name: /打开文档位置/ })).toHaveLength(2);
  });

  it("parses <b> highlights and formats locators", () => {
    expect(snippetParts("x", "a <b>b</b> c", [])).toEqual([
      { t: "a ", m: false },
      { t: "b", m: true },
      { t: " c", m: false },
    ]);
    // the server escapes the snippet; text renders decoded once, markup in the source stays text
    expect(snippetParts("x", "Cohen&#x27;s <mark>kappa</mark> &amp;lt;b&amp;gt; &lt;i&gt;", [])).toEqual([
      { t: "Cohen's ", m: false },
      { t: "kappa", m: true },
      { t: " &lt;b&gt; <i>", m: false },
    ]);
    expect(locatorText({ line: 12 })).toBe("第 12 行");
    expect(locatorText("第 7 页 · 3.2")).toBe("第 7 页 · 3.2");
  });
});

describe("term confirm flow", () => {
  const DRAFT: Term = {
    id: "t9",
    project_id: "p1",
    term: "显化",
    language: "zh",
    translations: [{ language: "en", text: "explicitation" }],
    definition: "译文比原文更明确。",
    domain: "翻译学",
    examples: [{ text: "他把隐含的意思说了出来。", source: "zh#1" }],
    source: "corpus",
    status: "draft",
    created_by: "u1",
    confirmed_by: null,
    created_at: "",
    updated_at: "",
  };

  function Host() {
    const [t, setT] = useState<Term | null>(DRAFT);
    return <TermDrawer term={t} editable onClose={() => setT(null)} onChange={setT} />;
  }

  it("confirms a draft with PATCH {status: confirmed} and can withdraw it", async () => {
    const calls = mockFetch((c) => ({ ...DRAFT, ...(c.body as object), confirmed_by: (c.body as Term).status === "confirmed" ? "u1" : null }));
    wrap(<Host />);
    expect(await screen.findByText("草稿")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /确认/ }));
    await waitFor(() => expect(screen.getByText("已确认")).toBeTruthy());
    expect(calls).toEqual([{ method: "PATCH", path: "/api/kb/terms/t9", body: { status: "confirmed" } }]);

    fireEvent.click(screen.getByRole("button", { name: /撤回确认/ }));
    await waitFor(() => expect(screen.getByText("草稿")).toBeTruthy());
    expect(calls[1]).toEqual({ method: "PATCH", path: "/api/kb/terms/t9", body: { status: "draft" } });
  });

  it("takes an example from 摘录: the sentence as it stands in the corpus, with its place (contracts/p17.md 2.8)", async () => {
    const calls = mockFetch((c) => (c.path.endsWith("/excerpts") ? { items: EXCERPTS, total: EXCERPTS.length } : DRAFT));
    wrap(<Host />);
    fireEvent.mouseDown(await screen.findByRole("combobox", { name: "摘录里的例句" }));
    await waitFor(() => expect([...document.querySelectorAll(".ant-select-item-option")].map((o) => o.textContent)).toEqual(["Language is a system. · a · 句 1 · 作文"]));
    fireEvent.click(document.querySelector(".ant-select-item-option")!);
    fireEvent.click(screen.getByRole("button", { name: "加入例句" }));
    const { hit_id, document_id, start_cp, end_cp } = EXAMPLE.ref;
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")).toEqual({
        method: "POST",
        path: "/api/kb/terms/t9/examples",
        body: { hit_id, document_id, start_cp, end_cp, text: "Language is a system.", source: "a · 句 1 · 作文" },
      }),
    );
  });
});

describe("note autosave", () => {
  const NOTE: KbDocument = {
    id: "n1",
    project_id: "p1",
    kind: "note",
    title: "把字句英译",
    source: "",
    meta: {},
    status: "ready",
    error: null,
    chunk_count: 0,
    created_by: "u1",
    created_at: "2026-10-27T00:00:00Z",
    updated_at: "2026-10-27T00:00:00Z",
    body: "初稿",
    refs: [{ kind: "search", ref: { search_query: "把/p", search: { definition: { query: "把/p", scope: { corpus_id: "c1" }, match: "word" }, counts: { hits: 86, complete: true } } } }],
  };
  /** The requests that write: the references read the names of corpora and layers. */
  const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");

  it("saves 1 s after the last edit, once, with the latest text", async () => {
    vi.useFakeTimers();
    const calls = mockFetch((c) => ({ ...NOTE, ...(c.body as object), updated_at: "2026-10-27T01:00:00Z" }));
    wrap(<NoteEditor note={NOTE} editable />);
    const box = screen.getByLabelText("笔记正文");
    fireEvent.change(box, { target: { value: "初稿 a" } });
    await act(async () => void vi.advanceTimersByTime(600));
    fireEvent.change(box, { target: { value: "初稿 ab" } });
    expect(screen.getByTestId("save-state").textContent).toBe("未保存");
    await act(async () => void vi.advanceTimersByTime(999));
    expect(writes(calls)).toHaveLength(0);
    await act(async () => void vi.advanceTimersByTime(1));
    await act(async () => void (await Promise.resolve()));
    // the save carries the version it started from (409 NOTE_CONFLICT when someone saved in between)
    expect(writes(calls)).toEqual([{ method: "PATCH", path: "/api/kb/documents/n1", body: { title: "把字句英译", body: "初稿 ab", base_updated_at: NOTE.updated_at } }]);
    await act(async () => void (await Promise.resolve()));
    expect(screen.getByTestId("save-state").textContent).toBe("已保存");
    // Refs panel links the stored search back to the search page.
    const ref = document.querySelector<HTMLAnchorElement>(".ref-row a")!;
    expect(ref.textContent).toBe("把/p");
    expect(ref.getAttribute("href")).toBe(`/p/p1/search?q=${encodeURIComponent("把/p")}&corpus=c1`);
  });

  it("保存 saves at once without waiting", async () => {
    vi.useFakeTimers();
    const calls = mockFetch((c) => ({ ...NOTE, ...(c.body as object) }));
    wrap(<NoteEditor note={NOTE} editable />);
    fireEvent.change(screen.getByLabelText("笔记正文"), { target: { value: "立即保存" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "保存" })));
    expect(writes(calls)).toHaveLength(1);
    expect((writes(calls)[0].body as { body: string }).body).toBe("立即保存");
    await act(async () => void vi.advanceTimersByTime(2000));
    expect(writes(calls)).toHaveLength(1);
  });

  it("插入摘录 lists the examples and texts, and puts the one chosen at the cursor with a reference (contracts/p17.md 2.8)", async () => {
    const calls = mockFetch((c) => (c.path.endsWith("/excerpts") ? { items: EXCERPTS, total: EXCERPTS.length } : { ...NOTE, ...(c.body as object) }));
    wrap(<NoteEditor note={NOTE} editable />);
    const box = screen.getByLabelText<HTMLTextAreaElement>("笔记正文");
    box.setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole("button", { name: "插入摘录" }));
    const items = await screen.findAllByRole("menuitem", { name: "Language is a system." });
    expect(items).toHaveLength(2); // a sentence of a layer and an example; the table and the figure are not there
    fireEvent.click(items[1]);
    expect(box.value).toBe("> **Language** is a system.\n>\n> —— a · 句 1 · 作文；查询式：`language`\n\n初稿");
    await waitFor(() => expect(writes(calls)).toContainEqual({ method: "POST", path: "/api/kb/documents/n1/refs", body: { kind: "excerpt", ref: { excerpt_id: EXAMPLE.id }, append: false } }));
  });

  it("takes a newer server version (basket append) while nothing is unsaved, and saves on top of it (B12)", async () => {
    const calls = mockFetch((c) => ({ ...NOTE, ...(c.body as object), updated_at: "2026-10-27T03:00:00Z" }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (n: KbDocument) => (
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter>
            <NoteEditor note={n} editable />
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    const { rerender } = render(view(NOTE));
    const appended = { ...NOTE, body: "初稿\n\n> 新摘录", updated_at: "2026-10-27T02:00:00Z", refs: [...NOTE.refs!, { kind: "excerpt" as const, ref: { text: "新摘录" } }] };
    rerender(view(appended));
    const box = screen.getByLabelText("笔记正文") as HTMLTextAreaElement;
    expect(box.value).toBe("初稿\n\n> 新摘录");
    // an older copy (a refetch overtaken by a save) does not roll the editor back
    rerender(view(NOTE));
    expect(box.value).toBe("初稿\n\n> 新摘录");
    fireEvent.change(box, { target: { value: "初稿\n\n> 新摘录\n\n补充" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "保存" })));
    expect(writes(calls)).toEqual([{ method: "PATCH", path: "/api/kb/documents/n1", body: { title: "把字句英译", body: "初稿\n\n> 新摘录\n\n补充", base_updated_at: appended.updated_at } }]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a save conflict keeps the local text to copy and stops saving", async () => {
    const calls: Call[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://x");
      calls.push({ method: init?.method ?? "GET", path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === "PATCH")
        return new Response(JSON.stringify({ error: { code: "NOTE_CONFLICT", message: "笔记已被更新（他人编辑或助手追加），请载入最新版本后合并" } }), { status: 409, headers: { "Content-Type": "application/json" } });
      return json({ ...NOTE, body: "他人的版本", updated_at: "2026-10-27T02:00:00Z" });
    });
    wrap(<NoteEditor note={NOTE} editable />);
    fireEvent.change(screen.getByLabelText("笔记正文"), { target: { value: "我的修改" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "保存" })));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("笔记已被更新（他人编辑或助手追加），请载入最新版本后合并"));
    fireEvent.change(screen.getByLabelText("笔记正文"), { target: { value: "我的修改 2" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "保存" })));
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "载入最新版本" }));
    await waitFor(() => expect((screen.getByLabelText("笔记正文") as HTMLTextAreaElement).value).toBe("他人的版本"));
    expect((screen.getByLabelText("本地内容") as HTMLTextAreaElement).value).toBe("我的修改 2");
    expect(screen.getByRole("button", { name: /复制本地内容/ })).toBeTruthy();
  });
});

describe("P4 OpenUI components", () => {
  const TERM = [
    'root = TermCard("t1", "文化负载词", tr, "标志某种文化中特有事物的词。", "翻译学", ex, "confirmed")',
    'tr = [{language: "en", text: "culture-loaded words"}, {language: "en", text: "culturemes"}]',
    'ex = [{text: "很多文化负载词很难翻译。", source: "zh#5730218"}]',
  ].join("\n");

  it("renders TermCard from OpenUI Lang with translations, examples and 打开术语", async () => {
    wrap(<UiBlock lang={TERM} />);
    expect(await screen.findByText("文化负载词")).toBeTruthy();
    expect(screen.getByText("culture-loaded words")).toBeTruthy();
    expect(screen.getByText("culturemes")).toBeTruthy();
    expect(screen.getByText("已确认")).toBeTruthy();
    expect(screen.getByText(/很多文化负载词很难翻译/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /打开术语/ });
    expect(link.getAttribute("href")).toBe(`/p/p1/knowledge?tab=terms&term=t1&tq=${encodeURIComponent("文化负载词")}`);
  });

  it("renders KbCitation from OpenUI Lang with locator text and 打开文档位置", async () => {
    wrap(
      <UiBlock
        lang={'root = KbCitation([{chunk_id: "c7", document_id: "d3", title: "文化负载词研究综述.pdf", locator: "第 7 页", text: "以异化为主、归化为辅"}, {chunk_id: "c8", document_id: "d4", title: "讲义.docx", locator: "3 策略 › 3.2", text: "零翻译"}])'}
      />,
    );
    expect(await screen.findByText("资料出处")).toBeTruthy();
    expect(screen.getByText("2 条")).toBeTruthy();
    expect(screen.getByText(/第 7 页/)).toBeTruthy();
    const links = screen.getAllByRole("link", { name: /打开文档位置/ });
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/p/p1/knowledge?doc=d3&chunk=c7", "/p/p1/knowledge?doc=d4&chunk=c8"]);
  });

  it("turns ui parts into Markdown for notes", () => {
    const [b] = uiBlocks(TERM);
    expect(b.component).toBe("TermCard");
    expect(blockMarkdown(b, "p1")).toContain("**文化负载词**（culture-loaded words、culturemes）");
    const card = { query: "翻译/v", scope_name: "UD", rows: [{ hit_id: "h", left: "已经被", match: "翻译", right: "成", source: "zh#1" }] };
    const definition = { query: "翻译/v", scope: { corpus_id: "c9" }, match: "word", case_sensitive: true, no_cross: true, aligned: { op: "+", query: "translate" } };
    const kwic = blockMarkdown({ component: "KwicTable", props: { ...card, definition } }, "p1");
    expect(kwic).toContain("**KWIC** `翻译/v` · 区分大小写 · 不跨句、不跨标点 · 译文含 translate · UD");
    expect(kwic).toContain("| 已经被 | 翻译 | 成 | zh#1 |");
    const to = new URLSearchParams(/\[打开完整结果\]\(\/p\/p1\/search\?([^)]+)\)/.exec(kwic)![1]);
    expect([to.get("q"), to.get("cs"), to.get("nc"), to.get("corpus"), to.get("tr")]).toEqual([
      "翻译/v",
      "1",
      "1",
      "c9",
      "translate",
    ]);
    // a card of before has no search to open
    expect(blockMarkdown({ component: "KwicTable", props: card }, "p1")).not.toContain("打开完整结果");
  });

  it("writes every result into the note with the names and decimals of its card", () => {
    const md = (component: string, props: Record<string, unknown>) => blockMarkdown({ component, props }, "p1");
    const key = { key: "k" };
    const notes: Record<string, [Record<string, unknown>, string[]]> = {
      KwicTable: [{ query: "water", scope_name: "EEB", rows: [{ left: "the", match: "water", right: "is", source: "a.txt" }] }, ["| the | water | is | a.txt |"]],
      FreqChart: [{ stat_id: "s", title: "词频", unit: "次", rows: [{ label: "water", value: 20, per_million: 565 }] }, ["**词频**（次）", "| water | 20 | 565 |"]],
      CollocationTable: [
        { stat_id: "s", node: "water", window_left: 5, window_right: 5, measure: "ll4", rows: [{ collocate: "enhancing", freq: 6, score: 39.702, ...key }] },
        ["· 按 LL 排序", "| 搭配词 | 共现 | LL |", "| enhancing | 6 | 39.702 |"],
      ],
      KeywordTable: [
        { stat_id: "s", target: "甲", reference: "乙", measure: "log_ratio", rows: [{ word: "water", target_freq: 20, reference_freq: 1, score: -4.3, ...key }] },
        ["| 词 | 目标 | 参照 | Log Ratio |", "| water | 20 | 1 | -4.300 |"],
      ],
      DistributionChart: [{ stat_id: "s", field: "document", rows: [{ bin: "a.txt", hits: 3, per_million: 12.5 }] }, ["| a.txt | 3 | 12.5 |"]],
      BreakdownTable: [{ stat_id: "s", query: "run", by: "left1", rows: [{ item: "to", hits: 7, pct: 35, per_million: 9.5, ...key }] }, ["按左一词", "| to | 7 | 35.000 | 9.500 |"]],
      TranslationTable: [{ stat_id: "s", query: "翻译", measure: "dice", rows: [{ item: "translate", cooc: 4, pct: 50, score: 0.5, ...key }] }, ["| 译文词 | 共现句 | 占命中句 % | Dice |", "| translate | 4 | 50.000 | 0.500 |"]],
      WordSketch: [{ stat_id: "s", lemma: "make", relations: [{ relation: "宾语", rows: [{ collocate: "decision", freq: 5, logdice: 9.1, ...key }] }] }, ["| 宾语 | decision | 5 | 9.10 |"]],
      SketchDiff: [
        { stat_id: "s", lemma_a: "big", lemma_b: "large", a: [{ collocate: "deal", relation: "修饰", freq_a: 4, freq_b: 0, diff: 3.2, ...key }], common: [], b: [] },
        ["big / large", "| 偏 big | deal | 修饰 | 4 | 0 | 3.20 |"],
      ],
      CompareChart: [{ stat_id: "s", title: "逐年", unit: "每百万词", categories: ["2019", "2020"], series: [{ name: "甲", values: [1.5, null] }], chart: "line" }, ["**逐年**（每百万词）", "| 2019 | 1.5 |", "| 2020 |  |"]],
      ExcerptCard: [{ excerpt_id: "e", text: "原句", source: "a.txt" }, ["> 原句"]],
      // conversations of before (contracts/p17.md 五)
      EvidenceCard: [{ evidence_id: "e", text: "原句", source: "a.txt" }, ["> 原句"]],
      JobStatus: [{ job_id: "12345678-x", kind: "import", state: "succeeded", progress: { done: 1, total: 1, message: "" } }, ["导入任务 #12345678：已完成"]],
      Callout: [{ tone: "info", text: "提示" }, ["> 提示"]],
      DependencyTree: [{ document_id: "d", sentence_index: 0, tokens: [{ index: 1, form: "cat", pos: "NOUN" }], arcs: [] }, ["cat/NOUN"]],
      AnnotationDiff: [{ layer_id: "l", document_id: "d", sentence_index: 0, tokens: [{ form: "cat", model: "VERB", human: "NOUN", status: "modified" }] }, ["| cat | VERB | NOUN | 已修改 |"]],
      TermCard: [{ term_id: "t", term: "归化", translations: [], definition: "策略", domain: "", examples: [], status: "confirmed" }, ["**归化**：策略"]],
      KbCitation: [{ items: [{ chunk_id: "c", document_id: "d", title: "综述", locator: "第 1 行", text: "原文" }] }, ["[综述 · 第 1 行]"]],
      SpanView: [
        { document_id: "d", sentence_index: 1, text: "他很高兴", spans: [{ start: 0, end: 1, label: "人" }, { start: 2, end: 4, label: "情绪" }], relations: [{ from: 0, to: 1, label: "感受" }] },
        ["句 2：他很高兴", "| 高兴 | 情绪 |", "- 他 → 高兴：感受", "/p/p1/annotate?doc=d&s=1&kind=span"],
      ],
      AlignmentGraph: [{ src_tokens: ["good", "morning"], tgt_tokens: ["早上", "好"], links: [{ src: [1], tgt: [2] }] }, ["| good | 好 |"]],
    };
    expect(Object.keys(notes).sort()).toEqual(COMPONENTS.map((c) => c.name).sort());
    for (const [name, [props, parts]] of Object.entries(notes)) {
      const text = md(name, props);
      for (const part of parts) expect(text).toContain(part);
      expect(text).not.toMatch(/ll4|left1|succeeded|modified|没有写入笔记/);
    }
  });
});
