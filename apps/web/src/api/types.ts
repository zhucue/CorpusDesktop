export type Role = "owner" | "editor" | "annotator" | "viewer";

export interface User {
  id: string;
  email: string;
  display_name: string;
  is_admin: boolean;
  /** Only on /auth/login and /auth/me: a temporary password must be replaced before anything else. */
  must_change_password?: boolean;
  /** The shared demo visitor account (contracts/p12.md §1.4): read-only, search allowed. */
  is_demo?: boolean;
}

/** GET /admin/users item (contracts/p7.md §五). */
export interface AdminUser {
  id: string;
  email: string;
  display_name: string;
  is_admin: boolean;
  disabled_at: string | null;
  last_login_at: string | null;
  created_at: string;
  projects: number;
}

/** GET /system/info (contracts/p7.md §六); hosts are host names only. */
export interface SystemInfo {
  version: string;
  model: { configured: boolean; host: string | null; model_id: string | null };
  embed: { mode: "local" | "remote"; host: string | null; model: string | null; ready: boolean };
}

export interface Project {
  id: string;
  name: string;
  role: Role;
  created_at: string;
}

export interface Member {
  user_id: string;
  email: string;
  display_name?: string | null;
  role: Role;
}

export type CorpusStatus = "empty" | "importing" | "indexing" | "ready" | "stale" | "failed";

export interface Stats {
  documents: number;
  sentences: number;
  /** Words (punctuation and digits are not words); null until the corpus is counted. */
  tokens: number | null;
  /** Parallel corpora: aligned sentence pairs. */
  pairs?: number;
}

export type ZhSegmentationMode = "auto" | "whitespace";
export type ZhScriptChoice = "auto" | "hans" | "hant";

export interface CorpusSegmentationSummary {
  mode: "auto" | "whitespace" | "mixed";
  auto: number;
  whitespace: number;
}

/** The queued or running index build of a corpus, whoever started it. */
export interface IndexProgress {
  state: "queued" | "running";
  done: number | null;
  total: number | null;
  unit: string | null;
}

export interface Corpus {
  id: string;
  project_id: string | null;
  name: string;
  language: string;
  description: string;
  parallel: boolean;
  status: CorpusStatus;
  error: string | null;
  stats: Stats;
  index_version: number | string | null;
  /** Source and license; empty object when none. */
  meta?: CorpusMeta;
  /** Chinese segmentation summary over non-CoNLL-U Chinese documents (contracts/p13.md §3.2). */
  segmentation?: CorpusSegmentationSummary | null;
  /** Searchable corpus with an import/index job running; the old index serves until it is replaced. */
  updating?: boolean;
  /** An index job is queued or running: results may still include deleted or edited documents (contracts/p9.md §八). */
  index_pending?: boolean;
  index_progress?: IndexProgress | null;
  /** The latest import that brought documents in: files skipped and warnings, listed in its job. */
  last_import?: { job_id: string; skipped: number; warnings: number } | null;
  created_at: string;
}

export interface CorpusMeta {
  license?: string;
  attribution?: string;
  source_url?: string;
  version?: string;
  /** Set when the index is built: POS tag set the query engine resolves against. */
  tagset?: "upos" | "jieba" | "mixed";
  /** Chinese script of the corpus text; absent without enough Chinese text. */
  script?: "simplified" | "traditional" | "mixed";
  /** Document language codes, largest text share first. */
  languages?: string[];
  /** ISO time of the last index build. */
  indexed_at?: string;
}

/** GET /corpora/{id}/documents/{doc}/sentences item (contracts/p20.md §五). `start_cp`, `end_cp`: code points from the
 * start of the document. */
export interface DocSentence {
  idx: number;
  start_cp: number;
  end_cp: number;
  text: string;
  /** The first of a paragraph. */
  paragraph: boolean;
  /** Parallel corpora: the sentences it is aligned with. */
  aligned: AlignedSentence[];
}

export interface AlignedSentence {
  document_id: string;
  sentence_index: number;
  language: string;
  text: string;
}

export type Metadata = Record<string, unknown>;

export interface Doc {
  id: string;
  corpus_id: string;
  title: string;
  language: string;
  metadata: Metadata;
  sentences: number;
  /** Words; null until the document is counted. */
  tokens: number | null;
  created_at: string;
}

/** GET /corpora/{id}/documents/{doc}: the neighbours in the order of the document table, with its `filter`, `sort`, `q`;
 * null at either end and for a document the filter leaves out. */
export interface DocumentDetail extends Doc {
  prev: DocumentRef | null;
  next: DocumentRef | null;
}

export interface DocumentRef {
  id: string;
  title: string;
}

export interface MetadataField {
  field: string;
  type: "string" | "number";
  values?: (string | number)[];
}

export type FilterValue = string | number | (string | number)[] | { gte?: number; lte?: number };
export type Filter = Record<string, FilterValue>;

// ---------- P19: editing in tables (contracts/p19.md §五) ----------

/** A condition of the document or term table: what a sub-corpus takes, plus null (an empty cell) among the values and
 * 包含 (case ignored). */
export type TableCondition = FilterValue | (string | number | null)[] | { contains: string };
/** The `filter` of GET /corpora/{id}/documents and /projects/{id}/kb/terms, and of their batch endpoints. */
export type TableFilter = Record<string, TableCondition>;

/** What a metadata cell can be set to; null removes the field from the document. */
export type CellValue = string | number | null;

/** GET /corpora/{id}/documents: `words` is null while a document of the result is not counted yet. */
export interface DocumentPage extends Page<Doc> {
  words: number | null;
}

/** PATCH /corpora/{id}/documents/{doc}: `base` holds the changed keys with the values the page showed before. A value
 * changed meanwhile answers 409 EDIT_CONFLICT with the row as it is now in `details.current`. */
export type DocumentPatch = { title: string; base: { title: string } } | { set: Record<string, CellValue>; base: Record<string, unknown> };

/** PATCH /corpora/{id}/documents: one field of the named documents, of all that match, or one value per document.
 * `dry_run` counts without writing. A text in a number column answers 422 FIELD_TYPE with `details.document_ids`. */
export type DocumentBatch = { field: string; dry_run?: boolean } & (
  | { value: CellValue; document_ids: string[] }
  | { value: CellValue; filter: TableFilter; q?: string }
  | { values: [documentId: string, value: CellValue][] }
);

