import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Excerpt, Hit, TableFilter, Term } from "../src/api";
import { setExampleTerm } from "../src/features/knowledge/data";
import TermExampleButton from "../src/features/knowledge/TermExampleButton";
import { meetsCondition } from "../src/lib/conditions";
import excerpts from "../../../tests/fixtures/p17/api.json";
import samples from "../../../tests/fixtures/p19/api.json";
import { at, mockShellApi, renderApp, renderShell } from "./shellMock";

/* 术语表 (contracts/p19.md §2.5) */

const SLOW = 20_000;
const WAIT = { timeout: 8000 };
const term = (n: number, over: Partial<Term>): Term => ({ ...(samples.term.response as Term), id: `t${n}`, project_id: "p1", created_by: "u1", translations: [], ...over });
const TERMS = () => [
  term(1, { term: "water crisis", translations: [{ language: "zh", text: "水危机" }, { language: "ja", text: "水問題" }], domain: "环境" }),
  term(2, { term: "drought", created_by: "u2" }),
  term(3, { term: "irrigation", status: "confirmed", domain: "水利", definition: "Supply of water to land.", examples: [{ text: "They built canals.", source: "a · 句 1" }] }),
  term(4, { term: "水权", language: "zh", translations: [{ language: "en", text: "water right" }] }),
];
const many = (n: number, over: Partial<Term> = {}) => Array.from({ length: n }, (_, i) => term(i + 1, { term: i ? `term ${i + 1}` : "water crisis", ...over }));
const EXAMPLES = (excerpts.list.response.items as unknown as Excerpt[]).filter((x) => x.kind === "example");

type Body = Record<string, unknown>;

/** The terms of project p1 as the server keeps them, on top of the project of the shell tests. */
function server({ terms = TERMS(), role = "owner", found = EXAMPLES }: { terms?: Term[]; role?: string; found?: Excerpt[] } = {}) {
  mockShellApi({}, { role });
  const shell = vi.mocked(fetch).getMockImplementation()!;
  const calls: { method: string; path: string; query: URLSearchParams; body: Body }[] = [];
  const json = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  const refuse = (status: number, code: string, message: string, details?: unknown) => json({ error: { code, message, details } }, status);
  const read: Record<string, (t: Term) => unknown> = { translation_language: (t) => t.translations.map((x) => x.language) };
  const meets = (t: Term, filter: TableFilter, q: string) =>
    [t.term, ...t.translations.map((x) => x.text)].some((s) => s.toLowerCase().includes(q.toLowerCase())) &&
    Object.entries(filter).every(([k, c]) => meetsCondition(c, read[k] ? read[k](t) : t[k as keyof Term]));
  const job = (state: string) => ({ id: "j1", kind: "kb_extract", state, progress: { done: 1, total: 2 }, params: {}, result: { created: 60 }, error: null, summary: "术语抽取", project_id: "p1", created_at: "" });
  const s = { offline: false, extracted: null as Term[] | null, terms: () => terms, calls, sent: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).map((c) => c.body), change: (id: string, over: Partial<Term>) => put(id, over) };
  const put = (id: string, over: Partial<Term>) => {
    terms = terms.map((t) => (t.id === id ? { ...t, ...over } : t));
    return terms.find((t) => t.id === id)!;
  };
  const LIST = "/projects/p1/kb/terms";
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    const path = url.pathname.replace("/api", "");
    const method = init?.method ?? "GET";
    const body: Body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (path.startsWith(LIST) || path.startsWith("/kb/terms")) {
      calls.push({ method, path, query: url.searchParams, body });
      if (s.offline && method !== "GET") throw new TypeError("Failed to fetch");
    }
    if (path.endsWith("/kb/terms/extract")) return json(job("running"));
    if (path === "/jobs/j1") {
      if (s.extracted && !terms.includes(s.extracted[0])) terms = [...s.extracted, ...terms];
      return json(job(s.extracted ? "succeeded" : "running"));
    }
    if (path === "/search/context") return json({ document: { id: "d1", title: "a" }, sentences: [{ index: 0, text: "The water crisis." }] });
    if (path === "/projects/p1/excerpts") return json({ items: found, total: found.length });
    if (path === LIST && method === "GET") {
      const { status, ...rest } = JSON.parse(url.searchParams.get("filter") ?? "{}") as TableFilter;
      const others = terms.filter((t) => meets(t, rest, url.searchParams.get("q") ?? ""));
      const list = others.filter((t) => !status || meetsCondition(status, t.status));
      const size = Number(url.searchParams.get("page_size") ?? 50);
      const from = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
      const n = (x: string) => others.filter((t) => t.status === x).length;
      return json({ items: list.slice(from, from + size), total: list.length, counts: { draft: n("draft"), confirmed: n("confirmed") }, domains: [...new Set(terms.flatMap((t) => t.domain ?? []))].sort() });
    }
    const same = (t: { term?: unknown; language?: unknown }, but?: string) => terms.some((x) => x.id !== but && x.term === t.term && x.language === t.language);
    if (path === LIST && method === "POST") {
      const made = term(terms.length + 1, { term: body.term as string, language: /[一-鿿]/.test(body.term as string) ? "zh" : "en", source: "manual" });
      if (same(made)) return refuse(409, "TERM_EXISTS", "该语言下已有同名术语");
      terms = [made, ...terms];
      return json(made);
    }
    const chosen = (b: Body) => terms.filter((t) => (b.term_ids ? (b.term_ids as string[]).includes(t.id) : meets(t, b.filter as TableFilter, (b.q as string) ?? "")));
    if (path === LIST && method === "PATCH") {
      const list = chosen(body);
      for (const t of list) put(t.id, body.set as Partial<Term>);
      return json({ updated: list.length });
    }
    if (path === `${LIST}/delete`) {
      const list = chosen(body);
      const theirs = role === "annotator" ? list.filter((t) => t.created_by !== "u1").length : 0;
      if (theirs) return refuse(403, "FORBIDDEN", `其中 ${theirs} 条是别人建的，不能删除`);
      terms = terms.filter((t) => !list.includes(t));
      return json({ deleted: list.length });
    }
    const one = terms.find((t) => `${path}/`.startsWith(`/kb/terms/${t.id}/`));
    if (!one) return shell(input, init);
    if (path.endsWith("/examples")) return json(put(one.id, { examples: [...one.examples, body as unknown as Term["examples"][0]] }));
    if (method === "DELETE") {
      terms = terms.filter((t) => t !== one);
      return json(undefined, 204);
    }
    if (method === "PATCH") {
      const { base, ...set } = body as { base: Body } & Body;
      if (Object.keys(set).some((k) => JSON.stringify(base[k] ?? null) !== JSON.stringify(one[k as keyof Term] ?? null))) return refuse(409, "EDIT_CONFLICT", "别人刚改过，请看最新内容", { current: one });
      if (same({ ...one, ...set }, one.id)) return refuse(409, "TERM_EXISTS", "该语言下已有同名术语");
      return json(put(one.id, set));
    }
    return json(one);
  });
  return s;
}

