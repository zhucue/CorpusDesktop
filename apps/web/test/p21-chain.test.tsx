import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedQuery, SearchDefinition, SearchRequest } from "../src/api";

const shell = vi.hoisted(() => {
  const off = () => {};
  return { projectId: "p1", scope: null as unknown, setScope: off, scopePicks: 0, scopeInfo: { corpus: null, subcorpus: null, name: "语料" }, assistantOpen: false, setAssistantOpen: off, assistantContext: null, setAssistantContext: off, setOpenSaved: off, openPalette: off, openKeys: off };
});
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell }));
vi.mock("../src/components/shell/AppShell", () => ({ PageHeader: () => null }));

import api from "../../../tests/fixtures/p21/api.json";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { Chain } from "../src/components/results/Chain";
import { KwicTableCard, ResultContext } from "../src/components/results/cards";
import { COUNT_POLL_MS } from "../src/features/search/countPoll";
import { loadHistory } from "../src/features/search/history";
import { readSearch, savedQueryParams, searchHref, type SearchOrder } from "../src/features/search/links";
import Search from "../src/features/search/Search";
import { SideCard } from "../src/features/stats/SideCard";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 40_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const OWNER = { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: false };
const EN = { corpus_id: "f005d2ac-7b43-48b4-af2d-eae07b6a0d2c" };
const CORPUS = { id: EN.corpus_id, project_id: "p1", name: "维基百科英文", language: "en", parallel: false, status: "ready", index_version: "54a68e8f92a5612d", stats: { documents: 1000, sentences: 1, tokens: 657594 }, meta: {} };
const WATER = api.random_seed.response;

beforeEach(() => {
  shell.scope = EN;
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

type Body = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Answer = (path: string, body: Body) => unknown;

/** The project's server: a search has the 194 hits of `water`, a sample without a seed is drawn with 81723. */
function mockApi(more: Answer = () => undefined) {
  const calls: { path: string; body: Body }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname.replace(/^\/api/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) calls.push({ path, body });
    const own = await more(path, body);
    if (own !== undefined) return own instanceof Response ? own : json(own);
    if (path === "/auth/me") return json(OWNER);
    if (path === "/corpora") return json({ items: [CORPUS], total: 1 });
    if (path === "/projects/p1") return json({ id: "p1", name: "联调", role: "owner" });
    if (path.endsWith("/metadata-fields")) return json([]);
    if (path === "/search/parse") return json({ ...WATER.parse, anchor: body.query });
    if (path === "/search") {
      const sample = body.sample ? { size: body.sample.size, seed: body.sample.seed ?? 81723 } : null;
      return json({ ...WATER, ...ran(body), search_id: `s${calls.length}`, seed: body.seed ?? null, page: body.page, page_size: body.page_size, sample, sampled: sample && Math.min(sample.size, 194) });
    }
    return json({ items: [], total: 0 });
  });
  return calls;
}
const searches = (calls: { path: string; body: Body }[]): SearchRequest[] => calls.filter((c) => c.path === "/search").map((c) => c.body);

let address = "";
function Address() {
  address = useLocation().search;
  return null;
}
function show(children: React.ReactNode, at = "/p/p1/search") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], OWNER);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[at]}>
            <Address />
            <Routes>
              <Route path="/p/:projectId/search" element={children} />
            </Routes>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
}
/** Each capsule as it reads, with × where it can be taken away. */
const capsules = () => [...document.querySelectorAll(".chain .cap")].map((c) => c.textContent + (c.querySelector(".cap-x") ? " ×" : ""));
const capsule = (text: string) => [...document.querySelectorAll<HTMLElement>(".chain .cap-t")].find((c) => c.textContent === text)!;
const remove = (text: string) => fireEvent.click(document.querySelector(`.chain button[aria-label="去掉“${text}”"]`)!);
const counts = () => document.querySelector(".sum-counts")?.textContent;
const queryBox = () => document.querySelector<HTMLInputElement>("#q")!;
async function add(what: "筛选" | "抽样") {
  fireEvent.click(document.querySelector(".chain .cap-add")!);
  fireEvent.click(await screen.findByRole("menuitem", { name: what }, WAIT));
  return screen.findByRole("form", { name: what }, WAIT);
}
const type = (label: string | RegExp, form: HTMLElement, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } });
const apply = () => fireEvent.click(screen.getByRole("button", { name: "应用" }));
const lastSearch = async (calls: Parameters<typeof searches>[0], n: number) => {
  await waitFor(() => expect(searches(calls)).toHaveLength(n), WAIT);
  await waitFor(() => expect(document.querySelector(".sum-pending, .kwic-scroll[style*='0.55']")).toBeNull(), WAIT);
  return searches(calls)[n - 1];
};

