import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createParser } from '@openuidev/lang-core';
import { library } from '../src/components.ts';
import { Value } from 'typebox/value';
import type { ApiClient } from '../src/api.ts';
import { describeContext } from '../src/prompt.ts';
import { conditionText, SearchRefArg, type SearchDefinition } from '../src/search.ts';
import { runConfirmed, toolSpecs } from '../src/tools.ts';

const fixture = JSON.parse(readFileSync(new URL('../../../tests/fixtures/p15/searches.json', import.meta.url), 'utf8'));
const examples: { name: string; definition: SearchDefinition; hits: number; conditions: string }[] = fixture.searches;

for (const { name, definition, hits, conditions } of examples) {
  test('P15-A: the original definition and counts survive ' + name, async () => {
    // The API resolves the default sentence boundary for an aligned search.
    const frozen = definition.aligned ? { ...definition, no_cross: true } : definition;
    const search = { definition: frozen, search_id: 'search-1', index_version: 'v1' };
    const counts = { hits, sentences: 1, documents: 1, complete: true };
    const calls: { path: string; body: any }[] = [];
    const api = {
      async get(path: string) {
        if (path.startsWith('/label-sets')) return { items: [{ id: 'ls', name: '偏误' }] };
        if (path.startsWith('/layers/')) return fixture.layers[path.slice(8)];
        return { name: '页面范围' };
      },
      post(path: string, body: any) {
        calls.push({ path, body });
        if (path === '/search') return { ...search, counts, items: [] };
        if (path.endsWith('/samples')) return { layer_id: 'layer', sampled: 1, total: hits };
        if (path.endsWith('/evidence')) return { id: 'e1', ref: { search: { definition: frozen, counts } } };
        if (path.endsWith('/method-appendix')) return { markdown: '命中 ' + hits + ' 次' };
        throw new Error(path);
      },
    } as unknown as ApiClient;
    const ctx = { api, projectId: 'p', scope: { corpus_id: 'other' }, jobWaitMs: 10, jobPollMs: 1 };
    const specs = toolSpecs(ctx);
    async function run(name: string, args: any, path: string) {
      const tool = specs.find(t => t.name === name)!;
      assert.ok(Value.Check(tool.parameters, args), name);
      if (tool.confirm) {
        const { lines } = await tool.confirm(args, undefined);
        assert.ok(lines.includes('查询式：' + definition.query));
        assert.ok(lines.includes('范围：页面范围'));
        if (conditions) assert.ok(lines.includes(conditions), JSON.stringify(lines));
      }
      const output = await runConfirmed(ctx, name, args);
      assert.equal(calls.at(-1)!.path, path);
      return output.data as any;
    }
    const found = await run('corpus.search', definition, '/search');
    assert.deepEqual(calls.at(-1)!.body, { ...definition, page_size: 20 });
    const ref = { definition: found.definition, search_id: found.search_id, index_version: found.index_version };
    assert.deepEqual(ref, search);
    assert.equal(found.counts.hits, hits);
    const sample = await run('sample.create', { search: ref, n: 1, layer_name: '样本', label_set_id: 'ls' }, '/projects/p/samples');
    assert.deepEqual(calls.at(-1)!.body, { search, n: 1, layer: { name: '样本', label_set_id: 'ls' } });
    assert.equal(sample.total, hits);
    if (name !== 'cross') {
      const evidence = await run('evidence.add', { kind: 'hit', ref: { search: ref, hit_id: 'hit' }, text: '例句', source: '出处' }, '/projects/p/evidence');
      assert.deepEqual(calls.at(-1)!.body.ref.search, search);
      assert.equal(evidence.search.counts.hits, hits);
    }
    const appendix = await run('methods.appendix', { searches: [ref] }, '/projects/p/method-appendix');
    assert.deepEqual(calls.at(-1)!.body.searches, [search]);
    assert.equal(appendix.markdown, '命中 ' + hits + ' 次');
  });
}

test('P15-A: the page carries all search conditions and a reusable reference', () => {
  const definition = {
    scope: { corpus_id: 'a', filter: { year: [2000] }, position: { bin: 1, bins: 10 } },
    query: 'The', no_cross: true, case_sensitive: true, script_variants: true,
    collocate: { word: 'Cat', pos: 'n', window_left: 0, window_right: 1 },
  };
  const search = { definition, search_id: 's', index_version: 'v' };
  const line = describeContext({ page: 'search', label: '筛选', scope: definition.scope, search });
  assert.ok(line.includes(JSON.stringify(search)));
  assert.equal(conditionText(definition), '区分大小写 · 不跨句、不跨标点 · 简繁通查 · 搭配词「Cat/n」· 左 0 — 右 1 · 文档位置 10–20%');
  assert.ok(Value.Check(SearchRefArg, search));
  for (const field of Object.keys(search)) {
    assert.equal(Value.Check(SearchRefArg, { ...search, [field]: undefined }), false);
  }
  assert.equal(Value.Check(SearchRefArg, { ...search, definition: { ...definition, sort: 'random' } }), false);
});

for (const [method, card] of [['translations', 'TranslationTable'], ['breakdown', 'BreakdownTable']]) {
  test('P15-A: ' + method + ' preserves both boundary settings in tools and cards', async () => {
    const api = {
      post: () => ({ state: 'succeeded', result: { stat_id: 'id' } }),
      get: () => ({
        method, row_count: 2,
        rows: [false, true].map(search_no_cross => ({ search_query: 'the cat', search_no_cross, values: {} })),
      }),
    } as unknown as ApiClient;
    const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 10, jobPollMs: 1 };
    const result = await runConfirmed(ctx, 'stats.' + method, { query: 'the cat' });
    assert.deepEqual((result.data as any).rows.map((r: any) => r.search_no_cross), [false, true]);
    const parser = createParser(library.toJSONSchema());
    const row = method === 'translations' ? 'item:"喜欢",cooc:1,pct:50,score:0.7' : 'item:"the cat",hits:2,pct:100,per_million:10';
    const root = parser.parse('root = ' + card + '("id","the cat","' + (method === 'translations' ? 'dice' : 'lemma') + '",[{' + row + ',search_no_cross:false}])').root as any;
    assert.equal(root.props.rows[0].search_no_cross, false);
  });
}
