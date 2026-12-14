import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StatResult } from "../src/api";
import { errorFromResponse } from "../src/api/client";
import { conditionTerms } from "../src/components/results/Kwic";
import { shownColumns } from "../src/features/stats/StatTable";
import { resetScopeStore } from "../src/lib/scope";
import { at, corpus, failed, mockShellApi, P, renderApp } from "./shellMock";

// contracts/p16.md 4.7: 语料, 全部对话; doc/reviews/2026-12-13-p16-ui-review-b.md

const list = (...items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 50 });
const where = () => screen.getByTestId("where").textContent;
const main = () => document.querySelector("main")!;
const names = () => [...main().querySelectorAll(".ant-table-tbody tr.ant-table-row")].map((r) => r.querySelector("td")?.textContent);

// jsdom has no layout: the conversation scrolls to its end when a question is sent
Element.prototype.scrollTo = () => {};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetScopeStore();
});

describe("语料", () => {
  const OWN = corpus({ name: "我的新闻", last_import: { job_id: "j9", skipped: 2, warnings: 1 } });
  const BUILTIN = corpus({ id: "b1", project_id: null, name: "中文维基" });

  it("课题语料与内置语料各一页，地址里记住在哪一页", async () => {
    mockShellApi({ "/corpora": list(OWN, BUILTIN) });
    renderApp(at("corpora"));
    await waitFor(() => expect(names()).toEqual([expect.stringContaining("我的新闻")]));
    const tab = screen.getByRole("tab", { name: /内置语料\s*1/ });
    expect(screen.getByRole("tab", { name: /课题语料\s*1/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("button", { name: /新建内置语料|打开引导/ })).toBeNull();
    fireEvent.click(tab);
    await waitFor(() => expect(names()).toEqual([expect.stringContaining("中文维基")]));
    expect(where()).toBe(at("corpora?tab=builtin"));
  });

  it("失败的在最前，其余按最近更新", async () => {
    const at = (name: string, indexed_at: string, over = {}) => corpus({ id: name, name, meta: { indexed_at }, ...over });
    mockShellApi({
      "/corpora": list(at("旧的", "2026-12-01T00:00:00Z"), at("新的", "2026-12-12T00:00:00Z"), at("坏的", "2026-11-01T00:00:00Z", { status: "failed" }), at("导入中", "2026-11-02T00:00:00Z", { status: "importing" })),
    });
    renderApp(`/p/${P}/corpora`);
    await waitFor(() => expect(names().map((n) => n?.slice(0, 3).trim())).toEqual(["坏的", "导入中", "新的", "旧的"]));
  });

  it("一个语料都没有时两处“新建子库”都不能点；有内置语料才有“查看内置语料”", async () => {
    mockShellApi({ "/corpora": list() });
    const page = renderApp(at("corpora"));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "新建子库" }).map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]));
    expect(screen.queryByRole("button", { name: "查看内置语料" })).toBeNull();
    page.unmount();

    mockShellApi({ "/corpora": list(BUILTIN) });
    renderApp(at("corpora"));
    const look = await screen.findByRole("button", { name: "查看内置语料" });
    expect(within(main()).queryByRole("button", { name: /示例语料/ })).toBeNull();
    fireEvent.click(look);
    await waitFor(() => expect(where()).toBe(at("corpora?tab=builtin")));
  });

  it("就绪后写跳过和警告，点开列出明细", async () => {
    mockShellApi({
      "/corpora": list(OWN),
      "/jobs/j9": { id: "j9", project_id: P, corpus_id: "c1", kind: "import", state: "succeeded", progress: { done: 3, total: 3 }, error: null, created_at: "2026-12-02T00:00:00Z", result: { duplicates: ["a.txt", "b.txt"], warnings: ["c.txt 有 1 处编码错误"] } },
    });
    renderApp(at("corpora"));
    fireEvent.click(await screen.findByRole("button", { name: "跳过 2 个 · 1 条警告" }));
    const detail = await waitFor(() => {
      const d = document.querySelector<HTMLElement>(".import-detail");
      expect(d?.textContent).toContain("a.txt");
      return d!;
    });
    expect(detail.textContent).toContain("b.txt");
    expect(detail.textContent).toContain("c.txt 有 1 处编码错误");
    expect(where()).toBe(at("corpora"));
  });
});

