import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { AgentMessage, ToolCall } from "../src/api";
import { ResultContext } from "../src/components/results/cards";
import { fromMessage, scrubIds, type ChainMessage } from "../src/features/assistant/chain";
import { AiMessage } from "../src/features/assistant/ChainView";
import { Markdown } from "../src/features/assistant/Markdown";
import { ToolList } from "../src/features/assistant/ToolList";
import UiBlock from "../src/openui/UiBlock";

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>{node}</ResultContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const stored = (over: Partial<AgentMessage>): ChainMessage =>
  fromMessage({ id: "m1", role: "assistant", content: "", parts: [], tool_calls: [], created_at: "2026-10-28T00:00:00Z", duration_ms: 3200, ...over });

const proposal: ToolCall = {
  id: "t1",
  name: "annot.create_layer",
  args: { corpus_id: "c1", kind: "pos", name: "词性" },
  state: "needs_confirmation",
  result_summary: "等待确认",
  duration_ms: 3,
  confirm: { title: "新建词性标注层「词性」并预标", lines: ["语料库：导入验收", "文档：1 篇"] },
};

describe("internal IDs", () => {
  it("drops id pairs, UUIDs and hex ids from prose and leaves ordinary text alone", () => {
    expect(scrubIds("统计已完成（stat_id `4e543dce-52ab-4752-b730-3a857788dbea`）：节点为“翻译”")).toBe("统计已完成：节点为“翻译”");
    expect(scrubIds("检索完成，search_id: d855d9a4a1780d91。共 46 次")).toBe("检索完成。共 46 次");
    expect(scrubIds("文档 d707a3b0-1111-4111-8111-111111111111:10-12 里")).toBe("文档 里");
    expect(scrubIds("共 1,284 条命中 [1]，logDice 10.61，2020 年")).toBe("共 1,284 条命中 [1]，logDice 10.61，2020 年");
  });
});

describe("answer Markdown", () => {
  it("renders tables, headings, lists and bold instead of pipes and markers", () => {
    render(<Markdown text={"## 结果\n\n| 语料库 | 语言 | 规模 |\n|---|---|---:|\n| 维基百科中文 | zh | 1,000 篇 |\n\n- **第一** 项\n- 第二项"} />);
    expect(document.querySelector("h3.md-h")?.textContent).toBe("结果");
    const cells = [...document.querySelectorAll(".md-table th")].map((th) => th.textContent);
    expect(cells).toEqual(["语料库", "语言", "规模"]);
    expect(document.querySelector(".md-table td")?.textContent).toBe("维基百科中文");
    expect(document.body.textContent).not.toContain("|");
    expect(document.querySelectorAll(".md-list li")).toHaveLength(2);
    expect(document.querySelector(".md-list strong")?.textContent).toBe("第一");
  });
});

