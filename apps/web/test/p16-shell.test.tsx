import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageHeader } from "../src/components/shell/AppShell";
import { daysLeft } from "../src/components/shell/ProjectMenu";
import { clearWorkspace, rememberTool, workspaceHref } from "../src/components/shell/workspace";
import { useShell } from "../src/components/shell/shell";
import { useCorpora } from "../src/lib/data";
import { resetScopeStore } from "../src/lib/scope";
import { at, corpus, failed, job, layer, mockShellApi, P, renderShell, SAVED, savedItem } from "./shellMock";

// contracts/p16.md 3.1–3.4: sidebar, topbar, command palette

const where = () => screen.getByTestId("where").textContent;
const nav = () => screen.getByRole("navigation", { name: "分区" });
const width = (w: number) => Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetScopeStore();
  width(1440);
});

describe("左栏", () => {
  // 摘录 after 资料: contracts/p17.md 2.1
  it("分区带数量，默认展开检索与统计，列出保存的内容", async () => {
    mockShellApi();
    renderShell(at("overview"));
    await within(nav()).findByRole("link", { name: "work 搭配" });
    const rows = [...nav().querySelectorAll(".ni > a")].map((a) => a.textContent);
    await waitFor(() => expect([...nav().querySelectorAll(".ni > a")].map((a) => a.textContent)).toEqual(["概览", "语料1", "检索与统计", "标注1", "资料", "摘录"]));
    expect(rows).toHaveLength(6);
    expect(within(nav()).getByRole("link", { name: "概览" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav()).getByRole("link", { name: "work 搭配" }).getAttribute("href")).toBe(at("stats?stat=s1"));
    expect(within(nav()).getByRole("link", { name: "work 用例" }).getAttribute("href")).toBe(at("search?saved=q1"));
    // two saved items: no 全部 row
    expect(within(nav()).queryByRole("link", { name: /^全部/ })).toBeNull();
    expect(within(nav()).getByRole("link", { name: "最近结果" })).toBeTruthy();
  });

  it("保存多于 8 条时末尾有“全部”", async () => {
    const items = Array.from({ length: 8 }, (_, i) => savedItem(`s${i}`, `统计 ${i}`, "stat", "1 个"));
    mockShellApi({ [`/projects/${P}/saved`]: { items, total: 12, page: 1, page_size: 8 } });
    renderShell(at("overview"));
    expect((await within(nav()).findByRole("link", { name: "全部 12" })).getAttribute("href")).toBe(at("results?tab=saved"));
  });

  it("展开标注，记住选择；打开的标注层选中该条而不是分区", async () => {
    mockShellApi();
    const first = renderShell(at("annotate?layer=l1"));
    fireEvent.click(await screen.findByRole("button", { name: "展开标注" }));
    const row = within(nav()).getByRole("link", { name: "词性校对 4 / 10" });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(within(nav()).getByRole("link", { name: "标注 1" }).getAttribute("aria-current")).toBeNull();
    first.unmount();
    renderShell(at("overview"));
    expect(await screen.findByRole("button", { name: "收起标注" })).toBeTruthy();
  });

  it("没有待校对内容的标注层不写 0 / 0", async () => {
    localStorage.setItem(`side-open:${P}`, '["annotate"]');
    mockShellApi({ [`/projects/${P}/layers`]: { items: [layer({ progress: { total: 0, confirmed: 0, modified: 0, rejected: 0, failed_sentences: [] } })], total: 1 } });
    renderShell(at("overview"));
    expect((await within(nav()).findByRole("link", { name: /词性校对/ })).textContent).toBe("词性校对");
  });

  it("检索与统计回到本标签页上次用的工具，退出后清空", async () => {
    mockShellApi();
    renderShell(at("overview"));
    rememberTool(P, "collocations");
    fireEvent.click(await within(nav()).findByRole("link", { name: "检索与统计" }));
    expect(where()).toBe(at("stats?tool=collocations"));
    clearWorkspace();
    expect(workspaceHref(P)).toBe(at("search"));
  });

  it("按 [ 收起成图标；键盘打开分区菜单，Esc 回到按钮", async () => {
    mockShellApi();
    renderShell(at("overview"));
    await within(nav()).findByRole("link", { name: "work 搭配" });
    fireEvent.keyDown(document.body, { key: "[" });
    const button = within(nav()).getByRole("button", { name: "检索与统计" });
    button.focus();
    fireEvent.keyDown(button, { key: "ArrowRight" });
    const menu = screen.getByRole("menu", { name: "检索与统计" });
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["检索与统计", "work 搭配", "work 用例", "最近结果"]);
    expect(document.activeElement?.textContent).toBe("检索与统计");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("work 搭配");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("窗口小于 1280 默认收起，选择过展开就保持展开", () => {
    width(1200);
    mockShellApi();
    const first = renderShell(at("overview"));
    fireEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
    first.unmount();
    renderShell(at("overview"));
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeTruthy();
  });
});

describe("课题菜单", () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "切换课题：新闻语言" }));
    return screen.getByRole("menu", { name: "课题" });
  };

  it("列出课题和角色，切换到另一个课题的概览", async () => {
    mockShellApi();
    renderShell(at("overview"));
    const menu = await open();
    const other = await within(menu).findByRole("menuitemcheckbox", { name: /翻译练习\s*查看者/ });
    expect(within(menu).getByRole("menuitemcheckbox", { name: /新闻语言\s*负责人/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(menu).queryByText("最近删除")).toBeNull();
    fireEvent.click(other);
    expect(where()).toBe("/p/p2/overview");
  });

  it("新建课题后进入它的概览；失败时写出原因", async () => {
    let refuse = true;
    const calls = mockShellApi({
      "POST /projects": () => (refuse ? failed("课题数量已达上限", 409)() : { id: "p9", name: "新课题", role: "owner" }),
    });
    renderShell(at("overview"));
    fireEvent.click(within(await open()).getByRole("menuitem", { name: "新建课题" }));
    const dialog = await screen.findByRole("dialog", { name: "新建课题" });
    const field = within(dialog).getByRole("textbox", { name: /名称/ });
    await waitFor(() => expect(document.activeElement).toBe(field));
    const create = within(dialog).getByRole("button", { name: /新\s*建/ });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: " 新课题 " } });
    fireEvent.click(create);
    expect((await within(dialog).findByRole("alert")).textContent).toBe("课题数量已达上限");
    refuse = false;
    fireEvent.change(field, { target: { value: "新课题" } });
    fireEvent.click(create);
    await waitFor(() => expect(where()).toBe("/p/p9/overview"));
    expect(calls.filter((c) => c.method === "POST" && c.path === "/projects").map((c) => c.body)).toEqual([{ name: "新课题" }, { name: "新课题" }]);
  });

  it("恢复最近删除的课题", async () => {
    const purge = new Date(Date.now() + 5 * 86_400_000 - 60_000).toISOString();
    const calls = mockShellApi({ "/me/deleted-projects": [{ id: "p3", name: "旧课题", deleted_at: "2026-12-10T00:00:00Z", purge_at: purge }] });
    renderShell(at("overview"));
    const menu = await open();
    fireEvent.click(await within(menu).findByRole("menuitem", { name: /最近删除/ }));
    expect(within(menu).getByText("剩 5 天")).toBeTruthy();
    fireEvent.click(within(menu).getByRole("button", { name: "恢复" }));
    await waitFor(() => expect(where()).toBe("/p/p3/overview"));
    expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p3/restore")).toBe(true);
  });

  it("剩余天数按整天向上取，最少 1 天", () => {
    const now = Date.parse("2026-12-13T00:00:00Z");
    expect(daysLeft("2026-12-19T12:00:00Z", now)).toBe(7);
    expect(daysLeft("2026-12-12T00:00:00Z", now)).toBe(1);
  });
});

