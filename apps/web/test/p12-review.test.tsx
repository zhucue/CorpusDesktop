import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { App, Dropdown } from "antd";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminProject, AgentSessionDetail, StatResult } from "../src/api";

const shell = {
  projectId: "p1",
  scope: { corpus_id: "c2" } as { corpus_id: string },
  setScope: () => {},
  scopeInfo: { corpus: null, subcorpus: null, name: "Tatoeba 中英" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null,
  setAssistantContext: () => {},
  openPalette: () => {},
  openKeys: () => {},
};
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell, useMainNarrow: () => false }));
vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock("../src/components/global/MethodAppendix", () => ({ MethodAppendix: () => null }));

import { BarLabel, BarStepContext } from "../src/components/shell/barLabel";
import { chainLabel } from "../src/features/assistant/ChainView";
import { itemsFrom } from "../src/features/assistant/useAgentChat";
import { DemoGuard } from "../src/features/demo/demo";
import DemoEntry from "../src/features/demo/DemoEntry";
import { useDemoLanding } from "../src/features/demo/landing";
import InvitePage from "../src/features/invite/InvitePage";
import { loadHistory, pushHistory, type HistoryEntry } from "../src/features/search/history";
import Search from "../src/features/search/Search";
import { DemoCard, SetDemoDialog, useAdminDemo } from "../src/features/settings/AdminDemo";
import Stats from "../src/features/stats/Stats";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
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

function renderIt(node: React.ReactNode, { path = "/", seed }: { path?: string; seed?: (c: QueryClient) => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(client);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const VISITOR = { id: "d", email: "demo@local", display_name: "示例访客", is_admin: false, is_demo: true };
const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };

/* ---------- 统计：深链接与示例落地 ---------- */

const corpora = [{ id: "c2", name: "Tatoeba 中英", language: "zh-en", parallel: true, status: "ready", stats: { tokens: 2000, sentences: 80, documents: 1 }, index_version: 1 }];

function stat(id: string, item: string, created: string): StatResult {
  return {
    id,
    project_id: "p1",
    method: "translations",
    scope: { corpus_id: "c2", subcorpus_id: null, name: "Tatoeba 中英" },
    index_version: 1,
    totals: { tokens: 2000, sentences: 80, documents: 1, hit_sentences: 40, aligned_sentences: 38, unaligned: 2 },
    created_at: created,
    params: { query: "翻译", unit: "word", measure: "dice" },
    columns: [
      { key: "item", label: "译文词", type: "string" },
      { key: "cooc", label: "共现句数", type: "number" },
    ],
    rows: [{ key: item, values: { item, cooc: 3 } }],
    row_count: 1,
  } as unknown as StatResult;
}
const newer = stat("st-new", "translate", "2026-12-02T00:00:00Z");
const older = stat("st-old", "render", "2026-12-01T00:00:00Z");

function statsDefaults(c: Call): Response {
  if (c.path === "/api/corpora") return json({ items: corpora, total: 1 });
  if (c.path === "/api/projects/p1/subcorpora") return json({ items: [], total: 0 });
  if (c.path === "/api/projects/p1/layers") return json([]);
  if (c.path === "/api/stats/st-new") return json(newer);
  if (c.path === "/api/stats/st-old") return json(older);
  if (/\/metadata-fields$/.test(c.path)) return json([]);
  return json({});
}

const statsPage = (
  <Routes>
    <Route path="/p/:projectId/stats" element={<Stats />} />
  </Routes>
);

describe("stats first screen", () => {
  it("a member's ?stat= link shows that result even with the saved list cached", async () => {
    mockFetch(statsDefaults);
    renderIt(statsPage, {
      path: "/p/p1/stats?stat=st-old",
      seed: (c) => {
        c.setQueryData(["me"], MEMBER);
        c.setQueryData(["stats-list", "p1"], { items: [newer, older], total: 2 });
        c.setQueryData(["stat", "st-old"], older);
      },
    });
    expect((await screen.findAllByText("render", undefined, WAIT)).length).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryAllByText("translate")).toHaveLength(0);
  }, SLOW);

  it("the demo landing shows a failed list with 重试, then opens the newest result", async () => {
    let listFails = true;
    const calls = mockFetch((c) => {
      if (c.path === "/api/projects/p1/stats") return listFails ? fail(500, "INTERNAL", "服务暂时不可用") : json({ items: [newer, older], total: 2 });
      return statsDefaults(c);
    });
    renderIt(statsPage, { path: "/p/p1/stats", seed: (c) => c.setQueryData(["me"], VISITOR) });
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    expect(screen.queryByText("暂无统计结果")).toBeNull();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect((await screen.findAllByText("translate", undefined, WAIT)).length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.path === "/api/projects/p1/stats")).toHaveLength(2);
  }, SLOW);
});

