import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Layer } from "../src/api";
import type { SampleSummary } from "../src/features/annotate/spanData";
import SampleTable from "../src/features/annotate/SampleTable";
import { sampleKeyCommand, sampleState } from "../src/features/annotate/spanModel";
import { labelsFromText } from "../src/features/search/SearchTools";

vi.mock("../src/components/global/MethodAppendix", () => ({
  MethodAppendix: (p: { layerIds?: string[] }) => <div data-testid="appendix">{p.layerIds?.join(",")}</div>,
}));

afterEach(() => vi.restoreAllMocks());

describe("labels of a sample", () => {
  it("makes label ids from names", () => {
    expect(labelsFromText("字面\n比 喻, 字面")).toEqual([
      { id: "字面", name: "字面" },
      { id: "比_喻", name: "比 喻" },
      { id: "字面_2", name: "字面" },
    ]);
  });
});

describe("sample coding keys", () => {
  const labels = [
    { id: "lit", name: "字面" },
    { id: "fig", name: "比喻" },
  ];
  it("digits pick labels, Enter and J / K move, X rejects, Tab opens the note", () => {
    expect(sampleKeyCommand({ key: "2" }, labels)).toEqual({ type: "label", label: "fig" });
    expect(sampleKeyCommand({ key: "Enter" }, labels)).toEqual({ type: "move", delta: 1 });
    expect(sampleKeyCommand({ key: "Tab" }, labels)).toEqual({ type: "note" });
    expect(sampleKeyCommand({ key: "Delete" }, labels)).toEqual({ type: "reject" });
    expect(sampleKeyCommand({ key: "ArrowUp" }, labels)).toEqual({ type: "move", delta: -1 });
    expect(sampleKeyCommand({ key: "x" }, labels)).toEqual({ type: "reject" });
    expect(sampleKeyCommand({ key: "j" }, labels)).toEqual({ type: "move", delta: 1 });
    expect(sampleKeyCommand({ key: "Enter", shiftKey: true }, labels)).toBeNull();
    expect(sampleState({ label: "", status: "suggested" })).toBe("todo");
    expect(sampleState({ label: "lit", status: "modified" })).toBe("coded");
    expect(sampleState({ label: "", status: "rejected" })).toBe("rejected");
  });
});

const LAYER = {
  id: "S1",
  project_id: "p1",
  corpus_id: "c1",
  corpus_name: "c",
  kind: "span",
  name: "抽样",
  label_set_id: "ls1",
  source_model: "human",
  status: "ready",
  job_id: null,
  progress: { total: 2, suggested: 2, confirmed: 0, modified: 0, rejected: 0 },
  documents: { total: 1, done: 0 },
  error: null,
  created_by: "u1",
  created_at: "",
  updated_at: "",
  mode: "single",
  meta: { sample: { query: "language", scope: { corpus_id: "c1" }, n: 2, seed: 7, total_hits: 30, created_at: "" } },
} as unknown as Layer;

const span = (id: number, start: number, code?: string) => ({
  id,
  document_id: "d1",
  sentence_index: 0,
  start_cp: start,
  end_cp: start + 8,
  text: "language",
  label: code && code !== "x" ? code : "",
  attrs: {},
  source: "sample:7",
  status: !code ? "suggested" : code === "x" ? "rejected" : "modified",
  model_label: "",
  revision: 1,
  annotator_id: "u1",
  updated_at: "",
});

/** One of the two hits drawn is coded; the other one waits. */
const HALF: SampleSummary = {
  total_hits: 30,
  sampled: 2,
  reviewed: 1,
  valid: 1,
  rejected: 0,
  seed: 7,
  exhaustive: false,
  estimate_valid: null,
  labels: [
    { label: "lit", name: "字面", count: 1, pct: 1, ci_low: null, ci_high: null, estimate: null, estimate_low: null, estimate_high: null },
    { label: "fig", name: "比喻", count: 0, pct: 0, ci_low: null, ci_high: null, estimate: null, estimate_low: null, estimate_high: null },
  ],
};

const hit = (n: number, code?: string) =>
  n % 2
    ? { n, span: span(10 + n, 8, code), document_title: "a", sentence: { start_cp: 0, end_cp: 21, text: "Line on language now." } }
    : { n, span: span(10 + n, 30, code), document_title: "a", sentence: { start_cp: 22, end_cp: 45, text: "Another language line." } };