describe("the capsules of a search (contracts/p21.md 2.5)", () => {
  const chained = api.chain.response;
  it("read in the order they take effect; only the order can be changed where the list belongs to a row", async () => {
    const Row = () => {
      const [order, setOrder] = useState<SearchOrder>({});
      return <Chain search={chained.definition as SearchDefinition} order={order} onOrder={setOrder} />;
    };
    show(<Row />);
    expect(capsules()).toEqual(["water", "同句不含 air", "右 1–5 含 supply", "排序 右 3 词 · 频次"]);
    expect(document.querySelector(".chain .cap-add")).toBeNull();
    fireEvent.click(capsule("排序 右 3 词 · 频次"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "出处" }, WAIT));
    expect(capsules().at(-1)).toBe("排序 出处 ×");
    remove("排序 出处");
    expect(capsules().at(-1)).toBe("排序 右 3 词 · 频次");
  });

  it("written as lemma, with a part of speech and on both sides", () => {
    show(
      <Chain
        search={{ query: '"the" water +policy|law', collocate: { word: "place", pos: "n", unit: "lemma", window_left: 5, window_right: 5 } }}
        order={{ sort: "random", seed: 7, sample: { size: 100, seed: 42 } }}
        onOrder={() => {}}
        edit={{ onQuery: () => {}, refuse: async () => null, onFilters: () => {} }}
      />,
    );
    expect(capsules()).toEqual(['"the" water', "同句含 policy|law ×", "左 1–5、右 1–5 含词元 place/n ×", "排序 随机 · 种子 7 ×", "抽样 100 条 · 种子 42 ×"]);
  });
});

