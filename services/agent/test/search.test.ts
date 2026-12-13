import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createParser } from '@openuidev/lang-core';
import { library } from '../src/components.ts';
import { Value } from 'typebox/value';
import type { ApiClient } from '../src/api.ts';
import { describeContext } from '../src/prompt.ts';
import { conditionText, filterText, SearchRefArg, type SearchDefinition } from '../src/search.ts';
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
        if (path.includes('/documents/')) return { title: 'en' };
        if (path.startsWith('/stats/')) return { method: 'breakdown', rows: [] };
        if (path.startsWith('/label-sets')) return { items: [{ id: 'ls', name: '偏误' }] };
        if (path.startsWith('/layers/')) return fixture.layers[path.slice(8)];
        return { name: '页面范围' };
      },
      post(path: string, body: any) {
        calls.push({ path, body: JSON.parse(JSON.stringify(body)) });
        if (path.startsWith('/stats/')) return { state: 'succeeded', result: { stat_id: 'stat' } };
        if (path.endsWith('/queries')) return { id: 'query', ...body };
        if (path === '/search/parse') return { no_cross_default: frozen.no_cross ?? false };
        if (path === '/search') return { ...search, counts, items: [] };
        if (path.endsWith('/samples')) return { layer_id: 'layer', sampled: 1, total: hits };
        if (path.endsWith('/excerpts/preview')) return { sentence: 'Language shapes thought.' };
        if (path.endsWith('/excerpts')) return { id: 'e1', ref: { search: { definition: frozen, counts } } };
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
        if (name === 'excerpts.add') assert.equal(lines[0], 'Language shapes thought.');
        if (conditions) assert.ok(lines.includes(conditions), JSON.stringify(lines));
      }
      const output = await runConfirmed(ctx, name, args);
      assert.equal(calls.at(-1)!.path, path);
      return output.data as any;
    }
    const stat = { definition, index_version: 'v1' };
    for (const method of ['distribution', 'breakdown', 'translations', 'collocations']) {
      await run('stats.' + method, { search: stat }, '/stats/' + method);
      assert.deepEqual(calls.at(-1)!.body, { search: stat });
    }
    const items = [{ label: '原查询', search: stat }, { label: '同范围', search: { definition } }];
    await run('stats.compare', { items, test: 'groups' }, '/stats/compare');
    assert.deepEqual(calls.at(-1)!.body, { items, test: 'groups' });
    const saved = { name, definition, sort: 'random', seed: 42 };
    await run('queries.save', saved, '/projects/p/queries');
    assert.deepEqual(calls.at(-1)!.body, saved);
    if (definition.aligned) assert.equal('no_cross' in calls.at(-1)!.body.definition, false);
    const { position, ...scope } = definition.scope;
    const tidy = { scope, searches: [stat], format: 'csv' };
    await runConfirmed(ctx, 'export.tidy', tidy);
    assert.deepEqual(calls.at(-1)!.body, { ...tidy, project_id: 'p' });
    const found = await run('corpus.search', definition, '/search');
    assert.deepEqual(calls.at(-1)!.body, { ...definition, page_size: 20 });
    const ref = { definition: found.definition, search_id: found.search_id, index_version: found.index_version };
    assert.deepEqual(ref, search);
    assert.equal(found.counts.hits, hits);
    const sample = await run('sample.create', { search: ref, n: 1, layer_name: '样本', label_set_id: 'ls' }, '/projects/p/samples');
    assert.deepEqual(calls.at(-1)!.body, { search, n: 1, layer: { name: '样本', label_set_id: 'ls' } });
    assert.equal(sample.total, hits);
    if (name !== 'cross') {
      const excerpts = await run('excerpts.add', { kind: 'example', ref: { search: ref, hit_id: 'hit' } }, '/projects/p/excerpts');
      assert.deepEqual(calls.at(-1)!.body.ref.search, search);
      assert.equal(excerpts.search.counts.hits, hits);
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
  assert.equal(conditionText(definition), '区分大小写 · 不跨句、不跨标点 · 简繁通查 · 右 1–1 含 Cat/n · 文档位置 10–20%');
  assert.ok(Value.Check(SearchRefArg, search));
  for (const field of Object.keys(search)) {
    assert.equal(Value.Check(SearchRefArg, { ...search, [field]: undefined }), false);
  }
  assert.equal(Value.Check(SearchRefArg, { ...search, definition: { ...definition, sort: 'random' } }), false);
});

