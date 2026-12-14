import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocSentence, DocumentDetail } from "../src/api";
import { ReadingText, translationsOf, type ReadingRow, type TextSelection } from "../src/components/reading";
import samples from "../../../tests/fixtures/p20/api.json";
import { at, corpus, failed, layer, mockShellApi, renderApp } from "./shellMock";

/* 阅读页与正文组件 (contracts/p20.md §2.1, §2.2, §2.8) */

const SLOW = 20_000;

/** Sentences one after the other, with a space between them. */
function sentences(texts: string[], first = 0): DocSentence[] {
  let cp = 0;
  return texts.map((text, i) => {
    const start_cp = cp;
    const end_cp = cp + [...text].length;
    cp = end_cp + 1;
    return { idx: first + i, start_cp, end_cp, text, paragraph: i === 0, aligned: [] };
  });
}

const SENTENCES = samples.sentences.response.items as unknown as DocSentence[];
const DOC = { ...samples.document.response, id: "d1", corpus_id: "c1" } as unknown as DocumentDetail;

/** A project with one corpus and its document d1; answers by path and query. */
function server({ doc = {}, total, parallel = true, over = {} }: { doc?: Partial<DocumentDetail>; total?: number; parallel?: boolean; over?: Record<string, unknown> } = {}) {
  mockShellApi({ "/corpora/c1": corpus({ parallel }), "/corpora": { items: [corpus({ parallel })], total: 1 }, ...over });
  const shell = vi.mocked(fetch).getMockImplementation()!;
  const asked: URL[] = [];
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    asked.push(url);
    const path = url.pathname.replace("/api", "");
    if (!(path in over)) {
      if (/^\/corpora\/c1\/documents\/[\w-]+$/.test(path)) return json({ ...DOC, ...doc, id: path.split("/").pop() });
      if (path.endsWith("/sentences")) {
        if (total === undefined) return json({ items: SENTENCES, total: SENTENCES.length });
        const from = Number(url.searchParams.get("from"));
        // a few of each segment will do
        return json({ items: from < total ? sentences(["One.", "Two.", "Three."], from) : [], total });
      }
    }
    return shell(input, init);
  });
  return { asked: (end: string) => asked.filter((u) => u.pathname.endsWith(end)).map((u) => u.search) };
}

const PAGE = at("corpora/c1/documents/d1");
const line = (idx: number) => document.querySelector<HTMLElement>(`[data-line="${idx}"]`)!;
const loaded = (idx = 0) => waitFor(() => expect(line(idx)).toBeTruthy(), { timeout: 8000 });
const where = () => screen.getByTestId("where").textContent;
const link = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

afterEach(() => vi.restoreAllMocks());

