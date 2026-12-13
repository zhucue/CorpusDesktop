import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scope, SearchDefinition } from "../src/api";

/** The session's range at the start: never the one of the searches under test. */
const OTHER = { corpus_id: "other" };
const listeners = new Set<() => void>();
const shell = {
  projectId: "p1",
  scope: OTHER as Scope,
  setScope: (s: Scope) => {
    shell.scope = s;
    listeners.forEach((l) => l());
  },
  pickScope: (s: Scope) => shell.setScope(s),
  scopePicks: 0,
  scopeInfo: { corpus: null, subcorpus: null, name: "别的语料" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null as { search?: unknown; scope: unknown } | null,
  setOpenSaved: () => {},
  setAssistantContext: (c: { search?: unknown; scope: unknown } | null) => {
    shell.assistantContext = c;
    listeners.forEach((l) => l());
  },
  openPalette: () => {},
  openKeys: () => {},
};
function useMockShell() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => JSON.stringify([shell.scope, shell.assistantContext]),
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

import fixture from "../../../tests/fixtures/p15/searches.json";
import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { z } from "zod";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { CollocationTableCard, FreqChartCard, KeywordTableCard, KwicTableCard, ResultContext } from "../src/components/results/cards";
import { AlignmentGraphCard, SpanViewCard } from "../src/components/results/annot2Cards";
import { DependencyTreeCard } from "../src/components/results/annotCards";
import { TermCardView } from "../src/components/results/kbCards";
import { markSpans } from "../src/components/results/Kwic";
import { conditionText } from "../src/features/search/definition";
import { readSearch, searchHref } from "../src/features/search/links";
import Search from "../src/features/search/Search";
import AssistantDrawer from "../src/features/assistant/AssistantDrawer";
import { library } from "../src/openui/library";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const EXPIRED = "语料已更新，请重新检索";
const OUTDATED = "旧版本结果，请重新检索或重算";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  shell.assistantContext = null;
  shell.scope = OTHER;
});

const CORPORA = [
  ["zh", "语言样例", "zh", false],
  ["en", "大小写样例", "en", false],
  ["parallel", "平行语料", "en", true],
  ["other", "别的语料", "en", false],
].map(([id, name, language, parallel]) => ({ id, project_id: "p1", name, language, parallel, status: "ready", index_version: "v1", stats: { documents: 2, sentences: 5, tokens: 20 }, meta: parallel ? { languages: ["en", "zh"] } : {} }));
const LAYERS = Object.entries(fixture.layers).map(([kind, l]) => ({ id: kind, project_id: "p1", corpus_id: l.corpus, name: l.name, kind, status: "ready", label_set_id: "ls1", progress: {}, documents: {}, created_at: "2026-12-13T00:00:00Z", meta: {} }));

type Call = { path: string; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The server for one search: `hits` of it, and SEARCH_EXPIRED from the paths in `gone`. */
function mockApi(crossDefault: boolean, hits: number, gone: string[] = [], role = "owner") {
  const calls: Call[] = [];
  let n = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname.replace(/^\/api/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) calls.push({ path, body });
    if (body && gone.includes(path)) return json({ error: { code: "SEARCH_EXPIRED", message: EXPIRED } }, 409);
    if (path === "/corpora") return json({ items: CORPORA, total: CORPORA.length });
    if (path === "/projects/p1") return json({ id: "p1", name: "联调", role });
    if (path === "/projects/p1/layers") return json({ items: LAYERS, total: LAYERS.length });
    if (path === "/label-sets") return json({ items: [{ id: "ls1", project_id: "p1", name: "用法", kind: "span", language: null, labels: [{ id: "a", name: "甲" }] }], total: 1 });
    if (path.endsWith("/metadata-fields")) return json([]);
    if (path === "/corpora/en/documents/en") return json({ id: "en", corpus_id: "en", title: "en" });
    if (path === "/search/parse") return json({ ok: true, error: null, anchor: body.query, conditions: [], tokens: [], no_cross_default: crossDefault });
    if (path === "/search") {
      n += 1;
      return json({
        search_id: `s${n}`,
        ...ran(body, crossDefault),
        no_cross: body.no_cross ?? crossDefault,
        parse: { ok: true, error: null, anchor: body.query, conditions: [], tokens: [], no_cross_default: crossDefault },
        counts: { hits, sentences: hits, documents: 1, complete: true },
        sort_applied: true,
        items: [{ hit_id: "d1:0-2", document_id: "d1", document_title: "样例", sentence_index: 0, left: "", match: "命中", right: " 之后", start_cp: 0, end_cp: 2, metadata: {}, aligned: [] }],
        page: 1,
        page_size: 50,
      });
    }
    if (path === "/projects/p1/samples") return json({ layer_id: "L9", total: hits, sampled: hits, seed: 7 }, 201);
    if (path === "/projects/p1/excerpts" && body) return json({ id: "e1", project_id: "p1", ...body, created_by_name: "owner", actions: ["edit", "delete"], created_at: "2026-12-13T00:00:00Z", existing: false });
    if (path === "/projects/p1/excerpts/lookup" || path === "/projects/p1/excerpts") return json({ items: [], total: 0 });
    return json({ items: [], total: 0 });
  });
  return calls;
}

