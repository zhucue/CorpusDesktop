/**
 * One assistant run per message: Pi session file under DATA_DIR/sessions/<id>/,
 * projected into agent_messages and streamed as SSE events (contracts/p2.md §五).
 * One run per session at a time; runs do not survive a process restart.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  createAgentSession, createExtensionRuntime, SessionManager, SettingsManager,
  type AgentSession, type AgentSessionEvent, type ResourceLoader,
} from '@earendil-works/pi-coding-agent';
import { ApiClient } from './api.ts';
import { COMPONENT_NAMES } from './components.ts';
import type { Config } from './config.ts';
import { MODEL_ERROR_TEXT, trackModelRequests, type CallUsage, type ModelHandle } from './model.ts';
import { describeContext, describeScope, systemPrompt } from './prompt.ts';
import { INTERNAL_TEXT, type NewSession, type Store, type SessionRecord } from './store.ts';
import { researchSkills } from './skills.ts';
import { piName, piTools, runConfirmed, toolSpecs, type ToolOutput } from './tools.ts';
import type { Message, PageContext, Part, Scope, ToolCall } from './types.ts';
import { FenceSplitter } from './ui-stream.ts';

/** Returns the write promise when the transport has one; the final event is awaited before the stream closes. */
export type Emit = (event: string, data: unknown) => unknown;

interface ActiveRun {
  ownerId: string;
  cancelled: boolean;
  session?: AgentSession;
  /** Aborts confirmed tool calls the server runs itself. */
  abort: AbortController;
}

export interface RunOptions {
  scope?: Scope;
  /** The conversation is new (POST /agent/sessions with its first question): its row is written with the turn. */
  create?: boolean;
  /** Ask the last question again, with its page context, replacing it and everything after it (store rows and the
   * Pi branch). `replyId`: the reply the user asked to regenerate, which must still be the last message. */
  regenerate?: { replyId?: string };
  /** Proposals the user confirmed: run them first (no user message), then let the model report. */
  confirmed?: ToolCall[];
  /** Confirm runs: the message whose card was answered, stored with the turn's rows. */
  answered?: Message;
  /** The page the question was asked from: prepended for the model, stored on the user message, not displayed. */
  context?: PageContext;
}

/** A turn whose rows are stored; `run` streams it. */
export interface Turn {
  /** The session as committed with the turn's rows (running). */
  session: SessionRecord;
  /** The question (for regenerate: the stored one); empty for a confirm run. */
  content: string;
  /** The page context the question was asked from. */
  context?: PageContext;
  options: RunOptions;
  started: number;
  /** The empty reply the run fills. */
  assistant: Message & { scope: Scope };
  /** Regenerate: the question asked again; the Pi branch moves to just before it. */
  replaced: string | null;
  /** Proposals the user declined in the previous answer: told to the model once, with this question. */
  declined: string[];
}

/** The history no longer allows the turn: answered 409 with `code` (contracts/p2.md 第十二节). */
export class TurnRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function sessionDir(dataDir: string, sessionId: string) {
  return join(dataDir, 'sessions', sessionId);
}

