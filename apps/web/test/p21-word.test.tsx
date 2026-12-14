import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import api from "../../../tests/fixtures/p21/api.json";
import { getProjectScope, resetScopeStore, setProjectScope } from "../src/lib/scope";
import { rangeWords } from "../src/features/corpora/CorpusMeta";
import { methodDefaults } from "../src/features/stats/Stats";
import { ran } from "./searchMock";
import { at, corpus, mockShellApi, P, renderApp } from "./shellMock";

// contracts/p21.md 2.1–2.4, 2.8: the page 一词概览, on the answers of tests/fixtures/p21/api.json

const WAIT = { timeout: 15_000 };
const SLOW = 60_000;
const EN = api.overview.request.scope.corpus_id;
const VERSION = api.overview.response.index_version;
const WIKI = corpus({ id: EN, name: "维基百科英文 1000 篇", index_version: VERSION, stats: { documents: 1000, sentences: 30_000, tokens: 657_594 } });
const NEWS = corpus({ id: "c2", name: "新闻中文", language: "zh" });
const RESULTS = { distribution: api.distribution_result.response, collocations: api.collocations_result.response, ngrams: api.ngrams_result.response };
type Tool = keyof typeof RESULTS;
type Body = any; // eslint-disable-line @typescript-eslint/no-explicit-any

Element.prototype.scrollTo = () => {}; // jsdom has none

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetScopeStore();
  window.innerWidth = 1440; // the sidebar in full
  localStorage.setItem(`scope:${P}`, JSON.stringify({ corpus_id: EN }));
});

afterEach(() => vi.useRealTimers());

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const refused = (message: string, status = 500, code = "INTERNAL") => json({ error: { code, message } }, status);

/** The project's server. A statistic is done at once, unless `hold` keeps it, and asked for again on the same index is the same one; `post` and `search` answer in their own way. */
function server(o: { hold?: Tool[]; corpora?: unknown[]; me?: object; search?: (body: Body) => unknown; post?: (tool: Tool, nth: number) => unknown; result?: (tool: Tool) => object } = {}) {
  mockShellApi({
    "/corpora": () => ({ items: o.corpora ?? [WIKI, NEWS], total: 2 }),
    [`/corpora/${EN}/metadata-fields`]: [],
    [`/corpora/${NEWS.id}/metadata-fields`]: [],
    "/agent/health": { ok: true, model_id: "m" },
    ...(o.me ? { "/auth/me": { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, ...o.me } } : {}),
  });
  const rest = vi.mocked(fetch).getMockImplementation()!;
  const posts: { path: string; body: Body }[] = [];
  const jobs = new Map<string, Body>();
  const deleted = new Set<string>();
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://x").pathname.replace("/api", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (init?.method === "POST") posts.push({ path, body });
    const [, what, id, act] = path.split("/");
    if (path === "/search/parse") return json({ ...api.overview.response.parse, anchor: body.query });
    if (path === "/search") {
      const own = o.search?.(body);
      if (own) return own instanceof Response ? own : json(own);
      const r = api.overview.response;
      return json({ ...r, definition: ran(body).definition, items: body.sort === "left3" ? [...r.items].reverse() : r.items });
    }
    if (what === "stats" && id in RESULTS && init?.method === "POST") {
      const tool = id as Tool;
      const own = o.post?.(tool, posts.filter((p) => p.path === path).length);
      if (own instanceof Response) return own;
      const asked = JSON.stringify([body, (o.corpora as (typeof WIKI)[] | undefined)?.[0].index_version]);
      const same = [...jobs.values()].find((j) => j.asked === asked && /queued|running|succeeded/.test(j.state) && !deleted.has(j.result.stat_id));
      if (same) return json(same);
      const job = { ...api.distribution.response, id: `j${jobs.size + 1}`, state: o.hold?.includes(tool) ? "queued" : "succeeded", queue_ahead: 2, result: { stat_id: `${tool}-${jobs.size + 1}` }, asked, origin: body.origin, ...(own as object) };
      jobs.set(job.id, job);
      return json(job);
    }
    if (what === "stats" && /^(distribution|collocations|ngrams)-/.test(id)) {
      const tool = id.split("-")[0] as Tool;
      return deleted.has(id) ? refused("统计结果不存在", 404, "NOT_FOUND") : json({ ...RESULTS[tool], id, ...o.result?.(tool) });
    }
    if (what === "jobs" && jobs.has(id)) {
      const job = jobs.get(id);
      if (act === "cancel") job.state = "cancelled";
      return json(job);
    }
    return rest(input, init);
  });
  return { posts, jobs, deleted, stats: () => posts.filter((p) => p.path.startsWith("/stats/")), searches: () => posts.filter((p) => p.path === "/search") };
}