describe("the chain on the search page (contracts/p21.md 2.5, 2.7)", () => {
  it("a filter is written into the query or the window; one taken away leaves the others", async () => {
    const calls = mockApi();
    show(<Search />, searchHref("p1", { query: "water", scope: EN }));
    await lastSearch(calls, 1);
    expect(capsules()).toEqual(["water", "排序 右 3 词 · 频次"]);

    type("同句条件", await add("筛选"), "policy|law");
    apply();
    expect(await lastSearch(calls, 2)).toMatchObject({ query: "water +policy|law", page: 1 });
    expect(queryBox().value).toBe("water +policy|law");

    const form = await add("筛选");
    fireEvent.click(within(form).getByText("左右窗口"));
    type("词", form, "supply");
    type("左", form, "0");
    apply();
    expect(await lastSearch(calls, 3)).toMatchObject({ query: "water +policy|law", collocate: { word: "supply", window_left: 0, window_right: 5, unit: "word" } });
    expect(capsules()).toEqual(["water", "同句含 policy|law ×", "右 1–5 含 supply ×", "排序 右 3 词 · 频次"]);

    remove("同句含 policy|law");
    expect(await lastSearch(calls, 4)).toMatchObject({ query: "water", collocate: { word: "supply" } });
    expect(queryBox().value).toBe("water");
    expect(capsules()).toEqual(["water", "右 1–5 含 supply ×", "排序 右 3 词 · 频次"]);
  }, SLOW);

  it("a refused filter says why under what was typed, and nothing is searched", async () => {
    const why = "标点、数字和符号不计为词，无法检索";
    const calls = mockApi((path, body) => (path === "/search/parse" && body.query === "water +3" ? { ...WATER.parse, ok: false, error: { code: "QUERY_NOT_WORD", position: 7, message: why } } : undefined));
    show(<Search />, searchHref("p1", { query: "water", scope: EN }));
    await lastSearch(calls, 1);
    const form = await add("筛选");
    type("同句条件", form, "3");
    apply();
    expect((await within(form).findByRole("alert", {}, WAIT)).textContent).toBe(why);
    expect((within(form).getByLabelText("同句条件") as HTMLInputElement).value).toBe("3");
    fireEvent.click(within(form).getByText("左右窗口"));
    type("词", form, "water supply");
    apply();
    expect((await within(form).findByRole("alert", {}, WAIT)).textContent).toBe("只能填一个词，不含数字和标点");
    expect(searches(calls)).toHaveLength(1);
    expect(queryBox().value).toBe("water");
  }, SLOW);

  it("a window of 0 marks the numbers, not the word; a word with an apostrophe is not one word; 词元 is written", async () => {
    const calls = mockApi();
    show(<Search />, searchHref("p1", { query: "water", scope: EN, collocate: { word: "take", unit: "lemma", window_left: 5, window_right: 5 } }));
    await lastSearch(calls, 1);
    fireEvent.click(capsule("左 1–5、右 1–5 含词元 take"));
    const form = await screen.findByRole("form", { name: "筛选" }, WAIT);
    const marked = () => [...form.querySelectorAll(".ant-input-status-error, .ant-input-number-status-error")].map((x) => x.closest("label")!.textContent);
    expect(form.querySelector(".cap-line")!.textContent).toBe("词元");
    type("左", form, "0");
    type("右", form, "0");
    apply();
    expect(within(form).getByRole("alert").textContent).toBe("左右窗口不能都为 0");
    expect(marked()).toEqual(["左", "右"]);
    type("右", form, "3");
    type("词元", form, "don't");
    apply();
    expect(within(form).getByRole("alert").textContent).toBe("只能填一个词，不含数字和标点");
    expect(marked()).toEqual(["词元"]);
    expect(searches(calls)).toHaveLength(1);
  }, SLOW);

  it("a sample out of range says the range and keeps what was typed", async () => {
    const calls = mockApi();
    show(<Search />, searchHref("p1", { query: "water", scope: EN }));
    await lastSearch(calls, 1);
    const form = await add("抽样");
    const value = (label: string) => (within(form).getByLabelText(label) as HTMLInputElement).value;
    type("条数", form, "501");
    apply();
    expect([within(form).getByRole("alert").textContent, value("条数")]).toEqual(["条数为 1–500 的整数", "501"]);
    type("条数", form, "20");
    type("种子", form, "abc");
    apply();
    expect([within(form).getByRole("alert").textContent, value("种子")]).toEqual(["种子为 0–2,147,483,647 的整数，留空为随机", "abc"]);
    type("种子", form, "7");
    apply();
    expect(await lastSearch(calls, 2)).toMatchObject({ sample: { size: 20, seed: 7 } });
  }, SLOW);

  it("a filter still being checked is dropped once its popover is closed or another filter is taken away", async () => {
    let answer: (() => void) | undefined;
    const calls = mockApi((path, body) => (path === "/search/parse" && /clean|clear/.test(body.query) ? new Promise((r) => (answer = () => r({ ...WATER.parse, anchor: body.query }))) : undefined));
    show(<Search />, searchHref("p1", { query: "water +policy", scope: EN }));
    await lastSearch(calls, 1);
    const check = async (word: string) => {
      answer = undefined;
      const form = await add("筛选");
      type("同句条件", form, word);
      apply();
      await waitFor(() => expect(answer).toBeTruthy(), WAIT);
      return form;
    };
    fireEvent.keyDown(await check("clean"), { key: "Escape" });
    await act(async () => answer!());
    expect(capsules()).toEqual(["water", "同句含 policy ×", "排序 右 3 词 · 频次"]);

    await check("clear");
    remove("同句含 policy");
    expect(await lastSearch(calls, 2)).toMatchObject({ query: "water" });
    await act(async () => answer!());
    expect(capsules()).toEqual(["water", "排序 右 3 词 · 频次"]);
    expect(searches(calls)).toHaveLength(2);
  }, SLOW);

  it("a sample keeps the seed it was drawn with: on its other pages, in the address, the history and the saved search", async () => {
    const saved: Body[] = [];
    const calls = mockApi((path, body) => {
      if (path !== "/projects/p1/queries") return undefined;
      if (!body) return { items: saved, total: saved.length };
      saved.push({ id: "q1", project_id: "p1", ...body, definition: ran(body.definition).definition, outdated: false, created_at: "2026-12-13T00:00:00Z" });
      return saved[0];
    });
    show(<Search />, searchHref("p1", { query: "water", scope: EN }, { sort: "left3", sort_mode: "alpha" }));
    await lastSearch(calls, 1);
    await add("抽样");
    apply();
    expect(await lastSearch(calls, 2)).toMatchObject({ sort: "left3", sort_mode: "alpha", sample: { size: 100, seed: null } });
    await waitFor(() => expect(capsules().at(-1)).toBe("抽样 100 条 · 种子 81723 ×"), WAIT);
    expect(counts()).toBe("命中194次·178句·66篇·抽样100条");
    const sample = { size: 100, seed: 81723 };
    await waitFor(() => expect(readSearch(new URLSearchParams(address)).order).toEqual({ sort: "left3", sort_mode: "alpha", sample }), WAIT);
    expect(loadHistory(OWNER, "p1")[0]).toMatchObject({ sort: "left3", sort_mode: "alpha", sample });

    // two pages of the 100 rows, not of the 194 hits
    expect(document.querySelector(".card-foot .num")?.textContent).toMatch(/\/ 100$/);
    fireEvent.click(document.querySelector('button[aria-label="下一页"]')!);
    expect(await lastSearch(calls, 3)).toMatchObject({ page: 2, sample });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const modal = await screen.findByRole("dialog", { name: "保存" }, WAIT);
    fireEvent.click(within(modal).getByRole("button", { name: /保.?存/ }));
    await waitFor(() => expect(saved).toHaveLength(1), WAIT);
    expect(saved[0]).toMatchObject({ definition: { query: "water" }, sort: "left3", sort_mode: "alpha", sample });
    expect(readSearch(savedQueryParams(saved[0] as SavedQuery)).order).toEqual({ sort: "left3", sort_mode: "alpha", sample });

    // another seed is another sample: no longer the saved one
    await waitFor(() => expect(document.querySelector(".save-state")).toBeTruthy(), WAIT);
    remove("抽样 100 条 · 种子 81723");
    expect(await lastSearch(calls, 4)).not.toHaveProperty("sample");
    expect(await screen.findByRole("button", { name: "另存为" }, WAIT)).toBeTruthy();
  }, SLOW);

  it("another word goes without the window and the sample, other + and - conditions keep them", async () => {
    const calls = mockApi();
    const collocate = { word: "supply", window_left: 0, window_right: 5, unit: "word" as const };
    const order: SearchOrder = { sort: "position", sample: { size: 100, seed: 42 } };
    show(<Search />, searchHref("p1", { query: "water", scope: EN, collocate }, order));
    expect(await lastSearch(calls, 1)).toMatchObject({ collocate, ...order });
    const ask = async (query: string, n: number) => {
      fireEvent.change(queryBox(), { target: { value: query } });
      // the results are no longer those of the query: nothing in the row can be changed
      expect([...document.querySelectorAll<HTMLButtonElement>(".chain button")].every((b) => b.disabled)).toBe(true);
      const go = await waitFor(() => {
        const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent?.trim() === "检索")!;
        expect(b.disabled).toBe(false);
        return b;
      }, WAIT);
      fireEvent.click(go);
      return lastSearch(calls, n);
    };
    expect(await ask("water -air", 2)).toMatchObject({ query: "water -air", collocate, ...order });
    const next = await ask("river -air", 3);
    expect(next).toMatchObject({ query: "river -air", sort: "position" });
    expect(next).not.toHaveProperty("collocate");
    expect(next).not.toHaveProperty("sample");
    expect(capsules()).toEqual(["river", "同句不含 air ×", "排序 出处 ×"]);
  }, SLOW);

  it("waits for the count, then lists the sample; a failed count leaves the hits as they are", async () => {
    const order: SearchOrder = { sample: { size: 3, seed: 42 } };
    const at = searchHref("p1", { query: "water -air", scope: EN }, order);
    let state: "counting" | "done" | "failed" = "counting";
    const answer: Answer = (path, body) => {
      if (path !== "/search") return undefined;
      if (state === "done") return { ...api.chain.response, ...ran(body, true), search_id: "c1" };
      return { ...api.counting.response, ...ran(body, true), search_id: "c1", page_size: 50, sample: body.sample, counts: { ...api.counting.response.counts, ...(state === "failed" ? { failed: true, message: "计数超时，请缩小范围或加条件" } : {}) } };
    };
    const calls = mockApi(answer);
    const { unmount } = show(<Search />, at);
    expect(await screen.findByText("排序和抽样在计数完成后生效", {}, WAIT)).toBeTruthy();
    expect(capsules().at(-1)).toBe("抽样 3 条 · 种子 42 ×");
    expect(counts()).toBe("命中计算中");
    state = "done";
    await waitFor(() => expect(counts()).toBe("命中12次·12句·6篇·抽样3条"), { timeout: COUNT_POLL_MS + 8000 });
    expect(screen.queryByText("排序和抽样在计数完成后生效")).toBeNull();
    expect(document.querySelectorAll(".kwic tr[data-row]")).toHaveLength(3);
    expect(searches(calls).at(-1)).toMatchObject({ search_id: "c1", sample: order.sample });
    unmount();

    state = "failed";
    show(<Search />, at);
    expect(await screen.findByText("计数超时，请缩小范围或加条件", {}, WAIT)).toBeTruthy();
    expect(counts()).toBe("命中未完成");
    expect(screen.queryByText("排序和抽样在计数完成后生效")).toBeNull();
  }, SLOW);

  it("statistics are of all hits and say so; 抽样编码 starts from the sample", async () => {
    const calls = mockApi((path) => (path.startsWith("/stats/") ? json({ error: { code: "X", message: "x" } }, 500) : undefined));
    show(<Search />, searchHref("p1", { query: "water", scope: EN }, { sample: { size: 60, seed: 42 } }));
    await lastSearch(calls, 1);
    const menu = () => fireEvent.click([...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "分析")!);
    menu();
    expect(await screen.findByText("按全部命中 194 次计算", {}, WAIT)).toBeTruthy();
    fireEvent.click(await screen.findByText("每篇文档的分布", {}, WAIT));
    await waitFor(() => expect(calls.some((c) => c.path === "/stats/distribution")).toBe(true), WAIT);
    expect(JSON.stringify(calls.find((c) => c.path === "/stats/distribution")!.body)).not.toContain("sample");
    menu();
    fireEvent.click((await screen.findAllByText("抽样编码", {}, WAIT)).at(-1)!);
    const dialog = await screen.findByRole("dialog", { name: "抽样编码" }, WAIT);
    expect((within(dialog).getByLabelText("抽取条数") as HTMLInputElement).value).toBe("60");
    expect((within(dialog).getByLabelText("随机种子") as HTMLInputElement).value).toBe("42");
    expect(dialog.querySelector(".sample-all")?.textContent).toBe("全部命中 194");
  }, SLOW);
});

