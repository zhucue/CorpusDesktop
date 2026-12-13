import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlignCheck, Corpus, ImportPair, Job } from "../src/api";
import CorpusDrawer from "../src/features/corpora/CorpusDrawer";
import { allPairedByName, chooseFile, isTwoColumn, matchPairs, newPair, pairKey, readLines, type PairFile } from "../src/features/corpora/linePairs";
import UploadDialog from "../src/features/corpora/UploadDialog";
import { importSummary } from "../src/lib/importResult";

// contracts/p15-import.md: two texts (or one bilingual table) imported line by line
configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 30000 });

const files = (...names: string[]): PairFile[] => names.map((name) => ({ uid: name, name, kind: /\.(csv|tsv|xlsx)$/.test(name) ? "table" : /\.txt$/.test(name) ? "text" : "other" }));
const couples = (list: PairFile[]) => matchPairs([], list).map((p) => [p.source.uid, p.target.uid]);

describe("pairing files (§3.2)", () => {
  it("leaves language and direction marks out of the name", () => {
    for (const name of ["ch1_en.txt", "ch1-ZH.txt", "ch1.cht.txt", "ch1 (中文).txt", "ch1（译文）.txt", "en_ch1.txt", "ch1_zh-CN.txt", "ch1_en-US.txt", "CH1_source.txt", "ch1.txt"])
      expect(pairKey(name), name).toBe("ch1");
    expect(pairKey("token_1.txt")).toBe("token_1"); // marks stand on their own: not the en of token
    expect(pairKey("原文.txt")).toBe(pairKey("译文.txt"));
  });

  it("pairs chapters by name and leaves the others over", () => {
    const names = Array.from({ length: 12 }, (_, i) => `ch${i + 1}`);
    const all = files(...names.flatMap((n) => [`${n}_en.txt`, `${n}_zh.txt`]));
    expect(couples(all)).toEqual(names.map((n) => [`${n}_en.txt`, `${n}_zh.txt`]));
    expect(allPairedByName(all)).toBe(true);
    expect(couples([...all, ...files("notes.txt")])).toHaveLength(12);
    expect(allPairedByName([...all, ...files("notes.txt")])).toBe(false);
    // three files of one name: the user chooses
    expect(couples(files("a_en.txt", "a_zh.txt", "a_ja.txt", "b_en.txt", "b_zh.txt"))).toEqual([["b_en.txt", "b_zh.txt"]]);
  });

  it("source and target by the direction mark, otherwise as chosen; two files whatever their names; a table alone", () => {
    expect(couples(files("ch1_target.txt", "ch1_source.txt"))).toEqual([["ch1_source.txt", "ch1_target.txt"]]);
    expect(couples(files("ch1_zh.txt", "ch1_en.txt"))).toEqual([["ch1_zh.txt", "ch1_en.txt"]]);
    expect(couples(files("Pride.txt", "傲慢与偏见.txt"))).toEqual([["Pride.txt", "傲慢与偏见.txt"]]);
    expect(couples(files("a.xlsx", "b.csv"))).toEqual([["a.xlsx", "a.xlsx"], ["b.csv", "b.csv"]]);
    expect(allPairedByName(files("a.xlsx"))).toBe(false);
    expect(allPairedByName(files("en.txt", "fr.txt", "gbk.txt", "ja.txt"))).toBe(false);
  });

  it("keeps the pairs already there, and a file is only ever in one", () => {
    const first = matchPairs([], files("a_en.txt", "a_zh.txt"));
    expect(matchPairs(first, files("a_en.txt", "a_zh.txt", "b_en.txt", "b_zh.txt"))[0]).toBe(first[0]);
    const pairs = [newPair("a", "b"), newPair("c", "d")];
    const uids = (list: typeof pairs) => list.map((p) => [p.source.uid, p.target.uid]);
    expect(uids(chooseFile(pairs, pairs[0].id, "target", "d"))).toEqual([["a", "d"], ["c", "b"]]);
    expect(uids(chooseFile(pairs, null, "source", "e"))).toEqual([["a", "b"], ["c", "d"], ["e", null]]);
  });

  it("reads lines as the server does, and tells a two-column TXT", async () => {
    const gbk = new Uint8Array([0xc4, 0xe3, 0x0d, 0x0a, 0x0d, 0x0a, 0xba, 0xc3, 0x0a, 0x20, 0x0a]); // 你 · blank · 好 · blank
    expect(await readLines(new File([gbk], "a.txt"), "gb18030")).toEqual(["你", "", "好"]);
    const utf16 = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x0a, 0x00, 0x7d, 0x59]);
    expect(await readLines(new File([utf16], "a.txt"), "utf-16-le")).toEqual(["你", "好"]);
    expect(isTwoColumn("Hello.\t你好。\n\nBye.\t再见。\nnote")).toBe(true);
    expect(isTwoColumn("a\tb\tc\nd\te\tf")).toBe(false);
  });
});