/** A file as it is written; the web has no types of Node. */
async function source(path: string): Promise<string> {
  const fs = (await import("node:fs" as string)) as { readFileSync: (path: string, encoding: "utf8") => string };
  return fs.readFileSync(path, "utf8");
}

const renderIn = (node: React.ReactNode, at: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[at]}>{node}</MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
const card = (node: React.ReactNode) => renderIn(<ResultContext.Provider value={{ projectId: "p1", scope: shell.scope }}>{node}</ResultContext.Provider>, "/p/p1/assistant");
const page = (at: string) =>
  renderIn(
    <Routes>
      <Route path="/p/:projectId/search" element={<Search />} />
      <Route path="/p/:projectId/annotate" element={<div data-testid="coding" />} />
    </Routes>,
    at,
  );

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label)!;
const entry = (name: string): [boolean, string | null] => {
  const item = screen.getByRole("menuitem", { name: new RegExp(name) });
  return [item.getAttribute("aria-disabled") === "true", item.querySelector("[title]")?.getAttribute("title") ?? null];
};
const tipOf = async (el: Element) => {
  fireEvent.mouseEnter(el.closest(".tip-host")!);
  return (await screen.findByRole("tooltip", undefined, WAIT)).textContent;
};
// 钉住 is 插入 since contracts/p17.md 2.2
const pins = () => document.querySelector<HTMLButtonElement>('button[aria-label="插入"]')!;

interface Case {
  name: string;
  definition: SearchDefinition;
  hits: number;
  conditions: string;
  cross: boolean;
}
const SHARED: Case[] = fixture.searches.map((s) => {
  const d = s.definition as SearchDefinition;
  return { ...s, definition: d, cross: d.no_cross ?? !!d.aligned };
});
/** A condition of §2.1 the shared file has no search for. */
const MORE: Case[] = [
  { name: "no_cross", definition: { scope: { corpus_id: "en" }, query: "cat the", no_cross: true }, hits: 1, conditions: "不跨句、不跨标点", cross: false },
  { name: "filter", definition: { scope: { corpus_id: "en", filter: { year: 2021 } }, query: "the" }, hits: 1, conditions: "年份 = 2021", cross: false },
];
const CASES = [...SHARED, ...MORE];

const PART_DIST = "已只看文档的一段，分布要看整篇，请先清除文档位置";
const ALONE = "单独的 […] 数的是片段，不是词，请加上词或词性";
/** Why 分布 and 分解 are off under a condition (contracts/p15-b.md §2.2, §3.3: every other combination is counted);
 * 抽样编码 and 整洁数据 always work. */
const OFF: Record<string, [string | null, string | null]> = {
  span: [null, ALONE],
  position: [PART_DIST, null],
};

