import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider, Popover } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useRef, useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Doc } from "../src/api";
import { EditTable, useTableView, viewQuery, type CellChange, type EditColumn, type EditTableHandle, type EditTableProps, type Selection, type TableView } from "../src/components/table";
import samples from "../../../tests/fixtures/p19/api.json";

const doc = (n: number, metadata: Record<string, unknown>): Doc => ({ ...(samples.documents.response.items[0] as Doc), id: `d${n}`, title: `news_00${n}`, metadata });
const DOCS = [doc(1, { year: 1990, genre: "新闻" }), doc(2, { year: 1991, genre: "小说", tags: ["a", "b"] }), doc(3, { genre: "新闻" })];

const columns: EditColumn<Doc>[] = [
  { key: "title", title: "标题", width: 260, fixed: true, sort: "title", value: (d) => d.title, edit: { type: "text", trigger: "pencil", check: (v) => (v ? null : "请填写标题") } },
  { key: "year", title: "年份", width: 120, align: "right", sort: "meta:year", value: (d) => d.metadata.year, edit: { type: "number" }, filter: { type: "number" } },
  { key: "genre", title: "体裁", width: 120, value: (d) => d.metadata.genre, edit: { type: "text", options: ["新闻", "小说"] }, filter: { type: "values", options: [{ value: "新闻" }, { value: "小说" }] } },
  { key: "note", title: "备注", width: 150, value: (d) => d.metadata.note, edit: { type: "textarea" }, filter: { type: "text" } },
  { key: "tags", title: "关键词", width: 120, value: (d) => d.metadata.tags, text: (v) => ((v as string[]) ?? []).join("、"), edit: () => null },
  { key: "sentences", title: "句", width: 72, align: "right", value: (d) => d.sentences },
];

const saved = ({ row, key, value }: CellChange<Doc>): Doc => (key === "title" ? { ...row, title: value as string } : { ...row, metadata: { ...row.metadata, [key]: value } });

type Options = Partial<EditTableProps<Doc>> & { docs?: Doc[]; second?: Doc[]; url?: string; onSelection?: (s: Selection) => void };
function Page({ docs = DOCS, second, onSelection, ...rest }: Options) {
  const [first, setRows] = useState(docs);
  const [view, onView] = useTableView();
  const [left, leave] = useState(false);
  const rows = second && view.page === 2 ? second : first;
  const ref = useRef<EditTableHandle>(null);
  if (left) return <p>别的页面</p>;
  return (
    <>
      <button type="button" onClick={() => leave(true)}>
        去别的页面
      </button>
      <button type="button" onClick={() => ref.current!.edit("d2", "note")}>
        打开第二行备注
      </button>
      <output data-testid="url">{useLocation().search}</output>
      <EditTable<Doc>
        ref={ref}
        label="文档"
        unit="篇"
        columns={columns}
        rows={rows}
        total={rows.length}
        rowId={(d) => d.id}
        rowName={(d) => d.title}
        onReload={() => {}}
        view={view}
        onView={onView}
        editable
        onRow={(row) => setRows((now) => now.map((r) => (r.id === row.id ? row : r)))}
        batch={(s) => {
          onSelection?.(s);
          return null;
        }}
        empty="这个语料库还没有文档"
        noMatch="没有符合条件的文档"
        {...rest}
      />
    </>
  );
}
function open(options: Options = {}) {
  const onSave = vi.fn(options.onSave ?? (async (c: CellChange<Doc>) => saved(c)));
  render(
    <MemoryRouter initialEntries={[options.url ?? "/"]}>
      <ConfigProvider locale={zhCN}>
        <AntApp>
          <Page {...options} onSave={onSave} />
        </AntApp>
      </ConfigProvider>
    </MemoryRouter>,
  );
  return { onSave, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

const row = (n: number) => document.querySelector<HTMLElement>(`tr[data-row-key="d${n}"]`)!;
const cell = (n: number, name: string) => within(row(n)).getByRole("button", { name: new RegExp(`，${name}：`) });
/** The header; the library repeats it in a hidden row that measures the widths. */
const head = () => within(document.querySelector<HTMLElement>(".ant-table-header thead")!);
const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name, { selector: "input, textarea" });
/** Where the open editor is: "年份 2". */
const at = () => {
  const active = document.activeElement!;
  const tr = active.closest("tr");
  return active.matches("input, textarea") && tr ? `${active.getAttribute("aria-label")} ${tr.dataset.rowKey!.slice(1)}` : null;
};
const sent = (onSave: ReturnType<typeof open>["onSave"]) => onSave.mock.calls.map(([c]) => [c.row.id, c.key, c.value, c.base]);
/** A promise the test settles. */
function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ([resolve, reject] = [a, b]));
  return { promise, resolve, reject };
}

