import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { Value } from 'typebox/value';
import { createParser } from '@openuidev/lang-core';
import { COMPONENTS, KwicTable, componentCatalog, library } from '../src/components.ts';
import type { Config } from '../src/config.ts';
import { createModel } from '../src/model.ts';
import { systemPrompt } from '../src/prompt.ts';
import { Runner } from '../src/runner.ts';
import { findSkill, readSkill, researchSkills } from '../src/skills.ts';
import { ApiClient } from '../src/api.ts';
import { CONFIRM_TOOLS, piName, runConfirmed, toolSpecs } from '../src/tools.ts';
import { createApp } from '../src/server.ts';
import {
  AGENT_TOKEN, AGREEMENT, SEMANTIC_HITS, VOCAB_LISTS, ALIGN_LAYER, APPENDIX, SAMPLE_LAYER, SAMPLE_SUMMARY, BUILTIN_CORPUS, CORPUS, COOKIE, DEP_LAYER, KB_SEARCH, SPAN_LAYER, LONG_CHUNK, MemoryStore, SKETCH_DIFF_STAT, ORIGIN, PROJECT, USER, fakeApi, fakeModel, parseSse, testConfig, type Reply,
} from './fixtures.ts';

const closers: (() => Promise<void>)[] = [];
after(async () => { for (const close of closers) await close(); });

async function setup(replies: Reply[], options: { api?: Parameters<typeof fakeApi>[0]; config?: Partial<Config>; modelApi?: 'openai-completions' | 'openai-responses'; noModel?: boolean; modelTimeoutMs?: number } = {}) {
  const api = await fakeApi(options.api);
  const model = await fakeModel(options.modelApi ?? 'openai-completions', replies);
  closers.push(api.close, model.close);
  const config = testConfig({ apiUrl: api.url, modelUrl: options.noModel ? undefined : model.url, modelApi: options.modelApi, ...options.config });
  closers.push(() => rm(config.dataDir, { recursive: true, force: true }));
  if (options.modelTimeoutMs && config.model) config.model.timeoutMs = options.modelTimeoutMs;
  const store = new MemoryStore();
  const runner = new Runner(config, store, config.model ? await createModel(config.model) : null);
  const app = createApp(config, store, runner);
  const call = (method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const createSession = async () => {
    const response = await call('POST', '/agent/sessions', { project_id: PROJECT, scope: { corpus_id: CORPUS } });
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; state: string };
  };
  return { api, model, store, app, call, createSession, config };
}

type Call = (method: string, path: string, body?: unknown) => Response | Promise<Response>;

/** Pending proposals of the latest assistant message. */
async function pending(call: Call, sessionId: string): Promise<any[]> {
  const detail = await (await call('GET', `/agent/sessions/${sessionId}`)).json() as any;
  return detail.messages.findLast((m: any) => m.role === 'assistant').tool_calls.filter((t: any) => t.state === 'needs_confirmation');
}

/** Presses 执行 on the latest confirm card; returns the SSE events of the confirm run. */
async function confirmAll(call: Call, sessionId: string) {
  const ids = (await pending(call, sessionId)).map(t => t.id);
  assert.ok(ids.length > 0, 'a proposal awaits confirmation');
  const response = await call('POST', `/agent/sessions/${sessionId}/confirm`, { tool_call_ids: ids, action: 'execute' });
  assert.equal(response.status, 200);
  return parseSse(await response.text());
}

/** Tool results the confirm run handed to the model in its [平台消息] prompt. */
function confirmedResults(model: { requests: any[] }, index: number): any[] {
  const user = model.requests[index].body.messages.findLast((m: any) => m.role === 'user');
  const text = typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text ?? '').join('');
  assert.match(text, /^\[平台消息\]/);
  return [...text.matchAll(/：已执行，结果 (.*)$/gm)].map(m => JSON.parse(m[1]));
}

const KWIC = [
  'root = KwicTable("search-1", "翻译", "UD 中文", counts, rows, 2)',
  'counts = {hits: 2, sentences: 2, documents: 2}',
  'rows = [{hit_id: "doc1:10-12", left: "他们决定", match: "翻译", right: "这本书。", source: "新闻 01"}, {hit_id: "doc2:4-6", left: "请", match: "翻译", right: "成英文。", source: "小说 07", aligned: "Please translate it."}]',
].join('\n');
const COLLOCATIONS = 'root = CollocationTable("stat-1", "翻译", 5, 5, "logdice", [{collocate: "w0", freq: 60, score: 10}, {collocate: "w1", freq: 59, score: 9.9}])';
const ANSWER = `“翻译”在 UD 中文中有 2 条命中（hit_id doc1:10-12、doc2:4-6）。\n\n\`\`\`openui-lang\n${KWIC}\n\`\`\`\n\n搭配结果见 stat-1：\n\`\`\`openui-lang\n${COLLOCATIONS}\n\`\`\`\n`;

test('full run: search and collocation tools, prose and OpenUI streamed, message persisted', async () => {
  const { api, model, store, call, createSession } = await setup([
    { tool: 'corpus_search', args: { query: '翻译/v' } },
    { tool: 'stats_collocations', args: { search: { definition: { query: '翻译/v' } }, effect: 'logdice' } },
    { text: ANSWER },
  ]);
  const session = await createSession();
  const response = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '找 翻译 作动词的搭配' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const events = parseSse(await response.text());
  const names = events.map(e => e.event);

  assert.equal(names[0], 'start');
  assert.equal(names.at(-1), 'done');
  assert.deepEqual(names.filter(n => n === 'tool_call' || n === 'tool_result'), ['tool_call', 'tool_result', 'tool_call', 'tool_result']);
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['corpus.search', 'succeeded'], ['stats.collocations', 'succeeded']]);
  assert.deepEqual(results[0].result_ref, { kind: 'search', id: 'search-1', order: { sort: 'right3', sort_mode: 'freq' } });
  assert.deepEqual(results[1].result_ref, { kind: 'stat', id: 'stat-1' });
  assert.equal(events.find(e => e.event === 'tool_call')!.data.state, 'running');

  // text deltas carry only prose; ui deltas carry only OpenUI Lang (no fences)
  const text = events.filter(e => e.event === 'text').map(e => e.data.delta).join('');
  const ui = events.filter(e => e.event === 'ui').map(e => e.data.delta).join('');
  assert.ok(!text.includes('```') && !text.includes('root ='));
  assert.ok(text.includes('hit_id doc1:10-12'));
  assert.ok(!ui.includes('```'));
  assert.ok(ui.startsWith('root = KwicTable('));

  const message = events.at(-1)!.data.message;
  assert.equal(message.id, events[0].data.message_id);
  assert.deepEqual(message.parts.map((p: any) => p.type), ['text', 'ui', 'text', 'ui']);
  assert.equal(message.parts[1].lang.trim(), KWIC);
  assert.equal(message.parts[3].lang.trim(), COLLOCATIONS);
  assert.equal(message.tool_calls.length, 2);
  assert.ok(message.duration_ms >= 0);
  // every ui part index in the stream points at the matching persisted part
  for (const e of events.filter(e => e.event === 'ui')) assert.equal(message.parts[e.data.part].type, 'ui');

  // the ui parts are valid OpenUI Lang for the registered library
  const parser = createParser(library.toJSONSchema());
  const kwic = parser.parse(message.parts[1].lang);
  assert.equal((kwic.root as any)?.typeName, 'KwicTable');
  assert.equal((kwic.root as any)?.props.rows.length, 2);
  assert.equal((parser.parse(message.parts[3].lang).root as any)?.typeName, 'CollocationTable');

  // tools used the agent token, with the session scope; browser cookie only for identity
  const search = api.requests.find(r => r.path === '/search')!;
  assert.equal(search.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.equal(search.headers.cookie, undefined);
  assert.deepEqual(search.body.scope, { corpus_id: CORPUS });
  const collocations = api.requests.find(r => r.path === '/stats/collocations')!;
  assert.deepEqual(collocations.body, { search: { definition: { scope: { corpus_id: CORPUS }, query: '翻译/v' } }, effect: 'logdice' });
  assert.deepEqual(search.body, { scope: { corpus_id: CORPUS }, query: '翻译/v', page_size: 20 });
  assert.ok(api.requests.some(r => r.path === '/stats/stat-1?page=1&page_size=50'));
  assert.ok(api.requests.filter(r => r.path.startsWith('/jobs/')).length >= 2);
  const tokenRequest = api.requests.find(r => r.path === '/auth/agent-token')!;
  assert.equal(tokenRequest.headers.cookie, COOKIE);
  assert.deepEqual(tokenRequest.body, { project_id: PROJECT });

  // compact tool results reach the model; system prompt carries the catalog and scope
  const toolResult = JSON.parse(model.requests[2].body.messages.filter((m: any) => m.role === 'tool').at(-1).content);
  assert.equal(toolResult.rows.length, 50);
  assert.equal(toolResult.row_count, 60);
  assert.equal(toolResult.params.sort, '按 LL 排序');
  assert.equal(toolResult.params.threshold, 'p < 0.05 + Bonferroni');
  assert.doesNotMatch(JSON.stringify(toolResult), /p05_bonf/);
  assert.equal(toolResult.rows[6].frequency_text, 'w6 共现 54 次');
  assert.equal(toolResult.rows[6].values.likelihood, 64);
  assert.deepEqual(toolResult.rows[0].search.scope, { corpus_id: CORPUS });
  assert.deepEqual(toolResult.rows[0].search.collocate, { word: 'w0', window_left: 5, window_right: 5 });
  assert.equal(toolResult.rows[0].search.query, '翻译/v');
  assert.equal(toolResult.rows[1].search, null);
  const system = model.requests[0].body.messages[0].content;
  assert.match(system, /KwicTable\(search_id: string/);
  assert.match(system, /UD 中文/);
  const toolNames = model.requests[0].body.tools.map((t: any) => t.function.name);
  assert.equal(toolNames.length, 56);
  for (const name of ['stats.list', 'stats.save', 'stoplists.list']) assert.ok(toolNames.includes(piName(name)), name);
  // 'read' is the skills-only reader (skills.read); Pi's own file tools stay off
  assert.ok(!toolNames.some((n: string) => ['bash', 'edit', 'write'].includes(n)));
  assert.equal(toolNames.filter((n: string) => n === 'read').length, 1);
  assert.ok(toolNames.includes('stats_collocations') && toolNames.includes('jobs_cancel') && toolNames.includes('kb_search') && toolNames.includes('align_suggest'));

  // persisted: user + assistant, session idle, title from first message, Pi session file present
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(detail.state, 'idle');
  assert.equal(detail.message_count, 2);
  assert.equal(detail.title, '找 翻译 作动词的搭配');
  assert.deepEqual(detail.messages.map((m: any) => m.role), ['user', 'assistant']);
  assert.deepEqual(detail.messages[1].parts, message.parts);
  const stored = [...store.sessions.values()][0];
  assert.ok(stored.pi_session_path.endsWith(session.id));
});

for (const modelApi of ['openai-completions', 'openai-responses'] as const) {
  test(`miscalled result cards stay out of live and saved steps and the answer continues (${modelApi})`, async () => {
    const { call, createSession, model } = await setup([
      { tool: 'corpus_search', args: { query: '翻译' } },
      { tool: 'KwicTable', args: { search_id: 'search-1', query: '翻译', total: 2 } },
      { tool: 'BreakdownTable', args: { stat_id: 'stat-1', query: '翻译', by: 'pos', rows: [] } },
      { tool: 'openui-lang', args: { code: KWIC } },
      { thinking: 'Tool KwicTable not found，接着整理 BreakdownTable。', text: '找到两条。\n```openui-lang\n' + KWIC + '\n```' },
    ], { modelApi });
    const session = await createSession();
    const response = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '查翻译的用法' });
    const events = parseSse(await response.text());
    assert.equal(model.requests.length, 5);
    const nextRequest = JSON.stringify(model.requests[4].body);
    assert.match(nextRequest, /Tool KwicTable not found/);
    assert.match(nextRequest, /Tool BreakdownTable not found/);
    assert.equal(events.at(-1)?.event, 'done');
    const steps = events.filter(e => ['tool_call', 'tool_result', 'thinking'].includes(e.event));
    assert.deepEqual(steps.filter(e => e.event !== 'thinking').map(e => e.data.name), ['corpus.search', 'corpus.search']);
    assert.doesNotMatch(JSON.stringify(steps), /KwicTable|BreakdownTable|openui-lang|not found/);
    const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
    const reply = detail.messages.at(-1);
    assert.deepEqual(reply.tool_calls.map((t: any) => t.name), ['corpus.search']);
    if (modelApi === 'openai-completions') assert.equal(reply.parts[0].text, '应直接展示结果卡，接着整理 结果卡。');
    assert.equal(reply.content, '找到两条。');
    assert.equal(reply.parts.at(-1).lang.trim(), KWIC);
  });
}

test('statistics cards take the full row_count after the displayed rows or top', () => {
  const parser = createParser(library.toJSONSchema());
  for (const card of [
    'FreqChart("id", "词频", "次", [{label: "policy", value: 4}], 1, 37)',
    'CollocationTable("id", "waste", 5, 5, "ll4", [{collocate: "solid", freq: 7, score: 11}], 37)',
    'KeywordTable("id", "A", "B", "ll4", [{word: "energy", target_freq: 3, reference_freq: 1, score: 5}], 37)',
  ]) {
    const { props } = parser.parse('root = ' + card).root as any;
    assert.equal(props.total, 37);
    assert.equal(props.rows.length, 1);
  }
});

test('second message in a session reuses the Pi session history', async () => {
  const { model, call, createSession } = await setup([{ text: '第一次回答。' }, { text: '第二次回答。' }]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '继续' })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const contents = model.requests[1].body.messages.map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  assert.ok(contents.some((c: string) => c.includes('第一次回答')));
});

test('reasoning deltas become thinking events and a thinking part', async () => {
  const { call, createSession } = await setup([{ thinking: '先确认范围。', text: '范围是 UD 中文。' }]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '范围？' })).text());
  const thinking = events.filter(e => e.event === 'thinking');
  assert.equal(thinking.map(e => e.data.delta).join(''), '先确认范围。');
  assert.ok(thinking.every(e => e.data.part === 0));
  const message = events.at(-1)!.data.message;
  assert.deepEqual(message.parts, [{ type: 'thinking', text: '先确认范围。' }, { type: 'text', text: '范围是 UD 中文。' }]);
  assert.equal(message.content, '范围是 UD 中文。');
});

test('openai-responses provider streams text', async () => {
  const { call, createSession } = await setup([{ text: '结果如下。\n```openui-lang\nroot = Callout("info", "范围内没有命中")\n```' }], { modelApi: 'openai-responses' });
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '查一下' })).text());
  const message = events.at(-1)!.data.message;
  assert.deepEqual(message.parts.map((p: any) => p.type), ['text', 'ui']);
  assert.equal(message.parts[1].lang.trim(), 'root = Callout("info", "范围内没有命中")');
});

test('SESSION_BUSY while running; cancel aborts the run and the waiting tool', async () => {
  const { api, call, createSession } = await setup(
    [{ tool: 'stats_frequency', args: {} }],
    { api: { statJobState: 'running' }, config: { jobWaitMs: 60000 } },
  );
  const session = await createSession();
  const first = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '统计词频' });
  const body = first.text();
  await api.firstJobPoll;

  const busy = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '再来' });
  assert.equal(busy.status, 409);
  assert.equal(((await busy.json()) as any).error.code, 'SESSION_BUSY');
  const running = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(running.state, 'running');
  assert.equal(running.messages[1].tool_calls[0].state, 'running');

  const cancel = await call('POST', `/agent/sessions/${session.id}/cancel`);
  assert.equal(cancel.status, 204);
  const events = parseSse(await body);
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.equal(result.name, 'stats.frequency');
  assert.equal(result.state, 'cancelled');
  assert.equal(events.at(-1)!.event, 'done');
  assert.equal(events.at(-1)!.data.message.tool_calls[0].state, 'cancelled');

  const idle = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(idle.state, 'idle');
});