describe("one search under every condition (contracts/p15-a.md 验收 9, 10)", () => {
  it.each(CASES)("$name: 打开完整结果, 抽样编码 and 钉住 keep the whole search", async ({ name, definition, hits, conditions, cross }) => {
    const whole = ran(definition, cross).definition;
    expect(conditionText(whole, LAYERS, { en: "en" })).toBe(conditions);
    const line = [definition.query, conditions].filter(Boolean).join(" · ");
    const calls = mockApi(cross, hits);

    // the assistant's card: its conditions, and the link with them and its own range
    const shown = card(
      <KwicTableCard
        search_id="s0"
        query={definition.query}
        scope_name="样例"
        counts={{ hits, sentences: hits, documents: 1 }}
        rows={[{ hit_id: "d1:0-2", left: "", match: "命中", right: " 之后", source: "样例" }]}
        total={hits}
        mode="query"
        definition={whole as unknown as Record<string, unknown>}
        index_version="v0"
      />,
    );
    await waitFor(() => expect(document.querySelector(".ou-meta")?.textContent).toBe(line), WAIT);
    await waitFor(() => expect(pins()).toBeTruthy(), WAIT);
    fireEvent.click(pins());
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/excerpts")).toBe(true), WAIT);
    const cardRef = calls.find((c) => c.path === "/projects/p1/excerpts")!.body.ref;
    expect(cardRef).toEqual({ hit_id: "d1:0-2", search: { definition: whole, search_id: "s0", index_version: "v0" } });
    const href = screen.getByRole("link", { name: /打开完整结果/ }).getAttribute("href")!;
    shown.unmount();
    calls.length = 0;

    // the page it opens runs that search
    page(href);
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    const searches = () => calls.filter((c) => c.path === "/search");
    expect(searches()).toHaveLength(1);
    expect(ran(searches()[0].body, cross).definition).toEqual(whole);
    // and tells the assistant about it
    await waitFor(() => expect(shell.assistantContext).toMatchObject({ scope: whole.scope, search: { definition: whole, search_id: "s1", index_version: "v1" } }), WAIT);

    const [dist, breakdown] = OFF[name] ?? [null, null];
    expect(button("计算").disabled).toBe(dist != null);
    fireEvent.click(button("导出"));
    await screen.findByRole("menuitem", { name: /命中 CSV/ }, WAIT);
    expect(entry("整洁数据 CSV")).toEqual([false, null]);
    expect(entry("命中 CSV")[0]).toBe(false);
    fireEvent.click(button("分析"));
    await screen.findByRole("menuitem", { name: /抽样编码/ }, WAIT);
    expect(entry("分解")).toEqual([breakdown != null, breakdown ?? "命中频次分解，结果在「命中分解」"]);
    expect(entry("每篇文档的分布")).toEqual([dist != null, dist ?? "各篇的命中、每百万词和离散度，结果在「分布」"]);
    if (definition.scope && "corpus_id" in definition.scope && definition.scope.corpus_id === "parallel") expect(entry("候选译法")[0]).toBe(breakdown != null);
    expect(entry("抽样编码")[0]).toBe(false);

    // 钉住 a row of the page
    fireEvent.click(pins());
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/excerpts")).toBe(true), WAIT);
    const ref = calls.find((c) => c.path === "/projects/p1/excerpts")!.body.ref;
    expect(ref.search).toEqual({ definition: whole, search_id: "s1", index_version: "v1" });
    expect(ref).not.toHaveProperty("scope");

    fireEvent.click(screen.getByRole("menuitem", { name: /抽样编码/ }));
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    expect(await within(dialog).findByText(line, {}, WAIT)).toBeTruthy();
    expect(dialog.querySelector(".sample-all")!.textContent!.replace(/\s/g, "")).toBe(`全部命中${hits}`);
    fireEvent.mouseDown(dialog.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByTitle("用法", {}, WAIT));
    fireEvent.click(within(dialog).getByRole("button", { name: /抽样并开始编码/ }));
    expect(await screen.findByTestId("coding", {}, WAIT)).toBeTruthy();
    expect(calls.find((c) => c.path === "/projects/p1/samples")!.body).toEqual({
      search: { definition: whole, search_id: "s1", index_version: "v1" },
      n: hits,
      layer: { name: `抽样 · ${definition.query}`, label_set_id: "ls1" },
    });
    expect(searches()).toHaveLength(1);
  }, SLOW);

  it("a filter with nothing in it is not a condition (B92)", () => {
    expect(conditionText({ query: "the", scope: { corpus_id: "en", filter: {} } })).toBe("");
  });

  it("a temporary filter of the card's range is opened with it", async () => {
    const scope = { corpus_id: "en", filter: { year: [2020] } };
    card(
      <KwicTableCard search_id="s0" query="the" scope_name="样例" counts={{ hits: 1, sentences: 1, documents: 1 }} rows={[]} total={1} definition={{ query: "the", scope }} index_version="v0" />,
    );
    const href = screen.getByRole("link", { name: /打开完整结果/ }).getAttribute("href")!;
    expect(readSearch(new URLSearchParams(href.split("?")[1])).definition.scope).toEqual({ corpus_id: "en", filter: { year: 2020 } });
    cleanup();

    const calls = mockApi(false, 1);
    page(href);
    // a single value is one value in the address
    const opened = { corpus_id: "en", filter: { year: 2020 } };
    await waitFor(() => expect(shell.assistantContext).toMatchObject({ scope: opened, search: { definition: { scope: opened } } }), WAIT);
    // the breadcrumb goes to the corpus of the search; the filter is shown, and cleared in that corpus
    expect(shell.scope).toEqual({ corpus_id: "en" });
    expect(screen.getByText(/临时筛选 · 年份 = 2020/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/search")).toHaveLength(2), WAIT);
    expect(calls.filter((c) => c.path === "/search")[1].body.scope).toEqual({ corpus_id: "en" });
  }, SLOW);

  it("区分大小写: 分解 and 候选译法 count with it", async () => {
    const calls = mockApi(true, 2);
    page(searchHref("p1", { query: "Meaning", scope: { corpus_id: "parallel" }, case_sensitive: true }));
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    fireEvent.click(button("分析"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /候选译法/ }, WAIT));
    await waitFor(() => expect(calls.some((c) => c.path === "/stats/translations")).toBe(true), WAIT);
    expect(calls.find((c) => c.path === "/stats/translations")!.body).toMatchObject({ search: { definition: { query: "Meaning", case_sensitive: true, scope: { corpus_id: "parallel" } }, index_version: "v1" } });
  }, SLOW);
});

describe("actions of the search page that write to the project (B82)", () => {
  it.each([
    ["viewer", true],
    ["annotator", true],
    ["editor", false],
  ])("%s: 抽样编码 off is %s, 保存 is there for who can", async (role, off) => {
    mockApi(false, 3, [], role);
    page(searchHref("p1", { scope: { corpus_id: "en" }, query: "the" }));
    await screen.findByText("命中", { selector: ".hit, .hit *" }, WAIT);
    if (off) expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    else await waitFor(() => expect(button("保存").disabled).toBe(false), WAIT);
    fireEvent.click(button("分析"));
    await screen.findByRole("menuitem", { name: /抽样编码/ }, WAIT);
    expect(entry("抽样编码")).toEqual([off, off ? "编辑者和负责人可用" : "从全部命中中抽样并逐条编码"]);
  }, SLOW);
});

describe("保存 (B93)", () => {
  it("keeps a temporary filter; it is off while the query differs from the search on screen", async () => {
    const calls = mockApi(false, 3);
    page(searchHref("p1", { scope: { corpus_id: "en", filter: { year: 2021 } }, query: "the" }));
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    fireEvent.change(document.querySelector("#q")!, { target: { value: "" } });
    await waitFor(() => expect(button("保存").disabled).toBe(true), WAIT);
    expect(await tipOf(button("保存"))).toBe("范围或查询式已改，请重新检索");

    fireEvent.change(document.querySelector("#q")!, { target: { value: "the" } });
    await waitFor(() => expect(button("保存").disabled).toBe(false), WAIT);
    fireEvent.click(button("保存"));
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    expect((within(dialog).getByLabelText("名称") as HTMLInputElement).value).toBe("the");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "冠词 2021" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /保.?存/ }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/queries")).toBe(true), WAIT);
    expect(calls.find((c) => c.path === "/projects/p1/queries")!.body).toMatchObject({ name: "冠词 2021", definition: { query: "the", scope: { corpus_id: "en", filter: { year: 2021 } } } });
  }, SLOW);
});

