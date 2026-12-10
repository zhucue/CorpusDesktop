import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App, Form } from "antd";
import { useState, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, Job } from "../src/api";
import { TaskTray } from "../src/components/global/TaskTray";
import CorpusDrawer from "../src/features/corpora/CorpusDrawer";
import Jobs from "../src/features/jobs/Jobs";
import { recordSubmittedJob } from "../src/lib/data";
import { useTableMapping } from "../src/features/corpora/TableMapping";
import UploadDialog, { importSummary, uploadFiles } from "../src/features/corpora/UploadDialog";
import {
  detectChineseScript,
  firstSentencePreviewTokens,
  isChineseSample,
  isSegmentedSample,
  segmentationLabel,
  useZhSegmentation,
  ZhSegmentationFields,
} from "../src/features/corpora/zhSegment";

vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

configure({ asyncUtilTimeout: 8000 });
afterEach(() => vi.restoreAllMocks());
vi.setConfig({ testTimeout: 30000 });

// Node globals in the test runner; the web tsconfig has no @types/node.
declare const process: { env: Record<string, string | undefined>; cwd(): string };

const SEGMENTED_HANT = "環境 保護 署 為 這 個 國 會 進行 研究 。 他們 說 這 是 學問 。\n第二 段 。";
const UNSEGMENTED_HANS = "这是一段没有空格的中文文本，用来测试自动识别。我们研究语言与社会的关系。";

function Harness({ files, language, corpusLanguage }: { files: File[]; language?: string; corpusLanguage?: string }) {
  const table = useTableMapping(files);
  const state = useZhSegmentation(files, language, table, corpusLanguage);
  return (
    <Form>
      <ZhSegmentationFields state={state} />
      <output data-testid="submit">{[state.submitLanguage, state.submitSegmentation, state.submitZhScript].join(" ")}</output>
      <output data-testid="state">{`${table.mapping ? "mapped" : "-"} ${state.detecting ? "detecting" : "ready"}`}</output>
    </Form>
  );
}

function renderFields(files: File[], language = "auto", corpusLanguage?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <Harness files={files} language={language} corpusLanguage={corpusLanguage} />
      </App>
    </QueryClientProvider>,
  );
}

const txt = (name: string, text: string | Uint8Array) => new File([text as BlobPart], name, { type: "text/plain" });
const submitted = () => screen.getByTestId("submit").textContent;
const radio = (name: string) => screen.getByRole("radio", { name }) as HTMLInputElement;

describe("detection rules (contracts/p13.md §3.3)", () => {
  it("30% of Han pairs separated by spaces marks a sample segmented; script by the 69 pairs", () => {
    expect(isSegmentedSample(SEGMENTED_HANT)).toBe(true);
    expect(isSegmentedSample(UNSEGMENTED_HANS)).toBe(false);
    expect(isSegmentedSample("English text only")).toBe(false);
    expect(detectChineseScript(SEGMENTED_HANT)).toBe("traditional");
    expect(detectChineseScript(UNSEGMENTED_HANS)).toBe("simplified");
    expect(detectChineseScript("语言与社会")).toBe(null); // fewer than 5 of the paired characters
    expect(detectChineseScript("这个国会來對過還發經學問")).toBe("mixed");
    // one word per line: line breaks count as whitespace
    expect(isSegmentedSample("研究\n语言\n标注\n方法")).toBe(true);
    // table rows are separate documents: no boundary between them
    expect(isSegmentedSample("没有空格的一整段", "另一行也没有空格")).toBe(false);
  });

  it("language: the server's kana-first rule, so Japanese with kanji is not Chinese", () => {
    expect(isChineseSample("東京 都市 研究 について")).toBe(false);
    expect(isChineseSample(SEGMENTED_HANT)).toBe(true);
    expect(isChineseSample("语料 corpus 研究 research")).toBe(true);
  });

  it("preview: the first sentence ends after a token ending with sentence-final punctuation, plus closing quotes", () => {
    expect(firstSentencePreviewTokens("甲。乙 丙 。 」 丁 戊")).toEqual({ tokens: ["甲。乙", "丙", "。", "」"], truncated: false });
    const long = Array.from({ length: 15 }, (_, i) => `词${i}`).join(" ") + " 。";
    expect(firstSentencePreviewTokens(long)).toEqual({ tokens: Array.from({ length: 12 }, (_, i) => `词${i}`), truncated: true });
    expect(firstSentencePreviewTokens("\n\n  第一 行\n第二 行")).toEqual({ tokens: ["第一", "行"], truncated: false });
    // only tokens made of final punctuation or closing quotes join the sentence before them
    expect(firstSentencePreviewTokens("甲。 乙。 丙。 丁")).toEqual({ tokens: ["甲。"], truncated: false });
  });

  it("corpus summary label", () => {
    expect(segmentationLabel({ mode: "whitespace", auto: 0, whitespace: 50 })).toBe("保留原分词（按空格）");
    expect(segmentationLabel({ mode: "auto", auto: 3, whitespace: 0 })).toBe("自动分词");
    expect(segmentationLabel({ mode: "mixed", auto: 1200, whitespace: 3 })).toBe("自动分词 1,200 篇 · 保留原分词 3 篇");
  });
});