test('stats tool returns job_id when the job outlives the wait', async () => {
  const { model, call, createSession } = await setup(
    [{ tool: 'stats_frequency', args: { unit: 'lemma' } }, { text: '任务仍在运行。' }],
    { api: { statJobState: 'running' }, config: { jobWaitMs: 50 } },
  );
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '统计' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.equal(result.state, 'succeeded');
  assert.deepEqual(result.result_ref, { kind: 'job', id: 'job-frequency' });
  const toolMessage = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.equal(toolMessage.job_id, 'job-frequency');
  assert.equal(toolMessage.state, 'running');
});

test('api errors become failed tool calls with the api code', async () => {
  const { call, createSession } = await setup([{ tool: 'corpora_get', args: { corpus_id: 'missing' } }, { text: '没有找到该语料库。' }]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '看看语料' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.equal(result.name, 'corpora.get');
  assert.equal(result.state, 'failed');
  assert.match(result.result_summary, /NOT_FOUND/);
  assert.equal(events.at(-1)!.event, 'done');
});

test('MODEL_NOT_CONFIGURED: health reports it and messages return 503', async () => {
  const { app, call, createSession } = await setup([], { noModel: true });
  assert.deepEqual(await (await app.request('/agent/health')).json(), { ok: false, reason: 'MODEL_NOT_CONFIGURED' });
  const session = await createSession();
  const response = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' });
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as any).error.code, 'MODEL_NOT_CONFIGURED');
});

/** DeepSeek's answer when its content review rejects a request. */
const CONTENT_RISK = '{"error":{"message":"Content Exists Risk","type":"invalid_request_error","param":null,"code":"invalid_request_error"}}';
const CONTENT_REJECTED_TEXT = '模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试';

test('provider errors map to MODEL_* codes', async () => {
  // 429 and 5xx are retried twice: three answers in a row fail the run
  const cases: [Reply[], string][] = [
    [[{ status: 401 }], 'MODEL_AUTH_FAILED'],
    [[{ status: 429 }, { status: 429 }, { status: 429 }], 'MODEL_RATE_LIMITED'],
    [[{ status: 500 }, { status: 500 }, { status: 500 }], 'MODEL_REQUEST_FAILED'],
    [[{ status: 400, body: CONTENT_RISK }], 'MODEL_CONTENT_REJECTED'],
  ];
  for (const [replies, code] of cases) {
    const { app, call, createSession } = await setup(replies);
    assert.equal(((await (await app.request('/agent/health')).json()) as any).ok, true);
    const session = await createSession();
    const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
    assert.deepEqual(events.map(e => e.event), ['start', 'error']);
    assert.equal(events[1].data.code, code);
    // a run that failed before any output keeps its reply, carrying the error
    const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
    assert.deepEqual(detail.messages.map((m: any) => m.role), ['user', 'assistant']);
    assert.deepEqual(detail.messages[1].error, events[1].data);
    assert.deepEqual(detail.messages[1].parts, []);
  }
});

test('a failed run keeps its partial answer and shows the error after a reload (B28)', async () => {
  const { api, call, createSession } = await setup([
    { lead: '我先检索命中。', tool: 'corpus_search', args: { query: '翻译/v' } },
    { status: 400, body: CONTENT_RISK },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '翻译作动词的用法' })).text());
  assert.deepEqual(events.at(-1), { event: 'error', data: { code: 'MODEL_CONTENT_REJECTED', message: CONTENT_REJECTED_TEXT } });

  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  const reply = detail.messages[1];
  assert.deepEqual(reply.error, { code: 'MODEL_CONTENT_REJECTED', message: CONTENT_REJECTED_TEXT });
  assert.equal(reply.content, '我先检索命中。');
  assert.deepEqual(reply.parts, [{ type: 'text', text: '我先检索命中。' }]);
  assert.deepEqual(reply.tool_calls.map((t: any) => [t.name, t.state]), [['corpus.search', 'succeeded']]);
  assert.equal(reply.stopped, undefined);
  assert.equal(detail.state, 'idle');

  // the demo snapshot shows the same failure
  Object.assign(api.demo, { open: true, project_id: PROJECT, conversations: [{ id: session.id, title: '演示' }] });
  const snapshot = await (await call('GET', `/agent/demo/sessions/${session.id}`)).json() as any;
  assert.deepEqual(snapshot.messages[1], reply);
});

test('a run that crashes keeps its reply with the fixed INTERNAL text; the exception only goes to the log', async t => {
  const { api, call, createSession, config } = await setup([{ text: '不会用到。' }]);
  const session = await createSession();
  // the session directory cannot be made (a file is in the way): the exception names the server path
  writeFileSync(join(config.dataDir, 'sessions'), '');
  const dir = basename(config.dataDir);
  const log = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  log.mock.restore();
  const internal = { code: 'INTERNAL', message: '服务内部错误' };
  assert.deepEqual(events.at(-1), { event: 'error', data: internal });
  assert.ok(log.mock.calls.some(c => c.arguments.some(a => a instanceof Error && a.message.includes(dir))), 'the log keeps the exception');
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.deepEqual(detail.messages[1].error, internal);
  assert.equal(detail.messages[1].content, '');

  // a demo visitor reading this conversation sees the same text and no server path
  Object.assign(api.demo, { open: true, project_id: PROJECT, conversations: [{ id: session.id, title: '演示' }] });
  const snapshot = await (await call('GET', `/agent/demo/sessions/${session.id}`)).text();
  assert.deepEqual(JSON.parse(snapshot).messages[1].error, internal);
  assert.ok(!snapshot.includes(dir) && !snapshot.includes('ENOTDIR'), snapshot);
});

test('a turn starts all or nothing: when the reply row fails, the send fails and the history is unchanged', async t => {
  const { model, store, call, createSession } = await setup([
    { tool: 'excerpts_add', args: { kind: 'text', ref: {}, text: '翻译是再创作。', source: '笔记' } },
    { text: '要把这句加入摘录吗？' },
    { text: '已处理。' },
    { text: '第二次回答。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '把这句放进摘录' })).text());
  const read = async () => (await (await call('GET', `/agent/sessions/${session.id}`)).json()) as any;
  const before = await read();
  assert.equal(before.messages.length, 2);
  const [proposal] = await pending(call, session.id);

  // a transient database error on the second row of the turn (the reply)
  const insertMessage = store.insertMessage.bind(store);
  store.insertMessage = async (sessionId, message) => {
    if (message.role === 'assistant') throw new Error('connection terminated unexpectedly');
    return insertMessage(sessionId, message);
  };
  const log = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const sends: [string, unknown][] = [
    ['messages', { content: '再问一次' }],
    ['messages', { regenerate: true }],
    ['confirm', { tool_call_ids: [proposal.id], action: 'execute' }],
  ];
  for (const [path, body] of sends) {
    const response = await call('POST', `/agent/sessions/${session.id}/${path}`, body);
    assert.equal(response.status, 500, path);
    assert.deepEqual(((await response.json()) as any).error, { code: 'INTERNAL', message: '服务内部错误' });
    // nothing of the turn is stored and the old turn is still there: the question, the answer and its open card
    const after = await read();
    assert.deepEqual(after.messages, before.messages, JSON.stringify(body));
    assert.equal(after.state, 'idle');
  }
  log.mock.restore();
  assert.equal(model.requests.length, 2, 'no run started');

  // once the database answers again, the same sends go through
  store.insertMessage = insertMessage;
  const executed = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'execute' });
  assert.equal(executed.status, 200);
  assert.equal(parseSse(await executed.text()).at(-1)!.event, 'done');
  const retried = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '再问一次' })).text());
  assert.equal(retried.at(-1)!.event, 'done');
  const final = await read();
  assert.deepEqual(final.messages.map((m: any) => [m.role, m.content]), [
    ['user', '把这句放进摘录'], ['assistant', '要把这句加入摘录吗？'], ['assistant', '已处理。'], ['user', '再问一次'], ['assistant', '第二次回答。'],
  ]);
  assert.equal(final.messages[1].tool_calls[0].state, 'confirmed');
});

test('confirm: when the session cannot be marked running, no tool runs and the card can be pressed again', async t => {
  const { api, store, call, createSession } = await setup([
    { tool: 'excerpts_add', args: { kind: 'text', ref: {}, text: '翻译是再创作。', source: '笔记' } },
    { text: '要把这句加入摘录吗？' },
    { text: '已处理。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '把这句放进摘录' })).text());
  const [proposal] = await pending(call, session.id);
  const excerptsPosts = () => api.requests.filter(r => r.method === 'POST' && r.path === `/projects/${PROJECT}/excerpts`).length;

  const updateSession = store.updateSession.bind(store);
  store.updateSession = async (id, fields) => {
    if (fields.state === 'running') throw new Error('connection terminated unexpectedly');
    return updateSession(id, fields);
  };
  const log = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const refused = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'execute' });
  log.mock.restore();
  assert.equal(refused.status, 500);
  assert.deepEqual(((await refused.json()) as any).error, { code: 'INTERNAL', message: '服务内部错误' });
  assert.equal(excerptsPosts(), 0);
  assert.deepEqual((await pending(call, session.id)).map(p => p.id), [proposal.id]);
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(detail.messages.length, 2);
  assert.equal(detail.state, 'idle');

  store.updateSession = updateSession;
  const executed = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'execute' });
  assert.equal(executed.status, 200);
  const events = parseSse(await executed.text());
  assert.deepEqual(events.filter(e => e.event === 'tool_result').map(e => e.data.name), ['excerpts.add']);
  assert.equal(events.at(-1)!.event, 'done');
  assert.equal(excerptsPosts(), 1);
  const after = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(after.messages[1].tool_calls[0].state, 'confirmed');
  assert.equal(after.messages.length, 3);
});

/**
 * Regenerate held up before the session is free (here: in its quota check) while another window asks B and gets
 * its answer; then the regenerate goes on. `body`: the regenerate request.
 */
async function regenerateAfterAnotherWindow(body: Record<string, unknown> | ((detail: any) => Record<string, unknown>)) {
  const { model, store, call, createSession } = await setup(
    [{ text: '回答 A。' }, { text: '回答 B。' }, { text: '回答 B，重答。' }],
    { config: { monthlyTokensPerUser: 1_000_000 } },
  );
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '问题 A' })).text());
  const seen = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;

  let reached!: () => void;
  let release!: () => void;
  const atQuota = new Promise<void>(resolve => { reached = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const monthlyTokens = store.monthlyTokens.bind(store);
  let first = true;
  store.monthlyTokens = async (userId, since) => {
    if (first) {
      first = false;
      reached();
      await held;
    }
    return monthlyTokens(userId, since);
  };
  const regenerating = call('POST', `/agent/sessions/${session.id}/messages`, typeof body === 'function' ? body(seen) : body);
  await atQuota;
  const other = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '问题 B' })).text());
  assert.equal(other.at(-1)!.event, 'done');
  release();
  const response = await regenerating;
  await response.clone().text(); // the turn ends with its stream
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  return { model, response, detail };
}

test('regenerate decides what it replaces once the session is held: another window’s new turn is never lost', async () => {
  const { model, response, detail } = await regenerateAfterAnotherWindow({ regenerate: true });
  assert.equal(parseSse(await response.text()).at(-1)!.event, 'done');
  // the last question by then (B) is asked again; A and its answer stay
  assert.deepEqual(detail.messages.map((m: any) => [m.role, m.content]), [
    ['user', '问题 A'], ['assistant', '回答 A。'], ['user', '问题 B'], ['assistant', '回答 B，重答。'],
  ]);
  const asked = model.requests[2].body.messages.filter((m: any) => m.role === 'user').map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  assert.ok(asked.at(-1).includes('问题 B'));
  assert.ok(!model.requests[2].body.messages.some((m: any) => JSON.stringify(m.content ?? '').includes('回答 B。')), 'the replaced answer left the context');
});

test('regenerate of a reply that is no longer the last message is refused with CONVERSATION_CHANGED; nothing changes', async () => {
  const { model, response, detail } = await regenerateAfterAnotherWindow(seen => ({ regenerate: true, message_id: seen.messages.at(-1).id }));
  assert.equal(response.status, 409);
  assert.deepEqual(((await response.json()) as any).error, { code: 'CONVERSATION_CHANGED', message: '对话已有新消息，未重新生成' });
  assert.deepEqual(detail.messages.map((m: any) => [m.role, m.content]), [
    ['user', '问题 A'], ['assistant', '回答 A。'], ['user', '问题 B'], ['assistant', '回答 B。'],
  ]);
  assert.equal(detail.state, 'idle');
  assert.equal(model.requests.length, 2);
});

test('regenerate with the id of the last reply goes ahead; without any question it is NOTHING_TO_REGENERATE', async () => {
  const { call, createSession } = await setup([{ text: '第一次回答。' }, { text: '第二次回答。' }]);
  const session = await createSession();
  const empty = await call('POST', `/agent/sessions/${session.id}/messages`, { regenerate: true });
  assert.equal(empty.status, 409);
  assert.equal(((await empty.json()) as any).error.code, 'NOTHING_TO_REGENERATE');
  // the refusal released the session: the next question runs
  const first = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '翻译腔是什么' })).text());
  assert.equal(first.at(-1)!.event, 'done');
  const seen = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { regenerate: true, message_id: seen.messages[1].id })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.deepEqual(detail.messages.map((m: any) => [m.role, m.content]), [['user', '翻译腔是什么'], ['assistant', '第二次回答。']]);
});

test('regenerate with a message_id that is not a string is INVALID_MESSAGE_ID: nothing is written, the model is not called', async () => {
  const { model, call, createSession } = await setup([{ text: '回答。' }]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '问题' })).text());
  const before = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  for (const message_id of [42, null, { id: before.messages[1].id }]) {
    const response = await call('POST', `/agent/sessions/${session.id}/messages`, { regenerate: true, message_id });
    assert.equal(response.status, 422);
    assert.deepEqual(((await response.json()) as any).error, { code: 'INVALID_MESSAGE_ID', message: 'message_id 应为字符串' });
  }
  const after = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.deepEqual(after.messages, before.messages);
  assert.equal(after.state, 'idle');
  assert.equal(model.requests.length, 1);
});

const FIRST ={ project_id: PROJECT, scope: { corpus_id: CORPUS } };
const listed = async (call: Awaited<ReturnType<typeof setup>>['call']) =>
  ((await (await call('GET', `/agent/sessions?project_id=${PROJECT}`)).json()) as any).items as any[];