/** `overwrites`: how many of the changed documents had a value in this field. */
export interface DocumentBatchResult {
  updated: number;
  overwrites: number;
}

export interface Subcorpus {
  id: string;
  project_id: string;
  corpus_id: string;
  name: string;
  filter: Filter;
  stats: Stats;
}

/** A corpus or a named subcorpus: what the range controls choose. */
export type Scope = { corpus_id: string } | { subcorpus_id: string };
/** Part `bin` (from 0) of `bins` equal parts of each document. */
export type ScopePosition = { bin: number; bins: number };
/** The range of a search: a corpus, also with a temporary filter, or a subcorpus; of it one document, or one part of
 * every document. */
export type SearchScope = (Scope | { corpus_id: string; filter: Filter }) & { document_id?: string; position?: ScopePosition };

/** Hits with a collocate in the window (collocation rows). `unit` and `pos`: how the row counted the collocate. */
export interface CollocateCondition {
  word: string;
  window_left: number;
  window_right: number;
  unit?: "word" | "lemma";
  pos?: string | null;
}

export type SearchSort = "right3" | "left3" | "position" | "random";

/** Rows drawn at random from all hits of a search, the same ones for the same seed; without a seed the server gives one. */
export interface SearchSample {
  size: number;
  seed?: number | null;
}

/** Which of its hits a search lists, and in what order: it goes with a search, but decides none of its hits. */
export interface SearchOrder {
  sort?: SearchSort;
  sort_mode?: "freq" | "alpha" | null;
  seed?: number | null;
  sample?: SearchSample | null;
}

/** The conditions that decide which hits a search finds (contracts/p15-a.md §3.1). */
export interface SearchDefinition {
  scope: SearchScope;
  /** As typed, without the other Chinese spellings. */
  query: string;
  match?: "word" | "substring";
  /** 简繁通查. */
  script_variants?: boolean;
  /** 区分大小写. */
  case_sensitive?: boolean;
  /** 不跨句、不跨标点; left out = the server's default for the query. */
  no_cross?: boolean | null;
  /** P8: keep only hits whose aligned sentence contains (+) / lacks (-) a match of `query` (parallel corpora). */
  aligned?: AlignedCondition;
  /** P3: resolve {pos=} / {dep=} and [标签] against these annotation layers' effective values. */
  layers?: { pos?: string; dep?: string; span?: string };
  collocate?: CollocateCondition;
}

/** A search already run, as POST /search returned it: sampling, excerpts and method appendices send it back unchanged. */
export interface SearchRef {
  definition: SearchDefinition;
  search_id?: string;
  index_version?: string;
}

export interface SearchRequest extends SearchDefinition {
  context: { unit: "word" | "char" | "sentence" | "paragraph"; size?: number };
  sort: SearchSort;
  sort_mode?: "freq" | "alpha";
  seed?: number;
  sample?: SearchSample;
  page: number;
  page_size: number;
  search_id?: string;
  /** Adds Hit.tokens for POS colouring. */
  include_tokens?: boolean;
}

/** P8 译文条件 (contracts/p8.md §四). */
export interface AlignedCondition {
  op: "+" | "-";
  query: string;
}

export interface ParseResult {
  ok: boolean;
  anchor: string;
  conditions: { op: "+" | "-"; text: string }[];
  tokens: { kind: string; text: string }[];
  /** `field`: the part of the request refused (the main query when left out); `suggestion`: it rewritten so it can be
   * searched. */
  error: { position: number; message: string; code?: string; field?: "query" | "aligned.query"; suggestion?: string | null } | null;
  /** 不跨句、不跨标点 when the request leaves it out; null when the query does not parse. */
  no_cross_default?: boolean | null;
  /** Present when parsed with a scope: what the searched corpus offers. */
  corpus?: ParseCorpus;
}

export interface ParseCorpus {
  tagset: "upos" | "jieba" | "mixed";
  tagset_name: string;
  /** POS tags present in the index. */
  pos_tags: string[];
  /** Corpus.meta.script when import recorded it. */
  script: "simplified" | "traditional" | "mixed" | null;
  parallel: boolean;
  layers: { dep: boolean; span: boolean };
}

/** A token of the shown context (SearchRequest.include_tokens), punctuation and digits included; code points of the document. */
export interface HitToken {
  start_cp: number;
  end_cp: number;
  form: string;
  pos: string | null;
}

export interface Hit {
  hit_id: string;
  document_id: string;
  document_title: string;
  sentence_index: number;
  left: string;
  match: string;
  right: string;
  start_cp: number;
  end_cp: number;
  metadata: Metadata;
  aligned: { language: string; text: string }[];
  tokens?: HitToken[];
  /** left + match + right against the document: [position shown, code point], one pair per piece (line breaks are folded). */
  text_map?: [number, number][];
  kpf?: number | null;
  word_index?: number;
  /** The hit runs past its sentence (judged by the server against the sentence spans); 术语 and 摘录 keep one sentence. */
  cross_sentence?: boolean;
  /** The last sentence the hit runs through; `aligned` has the translations of all of them. Not on semantic hits. */
  sentence_end_index?: number;
}

export interface Counts {
  hits: number;
  sentences: number;
  documents: number;
  complete: boolean;
  /** Without hits: how many matching by character has. */
  substring_hits?: number | null;
}

export interface SearchResult {
  search_id: string;
  /** The search as run: defaults filled in, only the annotation layers it reads. */
  definition: SearchDefinition;
  index_version: string;
  /** The documents searched (contracts/p13-2.md §4.2): the steps of 在 AntConc 中复现 are of these. */
  doc_sig?: string;
  parse: ParseResult;
  /** The query as searched: with 简繁通查, each Han word in both spellings. */
  searched_query?: string;
  script_variants?: boolean;
  /** 不跨句、不跨标点 as applied. */
  no_cross?: boolean;
  counts: Counts;
  /** The other Chinese spelling and how many more hits 简繁通查 finds; null when there are none. */
  other_script?: { query: string; hits: number } | null;
  /** False until the count is done: the order asked for applies to all hits. */
  sort_applied?: boolean;
  items: Hit[];
  page: number;
  page_size: number;
  seed?: number | null;
  /** With the seed drawn; `counts` are of all hits, the pages of the rows drawn. */
  sample?: SearchSample | null;
  /** How many rows were drawn; null without a sample and until the count is done. */
  sampled?: number | null;
}

