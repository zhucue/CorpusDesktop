/** contracts/p18.md 2.1–2.3: 导出 .qdpx, its two entries and the help it links to. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Annotate from "../src/features/annotate/Annotate";
import CorpusDrawer from "../src/features/corpora/CorpusDrawer";
import Help from "../src/features/help/Help";

configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 30_000 });

const shell = vi.hoisted(() => ({ scope: null, scopeInfo: { corpus: null, subcorpus: null, name: "" }, setScope: () => {}, setAssistantContext: () => {} }));
vi.mock("../src/components/shell/shell", () => ({ useShell: () => shell, useOptionalShell: () => shell, useFoldedSide: () => {} }));
vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock("../src/features/annotate/coding/CodingPage", () => ({ CodingPage: () => null }));
vi.mock("../src/features/annotate/Workspace", () => ({ default: () => null }));
vi.mock("../src/features/search/SemanticIndexPanel", () => ({ SemanticIndexPanel: () => null }));

type Body = { corpus_id: string; documents: "coded" | "all" | { subcorpus_id: string }; layer_ids: string[]; software?: string };
type Reply = (body: Body) => unknown;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const refuse = (status: number, message: string) => json({ error: { code: status === 422 ? "VALIDATION_ERROR" : "INTERNAL", message } }, status);
const list = (items: unknown[]) => ({ items, total: items.length });

const corpus = { id: "c1", project_id: "p1", name: "学习者作文", language: "en", parallel: false, status: "ready", index_version: "v1", stats: { documents: 1000, sentences: 9, tokens: 90 }, meta: {}, created_at: "2026-12-01T00:00:00Z", description: "", error: null };
const layer = (id: string, kind: string, name: string, more = {}) => ({
  id, project_id: "p1", corpus_id: "c1", corpus_name: "学习者作文", kind, name, label_set_id: "ls", status: "ready", mode: "single", annotators: [], created_by: "u1",
  progress: { total: 0, suggested: 0, confirmed: 0, modified: 0, rejected: 0 }, documents: { total: 1, done: 0 }, meta: {}, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...more,
});
const ERRORS = layer("err", "span", "偏误标注");
const STRATEGY = layer("str", "span", "翻译策略");
const POS = layer("pos", "pos", "词性校对");
const SUBS = [{ id: "s1", project_id: "p1", corpus_id: "c1", name: "社论", filter: {}, stats: { documents: 240 } }, { id: "s2", project_id: "p1", corpus_id: "c2", name: "别的语料", filter: {}, stats: { documents: 1 } }];

/** 有编码的文档: 20 of 偏误标注, 22 of both layers. */
const held: Reply = ({ documents, layer_ids }) => {
  const both = layer_ids.length > 1;
  const segments = layer_ids.reduce((n, id) => n + (id === "err" ? 386 : 40), 0);
  return {
    documents: documents === "coded" ? (both ? 22 : 20) : documents === "all" ? 1000 : 240,
    characters: 52310,
    codes: 14 * layer_ids.length,
    segments: typeof documents === "object" ? segments - 40 : segments,
    skipped: { suggested: layer_ids.includes("err") ? 23 : 0, uncoded: 0, outside: typeof documents === "object" && layer_ids.length ? 40 : 0 },
  };
};

let api: { corpus: object; layers: unknown[]; demo: boolean; preview: Reply; start: Reply; calls: [string, Body][] };
beforeEach(() => {
  api = { corpus, layers: [ERRORS, STRATEGY, POS], demo: false, preview: held, start: () => ({ id: "j1", kind: "export", state: "queued" }), calls: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://x").pathname.replace(/^\/api/, "");
    const reply = (make: Reply) => {
      const body = JSON.parse(String(init!.body)) as Body;
      api.calls.push([path, body]);
      const v = make(body);
      return v instanceof Response ? v : json(v);
    };
    if (path === "/auth/me") return json({ id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: api.demo });
    if (path === "/projects/p1") return json({ id: "p1", name: "课题", role: "owner" });
    if (path === "/corpora/c1") return json(api.corpus);
    if (path === "/corpora") return json(list([api.corpus]));
    if (path === "/projects/p1/layers") return json(list(api.layers));
    if (path === "/projects/p1/subcorpora") return json(list(SUBS));
    if (path === "/projects/p1/qdpx/preview") return reply((b) => api.preview(b));
    if (path === "/projects/p1/qdpx") return reply((b) => api.start(b));
    if (path === "/jobs/j1") return json({ id: "j1", kind: "export", state: "succeeded", result: { documents: 20, codes: 14, segments: 386, filename: "学习者作文-20261213-1405.qdpx" } });
    if (path === "/help/metrics") return json({ style: "gbt7714", items: [] });
    if (path.endsWith("/metadata-fields")) return json([]);
    return json(list([]));
  });
});
afterEach(() => localStorage.clear());

