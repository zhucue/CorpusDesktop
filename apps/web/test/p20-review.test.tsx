import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocSentence, DocumentSpan, DocumentSpans, Layer } from "../src/api";
import { TOOL_INVALIDATES } from "../src/components/global/tools";
import samples from "../../../tests/fixtures/p20/api.json";
import { at, corpus, failed, mockShellApi, P, renderApp } from "./shellMock";

/* 阅读编码页: going back, what changes outside the page, and what is not saved when it is left (contracts/p20.md §2.4–2.8) */

const SLOW = 30_000;
const WAIT = { timeout: 8000 };

const SENTENCES = samples.sentences.response.items as unknown as DocSentence[];
const READ = samples.documentSpans.response as unknown as DocumentSpans;
const [SPAN, RELATION, MULTI] = samples.layers.response.items.map((l) => ({ ...l, project_id: P }) as unknown as Layer);
const OTHER = { ...RELATION, id: "00000000-0000-4000-8000-0000000000c2", name: "第二关系层" };
/** Two documents of four sentences: essay-02 with annotations, essay-03 without. */
const A = READ.spans[0].document_id;
const B = "00000000-0000-4000-8000-0000000000bb";
const MANAGER = "00000000-0000-4000-8000-0000000000ff";
/** A suggestion in the first sentence. */
const NEW = { ...READ.spans[0], id: 7001, sentence_index: 0, start_cp: 0, end_cp: 4, text: "Read", label: "时态", attrs: {}, note: null, source: "model:m", status: "suggested", model_label: "时态" } as unknown as DocumentSpan;

const clients = new Set<QueryClient>();
beforeEach(() => {
  // jsdom has no CSS.escape; the ids here need none
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  clients.clear();
  const mount = QueryClient.prototype.mount;
  vi.spyOn(QueryClient.prototype, "mount").mockImplementation(function (this: QueryClient) {
    clients.add(this);
    mount.call(this);
  });
});
afterEach(() => void vi.restoreAllMocks());

function open(path: string, { over = {}, user = SPAN.created_by, layers = [SPAN, RELATION, OTHER, MULTI], names = [] }: { over?: Record<string, unknown>; user?: string; layers?: Layer[]; names?: string[] } = {}) {
  const base: Record<string, unknown> = {
    "/auth/me": { id: user, email: "reader0@example.org", display_name: "甲", is_admin: false, is_demo: false },
    [`/projects/${P}/layers`]: { items: layers, total: layers.length },
    [`/projects/${P}/members`]: { items: MULTI.annotators!.map((user_id, i) => ({ user_id, email: `reader${i}@example.org`, display_name: names[i] ?? null, role: "annotator" })), total: 2 },
    "/corpora": { items: [corpus({ id: SPAN.corpus_id, name: "学习者作文" })], total: 1 },
    [`/corpora/${SPAN.corpus_id}`]: corpus({ id: SPAN.corpus_id, name: "学习者作文" }),
    "/label-sets": { items: [{ id: SPAN.label_set_id, project_id: null, name: "learner-errors", kind: "span", language: null, created_at: "", labels: ["时态", "用词", "搭配"].map((id) => ({ id, name: id })) }], total: 1 },
    [`/layers/${MULTI.id}/agreement`]: samples.agreement.response,
  };
  for (const d of [A, B]) base[`/corpora/${SPAN.corpus_id}/documents/${d}/sentences`] = samples.sentences.response;
  for (const l of layers) {
    base[`/layers/${l.id}/documents`] = { items: [A, B].map((document_id, i) => ({ document_id, title: `essay-0${i + 2}`, sentences: 4, done: 2, pending: 2 })), total: 2 };
    base[`/layers/${l.id}/stats`] = samples.stats.response;
    base[`/layers/${l.id}/documents/${A}/spans`] = { ...READ, done: [] };
    base[`/layers/${l.id}/documents/${B}/spans`] = { spans: [], relations: [], done: [] };
    for (const d of [A, B]) for (const s of SENTENCES) base[`POST /layers/${l.id}/sentences/${d}/${s.idx}/confirm`] = { ...samples.confirm.response, document_id: d, sentence_index: s.idx, spans: [], relations: [] };
  }
  const calls = mockShellApi({ ...base, ...over }, { role: "owner" });
  renderApp(at(path));
  return {
    sent: () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/layers/")).map(({ method, path, body }) => [method, path.replace(/^\/layers\//, "").replace(A, "A").replace(B, "B").replace(SPAN.id, "S"), body]),
    reads: (path: string) => calls.filter((c) => c.method === "GET" && c.path === path).length,
  };
}

