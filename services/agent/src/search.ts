import { Type, type Static } from 'typebox';

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 64 });
const query = Type.String({ minLength: 1, maxLength: 1000 });
const position = Type.Optional(Type.Object({
  bin: Type.Integer({ minimum: 0, maximum: 99 }), bins: Type.Integer({ minimum: 1, maximum: 100 }),
}, strict));
const document_id = Type.Optional(id);
const corpus = { corpus_id: id, filter: Type.Optional(Type.Record(Type.String(), Type.Unknown())), document_id };
const subcorpus = { subcorpus_id: id, document_id };
export const CorpusScope = Type.Union([Type.Object(corpus, strict), Type.Object(subcorpus, strict)]);
export const SearchScope = Type.Union([
  Type.Object({ ...corpus, position }, strict),
  Type.Object({ ...subcorpus, position }, strict),
]);
export const AlignedArg = Type.Optional(Type.Object({
  op: Type.Union([Type.Literal('+'), Type.Literal('-')], { description: '+ 对齐句含该译文，- 不含' }),
  query,
}, strict));
export const SearchLayers = Type.Optional(Type.Object({
  pos: Type.Optional(id), dep: Type.Optional(id), span: Type.Optional(id),
}, strict));
const windowSize = Type.Integer({ minimum: 0, maximum: 10 });
export const QueryArgs = {
  query,
  scope: Type.Optional(SearchScope),
  match: Type.Optional(Type.Union([Type.Literal('word'), Type.Literal('substring')])),
  case_sensitive: Type.Optional(Type.Boolean()),
  no_cross: Type.Optional(Type.Union([Type.Boolean(), Type.Null()], { description: '不跨句、不跨标点；省略时按查询式决定' })),
  script_variants: Type.Optional(Type.Boolean({ description: '简繁通查，默认关闭' })),
  collocate: Type.Optional(Type.Object({
    word: Type.String({ minLength: 1, maxLength: 200 }), window_left: windowSize, window_right: windowSize,
    unit: Type.Optional(Type.Union([Type.Literal('word'), Type.Literal('lemma')])),
    pos: Type.Optional(Type.String({ maxLength: 20 })),
  }, strict)),
};
export const SearchArgs = { ...QueryArgs, aligned: AlignedArg, layers: SearchLayers };
export const DefinitionArg = Type.Object(SearchArgs, strict);
export const StatSearchArg = Type.Object({
  definition: DefinitionArg,
  index_version: Type.Optional(Type.String({ minLength: 1 })),
}, { ...strict, description: '已有检索时原样复制 definition 和 index_version，不传 search_id。新查询只需 definition.query，省略范围用本轮范围。' });
const SampleArg = Type.Object({
  size: Type.Integer({ minimum: 1, maximum: 500 }),
  seed: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 2147483647 }), Type.Null()])),
}, { ...strict, description: '从全部命中抽取 size 条，省略 seed 时由服务端生成。抽样只影响列表和导出，统计仍按全部命中。' });
export const SortArgs = {
  sample: Type.Optional(Type.Union([SampleArg, Type.Null()])),
  sort: Type.Optional(Type.Union(['right3', 'left3', 'position', 'random'].map(k => Type.Literal(k)))),
  sort_mode: Type.Optional(Type.Union([Type.Literal('freq'), Type.Literal('alpha')])),
  seed: Type.Optional(Type.Integer()),
};
export const SearchRefArg = Type.Object({
  ...SortArgs,
  seed: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  definition: Type.Object({ ...SearchArgs, scope: SearchScope }, strict),
  search_id: id,
  index_version: Type.String({ minLength: 1 }),
}, { ...strict, description: '从 corpus_search 结果或当前页面原样复制 definition、search_id、index_version 和排序 sort、sort_mode、非空 seed、抽样 sample（含实际种子），不改写条件' });
export type SearchRef = Static<typeof SearchRefArg>;
export type SearchDefinition = SearchRef['definition'];

/** Conditions shown after the original query, in the order of P15-A §2.1. */
export function conditionText(d: SearchDefinition, names: Record<string, string> = {}, sample?: SearchRef['sample']): string {
  const parts = [];
  if (d.match === 'substring') parts.push('按字符匹配');
  if (d.case_sensitive) parts.push('区分大小写');
  if (d.no_cross) parts.push('不跨句、不跨标点');
  if (d.script_variants) parts.push('简繁通查');
  if (d.aligned) parts.push(`译文${d.aligned.op === '+' ? '含' : '不含'} ${d.aligned.query}`);
  const layers = [];
  for (const kind of ['pos', 'dep', 'span'] as const) {
    const layer = d.layers?.[kind];
    if (layer) layers.push(({ pos: '词性', dep: '依存', span: '片段' })[kind] + (names[layer] ? `「${names[layer]}」` : ''));
  }
  if (layers.length) parts.push('标注层：' + layers.join('、'));
  const c = d.collocate;
  if (c) {
    const sides = [c.window_left && `左 1–${c.window_left}`, c.window_right && `右 1–${c.window_right}`].filter(Boolean);
    parts.push(`${sides.join('、')} 含${c.unit === 'lemma' ? '词元' : ''} ${c.word}${c.pos ? '/' + c.pos : ''}`);
  }
  if (d.scope.document_id) parts.push('文档 ' + (names[d.scope.document_id] ?? d.scope.document_id));
  const p = d.scope.position;
  if (p) {
    const pct = (n: number) => Number((100 * n / p.bins).toPrecision(6));
    parts.push(`文档位置 ${pct(p.bin)}–${pct(p.bin + 1)}%`);
  }
  if (sample) parts.push(`抽样 ${sample.size} 条 · 种子 ${sample.seed ?? '随机'}`);
  return parts.join(' · ');
}