describe("confirm card", () => {
  it("shows the proposal with 执行 / 取消 on the latest message and sends the answer", async () => {
    const onConfirm = vi.fn(async () => {});
    wrap(<AiMessage m={stored({ tool_calls: [proposal], parts: [{ type: "text", text: "将新建词性层，请确认。" }] })} onConfirm={onConfirm} />);
    expect(screen.getByText("新建词性标注层「词性」并预标")).toBeTruthy();
    expect(screen.getByText("文档：1 篇")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /执行/ }));
    });
    expect(onConfirm).toHaveBeenCalledWith(["t1"], "execute");
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
  });

  it("older or answered cards show what happened instead of buttons", () => {
    const { unmount } = wrap(<AiMessage m={stored({ tool_calls: [proposal] })} />);
    expect(screen.getByText("未执行")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /执行/ })).toBeNull();
    unmount();
    // the run that followed executed the call
    const executed = stored({ id: "m2", tool_calls: [{ ...proposal, id: "t2", state: "succeeded", result_summary: "标注层 词性 预标中" }] });
    wrap(<AiMessage m={stored({ tool_calls: [{ ...proposal, state: "confirmed" }] })} next={executed} />);
    expect(screen.getByText("已执行")).toBeTruthy();
  });

  it("a confirmed card reads 已执行 only after the tool's result: 执行中 while the run goes on, 未执行 if it ended first", () => {
    const card = stored({ tool_calls: [{ ...proposal, state: "confirmed" }] });
    const state = (next?: ChainMessage) => {
      const { unmount } = wrap(<AiMessage m={card} next={next} />);
      const shown = document.querySelector(".cc-state")?.textContent;
      unmount();
      return shown;
    };
    const run = (over: Partial<ChainMessage>): ChainMessage => ({ ...stored({ id: "m2" }), ...over });
    const call = (over: Partial<ToolCall>): ToolCall => ({ ...proposal, id: "t2", confirm: undefined, ...over });
    expect(state(run({ status: "running" }))).toBe("执行中");
    expect(state(run({ status: "running", tools: [call({ state: "running" })] }))).toBe("执行中");
    expect(state(run({ status: "error", error: { code: "INTERNAL", message: "服务内部错误" } }))).toBe("未执行");
    expect(state(run({ status: "stopped", tools: [call({ state: "cancelled" })] }))).toBe("已取消");
    expect(state()).toBe("未执行");
    // contracts/p15-a.md 第七节: what was not done says so, also where the conversation has no reason for it
    expect(state(run({ status: "done", tools: [call({ state: "failed", result_summary: "FORBIDDEN" })] }))).toBe("执行失败");
    expect(state(run({ status: "done", tools: [call({ state: "succeeded" })] }))).toBe("已执行");
  });

  it("a sample that was drawn is coded from its card; one that was not has no way there (B91)", () => {
    const sample: ToolCall = {
      id: "t1",
      name: "sample.create",
      args: { n: 20, layer_name: "市场" },
      state: "confirmed",
      result_summary: "已确认执行",
      confirm: { title: "抽样编码：新建抽样层「市场」", lines: ["查询式：market"] },
    };
    const run = (state: ToolCall["state"], ref?: ToolCall["result_ref"]): ChainMessage => ({ ...stored({ id: "m2" }), status: "done", tools: [{ ...sample, id: "r1", state, confirm: undefined, result_ref: ref }] });
    const { unmount } = wrap(<AiMessage m={stored({ tool_calls: [sample] })} next={run("succeeded", { kind: "layer", id: "L9" })} />);
    expect(screen.getByRole("link", { name: "开始编码" }).getAttribute("href")).toBe("/p/p1/annotate?layer=L9");
    unmount();
    wrap(<AiMessage m={stored({ tool_calls: [sample] })} next={run("failed")} />);
    expect(screen.queryByRole("link", { name: "开始编码" })).toBeNull();
  });

  it("says what became of each proposal, by the call that names it (B88)", () => {
    const item = (id: string, n: number): ToolCall => ({ id, name: "sample.create", args: { n }, state: "confirmed", result_summary: "已确认执行", confirm: { title: `抽样编码：新建抽样层「${id}」`, lines: [] } });
    const did = (from: ToolCall, state: ToolCall["state"], error?: string): ToolCall => ({ ...from, id: `r-${from.id}`, proposal_id: from.id, state, confirm: undefined, result_summary: "", error_message: error });
    const show = (cards: ToolCall[], status: ChainMessage["status"], tools: ToolCall[]) => {
      const { unmount } = wrap(<AiMessage m={stored({ tool_calls: cards })} next={{ ...stored({ id: "m2" }), status, tools }} />);
      const seen = [".cc-state", ".cc-mark", ".cc-error"].map((s) => [...document.querySelectorAll(`.confirm-card ${s}`)].map((e) => e.textContent));
      unmount();
      return seen;
    };
    // the same call proposed twice: told apart by what they name, whichever was run first
    const [a, b] = [item("甲", 3), item("乙", 3)];
    const EXPIRED = "语料已更新，请重新检索";
    expect(show([a], "done", [did(a, "succeeded")])).toEqual([["已执行"], [], []]);
    expect(show([a], "done", [did(a, "failed", EXPIRED)])).toEqual([["执行失败"], [], [EXPIRED]]);
    expect(show([a], "stopped", [did(a, "cancelled")])).toEqual([["已取消"], [], []]);
    expect(show([a, b], "running", [did(a, "failed", EXPIRED), did(b, "running")])).toEqual([["执行中"], [], []]);
    expect(show([a, b], "done", [did(b, "failed", EXPIRED), did(a, "succeeded")])).toEqual([["部分执行"], ["已执行", "执行失败"], [EXPIRED]]);
    expect(show([a, b], "stopped", [did(a, "failed", EXPIRED)])).toEqual([["执行失败"], ["执行失败", "未执行"], [EXPIRED]]);
    expect(show([a, b], "done", [did(a, "failed", EXPIRED), did(b, "failed", EXPIRED)])).toEqual([["执行失败"], [], [EXPIRED, EXPIRED]]);
  });

  it("two confirmed items, the first done and then stopped: 执行中 while it runs, then 部分执行 with a mark per item (第三轮 #3)", () => {
    const item = (id: string, text: string): ToolCall => ({
      id,
      name: "evidence.add",
      args: { kind: "text", text },
      state: "confirmed",
      result_summary: "已确认执行",
      confirm: { title: `加入证据篮：${text}`, lines: [] },
    });
    const run = (status: ChainMessage["status"], tools: ToolCall[]): ChainMessage => ({ ...stored({ id: "m2" }), status, tools });
    const did = (from: ToolCall, id: string, state: ToolCall["state"]): ToolCall => ({ ...from, id, state, confirm: undefined, result_summary: "" });
    const show = (card: ChainMessage, next: ChainMessage) => {
      const { unmount } = wrap(<AiMessage m={card} next={next} />);
      const seen = {
        state: document.querySelector(".cc-state")?.textContent,
        marks: [...document.querySelectorAll(".cc-item")].map((el) => el.querySelector(".cc-mark")?.textContent ?? null),
      };
      unmount();
      return seen;
    };

    const [a, b] = [item("t1", "甲"), item("t2", "乙")];
    const card = stored({ tool_calls: [a, b] });
    expect(show(card, run("running", [did(a, "r1", "succeeded")]))).toEqual({ state: "执行中", marks: [null, null] });
    expect(show(card, run("running", [did(a, "r1", "succeeded"), did(b, "r2", "running")]))).toEqual({ state: "执行中", marks: [null, null] });
    expect(show(card, run("stopped", [did(a, "r1", "succeeded")]))).toEqual({ state: "部分执行", marks: ["已执行", "未执行"] });
    expect(show(card, run("stopped", [did(a, "r1", "succeeded"), did(b, "r2", "cancelled")]))).toEqual({ state: "部分执行", marks: ["已执行", "已取消"] });
    expect(show(card, run("stopped", []))).toEqual({ state: "未执行", marks: [null, null] });
    expect(show(card, run("done", [did(a, "r1", "succeeded"), did(b, "r2", "failed")]))).toEqual({ state: "部分执行", marks: ["已执行", "执行失败"] });

    // the same call proposed twice: one result covers one item only
    const twin = stored({ tool_calls: [a, { ...a, id: "t3" }] });
    expect(show(twin, run("stopped", [did(a, "r1", "succeeded")]))).toEqual({ state: "部分执行", marks: ["已执行", "未执行"] });
    expect(show(twin, run("done", [did(a, "r1", "succeeded"), did(a, "r2", "succeeded")]))).toEqual({ state: "已执行", marks: [null, null] });

    // the arguments read back with their keys in another order are the same call
    const reordered = { ...did(a, "r1", "succeeded"), args: { text: "甲", kind: "text" } };
    expect(show(stored({ tool_calls: [a] }), run("done", [reordered]))).toEqual({ state: "已执行", marks: [null] });
  });

  it("one of two items confirmed (an API caller may confirm a subset), the first executed: reloaded, 部分执行 with 已执行 on the first (第四轮 #4)", () => {
    const item = (id: string, text: string, state: ToolCall["state"]): ToolCall => ({
      id,
      name: "evidence.add",
      args: { kind: "text", text },
      state,
      result_summary: "",
      confirm: { title: `加入证据篮：${text}`, lines: [] },
    });
    const card: AgentMessage = { id: "m1", role: "assistant", content: "", parts: [], tool_calls: [item("t1", "甲", "confirmed"), item("t2", "乙", "needs_confirmation")], created_at: "2026-10-28T00:00:00Z" };
    const run: AgentMessage = {
      id: "m2",
      role: "assistant",
      content: "已加入。",
      parts: [{ type: "text", text: "已加入。" }],
      tool_calls: [{ id: "r1", name: "evidence.add", args: { text: "甲", kind: "text" }, state: "succeeded", result_summary: "已加入证据篮", duration_ms: 4 }],
      created_at: "2026-10-28T00:00:01Z",
    };
    wrap(<AiMessage m={fromMessage(card)} next={fromMessage(run)} />);
    expect(document.querySelector(".cc-state")?.textContent).toBe("部分执行");
    expect([...document.querySelectorAll(".cc-mark")].map((e) => e.textContent)).toEqual(["已执行", "未执行"]);
    expect(screen.queryByRole("button", { name: /执行/ })).toBeNull();
  });
});