describe("账号菜单", () => {
  const items = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "周敏 · 负责人" }));
    return within(screen.getByRole("menu", { name: "账号" }));
  };

  it("普通成员没有管理后台；切换深色后菜单不关", async () => {
    mockShellApi();
    renderShell(at("overview"));
    const menu = await items();
    expect(menu.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["账号", "数据与隐私", "快捷键?", "帮助", "反馈问题", "退出"]);
    const dark = menu.getByRole("menuitemcheckbox", { name: "深色模式" });
    const before = dark.getAttribute("aria-checked");
    fireEvent.click(dark);
    expect(menu.getByRole("menuitemcheckbox", { name: "深色模式" }).getAttribute("aria-checked")).not.toBe(before);
  });

  it("平台管理员有管理后台", async () => {
    mockShellApi({}, { is_admin: true });
    renderShell(at("overview"));
    expect((await items()).getByRole("menuitem", { name: "管理后台" }).getAttribute("href")).toBe("/admin/users");
  });
});

describe("任务", () => {
  it("只列 4 条，运行中在前，可取消和重试", async () => {
    const done = (n: number) => job({ id: `d${n}`, state: "succeeded", summary: `频次 · 语料 ${n}`, finished_at: "2026-12-02T00:00:03Z" });
    const calls = mockShellApi({
      [`/projects/${P}/jobs`]: { items: [done(1), job({ id: "f1", kind: "import", state: "failed", summary: "新语料", error: { code: "x", message: "文件为空" } }), done(2), done(3), job()], total: 5 },
    });
    renderShell(at("overview"));
    fireEvent.click(await screen.findByRole("button", { name: "1 个运行中（30%）" }));
    const panel = screen.getByRole("dialog", { name: /任务/ });
    expect([...panel.querySelectorAll(".job-mini .job-main > :first-child")].map((e) => e.textContent)).toEqual(["搭配 · 新闻英文", "频次 · 语料 1", "导入 · 新语料", "频次 · 语料 2"]);
    expect(within(panel).getByText("文件为空")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/jobs/j1/cancel")).toBe(true));
    fireEvent.click(within(panel).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/jobs/f1/retry")).toBe(true));
    expect(within(panel).getByRole("link", { name: /全部任务/ }).getAttribute("href")).toBe(at("jobs"));
  });

  it("查看者不能取消别人的任务", async () => {
    const other = { items: [job({ owner_id: "u2" })], total: 1 };
    mockShellApi({ [`/projects/${P}/jobs`]: other }, { role: "viewer" });
    renderShell(at("overview"));
    await screen.findByRole("button", { name: "1 个运行中（30%）" });
    const panel = document.querySelector<HTMLElement>("#job-tray, .side-panel")!;
    expect(within(panel).queryByRole("button", { name: "取消", hidden: true })).toBeNull();
  });
});

describe("顶栏", () => {
  it("标题、范围、页面操作、助手、成员", async () => {
    mockShellApi();
    renderShell(at("stats"), <PageHeader title="统计" scope actions={<button type="button">统计结果</button>} />);
    const bar = screen.getByRole("banner");
    expect(within(bar).getByRole("heading", { name: "统计" })).toBeTruthy();
    expect(await within(bar).findByRole("button", { name: "切换语料：新闻英文" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "切换子库：不限子库" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "统计结果" })).toBeTruthy();
    const members = within(bar).getByRole("link", { name: "成员" });
    expect(members.getAttribute("href")).toBe(at("settings?tab=members"));
    await waitFor(() => expect(members.querySelectorAll(".avatar")).toHaveLength(2));
    expect(within(bar).getByRole("button", { name: "助手" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("上次用的子库已删除时，范围回到默认", async () => {
    localStorage.setItem(`scope:${P}`, JSON.stringify({ subcorpus_id: "gone" }));
    mockShellApi();
    renderShell(at("stats"), <PageHeader title="统计" scope />);
    expect(await screen.findByRole("button", { name: "切换语料：新闻英文" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(`scope:${P}`)!)).toEqual({ corpus_id: "c1" });
  });

  it("新浏览器打开分享的链接，范围是链接里的，不是默认的第一个语料", async () => {
    mockShellApi({ "/corpora": { items: [corpus(), corpus({ id: "c2", name: "平行小样" })], total: 2 } });
    /** As the search page does: it waits for the corpora, then takes the range of its address. */
    function Linked() {
      const shell = useShell();
      const listed = !!useCorpora(P).data;
      useEffect(() => {
        if (listed) shell.setScope({ corpus_id: "c2" });
      }, [listed]); // eslint-disable-line react-hooks/exhaustive-deps
      return <PageHeader title="检索" scope />;
    }
    renderShell(at("search"), <Linked />);
    expect(await screen.findByRole("button", { name: "切换语料：平行小样" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(`scope:${P}`)!)).toEqual({ corpus_id: "c2" });
  });

  it("放不下时页面操作收进 ⋯", async () => {
    mockShellApi();
    // jsdom has no layout: the bar needs more than it has at every step
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    renderShell(at("stats"), <PageHeader title="统计" scope actions={<button type="button">统计结果</button>} />);
    const bar = screen.getByRole("banner");
    expect(within(bar).queryByRole("button", { name: "统计结果" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "页面操作" }));
    expect(await screen.findByRole("button", { name: "统计结果" })).toBeTruthy();
  });

  it("不需要范围的页面没有范围；助手页没有助手按钮", () => {
    mockShellApi();
    renderShell(at("assistant"), <PageHeader title="助手" />);
    const bar = screen.getByRole("banner");
    expect(within(bar).queryByRole("navigation", { name: "范围" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "助手" })).toBeNull();
  });
});

describe("命令面板", () => {
  const open = async () => {
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    return screen.findByRole("textbox", { name: "搜索" });
  };
  const labels = (group: string) => [...screen.getByRole("group", { name: group }).querySelectorAll("[role=option] > span:nth-of-type(1)")].map((e) => e.textContent);

  it("分区、课题、语料、保存的检索与统计、操作各成一组；平行语料才有候选译法", async () => {
    mockShellApi();
    renderShell(at("overview"));
    await within(nav()).findByRole("link", { name: "work 搭配" });
    await open();
    await screen.findByRole("option", { name: /work 搭配/ });
    expect(labels("分区")).toEqual(expect.arrayContaining(["概览", "语料", "检索", "搭配", "标注", "资料", "最近结果", "全部任务", "全部对话"]));
    expect(labels("分区")).not.toContain("候选译法");
    expect(labels("课题")).toEqual(["新闻语言", "翻译练习"]);
    expect(labels("语料与子库")).toEqual(["新闻英文"]);
    expect(labels("保存的检索与统计")).toEqual(SAVED.map((s) => s.name));
    expect(labels("操作")).toEqual(expect.arrayContaining(["上传语料", "新建子库", "新建标注层", "新建课题", "课题设置", "成员", "退出"]));
    expect(labels("操作")).not.toContain("管理后台");
  });

  it("查看者没有上传和新建；平行语料有候选译法", async () => {
    mockShellApi({ "/corpora": { items: [corpus({ parallel: true })], total: 1 } }, { role: "viewer" });
    renderShell(at("overview"));
    await within(nav()).findByRole("link", { name: "work 搭配" });
    await open();
    expect(labels("分区")).toContain("候选译法");
    for (const a of ["上传语料", "新建子库", "新建标注层"]) expect(labels("操作")).not.toContain(a);
  });

  it("新建标注层：打开标注页并请它打开对话框", async () => {
    mockShellApi();
    renderShell(at("overview"));
    await screen.findByRole("button", { name: "周敏 · 负责人" });
    const box = await open();
    fireEvent.change(box, { target: { value: "新建标注层" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(where()).toBe(at("annotate"));
    expect(screen.getByTestId("state").textContent).toBe('{"open":"layer"}');
  });
});
