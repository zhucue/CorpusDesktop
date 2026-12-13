/**
 * PgStore against a real PostgreSQL. Runs only with AGENT_TEST_DATABASE_URL; uses a
 * throwaway schema whose agent tables mirror migration 0002. The error marker is also
 * checked with a driver stub, so it runs without a database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { Runner } from '../src/runner.ts';
import { createApp } from '../src/server.ts';
import { PgStore } from '../src/store.ts';
import type { Message, ToolCall } from '../src/types.ts';
import { COOKIE, PROJECT, USER, fakeApi, testConfig } from './fixtures.ts';

const url = process.env.AGENT_TEST_DATABASE_URL?.replace(/^postgres(ql)?\+\w+:/, 'postgresql:');

test('PgStore keeps a failed run’s error as a parts marker and strips it on read (driver stub, no database)', async () => {
  const store = new PgStore('postgresql://unused@127.0.0.1:1/unused');
  await store.close();
  let row: any = null;
  (store as any).pool = {
    query: async (sql: string, values: any[]) => {
      if (!sql.trimStart().startsWith('UPDATE agent_messages')) return { rows: [row] };
      const [id, content, parts, toolCalls, duration] = values;
      row = { id, role: 'assistant', content, parts: JSON.parse(parts), tool_calls: JSON.parse(toolCalls), created_at: '2026-12-06T00:00:00Z', duration_ms: duration };
      return { rows: [] };
    },
  };
  const error = { code: 'MODEL_CONTENT_REJECTED', message: '模型服务的内容审核拒绝了这次请求' };
  await store.updateMessage('m1', { content: '我先检索。', parts: [{ type: 'text', text: '我先检索。' }], tool_calls: [], duration_ms: 900, error });
  assert.equal(row.content, '我先检索。');
  assert.deepEqual(row.parts, [{ type: 'text', text: '我先检索。' }, { type: 'error', error }]);
  const [message] = await store.listMessages('s1');
  assert.deepEqual(message.error, error);
  assert.deepEqual(message.parts, [{ type: 'text', text: '我先检索。' }]);
  assert.equal(message.content, '我先检索。');
  assert.equal(message.stopped, undefined);
});

type Db = { store: PgStore; admin: pg.Client; user: string; project: string };

/** Runs `body` on a PgStore over a throwaway schema (agent tables as in migration 0002), dropped afterwards. */
async function withSchema(body: (db: Db) => Promise<void>) {
  const schema = `agent_store_test_${randomUUID().slice(0, 8)}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`SET search_path TO ${schema}`);
  await admin.query(`
    CREATE TABLE users (id uuid PRIMARY KEY);
    CREATE TABLE projects (id uuid PRIMARY KEY, deleted_at timestamptz);
    -- contracts/p9.md §一 (migration 0010)
    CREATE TABLE llm_usage (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      user_id uuid REFERENCES users(id) ON DELETE SET NULL, project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
      source text NOT NULL, model text, prompt_tokens integer, completion_tokens integer, total_tokens integer,
      job_id uuid, session_id text);
    CREATE TABLE agent_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title text NOT NULL DEFAULT '', scope jsonb, state text NOT NULL DEFAULT 'idle'
        CONSTRAINT ck_agent_session_state CHECK (state IN ('idle', 'running')),
      pi_session_path text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE agent_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id uuid NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
      role text NOT NULL CONSTRAINT ck_agent_message_role CHECK (role IN ('user', 'assistant')),
      content text NOT NULL DEFAULT '', parts jsonb NOT NULL DEFAULT '[]', tool_calls jsonb NOT NULL DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), duration_ms integer);`);
  const user = randomUUID();
  const project = randomUUID();
  await admin.query('INSERT INTO users VALUES ($1)', [user]);
  await admin.query('INSERT INTO projects VALUES ($1)', [project]);
  const separator = url!.includes('?') ? '&' : '?';
  const store = new PgStore(`${url}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`);
  try {
    await body({ store, admin, user, project });
  } finally {
    await store.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
}

const skip = !url && 'AGENT_TEST_DATABASE_URL not set';

test('PgStore session and message round trip, llm_usage rows and month total, deleted projects', { skip }, () => withSchema(async ({ store, admin, user, project }) => {
  const id = randomUUID();
  const created = await store.createSession({ id, project_id: project, owner_id: user, title: '', scope: null, state: 'idle', pi_session_path: `/data/sessions/${id}` });
  assert.equal(created.scope, null);
  assert.equal(created.message_count, 0);
  assert.match(created.created_at, /^\d{4}-\d\d-\d\dT/);

  await store.updateSession(id, { title: '搭配', scope: { corpus_id: project }, state: 'running' });
  const now = Date.now();
  const context = { page: 'search' as const, label: 'UD 中文', search: { definition: { scope: { corpus_id: project }, query: '翻译/v' }, search_id: 's1', index_version: 'v1' }, hit_ids: ['d:1-2'], scope: { corpus_id: project } };
  await store.insertMessage(id, { id: randomUUID(), role: 'user', content: '你好', parts: [{ type: 'text', text: '你好' }], tool_calls: [], created_at: new Date(now).toISOString(), context });
  const assistantId = randomUUID();
  await store.insertMessage(id, { id: assistantId, role: 'assistant', content: '', parts: [], tool_calls: [], created_at: new Date(now + 1).toISOString() });
  await store.updateMessage(assistantId, {
    content: '结果', parts: [{ type: 'text', text: '结果' }, { type: 'ui', lang: 'root = Callout("info", "x")' }],
    tool_calls: [{ id: 'c1', name: 'corpus.search', args: { query: 'x' }, state: 'succeeded', result_summary: '命中 1', duration_ms: 5 }],
    duration_ms: 42, stopped: true,
  });

  const [session] = await store.listSessions(project, user);
  assert.equal(session.title, '搭配');
  assert.deepEqual(session.scope, { corpus_id: project });
  assert.equal(session.state, 'running');
  assert.equal(session.message_count, 2);
  const messages = await store.listMessages(id);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant']);
  assert.equal(messages[1].parts[1].type, 'ui');
  assert.equal(messages[1].tool_calls[0].name, 'corpus.search');
  assert.equal(messages[1].duration_ms, 42);
  // the stopped marker round-trips through parts and is not shown as a part
  assert.equal(messages[1].stopped, true);
  assert.equal(messages[1].parts.length, 2);
  assert.equal(messages[0].stopped, undefined);
  // the page context round-trips the same way, kept out of the displayed parts
  assert.deepEqual(messages[0].context, context);
  assert.deepEqual(messages[0].parts, [{ type: 'text', text: '你好' }]);
  assert.equal(messages[1].context, undefined);
  assert.equal(messages[1].error, undefined);

  // a failed run keeps its error the same way; content and the displayed parts are unchanged
  const failure = { code: 'MODEL_CONTENT_REJECTED', message: '模型服务的内容审核拒绝了这次请求' };
  await store.updateMessage(assistantId, { content: '结果', parts: [{ type: 'text', text: '结果' }], tool_calls: [], duration_ms: 42, error: failure });
  const failed = (await store.listMessages(id))[1];
  assert.deepEqual(failed.error, failure);
  assert.equal(failed.stopped, undefined);
  assert.equal(failed.content, '结果');
  assert.deepEqual(failed.parts, [{ type: 'text', text: '结果' }]);
  const { rows: [stored] } = await admin.query('SELECT content, parts FROM agent_messages WHERE id = $1', [assistantId]);
  assert.equal(stored.content, '结果');
  assert.deepEqual(stored.parts, [{ type: 'text', text: '结果' }, { type: 'error', error: failure }]);

  // llm_usage rows and the month total; last month's row does not count
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const row = { user_id: user, project_id: project, session_id: id, model: 'fake-model' } as const;
  await store.recordUsage({ ...row, source: 'agent', prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
  await store.recordUsage({ ...row, source: 'agent:estimated', prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 });
  await admin.query(`INSERT INTO llm_usage (created_at, user_id, source, total_tokens) VALUES ($1, $2, 'agent', 1000)`,
    [new Date(monthStart.getTime() - 3600e3), user]);
  assert.equal(await store.monthlyTokens(user, monthStart), 165);
  assert.equal(await store.monthlyTokens(randomUUID(), monthStart), 0);
  const { rows: usage } = await admin.query(`SELECT source, session_id, project_id, model, prompt_tokens FROM llm_usage WHERE session_id = $1 ORDER BY id`, [id]);
  assert.deepEqual(usage, [
    { source: 'agent', session_id: id, project_id: project, model: 'fake-model', prompt_tokens: 100 },
    { source: 'agent:estimated', session_id: id, project_id: project, model: 'fake-model', prompt_tokens: 40 },
  ]);

  // a soft-deleted project lists no sessions
  await admin.query('UPDATE projects SET deleted_at = now() WHERE id = $1', [project]);
  assert.deepEqual(await store.listSessions(project, user), []);
  await admin.query('UPDATE projects SET deleted_at = NULL WHERE id = $1', [project]);

  await store.resetRunning();
  assert.equal((await store.getSession(id))!.state, 'idle');
  await store.deleteMessage(assistantId);
  assert.equal((await store.getSession(id))!.message_count, 1);
  await store.deleteSession(id);
  assert.equal(await store.getSession(id), null);
}));

test('PgStore.beginTurn writes a turn all or nothing', { skip }, () => withSchema(async ({ store, user, project }) => {
  const id = randomUUID();
  await store.createSession({ id, project_id: project, owner_id: user, title: '', scope: null, state: 'idle', pi_session_path: '' });
  const at = Date.now();
  const message = (role: 'user' | 'assistant', text: string, offset: number, tool_calls: ToolCall[] = []): Message => ({
    id: randomUUID(), role, content: text, parts: text ? [{ type: 'text', text }] : [], tool_calls, created_at: new Date(at + offset).toISOString(),
  });
  const proposal: ToolCall = { id: 'c1', name: 'evidence.add', args: {}, state: 'needs_confirmation', result_summary: '', duration_ms: 0 };
  const q1 = message('user', '你好', 0);
  const a1 = message('assistant', '要加入证据篮吗？', 1, [proposal]);
  await store.beginTurn(id, { remove: [], insert: [q1, a1], title: '你好' });
  const stored = () => store.listMessages(id);
  const original = await stored();
  assert.deepEqual(original.map(m => m.id), [q1.id, a1.id]);
  // the session is marked running (and titled) in the same transaction
  assert.deepEqual(await store.getSession(id).then(s => [s!.state, s!.title]), ['running', '你好']);
  await store.updateSession(id, { state: 'idle' }); // the run ended

  // the reply row fails (here: a role the table refuses) after the question row went in
  const q2 = message('user', '你好', 2);
  const refused = { ...message('assistant', '', 3), role: 'bot' } as unknown as Message;
  // regenerate: the old turn stays, the new question is not kept
  await assert.rejects(store.beginTurn(id, { remove: [q1.id, a1.id], insert: [q2, refused] }), /ck_agent_message_role/);
  assert.deepEqual(await stored(), original);
  // confirm: the answered card keeps its open state
  const answered = { ...original[1], tool_calls: [{ ...proposal, state: 'confirmed' as const, result_summary: '已确认执行' }] };
  await assert.rejects(store.beginTurn(id, { remove: [], update: answered, insert: [refused] }), /ck_agent_message_role/);
  assert.deepEqual(await stored(), original);
  // nor is the session marked running
  assert.equal((await store.getSession(id))!.state, 'idle');

  // valid rows go through on the same pool after the rollbacks
  const a2 = message('assistant', '', 3);
  await store.beginTurn(id, { remove: [], update: answered, insert: [a2] });
  const confirmed = await stored();
  assert.deepEqual(confirmed.map(m => m.id), [q1.id, a1.id, a2.id]);
  assert.equal(confirmed[1].tool_calls[0].state, 'confirmed');
  await store.beginTurn(id, { remove: [q1.id, a1.id, a2.id], insert: [q2, message('assistant', '', 4)] });
  assert.deepEqual((await stored()).map(m => m.role), ['user', 'assistant']);
  assert.equal((await stored())[0].id, q2.id);

  // a conversation started with its first question: the session row goes in with the turn, or not at all
  const fresh = { id: randomUUID(), project_id: project, owner_id: user, title: '', scope: null, state: 'idle' as const, pi_session_path: '' };
  await assert.rejects(store.beginTurn(fresh.id, { create: fresh, remove: [], insert: [message('user', '第一问', 5), refused], title: '第一问' }), /ck_agent_message_role/);
  assert.equal(await store.getSession(fresh.id), null);
  const created = await store.beginTurn(fresh.id, { create: fresh, remove: [], insert: [message('user', '第一问', 5), message('assistant', '', 6)], title: '第一问' });
  assert.deepEqual([created.id, created.state, created.title, created.message_count], [fresh.id, 'running', '第一问', 2]);
  assert.deepEqual((await store.listMessages(fresh.id)).map(m => m.content), ['第一问', '']);
}));

test('an INTERNAL error stored by the previous version reads with the fixed text, in the detail and the demo snapshot', { skip }, () => withSchema(async ({ store, admin }) => {
  await admin.query('INSERT INTO users VALUES ($1)', [USER.id]);
  await admin.query('INSERT INTO projects VALUES ($1)', [PROJECT]);
  const id = randomUUID();
  await store.createSession({ id, project_id: PROJECT, owner_id: USER.id, title: '旧对话', scope: null, state: 'idle', pi_session_path: '' });
  // rows as the previous version wrote them: the exception text in the INTERNAL marker
  const leaked = { code: 'INTERNAL', message: "EACCES: permission denied, mkdir '/srv/corpus/agent/sessions/x'" };
  const timeout = { code: 'MODEL_TIMEOUT', message: '模型服务响应超时，请稍后重试' };
  await admin.query(
    `INSERT INTO agent_messages (session_id, role, content, parts, created_at) VALUES
       ($1, 'user', '你好', '[{"type": "text", "text": "你好"}]', now() - interval '3 seconds'),
       ($1, 'assistant', '', $2::jsonb, now() - interval '2 seconds'),
       ($1, 'user', '再试', '[{"type": "text", "text": "再试"}]', now() - interval '1 second'),
       ($1, 'assistant', '', $3::jsonb, now())`,
    [id, JSON.stringify([{ type: 'error', error: leaked }]), JSON.stringify([{ type: 'error', error: timeout }])],
  );
  const internal = { code: 'INTERNAL', message: '服务内部错误' };
  const messages = await store.listMessages(id);
  assert.deepEqual(messages[1].error, internal);
  assert.deepEqual(messages[1].parts, []);
  assert.deepEqual(messages[3].error, timeout); // other codes read as stored
  // the row itself is left as it is
  const { rows } = await admin.query(`SELECT parts FROM agent_messages WHERE session_id = $1 AND role = 'assistant' ORDER BY created_at`, [id]);
  assert.deepEqual(rows[0].parts, [{ type: 'error', error: leaked }]);

  // the owner's detail and a demo visitor's snapshot
  const api = await fakeApi();
  const config = testConfig({ apiUrl: api.url });
  try {
    const app = createApp(config, store, new Runner(config, store, null));
    Object.assign(api.demo, { open: true, project_id: PROJECT, conversations: [{ id, title: '旧对话' }] });
    const reads: [string, Record<string, string>][] = [[`/agent/sessions/${id}`, { cookie: COOKIE }], [`/agent/demo/sessions/${id}`, {}]];
    for (const [path, headers] of reads) {
      const response = await app.request(path, { headers });
      assert.equal(response.status, 200, path);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text).messages[1].error, internal, path);
      assert.ok(!text.includes('/srv/corpus') && !text.includes('EACCES'), text);
    }
  } finally {
    await api.close();
    await rm(config.dataDir, { recursive: true, force: true });
  }
}));

test('P16: PgStore preserves an explicit null and a concrete scope without exposing markers', { skip }, () => withSchema(async ({ store, user, project }) => {
  const id = randomUUID();
  await store.createSession({ id, project_id: project, owner_id: user, title: '', scope: null, state: 'idle', pi_session_path: '' });
  for (const scope of [null, { subcorpus_id: project }]) {
    const message: Message = { id: randomUUID(), role: 'assistant', content: '', parts: [], tool_calls: [], scope, created_at: new Date().toISOString() };
    await store.insertMessage(id, message);
    await store.updateMessage(message.id, message);
    const stored = (await store.listMessages(id)).find(m => m.id === message.id)!;
    assert.deepEqual(stored.scope, scope);
    assert.deepEqual(stored.parts, []);
  }
}));
