import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellProvider } from "../src/components/shell/shell";
import type { Batch, BatchItem, HelperDevice, PreflightRow } from "../src/features/helper/api";
import BatchPage from "../src/features/helper/BatchPage";
import HelperSettings, { pairCode } from "../src/features/helper/HelperSettings";
import { RunDialog } from "../src/features/helper/RunDialog";

// P13 phase 3 H4: the desktop helper's pages (contracts/p13-3.md 第六节)

const WAIT = { timeout: 10_000 };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function mockFetch(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : (init?.body ?? null);
    const call = { method: init?.method ?? "GET", path: url.pathname, body };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };
const NOW = new Date().toISOString();
const DEVICE: HelperDevice = {
  id: "d1",
  name: "DESKTOP-3F2",
  created_at: "2026-12-23T05:00:00Z",
  last_seen_at: NOW,
  online: true,
  helper_version: "0.1.0",
  windows: "Windows 11",
  antconc: { path: "C:\\AntConc\\AntConc.exe", version: "4.4.1", sha256: "ab" },
  libraries: [{ name: "Platform_EEB 英文-1", scope_name: "EEB 英文", content_version: "0123456789abcdef", built_at: "2026-12-23T05:10:00Z" }],
};

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname}</span>;
}

function renderAt(at: string, element: React.ReactNode, path = "/p/:projectId/helper/:batchId?") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], MEMBER);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route
              path={path}
              element={
                <ShellProvider projectId="p1" openPalette={() => {}} openKeys={() => {}}>
                  {element}
                  <Where />
                </ShellProvider>
              }
            />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const item = (over: Partial<BatchItem>): BatchItem => ({
  id: "i1",
  position: 1,
  name: "频次 · EEB 英文",
  tool: "Word",
  state: "queued",
  step: null,
  attempts: 0,
  started_at: null,
  finished_at: null,
  failure: null,
  artifacts: null,
  check: null,
  check_error: null,
  source: { kind: "stat", stat_id: "s1" },
  ...over,
});

const batch = (over: Partial<Batch>): Batch => ({
  id: "b1",
  project_id: "p1",
  name: "环保署作业",
  state: "running",
  created_at: "2026-12-23T05:20:00Z",
  finished_at: null,
  device: { id: "d1", name: "DESKTOP-3F2", online: true, last_seen_at: NOW },
  counts: { queued: 1, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
  pause: null,
  items: [],
  ...over,
});

afterEach(() => vi.restoreAllMocks());

describe("账号 › 桌面助手", () => {
  it("reads a pairing code in any case, with or without the dash", () => {
    expect(pairCode("k7mq-2xpa")).toBe("K7MQ2XPA");
    expect(pairCode(" K7MQ 2XPA ")).toBe("K7MQ2XPA");
  });

  it("connects with the code, lists the computer and the libraries it built", async () => {
    let devices: HelperDevice[] = [];
    const calls = mockFetch((c) => {
      if (c.path === "/api/helper/devices" && c.method === "GET") return json(devices);
      if (c.path === "/api/helper-batches") return json([]);
      if (c.path === "/api/helper/devices" && c.method === "POST") {
        devices = [DEVICE];
        return json(DEVICE);
      }
      return fail(404, "NOT_FOUND", "不存在");
    });
    renderAt("/account/helper", <HelperSettings />, "/account/helper");
    expect(await screen.findByText("还没有连接桌面助手", undefined, WAIT)).toBeTruthy();
    const connect = screen.getByRole("button", { name: "连接" }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("配对码"), { target: { value: "k7mq-2xpa" } });
    fireEvent.click(connect);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && (c.body as { pair_code: string }).pair_code === "K7MQ2XPA")).toBe(true), WAIT);
    expect(await screen.findByText("DESKTOP-3F2", undefined, WAIT)).toBeTruthy();
    expect(screen.getByText("在线")).toBeTruthy();
    expect(screen.getByText("AntConc 4.4.1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /助手建的库 1 个/ }));
    expect(screen.getByText("Platform_EEB 英文-1")).toBeTruthy();
  });

  it("lists my runs across projects, each linking its batch", async () => {
    const run = batch({ state: "done", project_name: "毕业论文", items: undefined, counts: { queued: 0, running: 0, succeeded: 11, failed: 1, cancelled: 0 } });
    const stopped = batch({ id: "b2", name: "停掉的一批", state: "stopped", project_name: "毕业论文", items: undefined, counts: { queued: 0, running: 0, succeeded: 1, failed: 0, cancelled: 2 } });
    mockFetch((c) => (c.path === "/api/helper-batches" ? json([run, stopped]) : json([])));
    renderAt("/account/helper", <HelperSettings />, "/account/helper");
    const link = await screen.findByRole("link", { name: "环保署作业" }, WAIT);
    expect(link.getAttribute("href")).toBe("/p/p1/helper/b1");
    const row = link.closest("tr")!;
    expect(within(row).getByText("毕业论文")).toBeTruthy();
    expect(row.textContent).toContain("12 / 12 · 失败 1");
    // cancelled items are not counted as done (B244)
    expect(screen.getByRole("link", { name: "停掉的一批" }).closest("tr")!.textContent).toContain("1 / 3 · 取消 2");
  });

  it("shows why a code was refused", async () => {
    mockFetch((c) => (c.method === "POST" ? fail(409, "PAIR_USED", "配对码已使用") : json([])));
    renderAt("/account/helper", <HelperSettings />, "/account/helper");
    fireEvent.change(await screen.findByLabelText("配对码", undefined, WAIT), { target: { value: "K7MQ2XPA" } });
    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    expect(await screen.findByText(/配对码已使用/, undefined, WAIT)).toBeTruthy();
  });
});