function Go({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      换链接
    </button>
  );
}

describe("stats link and landing (§7.2)", () => {
  it("a changed ?stat= link owns the result area: a missing one no longer shows the result opened before", async () => {
    mockFetch((c) => (c.path === "/api/stats/st-missing" ? fail(404, "NOT_FOUND", "统计结果不存在") : statsDefaults(c)));
    renderIt(
      <>
        {statsPage}
        <Go to="/p/p1/stats?stat=st-missing" />
      </>,
      { path: "/p/p1/stats?stat=st-old", seed: (c) => c.setQueryData(["me"], MEMBER) },
    );
    expect((await screen.findAllByText("render", undefined, WAIT)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "换链接" }));
    expect(await screen.findByText("统计结果不存在或已删除", undefined, WAIT)).toBeTruthy();
    expect(screen.queryAllByText("render")).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: /统计结果/ }).length).toBeGreaterThan(1);
  }, SLOW);

  it("the demo landing runs once: another method then shows its usual page", async () => {
    mockFetch((c) => (c.path === "/api/projects/p1/stats" ? json({ items: [newer, older], total: 2 }) : statsDefaults(c)));
    const { container } = renderIt(statsPage, { path: "/p/p1/stats", seed: (c) => c.setQueryData(["me"], VISITOR) });
    expect((await screen.findAllByText("translate", undefined, WAIT)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: /频次/ }));
    expect(await screen.findByText("选择参数后点击计算（当前为 AntConc 口径）", undefined, WAIT)).toBeTruthy();
    expect(container.querySelector(".panel-in .skel")).toBeNull();
  }, SLOW);
});

describe("统计结果 drawer", () => {
  it("names saved parameters as the form does", async () => {
    const saved = (id: string, method: string, params: Record<string, unknown>) => ({ ...stat(id, "x", "2026-12-01T00:00:00Z"), method, params }) as StatResult;
    const list = [
      saved("s1", "translations", { query: "翻译", unit: "word", measure: "dice" }),
      saved("s2", "keywords", { measure: "log_ratio", unit: "lemma" }),
      saved("s3", "frequency", { unit: "word", pos: "VERB" }),
      saved("s4", "distribution", { query: "翻译", field: "position" }),
      saved("s5", "breakdown", { query: "文化", by: "meta:year" }),
      saved("s6", "word_sketch", { lemma: "语言", pos: "NOUN" }),
      saved("s7", "ngrams", { n: 2, unit: "lemma" }),
    ];
    mockFetch((c) => (c.path === "/api/projects/p1/stats" ? json({ items: list, total: list.length }) : statsDefaults(c)));
    renderIt(statsPage, { path: "/p/p1/stats", seed: (c) => c.setQueryData(["me"], MEMBER) });
    fireEvent.click(await screen.findByRole("button", { name: /统计结果/ }, WAIT));
    for (const line of ["翻译 · 词形 · Dice", "Log Ratio · 词元", "词形 · 动词 VERB", "翻译 · 按文档位置", "文化 · 按 年份", "语言 · 名词 NOUN", "2-gram · 词元"])
      expect(await screen.findByText(line, undefined, WAIT)).toBeTruthy();
    const titles = Array.from(document.querySelectorAll(".li-title"), (e) => e.textContent ?? "").join(" | ");
    expect(titles).not.toMatch(/word|lemma|dice|log_ratio|position|meta:/);
  }, SLOW);
});

/* ---------- 检索历史按用户和项目保存 ---------- */

const entry = (query: string): HistoryEntry => ({ query, scope: { corpus_id: "c1" }, scopeName: "UD 中文", hits: 3, at: "2026-12-05T00:00:00Z" });

