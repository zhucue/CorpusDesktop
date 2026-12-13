import { onlineManager } from "@tanstack/react-query";
import { createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Doc } from "../src/api";
import { fieldNameProblem, planPaste, readCells, readPasted } from "../src/features/corpora/documents/paste";
import samples from "../../../tests/fixtures/p19/api.json";
import { at, corpus, mockShellApi, renderApp } from "./shellMock";

/* 文档表页 (contracts/p19.md §2.2, §2.3) */

const SLOW = 20_000;
const doc = (n: number, metadata: Record<string, unknown>, title = `news_00${n}`): Doc => ({ ...(samples.documents.response.items[0] as Doc), id: `d${n}`, corpus_id: "c1", title, metadata: { idx: n, ...metadata }, sentences: 2, tokens: 100 + n });
const DOCS = () => [doc(1, { year: 1990, genre: "新闻" }), doc(2, { year: 1991 }), doc(3, { genre: "小说" }), doc(4, { year: 1993, genre: "新闻" })];

type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | undefined };

/** The documents of corpus c1 as the server keeps them, on top of the project of the shell tests. */
function server({ docs = DOCS(), role = "owner", admin = false, own = true, state = {} }: { docs?: Doc[]; role?: string; admin?: boolean; own?: boolean; state?: Record<string, unknown> } = {}) {
  const c = corpus({ project_id: own ? "p1" : null, stats: { documents: docs.length, sentences: 8, tokens: 410 }, ...state });
  mockShellApi({ "/corpora": { items: [c], total: 1 }, "/corpora/c1": c, "/corpora/c1/semantic-index": { status: "none", can_build: false, sentences: 8, languages: ["en"] } }, { role, is_admin: admin });
  const shell = vi.mocked(fetch).getMockImplementation()!;
  const calls: Call[] = [];
  const subs: Record<string, unknown>[] = [];
  // digits are stored as a number, as on import
  const stored = (v: unknown) => (typeof v === "string" && /^(0|[1-9]\d*)$/.test(v) ? Number(v) : v);
  const json = (v: unknown, status = 200) => new Response(v === undefined ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  const meets = (d: Doc, filter: Record<string, unknown>, q: string) =>
    d.title.includes(q) &&
    Object.entries(filter).every(([k, want]) => {
      const v = d.metadata[k] ?? null;
      if (Array.isArray(want)) return want.includes(v);
      const { gte = -Infinity, lte = Infinity } = want as { gte?: number; lte?: number };
      return typeof v === "number" && v >= gte && v <= lte;
    });
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    const path = url.pathname.replace("/api", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (path.startsWith("/corpora/c1") || path.endsWith("/subcorpora")) calls.push({ method, path, query: url.searchParams, body });
    if (path === "/corpora/c1/metadata-fields") {
      const names = [...new Set(docs.flatMap((d) => Object.keys(d.metadata)))].sort();
      return json(
        names.map((field) => {
          const values = [...new Set(docs.map((d) => d.metadata[field]).filter((v) => v != null))];
          return { field, type: values.every((v) => typeof v === "number") ? "number" : "string", values };
        }),
      );
    }
    if (path === "/corpora/c1/documents" && method === "GET") {
      const found = docs.filter((d) => meets(d, JSON.parse(url.searchParams.get("filter") ?? "{}"), url.searchParams.get("q") ?? ""));
      const size = Number(url.searchParams.get("page_size") ?? 50);
      const from = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
      return json({ items: found.slice(from, from + size), total: found.length, words: found.reduce((n, d) => n + d.tokens!, 0) });
    }
    if (path === "/corpora/c1/documents" && method === "PATCH") {
      const values = new Map<string, unknown>(body.values ?? docs.filter((d) => (body.document_ids ? body.document_ids.includes(d.id) : meets(d, body.filter, body.q ?? ""))).map((d) => [d.id, body.value]));
      const result = { updated: values.size, overwrites: docs.filter((d) => values.has(d.id) && d.metadata[body.field] != null && d.metadata[body.field] !== values.get(d.id)).length };
      if (!body.dry_run) docs = docs.map((d) => (values.has(d.id) ? { ...d, metadata: { ...d.metadata, [body.field]: values.get(d.id) } } : d));
      return json(result);
    }
    const one = docs.find((d) => path === `/corpora/c1/documents/${d.id}`);
    if (one && method === "PATCH") {
      const next = { ...one, title: body.title ?? one.title, metadata: { ...one.metadata, ...Object.fromEntries(Object.entries(body.set ?? {}).map(([k, v]) => [k, stored(v)])) } };
      docs = docs.map((d) => (d === one ? next : d));
      return json(next);
    }
    if (one && method === "GET") return json({ ...one, prev: null, next: null });
    if (one && method === "DELETE") {
      docs = docs.filter((d) => d !== one);
      return json(undefined, 204);
    }
    if (path.endsWith("/delete-impact")) return json({ layers: [], human_annotations: 0, evidence: 0, kb_refs: 0 });
    if (path.endsWith("/sentences")) return json({ items: [{ idx: 0, start_cp: 0, end_cp: 16, paragraph: true, text: "The council met.", aligned: [] }], total: 1 });
    if (path.endsWith("/subcorpora")) {
      if (method === "POST") subs.push({ ...body, id: "sub1", project_id: "p1", created_at: "2026-12-01T00:00:00Z", stats: { documents: 2, sentences: 4, tokens: 205 } });
      return json(method === "POST" ? subs[0] : { items: subs, total: subs.length });
    }
    return shell(input, init);
  });
  /** An import ends: these documents come first. */
  const add = (more: Doc[]) => {
    docs = [...more, ...docs];
    Object.assign(c, { status: "ready", stats: { documents: docs.length, sentences: 8, tokens: 410 } });
  };
  return { add, calls, sent: (method: string, path = "/corpora/c1/documents") => calls.filter((c) => c.method === method && c.path === path).map((c) => c.body), docs: () => docs };
}