describe("annotations in the examples (B78)", () => {
  it("one that waits for a decision is dashed and says so; a confirmed one is not", () => {
    const { container } = render(
      <p>
        {markSpans("go to school", 0, [
          { start: 0, end: 2, label: "时态" },
          { start: 3, end: 5, label: "介词", suggested: true },
        ], [])}
      </p>,
    );
    expect([...container.querySelectorAll("mark")].map((m) => [m.className, m.title])).toEqual([
      ["kspan", "时态"],
      ["kspan suggested", "介词（待确认）"],
    ]);
  });
});

describe("the index changed since the search (contracts/p15-a.md §2.2)", () => {
  const open = async (path: string) => {
    const calls = mockApi(false, 3, [path]);
    // 候选译法 is offered on a parallel corpus
    page(searchHref("p1", { query: "the", scope: { corpus_id: path === "/stats/translations" ? "parallel" : "en" } }));
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    return calls;
  };
  const readOnly = async () => {
    expect((await screen.findAllByText(EXPIRED, {}, WAIT)).length).toBeGreaterThan(0);
    await waitFor(() => expect(button("分析").disabled).toBe(true), WAIT);
    expect([button("导出").disabled, button("计算").disabled, pins().disabled]).toEqual([true, true, true]);
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="排序"]')!.disabled).toBe(true);
    expect(await tipOf(button("分析"))).toBe(EXPIRED);
  };
  const menuPick = async (menu: string, item: string) => {
    fireEvent.click(button(menu));
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(item) }, WAIT));
  };

  it.each([
    ["钉住", "/projects/p1/excerpts", async () => void fireEvent.click(pins())],
    ["计算分布", "/stats/distribution", async () => void fireEvent.click(button("计算"))],
    ["整洁数据", "/stats/tidy_export", () => menuPick("导出", "整洁数据 CSV")],
    ["命中导出", "/search/export", () => menuPick("导出", "命中 CSV")],
    ["候选译法", "/stats/translations", () => menuPick("分析", "候选译法")],
    [
      "分解",
      "/stats/breakdown",
      async () => {
        fireEvent.click(button("分析"));
        fireEvent.mouseEnter(await screen.findByRole("menuitem", { name: /分解/ }, WAIT));
        fireEvent.click(await screen.findByRole("menuitem", { name: "按词形" }, WAIT));
      },
    ],
  ])("%s refused: the rows stay, every tool is off with the sentence the server gave", async (_, path, act) => {
    const calls = await open(path);
    await act();
    await waitFor(() => expect(calls.some((c) => c.path === path)).toBe(true), WAIT);
    await readOnly();
    expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy();
  }, SLOW);

  it("抽样 refused: the dialog says so and offers 重新检索, which runs the search again", async () => {
    const calls = await open("/projects/p1/samples");
    await menuPick("分析", "抽样编码");
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    fireEvent.mouseDown(dialog.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByTitle("用法", {}, WAIT));
    fireEvent.click(within(dialog).getByRole("button", { name: /抽样并开始编码/ }));
    expect(await within(dialog).findByText(EXPIRED, {}, WAIT)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检索" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/search")).toHaveLength(2), WAIT);
    expect(calls.filter((c) => c.path === "/search")[1].body).not.toHaveProperty("search_id");
    await waitFor(() => expect(button("分析").disabled).toBe(false), WAIT);

    // opened again after another search, it starts from that search
    const field = (id: string) => document.querySelector<HTMLInputElement>(`.ant-modal #${id}`)?.value;
    fireEvent.change(screen.getByLabelText("查询式"), { target: { value: "cat" } });
    await waitFor(() => expect((screen.getByRole("button", { name: /^检索$/ }) as HTMLButtonElement).disabled).toBe(false), WAIT);
    fireEvent.click(screen.getByRole("button", { name: /^检索$/ }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/search")).toHaveLength(3), WAIT);
    await waitFor(() => expect(button("分析").disabled).toBe(false), WAIT);
    await menuPick("分析", "抽样编码");
    await waitFor(() => expect([field("n"), field("name")]).toEqual(["3", "抽样 · cat"]), WAIT);
  }, SLOW);
});