describe("the same rows elsewhere (contracts/p21.md 2.6, 2.7)", () => {
  const water: SearchDefinition = { query: "water", scope: EN, collocate: { word: "supply", window_left: 5, window_right: 5 } };

  it("the examples of a statistics row are read in the order chosen, and opened in it", async () => {
    const calls = mockApi();
    const Beside = () => {
      const [order, setOrder] = useState<SearchOrder>({ sort: "right3", sort_mode: "freq" });
      return <SideCard projectId="p1" method="collocations" side="examples" onSide={() => {}} row={{ key: "supply", label: "supply", searches: [{ label: "supply", search: water }] }} choice={0} onChoice={() => {}} order={order} onOrder={setOrder} scrolled={{}} chart={null} onClose={() => {}} />;
    };
    show(<Beside />);
    await waitFor(() => expect(searches(calls)).toHaveLength(1), WAIT);
    expect(searches(calls)[0]).toMatchObject({ ...water, sort: "right3", page_size: 10 });
    expect(capsules()).toEqual(["water", "左 1–5、右 1–5 含 supply", "排序 右 3 词 · 频次"]);
    fireEvent.click(capsule("排序 右 3 词 · 频次"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^左 3 词/ }, WAIT));
    await waitFor(() => expect(searches(calls)).toHaveLength(2), WAIT);
    expect(searches(calls)[1]).toMatchObject({ ...water, sort: "left3", sort_mode: "freq", page: 1, page_size: 10 });
    fireEvent.click(screen.getByRole("button", { name: "在检索中打开" }));
    await waitFor(() => expect(readSearch(new URLSearchParams(address))).toMatchObject({ definition: water, order: { sort: "left3" } }), WAIT);
  }, SLOW);

  it("a card of the assistant names the sample and opens the same rows", () => {
    mockApi();
    const order = { sort: "left3" as const, sort_mode: "freq" as const, sample: { size: 100, seed: 42 } };
    show(
      <ResultContext.Provider value={{ projectId: "p1", scope: null }}>
        <KwicTableCard search_id="s1" query="water" scope_name="维基百科英文" counts={{ hits: 194, sentences: 178, documents: 66 }} rows={[]} total={194} definition={{ ...water }} order={order} />
      </ResultContext.Provider>,
    );
    expect(document.querySelector(".ou-cond")?.textContent).toBe(" · 左 1–5、右 1–5 含 supply · 抽样 100 条 · 种子 42");
    expect(screen.getByText("打开完整结果").closest("a")!.getAttribute("href")).toBe(searchHref("p1", water, order));
  });
});
