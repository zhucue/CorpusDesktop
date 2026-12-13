import { App, Dropdown } from "antd";
import { lazy, Suspense, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { codeBeside, errorText, type ToolCall } from "../../api";
import { ResultContext } from "../../components/results/cards";
import { knowledgeHref } from "../knowledge/data";
import { NotePicker, writeToNote, type NoteTarget } from "../knowledge/NotePicker";
import { DemoGuard } from "../demo/demo";
import { Icon } from "../../components/Icon";
import { TOOL_VIEW } from "../../components/global/tools";
import { reducedMotion } from "../../theme/motion";
import { answerParts, fmtChars, hasContent, isThinking, pendingCalls, plainText, resultText, scrubIds, thinkingChars, thinkingText, toolNamesToTitles, type ChainMessage } from "./chain";
import { Markdown } from "./Markdown";

const UiBlock = lazy(() => import("../../openui/UiBlock"));

/** Reveal `text` 2–3 characters every 16–32 ms while `active`; jumps to the end otherwise. */
export function useTypewriter(text: string, active: boolean): number {
  const [shown, setShown] = useState(active ? 0 : text.length);
  const target = useRef(text.length);
  target.current = text.length;
  useEffect(() => {
    if (!active || reducedMotion()) {
      setShown(text.length);
      return;
    }
    let t: ReturnType<typeof setTimeout>;
    const step = () => {
      setShown((n) => {
        if (n >= target.current) return n;
        return Math.min(target.current, n + (Math.random() < 0.3 ? 3 : 2));
      });
      t = setTimeout(step, 16 + Math.random() * 16);
    };
    t = setTimeout(step, 16);
    return () => clearTimeout(t);
  }, [active, text.length]);
  return active ? Math.min(shown, text.length) : text.length;
}

const STATE_TEXT: Partial<Record<ToolCall["state"], string>> = {
  running: "运行中",
  cancelled: "已取消",
  needs_confirmation: "待确认",
  confirmed: "已确认",
  declined: "已取消",
};
const STATE_CLASS: Record<ToolCall["state"], string> = {
  running: "active",
  succeeded: "done",
  failed: "failed",
  cancelled: "failed",
  needs_confirmation: "pending",
  confirmed: "done",
  declined: "failed",
};

/** One tool call as a compact row: family icon, title, arguments, result, state dot; with `detail` the arguments take the
 * second line, in full. */
function Step({ call, detail }: { call: ToolCall; detail?: boolean }) {
  const view = TOOL_VIEW[call.name];
  const cls = STATE_CLASS[call.state] ?? "done";
  const res = scrubIds(call.state === "failed" ? call.error_message || "失败" : (STATE_TEXT[call.state] ?? resultText(call)));
  const args = scrubIds(call.args_summary ?? "");
  return (
    <li className={`step ${cls} ${detail ? "full" : ""}`} data-state={call.state}>
      <Icon name={view?.icon ?? "tool"} size={14} className="step-ic" />
      <div className="step-row">
        <span className="step-title">{view?.title ?? call.name}</span>
        {args && !detail && <b className="step-key">{args}</b>}
        <span className="step-res" title={res}>
          {res}
        </span>
        <span className="step-dot" aria-hidden />
      </div>
      {args && detail && <div className="step-args">{args}</div>}
    </li>
  );
}

/** Header text: live "思考中 · 3.2 秒 · 1.2k 字 · 正在检索语料…"; afterwards one trace line. */
export function chainLabel(m: ChainMessage, now: number): { text: string; live: boolean; meta: string; tool: string | null } {
  const n = m.tools.length;
  const chars = thinkingChars(m);
  const charText = chars ? ` · ${fmtChars(chars)}` : "";
  if (m.status === "stopped") return { text: `已停止 · ${n} 次工具调用`, live: false, meta: "", tool: null };
  if (m.status === "cancelled") return { text: `已取消 · ${n} 次工具调用`, live: false, meta: "", tool: null };
  if (m.status === "error") return { text: `出错 · ${n} 次工具调用`, live: false, meta: "", tool: null };
  if (isThinking(m)) {
    const running = m.tools.find((t) => t.state === "running");
    const secs = Math.max(0, (now - m.startedAt) / 1000);
    const tool = running ? (TOOL_VIEW[running.name]?.label ?? `正在调用 ${running.name}…`) : null;
    return { text: "思考中", live: true, meta: `${secs.toFixed(1)} 秒${charText}`, tool };
  }
  // Live messages: time until the answer started. Stored messages: the recorded duration.
  const ms = m.answerAt != null ? m.answerAt - m.startedAt : (m.durationMs ?? now - m.startedAt);
  const secs = Math.max(0, ms / 1000);
  return { text: `已思考 ${secs.toFixed(1)} 秒 · ${n} 次工具调用${charText}`, live: false, meta: "", tool: null };
}

/** Re-render every `ms` while `active`; returns the current time. */
function useNow(active: boolean, ms = 100): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return active ? now : Date.now();
}