const corpus: Corpus = {
  id: "c1",
  project_id: "p1",
  name: "平行",
  language: "auto",
  description: "",
  parallel: false,
  status: "ready",
  error: null,
  stats: { documents: 0, sentences: 0, tokens: 0 } as Corpus["stats"],
  index_version: null,
  created_at: "2026-12-01T00:00:00Z",
};

/** The server's answer for one request: the pair it was asked about and the names of the files it got. */
type Answer = (pair: ImportPair, names: string[]) => Partial<AlignCheck> | { error: string; sheets?: string[] };
let answer: Answer;
let gate: Promise<void> | null;
let checks: { pair: ImportPair; names: string[] }[];
let uploads: FormData[];
let created: Record<string, unknown>[];

const report = (over: Partial<AlignCheck> = {}): AlignCheck => ({
  source: { lines: 3, encoding: "utf-8", language: "en" },
  target: { lines: 3, encoding: "utf-8", language: "zh" },
  aligned: 3,
  nonblank: null,
  problems: [],
  warnings: [],
  shifts: [],
  ...over,
});
const short = (from = 2): Partial<AlignCheck> => ({
  target: { lines: 2, encoding: "utf-8", language: "zh" },
  problems: [{ code: "LINE_COUNT_MISMATCH", message: "原文 3 行，译文 2 行，译文少 1 行", lines: [] }],
  shifts: [{ from, to: null }],
});

beforeEach(() => {
  answer = () => ({});
  gate = null;
  checks = [];
  uploads = [];
  created = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname;
    if (path === "/api/imports/align-check") {
      const body = init!.body as FormData;
      const asked = { pair: JSON.parse(String(body.get("pair"))) as ImportPair, names: body.getAll("files").map((f) => (f as File).name) };
      checks.push(asked);
      await gate;
      const a = answer(asked.pair, asked.names);
      return "error" in a ? json({ error: { code: "PARSE_ERROR", message: a.error, details: a.sheets && { sheets: a.sheets } } }, 422) : json(report(a));
    }
    if (path === "/api/projects/p1/corpora" && init?.method === "POST") {
      created.push(JSON.parse(String(init.body)));
      return json({ ...corpus, id: "c2" });
    }
    if (path === "/api/corpora/c1") return json(corpus);
    if (path === "/api/corpora/c1/semantic-index") return json({ status: "none" });
    if (path === "/api/auth/me") return json({ id: "u1", email: "me@x.edu", display_name: "me", is_admin: false });
    if (path === "/api/projects/p1") return json({ id: "p1", name: "P", role: "owner", created_at: "" });
    return json({ items: [], total: 0 });
  });
  class FakeXhr {
    upload: { onprogress?: unknown } = {};
    status = 200;
    responseText = JSON.stringify({ id: "j1", state: "queued" });
    onload?: () => void;
    open() {}
    abort() {}
    send(body: FormData) {
      uploads.push(body);
      this.onload?.();
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
});
afterEach(() => vi.unstubAllGlobals());

const txt = (name: string, text: string) => new File([text], name, { type: "text/plain" });
const EN = txt("ch1_en.txt", "One.\nTwo.\nThree.");
const ZH = txt("ch1_zh.txt", "一。\n二。\n三。");

