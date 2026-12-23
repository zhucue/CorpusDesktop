import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TOOL_INVALIDATES, TOOL_VIEW } from "../src/components/global/tools";
import { resultName, resultRange } from "../src/features/results/name";
import { resetScopeStore } from "../src/lib/scope";
import { at, corpus, failed, job, mockShellApi, P, renderApp, savedItem } from "./shellMock";

// contracts/p16.md 4.2, 4.5, 4.7, 4.8, 4.9, 第七节

const where = () => screen.getByTestId("where").textContent;
const list = (...items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 50 });
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const enabled = (b: HTMLElement) => !(b as HTMLButtonElement).disabled;
const rows = (el: HTMLElement) => [...el.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((d) => d.textContent));

const stat = (over: Record<string, unknown> = {}) => ({
  id: "s9", project_id: P, name: null, method: "collocations", params: { window_left: 5, window_right: 4, search: { definition: { query: "water", scope: { corpus_id: "c1" } } } },
  scope: { name: "新闻英文", corpus_id: "c1", subcorpus_id: null }, index_version: "v1", totals: {}, created_by: "u1", created_by_name: "周敏", origin: "agent", summary: "12 个搭配词",
  actions: ["save", "delete"], created_at: "2026-12-01T00:00:00Z", columns: [], row_count: 12, outdated: false, ...over,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetScopeStore();
});