export interface ContextResult {
  document: Doc;
  sentences: { index: number; text: string; highlight: [number, number] | null }[];
}

export interface SavedQuery extends SearchOrder {
  id: string;
  project_id: string;
  name: string;
  definition: SearchDefinition;
  /** Saved before searches were kept whole: only its query and range are known. */
  outdated?: boolean;
  /** "194 次 · 66 篇"; 未计数 and 语料已更新 without a count of the index in use. */
  summary?: string;
  /** The index its count is of; null when it was never counted to the end. */
  index_version?: number | string | null;
  created_at: string;
}

/** What the user may do with a saved item or a result: save names or renames it. */
export type ResultAction = "save" | "delete";

/** GET /projects/{id}/saved: saved searches and statistics in one list, the user's own first. */
export interface SavedItem {
  kind: "query" | "stat";
  id: string;
  name: string;
  /** null for a search. */
  method: StatMethod | null;
  scope: { corpus_id: string | null; subcorpus_id: string | null; name: string };
  summary: string;
  saved_by: string;
  saved_by_name: string;
  saved_at: string;
  actions: ResultAction[];
}

/** Where a statistic was run: 统计, the search page's 分析, the assistant; null for older results. */
export type StatOrigin = "stats" | "search" | "overview" | "agent";

export type JobState = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type JobKind =
  | "import"
  | "index"
  | "export"
  | "stats"
  | "preannotate"
  | "kb_import"
  | "kb_summarize"
  | "kb_extract"
  | "embed_corpus"
  | "antconc_check";

export interface Job {
  id: string;
  /** null for built-in corpus jobs. */
  project_id: string | null;
  owner_id?: string | null;
  owner_email?: string | null;
  owner_name?: string | null;
  /** Target and parameters in one line. */
  summary?: string | null;
  kind: JobKind;
  /** Statistics: where it was submitted, which can be another place than where it is asked for again. */
  origin?: StatOrigin | null;
  state: JobState;
  /** unit: what done/total count (字 / 个文件 / 篇), when the job reports it. */
  progress: { done: number; total: number | null; message: string; unit?: string };
  /** Queued jobs: jobs of the same lane ahead of it (running or queued earlier). */
  queue_ahead?: number | null;
  /** The corpus an import, index or other corpus-level job works on; null for the rest. */
  corpus_id?: string | null;
  /** export: {rows, hits, filename}; stats: {stat_id} */
  result: { rows?: number; hits?: number; filename?: string; stat_id?: string; [k: string]: unknown } | null;
  error: { code: string; message: string } | null;
  created_at: string;
  finished_at: string | null;
}

/** GET …/jobs: one page of the view, and 概况 over every job of the list whatever the view (server midnight for today). */
export interface JobPage extends Page<Job> {
  counts: { running: number; queued: number; failed: number; succeeded_today: number };
}

/** CSV/TSV column mapping for one upload batch; metadata null = every other column. */
export interface TableMapping {
  text: string[];
  title: string | null;
  language: string | null;
  metadata: string[] | null;
}

/** POST /imports/preview: header, first rows and detected mapping of a CSV/TSV. */
export interface TablePreview {
  columns: string[];
  rows: string[][];
  defaults: TableMapping;
}

/** One side of a line-aligned pair: `file` counts the uploaded files, `column` those of a two-column file. */
export interface ImportPairSide {
  file: number;
  column?: number;
  language?: string;
  /** Of a Chinese side; left out is auto. */
  zh_script?: ZhScriptChoice;
}

/** `pairs` of POST /corpora/{id}/documents, `pair` of POST /imports/align-check (contracts/p15-import.md). */
export interface ImportPair {
  source: ImportPairSide;
  target: ImportPairSide;
  skip_blank?: boolean;
  header?: boolean;
  sheet?: string;
}

export interface AlignIssue {
  code: string;
  message: string;
  lines: number[];
}

export interface AlignSide {
  lines: number;
  encoding: string | null;
  language: string | null;
  column?: number;
}

/** POST /imports/align-check; columns, sheets, header and rows only for a two-column file. */
export interface AlignCheck {
  source: AlignSide;
  target: AlignSide;
  aligned: number;
  /** Lines of either side without its blank ones, when both have as many. */
  nonblank: number | null;
  problems: AlignIssue[];
  warnings: AlignIssue[];
  shifts: { from: number; to: number | null }[];
  columns?: string[];
  sheets?: string[];
  /** The worksheet read: the first with two columns of text, where none was chosen. */
  sheet?: string | null;
  header?: boolean;
  rows?: string[][];
}

export interface Page<T> {
  items: T[];
  total: number;
}

// ---------- P2: statistics ----------

/** P2 methods plus P8 breakdown (命中分解) and translations (译法), contracts/p8.md §一、§四. */
export type StatMethod =
  | "frequency"
  | "ngrams"
  | "collocations"
  | "keywords"
  | "distribution"
  | "breakdown"
  | "translations"
  // P10 (contracts/p10.md §一、§二、§四、§五)
  | "text_metrics"
  | "vocab_profile"
  | "compare"
  | "word_sketch"
  | "sketch_diff";

/** POST /stats/text_metrics `metrics` (the page always sends words and sentences). */
export type TextMetric =
  | "words"
  | "sentences"
  | "ttr"
  | "sttr"
  | "mtld"
  | "lexical_density"
  | "mean_sentence_length"
  | "mean_dependency_distance"
  | "flesch_reading_ease"
  | "flesch_kincaid_grade";

export interface TextMetricsRequest {
  project_id: string;
  scope: SearchScope;
  metrics?: TextMetric[];
  /** Metadata field; documents without it go to "（无）". */
  group_by?: string;
  sttr_window: number;
}

/** totals.groups of text_metrics with group_by: per metric, one entry per field value (documents with a value). */
export type TextMetricGroups = Record<string, { value: string; documents: number; mean: number | null; sd: number | null }[]>;

/** One field value with mean / sd per metric (the page's view of TextMetricGroups). */
export interface TextMetricGroup {
  value: string;
  documents: number;
  mean: Record<string, number | null>;
  sd: Record<string, number | null>;
}