/** Answers of a test before those of mockApi; undefined leaves the call to it. */
function answer(of: (path: string, body: any) => unknown) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const rest = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const own = of(new URL(String(input), "http://x").pathname.replace(/^\/api/, ""), init?.body ? JSON.parse(String(init.body)) : undefined);
    return own === undefined ? rest(input, init) : own instanceof Response ? own : json(own);
  });
}

describe("a part of the distribution", () => {
  const YEAR = { corpus_id: "en", filter: { year: [2020] } };
  const HEAD = { corpus_id: "en", filter: {}, position: { bin: 0, bins: 10 } };
  /** `cat`: 7 hits in the range, 5 of them in the part. */
  function distribution(field: string, label: string, part: Record<string, unknown>, version = () => "v1") {
    const done = { id: "jd", kind: "stats", state: "succeeded", progress: { done: 1, total: 1 }, result: { stat_id: "sd" } };
    const stat = {
      id: "sd",
      project_id: "p1",
      method: "distribution",
      params: { search: { definition: ran({ scope: { corpus_id: "en" }, query: "cat" }).definition }, by: field === "position" ? field : `meta:${field}`, bins: 10 },
      scope: { corpus_id: "en", subcorpus_id: null, name: "范围" },
      index_version: "v1",
      totals: { tokens: 20, hits: 7 },
      columns: [{ key: "bin", label: "区间", type: "string" }, { key: "hits", label: "命中", type: "number" }],
      rows: [
        { key: "0", values: { bin: label, hits: 5 }, search: ran({ scope: part, query: "cat" }).definition },
        { key: "1", values: { bin: "其余", hits: 2 }, search: ran({ scope: { corpus_id: "en" }, query: "cat" }).definition },
      ],
      row_count: 2,
      created_at: "2026-12-13T00:00:00Z",
    };
    const calls = mockApi(false, 7);
    answer((path, body) => {
      if (path === "/projects/p1/subcorpora") return { items: [{ id: "sub1", project_id: "p1", corpus_id: "en", name: "近年", filter: { year: { gte: 2019 } } }], total: 1 };
      if (path.endsWith("/metadata-fields") && field !== "position") return [{ field, type: "number", values: [2019, 2020] }];
      if (path === "/stats/distribution" || path === "/jobs/jd") return done;
      if (path === "/stats/sd") return stat;
      if (path === "/agent/health") return { ok: true, model_id: "m" };
      if (path === "/search" && JSON.stringify(body.scope) === JSON.stringify(part)) {
        calls.push({ path, body });
        const hit = { hit_id: "d1:4-7", document_id: "d1", document_title: "样例", sentence_index: 0, left: "", match: "猫", right: "", start_cp: 4, end_cp: 7, metadata: {}, aligned: [] };
        return { search_id: "s-part", ...ran(body), index_version: version(), parse: { ok: true, error: null, anchor: "cat", conditions: [], tokens: [], no_cross_default: false }, counts: { hits: 5, sentences: 5, documents: 1, complete: true }, sort_applied: true, items: [hit], page: 1, page_size: 50 };
      }
      return undefined;
    });
    return calls;
  }
  const openPart = async (label: string) => {
    await waitFor(() => expect(button("计算")?.disabled).toBe(false), WAIT);
    fireEvent.click(button("计算"));
    const part = await waitFor(() => {
      const b = document.querySelector<HTMLButtonElement>(`.distbar button[aria-label^="${label} "]`);
      expect(b).toBeTruthy();
      return b!;
    }, WAIT);
    fireEvent.click(part);
  };

  it.each([
    ["year", "2020", YEAR],
    ["position", "0–10%", HEAD],
  ])("by %s in a subcorpus: the assistant gets its search with its own count", async (field, label, part) => {
    distribution(field, label, part);
    renderIn(
      <Routes>
        <Route
          path="/p/:projectId/search"
          element={
            <>
              <Search />
              <AssistantDrawer onClose={() => {}} />
            </>
          }
        />
      </Routes>,
      searchHref("p1", { scope: { subcorpus_id: "sub1" }, query: "cat" }),
    );
    const drawer = document.querySelector<HTMLElement>(".asst-drawer")!;
    await waitFor(() => expect(shell.assistantContext).toMatchObject({ label: "当前检索 · 7 命中" }), WAIT);
    await openPart(label);
    await waitFor(() => expect(shell.assistantContext).toMatchObject({ label: "当前检索 · 5 命中" }), WAIT);
    // the input names the range of the page alone (contracts/p16.md 4.7)
    expect(drawer.querySelector(".composer-bar .pill")?.textContent).not.toContain("命中");
    expect(within(drawer).getByPlaceholderText("针对当前结果提问")).toBeTruthy();
    expect(shell.assistantContext).toMatchObject({ scope: part, search: { search_id: "s-part" } });
  }, SLOW);

  it("opened after the index changed: the page is the one of an expired search", async () => {
    distribution("year", "2020", YEAR, () => "v2");
    page(searchHref("p1", { scope: { corpus_id: "en" }, query: "cat" }));
    await openPart("2020");
    await screen.findByText("猫", {}, WAIT);
    expect(await screen.findByText(EXPIRED, {}, WAIT)).toBeTruthy();
    expect([button("分析").disabled, button("导出").disabled]).toEqual([true, true]);
    fireEvent.click(button("重新检索"));
    await waitFor(() => expect(document.querySelector(".sum-counts")!.textContent).toContain("7"), WAIT);
    expect(screen.queryByText(EXPIRED)).toBeNull();
  }, SLOW);
});