const PAGE = at("knowledge?tab=terms");
const LIST = "/projects/p1/kb/terms";
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const rows = () => [...document.querySelectorAll<HTMLElement>("tr[data-row-key]")].filter((r) => !r.closest(".ant-table-header"));
const row = (name: string) => rows().find((r) => r.querySelector(".term-name")?.textContent === name)!;
const cell = (name: string, column: string) => row(name).querySelector<HTMLElement>(`.et-cell[aria-label*="，${column}："]`)!;
const loaded = () => waitFor(() => expect(row("water crisis")).toBeTruthy(), WAIT);
const names = () => rows().map((r) => r.querySelector(".term-name")?.textContent);
const where = () => new URLSearchParams(screen.getByTestId("where").textContent!.split("?")[1]);
const segments = () => [...document.querySelectorAll('.term-tab [role="tab"]')].map((b) => b.textContent);
const next = () => document.querySelector<HTMLElement>(".ant-pagination-next button")!;
const segment = (name: string) => [...document.querySelectorAll<HTMLElement>('.term-tab [role="tab"]')].find((b) => b.textContent!.startsWith(name))!;
const plain = (text: string | null) => text?.replace(/(?<=^.)\s(?=.$)/, "");
const button = (name: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>("button, a.btn")].find((b) => plain(b.getAttribute("aria-label") ?? b.textContent) === name)!;
const check = (name: string) => row(name).querySelector<HTMLInputElement>(".ant-checkbox-input")!;
const editor = () => document.activeElement as HTMLInputElement;
const toast = (text: string) => waitFor(() => expect(document.querySelector(".ant-message")?.textContent).toContain(text), WAIT);
const card = () => document.querySelector<HTMLElement>('[data-testid="term-card"]')!;