/** While `active`, keep a scroll box pinned to the bottom as `dep` changes, unless the reader scrolled up in it. */
function useStickToBottom<T extends HTMLElement>(dep: unknown, active: boolean, threshold = 24) {
  const ref = useRef<T>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && active && stick.current) el.scrollTop = el.scrollHeight;
  }, [dep, active]);
  const onScroll = () => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
  };
  return { ref, onScroll };
}

/**
 * Thinking chain after Kimi CLI's compact indicator. While thinking: one header line (思考中 + dots, seconds,
 * characters, current tool), a two-line ticker of the latest reasoning and the latest tool row — the chat does
 * not grow. Click → full reasoning and tool timeline in a 40vh scroll box. When the answer starts it settles
 * into the trace line "已思考 N 秒 · N 次工具调用 · N 字"; a manual expand is kept.
 */
export function ThinkingChain({ m }: { m: ChainMessage }) {
  const thinking = thinkingText(m);
  const live = isThinking(m);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? false;
  const now = useNow(live);
  const label = chainLabel(m, now);
  const shownThinking = useTypewriter(thinking, m.status === "running");
  const visible = toolNamesToTitles(scrubIds(thinking.slice(0, shownThinking)));
  // Two-line ticker: the latest reasoning as one flowing line pair (blank lines would leave a line empty).
  const ticker = visible.replace(/\s+/g, " ").trim().slice(-240);
  const full = useStickToBottom<HTMLDivElement>(`${visible.length}:${m.tools.length}:${open}`, m.status === "running");
  const bodyId = useId();
  if (!m.tools.length && !thinking && m.status !== "running") {
    // A reply that failed before any reasoning or tool call keeps its trace line "出错 · 0 次工具调用", with nothing to expand.
    return m.status === "error" ? (
      <div className="think error" data-open="false">
        <div className="think-head static">
          <Icon name="alert" className="spark-ic" />
          <span className="think-label">{label.text}</span>
        </div>
      </div>
    ) : null;
  }
  const latest = m.tools.find((t) => t.state === "running") ?? m.tools.at(-1);
  return (
    <div className={`think ${live ? "running" : ""} ${m.status === "error" ? "error" : ""}`} data-open={open ? "true" : "false"}>
      <button className="think-head" type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setExpanded(!open)}>
        <Icon name={m.status === "error" ? "alert" : "spark"} className="spark-ic" />
        <span key={label.live ? "live" : label.text} className="think-label swap">
          {label.text}
          {label.live && (
            <span className="dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
          )}
        </span>
        {label.meta && <span className="think-meta">{label.meta}</span>}
        {label.tool && (
          <span key={label.tool} className="think-tool swap">
            {label.tool}
          </span>
        )}
        <Icon name="down" size={14} className="chev" />
      </button>
      {live && !open && (thinking || latest) && (
        <div className="think-peek">
          {thinking && (
            <div className="think-ticker" aria-hidden>
              <span>{ticker}</span>
            </div>
          )}
          {latest && (
            <ol className="steps">
              <Step key={latest.id} call={latest} />
            </ol>
          )}
        </div>
      )}
      <div className="think-body" id={bodyId}>
        <div className="think-inner">
          {open && (
            <div className="think-scroll" ref={full.ref} onScroll={full.onScroll}>
              {/* Tool steps first: a long reasoning text would push them out of the 40vh box. */}
              {m.tools.length > 0 && (
                <ol className="steps">
                  {m.tools.map((t) => (
                    <Step key={t.id} call={t} detail />
                  ))}
                </ol>
              )}
              {visible && <div className="think-text">{visible}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TextPart({ text, streaming }: { text: string; streaming: boolean }) {
  const shown = useTypewriter(text, streaming);
  return <Markdown text={scrubIds(text.slice(0, shown))} caret={streaming ? <span className="caret" aria-hidden /> : null} />;
}

export function Answer({ m }: { m: ChainMessage }) {
  const parts = answerParts(m);
  const streaming = m.status === "running";
  const errorMessage = m.error?.message || "运行失败";
  const errorCode = codeBeside(errorMessage, m.error?.code);
  let ui = 0;
  return (
    <div className="answer">
      {parts.map((p, i) => {
        const last = i === parts.length - 1;
        if (p.type === "text") return p.text.trim() ? <TextPart key={i} text={p.text} streaming={streaming && last} /> : null;
        if (p.type === "ui")
          return (
            <Suspense key={i} fallback={<span className="skel h28" />}>
              <UiBlock lang={p.lang} streaming={streaming && last} index={ui++} />
            </Suspense>
          );
        return null;
      })}
      {streaming && parts.length === 0 && m.answerAt != null && <span className="caret" aria-hidden />}
      {m.error && (
        <div className="alert err" role="alert">
          <Icon name="alert" size={14} />
          <span>
            {errorMessage}
            {errorCode && <span className="err-code">{errorCode}</span>}
          </span>
        </div>
      )}
    </div>
  );
}

/** Arguments compared as JSON values: object keys in any order, arrays in order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Each confirmed proposal's own call in `next`, the run that executes them; undefined while not started. Conversations
 * of before do not say which proposal a call is of: there it is the one of the same name and arguments, one by one, so
 * that a tool proposed twice is told apart.
 */
function executions(confirmed: ToolCall[], next?: ChainMessage): (ToolCall | undefined)[] {
  const left = [...(next?.tools ?? [])];
  return confirmed.map((p) => {
    const args = canonical(p.args);
    const at = left.findIndex((r) => (r.proposal_id ? r.proposal_id === p.id : r.name === p.name && canonical(r.args) === args));
    return at < 0 ? undefined : left.splice(at, 1)[0];
  });
}

const ran = (call?: ToolCall) => call?.state === "succeeded" || call?.state === "failed";

/** What became of a confirmed proposal, by its own call. A failed call of before has no reason to give. */
function resultOf(call?: ToolCall): "已执行" | "执行失败" | "已取消" | "未执行" {
  if (call?.state === "failed") return "执行失败";
  if (call?.state === "cancelled") return "已取消";
  return call?.state === "succeeded" ? "已执行" : "未执行";
}

/** The start of a note in the confirm card, read as text: without the marks of headings, lists and emphasis. It comes
 * as one line, where the dash between two numbers is no list. */
const withoutMarks = (markdown: string) =>
  markdown
    .replace(/(\d) - (?=\d)/g, "$1 – ")
    .replace(/(^|\s)(#{1,6}|[-*+>])(?=\s)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Confirm card for the write tools the assistant proposed (contracts/p2.md 第十二节). Buttons only on the latest
 * message (`onConfirm` given); older cards show what happened, item by item, from the run that executed them
 * (`next`): 执行中 while that run goes on, then what became of them all. Where they differ, 部分执行 if one was executed,
 * else 执行失败 if one failed, with a mark per item. A failed item says why. One never confirmed counts as not executed.
 */
export function ConfirmCard({
  m,
  next,
  onConfirm,
}: {
  m: ChainMessage;
  next?: ChainMessage;
  onConfirm?: (ids: string[], action: "execute" | "decline") => Promise<void>;
}) {
  const { projectId } = useContext(ResultContext);
  const [busy, setBusy] = useState<"execute" | "decline" | null>(null);
  const proposals = m.tools.filter((t) => t.confirm && ["needs_confirmation", "confirmed", "declined"].includes(t.state));
  if (!proposals.length) return null;
  const pending = pendingCalls(m);
  const open = pending.length > 0 && !!onConfirm && m.status !== "running";
  const confirmed = proposals.filter((t) => t.state === "confirmed");
  const calls = executions(confirmed, next);
  const callOf = (t: ToolCall) => calls[confirmed.indexOf(t)];
  const outcome = (t: ToolCall) => (t.state === "declined" ? "已取消" : resultOf(callOf(t)));
  const outcomes = proposals.map(outcome);
  const same = outcomes.every((o) => o === outcomes[0]);
  const state = open
    ? null
    : next?.status === "running" && calls.some((c) => !ran(c))
      ? "执行中"
      : same
        ? outcomes[0]
        : outcomes.includes("已执行")
          ? "部分执行"
          : outcomes.includes("执行失败")
            ? "执行失败"
            : "未执行";
  /** The layers these items drew a sample into, each to be coded by the user. */
  const samples = calls.filter((c) => c?.name === "sample.create" && c.state === "succeeded" && c.result_ref);
  /** What happened to each item, where they differ. */
  const mark = (t: ToolCall) => (!same && (state === "部分执行" || state === "执行失败") ? outcome(t) : null);
  const act = async (action: "execute" | "decline") => {
    setBusy(action);
    try {
      await onConfirm?.(
        pending.map((t) => t.id),
        action,
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="confirm-card" role="group" aria-label="确认操作" data-state={state ?? "pending"}>
      {proposals.map((t) => (
        <div className="cc-item" key={t.id}>
          <Icon name={TOOL_VIEW[t.name]?.icon ?? "tool"} size={14} className="cc-ic" />
          <div className="cc-body">
            <div className="cc-title">
              {t.confirm!.title}
              {mark(t) && (
                <span className="cc-mark" data-state={mark(t)}>
                  {mark(t)}
                </span>
              )}
            </div>
            {t.confirm!.lines.length > 0 && (
              <ul className="cc-lines">
                {t.confirm!.lines.map((l, i) => (
                  <li key={i}>{scrubIds(t.name === "kb.save" ? withoutMarks(l) : l)}</li>
                ))}
              </ul>
            )}
            {state !== "执行中" && callOf(t)?.error_message && <div className="cc-error">{callOf(t)!.error_message}</div>}
          </div>
        </div>
      ))}
      <div className="cc-actions">
        {open ? (
          <>
            <button className="btn p s" type="button" disabled={!!busy} onClick={() => void act("execute")}>
              <Icon name={busy === "execute" ? "loader" : "check"} size={14} />
              执行
            </button>
            <button className="btn s" type="button" disabled={!!busy} onClick={() => void act("decline")}>
              取消
            </button>
          </>
        ) : (
          <span className="cc-state">
            {state === "执行中" ? <span className="spin" aria-hidden /> : <Icon name={state === "已执行" ? "circlecheck" : "circlex"} size={14} />}
            {state}
          </span>
        )}
        {samples.map((c) => (
          <Link key={c!.id} className="btn s" to={`/p/${projectId}/annotate?layer=${c!.result_ref!.id}`}>
            <Icon name="highlighter" size={14} />
            开始编码
          </Link>
        ))}
      </div>
    </div>
  );
}

/**
 * 笔记 ▾ → 保存为新笔记 / 插入到已有笔记: the answer as Markdown (ui parts become tables or links). One button, so the
 * actions stay on one line in the 360 px drawer.
 */
function NoteActions({ m, noteTitle }: { m: ChainMessage; noteTitle: string }) {
  const { projectId } = useContext(ResultContext);
  const { message } = App.useApp();
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!projectId) return null;

  async function write(t: NoteTarget) {
    const { messageMarkdown } = await import("../knowledge/uiMarkdown");
    const note = await writeToNote(projectId, t, messageMarkdown(m.parts, projectId));
    message.success(
      <span>
        {"noteId" in t ? "已插入到笔记" : "已保存为笔记"}「{note.title}」，<Link to={knowledgeHref(projectId, { tab: "notes", doc: note.id })}>打开笔记</Link>
      </span>,
    );
  }

  async function saveNew() {
    setSaving(true);
    try {
      await write({ newTitle: noteTitle });
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DemoGuard action="knowledge">
        <Dropdown
          trigger={["click"]}
          disabled={saving}
          menu={{
            items: [
              { key: "new", icon: <Icon name="note" size={14} />, label: "保存为新笔记" },
              { key: "insert", icon: <Icon name="plus" size={14} />, label: "插入到已有笔记…" },
            ],
            onClick: ({ key }) => (key === "new" ? void saveNew() : setPicking(true)),
          }}
        >
          <button className="btn xs" type="button" disabled={saving}>
            {saving ? <span className="spin" style={{ width: 10, height: 10 }} /> : <Icon name="note" size={14} />}
            笔记
            <Icon name="down" size={12} />
          </button>
        </Dropdown>
      </DemoGuard>
      <NotePicker open={picking} projectId={projectId} title="插入到笔记" defaultTitle={noteTitle} onClose={() => setPicking(false)} onPick={write} />
    </>
  );
}

export function AiMessage({
  m,
  next,
  onRegenerate,
  onConfirm,
  noteTitle,
  range,
}: {
  m: ChainMessage;
  /** The range the reply is based on, above it. */
  range?: string;
  /** The reply after this one: the run that executes this message's confirm card. */
  next?: ChainMessage;
  onRegenerate?: () => void;
  onConfirm?: (ids: string[], action: "execute" | "decline") => Promise<void>;
  noteTitle?: string;
}) {
  const [copied, setCopied] = useState(false);
  const content = hasContent(m);
  const chainShown = m.tools.length > 0 || !!thinkingText(m) || m.status === "running";
  return (
    <div className="msg-ai" data-status={m.status}>
      {range && <span className="tag t-gray msg-range">{range}</span>}
      <ThinkingChain m={m} />
      <Answer m={m} />
      <ConfirmCard m={m} next={next} onConfirm={onConfirm} />
      {(m.status === "stopped" || m.status === "cancelled") && !chainShown && (
        <div className="ans-stopped">
          <Icon name="stop" size={14} />
          {m.status === "cancelled" ? "已取消" : "已停止"}
        </div>
      )}
      {m.status !== "running" && (content || onRegenerate) && (
        <div className="ans-actions">
          {content && (
            <button
              className="btn xs"
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(plainText(m)).then(() => setCopied(true));
              }}
            >
              <Icon name={copied ? "check" : "copy"} size={14} />
              {copied ? "已复制" : "复制"}
            </button>
          )}
          {onRegenerate && (
            <button className="btn xs" type="button" onClick={onRegenerate}>
              <Icon name="retry" size={14} />
              重新生成
            </button>
          )}
          {m.status === "done" && content && noteTitle != null && <NoteActions m={m} noteTitle={noteTitle} />}
        </div>
      )}
    </div>
  );
}
