import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Alignment, SentenceSpans, Span } from "../src/api";
import { ResultContext } from "../src/components/results/cards";
import { alignmentGraphHref } from "../src/components/results/annot2Cards";
import { canWriteLayer } from "../src/features/annotate/data";
import { failedRetryBody } from "../src/features/annotate/model";
import { effectiveAlignPatch, effectiveSpanPatch, spanDiffBlocks } from "../src/features/annotate/spanModel";
import { labelSearchHref } from "../src/features/annotate/Tabs";
import { readSearch } from "../src/features/search/links";
import { fmtVersion } from "../src/lib/format";
import UiBlock from "../src/openui/UiBlock";

function wrap(node: React.ReactNode, entry = "/p/p1/assistant") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[entry]}>
          <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>{node}</ResultContext.Provider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const span = (o: Partial<Span>): Span => ({
  id: "s1",
  start_cp: 0,
  end_cp: 2,
  text: "go",
  label: "时态",
  attrs: {},
  source: "model:m",
  status: "suggested",
  model_label: "时态",
  revision: 0,
  annotator_id: null,
  updated_at: "",
  ...o,
});

describe("index version", () => {
  it("keeps numeric versions and shortens hashes", () => {
    expect(fmtVersion(14)).toBe("v14");
    expect(fmtVersion("7")).toBe("v7");
    expect(fmtVersion("b1a59108360923ce")).toBe("b1a59108");
    expect(fmtVersion(null)).toBe("—");
  });
});

describe("unchanged modify", () => {
  it("confirms a suggested span whose label, bounds and attributes do not change; skips a reviewed one", () => {
    const s = span({ attrs: { k: "v" } });
    expect(effectiveSpanPatch(s, { action: "modify", label: "时态", start_cp: 0, end_cp: 2, attrs: { k: "v" } })).toEqual({ action: "confirm" });
    expect(effectiveSpanPatch({ ...s, status: "confirmed" }, { action: "modify", label: "时态" })).toBeNull();
    expect(effectiveSpanPatch(s, { action: "modify", end_cp: 3 })).toEqual({ action: "modify", end_cp: 3 });
    expect(effectiveSpanPatch(s, { action: "modify", attrs: { k: "w" } })).toEqual({ action: "modify", attrs: { k: "w" } });
    // modifying a rejected span restores it
    expect(effectiveSpanPatch({ ...s, status: "rejected" }, { action: "modify", label: "时态" })).toEqual({ action: "modify", label: "时态" });
  });

  it("does the same for alignments (token order does not matter)", () => {
    const a: Alignment = { id: "a1", level: "word", src_tokens: [2, 1], tgt_tokens: [3], score: null, source: "model:m", status: "suggested", revision: 0, annotator_id: null };
    expect(effectiveAlignPatch(a, { action: "modify", src_tokens: [1, 2], tgt_tokens: [3] }, 0)).toEqual({ action: "confirm" });
    expect(effectiveAlignPatch(a, { action: "modify", tgt_sentence_index: 0 }, 0)).toEqual({ action: "confirm" });
    expect(effectiveAlignPatch(a, { action: "modify", tgt_sentence_index: 1 }, 0)).toEqual({ action: "modify", tgt_sentence_index: 1 });
    expect(effectiveAlignPatch({ ...a, status: "modified" }, { action: "modify", tgt_tokens: [3] }, 0)).toBeNull();
  });
});

describe("span diff", () => {
  it("lists a span that crosses sentences once, in its first sentence", () => {
    const cross = span({ id: "x", start_cp: 8, end_cp: 14, text: "ab. cd" });
    const s1: SentenceSpans = { document_id: "d", sentence_index: 0, text: "", start_cp: 0, end_cp: 10, spans: [span({ id: "a" }), cross], relations: [] };
    const s2: SentenceSpans = { document_id: "d", sentence_index: 1, text: "", start_cp: 10, end_cp: 20, spans: [cross], relations: [] };
    const blocks = spanDiffBlocks([s1, s2]);
    expect(blocks.map((b) => [b.s.sentence_index, b.toks.map((t) => t.form)])).toEqual([[0, ["go", "ab. cd"]]]);
  });
});

describe("layer write access", () => {
  const base = { mode: "single" as const, annotators: ["u1"], created_by: "u1" };
  it("lets only the creator or listed annotators write a single-mode layer", () => {
    expect(canWriteLayer(base, "u1", "editor")).toBe(true);
    expect(canWriteLayer(base, "u2", "owner")).toBe(false);
    expect(canWriteLayer({ ...base, annotators: ["u1", "u2"] }, "u2", "annotator")).toBe(true);
    expect(canWriteLayer(base, "u1", "viewer")).toBe(false);
  });
  it("lets only listed annotators write a multi-mode layer", () => {
    const multi = { mode: "multi" as const, annotators: ["u2", "u3"], created_by: "u1" };
    expect(canWriteLayer(multi, "u1", "owner")).toBe(false);
    expect(canWriteLayer(multi, "u3", "annotator")).toBe(true);
  });
});

describe("failed pre-annotation retry", () => {
  it("redoes the failed sentences' documents over one range", () => {
    expect(
      failedRetryBody([
        { document_id: "d1", sentence_index: 4 },
        { document_id: "d2", sentence_index: 1 },
        { document_id: "d1", sentence_index: 7 },
      ]),
    ).toEqual({ document_ids: ["d1", "d2"], sentence_range: { start: 1, end: 8 } });
    expect(failedRetryBody([])).toBeNull();
    expect(failedRetryBody(["bad"])).toBeNull();
  });
});

describe("links that carry the layer", () => {
  it("label stats rows search the same layer", () => {
    const href = labelSearchHref("p1", { id: "L5", kind: "span", corpus_id: "c1" }, "时态")!;
    const q = new URLSearchParams(href.split("?")[1]);
    // each layer has its own name in the address (contracts/p15-b.md 第七节)
    expect(readSearch(q).definition).toMatchObject({ query: "[时态]", scope: { corpus_id: "c1" }, layers: { span: "L5" } });
    expect(labelSearchHref("p1", { id: "R", kind: "relation", corpus_id: "c1" }, "cause")).toBeNull();
    expect(labelSearchHref("p1", { id: "P", kind: "pos", corpus_id: "c1" }, "NOUN")).toContain(encodeURIComponent("{pos=NOUN}"));
  });

  it("AlignmentGraph opens the exact layer and source sentence when the ids are given", async () => {
    expect(alignmentGraphHref("p1", {})).toBe("/p/p1/annotate?kind=alignment");
    const lang = [
      'root = AlignmentGraph(src, tgt, links, "LA", "doc9", 12)',
      'src = ["她", "翻译"]',
      'tgt = ["She", "translated"]',
      'links = [{src: [1], tgt: [1], status: "confirmed"}]',
    ].join("\n");
    wrap(<UiBlock lang={lang} />);
    expect(await screen.findByText("词对齐")).toBeTruthy();
    expect(screen.getByRole("link", { name: /在标注中打开/ }).getAttribute("href")).toBe("/p/p1/annotate?layer=LA&doc=doc9&s=12");
  });
});
