import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import type { StatResult } from "../src/api";
import { rowSearchHref, StatTable } from "../src/features/stats/StatTable";

function SearchProbe() {
  const loc = useLocation();
  const p = new URLSearchParams(loc.search);
  return (
    <div>
      <span data-testid="q">{p.get("q")}</span>
      <span data-testid="scope">{p.get("scope")}</span>
      <span data-testid="collocate">{p.get("collocate")}</span>
      <span data-testid="aligned">{p.get("aligned")}</span>
      <span data-testid="layers">{p.get("layers")}</span>
    </div>
  );
}

function renderTable(stat: StatResult) {
  return render(
    <MemoryRouter initialEntries={["/p/p1/stats"]}>
      <Routes>
        <Route path="/p/:projectId/stats" element={<StatTable stat={stat} projectId="p1" />} />
        <Route path="/p/:projectId/search" element={<SearchProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const base = {
  project_id: "p1",
  params: {},
  scope: { corpus_id: "c1", subcorpus_id: null, name: "UD 中文" },
  index_version: 3,
  totals: { tokens: 1000, sentences: 50, documents: 2 },
  created_at: "2026-10-27T00:00:00Z",
};

describe("stats → search", () => {
  it("builds the search URL with query and scope", () => {
    const url = rowSearchHref("p1", '"翻译"', { corpus_id: "c1", filter: { year: [2017] } });
    const p = new URLSearchParams(url.split("?")[1]);
    expect(url.startsWith("/p/p1/search?")).toBe(true);
    expect(p.get("q")).toBe('"翻译"');
    expect(JSON.parse(p.get("scope")!)).toEqual({ corpus_id: "c1", filter: { year: [2017] } });
  });

  it("回到例句 opens the search page with search_query and search_scope", () => {
    const stat: StatResult = {
      ...base,
      id: "s1",
      method: "distribution",
      columns: [
        { key: "bin", label: "区间或字段值", type: "string" },
        { key: "hits", label: "命中数", type: "number" },
        { key: "per_million", label: "每百万", type: "number" },
      ],
      rows: [{ key: "2017", values: { bin: "2017", hits: 12, per_million: 345.678 }, search_query: "翻译/v +文化", search_scope: { corpus_id: "c1", filter: { year: [2017] } } }],
      row_count: 1,
    };
    renderTable(stat);
    expect(screen.getByText("345.68")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /回到例句/ }));
    expect(screen.getByTestId("q").textContent).toBe("翻译/v +文化");
    expect(JSON.parse(screen.getByTestId("scope").textContent!)).toEqual({ corpus_id: "c1", filter: { year: [2017] } });
  });

  it("a collocation row opens the node with its window condition; an item no search finds has no link", () => {
    const stat: StatResult = {
      ...base,
      id: "s2",
      method: "collocations",
      columns: [
        { key: "collocate", label: "搭配词", type: "string" },
        { key: "freq", label: "共现频次", type: "number" },
        { key: "effect", label: "LogDice", type: "number" },
      ],
      rows: [
        { key: "成", values: { collocate: "成", freq: 412, effect: 11.4 }, search_query: "翻译/v", search_scope: { corpus_id: "c1" }, search_collocate: { word: "成", window_left: 4, window_right: 4 } },
        { key: "x", values: { collocate: "x", freq: 3, effect: 1 }, search_query: null, search_scope: { corpus_id: "c1" } },
      ],
      row_count: 2,
    };
    renderTable(stat);
    const links = screen.getAllByRole("button", { name: /回到例句/ });
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]);
    expect(screen.getByTestId("q").textContent).toBe("翻译/v");
    expect(JSON.parse(screen.getByTestId("collocate").textContent!)).toEqual({ word: "成", window_left: 4, window_right: 4 });
  });

  it("rows of a case-sensitive result cannot open their examples and say why", async () => {
    const stat: StatResult = {
      ...base,
      id: "s4",
      method: "frequency",
      params: { case_sensitive: true },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "The", values: { item: "The", freq: 310 }, search_query: null, search_scope: { corpus_id: "c1" } }],
      row_count: 1,
    };
    renderTable(stat);
    expect(screen.getByText("310").closest("button")).toBeNull();
    const link = screen.getByRole("button", { name: /回到例句/ }) as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    fireEvent.mouseEnter(link.closest(".tip-host")!);
    expect((await screen.findByRole("tooltip")).textContent).toBe("检索不分大小写，命中会多于本行，不能回到例句");
  });

  it("a POS that a search finds together with the tags below it says so; a punctuation tag says it is no word", async () => {
    const pos = (tag: string, search_query: string | null) => ({ key: tag, values: { item: tag, freq: 9 }, search_query, search_scope: { corpus_id: "c1" } });
    const stat: StatResult = {
      ...base,
      id: "s5",
      method: "frequency",
      params: { unit: "pos" },
      columns: [
        { key: "item", label: "词性", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [pos("n", null), pos("nr", "/nr"), pos("w", null)],
      row_count: 3,
    };
    renderTable(stat);
    const links = screen.getAllByRole("button", { name: /回到例句/ }) as HTMLButtonElement[];
    expect(links.map((b) => b.disabled)).toEqual([true, false, true]);
    for (const [i, reason] of [
      [0, "检索这个词性会连同下级词性一起查到，命中会多于本行"],
      [2, "标点不算词，不能检索"],
    ] as const) {
      const host = links[i].closest(".tip-host")!;
      fireEvent.mouseEnter(host);
      expect(await screen.findByText(reason)).toBeTruthy();
      fireEvent.mouseLeave(host);
    }
  });

  it("a number of a comparison by field opens its own item's search, on the layers that search was counted on", () => {
    const item = (label: string, search_layers: Record<string, string>) => ({
      label,
      search_query: `[${label}]`,
      search_scope: { corpus_id: "c1", filter: { genre: ["letter"] } },
      search_layers,
    });
    const stat: StatResult = {
      ...base,
      id: "s6",
      method: "compare",
      params: { by: "genre" },
      columns: [
        { key: "value", label: "genre", type: "string" },
        { key: "hits_1", label: "偏误 命中", type: "number" },
        { key: "hits_2", label: "时态 命中", type: "number" },
      ],
      rows: [
        {
          key: "letter",
          values: { value: "letter", hits_1: 2, hits_2: 5 },
          search_query: null,
          search_scope: { corpus_id: "c1" },
          searches: [item("偏误", { span: "errors" }), item("时态", { span: "tense" })],
        },
      ],
      row_count: 1,
    };
    for (const [number, span] of [
      ["2", "errors"],
      ["5", "tense"],
    ]) {
      const { unmount } = renderTable(stat);
      fireEvent.click(screen.getByRole("button", { name: number }));
      expect(JSON.parse(screen.getByTestId("layers").textContent || "{}")).toMatchObject({ span });
      unmount();
    }
  });

  it("a row opens with the translation condition and layers of its result, and says what it read from the index", () => {
    const stat = (params: Record<string, unknown>, search_query: string, row: Partial<StatResult["rows"][number]> = {}): StatResult => ({
      ...base,
      id: "s7",
      method: "distribution",
      params,
      columns: [
        { key: "bin", label: "区间或字段值", type: "string" },
        { key: "hits", label: "命中数", type: "number" },
      ],
      rows: [{ key: "70", values: { bin: "70–80%", hits: 4 }, search_query, search_scope: { corpus_id: "c1" }, ...row }],
      row_count: 1,
    });
    const opened = (s: StatResult) => {
      const { unmount } = renderTable(s);
      fireEvent.click(screen.getByRole("button", { name: "4" }));
      const [aligned, layers] = ["aligned", "layers"].map((k) => JSON.parse(screen.getByTestId(k).textContent || "null"));
      unmount();
      return { aligned, layers };
    };
    const aligned = { op: "+", query: "的" };
    expect(opened(stat({ aligned, layers: { dep: "revised", span: null } }, "{dep=nsubj}"))).toEqual({ aligned, layers: { dep: "revised" } });
    // the row's own come first
    const own = { search_aligned: { op: "-" as const, query: "了" }, search_layers: { pos: "tags" } };
    expect(opened(stat({ aligned, layers: { dep: "revised" } }, "{dep=nsubj,pos=NOUN}", own))).toEqual({
      aligned: { op: "-", query: "了" },
      layers: { dep: null, pos: "tags" },
    });
    expect(opened(stat({}, "{dep=nsubj}"))).toEqual({ aligned: null, layers: { dep: null } });
    expect(opened(stat({}, "waste/NOUN"))).toEqual({ aligned: null, layers: null });
  });

  it("the frequency number links to the examples", () => {
    const stat: StatResult = {
      ...base,
      id: "s3",
      method: "frequency",
      columns: [
        { key: "item", label: "项", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "是", values: { item: "是", freq: 9874 }, search_query: '"是"', search_scope: { subcorpus_id: "sc1" } }],
      row_count: 1,
    };
    renderTable(stat);
    fireEvent.click(screen.getByRole("button", { name: "9,874" }));
    expect(screen.getByTestId("q").textContent).toBe('"是"');
    expect(JSON.parse(screen.getByTestId("scope").textContent!)).toEqual({ subcorpus_id: "sc1" });
  });
});