describe("键盘", () => {
  it("单击变输入框，全选原值", async () => {
    const { user } = open();
    await user.click(cell(1, "年份"));
    const box = input("年份");
    expect(box).toBe(document.activeElement);
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(["1990", 0, 4]);
  });

  it("Enter 保存，光标到下一行同列", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Enter}");
    expect(sent(onSave)).toEqual([["d1", "year", 1994, 1990]]);
    expect(at()).toBe("年份 2");
    await waitFor(() => expect(cell(1, "年份").textContent).toBe("1994"));
  });

  it("Ctrl+K 先保存这一格，再交给页面打开命令面板；别的键不出这一格", async () => {
    const { user, onSave } = open();
    const keys: string[] = [];
    const listen = (e: KeyboardEvent) => void (e.ctrlKey && keys.push(e.key));
    document.addEventListener("keydown", listen);
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Control>}bk{/Control}");
    document.removeEventListener("keydown", listen);
    expect(keys).toEqual(["k"]);
    expect(sent(onSave)).toEqual([["d1", "year", 1994, 1990]]);
    expect(at()).toBeNull();
  });

  it("末行按 Enter 只保存，焦点留在这一格", async () => {
    const { user, onSave } = open();
    await user.click(cell(3, "年份"));
    await user.keyboard("2001{Enter}");
    expect(sent(onSave)).toEqual([["d3", "year", 2001, null]]);
    expect(at()).toBeNull();
    expect(document.activeElement).toBe(cell(3, "年份"));
    await waitFor(() => expect(cell(3, "年份").textContent).toBe("2001"));
  });

  it("Tab 保存并到右边的可编辑格，Shift+Tab 到左边；只读的格跳过，行尾接下一行", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Tab}");
    expect(at()).toBe("体裁 1");
    await user.keyboard("{Tab}");
    expect(at()).toBe("备注 1");
    await user.keyboard("{Tab}");
    expect(at()).toBe("标题 2");
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(at()).toBe("备注 1");
    expect(sent(onSave)).toEqual([["d1", "year", 1994, 1990]]);
  });

  it("Esc 放弃改动", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Escape}");
    expect(at()).toBeNull();
    expect(cell(1, "年份").textContent).toBe("1990");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("有下拉的格按一次 Esc 就放弃，不只收起下拉", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "体裁"));
    await user.keyboard("学术{Escape}");
    expect(at()).toBeNull();
    expect(cell(1, "体裁").textContent).toBe("新闻");
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each([
    ["单行", "标题"],
    ["带下拉", "体裁"],
    ["多行", "备注"],
  ])("输入法组字时的 Enter、Tab、Esc 不保存、不移动（%s）", async (_, name) => {
    const { user, onSave } = open();
    if (name === "标题") await user.click(screen.getByRole("button", { name: "修改标题「news_001」" }));
    else await user.click(cell(1, name));
    const box = input(name);
    fireEvent.compositionStart(box);
    fireEvent.change(box, { target: { value: "xin" } });
    for (const key of ["Enter", "Tab", "Escape"]) fireEvent.keyDown(box, { key, keyCode: 229, isComposing: true });
    // Safari reports the Enter that ended the composition after compositionend, marked by keyCode 229 only
    fireEvent.compositionEnd(box);
    fireEvent.change(box, { target: { value: "新" } });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(at()).toBe(`${name} 1`);
    expect(onSave).not.toHaveBeenCalled();
    // the next Enter is the user's own
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].value).toBe("新");
    expect(at()).toBe(`${name} 2`);
  });

  it("多行：Shift+Enter 换行，Enter 保存", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "备注"));
    await user.keyboard("第一行{Shift>}{Enter}{/Shift}第二行{Enter}");
    expect(sent(onSave)).toEqual([["d1", "note", "第一行\n第二行", null]]);
    expect(at()).toBe("备注 2");
  });

  it("没改就不发请求，清空为 null", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("{Enter}{Tab}{Tab}");
    expect(onSave).not.toHaveBeenCalled();
    await user.click(cell(1, "年份"));
    await user.keyboard("{Backspace}{Enter}");
    expect(sent(onSave)).toEqual([["d1", "year", null, 1990]]);
  });

  it("下拉：方向键选中后 Enter 保存；也可填新值；点选即保存；清空不会选中第一项", async () => {
    const { user, onSave } = open();
    const choice = (name: string) => waitFor(() => document.querySelector<HTMLElement>(`.ant-select-item-option[title="${name}"]`)!);
    await user.click(cell(3, "体裁"));
    await choice("小说");
    // the list reads `which`, which user-event does not set
    fireEvent.keyDown(input("体裁"), { key: "ArrowDown", keyCode: 40, which: 40 });
    fireEvent.keyDown(input("体裁"), { key: "Enter", keyCode: 13, which: 13 });
    await user.click(cell(1, "体裁"));
    await user.keyboard("学术{Enter}");
    expect(at()).toBe("体裁 2");
    await user.keyboard("{Backspace}{Enter}");
    expect(at()).toBe("体裁 3");
    await user.click(await choice("新闻"));
    expect(at()).toBeNull();
    await waitFor(() =>
      expect(sent(onSave)).toEqual([
        ["d3", "genre", "小说", "新闻"],
        ["d1", "genre", "学术", "新闻"],
        ["d2", "genre", null, "小说"],
        ["d3", "genre", "新闻", "小说"],
      ]),
    );
  });

  it("输入的是某个取值的开头：Enter、Tab 都照输入的存，除非用方向键选过", async () => {
    const { user, onSave } = open();
    for (const [n, key, keyCode] of [[1, "Enter", 13], [2, "Tab", 9]] as const) {
      // Enter has opened the second one
      if (n === 1) await user.click(cell(n, "体裁"));
      await user.keyboard(n === 1 ? "小" : "新");
      const choice = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`.ant-select-item-option[title="${n === 1 ? "小说" : "新闻"}"]`);
        expect(found).toBeTruthy();
        return found!;
      });
      // the pointer happens to rest on the list
      fireEvent.mouseMove(choice);
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      fireEvent.keyDown(input("体裁"), { key, keyCode, which: keyCode });
    }
    await waitFor(() => expect(sent(onSave)).toEqual([["d1", "genre", "小", "新闻"], ["d2", "genre", "新", "小说"]]));
  });

  it("enter: stay 的格保存后回到表格，行的快捷键接着可用", async () => {
    const noted = columns.map((c) => (c.key === "note" ? { ...c, edit: { type: "textarea" as const, enter: "stay" as const } } : c));
    const { user, onSave } = open({ columns: noted });
    await user.click(screen.getByText("打开第二行备注"));
    expect(at()).toBe("备注 2");
    await user.keyboard("像固定搭配{Enter}");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(at()).toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".et"));
  });
});