describe("阅读页", () => {
  it("地址里的句定位并标出，点别的句时移过去；译文几句共用时只写一次，没有对齐时留空", async () => {
    server();
    renderApp(`${PAGE}?s=1&e=2`);
    await loaded();
    const marked = () => [...document.querySelectorAll(".rd-line.cur")].map((l) => l.getAttribute("data-line"));
    expect(marked()).toEqual(["1", "2"]);
    expect([0, 1, 2, 3].map((i) => line(i).querySelector(".rd-tgt")!.textContent)).toEqual(["接着读。", "我收到了很多信息，很喜欢。", "", ""]);
    expect(document.querySelector(".rd-head")!.textContent).toBe("英语中文");
    // paragraphs begin where the document has them; the number is no text of the page
    expect([0, 1, 2, 3].map((i) => line(i).classList.contains("p"))).toEqual([true, true, false, true]);
    expect(line(2).textContent).toBe("I like it.");
    fireEvent.click(line(3).querySelector("[data-text]")!);
    expect(marked()).toEqual(["3"]);
  }, SLOW);

  it("上一篇、下一篇和语料名带着文档表的筛选与排序；首篇的上一篇置灰", async () => {
    const s = server();
    const table = new URLSearchParams({ q: "essay", filter: JSON.stringify({ year: { gte: 1990 } }), sort: "-meta:year", page: "2" });
    renderApp(`${PAGE}?s=1&${table}`);
    await loaded();
    expect(link("下一篇：essay-03")).toBe(`${at("corpora/c1/documents/")}${DOC.next!.id}?${table}`);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "上一篇" }).disabled).toBe(true);
    expect(link("新闻英文")).toBe(`${at("corpora/c1")}?${table}`);
    const [asked] = s.asked("/corpora/c1/documents/d1");
    expect(Object.fromEntries(new URLSearchParams(asked))).toEqual({ q: "essay", filter: '{"year":{"gte":1990}}', sort: "-meta:year" });
    expect(s.asked("/sentences")).toEqual(["?from=0&limit=5000"]);
  }, SLOW);

  it("下一篇从头读起；后退回到刚才读到的地方", async () => {
    server({ total: 3 });
    renderApp(PAGE);
    await loaded();
    const scroller = () => document.querySelector<HTMLElement>(".rd")!;
    scroller().scrollTop = 700;
    fireEvent.scroll(scroller());
    const title = DOC.next!;
    fireEvent.click(screen.getByRole("link", { name: `下一篇：${title.title}` }));
    await waitFor(() => expect(where()).toBe(at(`corpora/c1/documents/${title.id}`)));
    await loaded();
    expect(scroller().scrollTop).toBe(0);
    fireEvent.click(screen.getByTestId("back"));
    await waitFor(() => expect(where()).toBe(PAGE));
    await loaded();
    expect(scroller().scrollTop).toBe(700);
  }, SLOW);

  it("“下一段”从那一段的第一句读起，地址里原来定位的句只标出；字段按文档表的次序", async () => {
    server({ total: 12_000, doc: { metadata: { genre: "新闻", memo: "初稿", year: 1994 } }, over: { "/corpora/c1/metadata-fields": ["year", "genre"].map((field) => ({ field, type: "string" })) } });
    renderApp(`${PAGE}?s=5001&from=0`);
    await loaded();
    await waitFor(() => expect(document.querySelector(".rp-meta")!.textContent).toMatch(/年份 1994 · 体裁 新闻 · memo 初稿$/));
    // nothing has a size here: going to a sentence leaves a trace in scrollTop, staying at the beginning none
    fireEvent.click(screen.getByRole("button", { name: "下一段" }));
    await loaded(5000);
    expect([where(), document.querySelector(".rd")!.scrollTop, line(5001).classList.contains("cur")]).toEqual([`${PAGE}?s=5001&from=5000`, 0, true]);
  }, SLOW);

  it("元数据一行：没计词不写词数，行号字段不写，网址可点", async () => {
    server({ doc: { tokens: null as never, metadata: { idx: 3, year: 1994, genre: "新闻", url: "https://example.org/a", empty: null } } });
    renderApp(PAGE);
    await loaded();
    const meta = document.querySelector(".rp-meta")!;
    expect(meta.textContent).toBe("4 句 · 英语 · 年份 1994 · 体裁 新闻 · 链接 https://example.org/a");
    expect(within(meta as HTMLElement).getByRole("link").getAttribute("href")).toBe("https://example.org/a");
  }, SLOW);

  it("超过 5,000 句分段：定位的句在哪一段就开哪一段，下一段和下拉换段；超出末句的地址回到最后一段", async () => {
    const s = server({ total: 12_000 });
    renderApp(`${PAGE}?s=5001`);
    await loaded(5001);
    expect(screen.getByText("第 5,001–10,000 句")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一段" }));
    await loaded(10_000);
    expect(screen.getByText("第 10,001–12,000 句")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "下一段" })).toBeNull();
    expect(s.asked("/sentences")).toEqual(["?from=5000&limit=5000", "?from=10000&limit=5000"]);
    expect(where()).toBe(`${PAGE}?s=5001&from=10000`);
  }, SLOW);

  it("文档重新导入后变短：旧地址开在最后一段", async () => {
    server({ total: 6000 });
    renderApp(`${PAGE}?s=9000000`);
    await loaded(5000);
    expect(where()).toBe(`${PAGE}?s=9000000&from=5000`);
  }, SLOW);

  it("标注菜单只列含这篇的片段层和关系层，停在正读的那一句；没有时不显示", async () => {
    const s = server({
      over: {
        "/projects/p1/layers": { items: [layer({ id: "l1", name: "词性校对" }), layer({ id: "l2", name: "偏误", kind: "span" }), layer({ id: "l3", name: "偏误关系", kind: "relation" }), layer({ id: "l4", name: "water 抽样", kind: "span", meta: { sample: { n: 100 } } })], total: 4 },
      },
    });
    // lines of 100 px in a view of 150 px, scrolled to the third
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const idx = this.getAttribute("data-line");
      return idx ? new DOMRect(0, Number(idx) * 100 - 200, 700, 100) : new DOMRect(0, 0, 700, 150);
    });
    renderApp(PAGE);
    await loaded();
    const button = await waitFor(() => document.querySelector<HTMLElement>(".btn.s[aria-haspopup=menu]")!);
    fireEvent.click(button);
    const menu = await screen.findByRole("menu", { name: "标注" });
    expect([...menu.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["偏误", at("annotate?layer=l2&doc=d1&s=2")],
      ["偏误关系", at("annotate?layer=l3&doc=d1&s=2")],
    ]);
    expect(s.asked("/projects/p1/layers")).toContain("?document_id=d1");
    // the sentence clicked last comes first while it is in view
    fireEvent.keyDown(menu, { key: "Escape" });
    fireEvent.click(line(3).querySelector("[data-text]")!);
    fireEvent.click(button);
    expect((await screen.findByRole("menu", { name: "标注" })).querySelector("a")!.getAttribute("href")).toBe(at("annotate?layer=l2&doc=d1&s=3"));
  }, SLOW);

  it("文档不存在、没有句子、读取失败", async () => {
    const missing = () => new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "文档不存在" } }), { status: 404, headers: { "Content-Type": "application/json" } });
    server({ over: { "/corpora/c1/documents/d1": missing, "/corpora/c1/documents/d1/sentences": missing } });
    const gone = renderApp(PAGE);
    expect(await screen.findByText("文档不存在或已删除")).toBeTruthy();
    expect(link("回到新闻英文")).toBe(at("corpora/c1"));
    gone.unmount();

    server({ total: 0 });
    const empty = renderApp(PAGE);
    expect(await screen.findByText("没有句子")).toBeTruthy();
    empty.unmount();

    let broken = true;
    server({ over: { "/corpora/c1/documents/d1/sentences": () => (broken ? failed("数据库连接中断")() : { items: SENTENCES, total: 4 }) } });
    renderApp(PAGE);
    expect(await screen.findByText(/数据库连接中断/)).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await loaded();
  }, SLOW);

  it("管理后台读内置语料：上下篇和语料名留在后台，没有标注菜单", async () => {
    server();
    mockAdmin();
    renderApp("/admin/corpora/c1/documents/d1");
    await loaded();
    expect(link("下一篇：essay-03")).toBe(`/admin/corpora/c1/documents/${DOC.next!.id}`);
    expect(link("新闻英文")).toBe("/admin/corpora/c1");
    expect(document.querySelector(".rp")).toBeTruthy();
    expect(screen.queryByText("标注")).toBeNull();
  }, SLOW);
});