test('a new conversation with its first question: one request creates it and streams the turn, opened by `session`', async () => {
  const { model, call } = await setup([{ text: '翻译腔指译文生硬。' }]);
  const context = { page: 'search', label: 'UD 中文', search: { definition: { query: '翻译/v', scope: { corpus_id: CORPUS } }, search_id: 's1', index_version: 'v1' }, scope: { corpus_id: CORPUS } };
  const response = await call('POST', '/agent/sessions', { ...FIRST, content: '  什么是\n翻译腔  ', context });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const events = parseSse(await response.text());
  assert.deepEqual(events.slice(0, 2).map(e => e.event), ['session', 'start']);
  const session = events[0].data;
  assert.deepEqual(
    [session.project_id, session.owner_id, session.scope, session.state, session.title, session.message_count],
    [PROJECT, USER.id, { corpus_id: CORPUS }, 'running', '什么是 翻译腔', 2],
  );
  assert.equal(events.at(-1)!.event, 'done');
  assert.equal(events.at(-1)!.data.message.id, events[1].data.message_id);

  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(detail.state, 'idle');
  assert.deepEqual(detail.messages.map((m: any) => [m.role, m.content]), [['user', '什么是\n翻译腔'], ['assistant', '翻译腔指译文生硬。']]);
  assert.deepEqual(detail.messages[0].context, context);
  const user = model.requests[0].body.messages.findLast((m: any) => m.role === 'user');
  assert.match(typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text ?? '').join(''), /^\[当前页面：检索与统计\][^\n]*\n\n什么是\n翻译腔$/);
  assert.deepEqual((await listed(call)).map(s => s.id), [session.id]);

  // without content the request only creates the conversation, as before
  const plain = await call('POST', '/agent/sessions', { ...FIRST, title: '空对话' });
  assert.equal(plain.status, 201);
  assert.deepEqual(((await plain.json()) as any).message_count, 0);
});

test('a first question refused before the stream creates no conversation', async t => {
  const noModel = await setup([], { noModel: true });
  const refused = await noModel.call('POST', '/agent/sessions', { ...FIRST, content: '你好' });
  assert.equal(refused.status, 503);
  assert.equal(((await refused.json()) as any).error.code, 'MODEL_NOT_CONFIGURED');
  assert.deepEqual(await listed(noModel.call), []);

  const { model, store, call } = await setup(
    [{ hang: true }, { hang: true }, { text: '终于开始了。', usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 } }],
    { config: { monthlyTokensPerUser: 1000 } },
  );
  const cases: [Record<string, unknown>, number, string][] = [
    [{ ...FIRST, content: '   ' }, 422, 'EMPTY_CONTENT'],
    [{ ...FIRST, content: 'x'.repeat(20001) }, 422, 'CONTENT_TOO_LONG'],
    [{ ...FIRST, content: '你好', context: { page: 'nowhere' } }, 422, 'INVALID_CONTEXT'],
    [{ project_id: PROJECT, scope: { corpus_id: 'x' }, content: '你好' }, 422, 'INVALID_SCOPE'],
  ];
  for (const [input, status, code] of cases) {
    const response = await call('POST', '/agent/sessions', input);
    assert.equal(response.status, status, code);
    assert.equal(((await response.json()) as any).error.code, code);
  }
  assert.deepEqual(await listed(call), []);

  // the owner's run limit: two conversations already run
  const running = [
    (await call('POST', '/agent/sessions', { ...FIRST, content: '一' })).body!.getReader(),
    (await call('POST', '/agent/sessions', { ...FIRST, content: '二' })).body!.getReader(),
  ];
  while (model.requests.length < 2) await new Promise(resolve => setTimeout(resolve, 10));
  const tooMany = await call('POST', '/agent/sessions', { ...FIRST, content: '三' });
  assert.equal(tooMany.status, 429);
  assert.equal(((await tooMany.json()) as any).error.code, 'TOO_MANY_RUNS');
  const two = await listed(call);
  assert.equal(two.length, 2);
  for (const s of two) assert.equal((await call('POST', `/agent/sessions/${s.id}/cancel`)).status, 204);
  for (const reader of running) while (!(await reader.read()).done) { /* drain to the end */ }

  // the turn's rows fail (the reply row here): no conversation, the same request goes through afterwards
  const insertMessage = store.insertMessage.bind(store);
  store.insertMessage = async (sessionId, message) => {
    if (message.role === 'assistant') throw new Error('connection terminated unexpectedly');
    return insertMessage(sessionId, message);
  };
  const log = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const failed = await call('POST', '/agent/sessions', { ...FIRST, content: '三' });
  log.mock.restore();
  assert.equal(failed.status, 500);
  assert.deepEqual(((await failed.json()) as any).error, { code: 'INTERNAL', message: '服务内部错误' });
  assert.deepEqual((await listed(call)).map(s => s.id).sort(), two.map(s => s.id).sort());
  store.insertMessage = insertMessage;
  const started = parseSse(await (await call('POST', '/agent/sessions', { ...FIRST, content: '三' })).text());
  assert.equal(started.at(-1)!.event, 'done');

  // the monthly quota (the answer above used it up)
  const quota = await call('POST', '/agent/sessions', { ...FIRST, content: '四' });
  assert.equal(quota.status, 429);
  assert.equal(((await quota.json()) as any).error.code, 'LLM_QUOTA_EXCEEDED');
  assert.equal((await listed(call)).length, 3);
});

test('a client that stops reading a new conversation’s stream leaves the turn running; opening it shows it running', async () => {
  const { store, call } = await setup([{ text: '答案在这里。' }]);
  // hold the run just before its answer is stored
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const updateMessage = store.updateMessage.bind(store);
  store.updateMessage = async (id, fields) => {
    await held;
    return updateMessage(id, fields);
  };
  const response = await call('POST', '/agent/sessions', { ...FIRST, content: '一个问题' });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  let text = '';
  while (!text.includes('event: start')) text += new TextDecoder().decode((await reader.read()).value);
  const id = parseSse(text)[0].data.id as string;
  await reader.cancel(); // the user left the page

  const open = await (await call('GET', `/agent/sessions/${id}`)).json() as any;
  assert.equal(open.state, 'running');
  assert.deepEqual(open.messages.map((m: any) => [m.role, m.content]), [['user', '一个问题'], ['assistant', '']]);
  assert.equal((await listed(call)).find(s => s.id === id)?.state, 'running');

  release();
  let detail: any;
  for (let i = 0; i < 200; i += 1) {
    detail = await (await call('GET', `/agent/sessions/${id}`)).json();
    if (detail.state === 'idle') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(detail.state, 'idle');
  assert.equal(detail.messages[1].content, '答案在这里。');
  assert.equal(detail.messages[1].error, undefined);
});

test('model timeout maps to MODEL_TIMEOUT', async () => {
  const { call, createSession } = await setup([{ hang: true }, { hang: true }, { hang: true }], { modelTimeoutMs: 300 });
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  assert.equal(events.at(-1)!.event, 'error');
  assert.equal(events.at(-1)!.data.code, 'MODEL_TIMEOUT');
});

test('a 429 followed by timeouts is MODEL_TIMEOUT: only the last attempt is classified', async () => {
  const { model, call, createSession } = await setup([{ status: 429 }, { hang: true }, { hang: true }], { modelTimeoutMs: 300 });
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  assert.equal(model.requests.length, 3);
  const timeout = { code: 'MODEL_TIMEOUT', message: '模型服务响应超时，请稍后重试' };
  assert.deepEqual(events.at(-1), { event: 'error', data: timeout });
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.deepEqual(detail.messages[1].error, timeout);
});

test('identity, ownership and origin checks', async () => {
  const { app, call, createSession } = await setup([]);
  const anonymous = await app.request('/agent/sessions?project_id=' + PROJECT);
  assert.equal(anonymous.status, 401);
  const foreign = await app.request('/agent/sessions', {
    method: 'POST', headers: { cookie: COOKIE, origin: 'http://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ project_id: PROJECT, scope: null }),
  });
  assert.equal(foreign.status, 403);
  const otherProject = await call('POST', '/agent/sessions', { project_id: '99999999-9999-4999-8999-999999999999', scope: null });
  assert.equal(otherProject.status, 404);
  const badScope = await call('POST', '/agent/sessions', { project_id: PROJECT, scope: { corpus_id: 'x' } });
  assert.equal(badScope.status, 422);

  const session = await createSession();
  const list = await (await call('GET', `/agent/sessions?project_id=${PROJECT}`)).json() as any;
  assert.equal(list.total, 1);
  const patched = await (await call('PATCH', `/agent/sessions/${session.id}`, { title: '搭配研究', scope: null })).json() as any;
  assert.equal(patched.title, '搭配研究');
  assert.equal(patched.scope, null);
  assert.equal((await call('DELETE', `/agent/sessions/${session.id}`)).status, 204);
  assert.equal((await call('GET', `/agent/sessions/${session.id}`)).status, 404);
});

// ---------------------------------------------------------------- P3 annotation

const TREE = [
  'root = DependencyTree("doc1", 3, tokens, arcs, [3])',
  'tokens = [{index: 1, form: "他们", pos: "r"}, {index: 2, form: "翻译", pos: "v"}, {index: 3, form: "这本书", pos: "n"}, {index: 4, form: "。", pos: "x"}]',
  'arcs = [{head: 2, dep: 1, label: "nsubj"}, {head: 0, dep: 2, label: "root"}, {head: 2, dep: 3, label: "obj"}, {head: 2, dep: 4, label: "punct"}]',
].join('\n');

test('annot.sentence then a DependencyTree block', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_sentence', args: { layer_id: DEP_LAYER, document_id: 'doc1', sentence_index: 3 } },
    { text: `doc1 第 4 句的依存结构：\n\`\`\`openui-lang\n${TREE}\n\`\`\`\n` },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '看第 4 句的依存树' })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['annot.sentence', 'succeeded']);
  assert.deepEqual(result.result_ref, { kind: 'layer', id: DEP_LAYER });
  const sentence = api.requests.find(r => r.path === `/layers/${DEP_LAYER}/sentences/doc1/3`)!;
  assert.equal(sentence.headers.authorization, `Bearer ${AGENT_TOKEN}`);

  // compact tool result: system values, the layer's annotation, and effective values (modified wins, suggested does not)
  const toolResult = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.equal(toolResult.layer_kind, 'dep');
  assert.deepEqual(toolResult.tokens[2], {
    index: 3, form: '这本书', system: { pos: 'n', head: 2, deprel: 'nmod' },
    annotation: { label: 'obj', head: 2, model_label: 'nmod', model_head: 2, status: 'modified', source: `human:${USER.id}` },
    effective: { pos: 'n', head: 2, deprel: 'obj' },
  });
  assert.equal(toolResult.tokens[0].annotation, null);
  assert.equal(toolResult.tokens[3].effective.deprel, 'punct');

  const message = events.at(-1)!.data.message;
  assert.deepEqual(message.parts.map((p: any) => p.type), ['text', 'ui']);
  const tree = createParser(library.toJSONSchema()).parse(message.parts[1].lang).root as any;
  assert.equal(tree?.typeName, 'DependencyTree');
  assert.equal(tree.props.document_id, 'doc1');
  assert.equal(tree.props.sentence_index, 3);
  assert.deepEqual(tree.props.arcs, [
    { head: 2, dep: 1, label: 'nsubj' }, { head: 0, dep: 2, label: 'root' }, { head: 2, dep: 3, label: 'obj' }, { head: 2, dep: 4, label: 'punct' },
  ]);
  assert.deepEqual(tree.props.tokens.map((t: any) => t.form), ['他们', '翻译', '这本书', '。']);
  assert.deepEqual(tree.props.highlight, [3]);
});

test('corpus.sentence reads system dependencies of a built-in corpus without a layer, then a DependencyTree block', async () => {
  const tree = [
    'root = DependencyTree("gsd-train", 0, tokens, arcs)',
    'tokens = [{index: 1, form: "他們", pos: "PRON"}, {index: 2, form: "翻譯", pos: "VERB"}, {index: 3, form: "這本書", pos: "NOUN"}, {index: 4, form: "。", pos: "PUNCT"}]',
    'arcs = [{head: 2, dep: 1, label: "nsubj"}, {head: 0, dep: 2, label: "root"}, {head: 2, dep: 3, label: "obj"}, {head: 2, dep: 4, label: "punct"}]',
  ].join('\n');
  const { api, model, call, createSession } = await setup([
    { tool: 'corpus_sentence', args: { corpus_id: BUILTIN_CORPUS, sentence_index: 0 } },
    { text: `zh_gsd-ud-train 第 1 句：\n\`\`\`openui-lang\n${tree}\n\`\`\`\n` },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '用依存树展示 UD 中文 GSD 的第 1 句' })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['corpus.sentence', 'succeeded']);
  // read-only: no confirm card, no layer created
  assert.ok(!events.some(e => e.event === 'tool_result' && e.data.state === 'needs_confirmation'));
  assert.ok(!api.requests.some(r => r.method === 'POST' && r.path.startsWith('/layers')));
  const read = api.requests.find(r => r.path === `/corpora/${BUILTIN_CORPUS}/documents/gsd-train/sentences/0`)!;
  assert.equal(read.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  const toolResult = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.equal(toolResult.document_title, 'zh_gsd-ud-train');
  assert.deepEqual(toolResult.tokens[0], { index: 1, form: '他們', pos: 'PRON', lemma: null, head: 2, deprel: 'nsubj' });
  const message = events.at(-1)!.data.message;
  const parsed = createParser(library.toJSONSchema()).parse(message.parts[1].lang).root as any;
  assert.equal(parsed?.typeName, 'DependencyTree');
  assert.equal(parsed.props.arcs.length, 4);
  assert.match(model.requests[0].body.messages[0].content, /corpus_sentence/);
});

test('annot.suggest forwards the body with the agent token', async () => {
  const args = { layer_id: DEP_LAYER, document_id: 'doc1', sentence_index: 3, token_index: 3, label: 'obj', head: 2, note: '宾语' };
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_suggest', args }, { text: '将提出建议，请确认。' }, { text: '已提出建议，待你确认。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '建议把这本书改成 obj' })).text());
  const proposed = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([proposed.name, proposed.state], ['annot.suggest', 'needs_confirmation']);
  assert.deepEqual(proposed.confirm, { title: '提出标注建议（待人工确认）', lines: ['标注层：依存', '第 4 句第 3 个词 → obj，head 2', '理由：宾语'] });
  assert.ok(!api.requests.some(r => r.path === `/layers/${DEP_LAYER}/suggest`), 'nothing is written before 执行');

  const confirmed = await confirmAll(call, session.id);
  const result = confirmed.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['annot.suggest', 'succeeded']);
  assert.equal(confirmed.at(-1)!.event, 'done');
  const request = api.requests.find(r => r.path === `/layers/${DEP_LAYER}/suggest`)!;
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.deepEqual(request.body, { document_id: 'doc1', sentence_index: 3, token_index: 3, label: 'obj', head: 2, note: '宾语' });
  const [toolResult] = confirmedResults(model, 2);
  assert.equal(toolResult.status, 'suggested');
  assert.equal(toolResult.annotation_id, 'annot-1');
  // no confirm path exists for the agent
  assert.ok(!api.requests.some(r => r.path.endsWith('/confirm') || r.path.endsWith('/annotations')));
});

test('annot.create_layer resolves the built-in label set and waits for preannotation', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_create_layer', args: { corpus_id: CORPUS, kind: 'pos', name: '词性' } },
    { text: '将新建词性层，请确认。' },
    { text: '标注层已就绪。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '建一个词性层' })).text());
  const proposed = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([proposed.name, proposed.state], ['annot.create_layer', 'needs_confirmation']);
  assert.equal(proposed.confirm.title, '新建词性标注层「词性」并预标');
  assert.deepEqual(proposed.confirm.lines, ['语料库：UD 中文', '文档：全部', '标签集：jieba']);
  assert.ok(!api.requests.some(r => r.path === `/projects/${PROJECT}/layers` && r.method === 'POST'), 'no layer before 执行');
  // the model is told the call is only proposed
  const proposal = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.equal(proposal.status, 'NEEDS_CONFIRMATION');

  const confirmed = await confirmAll(call, session.id);
  const result = confirmed.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['annot.create_layer', 'succeeded']);
  assert.deepEqual(result.result_ref, { kind: 'layer', id: 'layer-new' });
  const create = api.requests.find(r => r.path === `/projects/${PROJECT}/layers` && r.method === 'POST')!;
  assert.deepEqual(create.body, { corpus_id: CORPUS, kind: 'pos', name: '词性', label_set_id: 'ls-jieba' });
  assert.ok(api.requests.filter(r => r.path === '/jobs/job-preannotate').length >= 2);
  const [toolResult] = confirmedResults(model, 2);
  assert.equal(toolResult.status, 'ready');
  assert.equal(toolResult.layer_id, 'layer-new');
});

