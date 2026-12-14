import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import Overview from "../src/features/overview/Overview";
import { resetScopeStore } from "../src/lib/scope";
import { at, corpus, failed, job, layer, mockShellApi, P, renderShell } from "./shellMock";

// contracts/p16.md 4.1

const card = (name: string) => screen.findByRole("region", { name });
const rows = (el: HTMLElement) => [...el.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((d) => d.textContent));
const jobs = (...items: unknown[]) => ({ [`/projects/${P}/jobs`]: { items, total: items.length } });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetScopeStore();
});

describe("概览", () => {
  it("列出保存的检索与统计、语料、标注；没有运行中的任务就没有那张卡", async () => {
    mockShellApi();
    renderShell(at("overview"), <Overview />);
    const saved = await card("保存的检索与统计");
    await waitFor(() => expect(rows(saved)).toEqual([["work 搭配", "新闻英文", "820 个搭配词"], ["work 用例", "新闻英文", "12 次 · 9 句"]]));
    expect(within(saved).getByRole("link", { name: "work 用例" }).getAttribute("href")).toBe(at("search?saved=q1"));
    const corpora = await card("语料");
    await waitFor(() => expect(rows(corpora)).toEqual([["新闻英文", "12", "4,500"]]));
    expect(within(corpora).getByRole("link", { name: "新闻英文" }).getAttribute("href")).toBe(at("corpora/c1"));
    const layers = await card("标注");
    expect((await within(layers).findByRole("link", { name: /词性校对/ })).textContent).toContain("4 / 10");
    expect(screen.queryByRole("region", { name: "进行中的任务" })).toBeNull();
  });

  it("没有待校对内容的标注层写“没有文档”，不画进度条", async () => {
    const none = { total: 0, confirmed: 0, modified: 0, rejected: 0, failed_sentences: [] };
    mockShellApi({ [`/projects/${P}/layers`]: { items: [layer(), layer({ id: "l2", name: "空层", progress: none })], total: 2 } });
    renderShell(at("overview"), <Overview />);
    const empty = await within(await card("标注")).findByRole("link", { name: /空层/ });
    expect(empty.querySelector(".pc")?.textContent).toBe("没有文档");
    expect(empty.querySelector(".bar")).toBeNull();
  });

  it("从概览检索，带上当前语料；没写查询式时不能点", async () => {
    mockShellApi();
    renderShell(at("overview"), <Overview />);
    await screen.findByRole("button", { name: /切换范围：新闻英文/ });
    const go = screen.getByRole("button", { name: "检索" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    const box = screen.getByRole("textbox", { name: "查询式" });
    fireEvent.change(box, { target: { value: "work" } });
    expect(go.disabled).toBe(false);
    fireEvent.submit(box.closest("form")!);
    const to = new URL(screen.getByTestId("where").textContent!, "http://x");
    expect(to.pathname).toBe(at("search"));
    expect([to.searchParams.get("q"), to.searchParams.get("corpus")]).toEqual(["work", "c1"]);
  });

  it("导入中写进度，失败的合并成一行，任务可取消", async () => {
    const items = [corpus(), corpus({ id: "c2", name: "在导入", status: "importing" }), corpus({ id: "c3", name: "坏文件", status: "failed" })];
    const importing = job({ id: "j2", kind: "import", corpus_id: "c2", summary: "在导入", progress: { done: 45, total: 100, message: "读取文件" } });
    const calls = mockShellApi({ "/corpora": { items, total: 3 }, ...jobs(importing) });
    renderShell(at("overview"), <Overview />);
    const corpora = await card("语料");
    await waitFor(() => expect(rows(corpora).map((r) => [r[0], r[2]])).toContainEqual(["在导入", "导入中 45%"]));
    expect(within(corpora).getByText("1 个导入失败")).toBeTruthy();
    expect(rows(corpora).map((r) => r[0])).not.toContain("坏文件");
    fireEvent.click(within(await card("进行中的任务")).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/jobs/j2/cancel")).toBe(true));
  });

  it("空课题：只有语料卡，给出上传和选内置语料；查看者没有上传", async () => {
    const empty = { items: [], total: 0 };
    const none = { "/corpora": empty, [`/projects/${P}/saved`]: empty, [`/projects/${P}/layers`]: empty };
    mockShellApi(none);
    const first = renderShell(at("overview"), <Overview />);
    await screen.findByText("还没有上传语料");
    await waitFor(() => expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["语料"]));
    const corpora = await card("语料");
    expect(within(corpora).getByRole("button", { name: "上传语料" })).toBeTruthy();
    expect(within(corpora).getByRole("link", { name: "选内置语料" }).getAttribute("href")).toBe(at("corpora?tab=builtin"));
    first.unmount();
    mockShellApi(none, { role: "viewer" });
    renderShell(at("overview"), <Overview />);
    await screen.findByText("查看者", { selector: ".tag" });
    expect(screen.queryByRole("button", { name: "上传语料" })).toBeNull();
  });

  it("一张卡读取失败只影响它自己，可重试", async () => {
    let broken = true;
    mockShellApi({ [`/projects/${P}/layers`]: () => (broken ? failed("读取标注层失败")() : { items: [layer()], total: 1 }) });
    renderShell(at("overview"), <Overview />);
    const layers = await card("标注");
    expect(await within(layers).findByText(/读取标注层失败/)).toBeTruthy();
    await waitFor(async () => expect(rows(await card("语料"))).toHaveLength(1));
    broken = false;
    fireEvent.click(within(layers).getByRole("button", { name: "重试" }));
    expect(await within(layers).findByRole("link", { name: /词性校对/ })).toBeTruthy();

    // read again in vain: the reason, above what was read before
    broken = true;
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    expect(await within(layers).findByText(/读取标注层失败/)).toBeTruthy();
    expect(within(layers).getByRole("link", { name: /词性校对/ })).toBeTruthy();
  });
});