describe("search history", () => {
  it("a member's first open takes over the old per-project entries; other accounts never see them", () => {
    localStorage.setItem("search-history:p1", JSON.stringify([entry("翻译")]));
    expect(loadHistory(VISITOR, "p1")).toEqual([]);
    expect(localStorage.getItem("search-history:p1")).not.toBeNull();

    expect(loadHistory(MEMBER, "p1").map((h) => h.query)).toEqual(["翻译"]);
    expect(localStorage.getItem("search-history:p1")).toBeNull();
    expect(loadHistory({ id: "u2", is_demo: false }, "p1")).toEqual([]);
    expect(loadHistory(MEMBER, "p2")).toEqual([]);

    pushHistory(MEMBER, "p1", entry("文化"));
    expect(loadHistory(MEMBER, "p1").map((h) => h.query)).toEqual(["文化", "翻译"]);
  });

  it("a migration the browser refuses keeps the old entries for the next open", () => {
    localStorage.setItem("search-history:p1", JSON.stringify([entry("翻译")]));
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(loadHistory(MEMBER, "p1").map((h) => h.query)).toEqual(["翻译"]);
    full.mockRestore();
    expect(localStorage.getItem("search-history:p1")).not.toBeNull();
    expect(loadHistory(MEMBER, "p1").map((h) => h.query)).toEqual(["翻译"]);
    expect(localStorage.getItem("search-history:p1")).toBeNull();
    expect(localStorage.getItem("search-history:u:p1")).not.toBeNull();
  });

  it("the demo visitor's searches stay in the tab's session storage", () => {
    pushHistory(MEMBER, "p1", entry("翻译"));
    const before = { ...localStorage };
    pushHistory(VISITOR, "p1", entry("语言"));
    expect(loadHistory(VISITOR, "p1").map((h) => h.query)).toEqual(["语言"]);
    expect({ ...localStorage }).toEqual(before);
    expect(sessionStorage.length).toBe(1);
    expect(loadHistory(MEMBER, "p1").map((h) => h.query)).toEqual(["翻译"]);
  });
});

/* ---------- 管理 · 示例项目 ---------- */

const demoView = (hint: string | null, queries = 2) => ({
  project: { id: "p9", name: "示例", owner_email: "admin@x.cn", corpora: 1, layers: 0, documents: 0, members: 2, queries },
  conversation_ids: ["conv-of-another-admin"],
  signup_hint: hint,
});

function Card() {
  const demo = useAdminDemo();
  return <DemoCard demo={demo} replacing={false} onReplace={() => {}} />;
}

const project = { id: "p3", name: "新示例", owner: { id: "a", email: "admin@x.cn", display_name: "" }, can_set_demo: true } as AdminProject;

function SetDialog() {
  const demo = useAdminDemo();
  return <SetDemoDialog project={project} demo={demo} onClose={() => {}} />;
}

