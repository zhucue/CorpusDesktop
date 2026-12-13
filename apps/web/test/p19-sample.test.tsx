import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import samples from "../../../tests/fixtures/p19/api.json";
import { at, corpus, layer, mockShellApi, renderApp } from "./shellMock";

/* 抽样编码表 (contracts/p19.md §2.4) */

const SLOW = 20_000;
const WAIT = { timeout: 8000 };
const THREE = [["fig", "比喻义"], ["lit", "字面义"], ["oth", "其他"]].map(([id, name]) => ({ id, name }));
const TWELVE = Array.from({ length: 12 }, (_, i) => ({ id: `c${i + 1}`, name: `第${i + 1}类` }));

type SpanRow = { label: string; status: string; note: string | null };
const CODES: Record<string, Partial<SpanRow>> = { fig: { label: "fig", status: "modified" }, x: { status: "rejected" } };

/** A layer of 抽样编码 as the server keeps it: one hit per entry of `codes` ("" not reviewed, x excluded). */
function server({ codes = ["fig", "", "x", "", ""], labels = THREE, role = "owner", creator = "u1", parallel = false, demo = false, fail }: { codes?: string[]; labels?: object[]; role?: string; creator?: string; parallel?: boolean; demo?: boolean; fail?: () => Response | null } = {}) {
  const base = samples.sampleItems.response.items[0];
  let spans = codes.map((c, i) => ({ ...base.span, id: 100 + i, label: "", status: "suggested", note: null, ...CODES[c] }) as typeof base.span & SpanRow);
  const own = layer({ id: "S1", name: "water 词义", kind: "span", label_set_id: "ls1", created_by: creator, annotators: [creator], meta: { sample: { n: codes.length, seed: 7 } }, project_id: "p1" });
  mockShellApi(
    {
      "/auth/me": { id: "u1", email: "zhou@example.edu", display_name: "周敏", is_admin: false, is_demo: demo },
      "/corpora": { items: [corpus({ parallel })], total: 1 },
      "/projects/p1/layers": [own, layer({ id: "L2", name: "偏误", kind: "span" })],
      "/label-sets": { items: [{ id: "ls1", project_id: "p1", name: "词义", kind: "span", language: null, labels, created_at: "" }], total: 1 },
    },
    { role },
  );
  const shell = vi.mocked(fetch).getMockImplementation()!;
  const json = (v: unknown, status = 200) => new Response(v === undefined ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  const sent: unknown[] = [];
  let held: Promise<void> | null = null;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://x").pathname.replace("/api", "");
    const method = init?.method ?? "GET";
    if (path === "/layers/S1/sample-items")
      return json({
        search: samples.sampleItems.response.search,
        items: spans.map((span, i) => ({ ...base, n: i + 1, span, aligned: parallel && i === 0 ? [{ language: "zh", text: "我们需要水。" }] : [], sentence_end_index: i === 1 ? 1 : 0 })),
      });
    if (path === "/layers/S1/sample-summary") {
      const valid = spans.filter((s) => s.status === "modified").length;
      const rejected = spans.filter((s) => s.status === "rejected").length;
      return json({
        ...samples.sampleSummary.response,
        total_hits: 1000,
        sampled: spans.length,
        reviewed: valid + rejected,
        valid,
        rejected,
        exhaustive: false,
        estimate_valid: null,
        labels: labels.map((l) => {
          const { id, name } = l as { id: string; name: string };
          const count = spans.filter((s) => s.status === "modified" && s.label === id).length;
          return { label: id, name, count, pct: valid ? count / valid : null, ci_low: null, ci_high: null, estimate: null, estimate_low: null, estimate_high: null };
        }),
      });
    }
    if (path === "/layers/S1" && method === "DELETE") return sent.push("DELETE"), json(undefined, 204);
    const at = spans.findIndex((s) => path === `/layers/S1/spans/${s.id}`);
    if (at >= 0 && method === "PATCH") {
      const body = JSON.parse(String(init!.body));
      sent.push([at + 1, body]);
      if (held) await held;
      const bad = fail?.();
      if (bad) return bad;
      const change = body.action === "modify" ? { label: body.label, status: "modified" } : body.action === "reject" ? { status: "rejected" } : body.action === "clear" ? { label: "", status: "suggested" } : { note: body.note };
      spans = spans.map((s, i) => (i === at ? { ...s, ...change } : s));
      return json(spans[at]);
    }
    return shell(input, init);
  });
  /** Answers to PATCH wait until the returned function is called. */
  const hold = () => {
    let go = () => {};
    held = new Promise((done) => (go = done));
    return () => ((held = null), go());
  };
  return { sent, hold };
}

