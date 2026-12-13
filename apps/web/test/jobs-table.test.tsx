import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../src/api";
import { progressText } from "../src/components/global/TaskTray";
import Jobs from "../src/features/jobs/Jobs";
import { fitColumns } from "../src/lib/columns";

vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));

const job = (o: Partial<Job>): Job => ({
  id: "j0000000-0000",
  project_id: "p1",
  kind: "stats",
  state: "succeeded",
  progress: { done: 1, total: 1, message: "" },
  result: null,
  error: null,
  created_at: new Date(Date.now() - 60_000).toISOString(),
  finished_at: new Date().toISOString(),
  owner_id: "u1",
  owner_email: "me@x.edu",
  summary: "频次 · 语料 小说",
  ...o,
});

// My job has no action; the others' jobs can be retried or cancelled by a project owner.
const MINE_DONE = job({ id: "a1111111-done", result: { stat_id: "s1" } });
const OTHERS_FAILED = job({ id: "b2222222-fail", kind: "import", state: "failed", owner_id: "u2", owner_email: "li@x.edu", summary: "语料 新闻", error: { code: "IMPORT_PARSE", message: "解析失败" } });
const OTHERS_QUEUED = job({ id: "c3333333-q2", state: "queued", progress: { done: 0, total: 0, message: "" }, finished_at: null, owner_id: "u2", owner_email: "li@x.edu", summary: "分布 · 语料 小说", queue_ahead: 2 });
const OTHERS_NEXT = job({ id: "d4444444-q0", state: "queued", progress: { done: 0, total: 0, message: "" }, finished_at: null, owner_id: "u2", owner_email: "li@x.edu", summary: "关键词 · 语料 小说", queue_ahead: 0 });

function renderJobs(items: Job[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const p = new URL(String(input), "http://x").pathname;
    const body =
      p === "/api/auth/me"
        ? { id: "u1", email: "me@x.edu", display_name: "me", is_admin: false }
        : p === "/api/projects/p1"
          ? { id: "p1", name: "P", role: "owner", created_at: "" }
          : p === "/api/projects/p1/jobs"
            ? { items, total: items.length, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 0 } }
            : { items: [], total: 0 };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={["/p/p1/jobs"]}>
          <Routes>
            <Route path="/p/:projectId/jobs" element={<Jobs />} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const headers = (root: HTMLElement) => Array.from(root.querySelectorAll(".jobs thead th")).map((th) => th.textContent ?? "");
const rows = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLTableRowElement>(".jobs tbody tr.ant-table-row"));
const progressCell = (root: HTMLElement, id: string) => root.querySelector(`.jobs tr[data-row-key="${id}"]`)!.children[headers(root).indexOf("进度")].textContent;

afterEach(() => vi.restoreAllMocks());

describe("jobs table", () => {
  it("queued rows show only their place in the queue; the tray text stays full", async () => {
    const { container } = renderJobs([OTHERS_QUEUED, OTHERS_NEXT]);
    await screen.findByText("分布 · 语料 小说");
    expect(progressCell(container, OTHERS_QUEUED.id)).toBe("前面还有 2 个任务");
    expect(progressCell(container, OTHERS_NEXT.id)).toBe("下一个执行");
    // no bar: a queued job has no progress yet
    expect(container.querySelector(".jobs [role=progressbar]")).toBeNull();
    expect(progressText(OTHERS_QUEUED)).toBe("排队中 · 前面还有 2 个任务");
    expect(progressText(OTHERS_NEXT)).toBe("排队中 · 下一个执行");
  });

  it("a job whose corpus was deleted cannot be retried", async () => {
    renderJobs([OTHERS_FAILED, job({ ...OTHERS_FAILED, id: "e5555555-gone", summary: "已删除：broken.docx" })]);
    await screen.findByText(/broken\.docx/);
    expect(await screen.findAllByRole("button", { name: /重试/ })).toHaveLength(1);
  });

  it("narrow tables give up 发起人 first, then 开始, and keep the state and the action", () => {
    const columns = [{ key: "对象", min: 200 }, { key: "状态", min: 100 }, { key: "发起人", min: 100, drop: 1 }, { key: "开始", min: 100, drop: 2 }, { key: "操作", min: 80 }];
    const shown = (width: number) => fitColumns(columns, width).map((c) => c.key).join(" ");
    expect(shown(Infinity)).toBe("对象 状态 发起人 开始 操作");
    expect(shown(500)).toBe("对象 状态 开始 操作");
    expect(shown(300)).toBe("对象 状态 操作");
  });

  it("the action column is there only while a shown row has an action", async () => {
    const { container } = renderJobs([MINE_DONE, OTHERS_FAILED, OTHERS_QUEUED]);
    await screen.findByText("语料 新闻");
    // 重试 on the failed job, 取消 on the queued one: a last, untitled column
    expect(screen.getByRole("button", { name: /重试/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
    const all = headers(container);
    expect(all.at(-1)).toBe("");
    for (const r of rows(container)) expect(r.children).toHaveLength(all.length);

    // 我发起的: only my finished job, which has no action
    fireEvent.click(screen.getByText("我发起的"));
    await waitFor(() => expect(screen.queryByText("语料 新闻")).toBeNull());
    const mine = headers(container);
    expect(mine).toHaveLength(all.length - 1);
    expect(mine.at(-1)).toBe("开始");
    expect(rows(container)).toHaveLength(1);
    for (const r of rows(container)) expect(r.children).toHaveLength(mine.length);
  });
});