describe("最近结果", () => {
  it("没起名的结果按参数写名字", () => {
    expect(resultName(stat() as never)).toBe("搭配 · water · 左 5 右 4");
    expect(resultName(stat({ method: "ngrams", params: { n: 3 } }) as never)).toBe("n-gram · 3 词");
    expect(resultName(stat({ method: "distribution", params: { query: "能源", by: "meta:year" } }) as never)).toBe("分布 · 能源 · 按年份");
  });

  it("窗口条件写进名称，临时筛选写进范围；各项、参照各写各的", () => {
    const collocate = { word: "we", window_left: 5, window_right: 5, unit: "word", pos: null };
    const search = (filter?: object, more = {}) => ({ definition: { query: "water", scope: { corpus_id: "c1", ...(filter && { filter }) }, ...more } });
    const texts = (over: Record<string, unknown>) => {
      const s = stat(over) as never;
      return [resultName(s), resultRange(s)];
    };
    const years = { year: { gte: 2021, lte: 2023 }, grade: ["大一", "大二"] };
    expect(texts({ method: "distribution", params: { by: "meta:date", search: search(years, { collocate }) } })).toEqual(["分布 · water · 左 1–5、右 1–5 含 we · 按日期", "新闻英文（年份 2021–2023 · 年级 大一、大二）"]);
    expect(texts({ method: "frequency", params: { unit: "word", scope: { corpus_id: "c1", filter: { year: 2021 } } } })).toEqual(["频次 · 词形", "新闻英文（年份 2021）"]);
    expect(texts({ method: "keywords", params: { target: { corpus_id: "c1", filter: { year: 2021 } }, reference: { corpus_id: "c2", name: "报刊", filter: { year: 2020 } } } })).toEqual([
      "关键词 · 对 报刊（年份 2020）",
      "新闻英文（年份 2021）",
    ]);
    expect(texts({ method: "compare", params: { item_scopes: ["新闻英文", "新闻英文"], items: [{ label: "water", search: search({ year: 2021 }) }, { label: "water", search: search({ year: 2022 }, { collocate }) }] } })).toEqual([
      "对比 · water / water · 左 1–5、右 1–5 含 we",
      "新闻英文（年份 2021） / 新闻英文（年份 2022）",
    ]);
  });

  it("对比写清比的是哪几个查询；同一个查询写标签或范围", () => {
    const item = (query: string, label = "") => ({ label, search: { definition: { query, scope: { corpus_id: "c1" } } } });
    const compare = (...items: unknown[]) => resultName(stat({ method: "compare", params: { items } }) as never);
    expect(compare(item("waste"), item("recycling"))).toBe("对比 · waste / recycling");
    expect(compare(item("waste", "英式"), item("waste", "美式"))).toBe("对比 · waste · 英式 / 美式");
    expect(compare(item("waste", "waste · 甲"), item("waste", "waste · 乙"))).toBe("对比 · waste · 甲 / 乙");
  });

  it("列出全部成员的结果；保存时先填好名字，改成“改名”；删除先确认", async () => {
    const items = [stat(), stat({ id: "s8", name: "水 搭配", created_by_name: "林青", origin: "search", actions: [] })];
    const calls = mockShellApi({ [`GET /projects/${P}/stats`]: () => list(...items), "PATCH /stats/s9": () => ((items[0].name = "水的搭配" as never), items[0]) });
    renderApp(at("results"));
    const name = await screen.findByRole("link", { name: "搭配 · water · 左 5 右 4" });
    expect(name.getAttribute("href")).toBe(at("stats?stat=s9"));
    const table = name.closest("table")!;
    // the first cell ticks the row for 用桌面助手运行 (contracts/p13-3.md 6.2), the second is the time
    expect(screen.getByRole("checkbox", { name: "选择「水 搭配」" })).toBeTruthy();
    expect(rows(table).map((r) => r.slice(2, 7))).toEqual([
      ["搭配 · water · 左 5 右 4", "新闻英文", "12 个搭配词", "周敏", "助手"],
      ["水 搭配", "新闻英文", "12 个搭配词", "林青", "检索页分析"],
    ]);
    // 别人的结果没有操作
    expect(screen.queryByRole("button", { name: /「水 搭配」/ })).toBeNull();

    fireEvent.click(await button("保存「搭配 · water · 左 5 右 4」"));
    const dialog = await screen.findByRole("dialog", { name: "保存" });
    const field = within(dialog).getByRole("textbox", { name: "名称" }) as HTMLInputElement;
    expect(field.value).toBe("搭配 · water · 左 5 右 4");
    fireEvent.change(field, { target: { value: "水的搭配" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls).toContainEqual({ method: "PATCH", path: "/stats/s9", body: { name: "水的搭配" } }));
    expect(await button("改名「水的搭配」")).toBeTruthy();

    fireEvent.click(await button("删除「水的搭配」"));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(await button(/^删\s*除$/));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/stats/s9")).toBe(true));
  });

  it("没完成的统计排在表的上面，失败的写原因并能重试", async () => {
    const now = new Date().toISOString();
    const calls = mockShellApi({
      [`/projects/${P}/jobs`]: list(
        job(),
        job({ id: "j2", state: "failed", summary: "频次 · 新闻英文", error: { code: "JOB_FAILED", message: "统计任务中断" }, finished_at: now }),
        job({ id: "j3", state: "failed", summary: "两天前的", finished_at: "2026-12-01T00:00:00Z" }),
        job({ id: "j4", kind: "import", summary: "导入的" }),
      ),
    });
    renderApp(at("results"));
    const open = await screen.findByRole("region", { name: "没完成的统计" });
    expect(open.textContent).toContain("搭配 · 新闻英文");
    expect(open.textContent).toContain("统计任务中断");
    expect(open.textContent).not.toMatch(/两天前的|导入的/);
    fireEvent.click(within(open).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/jobs/j2/retry")).toBe(true));
  });

  it("“保存的”页签列出检索与统计；读取失败时整表一条错误，重试后列出", async () => {
    let fail = true;
    const items = [savedItem("s1", "work 搭配", "stat", "820 个搭配词"), { ...savedItem("q1", "work 用例", "query", "12 次 · 9 句"), actions: ["save", "delete"] }];
    const calls = mockShellApi({ [`/projects/${P}/saved`]: () => (fail ? failed("读取失败")() : list(...items)), "PATCH /queries/q1": {} });
    renderApp(at("results?tab=saved"));
    const main = await screen.findByRole("main");
    const error = await within(main).findByRole("alert");
    fail = false;
    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    const query = await within(main).findByRole("link", { name: "work 用例" });
    expect(query.getAttribute("href")).toBe(at("search?saved=q1"));
    expect(within(main).getByRole("link", { name: "work 搭配" }).getAttribute("href")).toBe(at("stats?stat=s1"));
    fireEvent.click(await button("改名「work 用例」"));
    const dialog = await screen.findByRole("dialog", { name: "改名" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "新名字" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls).toContainEqual({ method: "PATCH", path: "/queries/q1", body: { name: "新名字" } }));
  });
});

describe("课题设置", () => {
  it("五个页签，成员看不到审计；词表可以上传", async () => {
    mockShellApi({ "/vocab-lists": [] }, { role: "editor" });
    renderApp(at("settings?tab=wordlists"));
    const tabs = await screen.findByRole("tablist", { name: "课题设置" });
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["课题", "成员", "停用词表", "词表"]);
    expect(await screen.findByText("上传词表")).toBeTruthy();
  });

  it("成员按钮打开成员页签，负责人能加人", async () => {
    const calls = mockShellApi({ "/users": list({ id: "u9", email: "new@example.edu" }), [`PUT /projects/${P}/members/u9`]: { user_id: "u9", email: "new@example.edu", role: "viewer" } });
    renderApp(at("overview"));
    fireEvent.click(await screen.findByRole("link", { name: /成员/ }));
    await waitFor(() => expect(where()).toBe(at("settings?tab=members")));
    fireEvent.change(await screen.findByPlaceholderText("邮箱"), { target: { value: "new@example.edu" } });
    fireEvent.click(await button(/添\s*加/));
    await waitFor(() => expect(calls).toContainEqual({ method: "PUT", path: `/projects/${P}/members/u9`, body: { role: "viewer" } }));
  });
});

describe("账号与管理后台", () => {
  it("从课题打开，返回课题回到原来的页面；两个分区互相切换后也一样", async () => {
    mockShellApi({ "/system/info": { version: "1.0.0", model: { configured: false }, embed: { mode: "local" } } });
    renderApp(at("results?tab=saved"));
    fireEvent.click(await button("周敏"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "账号" }));
    expect(await screen.findByRole("heading", { level: 1, name: "账号" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "数据与隐私" }));
    await waitFor(() => expect(where()).toBe("/account/privacy"));
    fireEvent.click(await screen.findByRole("link", { name: "返回课题" }));
    await waitFor(() => expect(where()).toBe(at("results?tab=saved")));
  });

  it("没有课题的管理员也能打开管理后台；返回课题去引导", async () => {
    mockShellApi({ "/projects": list() }, { is_admin: true });
    renderApp("/admin/usage");
    const nav = await screen.findByRole("navigation", { name: "管理后台" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["用户", "课题", "任务", "用量", "审计", "反馈", "系统", "内置语料"]);
    expect(within(nav).getByRole("link", { name: "用量" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("link", { name: "返回课题" }));
    await waitFor(() => expect(where()).toBe("/onboarding"));
  });

  it("内置语料：新建时不带课题，失败的写原因并能重试", async () => {
    const calls = mockShellApi(
      {
        "GET /corpora": list(corpus({ id: "b1", project_id: null, name: "新闻", status: "failed", actions: ["retry"] }), corpus({ id: "b2", project_id: null, name: "百科" })),
        "POST /corpora": { ...corpus({ id: "b3", project_id: null, name: "口语" }) },
        "/jobs": list(job({ id: "j5", project_id: null, corpus_id: "b2", kind: "index", progress: { done: 30, total: 60, message: null } })),
      },
      { is_admin: true },
    );
    renderApp("/admin/corpora");
    const card = await screen.findByRole("region", { name: "内置语料" });
    const news = (await within(card).findByText("新闻")).closest("tr")!;
    expect(news.textContent).toContain("失败");
    expect(within(card).getByText("百科").closest("tr")!.textContent).toMatch(/建索引.*30/);
    fireEvent.click(within(news).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/corpora/b1/retry")).toBe(true));
    const cancel = within(within(card).getByText("百科").closest("tr")!).getByRole("button", { name: "取消" });
    await waitFor(() => expect(enabled(cancel)).toBe(true));
    fireEvent.click(cancel);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/jobs/j5/cancel")).toBe(true));
    fireEvent.click(within(card).getByRole("button", { name: "新建内置语料" }));
    const dialog = await screen.findByRole("dialog", { name: "新建内置语料" });
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "口语" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /新\s*建/ }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.path === "/corpora")?.body).toMatchObject({ name: "口语", language: "zh" }));
    expect((calls.find((c) => c.method === "POST" && c.path === "/corpora")?.body as object) ?? {}).not.toHaveProperty("project_id");
  });
});

