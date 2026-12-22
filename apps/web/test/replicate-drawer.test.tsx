import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Recipe } from "../src/features/replicate/api";
import ReplicateDrawer from "../src/features/replicate/ReplicateDrawer";

// P13 phase 2 S1: the drawer of 在 AntConc 中复现 (contracts/p13-2.md §9.2, frontend-design.md 4.16.9)

const WAIT = { timeout: 10_000 };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

function mockFetch(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const call = { method: init?.method ?? "GET", path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };
const VISITOR = { ...MEMBER, id: "d", is_demo: true };

function renderDrawer(me: unknown = MEMBER, onClose = () => {}, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  client.setQueryData(["me"], me);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter>
          <ReplicateDrawer projectId="p1" target={{ kind: "stat", statId: "s1" }} onClose={onClose} />
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const download = { scope: { corpus_id: "c1", subcorpus_id: null, filter: null, document_id: null }, index_version: "v3", doc_sig: "sig", name: "EEB 英文" };

const RECIPE: Recipe = {
  version: 1,
  source: { kind: "stat", stat_id: "s1", name: "关键词 · EEB 英文 对 BE06", created_at: "2026-12-21T02:30:00Z" },
  method: "keywords",
  tool: "Keyword",
  antconc_versions: ["4.4.1", "4.4.2"],
  supported: true,
  reason: null,
  checkable: true,
  check_reason: null,
  corpora: [
    { role: "target", name: "EEB 英文", files: 50, tokens: 35401, get: "download", text: "segmented", download },
    { role: "reference", name: "BE06", files: 500, tokens: 1181501, get: "online", online_name: "2006_BE06" },
  ],
  stoplist: { name: "环保署 57 词", words: ["the", "of"] },
  steps: [
    { id: "corpus", title: "准备语料文件", lines: ["AntConc 不会给中文、日文分词。请下载平台本次使用的空格分词文本再建库。"], values: [] },
    { id: "build", title: "建库与载入", lines: [], values: [{ area: "Corpus Builder (Files)", control: "Add Directory", label: "添加文件夹", value: "EEB 英文" }] },
    {
      id: "settings",
      title: "选工具与设置",
      lines: [],
      values: [
        { area: "Global Settings › Stoplist/Allowlist", control: "Hide punctuation", label: "隐藏标点", value: "勾选" },
        { area: "Keyword List Settings", control: "Likelihood Measure", label: "似然公式", value: "Log-Likelihood (4-term)" },
        { area: "Keyword List Settings", control: "Effect Size Measure", label: "效应量", value: "Dice" },
      ],
    },
    { id: "run", title: "运行并核对数字", lines: ["点 Start。"], values: [] },
    { id: "export", title: "导出全部行", lines: ["把表格上方的 Page Size 改为 All hits，再保存为 .txt。"], values: [] },
  ],
  expect: {
    panel: [
      { role: "target", files: 50, tokens: 35401 },
      { role: "reference", files: 500, tokens: 1181501 },
    ],
    status: [],
    columns: ["Type", "Rank", "Freq_Tar", "Freq_Ref", "Keyness (Likelihood)", "Keyness (Effect)"],
    rows: [["environmental", "1", "220", "35", "1064.271", "0.010"]],
  },
  text: "在 AntConc 中复现：关键词 · EEB 英文 对 BE06\r\n…",
};

afterEach(() => vi.restoreAllMocks());

describe("复现抽屉", () => {
  it("shows the five steps, grouped settings, what AntConc should show, and copies the steps", async () => {
    mockFetch((c) => (c.path === "/api/stats/s1/recipe" ? json(RECIPE) : json({})));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderDrawer();
    expect(await screen.findByText("准备语料文件", undefined, WAIT)).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.querySelector("h3")?.textContent)).toEqual(["准备语料文件", "建库与载入", "选工具与设置", "运行并核对数字", "导出全部行"]);
    expect(screen.getByText("AntConc 4.4.1 / 4.4.2")).toBeTruthy();
    // a reference exists: the one download is marked 目标; BE06 has no button
    expect(screen.getByText("目标")).toBeTruthy();
    expect(screen.getByRole("button", { name: /下载分词文本（\.zip · 50 篇）/ })).toBeTruthy();
    // grouped by area, the area written once
    expect(screen.getAllByText("Keyword List Settings")).toHaveLength(1);
    expect(screen.getByText("Likelihood Measure")).toBeTruthy();
    expect(screen.getByText("似然公式")).toBeTruthy();
    expect(screen.getByText(/停用词表「环保署 57 词」/)).toBeTruthy();
    // AntConc's way of writing numbers: no thousands separators
    expect(document.querySelector(".rp-expect")?.textContent).toContain("Reference Corpus：Files 500，Tokens 1181501");
    expect(screen.getByText("1064.271")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /复制步骤/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(RECIPE.text));
    // S3: the check page is one step away (contracts/p13-2.md §9.2)
    expect(screen.getByRole("button", { name: "已有导出？去核对" })).toBeTruthy();
  });

  it("a result AntConc cannot reproduce: only the reason, no steps and no buttons", async () => {
    const reason = "AntConc 4.4 没有词汇画像，无法在 AntConc 中复现。";
    mockFetch(() => json({ ...RECIPE, supported: false, reason, tool: null, corpora: [], steps: [], expect: null, text: null, stoplist: null }));
    renderDrawer();
    expect(await screen.findByText(reason, undefined, WAIT)).toBeTruthy();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByRole("button", { name: /复制步骤/ })).toBeNull();
  });

  it("the corpus changed since the result: the message only, no 重试", async () => {
    mockFetch(() => fail(409, "RESULT_INPUT_CHANGED", "语料、子库或范围内的文档已变化，请重新计算"));
    renderDrawer();
    expect(await screen.findByText("语料、子库或范围内的文档已变化，请重新计算", undefined, WAIT)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("another failure says so and can be retried; loading shows a skeleton", async () => {
    let n = 0;
    mockFetch(() => (n++ === 0 ? fail(500, "INTERNAL", "服务暂时不可用") : json(RECIPE)));
    const { container } = renderDrawer();
    expect(container.querySelector(".skeleton, .ant-skeleton, [class*=skel]")).toBeTruthy();
    expect(await screen.findByText(/无法生成复现步骤：/, undefined, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("准备语料文件", undefined, WAIT)).toBeTruthy();
  });

  it("下载分词文本 starts the corpus-text job with the recipe's download, and spins while it is prepared", async () => {
    const calls = mockFetch((c) => {
      if (c.path === "/api/stats/s1/recipe") return json(RECIPE);
      if (c.path === "/api/projects/p1/corpus-text") return json({ id: "j1", kind: "export", state: "queued", params: {}, progress: null });
      if (c.path === "/api/jobs/j1") return json({ id: "j1", kind: "export", state: "running", params: {}, progress: null });
      return json({});
    });
    renderDrawer();
    fireEvent.click(await screen.findByRole("button", { name: /下载分词文本/ }, WAIT));
    expect(await screen.findByText("已开始准备文本", undefined, WAIT)).toBeTruthy();
    expect(await screen.findByText("准备中", undefined, WAIT)).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual(download);
  });

  it("opened again: no steps from the earlier opening until the server answers, then only its message", async () => {
    let answer: (r: Response) => void = () => {};
    let n = 0;
    mockFetch(() => (n++ === 0 ? json(RECIPE) : new Promise<Response>((r) => (answer = r))));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderDrawer(MEMBER, () => {}, client);
    expect(await screen.findByText("准备语料文件", undefined, WAIT)).toBeTruthy();
    first.unmount();
    const { container } = renderDrawer(MEMBER, () => {}, client);
    await waitFor(() => expect(n).toBe(2), WAIT);
    expect(container.querySelector(".skel")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "复制步骤" })).toBeNull();
    answer(fail(409, "RESULT_INPUT_CHANGED", "语料、子库或范围内的文档已变化，请重新计算"));
    expect(await screen.findByText("语料、子库或范围内的文档已变化，请重新计算", undefined, WAIT)).toBeTruthy();
    expect(screen.queryByText("准备语料文件")).toBeNull();
  });

  it("a refused 下载文本 keeps the server's words beside the button", async () => {
    mockFetch((c) =>
      c.path === "/api/stats/s1/recipe" ? json(RECIPE) : fail(409, "CORPUS_CHANGED", "语料已变化，请关闭后重新打开复现步骤"),
    );
    renderDrawer();
    fireEvent.click(await screen.findByRole("button", { name: /下载分词文本/ }, WAIT));
    const words = await screen.findByText("语料已变化，请关闭后重新打开复现步骤", undefined, WAIT);
    expect(words.closest(".rp-download")).toBeTruthy();
  });

  it("a demo visitor sees the steps, and 下载文本 asks to sign in", async () => {
    const calls = mockFetch((c) => (c.path === "/api/stats/s1/recipe" ? json(RECIPE) : json({ open: true, signup_hint: "" })));
    renderDrawer(VISITOR);
    fireEvent.click(await screen.findByRole("button", { name: /下载分词文本/ }, WAIT));
    expect(await screen.findByText("登录后可下载语料文本")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(screen.getByRole("button", { name: /下载复现包/ })).toBeTruthy();
  });

  it("the close button closes it", async () => {
    mockFetch(() => json(RECIPE));
    const onClose = vi.fn();
    renderDrawer(MEMBER, onClose);
    fireEvent.click(await screen.findByRole("button", { name: "关闭复现步骤" }, WAIT));
    expect(onClose).toHaveBeenCalled();
  });
});
