import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DocSentence, DocumentSpan, DocumentSpans, Layer, Relation } from "../src/api";
import { buildRows, cardSpans, countLabels, nextSuggested, pendingOf, textOf, type DocumentState, type RowsInput } from "../src/features/annotate/coding/model";
import samples from "../../../tests/fixtures/p20/api.json";
import { at, corpus, failed, mockShellApi, P, renderApp } from "./shellMock";

/* 阅读编码页 (contracts/p20.md §2.4–2.8) */

const SLOW = 30_000;
const WAIT = { timeout: 8000 };

const SENTENCES = samples.sentences.response.items as unknown as DocSentence[];
const READ = samples.documentSpans.response as unknown as DocumentSpans;
const [SPAN, RELATION, MULTI] = samples.layers.response.items.map((l) => ({ ...l, project_id: P }) as unknown as Layer);
const ME = SPAN.created_by;
const DOC = READ.spans[0].document_id;
const label = (id: string, parent?: string) => ({ id, name: id, ...(parent && { parent }) });
const SETS = [
  { id: SPAN.label_set_id, project_id: null, name: "learner-errors", kind: "span", language: null, created_at: "", labels: [label("偏误"), label("时态", "偏误"), label("用词", "偏误"), label("搭配", "偏误")] },
  { id: RELATION.label_set_id, project_id: null, name: "error-correction", kind: "relation", language: null, created_at: "", labels: [{ id: "cause", name: "成因" }, { id: "correction", name: "更正" }] },
];
/** A suggestion of the model in sentence 3: "like". */
const LIKE = { ...READ.spans[0], id: 5130, sentence_index: 2, start_cp: 36, end_cp: 40, text: "like", label: "时态", attrs: {}, note: null, source: "model:qwen", status: "suggested", model_label: "时态", revision: 0 } as unknown as DocumentSpan;