test('annot.layers lists documents; annot.sentence resolves document_ordinal', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_layers', args: {} },
    { tool: 'annot_sentence', args: { layer_id: DEP_LAYER, document_ordinal: 2, sentence_index: 3 } },
    { text: '用的是第 2 个文档“新闻 01”。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '看第 2 个文档第 4 句' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['annot.layers', 'succeeded'], ['annot.sentence', 'succeeded']]);
  const tools = model.requests[2].body.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content));
  assert.deepEqual(tools[0].items[0].documents, [{ document_id: 'doc0', title: '前言' }, { document_id: 'doc1', title: '新闻 01' }]);
  assert.deepEqual(tools[0].items[0].document_progress, { total: 1, done: 1 });
  assert.equal(tools[1].document_id, 'doc1');
  assert.equal(tools[1].document_title, '新闻 01');
  assert.ok(api.requests.some(r => r.path === `/layers/${DEP_LAYER}/sentences/doc1/3`));
  // the document list is fetched once per run
  assert.equal(api.requests.filter(r => r.path === `/layers/${DEP_LAYER}/documents`).length, 1);
});

// ---------------------------------------------------------------- P4 knowledge base

const CITATION = [
  'root = KbCitation(items)',
  'items = [{chunk_id: "chunk-1", document_id: "kb-doc-1", title: "翻译腔研究", locator: "第 3 页", text: "翻译腔指译文中受源语结构影响的表达。"}]',
].join('\n');

test('kb.search returns compact chunks and the answer cites them with KbCitation', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'kb_search', args: { q: '翻译腔 定义', top_k: 8 } },
    { text: `翻译腔指受源语结构影响的表达（kb-doc-1 / chunk-1）。\n\`\`\`openui-lang\n${CITATION}\n\`\`\`\n` },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '文献里怎么定义翻译腔' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['kb.search', 'succeeded']);
  const request = api.requests.find(r => r.path === `/projects/${PROJECT}/kb/search`)!;
  assert.equal(request.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.deepEqual(request.body, { q: '翻译腔 定义', top_k: 8, mode: 'hybrid' });

  const toolResult = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.deepEqual(toolResult.items[0], {
    chunk_id: 'chunk-1', document_id: 'kb-doc-1', title: '翻译腔研究', kind: 'literature', locator: '第 3 页',
    text: KB_SEARCH.items[0].chunk.text, score: 0.91,
  });
  assert.equal(toolResult.items[1].locator, '标注规范 › 词性');
  assert.equal(toolResult.items[1].text, LONG_CHUNK.slice(0, 600) + '…');
  assert.deepEqual(toolResult.terms.map((t: any) => [t.term_id, t.status]), [['term-1', 'confirmed']]);

  const message = events.at(-1)!.data.message;
  assert.deepEqual(message.parts.map((p: any) => p.type), ['text', 'ui']);
  const citation = createParser(library.toJSONSchema()).parse(message.parts[1].lang).root as any;
  assert.equal(citation?.typeName, 'KbCitation');
  assert.deepEqual(citation.props.items, [{
    chunk_id: 'chunk-1', document_id: 'kb-doc-1', title: '翻译腔研究', locator: '第 3 页', text: '翻译腔指译文中受源语结构影响的表达。',
  }]);
  const system = model.requests[0].body.messages[0].content;
  assert.match(system, /kb_search/);
  assert.match(system, /KbCitation\(items: /);
});

test('kb.save creates a note, adds refs and returns a note ref', async () => {
  const refs = [
    { kind: 'chunk', ref: { chunk_id: 'chunk-1' } },
    { kind: 'excerpt', ref: { excerpt_id: 'ev-cited' } },
  ];
  const { api, model, call, createSession } = await setup([
    { tool: 'kb_save', args: { body: '# 翻译腔\n\n定义见 chunk-1。', refs } },
    { text: '将新建笔记，请确认。' },
    { text: '已保存为笔记。' },
  ]);
  const session = await createSession();
  const first = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '保存为笔记' })).text());
  assert.equal(first.find(e => e.event === 'tool_result')!.data.confirm.title, '新建笔记「翻译腔」');
  const events = await confirmAll(call, session.id);
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['kb.save', 'succeeded']);
  assert.deepEqual(result.result_ref, { kind: 'note', id: 'note-1' });
  const create = api.requests.find(r => r.path === `/projects/${PROJECT}/kb/documents` && r.method === 'POST')!;
  assert.deepEqual(create.body, { kind: 'note', title: '翻译腔', body: '# 翻译腔\n\n定义见 chunk-1。' });
  const ref = api.requests.find(r => r.path === '/kb/documents/note-1/refs')!;
  // the quote is already in body, so the ref is recorded without appending it again
  assert.deepEqual(ref.body, { ...refs[0], append: false });
  // refs_added counts the refs the API stored, not the refs passed (the note already cited ev-cited)
  assert.equal(api.requests.filter(r => r.path === '/kb/documents/note-1/refs').length, 2);
  assert.equal(confirmedResults(model, 2)[0].refs_added, 1);
});

test('kb.extract_terms polls the job and returns the newest 20 drafts', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'kb_extract_terms', args: { source: 'corpus' } },
    { text: '将抽取术语，请确认。' },
    { text: '新增 25 条待确认术语。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '从语料抽取术语' })).text());
  const events = await confirmAll(call, session.id);
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['kb.extract_terms', 'succeeded']);
  assert.deepEqual(result.result_ref, { kind: 'job', id: 'job-kbextract' });
  const extract = api.requests.find(r => r.path === `/projects/${PROJECT}/kb/terms/extract`)!;
  assert.deepEqual(extract.body, { source: 'corpus', scope: { corpus_id: CORPUS }, method: 'pos_pattern', top: 100 });
  assert.ok(api.requests.filter(r => r.path === '/jobs/job-kbextract').length >= 2);
  assert.ok(api.requests.some(r => r.path === `/projects/${PROJECT}/kb/terms?status=draft`));
  const [toolResult] = confirmedResults(model, 2);
  assert.equal(toolResult.created, 25);
  assert.equal(toolResult.terms.length, 20);
  assert.equal(toolResult.terms[0].term_id, 'draft-24');
  assert.ok(toolResult.terms.every((t: any) => t.status === 'draft'));
});

test('TermCard block parses with the contract props', () => {
  const lang = [
    'root = TermCard("term-1", "翻译腔", translations, "译文受源语影响而显得不自然的语言特征。", "翻译学", examples, "confirmed")',
    'translations = [{language: "en", text: "translationese"}]',
    'examples = [{text: "这种翻译腔在早期译本中很常见。", source: "文献：翻译腔研究 p.3"}]',
  ].join('\n');
  const card = createParser(library.toJSONSchema()).parse(lang).root as any;
  assert.equal(card?.typeName, 'TermCard');
  assert.equal(card.props.term_id, 'term-1');
  assert.deepEqual(card.props.translations, [{ language: 'en', text: 'translationese' }]);
  assert.equal(card.props.domain, '翻译学');
  assert.equal(card.props.examples[0].source, '文献：翻译腔研究 p.3');
  assert.equal(card.props.status, 'confirmed');
});

test('catalog lists the 19 components with the P3, P4, P5, P8 and P10 signatures', () => {
  assert.equal(COMPONENTS.length, 19);
  const catalog = componentCatalog();
  for (const component of COMPONENTS) assert.ok(catalog.includes(component.name), component.name);
  assert.match(catalog, /DependencyTree\(document_id: string, sentence_index: number, tokens: .*arcs: .*highlight\?/);
  assert.match(catalog, /AnnotationDiff\(layer_id: string, document_id: string, sentence_index: number, tokens: /);
  assert.match(catalog, /TermCard\(term_id: string, term: string, translations: .*definition: string, domain: string, examples: .*status: /);
  assert.match(catalog, /KbCitation\(items: /);
  assert.match(catalog, /SpanView\(document_id: string, sentence_index: number, text: string, spans: .*relations: /);
  assert.match(catalog, /AlignmentGraph\(src_tokens: string\[\], tgt_tokens: string\[\], links: .*layer_id\?: string, src_document_id\?: string, src_sentence_index\?: number\)/);
});

test('system prompt states 1-based sentence numbering', () => {
  const prompt = systemPrompt('UD 中文');
  assert.ok(prompt.includes('用户说的“第 N 句”对应 sentence_index = N−1'));
  assert.ok(prompt.includes('组件中的 sentence_index 保持工具返回的原值'));
  assert.match(prompt, /annot_suggest_spans/);
  assert.match(prompt, /AlignmentGraph/);
});

// ---------------------------------------------------------------- P5 spans, alignment, agreement

const toolResults = (model: { requests: any[] }, index: number) =>
  model.requests[index].body.messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content));

test('kb.search sets a kb_document ref when all chunks come from one document', async () => {
  const { call, createSession } = await setup([
    { tool: 'kb_search', args: { q: '翻译腔', document_ids: ['kb-doc-1'] } },
    { tool: 'kb_search', args: { q: '翻译腔' } },
    { text: '见 chunk-1。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '翻译腔' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results[0].result_ref, { kind: 'kb_document', id: 'kb-doc-1' });
  assert.equal(results[1].result_ref, undefined); // two documents → no single ref
});

test('annot.spans then a SpanView block; annot.suggest_spans posts the suggestion with the agent token', async () => {
  const spanView = [
    'root = SpanView("doc1", 3, "他们翻译这本书。", spans, relations)',
    'spans = [{start: 2, end: 4, label: "直译"}, {start: 4, end: 7, label: "增译"}, {start: 0, end: 2, label: "增译"}]',
    'relations = [{from: 1, to: 0, label: "cause"}]',
  ].join('\n');
  const suggest = {
    layer_id: SPAN_LAYER, document_id: 'doc1', sentence_index: 3,
    spans: [{ start_cp: 100, end_cp: 102, label: '增译', attrs: { note: '主语补出' } }], relations: [{ from: 0, to: 'span-1', label: 'cause' }],
  };
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_spans', args: { layer_id: SPAN_LAYER, document_ordinal: 2, sentence_index: 3 } },
    { tool: 'annot_suggest_spans', args: suggest },
    { text: `doc1 第 4 句的翻译策略（待确认）：\n\`\`\`openui-lang\n${spanView}\n\`\`\`\n` },
    { text: '已提出片段建议。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '标出第 4 句里的翻译策略' })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['annot.spans', 'succeeded'], ['annot.suggest_spans', 'needs_confirmation']]);
  assert.deepEqual(results[0].result_ref, { kind: 'layer', id: SPAN_LAYER });
  assert.deepEqual(results[1].confirm.lines, ['标注层：片段', '第 4 句：他们（增译）', '关系：1 条']);
  assert.ok(!api.requests.some(r => r.path === `/layers/${SPAN_LAYER}/spans/suggest`));
  const executed = (await confirmAll(call, session.id)).find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([executed.name, executed.state, executed.result_ref], ['annot.suggest_spans', 'succeeded', { kind: 'layer', id: SPAN_LAYER }]);

  const read = api.requests.find(r => r.path.startsWith(`/layers/${SPAN_LAYER}/spans?`))!;
  assert.equal(read.path, `/layers/${SPAN_LAYER}/spans?document_id=doc1&cursor=doc1%3A2&page_size=1`);
  assert.equal(read.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  const [spans] = toolResults(model, 2);
  const [suggested] = confirmedResults(model, 3);
  assert.equal(spans.document_title, '新闻 01');
  assert.equal(spans.start_cp, 100);
  assert.deepEqual(spans.spans.map((s: any) => s.note), ['核对语境', null]);
  assert.deepEqual(spans.spans.map((s: any) => [s.span_id, s.start, s.end, s.label, s.status]),
    [['span-1', 2, 4, '直译', 'confirmed'], ['span-2', 4, 7, '增译', 'suggested']]);
  assert.deepEqual(spans.relations, [{
    relation_id: 'rel-1', from: 1, to: 0, from_span_id: 'span-2', to_span_id: 'span-1', label: 'cause', status: 'confirmed', source: `human:${USER.id}`,
  }]);

  const post = api.requests.find(r => r.path === `/layers/${SPAN_LAYER}/spans/suggest`)!;
  assert.equal(post.method, 'POST');
  assert.equal(post.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.deepEqual(post.body, { document_id: 'doc1', sentence_index: 3, spans: suggest.spans, relations: suggest.relations });
  assert.deepEqual(suggested.spans, [{
    span_id: 'new-span-0', start: 0, end: 2, start_cp: 100, end_cp: 102, text: '他们', label: '增译', status: 'suggested', source: 'model:agent',
  }]);
  assert.deepEqual(suggested.relations, [{ relation_id: 'new-rel-0', from_span_id: 'new-span-0', to_span_id: 'span-1', label: 'cause', status: 'suggested' }]);
  // the agent never confirms
  assert.ok(!api.requests.some(r => r.method === 'PATCH' || r.path === `/layers/${SPAN_LAYER}/spans`));

  const message = events.at(-1)!.data.message;
  const view = createParser(library.toJSONSchema()).parse(message.parts[1].lang).root as any;
  assert.equal(view?.typeName, 'SpanView');
  assert.equal(view.props.document_id, 'doc1');
  assert.equal(view.props.sentence_index, 3);
  assert.equal(view.props.text, '他们翻译这本书。');
  assert.deepEqual(view.props.spans[1], { start: 4, end: 7, label: '增译' });
  assert.deepEqual(view.props.relations, [{ from: 1, to: 0, label: 'cause' }]);
});

test('annot.suggest_spans rejects spans outside the sentence before posting', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'annot_suggest_spans', args: { layer_id: SPAN_LAYER, document_id: 'doc1', sentence_index: 3, spans: [{ start_cp: 2, end_cp: 4, label: '直译' }] } },
    { text: '偏移有误。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '标出' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.equal(result.state, 'failed');
  assert.match(JSON.stringify(result), /SPAN_OUT_OF_SENTENCE/);
  assert.ok(!api.requests.some(r => r.path.endsWith('/spans/suggest')));
});

test('align.pairs then an AlignmentGraph block; align.suggest posts links with the agent token', async () => {
  const graph = [
    `root = AlignmentGraph(["He", "translated", "the", "book", "."], ["他", "翻译", "了", "这本书", "。"], links, "${ALIGN_LAYER}", "src-doc", 0)`,
    'links = [{src: [1], tgt: [1], status: "confirmed"}, {src: [3, 4], tgt: [4], status: "suggested"}, {src: [2], tgt: [2, 3], status: "suggested"}]',
  ].join('\n');
  const suggest = {
    layer_id: ALIGN_LAYER, src_document_id: 'src-doc', src_sentence_index: 0, tgt_document_id: 'tgt-doc', tgt_sentence_index: 0,
    links: [{ src: [2], tgt: [2, 3] }],
  };
  const { api, model, call, createSession } = await setup([
    { tool: 'align_pairs', args: { layer_id: ALIGN_LAYER, src_document_id: 'src-doc', src_sentence_index: 0 } },
    { tool: 'align_suggest', args: suggest },
    { text: `src-doc 第 1 句的对齐：\n\`\`\`openui-lang\n${graph}\n\`\`\`\n` },
    { text: '已提出对齐建议。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '看这对句子的对齐' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['align.pairs', 'succeeded'], ['align.suggest', 'needs_confirmation']]);
  assert.deepEqual(results[1].confirm, { title: '提出词级对齐建议（待人工确认）', lines: ['对齐层：对齐', '源文第 1 句：1 条连线'] });
  const executed = (await confirmAll(call, session.id)).find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([executed.name, executed.state, executed.result_ref], ['align.suggest', 'succeeded', { kind: 'layer', id: ALIGN_LAYER }]);

  const read = api.requests.find(r => r.path.startsWith(`/layers/${ALIGN_LAYER}/alignments?`))!;
  assert.equal(read.path, `/layers/${ALIGN_LAYER}/alignments?src_document_id=src-doc&page_size=10`);
  const [pairs] = toolResults(model, 2);
  const [suggested] = confirmedResults(model, 3);
  assert.deepEqual(pairs.pairs[0].src.tokens, ['He', 'translated', 'the', 'book', '.']);
  // the AlignmentGraph locator fields travel with each pair
  assert.equal(pairs.pairs[0].layer_id, ALIGN_LAYER);
  assert.equal(pairs.pairs[0].src_document_id, 'src-doc');
  assert.equal(pairs.pairs[0].src_sentence_index, 0);
  assert.deepEqual(pairs.pairs[0].tgt.tokens, ['他', '翻译', '了', '这本书', '。']);
  assert.deepEqual(pairs.pairs[0].alignments[1], {
    alignment_id: 'al-2', level: 'word', src_tokens: [3, 4], tgt_tokens: [4], score: null, source: 'model:fake-model', status: 'suggested',
  });
  assert.equal(pairs.next_cursor, 'src-doc:0');

  const post = api.requests.find(r => r.path === `/layers/${ALIGN_LAYER}/alignments/suggest`)!;
  assert.equal(post.method, 'POST');
  assert.equal(post.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  const { layer_id: _layer, ...body } = suggest;
  assert.deepEqual(post.body, body);
  assert.deepEqual(suggested.alignments, [{ alignment_id: 'new-al-0', src_tokens: [2], tgt_tokens: [2, 3], status: 'suggested', source: 'model:agent' }]);

  const message = events.at(-1)!.data.message;
  const view = createParser(library.toJSONSchema()).parse(message.parts[1].lang).root as any;
  assert.equal(view?.typeName, 'AlignmentGraph');
  assert.equal(view.props.src_tokens.length, 5);
  assert.deepEqual(view.props.links[1], { src: [3, 4], tgt: [4], status: 'suggested' });
  assert.equal(view.props.layer_id, ALIGN_LAYER);
  assert.equal(view.props.src_document_id, 'src-doc');
  assert.equal(view.props.src_sentence_index, 0);
});

test('align.pairs starts at a given source sentence via the exclusive cursor', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'align_pairs', args: { layer_id: ALIGN_LAYER, src_document_id: 'src-doc', src_sentence_index: 5 } },
    { text: '好。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '第 6 句' })).text());
  assert.ok(api.requests.some(r => r.path === `/layers/${ALIGN_LAYER}/alignments?src_document_id=src-doc&cursor=src-doc%3A4&page_size=10`));
});

test('annot.agreement reads kappa, alpha and the top 10 disagreements', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'annot_agreement', args: { layer_id: SPAN_LAYER } },
    { text: 'κ = 0.72。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '一致性如何' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['annot.agreement', 'succeeded']);
  assert.deepEqual(result.result_ref, { kind: 'layer', id: SPAN_LAYER });
  for (const path of [`/layers/${SPAN_LAYER}/agreement`, `/layers/${SPAN_LAYER}/disagreements`]) {
    assert.equal(api.requests.find(r => r.path === path)!.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  }
  const [agreement] = toolResults(model, 1);
  assert.equal(agreement.alpha, 0.71);
  assert.deepEqual(agreement.pairwise, AGREEMENT.pairwise);
  assert.deepEqual(agreement.per_label, AGREEMENT.per_label);
  assert.equal(agreement.annotators.length, 2);
  assert.equal(agreement.disagreements.length, 10);
  assert.equal(agreement.more_disagreements, true);
});

// ---------------------------------------------------------------- write-tool confirmation, regenerate, stop

test('write tools on a built-in corpus fail before any proposal; no layer is created', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'annot_create_layer', args: { corpus_id: BUILTIN_CORPUS, kind: 'dep', name: '依存' } },
    { text: '内置语料不能由助手建层。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '用依存树展示 UD 中文 GSD 的第 1 句' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['annot.create_layer', 'failed']);
  assert.match(result.result_summary, /BUILTIN_CORPUS/);
  assert.equal(result.confirm, undefined);
  assert.ok(!api.requests.some(r => r.method === 'POST' && r.path.endsWith('/layers')));
  assert.deepEqual(await pending(call, session.id), []);
});

test('decline: nothing runs, the card answer is final, and the model hears about it with the next message', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'excerpts_add', args: { kind: 'text', ref: {}, text: '翻译是再创作。', source: '笔记' } },
    { text: '要把这句加入摘录吗？' },
    { text: '好的，不加入。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '把这句放进摘录' })).text());
  const [proposal] = await pending(call, session.id);
  assert.deepEqual(proposal.confirm, { title: '加入摘录', lines: ['翻译是再创作。', '出处：笔记'] });

  const declined = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'decline' });
  assert.equal(declined.status, 200);
  const message = ((await declined.json()) as any).message;
  assert.equal(message.tool_calls[0].state, 'declined');
  // a handled proposal cannot be answered again
  const again = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'execute' });
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as any).error.code, 'CONFIRMATION_EXPIRED');
  const invalid = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [], action: 'execute' });
  assert.equal(invalid.status, 422);

  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '那算了' })).text());
  assert.ok(!api.requests.some(r => r.path === `/projects/${PROJECT}/excerpts`));
  const user = model.requests[2].body.messages.findLast((m: any) => m.role === 'user');
  const text = typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text ?? '').join('');
  assert.match(text, /^\[平台消息\] 用户取消了你上次提出的操作：加入摘录/);
  assert.match(text, /那算了$/);
});