/** GET /projects/{id}/vocab-lists item; project_id null = built-in (NGSL). */
export interface VocabList {
  id: string;
  project_id: string | null;
  builtin?: boolean;
  name: string;
  language: string;
  /** Level names in order. */
  levels: string[];
  source?: string | null;
  license?: string | null;
  /** Number of entries, when the API gives it. */
  entries?: number | null;
  created_by?: string | null;
  created_at: string;
}

/** POST /stats/vocab_profile `by`: whole range, per document, or a metadata field. */
export type VocabBy = "corpus" | "document" | (string & {});

export interface VocabProfileRequest {
  project_id: string;
  scope: SearchScope;
  list_id: string;
  by: VocabBy;
}

/** The search a statistic counts: POST /stats/… take it as `search` (contracts/p15-b.md §3.1). */
export type StatSearch = Pick<SearchRef, "definition" | "index_version">;

export type CompareTest = "none" | "groups" | "spearman";

export interface CompareItem {
  label: string;
  search: StatSearch;
}

export interface CompareRequest {
  project_id: string;
  /** 2–10 items. */
  items: CompareItem[];
  by?: string | null;
  test?: CompareTest;
}

/** totals.comparison of two items, by the documents of their ranges. */
export interface CompareDifference {
  documents: "same" | "disjoint" | "overlap";
  /** The two sides of one parallel corpus. */
  parallel: boolean;
  ll: number | null;
  log_ratio: number | null;
  significance?: string | null;
  smoothed?: boolean;
  /** The same documents: per million of the first over the second. */
  ratio: number | null;
}

/** totals.test of compare; one observation per document (its hits per million). `reason`: why there is no test. */
export type CompareTestResult =
  | {
      method: "wilcoxon" | "mann_whitney" | null;
      u: number | null;
      v: number | null;
      z: number | null;
      p: number | null;
      r: number | null;
      /** Pairs left without the equal ones; the documents of both groups. */
      n: number | null;
      n1: number | null;
      n2: number | null;
      /** Pairs left out as equal. */
      zeros: number | null;
      reason: string | null;
    }
  | { method: "spearman"; field: string; items: { label: string; rho: number | null; p: number | null; n: number }[] };

/** totals.relations of word_sketch / sketch_diff, in display order. */
export interface SketchRelation {
  key: string;
  label: string;
  freq?: number;
  freq_a?: number;
  freq_b?: number;
  rows: number;
}

export interface WordSketchRequest {
  project_id: string;
  scope: SearchScope;
  lemma: string;
  pos?: string;
  /** Chinese: the dependency layer (default: the corpus's latest finished dependency preannotation layer). */
  layers?: { dep?: string };
  min_freq: number;
  top: number;
}

export interface SketchDiffRequest {
  project_id: string;
  scope: SearchScope;
  lemma_a: string;
  lemma_b: string;
  pos?: string;
  layers?: { dep?: string };
  min_freq: number;
  top: number;
}

/** POST /stats/tidy_export → Job (kind export). */
export interface TidyExportRequest {
  project_id: string;
  scope: SearchScope;
  /** ≤ 10, all on `scope`; each adds q{n}_hits and q{n}_pm. */
  searches?: StatSearch[];
  metrics?: boolean;
  format: "csv" | "xlsx";
}

/** POST /stats/breakdown `by`: the hit itself, its left / right neighbour, or a document metadata field. */
export type BreakdownBy = "word" | "lemma" | "pos" | "left1" | "right1" | `meta:${string}`;
/** POST /stats/frequency `parts` for dispersion: per document, 10 equal segments, or per metadata field value. */
export type FrequencyParts = "document" | "segments" | `field:${string}`;
export type StatLikelihood = "ll4" | "ll2";
export type KeywordEffect = "dice" | "log_ratio" | "pct_diff" | "odds_ratio";
/** delta_p_node: 搭配词→节点; delta_p_coll: 节点→搭配词. */
export type CollocationEffect = "mi" | "mi3" | "t" | "z" | "dice" | "logdice" | "delta_p_node" | "delta_p_coll";
export type StatThreshold =
  | "all"
  | "p05"
  | "p01"
  | "p001"
  | "p0001"
  | "p05_bonf"
  | "p01_bonf"
  | "p001_bonf"
  | "p0001_bonf";
export type WordlistRef = { wordlist: "be06" };
export type KeywordReference = Scope | WordlistRef;

/** GET /stats/reference-wordlists item (contracts/p13.md §6.3). */
export interface ReferenceWordlist {
  id: "be06" | (string & {});
  name: string;
  full_name?: string;
  language: string;
  files: number | null;
  tokens: number | null;
  types: number | null;
  license?: string;
  citation?: string;
  status: "ready" | "not_imported" | "error";
  error?: string | null;
  version?: string | null;
}

/** GET /projects/{id}/stoplists item (contracts/p13.md §5.3). */
export interface StoplistSummary {
  id: string;
  project_id: string;
  name: string;
  count: number;
  updated_at: string;
  updated_by: { id: string; display_name: string } | null;
}

/** GET /stoplists/{id} (contracts/p13.md §5.3). */
export interface StoplistDetail extends StoplistSummary {
  words: string[];
}

/** params.stoplist snapshot stored on a StatResult (contracts/p13.md §5.2). */
export interface StoplistSnapshot {
  id: string;
  name: string;
  words?: string[];
  count: number;
}

export interface BreakdownRequest {
  project_id: string;
  search: StatSearch;
  by: BreakdownBy;
  min_freq?: number;
  min_range?: number;
}

export interface DistributionRequest {
  project_id: string;
  search: StatSearch;
  by: "document" | "position" | `meta:${string}`;
  /** With position. */
  bins?: number;
}

export interface TranslationsRequest {
  project_id: string;
  search: StatSearch;
  unit: "word" | "lemma";
  target_language?: string;
  measure: "dice" | "ll";
  top?: number;
  min_freq?: number;
}

export interface StatColumn {
  key: string;
  label: string;
  type: "string" | "number";
  unit?: string;
}

export interface StatRow {
  key: string;
  values: Record<string, string | number | boolean | null | number[]>;
  /** The search that lists exactly the hits counted in the row; null when no query does. */
  search?: SearchDefinition | null;
  /** 近义词对比: `search` lists the hits with A, this one those with B. */
  search_b?: SearchDefinition | null;
  /** 对比 by a field: one search per item, its range narrowed to the row's value. */
  searches?: { label: string; search: SearchDefinition | null }[];
  /** 分布 by document: which of 200 equal cells of the document hold a hit. */
  plot?: number[];
  /** Hidden by the stoplist. */
  hidden?: boolean;
  order?: number;
}