describe("查询历史", () => {
  it("searches opened by their links one after another are entered once each, with their own counts", async () => {
    mockApi(false, 5);
    // a translation condition keeps to the sentence by default
    answer((path, body) =>
      path === "/auth/me"
        ? { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false }
        : path === "/search" && body.aligned
          ? { search_id: "s-al", ...ran(body, true), parse: { ok: true, error: null, anchor: body.query, conditions: [], tokens: [], no_cross_default: true }, counts: { hits: 4, sentences: 4, documents: 1, complete: true }, sort_applied: true, items: [], page: 1, page_size: 50 }
          : undefined,
    );
    let go: (to: string) => void = () => {};
    const Go = () => {
      go = useNavigate();
      return null;
    };
    const scope = { corpus_id: "parallel" };
    const links = [
      searchHref("p1", { scope, query: "the", no_cross: false }),
      searchHref("p1", { scope, query: "policy", no_cross: true, aligned: { op: "+", query: "政策" } }),
      searchHref("p1", { scope, query: "policy", no_cross: false }),
    ];
    renderIn(
      <>
        <Go />
        <Routes>
          <Route path="/p/:projectId/search" element={<Search />} />
        </Routes>
      </>,
      links[0],
    );
    const count = () => document.querySelector(".sum-counts")?.textContent?.replace(/\s/g, "");
    await waitFor(() => expect(count()).toContain("命中5次"), WAIT);
    act(() => go(links[1]));
    await waitFor(() => expect(count()).toContain("命中4次"), WAIT);
    act(() => go(links[2]));
    await waitFor(() => expect(count()).toContain("命中5次"), WAIT);
    const entries = JSON.parse(localStorage.getItem("search-history:u1:p1")!) as { definition: SearchDefinition; hits: number }[];
    expect(entries.map((h) => [h.definition.query, !!h.definition.aligned, h.hits]).reverse()).toEqual([["the", false, 5], ["policy", true, 4], ["policy", false, 5]]);
  }, SLOW);
});

describe("the second line of the query card", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    [592, false],
    [952, true],
  ])("%i px wide with every switch: one line is %s", async (width, oneLine) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("innerWidth", 1280);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    mockApi(false, 1);
    answer((path) =>
      path === "/corpora" ? { items: [{ ...CORPORA[0], meta: { languages: ["zh", "en"] } }], total: 1 } : undefined,
    );
    page(searchHref("p1", { scope: { corpus_id: "zh" }, query: "the" }));
    expect(await screen.findByRole("button", { name: "标注层" }, WAIT)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "简繁通查" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "区分大小写" })).toBeTruthy();
    expect(document.querySelector(".q-tools")!.classList.contains("tight")).toBe(oneLine);
  }, SLOW);

  it("a refused query: the message and the rewritten query have a line of their own, in full (B85)", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("innerWidth", 1280);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(952);
    mockApi(false, 1);
    const message = "「well-known」计为 well、known 共 2 个词，请分开写";
    answer((path) =>
      path === "/corpora"
        ? { items: [{ ...CORPORA[0], meta: { languages: ["zh", "en"] } }], total: 1 }
        : path === "/search/parse"
          ? { ok: false, error: { field: "query", code: "QUERY_NOT_WORD", message, position: 0, suggestion: "well known" }, anchor: null, conditions: [], tokens: [] }
          : undefined,
    );
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = await source("src/features/search/search.css");
    shell.scope = { corpus_id: "zh" };
    page("/p/p1/search");
    fireEvent.change(document.querySelector("#q")!, { target: { value: "well-known" } });
    expect(await screen.findByText(message, {}, WAIT)).toBeTruthy();
    expect(button("检索「well known」")).toBeTruthy();
    const row = document.querySelector<HTMLElement>(".q-tools.tight")!;
    const parse = getComputedStyle(row.querySelector(".parse")!);
    expect([getComputedStyle(row).flexWrap, parse.flexBasis, parse.whiteSpace]).toEqual(["wrap", "100%", "normal"]);
    expect(getComputedStyle(row.querySelector(".parse > .bad")!).textOverflow).not.toBe("ellipsis");
    style.remove();
  }, SLOW);
});