const fieldLabels: Record<string, string> = {
  position: '文档位置',
  year: '年份',
  date: '日期',
  pub_date: '发布日期',
  publish_date: '发布日期',
  revision_time: '修订时间',
  decade: '年代',
  period: '时期',
  genre: '体裁',
  type: '类型',
  category: '类别',
  topic: '主题',
  register: '语域',
  source: '来源',
  author: '作者',
  level: '水平',
  grade: '年级',
  gender: '性别',
  native_language: '母语',
  l1: '母语',
  score: '分数',
  split: '数据划分',
  lang: '语言',
  language: '语言',
  tatoeba_lang: '语言',
  url: '链接',
  page_title: '页面标题',
  title: '标题',
  matched_terms: '匹配词',
};

/** Field names, operators and order as on the web pages (lib/conditions.ts); the order is that of JSONB. */
export function filterText(filters: Record<string, unknown> = {}): string {
  const size = (key: string) => Buffer.byteLength(key);
  const fields = Object.entries(filters).sort(([a], [b]) => size(a) - size(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return fields.map(([key, value]) => {
    const label = Object.hasOwn(fieldLabels, key) ? fieldLabels[key] : key;
    if (Array.isArray(value)) return `${label} ${value.join('、')}`;
    if (value && typeof value === 'object') {
      const range = value as { gte?: unknown; lte?: unknown };
      if (range.lte == null) return `${label} ${range.gte} 起`;
      if (range.gte == null) return `${label} ${range.lte} 止`;
      return range.gte === range.lte ? `${label} ${range.gte}` : `${label} ${range.gte}–${range.lte}`;
    }
    return `${label} ${String(value)}`;
  }).join(' · ');
}

type ParseToken = { kind: string; text: string };
const posText = (tag: string) => {
  if (tag.startsWith('"')) return '原词性标签为' + tag;
  if (tag === 'v' || tag === 'VERB') return '作动词';
  if (tag === 'n' || tag === 'NOUN') return '作名词';
  return '词性为 ' + tag;
};

function tokenText({ kind, text }: ParseToken) {
  if (kind === 'attr') return text.slice(1, -1).split(',').map(pair => {
    const [key, value] = pair.split('=').map(s => s.trim());
    if (key === 'pos') return posText(value);
    return (key === 'lemma' ? '词元为 ' : '依存关系为 ') + value;
  }).join('且');
  if (kind === 'span') return '片段标签' + text;
  if (kind === 'gap') {
    const [a, b] = text.slice(1).split('-');
    return `，间隔 ${b ? a : 0} 至 ${b ?? a} 个词后接`;
  }
  if (kind === 'or') return '或';
  if (kind === 'cond') return text === '+' ? '；同句含' : '；同句不含';
  const [word, tag] = text.split('/');
  const label = kind === 'any' || kind === 'pos' ? '任意词' : kind === 'word' && /[*?]/.test(word)
    ? `符合通配式「${word}」的词` : `「${word.replace(/^"|"$/g, '')}」`;
  return label + (tag ? posText(tag) : '');
}

/** Render the server's tokens in order. Whitespace distinguishes an attached attribute from a new word. */
export function queryMeaning(query: string, tokens: ParseToken[], match?: string, aligned?: Static<typeof AlignedArg>) {
  let offset = 0;
  let meaning = '';
  let afterWord = false;
  for (const token of tokens) {
    const start = query.indexOf(token.text, offset);
    const isWord = !['or', 'cond', 'gap'].includes(token.kind);
    if (afterWord && isWord) meaning += start === offset && ['attr', 'span'].includes(token.kind) ? '且' : '，紧接';
    meaning += tokenText(token);
    afterWord = isWord;
    offset = start + token.text.length;
  }
  if (match === 'substring') meaning = '按字符匹配' + meaning;
  if (aligned) meaning += (aligned.op === '+' ? '；对齐句含' : '；对齐句不含') + aligned.query;
  return meaning;
}
