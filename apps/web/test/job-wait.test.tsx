import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, Job } from "../src/api";
import { StatusCell } from "../src/features/corpora/StatusCell";
import { JobWait, queueLabel, queueText } from "../src/lib/jobWait";

describe("queue place of a waiting job", () => {
  it("says how many jobs are ahead, or that it runs next; without a place only 排队中", () => {
    expect(queueLabel({ queue_ahead: 1234 })).toBe("排队中 · 前面还有 1,234 个任务");
    expect(queueLabel({ queue_ahead: 0 })).toBe("排队中 · 下一个执行");
    expect(queueLabel({ queue_ahead: null })).toBe("排队中");
    expect(queueText({ queue_ahead: 2 })).toBe("前面还有 2 个任务");
    expect(queueText({ queue_ahead: undefined })).toBe("");
  });

  it("shows the place while queued and the page's own progress once it runs", () => {
    const { rerender } = render(<JobWait job={{ state: "queued", queue_ahead: 2 }}>计算中 · 3 / 10</JobWait>);
    expect(screen.getByText("排队中 · 前面还有 2 个任务").className).toContain("tnum");
    expect(screen.queryByText(/计算中/)).toBeNull();
    rerender(<JobWait job={{ state: "running", queue_ahead: null }}>计算中 · 3 / 10</JobWait>);
    expect(screen.getByText("计算中 · 3 / 10")).toBeTruthy();
    // beside a tag that already says 排队中: only the place
    rerender(<JobWait job={{ state: "queued", queue_ahead: 0 }} place />);
    expect(screen.getByText("下一个执行")).toBeTruthy();
  });
});

describe("corpus status while its job waits", () => {
  afterEach(() => vi.restoreAllMocks());
  const corpus = (id: string): Corpus => ({
    id,
    project_id: "p1",
    name: "我的语料",
    language: "zh",
    description: "",
    parallel: false,
    status: "importing",
    error: null,
    stats: { documents: 0, sentences: 0, tokens: 0 },
    index_version: null,
    created_at: "2026-12-07T10:00:00Z",
  });
  const job = (o: Partial<Job>): Job => ({
    id: "j",
    project_id: "p1",
    kind: "import",
    state: "queued",
    summary: "我的语料：a.txt",
    progress: { done: 0, total: null, message: "" },
    result: null,
    error: null,
    created_at: "2026-12-07T10:00:00Z",
    finished_at: null,
    ...o,
  });

  it("finds each corpus's own job by corpus, not by name, and reads 排队中 until it runs", async () => {
    const items = [job({ id: "j1", corpus_id: "c1", state: "running" }), job({ id: "j2", corpus_id: "c2", queue_ahead: 1 })];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://x").pathname;
      const body = path.endsWith("/jobs") ? { items, total: items.length, counts: { running: 1, queued: 1, failed: 0, succeeded_today: 0 } } : { id: "u1", email: "me@x.edu", display_name: "me", is_admin: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={["/p/p1/corpora"]}>
            <Routes>
              <Route
                path="/p/:projectId/corpora"
                element={
                  <>
                    <div data-testid="c1">
                      <StatusCell c={corpus("c1")} />
                    </div>
                    <div data-testid="c2">
                      <StatusCell c={corpus("c2")} />
                    </div>
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    const second = within(screen.getByTestId("c2"));
    expect(await second.findByText("前面还有 1 个任务")).toBeTruthy();
    expect(second.getByText("排队中")).toBeTruthy();
    expect(second.queryByText("导入中")).toBeNull();
    const first = within(screen.getByTestId("c1"));
    expect(first.getByText("导入中")).toBeTruthy();
    expect(first.queryByText(/排队中|前面还有/)).toBeNull();
  });
});