describe("用桌面助手运行", () => {
  it("runs only the items the preflight passed and opens the batch", async () => {
    const rows: PreflightRow[] = [
      { index: 0, name: "频次 · EEB 英文", ok: true, reason: null },
      { index: 1, name: "词汇画像 · EEB 英文", ok: false, reason: "AntConc 4.4 没有词汇画像，无法在 AntConc 中复现" },
      { index: 2, name: "KWIC · 「must」· EEB 英文", ok: true, reason: null },
    ];
    const calls = mockFetch((c) => {
      if (c.path === "/api/helper/devices") return json([DEVICE]);
      if (c.path === "/api/projects/p1/helper-batches/check") return json(rows);
      if (c.path === "/api/projects/p1/helper-batches") return json(batch({ id: "b9" }));
      return fail(404, "NOT_FOUND", "不存在");
    });
    const items = [{ stat_id: "s1" }, { stat_id: "s2" }, { saved_query_id: "q1" }];
    renderAt("/p/p1/results", <RunDialog projectId="p1" items={items} onClose={() => {}} />, "/p/:projectId/results");
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    expect(await within(dialog).findByText(/没有词汇画像/, undefined, WAIT)).toBeTruthy();
    expect(within(dialog).getByText("不能运行的 1 项不会加入批次。")).toBeTruthy();
    expect(within(dialog).getByText("DESKTOP-3F2")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /开始运行 2 项/ }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/p/p1/helper/b9"), WAIT);
    const create = calls.find((c) => c.path === "/api/projects/p1/helper-batches" && c.method === "POST")!;
    expect(create.body).toEqual({ device_id: "d1", name: null, items: [{ stat_id: "s1" }, { saved_query_id: "q1" }] });
  });

  it("without a computer says so and leads to the settings", async () => {
    mockFetch((c) => (c.path === "/api/helper/devices" ? json([]) : json([{ index: 0, name: "频次 · EEB 英文", ok: true, reason: null }])));
    renderAt("/p/p1/results", <RunDialog projectId="p1" items={[{ stat_id: "s1" }]} onClose={() => {}} />, "/p/:projectId/results");
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    expect(await within(dialog).findByText("还没有连接桌面助手", undefined, WAIT)).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "去设置" }).getAttribute("href")).toBe("/account/helper");
    expect((within(dialog).getByRole("button", { name: /开始运行/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("批次页", () => {
  it("shows the pause reason with 继续, and the step of the running item", async () => {
    const paused = batch({
      state: "paused",
      pause: { code: "ANTCONC_RUNNING", message: "本机 AntConc 正在运行。请先保存并关闭 AntConc，再点击“继续”" },
      items: [item({ state: "queued" })],
    });
    const calls = mockFetch((c) => {
      if (c.path === "/api/helper-batches/b1/resume") return json(batch({ state: "queued", items: [item({})] }));
      return json(paused);
    });
    renderAt("/p/p1/helper/b1", <BatchPage />);
    expect(await screen.findByText(/本机 AntConc 正在运行/, undefined, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/helper-batches/b1/resume" && c.method === "POST")).toBe(true), WAIT);
    expect(await screen.findByText("等待运行", undefined, WAIT)).toBeTruthy();
  });

  it("puts the source line beside the screenshot, not on it, and links the check", async () => {
    const done = item({
      state: "succeeded",
      artifacts: {
        screenshot: "/api/helper-items/i1/screenshot",
        export: "/api/helper-items/i1/export",
        manifest: {
          antconc_version: "4.4.1",
          captured_at: "2026-12-06T13:15:00Z",
          scale: 2,
          window: { logical: [1280, 800], physical: [2560, 1600] },
          corpora: [{ role: "target", name: "EEB 英文", files: 50, tokens: 35401 }],
          tool: "Word",
          settings: [{ area: "Word", control: "Min. Freq", value: "1" }],
        },
      },
      check: {
        id: "c1",
        state: "succeeded",
        summary: {
          antconc_rows: 2877,
          platform_rows: 2877,
          same: 2877,
          case_only: 0,
          diff: 0,
          antconc_only: 0,
          platform_only: 0,
          undecided: 0,
          range: { stoplist: null, truncated: null, unmapped_files: 0 },
          causes: [],
        },
      },
    });
    const running = item({ id: "i2", position: 2, name: "关键词 · EEB 英文 对 BE06", tool: "Keyword", state: "running", step: "build" });
    const failed = item({ id: "i3", position: 3, state: "failed", failure: { code: "SETTINGS_MISMATCH", message: "运行前读回的设置与任务不一致，已中止：Min. Freq 读回 2" } });
    mockFetch(() => json(batch({ items: [done, running, failed], counts: { queued: 0, running: 1, succeeded: 1, failed: 1, cancelled: 0 } })));
    renderAt("/p/p1/helper/b1", <BatchPage />);
    expect(await screen.findByText("建库与载入", undefined, WAIT)).toBeTruthy();
    expect(screen.getByText(/Min\. Freq 读回 2/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "全部一致（2,877 行）" }).getAttribute("href")).toBe("/p/p1/check?check=c1");
    fireEvent.click(screen.getByRole("button", { name: "查看「频次 · EEB 英文」的截图" }));
    const img = screen.getByRole("img", { name: "频次 · EEB 英文 的 AntConc 截图" });
    expect(img.getAttribute("src")).toBe("/api/helper-items/i1/screenshot");
    const caption = screen.getByText(/真实运行截图 · 桌面助手在你的电脑上运行 AntConc 4\.4\.1 生成/);
    expect(img.closest(".hp-shot")!.contains(caption)).toBe(false);
    expect(screen.getByText("EEB 英文 · 50 个文件 · 35,401 词")).toBeTruthy();
    expect(screen.getByRole("button", { name: "停止" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });

  it("offers the zip of screenshots once done, and the manual steps of a failed item", async () => {
    const ok = item({ state: "succeeded", artifacts: { screenshot: "/s", export: "/e", manifest: {} as never } });
    const failed = item({ id: "i3", position: 2, state: "failed", failure: { code: "DIALOG_TIMEOUT", message: "对话框 30 秒内没有完成" }, source: { kind: "stat", stat_id: "s7" } });
    const calls = mockFetch((c) => (c.path === "/api/helper-batches/b1" ? json(batch({ state: "done", items: [ok, failed], counts: { queued: 0, running: 0, succeeded: 1, failed: 1, cancelled: 0 } })) : fail(404, "NOT_FOUND", "不存在")));
    renderAt("/p/p1/helper/b1", <BatchPage />);
    expect(await screen.findByRole("button", { name: "打包下载全部截图（.zip）" }, WAIT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试失败项" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看手动复现步骤" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/stats/s7/recipe")).toBe(true), WAIT);
    // the drawer of a batch item does not start another batch
    expect(screen.queryByRole("button", { name: "用桌面助手运行" })).toBeNull();
  });

  it("says the helper is offline while the batch waits for it", async () => {
    const seen = new Date(Date.now() - 5 * 60_000).toISOString();
    mockFetch(() => json(batch({ state: "queued", device: { id: "d1", name: "DESKTOP-3F2", online: false, last_seen_at: seen }, items: [item({})] })));
    renderAt("/p/p1/helper/b1", <BatchPage />);
    expect(await screen.findByText("桌面助手已离线（上次连接 5 分钟前），请在这台电脑上重新运行桌面助手。", undefined, WAIT)).toBeTruthy();
  });
});
