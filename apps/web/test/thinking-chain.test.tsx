import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { AgentMessage, AgentSessionDetail, ToolCall } from "../src/api";
import { applyEvent, fmtChars, fromMessage, markStopped, newChain, type ChainMessage } from "../src/features/assistant/chain";
import { AiMessage, chainLabel } from "../src/features/assistant/ChainView";
import type { SseEvent } from "../src/features/assistant/sse";
import { itemsFrom } from "../src/features/assistant/useAgentChat";

const call: ToolCall = { id: "t1", name: "corpus.search", args: { query: "翻译/v +文化" }, state: "running", result_summary: "", duration_ms: 0 };
const ev = (event: string, data: unknown): SseEvent => ({ event, data: JSON.stringify(data) });

const script: SseEvent[] = [
  ev("start", { message_id: "m1" }),
  ev("thinking", { delta: "先检索命中规模。", part: 0 }),
  ev("tool_call", call),
  ev("tool_result", { ...call, state: "succeeded", result_summary: "1,284 条命中", duration_ms: 1500, result_ref: { kind: "search", id: "s1" } }),
  ev("text", { delta: "共 1,284 条", part: 1 }),
  ev("text", { delta: "命中 [1]。", part: 1 }),
  ev("done", {
    message: {
      id: "m1",
      role: "assistant",
      content: "共 1,284 条命中 [1]。",
      parts: [
        { type: "thinking", text: "先检索命中规模。" },
        { type: "text", text: "共 1,284 条命中 [1]。" },
      ],
      tool_calls: [{ ...call, state: "succeeded", result_summary: "1,284 条命中", duration_ms: 1500 }],
      created_at: "2026-10-27T00:00:00Z",
      duration_ms: 4200,
    },
  }),
];

let push: (e: SseEvent, t: number) => void = () => {};
let stop: () => void = () => {};
function Harness() {
  const [m, setM] = useState<ChainMessage>(() => newChain(0));
  push = (e, t) => setM((x) => applyEvent(x, e, t));
  stop = () => setM((x) => markStopped(x, 9000));
  return <AiMessage m={m} />;
}

const label = () => document.querySelector(".think-label")?.textContent;
const open = () => document.querySelector(".think")?.getAttribute("data-open");
const head = () => document.querySelector<HTMLButtonElement>(".think-head")!;

