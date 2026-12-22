import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Recipe } from "../src/features/replicate/api";
import { ShellProvider } from "../src/components/shell/shell";
import CheckPage from "../src/features/replicate/CheckPage";
import type { CheckRecord, CheckRow } from "../src/features/replicate/checks";

// P13 phase 2 S3: 核对 AntConc (contracts/p13-2.md §9.3, frontend-design.md 4.16.10)

const WAIT = { timeout: 10_000 };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

function mockFetch(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const call = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, body: init?.body ?? null };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}

function renderPage(at: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], MEMBER);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route
              path="/p/:projectId/check"
              element={
                <ShellProvider projectId="p1" openPalette={() => {}} openKeys={() => {}}>
                  <CheckPage />
                  <Where />
                </ShellProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const RECIPE: Recipe = {
  version: 1,
  source: { kind: "stat", stat_id: "s1", name: "频次 · EEB 英文", created_at: "2026-12-21T02:30:00Z" },
  method: "frequency",
  tool: "Word",
  antconc_versions: ["4.4.1", "4.4.2"],
  supported: true,
  reason: null,
  checkable: true,
  check_reason: null,
  corpora: [{ role: "target", name: "EEB 英文", files: 50, tokens: 35401, get: "download", text: "plain" }],
  stoplist: null,
  steps: [],
  expect: { panel: [], status: [], columns: [], rows: [] },
  text: "",
};

const SUMMARY = {
  antconc_rows: 2,
  platform_rows: 3,
  same: 1,
  case_only: 0,
  diff: 1,
  antconc_only: 0,
  platform_only: 1,
  undecided: 0,
  kwic: null,
  range: { stoplist: null, truncated: null, unmapped_files: 0 },
  causes: [
    { code: "thresholds", rows: 1, conclusive: false },
    { code: "page_only", rows: 1, conclusive: false },
  ],
};

const RECORD = {
  id: "k1",
  created_at: "2026-12-22T09:00:00Z",
  file_name: "word.txt",
  tool: "Word",
  target: { kind: "stat", stat_id: "s1", name: "频次 · EEB 英文" },
  state: "succeeded",
  error: null,
  job: null,
  summary: SUMMARY,
} as unknown as CheckRecord;

const ROWS: CheckRow[] = [
  {
    status: "diff",
    cause: "thresholds",
    key: "cat",
    antconc: { Type: "cat", Rank: 1, Freq: 4, Range: 2 },
    platform: { Type: "cat", Rank: 1, Freq: 3, Range: 2 },
    diff: { Freq: -1 },
    line: 2,
  },
  { status: "platform_only", cause: "page_only", key: "dog", antconc: null, platform: { Type: "dog", Rank: 2, Freq: 1, Range: 1 }, diff: {}, line: null },
];

afterEach(() => vi.restoreAllMocks());

describe("核对 AntConc", () => {
  it("uploads the export with the statistic and opens the record", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      if (c.path === "/api/projects/p1/antconc-checks" && c.method === "GET") return json([]);
      if (c.path === "/api/antconc-checks/k1") return json({ ...RECORD, state: "running", summary: null, job: { progress: { done: 1, total: 4, message: "" } } });
      return json({});
    });
    // the upload goes through XMLHttpRequest (progress); answer it with the new record
    const sent: FormData[] = [];
    class FakeXhr {
      upload = { onprogress: null as ((e: ProgressEvent) => void) | null };
      status = 202;
      responseText = JSON.stringify({ ...RECORD, state: "queued", summary: null });
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      getResponseHeader() {
        return "application/json";
      }
      send(body: FormData) {
        sent.push(body);
        setTimeout(() => this.onload?.());
      }
      abort() {}
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    renderPage("/p/p1/check?stat=s1");
    expect(await screen.findByText("频次 · EEB 英文", undefined, WAIT)).toBeTruthy();
    for (const t of ["Word", "Keyword", "N-Gram", "Collocate", "Cluster", "Plot", "KWIC"]) expect(screen.getByText(t)).toBeTruthy();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["Rank\tFreq\n"], "word.txt", { type: "text/plain" })] } });
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/p/p1/check?check=k1"), WAIT);
    expect(sent[0].get("stat_id")).toBe("s1");
    expect((sent[0].get("file") as File).name).toBe("word.txt");
    expect(await screen.findByText(/正在比对 25%/, undefined, WAIT)).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/antconc-checks/k1")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("refuses a file that is not .txt before sending it", async () => {
    mockFetch((c) => (c.path === "/api/stats/s1/recipe" ? json(RECIPE) : json([])));
    renderPage("/p/p1/check?stat=s1");
    await screen.findByText("频次 · EEB 英文", undefined, WAIT);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["x"], "word.csv")] } });
    expect(await screen.findByText(/File › Save Current Tab Results 保存的 \.txt 文件/, undefined, WAIT)).toBeTruthy();
  });

  it("shows only the reason when the result cannot be checked", async () => {
    mockFetch((c) => (c.path === "/api/stats/s1/recipe" ? json({ ...RECIPE, checkable: false, check_reason: "暂不支持核对 Cluster 导出。" }) : json([])));
    renderPage("/p/p1/check?stat=s1");
    expect(await screen.findByText("暂不支持核对 Cluster 导出。", undefined, WAIT)).toBeTruthy();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it("shows the summary, the causes and the rows; a cause filters the rows", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/antconc-checks/k1") return json(RECORD);
      if (c.path === "/api/antconc-checks/k1/rows")
        return c.query.get("cause") === "page_only" ? json({ items: [ROWS[1]], total: 1, page: 1, page_size: 100 }) : json({ items: ROWS, total: 250, page: Number(c.query.get("page")), page_size: 100 });
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      if (c.path === "/api/projects/p1/antconc-checks") return json([{ id: "k1", created_at: RECORD.created_at, file_name: "word.txt", tool: "Word", state: "succeeded", summary: SUMMARY }]);
      return json({});
    });
    renderPage("/p/p1/check?check=k1");
    expect(await screen.findByText("AntConc 2 / 平台 3", undefined, WAIT)).toBeTruthy();
    // the rows open on 有差异 when any row differs
    const rowsCall = () => calls.filter((c) => c.path === "/api/antconc-checks/k1/rows").at(-1)!;
    await waitFor(() => expect(rowsCall().query.get("filter")).toBe("diff"), WAIT);
    expect(rowsCall().query.get("page_size")).toBe("100");
    await waitFor(() => expect(document.querySelector(".check-table")).toBeTruthy(), WAIT);
    const table = document.querySelector<HTMLElement>(".check-table")!;
    // the platform's column names, AntConc and the platform side by side, the difference platform − AntConc
    expect(within(table).getByText("频次")).toBeTruthy();
    expect(within(table).getByText("\u22121")).toBeTruthy();
    expect(within(table).getByText("只在平台")).toBeTruthy();
    // a card filters from the first page, again to undo
    fireEvent.click(screen.getByTitle("2"));
    await waitFor(() => expect(rowsCall().query.get("page")).toBe("2"), WAIT);
    const page = screen.getByText(/可能只导出了当前页（上传 2 行，平台 3 行）/);
    fireEvent.click(page.closest("button")!);
    await waitFor(() => expect(rowsCall().query.get("cause")).toBe("page_only"), WAIT);
    expect(rowsCall().query.get("page")).toBe("1");
    expect(await screen.findByText("dog", undefined, WAIT)).toBeTruthy();
    fireEvent.click(page.closest("button")!);
    await waitFor(() => expect(rowsCall().query.get("cause")).toBeNull(), WAIT);
    // history and the report
    expect(screen.getByText("本结果的核对记录")).toBeTruthy();
    expect(screen.getByRole("button", { name: /导出核对报告/ })).toBeTruthy();
  }, 20_000);

  it("says all compared rows are the same", async () => {
    const same = { ...SUMMARY, antconc_rows: 3, platform_rows: 3, same: 3, diff: 0, platform_only: 0, causes: [] };
    mockFetch((c) => {
      if (c.path === "/api/antconc-checks/k1") return json({ ...RECORD, summary: same });
      if (c.path === "/api/antconc-checks/k1/rows") return json({ items: [], total: 0, page: 1, page_size: 100 });
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      return json([]);
    });
    renderPage("/p/p1/check?check=k1");
    expect(await screen.findByText(/比较的 3 行全部一致（整数相同，小数相差不超过半个末位）/, undefined, WAIT)).toBeTruthy();
  });

  it("a failed check shows the error and 重试", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/antconc-checks/k1/retry") return json({ ...RECORD, state: "queued", summary: null });
      if (c.path === "/api/antconc-checks/k1") return json({ ...RECORD, state: "failed", summary: null, error: { code: "CHECK_PARSE", message: "第 2 行无法解析" } });
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      return json([]);
    });
    renderPage("/p/p1/check?check=k1");
    expect(await screen.findByText("第 2 行无法解析", undefined, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/antconc-checks/k1/retry" && c.method === "POST")).toBe(true), WAIT);
  });

  it("a running record cannot be deleted; a refused delete says why", async () => {
    mockFetch((c) => {
      if (c.method === "DELETE") return fail(409, "CHECK_RUNNING", "核对进行中");
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      if (c.path === "/api/projects/p1/antconc-checks")
        return json([
          { id: "k2", created_at: RECORD.created_at, file_name: "b.txt", tool: "Word", state: "running", summary: null },
          { id: "k1", created_at: RECORD.created_at, file_name: "word.txt", tool: "Word", state: "succeeded", summary: SUMMARY },
        ]);
      return json({});
    });
    renderPage("/p/p1/check?stat=s1");
    const history = (await screen.findByText("本结果的核对记录", undefined, WAIT)).closest(".check-history") as HTMLElement;
    const [running, done] = within(history).getAllByRole("button", { name: "删除" });
    expect((running as HTMLButtonElement).disabled).toBe(true);
    expect(within(history).getByText("一致 1 / 差异 2")).toBeTruthy();
    fireEvent.click(done);
    expect(await screen.findByText("核对进行中，完成或取消后才能删除", undefined, WAIT)).toBeTruthy();
  });
});