/** The API of a layer with one document. It keeps what is sent to it, as the server does. */
function open({ layer = SPAN, spans = [...READ.spans, LIKE], role = "owner", user = ME, demo = false, over = {}, path: address }: { layer?: Layer; spans?: DocumentSpan[]; role?: string; user?: string; demo?: boolean; over?: Record<string, unknown>; path?: string } = {}) {
  const db = { spans, relations: READ.relations, done: [1, 3] };
  let next = 6000;
  const body = () => calls[calls.length - 1].body as Record<string, never>;
  const path = () => calls[calls.length - 1].path;
  const patched = <T extends { id: string }>(list: T[], change: (x: T) => Partial<T>) => {
    const id = path().split("/").pop();
    const found = { ...list.find((x) => String(x.id) === id)! };
    Object.assign(found, change(found));
    return [list.map((x) => (String(x.id) === id ? found : x)), found] as const;
  };
  const status = { confirm: "confirmed", modify: "modified", reject: "rejected" } as const;
  const base: Record<string, unknown> = {
    "/auth/me": { id: user, email: "reader0@example.org", display_name: "甲", is_admin: false, is_demo: demo },
    [`/projects/${P}/layers`]: { items: [SPAN, RELATION, MULTI], total: 3 },
    [`/projects/${P}/members`]: { items: MULTI.annotators!.map((user_id, i) => ({ user_id, email: `reader${i}@example.org`, role: "annotator" })), total: 2 },
    "/corpora": { items: [corpus({ id: SPAN.corpus_id, name: "学习者作文", parallel: true })], total: 1 },
    [`/corpora/${SPAN.corpus_id}`]: corpus({ id: SPAN.corpus_id, name: "学习者作文", parallel: true }),
    [`/corpora/${SPAN.corpus_id}/documents/${DOC}/sentences`]: samples.sentences.response,
    "/label-sets": { items: SETS, total: 2 },
    [`/layers/${MULTI.id}/agreement`]: samples.agreement.response,
    [`POST /layers/${SPAN.id}/spans`]: () => {
      const made = { ...LIKE, attrs: {}, ...body(), id: ++next, text: "", source: `human:${user}`, status: "confirmed", model_label: null, revision: 1, annotator_id: user } as unknown as DocumentSpan;
      db.spans = [...db.spans, made];
      return made;
    },
    [`POST /layers/${RELATION.id}/relations`]: () => {
      const made = { ...READ.relations[0], ...body(), id: ++next } as unknown as Relation;
      db.relations = [...db.relations, made];
      return made;
    },
  };
  for (const l of [SPAN, RELATION, MULTI]) {
    base[`/layers/${l.id}/documents`] = samples.documents.response;
    base[`/layers/${l.id}/documents/${DOC}/spans`] = () => ({ spans: db.spans, relations: db.relations, done: db.done });
    base[`/layers/${l.id}/stats`] = samples.stats.response;
    for (const s of SENTENCES)
      base[`POST /layers/${l.id}/sentences/${DOC}/${s.idx}/confirm`] = () => {
        db.done = [...db.done, s.idx];
        db.spans = db.spans.map((x) => (x.sentence_index === s.idx && x.status === "suggested" ? { ...x, status: "confirmed" } : x));
        return { ...samples.confirm.response, sentence_index: s.idx, spans: db.spans.filter((x) => x.sentence_index === s.idx), relations: [] };
      };
  }
  for (const x of spans) {
    base[`PATCH /layers/${SPAN.id}/spans/${x.id}`] = () => {
      const { action, ...rest } = body() as unknown as { action: "confirm" | "modify" | "reject" | "note" };
      const [list, found] = patched(db.spans, (s) => ({ ...rest, status: action === "note" ? s.status : status[action] }));
      db.spans = list;
      return found;
    };
    base[`DELETE /layers/${SPAN.id}/spans/${x.id}`] = () => {
      db.spans = db.spans.filter((s) => s.id !== x.id);
      return new Response(null, { status: 204 });
    };
  }
  const calls = mockShellApi({ ...base, ...over }, { role });
  renderApp(address ?? at(`annotate?layer=${layer.id}&doc=${DOC}`));
  const sent = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/layers/")).map(({ method, path, body }) => [method, path.replace(/^\/layers\//, "").replace(SPAN.id, "S").replace(RELATION.id, "R").replace(DOC, "D"), body]);
  return { sent };
}

// jsdom has no CSS.escape; the ids here need none
vi.stubGlobal("CSS", { escape: (s: string) => s });