test('regenerate replaces the last question and answer, in the store and in the model context', async () => {
  const { model, call, createSession } = await setup([{ text: '第一次回答。' }, { text: '第二次回答。' }]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '翻译腔是什么' })).text());
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { regenerate: true })).text());
  assert.equal(events.at(-1)!.event, 'done');
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.deepEqual(detail.messages.map((m: any) => [m.role, m.content]), [['user', '翻译腔是什么'], ['assistant', '第二次回答。']]);
  const contents = model.requests[1].body.messages.map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  assert.ok(!contents.some((c: string) => c.includes('第一次回答')), 'the replaced answer left the context');
  assert.equal(contents.filter((c: string) => c.includes('翻译腔是什么')).length, 1);
});

test('a stopped run is persisted as stopped', async () => {
  const { api, call, createSession } = await setup(
    [{ tool: 'stats_frequency', args: {} }],
    { api: { statJobState: 'running' }, config: { jobWaitMs: 60000 } },
  );
  const session = await createSession();
  const body = (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '统计词频' })).text();
  await api.firstJobPoll;
  await call('POST', `/agent/sessions/${session.id}/cancel`);
  const events = parseSse(await body);
  assert.equal(events.at(-1)!.data.message.stopped, true);
  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  assert.equal(detail.messages[1].stopped, true);
});

test('system prompt: read-only requests never call write tools, and prose carries no internal IDs', () => {
  const prompt = systemPrompt('UD 中文');
  assert.ok(prompt.includes('绝不调用写操作工具'));
  assert.ok(prompt.includes('NEEDS_CONFIRMATION'));
  assert.ok(prompt.includes('你不在内置语料上建标注层'));
  assert.ok(prompt.includes('正文和思考中都不写内部 ID'));
  assert.ok(!prompt.includes('写出 hit_id') && !prompt.includes('写出 document_id'));
});

test('page context reaches the model before the question; the stored message shows only the question', async () => {
  const { model, call, createSession } = await setup([{ text: '这两条都是动词用法。' }, { text: '再答一次。' }]);
  const session = await createSession();
  const context = {
    page: 'search', label: 'UD 中文', search: { definition: { query: '翻译/v', scope: { corpus_id: CORPUS }, no_cross: true }, search_id: 'search-1', index_version: 'v1' }, hit_ids: ['doc1:10-12', 'doc2:4-6'],
    scope: { corpus_id: CORPUS },
  };
  const response = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '选中的两条有什么区别', context });
  assert.equal(response.status, 200);
  const events = parseSse(await response.text());
  assert.equal(events.at(-1)!.event, 'done');

  const userText = (index: number) => {
    const user = model.requests[index].body.messages.findLast((m: any) => m.role === 'user');
    return typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text ?? '').join('');
  };
  const sent = userText(0);
  assert.equal(sent, '[当前页面：检索与统计] 范围：UD 中文（语料库，工具参数 corpus_id=' + CORPUS + '）；查询式：翻译/v；不跨句、不跨标点；检索引用：' +
    JSON.stringify(context.search) + '；选中命中 hit_id：doc1:10-12、doc2:4-6\n\n选中的两条有什么区别');
  assert.match(model.requests[0].body.messages[0].content, /\[当前页面：…\]/);

  const detail = await (await call('GET', `/agent/sessions/${session.id}`)).json() as any;
  const user = detail.messages[0];
  assert.equal(user.content, '选中的两条有什么区别');
  assert.deepEqual(user.parts, [{ type: 'text', text: '选中的两条有什么区别' }]);
  assert.deepEqual(user.context, context);
  assert.equal(detail.title, '选中的两条有什么区别');

  // regenerate re-asks with the stored context
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { regenerate: true })).text());
  assert.equal(userText(1), sent);
  for (const bad of [
    { ...context, query: '翻译/v' }, { ...context, search_id: 'search-1' },
    { ...context, search: { definition: context.search.definition } },
    { ...context, search: { ...context.search, definition: { ...context.search.definition, page: 1 } } },
  ]) {
    assert.equal((await call('POST', '/agent/sessions/' + session.id + '/messages', { content: 'x', context: bad })).status, 422);
  }

  // other pages send page, label and scope only; bad context is rejected before the run
  const plain = await call('POST', `/agent/sessions/${session.id}/messages`, { content: 'x', context: { page: 'search', label: 'a', scope: null, hit_ids: Array(21).fill('h') } });
  assert.equal(plain.status, 422);
  assert.equal(((await plain.json()) as any).error.code, 'INVALID_CONTEXT');
  assert.equal((await call('POST', `/agent/sessions/${session.id}/messages`, { content: 'x', context: { page: 'home', label: 'a', scope: null } })).status, 422);
});

test('a user who must change the password gets 403 PASSWORD_CHANGE_REQUIRED from every session route', async () => {
  const { api, call, createSession } = await setup([]);
  const session = await createSession();
  api.me.must_change_password = true;
  const routes: [string, string, unknown?][] = [
    ['GET', `/agent/sessions?project_id=${PROJECT}`],
    ['POST', '/agent/sessions', { project_id: PROJECT, scope: null }],
    ['GET', `/agent/sessions/${session.id}`],
    ['PATCH', `/agent/sessions/${session.id}`, { title: 'x' }],
    ['DELETE', `/agent/sessions/${session.id}`],
    ['POST', `/agent/sessions/${session.id}/messages`, { content: '你好' }],
    ['POST', `/agent/sessions/${session.id}/cancel`],
    ['POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: ['x'], action: 'decline' }],
  ];
  for (const [method, path, body] of routes) {
    const response = await call(method, path, body);
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.equal(((await response.json()) as any).error.code, 'PASSWORD_CHANGE_REQUIRED');
  }
  api.me.must_change_password = false;
  assert.equal((await call('GET', `/agent/sessions/${session.id}`)).status, 200);
});

// ---------------------------------------------------------------- P8 research tools (contracts/p8.md §七)

const TRANSLATIONS = [
  'root = TranslationTable("stat-tr", "\\"翻译\\"", "dice", rows)',
  'rows = [{item: "translate", cooc: 55, pct: 78.6, score: 0.9, key: "translate"}]',
].join('\n');

test('stats.translations and stats.breakdown: request bodies, first 50 rows with stat_id and row links, TranslationTable block', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'stats_translations', args: { search: { definition: { query: '"翻译"' } }, target_language: 'en' } },
    { tool: 'stats_breakdown', args: { search: { definition: { query: '翻译' } }, by: 'meta:year' } },
    { text: `“翻译”最常见的译法是 translate。\n\n\`\`\`openui-lang\n${TRANSLATIONS}\n\`\`\`\n` },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '统计 翻译 的译法' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['stats.translations', 'succeeded'], ['stats.breakdown', 'succeeded']]);
  assert.deepEqual(results[0].result_ref, { kind: 'stat', id: 'stat-tr' });
  assert.equal(results[0].result_summary, '候选译法：55 行');
  assert.deepEqual(results[1].result_ref, { kind: 'stat', id: 'stat-bd' });

  const tr = api.requests.find(r => r.path === '/stats/translations')!;
  assert.equal(tr.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.deepEqual(tr.body, {
    search: { definition: { scope: { corpus_id: CORPUS }, query: '"翻译"' } }, target_language: 'en',
  });
  const bd = api.requests.find(r => r.path === '/stats/breakdown')!;
  assert.deepEqual(bd.body, { search: { definition: { scope: { corpus_id: CORPUS }, query: '翻译' } }, by: 'meta:year' });

  const [trResult, bdResult] = toolResults(model, 2);
  assert.equal(trResult.stat_id, 'stat-tr');
  assert.equal(trResult.rows.length, 50);
  assert.equal(trResult.row_count, 55);
  assert.equal(trResult.totals.unaligned, 4);
  // Keep the original scope even when the session happens to have the same one.
  assert.deepEqual(trResult.rows[0], {
    key: 'translate', values: { item: 'translate', cooc: 55, pct: 78.6, target_freq: 120, dice: 0.9, ll: 30.5 },
    search: { query: '"翻译"', aligned: { op: '+', query: '"translate"' }, scope: { corpus_id: CORPUS } },
  });
  // Meta rows carry the field filter; missing metadata has no link.
  assert.deepEqual(bdResult.rows[0].search.scope, { corpus_id: CORPUS, filter: { year: ['2001'] } });
  assert.equal(bdResult.rows[1].search, null);
  assert.equal(bdResult.rows[1].key, '（无）');

  const message = events.at(-1)!.data.message;
  const root = createParser(library.toJSONSchema()).parse(message.parts.find((p: any) => p.type === 'ui').lang).root as any;
  assert.equal(root?.typeName, 'TranslationTable');
  assert.deepEqual([root.props.rows[0].item, root.props.rows[0].cooc], ['translate', 55]);
  assert.equal(root.props.rows[0].key, 'translate');
});