const where = () => screen.getByTestId("where").textContent!;
const card = (name: string) => screen.findByRole("region", { name }, WAIT);
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const rows = (el: HTMLElement) => [...el.querySelectorAll(".wd-tbl tbody tr")].map((r) => [...r.children].map(text));
const box = () => screen.findByRole("textbox", { name: "词" }, WAIT) as Promise<HTMLInputElement>;
const toOverview = async () => fireEvent.click(await screen.findByRole("tab", { name: "一词概览" }, WAIT));
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
async function compute(word: string) {
  fireEvent.change(await box(), { target: { value: word } });
  fireEvent.click(button("计算"));
}
const word = (q = "water", id = EN) => at(`word?q=${encodeURIComponent(q)}&corpus=${id}`);
const CARDS = ["频次与分布", "搭配", "n-gram", "例句"];
const settled = () => waitFor(() => expect(document.querySelectorAll(".wd-card").length && !document.querySelector(".wd-cards [aria-busy], .wd-cards .skel")).toBe(true), WAIT);
/** Hovering `el` shows this, among the tips of before that are still fading. */
async function tips(el: Element, shown: string) {
  fireEvent.mouseEnter(el);
  await waitFor(() => expect([...document.querySelectorAll(".ant-tooltip")].map(text)).toContain(shown), WAIT);
  fireEvent.mouseLeave(el);
}

/** Takes the connection away; the function returned gives it back. */
function offline() {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  const line = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
  act(() => onlineManager.setOnline(false));
  return () => {
    vi.mocked(fetch).mockImplementation(answer);
    line.mockReturnValue(true);
    act(() => onlineManager.setOnline(true));
  };
}
const OFFLINE = "网络已断开，请稍后重试重试";

describe("断网（B242）", () => {
  it("一词概览：四张卡立刻写明原因，可重试；恢复后自动算完", async () => {
    server();
    renderApp(word());
    await settled();
    const back = offline();
    await compute("fire");
    for (const c of await Promise.all(CARDS.map(card))) await waitFor(() => expect(text(within(c).getByRole("alert"))).toBe(OFFLINE), WAIT);
    back();
    await settled();
    expect(document.querySelector(".wd-cards [role=alert]")).toBeNull();
    expect((await card("例句")).querySelectorAll(".ex-tbl tbody")).toHaveLength(10);
  }, SLOW);

  it("检索：不留下上一次的结果，写明原因，可重试；恢复后自动检索", async () => {
    const s = server();
    renderApp(at(`search?q=water&corpus=${EN}`));
    const listed = () => waitFor(() => expect(document.querySelectorAll(".results-row .kwic tr[data-row]").length).toBeGreaterThan(0), WAIT);
    await listed();
    const back = offline();
    fireEvent.change(document.querySelector("#q")!, { target: { value: "people" } });
    fireEvent.click(button("检索"));
    const why = async () => text(await within(document.querySelector<HTMLElement>(".results-row")!).findByRole("alert", {}, WAIT));
    expect(await why()).toBe(OFFLINE);
    expect(document.querySelector(".chain, .results-row .kwic")).toBeNull();
    fireEvent.click(button("重试"));
    expect(await why()).toBe(OFFLINE);
    back();
    await listed();
    expect(s.searches().at(-1)!.body.query).toBe("people");
    expect(text(document.querySelector(".chain .cap-q"))).toBe("people");
  }, SLOW);
});