export interface StatPaging {
  page: number;
  page_size: number;
  total: number;
  show_hidden: boolean;
}

export interface StatResult {
  id: string;
  project_id: string;
  method: StatMethod;
  params: Record<string, unknown>;
  scope: { corpus_id: string; subcorpus_id: string | null; name: string };
  index_version: number | string | null;
  /** 核对 AntConc: null when it can be checked, else why not (contracts/p13-2.md §9.1). */
  antconc_check?: string | null;
  /** tokens: the words of the range, without punctuation and digits. */
  totals: Omit<Partial<Stats>, "tokens"> & {
    tokens?: number;
    sentences?: number;
    documents?: number;
    /** 分布: documents with a hit. */
    documents_hit?: number;
    /** 分布 by document: all hits per million words of the range. */
    per_million?: number;
    node_hits?: number;
    window_tokens?: number;
    hits?: number | null;
    reference?: Stats;
    /** P8 frequency with dispersion: number of parts. */
    parts?: number;
    /** P8 translations: hit sentences, those with / without an aligned sentence; the target side. */
    hit_sentences?: number;
    aligned_sentences?: number;
    unaligned?: number;
    target_language?: string;
    scope_aligned_sentences?: number;
    /** P8 keywords: word types tested (Bonferroni). */
    types_compared?: number;
    /** P10 text_metrics: group summary (group_by) and notes (e.g. documents under 100 words without STTR / MTLD). */
    groups?: TextMetricGroups;
    group_by?: string;
    notes?: string[];
    /** P10 text_metrics / vocab_profile. */
    words?: number;
    /** P10 vocab_profile: level names in order, 表外 last; by=corpus: the most frequent off-list words. */
    levels?: string[];
    off_list?: { item: string; freq: number; search_query: string | null }[];
    /** P10 compare: number of items; what two items without by differ in; the test result. */
    items?: number;
    comparison?: CompareDifference;
    test?: CompareTestResult | null;
    /** P10 word_sketch / sketch_diff. */
    relations?: SketchRelation[];
    /** 词汇画像, 近义词对比: `sentence`, the examples of a count are the sentences with both words. */
    examples?: string;
    lemma?: string;
    lemma_a?: string;
    lemma_b?: string;
    node_freq?: number;
    node_freq_a?: number;
    node_freq_b?: number;
    /** The five paged methods (contracts/p13.md §4.1–§4.6). */
    types?: number;
    ngram_tokens?: number;
    window_left?: number;
    window_right?: number;
    scale?: number;
    counted?: number;
    ttr?: number | null;
    docs?: number;
    rows_total?: number;
    hidden?: number;
    rows_visible?: number;
    excluded?: number;
    truncated?: boolean;
    target_tokens?: number;
    target_types?: number;
    target_docs?: number;
    ref_tokens?: number;
    ref_types?: number;
    ref_docs?: number;
    likelihood?: StatLikelihood;
    threshold?: StatThreshold;
    effect?: KeywordEffect | CollocationEffect;
    m?: number;
    critical?: number | null;
    negative?: boolean;
  };
  created_by?: string | null;
  created_at: string;
  columns: StatColumn[];
  rows: StatRow[];
  row_count: number;
  paging?: StatPaging;
  /** Computed before words were counted this way: no rows. */
  outdated?: boolean;
  /** Set once saved. */
  name?: string | null;
  saved_by?: string | null;
  saved_at?: string | null;
  origin?: StatOrigin | null;
  created_by_name?: string | null;
  /** "820 个搭配词" */
  summary?: string;
  actions?: ResultAction[];
}

/** GET /projects/{id}/stats: results without their rows. */
export type StatListItem = Omit<StatResult, "rows" | "paging">;

/** GET /admin/jobs: what a platform admin sees of a project's jobs (no name, parameters, result or error). */
export interface AdminJob {
  id: string;
  /** Null for a job of a built-in corpus. */
  project_id: string | null;
  project_name: string | null;
  kind: JobKind;
  state: JobState;
  owner_email: string | null;
  owner_name?: string | null;
  created_at: string;
  /** Whole seconds since it started running; null before. */
  duration_s: number | null;
  done: number | null;
  total: number | null;
}

// ---------- P17: excerpts ----------

export type ExcerptKind = "example" | "table" | "figure" | "text";
/** Tables and figures: whether their corpora (the codes, for 抽样编码) are still as they were. `deleted`: what the item is
 * from is gone. null: an example, with nothing that could change. */
export type ExcerptState = "current" | "changed" | "deleted" | null;
export type ExcerptAction = "edit" | "delete";

/** Where an item is from; which fields there are depends on what was inserted. */
export interface ExcerptRef {
  /** Example: the hit, and the record of the search it was found by (none for a hit of the semantic search). A row of a
   * result: the definition alone, null when no query lists the row. */
  hit_id?: string;
  document_id?: string;
  start_cp?: number;
  end_cp?: number;
  search?: (SearchRef & SearchOrder & { counts?: Counts; searched_at?: string }) | SearchDefinition | null;
  search_query?: string;
  /** Table of search results: the documents of its rows. */
  document_ids?: string[];
  /** Table, figure: the result as it was. */
  stat_id?: string;
  row_key?: string;
  method?: StatMethod;
  params?: Record<string, unknown>;
  scope?: StatResult["scope"];
  totals?: StatResult["totals"];
  index_versions?: Record<string, number | string>;
  computed_at?: string;
  stat_columns?: StatColumn[];
  /** A row kept before tables could be: its text alone. */
  legacy_row?: boolean;
  /** Text: the sentence of a layer, or the passage of a document of 资料. Table of 抽样编码: its layer. */
  sentence_index?: number;
  layer_id?: string;
  chunk_id?: number;
  kb_document_id?: string;
  sample?: Record<string, unknown>;
}

export interface ExampleContent {
  sentence: string;
  /** Code points of the match in the sentence. */
  match: [number, number];
  aligned: { language: string; text: string }[];
  document_title: string;
  sentence_index: number | null;
  corpus_name: string;
}

export interface TableContent {
  /** `type`: missing on tables of before, whose cells are words. */
  columns: { key: string; label: string; type?: StatColumn["type"] }[];
  /** The values as computed, in the order of the columns. */
  rows: (string | number | boolean | null)[][];
}