const line = (idx: number) => document.querySelector<HTMLElement>(`.rd [data-line="${idx}"]`)!;
const ready = () => waitFor(() => expect(line(0) && document.querySelector(".cd-card")).toBeTruthy(), WAIT);
const marks = (id: number | string) => [...document.querySelectorAll(`.rd [data-mark="${id}"]`)];
const card = (id: number | string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`);
const cardIds = () => [...document.querySelectorAll("[data-card]")].map((c) => c.getAttribute("data-card"));
const chosen = () => document.querySelector(".cd-card.on")?.getAttribute("data-card") ?? null;
/** The question that waits for an answer. */
const asked = () => waitFor(() => (expect(document.querySelector(".ant-modal-confirm")).toBeTruthy(), document.querySelector<HTMLElement>(".ant-modal-confirm")!), WAIT);
const ticked = (idx: number) => line(idx).querySelector("[data-tick]")!.getAttribute("aria-pressed") === "true";
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key: k, ...init });
const click = (id: number | string, init: MouseEventInit = {}) => fireEvent.click(marks(id)[0], init);
/** jsdom has no PointerEvent. */
const pointer = (type: string, el: Element | Document, at: MouseEventInit = {}) => fireEvent(el, new MouseEvent(type, { button: 0, bubbles: true, cancelable: true, ...at }));
/** 标签条. Nothing is measured in jsdom, so that it keeps out of sight. */
const barNow = (name: string) => document.querySelector<HTMLElement>(`[role=toolbar][aria-label=${name}]`);
const bar = (name: string) => waitFor(() => (expect(barNow(name)).toBeTruthy(), barNow(name)!), WAIT);
/** Text nodes of a line, whatever it is cut into, and the place of a UTF-16 offset in them. */
function place(idx: number, offset: number): [Node, number] {
  const walk = document.createTreeWalker(line(idx).querySelector("[data-text]")!, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const { length } = n as Text;
    if (left <= length) return [n, left];
    left -= length;
  }
  throw new Error(`no offset ${offset} in line ${idx}`);
}
/** Selects text from one line to another, as a drag does. */
async function select(from: [line: number, offset: number], to: [line: number, offset: number]) {
  pointer("pointerdown", line(from[0]).querySelector("[data-text]")!);
  const r = document.createRange();
  r.setStart(...place(...from));
  r.setEnd(...place(...to));
  r.getBoundingClientRect = () => new DOMRect(100, 100, 80, 20);
  r.getClientRects = () => [new DOMRect(100, 100, 80, 20)] as unknown as DOMRectList;
  const s = document.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
  pointer("pointerup", line(to[0]));
  return bar("标签");
}

describe("阅读编码页的规则", () => {
  const sentence = (idx: number, start_cp: number, text: string): DocSentence => ({ ...SENTENCES[0], idx, start_cp, end_cp: start_cp + [...text].length, text });
  const span = (id: string, sentence_index: number, start_cp: number, end_cp: number, over: Partial<DocumentSpan> = {}) => ({ ...READ.spans[0], id, sentence_index, start_cp, end_cp, label: "用词", ...over }) as DocumentSpan;
  const text = [sentence(0, 0, "我😀很好。"), sentence(1, 5, "他也好。"), sentence(2, 10, "走吧。")];

  it("跨句的文字按码点取，原文里隔开的两句之间隔一个空格", () => {
    expect(textOf(text, 1, 7)).toBe("😀很好。他也");
    expect(textOf(text, 7, 12)).toBe("好。 走吧");
  });

  it("跨句的片段画在它经过的每一句；没有变的句子留用原来的行", () => {
    const base: RowsInput = { sentences: text, spans: [span("a", 0, 2, 7), span("b", 2, 10, 12)], color: () => 1, selected: null, draft: null, done: new Set([2]), pending: new Map(), failed: new Set(), space: new Map() };
    const rows = buildRows(base, new Map());
    expect([...rows.keys()]).toEqual([0, 1, 2]);
    expect([rows.get(0)!.bars[0], rows.get(1)!.bars[0]].map((b) => [b.before, b.after])).toEqual([[false, true], [true, false]]);
    const again = buildRows({ ...base, selected: "b", spans: [...base.spans] }, rows);
    expect(again.get(0)).toBe(rows.get(0));
    expect(again.get(1)).toBe(rows.get(1));
    expect(again.get(2)!.marks![0].selected).toBe(true);
  });

  it("计数与卡片是同一批：已拒绝的不算，关掉模型建议后建议也不算", () => {
    const state: DocumentState = { spans: [span("a", 0, 0, 2), span("b", 0, 1, 2, { status: "suggested" }), span("c", 1, 5, 6, { status: "rejected" }), span("d", 1, 5, 7, { label: "时态", status: "modified" })], relations: [], done: [] };
    for (const suggestions of [true, false]) {
      const cards = cardSpans(state, "span", { label: null, status: "all", suggestions, selected: null });
      expect(cards.map((x) => x.id)).toEqual(suggestions ? ["a", "b", "d"] : ["a", "d"]);
      const counts = countLabels(state.spans, suggestions);
      for (const name of ["用词", "时态"]) expect(counts.get(name) ?? 0).toBe(cards.filter((x) => x.label === name).length);
    }
    expect(cardSpans(state, "span", { label: null, status: "rejected", suggestions: true, selected: null }).map((x) => x.id)).toEqual(["c"]);
    expect(nextSuggested(state.spans, "d")?.id).toBe("b"); // goes round
    expect(nextSuggested(state.spans, "b")).toBeNull();
  });

  it("关系的待校对算在起点所在的句", () => {
    const relation = { ...READ.relations[0], id: "r", from_span_id: "b", to_span_id: "a", status: "suggested" } as Relation;
    const state: DocumentState = { spans: [span("a", 0, 0, 2, { status: "suggested" }), span("b", 1, 5, 6)], relations: [relation], done: [] };
    expect([...pendingOf(state, "relation")]).toEqual([[1, 1]]);
    expect([...pendingOf(state, "span")]).toEqual([[0, 1]]);
  });
});

describe("阅读编码页", () => {
  it("拖选后按键标注：位置按码点发出，跨句也可以；标好就显示，不等服务器", async () => {
    let answer = () => {};
    const { sent } = open({
      over: {
        [`POST /layers/${SPAN.id}/spans`]: () => new Promise((done) => (answer = () => done({}))),
      },
    });
    await ready();
    const labels = await select([0, 5], [1, 5]);
    // the most used first, each with its key
    expect(within(labels).getAllByRole("button", { hidden: true }).slice(0, 4).map((b) => b.textContent)).toEqual(["搭配4", "用词3", "偏误1", "时态2"]);
    key("3");
    expect(barNow("标签")).toBeNull();
    const made = chosen()!;
    expect(marks(made).map((m) => m.textContent)).toEqual(["on.", "I get"]);
    expect(card(made)!.textContent).toContain("on. I get");
    expect(sent()).toEqual([["POST", "S/spans", { document_id: DOC, start_cp: 5, end_cp: 14, label: "用词" }]]);
    act(() => answer());
  }, SLOW);

  it("同一处再选同一标签只定位到已有的片段", async () => {
    const { sent } = open();
    await ready();
    await select([3, 0], [3, 15]);
    key("4");
    expect(await screen.findByText("已有相同范围与标签的片段")).toBeTruthy();
    expect(chosen()).toBe("5124");
    expect(sent()).toEqual([]);
  }, SLOW);

  it("↑↓ 按文中次序走卡片；Enter 采纳建议，再按到下一条；Shift+Enter 完成这一句并到下一个未完成的句", async () => {
    const { sent } = open();
    await ready();
    expect(cardIds()).toEqual(["5121", "5122", "5130", "5124"]);
    key("ArrowDown");
    expect(chosen()).toBe("5121");
    key("ArrowDown");
    key("ArrowDown");
    expect(chosen()).toBe("5130");
    key("ArrowUp");
    expect(chosen()).toBe("5122");
    key("Enter"); // already confirmed: on to the suggestion
    expect(chosen()).toBe("5130");
    key("Enter");
    await waitFor(() => expect(sent()).toEqual([["PATCH", "S/spans/5130", { action: "confirm" }]]));
    expect(within(card(5130)!).getByText("已确认")).toBeTruthy();
    // its only suggestion is settled: the sentence is finished with it
    expect(ticked(2)).toBe(true);
    key("Enter", { shiftKey: true });
    await waitFor(() => expect(line(0).classList.contains("cur")).toBe(true));
    key("Enter", { shiftKey: true });
    await waitFor(() => expect(sent().slice(1)).toEqual([["POST", "S/sentences/D/0/confirm", { suggestions: [] }]]));
  }, SLOW);

  it("在改正和备注里打字不触发快捷键；改正按 Tab 保存后到备注", async () => {
    const { sent } = open();
    await ready();
    click(5124);
    key("Tab");
    const fix = await screen.findByRole("textbox", { name: "改正" });
    for (const k of ["2", "Delete", "j", "ArrowDown"]) fireEvent.keyDown(fix, { key: k });
    fireEvent.change(fix, { target: { value: " yesterday " } });
    expect(sent()).toEqual([]);
    fireEvent.keyDown(fix, { key: "Tab" });
    const note = await screen.findByRole("textbox", { name: "备注" });
    fireEvent.change(note, { target: { value: "=1+1" } });
    fireEvent.keyDown(note, { key: "Enter" });
    await waitFor(() =>
      expect(sent()).toEqual([
        ["PATCH", "S/spans/5124", { action: "modify", attrs: { 改正: "yesterday" } }],
        ["PATCH", "S/spans/5124", { action: "note", note: "=1+1" }],
      ]),
    );
    expect(chosen()).toBe("5124");
    expect(card(5124)!.textContent).toContain("=1+1");
  }, SLOW);

  it("拖动终点改范围，松开才保存；其后 Enter 不再动边界", async () => {
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [new DOMRect(100, 100, 40, 20)] as unknown as DOMRectList);
    const { sent } = open();
    await ready();
    click(5130);
    const end = await screen.findByRole("separator", { name: "拖动终点" });
    const under = { el: line(2).querySelector("[data-text]")!, at: 10 };
    const doc = document as unknown as Record<string, unknown>;
    doc.elementFromPoint = () => under.el;
    doc.caretPositionFromPoint = () => {
      const [offsetNode, offset] = place(2, under.at);
      return { offsetNode, offset };
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 700));
    try {
      pointer("pointerdown", end);
      pointer("pointermove", document, { clientX: 200, clientY: 100 });
      under.at = 7; // on the space after "like": it is left out
      pointer("pointermove", document, { clientX: 190, clientY: 100 });
      under.at = 9;
      pointer("pointermove", document, { clientX: 195, clientY: 100 });
      expect(marks(5130).map((m) => m.textContent).join("")).toBe("like it");
      expect(sent()).toEqual([]);
      pointer("pointerup", document);
    } finally {
      delete doc.elementFromPoint;
      delete doc.caretPositionFromPoint;
    }
    await waitFor(() => expect(sent()).toEqual([["PATCH", "S/spans/5130", { action: "modify", start_cp: 36, end_cp: 43 }]]));
    key("Enter");
    key("Enter", { shiftKey: true });
    await waitFor(() => expect(sent().at(-1)?.[0]).toBe("PATCH"));
    expect(sent()).toHaveLength(1);
  }, SLOW);

  it("没有保存的留在页面上并写出来，其他的照常保存；重试后保存，放弃则回到原样", async () => {
    let broken = true;
    const { sent } = open({ over: { [`PATCH /layers/${SPAN.id}/spans/5124`]: () => (broken ? failed("服务器没有响应")() : { ...READ.spans[2], label: "用词", status: "modified", revision: 2 }) } });
    await ready();
    click(5124);
    key("3");
    expect(await screen.findByText("1 处没有保存")).toBeTruthy();
    expect(within(card(5124)!).getByText(/服务器没有响应/)).toBeTruthy();
    expect(card(5124)!.getAttribute("aria-label")).toBe("用词 Since yesterday");
    click(5130);
    key("Enter");
    await waitFor(() => expect(sent().map((s) => s[1])).toEqual(["S/spans/5124", "S/spans/5130"]));
    broken = false;
    fireEvent.click(within(document.querySelector<HTMLElement>(".cd-strip")!).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText("1 处没有保存")).toBeNull());
    expect(sent()).toHaveLength(3);
    broken = true;
    click(5124);
    key("2");
    expect(await screen.findByText("1 处没有保存")).toBeTruthy();
    fireEvent.click(within(document.querySelector<HTMLElement>(".cd-strip")!).getByRole("button", { name: "放弃" }));
    expect(screen.queryByText("1 处没有保存")).toBeNull();
    expect(card(5124)!.getAttribute("aria-label")).toBe("用词 Since yesterday");
  }, SLOW);

  it("关掉模型建议后完成含建议的句，先说明会采纳几条", async () => {
    const { sent } = open();
    await ready();
    fireEvent.click(screen.getByRole("switch", { name: /模型建议/ }));
    expect(cardIds()).toEqual(["5121", "5122", "5124"]);
    expect(marks(5130)).toEqual([]);
    fireEvent.click(line(2).querySelector("[data-tick]")!);
    expect((await asked()).textContent).toContain("这一句还有 1 条没有显示的模型建议，完成会全部采纳");
    expect(sent()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "采纳并完成" }));
    await waitFor(() => expect(sent()).toEqual([["POST", "S/sentences/D/2/confirm", { suggestions: [5130] }]]));
    expect(cardIds()).toContain("5130");
  }, SLOW);

  it("R 后点另一个片段连关系，已有同样的不重复连；带关系的片段删除前写明条数", async () => {
    const { sent } = open();
    await ready();
    click(5121);
    key("r");
    click(5124);
    await bar("关系标签");
    key("1");
    expect(await screen.findByText("已有相同的关系")).toBeTruthy();
    expect(sent()).toEqual([]);
    click(5122);
    key("r");
    click(5121);
    await bar("关系标签");
    key("2");
    await waitFor(() => expect(sent()).toEqual([["POST", "R/relations", { from_span_id: 5122, to_span_id: 5121, label: "correction" }]]));
    expect(within(card(5122)!).getByRole("button", { name: /^标签 更正/ })).toBeTruthy();
    click(5121);
    key("Delete");
    expect(await screen.findByText("一并删除 2 条关系。")).toBeTruthy();
    fireEvent.click(within(await asked()).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(sent().at(-1)).toEqual(["DELETE", "S/spans/5121", undefined]));
    await waitFor(() => expect(marks(5121)).toEqual([]));
  }, SLOW);

  it("查看者和看别人的标注时只读：没有完成勾与 ✓ ✗，按键不起作用", async () => {
    const { sent } = open({ role: "viewer", user: "someone" });
    await ready();
    expect(document.querySelector("[data-tick]")).toBeNull();
    click(5130);
    expect(within(card(5130)!).queryByRole("button", { name: /采纳|拒绝/ })).toBeNull();
    for (const k of ["1", "Enter", "Delete", "Tab", "e"]) key(k);
    key("Enter", { shiftKey: true });
    expect(screen.queryByRole("textbox", { name: "改正" })).toBeNull();
    expect(sent()).toEqual([]);
  }, SLOW);

  it("示例访客能看能选，标注时请他登录", async () => {
    const { sent } = open({ role: "viewer", user: "demo", demo: true });
    await ready();
    click(5130);
    expect(chosen()).toBe("5130");
    key("Enter");
    expect(await screen.findByText(/登录后可标注/)).toBeTruthy();
    expect(sent()).toEqual([]);
    expect(within(card(5130)!).getByText("模型建议")).toBeTruthy();
  }, SLOW);

  it("没有选层时是标注层的列表；点一层打开，编码层换到同一语料的层时留在这一篇", async () => {
    open({ path: at("annotate") });
    const list = await waitFor(() => (expect(document.querySelector(".layer-page")).toBeTruthy(), document.querySelector<HTMLElement>(".layer-page")!), WAIT);
    fireEvent.click(await within(list).findByRole("button", { name: /^偏误，/ }, WAIT));
    await ready();
    expect(screen.getByTestId("where").textContent).toBe(at(`annotate?layer=${SPAN.id}`));
    fireEvent.click(screen.getByRole("button", { name: "编码层：偏误" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "偏误关系" }, WAIT));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toMatch(`layer=${RELATION.id}&doc=${DOC}`));
    // relations are coded: the cards are the spans at their ends
    await waitFor(() => expect(cardIds()).toEqual(["5121", "5124"]), WAIT);
  }, SLOW);
});
