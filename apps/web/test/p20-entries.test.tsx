import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocSentence, DocumentDetail } from "../src/api";
import samples from "../../../tests/fixtures/p20/api.json";
import { ran } from "./searchMock";
import { at, corpus, failed, mockShellApi, renderApp } from "./shellMock";

/* 到阅读页那一句的入口 (contracts/p20.md §2.1) */

const SLOW = 30_000;
const WAIT = { timeout: 8000 };
const DOC = { ...samples.document.response, id: "d1", corpus_id: "c1", prev: null, next: null } as unknown as DocumentDetail;

/** Sentence `idx` of a document of sentences of nine characters, ten apart. */
const sentence = (idx: number): DocSentence => ({ idx, start_cp: idx * 10, end_cp: idx * 10 + 9, text: `Line ${String(idx % 1000).padStart(3, "0")}.`, paragraph: false, aligned: [] });

const hit = (n: number, end = n) => ({
  hit_id: `d1:${n * 10}-${n * 10 + 4}`, document_id: "d1", document_title: "essay-02", sentence_index: n, sentence_end_index: end, cross_sentence: end !== n,
  left: "", match: "Line", right: ` ${n}.`, start_cp: n * 10, end_cp: n * 10 + 4, metadata: {}, aligned: [],
});

/** A project with one corpus, its document d1 of `total` sentences, and searches that find `hits`. */
function server({ total = 60, hits = [hit(3), hit(7, 8)], over = {} }: { total?: number; hits?: ReturnType<typeof hit>[]; over?: Record<string, unknown> } = {}) {
  mockShellApi({ "/corpora/c1": corpus(), ...over });
  const shell = vi.mocked(fetch).getMockImplementation()!;
  const asked: string[] = [];
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
  const parse = { ok: true, error: null, anchor: "line", conditions: [], tokens: [] };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    const path = url.pathname.replace("/api", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push(path + url.search);
    if (!(path in over)) {
      if (path === "/search/context")
        return json({ sentences: [{ index: Number(url.searchParams.get("sentence_index")), text: "Line.", highlight: null }], document: { id: "d1", title: "essay-02", corpus_id: "c1", sentences: total, metadata: {} } });
      if (path === "/corpora/c1/documents/d1") return json(DOC);
      if (path.endsWith("/sentences")) {
        const from = Number(url.searchParams.get("from"));
        // of a long document the first sentences of each part will do
        const n = Math.min(Number(url.searchParams.get("limit")), 12, total - from);
        return json({ items: Array.from({ length: n }, (_, i) => sentence(from + i)), total });
      }
      if (path === "/search/parse") return json(parse);
      if (path === "/search")
        return json({ search_id: "s1", ...ran(body), parse, counts: { hits: hits.length, sentences: hits.length, documents: 1, complete: true }, sort_applied: true, items: hits, page: body.page ?? 1, page_size: 50 });
      if (path === "/search/semantic") return json({ items: hits.map((h, i) => ({ ...h, sentence_end_index: undefined, left: "", match: sentence(h.sentence_index).text, right: "", score: 0.9 - i / 10 })), model: "m", indexed: total });
      if (path === "/corpora/c1/semantic-index")
        return json({ corpus_id: "c1", status: "ready", error: null, sentences: total, indexed: total, searchable: true, model: "m", built_at: null, estimate_seconds: 1, max_sentences: 300000, can_build: true, job: null });
      if (path === "/corpora/c1/metadata-fields") return json([]);
    }
    return shell(input, init);
  });
  return { asked: (end: string) => asked.filter((a) => a.split("?")[0].endsWith(end)) };
}

