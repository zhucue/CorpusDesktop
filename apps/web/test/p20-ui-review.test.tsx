import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentSpan, DocumentSpans, Layer, LayerKind } from "../src/api";
import { arcRoom, buildRows } from "../src/features/annotate/coding/model";
import { layerDone } from "../src/features/annotate/model";
import samples from "../../../tests/fixtures/p20/api.json";
import { at, corpus, job, layer, mockShellApi, P, renderApp } from "./shellMock";

/* 界面审查后的修复: 预标注、层的进度、编码页 (doc/reviews/2026-12-14-p20-ui-review.md B212–B214) */

const SLOW = 30_000;
const WAIT = { timeout: 10_000 };
const READ = samples.documentSpans.response as unknown as DocumentSpans;
const [SPAN, RELATION] = samples.layers.response.items.map((l) => ({ ...l, project_id: P }) as unknown as Layer);
const DOC = READ.spans[0].document_id;

beforeEach(() => void vi.stubGlobal("CSS", { escape: (s: string) => s }));
afterEach(() => void vi.restoreAllMocks());

/** The coding page of one document, with a span layer and the relation layer on it. */
function coding(over: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    "/auth/me": { id: SPAN.created_by, email: "reader0@example.org", display_name: "甲", is_admin: false, is_demo: false },
    [`/projects/${P}/layers`]: { items: [SPAN, RELATION], total: 2 },
    "/corpora": { items: [corpus({ id: SPAN.corpus_id, name: "学习者作文" })], total: 1 },
    [`/corpora/${SPAN.corpus_id}`]: corpus({ id: SPAN.corpus_id, name: "学习者作文" }),
    "/label-sets": { items: [{ id: SPAN.label_set_id, project_id: null, name: "learner-errors", kind: "span", language: null, created_at: "", labels: ["时态", "用词", "搭配"].map((id) => ({ id, name: id })) }], total: 1 },
    [`/corpora/${SPAN.corpus_id}/documents/${DOC}/sentences`]: samples.sentences.response,
  };
  for (const { id } of [SPAN, RELATION]) {
    base[`/layers/${id}/documents`] = { items: [{ document_id: DOC, title: "essay-02", sentences: 4, done: 2, pending: 2 }], total: 1 };
    base[`/layers/${id}/stats`] = samples.stats.response;
    base[`/layers/${id}/documents/${DOC}/spans`] = READ;
  }
  const calls = mockShellApi({ ...base, ...over }, { role: "owner" });
  renderApp(at(`annotate?layer=${SPAN.id}&doc=${DOC}`));
  return { sent: () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/layers/")), ready: () => waitFor(() => expect(document.querySelector(".rd-line")).toBeTruthy(), WAIT) };
}
const card = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;