const PAGE = at("corpora/c1");
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const row = (n: number) => document.querySelector<HTMLElement>(`tr[data-row-key="d${n}"]`)!;
const cell = (n: number, name: string) => row(n).querySelector<HTMLElement>(`.et-cell[aria-label*="，${name}："]`)!;
const loaded = () => waitFor(() => expect(row(1)).toBeTruthy(), { timeout: 8000 });
const heads = () => [...document.querySelectorAll(".ant-table-header thead th")].map((th) => th.textContent);
const where = () => screen.getByTestId("where").textContent;
// by class and text: looking a role up in the whole page takes seconds here
const dialog = (name: string) =>
  waitFor(
    () => {
      const box = [...document.querySelectorAll<HTMLElement>(".ant-modal")].find((m) => m.querySelector(".ant-modal-title")?.textContent === name);
      expect(box).toBeTruthy();
      return box!;
    },
    { timeout: 8000 },
  );
const button = (name: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent!).replace(/(?<=^.)\s(?=.$)/, "") === name)!;
const header = () => document.querySelector<HTMLElement>(".ant-table-header")!;
const option = (title: string) => waitFor(() => {
  const found = document.querySelector<HTMLElement>(`.ant-select-item-option[title="${title}"]`);
  expect(found).toBeTruthy();
  return found!;
});
function paste(text: string) {
  const box = document.activeElement!;
  const event = createEvent.paste(box, { clipboardData: { getData: () => text } });
  fireEvent(box, event);
}