const line = (idx: number) => document.querySelector<HTMLElement>(`.rd [data-line="${idx}"]`)!;
const ready = () => waitFor(() => expect(line(0)).toBeTruthy(), WAIT);
const mark = (id: number | string) => document.querySelector(`.rd [data-mark="${id}"]`);
const read = (idx: number) => fireEvent.click(line(idx).querySelector("[data-cp]")!);
const current = () => [...document.querySelectorAll(".rd-line.cur")].map((l) => Number(l.getAttribute("data-line")));
const address = () => screen.getByTestId("where").textContent!.replace(A, "A").replace(B, "B");
const addressHas = (part: string) => waitFor(() => expect(address()).toContain(part), WAIT);
const toDocument = (title: string) => fireEvent.click([...document.querySelectorAll<HTMLElement>(".cd-tr")].find((x) => x.title === title)!);
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key: k, ...init });
const pointer = (type: string, el: Element) => fireEvent(el, new MouseEvent(type, { button: 0, bubbles: true, cancelable: true }));
/** Whether closing the tab asks first. */
const asksToStay = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const strip = () => document.querySelector(".cd-strip")?.textContent ?? "";
async function choose(menu: string, item: string) {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }, WAIT));
}
/** Labels the first word, "Read", as 时态. */
async function label() {
  const text = line(0).querySelector("[data-text]")!;
  pointer("pointerdown", text);
  const node = text.querySelector("[data-cp]")!.firstChild!;
  const r = document.createRange();
  r.setStart(node, 0);
  r.setEnd(node, 4);
  r.getBoundingClientRect = () => new DOMRect(100, 100, 80, 20);
  r.getClientRects = () => [new DOMRect(100, 100, 80, 20)] as unknown as DOMRectList;
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(r);
  pointer("pointerup", text);
  await waitFor(() => expect(document.querySelector("[role=toolbar][aria-label=标签]")).toBeTruthy(), WAIT);
  key("1");
}