describe("stop and actions", () => {
  it("a stopped empty answer says 已停止 and offers only 重新生成", () => {
    wrap(<AiMessage m={stored({ stopped: true })} onRegenerate={() => {}} noteTitle="x" />);
    expect(screen.getByText("已停止")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /复制/ })).toBeNull();
    // no 笔记 ▾ (保存为新笔记 / 插入到已有笔记) without an answer
    expect(screen.queryByRole("button", { name: /笔记/ })).toBeNull();
    expect(screen.getByRole("button", { name: /重新生成/ })).toBeTruthy();
  });

  it("a stored stopped message with reasoning keeps the 已停止 trace line", () => {
    wrap(<AiMessage m={stored({ stopped: true, parts: [{ type: "thinking", text: "先检索。" }] })} />);
    expect(document.querySelector(".think-label")?.textContent).toBe("已停止 · 0 次工具调用");
  });

  it("no action row while the answer is still empty", () => {
    const m: ChainMessage = { ...stored({}), status: "running" };
    wrap(<AiMessage m={m} onRegenerate={() => {}} />);
    expect(document.querySelector(".ans-actions")).toBeNull();
  });

  it("the expanded chain lists the tool steps before the reasoning", () => {
    const call: ToolCall = { id: "c1", name: "stats.collocations", args: { node: "翻译", window: 5, scope: { corpus_id: "c1" }, document_ordinal: 1, sentence_index: 1 }, args_summary: "节点词：翻译 · 第 2 句", state: "succeeded", result_summary: "搭配：62 行" };
    wrap(<AiMessage m={stored({ tool_calls: [call], parts: [{ type: "thinking", text: "Scope corpus d837a3b0-1111-4111-8111-111111111111 统计搭配。" }, { type: "text", text: "完成。" }] })} />);
    fireEvent.click(document.querySelector<HTMLButtonElement>(".think-head")!);
    const scroll = document.querySelector(".think-scroll")!;
    expect(scroll.firstElementChild?.className).toBe("steps");
    expect(scroll.querySelector(".step-title")?.textContent).toBe("计算搭配");
    expect(scroll.querySelector(".step-args")?.textContent).toBe("节点词：翻译 · 第 2 句");
    expect(scroll.querySelector(".think-text")?.textContent).not.toMatch(/d837a3b0/);
  });
});