for (const [method, card] of [['translations', 'TranslationTable'], ['breakdown', 'BreakdownTable']]) {
  test('P15-B: ' + method + ' preserves both boundary settings and links cards by key', async () => {
    const api = {
      post: () => ({ state: 'succeeded', result: { stat_id: 'id' } }),
      get: () => ({
        method, row_count: 2,
        rows: [false, true].map(no_cross => ({ key: String(no_cross), search: { query: 'the cat', no_cross }, values: {} })),
      }),
    } as unknown as ApiClient;
    const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 10, jobPollMs: 1 };
    const result = await runConfirmed(ctx, 'stats.' + method, { search: { definition: { query: 'the cat' } } });
    assert.deepEqual((result.data as any).rows.map((r: any) => r.search.no_cross), [false, true]);
    const parser = createParser(library.toJSONSchema());
    const row = method === 'translations' ? 'item:"喜欢",cooc:1,pct:50,score:0.7' : 'item:"the cat",hits:2,pct:100,per_million:10';
    const root = parser.parse('root = ' + card + '("id","the cat","' + (method === 'translations' ? 'dice' : 'lemma') + '",[{' + row + ',key:"false"}])').root as any;
    assert.equal(root.props.rows[0].key, 'false');
  });
}

test('P15-B: only search definitions can declare search parameters', () => {
  const specs = toolSpecs({ api: null as never, projectId: 'p', scope: null, jobPollMs: 0, jobWaitMs: 0 });
  const reserved = new Set(['query', 'queries', 'node', 'match', 'no_cross', 'script_variants', 'aligned', 'collocate', 'search_query']);
  const violations: string[] = [];
  function walk(schema: any, path: string) {
    if (!schema || typeof schema !== 'object') return;
    if (schema.properties?.definition) {
      const d = schema.properties.definition;
      // Both fresh queries and pinned search references share all conditions.
      assert.deepEqual(d.properties, SearchRefArg.properties.definition.properties, path);
      assert.equal(d.additionalProperties, false, path);
    }
    for (const [k, child] of Object.entries(schema.properties ?? {})) {
      if (reserved.has(k)) violations.push(path + '.' + k);
      if (k !== 'definition') walk(child, path + '.' + k);
    }
    walk(schema.items, path + '[]');
    for (const branch of [...schema.anyOf ?? [], ...schema.oneOf ?? [], ...schema.allOf ?? []]) walk(branch, path);
  }
  for (const spec of specs) {
    // The search endpoint itself, and syntax parser.
    if (!['corpus.search', 'corpus.parse'].includes(spec.name)) walk(spec.parameters, spec.name);
  }
  assert.deepEqual(violations, []);
  walk({ items: { anyOf: [{ properties: { query: {} } }] } }, 'new');
  assert.deepEqual(violations, ['new[].query']);
});