describe("鼠标", () => {
  it("点别处保存；点另一格保存并打开它", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("1994");
    await user.click(cell(2, "备注"));
    expect(at()).toBe("备注 2");
    await user.keyboard("第二版");
    await user.click(screen.getByTestId("url"));
    expect(at()).toBeNull();
    expect(sent(onSave)).toEqual([
      ["d1", "year", 1994, 1990],
      ["d2", "note", "第二版", null],
    ]);
  });

  it("切到别的窗口不算点别处", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("1994");
    fireEvent.blur(input("年份"));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(at()).toBe("年份 1");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("粘贴多行内容不写进格子，交给页面；单行照常粘贴", async () => {
    const onPasteLines = vi.fn();
    const { user, onSave } = open({ onPasteLines });
    await user.click(cell(1, "年份"));
    const paste = (text: string) => {
      const event = createEvent.paste(input("年份"), { clipboardData: { getData: () => text } });
      fireEvent(input("年份"), event);
      return event.defaultPrevented;
    };
    expect(paste("1994\r\n")).toBe(false);
    expect(onPasteLines).not.toHaveBeenCalled();
    expect(paste("1994\r\n1996\r\n")).toBe(true);
    expect(onPasteLines).toHaveBeenCalledWith({ row: DOCS[0], key: "year" }, "1994\r\n1996");
    expect(at()).toBeNull();
    expect(cell(1, "年份").textContent).toBe("1990");
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("保存", () => {
  it("保存中转圈，其他格照常可改；同一行依次发出，后一次的 base 是前一次保存的值", async () => {
    const first = later<Doc>();
    const { user, onSave } = open({ onSave: vi.fn(async (c) => saved(c)).mockImplementationOnce(() => first.promise) });
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Enter}");
    expect(within(row(1)).getByLabelText("正在保存")).toBeTruthy();
    expect(cell(1, "年份").textContent).toBe("1994");
    await user.click(cell(1, "年份"));
    await user.keyboard("1995{Enter}2000{Enter}");
    // another row does not wait
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1][0].row.id).toBe("d2");
    await act(async () => first.resolve(saved(onSave.mock.calls[0][0])));
    await waitFor(() => expect(sent(onSave)[2]).toEqual(["d1", "year", 1995, 1994]));
    await waitFor(() => expect(cell(1, "年份").textContent).toBe("1995"));
    expect(screen.queryByLabelText("正在保存")).toBeNull();
  });

  it("断网：留着刚填的内容，点它接着改，再保存用原来的 base", async () => {
    const { user, onSave } = open({ onSave: vi.fn(async (c) => saved(c)).mockRejectedValueOnce(new ApiError(0, "UNAVAILABLE", "服务暂时不可用")) });
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Enter}");
    expect(await within(row(1)).findByRole("alert")).toHaveProperty("textContent", "没有保存，请重试");
    expect(cell(1, "年份").textContent).toBe("1994");
    await user.click(cell(1, "年份"));
    expect(input("年份").value).toBe("1994");
    await user.keyboard("{Enter}");
    expect(sent(onSave)[1]).toEqual(["d1", "year", 1994, 1990]);
    await waitFor(() => expect(within(row(1)).queryByRole("alert")).toBeNull());
  });

  it("没存上的格按 Esc 恢复原值", async () => {
    const { user, onSave } = open({ onSave: vi.fn().mockRejectedValue(new ApiError(422, "VALIDATION_ERROR", "字段值最多 1,000 字")) });
    await user.click(cell(1, "年份"));
    await user.keyboard("1994{Enter}");
    expect((await within(row(1)).findByRole("alert")).textContent).toBe("字段值最多 1,000 字");
    await user.click(cell(1, "年份"));
    await user.keyboard("{Escape}");
    expect(cell(1, "年份").textContent).toBe("1990");
    expect(within(row(1)).queryByRole("alert")).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  const conflict = () => {
    const { status, response } = samples.EDIT_CONFLICT;
    const current = { ...response.error.details.current, id: "d3", title: "news_003", metadata: { year: 1998, genre: "演讲" } };
    return new ApiError(status, response.error.code, response.error.message, { current });
  };

  it("别人刚改过：写出他的值，同行其他格更新；再按 Enter 覆盖", async () => {
    const { user, onSave } = open({ onSave: vi.fn(async (c) => saved(c)).mockRejectedValueOnce(conflict()) });
    await user.click(cell(3, "年份"));
    await user.keyboard("1994{Enter}");
    // the last row: the cursor is still here, so the cell opens again with what was typed
    expect((await within(row(3)).findByRole("alert")).textContent).toBe("别人刚把它改为“1998”");
    expect(at()).toBe("年份 3");
    expect(input("年份").value).toBe("1994");
    expect(cell(3, "体裁").textContent).toBe("演讲");
    await user.keyboard("{Enter}");
    expect(sent(onSave)[1]).toEqual(["d3", "year", 1994, 1998]);
    await waitFor(() => expect(cell(3, "年份").textContent).toBe("1994"));
  });

  it("别人刚改过：按 Esc 用他的", async () => {
    const { user, onSave } = open({ onSave: vi.fn().mockRejectedValue(conflict()) });
    await user.click(cell(3, "年份"));
    await user.keyboard("1994{Enter}");
    await within(row(3)).findByRole("alert");
    await user.keyboard("{Escape}");
    expect(cell(3, "年份").textContent).toBe("1998");
    expect(within(row(3)).queryByRole("alert")).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("没存上的标题点一下接着改，不打开文档", async () => {
    const openDocument = vi.fn();
    const linked = columns.map((c) => (c.key === "title" ? { ...c, render: (_: Doc, v: unknown) => <a onClick={openDocument}>{String(v)}</a> } : c));
    const { user } = open({ columns: linked, onSave: vi.fn().mockRejectedValue(new ApiError(0, "UNAVAILABLE", "")) });
    await user.click(screen.getByRole("button", { name: "修改标题「news_001」" }));
    await user.keyboard("新标题{Enter}");
    await within(row(1)).findByRole("alert");
    await user.click(screen.getByText("新标题"));
    expect([at(), input("标题").value]).toEqual(["标题 1", "新标题"]);
    expect(openDocument).not.toHaveBeenCalled();
  });

  it("两人改成同一个值不算冲突", async () => {
    const { user } = open({ onSave: vi.fn().mockRejectedValue(conflict()) });
    await user.click(cell(3, "年份"));
    await user.keyboard("1998{Enter}");
    await waitFor(() => expect(cell(3, "体裁").textContent).toBe("演讲"));
    expect(within(row(3)).queryByRole("alert")).toBeNull();
    expect(cell(3, "年份").textContent).toBe("1998");
  });

  it("数字列填了别的字：不发请求，Enter 留在这一格，点别处为红框；标题不能空", async () => {
    const { user, onSave } = open();
    await user.click(cell(1, "年份"));
    await user.keyboard("约1990{Enter}");
    expect(at()).toBe("年份 1");
    expect(screen.getByRole("alert").textContent).toBe(samples.FIELD_TYPE.response.error.message);
    await user.click(screen.getByTestId("url"));
    expect(cell(1, "年份").textContent).toBe("约1990");
    expect(cell(1, "年份").className).toContain("failed");
    await user.click(screen.getByRole("button", { name: "修改标题「news_002」" }));
    await user.keyboard("{Backspace}{Enter}");
    expect(within(row(2)).getByRole("alert").textContent).toBe("请填写标题");
    expect(onSave).not.toHaveBeenCalled();
  });
});

// Opening a header filter takes about a second in jsdom (the popup is aligned by computed styles): more time for those.
describe("离开这一格之后才知道没存上", () => {
  it("提示留着，带着所写的内容，可以复制；翻页和离开页面都有", async () => {
    const first = later<Doc>();
    const onSave = vi.fn().mockReturnValueOnce(first.promise).mockRejectedValueOnce(new ApiError(409, "TERM_EXISTS", "该语言下已有同名术语"));
    const { user } = open({ onSave, second: [doc(4, {})], total: 53 });
    const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const notices = () => [...document.querySelectorAll<HTMLElement>(".ant-notification-notice")];

    await user.click(cell(2, "备注"));
    await user.paste("写了很久的一段");
    await user.click(screen.getByTitle("下一页"));
    await waitFor(() => expect(row(4)).toBeTruthy());
    await act(async () => first.reject(new ApiError(0, "UNAVAILABLE", "x")));
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0].querySelector(".ant-notification-notice-message")!.textContent).toBe("「news_002」的备注没有保存");
    expect(notices()[0].querySelector(".ant-notification-notice-description")!.textContent).toBe("写了很久的一段复制");
    await user.click(within(notices()[0]).getByText("复制"));
    expect(copied).toHaveBeenCalledWith("写了很久的一段");

    await user.click(cell(4, "备注"));
    await user.paste("另一段");
    await user.click(screen.getByText("去别的页面"));
    expect(screen.getByText("别的页面")).toBeTruthy();
    await waitFor(() => expect(notices()).toHaveLength(2));
    expect(notices().at(-1)!.textContent).toContain("「news_004」的备注没有保存该语言下已有同名术语另一段");
  }, 20_000);
});

describe("选行", () => {
  const box = (n: number) => within(row(n)).getByRole("checkbox");

  it("Shift 连选；选满本页后可选中全部；翻页保留，改筛选清空；取消选择", async () => {
    let now!: Selection;
    const { user } = open({ total: 180, onSelection: (s) => (now = s) });
    await user.click(box(1));
    expect(screen.getByRole("toolbar").textContent).toContain("已选 1 篇");
    expect(screen.queryByText(/选中全部/)).toBeNull();
    fireEvent.click(box(3), { shiftKey: true });
    expect(now.ids).toEqual(["d1", "d2", "d3"]);
    await user.click(screen.getByRole("button", { name: "选中全部 180 篇" }));
    expect([now.all, now.count]).toEqual([true, 180]);
    await user.click(box(2));
    expect([now.all, now.ids]).toEqual([false, ["d1", "d3"]]);
    await user.click(screen.getByTitle("2"));
    expect(screen.getByTestId("url").textContent).toBe("?page=2");
    expect(now.count).toBe(2);
    await user.click(screen.getByRole("button", { name: "取消选择" }));
    expect(screen.queryByRole("toolbar")).toBeNull();
    await user.click(box(1));
    await user.click(head().getByLabelText("筛选年份"));
    await user.type(await screen.findByLabelText("从"), "1990{Enter}");
    expect(screen.queryByRole("toolbar")).toBeNull();
  }, 20_000);
});

describe("筛选、排序、分页", () => {
  it("条件写进地址，回到第 1 页，别的参数不动；胶囊上的 × 去掉一条", async () => {
    const { user } = open({ total: 180, url: `/?tab=docs&page=2&filter=${encodeURIComponent('{"genre":["新闻",null]}')}` });
    expect(screen.getByText("体裁 新闻、空")).toBeTruthy();
    const filter = () => new URLSearchParams(screen.getByTestId("url").textContent!);
    await user.click(head().getByLabelText("筛选年份"));
    fireEvent.change(await screen.findByLabelText("从"), { target: { value: "1990" } });
    await user.type(screen.getByLabelText("到"), "1999{Enter}");
    expect(JSON.parse(filter().get("filter")!)).toEqual({ genre: ["新闻", null], year: { gte: 1990, lte: 1999 } });
    expect([filter().get("page"), filter().get("tab")]).toEqual([null, "docs"]);
    await user.click(screen.getByRole("button", { name: "去掉条件“体裁 新闻、空”" }));
    expect(JSON.parse(filter().get("filter")!)).toEqual({ year: { gte: 1990, lte: 1999 } });
  }, 20_000);

  it("点列头升序、降序、取消", async () => {
    const { user } = open();
    const filter = () => new URLSearchParams(screen.getByTestId("url").textContent!);
    await user.click(head().getByText("年份"));
    expect(filter().get("sort")).toBe("meta:year");
    await user.click(head().getByText("年份"));
    expect(filter().get("sort")).toBe("-meta:year");
    await user.click(head().getByText("年份"));
    expect(filter().get("sort")).toBeNull();
  });

  it("文本为“包含”，也可只看空的", async () => {
    const { user } = open();
    await user.click(head().getByLabelText("筛选备注"));
    fireEvent.change(await screen.findByLabelText("包含"), { target: { value: " 第二版 " } });
    await user.type(screen.getByLabelText("包含"), "{Enter}");
    expect(screen.getByText("备注 包含“第二版”")).toBeTruthy();
    await user.click(head().getByLabelText("筛选备注"));
    await user.click(screen.getByLabelText("空"));
    await user.click(screen.getByText("确定"));
    expect(screen.getByText("备注 空")).toBeTruthy();
  }, 20_000);

  it("改后不再符合条件的行留在原位，下一页先重新读取本页", async () => {
    const onReload = vi.fn();
    const { user } = open({ total: 180, onReload, url: `/?filter=${encodeURIComponent('{"year":{"lte":1999}}')}`, docs: DOCS.slice(0, 2) });
    await user.click(cell(1, "年份"));
    await user.keyboard("2004{Enter}{Escape}");
    await waitFor(() => expect(cell(1, "年份").textContent).toBe("2004"));
    await user.click(screen.getByTitle("下一页"));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("url").textContent).not.toContain("page=2");
  });

  it("接口参数：没有条件的不带", () => {
    const view: TableView = { q: "", filter: {}, sort: null, page: 1, pageSize: 50 };
    expect(viewQuery(view)).toEqual({ q: undefined, filter: undefined, sort: undefined, page: 1, page_size: 50 });
    const { filter, sort } = samples.documents.request;
    expect(viewQuery({ ...view, filter, sort })).toMatchObject({ filter: JSON.stringify(filter), sort });
  });
});

describe("状态", () => {
  it("只读：没有勾选框和编辑，筛选、排序照常", async () => {
    const { user } = open({ editable: false });
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(within(row(1)).queryAllByRole("button")).toEqual([]);
    await user.click(within(row(1)).getByText("1990"));
    expect(at()).toBeNull();
    await user.click(head().getByText("年份"));
    expect(screen.getByTestId("url").textContent).toBe("?sort=meta%3Ayear");
  });

  it("示例访客点可改的格由页面拦下", async () => {
    const stop = vi.fn();
    const { user } = open({ guard: (c) => <div onClick={stop}>{c}</div> });
    await user.click(cell(1, "年份"));
    expect(stop).toHaveBeenCalled();
    expect(at()).toBeNull();
  });

  it("读取失败：表的位置写原因，可以重试", async () => {
    const onReload = vi.fn();
    const { user } = open({ error: new ApiError(500, "INTERNAL", "读取失败"), onReload });
    expect(screen.getByRole("alert").textContent).toContain("读取失败");
    expect(document.querySelector(".ant-table")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onReload).toHaveBeenCalled();
  });

  it("没有数据与筛选后没有是两句话，后者可清除筛选", async () => {
    const { user } = open({ docs: [], url: "/?q=abc" });
    expect(screen.getByText("没有符合条件的文档")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("这个语料库还没有文档")).toBeTruthy();
    expect(screen.getByTestId("url").textContent).toBe("");
  });
});

describe("抽样编码表与术语表要用的", () => {
  it("自带小窗的编辑器：在小窗里点空白处、换输入框都不关，Enter 保存，点外面保存", async () => {
    const withPopover = columns.map((c) =>
      c.key === "note"
        ? {
            ...c,
            edit: {
              type: "custom" as const,
              editor: ({ draft, setDraft }: { draft: unknown; setDraft: (v: unknown) => void }) => (
                <Popover
                  open
                  content={
                    <div>
                      <p>空白处</p>
                      <input aria-label="译名" autoFocus value={(draft as string) ?? ""} onChange={(e) => setDraft(e.target.value)} />
                      <input aria-label="译名语言" />
                    </div>
                  }
                >
                  <span>小窗</span>
                </Popover>
              ),
            },
          }
        : c,
    );
    const { user, onSave } = open({ columns: withPopover });
    const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
    await user.click(cell(1, "备注"));
    await user.type(await screen.findByLabelText("译名"), "水危机");
    await user.click(screen.getByText("空白处"));
    await user.click(screen.getByLabelText("译名语言"));
    await settle();
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText("译名"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent(onSave)).toEqual([["d1", "note", "水危机", null]]));
    // the next row's window is open
    await user.type(await screen.findByLabelText("译名"), "缺水");
    await user.click(screen.getByTestId("url"));
    await waitFor(() => expect(sent(onSave)[1]).toEqual(["d2", "note", "缺水", null]));
    await settle();
    expect(screen.queryByText("小窗")).toBeNull();
  }, 20_000);

  it("焦点走到被挡住的列名时，表体跟着横向滚动；表体自己滚过的位置不会被拉回", () => {
    open();
    const [header, body] = [".ant-table-header", ".ant-table-body"].map((s) => document.querySelector(s)!);
    const scrolled = (el: Element, left: number) => {
      el.scrollLeft = left;
      fireEvent.scroll(el);
    };
    scrolled(header, 414);
    expect(body.scrollLeft).toBe(414);
    scrolled(body, 100);
    // the header's event for 100 comes when the rows are further on
    body.scrollLeft = 130;
    scrolled(header, 100);
    expect(body.scrollLeft).toBe(130);
  });

  it("当前行标出并滚到可见处，点一行告诉页面；没有 view 时不筛选、不分页", async () => {
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
    const onRowClick = vi.fn();
    const { user } = open({ view: undefined, currentRow: "d2", onRowClick });
    expect(row(2).getAttribute("aria-current")).toBe("true");
    expect(row(1).getAttribute("aria-current")).toBeNull();
    expect(scroll.mock.contexts).toEqual([row(2)]);
    await user.click(within(row(3)).getByText("news_003"));
    expect(onRowClick).toHaveBeenCalledWith(DOCS[2]);
    expect(document.querySelector(".ant-pagination")).toBeNull();
    expect(document.querySelector(".ant-table-filter-trigger")).toBeNull();
  });

  it("固定选项的下拉（语言）：值为选项的值，格里写它的名称", async () => {
    const language: EditColumn<Doc> = {
      key: "language",
      title: "语言",
      width: 80,
      value: (d) => d.language,
      text: (v) => ({ en: "英文", zh: "中文" })[v as string] ?? "",
      edit: { type: "select", options: [{ value: "en", label: "英文" }, { value: "zh", label: "中文" }] },
    };
    const { user, onSave } = open({ columns: [...columns, language], onSave: async ({ row, value }) => ({ ...row, language: value as string }) });
    expect(cell(1, "语言").textContent).toBe("英文");
    await user.click(cell(1, "语言"));
    await user.click(await waitFor(() => document.querySelector<HTMLElement>('.ant-select-item-option[title="中文"]')!));
    expect(sent(onSave)).toEqual([["d1", "language", "zh", "en"]]);
    await waitFor(() => expect(cell(1, "语言").textContent).toBe("中文"));
  });

  it("空着的下拉格：Tab 走过去不选第一项，打了字才选", async () => {
    // newer browsers answer scrollIntoView with a promise, which an effect must not give back to React
    const scroll = vi.fn(() => Promise.resolve());
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scroll, configurable: true });
    const language: EditColumn<Doc> = {
      key: "language",
      title: "语言",
      width: 80,
      value: (d) => d.metadata.language ?? null,
      edit: { type: "select", options: [{ value: "zh", label: "中文" }, { value: "en", label: "英文" }] },
    };
    const { user, onSave } = open({ columns: [language, ...columns] });
    // the choice Enter and Tab take is the highlighted one; jsdom's select does not answer these keys itself
    const highlighted = () => document.querySelector(".ant-select-item-option-active")?.textContent;
    await user.click(cell(1, "语言"));
    await waitFor(() => expect(document.querySelector('.ant-select-item-option[title="中文"]')).toBeTruthy());
    expect(highlighted()).toBeUndefined();
    await user.keyboard("英");
    await waitFor(() => expect(highlighted()).toBe("英文"));
    await user.keyboard("{Tab}");
    expect(input("标题").value).toBe("news_001");
    expect(sent(onSave)).toEqual([]);
    expect(scroll).toHaveBeenCalled();
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });
});