function open(node = <UploadDialog open projectId="p1" corpora={[corpus]} corpusId="c1" onClose={() => {}} />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/p/p1/corpora"]}>
        <App>
          <Routes>
            <Route path="/p/:projectId/corpora" element={node} />
          </Routes>
        </App>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const add = async (...list: File[]) => {
  await waitFor(() => expect(document.querySelector('input[type="file"]')).not.toBeNull());
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: list } });
};
const byText = () => fireEvent.click(screen.getByText("按行对齐的双语"));
const ok = () => document.querySelector(".ant-modal-footer .ant-btn-primary") as HTMLButtonElement;
const ready = () => waitFor(() => expect(ok().disabled).toBe(false));
const send = async () => {
  await ready();
  fireEvent.click(ok());
  await waitFor(() => expect(uploads).toHaveLength(1));
  return { pairs: JSON.parse(String(uploads[0].get("pairs"))) as ImportPair[], body: uploads[0] };
};
const pick = async (label: string, option: string, nth = 0) => {
  const select = document.querySelectorAll(`.pair-map input[aria-label="${label}"]`)[nth].closest(".ant-select")!;
  fireEvent.mouseDown(select.querySelector(".ant-select-selector")!);
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")].find((o) => o.textContent === option);
    expect(found, option).toBeTruthy();
    return found!;
  });
  fireEvent.click(item);
};
const shown = (label: string) => [...document.querySelectorAll(`.pair-map input[aria-label="${label}"]`)].map((i) => i.closest(".ant-select")!.querySelector(".ant-select-selection-item")?.textContent);