describe("术语表", () => {
  it("列与状态分段；改一格只发这一格，行留在原处", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const heads = [...document.querySelectorAll(".ant-table-header thead th")].map((th) => th.textContent).filter(Boolean);
    expect(heads).toEqual(["术语", "语言", "译名", "译名语言", "领域", "定义", "状态", "例句"]);
    expect(segments()).toEqual(["全部 4", "待确认 3", "已确认 1"]);
    expect([...row("water crisis").querySelectorAll(".et-cell")].map((c) => c.textContent)).toEqual(["water crisis", "英语", "水危机；水問題", "中文；日语", "环境", "", "确认", "0", ""]);
    const reads = s.sent("GET", LIST).length;
    const u = user();
    await u.click(cell("drought", "领域"));
    await u.keyboard("气候{Enter}");
    await waitFor(() => expect(cell("drought", "领域").textContent).toBe("气候"), WAIT);
    expect(s.sent("PATCH", "/kb/terms/t2")).toEqual([{ domain: "气候", base: { domain: null } }]);
    expect(s.sent("GET", LIST)).toHaveLength(reads);
    expect(names()).toEqual(["water crisis", "drought", "irrigation", "水权"]);
  }, SLOW);

  it("筛空、分段、查找都进地址并发给服务端；分段计数不受状态影响", async () => {
    const s = server();
    renderApp(`${PAGE}&filter=${encodeURIComponent('{"domain":[null]}')}`);
    await waitFor(() => expect(names()).toEqual(["drought", "水权"]), WAIT);
    expect(segments()).toEqual(["全部 2", "待确认 2", "已确认 0"]);
    expect(document.querySelector(".et-chip")!.textContent).toBe("领域 空");
    const u = user();
    await u.click(segment("已确认"));
    expect(await screen.findByText("没有匹配的术语", undefined, WAIT)).toBeTruthy();
    expect(JSON.parse(where().get("filter")!)).toEqual({ domain: [null], status: ["confirmed"] });
    // the segments stand for this condition: no chip repeats it
    expect(document.querySelectorAll(".et-chip")).toHaveLength(1);
    await u.click(button("清除筛选"));
    await loaded();
    await u.type(screen.getByLabelText("术语或译名包含"), "RIGHT{Enter}");
    await waitFor(() => expect(names()).toEqual(["水权"]), WAIT);
    expect(s.calls.at(-1)!.query.get("q")).toBe("RIGHT");
    // another tab of the page starts without them
    await u.click(screen.getByRole("tab", { name: /^笔记/ }));
    expect([...where().keys()]).toEqual(["tab"]);
  }, SLOW);

  it("确认与改回都是一次点击，双击不会又改回；分段跟着变", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.dblClick(button("确认「drought」"));
    await waitFor(() => expect(segments()).toEqual(["全部 4", "待确认 2", "已确认 2"]), WAIT);
    expect(s.sent("PATCH", "/kb/terms/t2")).toEqual([{ status: "confirmed", base: { status: "draft" } }]);
    await u.click(button("「irrigation」已确认，改回待确认"));
    await waitFor(() => expect(s.terms().find((t) => t.id === "t3")!.status).toBe("draft"), WAIT);
    expect(await within(row("irrigation")).findByText("确认")).toBeTruthy();
  }, SLOW);

  it("在「待确认」下确认后行留在原处，翻页前先重取本页", async () => {
    const s = server({ terms: Array.from({ length: 60 }, (_, i) => term(i + 1, { term: `term ${i + 1}` })) });
    renderApp(`${PAGE}&filter=${encodeURIComponent('{"status":["draft"]}')}`);
    await waitFor(() => expect(rows()).toHaveLength(50), WAIT);
    const u = user();
    await u.click(button("确认「term 1」"));
    await waitFor(() => expect(s.terms()[0].status).toBe("confirmed"), WAIT);
    expect(row("term 1")).toBeTruthy();
    await u.click(document.querySelector<HTMLElement>(".ant-pagination-next button")!);
    await toast("本页有改动，已重新读取");
    await waitFor(() => expect(names().slice(-1)).toEqual(["term 51"]), WAIT);
    expect(where().get("page")).toBeNull();
  }, SLOW);

  it("没存上的确认留下按钮和原因，再点一次就是重试", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    s.offline = true;
    await u.click(button("确认「drought」"));
    expect(await screen.findByText("没有保存，请重试", undefined, WAIT)).toBeTruthy();
    s.offline = false;
    await u.click(button("确认「drought」"));
    await waitFor(() => expect(screen.queryByText("没有保存，请重试")).toBeNull(), WAIT);
    expect(s.terms()[1].status).toBe("confirmed");
  }, SLOW);

  it("译名小窗：光标停在所点的一项，加一个译名，Enter 一次存下", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(within(cell("water crisis", "译名")).getByText(/水問題/));
    await waitFor(() => expect(editor().value).toBe("水問題"), WAIT);
    await u.keyboard("水不足");
    await u.click(button("添加译名"));
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("译名 3"), WAIT);
    await u.keyboard("水荒{Enter}");
    await waitFor(() => expect(cell("water crisis", "译名").textContent).toBe("水危机；水不足；水荒"), WAIT);
    const before = [{ language: "zh", text: "水危机" }, { language: "ja", text: "水問題" }];
    expect(s.sent("PATCH", "/kb/terms/t1")).toEqual([{ translations: [before[0], { language: "ja", text: "水不足" }, { language: "ja", text: "水荒" }], base: { translations: before } }]);
    // the cursor went on to the next row
    await waitFor(() => expect(row("drought").querySelector(".term-open")).toBeTruthy(), WAIT);
    await u.keyboard("{Escape}");
    expect(s.sent("PATCH", "/kb/terms/t2")).toEqual([]);
  }, SLOW);

  it("点译名语言打开同一个小窗；清空一行就是删掉这个译名", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(within(cell("water crisis", "译名语言")).getByText(/日语/));
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("译名 2 的语言"), WAIT);
    expect(document.querySelectorAll(".term-trs")).toHaveLength(1);
    await u.clear(screen.getByLabelText("译名 1"));
    await u.keyboard("{Enter}");
    await waitFor(() => expect(s.terms()[0].translations).toEqual([{ language: "ja", text: "水問題" }]), WAIT);
  }, SLOW);

  it("新建：表首空行，填好术语即保存，Tab 接着填其余格；重名写在格下", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(button("新建术语"));
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("术语"), WAIT);
    await u.keyboard("drought{Enter}");
    expect(await screen.findByText("该语言下已有同名术语", undefined, WAIT)).toBeTruthy();
    await u.keyboard("{Escape}");
    // pressed again: the same empty row
    await u.click(button("新建术语"));
    expect(rows()).toHaveLength(5);
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("术语"), WAIT);
    await u.keyboard("aquifer{Tab}");
    await u.keyboard("{Tab}");
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("译名 1"), WAIT);
    await u.keyboard("含水层{Enter}");
    await waitFor(() => expect(s.terms()[0]).toMatchObject({ term: "aquifer", language: "en", translations: [{ language: "zh", text: "含水层" }] }), WAIT);
    expect(s.sent("POST", LIST)).toEqual([{ term: "drought" }, { term: "aquifer" }]);
    // the next empty row is open above it
    expect(names().slice(0, 2)).toEqual([undefined, "aquifer"]);
    expect(segments()[0]).toBe("全部 5");
  }, SLOW);

  it("连着新建：Enter 到译名，再按 Enter 开下一个空行，不进入已有的术语", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    const on = (name: string) => waitFor(() => expect([editor().getAttribute("aria-label"), editor().value]).toEqual([name, ""]), WAIT);
    await u.click(button("新建术语"));
    await on("术语");
    await u.keyboard("aquifer{Enter}");
    await on("译名 1");
    await u.keyboard("含水层{Enter}");
    await on("术语");
    await u.keyboard("水库{Enter}");
    await on("译名 1");
    await waitFor(() => expect(row("水库")).toBeTruthy(), WAIT);
    await u.keyboard("reservoir{Enter}");
    await on("术语");
    // the last cell of a new row is the end too
    await u.click(cell("aquifer", "定义"));
    await u.keyboard("{Tab}");
    expect(document.querySelector(".et-edit")).toBeNull();
    await waitFor(() => expect(s.terms().slice(0, 2).map((t) => [t.term, t.translations])).toEqual([["水库", [{ language: "en", text: "reservoir" }]], ["aquifer", [{ language: "zh", text: "含水层" }]]]), WAIT);
    expect(s.terms().slice(2).map((t) => t.term)).toEqual(["water crisis", "drought", "irrigation", "水权"]);
  }, SLOW);

  it("查找后新建：不含所查文字的也在表里，分段和页脚一起数上", async () => {
    server();
    renderApp(`${PAGE}&q=water`);
    await loaded();
    expect(segments()).toEqual(["全部 2", "待确认 2", "已确认 0"]);
    const u = user();
    await u.click(button("新建术语"));
    await u.keyboard("glacier{Enter}");
    await waitFor(() => expect(segments()).toEqual(["全部 3", "待确认 3", "已确认 0"]), WAIT);
    expect(rows()).toHaveLength(3);
    expect(document.querySelector(".et-foot")!.textContent).toContain("共 3 条");
  }, SLOW);

  it("抽取完成时正在改别的术语：存好之后才重新读取，写的内容都在", async () => {
    const s = server({ terms: many(50) });
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(button("抽取术语"));
    await waitFor(() => expect(button("开始抽取")).toBeTruthy(), WAIT);
    await u.click(button("开始抽取"));
    await waitFor(() => expect(button("抽取术语").disabled).toBe(true), WAIT);
    await u.click(cell("term 20", "定义"));
    // pasted: typing takes two seconds a letter here, with fifty rows in jsdom
    await u.paste("A long definition");
    s.extracted = many(60).map((t, i) => ({ ...t, id: `new${i}`, term: `candidate ${i}` }));
    await toast("新增 60 条");
    await u.paste(" typed while the job ran");
    expect([editor().value, names()[0]]).toEqual(["A long definition typed while the job ran", "water crisis"]);
    await u.keyboard("{Enter}{Escape}");
    await waitFor(() => expect(names()[0]).toBe("candidate 0"), WAIT);
    expect(s.terms().find((t) => t.term === "term 20")!.definition).toBe("A long definition typed while the job ran");
  }, 60_000);

  it("新建后就地确认，分段数跟着变", async () => {
    server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(button("新建术语"));
    await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("术语"), WAIT);
    await u.keyboard("aquifer{Enter}");
    await waitFor(() => expect(button("确认「aquifer」")).toBeTruthy(), WAIT);
    expect(segments()).toEqual(["全部 5", "待确认 4", "已确认 1"]);
    await u.click(button("确认「aquifer」"));
    await waitFor(() => expect(segments()).toEqual(["全部 5", "待确认 3", "已确认 2"]), WAIT);
    expect(names()).toEqual(["aquifer", "water crisis", "drought", "irrigation", "水权"]);
  }, SLOW);

  it("新行没填也能翻页，翻回来已去掉；填了没存上的，提示里带着内容", async () => {
    const s = server({ terms: many(60, { status: "confirmed" }) });
    renderApp(`${PAGE}&filter=${encodeURIComponent('{"status":["confirmed"]}')}`);
    await loaded();
    const u = user();
    const create = async (text: string) => {
      await u.click(button("新建术语"));
      await waitFor(() => expect(editor().getAttribute("aria-label")).toBe("术语"), WAIT);
      await u.keyboard(text);
    };
    await create("{Escape}");
    await u.click(next());
    await waitFor(() => expect(names()[0]).toBe("term 51"), WAIT);
    expect(document.querySelector(".ant-notification-notice")).toBeNull();
    await u.click(document.querySelector<HTMLElement>(".ant-pagination-prev button")!);
    await waitFor(() => expect(names()[0]).toBe("water crisis"), WAIT);

    s.offline = true;
    await create("aquifer");
    await u.click(next());
    await waitFor(() => expect(document.querySelector(".ant-notification-notice")?.textContent).toContain("「新术语」的术语没有保存aquifer"), WAIT);
    expect(where().get("page")).toBe("2");
  }, 60_000);

  it("单独删掉的行从所选里去掉", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(check("water crisis"));
    await u.click(check("drought"));
    await u.click(button("删除术语「drought」"));
    await waitFor(() => expect(document.querySelector(".ant-popconfirm .ant-btn-dangerous")).toBeTruthy(), WAIT);
    await u.click(document.querySelector(".ant-popconfirm .ant-btn-dangerous")!);
    await waitFor(() => expect(button("确认 1 条")).toBeTruthy(), WAIT);
    await u.click(button("确认 1 条"));
    await waitFor(() => expect(s.sent("PATCH", LIST)).toEqual([{ term_ids: ["t1"], set: { status: "confirmed" } }]), WAIT);
  }, SLOW);

  it("批量确认只动待确认的；改领域写明会覆盖几条；删除先确认", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    for (const name of ["drought", "irrigation", "水权"]) await u.click(check(name));
    expect(document.querySelector(".et-count")!.textContent).toContain("已选 3 条");
    await u.click(button("确认 2 条"));
    await toast("已确认 2 条");
    expect(s.sent("PATCH", LIST)).toEqual([{ term_ids: ["t2", "t4"], set: { status: "confirmed" } }]);
    await waitFor(() => expect(segments()).toEqual(["全部 4", "待确认 1", "已确认 3"]), WAIT);

    for (const name of ["drought", "irrigation"]) await u.click(check(name));
    expect(button("确认 0 条")).toBeUndefined();
    await u.click(button("改领域"));
    const input = await waitFor(() => {
      const box = document.querySelector<HTMLInputElement>('.ant-modal input[aria-label="领域"]');
      expect(box).toBeTruthy();
      return box!;
    }, WAIT);
    await u.click(input);
    await u.keyboard("农业");
    expect(document.querySelector(".ant-modal [role=status]")!.textContent).toBe("2 条，其中 1 条已有领域，会被覆盖");
    await u.click(button("应用到 2 条"));
    await toast("已修改 2 条");
    expect(s.sent("PATCH", LIST).at(-1)).toEqual({ term_ids: ["t2", "t3"], set: { domain: "农业" } });

    await waitFor(() => expect(cell("drought", "领域").textContent).toBe("农业"), WAIT);
    await u.click(check("drought"));
    await u.click(button("删除 1 条"));
    const ask = await waitFor(() => {
      const box = document.querySelector<HTMLElement>(".ant-modal-confirm-body");
      expect(box?.textContent).toBe("删除 1 条术语？例句会一并删除。");
      return box!.closest<HTMLElement>(".ant-modal-confirm")!;
    }, WAIT);
    await u.click(button("删除", ask));
    await toast("已删除 1 条");
    await waitFor(() => expect(names()).toEqual(["water crisis", "irrigation", "水权"]), WAIT);
  }, SLOW);

  it("选中全部时发筛选条件，不发编号", async () => {
    const s = server({ terms: Array.from({ length: 60 }, (_, i) => term(i + 1, { term: `term ${i + 1}`, domain: i < 55 ? null : "水利", status: i % 2 ? "confirmed" : "draft" })) });
    renderApp(`${PAGE}&q=term`);
    await waitFor(() => expect(rows()).toHaveLength(50), WAIT);
    const u = user();
    await u.click(document.querySelector<HTMLInputElement>('input[aria-label="选择本页"]')!);
    await u.click(button("选中全部 60 条"));
    await u.click(button("确认 30 条"));
    await toast("已确认 30 条");
    expect(s.sent("PATCH", LIST)).toEqual([{ filter: { status: ["draft"] }, q: "term", set: { status: "confirmed" } }]);
  }, SLOW);

  it("标注者能改能确认，只有自己建的能删；批量删到别人的，写明原因、一条不删", async () => {
    const s = server({ role: "annotator" });
    renderApp(PAGE);
    await loaded();
    expect(button("确认「drought」")).toBeTruthy();
    expect(button("删除术语「water crisis」")).toBeTruthy();
    expect(button("删除术语「drought」")).toBeUndefined();
    const u = user();
    for (const name of ["water crisis", "drought"]) await u.click(check(name));
    await u.click(button("删除 2 条"));
    const ask = await waitFor(() => {
      const box = document.querySelector<HTMLElement>(".ant-modal-confirm");
      expect(box).toBeTruthy();
      return box!;
    }, WAIT);
    await u.click(button("删除", ask));
    await toast("其中 1 条是别人建的，不能删除");
    expect(s.terms()).toHaveLength(4);
  }, SLOW);

  it("查看者只读：没有勾选框和编辑，状态是标签，仍可筛选和看例句", async () => {
    server({ role: "viewer" });
    renderApp(PAGE);
    await loaded();
    expect(document.querySelector(".term-tab .ant-checkbox-input")).toBeNull();
    expect(document.querySelector(".et-cell.can")).toBeNull();
    expect(within(row("irrigation")).getByText("已确认").tagName).toBe("SPAN");
    expect([button("新建术语"), button("抽取术语")]).toEqual([undefined, undefined]);
    await user().click(button("「irrigation」的例句，1 条"));
    await waitFor(() => expect(card()?.textContent).toContain("They built canals."), WAIT);
    expect([button("从摘录选"), button("移除例句 1")]).toEqual([undefined, undefined]);
  }, SLOW);
});