describe("粘贴的内容", () => {
  it("按表格软件的写法读格子：引号里的换行和制表符留在格内，末尾的换行不算一行", () => {
    expect(readCells('a\t1\r\n"两\n行"\t"他说""好"""\n\nb\t2\n')).toEqual([["a", "1"], ["两\n行", '他说"好"'], [""], ["b", "2"]]);
    expect(readCells('5" 屏\n6" 屏')).toEqual([['5" 屏'], ['6" 屏']]);
  });

  it("一列按行序，两列按标题；写着字段名的表头不算值", () => {
    expect(readPasted("年份\n1990\n\n1992\n", "year")).toEqual({ kind: "column", values: ["1990", "", "1992"] });
    expect(readPasted("year\n1990", "year")).toEqual({ kind: "column", values: ["1990"] });
    expect(readPasted("标题\t年份\nnews_001\t1990\t\t\nnews_002", "year")).toEqual({ kind: "titles", pairs: [["news_001", "1990"], ["news_002", ""]] });
  });

  it("读不成值的说明原因", () => {
    expect(readPasted("a\tb\tc", "year")).toEqual({ problem: "只能粘贴一列值，或标题和值两列" });
    expect(readPasted("年份\n", "year")).toEqual({ problem: "粘贴的内容里没有值" });
    expect(readPasted("1\n".repeat(5001), "year")).toEqual({ problem: "一次最多粘贴 5,000 行" });
  });

  it("一列往下填，多出的行计数", () => {
    const plan = planPaste({ kind: "column", values: ["1", "2", "3", "4", "5", "6"] }, DOCS());
    expect(plan.rows.map((r) => [r.doc.id, r.text])).toEqual([["d1", "1"], ["d2", "2"], ["d3", "3"], ["d4", "4"]]);
    expect(plan.left).toBe(2);
  });

  it("按标题：对不上的列出，重复的标题取最后一次，同名文档都填", () => {
    const docs = [...DOCS(), doc(5, {}, "news_001")];
    const plan = planPaste({ kind: "titles", pairs: [["news_002", "1"], ["无此文", "9"], ["news_001", "2"], ["news_002", "3"]] }, docs);
    expect(plan.rows.map((r) => [r.doc.id, r.text])).toEqual([["d2", "3"], ["d1", "2"], ["d5", "2"]]);
    expect(plan.unmatched).toEqual(["无此文"]);
    expect(plan.repeated).toEqual(["news_002"]);
  });

  it("新字段名不能为空、重复或用行号字段的名称", () => {
    const problem = (name: string) => fieldNameProblem(name, ["year", "genre"], DOCS());
    expect(problem("")).toBe("请填写字段名");
    expect(problem("idx")).toBe("「idx」与文档已有的行号字段重名，请换一个名称");
    expect(problem("index")).toBe("「index」是行号字段名，保存后不显示，请换一个名称");
    expect([problem("year"), problem("年份")]).toEqual(["字段「year」重复", "字段「年份」重复"]);
    expect(problem("来源")).toBeNull();
  });
});