describe("抽样编码 with a new label set", () => {
  it("refused as expired and tried again, it takes the set made the first time", async () => {
    const calls = mockApi(false, 3);
    let refuse = true;
    const sets: { id: string; name: string; kind: string; labels: unknown[] }[] = [];
    answer((path, body) => {
      if (path === "/projects/p1/label-sets") {
        const made = { id: `new${sets.length + 1}`, project_id: "p1", language: null, ...body };
        sets.push(made);
        return made;
      }
      if (path === "/label-sets") return { items: sets, total: sets.length };
      if (path === "/projects/p1/samples" && refuse) {
        calls.push({ path, body });
        return json({ error: { code: "SEARCH_EXPIRED", message: EXPIRED } }, 409);
      }
      return undefined;
    });
    page(searchHref("p1", { query: "the", scope: { corpus_id: "en" } }));
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    const openDialog = async () => {
      await waitFor(() => expect(button("分析").disabled).toBe(false), WAIT);
      fireEvent.click(button("分析"));
      fireEvent.click(await screen.findByRole("menuitem", { name: /抽样编码/ }, WAIT));
      return screen.findByRole("dialog", undefined, WAIT);
    };
    let dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "新建" }));
    fireEvent.change(await within(dialog).findByLabelText("新标签集名称", {}, WAIT), { target: { value: "隐喻" } });
    fireEvent.change(within(dialog).getByLabelText(/标签（每行一个/), { target: { value: "字面\n比喻" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /抽样并开始编码/ }));
    expect(await within(dialog).findByText(EXPIRED, {}, WAIT)).toBeTruthy();
    refuse = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检索" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/search")).toHaveLength(2), WAIT);

    dialog = await openDialog();
    // the set made is the one chosen
    await waitFor(() => expect(dialog.querySelector(".ant-select-selection-item")?.textContent).toBe("隐喻"), WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: /抽样并开始编码/ }));
    expect(await screen.findByTestId("coding", {}, WAIT)).toBeTruthy();
    expect(sets).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/projects/p1/samples").map((c) => c.body.layer.label_set_id)).toEqual(["new1", "new1"]);
  }, SLOW);
});