describe("一词概览", () => {
  it("整个语料含多种语言时，总词数后写明语言；缩小过的范围不写", async () => {
    const both = corpus({ id: EN, name: "平行语料", parallel: true, index_version: VERSION, stats: { documents: 2, sentences: 48, tokens: 230 }, meta: { languages: ["en", "zh"] } });
    server({ corpora: [both, NEWS] });
    renderApp(word());
    await settled();
    expect(text(document.querySelector(".wd-basis"))).toContain("词（不含标点和数字，含中英两种语言）");
    fireEvent.click(within(await card("搭配")).getByRole("link", { name: "在搭配中打开" }));
    await waitFor(() => expect(text(document.querySelector(".res-basis"))).toContain("词（不含标点和数字，含中英两种语言）"), WAIT);
    const PLAIN = "词（不含标点和数字）";
    const of = (languages: string[] | undefined, scope: object = {}) => rangeWords({ ...both, meta: { languages } } as never, { corpus_id: EN, ...scope } as never);
    expect(of(["ja", "eng", "zh"])).toBe("词（不含标点和数字，含中文、英语、日语）");
    for (const one of [undefined, ["en"], ["en", "eng"]]) expect(of(one)).toBe(PLAIN);
    for (const part of [{ filter: { year: 2021 } }, { document_id: "d1" }, { subcorpus_id: "s1" }]) expect(of(["en", "zh"], part)).toBe(PLAIN);
    expect(of(["en", "zh"], { filter: {} })).toBe("词（不含标点和数字，含中英两种语言）");
  }, SLOW);

  it("先检索，有命中再依次提交三个统计；省略的参数与参数卡的初始值相同", async () => {
    const s = server();
    renderApp(word());
    await settled();
    expect(s.searches().map((p) => p.body)).toEqual([expect.objectContaining({ scope: { corpus_id: EN }, query: "water", page_size: 10 })]);
    expect(Object.keys(s.searches()[0].body).filter((k) => /match|script|case|cross|layers|collocate/.test(k))).toEqual([]);
    const own = (r: object) => ({ ...r, project_id: P });
    expect(s.stats().map((p) => [p.path, p.body])).toEqual([
      ["/stats/distribution", own(api.distribution.request)],
      ["/stats/collocations", own(api.collocations.request)],
      ["/stats/ngrams", own(api.ngrams.request)],
    ]);
    for (const tool of Object.keys(RESULTS) as Tool[]) {
      const card = methodDefaults(tool);
      const used = RESULTS[tool].params as Record<string, unknown>;
      const shared = Object.keys(used).filter((k) => k in card && !["scope", "search", "contains"].includes(k));
      expect(shared.length).toBeGreaterThan(1);
      expect(Object.fromEntries(shared.map((k) => [k, used[k] ?? undefined]))).toEqual(Object.fromEntries(shared.map((k) => [k, card[k]])));
    }
  }, SLOW);

  it("四张卡的数、卡头和链接取自返回的结果", async () => {
    server();
    renderApp(word());
    await settled();
    expect(text(document.querySelector(".wd-basis"))).toContain("整词 · 不区分大小写 · 维基百科英文 1000 篇 · 657,594 词（不含标点和数字）");
    const [freq, coll, ngram, ex] = await Promise.all(CARDS.map(card));
    expect([...freq.querySelectorAll(".wd-fig")].map(text)).toEqual(["194次命中", "295.01每百万词", "66/ 1,000 篇文档 · 6.6%"]);
    expect(rows(freq).map((r) => r.slice(0, 2))).toEqual([["Pittsburgh water crisis", "33"], ["LeeAnne Walters", "10"], ["Blackwater (waste)", "11"], ["Joseph Henry Kibbey", "16"], ["Aquasar", "19"]]);
    expect([freq, coll, ngram, ex].map((c) => text(c.querySelector(".wd-params")))).toEqual(["每篇文档 · 按离散度排序", "左 5 右 5 · 按 LL 排序 · p < 0.05（Bonferroni）", "2 词 · 含 water", "前 10 条"]);
    expect([rows(coll).length, rows(coll)[0]]).toEqual([10, ["supply", "14", "108.004", "6.964"]]);
    expect([rows(ngram).length, rows(ngram)[0]]).toEqual([10, ["the water", "27", "15"]]);
    expect(ex.querySelectorAll(".ex-tbl tbody")).toHaveLength(10);
    const links = [freq, coll, ngram, ex].map((c) => within(c).getByRole("link", { name: /中打开$/ }));
    expect(links.map(text)).toEqual(["在分布中打开", "在搭配中打开", "在 n-gram 中打开", "在检索中打开"]);
    expect(links.slice(0, 3).map((l) => l.getAttribute("href"))).toEqual([at("stats?stat=distribution-1"), at("stats?stat=collocations-2"), at("stats?stat=ngrams-3")]);
    expect(new URL(links[3].getAttribute("href")!, "http://x").searchParams.get("q")).toBe("water");

    await tips(within(freq).getByText("295.01"), "water · 整词 · 维基百科英文 1000 篇 · 命中 194 / 总词数 657,594 × 1,000,000");
    await tips(within(freq).getByRole("button", { name: "33" }), "water · 整词 · 维基百科英文 1000 篇 · Pittsburgh water crisis · 命中 33 次，全文 1,351 词");
    await tips(within(coll).getByRole("button", { name: "14" }), "water · 整词 · 维基百科英文 1000 篇 · 左 5 右 5 含 supply · 共现 14，命中 194，总词数 657,594");
    await tips(within(ngram).getByRole("button", { name: "27" }), "the water · 整词 · 维基百科英文 1000 篇 · 频次 27 / n-gram 总数 656,594");
  }, SLOW);

  it("点数字到检索，用那一行的条件；在工具中打开是同一份结果，不重新计算", async () => {
    const s = server();
    renderApp(word());
    await settled();
    fireEvent.click(within(await card("搭配")).getByRole("button", { name: "14" }));
    await waitFor(() => expect(where()).toContain(at("search?")), WAIT);
    const to = new URL(where(), "http://x").searchParams;
    expect([to.get("q"), to.get("near"), to.get("win"), to.get("corpus")]).toEqual(["water", "supply", "5,5", EN]);

    await toOverview();
    await settled();
    expect(s.stats()).toHaveLength(3);
    fireEvent.click(within(await card("搭配")).getByRole("link", { name: "在搭配中打开" }));
    await waitFor(() => expect(document.querySelector(".stat-tbl")).toBeTruthy(), WAIT);
    expect(text(document.querySelector(".stat-tbl tbody tr"))).toContain("supply");
    expect(text(document.querySelector(".params-sum-t"))).toContain("water");
    expect(s.stats()).toHaveLength(3);
  }, SLOW);

  it("没有命中：不提交统计，四张卡都写明，按字符匹配和另一种字形各给一个入口", async () => {
    const none = { ...api.overview.response, items: [], counts: { hits: 0, sentences: 0, documents: 0, complete: true, substring_hits: 12 }, other_script: { query: "新能源車", hits: 3 } };
    const s = server({ search: (body) => ({ ...none, definition: ran(body).definition }) });
    renderApp(word("新能源车", NEWS.id));
    const cards = await Promise.all(CARDS.map(card));
    for (const c of cards) await within(c).findByText("当前范围中没有 新能源车", {}, WAIT);
    expect(s.stats()).toEqual([]);
    expect(text(cards[3])).toContain("按字符匹配有 12 处");
    expect(text(cards[3])).toContain("「新能源車」另有 3 条");
    fireEvent.click(within(cards[3]).getByRole("button", { name: "打开简繁通查" }));
    await waitFor(() => expect(new URL(where(), "http://x").searchParams.get("variants")).toBe("1"), WAIT);
    await toOverview();
    fireEvent.click(await screen.findByRole("button", { name: "改为按字符匹配" }, WAIT));
    await waitFor(() => expect(new URL(where(), "http://x").searchParams.get("match")).toBe("substring"), WAIT);
  }, SLOW);

  it("只收一个词；没有范围时不能计算", async () => {
    const s = server();
    renderApp(at("word"));
    const input = await box();
    expect(document.querySelector(".wd-card, .wd-basis")).toBeNull();
    for (const bad of ["two words", "covid19", "wom*n", "well-known"]) {
      fireEvent.change(input, { target: { value: bad } });
      expect(text(document.querySelector(".field-err"))).toBe("只能填一个词，不含数字和标点");
      expect(button("计算").disabled).toBe(true);
    }
    for (const good of ["água", "语言", " water "]) {
      fireEvent.change(input, { target: { value: good } });
      expect([document.querySelector(".field-err"), button("计算").disabled]).toEqual([null, false]);
    }
    expect(s.searches()).toEqual([]);
    fireEvent.submit(input.closest("form")!);
    await settled();
    expect(where()).toBe(word());
  }, SLOW);

  it("没有语料时写明原因", async () => {
    localStorage.clear();
    resetScopeStore();
    server({ corpora: [] });
    renderApp(at("word"));
    fireEvent.change(await box(), { target: { value: "water" } });
    await tips(button("计算").closest(".tip-host")!, "请先选择语料");
  }, SLOW);

  it("语料没有可用的索引：不提交，写现有的提示；建好后接着算", async () => {
    const list: unknown[] = [{ ...WIKI, status: "indexing", index_version: null, index_progress: { state: "running", done: 28, total: 50 } }];
    const s = server({ corpora: list });
    renderApp(word());
    await screen.findByText(/正在建索引（28 \/ 50 篇），完成后可检索和计算/, {}, WAIT);
    expect(button("计算").disabled).toBe(true);
    expect([s.posts.length, document.querySelector(".wd-card")]).toEqual([0, null]);
    list[0] = WIKI;
    await settled();
    expect(s.stats()).toHaveLength(3);
  }, SLOW);

  it("排队、计算中写在骨架上方；先算完的先显示，不等别的卡", async () => {
    const s = server({ hold: ["collocations", "ngrams"] });
    renderApp(word());
    const coll = await card("搭配");
    await waitFor(() => expect(text(coll.querySelector(".wd-state"))).toBe("排队中 · 前面还有 2 个任务"), WAIT);
    expect(coll.querySelectorAll(".wd-line")).toHaveLength(10);
    expect(rows(await card("频次与分布"))).toHaveLength(5);
    expect((await card("例句")).querySelectorAll(".ex-tbl tbody")).toHaveLength(10);
    const [second, third] = [...s.jobs.values()].slice(1);
    Object.assign(second, { state: "running", progress: { done: 300, total: 1000, message: "" } });
    await waitFor(() => expect(text(coll.querySelector(".wd-state"))).toBe("计算中 · 300 / 1,000"), WAIT);
    second.state = third.state = "succeeded";
    await settled();
    expect(rows(coll)).toHaveLength(10);
    expect(document.querySelector(".ant-notification-notice")).toBeNull();
  }, SLOW);

  it("计数未完成时先显示例句，命中写“计数中”，统计照常提交", async () => {
    const s = server({ search: () => ({ ...api.overview.response, counts: { hits: 10, sentences: 10, documents: 5, complete: false } }), hold: ["distribution"] });
    renderApp(word());
    await waitFor(() => expect(s.stats()).toHaveLength(3), WAIT);
    expect(text((await card("频次与分布")).querySelector(".wd-fig"))).toBe("计数中命中");
    expect((await card("例句")).querySelectorAll(".ex-tbl tbody")).toHaveLength(10);
    [...s.jobs.values()][0].state = "succeeded";
    await settled();
    expect(text((await card("频次与分布")).querySelector(".wd-fig"))).toBe("194次命中");
  }, SLOW);

  it("一项失败或取消只影响那张卡，各自重试", async () => {
    const s = server({ post: (tool, nth) => (nth > 1 ? {} : tool === "collocations" ? { state: "failed", error: { code: "WORKER", message: "内存不足" } } : tool === "ngrams" ? { state: "cancelled" } : {}) });
    renderApp(word());
    const [freq, coll, ngram] = await Promise.all(CARDS.slice(0, 3).map(card));
    await within(coll).findByText("内存不足", {}, WAIT);
    await within(ngram).findByText("已取消", {}, WAIT);
    expect(rows(freq)).toHaveLength(5);
    fireEvent.click(within(coll).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(rows(coll)).toHaveLength(10), WAIT);
    expect(text(ngram)).toContain("已取消");
    fireEvent.click(within(ngram).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(rows(ngram)).toHaveLength(10), WAIT);
    expect(s.stats().map((p) => p.path.slice(7))).toEqual(["distribution", "collocations", "ngrams", "collocations", "ngrams"]);
    expect(s.searches()).toHaveLength(1);
  }, SLOW);

  it("检索失败时四张卡都写原因，重试从头开始", async () => {
    let down = true;
    const s = server({ search: () => (down ? refused("检索服务不可用") : undefined) });
    renderApp(word());
    const cards = await Promise.all(CARDS.map(card));
    for (const c of cards) await within(c).findByText("检索服务不可用", {}, WAIT);
    expect(s.stats()).toEqual([]);
    down = false;
    fireEvent.click(within(cards[1]).getByRole("button", { name: "重试" }));
    await settled();
    expect(rows(await card("n-gram"))).toHaveLength(10);
  }, SLOW);

  it("没有搭配词时用搭配工具的文字", async () => {
    server({ result: (tool) => (tool === "collocations" ? { rows: [], row_count: 0 } : {}) });
    renderApp(word());
    await within(await card("搭配")).findByText("在当前门槛与窗口（左 5 — 右 5）下没有搭配词", {}, WAIT);
  }, SLOW);

  it("换词后取消上一个词没算完的任务，同一个词再点不取消", async () => {
    const s = server({ hold: ["distribution", "collocations", "ngrams"] });
    const cancelled = () => s.posts.filter((p) => p.path.endsWith("/cancel")).map((p) => p.path.split("/")[2]);
    renderApp(word("water"));
    await waitFor(() => expect(s.stats()).toHaveLength(3), WAIT);
    fireEvent.click(button("计算"));
    await waitFor(() => expect(s.stats()).toHaveLength(6), WAIT);
    expect(cancelled()).toEqual([]);
    await compute("rivers");
    await compute("river");
    await waitFor(() => expect(s.stats().filter((p) => JSON.stringify(p.body).includes('"river"'))).toHaveLength(3), WAIT);
    await waitFor(() => expect([...s.jobs.values()].filter((j) => j.state === "queued")).toHaveLength(3), WAIT);
    expect(s.jobs.size).toBeGreaterThan(5);
    await waitFor(() => expect(cancelled().sort()).toEqual([...s.jobs.keys()].slice(0, -3).sort()), WAIT);
    for (const j of s.jobs.values()) if (j.state === "queued") j.state = "succeeded";
    await settled();
    expect(text(document.querySelector(".wd-ex .cap-q"))).toBe("river");
    expect(where()).toBe(word("river"));
  }, SLOW);

  it("换词时不取消在工具里提交的同一项计算", async () => {
    const tool = { id: "tool", state: "running", origin: "stats" };
    const s = server({ hold: ["distribution", "ngrams"], post: (t, nth) => (t === "collocations" && nth === 1 ? tool : undefined) });
    renderApp(word());
    await waitFor(() => expect(s.stats()).toHaveLength(3), WAIT);
    await compute("river");
    await waitFor(() => expect(s.stats()).toHaveLength(6), WAIT);
    await waitFor(() => expect(s.posts.filter((p) => p.path.endsWith("/cancel")).map((p) => p.path)).toEqual(["/jobs/j1/cancel", "/jobs/j3/cancel"]), WAIT);
    expect(s.jobs.get("tool").state).toBe("running");
  }, SLOW);

  it("离开再回来是离开时的一屏，不再请求；没算完的接着显示", async () => {
    const s = server({ hold: ["ngrams"] });
    renderApp(word());
    await waitFor(() => expect(s.stats()).toHaveLength(3), WAIT);
    await waitFor(() => expect(text(document.querySelector(".wd-ngram .wd-state"))).toContain("排队中"), WAIT);
    const before = s.posts.length;
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await screen.findByRole("button", { name: "一词概览" }, WAIT);
    fireEvent.click(screen.getByRole("link", { name: "检索与统计" }));
    const ngram = await card("n-gram");
    expect(where()).toBe(word());
    expect((await box()).value).toBe("water");
    expect(rows(await card("搭配"))).toHaveLength(10);
    [...s.jobs.values()][2].state = "succeeded";
    await waitFor(() => expect(rows(ngram)).toHaveLength(10), WAIT);
    expect(s.posts.slice(before).filter((p) => /search|stats|cancel/.test(p.path))).toEqual([]);
  }, SLOW);

  it("打开的结果已删除时重新计算那一项", async () => {
    const s = server();
    s.deleted.add("collocations-2");
    renderApp(word());
    await settled();
    expect(s.stats().map((p) => p.path.slice(7))).toEqual(["distribution", "collocations", "ngrams", "collocations"]);
    expect(rows(await card("搭配"))).toHaveLength(10);
  }, SLOW);

  it("当前范围换了、语料更新了，在副条写明；重算用新的版本", async () => {
    const list = [{ ...WIKI }, NEWS];
    const s = server({ corpora: list });
    localStorage.setItem(`scope:${P}`, JSON.stringify({ corpus_id: "c2" }));
    renderApp(word());
    await settled();
    const basis = () => text(document.querySelector(".wd-basis"));
    // the range of the link is the current one from then on
    expect(getProjectScope(P)).toEqual({ corpus_id: EN });
    expect(basis()).not.toContain("不同");
    act(() => setProjectScope(P, { corpus_id: "c2" }));
    expect(basis()).toContain("与当前范围「新闻中文」不同");
    fireEvent.click(button("按此范围继续"));
    await waitFor(() => expect(basis()).not.toContain("不同"), WAIT);
    expect(s.stats()).toHaveLength(3);

    list[0] = { ...WIKI, index_version: "next" };
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await screen.findByRole("button", { name: "一词概览" }, WAIT);
    fireEvent.click(screen.getByRole("link", { name: "检索与统计" }));
    await waitFor(() => expect(basis()).toContain("语料已更新"), WAIT);
    expect(s.stats()).toHaveLength(3);
    fireEvent.click(button("重算"));
    await waitFor(() => expect(s.stats()).toHaveLength(6), WAIT);
  }, SLOW);

  it("语料更新后隔很久回来，四张卡仍是离开时的一版；这时换排序，四张卡一起重算", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const list = [{ ...WIKI }, NEWS];
    const s = server({ corpora: list, search: (body) => ({ ...api.overview.response, definition: ran(body).definition, index_version: list[0].index_version }) });
    renderApp(word());
    await settled();
    const links = () => [...document.querySelectorAll(".wd-open")].slice(0, 3).map((a) => a.getAttribute("href"));
    const left = links();
    const sent = s.posts.length;
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await screen.findByRole("button", { name: "一词概览" }, WAIT);
    list[0] = { ...WIKI, index_version: "next" };
    await act(() => vi.advanceTimersByTimeAsync(40 * 60 * 1000));
    fireEvent.click(screen.getByRole("link", { name: "检索与统计" }));
    await waitFor(() => expect(text(document.querySelector(".wd-basis"))).toContain("语料已更新"), WAIT);
    await settled();
    expect(links()).toEqual(left);
    expect(s.posts.slice(sent).filter((p) => /^\/(search|stats)/.test(p.path))).toEqual([]);

    fireEvent.click(within(await card("例句")).getByRole("button", { name: "排序 右 3 词 · 频次" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /左 3 词/ }, WAIT));
    await waitFor(() => expect(s.stats()).toHaveLength(6), WAIT);
    await settled();
    expect(s.stats().slice(3, 5).map((p) => p.body.search.index_version)).toEqual(["next", "next"]);
    expect(links().filter((l) => left.includes(l))).toEqual([]);
    expect(text(document.querySelector(".wd-basis"))).not.toContain("语料已更新");
    expect(s.searches().at(-1)!.body.sort).toBe("left3");
  }, SLOW);

  it("计数完成后例句换成排好的，离开再回来不再计数", async () => {
    const r = api.overview.response;
    const counting = { ...r, search_id: "c1", sort_applied: false, items: [...r.items].reverse(), counts: { hits: 10, sentences: 10, documents: 5, complete: false } };
    const s = server({ search: (body) => (body.search_id ? { ...r, search_id: "c1", sort_applied: true } : counting) });
    renderApp(word());
    const first = () => text(document.querySelector(".wd-ex .ex-tbl .src-n"));
    await waitFor(() => expect(first()).toBe(r.items.at(-1)!.document_title), WAIT);
    await waitFor(() => expect(first()).toBe(r.items[0].document_title), WAIT);
    const sent = s.searches().length;
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await screen.findByRole("button", { name: "一词概览" }, WAIT);
    fireEvent.click(screen.getByRole("link", { name: "检索与统计" }));
    await settled();
    expect(first()).toBe(r.items[0].document_title);
    expect(s.searches()).toHaveLength(sent);
  }, SLOW);

  it("例句只能换排序，在检索中打开带上它，统计不动", async () => {
    const s = server();
    renderApp(word());
    await settled();
    const ex = await card("例句");
    expect([...ex.querySelectorAll(".chain .cap")].map(text)).toEqual(["water", "排序 右 3 词 · 频次"]);
    expect(ex.querySelector(".cap-x, .cap-add")).toBeNull();
    // the name of a text leads to the sentence in it
    const hit = api.overview.response.items[0];
    expect(within(ex).getAllByRole("link", { name: hit.document_title })[0].getAttribute("href")).toMatch(new RegExp(`/corpora/${EN}/documents/${hit.document_id}\\?s=${hit.sentence_index}(&|$)`));
    fireEvent.click(within(ex).getByRole("button", { name: "排序 右 3 词 · 频次" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /左 3 词/ }, WAIT));
    await waitFor(() => expect(s.searches()).toHaveLength(2), WAIT);
    expect(s.searches()[1].body).toMatchObject({ query: "water", sort: "left3", page_size: 10 });
    await waitFor(() => expect(text(ex.querySelector(".ex-tbl .src-n"))).toBe(api.overview.response.items.at(-1)!.document_title), WAIT);
    expect(within(ex).getByRole("link", { name: "在检索中打开" }).getAttribute("href")).toContain("sort=left3");
    expect(s.stats()).toHaveLength(3);
  }, SLOW);

  it("示例访客看命中和例句，其余写“登录后可计算”", async () => {
    const s = server({ me: { is_demo: true } });
    renderApp(word());
    const cards = await Promise.all(CARDS.map(card));
    await waitFor(() => expect(cards[3].querySelectorAll(".ex-tbl tbody")).toHaveLength(10), WAIT);
    expect([...cards[0].querySelectorAll(".wd-fig")].map(text)).toEqual(["194次命中"]);
    for (const c of cards.slice(0, 3)) {
      within(c).getByText("登录后可计算");
      within(c).getByRole("button", { name: "登录" });
    }
    expect(s.stats()).toEqual([]);
  }, SLOW);

  it("概览的快速检索条：写明不能点的原因，点了带上词和范围", async () => {
    server();
    renderApp(at("overview"));
    const go = (await screen.findByRole("button", { name: "一词概览" }, WAIT)) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByRole("button", { name: /切换范围/ }).textContent).toContain("维基"), WAIT);
    const query = screen.getByRole("textbox", { name: "查询式" });
    expect(go.disabled).toBe(true);
    await tips(go.closest(".tip-host")!, "请输入一个词");
    fireEvent.change(query, { target: { value: "water supply" } });
    expect(go.disabled).toBe(true);
    await tips(go.closest(".tip-host")!, "一词概览只能填一个词，不含数字和标点");
    fireEvent.change(query, { target: { value: "water" } });
    fireEvent.click(go);
    await settled();
    expect(where()).toBe(word());
  }, SLOW);

  it("把词和范围交给助手", async () => {
    server();
    renderApp(word());
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "助手" }));
    const ask = await screen.findByPlaceholderText(/提问/, {}, WAIT);
    fireEvent.change(ask, { target: { value: "这个词常用吗" } });
    fireEvent.keyDown(ask, { key: "Enter" });
    await waitFor(() => {
      const sent = vi.mocked(fetch).mock.calls.map(([, init]) => init?.body && JSON.parse(String(init.body))).find((b) => b?.context?.page);
      expect(sent?.context).toEqual(api.word_context);
    }, WAIT);
  }, SLOW);
});