describe("全部对话", () => {
  it("范围先取上一条回答的，换了之后下一问连同页面一起用新的", async () => {
    const session = { id: "s1", project_id: P, owner_id: "u1", title: "水", scope: { corpus_id: "c1" }, state: "idle", created_at: "", updated_at: "2026-12-02T00:00:00Z", message_count: 2 };
    const said = (id: string, role: string, content: string, corpus_id: string) => ({ id, role, content, parts: [{ type: "text", text: content }], tool_calls: [], created_at: "", scope: { corpus_id } });
    const message = said("m4", "assistant", "20 次", "c1");
    const messages = [said("m1", "user", "几次", "c2"), said("m2", "assistant", "0 次", "c2")];
    const calls = mockShellApi({
      "/corpora": list(corpus(), corpus({ id: "c2", name: "学习者英文" })),
      "/agent/health": { ok: true, model_id: "m" },
      "/agent/sessions": list(session),
      "/agent/sessions/s1": () => ({ ...session, messages }),
      "/agent/sessions/s1/messages": () => {
        messages.push(said("m3", "user", "现在几次", "c1"), message);
        return new Response(`event: start\ndata: {"message_id":"m4"}\n\nevent: done\ndata: ${JSON.stringify({ message })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      },
    });
    renderApp(at("assistant/s1"));
    expect(await screen.findByRole("heading", { name: "全部对话" }, { timeout: 10_000 })).toBeTruthy();
    const pill = () => document.querySelector(".composer-bar .pill")!;
    await waitFor(() => expect(pill().textContent).toBe("学习者英文 · 不限子库"));
    expect(main().textContent).not.toMatch(/工具 \d/);

    fireEvent.click(pill());
    fireEvent.mouseDown(await waitFor(() => {
      const s = document.querySelector(".ant-popover .ant-select-selector");
      expect(s).not.toBeNull();
      return s!;
    }));
    fireEvent.click(await within(document.body).findByText("新闻英文", { selector: ".ant-select-item-option-content *, .ant-select-item-option-content" }));
    await waitFor(() => expect(pill().textContent).toBe("新闻英文 · 不限子库"));

    fireEvent.change(screen.getByLabelText("向助手提问"), { target: { value: "现在几次" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("20 次", {}, { timeout: 10_000 })).toBeTruthy();
    const scope = { corpus_id: "c1" };
    expect(calls.find((c) => c.path === "/agent/sessions/s1/messages")?.body).toEqual({ content: "现在几次", scope, context: { page: "assistant", label: "新闻英文 · 不限子库", scope } });
    expect([...document.querySelectorAll(".msg-range")].map((r) => r.textContent)).toEqual(["学习者英文 · 不限子库", "新闻英文 · 不限子库"]);
  });
});

describe("助手的回答", () => {
  const session = { id: "s1", project_id: P, owner_id: "u1", title: "水", scope: { corpus_id: "c1" }, state: "idle", created_at: "", updated_at: "2026-12-02T00:00:00Z", message_count: 4 };
  const said = (id: string, role: string, content: string, tool_calls: unknown[] = []) => ({ id, role, content, parts: [{ type: "text", text: content }], tool_calls, created_at: "", scope: { corpus_id: "c1" } });
  const found = (id: string, args: unknown) => ({ id, name: "corpus.search", args, state: "succeeded", result_summary: "命中 1224，句 161，文档 16（含译文条件）", result_ref: { kind: "search", id: `r${id}` }, duration_ms: 3 });
  const messages = [
    said("m1", "user", "food waste 怎么用"),
    said("m2", "assistant", "多作定语。", [found("t1", { query: "food waste", case_sensitive: true, sort: "left3", context: { unit: "word", size: 5 } }), found("t2", { query: "water", scope: { corpus_id: "c2" } })]),
    said("m3", "user", "環保呢"),
    said("m4", "assistant", "见于公文。", [{ id: "t3", name: "kb.save", args: {}, state: "needs_confirmation", result_summary: "", confirm: { title: "新建笔记「環保」", lines: ["# 環保 ## 用法 - 多见于**公文** - 1990 - 2000 年"] } }]),
  ];
  const api = (over: Record<string, unknown> = {}) =>
    mockShellApi({
      "/agent/health": { ok: true, model_id: "m" },
      "/agent/sessions": list(session),
      "/agent/sessions/s1": { ...session, messages },
      [`POST /projects/${P}/kb/notes`]: { id: "n1", title: "環保呢" },
      ...over,
    });

  it("引用的检索带着条件和范围打开，次数写法同检索页", async () => {
    vi.stubGlobal("innerWidth", 1600);
    api();
    renderApp(at("assistant/s1"));
    const links = await waitFor(() => {
      const l = [...document.querySelectorAll<HTMLAnchorElement>("#asst-rail a")];
      expect(l).toHaveLength(2);
      return l;
    }, { timeout: 10_000 });
    expect(links.map((a) => a.textContent)).toEqual(Array(2).fill("1,224 次 · 16 篇（含译文条件）"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([at("search?q=food+waste&cs=1&corpus=c1&sort=left3"), at("search?q=water&corpus=c2")]);
    vi.unstubAllGlobals();
  });

  it("引用的抽样带着实际用的种子打开，列出的是回答里的那一批", async () => {
    vi.stubGlobal("innerWidth", 1600);
    const call = found("t1", { query: "water", sort: "random", sample: { size: 100 } });
    const order = { sort: "random", sort_mode: "freq", seed: 0, sample: { size: 100, seed: 81723 } };
    const answer = said("m2", "assistant", "见下。", [{ ...call, result_ref: { ...call.result_ref, order } }]);
    api({ "/agent/sessions/s1": { ...session, messages: [messages[0], answer] } });
    renderApp(at("assistant/s1"));
    const link = await waitFor(() => {
      const a = document.querySelector("#asst-rail a");
      expect(a).not.toBeNull();
      return a!;
    }, { timeout: 10_000 });
    const to = new URL(link.getAttribute("href")!, "http://x").searchParams;
    expect([to.get("sort"), to.get("seed"), to.get("sample")]).toEqual(["random", "0", "100,81723"]);
    vi.unstubAllGlobals();
  });

  it("存成笔记用这条回答的提问作标题，确认卡的预览没有 Markdown 记号", async () => {
    const calls = api();
    renderApp(at("assistant/s1"));
    expect((await screen.findByText(/多见于公文/, {}, { timeout: 10_000 })).textContent).toBe("環保 用法 多见于公文 1990 – 2000 年");
    const notes = screen.getAllByRole("button", { name: "笔记" });
    fireEvent.click(notes.at(-1)!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "保存为新笔记" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.path.includes("/kb/"))?.body).toMatchObject({ title: "環保呢" }));
  });

  it("抽屉里的对话已删除时，直接是一个新对话", async () => {
    localStorage.setItem(`drawer-session:${P}`, JSON.stringify("gone"));
    api({ "/agent/sessions/gone": failed("会话不存在", 404) });
    renderApp(at("overview"));
    fireEvent.click(await screen.findByRole("button", { name: /助手/ }, { timeout: 10_000 }));
    await waitFor(() => expect(localStorage.getItem(`drawer-session:${P}`)).toBe("null"));
    await waitFor(() => expect(document.querySelector(".asst-drawer .chat")).not.toBeNull());
    expect(document.querySelector(".asst-drawer")!.textContent).not.toContain("会话不存在");
  });
});

describe("示例访客，向量服务在远程", () => {
  it("资料只能按字面检索，检索页的语义置灰", async () => {
    const calls = mockShellApi({
      "/auth/me": { id: "d1", email: "demo@example.edu", display_name: "访客", is_admin: false, is_demo: true },
      "/demo": { open: true, project: { id: P, name: "新闻语言" }, sessions: [] },
      "/system/info": { version: "1", model: { configured: true, host: "m", model_id: "m" }, embed: { mode: "remote", host: "e", model: "e", ready: true } },
      [`/projects/${P}/kb/search`]: { items: [], terms: [] },
    });
    const page = renderApp(at("knowledge"));
    const mode = (name: string) => screen.findByRole("tab", { name }, { timeout: 10_000 }) as Promise<HTMLButtonElement>;
    await waitFor(async () => expect((await mode("综合")).disabled).toBe(true), { timeout: 10_000 });
    expect([(await mode("按意思")).disabled, (await mode("按意思")).title]).toEqual([true, "示例中不可用"]);
    expect((await mode("按字面")).getAttribute("aria-selected")).toBe("true");
    const box = screen.getByPlaceholderText("检索文献、术语、规范、笔记");
    fireEvent.change(box, { target: { value: "归化" } });
    fireEvent.click(within(box.closest("form")!).getByRole("button", { name: "检索" }));
    expect(await screen.findByText("没有匹配的资料")).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith("/kb/search"))?.body).toMatchObject({ q: "归化", mode: "keyword" });

    page.unmount();
    renderApp(at("search"));
    await waitFor(async () => expect((await mode("语义")).disabled).toBe(true), { timeout: 10_000 });
    expect((await mode("语义")).title).toBe("示例中不可用");
  });
});

vi.setConfig({ testTimeout: 30_000 });

describe("例句与对比表", () => {
  it("搭配词与条件词一样有底色，按词元找的不知道词形", () => {
    const near = { word: "food", window_left: 5, window_right: 5 };
    expect(conditionTerms([{ op: "+", text: "plan|idea/n" }], { ...near, unit: "word" })).toEqual(["plan", "idea", "food"]);
    expect(conditionTerms(undefined, { ...near, unit: "lemma" })).toEqual([]);
  });

  it("检索和统计读取失败时不说修改没有保存", async () => {
    const down = (path: string) => errorFromResponse(new Response("", { status: 502 }), "POST", path);
    expect((await down("/search")).message).toBe("服务暂时不可用，请稍后重试");
    expect((await down("/stats/compare")).message).toBe("服务暂时不可用，请稍后重试");
    expect((await down("/corpora")).message).toBe("服务暂时不可用，本次修改未保存，请重试");
  });

  it("内容过大时写服务器给的上限，网关拦下的写 500 MB", async () => {
    const refused = (body: string) => errorFromResponse(new Response(body, { status: 413 }), "POST", "/kb/documents");
    expect((await refused('{"error":{"code":"TOO_LARGE","message":"论文.pdf 超过 50 MB"}}')).message).toBe("论文.pdf 超过 50 MB");
    expect((await refused("<html>413</html>")).message).toBe("文件超过 500 MB");
  });

  it("对比表不重复查询式和唯一的范围", () => {
    const columns = ["label", "scope", "query", "hits"].map((key) => ({ key, label: key, type: key === "hits" ? "number" : "string" }));
    const table = (...rows: [label: string, scope: string, query: string][]) =>
      shownColumns({ method: "compare", params: {}, columns, rows: rows.map(([label, scope, query]) => ({ key: label, values: { label, scope, query, hits: 1 } })) } as unknown as StatResult).map((c) => c.key);
    expect(table(["energy", "甲", "energy"], ["policy", "甲", "policy"])).toEqual(["label", "hits"]);
    expect(table(["早期", "甲", "energy"], ["晚期", "乙", "energy"])).toEqual(["label", "scope", "query", "hits"]);
  });
});