function mockAdmin() {
  const was = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).endsWith("/auth/me") ? new Response(JSON.stringify({ id: "u1", email: "a@example.edu", display_name: "管理员", is_admin: true }), { status: 200, headers: { "Content-Type": "application/json" } }) : was(input, init),
  );
}

describe("正文组件", () => {
  const TEXTS = ["A 😀 smile.", "Café au lait.", "我收到了很多信息。"];
  const lines = sentences(TEXTS);

  /** Selects from a text position to another, as a drag does, and lets go of the pointer. */
  async function select(from: [Node, number], to: [Node, number]) {
    // jsdom has no PointerEvent
    fireEvent(from[0].parentElement!, new MouseEvent("pointerdown", { button: 0, bubbles: true }));
    const s = document.getSelection()!;
    s.setBaseAndExtent(...from, ...to);
    await act(async () => {
      fireEvent(document.body, new MouseEvent("pointerup", { button: 0, bubbles: true }));
      await new Promise((r) => setTimeout(r));
    });
  }
  const textIn = (idx: number, n = 0) => line(idx).querySelectorAll("[data-cp]")[n].firstChild!;

  // jsdom lays nothing out
  const noRects = () => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  };

  it("划选给出文档码点：表情算一个字，组合字符不拆开，跨句，两端的空格不算", async () => {
    noRects();
    const got: TextSelection[] = [];
    render(<ReadingText sentences={lines} onSelectText={(s) => got.push(s)} />);
    const whole = [...TEXTS.join("\n")];
    const last = () => whole.slice(got.at(-1)!.start, got.at(-1)!.end).join("");
    // "😀 " from its UTF-16 position 2 to 5
    await select([textIn(0), 2], [textIn(0), 5]);
    expect(last()).toBe("😀");
    // the end falls between e and its accent
    await select([textIn(1), 0], [textIn(1), 4]);
    expect(last()).toBe("Café");
    await select([textIn(0), 5], [textIn(2), 3]);
    expect(last()).toBe("smile.\nCafé au lait.\n我收到");
    // dragged upwards
    await select([textIn(2), 3], [textIn(1), 6]);
    expect(last()).toBe("au lait.\n我收到");
    const n = got.length;
    await select([textIn(0), 4], [textIn(0), 5]);
    expect(got).toHaveLength(n);
  });

  it("标记跨句、嵌套、重叠都按各自的句切开；点里层的标记给里层的编号", () => {
    const row = (...marks: NonNullable<ReadingRow["marks"]>) => ({ marks });
    const outer = { id: "a", start: 4, end: 17, color: 1 };
    const inner = { id: "b", start: 4, end: 9, color: 2, suggested: true };
    const onMark = vi.fn();
    const onCurrent = vi.fn();
    render(<ReadingText sentences={lines} rows={new Map([[0, row(outer, inner)], [1, row(outer)]])} onMark={onMark} onCurrent={onCurrent} />);
    // the text stays whole, and every piece knows its place in the document
    expect(line(0).textContent).toBe(TEXTS[0]);
    expect([...line(0).querySelectorAll("[data-cp]")].map((e) => [Number(e.getAttribute("data-cp")), e.textContent])).toEqual([[0, "A 😀 "], [4, "smile"], [9, "."]]);
    expect([...line(0).querySelectorAll('[data-mark="a"]')].map((e) => e.textContent).join("")).toBe("smile.");
    expect(line(1).querySelector('[data-mark="a"]')!.textContent).toBe("Café ");
    expect(line(0).querySelector('[data-mark="b"]')!.className).toContain("sg");
    document.getSelection()!.removeAllRanges();
    fireEvent.click([...line(0).querySelectorAll("[data-cp]")][1]);
    expect(onMark.mock.calls[0][0]).toBe("b");
    expect(onCurrent).not.toHaveBeenCalled();
    fireEvent.click([...line(0).querySelectorAll("[data-cp]")][0]);
    expect(onCurrent).toHaveBeenCalledWith(0);
  });

  it("只重画换了内容的那一句", () => {
    const drawn: number[] = [];
    const Side = ({ sentence }: { sentence: DocSentence }) => {
      drawn.push(sentence.idx);
      return null;
    };
    const rows = new Map<number, ReadingRow>(lines.map((s) => [s.idx, {}]));
    const { rerender } = render(<ReadingText sentences={lines} rows={rows} Side={Side} />);
    drawn.length = 0;
    rerender(<ReadingText sentences={lines} rows={new Map(rows).set(1, { marks: [{ id: "a", start: 12, end: 14, color: 1 }] })} Side={Side} />);
    expect(drawn).toEqual([1]);
  });

  it("译文：只省去上一句也对齐到的", () => {
    const to = (...n: number[]) => n.map((i) => ({ document_id: "t", sentence_index: i, language: "zh", text: String(i) }));
    const aligned = [to(0), to(0, 1), to(), to(1), to(2, 3)];
    expect(translationsOf(aligned.map((a, i) => ({ ...lines[0], idx: i, aligned: a }))).map((t) => t.map((a) => a.text).join())).toEqual(["0", "1", "", "1", "2,3"]);
  });
});