describe("在已有的层上预标注", () => {
  const token = { index: 1, form: "Rivers", system: { pos: "NOUN", deprel: "root", head: 0 } };
  const sentence = { document_id: "d1", sentence_index: 0, text: "Rivers rise.", status: "pending", tokens: [token], annotations: [] };
  const side = { document_id: "d1", sentence_index: 0, text: "Rivers rise.", tokens: [] };
  const found: Record<string, unknown> = {
    sentences: { items: [sentence], next_cursor: null },
    pairs: { items: [{ src: side, tgt: { ...side, document_id: "d2" }, alignments: [] }], next_cursor: null },
  };
  it.each<[string, LayerKind]>([["词性", "pos"], ["依存", "dep"], ["对齐", "alignment"], ["片段", "span"]])("%s层：显示排队和进度，完成后自己列出结果，服务器一直说“就绪”也一样", async (_, kind) => {
    let state = "queued";
    const over = kind === "span";
    const empty = () => state !== "succeeded";
    const l = { ...SPAN, ...layer({ id: "l9", name: "新的层", kind, level: kind === "alignment" ? "sentence" : null, job_id: null, created_by: SPAN.created_by, annotators: [SPAN.created_by], meta: {}, source_model: "m" }), corpus_id: SPAN.corpus_id } as unknown as Layer;
    const pages = (what: string) => () => (empty() ? { items: [], next_cursor: null } : found[what]);
    mockShellApi({
      "/auth/me": { id: SPAN.created_by, email: "a@example.org", display_name: "甲", is_admin: false, is_demo: false },
      [`/projects/${P}/layers`]: { items: [l], total: 1 },
      "/corpora": { items: [corpus({ id: SPAN.corpus_id })], total: 1 },
      [`/corpora/${SPAN.corpus_id}`]: corpus({ id: SPAN.corpus_id }),
      [`/corpora/${SPAN.corpus_id}/documents/${DOC}/sentences`]: samples.sentences.response,
      "/layers/l9/documents": () => ({ items: empty() && !over ? [] : [{ document_id: over ? DOC : "d1", title: "essay-02", sentences: 1, done: 0, pending: 1 }], total: 1 }),
      [`/layers/l9/documents/${DOC}/spans`]: () => (empty() ? { spans: [], relations: [], done: [] } : { ...READ, relations: [] }),
      "/layers/l9/sentences": pages("sentences"),
      "/layers/l9/sentences/d1/0": sentence,
      "/layers/l9/alignments": pages("pairs"),
      "/layers/l9/stats": samples.stats.response,
      "POST /layers/l9/preannotate": job({ id: "j9", kind: "preannotate", state: "queued", progress: null }),
      "/jobs/j9": () => job({ id: "j9", kind: "preannotate", state, queue_ahead: 0, progress: { done: 3, total: 10, unit: "句" } }),
    });
    renderApp(at("annotate?layer=l9"));
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "预标注" }, WAIT);
    const results = () => document.querySelectorAll(over ? ".cd-card" : ".stream .sent").length;
    const progress = () => document.querySelector(over ? ".cd-strip" : ".layer-item.on")?.textContent ?? "";
    await waitFor(() => expect(document.querySelector(over ? ".rd-line" : ".empty")).toBeTruthy(), WAIT);
    expect(results()).toBe(0);
    fireEvent.click(button);
    await waitFor(() => expect(progress()).toContain("排队中"), WAIT);
    expect(button.disabled).toBe(true);
    state = "running";
    await waitFor(() => expect(progress()).toContain("预标中 3 / 10 句"), WAIT);
    state = "succeeded";
    await waitFor(() => expect(results()).toBeGreaterThan(0), WAIT);
    expect([progress().includes("预标中"), button.disabled]).toEqual([false, false]);
  }, SLOW);
});