describe("阅读编码页：来去、别处的改动与没保存的", () => {
  it(
    "后退到上一篇时回到那一篇刚才的句，完成勾的是它",
    async () => {
      const { sent } = open(`annotate?layer=${SPAN.id}&doc=${A}`);
      await ready();
      read(0);
      await addressHas("doc=A&s=0");
      toDocument("essay-03");
      await addressHas("doc=B");
      await ready();
      // nothing of the other document was read: the place is still that of the address
      fireEvent.click(screen.getByTestId("back"));
      await waitFor(() => expect(mark(5121)).toBeTruthy(), WAIT);
      expect([address().includes("doc=A&s=0"), current()]).toEqual([true, [0]]);

      toDocument("essay-03");
      await addressHas("doc=B");
      await ready();
      read(3);
      await addressHas("doc=B&s=3");
      fireEvent.click(screen.getByTestId("back"));
      await waitFor(() => expect(mark(5121)).toBeTruthy(), WAIT);
      expect(current()).toEqual([0]);
      key("Enter", { shiftKey: true });
      await waitFor(() => expect(sent().map(([, path]) => path)).toEqual(["S/sentences/A/0/confirm"]), WAIT);
    },
    SLOW,
  );

  it(
    "助手写入片段建议后马上出现在正文和卡片里，完成时采纳的是看到的这些",
    async () => {
      let suggested = false;
      const { sent } = open(`annotate?layer=${SPAN.id}&doc=${A}`, {
        over: { [`/layers/${SPAN.id}/documents/${A}/spans`]: () => ({ ...READ, spans: suggested ? [...READ.spans, NEW] : READ.spans, done: [] }) },
      });
      await ready();
      suggested = true;
      act(() => void clients.forEach((qc) => TOOL_INVALIDATES["annot.suggest_spans"].forEach((queryKey) => void qc.invalidateQueries({ queryKey }))));
      await waitFor(() => expect(mark(7001)).toBeTruthy(), WAIT);
      expect(document.querySelector('[data-card="7001"]')).toBeTruthy();
      read(0);
      key("Enter", { shiftKey: true });
      await waitFor(() => expect(sent()).toEqual([["POST", "S/sentences/A/0/confirm", { suggestions: [7001] }]]), WAIT);
    },
    SLOW,
  );

  it(
    "页面没有显示过的建议不会被采纳：标注没读到时不能完成；这一句另有新建议时不完成，读出来再看",
    async () => {
      let suggested = false;
      let answer = () => {};
      const there = new Promise<void>((done) => (answer = done));
      const { sent, reads } = open(`annotate?layer=${SPAN.id}&doc=${A}&s=0`, {
        over: {
          [`/layers/${SPAN.id}/documents/${A}/spans`]: async () => {
            await there;
            return { ...READ, spans: suggested ? [...READ.spans, NEW] : READ.spans, done: [] };
          },
          [`POST /layers/${SPAN.id}/sentences/${A}/0/confirm`]: () =>
            new Response(JSON.stringify({ error: { code: "SUGGESTIONS_CHANGED", message: "这一句有新的建议，看过再完成" } }), { status: 409, headers: { "Content-Type": "application/json" } }),
        },
      });
      await waitFor(() => expect(reads(`/corpora/${SPAN.corpus_id}/documents/${A}/sentences`)).toBe(1), WAIT);
      await act(() => new Promise((r) => setTimeout(r, 100)));
      key("Enter", { shiftKey: true });
      answer();
      await ready();
      expect(sent()).toEqual([]);

      suggested = true;
      key("Enter", { shiftKey: true });
      expect(await screen.findByText("这一句有新的建议，看过再完成", undefined, WAIT)).toBeTruthy();
      expect(sent()).toEqual([["POST", "S/sentences/A/0/confirm", { suggestions: [] }]]);
      await waitFor(() => expect(mark(7001)).toBeTruthy(), WAIT);
      expect(line(0).querySelector("[data-tick]")!.getAttribute("aria-pressed")).toBe("false");
      expect(strip()).toBe("");
    },
    SLOW,
  );

  it(
    "换关系层、不显示关系，正文留在原处，片段一直在",
    async () => {
      const span = open(`annotate?layer=${SPAN.id}&doc=${A}&s=0`);
      await ready();
      const text = document.querySelector<HTMLElement>(".rd")!;
      text.scrollTop = 500;
      read(3);
      await choose("关系层：偏误关系", "第二关系层");
      // the spans are not gone while its relations are read
      expect(mark(5121)).toBeTruthy();
      await waitFor(() => expect(span.reads(`/layers/${SPAN.id}/documents/${A}/spans`)).toBe(2), WAIT);
      await choose("关系层：第二关系层", "不显示");
      await waitFor(() => expect(span.reads(`/layers/${SPAN.id}/documents/${A}/spans`)).toBe(3), WAIT);
      expect([document.querySelector(".rd") === text, text.scrollTop, current()]).toEqual([true, 500, [3]]);
    },
    SLOW,
  );

  it(
    "多人层按姓名写标注者，重名时写邮箱；换标注者时正文留在原处",
    async () => {
      const multi = open(`annotate?layer=${MULTI.id}&doc=${A}`, { user: MANAGER, names: ["周敏", "林夏"], over: { [`/layers/${MULTI.id}/documents/${A}/spans`]: samples.multiAllSpans.response } });
      await ready();
      const text = document.querySelector<HTMLElement>(".rd")!;
      const named = () => [...document.querySelectorAll("[data-card]")].map((c) => ["周敏", "林夏", "@"].filter((n) => c.textContent!.includes(n)).join());
      await waitFor(() => expect(new Set(named())).toEqual(new Set(["周敏", "林夏"])), WAIT);
      fireEvent.mouseDown(document.querySelector(".cd-who-row .ant-select-selector")!);
      const choice = (name: string) => [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((x) => x.textContent === name);
      await waitFor(() => expect(choice("林夏")).toBeTruthy(), WAIT);
      fireEvent.click(choice("林夏")!);
      await waitFor(() => expect(multi.reads(`/layers/${MULTI.id}/documents/${A}/spans`)).toBe(2), WAIT);
      expect(document.querySelector(".rd")).toBe(text);
    },
    SLOW,
  );

  it(
    "两位标注者重名时写邮箱",
    async () => {
      open(`annotate?layer=${MULTI.id}&doc=${A}`, { user: MANAGER, names: ["周敏", "周敏"], over: { [`/layers/${MULTI.id}/documents/${A}/spans`]: samples.multiAllSpans.response } });
      await ready();
      await waitFor(() => expect(document.querySelector(".cd-cards")!.textContent).toContain("reader1@example.org"), WAIT);
    },
    SLOW,
  );

  it(
    "停在预标差异时预标完成，差异随之读出来",
    async () => {
      let status = "preannotating";
      const made = { ...READ.spans[0], status: "suggested", model_label: "用词", model_attrs: {}, source: "model:m" };
      open(`annotate?layer=${SPAN.id}&doc=${A}&tab=diff`, {
        over: {
          [`/projects/${P}/layers`]: () => ({ items: [{ ...SPAN, source_model: "m", status }, RELATION, MULTI], total: 3 }),
          [`/layers/${SPAN.id}/spans`]: () => ({ items: [{ document_id: A, sentence_index: 1, text: SENTENCES[1].text, start_cp: 9, end_cp: 33, spans: status === "ready" ? [made] : [], relations: [], done: false }], next_cursor: null }),
        },
      });
      await screen.findByText("本文档没有片段", undefined, WAIT);
      status = "ready";
      await waitFor(() => expect(document.querySelectorAll(".diff-blk")).toHaveLength(1), WAIT);
    },
    SLOW,
  );

  it(
    "有改动没保存时，到哪一页关标签页都先问；离开后才失败的写出是哪一层，点开回到那里",
    async () => {
      let refuse = () => {};
      const late = new Promise<void>((done) => (refuse = done));
      open(`annotate?layer=${SPAN.id}&doc=${A}`, { over: { [`POST /layers/${SPAN.id}/spans`]: () => late.then(failed("断网")) } });
      await ready();
      expect(asksToStay()).toBe(false);
      await label();
      await waitFor(() => expect(asksToStay()).toBe(true), WAIT);
      await choose("编码层：偏误", "偏误关系");
      await addressHas(RELATION.id);
      await ready();
      expect([asksToStay(), strip()]).toEqual([true, ""]);
      refuse();
      const note = (await screen.findByText(/「偏误」有 1 处没有保存/, undefined, WAIT)).closest<HTMLElement>(".ant-message-notice")!;
      fireEvent.click(screen.getByRole("link", { name: "概览" }));
      await waitFor(() => expect(line(0)).toBeFalsy(), WAIT);
      act(() => void expect(asksToStay()).toBe(true));
      fireEvent.click(within(note).getByRole("link", { name: "去处理" }));
      await ready();
      await waitFor(() => expect(strip()).toContain("1 处没有保存"), WAIT);
      fireEvent.click(within(document.querySelector<HTMLElement>(".cd-strip")!).getByRole("button", { name: "放弃" }));
      expect(asksToStay()).toBe(false);
    },
    SLOW,
  );

  it(
    "标注层列表里，预标失败的层可以重试",
    async () => {
      const { sent } = open("annotate", { layers: [{ ...SPAN, status: "failed", error: "模型没有响应" }], over: { [`POST /layers/${SPAN.id}/preannotate`]: samples.preannotate.response } });
      fireEvent.click(await screen.findByRole("button", { name: "重试" }, WAIT));
      await waitFor(() => expect(sent().map(([method, path]) => [method, path])).toEqual([["POST", "S/preannotate"]]), WAIT);
    },
    SLOW,
  );
});