describe("upload dialog: Chinese segmentation (frontend-design §4.16.3)", () => {
  it("no files: no segmentation group", () => {
    renderFields([]);
    expect(screen.queryByText("中文分词")).toBeNull();
    expect(submitted()).toBe("auto auto auto");
  });

  it("segmented traditional text: selects keeping the segmentation, shows the preview, switches back in one click", async () => {
    renderFields([txt("a.txt", SEGMENTED_HANT)]);
    expect(await screen.findByText("检测到文本已用空格分词（繁体），已选择保留原分词。")).toBeTruthy();
    expect(radio("保留原分词（按空格）").checked).toBe(true);
    expect(screen.getByText("切分预览（a.txt）")).toBeTruthy();
    const pills = [...document.querySelectorAll(".tok-pill")].map((e) => e.textContent);
    expect(pills).toEqual(["環境", "保護", "署", "為", "這", "個", "國", "會", "進行", "研究", "。"]);
    expect(submitted()).toBe("auto whitespace auto");

    fireEvent.click(screen.getByRole("button", { name: "改用自动分词" }));
    await waitFor(() => expect(radio("自动分词").checked).toBe(true));
    expect(screen.queryByText("检测到文本已用空格分词（繁体），已选择保留原分词。")).toBeNull();
    expect(screen.queryByText("切分预览（a.txt）")).toBeNull();
    expect(screen.getByText("检测到繁体中文，将使用繁体词典分词。")).toBeTruthy();
    expect(submitted()).toBe("auto auto auto");
  });

  it("some files without spaces: lists them and keeps automatic segmentation", async () => {
    renderFields([txt("a.txt", SEGMENTED_HANT), txt("b.txt", UNSEGMENTED_HANS)]);
    expect(await screen.findByText("以下文件未检测到空格：b.txt")).toBeTruthy();
    expect(radio("自动分词").checked).toBe(true);
    expect(submitted()).toBe("auto auto auto");
  });

  it("keep-segmentation chosen by hand: no space warning for text that has spaces, as the server judges (B39)", async () => {
    for (const [name, text] of [
      ["s.txt", "甲。 乙。 丙。 丁"],
      ["q.txt", "甲 ？ 」 乙 。 丙"],
      ["f.txt", "甲。\u3000乙。\u3000丙"],
    ]) {
      const view = renderFields([txt(name, text)], "zh");
      await screen.findByText("中文分词");
      fireEvent.click(radio("保留原分词（按空格）"));
      await waitFor(() => expect(submitted()).toBe("zh whitespace auto"));
      expect(screen.queryByText(/未检测到空格/)).toBeNull();
      view.unmount();
    }
    // spaces only at the ends of a line are trimmed by the parser: no word boundary, so the warning shows
    renderFields([txt("t.txt", "  没有空格的一整段汉字。  \n\u3000第二行同样没有空格。")], "zh");
    await screen.findByText("中文分词");
    fireEvent.click(radio("保留原分词（按空格）"));
    expect(await screen.findByText("所选文件未检测到空格，保留原分词会把两个空格之间的整串汉字算作一个词。")).toBeTruthy();
  });

  it("choosing keep-segmentation for text without spaces warns and offers automatic segmentation", async () => {
    renderFields([txt("c.txt", UNSEGMENTED_HANS)], "zh");
    await screen.findByText("中文分词");
    fireEvent.click(radio("保留原分词（按空格）"));
    expect(await screen.findByText("所选文件未检测到空格，保留原分词会把两个空格之间的整串汉字算作一个词。")).toBeTruthy();
    expect(submitted()).toBe("zh whitespace auto");
    fireEvent.click(screen.getByRole("button", { name: "改用自动分词" }));
    await waitFor(() => expect(submitted()).toBe("zh auto auto"));
  });

  it("Japanese with kanji under automatic language: no Chinese segmentation group", async () => {
    renderFields([txt("j.txt", "東京 都市 研究 について 。")]);
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText("中文分词")).toBeNull();
    expect(submitted()).toBe("auto auto auto");
  });

  it("one word per line is taken as segmented", async () => {
    renderFields([txt("w.txt", "研究\n语言\n标注\n方法")]);
    await waitFor(() => expect(submitted()).toBe("auto whitespace auto"));
  });

  it("segmented TXT with a DOCX: the DOCX is not sampled, so the choice is left to the user", async () => {
    renderFields([txt("a.txt", SEGMENTED_HANT), new File(["x"], "b.docx")]);
    expect(await screen.findByText("DOCX 与 PDF 不自动识别空格分词，已分词的文件请手动选择‘保留原分词（按空格）’。")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(radio("自动分词").checked).toBe(true);
    expect(screen.queryByText(/已选择保留原分词/)).toBeNull();
    expect(submitted()).toBe("auto auto auto");
  });

  it("every table is sampled by its text column", async () => {
    const rows: Record<string, string[][]> = {
      "a.csv": [["1", "已经 用 空格 切好 的 句子 。"], ["2", "第二 行 也 切好 了 。"]],
      "b.csv": [["1", "这一张表的正文没有经过分词。"], ["2", "第二行同样没有空格。"]],
      "c.csv": [["1", "另 一张 表 也 切好 了 。"]],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const name = ((init!.body as FormData).get("file") as File).name;
      const body = { columns: ["id", "text"], rows: rows[name], defaults: { text: ["text"], title: null, language: null, metadata: null } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const csv = (name: string) => new File(["id,text\n"], name, { type: "text/csv" });
    const view = renderFields([csv("a.csv"), csv("b.csv")]);
    expect(await screen.findByText("以下文件未检测到空格：b.csv")).toBeTruthy();
    expect(radio("自动分词").checked).toBe(true);
    view.unmount();

    renderFields([csv("a.csv"), csv("c.csv")]);
    expect(await screen.findByText("检测到文本已用空格分词，已选择保留原分词。")).toBeTruthy();
    expect(submitted()).toBe("auto whitespace auto");
  });

  it("automatic language: each table row is a document; one row not in Chinese hides the Chinese group", async () => {
    const tables: Record<string, { columns: string[]; rows: string[][]; language: string | null }> = {
      "zh-en.csv": { columns: ["id", "text"], rows: [["1", "语言 研究 方法"], ["2", "We study how language changes across generations."]], language: null },
      "zh-ja.csv": { columns: ["id", "text"], rows: [["1", "语言 研究 方法 ".repeat(15).trim()], ["2", "東京 都市 研究 について"]], language: null },
      "col-en.csv": { columns: ["id", "text", "lang"], rows: [["1", "语言 研究 方法", "zh"], ["2", "术语 对照 表", "en"]], language: "lang" },
      "col-zh.csv": { columns: ["id", "text", "lang"], rows: [["1", "语言 研究 方法", "zh-Hans"], ["2", "术语 对照 表", "cmn"]], language: "lang" },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const t = tables[((init!.body as FormData).get("file") as File).name];
      const body = { columns: t.columns, rows: t.rows, defaults: { text: ["text"], title: null, language: t.language, metadata: null } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const csv = (name: string) => new File(["id,text\n"], name, { type: "text/csv" });
    // the rows joined would pass as Chinese (Han above 10%, kana under 5%); row by row they do not
    expect(isChineseSample(tables["zh-en.csv"].rows.map((r) => r[1]).join("\n"))).toBe(true);
    expect(isChineseSample(tables["zh-ja.csv"].rows.map((r) => r[1]).join("\n"))).toBe(true);
    for (const name of ["zh-en.csv", "zh-ja.csv", "col-en.csv"]) {
      const view = renderFields([csv(name)]);
      await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("mapped ready"));
      expect(screen.queryByText("中文分词")).toBeNull();
      expect(submitted()).toBe("auto auto auto");
      view.unmount();
    }
    renderFields([csv("col-zh.csv")]);
    expect(await screen.findByText("检测到文本已用空格分词，已选择保留原分词。")).toBeTruthy();
    expect(submitted()).toBe("auto whitespace auto");
  });

  it("clearing the files resets a choice made by hand", async () => {
    const file = txt("a.txt", SEGMENTED_HANT);
    function Batch() {
      const [files, setFiles] = useState<File[]>([file]);
      return (
        <>
          <Harness files={files} language="auto" />
          <button type="button" onClick={() => setFiles([])}>
            清空
          </button>
          <button type="button" onClick={() => setFiles([file])}>
            重选
          </button>
        </>
      );
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App>
          <Batch />
        </App>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(submitted()).toBe("auto whitespace auto"));
    fireEvent.click(screen.getByRole("button", { name: "改用自动分词" }));
    await waitFor(() => expect(submitted()).toBe("auto auto auto"));
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    await waitFor(() => expect(screen.queryByText("中文分词")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "重选" }));
    await waitFor(() => expect(submitted()).toBe("auto whitespace auto"));
  });

  it("explicit traditional Chinese sends zh with zh_script hant", async () => {
    renderFields([txt("a.txt", SEGMENTED_HANT)], "zh-Hant");
    await waitFor(() => expect(submitted()).toBe("zh whitespace hant"));
  });

  it("DOCX / PDF only: chosen by hand; CoNLL-U, TMX and other languages: no group", async () => {
    const docx = new File(["x"], "a.docx");
    const view = renderFields([docx], "auto", "zh");
    expect(screen.getByText("DOCX 与 PDF 不自动识别空格分词，已分词的文件请手动选择‘保留原分词（按空格）’。")).toBeTruthy();
    expect(submitted()).toBe("auto auto auto");
    view.unmount();

    for (const [files, language] of [
      [[txt("t.conllu", "1\t我\t我\tPRON\t_\t_\t0\troot\t_\t_\n")], "zh"],
      [[new File(["<tmx/>"], "p.tmx")], "zh"],
      [[txt("a.txt", SEGMENTED_HANT)], "en"],
    ] as [File[], string][]) {
      const v = renderFields(files, language);
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByText("中文分词")).toBeNull();
      expect(submitted()?.endsWith("auto auto")).toBe(true);
      v.unmount();
    }
  });
});

describe("upload request and result", () => {
  it("sends segmentation and zh_script only when they differ from automatic", async () => {
    const bodies: FormData[] = [];
    class FakeXhr {
      upload = {};
      status = 200;
      responseText = '{"id":"j1"}';
      withCredentials = false;
      onload?: () => void;
      open() {}
      send(body: FormData) {
        bodies.push(body);
        this.onload?.();
      }
      abort() {}
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    await uploadFiles("c1", [txt("a.txt", SEGMENTED_HANT)], "zh", undefined, null, { segmentation: "whitespace", zhScript: "hant" });
    await uploadFiles("c1", [txt("a.txt", SEGMENTED_HANT)], "zh", undefined, null, { segmentation: "auto", zhScript: "auto" });
    vi.unstubAllGlobals();
    expect([bodies[0].get("segmentation"), bodies[0].get("zh_script")]).toEqual(["whitespace", "hant"]);
    expect([bodies[1].get("segmentation"), bodies[1].get("zh_script")]).toEqual([null, null]);
  });

  it("re-uploading stored text tells how to change the segmentation", () => {
    const job = (result: Record<string, unknown>) => ({ result }) as unknown as Job;
    const msg = "正文已存在，已跳过；要改分词方式，先删除该文档再上传";
    expect(importSummary(job({ documents: 0, skipped_duplicates: 1, duplicates: ["a.txt"], duplicate_message: msg }))).toBe(`${msg}（a.txt）`);
    expect(importSummary(job({ documents: 2, skipped_duplicates: 0, duplicates: [] }))).toBe("导入完成：2 篇");
  });
});

// review counterexample: two CSVs, both segmented ("语言研究 法 词 句", "数据分析 字 词 句"); the second preview comes
// back later. Submitting at any moment must send what the finished detection gives.
describe("uploading waits for the detection of the whole batch", () => {
  const ROWS: Record<string, string[][]> = { "a.csv": [["1", "语言研究 法 词 句"]], "b.csv": [["1", "数据分析 字 词 句"]] };
  const corpusC1 = {
    id: "c1",
    project_id: "p1",
    name: "上传目标",
    language: "auto",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { documents: 0, sentences: 0, tokens: 0 },
    index_version: null,
    meta: {},
    segmentation: null,
    created_at: "2026-12-01T00:00:00Z",
  } as unknown as Corpus;

  /** Previews answer at once except those held until release(name); failing ones answer 422. */
  function mockServer(failing: string[] = []) {
    const gates: Record<string, () => void> = {};
    const held: Record<string, Promise<void>> = {
      "b.csv": new Promise<void>((r) => {
        gates["b.csv"] = r;
      }),
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://x").pathname;
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (path === "/api/imports/preview") {
        const name = ((init!.body as FormData).get("file") as File).name;
        await held[name];
        if (failing.includes(name)) return json({ error: { code: "PARSE_ERROR", message: `${name} 无法解析` } }, 422);
        return json({ columns: ["id", "text"], rows: ROWS[name], defaults: { text: ["text"], title: null, language: null, metadata: null } });
      }
      if (path === "/api/auth/me") return json({ id: "u1", email: "me@x.edu", display_name: "me", is_admin: false });
      if (path === "/api/projects/p1") return json({ id: "p1", name: "P", role: "owner", created_at: "" });
      if (path === "/api/corpora/c1") return json(corpusC1);
      if (path === "/api/corpora/c1/documents") return json({ items: [], total: 0 });
      if (path === "/api/corpora/c1/semantic-index") return json({ status: "none" });
      return json([]);
    });
    const bodies: FormData[] = [];
    class FakeXhr {
      upload = {};
      status = 200;
      responseText = '{"id":"j1"}';
      withCredentials = false;
      onload?: () => void;
      open() {}
      send(body: FormData) {
        bodies.push(body);
        this.onload?.();
      }
      abort() {}
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    return { release: (name: string) => gates[name](), bodies };
  }

  const csv = (name: string) => new File(["id,text\n"], name, { type: "text/csv" });
  const pick = async (files: File[]) => {
    await waitFor(() => expect(document.querySelector('input[type="file"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
  };
  // role queries are slow on these large trees: the button and the segmented choice by class
  const button = (selector: string) => document.querySelector(selector) as HTMLButtonElement;
  const chosen = () => document.querySelector(".zh-seg-group .ant-segmented-item-selected")?.textContent;

  function renderInRouter(node: ReactNode, path: string, route: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <App>
            <Routes>
              <Route path={route} element={node} />
            </Routes>
          </App>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  afterEach(() => vi.unstubAllGlobals());

  const okButton = () => button(".ant-modal-footer .ant-btn-primary");

  it("upload dialog: greyed out while a preview is out, then sends the finished detection", async () => {
    const server = mockServer();
    renderInRouter(<UploadDialog open projectId="p1" corpora={[corpusC1]} corpusId="c1" onClose={() => {}} />, "/p/p1/corpora", "/p/:projectId/corpora");
    await pick([csv("a.csv"), csv("b.csv")]);
    await screen.findByText("列映射"); // a.csv is in, b.csv is still out
    expect(okButton().textContent).toBe("正在识别…");
    expect(okButton().disabled).toBe(true);
    fireEvent.click(okButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(server.bodies).toHaveLength(0);

    server.release("b.csv");
    await waitFor(() => expect(okButton().disabled).toBe(false));
    expect(okButton().textContent?.replace(/\s/g, "")).toBe("上传");
    expect(chosen()).toBe("保留原分词（按空格）");
    fireEvent.click(okButton());
    await waitFor(() => expect(server.bodies).toHaveLength(1));
    expect(server.bodies[0].get("segmentation")).toBe("whitespace");
  });

  it("upload dialog: a failed preview ends the wait; that table counts as not sampled", async () => {
    const server = mockServer(["b.csv"]);
    renderInRouter(<UploadDialog open projectId="p1" corpora={[corpusC1]} corpusId="c1" onClose={() => {}} />, "/p/p1/corpora", "/p/:projectId/corpora");
    await pick([csv("a.csv"), csv("b.csv")]);
    await screen.findByText("列映射");
    expect(okButton().disabled).toBe(true);
    server.release("b.csv");
    await waitFor(() => expect(okButton().disabled).toBe(false));
    expect(chosen()).toBe("自动分词");
    fireEvent.click(okButton());
    await waitFor(() => expect(server.bodies).toHaveLength(1));
    expect(server.bodies[0].get("segmentation")).toBeNull();
  });

  it("corpus drawer upload tab: the same wait", async () => {
    const server = mockServer();
    renderInRouter(<CorpusDrawer corpusId="c1" onClose={() => {}} />, "/p/p1/corpora/c1", "/p/:projectId/corpora/:corpusId");
    fireEvent.click(await screen.findByText("上传", { selector: ".ant-tabs-tab-btn" }));
    await pick([csv("a.csv"), csv("b.csv")]);
    await screen.findByText("列映射");
    const submit = () => button('.ant-tabs-tabpane-active button[type="submit"]');
    expect(submit().textContent).toBe("正在识别…");
    expect(submit().disabled).toBe(true);
    server.release("b.csv");
    await waitFor(() => expect(submit().disabled).toBe(false));
    expect(submit().textContent).toBe("上传");
    expect(chosen()).toBe("保留原分词（按空格）");
    fireEvent.click(submit());
    await waitFor(() => expect(server.bodies).toHaveLength(1));
    expect(server.bodies[0].get("segmentation")).toBe("whitespace");
  });
});

describe("import results", () => {
  const DUP = "正文已存在，已跳过；要改分词方式，先删除该文档再上传";
  const done = (id: string, result: Record<string, unknown>): Job =>
    ({
      id,
      project_id: "p1",
      kind: "import",
      state: "succeeded",
      progress: { done: 1, total: 1, message: "" },
      result,
      error: null,
      created_at: new Date(Date.now() - 60_000).toISOString(),
      finished_at: new Date().toISOString(),
      owner_id: "u1",
      owner_email: "me@x.edu",
      summary: "语料 EEB",
    }) as unknown as Job;

  function mockApi(routes: (path: string) => unknown) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://x").pathname;
      const body =
        path === "/api/auth/me"
          ? { id: "u1", email: "me@x.edu", display_name: "me", is_admin: false }
          : path === "/api/projects/p1"
            ? { id: "p1", name: "P", role: "owner", created_at: "" }
            : (routes(path) ?? { items: [], total: 0 });
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
  }

  it("the task tray tells each import its own result and warnings", async () => {
    let items: Job[] = [];
    mockApi((path) => (path === "/api/projects/p1/jobs" ? { items, total: items.length } : null));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/p/p1/corpora"]}>
          <App>
            <TaskTray projectId="p1" open={false} onToggle={() => {}} />
          </App>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(client.getQueryState(["jobs", "p1", "tray"])?.status).toBe("success"));
    recordSubmittedJob("ja");
    recordSubmittedJob("jb");
    items = [
      done("ja", { documents: 2, sentences: 4, tokens: 20, skipped_duplicates: 0, duplicates: [], warnings: ["a.txt：未检测到空格，整段汉字按一个词计"] }),
      done("jb", { documents: 0, sentences: 0, tokens: 0, skipped_duplicates: 1, duplicates: ["b.txt"], duplicate_message: DUP }),
    ];
    await client.invalidateQueries({ queryKey: ["jobs", "p1"] });
    expect(await screen.findByText("导入完成：2 篇")).toBeTruthy();
    expect(screen.getByText("a.txt：未检测到空格，整段汉字按一个词计")).toBeTruthy();
    expect(screen.getByText(`${DUP}（b.txt）`)).toBeTruthy();
  });

  it("the jobs page keeps an import's duplicate note and warnings, three at most", async () => {
    const warnings = ["a.txt：未检测到空格，整段汉字按一个词计", "b.txt：词与词之间只有换行，每行按一个词、一句计", "c.txt：未检测到空格，整段汉字按一个词计", "d.txt：未检测到空格，整段汉字按一个词计"];
    const j = done("j1", { documents: 3, sentences: 9, tokens: 40, skipped_duplicates: 1, duplicates: ["e.txt"], duplicate_message: DUP, warnings });
    mockApi((path) =>
      path === "/api/projects/p1/jobs"
        ? { items: [j], total: 1, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 1 } }
        : path === "/api/jobs/j1"
          ? j
          : null,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={["/p/p1/jobs?job=j1"]}>
            <Routes>
              <Route path="/p/:projectId/jobs" element={<Jobs />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    const insp = await screen.findByLabelText("任务详情");
    expect(await within(insp).findByText(`导入完成：3 篇，跳过重复 1 篇（e.txt）；${DUP}`)).toBeTruthy();
    for (const w of warnings.slice(0, 3)) expect(within(insp).getByText(w)).toBeTruthy();
    expect(within(insp).getByText("等 4 条警告")).toBeTruthy();
    expect(within(insp).queryByText(warnings[3])).toBeNull();
    // the list: the result, and "4 条警告" as its own tag so a narrow column never cuts it off (B40)
    const row = screen.getByText("3 篇 · 9 句 · 40 词").closest(".jprog") as HTMLElement;
    const tag = within(row).getByText("4 条警告");
    expect(tag.classList.contains("tag")).toBe(true);
    expect(tag.closest(".ellipsis")).toBeNull();
  });
});

describe("corpus drawer", () => {
  const corpus = (segmentation: Corpus["segmentation"]): Corpus => ({
    id: "c1",
    project_id: "p1",
    name: "EEB 中文",
    language: "zh",
    description: "",
    parallel: false,
    status: "ready",
    error: null,
    stats: { documents: 50, sentences: 1200, tokens: 32938 } as Corpus["stats"],
    index_version: "a1b2",
    meta: {},
    segmentation,
    created_at: "2026-12-01T00:00:00Z",
  });

  function drawer(c: Corpus) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://x").pathname;
      const body =
        path === "/api/auth/me"
          ? { id: "u1", email: "me@x.edu", display_name: "me", is_admin: false }
          : path === "/api/projects/p1"
            ? { id: "p1", name: "P", role: "viewer", created_at: "" }
            : path === "/api/corpora/c1"
              ? c
              : path === "/api/corpora/c1/documents"
                ? { items: [], total: 0 }
                : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={["/p/p1/corpora/c1"]}>
            <Routes>
              <Route path="/p/:projectId/corpora/:corpusId" element={<CorpusDrawer corpusId="c1" onClose={() => {}} />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
  }

  it("shows the segmentation under the counts; nothing without Chinese documents", async () => {
    const view = drawer(corpus({ mode: "mixed", auto: 2, whitespace: 48 }));
    const row = await screen.findByLabelText("分词");
    expect(within(row).getByText("自动分词 2 篇 · 保留原分词 48 篇")).toBeTruthy();
    expect(screen.queryByLabelText("来源与许可")).toBeNull();
    view.unmount();
    vi.restoreAllMocks();

    drawer(corpus(null));
    await screen.findByText("EEB 中文");
    expect(screen.queryByLabelText("分词")).toBeNull();
  });
});

// §9.3: the automatic detection selects keeping the segmentation on eeb_zh_icu and not on the unsegmented Lu Xun
// originals. Local benchmark data only (tests/engine/antconc/loader.py): with ANTCONC_ACCEPTANCE=1 missing data fails.
describe.runIf(process.env.ANTCONC_ACCEPTANCE === "1")("detection on the benchmark corpora", () => {
  async function corpusFiles(key: string): Promise<File[]> {
    const fsName = "node:fs";
    const fs = await import(/* @vite-ignore */ fsName);
    const root = `${process.cwd()}/../../tests/engine/antconc`; // vitest runs in apps/web
    const manifest = JSON.parse(fs.readFileSync(`${root}/manifest.json`, "utf-8"));
    const c = manifest.corpora[key];
    const dir: string = c.path
      ? `${root}/${c.path}`
      : `${process.env.ANTCONC_LUXUN_DIR ?? manifest.local_paths.ANTCONC_LUXUN_DIR}/${c.env_relative}`;
    const names = (fs.readdirSync(dir) as string[]).filter((n) => n.endsWith(".txt")).sort();
    expect(names.length).toBe(c.files);
    return names.map((n) => txt(n, new Uint8Array(fs.readFileSync(`${dir}/${n}`))));
  }

  it("eeb_zh_icu: selected, traditional", async () => {
    renderFields(await corpusFiles("eeb_zh_icu"));
    expect(await screen.findByText("检测到文本已用空格分词（繁体），已选择保留原分词。")).toBeTruthy();
    expect(submitted()).toBe("auto whitespace auto");
  });

  it("unsegmented Lu Xun originals: not selected", async () => {
    renderFields(await corpusFiles("unseg_luxun_orig"));
    await screen.findByText("中文分词");
    await new Promise((r) => setTimeout(r, 200));
    expect(radio("自动分词").checked).toBe(true);
    expect(screen.queryByText(/检测到文本已用空格分词/)).toBeNull();
    expect(submitted()).toBe("auto auto auto");
  });
});