describe("what a step says (contracts/p15-a.md 第七节, B90)", () => {
  const step = (over: Partial<ToolCall>) => {
    const call: ToolCall = { id: "c1", name: "sample.create", args: { n: 3, layer_name: "市场" }, state: "succeeded", result_summary: "已抽样 3 / 11 条", ...over };
    const { unmount } = wrap(<AiMessage m={stored({ tool_calls: [call], parts: [{ type: "text", text: "完成。" }] })} />);
    fireEvent.click(document.querySelector<HTMLButtonElement>(".think-head")!);
    const row = document.querySelector(".think-scroll .step")!;
    const said = [".step-res", ".step-args"].map((s) => row.querySelector(s)?.textContent ?? null);
    unmount();
    return said;
  };

  it("the arguments in the agent's words, never the raw ones", () => {
    expect(step({ args_summary: "抽样 3 条" })).toEqual(["已抽样 3 / 11 条", "抽样 3 条"]);
    expect(step({ args_summary: "" })).toEqual(["已抽样 3 / 11 条", null]);
    // a conversation of before
    expect(step({})).toEqual(["已抽样 3 / 11 条", null]);
  });

  it("a failure says its reason, without the code and the diagnostics", () => {
    const raw = "SEARCH_EXPIRED: 语料已更新，请重新检索（layer_id L9）";
    expect(step({ state: "failed", result_summary: raw, error_message: "语料已更新，请重新检索" })[0]).toBe("语料已更新，请重新检索");
    expect(step({ state: "failed", result_summary: raw })[0]).toBe("失败");
  });
});