describe("文档表页", () => {
  it("每个字段一列，行号字段不显示；改一格只发这一格，已改的行留在原处", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    expect(heads().filter(Boolean)).toEqual(["标题", "体裁", "年份", "句", "词"]);
    expect(document.querySelector(".doc-size")!.textContent).toBe("4 篇 · 410 词");
    const reads = s.sent("GET").length;
    const u = user();
    await u.click(cell(2, "年份"));
    await u.keyboard("1998{Enter}");
    await waitFor(() => expect(cell(2, "年份").textContent).toBe("1998"));
    expect(s.sent("PATCH", "/corpora/c1/documents/d2")).toEqual([{ set: { year: 1998 }, base: { year: 1991 } }]);
    expect(s.docs()[1].metadata).toEqual({ idx: 2, year: 1998 });
    expect(s.sent("GET")).toHaveLength(reads);
  }, SLOW);

  it("改标题用铅笔；标题是链接，带着筛选、排序和页码打开阅读页", async () => {
    const s = server();
    renderApp(`${PAGE}?${new URLSearchParams({ sort: "-title", size: "100" })}`);
    await loaded();
    const u = user();
    await u.click(row(1).querySelector(".et-pencil")!);
    await u.keyboard("头版{Enter}");
    await waitFor(() => expect(s.sent("PATCH", "/corpora/c1/documents/d1")).toEqual([{ title: "头版", base: { title: "news_001" } }]));
    const title = (await within(row(1)).findByText("头版")).closest("a")!;
    expect(title.getAttribute("href")).toBe(at("corpora/c1/documents/d1?sort=-title&size=100"));
    await u.click(title);
    expect(await screen.findByText("The council met.")).toBeTruthy();
    expect(where()).toBe(at("corpora/c1/documents/d1?sort=-title&size=100"));
  }, SLOW);

  it("加字段：与隐藏的行号字段重名时拒绝；加上后光标进首行，行号字段不动", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(button("添加字段", header()));
    const name = await screen.findByPlaceholderText("字段名");
    await u.click(name);
    await u.keyboard("idx{Enter}");
    expect(await screen.findByText("「idx」与文档已有的行号字段重名，请换一个名称")).toBeTruthy();
    expect(heads()).not.toContain("idx");
    await u.clear(name);
    await u.type(name, "note{Enter}");
    const box = await waitFor(() => {
      expect(document.activeElement!.getAttribute("aria-label")).toBe("note");
      return document.activeElement!;
    });
    expect(box.closest("tr")).toBe(row(1));
    await u.keyboard("99{Enter}");
    await waitFor(() => expect(s.sent("PATCH", "/corpora/c1/documents/d1")).toEqual([{ set: { note: "99" }, base: { note: null } }]));
    expect(s.docs()[0].metadata).toEqual({ idx: 1, year: 1990, genre: "新闻", note: 99 });
  }, SLOW);

  it("删除文档先确认", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(button("删除文档「news_003」", row(3)));
    const confirm = await dialog("删除文档「news_003」？");
    expect(s.docs()).toHaveLength(4);
    await waitFor(() => expect(button("删除", confirm).disabled).toBe(false));
    await u.click(button("删除", confirm));
    await waitFor(() => expect(row(3)).toBeNull());
    expect(document.querySelector(".doc-size")!.textContent).toBe("3 篇 · 307 词");
  }, SLOW);

  it("批量修改所选：先数出会覆盖几篇，再应用", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    for (const n of [1, 2]) await u.click(row(n).querySelector("input[type=checkbox]")!);
    await u.click(button("批量修改"));
    const box = within(await dialog("批量修改"));
    fireEvent.mouseDown(box.getByLabelText("字段", { selector: "input" }));
    await u.click(await option("体裁"));
    await u.type(box.getByLabelText("填入的值", { selector: "input" }), "评论");
    expect(await box.findByText("2 篇，其中 1 篇已有值，会被覆盖", {}, { timeout: 8000 })).toBeTruthy();
    await u.click(box.getByText("应用到 2 篇"));
    await waitFor(() => expect(cell(2, "体裁").textContent).toBe("评论"));
    const body = { field: "genre", value: "评论", document_ids: ["d1", "d2"] };
    expect(s.sent("PATCH")).toEqual([{ ...body, dry_run: true }, body]);
    expect(screen.queryByText("已选 2 篇")).toBeNull();
  }, SLOW);

  it("选中全部符合条件的：发筛选条件和标题，不发编号；数字字段只收数字", async () => {
    const docs = Array.from({ length: 60 }, (_, i) => doc(i + 1, { year: 1990, genre: "新闻" }));
    const s = server({ docs: [...docs, doc(99, { genre: "小说" }, "story")] });
    renderApp(`${PAGE}?q=news&filter=${encodeURIComponent('{"genre":["新闻"]}')}`);
    await loaded();
    const u = user();
    await u.click(header().querySelector("input[type=checkbox]")!);
    await u.click(button("选中全部 60 篇"));
    await u.click(button("批量修改"));
    const box = within(await dialog("批量修改"));
    fireEvent.mouseDown(box.getByLabelText("字段", { selector: "input" }));
    await u.click(await option("年份"));
    const value = box.getByLabelText("填入的值", { selector: "input" });
    await u.type(value, "约1998");
    expect(box.getByText("「年份」这一列都是数字，请填数字或清空")).toBeTruthy();
    await u.clear(value);
    await u.type(value, "1998");
    const apply = () => button("应用到 60 篇");
    await waitFor(() => expect(apply().disabled).toBe(false), { timeout: 8000 });
    await u.click(apply());
    const body = { field: "year", value: 1998, filter: { genre: ["新闻"] }, q: "news" };
    await waitFor(() => expect(s.sent("PATCH").at(-1)).toEqual(body));
    expect(s.docs().at(-1)!.metadata.year).toBeUndefined();
  }, SLOW);

  it("粘贴一列：对不上类型的先改正，空的不改", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(cell(2, "年份"));
    paste("1981\n\n约1983\n1984\n");
    const box = within(await dialog("粘贴到「年份」"));
    expect(await box.findByText("「年份」这一列都是数字，请改正或去掉标红的 1 行")).toBeTruthy();
    expect(box.getByText("从「news_002」起依次往下 3 篇")).toBeTruthy();
    expect(box.getByText("最后 1 行没有对应的文档")).toBeTruthy();
    const wrong = box.getByLabelText("「news_004」的新值");
    await u.clear(wrong);
    await u.type(wrong, "1983");
    await u.click(box.getByText("应用到 2 篇"));
    await waitFor(() => expect(cell(4, "年份").textContent).toBe("1983"));
    expect(s.sent("PATCH")).toEqual([{ field: "year", values: [["d4", 1983], ["d2", 1981]] }]);
    expect(s.docs()[2].metadata).toEqual({ idx: 3, genre: "小说" });
  }, SLOW);

  it("断网时点应用：立刻写出没有保存，可以再点", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(cell(1, "年份"));
    paste("1981\n1982\n1983");
    const box = await dialog("粘贴到「年份」");
    await within(box).findByText("应用到 3 篇");
    const online = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    onlineManager.setOnline(false);
    await u.click(within(box).getByText("应用到 3 篇"));
    expect((await within(box).findByRole("alert")).textContent).toContain("本次修改未保存");
    vi.mocked(fetch).mockImplementation(online);
    onlineManager.setOnline(true);
    await u.click(within(box).getByText("应用到 3 篇"));
    await waitFor(() => expect(s.sent("PATCH")).toHaveLength(1));
  }, SLOW);

  it("粘贴两列：按标题对应，列出对不上的标题", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(cell(1, "体裁"));
    paste("标题\t体裁\nnews_003\t评论\n无此文\t新闻\nnews_001\t报道");
    const box = within(await dialog("粘贴到「体裁」"));
    expect(await box.findByText("1 个标题没有对应的文档")).toBeTruthy();
    expect(box.getByText("无此文")).toBeTruthy();
    await u.click(box.getByText("应用到 2 篇"));
    await waitFor(() => expect(s.sent("PATCH")).toEqual([{ field: "genre", values: [["d3", "评论"], ["d1", "报道"]] }]));
  }, SLOW);

  it("标题列不接受成列粘贴", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    await user().click(row(1).querySelector(".et-pencil")!);
    paste("a\nb");
    expect(await screen.findByText("标题只能逐篇修改")).toBeTruthy();
    expect(s.sent("PATCH")).toEqual([]);
  }, SLOW);

  it("筛选后存为子库，去检索时范围已换成它", async () => {
    const s = server();
    renderApp(`${PAGE}?filter=${encodeURIComponent('{"year":{"gte":1990,"lte":1991}}')}`);
    await loaded();
    const u = user();
    expect(document.querySelector(".doc-size")!.textContent).toBe("2 篇 · 203 词");
    await u.click(button("存为子库"));
    const box = within(await dialog("存为子库"));
    expect(box.getByLabelText<HTMLInputElement>("名称").value).toBe("年份 1990–1991");
    expect(box.getByText("2 篇 · 203 词")).toBeTruthy();
    await u.click(button("保存", await dialog("存为子库")));
    const go = await screen.findByText("去检索");
    expect(s.sent("POST", "/projects/p1/subcorpora")).toEqual([{ name: "年份 1990–1991", corpus_id: "c1", filter: { year: { gte: 1990, lte: 1991 } } }]);
    await u.click(go);
    await waitFor(() => expect(where()).toMatch(/^\/p\/p1\/search/));
    expect(await screen.findByLabelText(/^切换子库.*年份 1990–1991/, {}, { timeout: 8000 })).toBeTruthy();
  }, SLOW);

  it("按标题筛出来的不能存为子库，说明原因；没有条件时不出现这个按钮", async () => {
    server();
    renderApp(`${PAGE}?q=news`);
    await loaded();
    const save = button("存为子库");
    expect(save.disabled).toBe(true);
    const u = user();
    await u.hover(save.closest(".tip-host")!);
    expect(await screen.findByText("“包含”条件不能存为子库")).toBeTruthy();
    await u.clear(screen.getByPlaceholderText("标题包含"));
    await waitFor(() => expect(button("存为子库")).toBeUndefined(), { timeout: 8000 });
  }, SLOW);
});

