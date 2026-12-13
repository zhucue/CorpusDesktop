import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ResultContext } from "../src/components/results/cards";
import { readSearch } from "../src/features/search/links";
import { TranslationTableCard, type TranslationTableProps } from "../src/openui/statCards";

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function wrap(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App>
        <MemoryRouter initialEntries={["/p/p1/assistant"]}>
          <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>
            {node}
            <Where />
          </ResultContext.Provider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const rows: TranslationTableProps["rows"] = [
  { item: "translate", cooc: 55, pct: 78.6, score: 0.9, key: "translate" },
  { item: "render", cooc: 4, pct: 5.7, score: 0.2 },
];

describe("TranslationTable", () => {
  it("a row opens the search with the translation as its condition; one of an old conversation has no link", async () => {
    const search = { query: "翻译", scope: { corpus_id: "c9" }, aligned: { op: "+", query: "{lemma=translate}" } };
    const stat = { id: "s1", method: "translations", params: {}, totals: {}, columns: [], rows: [] };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(String(input).includes("/rows/search") ? { search } : stat), { status: 200, headers: { "Content-Type": "application/json" } }));
    wrap(<TranslationTableCard stat_id="s1" query="翻译" measure="dice" rows={rows} />);
    const buttons = screen.getAllByRole("button", { name: /例句/ }) as HTMLButtonElement[];
    expect(buttons.map((b) => b.disabled)).toEqual([false, true]);
    fireEvent.mouseEnter(buttons[1].closest(".tip-host")!);
    expect((await screen.findByRole("tooltip")).textContent).toBe("旧版本结果，请重新检索或重算");
    fireEvent.click(buttons[0]);
    const url = () => new URL(screen.getByTestId("where").textContent!, "http://x");
    await waitFor(() => expect(url().pathname).toBe("/p/p1/search"));
    expect(readSearch(url().searchParams).definition).toMatchObject(search);
    expect(fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/rows/search"))).toEqual(["/api/stats/s1/rows/search?key=translate"]);
  });
});