describe("例句抽屉", () => {
  it("从地址打开；从摘录选加入，表里的条数跟着变；移除带改前的例句", async () => {
    const s = server();
    renderApp(`${PAGE}&term=t3&tq=irrigation`);
    await waitFor(() => expect(card()).toBeTruthy(), WAIT);
    // the link names the term: its row is behind the drawer
    await waitFor(() => expect(names()).toEqual(["irrigation"]), WAIT);
    expect(where().get("q")).toBe("irrigation");
    expect(card().querySelector(".term-facts")!.textContent).toBe("译名—定义Supply of water to land.来源语料");
    const u = user();
    await u.click(button("从摘录选", card()));
    const box = await waitFor(() => {
      const found = card().querySelector<HTMLInputElement>(".term-pick .ant-checkbox-input");
      expect(found).toBeTruthy();
      return found!;
    }, WAIT);
    await u.click(box);
    await u.click(button("加入 1 条", card()));
    await toast("已加入 1 条例句");
    expect(button("「irrigation」的例句，2 条")).toBeTruthy();
    const stored = s.terms()[2].examples;
    await u.click(button("移除例句 1", card()));
    await waitFor(() => expect(s.terms()[2].examples).toHaveLength(1), WAIT);
    expect(s.sent("PATCH", "/kb/terms/t3")).toEqual([{ examples: [stored[1]], base: { examples: stored } }]);
    // the button has gone, the focus has not left the drawer
    fireEvent.keyDown(document.activeElement!, { key: "Escape", keyCode: 27 });
    await waitFor(() => expect(where().get("term")).toBeNull(), WAIT);
  }, SLOW);

  it("摘录里没有例句时写明", async () => {
    server({ found: [] });
    renderApp(`${PAGE}&term=t1`);
    await waitFor(() => expect(card()).toBeTruthy(), WAIT);
    await user().click(button("从摘录选", card()));
    expect(await within(card()).findByText("摘录里还没有例句", undefined, WAIT)).toBeTruthy();
  }, SLOW);

  it("去检索里选：以术语为查询式打开检索", async () => {
    server();
    renderApp(`${PAGE}&term=t1`);
    await waitFor(() => expect(card()).toBeTruthy(), WAIT);
    expect(button("去检索里选", card()).getAttribute("href")).toBe("/p/p1/search?q=water+crisis");
    setExampleTerm(null);
  }, SLOW);

  it("抽取来的术语，去检索里选时打开例句出自的语料", async () => {
    server({ terms: [term(1, { term: "water crisis", examples: [{ text: "The water crisis.", source: "新闻英文《news_001》" }] })] });
    renderApp(`${PAGE}&term=t1`);
    await waitFor(() => expect(card()).toBeTruthy(), WAIT);
    await waitFor(() => expect(button("去检索里选", card()).getAttribute("href")).toBe("/p/p1/search?q=water+crisis&corpus=c1"), WAIT);
  }, SLOW);

  it("从那里来的，行上的按钮点一下就加入这个术语，也能换一个", async () => {
    const s = server();
    const hit = { hit_id: "h1", document_id: "d1", sentence_index: 0, start_cp: 4, end_cp: 9, left: "The ", match: "water", right: " crisis.", document_title: "a" } as Hit;
    setExampleTerm({ projectId: "p1", id: "t1", term: "water crisis" });
    renderShell(at("search"), <TermExampleButton projectId="p1" hit={hit} source="a · 句 1" />);
    const u = user();
    await u.click(await screen.findByLabelText("加入术语「water crisis」的例句", undefined, WAIT));
    await toast("已加入术语「water crisis」的例句");
    expect(s.sent("POST", "/kb/terms/t1/examples")).toEqual([{ hit_id: "h1", document_id: "d1", start_cp: 4, end_cp: 9, text: "The water crisis.", source: "a · 句 1" }]);
    expect((await screen.findByLabelText<HTMLButtonElement>("已加入术语「water crisis」的例句", undefined, WAIT)).disabled).toBe(true);
    await u.click(button("换一个术语"));
    expect(await screen.findByLabelText("加入术语例句")).toBeTruthy();
  }, SLOW);
});
