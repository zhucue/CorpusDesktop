import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Layer, SentenceAnnot } from "../src/api";
import { Tip } from "../src/components/common";
import Workspace from "../src/features/annotate/Workspace";
import { DemoGuard } from "../src/features/demo/demo";
import InvitePage from "../src/features/invite/InvitePage";
import { inviteExpiryText } from "../src/features/invite/inviteText";

const WAIT = { timeout: 10_000 };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

function mockFetch(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const call = { method: init?.method ?? "GET", path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

function renderIt(node: React.ReactNode, { me, path = "/" }: { me?: unknown; path?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (me) client.setQueryData(["me"], me);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.restoreAllMocks());

const VISITOR = { id: "d", email: "demo@local", display_name: "示例访客", is_admin: false, is_demo: true };
const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };

describe("DemoGuard", () => {
  it("stops a demo visitor's write and explains it; 获取账号 shows the admin's text", async () => {
    const calls = mockFetch((c) => (c.path === "/api/demo" ? json({ open: true, project_id: "p", project_name: "示例", signup_hint: "找王老师要邀请链接", conversations: [] }) : json({})));
    const run = vi.fn();
    renderIt(
      <DemoGuard action="export">
        <button type="button" onClick={run}>
          CSV
        </button>
      </DemoGuard>,
      { me: VISITOR },
    );
    fireEvent.click(screen.getByRole("button", { name: "CSV" }));
    expect(run).not.toHaveBeenCalled();
    expect(await screen.findByText("登录后可导出")).toBeTruthy();
    expect(screen.getByText("导出检索、统计结果和证据。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "获取账号" }));
    expect(await screen.findByText("找王老师要邀请链接", undefined, WAIT)).toBeTruthy();
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("also stops a guarded child wrapped in a tooltip, and lets members through", async () => {
    mockFetch(() => json({}));
    const run = vi.fn();
    const tree = (
      <DemoGuard action="statsCompute">
        <Tip title="计算">
          <button type="button" onClick={run}>
            计算
          </button>
        </Tip>
      </DemoGuard>
    );
    const { unmount } = renderIt(tree, { me: VISITOR });
    fireEvent.click(screen.getByRole("button", { name: "计算" }));
    expect(run).not.toHaveBeenCalled();
    expect(await screen.findByText("登录后可重新计算")).toBeTruthy();
    unmount();

    renderIt(tree, { me: MEMBER });
    fireEvent.click(screen.getByRole("button", { name: "计算" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("登录后可重新计算")).toBeNull();
  });
});

describe("invite page", () => {
  const anonymous = (c: Call) => (c.path === "/api/auth/me" ? fail(401, "UNAUTHORIZED", "未登录") : c.path === "/api/demo" ? json({ open: false, signup_hint: "" }) : null);
  const page = (
    <Routes>
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/login" element={<div>登录页</div>} />
    </Routes>
  );

  it("says why a closed link no longer opens an account", async () => {
    mockFetch((c) => anonymous(c) ?? json({ status: "used_up", note: "翻译研一", remaining: 0, max_uses: 30, expires_at: "2026-12-12T10:00:00Z" }));
    renderIt(page, { path: "/invite/t1" });
    expect(await screen.findByText("邀请名额已用完", undefined, WAIT)).toBeTruthy();
    expect(screen.getByText("该链接的 30 个名额已全部使用，请联系管理员获取新链接。")).toBeTruthy();
    expect(screen.getByRole("link", { name: "去登录" })).toBeTruthy();
    expect(screen.queryByLabelText("邮箱")).toBeNull();
  });

  it("an unknown token reads as invalid", async () => {
    mockFetch((c) => anonymous(c) ?? fail(404, "NOT_FOUND", "邀请不存在"));
    renderIt(page, { path: "/invite/nope" });
    expect(await screen.findByText("邀请链接无效", undefined, WAIT)).toBeTruthy();
    expect(screen.getByText("请确认链接完整，或联系管理员重新获取。")).toBeTruthy();
  });

  it("checks the form before sending and shows the server's reason when the email is taken", async () => {
    const calls = mockFetch(
      (c) =>
        anonymous(c) ??
        (c.method === "POST" ? fail(409, "EMAIL_TAKEN", "该邮箱已有账号，请直接登录") : json({ status: "valid", note: "翻译研一", remaining: 12, max_uses: 30, expires_at: "2099-01-01T00:00:00Z" })),
    );
    renderIt(page, { path: "/invite/t2" });
    expect(await screen.findByText(/来自「翻译研一」邀请/, undefined, WAIT)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "Li@Uni.edu.cn " } });
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "李同学" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "short" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "开通并进入" }));
    expect(await screen.findByText("密码长度须为 12 到 1024 位")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "correct horse battery" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "开通并进入" }));
    expect(await screen.findByText("该邮箱已有账号，请直接登录", undefined, WAIT)).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ path: "/api/invites/t2/register", body: { email: "li@uni.edu.cn", display_name: "李同学", password: "correct horse battery" } });
    expect(screen.getByRole("link", { name: "去登录" })).toBeTruthy();
  });
});