describe("tools rail", () => {
  it("groups tools by capability with Chinese names, folded until opened", () => {
    render(<ToolList used={new Set(["corpus.search"])} />);
    expect(screen.getByText("语料与检索")).toBeTruthy();
    expect(screen.queryByText("检索语料")).toBeNull();
    fireEvent.click(screen.getByText("语料与检索"));
    expect(screen.getByText("检索语料")).toBeTruthy();
    expect(screen.getByText("已用 1")).toBeTruthy();
    expect(document.body.textContent).not.toContain("corpus.search");
  });
});

describe("unknown OpenUI components", () => {
  it("renders the children of an unregistered layout component instead of dropping them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    wrap(<UiBlock lang={'root = Stack([a, b])\na = Callout("info", "三条例句已列出")\nb = Callout("warning", "只含前 20 行")'} />);
    expect(await screen.findByText("三条例句已列出")).toBeTruthy();
    expect(screen.getByText("只含前 20 行")).toBeTruthy();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('"Stack"'))).toHaveLength(1);
    warn.mockRestore();
  });
});

describe("confirm-execute run refreshes what the write tool changed (R1)", () => {
  it("invalidates the evidence basket when evidence.add succeeds in the confirm stream", async () => {
    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useAgentChat } = await import("../src/features/assistant/useAgentChat");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, "invalidateQueries");
    const call = { id: "t2", name: "evidence.add", args: {}, state: "succeeded", result_summary: "已加入证据篮", duration_ms: 5 };
    const sse = [
      `event: start\ndata: ${JSON.stringify({ message_id: "m2" })}\n\n`,
      `event: tool_call\ndata: ${JSON.stringify({ ...call, state: "running" })}\n\n`,
      `event: tool_result\ndata: ${JSON.stringify(call)}\n\n`,
      `event: done\ndata: ${JSON.stringify({ message: { id: "m2", role: "assistant", content: "", parts: [], tool_calls: [call], created_at: "2026-10-28T00:00:00Z" } })}\n\n`,
    ].join("");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/confirm")) return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      return new Response(JSON.stringify({ id: "s1", state: "idle", messages: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const { result } = renderHook(() => useAgentChat({ projectId: "p1", sessionId: "s1", scope: null }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(async () => {
      await result.current.confirm(["t1"], "execute");
    });
    await waitFor(() => expect(spy.mock.calls.some(([f]) => JSON.stringify(f?.queryKey) === '["evidence"]')).toBe(true));
  });
});

describe("reasoning names tools by capability (Q66)", () => {
  it("replaces Pi and contract tool names with their Chinese titles", async () => {
    const { toolNamesToTitles } = await import("../src/features/assistant/chain");
    expect(toolNamesToTitles("需要先调用 corpora_list，再用 corpus_sentence 和 annot.suggest_spans。")).toBe(
      "需要先调用 “列出语料库”，再用 “读取句子” 和 “提出片段建议”。",
    );
    expect(toolNamesToTitles("my_corpora_list_x 不变")).toBe("my_corpora_list_x 不变");
  });
});