describe("admin demo", () => {
  it("the demo card counts saved searches and says when there are none", async () => {
    let queries = 3;
    mockFetch((c) => (c.path === "/api/admin/demo" ? json(demoView(null, queries)) : c.path === "/agent/sessions" ? json({ items: [], total: 0 }) : json({})));
    const first = renderIt(<Card />);
    await waitFor(() => expect(first.container.textContent).toContain("2 名成员 · 3 条保存的检索"), WAIT);
    expect(first.container.textContent).not.toContain("还没有保存的检索");
    first.unmount();
    queries = 0;
    const none = renderIt(<Card />);
    await waitFor(() => expect(none.container.textContent).toContain("2 名成员 · 0 条保存的检索"), WAIT);
    expect(screen.getByText("还没有保存的检索，访客进入时检索框为空")).toBeTruthy();
  }, SLOW);

  it("saving only the 获取账号 text keeps the chosen conversations", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/admin/demo") return json(demoView(c.method === "PATCH" ? "找王老师" : null));
      if (c.path === "/agent/sessions") return json({ items: [], total: 0 });
      return json({});
    });
    renderIt(<Card />);
    const save = await screen.findByRole("button", { name: "保存" }, WAIT);
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "找王老师" } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true), WAIT);
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ signup_hint: "找王老师" });
  }, SLOW);

  const own = { id: "own1", project_id: "p9", owner_id: "a", title: "我的对话", scope: null, state: "idle", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", message_count: 4 };

  it("a box checked and unchecked again is no change: saving the text leaves the conversations alone", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/admin/demo") return json(demoView(c.method === "PATCH" ? "找王老师" : null));
      if (c.path === "/agent/sessions") return json({ items: [own], total: 1 });
      return json({});
    });
    renderIt(<Card />);
    const box = await screen.findByRole("checkbox", undefined, WAIT);
    fireEvent.click(box);
    fireEvent.click(box);
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "找王老师" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true), WAIT);
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ signup_hint: "找王老师" });
  }, SLOW);

  it("a field not edited follows a refresh and is not sent back", async () => {
    let client: QueryClient | null = null;
    const calls = mockFetch((c) => {
      if (c.path === "/api/admin/demo") return json(demoView(null));
      if (c.path === "/agent/sessions") return json({ items: [own], total: 1 });
      return json({});
    });
    renderIt(<Card />, { seed: (c) => (client = c) });
    const box = await screen.findByRole("checkbox", undefined, WAIT);
    act(() => client!.setQueryData(["admin-demo"], demoView("甲的新说明")));
    expect(await screen.findByDisplayValue("甲的新说明", undefined, WAIT)).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true), WAIT);
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ conversation_ids: ["own1"] });
  }, SLOW);

  it("reopening 设为示例 reads the state again; a failed read blocks confirming", async () => {
    let fails = false;
    mockFetch((c) => (c.path === "/api/admin/demo" ? (fails ? fail(500, "INTERNAL", "服务暂时不可用") : json(demoView(null))) : json({})));
    function Reopen() {
      const demo = useAdminDemo();
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen((o) => !o)}>
            开关
          </button>
          <SetDemoDialog project={open ? project : null} demo={demo} onClose={() => setOpen(false)} />
        </>
      );
    }
    renderIt(<Reopen />);
    await waitFor(() => expect((screen.getByRole("button", { name: "确认公开" }) as HTMLButtonElement).disabled).toBe(false), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "开关", hidden: true }));
    fails = true;
    fireEvent.click(screen.getByRole("button", { name: "开关", hidden: true }));
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    expect((screen.getByRole("button", { name: "确认公开" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  }, SLOW);

  it("设为示例 waits for the demo state and offers 重试 when it fails", async () => {
    let fails = true;
    const calls = mockFetch((c) => (c.path === "/api/admin/demo" ? (fails ? fail(500, "INTERNAL", "服务暂时不可用") : json(demoView(null))) : json({})));
    renderIt(<SetDialog />);
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    const ok = screen.getByRole("button", { name: "确认公开" }) as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    fails = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(/原示例项目「示例」将不再公开/, undefined, WAIT)).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: "确认公开" }) as HTMLButtonElement).disabled).toBe(false), WAIT);
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  }, SLOW);
});

/* ---------- /demo 重试 ---------- */

describe("demo entry", () => {
  it("重试 sends the session request again", async () => {
    let starts = 0;
    const calls = mockFetch((c) => {
      if (c.path === "/api/auth/me") return fail(401, "UNAUTHORIZED", "未登录");
      if (c.path === "/api/demo") return json({ open: true, project_id: "p9", project_name: "示例", signup_hint: "", conversations: [] });
      if (c.path === "/api/demo/session") return ++starts === 1 ? fail(500, "INTERNAL", "服务暂时不可用") : json(VISITOR);
      return json({});
    });
    renderIt(
      <Routes>
        <Route path="/demo" element={<DemoEntry />} />
        <Route path="/p/:projectId/search" element={<div>检索页</div>} />
      </Routes>,
      { path: "/demo" },
    );
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("检索页", undefined, WAIT)).toBeTruthy();
    expect(calls.filter((c) => c.path === "/api/demo/session")).toHaveLength(2);
  }, SLOW);

  it("goes to the project the demo shows now, not the one cached on the login page", async () => {
    mockFetch((c) => {
      if (c.path === "/api/auth/me") return fail(401, "UNAUTHORIZED", "未登录");
      if (c.path === "/api/demo") return json({ open: true, project_id: "p-new", project_name: "新示例", signup_hint: "", conversations: [] });
      if (c.path === "/api/demo/session") return json(VISITOR);
      return json({});
    });
    renderIt(
      <Routes>
        <Route path="/demo" element={<DemoEntry />} />
        <Route path="/p/:projectId/search" element={<ProjectId />} />
      </Routes>,
      {
        path: "/demo",
        seed: (c) => c.setQueryData(["demo-info"], { open: true, project_id: "p-old", project_name: "旧示例", signup_hint: "", conversations: [] }),
      },
    );
    expect(await screen.findByText("检索页 p-new", undefined, WAIT)).toBeTruthy();
  }, SLOW);

  it("a failed read after the session starts shows 重试 and does not go anywhere", async () => {
    let reads = 0;
    mockFetch((c) => {
      if (c.path === "/api/auth/me") return fail(401, "UNAUTHORIZED", "未登录");
      if (c.path === "/api/demo") return ++reads === 1 ? fail(500, "INTERNAL", "服务暂时不可用") : json({ open: true, project_id: "p-new", project_name: "新示例", signup_hint: "", conversations: [] });
      if (c.path === "/api/demo/session") return json(VISITOR);
      return json({});
    });
    renderIt(
      <Routes>
        <Route path="/demo" element={<DemoEntry />} />
        <Route path="/p/:projectId/search" element={<ProjectId />} />
      </Routes>,
      {
        path: "/demo",
        seed: (c) => c.setQueryData(["demo-info"], { open: true, project_id: "p-old", project_name: "旧示例", signup_hint: "", conversations: [] }),
      },
    );
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    expect(screen.queryByText(/检索页/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("检索页 p-new", undefined, WAIT)).toBeTruthy();
  }, SLOW);
});