/** The hits the summary counts: those with a label first, then the excluded and the ones not reviewed. */
const hitsOf = (s: SampleSummary) => [...s.labels.flatMap((l) => Array<string>(l.count).fill(l.label)), ...Array<string>(s.rejected).fill("x"), ...Array<undefined>(s.sampled - s.reviewed)].map((code, i) => hit(i + 1, code));

/** The coding page of a sample layer with this summary; returns the requests it makes. */
function renderSample(summary: SampleSummary, definition: object | null = { query: "language", scope: { corpus_id: "c1" }, case_sensitive: true, aligned: { op: "+", query: "语言" } }, items: object[] = [hit(1), hit(2)]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, body });
    const p = url.pathname;
    if (p === "/api/label-sets")
      return json({ items: [{ id: "ls1", project_id: "p1", name: "用法", kind: "span", language: null, labels: [{ id: "lit", name: "字面" }, { id: "fig", name: "比喻" }], created_at: "" }] });
    if (p === "/api/layers/S1/sample-items")
      return json({ items, search: definition });
    if (p === "/api/layers/S1/sample-summary") return json(summary);
    if (p === "/api/layers/S1/spans/11" && method === "PATCH") return json({ ...span(11, 8), label: "fig", status: "modified" });
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: `unexpected ${method} ${p}` } }), { status: 404 });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={["/p/p1/annotate?layer=S1"]}>
          <SampleTable layer={LAYER} projectId="p1" canAnnotate />
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
  return calls;
}
const marked = () => waitFor(() => expect(document.querySelector(".smp-text > b")?.textContent).toBe("language"));
const current = () => document.querySelector("tr.et-current")?.getAttribute("data-row-key");

describe("sample mode", () => {
  it("lists hits in sampling order with the search they come from, codes with a digit", async () => {
    const calls = renderSample(HALF);
    await marked();
    await waitFor(() => expect(current()).toBe("1"));
    expect(await screen.findByText("language · 区分大小写 · 译文含 语言")).toBeTruthy();
    // Enter only goes on to the next hit; 2 codes the first as 比喻 and moves to the one not coded yet
    fireEvent.keyDown(document.body, { key: "Enter" });
    await waitFor(() => expect(current()).toBe("2"));
    fireEvent.keyDown(document.body, { key: "k" });
    await waitFor(() => expect(current()).toBe("1"));
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    fireEvent.keyDown(document.body, { key: "2" });
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")).toEqual({ method: "PATCH", path: "/api/layers/S1/spans/11", body: { action: "modify", label: "fig" } });
    await waitFor(() => expect(current()).toBe("2"));

    fireEvent.click(screen.getByRole("button", { name: /方法说明/ }));
    expect(screen.getByTestId("appendix").textContent).toBe("S1");
  });

  it.each([
    [{ year: 2021 }, "language · 年份 = 2021"],
    [{}, "language"],
  ])("the title names the temporary filter %j of the sample (B92)", async (filter, title) => {
    renderSample(HALF, { query: "language", scope: { corpus_id: "c1", filter } });
    await marked();
    await waitFor(() => expect(document.querySelector(".sample-q")?.textContent).toBe(title));
  });

  it("the frame of the hit picked stays inside its row, which the list does not cut off (B94)", async () => {
    const fs = (await import("node:fs" as string)) as { readFileSync: (path: string, encoding: "utf8") => string };
    const css = fs.readFileSync("src/features/annotate/annotate.css", "utf8");
    expect(css.match(/^\.sent:focus-visible \{ outline-offset: (.+?); \}/m)?.[1]).toBe("-2px");
  });
});

/** [summary line, names of the rows, each label with its cells, the column of 排除] of the summary. */
async function summaryOf(summary: SampleSummary) {
  renderSample(summary, undefined, hitsOf(summary));
  await marked();
  const card = document.querySelector(".smp")!;
  await waitFor(() => expect(card.querySelector(".smp-sum")).toBeTruthy());
  const texts = (els: Iterable<Element>) => [...els].map((e) => e.textContent);
  const lines = [...card.querySelectorAll(".smp-sum tbody tr")].map((r) => texts(r.children));
  const columns = texts(card.querySelectorAll(".smp-lab > span")).map((name, i) => [name, ...lines.map((l) => l[i + 1])]);
  return { card, line: card.querySelector(".sample-sum")!.textContent, heads: lines.map((l) => l[0]), rows: columns.slice(0, -1), excluded: columns.at(-1) };
}
const label = (name: string, count: number, o: Partial<SampleSummary["labels"][number]> = {}) => ({
  label: name,
  name,
  count,
  pct: null,
  ci_low: null,
  ci_high: null,
  estimate: null,
  estimate_low: null,
  estimate_high: null,
  ...o,
});

