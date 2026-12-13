/** The page 摘录 (contracts/p17.md 2.5–2.9), with the answers of tests/fixtures/p17/api.json. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Excerpt } from "../src/api";
import { ExcerptsProvider } from "../src/components/global/excerpts";
import { originOf } from "../src/features/excerpts/ExcerptCard";
import Excerpts from "../src/features/excerpts/Excerpts";

// the bar of the page without the rest of the shell
vi.mock("../src/components/shell/shell", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useShell: () => ({ projectId: EXAMPLE.project_id, assistantOpen: false, setAssistantOpen: () => {} }),
}));
import fixture from "../../../tests/fixtures/p17/api.json";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const [TEXT, FIGURE, TABLE, EXAMPLE] = fixture.list.response.items as unknown as Excerpt[];
const P = EXAMPLE.project_id;
const of = (x: Excerpt, over: object) => ({ ...x, ...over }) as Excerpt;

interface Call {
  method: string;
  path: string;
  query: string;
  body: any;
}
interface Server {
  items: Excerpt[];
  role?: string;
  demo?: boolean;
  /** Answers before the rest. */
  answer?: (c: Call) => Response | undefined;
}

function serve(server: Server) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: url.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const given = server.answer?.(call);
    if (given) return given;
    const { path, method } = call;
    if (path === `/api/projects/${P}`) return json({ id: P, name: "P", role: server.role ?? "owner" });
    if (path === `/api/projects/${P}/excerpts` && method === "GET") {
      const [page, size] = [Number(url.searchParams.get("page") ?? 1), Number(url.searchParams.get("page_size") ?? 50)];
      const list = url.searchParams.get("mine") ? server.items.filter((x) => x.created_by === EXAMPLE.created_by) : server.items;
      return json({ items: list.slice((page - 1) * size, page * size), total: list.length });
    }
    if (path.startsWith("/api/excerpts/") && method === "DELETE") {
      server.items = server.items.filter((x) => !path.endsWith(x.id));
      return new Response(null, { status: 204 });
    }
    if (path.startsWith("/api/excerpts/") && method === "PATCH") {
      server.items = server.items.map((x) => (path.endsWith(x.id) ? of(x, call.body) : x));
      return json(server.items.find((x) => path.endsWith(x.id)));
    }
    if (path.endsWith("/excerpts/export")) return json(fixture.export.response);
    return json({});
  });
  return calls;
}

function Address() {
  const at = useLocation();
  return <output>{at.pathname + at.search}</output>;
}