function show(at: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], { id: "u1", email: "a@example.edu", display_name: "甲", is_admin: false, is_demo: api.demo });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route path="/p/:projectId/annotate" element={<Annotate />} />
            <Route path="/p/:projectId/corpora" element={<CorpusDrawer corpusId="c1" onClose={() => {}} />} />
            <Route path="/p/:projectId/help" element={<Help />} />
            <Route path="/admin" element={<CorpusDrawer corpusId="c1" onClose={() => {}} />} />
          </Routes>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

const ENTRY = "质性分析软件（.qdpx）…";
async function openMenu(id: string) {
  const page = show(`/p/p1/annotate?layer=${id}`);
  const button = () => screen.getByTitle<HTMLButtonElement>(/^导出所选层/);
  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.click(button());
  await screen.findByText("JSON");
  return page;
}
async function fromLayer(id = "err") {
  const page = await openMenu(id);
  fireEvent.click(screen.getByText(ENTRY));
  return { page, dialog: await screen.findByRole("dialog") };
}
async function fromCorpus() {
  show("/p/p1/corpora");
  fireEvent.click(await screen.findByRole("button", { name: "导出 .qdpx" }));
  return waitFor(() => screen.getAllByRole("dialog").find((d) => d.classList.contains("ant-modal"))!);
}