function explicitResources(prompt: string): ResourceLoader {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    // Research workflows (contracts/p10.md §九): listed in the system prompt, loaded with the skills-only `read` tool.
    getSkills: () => researchSkills(),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => prompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

const CONTRACT_NAMES = new Map(
  toolSpecs({ api: null as unknown as ApiClient, projectId: '', scope: null, jobPollMs: 0, jobWaitMs: 0 })
    .map(tool => [piName(tool.name), tool.name]),
);

// Pi reports unknown function calls back to the model so it can finish the turn.
// A miscalled card is not a research step, even if the model quotes Pi's diagnostic.
const NOT_TOOLS: string[] = [...COMPONENT_NAMES, 'openui-lang'];
const CARD_NAME = `(?:${NOT_TOOLS.join('|')})`;
const CARD_TEXT = new RegExp(`Tool ${CARD_NAME} not found|\\b${CARD_NAME}\\b`, 'g');

/** Pi diagnostics also go to the model. Only the explanation belongs in the step. */
function explanation(message: string): string {
  if (message.startsWith('Validation failed for tool')) return '参数不符合要求，请检查后重试';
  const reason = message.replace(/^(?:Error: )?(?:[A-Z][A-Z0-9_]+:\s*)*/, '').replace(/（layer_id [^）]+）$/, '');
  return /[\u4e00-\u9fff]/.test(reason) ? reason.slice(0, 300) : '操作失败，请检查参数后重试';
}

function stepArgs(name: string, args: any): string {
  if (!args) return '';
  if (name === 'sample.create') return `抽样 ${args.n} 条`;
  const parts: string[] = [];
  const query = args.query ?? args.search?.definition?.query ?? args.definition?.query ?? args.q;
  if (typeof query === 'string') parts.push('查询式：' + query);
  if (name === 'stats.ngrams') parts.push(`${args.n ?? 2} 元组`);
  if (name === 'stats.collocations') parts.push(`左 ${args.window_left ?? 5} 词，右 ${args.window_right ?? 5} 词`);
  if (name === 'stats.compare' && Array.isArray(args.items)) parts.push(args.items.map((item: any) => item?.label).join('、'));
  if (name === 'search.semantic' && args.text) parts.push('例句：' + args.text);
  if (args.lemma) parts.push('词元：' + args.lemma);
  if (args.lemma_a && args.lemma_b) parts.push(args.lemma_a + ' 与 ' + args.lemma_b);
  if (args.pos) parts.push('词性：' + args.pos);
  if (args.min_freq) parts.push('最低频次：' + args.min_freq);
  if (args.min_range) parts.push('最少篇数：' + args.min_range);
  if (args.case_sensitive) parts.push('区分大小写');
  if (args.top) parts.push(`前 ${args.top} 项`);
  if (typeof args.format === 'string') parts.push('格式：' + (args.format === 'brat' ? 'Standoff' : args.format.toUpperCase()));
  const sentence = args.sentence_index ?? args.src_sentence_index;
  if (Number.isInteger(sentence)) parts.push(`第 ${sentence + 1} 句`);
  if (Number.isInteger(args.token_index)) parts.push(`第 ${args.token_index} 个词`);
  if (args.title) parts.push('标题：' + args.title);
  return parts.join(' · ').slice(0, 300);
}

function errorText(result: any): string {
  const text = result?.content?.find?.((item: any) => item.type === 'text')?.text;
  return String(text ?? 'tool failed').slice(0, 300);
}

export class Runner {
  private readonly active = new Map<string, ActiveRun>();
  private readonly config: Config;
  private readonly store: Store;
  private readonly model: ModelHandle | null;

  constructor(config: Config, store: Store, model: ModelHandle | null) {
    this.config = config;
    this.store = store;
    this.model = model;
  }

  isRunning(sessionId: string) {
    return this.active.has(sessionId);
  }

  /**
   * Reserve the session synchronously: 'busy' when it already runs (SESSION_BUSY), 'too_many' when the
   * owner already runs `maxRuns` sessions (TOO_MANY_RUNS). Without `maxRuns` only the session rule applies.
   */
  reserve(sessionId: string, ownerId: string, maxRuns?: number): 'ok' | 'busy' | 'too_many' {
    if (this.active.has(sessionId)) return 'busy';
    if (maxRuns !== undefined && [...this.active.values()].filter(run => run.ownerId === ownerId).length >= maxRuns) return 'too_many';
    this.active.set(sessionId, { ownerId, cancelled: false, abort: new AbortController() });
    return 'ok';
  }

  release(sessionId: string) {
    this.active.delete(sessionId);
  }

  async cancel(sessionId: string) {
    const run = this.active.get(sessionId);
    if (!run) return;
    run.cancelled = true;
    run.abort.abort();
    await run.session?.abort();
  }

  /**
   * Stores a reserved run's rows before its stream starts, in one transaction with the session's running state: the
   * question (none for a confirm run) and the empty reply; regenerate removes the old question and what follows; a
   * confirm run stores the answered card. When this fails nothing changed: the send fails as a whole and can be
   * retried. TurnRefused when the history no longer allows the turn.
   */
  async startTurn(session: NewSession, content: string, options: RunOptions = {}): Promise<Turn> {
    const started = Date.now();
    // Read once, with the session held: no other window adds or removes messages until this run ends, so this one
    // read decides what regenerate asks again, with which page context, where the Pi branch moves and what it replaces.
    const history = options.create ? [] : await this.store.listMessages(session.id);
    let context = options.context;
    let scope = options.answered ? options.answered.scope : options.scope;
    let replaced: string | null = null;
    const remove: string[] = [];
    if (options.regenerate) {
      const at = history.findLastIndex(message => message.role === 'user');
      if (at < 0) throw new TurnRefused('NOTHING_TO_REGENERATE', '没有可以重新生成的回答');
      const { replyId } = options.regenerate;
      if (replyId !== undefined && history.at(-1)?.id !== replyId) throw new TurnRefused('CONVERSATION_CHANGED', '对话已有新消息，未重新生成');
      content = replaced = history[at].content;
      context = history[at].context;
      scope = history[at].scope;
      remove.push(...history.splice(at).map(message => message.id));
    } else if (content === '继续' && history.length) {
      const previous = history.findLast(message => message.role === 'user');
      scope = previous?.scope;
      context = previous?.context;
    }
    if (scope === undefined) scope = session.scope;
    // A proposal the user declined is told to the model once, with the next message.
    const declined = history.findLast(message => message.role === 'assistant')?.tool_calls
      .filter(call => call.state === 'declined').map(call => call.confirm?.title ?? call.name) ?? [];
    const question: Message = {
      id: randomUUID(), role: 'user', scope, content, parts: [{ type: 'text', text: content }], tool_calls: [],
      created_at: new Date(started).toISOString(), ...(context ? { context } : {}),
    };
    const assistant: Turn['assistant'] = {
      id: randomUUID(), role: 'assistant', scope, content: '', parts: [], tool_calls: [],
      created_at: new Date(started + 1).toISOString(), duration_ms: null,
    };
    const stored = await this.store.beginTurn(session.id, {
      ...(options.create ? { create: session } : {}),
      remove, ...(options.answered ? { update: options.answered } : {}),
      insert: options.confirmed?.length ? [assistant] : [question, assistant],
      ...(session.title || !content ? {} : { title: content.replace(/\s+/g, ' ').trim().slice(0, 40) }),
    });
    return { session: stored, content, ...(context ? { context } : {}), options, started, assistant, replaced, declined };
  }

  /** Streams a started turn to completion; always releases the reservation. */
  async run(turn: Turn, token: string, emit: Emit): Promise<void> {
    const { session, content, context, options, started, assistant, replaced, declined } = turn;
    const run = this.active.get(session.id)!;
    const model = this.model!;
    const confirmed = options.confirmed ?? [];
    const parts = assistant.parts;
    const calls = assistant.tool_calls;
    let piSession: AgentSession | undefined;
    let final: [string, unknown] | null = null;
    let saving: Promise<void> = Promise.resolve();
    // llm_usage rows of this run; awaited before the final event so the next quota check sees them.
    const recording: Promise<void>[] = [];
    const recordUsage = (usage: CallUsage, modelId: string) => {
      if (!this.store.recordUsage) return;
      recording.push(this.store.recordUsage({
        user_id: session.owner_id, project_id: session.project_id, session_id: session.id,
        source: usage.estimated ? 'agent:estimated' : 'agent', model: modelId,
        prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
      }).catch(error => console.error('record usage', error)));
    };
    const save = () => {
      const snapshot = { scope: assistant.scope, content: textOf(parts), parts: structuredClone(parts), tool_calls: structuredClone(calls) };
      saving = saving.then(() => this.store.updateMessage(assistant.id, snapshot)).catch(error => console.error('save message', error));
    };

    try {
      emit('start', { message_id: assistant.id, scope: assistant.scope });

      // Part assembly: consecutive deltas of the same type extend the current part;
      // a new assistant turn or a new ```openui-lang fence starts a new part.
      let boundary = true;
      const append = (type: Part['type'], delta: string, newBlock = false) => {
        if (!delta) return;
        const last = parts.at(-1);
        if (last && !boundary && last.type === type && !(type === 'ui' && newBlock)) {
          if (last.type === 'ui') last.lang += delta; else last.text += delta;
        } else {
          parts.push(type === 'ui' ? { type, lang: delta } : { type, text: delta });
        }
        boundary = false;
        emit(type, { delta, part: parts.length - 1 });
      };
      const splitter = new FenceSplitter(chunk => append(chunk.kind, chunk.text, chunk.newBlock));

      // A component name or a quoted diagnostic can span several reasoning deltas.
      let pending = '';
      const thinking = (delta = '') => {
        const text = pending + delta;
        pending = delta ? /(?:Tool [A-Za-z ]*|[A-Za-z]+)$/.exec(text)?.[0] ?? '' : '';
        const ready = text.slice(0, text.length - pending.length);
        append('thinking', ready.replace(CARD_TEXT, match => match.startsWith('Tool ') ? '应直接展示结果卡' : '结果卡'));
      };

      const api = new ApiClient(this.config.apiBaseUrl, { bearer: token });
      const toolContext = {
        api, projectId: session.project_id, scope: assistant.scope,
        jobPollMs: this.config.jobPollMs, jobWaitMs: this.config.jobWaitMs,
      };
      const scopeName = await this.scopeName(api, assistant.scope).catch(() => null);
      const dir = sessionDir(this.config.dataDir, session.id);
      mkdirSync(dir, { recursive: true });

      const question = context ? `${describeContext(context)}\n\n${content}` : content;
      let prompt = question;
      if (confirmed.length) {
        const reports: string[] = [];
        for (const proposed of confirmed) {
          if (run.cancelled) break;
          const call: ToolCall = { id: randomUUID(), proposal_id: proposed.id, name: proposed.name, args: proposed.args, args_summary: stepArgs(proposed.name, proposed.args), state: 'running', result_summary: '', duration_ms: 0 };
          const callStarted = Date.now();
          calls.push(call);
          emit('tool_call', call);
          save();
          const title = proposed.confirm?.title ?? proposed.name;
          try {
            const output = await runConfirmed(toolContext, proposed.name, proposed.args, run.abort.signal);
            call.state = 'succeeded';
            call.result_summary = output.summary;
            if (output.ref) call.result_ref = output.ref;
            reports.push(`- ${title}（${piName(proposed.name)}）：已执行，结果 ${JSON.stringify(output.data)}`);
          } catch (error) {
            call.state = run.cancelled ? 'cancelled' : 'failed';
            call.result_summary = run.cancelled ? '已取消' : explanation(String((error as Error).message ?? error));
            if (!run.cancelled) call.error_message = call.result_summary;
            reports.push(`- ${title}（${piName(proposed.name)}）：执行失败，${call.result_summary}`);
          }
          call.duration_ms = Date.now() - callStarted;
          emit('tool_result', call);
          save();
        }
        prompt = [
          '[平台消息] 用户点了“执行”，以下是每项操作的实际结果：', ...reports,
          '请用中文简要告诉用户结果，需要时用组件呈现；不要再次调用这些工具。',
        ].join('\n');
      } else if (declined.length) {
        prompt = `[平台消息] 用户取消了你上次提出的操作：${declined.join('；')}。除非用户再次要求，不要再提出。\n\n${question}`;
      }

      const sessionManager = SessionManager.continueRecent(dir, dir);
      if (replaced !== null) branchBefore(sessionManager, replaced);
      const tools = piTools(toolContext);
      ({ session: piSession } = await createAgentSession({
        cwd: dir,
        agentDir: join(this.config.dataDir, 'pi-agent'),
        modelRuntime: model.runtime,
        model: model.model,
        thinkingLevel: model.config.reasoning ? 'medium' : 'off',
        resourceLoader: explicitResources(systemPrompt(describeScope(assistant.scope, scopeName))),
        settingsManager: SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: false } }),
        sessionManager,
        tools: tools.map(tool => tool.name),
        customTools: tools,
      }));
      run.session = piSession;
      const classify = trackModelRequests(piSession, model.config, recordUsage);
      const startedAt = new Map<string, number>();

      piSession.subscribe((event: AgentSessionEvent) => {
        if (event.type === 'message_start' && event.message.role === 'assistant') boundary = true;
        if (event.type === 'message_update') {
          const update = event.assistantMessageEvent;
          if (update.type === 'text_delta') splitter.push(update.delta);
          else if (update.type === 'text_end') splitter.end();
          else if (update.type === 'thinking_delta') thinking(update.delta);
          else if (update.type === 'thinking_end') thinking();
        }
        if (event.type === 'message_end' && event.message.role === 'assistant') {
          thinking();
          splitter.end();
        }
        if (event.type === 'tool_execution_start') {
          if (NOT_TOOLS.includes(event.toolName)) return;
          startedAt.set(event.toolCallId, Date.now());
          const call: ToolCall = {
            id: event.toolCallId, name: CONTRACT_NAMES.get(event.toolName) ?? event.toolName, args: event.args,
            state: 'running', result_summary: '', duration_ms: 0,
          };
          call.args_summary = stepArgs(call.name, call.args);
          calls.push(call);
          emit('tool_call', call);
          save();
        }
        if (event.type === 'tool_execution_end') {
          const call = calls.find(item => item.id === event.toolCallId);
          if (!call) return;
          const output = event.result?.details as ToolOutput | undefined;
          call.state = event.isError ? (run.cancelled ? 'cancelled' : 'failed') : output?.proposal ? 'needs_confirmation' : 'succeeded';
          call.result_summary = event.isError ? errorText(event.result) : output?.summary ?? '';
          if (call.state === 'failed') call.error_message = explanation(call.result_summary);
          if (!event.isError && output?.ref) call.result_ref = output.ref;
          if (!event.isError && output?.proposal) call.confirm = output.proposal;
          call.duration_ms = event.durationMs ?? Date.now() - (startedAt.get(event.toolCallId) ?? Date.now());
          emit('tool_result', call);
          save();
        }
      });

      if (!run.cancelled) await piSession.prompt(prompt);
      splitter.end();

      const last = [...piSession.messages].reverse().find(message => message.role === 'assistant') as
        { stopReason?: string; errorMessage?: string } | undefined;
      const cancelled = run.cancelled || last?.stopReason === 'aborted';
      const failed = !cancelled && last?.stopReason === 'error';
      for (const call of calls) if (call.state === 'running') call.state = cancelled ? 'cancelled' : 'failed';
      assistant.content = textOf(parts);
      assistant.duration_ms = Date.now() - started;
      if (cancelled) assistant.stopped = true;
      if (failed) {
        const code = classify(last?.errorMessage);
        console.error(`run ${session.id} failed: ${code} ${last?.errorMessage ?? ''}`);
        assistant.error = { code, message: MODEL_ERROR_TEXT[code] };
      }
      // A failed run keeps its reply, even an empty one: the stored error is what a reload shows.
      await saving;
      await this.store.updateMessage(assistant.id, assistant);
      final = assistant.error ? ['error', assistant.error] : ['done', { message: assistant }];
    } catch (error) {
      // The exception (paths, driver messages) stays in the log; the reader, demo visitors too, sees INTERNAL_TEXT.
      console.error(`run ${session.id} crashed`, error);
      for (const call of calls) if (call.state === 'running') call.state = 'failed';
      assistant.content = textOf(parts);
      assistant.duration_ms = Date.now() - started;
      assistant.error = { code: 'INTERNAL', message: INTERNAL_TEXT };
      await saving;
      await this.store.updateMessage(assistant.id, assistant).catch(() => {});
      final = ['error', assistant.error];
    } finally {
      piSession?.dispose();
      await Promise.all(recording);
      await this.store.updateSession(session.id, { state: 'idle' }).catch(error => console.error('session idle', error));
      this.release(session.id);
      // The final event goes out after the session is idle, so a client refreshing on `done` never sees it running.
      if (final) await emit(...final);
    }
  }

  private async scopeName(api: ApiClient, scope: Scope): Promise<string | null> {
    if (!scope) return null;
    const path = 'subcorpus_id' in scope ? `/subcorpora/${scope.subcorpus_id}` : `/corpora/${scope.corpus_id}`;
    return (await api.get<{ name: string }>(path)).name;
  }
}

/** Regenerate: move the Pi leaf to just before the latest user prompt that carried `content`, so the old turn leaves the context. */
function branchBefore(manager: SessionManager, content: string) {
  const entry = manager.getBranch().findLast(item => {
    if (item.type !== 'message' || (item as any).message?.role !== 'user') return false;
    const value = (item as any).message.content;
    const text = typeof value === 'string' ? value : Array.isArray(value) ? value.map((c: any) => c?.text ?? '').join('') : '';
    return text.includes(content);
  });
  if (!entry) return;
  if (entry.parentId) manager.branch(entry.parentId);
  else manager.resetLeaf();
}

function textOf(parts: Part[]): string {
  return parts.filter(part => part.type === 'text').map(part => (part as { text: string }).text).join('').trim();
}