const PAGE = at("annotate?layer=S1");
const row = (n: number) => document.querySelector<HTMLElement>(`tr[data-row-key="${n}"]`)!;
const rows = () => [...document.querySelectorAll("tr.ant-table-row")].map((r) => Number(r.getAttribute("data-row-key")));
const current = () => Number(document.querySelector("tr.et-current")?.getAttribute("data-row-key"));
const code = (n: number) => row(n).querySelector(".smp-pill.on")?.textContent ?? null;
const pill = (n: number, name: string) => [...row(n).querySelectorAll<HTMLElement>("button.smp-pill")].find((b) => b.textContent === name)!;
const loaded = () => waitFor(() => expect(current()).toBeGreaterThan(0), WAIT);
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
/** 条数 and 占有效例句 of a label. */
const column = (name: string) => {
  const heads = [...document.querySelectorAll(".smp-sum thead tr > *")];
  const i = heads.findIndex((h) => h.querySelector(".smp-lab > span")?.textContent === name);
  return [...document.querySelectorAll(".smp-sum tbody tr")]
    .slice(0, 2)
    .map((r) => r.children[i].textContent);
};
const line = () => document.querySelector(".sample-sum")!.textContent;
const tab = (name: string) => [...document.querySelectorAll<HTMLElement>(".et-bar [role=tab]")].find((b) => b.textContent!.startsWith(name))!;
const seen = (check: () => void) => waitFor(check, WAIT);