const software = (d: HTMLElement) => within(within(d).getByRole("tablist", { name: "用哪款软件打开" })).getAllByRole("tab");
const choose = (d: HTMLElement, name: string) => fireEvent.click(software(d).find((b) => b.textContent === name)!);
const go = (d: HTMLElement) => within(d).getByRole<HTMLButtonElement>("button", { name: "导出" });
const scope = (d: HTMLElement) => d.querySelector(".ant-select-selection-item")!.textContent;
const lost = (d: HTMLElement) => within(d).queryByRole("list", { name: "不会带过去" })?.textContent ?? null;
async function options(d: HTMLElement) {
  fireEvent.mouseDown(d.querySelector(".ant-select-selector")!);
  await screen.findByText("社论（240 篇）", { selector: ".ant-select-item-option-content" });
  return [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")];
}

describe("the dialog from the annotation page", () => {
  it("is offered for span layers only", async () => {
    const { unmount } = await openMenu("err");
    expect(screen.getByText(ENTRY)).toBeTruthy();
    unmount();
    await openMenu("pos");
    expect(screen.queryByText(ENTRY)).toBeNull();
  });

  it("asks for the software first, holds the layer with its coded documents, and exports only once the software is chosen", async () => {
    const { dialog } = await fromLayer();
    const d = within(dialog);
    await d.findByText("20 篇 · 52,310 字 · 14 个编码 · 386 处片段");
    expect(d.getByText("单向导出，在其他软件里继续编的码带不回平台。")).toBeTruthy();
    expect(software(dialog).map((b) => [b.textContent, b.getAttribute("aria-selected")])).toEqual([["MAXQDA", "false"], ["NVivo", "false"], ["ATLAS.ti", "false"], ["QualCoder", "false"], ["其他", "false"]]);
    const text = dialog.textContent!;
    expect(text.indexOf("用哪款软件打开")).toBeLessThan(text.indexOf("学习者作文"));
    expect(scope(dialog)).toBe("有编码的文档（20 篇）");
    expect(d.getByRole<HTMLInputElement>("checkbox", { name: /偏误标注.*386 处/ }).checked).toBe(true);
    expect(d.getByRole<HTMLInputElement>("checkbox", { name: /翻译策略.*40 处/ }).checked).toBe(false);
    expect(d.queryByRole("checkbox", { name: /词性校对/ })).toBeNull();
    expect(lost(dialog)).toBe("未校对的建议 23 处词性标注");
    expect(go(dialog).disabled).toBe(true);

    choose(dialog, "MAXQDA");
    expect(d.getByText("未用 MAXQDA 核对过，打开后先看一篇的第一段和最后一段；片段逐段错位时，改选“其他”再导出。")).toBeTruthy();
    expect(go(dialog).disabled).toBe(false);
    choose(dialog, "NVivo"); // 其他 would give it the same file again
    expect(d.getByText(/^未用 NVivo 核对过.*改选“MAXQDA”再导出。$/)).toBeTruthy();
    choose(dialog, "ATLAS.ti");
    expect(d.getByText(/^未用 ATLAS\.ti 核对过.*改选“其他”再导出。$/)).toBeTruthy();
    choose(dialog, "其他");
    expect(d.queryByText(/核对/)).toBeNull();
    choose(dialog, "QualCoder");
    expect(d.getByText("已用 QualCoder 4.0 核对。")).toBeTruthy();
  });

  it("keeps the summary and the losses in step with documents and layers", async () => {
    const { dialog } = await fromLayer();
    const d = within(dialog);
    const box = (name: RegExp) => d.getByRole("checkbox", { name });
    await d.findByText(/386 处片段$/);
    fireEvent.click(box(/翻译策略/));
    await d.findByText("22 篇 · 52,310 字 · 28 个编码 · 426 处片段");
    expect(scope(dialog)).toBe("有编码的文档（22 篇）");

    const shown = await options(dialog);
    expect(shown.map((o) => o.textContent)).toEqual(["有编码的文档（22 篇）", "全部文档（1,000 篇）", "社论（240 篇）"]);
    fireEvent.click(shown[2]);
    await d.findByText("240 篇 · 52,310 字 · 28 个编码 · 386 处片段");
    expect(lost(dialog)).toContain("标在所选文档以外的片段 40 处");

    fireEvent.click((await options(dialog))[0]);
    await waitFor(() => expect(scope(dialog)).toBe("有编码的文档（22 篇）"));
    fireEvent.click(box(/翻译策略/));
    fireEvent.click(box(/偏误标注/));
    await d.findByText("1,000 篇 · 52,310 字"); // no layer: no codes to count
    expect(scope(dialog)).toBe("全部文档（1,000 篇）");
    expect(lost(dialog)).toBe("词性标注");
    expect((await options(dialog))[0].classList.contains("ant-select-item-option-disabled")).toBe(true);
  });

  it("says what the layer holds instead when nothing is coded", async () => {
    api.preview = ({ documents, layer_ids }) =>
      documents === "coded" ? refuse(422, "没有可导出的文档") : { documents: 1000, characters: 9, codes: 14, segments: 0, skipped: { suggested: 0, uncoded: layer_ids.length ? 12 : 0, outside: 0 } };
    const { dialog } = await fromLayer();
    const d = within(dialog);
    await d.findByText("没有可导出的文档");
    expect(scope(dialog)).toBe("有编码的文档（0 篇）");
    expect(lost(dialog)).toBe("没编码或已排除的抽样 12 条词性标注");
    choose(dialog, "QualCoder");
    expect(go(dialog).disabled).toBe(true);
    expect(d.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("shows why the summary could not be read and reads it again", async () => {
    let down = true;
    api.preview = (b) => (down ? refuse(500, "服务暂时不可用") : held(b));
    const { dialog } = await fromLayer();
    const d = within(dialog);
    choose(dialog, "QualCoder");
    const again = await d.findByRole("button", { name: "重试" });
    expect(d.getByText("服务暂时不可用")).toBeTruthy();
    expect(lost(dialog)).toBeNull();
    expect(go(dialog).disabled).toBe(true);
    down = false;
    fireEvent.click(again);
    await d.findByText(/386 处片段$/);
    await d.findByRole("checkbox", { name: /翻译策略.*40 处/ });
    expect(go(dialog).disabled).toBe(false);
  });

  it("starts the export, closes, downloads the file and remembers the software", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { page, dialog } = await fromLayer();
    await within(dialog).findByText(/386 处片段$/);
    choose(dialog, "NVivo");
    fireEvent.click(go(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.filter(([path]) => path.endsWith("/qdpx"))).toEqual([["/projects/p1/qdpx", { corpus_id: "c1", documents: "coded", layer_ids: ["err"], software: "nvivo" }]]);
    await screen.findByText("导出完成");
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect((click.mock.contexts[0] as HTMLAnchorElement).getAttribute("href")).toBe("/api/jobs/j1/download");
    page.unmount();
    const next = (await fromLayer()).dialog;
    expect(software(next).find((b) => b.getAttribute("aria-selected") === "true")?.textContent).toBe("NVivo");
  });

  it("stays open with the reason when the export is refused", async () => {
    api.start = () => refuse(404, "标注层不存在");
    const { dialog } = await fromLayer();
    await within(dialog).findByText(/386 处片段$/);
    choose(dialog, "其他");
    fireEvent.click(go(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("导出失败：标注层不存在");
    expect(go(dialog).disabled).toBe(false);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /翻译策略/ })); // another selection, another answer
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});

describe("the dialog from the corpus drawer", () => {
  it("takes all documents and no layer", async () => {
    const dialog = await fromCorpus();
    await within(dialog).findByText("1,000 篇 · 52,310 字");
    expect(scope(dialog)).toBe("全部文档（1,000 篇）");
    expect(within(dialog).getAllByRole<HTMLInputElement>("checkbox").some((b) => b.checked)).toBe(false);
  });

  it("says that there is no span layer, and names what a parallel corpus loses", async () => {
    api.corpus = { ...corpus, parallel: true };
    api.layers = [POS, layer("dep", "dep", "依存"), layer("rel", "relation", "关系"), layer("al", "alignment", "对齐", { corpus_id: "c0", tgt_corpus_id: "c1" })];
    const dialog = await fromCorpus();
    await within(dialog).findByText("1,000 篇 · 52,310 字");
    expect(within(dialog).getByText("这个语料没有片段标注")).toBeTruthy();
    expect(within(dialog).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["关系、词性、依存与对齐标注", "译文与原文的对齐（两边各为一篇文档）"]);
  });

  it.each([
    ["还没有文档", { stats: { documents: 0, sentences: 0, tokens: 0 } }],
    ["正在导入，完成后可导出", { status: "importing" }],
  ])("is off with the reason: %s", async (why, more) => {
    api.corpus = { ...corpus, ...more };
    show("/p/p1/corpora");
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "导出 .qdpx" });
    expect(button.disabled).toBe(true);
    fireEvent.mouseEnter(button.parentElement!);
    expect((await screen.findByRole("tooltip")).textContent).toBe(why);
  });

  it("asks the demo visitor to sign in, and is not there without a project", async () => {
    api.demo = true;
    const { unmount } = show("/p/p1/corpora");
    fireEvent.click(await screen.findByRole("button", { name: "导出 .qdpx" }));
    expect(await screen.findByText("登录后可导出")).toBeTruthy();
    expect(api.calls).toEqual([]);
    unmount();
    api.demo = false;
    show("/admin");
    await screen.findByText("学习者作文");
    expect(screen.queryByRole("button", { name: "导出 .qdpx" })).toBeNull();
  });
});

describe("the help section", () => {
  it("is where the dialog links to, and states what was checked", async () => {
    const dialog = await fromCorpus();
    const link = within(dialog).getByRole<HTMLAnchorElement>("link", { name: "打开后有什么不同" });
    expect(link.getAttribute("href")).toBe("/p/p1/help#help-export");
    expect(link.target).toBe("_blank");
    show("/p/p1/help");
    const section = document.getElementById("help-export")!;
    expect(within(section).getByRole("heading", { name: "导出到其他质性分析软件" })).toBeTruthy();
    expect(section.textContent).toContain("已用 QualCoder 4.0 核对，MAXQDA、NVivo、ATLAS.ti 未核对。在其他软件里继续编的码带不回平台。");
  });
});