describe("语料的状态", () => {
  const failed = { status: "stale", error: "磁盘空间不足" };

  it("重建索引失败写原因，可重试；查看者只看到原因", async () => {
    const s = server({ state: failed });
    const { unmount } = renderApp(PAGE);
    await loaded();
    expect(document.querySelector(".doc-state")!.textContent).toContain("磁盘空间不足");
    await user().click(button("重试"));
    await waitFor(() => expect(s.sent("POST", "/corpora/c1/retry")).toHaveLength(1));
    unmount();
    server({ state: failed, role: "viewer" });
    renderApp(PAGE);
    await loaded();
    expect(document.querySelector(".doc-state")!.textContent).toContain("磁盘空间不足");
    expect(button("重试")).toBeUndefined();
  }, SLOW);

  it("导入中的空语料不说没有文档", async () => {
    server({ docs: [], state: { status: "importing" } });
    renderApp(PAGE);
    expect(await screen.findByText("导入完成后显示文档", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText("这个语料库还没有文档")).toBeNull();
  }, SLOW);

  it("导入完成时正在改一格：取消或存好之后才读新的文档", async () => {
    const s = server({ state: { status: "importing" } });
    renderApp(PAGE);
    await loaded();
    const u = user();
    await u.click(cell(2, "年份"));
    await u.keyboard("1999");
    const reads = s.calls.filter((x) => x.path === "/corpora/c1").length;
    s.add(Array.from({ length: 50 }, (_, i) => doc(i + 100, {}, `new_${i}`)));
    await waitFor(() => expect(s.calls.filter((x) => x.path === "/corpora/c1").length).toBeGreaterThan(reads), { timeout: 10_000 });
    await waitFor(() => expect(document.querySelector(".doc-state")).toBeNull());
    expect([(document.activeElement as HTMLInputElement).value, row(100)]).toEqual(["1999", null]);
    await u.keyboard("{Escape}");
    await waitFor(() => expect(row(100)).toBeTruthy(), { timeout: 8000 });
  }, 40_000);

  it("改过之后等重建时，在名称旁写更新中，表格不下移", async () => {
    server({ state: { status: "stale", updating: true, index_pending: true } });
    renderApp(PAGE);
    await loaded();
    expect(document.querySelector(".title-path")!.textContent).toContain("更新中");
    expect(document.querySelector(".doc-state")).toBeNull();
  }, SLOW);
});

describe("谁能改", () => {
  const controls = () => [row(1).querySelector(".et-pencil"), row(1).querySelector("input[type=checkbox]"), button("上传"), row(1).querySelector(".et-cell.can")].map(Boolean);

  it.each(["viewer", "annotator"])("%s 只能看", async (role) => {
    server({ role });
    renderApp(`${PAGE}?filter=${encodeURIComponent('{"year":{"gte":1990}}')}`);
    await loaded();
    expect(controls()).toEqual([false, false, false, false]);
    expect(heads().filter(Boolean)).toEqual(["标题", "体裁", "年份", "句", "词"]);
    expect(button("存为子库")).toBeUndefined();
  }, SLOW);

  it("课题里的内置语料只读，仍可存为子库", async () => {
    server({ own: false });
    renderApp(`${PAGE}?filter=${encodeURIComponent('{"year":{"gte":1990}}')}`);
    await loaded();
    expect(controls()).toEqual([false, false, false, false]);
    expect(button("存为子库").disabled).toBe(false);
  }, SLOW);

  it("管理后台里内置语料可改，没有存为子库；上传窗口就是这个语料库", async () => {
    server({ own: false, admin: true });
    renderApp(`/admin/corpora/c1?filter=${encodeURIComponent('{"year":{"gte":1990}}')}`);
    await loaded();
    expect(controls()).toEqual([true, true, true, true]);
    expect(button("存为子库")).toBeUndefined();
    await user().click(button("上传"));
    const box = await dialog("上传语料");
    await waitFor(() => expect(box.querySelector(".upload-target")?.textContent).toMatch(/^追加到「新闻英文」/));
  }, SLOW);
});

it("详情只有语料的情况，不再有文档和上传两页", async () => {
  server();
  renderApp(PAGE);
  await loaded();
  await user().click(button("详情"));
  const drawer = await waitFor(() => {
    const d = document.querySelector<HTMLElement>(".ant-drawer-content");
    expect(d?.textContent).toContain("语义索引");
    return d!;
  });
  expect(drawer.querySelector(".ant-tabs")).toBeNull();
  expect(drawer.textContent).not.toContain("news_001");
}, SLOW);