function ProjectId() {
  return <div>检索页 {useParams().projectId}</div>;
}

/* ---------- 邀请页身份 ---------- */

describe("invite page session", () => {
  const page = (
    <Routes>
      <Route path="/invite/:token" element={<InvitePage />} />
    </Routes>
  );
  const valid = { status: "valid", note: "翻译研一", remaining: 12, max_uses: 30, expires_at: "2099-01-01T00:00:00Z" };

  it("a failed session check is not read as signed out", async () => {
    let meFails = true;
    mockFetch((c) => {
      if (c.path === "/api/auth/me") return meFails ? fail(500, "INTERNAL", "服务暂时不可用") : fail(401, "UNAUTHORIZED", "未登录");
      if (c.path === "/api/demo") return json({ open: false, signup_hint: "" });
      return json(valid);
    });
    renderIt(page, { path: "/invite/t1" });
    expect(await screen.findByText("服务暂时不可用", undefined, WAIT)).toBeTruthy();
    expect(screen.queryByLabelText("邮箱")).toBeNull();
    meFails = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByLabelText("邮箱", undefined, WAIT)).toBeTruthy();
  }, SLOW);

  it("when ending the demo session fails, nothing is registered", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/auth/me") return json(VISITOR);
      if (c.path === "/api/demo") return json({ open: true, project_id: "p9", project_name: "示例", signup_hint: "", conversations: [] });
      if (c.path === "/api/auth/logout") return fail(503, "UNAVAILABLE", "退出失败，请稍后重试");
      return json(valid);
    });
    renderIt(page, { path: "/invite/t1" });
    expect(await screen.findByText(/来自「翻译研一」邀请/, undefined, WAIT)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "li@uni.edu.cn" } });
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "李同学" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "correct horse battery" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "开通并进入" }));
    expect(await screen.findByText("退出失败，请稍后重试", undefined, WAIT)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith("/register"))).toBe(false);
  }, SLOW);
});

/* ---------- 顶栏收紧后的页面操作按钮 ---------- */

describe("topbar page actions", () => {
  const button = (onClick = () => {}) => (
    <button className="btn s" type="button" onClick={onClick}>
      <span className="lbl">导入</span>
    </button>
  );
  const at = (step: number, node: React.ReactNode) => <BarStepContext.Provider value={step}>{node}</BarStepContext.Provider>;

  it("from step 3 the hidden label names the button and shows on hover", async () => {
    mockFetch(() => json({}));
    const { rerender } = renderIt(at(3, <BarLabel label="导入">{button()}</BarLabel>));
    const btn = screen.getByRole("button", { name: "导入" });
    expect(btn.getAttribute("aria-label")).toBe("导入");
    fireEvent.mouseEnter(btn.parentElement!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("导入");

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <App>
          <MemoryRouter>{at(2, <BarLabel label="导入">{button()}</BarLabel>)}</MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "导入" }).getAttribute("aria-label")).toBeNull();
  }, SLOW);

  it("works inside a dropdown and a demo guard", async () => {
    mockFetch(() => json({}));
    const run = vi.fn();
    renderIt(
      at(
        3,
        <>
          <Dropdown trigger={["click"]} menu={{ items: [{ key: "csv", label: "CSV 文件" }] }}>
            <BarLabel label="导出">
              <button className="btn s" type="button">
                <span className="lbl">导出</span>
              </button>
            </BarLabel>
          </Dropdown>
          <DemoGuard action="knowledge">
            <BarLabel label="导入">{button(run)}</BarLabel>
          </DemoGuard>
        </>,
      ),
      { seed: (c) => c.setQueryData(["me"], VISITOR) },
    );
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    expect(await screen.findByText("CSV 文件", undefined, WAIT)).toBeTruthy();

    const imp = screen.getByRole("button", { name: "导入" });
    fireEvent.mouseEnter(imp.parentElement!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("导入");
    fireEvent.click(imp);
    expect(run).not.toHaveBeenCalled();
    expect(await screen.findByText("登录后可编辑知识库", undefined, WAIT)).toBeTruthy();
  }, SLOW);
});

