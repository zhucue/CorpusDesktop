import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import type { SearchDefinition, StatResult } from "../src/api";
import { readSearch, searchHref } from "../src/features/search/links";
import { StatTable } from "../src/features/stats/StatTable";

function SearchProbe() {
  return <span data-testid="search">{JSON.stringify(readSearch(new URLSearchParams(useLocation().search)).definition)}</span>;
}
/** The search the page was opened with. */
const opened = () => JSON.parse(screen.getByTestId("search").textContent!) as SearchDefinition;
const DEFAULTS = { match: "word", script_variants: false, case_sensitive: false };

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
    const url = searchHref("p1", { query: '"翻译"', scope: { corpus_id: "c1", filter: { year: [2017] } } });
    const p = new URLSearchParams(url.split("?")[1]);
    expect(url.startsWith("/p/p1/search?")).toBe(true);
    expect(p.get("q")).toBe('"翻译"');
    expect([p.get("corpus"), p.get("n.year")]).toEqual(["c1", "2017"]);
  });

  it("回到例句 opens the search of the row", () => {
    const stat: StatResult = {
      ...base,
      id: "s1",
      method: "distribution",
      columns: [
        { key: "bin", label: "区间或字段值", type: "string" },
        { key: "hits", label: "命中数", type: "number" },
        { key: "per_million", label: "每百万", type: "number" },
      ],
      rows: [{ key: "2017", values: { bin: "2017", hits: 12, per_million: 345.678 }, search: { query: "翻译/v +文化", scope: { corpus_id: "c1", filter: { year: 2017 } } } }],
      row_count: 1,
    };
    renderTable(stat);
    expect(screen.getByText("345.68")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /回到例句/ }));
    expect(opened()).toEqual({ ...DEFAULTS, query: "翻译/v +文化", scope: { corpus_id: "c1", filter: { year: 2017 } } });
  });

  it("a collocation row opens the node with its window condition; an item no search finds says so", async () => {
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
        { key: "成", values: { collocate: "成", freq: 412, effect: 11.4 }, search: { query: "翻译/v", scope: { corpus_id: "c1" }, collocate: { word: "成", window_left: 4, window_right: 4, unit: "word" } } },
        { key: "x", values: { collocate: "x", freq: 3, effect: 1 }, search: null },
      ],
      row_count: 2,
    };
    renderTable(stat);
    const links = screen.getAllByRole("button", { name: /回到例句/ }) as HTMLButtonElement[];
    expect(links.map((b) => b.disabled)).toEqual([false, true]);
    fireEvent.mouseEnter(links[1].closest(".tip-host")!);
    expect((await screen.findByRole("tooltip")).textContent).toBe("这一行写不成检索式，不能回到例句");
    fireEvent.click(links[0]);
    expect(opened()).toMatchObject({ query: "翻译/v", collocate: { word: "成", window_left: 4, window_right: 4, unit: "word" } });
  });

  it("rows of a case-sensitive result open a case-sensitive search, with the row's own 不跨句、不跨标点", () => {
    const stat: StatResult = {
      ...base,
      id: "s4",
      method: "frequency",
      params: { case_sensitive: true },
      columns: [
        { key: "item", label: "词", type: "string" },
        { key: "freq", label: "频次", type: "number" },
      ],
      rows: [{ key: "The", values: { item: "The", freq: 310 }, search: { query: "The", scope: { corpus_id: "c1" }, case_sensitive: true, no_cross: false } }],
      row_count: 1,
    };
    for (const name of ["310", /回到例句/]) {
      const { unmount } = renderTable(stat);
      fireEvent.click(screen.getByRole("button", { name }));
      expect(opened()).toMatchObject({ query: "The", case_sensitive: true, no_cross: false });
      unmount();
    }
  });

  it("a POS no search counts alike (one with tags below it, a punctuation tag) says it cannot be written as a search", async () => {
    const pos = (tag: string, query: string | null) => ({ key: tag, values: { item: tag, freq: 9 }, search: query ? { query, scope: { corpus_id: "c1" } } : null });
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
    for (const i of [0, 2]) {
      const { unmount } = renderTable(stat);
      const links = screen.getAllByRole("button", { name: /回到例句/ }) as HTMLButtonElement[];
      expect(links.map((b) => b.disabled)).toEqual([true, false, true]);
      fireEvent.mouseEnter(links[i].closest(".tip-host")!);
      expect((await screen.findByRole("tooltip")).textContent).toBe("这一行写不成检索式，不能回到例句");
      unmount();
    }
  });

  it("a number of a comparison by field opens its own item's search, on the layers that search was counted on", () => {
    const item = (label: string, layers: Record<string, string>) => ({
      label,
      search: { query: `[${label}]`, scope: { corpus_id: "c1", filter: { genre: ["letter"] } }, layers },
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
          search: null,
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
      expect(opened().layers).toEqual({ span });
      unmount();
    }
  });

  it("a row opens with every condition of its search", () => {
    const search: SearchDefinition = {
      ...DEFAULTS,
      match: "word",
      query: "{dep=nsubj,pos=NOUN}",
      scope: { corpus_id: "c1", position: { bin: 7, bins: 10 } },
      no_cross: true,
      aligned: { op: "-", query: "了" },
      layers: { pos: "tags", dep: "revised" },
    };
    renderTable({
      ...base,
      id: "s7",
      method: "distribution",
      columns: [
        { key: "bin", label: "区间或字段值", type: "string" },
        { key: "hits", label: "命中数", type: "number" },
      ],
      rows: [{ key: "7", values: { bin: "70–80%", hits: 4 }, search }],
      row_count: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "4" }));
    expect(opened()).toEqual(search);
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
      rows: [{ key: "是", values: { item: "是", freq: 9874 }, search: { query: '"是"', scope: { subcorpus_id: "sc1" } } }],
      row_count: 1,
    };
    renderTable(stat);
    fireEvent.click(screen.getByRole("button", { name: "9,874" }));
    expect(opened()).toEqual({ ...DEFAULTS, query: '"是"', scope: { subcorpus_id: "sc1" } });
  });
});