describe("引导", () => {
  const none = { "/projects": list() };

  it("建课题：名称空时不能新建，跳过只说明原因；建好后到选语料", async () => {
    const calls = mockShellApi({ "GET /projects": list(), "POST /projects": { id: "p9", name: "翻译研究", role: "owner" } });
    renderApp("/");
    await waitFor(() => expect(where()).toBe("/onboarding"));
    expect((await screen.findByRole("list", { name: "引导步骤" })).textContent).toBe("1建课题2选语料3第一次检索");
    const go = await button("新建");
    expect(enabled(go)).toBe(false);
    fireEvent.click(await button("跳过此步"));
    expect(screen.getByText("没有课题不能使用其他功能")).toBeTruthy();
    expect(where()).toBe("/onboarding");
    fireEvent.change(screen.getByRole("textbox", { name: /名称/ }), { target: { value: "翻译研究" } });
    fireEvent.submit(document.getElementById("ob-project")!);
    await waitFor(() => expect(where()).toBe("/onboarding?project=p9&step=2"));
    expect(calls).toContainEqual({ method: "POST", path: "/projects", body: { name: "翻译研究" } });
  });

  it("选语料：一次点选内置语料，选了才能下一步；没导入完的写进度", async () => {
    mockShellApi({
      ...none,
      "/corpora": list(corpus({ id: "b1", project_id: null, name: "新闻" }), corpus({ id: "b2", project_id: null, name: "没建好", status: "importing" }), corpus({ id: "c5", name: "我的文件", status: "importing" })),
      [`/projects/${P}/jobs`]: list(job({ kind: "import", corpus_id: "c5", progress: { done: 3, total: 10, message: null } })),
    });
    renderApp(`/onboarding?project=${P}&step=2`);
    const options = await screen.findByRole("radiogroup", { name: "语料" });
    expect(within(options).getAllByRole("radio").map((o) => o.querySelector("b")!.textContent)).toEqual(["我的文件", "新闻"]);
    const next = await button("下一步");
    expect(enabled(next)).toBe(false);
    expect((await screen.findByRole("group", { name: "导入「我的文件」" })).textContent).toMatch(/导入3 \/ 10建索引等待/);
    fireEvent.click(within(options).getByRole("radio", { name: /我的文件/ }));
    expect(enabled(next)).toBe(false);
    fireEvent.click(within(options).getByRole("radio", { name: /新闻/ }));
    expect(enabled(next)).toBe(true);
    fireEvent.click(next);
    await waitFor(() => expect(where()).toBe(`/onboarding?project=${P}&step=3`));
  });

  const hit = (i: number) => ({ hit_id: `h${i}`, document_id: "d1", document_title: "文一", sentence_index: i, left: "we ", match: "translate", right: " it", start_cp: 3, end_cp: 12, text_map: null, context: "" });
  const found = { search_id: "x", items: [1, 2, 3, 4, 5].map(hit), counts: { hits: 41, sentences: 40, documents: 3, complete: true }, page: 1, page_size: 5 };
  const step3 = (over: Record<string, unknown> = {}) => {
    localStorage.setItem(`scope:${P}`, JSON.stringify({ corpus_id: "c1" }));
    const calls = mockShellApi({ ...none, "/search": found, "/search/parse": { ok: true, anchor: "translate/v", conditions: [], tokens: [], error: null }, "/agent/health": { ok: true }, ...over });
    renderApp(`/onboarding?project=${P}&step=3`);
    return calls;
  };
  const search = async () => {
    const box = screen.getByRole("textbox", { name: "查询式" }) as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("take/v +place"));
    fireEvent.submit(box.closest("form")!);
    await button("进入课题");
  };

  it("第一次检索：填好查询式，出命中数和前 5 行，进入课题到概览", async () => {
    // the count shows at once instead of counting up
    const media = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ ...media(q), matches: q.includes("reduced-motion") }));
    const calls = step3();
    await screen.findByRole("textbox", { name: "查询式" });
    expect(screen.queryByRole("button", { name: "进入课题" })).toBeNull();
    await search();
    expect(calls.filter((c) => c.path === "/search").at(-1)?.body).toMatchObject({ query: "take/v +place", scope: { corpus_id: "c1" }, page_size: 5 });
    await waitFor(() => expect(document.body.textContent).toMatch(/命中41次句40句/));
    expect(document.querySelectorAll(".ob-card .card mark, .ob-card .card .hit, .ob-card .card tr").length).toBeGreaterThanOrEqual(5);
    fireEvent.click(screen.getByRole("button", { name: "进入课题" }));
    await waitFor(() => expect(where()).toBe(at("overview")));
  });

  it("问助手：到检索页，助手开着，问题已填好；助手不可用时没有这个按钮", async () => {
    step3();
    await screen.findByRole("textbox", { name: "查询式" });
    await search();
    fireEvent.click(await button("问助手"));
    await waitFor(() => expect(where()).toMatch(/^\/p\/p1\/search\?q=take%2Fv/));
    const asked = await screen.findByDisplayValue("List the 10 most frequent verbs in this corpus.", undefined, { timeout: 5000 });
    expect(asked.tagName).toBe("TEXTAREA");
  });

  it("依次试示例，填第一个有命中的；都没有命中时留空，检索不能点", async () => {
    const none0 = { ...found, items: [], counts: { hits: 0, sentences: 0, documents: 0, complete: true } };
    let n = 0;
    const calls = step3({ "/search": () => (++n === 2 ? found : none0) });
    const box = (await screen.findByRole("textbox", { name: "查询式" })) as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe("language"));
    expect(calls.filter((c) => c.path === "/search").map((c) => (c.body as { query: string }).query)).toEqual(["take/v +place", "language"]);
    cleanup();
    step3({ "/search": none0 });
    await screen.findByPlaceholderText("输入语料里有的一个词");
    expect(enabled(await button("检索"))).toBe(false);
  });

  it.each([
    ["法语", "fr", "langue/n", "de"],
    ["德语", "de", "Sprache/n", "und"],
    ["日语", "ja", "言語/n", "の"],
  ])("%s语料只试自己语言的示例", async (_, language, first, second) => {
    let n = 0;
    const calls = step3({ "/corpora": list(corpus({ language })), "/search": () => (++n === 2 ? found : { ...found, items: [], counts: { hits: 0, sentences: 0, documents: 0, complete: true } }) });
    const box = (await screen.findByRole("textbox", { name: "查询式" })) as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe(second));
    expect(calls.filter((c) => c.path === "/search").map((c) => (c.body as { query: string }).query)).toEqual([first, second]);
  });

  it("没有选语料就跳到第三步时，检索不能点；跳过到概览", async () => {
    mockShellApi(none);
    renderApp(`/onboarding?project=${P}&step=3`);
    const go = await button("检索");
    expect(enabled(go)).toBe(false);
    fireEvent.click(await button("跳过此步"));
    await waitFor(() => expect(where()).toBe(at("overview")));
  });
});

