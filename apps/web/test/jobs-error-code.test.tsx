import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { Job } from "../src/api";
import Jobs from "../src/features/jobs/Jobs";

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
  kind: "import",
  state: "failed",
  progress: { done: 0, total: 1, message: "" },
  result: null,
  error: null,
  created_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
  owner_id: "u1",
  owner_email: "me@x.edu",
  summary: "语料 新闻",
  ...o,
});

// A message written for the user hides the code; an upstream English one keeps it next to the text.
const ZH = job({ id: "a1111111-zh", error: { code: "IMPORT_PARSE", message: "解析失败：第 3 行不是 UTF-8" }, summary: "语料 新闻" });
const EN = job({ id: "b2222222-en", kind: "preannotate", error: { code: "UPSTREAM_TIMEOUT", message: "Read timed out" }, summary: "标注层 词性" });

function renderAt(path: string) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const p = new URL(String(input), "http://x").pathname;
    const body =
      p === "/api/auth/me"
        ? { id: "u1", email: "me@x.edu", display_name: "me", is_admin: false }
        : p === "/api/projects/p1"
          ? { id: "p1", name: "P", role: "owner", created_at: "" }
          : p === "/api/projects/p1/jobs"
            ? { items: [ZH, EN], total: 2, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 0 } }
            : p === `/api/jobs/${ZH.id}`
              ? ZH
              : p === `/api/jobs/${EN.id}`
                ? EN
                : { items: [], total: 0 };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/p/:projectId/jobs" element={<Jobs />} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

describe("failed job error code", () => {
  it("list: hidden beside a Chinese message, shown beside an English one", async () => {
    const { container } = renderAt("/p/p1/jobs");
    await screen.findByText("Read timed out");
    const lines = Array.from(container.querySelectorAll(".err-line")).map((e) => e.textContent);
    expect(lines).toHaveLength(2);
    expect(lines.find((t) => t?.includes("解析失败"))).not.toContain("IMPORT_PARSE");
    expect(lines.find((t) => t?.includes("Read timed out"))).toContain("UPSTREAM_TIMEOUT");
  });

  it("detail: hidden beside a Chinese message", async () => {
    renderAt(`/p/p1/jobs?job=${ZH.id}`);
    const panel = await screen.findByRole("complementary", { name: "任务详情" });
    const alert = await within(panel).findByText("解析失败：第 3 行不是 UTF-8");
    expect(alert.closest(".alert")?.textContent).not.toContain("IMPORT_PARSE");
    expect(screen.queryByText("IMPORT_PARSE")).toBeNull();
  });

  it("detail: shown beside an English message", async () => {
    renderAt(`/p/p1/jobs?job=${EN.id}`);
    const panel = await screen.findByRole("complementary", { name: "任务详情" });
    const alert = await within(panel).findByText("Read timed out");
    expect(within(alert.closest(".alert") as HTMLElement).getByText("UPSTREAM_TIMEOUT")).toBeTruthy();
  });
});