describe("the summary of a sample (doc/frontend-design.md 23.3)", () => {
  const DRAWN = { total_hits: 1000, sampled: 100, seed: 7, exhaustive: false };

  it("all reviewed: shares of the valid hits, and hits of the whole search with their intervals", async () => {
    const s = await summaryOf({
      ...DRAWN,
      reviewed: 100,
      valid: 50,
      rejected: 50,
      estimate_valid: 500,
      labels: ["比喻", "字面"].map((name) => label(name, 25, { pct: 0.5, ci_low: 0.366, ci_high: 0.634, estimate: 250, estimate_low: 175, estimate_high: 344 })),
    });
    expect(s.line).toBe("全部命中 1,000 · 抽样 100 · 已审阅 100（有效 50，排除 50）· 估计有效命中约 500 条");
    expect(s.heads).toEqual(["条数", "占有效例句（共 50 条）95% 区间", "估计全库条数（按已审阅 100 条推算）95% 区间"]);
    expect(s.rows).toEqual([
      ["比喻", "25", "50.0%（36.6%–63.4%）", "约 250（175–344）"],
      ["字面", "25", "50.0%（36.6%–63.4%）", "约 250（175–344）"],
    ]);
    expect(s.excluded).toEqual(["排除", "50", "", ""]);
  });

  it("under way: what the shares rest on, and no number for the whole search", async () => {
    const s = await summaryOf({ ...DRAWN, reviewed: 40, valid: 30, rejected: 10, estimate_valid: null, labels: [label("比喻", 12, { pct: 0.4 }), label("字面", 18, { pct: 0.6 })] });
    expect(s.line).toBe("全部命中 1,000 · 抽样 100 · 已审阅 40 / 100（有效 30，排除 10）");
    expect(s.heads).toEqual(["条数", "占有效例句（共 30 条，基于已审阅 40 / 100 条）"]);
    expect(s.rows[0]).toEqual(["比喻", "12", "40.0%"]);
  });

  it("every hit drawn and reviewed: counts, without intervals or 约", async () => {
    const s = await summaryOf({ total_hits: 80, sampled: 80, reviewed: 80, valid: 66, rejected: 14, seed: 7, exhaustive: true, estimate_valid: 66, labels: [label("比喻", 33, { pct: 0.5, estimate: 33 }), label("字面", 33, { pct: 0.5, estimate: 33 })] });
    expect(s.line).toBe("全部命中 80 · 抽样 80 · 已审阅 80（有效 66，排除 14）· 有效命中 66 条");
    expect(s.heads).toEqual(["条数", "占有效例句（共 66 条）", "全库条数"]);
    expect(s.rows[0]).toEqual(["比喻", "33", "50.0%", "33"]);
  });

  it("nothing reviewed: no share yet", async () => {
    const s = await summaryOf({ ...DRAWN, reviewed: 0, valid: 0, rejected: 0, estimate_valid: null, labels: [label("比喻", 0)] });
    expect(s.line).toBe("全部命中 1,000 · 抽样 100 · 已审阅 0 / 100");
    expect(s.heads).toEqual(["条数", "占有效例句"]);
    expect(s.rows).toEqual([["比喻", "0", "—"]]);
  });

  it("a layer of before: says so, and gives only what was coded", async () => {
    const s = await summaryOf({ ...DRAWN, total_hits: null, reviewed: 100, valid: 50, rejected: 50, estimate_valid: null, outdated: true, notice: "旧版本结果，请重新检索并抽样", labels: [label("比喻", 25, { pct: 0.5 }), label("字面", 25, { pct: 0.5 })] });
    expect(s.card.textContent).toContain("旧版本结果，请重新检索并抽样");
    expect(s.line).toBe("抽样 100 · 已审阅 100（有效 50，排除 50）");
    expect(s.heads).toEqual(["条数", "占有效例句（共 50 条）"]);
    expect(s.rows[0]).toEqual(["比喻", "25", "50.0%"]);
  });
});