function show(server: Server, at = `/p/${P}/excerpts`) {
  const calls = serve(server);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (server.demo) client.setQueryData(["me"], { id: "d", is_demo: true });
  render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[at]}>
          <ExcerptsProvider projectId={P}>
            <Routes>
              <Route path="/p/:projectId/excerpts" element={<Excerpts />} />
              <Route path="*" element={null} />
            </Routes>
            <Address />
          </ExcerptsProvider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
  return calls;
}
const card = (name: string | RegExp) => screen.findByRole("article", { name }, WAIT);
const sent = (calls: Call[], method: string, end: string) => calls.filter((c) => c.method === method && c.path.endsWith(end));
const pick = async (button: string, format: string) => {
  fireEvent.click(screen.getByRole("button", { name: button }));
  fireEvent.click(await screen.findByRole("menuitem", { name: format }, WAIT));
};

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("摘录页", () => {
  it("shows the four kinds with their sources, states and ways back", async () => {
    show({ items: [TEXT, FIGURE, TABLE, EXAMPLE] });
    const example = await card(/^例句：/);
    expect(example.querySelector("b")!.textContent).toBe("Language");
    expect(example.textContent).toContain("a · 句 1 · 作文");
    expect(within(example).getByRole("link", { name: "回到检索" }).getAttribute("href")).toContain(`/p/${P}/search`);
    expect(within(example).getByRole("link", { name: "a" }).getAttribute("href")).toBe(`/p/${P}/corpora/documents/${EXAMPLE.ref.document_id}?s=0`);

    const table = await card("表：词频");
    expect([...table.querySelectorAll("th")].map((x) => x.textContent)).toEqual(["词", "频次"]);
    expect([...table.querySelectorAll("tbody td")].map((x) => x.textContent)).toEqual(["language", "1", "system", "1"]);
    expect(table.textContent).toContain("数据未变");
    expect(within(table).getByRole("link", { name: "回到结果" }).getAttribute("href")).toContain(TABLE.ref.stat_id!);
    expect(table.textContent).not.toContain("范围：作文");
    fireEvent.click(within(table).getByRole("button", { name: "详情" }));
    expect(table.textContent).toContain("范围：作文");

    const figure = await card("图：词频图");
    expect(within(figure).getByRole("img", { name: "词频图" }).getAttribute("src")).toBe(`/api/excerpts/${FIGURE.id}/image`);
    expect(figure.textContent).toContain("数据已变化");

    const text = await card("文字：Language is a system.");
    expect(text.textContent).toContain("来源已删除");
    expect(within(text).queryByRole("link")).toBeNull();
  }, SLOW);

  it("shows five rows of a long table, and the rest on request", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => [`w${i}`, i]);
    show({ items: [of(TABLE, { content: { ...TABLE.content, rows } })] });
    const table = await card("表：词频");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(5);
    fireEvent.click(within(table).getByRole("button", { name: "展开其余 3 行" }));
    expect(table.querySelectorAll("tbody tr")).toHaveLength(8);
  }, SLOW);

  it("exports all, one's own or those chosen, also chosen on a page read later", async () => {
    const items = Array.from({ length: 51 }, (_, i) => of(EXAMPLE, { id: `e${i}`, content: { ...EXAMPLE.content, sentence: `Language ${i}.` } }));
    const calls = show({ items });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择「Language 0.」" }, WAIT));
    expect(screen.getByText("已选 1 条")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^加载更多/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择「Language 50.」" }, WAIT));
    expect(screen.getByText("已选 2 条")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^加载更多/ })).toBeNull();
    await pick("导出所选", "Word");
    await waitFor(() => expect(sent(calls, "POST", "/export").map((c) => c.body)).toEqual([{ format: "docx", excerpt_ids: ["e0", "e50"] }]), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "取消选择" }));
    expect(screen.getByRole("tab", { name: "全部 51" }).getAttribute("aria-selected")).toBe("true");
  }, SLOW);

  it("我加的 filters, stays chosen in the tab, and is what 导出 exports", async () => {
    const other = of(TEXT, { id: "o1", created_by: "x", created_by_name: "张三", text: "他人的一条" });
    const calls = show({ items: [other, EXAMPLE] });
    await card(/他人的一条/);
    fireEvent.click(await screen.findByRole("tab", { name: "我加的 1" }, WAIT));
    await waitFor(() => expect(screen.queryByRole("article", { name: /他人的一条/ })).toBeNull(), WAIT);
    expect(document.querySelector("output")!.textContent).toBe(`/p/${P}/excerpts?mine=1`);
    expect(sessionStorage.getItem(`excerpts-mine:${P}`)).toBe("1");
    await card(/^例句：/);
    await pick("导出", "例句表 CSV");
    await waitFor(() => expect(sent(calls, "POST", "/export").map((c) => c.body)).toEqual([{ format: "csv", mine: true }]), WAIT);
  }, SLOW);

  it("a plain address goes by what was chosen in the tab before", async () => {
    sessionStorage.setItem(`excerpts-mine:${P}`, "1");
    show({ items: [EXAMPLE] });
    await waitFor(() => expect(document.querySelector("output")!.textContent).toBe(`/p/${P}/excerpts?mine=1`), WAIT);
  }, SLOW);

  it("notes and titles: Enter and leaving save, Esc does not, an empty title stays, a refused one stays in its field", async () => {
    let refuse = false;
    const calls = show({ items: [TABLE], answer: (c) => (refuse && c.method === "PATCH" ? json({ error: { code: "FORBIDDEN", message: "权限不足" } }, 403) : undefined) });
    const table = await card("表：词频");
    const bodies = () => sent(calls, "PATCH", TABLE.id).map((c) => c.body);
    const write = (button: string, field: string, value: string) => {
      fireEvent.click(within(table).getByRole("button", { name: button }));
      const box = within(table).getByRole("textbox", { name: field });
      fireEvent.change(box, { target: { value } });
      return box;
    };
    fireEvent.keyDown(write("写备注", "改备注", "第三章用"), { key: "Enter" });
    await waitFor(() => expect(bodies()).toEqual([{ note: "第三章用" }]), WAIT);
    await waitFor(() => expect(within(table).getByRole<HTMLButtonElement>("button", { name: "第三章用" }).disabled).toBe(false), WAIT);

    fireEvent.keyDown(write("词频", "改表题", "别的"), { key: "Escape" });
    fireEvent.blur(write("词频", "改表题", "  "));
    expect(within(table).getByRole("button", { name: "词频" })).toBeTruthy();
    expect(bodies()).toHaveLength(1);
    fireEvent.blur(write("词频", "改表题", "表 1"));
    await waitFor(() => expect(bodies()[1]).toEqual({ title: "表 1" }), WAIT);
    await waitFor(() => expect(within(table).getByRole<HTMLButtonElement>("button", { name: "表 1" }).disabled).toBe(false), WAIT);

    refuse = true;
    fireEvent.keyDown(write("第三章用", "改备注", "第四章用"), { key: "Enter" });
    expect(await screen.findByText("权限不足", {}, WAIT)).toBeTruthy();
    const kept = await within(table).findByRole<HTMLTextAreaElement>("textbox", { name: "改备注" }, WAIT);
    expect([kept.value, bodies()[2]]).toEqual(["第四章用", { note: "第四章用" }]);
    refuse = false;
    fireEvent.blur(kept);
    await waitFor(() => expect(bodies()[3]).toEqual({ note: "第四章用" }), WAIT);
    await waitFor(() => expect(within(table).queryByRole("textbox", { name: "改备注" })).toBeNull(), WAIT);
  }, SLOW);

  it("deletes an example at once, and asks for tables, notes and other people's items", async () => {
    const noted = of(EXAMPLE, { id: "n1", note: "用", content: { ...EXAMPLE.content, sentence: "Noted." } });
    const others = of(TEXT, { id: "o1", created_by: "x", created_by_name: "张三", actions: ["delete"], text: "他人的一条" });
    const calls = show({ items: [EXAMPLE, TABLE, noted, others] });
    const gone = () => calls.filter((c) => c.method === "DELETE").length;
    const bin = async (name: string | RegExp) => fireEvent.click(within(await card(name)).getByRole("button", { name: /^删除/ }));
    await bin(/^例句：Language/);
    await waitFor(() => expect(screen.queryByRole("article", { name: /^例句：Language/ })).toBeNull(), WAIT);
    expect(gone()).toBe(1);
    for (const [name, title, content] of [
      ["表：词频", "删除表「词频」？", ""],
      ["例句：Noted.", "删除这条例句？", "备注会一并删除。"],
      ["文字：他人的一条", "删除这条文字？", "张三 加入的。"],
    ]) {
      await bin(name);
      const dialog = await screen.findByRole("dialog", { name: title }, WAIT);
      expect(dialog.querySelector(".ant-modal-confirm-content")?.textContent ?? "").toBe(content);
      fireEvent.click(within(dialog).getByRole("button", { name: /取\s*消/ }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull(), WAIT);
    }
    expect(gone()).toBe(1);
  }, SLOW);

  it("a sentence inserted whole, as from 语义检索, is not bold", async () => {
    show({ items: [of(EXAMPLE, { content: { ...EXAMPLE.content, sentence: "Clean water.", match: [0, 12] } })] });
    expect((await card(/^例句：/)).querySelector("b")).toBeNull();
  }, SLOW);

  it("清空我加的 asks with the number of one's own", async () => {
    const other = of(TEXT, { id: "o1", created_by: "x", created_by_name: "张三", text: "他人的一条" });
    const calls = show({ items: [other, EXAMPLE], answer: (c) => (c.method === "DELETE" ? json(fixture.clear.response) : undefined) });
    fireEvent.click(await screen.findByRole("button", { name: "清空我加的" }, WAIT));
    const dialog = await screen.findByRole("dialog", { name: "删除你加入的 1 条摘录？" }, WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(sent(calls, "DELETE", "/excerpts").map((c) => c.query)).toEqual(["?mine=true"]), WAIT);
  }, SLOW);

  it("says what to do without items, and only that there are none to a viewer", async () => {
    show({ items: [] });
    expect(await screen.findByText("还没有摘录。在结果行点“插入”加入。", {}, WAIT)).toBeTruthy();
    expect(screen.getByRole("link", { name: "去检索" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "导出" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "方法附录" }).disabled).toBe(true);
  }, SLOW);

  it("a viewer reads and exports, and changes nothing", async () => {
    show({ items: [of(TABLE, { actions: [], note: "第三章用" })], role: "viewer" });
    const table = await card("表：词频");
    expect(table.textContent).toContain("第三章用");
    expect(within(table).getAllByRole("button").map((b) => b.textContent)).toEqual(["详情"]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "导出" }).disabled).toBe(false);
  }, SLOW);

  it("a list that cannot be read says why, and 重试 reads it again", async () => {
    let fail = true;
    show({ items: [EXAMPLE], answer: (c) => (fail && c.query.includes("page_size=50") ? json({ error: { code: "FORBIDDEN", message: "权限不足" } }, 403) : undefined) });
    expect(await screen.findByText(/权限不足/, {}, WAIT)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await card(/^例句：/)).toBeTruthy();
  }, SLOW);

  it("in the demo the controls are there and lead to the login", async () => {
    const calls = show({ items: [of(TABLE, { actions: [] })], demo: true });
    const table = await card("表：词频");
    fireEvent.click(within(table).getByRole("button", { name: /^删除/ }));
    expect(await screen.findByRole("button", { name: /登录/ }, WAIT)).toBeTruthy();
    expect(calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/lookup"))).toEqual([]);
  }, SLOW);
});

describe("回到", () => {
  it("an example without a search opens its context at the hit; a passage its place; what is deleted nothing", () => {
    const { search: _, ...ref } = EXAMPLE.ref;
    const origin = originOf(of(EXAMPLE, { ref }))!;
    expect(origin).toMatchObject({ label: "上下文", hit: { left: "", match: "Language", right: " is a system.", sentence_index: 0, document_id: EXAMPLE.ref.document_id } });
    expect(originOf(of(TEXT, { state: "current" }))).toEqual({ label: "回到原处", to: `/p/${P}/annotate?layer=${TEXT.ref.layer_id}&doc=${TEXT.ref.document_id}&s=0` });
    const { layer_id: _l, ...read } = TEXT.ref;
    expect(originOf(of(TEXT, { state: "current", ref: read }))).toEqual({ label: "回到原处", to: `/p/${P}/corpora/documents/${TEXT.ref.document_id}?s=0` });
    expect(originOf(TEXT)).toBeNull();
    expect(originOf(of(TABLE, { state: "deleted" }))).toBeNull();
  });
});