const where = () => screen.getByTestId("where").textContent;
const marked = () => [...document.querySelectorAll(".rd-line.cur")].map((l) => Number(l.getAttribute("data-line")));
const READING = at("corpora/c1/documents/d1");
const FIND = at("corpora/documents/d1");
const there = (address: string) => waitFor(() => expect(where()).toBe(address), WAIT);
const back = () => fireEvent.click(screen.getByTestId("back"));

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("只知道文档时的地址", () => {
  it("找到语料后换成阅读页的地址，后退不再经过它", async () => {
    server();
    renderApp(`${FIND}?s=7&e=8`);
    await there(`${READING}?s=7&e=8`);
    await waitFor(() => expect(marked()).toEqual([7, 8]), WAIT);
    back();
    expect(where()).toBe("/password");
  }, SLOW);

  it("按字符位置定位：命中所在的句，跨句时为起止两句", async () => {
    server();
    renderApp(`${FIND}?at=32-36`);
    await there(`${READING}?s=3`);
  }, SLOW);

  it("按字符位置定位：跨句的命中；长文档先找到所在的那一段", async () => {
    const s = server({ total: 12_000 });
    renderApp(`${FIND}?at=50074-50083`);
    await there(`${READING}?s=5007&e=5008`);
    await waitFor(() => expect(marked()).toEqual([5007, 5008]), WAIT);
    expect(s.asked("/sentences").map((x) => x.split("?")[1])).toEqual(["from=10000&limit=1", "from=5000&limit=1", "from=5000&limit=5000"]);
  }, SLOW);

  it("文档已删除时写明，能回到语料；读取失败时写原因，可以重试", async () => {
    server({ over: { "/search/context": failed("文档不存在", 404) } });
    const { unmount } = renderApp(FIND);
    await screen.findByText("文档不存在或已删除", undefined, WAIT);
    expect(screen.getByRole("link", { name: "回到语料" }).getAttribute("href")).toBe(at("corpora"));
    unmount();
    vi.restoreAllMocks();

    let broken = true;
    const context = { sentences: [], document: { id: "d1", title: "essay-02", corpus_id: "c1", sentences: 60, metadata: {} } };
    server({ over: { "/search/context": () => (broken ? failed("数据库忙")() : context) } });
    renderApp(FIND);
    await screen.findByText("数据库忙", undefined, WAIT);
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await there(READING);
  }, SLOW);
});

describe("检索行的出处", () => {
  it("文档名到命中的句，跨句为起止两句，点它不选中这一行；后退时检索、选中的行都在", async () => {
    const s = server();
    renderApp(at("search?corpus=c1&q=line"));
    const links = await waitFor(() => {
      const found = screen.getAllByRole("link", { name: "essay-02" });
      expect(found).toHaveLength(2);
      return found;
    }, WAIT);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([`${READING}?s=3`, `${READING}?s=7&e=8`]);
    const rows = () => [...document.querySelectorAll<HTMLElement>(".kwic tbody tr")];
    const chosen = () => rows().findIndex((r) => r.classList.contains("sel"));
    fireEvent.click(links[1]);
    await there(`${READING}?s=7&e=8`);
    await waitFor(() => expect(marked()).toEqual([7, 8]), WAIT);
    back();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0), WAIT);
    expect(chosen()).toBe(-1);

    fireEvent.click(rows()[0].querySelector(".kw")!);
    const inspector = await screen.findByRole("complementary", { name: "上下文" }, WAIT);
    const name = await within(inspector).findByRole("link", { name: "essay-02" }, WAIT);
    expect(name.getAttribute("href")).toBe(`${READING}?s=3`);
    const searches = s.asked("/search").length;
    fireEvent.click(name);
    await there(`${READING}?s=3`);
    back();
    await waitFor(() => expect(chosen()).toBe(0), WAIT);
    expect(s.asked("/search")).toHaveLength(searches);
  }, SLOW);

  it("语义检索：文档名到那一句，后退时检索的话和结果都在", async () => {
    const s = server();
    renderApp(at("search?corpus=c1"));
    fireEvent.click(await screen.findByRole("tab", { name: "语义" }, WAIT));
    const box = await waitFor(() => {
      const found = document.querySelector<HTMLTextAreaElement>("#sem-q")!;
      expect(found).toBeTruthy();
      return found;
    }, WAIT);
    fireEvent.change(box, { target: { value: "写在行里的话" } });
    fireEvent.submit(box.closest("form")!);
    const links = await screen.findAllByRole("link", { name: "essay-02" }, WAIT);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([`${READING}?s=3`, `${READING}?s=7`]);
    fireEvent.click(links[1]);
    await there(`${READING}?s=7`);
    back();
    await screen.findAllByRole("link", { name: "essay-02" }, WAIT);
    expect(document.querySelector<HTMLTextAreaElement>("#sem-q")!.value).toBe("写在行里的话");
    expect(s.asked("/search/semantic")).toHaveLength(1);
  }, SLOW);
});