test('new stats parameters and corpus.search aligned map onto the api bodies', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'stats_frequency', args: { parts: 'field:year', dispersion: true } },
    { tool: 'stats_keywords', args: { reference: { corpus_id: 'ref-corpus' }, effect: 'pct_diff', show_negative: true, items: ['翻译', '译者'] } },
    { tool: 'stats_collocations', args: { search: { definition: { query: '翻译' } }, effect: 'delta_p_coll', likelihood: 'll2', threshold: 'p01', window_left: 0, window_right: 4, min_range: 2 } },
    { tool: 'corpus_search', args: { query: '"翻译"', aligned: { op: '-', query: '"translate"' } } },
    { tool: 'stats_distribution', args: { search: { definition: { query: '"翻译"', aligned: { op: '+', query: '{lemma=translate}' } } }, by: 'meta:year' } },
    { text: '完成。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '对比' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.ok(results.every(r => r.state === 'succeeded'), JSON.stringify(results.map(r => [r.name, r.result_summary])));
  assert.match(results[3].result_summary, /含译文条件/);

  const body = (path: string) => api.requests.find(r => r.path === path)!.body;
  assert.deepEqual(body('/stats/frequency'), { scope: { corpus_id: CORPUS }, parts: 'field:year', dispersion: true });
  assert.deepEqual(body('/stats/keywords'), {
    target: { corpus_id: CORPUS }, reference: { corpus_id: 'ref-corpus' }, effect: 'pct_diff',
    show_negative: true, items: ['翻译', '译者'],
  });
  assert.deepEqual(body('/stats/collocations'), {
    search: { definition: { scope: { corpus_id: CORPUS }, query: '翻译' } }, effect: 'delta_p_coll', likelihood: 'll2', threshold: 'p01',
    window_left: 0, window_right: 4, min_range: 2,
  });
  assert.deepEqual(body('/search').aligned, { op: '-', query: '"translate"' });
  assert.equal(body('/search').query, '"翻译"');
  assert.deepEqual(body('/stats/distribution'), { search: { definition: { scope: { corpus_id: CORPUS }, query: '"翻译"', aligned: { op: '+', query: '{lemma=translate}' } } }, by: 'meta:year' });
});

test('methods.appendix posts the sources and returns the markdown without a confirmation', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'methods_appendix', args: { stat_ids: ['stat-1'], searches: [{ definition: { query: '"翻译"', scope: { corpus_id: CORPUS }, aligned: { op: '+', query: '"translate"' } }, search_id: 'search-1', index_version: 'v1' }], layer_ids: [SAMPLE_LAYER] } },
    { text: '方法附录如下。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '写方法部分' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['methods.appendix', 'succeeded']);
  const request = api.requests.find(r => r.path === `/projects/${PROJECT}/method-appendix`)!;
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.body, {
    stat_ids: ['stat-1'], searches: [{ definition: { query: '"翻译"', scope: { corpus_id: CORPUS }, aligned: { op: '+', query: '"translate"' } }, search_id: 'search-1', index_version: 'v1' }],
    layer_ids: [SAMPLE_LAYER],
  });
  const [data] = toolResults(model, 1);
  assert.equal(data.markdown, APPENDIX.markdown);
  assert.deepEqual(data.citations, APPENDIX.citations);
});

test('sample.create needs confirmation, resolves the span label set by name; sample.summary reads the summary', async () => {
  const search = { definition: { scope: { corpus_id: CORPUS }, query: '"翻译"' }, search_id: 'search-1', index_version: 'v1' };
  const args = { search, n: 2, seed: 7, layer_name: '翻译策略抽样', label_set_name: '翻译策略' };
  const { api, model, call, createSession } = await setup([
    { tool: 'sample_create', args }, { text: '将新建抽样层，请确认。' }, { text: '已抽样 2 条。' },
    { tool: 'sample_summary', args: { layer_id: SAMPLE_LAYER } }, { text: '已编码 1 条。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '抽 2 条编码翻译策略' })).text());
  const proposed = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([proposed.name, proposed.state], ['sample.create', 'needs_confirmation']);
  assert.deepEqual(proposed.confirm, {
    title: '抽样编码：新建抽样层「翻译策略抽样」', lines: ['查询式："翻译"', '范围：UD 中文', '抽样：2 条，seed 7', '标签集：翻译策略'],
  });
  assert.ok(!api.requests.some(r => r.path === `/projects/${PROJECT}/samples`), 'nothing is written before 执行');

  const confirmed = await confirmAll(call, session.id);
  assert.deepEqual(confirmed.filter(e => e.event === 'tool_result').map(e => [e.data.name, e.data.state, e.data.result_ref]),
    [['sample.create', 'succeeded', { kind: 'layer', id: SAMPLE_LAYER }]]);
  const request = api.requests.find(r => r.path === `/projects/${PROJECT}/samples`)!;
  assert.equal(request.headers.authorization, `Bearer ${AGENT_TOKEN}`);
  assert.deepEqual(request.body, { search, n: 2, seed: 7, layer: { name: '翻译策略抽样', label_set_id: 'ls-strategy' } });
  assert.equal(confirmedResults(model, 2)[0].sampled, 2);
  assert.match(confirmedResults(model, 2)[0].note, /抽样编码/);

  const summary = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '编码结果如何' })).text());
  assert.deepEqual(summary.filter(e => e.event === 'tool_result').map(e => [e.data.name, e.data.state, e.data.result_summary]),
    [['sample.summary', 'succeeded', '已审阅 1 / 2 条，有效 1 条，排除 0 条']]);
  assert.deepEqual(toolResults(model, 4).at(-1).labels, SAMPLE_SUMMARY.labels);
});

test('sample.create without a label set fails before any proposal and lists the span label sets', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'sample_create', args: { search: { definition: { scope: { corpus_id: CORPUS }, query: '"翻译"' }, search_id: 'search-1', index_version: 'v1' }, n: 5, layer_name: '抽样' } }, { text: '需要标签集。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '抽 5 条' })).text());
  const result = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([result.name, result.state], ['sample.create', 'failed']);
  assert.match(result.result_summary, /LABEL_SET_REQUIRED.*翻译策略、偏误类型/);
  assert.ok(!api.requests.some(r => r.path === `/projects/${PROJECT}/samples`));
});

test('P8 write gate and system prompt rules', () => {
  assert.ok(CONFIRM_TOOLS.has('sample.create'));
  for (const name of ['methods.appendix', 'sample.summary', 'stats.translations', 'stats.breakdown']) assert.ok(!CONFIRM_TOOLS.has(name), name);
  const prompt = systemPrompt('UD 中文');
  assert.ok(prompt.includes('某词的候选译法、对应译文用 stats_translations'));
  assert.ok(prompt.includes('用 stats_breakdown'));
  assert.ok(prompt.includes('methods_appendix'));
  assert.ok(prompt.includes('不代写研究结论'));
  assert.ok(prompt.includes('抽样编码'));
  const catalog = componentCatalog();
  assert.match(catalog, /TranslationTable\(stat_id: string, query: string, measure: string, rows: /);
  assert.match(catalog, /BreakdownTable\(stat_id: string, query: string, by: string, rows: /);
});

// ---- P9 model usage, quota and concurrent runs (contracts/p9.md §二)

test('every model call writes an llm_usage row with the provider usage', async () => {
  const { store, call, createSession } = await setup([
    { tool: 'corpus_search', args: { query: '翻译' }, usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 } },
    { text: '有 2 条命中。', usage: { prompt_tokens: 1400, completion_tokens: 12, total_tokens: 1412 } },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '找 翻译' })).text());
  assert.equal(events.at(-1)!.event, 'done');
  assert.deepEqual(store.usage.map(({ created_at: _at, ...row }) => row), [
    { user_id: USER.id, project_id: PROJECT, session_id: session.id, source: 'agent', model: 'fake-model', prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 },
    { user_id: USER.id, project_id: PROJECT, session_id: session.id, source: 'agent', model: 'fake-model', prompt_tokens: 1400, completion_tokens: 12, total_tokens: 1412 },
  ]);
});

test('openai-responses usage is recorded from response.completed', async () => {
  const { store, call, createSession } = await setup([{ text: '好的。' }], { modelApi: 'openai-responses' });
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  assert.deepEqual(store.usage.map(row => [row.source, row.prompt_tokens, row.completion_tokens, row.total_tokens]), [['agent', 8, 4, 12]]);
});

test('without usage the tokens are estimated as characters / 2; a failed request writes nothing', async () => {
  const { model, store, call, createSession } = await setup([{ text: '翻译腔是受源语影响的表达。' }, { status: 500 }, { status: 500 }, { status: 500 }]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '翻译腔是什么' })).text());
  assert.equal(store.usage.length, 1);
  const [row] = store.usage;
  assert.equal(row.source, 'agent:estimated');
  assert.equal(row.completion_tokens, Math.ceil('翻译腔是受源语影响的表达。'.length / 2));
  // the prompt carries the system prompt and the tool schemas: far more than the question
  const system = model.requests[0].body.messages[0].content as string;
  assert.ok(row.prompt_tokens >= Math.ceil(system.length / 2));
  assert.equal(row.total_tokens, row.prompt_tokens + row.completion_tokens);

  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '再说一次' })).text());
  assert.equal(events.at(-1)!.event, 'error');
  assert.equal(store.usage.length, 1);
});

test('LLM_QUOTA_EXCEEDED once the month total reaches the limit, for new messages and regenerate', async () => {
  const { store, call, createSession } = await setup(
    [{ text: '第一次回答。', usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 } }],
    { config: { monthlyTokensPerUser: 1000 } },
  );
  const session = await createSession();
  const first = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  assert.equal(first.at(-1)!.event, 'done');
  for (const body of [{ content: '继续' }, { regenerate: true }]) {
    const response = await call('POST', `/agent/sessions/${session.id}/messages`, body);
    assert.equal(response.status, 429);
    assert.deepEqual(((await response.json()) as any).error, { code: 'LLM_QUOTA_EXCEEDED', message: '本月模型用量已达上限（1000 token），请联系管理员' });
  }
  // last month's usage does not count
  store.usage[0].created_at = new Date(new Date().getFullYear(), new Date().getMonth(), 0, 12);
  const again = await call('POST', `/agent/sessions/${session.id}/messages`, { content: '继续' });
  assert.equal(again.status, 200);
  await again.text();
});

test('TOO_MANY_RUNS for a third concurrent session; stopping one lets it start', async () => {
  const { model, call, createSession } = await setup([{ hang: true }, { hang: true }, { text: '第三个对话的回答。' }]);
  const [a, b, c] = [await createSession(), await createSession(), await createSession()];
  const bodyA = (await call('POST', `/agent/sessions/${a.id}/messages`, { content: '一' })).text();
  const bodyB = (await call('POST', `/agent/sessions/${b.id}/messages`, { content: '二' })).text();
  while (model.requests.length < 2) await new Promise(resolve => setTimeout(resolve, 10));

  const busy = await call('POST', `/agent/sessions/${c.id}/messages`, { content: '三' });
  assert.equal(busy.status, 429);
  assert.deepEqual(((await busy.json()) as any).error, { code: 'TOO_MANY_RUNS', message: '已有 2 个对话在运行，请等待完成或停止后再试' });
  // the per-session rule still comes first
  assert.equal((await call('POST', `/agent/sessions/${a.id}/messages`, { content: '再来' })).status, 409);

  assert.equal((await call('POST', `/agent/sessions/${a.id}/cancel`)).status, 204);
  assert.equal(parseSse(await bodyA).at(-1)!.data.message.stopped, true);
  const third = parseSse(await (await call('POST', `/agent/sessions/${c.id}/messages`, { content: '三' })).text());
  assert.equal(third.at(-1)!.event, 'done');
  assert.equal(third.at(-1)!.data.message.content, '第三个对话的回答。');

  await call('POST', `/agent/sessions/${b.id}/cancel`);
  await bodyB;
});

test('a deleted project (api 404) gives NOT_FOUND 课题不存在或已删除 on session routes', async () => {
  const { call } = await setup([]);
  const other = '55555555-5555-4555-8555-555555555555';
  for (const response of [await call('GET', `/agent/sessions?project_id=${other}`), await call('POST', '/agent/sessions', { project_id: other })]) {
    assert.equal(response.status, 404);
    assert.deepEqual(((await response.json()) as any).error, { code: 'NOT_FOUND', message: '课题不存在或已删除' });
  }
});

test('confirm execute is refused with LLM_QUOTA_EXCEEDED over the limit and nothing runs; decline still answers', async () => {
  const { api, call, createSession } = await setup(
    [
      { tool: 'excerpts_add', args: { kind: 'text', ref: {}, text: '翻译是再创作。', source: '笔记' }, usage: { prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 } },
      { text: '要把这句加入摘录吗？', usage: { prompt_tokens: 560, completion_tokens: 10, total_tokens: 570 } },
    ],
    { config: { monthlyTokensPerUser: 1000 } },
  );
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '把这句放进摘录' })).text());
  const [proposal] = await pending(call, session.id);
  const refused = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'execute' });
  assert.equal(refused.status, 429);
  assert.equal(((await refused.json()) as any).error.code, 'LLM_QUOTA_EXCEEDED');
  assert.ok(!api.requests.some(r => r.path === `/projects/${PROJECT}/excerpts`));
  assert.equal((await pending(call, session.id)).length, 1, 'the card stays open');
  const declined = await call('POST', `/agent/sessions/${session.id}/confirm`, { tool_call_ids: [proposal.id], action: 'decline' });
  assert.equal(declined.status, 200);
});

// ---- P10 research tools, skills and components (contracts/p10.md §九)

test('P10 stats tools and search.semantic map their parameters onto the api bodies', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'stats_text_metrics', args: { group_by: 'level' } },
    { tool: 'vocab_lists', args: {} },
    { tool: 'stats_vocab_profile', args: { list_id: 'vl-ngsl', by: 'document' } },
    { tool: 'stats_compare', args: { items: [{ label: 'big', search: { definition: { query: '{lemma=big}' } } }, { label: 'large', search: { definition: { query: '{lemma=large}', scope: { subcorpus_id: 'sub-1' } } } }], by: 'year', test: 'spearman' } },
    { tool: 'search_semantic', args: { text: '我喜欢读书' } },
    { text: '完成。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '研究' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [
    ['stats.text_metrics', 'succeeded'], ['vocab.lists', 'succeeded'], ['stats.vocab_profile', 'succeeded'],
    ['stats.compare', 'succeeded'], ['search.semantic', 'succeeded'],
  ]);
  assert.equal(results[4].result_summary, '语义相近 25 句');

  const body = (path: string) => api.requests.find(r => r.path === path)!.body;
  assert.deepEqual(body('/stats/text_metrics'), { scope: { corpus_id: CORPUS }, group_by: 'level' });
  assert.deepEqual(body('/stats/vocab_profile'), { scope: { corpus_id: CORPUS }, list_id: 'vl-ngsl', by: 'document' });
  assert.deepEqual(body('/stats/compare'), {
    items: [{ label: 'big', search: { definition: { scope: { corpus_id: CORPUS }, query: '{lemma=big}' } } }, { label: 'large', search: { definition: { scope: { subcorpus_id: 'sub-1' }, query: '{lemma=large}' } } }],
    by: 'year', test: 'spearman',
  });
  assert.deepEqual(body('/search/semantic'), { scope: { corpus_id: CORPUS }, text: '我喜欢读书' });
  assert.equal(api.requests.find(r => r.path === '/search/semantic')!.headers.authorization, `Bearer ${AGENT_TOKEN}`);

  const [, lists, , compare, semantic] = toolResults(model, 5);
  assert.deepEqual(lists.items.map((l: any) => [l.list_id, l.name, l.builtin, l.levels.length]), [['vl-ngsl', 'NGSL 1.2', true, 3], ['vl-hsk', 'HSK 3.0', false, 2]]);
  assert.equal(lists.items[0].license, VOCAB_LISTS[0].license);
  assert.equal(compare.stat_id, 'stat-cmp');
  assert.deepEqual(compare.rows[0].searches[0].search.scope, { corpus_id: CORPUS, filter: { year: ['2001'] } });
  assert.deepEqual(compare.rows[1].searches[1], { label: 'large', search: { query: '{lemma=large}', scope: { corpus_id: CORPUS, filter: { year: ['2002'] } } } });
  assert.equal(compare.rows[0].searches[0].search.query, '{lemma=big}');
  assert.equal(semantic.hits.length, 20);
  assert.deepEqual(semantic.hits[0], {
    hit_id: SEMANTIC_HITS[0].hit_id, sentence_index: 0, left: '', match: '我爱看书 0', right: '', source: '文档 0', score: 0.9,
  });
  assert.deepEqual(semantic.counts, { hits: 25, sentences: 25, documents: 3 });
  assert.equal(semantic.scope_name, 'UD 中文');
});