describe("旧地址", () => {
  it.each([
    ["/", at("overview")],
    [`/p/${P}`, at("overview")],
    ["/onboarding", at("overview")],
    [`/onboarding?project=${P}`, at("overview")],
    [at("settings?tab=account"), "/account"],
    [at("settings?tab=privacy"), "/account/privacy"],
    [at("settings?tab=users"), "/admin/users"],
    [at("settings?tab=admin"), "/admin/users"],
    [at("settings?tab=admin&admin=audit"), "/admin/audit"],
    ["/admin", "/admin/users"],
  ])("%s 转到 %s，不留历史", async (from, to) => {
    mockShellApi({}, { is_admin: true });
    renderApp(from);
    await waitFor(() => expect(where()).toBe(to));
    act(() => screen.getByTestId("back").click());
    await waitFor(() => expect(where()).toBe("/password"));
  });

  it("不是管理员打开 /admin/* 回到自己的课题", async () => {
    mockShellApi();
    renderApp("/admin/users");
    await waitFor(() => expect(where()).toBe(at("overview")));
  });

  it("示例访客落在概览，不进设置、账号和管理后台", async () => {
    mockShellApi({
      "/auth/me": { id: "d1", email: "demo@example.edu", display_name: "访客", is_admin: false, is_demo: true },
      "/demo": { open: true, project_id: P, project_name: "新闻语言", signup_hint: "" },
      "/demo/session": { id: "d1", is_demo: true },
    });
    const { unmount } = renderApp("/demo");
    await waitFor(() => expect(where()).toBe(at("overview")));
    unmount();
    for (const path of ["/account", "/admin/users", at("settings")]) {
      const page = renderApp(path);
      await waitFor(() => expect(where()).toBe(at("overview")));
      page.unmount();
    }
  });
});