test('P15-B: reject legacy fields and strip unrelated fields from statistic excerpts', async () => {
  const calls: any[] = [];
  const api = { post(path: string, body: any) { calls.push({ path, body }); return { id: 'e' }; } } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 0, jobPollMs: 0 };
  const specs = toolSpecs(ctx);
  const check = (name: string, args: any) => Value.Check(specs.find(t => t.name === name)!.parameters, args);
  const search = { definition: { query: 'example' } };
  for (const method of ['distribution', 'breakdown', 'translations', 'collocations']) {
    assert.ok(check('stats.' + method, { search }));
    for (const invalid of [{ scope: {} }, { case_sensitive: true }, { query: 'old' }, { node: 'x' }, { layers: {} }, { field: 'year' }, { aligned: {} }, { search: { ...search, search_id: 's' } }]) {
      assert.equal(check('stats.' + method, { search, ...invalid }), false);
    }
  }
  const items = [{ label: 'A', search }, { label: 'B', search }];
  const comparison = specs.find(t => t.name === 'stats.compare')!;
  assert.match(comparison.description, /原样转述 reason.*部分重叠.*不自行计算倍数/);
  assert.equal(check('stats.compare', { items, test: 'groups' }), true);
  assert.equal(check('stats.compare', { items, test: 'mann_whitney' }), false);
  assert.equal(check('export.tidy', { queries: ['x'], format: 'csv' }), false);
  assert.equal(check('queries.save', { name: 'a', query: 'x' }), false);
  const ref = { stat_id: 's', row_key: 'k' };
  const payload = { kind: 'table', title: '统计', stat_id: ref.stat_id, row_keys: [ref.row_key] };
  await runConfirmed(ctx, 'excerpts.add', { ...payload, ref: { ...ref, hit_id: 'wrong' } });
  assert.deepEqual(calls, [{ path: '/projects/p/excerpts', body: payload }]);
});

test('document distribution reports the actual order without sorting by hits', async () => {
  const rows = [
    { key: 'a', values: { hits: 3, dispersion: 0.8 } },
    { key: 'b', values: { hits: 9, dispersion: 0.4 } },
  ];
  const api = {
    post: () => ({ state: 'succeeded', result: { stat_id: 'd' } }),
    get: () => ({ method: 'distribution', params: { by: 'document' }, rows, row_count: 2 }),
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 10, jobPollMs: 1 };
  const result = await runConfirmed(ctx, 'stats.distribution', { search: { definition: { query: 'energy' } } });
  const data = result.data as any;
  assert.equal(data.params.sort, '按篇内离散度从高到低排序');
  assert.deepEqual(data.rows.map((r: any) => r.values.hits), [3, 9]);
});

test('keyword order is the result order for both specified items and likelihood', async () => {
  for (const sort of ['items', 'likelihood']) {
    const items = sort === 'items' ? ['z', 'a'] : undefined;
    const api = {
      post: () => ({ state: 'succeeded', result: { stat_id: 'kw' } }),
      get: () => ({ method: 'keywords', params: { sort, items, threshold: 'all' }, totals: {}, rows: [] }),
    } as unknown as ApiClient;
    const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 10, jobPollMs: 1 };
    const result = await runConfirmed(ctx, 'stats.keywords', { reference: { corpus_id: 'ref' }, items });
    assert.equal((result.data as any).params.sort, sort);
  }
});

test('P16: corpus.parse explains the server tokens, distinguishing POS, adjacency, distance and labels', async () => {
  const parse = async (query: string, entries: string[][]) => {
    const tokens = entries.map(([kind, text]) => ({ kind, text }));
    const api = { post: async () => ({ ok: true, tokens }) } as unknown as ApiClient;
    const tool = await runConfirmed({ api, projectId: 'p', scope: null, jobPollMs: 1, jobWaitMs: 1 }, 'corpus.parse', { query });
    assert.equal(tool.summary, (tool.data as any).meaning);
    return tool.summary;
  };
  assert.equal(await parse('翻译/v', [['word', '翻译/v']]), '「翻译」作动词');
  assert.equal(await parse('翻译 /v', [['word', '翻译'], ['pos', '/v']]), '「翻译」，紧接任意词作动词');
  assert.equal(await parse('make/VERB $1-3 decision', [['word', 'make/VERB'], ['gap', '$1-3'], ['word', 'decision']]),
    '「make」作动词，间隔 1 至 3 个词后接「decision」');
  assert.equal(await parse('语?|研究 $3 方法', [['word', '语?'], ['or', '|'], ['word', '研究'], ['gap', '$3'], ['word', '方法']]),
    '符合通配式「语?」的词或「研究」，间隔 0 至 3 个词后接「方法」');
  assert.equal(await parse('go[时态] +he', [['word', 'go'], ['span', '[时态]'], ['cond', '+'], ['word', 'he']]),
    '「go」且片段标签[时态]；同句含「he」');
  assert.equal(await parse('{lemma=go,pos=VERB}', [['attr', '{lemma=go,pos=VERB}']]), '词元为 go且作动词');
});