describe("抽样编码表", () => {
  it("整页是表：从第一条未编码开始，没有层列表、标签栏和预标注；删除标注层在顶栏", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    expect(current()).toBe(2);
    expect(document.querySelector(".layer-card, .lab-card, .ws")).toBeNull();
    expect(screen.queryByText("预标注")).toBeNull();
    expect(document.querySelector(".topbar h1")!.textContent).toBe("标注water 词义");
    expect([...document.querySelectorAll(".ant-table-header th")].map((h) => h.textContent)).toEqual(["序号", "例句", "编码", "备注"]);
    // a hit that runs through two sentences
    expect(row(2).querySelector(".smp-src")!.textContent).toBe("news_001 · 句 1–2");
    expect(row(1).querySelector(".smp-text")!.textContent).toBe("We need water.");
    fireEvent.click(document.querySelector('[aria-label="更多操作"]')!);
    fireEvent.click(await screen.findByText("删除标注层", {}, WAIT));
    await seen(() => expect(document.querySelector(".ant-modal-confirm-body")?.textContent).toBe("删除标注层「water 词义」？该层的全部标注一并删除。"));
    expect(s.sent).toEqual([]);
    fireEvent.click(document.querySelector(".ant-modal-confirm .ant-btn-dangerous")!);
    await seen(() => expect(s.sent).toEqual(["DELETE"]));
  }, SLOW);

  it("只用键盘：编码后到下一条未编码，改、排除、再按一次取消，Tab 写备注后回到这一行", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    press("1");
    expect(current()).toBe(4);
    press("x");
    expect(current()).toBe(5);
    // back over the coded rows: another code, then the same one again takes it back
    press("ArrowUp");
    press("k");
    press("ArrowUp");
    expect(current()).toBe(2);
    press("2");
    expect(current()).toBe(5);
    expect(code(2)).toBe("字面义");
    for (let i = 0; i < 3; i++) press("ArrowUp");
    press("2");
    expect([current(), code(2)]).toEqual([2, null]);
    press("Tab");
    const box = await waitFor(() => {
      const found = row(2).querySelector("textarea");
      expect(found).toBe(document.activeElement);
      return found!;
    }, WAIT);
    // a digit typed into the note is text
    await userEvent.setup({ pointerEventsCheck: 0 }).type(box, "像 1 个固定搭配{Enter}");
    await seen(() => expect(document.activeElement).toBe(document.querySelector(".smp .et")));
    expect(current()).toBe(2);
    await seen(() => expect(row(2).querySelector(".smp-note-ic.on")).toBeTruthy());
    expect(code(2)).toBeNull();
    press("Enter");
    expect(current()).toBe(3);
    await seen(() =>
      expect(s.sent).toEqual([
        [2, { action: "modify", label: "fig" }],
        [4, { action: "reject" }],
        [2, { action: "modify", label: "lit" }],
        [2, { action: "clear" }],
        [2, { action: "note", note: "像 1 个固定搭配" }],
      ]),
    );
    await seen(() => expect(screen.getByTestId("where").textContent).toBe("/p/p1/annotate?layer=S1&n=3"));
  }, SLOW);

  it("按住数字键不放只编这一条，按住方向键接着移动", async () => {
    const s = server({ codes: ["", "", "", "", "", ""] });
    renderApp(PAGE);
    await loaded();
    const hold = (key: string) => [false, true, true, true].forEach((repeat) => fireEvent.keyDown(document.body, { key, repeat }));
    hold("1");
    expect(current()).toBe(2);
    hold("ArrowDown");
    expect(current()).toBe(6);
    await seen(() => expect(s.sent).toHaveLength(1));
    expect(rows().map(code)).toEqual(["比喻义", null, null, null, null, null]);
  }, SLOW);

  it("条数立即变，占比在保存后更新；最后一条编完光标不动", async () => {
    const s = server({ codes: ["fig", ""] });
    renderApp(PAGE);
    await loaded();
    await seen(() => expect(column("比喻义")).toEqual(["1", "100.0%"]));
    const go = s.hold();
    press("2");
    expect([column("字面义"), column("比喻义")]).toEqual([["1", "0.0%"], ["1", "100.0%"]]);
    expect(line()).toBe("全部命中 1,000 · 抽样 2 · 已审阅 2（有效 2，排除 0）");
    expect(current()).toBe(2);
    go();
    await seen(() => expect([column("字面义"), column("比喻义")]).toEqual([["1", "50.0%"], ["1", "50.0%"]]));
  }, SLOW);

  it("没存上：格下写原因，恢复原来的编码，可以重选", async () => {
    let down = true;
    const s = server({ fail: () => (down ? new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "没有权限" } }), { status: 403, headers: { "Content-Type": "application/json" } }) : null) });
    renderApp(PAGE);
    await loaded();
    fireEvent.click(pill(1, "字面义"));
    expect(code(1)).toBe("字面义");
    await seen(() => expect(row(1).querySelector(".smp-reason")?.textContent).toBe("没有权限"));
    expect([code(1), column("比喻义")[0]]).toEqual(["比喻义", "1"]);
    down = false;
    fireEvent.click(pill(1, "字面义"));
    await seen(() => expect(s.sent).toHaveLength(2));
    expect([code(1), row(1).querySelector(".smp-reason")]).toEqual(["字面义", null]);
  }, SLOW);

  it("筛选：未编码、某个编码、点汇总表的一列；编完的行留到重新筛选，↑ 回得去", async () => {
    server();
    renderApp(PAGE);
    await loaded();
    expect([tab("未编码").textContent, tab("全部").textContent]).toEqual(["未编码 3", "全部 5"]);
    fireEvent.click(tab("未编码"));
    expect(rows()).toEqual([2, 4, 5]);
    fireEvent.click(pill(4, "比喻义"));
    expect([rows(), current(), tab("未编码").textContent]).toEqual([[2, 4, 5], 4, "未编码 2"]);
    press("j");
    expect([rows(), current()]).toEqual([[2, 4, 5], 5]);
    press("k");
    expect(current()).toBe(4);
    fireEvent.click(tab("未编码"));
    expect([rows(), current()]).toEqual([[2, 5], 2]);
    const head = (name: string) => [...document.querySelectorAll<HTMLElement>(".smp-lab")].find((b) => b.textContent!.startsWith(name))!;
    fireEvent.click(head("比喻义"));
    expect([rows(), current()]).toEqual([[1, 4], 1]);
    fireEvent.click(head("排除"));
    expect([rows(), current()]).toEqual([[3], 3]);
    fireEvent.click(head("其他"));
    expect(document.querySelector(".et-table .empty")!.textContent).toBe("没有这个编码的例句");
    fireEvent.click(head("其他"));
    expect(rows()).toHaveLength(5);
  }, SLOW);

  it("导出菜单写抽样的内容：编码表含排除和未编码的，其他格式只有已编码的", async () => {
    server();
    renderApp(PAGE);
    await loaded();
    fireEvent.click(document.querySelector('button[title^="导出所选层"]')!);
    await seen(() => expect(document.querySelector(".export-menu")).toBeTruthy());
    const lines = [...document.querySelectorAll(".export-menu :is(.export-scope, .ant-dropdown-menu-item)")].map((x) => x.textContent);
    expect(lines).toEqual(["编码表，含排除和未编码的", "XLSX 编码表和汇总", "只含已编码的例句", "Standoff（.ann） · 码点偏移", "JSON", "质性分析软件（.qdpx）…"]);
  }, SLOW);

  it("超过 6 个标签时从列表里选，第 10 个起用字母键", async () => {
    const s = server({ codes: ["", "", ""], labels: TWELVE });
    renderApp(at("annotate?layer=S1&n=2"));
    await loaded();
    expect(current()).toBe(2);
    expect([...row(2).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["选择编码", "排除"]);
    press("b");
    expect(row(2).querySelector(".smp-pick")!.textContent).toBe("第11类");
    expect(current()).toBe(3);
    fireEvent.click(row(1).querySelector(".smp-pick")!);
    const item = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((o) => o.textContent!.startsWith("第10类"));
      expect(found).toBeTruthy();
      return found!;
    }, WAIT);
    expect(item.textContent).toBe("第10类A");
    fireEvent.click(item);
    expect(row(1).querySelector(".smp-pick")!.textContent).toBe("第10类");
    expect(current()).toBe(1);
    await seen(() => expect(s.sent).toEqual([[2, { action: "modify", label: "c11" }], [1, { action: "modify", label: "c10" }]]));
  }, SLOW);

  it("平行语料有译文一列，没有的写明", async () => {
    server({ parallel: true });
    renderApp(PAGE);
    await loaded();
    expect([1, 2].map((n) => row(n).children[2].textContent)).toEqual(["ZH · 我们需要水。", "无对齐译文"]);
  }, SLOW);

  it("出处的文档名到阅读页的那一句，跨句为起止两句；后退回到这一条", async () => {
    const s = server();
    renderApp(PAGE);
    await loaded();
    const { document_id, sentence_index } = samples.sampleItems.response.items[0].span;
    const source = (n: number) => row(n).querySelector<HTMLAnchorElement>(".src-doc")!;
    const read = at(`corpora/c1/documents/${document_id}`);
    expect([1, 2].map((n) => source(n).getAttribute("href"))).toEqual([`${read}?s=${sentence_index}`, `${read}?s=${sentence_index}&e=1`]);
    fireEvent.click(source(4));
    await seen(() => expect(screen.getByTestId("where").textContent).toBe(`${read}?s=${sentence_index}`));
    fireEvent.click(screen.getByTestId("back"));
    await seen(() => expect(current()).toBe(4));
    expect(s.sent).toEqual([]);
  }, SLOW);

  it("不是创建者：只读，看得到编码，键盘只能移动", async () => {
    const s = server({ creator: "u2" });
    renderApp(PAGE);
    await loaded();
    expect(document.querySelector(".et-bar")!.textContent).toContain("只有创建者可以编码");
    expect([code(1), row(2).children[2].textContent, code(3)]).toEqual(["比喻义", "未编码", "排除"]);
    expect(document.querySelector("button.smp-pill")).toBeNull();
    press("1");
    press("x");
    expect(current()).toBe(2);
    press("j");
    expect(current()).toBe(3);
    expect(s.sent).toEqual([]);
  }, SLOW);

  it("示例访客：点编码、按数字键、写备注都请登录", async () => {
    const s = server({ demo: true });
    renderApp(PAGE);
    await loaded();
    press("1");
    await screen.findByText("登录后可标注", {}, WAIT);
    fireEvent.click(row(1).querySelector('[aria-label^="第 1 条，备注"]')!);
    await seen(() => expect(screen.getAllByText("登录后可标注")).toHaveLength(2));
    expect([row(1).querySelector("textarea"), s.sent]).toEqual([null, []]);
  }, SLOW);

  it("没有命中", async () => {
    server({ codes: [] });
    renderApp(PAGE);
    await screen.findByText("该检索没有可抽样的命中", {}, WAIT);
  }, SLOW);
});