test('sketch_diff: each side keeps its most distinctive rows first and reports the full counts (B14)', async () => {
  // 17 rows favouring large (as big/large on UD EWT): the cap must drop the weakest, not the strongest
  const extra = Array.from({ length: 15 }, (_, i) => ({
    key: `b:w${i}`, values: { relation: 'amod', relation_label: '修饰', collocate: `w${i}`, freq_a: 0, freq_b: 2, diff: -(1 + i / 10), group: 'b' },
    search: { query: '{lemma=large} {lemma=w' + i + '}', scope: { corpus_id: CORPUS } },
  }));
  const rows = SKETCH_DIFF_STAT.rows;
  SKETCH_DIFF_STAT.rows = [...rows, ...extra] as any;
  try {
    const { model, call, createSession } = await setup([
      { tool: 'stats_sketch_diff', args: { lemma_a: 'big', lemma_b: 'large' } },
      { text: '已对比。' },
    ]);
    const session = await createSession();
    await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '比较 big 和 large' })).text();
    const [sd] = toolResults(model, 1);
    assert.equal(sd.row_count, 5);
    assert.deepEqual(sd.side_totals, { a: 2, common: 1, b: 17, total: 20 });
    assert.equal(sd.sides.b.length, 15);
    // B ascending by diff: number (−10.2) and scale (−5) lead, the two weakest extras are cut
    assert.deepEqual(sd.sides.b.slice(0, 3).map((r: any) => r.collocate), ['number', 'scale', 'w14']);
    assert.ok(!sd.sides.b.some((r: any) => r.collocate === 'w0' || r.collocate === 'w1'));
    // a B row opens B's search
    assert.equal(sd.sides.b.find((r: any) => r.collocate === 'w14').search.query, '{lemma=large} {lemma=w14}');
  } finally {
    SKETCH_DIFF_STAT.rows = rows;
  }
});

test('word_sketch groups rows by relation; sketch_diff splits the sides; WordSketch and SketchDiff blocks parse', async () => {
  const sketch = [
    'root = WordSketch("stat-ws", "make", relations, "VERB")',
    'relations = [{relation: "宾语", rows: [{collocate: "decision", freq: 40, logdice: 11, key: "obj-decision"}]}, {relation: "主语", rows: [{collocate: "we", freq: 9, logdice: 8.2}]}]',
  ].join('\n');
  const diff = [
    'root = SketchDiff("stat-sd", "big", "large", a, common, b, {a: 2, common: 1, b: 2}, {dep: "layer-dep"})',
    'a = [{relation: "修饰", collocate: "deal", freq_a: 12, freq_b: 0, diff: 9.1, key: "a:deal"}]',
    'common = [{relation: "修饰", collocate: "house", freq_a: 5, freq_b: 6, diff: -0.3, key: "c:house"}]',
    'b = [{relation: "修饰", collocate: "number", freq_a: 0, freq_b: 20, diff: -10.2}]',
  ].join('\n');
  const { api, model, call, createSession } = await setup([
    { tool: 'stats_word_sketch', args: { lemma: 'make', pos: 'VERB' } },
    { tool: 'stats_sketch_diff', args: { lemma_a: 'big', lemma_b: 'large', pos: 'ADJ' } },
    { text: `make 的宾语以 decision 最强。\n\n\`\`\`openui-lang\n${sketch}\n\`\`\`\n\n\`\`\`openui-lang\n${diff}\n\`\`\`\n` },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '比较 big 和 large 的用法' })).text());
  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state, r.result_ref?.id]), [['stats.word_sketch', 'succeeded', 'stat-ws'], ['stats.sketch_diff', 'succeeded', 'stat-sd']]);
  assert.equal(results[0].result_summary, '词汇画像：14 行');

  const body = (path: string) => api.requests.find(r => r.path === path)!.body;
  assert.deepEqual(body('/stats/word_sketch'), { scope: { corpus_id: CORPUS }, lemma: 'make', pos: 'VERB' });
  assert.deepEqual(body('/stats/sketch_diff'), { scope: { corpus_id: CORPUS }, lemma_a: 'big', lemma_b: 'large', pos: 'ADJ' });

  const [ws, sd] = toolResults(model, 2);
  assert.equal(ws.rows, undefined);
  // totals.relations order; a relation without rows is left out; at most 10 per relation
  assert.deepEqual(ws.relations.map((r: any) => [r.relation, r.rows.length]), [['宾语', 10], ['主语', 2]]);
  assert.deepEqual(ws.relations[0].rows[0], { collocate: 'decision', freq: 40, logdice: 11, key: 'obj\tdecision', search: { query: '{lemma=make} []{0,3} {lemma=decision}', scope: { corpus_id: CORPUS } } });
  assert.equal(ws.relations[1].rows[1].search, null);
  assert.deepEqual(Object.fromEntries(Object.entries(sd.sides).map(([side, rows]: [string, any]) => [side, rows.map((r: any) => r.collocate)])),
    { a: ['deal', 'size'], common: ['house'], b: ['number', 'scale'] });
  assert.deepEqual(sd.sides.a[0], {
    relation: '修饰', collocate: 'deal', freq_a: 12, freq_b: 0, logdice_a: 9.1, logdice_b: null, diff: 9.1, key: 'a:deal', search: { query: '{lemma=big} {lemma=deal}', scope: { corpus_id: CORPUS }, layers: { dep: 'layer-dep' } },
  });
  assert.equal(sd.sides.common[0].search.query, 'big house');
  assert.equal(sd.sides.common[0].search_b.query, 'large house');
  // Layer choices are part of the search matching this key.
  assert.deepEqual(sd.sides.a[0].search.layers, { dep: 'layer-dep' });
  assert.equal('layers' in ws.relations[0].rows[0].search, false);

  const parser = createParser(library.toJSONSchema());
  const blocks = events.at(-1)!.data.message.parts.filter((p: any) => p.type === 'ui').map((p: any) => parser.parse(p.lang).root as any);
  assert.deepEqual(blocks.map((b: any) => b?.typeName), ['WordSketch', 'SketchDiff']);
  assert.equal(blocks[0].props.pos, 'VERB');
  assert.equal(blocks[0].props.relations[0].rows[0].collocate, 'decision');
  assert.deepEqual([blocks[1].props.a[0].collocate, blocks[1].props.common[0].key, blocks[1].props.b[0].freq_b], ['deal', 'c:house', 20]);
  assert.deepEqual(blocks[1].props.side_totals, { a: 2, common: 1, b: 2 });
  assert.deepEqual(blocks[1].props.layers, { dep: 'layer-dep' });
});

test('export.tidy needs confirmation, then posts the tidy export and returns the job', async () => {
  const { api, model, call, createSession } = await setup([
    { tool: 'export_tidy', args: { searches: ['"翻译"', '{lemma=译}'].map(query => ({ definition: { query } })), metrics: true, format: 'xlsx' } },
    { text: '将导出整洁数据，请确认。' }, { text: '已提交导出。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '导出给 R 用的数据表' })).text());
  const proposed = events.find(e => e.event === 'tool_result')!.data;
  assert.deepEqual([proposed.name, proposed.state], ['export.tidy', 'needs_confirmation']);
  assert.deepEqual(proposed.confirm, { title: '导出整洁数据（XLSX）', lines: ['范围：UD 中文', '查询式："翻译" · 范围：UD 中文', '查询式：{lemma=译} · 范围：UD 中文', '附文本指标'] });
  assert.ok(!api.requests.some(r => r.path === '/stats/tidy_export'), 'nothing is exported before 执行');

  const confirmed = await confirmAll(call, session.id);
  assert.deepEqual(confirmed.filter(e => e.event === 'tool_result').map(e => [e.data.name, e.data.state, e.data.result_ref]),
    [['export.tidy', 'succeeded', { kind: 'job', id: 'job-tidy' }]]);
  assert.deepEqual(api.requests.find(r => r.path === '/stats/tidy_export')!.body, {
    scope: { corpus_id: CORPUS }, project_id: PROJECT, searches: ['"翻译"', '{lemma=译}'].map(query => ({ definition: { query, scope: { corpus_id: CORPUS } } })), metrics: true, format: 'xlsx',
  });
  const [result] = confirmedResults(model, 2);
  assert.deepEqual([result.job_id, result.kind, result.state], ['job-tidy', 'export', 'queued']);
});

test('research skills: five Pi skills load from services/agent/skills; every tool they name exists', () => {
  const { skills, diagnostics } = researchSkills();
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(skills.map(s => s.name).sort(), ['keyword-analysis', 'learner-error-analysis', 'methods-section', 'synonym-comparison', 'translation-study']);
  const piNames = new Set(toolSpecs({ api: null as never, projectId: '', scope: null, jobPollMs: 0, jobWaitMs: 0 }).map(t => piName(t.name)));
  for (const skill of skills) {
    assert.ok(skill.description.trim().length > 10, skill.name);
    assert.equal(skill.disableModelInvocation, false);
    const { title, content } = readSkill(skill);
    assert.ok(title.length > 0);
    for (const heading of ['## 适用问题', '## 步骤', '## 工具与参数', '## 呈现', '## 局限']) assert.ok(content.includes(heading), `${skill.name} ${heading}`);
    const named = content.match(/\b(?:corpora|corpus|subcorpora|stats|methods|sample|excerpts|queries|export|jobs|annot|align|kb|vocab)_[a-z_]+\b/g) ?? [];
    assert.ok(named.length > 0, skill.name);
    for (const name of named) assert.ok(piNames.has(name), `${skill.name}: ${name}`);
  }
  assert.equal(findSkill(String.raw`C:\elsewhere\synonym-comparison.md`)?.name, 'synonym-comparison');
  assert.equal(findSkill('/etc/passwd'), undefined);
});

test('the system prompt lists the skills; read loads a skill file and refuses other files', async () => {
  const location = researchSkills().skills.find(s => s.name === 'synonym-comparison')!.filePath;
  const { model, call, createSession } = await setup([
    { tool: 'read', args: { path: location } },
    { tool: 'read', args: { path: '/etc/passwd' } },
    { text: '按近义词辨析流程进行。' },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '比较 big 和 large 的用法' })).text());
  const request = JSON.stringify(model.requests[0].body);
  assert.ok(request.includes('<available_skills>'));
  for (const name of ['keyword-analysis', 'synonym-comparison', 'translation-study', 'learner-error-analysis', 'methods-section']) assert.ok(request.includes(name), name);
  assert.ok(request.includes('先用 read 读取该流程文件'));
  const readTool = model.requests[0].body.tools.find((t: any) => t.function?.name === 'read');
  assert.match(readTool.function.description, /研究流程/);

  const results = events.filter(e => e.event === 'tool_result').map(e => e.data);
  assert.deepEqual(results.map(r => [r.name, r.state]), [['skills.read', 'succeeded'], ['skills.read', 'failed']]);
  assert.equal(results[0].result_summary, '研究流程：近义词辨析');
  assert.match(results[1].result_summary, /SKILL_NOT_FOUND/);
  const [skill] = toolResults(model, 1);
  assert.equal(skill.name, 'synonym-comparison');
  assert.match(skill.content, /stats_sketch_diff/);
  assert.ok(!skill.content.startsWith('---'), 'frontmatter stripped');
});

test('P10 components: catalog signatures, semantic KwicTable block, prompt rules and write gate', () => {
  const catalog = componentCatalog();
  assert.match(catalog, /WordSketch\(stat_id: string, lemma: string, relations: .*pos\?: string, layers\?: /);
  assert.match(catalog, /SketchDiff\(stat_id: string, lemma_a: string, lemma_b: string, a: .*common: .*b: .*layers\?: /);
  assert.match(catalog, /CompareChart\(stat_id: string, title: string, unit: string, categories: string\[\], series: .*chart: /);
  assert.match(catalog, /KwicTable\(search_id: string, .*rows: .*score\?: number.*mode\?: /);
  const parser = createParser(library.toJSONSchema());
  const card = parser.parse('root = KwicTable("", "我喜欢读书", "UD 中文", {hits: 2, sentences: 2, documents: 1}, [{hit_id: "doc0:0-6", left: "", match: "我爱看书", right: "", source: "文档 0", score: 0.9}], 2, {}, "", "semantic")').root as any;
  assert.equal(card?.typeName, 'KwicTable');
  assert.equal(card.props.search_id, '');
  assert.equal(card.props.mode, 'semantic');
  assert.equal(KwicTable.props.parse(card.props).order, undefined);
  assert.equal(card.props.rows[0].score, 0.9);
  const chart = parser.parse('root = CompareChart("stat-cmp", "big / large", "每百万词", ["2001", "2002"], [{name: "big", values: [120.5, 98]}, {name: "large", values: [80, null]}], "line")').root as any;
  assert.equal(chart?.typeName, 'CompareChart');
  assert.deepEqual(chart.props.series[1].values, [80, null]);

  assert.ok(CONFIRM_TOOLS.has('export.tidy'));
  for (const name of ['stats.text_metrics', 'vocab.lists', 'stats.vocab_profile', 'stats.compare', 'stats.word_sketch', 'stats.sketch_diff', 'search.semantic', 'skills.read']) {
    assert.ok(!CONFIRM_TOOLS.has(name), name);
  }
  const prompt = systemPrompt('UD 中文');
  for (const text of ['stats_word_sketch 用 WordSketch', 'stats_sketch_diff 用 SketchDiff', 'CompareChart', 'search_semantic 用 KwicTable', '近义词辨析', '数字只来自工具结果', '不自己数行、相加或推算', '不代写研究结论']) {
    assert.ok(prompt.includes(text), text);
  }
});

test('model 503 twice then an answer: the run succeeds, Retry-After is waited, usage is recorded once', async () => {
  const { model, store, call, createSession } = await setup([
    { status: 503, retryAfter: '1' }, { status: 503 }, { text: '好的。', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
  ]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '你好' })).text());
  assert.equal(events.at(-1)!.event, 'done', JSON.stringify(events.at(-1)));
  assert.equal(model.requests.length, 3);
  assert.ok(model.requests[1].at - model.requests[0].at >= 900, 'waited for Retry-After: 1');
  assert.equal(store.usage.length, 1);
  assert.equal(store.usage[0].total_tokens, 12);
});

test('corpus.parse sends the session scope, or the scope given', async () => {
  const { api, call, createSession } = await setup([
    { tool: 'corpus_parse', args: { query: '翻译/v' } },
    { tool: 'corpus_parse', args: { query: '翻译/v', scope: { subcorpus_id: 'sub-1' } } },
    { text: '语法正确。' },
  ]);
  const session = await createSession();
  parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '检查' })).text());
  const bodies = api.requests.filter(r => r.path === '/search/parse').map(r => r.body);
  assert.deepEqual(bodies, [{ query: '翻译/v', scope: { corpus_id: CORPUS } }, { query: '翻译/v', scope: { subcorpus_id: 'sub-1' } }]);
});