export interface FigureContent {
  width: "half" | "full";
}

interface ExcerptBase {
  id: string;
  project_id: string;
  title: string | null;
  text: string;
  /** One line. */
  source: string;
  /** 详情, line by line. */
  detail: string[];
  ref: ExcerptRef;
  state: ExcerptState;
  /** What the user may do with it. */
  actions: ExcerptAction[];
  note: string | null;
  /** Added before words were counted this way. */
  outdated?: boolean;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export type Excerpt = ExcerptBase &
  ({ kind: "example"; content: ExampleContent } | { kind: "table"; content: TableContent } | { kind: "figure"; content: FigureContent } | { kind: "text"; content: Record<string, never> });

/**
 * One item for the button 插入 of a row, a sentence or a passage. `text` is what flies to 摘录; the server writes the text
 * of examples and tables itself.
 */
export type ExcerptInput = { text: string } & (
  | { kind: "example"; ref: Pick<ExcerptRef, "hit_id" | "document_id" | "start_cp" | "end_cp" | "sentence_index"> & { search?: SearchRef } }
  | { kind: "table"; ref: { stat_id: string; row_key: string }; columns?: string[]; title: string }
  | { kind: "text"; ref: Pick<ExcerptRef, "document_id" | "start_cp" | "end_cp" | "sentence_index" | "layer_id" | "chunk_id" | "kb_document_id">; source: string }
);

// ---------- P2: agent ----------

export interface AgentHealth {
  ok: boolean;
  model_id?: string;
  reason?: string;
}

export interface AgentSession {
  id: string;
  project_id: string;
  owner_id: string;
  title: string;
  scope: Scope | null;
  state: "idle" | "running";
  created_at: string;
  updated_at: string;
  message_count: number;
}

/** needs_confirmation: a write tool proposed, waiting for 执行 / 取消; confirmed / declined: the user's answer. */
export type ToolState = "running" | "succeeded" | "failed" | "cancelled" | "needs_confirmation" | "confirmed" | "declined";

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  state: ToolState;
  result_summary: string;
  /** The arguments in words; absent in conversations of before, empty when there is nothing to say. */
  args_summary?: string;
  /** Why the call failed, in words. */
  error_message?: string;
  /** A confirmed call: the proposal it carries out. */
  proposal_id?: string;
  /** What the call made or found; `order`: how the rows of a search were drawn. Not in conversations of before. */
  result_ref?: { kind: string; id: string; order?: SearchOrder };
  duration_ms?: number;
  /** Confirm card text of a proposed write tool. */
  confirm?: { title: string; lines: string[] };
}

export type MessagePart = { type: "text"; text: string } | { type: "ui"; lang: string } | { type: "thinking"; text: string };

export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  parts: MessagePart[];
  tool_calls: ToolCall[];
  created_at: string;
  /** The range the turn ran on. */
  scope?: Scope | null;
  duration_ms?: number;
  /** The user stopped the run. */
  stopped?: boolean;
  /** The run failed: the `error` event it ended with. */
  error?: { code: string; message: string };
}

/** GET /agent/sessions/{id}, GET /agent/demo/sessions/{id}. A demo snapshot taken during a run reads `cancelled`. */
export type AgentSessionDetail = Omit<AgentSession, "state"> & { state: AgentSession["state"] | "cancelled"; messages: AgentMessage[] };

// ---------- P3: annotation (contracts/p3.md; token indices are 1-based, head 0 = root) ----------

export type LayerKind = "pos" | "dep" | "span" | "relation" | "alignment";
export type AnnotStatus = "suggested" | "confirmed" | "modified" | "rejected";

export interface LabelDef {
  id: string;
  /** The tag value stored in Annotation.label (e.g. NOUN, nsubj). */
  name: string;
  color?: string;
  description?: string;
  parent?: string;
}

export interface LabelSet {
  id: string;
  project_id: string | null;
  name: string;
  kind: "pos" | "dep" | "span" | "relation";
  language: string | null;
  labels: LabelDef[];
  created_at: string;
}

export interface LayerProgress {
  total: number;
  suggested: number;
  confirmed: number;
  modified: number;
  rejected: number;
  /** P5 span / relation preannotation: sentences the model could not label. */
  failed_sentences?: unknown[];
}

export interface Layer {
  id: string;
  project_id: string;
  corpus_id: string;
  corpus_name: string;
  kind: LayerKind;
  name: string;
  label_set_id: string;
  source_model: string;
  status: "created" | "preannotating" | "ready" | "failed";
  job_id: string | null;
  progress: LayerProgress;
  /** Span and relation layers: the sentences of the layer, and those that are finished. */
  sentences?: { done: number; total: number };
  documents: { total: number; done: number };
  error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** P5 (contracts/p5.md §二). */
  mode?: "single" | "multi";
  annotators?: string[];
  base_layer_id?: string | null;
  src_corpus_id?: string | null;
  tgt_corpus_id?: string | null;
  level?: "sentence" | "word" | null;
  guideline_document_id?: string | null;
  /** sample: made by 抽样编码, the hits drawn and what they were drawn from. */
  meta?: { sample?: object | null };
}

export interface LayerDocument {
  document_id: string;
  title: string;
  sentences: number;
  done: number;
  pending: number;
}

export interface Annotation {
  id: string;
  token_index: number;
  label: string | null;
  head: number | null;
  model_label: string | null;
  model_head: number | null;
  source: string;
  status: AnnotStatus;
  revision: number;
  updated_by: string | null;
  updated_at: string;
}

export interface AnnotToken {
  index: number;
  form: string;
  start_cp: number;
  end_cp: number;
  system: { pos: string | null; head: number | null; deprel: string | null };
}

export interface SentenceAnnot {
  document_id: string;
  sentence_index: number;
  text: string;
  tokens: AnnotToken[];
  annotations: Annotation[];
  status: "pending" | "done";
}

export interface CursorPage<T> {
  items: T[];
  next_cursor: string | null;
}

export interface AnnotationInput {
  document_id: string;
  sentence_index: number;
  token_index: number;
  action: "confirm" | "modify" | "reject";
  label?: string;
  head?: number;
}

export interface DiffResult {
  items: SentenceAnnot[];
  counts: { changed: number; confirmed: number; rejected: number; pending: number };
}

