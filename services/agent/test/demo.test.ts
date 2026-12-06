/** Demo visitor and demo conversations (contracts/p12.md §一.4). */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { after, test } from 'node:test';
import { Runner } from '../src/runner.ts';
import { createApp } from '../src/server.ts';
import { COOKIE, MemoryStore, ORIGIN, PROJECT, fakeApi, testConfig } from './fixtures.ts';

const ADMIN = '66666666-6666-4666-8666-666666666666';
const OTHER_PROJECT = '55555555-5555-4555-8555-555555555555';

const closers: (() => Promise<void>)[] = [];
after(async () => { for (const close of closers) await close(); });

async function setup() {
  const api = await fakeApi();
  closers.push(api.close);
  const config = testConfig({ apiUrl: api.url });
  closers.push(() => rm(config.dataDir, { recursive: true, force: true }));
  const store = new MemoryStore();
  const runner = new Runner(config, store, null);
  const app = createApp(config, store, runner);
  const call = (method: string, path: string, body?: unknown, cookie = true) => app.request(path, {
    method, headers: { ...(cookie ? { cookie: COOKIE } : {}), origin: ORIGIN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const session = (id: string, projectId: string, title: string) =>
    store.createSession({ id, project_id: projectId, owner_id: ADMIN, title, scope: null, state: 'idle', pi_session_path: '' });
  const chosen = await session('77777777-7777-4777-8777-777777777777', PROJECT, '演示');
  const hidden = await session('88888888-8888-4888-8888-888888888888', PROJECT, '没选');
  const elsewhere = await session('99999999-9999-4999-8999-999999999999', OTHER_PROJECT, '别处');
  await store.insertMessage(chosen.id, {
    id: 'm1', role: 'assistant', content: 'hi', parts: [{ type: 'text', text: 'hi' }], created_at: new Date().toISOString(),
    tool_calls: [{ id: 't1', name: 'corpus.search', args: {}, state: 'running', result_summary: '', duration_ms: 0 }],
  });
  Object.assign(api.demo, { open: true, project_id: PROJECT, conversations: [{ id: chosen.id, title: '演示' }, { id: elsewhere.id, title: '别处' }] });
  return { api, call, store, runner, chosen, hidden, elsewhere };
}

test('the demo visitor gets 403 DEMO_READ_ONLY from every non-GET session route; GET routes answer', async () => {
  const { api, call, chosen } = await setup();
  api.me.is_demo = true;
  const routes: [string, string, unknown?][] = [
    ['POST', '/agent/sessions', { project_id: PROJECT, scope: null }],
    ['PATCH', `/agent/sessions/${chosen.id}`, { title: 'x' }],
    ['DELETE', `/agent/sessions/${chosen.id}`],
    ['POST', `/agent/sessions/${chosen.id}/messages`, { content: '你好' }],
    ['POST', `/agent/sessions/${chosen.id}/cancel`],
    ['POST', `/agent/sessions/${chosen.id}/confirm`, { tool_call_ids: ['x'], action: 'decline' }],
  ];
  for (const [method, path, body] of routes) {
    const response = await call(method, path, body);
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.deepEqual(((await response.json()) as any).error, { code: 'DEMO_READ_ONLY', message: '示例项目只能浏览和检索' });
  }
  const list = await call('GET', `/agent/sessions?project_id=${PROJECT}`);
  assert.equal(list.status, 200);
  assert.equal(((await list.json()) as any).total, 0); // the visitor owns no session
  assert.equal((await call('GET', `/agent/sessions/${chosen.id}`)).status, 404); // not the visitor's own
  assert.ok(!api.requests.some(r => r.path === '/auth/agent-token'));
});

test('GET /agent/demo/sessions/:id serves the chosen conversations of the open demo, without a cookie', async () => {
  const { api, call, chosen, hidden, elsewhere } = await setup();
  const before = api.requests.length;
  const ok = await call('GET', `/agent/demo/sessions/${chosen.id.toUpperCase()}`, undefined, false);
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as any;
  assert.equal(body.id, chosen.id);
  assert.equal(body.title, '演示');
  assert.equal(body.state, 'idle');
  assert.equal(body.pi_session_path, undefined);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].tool_calls[0].state, 'cancelled'); // same view as GET /agent/sessions/:id
  assert.deepEqual(api.requests.slice(before).map(r => [r.path, r.headers.cookie]), [['/demo', undefined]]);
  // not chosen; chosen but outside the demo project; not an id
  for (const id of [hidden.id, elsewhere.id, 'not-a-uuid']) {
    const response = await call('GET', `/agent/demo/sessions/${id}`, undefined, false);
    assert.equal(response.status, 404, id);
    assert.equal(((await response.json()) as any).error.code, 'NOT_FOUND');
  }
  api.demo.open = false;
  assert.equal((await call('GET', `/agent/demo/sessions/${chosen.id}`, undefined, false)).status, 404);
});

test('a demo conversation that is running shows as a cancelled snapshot', async () => {
  const { call, runner, chosen } = await setup();
  assert.equal(runner.reserve(chosen.id, ADMIN), 'ok'); // the admin's run is in progress
  const body = (await (await call('GET', `/agent/demo/sessions/${chosen.id}`, undefined, false)).json()) as any;
  assert.equal(body.state, 'cancelled');
  assert.deepEqual(body.messages[0].tool_calls.map((t: any) => t.state), ['cancelled']);
  runner.release(chosen.id);
  const after = (await (await call('GET', `/agent/demo/sessions/${chosen.id}`, undefined, false)).json()) as any;
  assert.equal(after.state, 'idle');
});

test('the demo snapshot reads the run state once: a run starting or ending while it reads never shows as running', async () => {
  const { call, store, runner, chosen } = await setup();
  const listMessages = store.listMessages.bind(store);
  for (const [before, switchTo] of [[false, true], [true, false]] as const) {
    if (before) runner.reserve(chosen.id, ADMIN);
    store.listMessages = async (id: string) => {
      const messages = await listMessages(id);
      if (switchTo) runner.reserve(chosen.id, ADMIN); else runner.release(chosen.id); // the admin's run starts or ends
      return messages;
    };
    const body = (await (await call('GET', `/agent/demo/sessions/${chosen.id}`, undefined, false)).json()) as any;
    assert.notEqual(body.state, 'running', `running before: ${before}`);
    assert.equal(body.state, switchTo ? 'cancelled' : 'idle');
    assert.deepEqual(body.messages[0].tool_calls.map((t: any) => t.state), ['cancelled']);
    runner.release(chosen.id);
  }
});