test('B114: explain zero differences, document relation and the test in Chinese', async () => {
  const totals = {
    comparison: { documents: 'same', ratio: 1.5, parallel: false },
    test: { method: 'wilcoxon', zeros: 4, v: 6, p: 0.1, n: 8, reason: null },
  };
  const api = {
    post: async () => ({ state: 'succeeded', result: { stat_id: 'one' } }),
    get: async () => ({ method: 'compare', totals, rows: [] }),
  } as unknown as ApiClient;
  const result = await runConfirmed({ api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 1, jobPollMs: 1 },
    'stats.compare', { items: ['a', 'b'].map(label => ({ label, search: { definition: { query: label } } })), test: 'groups' });
  const data = (result.data as any).totals;
  assert.doesNotMatch(JSON.stringify(data), /zeros|"same"|"wilcoxon"/);
  assert.match(JSON.stringify(data), /4 对差值为零/);
  assert.equal(data.comparison.documents, '同一批文档');
  assert.equal(data.test.method, 'Wilcoxon 符号秩检验');
  assert.deepEqual([data.comparison.ratio, data.test.v, data.test.p, data.test.n], [1.5, 6, 0.1, 8]);
});


test('P15-C: export and typed note references keep the complete search; only export uses the order', async () => {
  const scope = { corpus_id: 'c', filter: { year: 2020 } };
  const definition = { scope, query: 'energy', aligned: { op: '+', query: '能源' }, no_cross: false,
    collocate: { word: 'clean', window_left: 1, window_right: 0 } };
  const search = { definition, search_id: 's', index_version: 'v' };
  const order = { sort: 'random', sort_mode: 'freq', seed: 41 };
  const calls: any[] = [];
  const api = {
    get: async () => ({ name: '能源报道' }),
    post: async (path: string, body: any) => {
      calls.push([path, JSON.parse(JSON.stringify(body))]);
      if (path === '/search') return { ...search, counts: { hits: 3 }, seed: 41 };
      return { id: 'id' };
    },
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const tool = (name: string) => toolSpecs(ctx).find(t => t.name === name)!;
  const results: any = (await runConfirmed(ctx, 'corpus.search', { ...definition, sort: 'random' })).data;
  assert.deepEqual([results.sort, results.sort_mode, results.seed], ['random', 'freq', 41]);
  const exp = tool('export.create');
  const args = { target: 'search', format: 'xlsx', search, ...order };
  assert.ok(Value.Check(exp.parameters, args));
  assert.ok(!Value.Check(exp.parameters, { target: 'search', format: 'xlsx', ...definition }));
  assert.deepEqual(await exp.confirm!(args, undefined), { title: '导出检索结果（XLSX）',
    lines: ['查询式：energy', '译文含 能源 · 左 1–1 含 clean', '范围：能源报道（临时筛选：年份 2020）'] });
  await runConfirmed(ctx, 'export.create', args);
  assert.deepEqual(calls.at(-1), ['/search/export', { ...definition, ...order, format: 'xlsx', search_id: 's', project_id: 'p' }]);
  const note = { body: '笔记', refs: [{ kind: 'search', ref: { search } }, { kind: 'stat', ref: { stat_id: 'a', row_key: 'r' } },
    { kind: 'chunk', ref: { chunk_id: 13 } }, { kind: 'term', ref: { term_id: 't' } }, { kind: 'excerpt', ref: { excerpt_id: 'e' } }] };
  const kb = tool('kb.save');
  assert.ok(Value.Check(kb.parameters, note));
  for (const entry of note.refs) assert.ok(!Value.Check(kb.parameters, { ...note, refs: [{ ...entry, ref: { ...entry.ref, other: 1 } }] }));
  await runConfirmed(ctx, 'kb.save', note);
  assert.deepEqual(calls.slice(-5), note.refs.map(ref => ['/kb/documents/id/refs', { ...ref, append: false }]));
});

test('P15-C: scoped calls, stoplists and visible translations', async () => {
  const scope = { corpus_id: 'c', filter: { genre: 'news' }, document_id: 'd' };
  const stoplist = { id: 'i', name: '虚词', count: 2, words: ['a','an'] };
  const api = {
    get: async (path: string) => {
      if (path === '/projects/p/stoplists') return { items: [stoplist] };
      assert.equal(path, '/stats/s?page=1&page_size=50');
      return { method: 'translations', params: { stoplist }, rows: [], totals: { hidden: 2, rows_visible: 0 } };
    },
    post: async (_: string, body: any) => {
      assert.deepEqual(body, { search: { definition: { scope, query: '翻译' } }, stoplist_id: 'i' });
      return { state: 'succeeded', result: { stat_id: 's' } };
    },
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const check = (name: string, args: unknown) => Value.Check(toolSpecs(ctx).find(t => t.name === name)!.parameters, args);
  for (const [name, args] of Object.entries({
    'stats.frequency': { scope, stoplist_id: 'i' }, 'stats.ngrams': { scope, stoplist_id: 'i' },
    'stats.keywords': { target: scope, reference: scope, stoplist_id: 'i' },
    'stats.collocations': { search: { definition: { query: 'a' } }, stoplist_id: 'i' },
    'stats.word_sketch': { scope, lemma: 'a' }, 'stats.sketch_diff': { scope, lemma_a: 'a', lemma_b: 'b' },
    'stats.text_metrics': { scope }, 'stats.vocab_profile': { scope, list_id: 'l' },
    'search.semantic': { scope, text: 'hello' }, 'kb.extract_terms': { source: 'corpus', scope },
  })) assert.ok(check(name, args), name);
  assert.deepEqual((await runConfirmed(ctx, 'stoplists.list', {})).data, { items: [{ stoplist_id: 'i', name: '虚词', count: 2 }] });
  const args = { search: { definition: { scope, query: '翻译' } }, stoplist_id: 'i' };
  assert.ok(check('stats.translations', args));
  assert.ok(!check('stats.translations', { ...args, top: 20 }));
  const data: any = (await runConfirmed(ctx, 'stats.translations', args)).data;
  assert.equal(data.totals.hidden, 2);
  assert.equal(data.summary, '停用词表「虚词」隐藏 2 项，可见 0 项');
  assert.deepEqual(data.params.stoplist, { id: 'i', name: '虚词', count: 2 });
});

test('P17: preview the semantic hit without saving, counting Unicode characters', async () => {
  const hit = { hit_id: 'd:2-8' };
  const api = {
    post(path: string, body: unknown) {
      assert.equal(path, '/projects/p/excerpts/preview');
      assert.deepEqual(body, hit);
      return { sentence: '语'.repeat(118) + '😀文字' };
    },
  } as unknown as ApiClient;
  const insert = toolSpecs({ api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 })
    .find(t => t.name === 'excerpts.add')!;
  const card = await insert.confirm!({ kind: 'example', ref: hit, note: '第三章' }, undefined);
  assert.deepEqual(card.lines, ['语'.repeat(118) + '😀…', '备注：第三章']);
});

test('P17: confirm a table, list frozen excerpts and build the project appendix', async () => {
  const cases = JSON.parse(readFileSync(new URL('../../../tests/fixtures/p17/api.json', import.meta.url), 'utf8'));
  const requests: unknown[] = [];
  const api = {
    get() { return cases.list.response; },
    post(path: string, body: any) {
      requests.push([path, JSON.parse(JSON.stringify(body))]);
      return path.endsWith('/method-appendix') ? cases.appendix.response : cases.table.response;
    },
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const tools = toolSpecs(ctx);
  const insert = tools.find(t => t.name === 'excerpts.add')!;
  assert.equal(tools.some(t => t.name.startsWith('evidence.')), false);
  const body = { kind: 'table', stat_id: 's', title: 'water 的搭配词', row_keys: Array.from({ length: 10 }, (_, i) => String(i)) };
  assert.deepEqual(await insert.confirm!(body, undefined), { title: '加入摘录', lines: ['表「water 的搭配词」· 10 行'] });
  assert.equal(Value.Check(insert.parameters, { ...body, row_keys: [] }), false);
  assert.equal(Value.Check(insert.parameters, { ...body, row_keys: Array(51).fill('k') }), false);
  await runConfirmed(ctx, 'excerpts.add', body);
  const listed: any = (await runConfirmed(ctx, 'excerpts.list', {})).data;
  assert.equal(listed.items.length, cases.list.response.items.length);
  listed.items.forEach((e: any, i: number) => {
    const row = cases.list.response.items[i];
    assert.deepEqual([e.excerpt_id, e.kind, e.title, e.note, e.state], [row.id, row.kind, row.title, row.note, row.state]);
  });
  await runConfirmed(ctx, 'methods.appendix', { excerpts: true });
  assert.deepEqual(requests, [['/projects/p/excerpts', body], ['/projects/p/method-appendix', { excerpts: true }]]);
});

test('P15-C review: page order overrides export defaults and stays out of other search refs', async () => {
  const calls: any[] = [];
  const api = { post: async (path: string, body: unknown) => { calls.push([path, JSON.parse(JSON.stringify(body))]); return { id: 'job' }; } } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const ref = { definition: { scope: { corpus_id: 'c' }, query: 'language' }, search_id: 's', index_version: 'v' };
  for (const order of [{ sort: 'left3', sort_mode: 'alpha' }, { sort: 'position' }, { sort: 'random', seed: 0 }]) {
    const search = { ...ref, ...order };
    assert.ok(Value.Check(SearchRefArg, search));
    await runConfirmed(ctx, 'export.create', { target: 'search', format: 'csv', search, sort: 'right3' });
    assert.deepEqual(calls.at(-1), ['/search/export', { ...ref.definition, search_id: 's', project_id: 'p', format: 'csv', ...order }]);
    await runConfirmed(ctx, 'methods.appendix', { searches: [search] });
    assert.deepEqual(calls.at(-1)[1].searches, [ref]);
  }
});

test('P15-C review: extraction confirmation names the selected document', async () => {
  const api = { get: async (path: string) => path === '/corpora/c/documents/d' ? { title: '课堂记录' } : { name: '英语' } } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const tool = toolSpecs(ctx).find(t => t.name === 'kb.extract_terms')!;
  const card = await tool.confirm!({ source: 'corpus', scope: { corpus_id: 'c', document_id: 'd' } }, undefined);
  assert.match(card.lines.join(' '), /课堂记录/);
});

test('P15-C review: invalid second reference stops before note creation or append', async () => {
  const saved: any[] = [];
  const api = {
    get: async () => ({ kind: 'note', id: 'note' }),
    patch: async () => { saved.push('patch'); return { id: 'note' }; },
    post: async (path: string, body: any) => {
      if (path.endsWith('/refs/validate')) { assert.equal(body.refs.length, 2); throw new Error('missing term'); }
      if (path.endsWith('/refs') && body.kind === 'term') throw new Error('missing term');
      saved.push(path); return { id: 'note' };
    },
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: null, jobWaitMs: 0, jobPollMs: 0 };
  const refs = [{ kind: 'chunk', ref: { chunk_id: 1 } }, { kind: 'term', ref: { term_id: 'absent' } }];
  for (const note_id of [undefined, 'note']) await assert.rejects(runConfirmed(ctx, 'kb.save', { note_id, body: '记录', refs }), /missing term/);
  assert.deepEqual(saved, []);
});

test('文档表与子库共用条件文字', () => {
  const { filters } = JSON.parse(readFileSync(new URL('../../../tests/fixtures/p19/api.json', import.meta.url), 'utf8'));
  for (const { filter, text } of filters) assert.equal(filterText(filter), text);
});

test('P21: cited searches keep generated sort and sample seeds, including zero', async () => {
  const api = {
    get: async () => ({ name: '英文' }),
    post: async (_path: string, body: any) => ({
      search_id: 's', counts: { hits: 120, sentences: 110, documents: 20 },
      seed: body.sort === 'random' ? 0 : null,
      sample: { size: body.sample.size, seed: body.sort === 'random' ? 81723 : 0 },
    }),
  } as unknown as ApiClient;
  const ctx = { api, projectId: 'p', scope: { corpus_id: 'c' }, jobWaitMs: 0, jobPollMs: 0 };
  const args = { query: 'water', sample: { size: 100 } };
  const random = await runConfirmed(ctx, 'corpus.search', { ...args, sort: 'random' });
  assert.deepEqual(random.ref, {
    kind: 'search', id: 's', order: { sort: 'random', sort_mode: 'freq', seed: 0, sample: { size: 100, seed: 81723 } },
  });
  const left = await runConfirmed(ctx, 'corpus.search', { ...args, sort: 'left3', sort_mode: 'alpha' });
  assert.deepEqual(left.ref?.order, { sort: 'left3', sort_mode: 'alpha', sample: { size: 100, seed: 0 } });
});

test('P21: the same sample passes through search, save, list and export', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../../../tests/fixtures/p21/api.json', import.meta.url), 'utf8'));
  const { search, scope } = fixture.search_context;
  const { sample, sort, sort_mode, definition, search_id } = search;
  const projectId = fixture.save.response.project_id;
  const api = {
    get: async (path: string) => path.includes('/queries?') ? fixture.queries.response : { name: '英文' },
    post: async (path: string, body: unknown) => {
      if (path === '/search') {
        assert.deepEqual(body, { ...fixture.chain.request, page_size: 20 });
        return fixture.chain.response;
      }
      const example = path.endsWith('/queries') ? fixture.save : fixture.export;
      assert.deepEqual(JSON.parse(JSON.stringify(body)), example.request);
      return example.response;
    },
  } as unknown as ApiClient;
  const ctx = { api, projectId, scope, jobWaitMs: 1, jobPollMs: 1 };
  const result = async (tool: string, args: unknown) => (await runConfirmed(ctx, tool, args)).data as any;
  const found = await result('corpus.search', fixture.chain.request);
  assert.deepEqual(found.sample, sample);
  assert.equal(found.sampled, 3);
  assert.equal(found.counts.hits, 12);
  const saved = await result('queries.save', { name: '供水', definition, search_id, sample, sort, sort_mode });
  assert.deepEqual(saved.sample, sample);
  assert.deepEqual((await result('queries.list', {})).items[0].sample, sample);
  const exp = toolSpecs(ctx).find(t => t.name === 'export.create')!;
  const args = { target: 'search', format: 'csv', search };
  assert.ok(Value.Check(exp.parameters, args));
  assert.match(JSON.stringify(await exp.confirm!(args, undefined)), /右 1–5 含 supply · 抽样 3 条 · 种子 42/);
  await result('export.create', args);
  assert.match(describeContext(fixture.word_context), /一词概览.*词：water/);
  assert.match(describeContext(fixture.search_context), /抽样 3 条 · 种子 42/);
  assert.equal(conditionText({ ...definition, collocate: { word: 'take', unit: 'lemma', window_left: 5, window_right: 2 } }), '不跨句、不跨标点 · 左 1–5、右 1–2 含词元 take');
});