// ---------- P5: spans, relations, alignment, agreement (contracts/p5.md; span cps are document code points) ----------

export interface Span {
  id: string;
  start_cp: number;
  end_cp: number;
  text: string;
  label: string;
  attrs: Record<string, string> | null;
  source: string;
  status: AnnotStatus;
  model_label: string | null;
  revision: number;
  annotator_id: string | null;
  updated_at: string;
  note?: string | null;
}

export interface Relation {
  id: string;
  from_span_id: string;
  to_span_id: string;
  label: string;
  source: string;
  status: AnnotStatus;
  revision: number;
  annotator_id: string | null;
  model_label?: string | null;
}

export interface SentenceSpans {
  document_id: string;
  sentence_index: number;
  text: string;
  start_cp: number;
  end_cp: number;
  spans: Span[];
  relations: Relation[];
  /** Every required annotator annotated (rows, none suggested) or confirmed the sentence; untouched = false. */
  done?: boolean;
}

/** A span as the P20 endpoints answer it: with the sentence it starts in. */
export interface DocumentSpan extends Span {
  document_id: string;
  sentence_index: number;
  note: string | null;
  model_attrs: Record<string, string> | null;
}

/** GET /layers/{id}/documents/{doc}/spans (`relation_layer_id`, `annotator_id`): a whole document; `done` holds the
 * numbers of its finished sentences. */
export interface DocumentSpans {
  spans: DocumentSpan[];
  relations: Relation[];
  done: number[];
}

/** GET /layers/{id}/span-items (`label`, `status`, `annotator_id`, `relation_layer_id`, `cursor`, `page_size`): the spans
 * of the whole layer in text order. `sentence_end_index`: the sentence a span ends in. */
export interface SpanItem {
  span: DocumentSpan;
  document_title: string;
  sentence_end_index: number;
  relations: (Relation & { other: { id: string; text: string; sentence_index: number } })[];
}

export interface SpanItemPage extends CursorPage<SpanItem> {
  total: number;
}

/** POST /layers/{id}/spans; `attrs` and `note` bring back a deleted span. */
export interface SpanInput {
  document_id: string;
  start_cp: number;
  end_cp: number;
  label: string;
  attrs?: Record<string, string>;
  note?: string | null;
}

/** PATCH /layers/{id}/spans/{span}: the note of a span, without touching its label or status. */
export type SpanNotePatch = { action: "note"; note: string | null };

export type SpanPatch = {
  action: "confirm" | "modify" | "reject";
  label?: string;
  start_cp?: number;
  end_cp?: number;
  attrs?: Record<string, string>;
};

/** PATCH /layers/{id}/spans/{span} of a sample layer: `clear` takes the code back (not reviewed). */
export type SamplePatch = { action: "modify"; label: string } | { action: "reject" | "clear" } | SpanNotePatch;

/** Tokens arrive as strings or `{index?, form}`; indices are 1-based. */
export type PairToken = string | { index?: number; form: string };

export interface PairSide {
  document_id: string;
  sentence_index: number;
  text: string;
  tokens: PairToken[];
}

export interface Alignment {
  id: string;
  level: "sentence" | "word";
  src_tokens: number[];
  tgt_tokens: number[];
  score: number | null;
  source: string;
  status: AnnotStatus;
  revision: number;
  annotator_id: string | null;
  tgt_document_id?: string;
  tgt_sentence_index?: number;
}

/** One source sentence and one target sentence; a source sentence with several targets has several pairs, an unaligned one has tgt null. */
export interface SentencePair {
  src: PairSide;
  tgt: PairSide | null;
  alignments: Alignment[];
}

export interface AlignmentPatch {
  action: "confirm" | "modify" | "reject";
  src_tokens?: number[];
  tgt_tokens?: number[];
  tgt_sentence_index?: number;
}

export interface Agreement {
  annotators: { user_id: string; email: string; display_name?: string | null; done: number }[];
  pairwise: { a: string; b: string; kappa: number | null; n: number }[];
  alpha: number | null;
  /** n: units where at least one annotator gave the label. */
  per_label: { label: string; kappa: number | null; n?: number }[];
  /** Span layers: overlap-tolerant version. */
  lenient?: { pairwise: { a: string; b: string; kappa: number | null; n: number }[]; alpha: number | null; n?: number };
}

export type AdjudicationKind = "token" | "span" | "relation" | "alignment";

export interface Adjudication {
  layer_id?: string;
  target_kind: AdjudicationKind;
  target_key: string;
  final: unknown;
  decided_by: string;
  decided_at: string;
}

/** GET /layers/{id}/disagreements item. `adjudicated` may be a flag or the adjudication itself. */
export interface Disagreement {
  target_kind: AdjudicationKind;
  target_key: string;
  document_id?: string;
  sentence_index?: number;
  text?: string;
  /** The disputed words and their [start, end) code points in `text`. */
  target_text?: string | null;
  marks?: [number, number][];
  values: { annotator_id: string; email?: string; value: unknown }[];
  adjudicated?: boolean | Adjudication | null;
  final?: unknown;
}

/** POST /stats/alignment; field names are assumed (contract: 句对数、一对一 / 一对多 / 未对齐计数、平均词对数). */
export type AlignmentStats = Record<string, unknown>;

export interface LayerStats {
  labels: { label: string; count: number; confirmed: number; modified: number }[];
  progress: LayerProgress;
  /** Same rows as GET /layers/{id}/documents (sentences). */
  per_document: LayerDocument[];
}

// ---------- P4: knowledge base (contracts/p4.md) ----------

export type KbKind = "literature" | "guideline" | "note" | "url";
export type KbStatus = "queued" | "parsing" | "embedding" | "ready" | "failed";

/** `{page}`, `{heading_path}` or `{line}`. */
export interface KbLocator {
  page?: number;
  heading_path?: string[] | string;
  line?: number;
}

export interface KbMeta {
  author?: string;
  year?: number | string;
  pages?: number;
  label_set_id?: string;
  summary?: string;
  summary_source?: string;
  [k: string]: unknown;
}

export interface KbDocument {
  id: string;
  project_id: string;
  kind: KbKind;
  title: string;
  source: string;
  meta: KbMeta;
  status: KbStatus;
  error: string | null;
  chunk_count: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** File / URL import: the kb_import job (POST response; assumed on list rows while importing). */
  job_id?: string | null;
  /** GET /kb/documents/{id}: note / guideline body, otherwise a text preview. */
  body?: string;
  text_preview?: string;
  /** Assumed on GET of a note: its note_refs. */
  refs?: NoteRef[];
}