/* ---------- 示例检索落地 ---------- */

describe("demo search landing", () => {
  const savedQuery = (id: string, query: string) => ({ id, name: query, query, scope: { corpus_id: "c2" }, created_at: "2026-12-01T00:00:00Z" });
  const wrap = (client: QueryClient) =>
    function W({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };

  it("uses the saved query read on this visit, not one cached before", async () => {
    mockFetch((c) => (c.path === "/api/projects/p1/queries" ? json({ items: [savedQuery("q2", "新查询")], total: 1 }) : json({})));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["queries", "p1"], { items: [savedQuery("q1", "旧查询")], total: 1 });
    const seen: unknown[] = [];
    const { result } = renderHook(
      () => {
        const l = useDemoLanding("p1", true);
        seen.push(l.saved?.query);
        return l;
      },
      { wrapper: wrap(client) },
    );
    await waitFor(() => expect(result.current.saved?.query).toBe("新查询"), WAIT);
    expect(seen).not.toContain("旧查询");
  });

  it("a failed read is an error even with an older list cached", async () => {
    mockFetch((c) => (c.path === "/api/projects/p1/queries" ? fail(500, "INTERNAL", "服务暂时不可用") : json({})));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["queries", "p1"], { items: [savedQuery("q1", "旧查询")], total: 1 });
    const { result } = renderHook(() => useDemoLanding("p1", true), { wrapper: wrap(client) });
    await waitFor(() => expect(result.current.error).toBeTruthy(), WAIT);
    expect(result.current.saved).toBeUndefined();
  });

  it("without a saved query the search box stays empty and nothing is searched", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/projects/p1/queries") return json({ items: [], total: 0 });
      if (c.path === "/api/corpora") return json({ items: corpora, total: 1 });
      if (c.path === "/api/projects/p1/subcorpora" || c.path === "/api/projects/p1/layers" || c.path === "/api/label-sets") return json({ items: [], total: 0 });
      if (c.path === "/api/corpora/c2/metadata-fields") return json([]);
      if (c.path === "/api/search/parse") return json({ ok: true, error: null, anchor: "", conditions: [], tokens: [] });
      return fail(404, "NOT_FOUND", `unexpected ${c.method} ${c.path}`);
    });
    renderIt(
      <Routes>
        <Route path="/p/:projectId/search" element={<Search />} />
      </Routes>,
      { path: "/p/p1/search", seed: (c) => c.setQueryData(["me"], { id: "demo", email: "demo@x.cn", display_name: "示例访客", is_admin: false, is_demo: true }) },
    );
    await waitFor(() => expect(calls.some((c) => c.path === "/api/projects/p1/queries")).toBe(true), WAIT);
    await waitFor(() => expect(calls.some((c) => c.path === "/api/corpora")).toBe(true), WAIT);
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect((screen.getByPlaceholderText("翻译/v +文化") as HTMLInputElement).value).toBe("");
    expect(calls.filter((c) => c.path === "/api/search")).toEqual([]);
  }, SLOW);
});

/* ---------- 演示对话快照、任务名称 ---------- */

describe("demo conversation snapshot", () => {
  it("a reply cut off where the snapshot was taken reads 已取消", () => {
    const detail = {
      id: "s1",
      project_id: "p9",
      owner_id: "a",
      title: "演示",
      scope: null,
      state: "cancelled",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      message_count: 2,
      messages: [
        { id: "m1", role: "user", content: "问题", parts: [], tool_calls: [], created_at: "2026-12-01T00:00:00Z" },
        { id: "m2", role: "assistant", content: "一半", parts: [{ type: "text", text: "一半" }], tool_calls: [], created_at: "2026-12-01T00:00:01Z" },
      ],
    } as AgentSessionDetail;
    const last = itemsFrom(detail).at(-1)!;
    expect(last.kind === "ai" && last.m.status).toBe("cancelled");
    if (last.kind === "ai") expect(chainLabel(last.m, Date.now()).text).toBe("已取消 · 0 次工具调用");
    expect(itemsFrom({ ...detail, state: "idle" }).at(-1)).toMatchObject({ kind: "ai", m: { status: "done" } });
  });
});