describe("层的进度", () => {
  const progress = { total: 3, suggested: 0, confirmed: 2, modified: 1, rejected: 0 };
  it("片段层和关系层按完成的句数，抽样、词性按校对的条数；没做完不写 100%", () => {
    const sentences = { done: 1, total: 5600 };
    for (const kind of ["span", "relation"] as const) expect(layerDone({ kind, progress, sentences })).toEqual({ done: 1, total: 5600, pct: 0 });
    expect(layerDone({ kind: "span", progress, meta: { sample: {} } })).toEqual({ done: 3, total: 3, pct: 100 });
    expect(layerDone({ kind: "pos", progress })).toEqual({ done: 3, total: 3, pct: 100 });
    expect(layerDone({ kind: "span", progress, sentences: { done: 5599, total: 5600 } }).pct).toBe(99);
  });

  it("层列表与概览写同一个数", async () => {
    const own = layer({ id: "l2", name: "作文偏误", kind: "span", progress, sentences: { done: 18, total: 93 } });
    mockShellApi({ [`/projects/${P}/layers`]: { items: [own], total: 1 } });
    renderApp(at("annotate"));
    await waitFor(() => expect(document.querySelector(".layer-item")?.textContent).toContain("18 / 93"), WAIT);
    expect(screen.getByRole("img", { name: "完成 19%" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await waitFor(() => expect(document.querySelector(".ov-layers .pc")?.textContent).toBe("18 / 93"), WAIT);
  }, SLOW);

  it("取消的预标写“预标已取消”，不写失败；真的失败照写", async () => {
    const over = { kind: "span", status: "failed", progress } as const;
    mockShellApi({ [`/projects/${P}/layers`]: { items: [layer({ ...over, id: "l2", name: "取消的", error: "预标已取消" }), layer({ ...over, id: "l3", name: "失败的", error: "模型没有返回" })], total: 2 } });
    renderApp(at("annotate"));
    await waitFor(() => expect(document.querySelectorAll(".layer-item").length).toBe(2), WAIT);
    const [cancelled, failed] = [...document.querySelectorAll(".layer-item")].map((x) => x.textContent!);
    expect([cancelled.includes("预标已取消"), cancelled.includes("失败的") || cancelled.includes("预标失败")]).toEqual([true, false]);
    expect([failed.includes("预标失败"), failed.includes("模型没有返回")]).toEqual([true, true]);
    fireEvent.click(screen.getByRole("link", { name: "概览" }));
    await waitFor(() => expect([...document.querySelectorAll(".ov-layers .pc")].map((x) => x.textContent)).toEqual(["预标已取消", "预标失败"]), WAIT);
  }, SLOW);
});

describe("编码页", () => {
  it("采纳过的模型片段在卡片上可以拒绝；拒绝后仍选中时正文还标着，条带里没有它的竖条，列头的位置还在", async () => {
    const x = { ...READ.spans[0], label: "搭配", status: "confirmed", model_label: "搭配", source: "model:m" } as DocumentSpan;
    const { sent, ready } = coding({
      [`/layers/${SPAN.id}/documents/${DOC}/spans`]: { spans: [x], relations: [], done: [] },
      [`PATCH /layers/${SPAN.id}/spans/${x.id}`]: { ...x, status: "rejected" },
    });
    await ready();
    await waitFor(() => expect(card(x.id)).toBeTruthy(), WAIT);
    expect(document.querySelectorAll(`[data-bar="${x.id}"]`).length).toBeGreaterThan(0);
    fireEvent.click(card(x.id));
    fireEvent.click(within(card(x.id)).getByRole("button", { name: "拒绝" }));
    await waitFor(() => expect(card(x.id).textContent).toContain("已拒绝"), WAIT);
    expect(sent().map((c) => [c.method, c.body])).toEqual([["PATCH", { action: "reject" }]]);
    expect(document.querySelector(`.rd [data-mark="${x.id}"]`)).toBeTruthy();
    expect(document.querySelectorAll("[data-bar], .cd-strips-head span").length).toBe(0);
    expect(document.querySelector(".cd-strips-head")).toBeTruthy();
  }, SLOW);

  it("弧线的空只留在靠前一端所在的那一行", async () => {
    const [first, second] = READ.spans;
    const text = samples.sentences.response.items as never;
    const spans = new Map([first, second].map((x) => [x.id, { ...x, sentence_index: first.sentence_index }]));
    const { space } = arcRoom([{ id: "r", from: second.id, to: first.id, label: "更正" }], spans);
    expect([...space.keys()]).toEqual([first.start_cp < second.start_cp ? first.id : second.id]);
    const rows = buildRows({ sentences: text, spans: READ.spans, color: () => 1, selected: null, draft: null, done: new Set(), pending: new Map(), failed: new Set(), space }, new Map());
    expect([...rows.values()].flatMap((r) => r.marks!.filter((m) => m.space).map((m) => m.id))).toEqual([...space.keys()]);

    const { ready } = coding();
    await ready();
    await waitFor(() => expect(document.querySelector(".rd-up")).toBeTruthy(), WAIT);
    const up = document.querySelector<HTMLElement>(".rd-up")!;
    // its first character alone, and the positions go on after it
    expect([...up.textContent!].length).toBe(1);
    expect(Number(up.nextElementSibling!.getAttribute("data-cp"))).toBe(Number(up.dataset.cp) + 1);
  }, SLOW);
});