export interface KbChunk {
  id: string;
  document_id: string;
  ordinal: number;
  text: string;
  locator: KbLocator;
  score?: number;
}

export interface TermTranslation {
  language: string;
  text: string;
}

export interface TermExample {
  text: string;
  source: string;
  hit_id?: string;
  document_id?: string;
  start_cp?: number;
  end_cp?: number;
}

export interface Term {
  id: string;
  project_id: string;
  term: string;
  language: string;
  translations: TermTranslation[];
  definition: string | null;
  domain: string | null;
  examples: TermExample[];
  source: "manual" | "corpus" | "literature" | "model";
  status: "draft" | "confirmed";
  created_by: string;
  confirmed_by: string | null;
  created_at: string;
  updated_at: string;
}

/** GET /projects/{id}/kb/terms: `counts` by every condition except the status; `domains` of the whole project. */
export interface TermPage extends Page<Term> {
  counts: Record<Term["status"], number>;
  domains: string[];
}

type TermFields = Pick<Term, "term" | "language" | "translations" | "definition" | "domain" | "status">;
/** PATCH /kb/terms/{id}: `base` as in DocumentPatch. */
export type TermPatch = Partial<TermFields> & { base: Partial<TermFields> };

/** PATCH /projects/{id}/kb/terms → {updated}; POST …/kb/terms/delete takes the same choice → {deleted}. */
export type TermSelection = { term_ids: string[] } | { filter: TableFilter; q?: string };
export type TermBatch = TermSelection & { set: Partial<Pick<Term, "status" | "domain">> };

export type NoteRefKind = "search" | "stat" | "excerpt" | "chunk" | "term";

export interface NoteRef {
  note_id?: string;
  kind: NoteRefKind;
  ref: Record<string, unknown>;
  created_at?: string;
}

export interface KbSearchHit {
  chunk: KbChunk;
  document: { id: string; title: string; kind: KbKind; source: string };
  score: number;
  /** 相关度 for display: share of query words in the chunk and the vector similarity. */
  relevance?: "high" | "medium" | "low";
  /** Keyword-matched fragment; `<mark>` / `<b>` delimit the matches when present. */
  highlight?: string | null;
}

export interface KbSearchResult {
  items: KbSearchHit[];
  terms: Term[];
  /** EMBED_UNAVAILABLE: vector model not ready, keyword results only. */
  warning?: string | { code: string; message?: string } | null;
}

/* ---------- P9 operations (contracts/p9.md) ---------- */

/** GET /me/llm-usage: the current month; limit null = no limit. */
export interface MyLlmUsage {
  month: string;
  total_tokens: number;
  limit: number | null;
  by_source: { source: string; total_tokens: number }[];
}

/** GET /admin/llm-usage?group=user|project item. */
export interface LlmUsageRow {
  key: string;
  /** The project's name, or the user's address. */
  name: string;
  display_name?: string | null;
  total_tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  calls: number;
}

export interface LlmUsageReport {
  items: LlmUsageRow[];
  total: number;
}

/** GET /admin/projects item; deleted_at set for soft-deleted projects. */
export interface AdminProject {
  id: string;
  name: string;
  owner: { id: string; email: string; display_name: string } | null;
  members: number;
  corpora: number;
  layers: number;
  kb_documents: number;
  disk_bytes: number;
  created_at: string;
  deleted_at: string | null;
  /** The admin is an owner of this live project, so it can become the demo project (contracts/p12.md §7.1). */
  can_set_demo: boolean;
}


/** GET /admin/system. */
export interface AdminSystem {
  version: string;
  model: SystemInfo["model"] | string | null;
  embed: SystemInfo["embed"] | string | null;
  workers: { id: string; kinds: string[] | string | null; last_seen: string | null; healthy: boolean }[];
  disk: { path: string; total: number | null; free: number | null } | null;
  search_cache_bytes: number;
  data_bytes: number;
  last_backup_at: string | null;
}

/** GET /admin/audit and GET /projects/{id}/audit item. */
export interface AuditEntry {
  id: number;
  at: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_name?: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  project_id: string | null;
  project_name?: string | null;
  detail: Record<string, unknown> | null;
  ip: string | null;
}

export type FeedbackStatus = "open" | "done";

/** GET /admin/feedback item. */
export interface FeedbackItem {
  id: number;
  created_at: string;
  user: { id: string; email: string; display_name: string } | null;
  project_id: string | null;
  project_name?: string | null;
  page: string;
  app_version: string;
  text: string;
  status: FeedbackStatus;
  admin_note: string;
  handled_at: string | null;
}

/** GET /me/deleted-projects item: own projects deleted within the restore window. */
export interface DeletedProject {
  id: string;
  name: string;
  deleted_at: string;
  /** It can be restored until then. */
  purge_at: string;
}

/* ---------- P12: demo project and invite links (contracts/p12.md) ---------- */

/** GET /demo (public). Closed: open false, project fields null, no conversations; signup_hint is always the text in effect. */
export interface DemoInfo {
  open: boolean;
  project_id: string | null;
  project_name: string | null;
  signup_hint: string;
  conversations: { id: string; title: string }[];
}

/** GET /admin/demo. signup_hint is the saved text, null when the default applies. */
export interface AdminDemo {
  project: {
    id: string;
    name: string;
    owner_email: string;
    owner_name?: string | null;
    corpora: number;
    layers: number;
    documents: number;
    members: number;
    /** saved searches; the newest one is where demo visitors land */
    queries: number;
  } | null;
  conversation_ids: string[];
  signup_hint: string | null;
}

export type InviteStatus = "valid" | "expired" | "used_up" | "revoked";

/** GET /admin/invites item. The token builds the link; the list never shows it. */
export interface AdminInvite {
  id: string;
  note: string;
  used: number;
  max_uses: number;
  expires_at: string;
  status: InviteStatus;
  token: string;
  created_at: string;
}

/** GET /invites/{token} (public). */
export interface InviteInfo {
  status: InviteStatus;
  note: string;
  remaining: number;
  max_uses: number;
  expires_at: string;
}

/** GET /admin/invites/{id}/users item. */
export interface InviteUser {
  display_name: string;
  email: string;
  created_at: string;
}