describe("upload dialog: line-aligned texts (§3)", () => {
  it("two texts whose names pair up: checked as a pair and uploaded without language or mapping", async () => {
    let release = () => {};
    gate = new Promise((r) => (release = r));
    open();
    await add(EN, ZH);
    await waitFor(() => expect(checks).toHaveLength(1));
    expect(ok().textContent).toBe("正在检查…");
    expect(ok().disabled).toBe(true);
    release();
    expect(await screen.findByText("文件名成对，已按双语导入")).toBeTruthy();
    expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
    expect(screen.queryByText("语言", { selector: "label" })).toBeNull();
    expect(shown("原文")).toEqual(["ch1_en.txt"]);
    expect(shown("原文语言")).toEqual(["英语"]);
    expect(shown("译文语言")).toEqual(["中文（自动）"]);
    expect(checks).toEqual([{ pair: { source: { file: 0 }, target: { file: 1 } }, names: ["ch1_en.txt", "ch1_zh.txt"] }]);

    fireEvent.click(screen.getByText("交换原文与译文"));
    await waitFor(() => expect(shown("原文")).toEqual(["ch1_zh.txt"]));
    const { pairs, body } = await send();
    expect(pairs).toEqual([{ source: { file: 1, language: "zh" }, target: { file: 0, language: "en" } }]);
    expect(body.getAll("files").map((f) => (f as File).name)).toEqual(["ch1_en.txt", "ch1_zh.txt"]);
    expect(body.has("language") || body.has("mapping")).toBe(false);
  });

  it("a click on the mode holds: names no longer change it", async () => {
    open();
    await add(EN, ZH);
    fireEvent.click(await screen.findByText("改为逐个文件"));
    expect(screen.queryByText("文件名成对，已按双语导入")).toBeNull();
    expect(screen.getByText("语言", { selector: "label" })).toBeTruthy();
    await add(txt("ch2_en.txt", "One."), txt("ch2_zh.txt", "一。"));
    await screen.findByText("ch2_zh.txt");
    await ready();
    expect(document.querySelector(".pair-map")).toBeNull();
    fireEvent.click(ok());
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].get("language")).toBe("auto");
    expect(uploads[0].has("pairs")).toBe(false);
  });

  it("one line short: opens at the place, and only the corrected side is chosen again", async () => {
    answer = (_, names) => (names[1] === "fixed.txt" ? {} : short());
    open();
    await add(EN, txt("ch1_zh.txt", "一。\n二。三。"));
    expect(await screen.findByText("原文 3 行，译文 2 行，译文少 1 行")).toBeTruthy();
    expect(screen.getByText("可能从第 2 行附近开始错开")).toBeTruthy();
    const row = await waitFor(() => document.querySelector("tr.shift.current") ?? Promise.reject(new Error("no row")));
    expect([...row.querySelectorAll("td")].map((c) => c.textContent)).toEqual(["2", "Two.", "二。三。"]);
    expect(ok().disabled).toBe(true);

    await pick("译文语言", "中文（繁体）");
    await waitFor(() => expect(checks.at(-1)!.pair.target.language).toBe("zh"));
    const again = screen.getByText("重新选择译文").closest(".ant-upload")!.querySelector("input")!;
    fireEvent.change(again, { target: { files: [txt("fixed.txt", "一。\n二。\n三。")] } });
    expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
    expect(document.querySelector(".pair-scroll")).toBeNull();
    expect(checks.at(-1)!.names).toEqual(["ch1_en.txt", "fixed.txt"]);
    expect(shown("译文语言")).toEqual(["中文（繁体）"]);
    const { pairs, body } = await send();
    expect(pairs[0].target).toEqual({ file: 1, language: "zh", zh_script: "hant" });
    expect(body.has("zh_script")).toBe(false);
  });

  it("each pair has its own Chinese script, sent as chosen", async () => {
    open();
    await add(EN, ZH, txt("ch2_en.txt", "One."), txt("ch2_zh.txt", "一。"), txt("ch3_en.txt", "One."), txt("ch3_zh.txt", "一。"));
    await ready();
    await pick("译文语言", "中文（简体）", 0);
    await pick("译文语言", "中文（繁体）", 1);
    expect(shown("译文语言")).toEqual(["中文（简体）", "中文（繁体）", "中文（自动）"]);
    const { pairs, body } = await send();
    expect(pairs.map((p) => [p.source.zh_script, p.target.zh_script])).toEqual([[undefined, "hans"], [undefined, "hant"], [undefined, undefined]]);
    expect(body.has("zh_script")).toBe(false);
  });

  it("moves between places and to a line", async () => {
    const lines = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i + 1}`).join("\n");
    answer = () => ({ ...short(), source: { lines: 90, encoding: "utf-8", language: "en" }, target: { lines: 87, encoding: "utf-8", language: "zh" }, shifts: [{ from: 20, to: null }, { from: 21, to: null }, { from: 70, to: null }] });
    open();
    await add(txt("a_en.txt", lines(90, "s")), txt("a_zh.txt", lines(87, "t")));
    const at = () => document.querySelector("tr.current td")?.textContent;
    await waitFor(() => expect(at()).toBe("20"));
    expect(document.querySelectorAll(".pair-scroll tbody tr")).toHaveLength(21);
    fireEvent.click(screen.getByText("下一处")); // 20 and 21 are one place
    expect(at()).toBe("70");
    expect(screen.getByText("可能从第 70 行附近开始错开")).toBeTruthy();
    fireEvent.click(screen.getByText("前 20 行"));
    expect(at()).toBe("50");
    fireEvent.change(screen.getByLabelText("行号"), { target: { value: "88" } });
    expect(at()).toBe("88");
    fireEvent.click(screen.getByText("后 20 行"));
    expect([...document.querySelectorAll("tr.current td")].map((c) => c.textContent)).toEqual(["90", "s90", ""]);
  });

  it("blank lines in different places: left out, each side with its own line numbers, and put back", async () => {
    answer = (p) => (p.skip_blank ? { nonblank: 3 } : { ...short(), source: { lines: 4, encoding: "utf-8", language: "en" }, target: { lines: 3, encoding: "utf-8", language: "zh" }, nonblank: 3 });
    open();
    await add(txt("a_en.txt", "One.\n\nTwo.\nThree."), txt("a_zh.txt", "一。\n二。\n三。"));
    expect(await screen.findByText("去掉空行后两侧都是 3 行")).toBeTruthy();
    fireEvent.click(screen.getByText("忽略空行"));
    expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
    await waitFor(() => expect([...document.querySelectorAll(".pair-scroll tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent))).toEqual([["1", "One.", "1", "一。"], ["3", "Two.", "2", "二。"], ["4", "Three.", "3", "三。"]]));
    fireEvent.click(screen.getByText("恢复空行"));
    await waitFor(() => expect(ok().disabled).toBe(true));
    fireEvent.click(await screen.findByText("忽略空行"));
    expect((await send()).pairs[0].skip_blank).toBe(true);
  });

  it("files left over and files of other kinds block; they can be paired or removed", async () => {
    open();
    await add(EN, ZH, txt("notes.txt", "Notes."), txt("笔记.txt", "笔记。"), txt("book.tmx", "<tmx/>"));
    expect(document.querySelector(".pair-map")).toBeNull(); // the names do not all pair up
    byText();
    expect(await screen.findByText(/未配对/)).toBeTruthy();
    expect(screen.getByText("TMX 自带对齐，请改为逐个文件")).toBeTruthy();
    await waitFor(() => expect(checks).toHaveLength(1));
    expect(ok().disabled).toBe(true);
    await pick("原文", "notes.txt", 1);
    await pick("译文", "笔记.txt", 1);
    await waitFor(() => expect(checks).toHaveLength(2));
    expect(checks[1].names).toEqual(["notes.txt", "笔记.txt"]);
    expect(screen.queryByText(/未配对/)).toBeNull();
    fireEvent.click(screen.getByLabelText("移除 book.tmx"));
    await ready();
    fireEvent.click(screen.getAllByLabelText("移除这一对")[0]);
    const { pairs, body } = await send();
    expect(pairs.map((p) => [p.source.file, p.target.file])).toEqual([[0, 1]]);
    expect(body.getAll("files").map((f) => (f as File).name)).toEqual(["notes.txt", "笔记.txt"]);
  });

  it("a bilingual table: worksheet, columns and header row; the first rows follow the columns", async () => {
    const rows = [["1", "One.", "一。"], ["2", "Two.", "二。"]];
    answer = (p) => {
      const [a, b] = [p.source.column ?? 1, p.target.column ?? 2];
      const language = (c: number) => ["en", "en", "zh"][c];
      return {
        source: { lines: 2, encoding: null, language: p.source.language ?? language(a), column: a },
        target: { lines: 2, encoding: null, language: p.target.language ?? language(b), column: b },
        columns: ["编号", "英文", "中文"],
        sheets: ["封面", "术语", "对照"],
        sheet: p.sheet ?? "术语",
        header: p.header ?? true,
        rows,
      };
    };
    open();
    await add(new File(["x"], "terms.xlsx"));
    byText();
    expect(await screen.findByText("两侧各 2 行")).toBeTruthy();
    expect(checks[0]).toEqual({ pair: { source: { file: 0 }, target: { file: 0 } }, names: ["terms.xlsx"] });
    expect(shown("原文列")).toEqual(["第 2 列 · 英文"]);
    // the worksheet the check took, not the cover page before it
    expect(shown("工作表")).toEqual(["术语"]);
    const cells = () => [...document.querySelectorAll(".pair-lines tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
    expect(cells()).toEqual([["2", "One.", "一。"], ["3", "Two.", "二。"]]);
    // the other side's column: the two change places
    await pick("原文列", "第 3 列 · 中文");
    await waitFor(() => expect(cells()[0]).toEqual(["2", "一。", "One."]));
    expect(shown("译文列")).toEqual(["第 2 列 · 英文"]);
    await pick("工作表", "对照");
    await waitFor(() => expect(checks.at(-1)!.pair).toEqual({ source: { file: 0 }, target: { file: 0 }, sheet: "对照" }));
    fireEvent.click(await screen.findByLabelText("第一行是列名"));
    await waitFor(() => expect(checks.at(-1)!.pair.header).toBe(false));
    expect((await send()).pairs).toEqual([{ source: { file: 0, column: 1, language: "en" }, target: { file: 0, column: 2, language: "zh" }, header: false, sheet: "对照" }]);
  });

  it("a two-column table that is not a workbook has no worksheet to choose", async () => {
    answer = () => ({ columns: ["One.", "一。"], sheets: [], header: false, rows: [["One.", "一。"]] });
    open();
    await add(txt("lines.csv", "One.,一。"));
    byText();
    expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
    expect(screen.getByText("第一行是列名")).toBeTruthy();
    expect(shown("工作表")).toEqual([]);
  });

  it("a worksheet that cannot be read: says so, and another can be chosen", async () => {
    const sheets = ["封面", "说明", "对照"];
    answer = (p) => (p.sheet === "对照" ? { columns: ["原文", "译文"], sheets, sheet: "对照", header: true, rows: [["One.", "一。"]] } : { error: p.sheet ? `terms.xlsx 工作表 ${p.sheet} 没有两列正文` : "terms.xlsx 没有包含两列正文的工作表", sheets });
    open();
    await add(new File(["x"], "terms.xlsx"));
    byText();
    expect(await screen.findByText(/terms.xlsx 没有包含两列正文的工作表/)).toBeTruthy();
    expect(shown("工作表")).toEqual([undefined]);
    expect(ok().disabled).toBe(true);
    await pick("工作表", "说明");
    expect(await screen.findByText(/terms.xlsx 工作表 说明 没有两列正文/)).toBeTruthy();
    expect(shown("工作表")).toEqual(["说明"]);
    await pick("工作表", "对照");
    expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
    expect((await send()).pairs[0]).toMatchObject({ sheet: "对照" });
  });

  it("a language not found is asked for; a file not read can be chosen again", async () => {
    answer = (p, names) =>
      names[1] === "坏.txt"
        ? { error: "坏.txt 无法识别编码" }
        : p.source.language
          ? {}
          : { source: { lines: 3, encoding: "utf-8", language: null }, problems: [{ code: "LANGUAGE_UNSUPPORTED", message: "请选择语言", lines: [] }] };
    open();
    byText();
    await add(txt("a.txt", "1"), txt("坏.txt", "2"));
    expect(await screen.findByText(/坏.txt 无法识别编码/)).toBeTruthy();
    const again = screen.getByText("重新选择译文").closest(".ant-upload")!.querySelector("input")!;
    fireEvent.change(again, { target: { files: [txt("好.txt", "二")] } });
    expect(await screen.findByText("请选择语言", { selector: ".pair-err" })).toBeTruthy();
    expect(ok().disabled).toBe(true);
    await pick("原文语言", "英语");
    await send();
  });

  it("Chinese segmentation samples the Chinese side only", async () => {
    open();
    await add(EN, txt("ch1_zh.txt", "一 句 话 。\n两 句 话 。\n三 句 话 。"));
    expect(await screen.findByText(/检测到文本已用空格分词/)).toBeTruthy();
    expect(screen.getByText("切分预览（ch1_zh.txt）")).toBeTruthy();
    expect((await send()).body.get("segmentation")).toBe("whitespace");
  });

  it("a new corpus takes its languages from the pairs", async () => {
    open(<UploadDialog open projectId="p1" corpora={[]} onClose={() => {}} />);
    await add(EN, ZH);
    fireEvent.change(await screen.findByPlaceholderText("如：新闻汉英平行语料"), { target: { value: "第一章" } });
    await send();
    expect(created).toEqual([{ name: "第一章", language: "auto" }]);
  });
});

it("corpus drawer upload tab: the same controls", async () => {
  open(<CorpusDrawer corpusId="c1" onClose={() => {}} />);
  fireEvent.click(await screen.findByText("上传", { selector: ".ant-tabs-tab-btn" }));
  await add(EN, ZH);
  expect(await screen.findByText("两侧各 3 行")).toBeTruthy();
  const submit = document.querySelector('.ant-tabs-tabpane-active button[type="submit"]') as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(JSON.parse(String(uploads[0].get("pairs")))).toEqual([{ source: { file: 0, language: "en" }, target: { file: 1, language: "zh" } }]);
});

it("the import's result names the aligned lines", () => {
  expect(importSummary({ result: { documents: 2, aligned_lines: 806 } } as unknown as Job)).toBe("导入完成：2 篇，对齐 806 行");
  expect(importSummary({ result: { documents: 2 } } as unknown as Job)).toBe("导入完成：2 篇");
});