test('search defaults, query rewrites and the export request use the current API', async () => {
  const api = await fakeApi();
  closers.push(api.close);
  const scope = { corpus_id: CORPUS };
  const ctx = { api: new ApiClient(api.url + '/api', { bearer: AGENT_TOKEN }), scope, projectId: PROJECT, jobWaitMs: 1000, jobPollMs: 1 };
  const run = async (name: string, args: unknown) => (await runConfirmed(ctx, name, args)).data as any;
  const specs = toolSpecs(ctx);
  const accepts = (name: string, args: unknown) => Value.Check(specs.find(t => t.name === name)!.parameters, args);
  assert.equal(accepts('corpus.search', { query: 'energy', sort: 'right' }), false);
  assert.equal(accepts('corpus.search', { query: 'energy', sort: 'right3', no_cross: null }), true);
  assert.equal(accepts('stats.frequency', { top: 100 }), false);
  assert.equal(accepts('stats.ngrams', { n: 3, contains: 'policy', pos_pattern: [null, 'NOUN', null] }), true);
  assert.equal(accepts('stats.keywords', { reference: { wordlist: 'be06' } }), true);
  assert.equal(accepts('stats.collocations', { node: 'energy', layers: {} }), false);
  assert.equal(accepts('export.create', { target: 'search', query: 'energy', format: 'csv', context: {} }), false);
  const bad = { query: 'well-known' };
  const parse = await run('corpus.parse', bad);
  assert.match(parse.error.message, /（建议改写：well known）/);
  await assert.rejects(run('corpus.search', bad), /QUERY_NOT_WORD: 请分开写（建议改写：well known）/);
  const rewritten = { query: parse.error.suggestion };
  assert.equal((await run('corpus.parse', rewritten)).no_cross_default, true);
  const result = await run('corpus.search', rewritten);
  assert.deepEqual([result.match, result.no_cross, result.script_variants, result.other_script, result.substring_hits],
    ['word', true, false, null, null]);
  const args = { query: '能源', match: 'substring', sort: 'left3', no_cross: false, script_variants: true };
  const custom = await run('corpus.search', args);
  assert.deepEqual([custom.match, custom.no_cross, custom.script_variants], ['substring', false, true]);
  assert.deepEqual(api.requests.filter(r => r.path === '/search').map(r => r.body), [
    { scope, ...bad, page_size: 20 }, { scope, ...rewritten, page_size: 20 }, { scope, ...args, page_size: 20 },
  ]);
  const search = { definition: result.definition, search_id: result.search_id, index_version: result.index_version };
  await run('export.create', { target: 'search', format: 'csv', search });
  assert.deepEqual(api.requests.find(r => r.path === '/search/export')!.body,
    { scope, ...rewritten, no_cross: true, search_id: 'search-1', format: 'csv', project_id: PROJECT });
  for (const [method, args] of Object.entries({
    frequency: {}, ngrams: {}, collocations: { search: { definition: { query: '能源' } } }, breakdown: { search: { definition: { query: '能源' } } },
    translations: { search: { definition: { query: '能源' } } }, keywords: { reference: { corpus_id: 'ref' } },
  })) {
    await run('stats.' + method, args);
    const expected = 'search' in args ? { search: { definition: { scope, query: '能源' } } } : method === 'keywords' ? { target: scope, ...args } : { scope, ...args };
    assert.deepEqual(api.requests.find(r => r.path === '/stats/' + method)!.body, expected);
  }
  const prompt = systemPrompt('UD 中文');
  assert.match(prompt, /建议式替换.*再查.*正文写明/);
  assert.match(prompt, /默认不跨句、不跨标点/);
  assert.match(prompt, /CORPUS_NOT_READY/);
  assert.match(prompt, /照抄.*params.sort.*params.threshold/);
  assert.match(prompt, /CollocationTable.*默认.*params.likelihood.*values.likelihood/);
});

test('P21: KwicTable prompt keeps the sort and sample seeds after query mode', () => {
  const example = systemPrompt('英文').match(/root = KwicTable\("[^\n]+/);
  assert.ok(example);
  const { root, meta } = createParser(library.toJSONSchema()).parse(example[0]);
  assert.deepEqual(meta.errors, []);
  const card = KwicTable.props.parse(root?.props);
  assert.equal(card.mode, 'query');
  assert.equal(card.index_version, 'v1');
  assert.deepEqual(card.order, { sort: 'random', sort_mode: 'freq', seed: 7, sample: { size: 1, seed: 42 } });
  assert.equal(card.total, card.counts.hits);
  assert.equal(card.rows.length, card.order.sample.size);
  assert.equal(KwicTable.props.safeParse({ ...card, order: { sort: 'left3', sort_mode: 'alpha' } }).success, true);
  assert.equal(KwicTable.props.safeParse({ ...card, order: { sort: 'position', sample: { size: 5 } } }).success, false);
});

test('research cards keep the search conditions and asymmetric collocation windows in argument order', () => {
  const parser = createParser(library.toJSONSchema());
  const search = parser.parse('root = KwicTable("id", "能源", "中文", {hits: 2, sentences: 2, documents: 1}, [], 2, {scope: {corpus_id: "zh"}, query: "能源", match: "substring", no_cross: false, script_variants: true}, "v1", "query")').root as any;
  assert.deepEqual([search.props.mode, search.props.definition, search.props.index_version],
    ['query', { scope: { corpus_id: 'zh' }, query: '能源', match: 'substring', no_cross: false, script_variants: true }, 'v1']);
  // Lang maps positional arguments; the component schema applies defaults.
  const omitted = parser.parse('root = KwicTable("id", "能源", "中文", {hits: 2, sentences: 2, documents: 1}, [], 2, {scope: {corpus_id: "zh"}, query: "能源", match: "substring", no_cross: false, script_variants: true}, "v1")').root as any;
  assert.deepEqual(KwicTable.props.parse(omitted.props), search.props);
  const table = parser.parse('root = CollocationTable("id", "energy", 0, 4, "mi", [{collocate: "policy", freq: 2, score: 3, key: "policy"}])').root as any;
  assert.deepEqual([table.props.window_left, table.props.window_right, table.props.measure], [0, 4, 'mi']);
  assert.equal(table.props.rows[0].key, 'policy');
  assert.deepEqual(Object.keys(table.props.rows[0]), ['collocate', 'freq', 'score', 'key']);
  const chart = parser.parse('root = FreqChart("id", "词频", "次", [{label: "Energy", value: 2, key: "Energy"}], 1)').root as any;
  assert.equal(chart.props.rows[0].key, 'Energy');
  const keywords = parser.parse('root = KeywordTable("id", "A", "B", "ll4", [{word: "energy", target_freq: 3, reference_freq: 1, score: 5, key: "energy"}])').root as any;
  assert.equal(keywords.props.rows[0].key, 'energy');
});

test('B84: confirmation uses filter labels and skips empty filters', async () => {
  const api = { get: async () => ({ name: '语料' }) } as unknown as ApiClient;
  const save = toolSpecs({ api, scope: null, projectId: PROJECT, jobPollMs: 1, jobWaitMs: 1 }).find(t => t.name === 'queries.save')!;
  const lines = async (filter: object) => (await save.confirm!({ name: '检索', definition: { scope: { corpus_id: CORPUS, filter }, query: 'x', no_cross: false } }, undefined)).lines.join(' ');
  assert.match(await lines({ year: 2021, genre: ['news','book'], score: { gte: 10 } }), /年份 2021 · 体裁 news、book · 分数 10 起/);
  assert.doesNotMatch(await lines({}), /临时筛选/);
});

test('B88/B90: failed writes identify the exact proposal and explain the failure in Chinese', async () => {
  const search = { definition: { scope: { corpus_id: CORPUS }, query: '翻译' }, search_id: 'search-1', index_version: 'expired' };
  const args = { search, n: 3, layer_name: '抽样', label_set_name: '翻译策略' };
  const { call, createSession } = await setup([{ tool: 'sample_create', args }, { text: '请确认。' }, { text: '未能执行。' }]);
  const session = await createSession();
  const events = parseSse(await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '抽 3 条' })).text());
  const proposal = events.find(e => e.event === 'tool_result')!.data;
  const execution = (await confirmAll(call, session.id)).find(e => e.event === 'tool_result')!.data;
  assert.equal(execution.state, 'failed');
  assert.equal(execution.proposal_id, proposal.id);
  assert.equal(execution.result_summary, '语料已更新，请重新检索');
  assert.equal(execution.args_summary, '抽样 3 条');
  assert.equal(proposal.args_summary, execution.args_summary);
  assert.equal(execution.result_ref, undefined);
});

test('B86: the prompt demonstrates a complete multi-row collocation card', async () => {
  const { model, call, createSession } = await setup([{ text: '好的' }]);
  const session = await createSession();
  await (await call('POST', `/agent/sessions/${session.id}/messages`, { content: '搭配' })).text();
  const prompt = model.requests[0].body.messages[0].content;
  const example = prompt.match(/root = CollocationTable\([^\n]+/);
  assert.ok(example);
  const {root,meta} = createParser(library.toJSONSchema()).parse(example[0]);
  assert.deepEqual(meta.errors, []);
  assert.equal((root?.props.rows as unknown[]).length, 2);
});

test('P16: each turn keeps its scope through continuation, regeneration and confirmation', async () => {
  const a = { corpus_id: CORPUS }, b = { corpus_id: BUILTIN_CORPUS };
  const parse = { tool: 'corpus_parse', args: { query: '翻译/v' } };
  const { api, call, model, createSession } = await setup([
    parse, { text: '第一轮' }, parse, { text: '第二轮' }, parse, { text: '重新生成' }, parse, { text: '接着说' },
    { tool: 'queries_save', args: { name: '翻译', definition: { query: '翻译/v', no_cross: true }, search_id: 'search-1' } },
    { text: '请确认' }, { text: '已保存' },
  ]);
  const { id } = await createSession();
  const path = '/agent/sessions/' + id;
  async function ask(body: object, expected: object) {
    const events = parseSse(await (await call('POST', path + '/messages', body)).text());
    assert.deepEqual(events[0].data.scope, expected);
    assert.deepEqual(events.at(-1)!.data.message.scope, expected);
  }
  await ask({ content: '第一个范围', context: { page: 'overview', scope: a, label: '甲' } }, a);
  await ask({ content: '第二个范围', context: { page: 'results', scope: b, label: '乙' } }, b);
  await ask({ regenerate: true, scope: a }, b);
  await ask({ content: '继续', context: { page: 'search', scope: a, label: '甲' } }, b);
  assert.deepEqual(api.requests.filter(r => r.path === '/search/parse').map(r => r.body.scope), [a, b, b, b]);
  assert.match(model.requests[0].body.messages[0].content, /本轮范围：UD 中文（/);
  for (const req of model.requests.slice(2)) assert.match(req.body.messages[0].content, /本轮范围：UD 中文 GSD/);
  await ask({ content: '保存检索', scope: b }, b);
  await call('PATCH', path, { scope: null });
  await confirmAll(call, id);
  assert.deepEqual(api.requests.find(r => r.path.endsWith('/queries'))!.body, {
    name: '翻译', definition: { query: '翻译/v', no_cross: true, scope: b }, search_id: 'search-1',
  });
  const detail = await (await call('GET', path)).json() as any;
  assert.deepEqual(detail.messages.map((m: any) => m.scope), [a, a, b, b, b, b, b, b, b]);
  assert.match(model.requests.at(-1)!.body.messages[0].content, /本轮范围：UD 中文 GSD/);
});

test('P16: explicit null stays unscoped, legacy messages inherit the session, invalid scope is refused', async () => {
  const { call, store, createSession, model } = await setup([{ text: '未指定' }, { text: '再答' }]);
  const path = '/agent/sessions/' + (await createSession()).id;
  assert.equal((await call('POST', path + '/messages', { content: '无效', scope: { corpus_id: 'x' } })).status, 422);
  for (const body of [{ content: '范围', scope: null }, { regenerate: true }]) {
    const events = parseSse(await (await call('POST', path + '/messages', body)).text());
    assert.equal(events.at(-1)!.data.message.scope, null);
  }
  assert.ok(model.requests.every(r => r.body.messages[0].content.includes('本轮范围：未指定')));
  for (const message of store.messages.values()) delete message.scope;
  const detail = await (await call('GET', path)).json() as any;
  assert.deepEqual(detail.messages.map((m: any) => m.scope), [{ corpus_id: CORPUS }, { corpus_id: CORPUS }]);
});

test('P16: list at most 20 results and save by id only after confirmation', async () => {
  const { api, call, createSession, model } = await setup([
    { tool: 'stats_list', args: { mine: true, saved: true, method: 'collocations' } },
    { tool: 'stats_save', args: { stat_id: 'stat-saved', name: ' water 搭配 ' } }, { text: '请确认。' }, { text: '已保存。' },
  ]);
  const { id } = await createSession();
  await (await call('POST', '/agent/sessions/' + id + '/messages', { content: '把我的搭配另存为 water 搭配' })).text();
  assert.ok(api.requests.some(r => r.path === `/projects/${PROJECT}/stats?mine=1&saved=1&method=collocations&page_size=20`));
  const listed = JSON.parse(model.requests[1].body.messages.find((m: any) => m.role === 'tool').content);
  assert.equal(listed.items.length, 20);
  assert.equal(listed.total, 23);
  assert.deepEqual(listed.items[0], { stat_id: 'stat-saved', method: 'collocations', name: '搭配', scope: { corpus_id: CORPUS },
    created_at: '2026-12-13T01:00:00Z', summary: '左5右5　820 个搭配词', outdated: false });
  assert.deepEqual(listed.items[1], { ...listed.items[0], stat_id: 'stat-old', outdated: true, summary: '搭配结果已过时，请重算' });
  assert.equal((await pending(call, id))[0].confirm.title, '保存为「water 搭配」');
  assert.ok(!api.requests.some(r => r.method === 'PATCH'));
  const done = await confirmAll(call, id);
  assert.deepEqual(api.requests.filter(r => r.method === 'PATCH').map(r => [r.path, r.body]), [['/stats/stat-saved', { name: 'water 搭配' }]]);
  assert.deepEqual(done.find(e => e.event === 'tool_result')!.data.result_ref, { kind: 'stat', id: 'stat-saved' });
  assert.equal(confirmedResults(model, 3)[0].summary, listed.items[0].summary);
});

test('P15-C review: current sort reaches the model and invalid orders stay out', async () => {
  const { model, call, createSession } = await setup([{ text: '原文顺序。' }]);
  const session = await createSession();
  const scope = { corpus_id: CORPUS };
  const search = { definition: { query: 'water', scope }, search_id: 'r', index_version: 'v', sort: 'position', sort_mode: 'alpha', seed: null };
  const send = (sort: string) => call('POST', `/agent/sessions/${session.id}/messages`, {
    content: '按什么顺序', context: { page: 'search', label: '语料', scope, search: { ...search, sort } },
  });
  assert.equal((await send('bad')).status, 422);
  const response = await send('position');
  assert.equal(response.status, 200);
  await response.text();
  assert.ok(JSON.stringify(model.requests[0].body.messages).includes(JSON.stringify(JSON.stringify(search)).slice(1, -1)));
});

test('P21: word overview and sampled search pass through message validation', async () => {
  const { model, call, createSession } = await setup([{ text: '概览。' }, { text: '抽样。' }]);
  const session = await createSession();
  const scope = { corpus_id: CORPUS };
  const search = { definition: { query: 'water', scope }, search_id: 'r', index_version: 'v', sort: 'random', seed: 3 };
  const send = (context: object) => call('POST', `/agent/sessions/${session.id}/messages`, {
    content: '看看这个词', context: { label: '英文维基', scope, ...context },
  });
  assert.equal((await send({ page: 'search', search: { ...search, sample: { size: 501 } } })).status, 422);
  assert.equal((await send({ page: 'word', word: 1 })).status, 422);
  for (const context of [{ page: 'word', word: 'water' }, { page: 'search', search: { ...search, sample: { size: 100, seed: 42 } } }]) {
    const r = await send(context);
    assert.equal(r.status, 200);
    await r.text();
  }
  assert.match(JSON.stringify(model.requests[0].body.messages), /一词概览.*词：water/);
  assert.match(JSON.stringify(model.requests[1].body.messages), /抽样 100 条 · 种子 42/);
});