describe("invite expiry text", () => {
  it("rounds the days left up and names a past date", () => {
    const now = Date.parse("2026-12-05T10:00:00");
    expect(inviteExpiryText("2026-12-12T09:00:00", now)).toBe("7 天后过期（12-12 09:00）");
    expect(inviteExpiryText("2026-12-05T11:00:00", now)).toBe("1 天后过期（12-05 11:00）");
    expect(inviteExpiryText("2026-12-01T08:30:00", now)).toBe("已于 12-01 08:30 过期");
  });
});

describe("annotation shortcuts in the demo", () => {
  const labels = ["NOUN", "VERB", "PRON"].map((n) => ({ id: n, name: n }));
  const sent: SentenceAnnot = {
    document_id: "d1",
    sentence_index: 0,
    text: "她翻译",
    status: "pending",
    tokens: [
      { index: 1, form: "她", start_cp: 0, end_cp: 1, system: { pos: "PRON", head: null, deprel: null } },
      { index: 2, form: "翻译", start_cp: 1, end_cp: 3, system: { pos: "VERB", head: null, deprel: null } },
    ],
    annotations: [1, 2].map((i) => ({
      id: `a${i}`,
      token_index: i,
      label: i === 1 ? "PRON" : "VERB",
      head: null,
      model_label: i === 1 ? "PRON" : "VERB",
      model_head: null,
      source: "system",
      status: "suggested",
      revision: 0,
      updated_by: null,
      updated_at: "2026-10-27T00:00:00Z",
    })),
  } as SentenceAnnot;
  const layer = {
    id: "L1",
    project_id: "p1",
    corpus_id: "c1",
    corpus_name: "UD 中文",
    kind: "pos",
    name: "词性",
    label_set_id: "ls1",
    source_model: "jieba 0.42",
    status: "ready",
    job_id: null,
    progress: { total: 2, suggested: 2, confirmed: 0, modified: 0, rejected: 0 },
    documents: { total: 1, done: 0 },
    error: null,
    created_by: "u1",
    created_at: "2026-10-27T00:00:00Z",
    updated_at: "2026-10-27T00:00:00Z",
  } as Layer;

  it("Enter, E, Del and Shift+Enter open the popover beside their buttons and send nothing", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/label-sets") return json({ items: [{ id: "ls1", project_id: null, name: "upos", kind: "pos", language: null, labels, created_at: "" }], total: 1 });
      if (c.path === "/api/layers/L1/documents") return json({ items: [{ document_id: "d1", title: "样本", sentences: 1, done: 0, pending: 1 }], total: 1 });
      if (c.path === "/api/layers/L1/sentences") return json({ items: [sent], next_cursor: null });
      return fail(404, "NOT_FOUND", `unexpected ${c.method} ${c.path}`);
    });
    renderIt(<Workspace layer={layer} projectId="p1" canAnnotate={false} />, { me: VISITOR, path: "/p/p1/annotate?layer=L1" });
    await screen.findByText("翻译", undefined, WAIT);
    await waitFor(() => expect(document.querySelector(".tk.sel")?.textContent).toContain("她"), WAIT);
    const opened = (key: string) => document.querySelector(`[data-demo-key="${key}"]`)!.closest(".ant-popover-open");
    const press = (k: string, extra: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.body, { key: k, ...extra });

    press("Enter");
    await waitFor(() => expect(opened("annot-confirm")).toBeTruthy());
    expect(screen.getAllByRole("dialog", { name: "登录后可标注" })).toHaveLength(1);
    press("e");
    await waitFor(() => expect(opened("annot-edit")).toBeTruthy());
    press("Delete");
    await waitFor(() => expect(opened("annot-reject")).toBeTruthy());
    press("Enter", { shiftKey: true });
    await waitFor(() => expect(opened("annot-sentence")).toBeTruthy());
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});