describe("失去课题", () => {
  it("新建课题打开对话框，其他课题进概览", async () => {
    mockShellApi({ [`/projects/${P}`]: failed("课题不存在", 404) });
    renderApp(at("overview"));
    expect((await screen.findByRole("link", { name: /翻译练习/ })).getAttribute("href")).toBe("/p/p2/overview");
    fireEvent.click(await button("新建课题"));
    expect(await screen.findByRole("dialog", { name: "新建课题" })).toBeTruthy();
    expect(where()).toBe(at("overview"));
  });
});

describe("助手的工具名称表", () => {
  it("每个工具都有名称；保存检索和统计后，左栏与概览的列表跟着更新", async () => {
    const fs = (await import("node:fs" as string)) as { readFileSync: (path: string, encoding: "utf8") => string };
    const listed = [...fs.readFileSync("../../services/agent/src/tools.ts", "utf8").matchAll(/^ {6}name: '([a-z_]+\.[a-z_]+)'/gm)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(40);
    expect(listed.filter((t) => !TOOL_VIEW[t])).toEqual([]);
    // 摘录 was 证据篮: conversations of before show its tools by their old names (contracts/p17.md 五)
    expect(Object.keys(TOOL_VIEW).filter((t) => !listed.includes(t))).toEqual(["evidence.add", "evidence.list"]);
    for (const t of ["queries.save", "stats.save"]) expect(TOOL_INVALIDATES[t]).toContainEqual(["saved"]);
  });
});

vi.setConfig({ testTimeout: 30_000 });