describe("thinking chain", () => {
  it("thinks in one line with a peek, then collapses to the trace line when the answer starts", () => {
    render(<Harness />);
    expect(label()).toBe("思考中");
    expect(document.querySelector(".think .dots")).toBeTruthy();
    expect(open()).toBe("false");
    expect(head().getAttribute("aria-expanded")).toBe("false");

    act(() => push(script[0], 100));
    act(() => push(script[1], 200));
    act(() => push(script[2], 300));
    expect(label()).toBe("思考中");
    expect(document.querySelector(".think-tool")?.textContent).toBe("正在检索语料…");
    // Peek: ticker + only the current tool row; the full timeline is not rendered.
    expect(document.querySelector(".think-peek .think-ticker")).toBeTruthy();
    const step = document.querySelector(".think-peek .step")!;
    expect(step.className).toContain("active");
    expect(step.querySelector(".step-title")?.textContent).toBe("检索语料");
    expect(step.querySelector(".step-key")?.textContent).toBe('"翻译/v +文化"');
    // a query string is mono; labels and summaries keep the interface font
    expect(step.querySelector(".step-key")?.classList.contains("mono")).toBe(true);
    expect(step.querySelector(".step-res")?.textContent).toBe("运行中");
    expect(document.querySelector(".think-scroll")).toBeNull();

    act(() => push(script[3], 1800));
    expect(document.querySelector(".step")!.className).toContain("done");
    expect(screen.getByText("1,284 条命中")).toBeTruthy();

    act(() => push(script[4], 2500));
    expect(open()).toBe("false");
    expect(document.querySelector(".think-peek")).toBeNull();
    expect(label()).toBe("已思考 2.5 秒 · 1 次工具调用 · 8 字");
    expect(document.querySelector(".caret")).toBeTruthy();

    act(() => push(script[5], 2600));
    act(() => push(script[6], 4200));
    expect(document.querySelector(".caret")).toBeNull();
    expect(document.querySelector(".answer")?.textContent).toBe("共 1,284 条命中 1。");
    expect(document.querySelector(".cite")?.textContent).toBe("1");
    expect(label()).toBe("已思考 2.5 秒 · 1 次工具调用 · 8 字");
    expect(screen.getByRole("button", { name: /复制/ })).toBeTruthy();

    // Trace line expands to the full reasoning and timeline, and folds back.
    act(() => head().click());
    expect(open()).toBe("true");
    expect(head().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".think-scroll .think-text")?.textContent).toBe("先检索命中规模。");
    // Expanded steps name the arguments in Chinese; tool names and IDs are not shown.
    expect(document.querySelector(".think-scroll .step-args")?.textContent).toBe("查询式 翻译/v +文化");
    expect(Array.from(document.querySelectorAll(".think-scroll .step-args .mono")).map((e) => e.textContent)).toEqual(["翻译/v +文化"]);
    expect(document.querySelector(".think-scroll .step-tool")).toBeNull();
    act(() => head().click());
    expect(open()).toBe("false");
  });

  it("keeps a manual expand when the answer starts", () => {
    render(<Harness />);
    act(() => push(script[0], 100));
    act(() => push(script[1], 200));
    act(() => push(script[2], 300));
    act(() => head().click());
    expect(open()).toBe("true");
    expect(document.querySelector(".think-peek")).toBeNull();
    expect(document.querySelectorAll(".think-scroll .step").length).toBe(1);
    act(() => push(script[3], 1800));
    act(() => push(script[4], 2500));
    expect(open()).toBe("true");
    expect(label()).toBe("已思考 2.5 秒 · 1 次工具调用 · 8 字");
  });

  it("labels elapsed seconds and reasoning length while thinking", () => {
    let m = newChain(0);
    m = applyEvent(m, ev("thinking", { delta: "先检索命中规模。", part: 0 }), 100);
    expect(chainLabel(m, 3240)).toEqual({ text: "思考中", live: true, meta: "3.2 秒 · 8 字", tool: null });
    m = applyEvent(m, ev("tool_call", call), 300);
    expect(chainLabel(m, 4000).tool).toBe("正在检索语料…");
    expect(fmtChars(860)).toBe("860 字");
    expect(fmtChars(1234)).toBe("1.2k 字");
    expect(fmtChars(2000)).toBe("2k 字");
  });

  it("renders a stored message as the collapsed trace line", () => {
    const done = JSON.parse(script[6].data).message;
    render(<AiMessage m={fromMessage(done)} />);
    expect(open()).toBe("false");
    expect(label()).toBe("已思考 4.2 秒 · 1 次工具调用 · 8 字");
    expect(document.querySelector(".think-peek")).toBeNull();
  });

  it("marks running steps cancelled when stopped", () => {
    render(<Harness />);
    act(() => push(script[0], 100));
    act(() => push(script[2], 300));
    act(() => stop());
    expect(label()).toBe("已停止 · 1 次工具调用");
    act(() => head().click());
    const step = document.querySelector(".think-scroll .step")!;
    expect(step.className).toContain("failed");
    expect(step.querySelector(".step-res")?.textContent).toBe("已取消");
  });

  it("shows the error from an error event", () => {
    render(<Harness />);
    act(() => push(script[0], 100));
    act(() => push(script[2], 300));
    act(() => push(ev("error", { code: "MODEL_TIMEOUT", message: "模型响应超时" }), 900));
    expect(label()).toBe("出错 · 1 次工具调用");
    expect(screen.getByRole("alert").textContent).toBe("模型响应超时");
    act(() => head().click());
    expect(document.querySelector(".step")!.className).toContain("failed");
  });

  it("puts the error code after an English upstream message only, not after Chinese text (B29)", () => {
    const alertFor = (error: { code: string; message: string }) => {
      const m = applyEvent(applyEvent(newChain(0), ev("start", { message_id: "m1" }), 100), ev("error", error), 900);
      const { unmount } = render(<AiMessage m={m} />);
      const alert = screen.getByRole("alert");
      const shown = { text: alert.textContent, code: alert.querySelector(".err-code")?.textContent ?? null };
      unmount();
      return shown;
    };
    const rejected = "模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试";
    expect(alertFor({ code: "MODEL_CONTENT_REJECTED", message: rejected })).toEqual({ text: rejected, code: null });
    expect(alertFor({ code: "MODEL_REQUEST_FAILED", message: "Upstream returned 502 Bad Gateway" })).toEqual({
      text: "Upstream returned 502 Bad GatewayMODEL_REQUEST_FAILED",
      code: "MODEL_REQUEST_FAILED",
    });
    // No message: the Chinese fallback is shown, so no code either.
    expect(alertFor({ code: "INTERNAL", message: "" })).toEqual({ text: "运行失败", code: null });
  });

  it("shows a failed run loaded from history as the live error event left it, with 重新生成 (B28)", () => {
    const searched: ToolCall = { ...call, state: "succeeded", result_summary: "1,284 条命中", duration_ms: 1500 };
    const failure = { code: "MODEL_CONTENT_REJECTED", message: "模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试" };
    const events: [SseEvent, number][] = [
      [ev("start", { message_id: "m1" }), 100],
      [ev("text", { delta: "我先检索命中。", part: 0 }), 200],
      [ev("tool_call", call), 300],
      [ev("tool_result", searched), 1800],
      [ev("error", failure), 2600],
    ];
    const live = events.reduce((m, [e, t]) => applyEvent(m, e, t), newChain(0));
    const stored: AgentMessage = {
      id: "m1",
      role: "assistant",
      content: "我先检索命中。",
      parts: [{ type: "text", text: "我先检索命中。" }],
      tool_calls: [searched],
      created_at: "2026-12-05T00:00:00Z",
      duration_ms: 2600,
      error: failure,
    };
    const detail: AgentSessionDetail = {
      id: "s1",
      project_id: "p1",
      owner_id: "u1",
      title: "翻译",
      scope: null,
      state: "idle",
      created_at: stored.created_at,
      updated_at: stored.created_at,
      message_count: 2,
      messages: [{ id: "q1", role: "user", content: "翻译作动词的用法", parts: [], tool_calls: [], created_at: stored.created_at }, stored],
    };
    const loaded = itemsFrom(detail)[1];
    if (loaded.kind !== "ai") throw new Error("expected the assistant reply");

    const view = (m: ChainMessage) => {
      const { container, unmount } = render(<AiMessage m={m} onRegenerate={() => {}} />);
      const html = container.innerHTML.replace(/_r_\w+_/g, "id"); // React useId differs per render
      const shown = {
        status: container.querySelector(".msg-ai")?.getAttribute("data-status"),
        label: label(),
        alert: screen.getByRole("alert").textContent,
        answer: container.querySelector(".answer")?.textContent,
        regenerate: !!screen.queryByRole("button", { name: /重新生成/ }),
      };
      unmount();
      return { html, shown };
    };
    const fromHistory = view(loaded.m);
    expect(fromHistory.shown).toMatchObject({ status: "error", label: "出错 · 1 次工具调用", alert: failure.message, regenerate: true });
    expect(fromHistory.shown.answer).toContain("我先检索命中。");
    expect(fromHistory.html).toBe(view(live).html);
  });

  it("a reply that fails before any output keeps the line 出错 · 0 次工具调用, with nothing to expand, live and after a reload", () => {
    const failure = { code: "MODEL_CONTENT_REJECTED", message: "模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试" };
    const live = applyEvent(applyEvent(newChain(0), ev("start", { message_id: "m1" }), 100), ev("error", failure), 900);
    const at = "2026-12-06T00:00:00Z";
    const stored: AgentMessage = { id: "m1", role: "assistant", content: "", parts: [], tool_calls: [], created_at: at, duration_ms: 800, error: failure };
    const detail: AgentSessionDetail = {
      id: "s1",
      project_id: "p1",
      owner_id: "u1",
      title: "翻译",
      scope: null,
      state: "idle",
      created_at: at,
      updated_at: at,
      message_count: 2,
      messages: [{ id: "q1", role: "user", content: "翻译作动词的用法", parts: [], tool_calls: [], created_at: at }, stored],
    };
    const loaded = itemsFrom(detail)[1];
    if (loaded.kind !== "ai") throw new Error("expected the assistant reply");

    const view = (m: ChainMessage) => {
      const { container, unmount } = render(<AiMessage m={m} onRegenerate={() => {}} />);
      const line = container.querySelector(".think");
      const alert = screen.getByRole("alert");
      const shown = {
        status: container.querySelector(".msg-ai")?.getAttribute("data-status"),
        label: label(),
        toggle: !!container.querySelector(".think button, .think [aria-expanded], .think .chev"),
        lineAboveAlert: !!line && !!(line.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING),
        alert: alert.textContent,
        regenerate: !!screen.queryByRole("button", { name: /重新生成/ }),
      };
      unmount();
      return shown;
    };
    const expected = { status: "error", label: "出错 · 0 次工具调用", toggle: false, lineAboveAlert: true, alert: failure.message, regenerate: true };
    expect(view(live)).toEqual(expected);
    expect(view(loaded.m)).toEqual(expected);
  });
});