describe("cards of the assistant (contracts/p15-a.md §2.7)", () => {
  const rows = [{ hit_id: "d1:0-2", left: "", match: "命中", right: " 之后", source: "样例" }];
  const counts = { hits: 3, sentences: 3, documents: 1 };

  it("a search card of before: 打开完整结果 and 钉住 are off and say why", async () => {
    mockApi(false, 3);
    card(<KwicTableCard search_id="s0" query="the" scope_name="样例" counts={counts} rows={rows} total={3} />);
    expect(screen.queryByRole("link", { name: /打开完整结果/ })).toBeNull();
    expect(button("打开完整结果").disabled).toBe(true);
    expect(await tipOf(button("打开完整结果"))).toBe(OUTDATED);
    await waitFor(() => expect(pins()?.disabled).toBe(true), WAIT);
  });

  it("a semantic card pins its sentence without a search or a range", async () => {
    const calls = mockApi(false, 3);
    card(<KwicTableCard search_id="" query="我喜欢读书" scope_name="样例" counts={counts} rows={[{ ...rows[0], score: 0.8 }]} total={3} mode="semantic" />);
    await waitFor(() => expect(pins()).toBeTruthy(), WAIT);
    fireEvent.click(pins());
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/excerpts")).toBe(true), WAIT);
    expect(calls.find((c) => c.path === "/projects/p1/excerpts")!.body.ref).toEqual({ hit_id: "d1:0-2" });
  });

  it("says how many rows of the result it shows", () => {
    const freq = Array.from({ length: 20 }, (_, i) => ({ label: `词${i}`, value: 40 - i }));
    const of = (node: React.ReactNode) => {
      const { container, unmount } = card(node);
      const text = container.textContent!;
      unmount();
      return text;
    };
    expect(of(<FreqChartCard stat_id="" title="词频" unit="频次" rows={freq} top={20} total={37} />)).toContain("前 20 项，共 37 项");
    const words = Array.from({ length: 20 }, (_, i) => ({ collocate: `c${i}`, word: `w${i}`, freq: 9, target_freq: 9, reference_freq: 1, score: 5 }));
    expect(of(<CollocationTableCard stat_id="" node="the" window_left={5} window_right={5} measure="mi" rows={words} total={37} />)).toContain("前 20 项，共 37 项");
    expect(of(<KeywordTableCard stat_id="" target="甲" reference="乙" measure="ll" rows={words} total={20} />)).toMatch(/(?<!前 )20 项/);
  });

  it("搭配 and 关键词 say what they are sorted by; what the card is of is written in full beside the count (B87, B89)", async () => {
    const words = [{ collocate: "c", word: "w", freq: 9, target_freq: 9, reference_freq: 1, score: 5 }];
    const head = (node: React.ReactNode) => {
      const { container, unmount } = card(node);
      const seen = [".ou-meta", ".ou-count"].map((s) => container.querySelector(`.ou-head ${s}`)!.textContent);
      unmount();
      return seen;
    };
    const node = "waste|recycling|food|energy|environmental|reduction";
    expect(head(<CollocationTableCard stat_id="" node={node} window_left={4} window_right={4} measure="ll4" rows={words} total={99} />)).toEqual([`${node} · 左 4 — 右 4 · 按 LL 排序`, "前 1 项，共 99 项"]);
    // keywords come by LL, or in the order of the words asked for: the result says which
    for (const [sort, order] of [["likelihood", " · 按 LL 排序"], ["items", " · 按指定次序"], [undefined, ""]] as const) {
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ id: "kw", method: "keywords", params: { sort }, rows: [] }));
      const { container, unmount } = card(<KeywordTableCard stat_id="kw" target="甲" reference="乙" measure="ll4" rows={words} total={30} />);
      await waitFor(() => expect(container.querySelector(".ou-meta")!.textContent).toBe(`甲 对 乙${order}`), WAIT);
      expect(container.querySelector(".ou-count")!.textContent).toBe("前 1 项，共 30 项");
      unmount();
    }
  });

  it("what is pinned from a card names it as the reader knows it (B95)", async () => {
    const words = [{ collocate: "c", word: "w", freq: 9, target_freq: 9, reference_freq: 1, score: 5 }];
    const tokens = [1, 2].map((index) => ({ index, form: `t${index}`, pos: "NOUN" }));
    const CARDS: [string, React.ReactNode][] = [
      ["助手 · 频次", <FreqChartCard stat_id="" title="词频" unit="频次" rows={[{ label: "the", value: 2 }]} top={20} />],
      ["助手 · 搭配", <CollocationTableCard stat_id="" node="the" window_left={5} window_right={5} measure="ll4" rows={words} />],
      ["助手 · 关键词", <KeywordTableCard stat_id="" target="甲" reference="乙" measure="ll4" rows={words} />],
      ["助手 · 片段标注 · 句 1", <SpanViewCard document_id="d1" sentence_index={0} text="t1 t2" spans={[]} relations={[]} />],
      ["助手 · 词对齐", <AlignmentGraphCard src_tokens={["a"]} tgt_tokens={["甲"]} links={[]} />],
      ["助手 · 依存树 · 句 1", <DependencyTreeCard document_id="d1" sentence_index={0} tokens={tokens} arcs={[]} />],
      ["助手 · 术语", <TermCardView term_id="" term="market" translations={[]} definition="市场" domain="" examples={[]} status="confirmed" />],
    ];
    for (const [name, node] of CARDS) {
      const calls = mockApi(false, 1);
      const { unmount } = card(node);
      await waitFor(() => expect(pins()).toBeTruthy(), WAIT);
      fireEvent.click(pins());
      await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/excerpts")).toBe(true), WAIT);
      expect(calls.find((c) => c.path === "/projects/p1/excerpts")!.body.source).toBe(name);
      unmount();
      vi.restoreAllMocks();
    }
  }, SLOW);

  it("a row opens the search its result has for it by the key (contracts/p15-b.md 第八节)", async () => {
    mockApi(false, 1);
    const search = { query: "The", scope: { corpus_id: "en" }, match: "word", case_sensitive: true, script_variants: false, no_cross: false };
    answer((path) => (path === "/stats/st1/rows/search" ? { search } : path === "/stats/st1" ? { id: "st1", method: "frequency", params: {}, totals: {}, columns: [], rows: [] } : undefined));
    renderIn(
      <Routes>
        <Route
          path="/p/:projectId/assistant"
          element={
            <ResultContext.Provider value={{ projectId: "p1", scope: shell.scope }}>
              <FreqChartCard
                stat_id="st1"
                title="词频"
                unit="频次"
                rows={[{ label: "The", value: 2, key: "The" }, { label: "旧的", value: 1 }]}
                top={20}
              />
            </ResultContext.Provider>
          }
        />
        <Route path="/p/:projectId/search" element={<Search />} />
      </Routes>,
      "/p/p1/assistant",
    );
    // a row of an old conversation has no key
    const old = (await screen.findByText("旧的")).closest(".hbar")!;
    expect([old.getAttribute("role"), old.getAttribute("title")]).toEqual([null, OUTDATED]);
    fireEvent.click(screen.getByText("The").closest('[role="button"]')!);
    await waitFor(() => expect(document.querySelector(".kwic tr[data-row]")).toBeTruthy(), WAIT);
    expect((screen.getByRole("checkbox", { name: "区分大小写" }) as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(shell.assistantContext?.search).toBeTruthy(), WAIT);
    expect(shell.assistantContext).toMatchObject({ search: { definition: search } });
  }, SLOW);

  it("the component catalog is the agent's, parameter by parameter (§三, openui/library.tsx)", async () => {
    const catalog = await source("../../services/agent/src/components.ts");
    // the agent's file up to its list of components is plain JavaScript over zod
    const body = catalog.slice(catalog.indexOf("const rowKey"), catalog.indexOf("export const COMPONENTS")).replace(/^export /gm, "");
    const names = [...body.matchAll(/^const (\w+) = defineComponent/gm)].map((m) => m[1]);
    const theirs = new Function("z", "defineComponent", `${body}; return [${names.join(",")}];`)(z, defineComponent) as Parameters<typeof createLibrary>[0]["components"];
    expect(names.length).toBeGreaterThan(15);
    const shape = (c: { props: unknown }) => JSON.stringify(z.toJSONSchema(c.props as z.ZodType));
    for (const c of theirs) {
      const ours = library.components[c.name];
      expect(ours, c.name).toBeTruthy();
      expect(shape(ours), c.name).toBe(shape(c));
    }
  });
});
