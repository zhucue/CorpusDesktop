import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Checkbox, Form, Input, Modal, Popover, Segmented, Select, Space } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  ApiError,
  api,
  errorCode,
  errorText,
  type CollocateCondition,
  type Hit,
  type Job,
  type MetadataField,
  type ParseCorpus,
  type ParseResult,
  type Project,
  type SavedQuery,
  type Scope,
  type SearchDefinition,
  type SearchRequest,
  type SearchScope,
  type SearchSort,
  type Span,
} from "../../api";
import { ErrorAlert, Empty, IndexPendingNote, OutdatedNote, QueryChip, Tip } from "../../components/common";
import { IndexNotice } from "../../components/common/IndexNotice";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { conditionTerms, hasPos, KwicTable, shownAt, type KwicMark, type KwicRow } from "../../components/results/Kwic";
import { labelColor } from "../../components/annot/spans";
import { useEvidence } from "../../components/global/evidence";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useShell } from "../../components/shell/shell";
import { corpusBlock, corpusUsable } from "../../lib/corpusReady";
import { canEdit, canWriteTerms, describeScope, EDITORS_ONLY, normalizeScope, useCorpora, useMe, useProjectId, useSubcorpora } from "../../lib/data";
import { fmt, fmtShortTime } from "../../lib/format";
import { useExportJob } from "../../lib/exportJob";
import { JobWait } from "../../lib/jobWait";
import { posLegend } from "../../lib/pos";
import { distRows, type DistRow } from "../stats/columns";
import { useStatJob } from "../stats/useStatJob";
import { defaultLayer, useLabelSets, useLayers } from "../annotate/data";
import ContextInspector, { hitEvidence, sentenceNumbers } from "./ContextInspector";
import SentenceTree from "./SentenceTree";
import TermExampleButton from "../knowledge/TermExampleButton";
import { useDebounced } from "../../lib/useDebounced";
import { searchRef } from "./definition";
import { conditionNames, loadHistory, pushHistory, sameHistoryEntry, type HistoryEntry } from "./history";
import { savedSearchView, saveSearchView } from "./lastSearch";
import { queryExample, wordExample } from "./examples";
import { kindsRead, type LayerChoice, savedQueryLink, searchLink } from "./links";
import { distributionFields, fieldLabel, filterText } from "./fields";
import { posGroups } from "./posTags";
import { guessScript, scriptLabel } from "./script";
import { sortNote, useCountPoll, type SearchCounts, type SearchPage } from "./countPoll";
import { withCondition } from "./condition";
import {
  AlignedInput,
  AnalyzeMenu,
  conditionOff,
  ExportMenu,
  hasPosition,
  isExpired,
  OffTip,
  parseAlignedParam,
  parseErrorText,
  parseCollocateParam,
  POSITION_OFF,
  SampleDialog,
  SuggestButton,
  useAlignedParse,
} from "./SearchTools";
import SemanticSearch from "./SemanticSearch";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { useDemoLanding } from "../demo/landing";
import "./search.css";

const PAGE_SIZE = 50;

/** Syntax chips: up to five show on the query card after 词性 ▾, the rest sit under 更多语法 ▾. */
const CHIPS_SHOWN = 5;
/** What the second row of the query card needs besides those chips (a chip takes about 50): the rest of the syntax, a
 * usual parse line and 不跨句、不跨标点; 区分大小写; for Chinese also 匹配方式 and 简繁通查; 标注层 when folded. */
const ROW_WIDTH = { base: 640, cased: 100, chinese: 290, layers: 80 };
/** With every switch and no chips, the row keeps to one line from this width on, the parse cut short; below it the
 * switches go to the next line. */
const ONE_LINE = 800;
/** Below this viewport a range in Chinese and other languages, which shows every switch, keeps no chips on the card. */
const WIDE = 1440;
const EXACT = '"精确"';
const CHIPS: [string, string, string][] = [
  ["词/n", "/n", "词 + 词性"],
  ["$3", " $3 ", "中间最多 3 个词"],
  ["+条件", " +", "同句须出现"],
  ["-排除", " -", "同句不出现"],
  [EXACT, '""', "引号内的词不转换简繁"],
  ["$2-5", " $2-5 ", "中间 2 到 5 个词"],
  ["|", "|", "或"],
  ["*", "*", "任意词"],
  ["?", "?", "任意一个字符"],
  ["{pos=}", "{pos=}", "词性属性，可接在词后"],
  ["{dep=}", "{dep=}", "依存关系，可接在词后"],
  ["{lemma=}", "{lemma=}", "词元"],
  ["[标签]", "[]", "片段标签：[时态]、词[时态]、[时态:k=v]"],
];

const SORTS: [SearchSort, string][] = [
  ["right3", "右 1 › 右 2 › 右 3"],
  ["left3", "左 1 › 左 2 › 左 3"],
  ["position", "出处"],
  ["random", "随机"],
];

type CtxMode = "word" | "char" | "sentence" | "paragraph";

/** Why row actions and the hits export are off: the rows are the previous search's page. */
const PENDING_OFF = "检索完成后可用";
const COUNT_FAILED = "计数失败，请缩小范围或加条件";
const CASE_TIP = "查询式、搭配词和“译文含”区分；+、- 条件和“译文不含”不区分";
const CHANGED_OFF = "范围或查询式已改，请重新检索";
const CROSS_SENTENCE_OFF = "命中跨句，术语例句和证据篮只收单句";

const NOT_SUBSTRING = "按字符匹配只用于单个、不带通配符的中文词";

/** The orders by neighbouring words, which can list the patterns by frequency or alphabet. */
const byNeighbour = (s: SearchSort) => s === "right3" || s === "left3";
const contextOf = (m: CtxMode): SearchRequest["context"] => (m === "word" ? { unit: "word", size: 10 } : { unit: m, size: 40 });

type WithLanguages = { language?: string; meta?: { languages?: string[] } } | null | undefined;
const isZh = (l: string) => /^(zh|cmn|zho|chi)\b/i.test(l ?? "");
/** Languages of the documents from the index profile, else the corpus's declared one. */
const languagesOf = (c: WithLanguages) => (c?.meta?.languages?.length ? c.meta.languages : [c?.language ?? ""]);
/** Corpus has Chinese text. */
const zhCorpus = (c: WithLanguages) => languagesOf(c).some(isZh);
/** Corpus has text in other languages than Chinese, which has upper and lower case. */
const casedCorpus = (c: WithLanguages) => languagesOf(c).some((l) => !isZh(l));

/** What a link or a history entry sets on the query card besides the query and its range. */
interface Conditions {
  match: "word" | "substring";
  noCross: boolean | null;
  variants: boolean;
  caseSensitive: boolean;
  sort: SearchSort;
  sortMode: "freq" | "alpha";
  collocate: CollocateCondition | null;
  aligned: SearchRequest["aligned"] | null;
}

function conditionsOf(p: URLSearchParams): Conditions {
  const nc = p.get("nc");
  const sort = p.get("sort");
  return {
    match: p.get("match") === "substring" ? "substring" : "word",
    noCross: nc === "1" ? true : nc === "0" ? false : null,
    variants: p.get("variants") === "1",
    caseSensitive: p.get("cs") === "1",
    sort: sort === "left3" || sort === "position" || sort === "random" ? sort : "right3",
    sortMode: p.get("sort_mode") === "alpha" ? "alpha" : "freq",
    collocate: parseCollocateParam(p.get("collocate")),
    aligned: parseAlignedParam(p.get("aligned")),
  };
}

type ParseBody = Pick<SearchRequest, "query" | "match" | "aligned"> & { scope?: SearchScope };
const parseOptions = (body: ParseBody) => ({
  queryKey: ["parse", body.match, body.query, body.scope ? JSON.stringify(body.scope) : "", body.aligned ? JSON.stringify(body.aligned) : ""],
  queryFn: () => api.post<ParseResult>("/search/parse", body),
  staleTime: Infinity,
  meta: { background: true },
});

/** The export takes the conditions of the search, not the view of its page. */
function exportConditions(r: SearchRequest) {
  const { search_id: _id, context: _context, page: _page, page_size: _size, include_tokens: _tokens, ...conditions } = r;
  return conditions;
}

/** Spans of a KWIC page's sentences, one request per page (POST /search/span-marks). */
type SpanMarks = { items: { document_id: string; sentence_index: number; spans: Pick<Span, "start_cp" | "end_cp" | "label" | "status">[] }[] };

/** Insert `snippet` at the caret; "" and [] place the caret inside, {k=} before the brace. */
export function insertAt(value: string, start: number, end: number, snippet: string): { value: string; caret: number } {
  const next = value.slice(0, start) + snippet + value.slice(end);
  const caret = snippet === '""' || snippet === "[]" ? start + 1 : snippet.endsWith("=}") ? start + snippet.length - 1 : start + snippet.length;
  return { value: next, caret };
}

const ATTR_NAMES: Record<string, string> = { pos: "词性", dep: "依存", lemma: "词元" };

/** Token attribute constraints in a query: {pos=v,dep=root} → [["pos","v"],["dep","root"]]. */
export function attrPairs(q: string): [string, string][] {
  const out: [string, string][] = [];
  for (const m of q.matchAll(/\{([^{}]*)\}/g))
    for (const part of m[1].split(",")) {
      const eq = part.indexOf("=");
      if (eq > 0) out.push([part.slice(0, eq).trim(), part.slice(eq + 1).trim()]);
    }
  return out;
}

export function ParseLine({
  query,
  parse,
  error,
  searched,
  ready = true,
  onSuggest,
}: {
  query: string;
  parse: ParseResult | undefined;
  error: unknown;
  /** 简繁通查: the query as searched, each Han word with its other spellings */
  searched?: string | null;
  /** false while the corpus has no index or the translation condition is refused: the query reads fine but cannot be searched */
  ready?: boolean;
  /** search with the rewritten query of the error */
  onSuggest?: (query: string) => void;
}) {
  if (!query) return <span className="muted">输入查询式</span>;
  if (error) return <span className="bad">{errorText(error)}</span>;
  // the parse of the query and range on screen has not returned yet
  if (!parse) return <span className="muted">解析中…</span>;
  // the translation condition is refused under its own box: this query reads fine
  if (parse.error?.field === "aligned.query") return <QueryChip q={query} />;
  if (!parse.ok && parse.error) {
    // the query itself is fine, the way of matching does not take it
    if (parse.error.code === "VALIDATION_ERROR")
      return (
        <span className="bad">
          <Icon name="alert" size={14} />
          {parse.error.message}
        </span>
      );
    const chars = Array.from(query);
    const p = parse.error.position;
    return (
      <>
        <span className="bad">
          <Icon name="alert" size={14} />
          {parseErrorText(parse.error)}
        </span>
        {parse.error.suggestion && onSuggest ? (
          <SuggestButton query={parse.error.suggestion} onSearch={onSuggest} />
        ) : (
          <span className="q">
            {chars.slice(0, p).join("")}
            <span className="caret-mark">{chars[p] ?? " "}</span>
            {chars.slice(p + 1).join("")}
          </span>
        )}
      </>
    );
  }
  if (searched)
    return (
      <>
        <span className="tag t-run">简繁</span>
        <QueryChip q={searched} />
      </>
    );
  return (
    <>
      {/* 主查询 names the anchor only beside same-sentence conditions */}
      {parse.conditions.length > 0 && <span className="tag t-run">主查询</span>}
      <QueryChip q={parse.anchor} />
      {attrPairs(parse.anchor).map(([k, v], i) => (
        <span key={`attr${i}`} className="tag t-line attr-tag">
          {ATTR_NAMES[k] ?? k} <b className="mono">{v}</b>
        </span>
      ))}
      {parse.conditions.map((c, i) => (
        <span key={i} className="row" style={{ gap: 6 }}>
          <span className={`tag ${c.op === "-" ? "t-warn" : "t-gray"}`} style={{ marginLeft: 6 }}>
            {c.op === "+" ? "同句含" : "同句不含"}
          </span>
          <QueryChip q={c.text} />
        </span>
      ))}
      {ready && (
        <span className="ok" style={{ marginLeft: 8 }}>
          <Icon name="check" size={14} />
          可检索
        </span>
      )}
    </>
  );
}

/**
 * Counts of the search, one line at the top of the result card: 命中 n 次 · n 句 · n 篇.
 * Final values straight away: rolling from the previous search's count read as a wrong number (QA Q24).
 */
export function SummaryCounts({
  counts,
  searching,
  note,
}: {
  counts: SearchCounts | null;
  /** A new search is running: the previous counts are not shown. */
  searching?: boolean;
  /** The translation condition, e.g. 译文含 translate. */
  note?: string;
}) {
  const pending = searching ? "检索中" : !counts ? "检索中" : !counts.complete ? (counts.failed ? "未完成" : "计算中") : null;
  return (
    <div className="sum-counts" role="status" aria-label="计数">
      <span className="sum-k">命中</span>
      {pending ? (
        <span className="sum-pending">{pending}</span>
      ) : (
        <>
          <b className="num">{fmt(counts!.hits)}</b>
          <span>次</span>
          <span className="sum-sep">·</span>
          <b className="num">{fmt(counts!.sentences)}</b>
          <span>句</span>
          <span className="sum-sep">·</span>
          <b className="num">{fmt(counts!.documents)}</b>
          <span>篇</span>
        </>
      )}
      {note && <span className="tag t-info sum-note">{note}</span>}
    </div>
  );
}

/** Common tags first (the ones most queries use), then the rest of the corpus's tagset. */
const COMMON_POS = ["n", "v", "a", "d", "p", "r", "m", "q", "NOUN", "VERB", "ADJ", "ADV", "ADP", "PRON", "NUM", "PROPN"];

/** Tagset names as researchers know them (jieba writes the PKU tags). */
function tagsetText(name: string): string {
  if (/jieba|pku/i.test(name)) return "北大词性";
  if (/^u?pos$|^ud|universal/i.test(name)) return "UD 通用词性";
  return name;
}

/** 插入 → 词性: the POS tags of the searched corpus's index, inserted as /TAG at the caret (QA Q21). */
function PosPicker({ info, word, onInsert }: { info: ParseCorpus | undefined; /** an example in the language searched */ word: string; onInsert: (snippet: string) => void }) {
  const [open, setOpen] = useState(false);
  const tags = info ? posGroups(info.pos_tags) : [];
  const common = COMMON_POS.map((c) => tags.find((t) => t.tag === c)).filter((t) => !!t);
  const rest = tags.filter((t) => !common.includes(t));
  const chip = (t: { tag: string; name: string }) => (
    <button
      key={t.tag}
      className="chip"
      type="button"
      onClick={() => {
        setOpen(false);
        onInsert(`/${t.tag}`);
      }}
    >
      <span className="mono">{t.tag}</span>
      {t.name && <span className="muted"> {t.name}</span>}
    </button>
  );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomLeft"
      content={
        <div className="pos-pick">
          <div className="small muted">
            {info ? `${tagsetText(info.tagset_name)} · 写作 词/标签，如 ${word}/${tags.find((t) => t.tag === "NOUN" || t.tag === "n")?.tag ?? tags[0]?.tag ?? "n"}` : "选择语料库后列出词性"}
          </div>
          {common.length > 0 && (
            <>
              <div className="pos-pick-h">常用</div>
              <div className="row wrap" style={{ gap: 4 }}>
                {common.map(chip)}
              </div>
            </>
          )}
          {rest.length > 0 && (
            <>
              {common.length > 0 && <div className="pos-pick-h">全部</div>}
              <div className="row wrap pos-pick-all" style={{ gap: 4 }}>
                {rest.map(chip)}
              </div>
            </>
          )}
        </div>
      }
    >
      <button className="chip" type="button" aria-label="插入词性" aria-haspopup="dialog" title={info ? `词性体系 ${info.tagset_name}` : undefined}>
        词性
        <Icon name="down" size={12} />
      </button>
    </Popover>
  );
}

/** How many syntax chips fit beside the rest of the row, so that the query card keeps to two rows. `full`: the range
 * shows every switch; below 1440 the row then keeps no chips and, where it fits, to one line (`tight`). */
function useChipsShown(rest: number, full: boolean, folded: boolean) {
  const [width, setWidth] = useState(Infinity);
  const observer = useRef<ResizeObserver | null>(null);
  const row = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    setWidth(el.clientWidth);
    observer.current = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.current.observe(el);
  }, []);
  // a change of the viewport changes the row's width too
  const tight = full && window.innerWidth < WIDE && width >= ONE_LINE + (folded ? ROW_WIDTH.layers : 0);
  return { row, tight, shown: tight ? 0 : Math.max(0, Math.min(CHIPS_SHOWN, Math.floor((width - rest) / 50))) };
}

/** What a chip does, by the language searched: only Chinese words are converted between scripts. */
const chipTip = (label: string, tip: string, zh: boolean) => (label === EXACT && !zh ? '"the" 与 the 相同，不区分大小写' : tip);

/** 更多语法 ▾: the syntax chips beyond those on the card, each with what it does. */
function MoreSyntax({ from, zh, onInsert }: { from: number; zh: boolean; onInsert: (snippet: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomLeft"
      content={
        <div className="syntax-list" role="group" aria-label="更多语法">
          {/* one row per syntax: the chip to insert, what it does */}
          {CHIPS.slice(from).map(([label, snippet, tip]) => (
            <button
              key={label}
              className="syntax-item"
              type="button"
              aria-label={`${label}：${chipTip(label, tip, zh)}`}
              onClick={() => {
                setOpen(false);
                onInsert(snippet);
              }}
            >
              <span className="chip">{label}</span>
              <span className="syntax-tip">{chipTip(label, tip, zh)}</span>
            </button>
          ))}
        </div>
      }
    >
      <button className="chip ui" type="button" aria-haspopup="dialog" aria-expanded={open}>
        更多语法
        <Icon name="down" size={12} />
      </button>
    </Popover>
  );
}

/** A folded option row of the query card (标注层, 译文条件): one light tag until opened or set. */
function FoldTag({ label, title, onOpen }: { label: string; title?: string; onOpen: () => void }) {
  return (
    <button className="chip ui fold-tag" type="button" aria-expanded={false} title={title} onClick={onOpen}>
      {label}
      <Icon name="down" size={12} />
    </button>
  );
}

/** 分布 [字段 ▾] [计算] at the right of the summary bar; the distribution is computed only when asked
 * (stats.distribution job) and opens under the bar. */
function DistributionPick({
  fields,
  selected,
  onSelect,
  onRun,
  field,
  running,
  job,
  error,
  off,
}: {
  off?: string;
  /** the distribution job, for its place in the queue */
  job?: Job;
  fields: string[];
  selected: string;
  onSelect: (field: string) => void;
  onRun: () => void;
  field: string | null;
  running: boolean;
  error: unknown;
}) {
  return (
    <div className="sum-dist" role="group" aria-label="分布" title={off}>
      <span className="sum-k">分布</span>
      <Select
        size="small"
        value={selected}
        onChange={onSelect}
        options={fields.map((f) => ({ value: f, label: fieldLabel(f) }))}
        style={{ width: 120 }}
        aria-label="分布字段"
        disabled={!!off}
      />
      {running ? (
        <span className="small muted tnum">
          <JobWait job={job}>计算中</JobWait>
        </span>
      ) : (
        (selected !== field || !!error) && (
          <DemoGuard action="statsCompute">
            <button className="btn xs" type="button" disabled={!!off} title={off} onClick={onRun}>
              计算
            </button>
          </DemoGuard>
        )
      )}
    </div>
  );
}

/** The computed distribution under the summary bar: legend with counts, then the bar; a part filters the hits. */
function DistributionRow({
  field,
  rows,
  running,
  error,
  picked,
  onPick,
  disabled,
}: {
  field: string;
  rows: DistRow[] | undefined;
  running: boolean;
  error: unknown;
  picked: number | null;
  onPick: (i: number | null) => void;
  disabled?: boolean;
}) {
  const total = rows?.reduce((s, r) => s + (r.hits ?? 0), 0) ?? 0;
  if (error)
    return (
      <div className="dist-row">
        <ErrorAlert error={error} />
      </div>
    );
  if (!rows)
    return running ? (
      <div className="dist-row">
        <span className="prog indet thin">
          <i />
        </span>
      </div>
    ) : null;
  // no hit has a value of the field: no empty bar, one short line
  if (!rows.length || total === 0)
    return (
      <div className="dist-row">
        <span className="small muted">无{fieldLabel(field)}数据</span>
      </div>
    );
  return (
    <div className="dist-row" aria-label={`按${fieldLabel(field)}分布`}>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="dist-legend">
          {rows.map((r, i) => (
            <span key={i} data-c={(i % 8) + 1}>
              <i />
              {r.label} <b className="num" style={{ fontWeight: 500 }}>{fmt(r.hits ?? 0)}</b>
            </span>
          ))}
        </div>
        {picked != null && rows[picked] && (
          <span className="filter-chip">
            {fieldLabel(field)} = {rows[picked].label}
            <button type="button" aria-label="清除筛选" disabled={disabled} onClick={() => onPick(null)}>
              <Icon name="x" size={14} />
            </button>
          </span>
        )}
      </div>
      <div className={`distbar ${picked != null ? "filtered" : ""}`} role="group" aria-label="按分布筛选">
        {rows.map((r, i) =>
          (r.hits ?? 0) > 0 ? (
            <Tip key={i} title={`${r.label} · ${fmt(r.hits ?? 0)} 次 · ${((((r.hits ?? 0) / total) * 100)).toFixed(1)}%`}>
              <button
                type="button"
                data-c={(i % 8) + 1}
                className={picked === i ? "on" : ""}
                style={{ ["--w" as string]: r.hits ?? 0, ["--i" as string]: i }}
                aria-pressed={picked === i}
                aria-label={`${r.label} ${r.hits} 次`}
                disabled={disabled}
                onClick={() => onPick(picked === i ? null : i)}
              />
            </Tip>
          ) : null,
        )}
      </div>
    </div>
  );
}

function Pager({ page, pages, onChange, disabled }: { page: number; pages: number; onChange: (p: number) => void; disabled?: boolean }) {
  const list: (number | "…")[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) list.push(p);
    else if (list[list.length - 1] !== "…") list.push("…");
  }
  return (
    <div className="pager" role="navigation" aria-label="分页">
      <button type="button" aria-label="上一页" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>
        <Icon name="left" size={14} />
      </button>
      {list.map((p, i) =>
        p === "…" ? (
          <button key={`e${i}`} type="button" disabled>
            …
          </button>
        ) : (
          <button key={p} type="button" aria-current={p === page ? "page" : undefined} disabled={disabled} onClick={() => onChange(p)}>
            {p}
          </button>
        ),
      )}
      <button type="button" aria-label="下一页" disabled={disabled || page >= pages} onClick={() => onChange(page + 1)}>
        <Icon name="right" size={14} />
      </button>
    </div>
  );
}

function HistoryPanel({
  open,
  items,
  current,
  onPick,
  onClose,
  scopeName,
}: {
  open: boolean;
  items: HistoryEntry[];
  /** the search on screen, as it is entered */
  current: HistoryEntry | null;
  onPick: (h: HistoryEntry) => void;
  onClose: () => void;
  /** The range's current name (corpora loaded), else the name saved with the entry. */
  scopeName: (h: HistoryEntry) => string;
}) {
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (e.target instanceof HTMLElement && !e.target.closest(".hist, [data-hist-btn]")) onClose();
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, onClose]);
  return (
    <>
    <div className={`hist-mask ${open ? "open" : ""}`} aria-hidden onClick={onClose} />
    <aside className={`hist ${open ? "open" : ""}`} aria-label="查询历史" aria-hidden={!open}>
      <div className="card-head">
        <h2 className="sec-title grow">查询历史</h2>
        <span className="small muted">最近 {items.length} 条</span>
        <button className="btn ghost icon" type="button" aria-label="关闭查询历史" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="hist-list">
        {items.length === 0 && <Empty icon="history" text="暂无查询历史" />}
        {items.map((h, i) => {
          const isCurrent = !!current && sameHistoryEntry(h, current);
          return (
            <button
              key={`${h.query}-${i}`}
              className={`hist-item ${isCurrent ? "on" : ""}`}
              type="button"
              style={{ ["--i" as string]: i }}
              onClick={() => onPick(h)}
              tabIndex={open ? 0 : -1}
            >
              <QueryChip q={h.query} />
              <span className="num">{h.hits != null ? `${fmt(h.hits)} 次` : ""}</span>
              <span className="meta">
                {[scopeName(h), ...conditionNames(h)].join(" · ")}
              </span>
              <span className="meta" style={{ textAlign: "right" }}>
                {fmtShortTime(h.at)}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
    </>
  );
}

function parseScopeParam(s: string | null): SearchScope | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && ("corpus_id" in v || "subcorpus_id" in v) ? (v as SearchScope) : null;
  } catch {
    return null;
  }
}

/** The search a distribution describes: its query, range and the conditions that decide its hits. */
type DistBase = SearchDefinition;
/** A distribution asked for: its field, and the index of the search it describes. */
interface DistRun {
  field: string;
  version: string;
}
type LayerPick = LayerChoice & {
  corpus: string | null;
  /** The index was asked for by a link, for its query only: the user's next query takes the default layer again. */
  linked?: boolean;
};
const LAYER_KINDS = ["pos", "dep", "span"] as const;

/** The condition switches of the query card. */
interface Switches {
  match: "word" | "substring";
  noCross: boolean | null;
  variants: boolean;
  caseSensitive: boolean;
  layerPick: LayerPick;
}

/** One range as the page compares it: normalized, with the document-position part it is narrowed to. */
const rangeKey = (s: SearchScope | null) => JSON.stringify([normalizeScope(s), hasPosition(s) ? (s as { position?: unknown }).position : null]);

/** The page state kept between visits (lastSearch.ts). */
interface SearchView {
  /** the link of the search on screen */
  params: string;
  /** the shell range when left */
  shellScopeKey: string;
  /** the search on screen was found expired: restored read-only, with nothing requested until 重新检索 */
  expired: unknown;
  outdated: boolean;
  match: "word" | "substring";
  noCross: boolean | null;
  variants: boolean;
  caseSensitive: boolean;
  query: string;
  mode: "query" | "semantic";
  tempScope: SearchScope | null;
  collocate: CollocateCondition | null;
  ctxPick: CtxMode | null;
  sort: SearchSort;
  sortMode: "freq" | "alpha";
  req: SearchRequest | null;
  runId: number;
  within: string;
  withinOp: "+" | "-";
  withinBase: string | null;
  posOn: boolean;
  distBase: DistBase | null;
  picked: number | null;
  distPick: string | null;
  distRuns: Record<string, DistRun>;
  alignedOp: "+" | "-";
  alignedQuery: string;
  layerPick: LayerPick;
  held: Switches | null;
  layersOpen: boolean;
  distOrigin: SearchRequest | null;
}

export default function Search() {
  const projectId = useProjectId();
  const qc = useQueryClient();
  const { message } = App.useApp();
  const shell = useShell();
  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.get<Project>(`/projects/${projectId}`),
    enabled: !!projectId,
    meta: { background: true },
  });
  const corpora = useCorpora(projectId);
  const subcorpora = useSubcorpora(projectId);
  const [params, setParams] = useSearchParams();
  const shellScopeKey = `${JSON.stringify(shell.scope ?? null)}#${shell.scopePicks ?? 0}`;
  // Back on 检索 without a link (nav, palette): the search as it was left in this project. A range switched elsewhere
  // since clears its temporary filter and collocate, as a switch on this page does.
  const [restored] = useState<SearchView | undefined>(() => {
    const v = params.toString() ? undefined : savedSearchView<SearchView>(qc, projectId);
    return v && v.shellScopeKey !== shellScopeKey ? { ...v, tempScope: null, collocate: null } : v;
  });

  const [match, setMatch] = useState<"word" | "substring">(restored?.match ?? "word");
  // 不跨句、不跨标点: null until the user changes it, the server's default for the query meanwhile
  const [noCross, setNoCross] = useState<boolean | null>(restored?.noCross ?? null);
  const [variants, setVariants] = useState(restored?.variants ?? false);
  const [caseSensitive, setCaseSensitive] = useState(restored?.caseSensitive ?? false);
  const [query, setQuery] = useState(restored?.query ?? "");
  const [mode, setMode] = useState<"query" | "semantic">(restored?.mode ?? "query");
  const [tempScope, setTempScope] = useState<SearchScope | null>(restored?.tempScope ?? null); // filtered scope from stats links
  const [collocate, setCollocate] = useState<CollocateCondition | null>(restored?.collocate ?? null);
  // null: the default of the corpus searched, 整句 for parallel corpora and 10 词 for the others
  const [ctxPick, setCtxPick] = useState<CtxMode | null>(restored?.ctxPick ?? null);
  const [sort, setSort] = useState<SearchSort>(restored?.sort ?? "right3");
  const [sortMode, setSortMode] = useState<"freq" | "alpha">(restored?.sortMode ?? "freq");
  const [req, setReq] = useState<SearchRequest | null>(restored?.req ?? null);
  // part of the results' cache key: a restored search shows the page it left without searching again
  const [runId, setRunId] = useState(restored?.runId ?? 0);
  // A search found expired (its export, a page or its count answered 409, here or before leaving the page): its rows stay on screen read-only, and nothing is requested, until 重新检索 runs a new search.
  const [expired, setExpired] = useState<unknown>(restored?.expired ?? null);
  // opened from a query saved before words were counted this way: only its query and range are filled in
  const [outdated, setOutdated] = useState(restored?.outdated ?? false);
  const [selected, setSelected] = useState<string | null>(null);
  const [within, setWithin] = useState(restored?.within ?? "");
  const [withinOp, setWithinOp] = useState<"+" | "-">(restored?.withinOp ?? "+");
  // the query before 结果内筛选 added its condition; restored when the filter is cleared
  const [withinBase, setWithinBase] = useState<string | null>(restored?.withinBase ?? null);
  const [posOn, setPosOn] = useState(restored?.posOn ?? false);
  const [histOpen, setHistOpen] = useState(false);
  // history per account and project (contracts/p12.md §7.1)
  const me = useMe().data;
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory(me, projectId));
  const [saving, setSaving] = useState(false);
  const [distBase, setDistBase] = useState<DistBase | null>(restored?.distBase ?? null);
  const [picked, setPicked] = useState<number | null>(restored?.picked ?? null);
  const [distPick, setDistPick] = useState<string | null>(restored?.distPick ?? null); // field chosen in the select
  const [distRuns, setDistRuns] = useState<Record<string, DistRun>>(restored?.distRuns ?? {}); // by search (its definition)
  const [expanded, setExpanded] = useState<string | null>(null);
  const [alignedOp, setAlignedOp] = useState<"+" | "-">(restored?.alignedOp ?? "+");
  const [alignedQuery, setAlignedQuery] = useState(restored?.alignedQuery ?? "");
  const [sampling, setSampling] = useState(false);
  const [sampleSet, setSampleSet] = useState<string>();
  const [layerPick, setLayerPick] = useState<LayerPick>(restored?.layerPick ?? { corpus: null });
  // the switches the results were searched with, kept once one is changed while the results are not those of the query
  // and range on the card
  const [held, setHeld] = useState<Switches | null>(restored?.held ?? null);
  // the query a link or history entry brought its own 不跨句、不跨标点 with, until the query's default is known
  const replayedCross = useRef<string | null>(null);
  // 标注层 row of the query card: a light tag until opened, open while a layer other than the default is chosen
  const [layersOpen, setLayersOpen] = useState(restored?.layersOpen ?? false);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastParams = useRef<string>("");
  // the search a distribution part's examples replaced; restored when the pick is cleared
  const distOrigin = useRef<SearchRequest | null>(restored?.distOrigin ?? null);
  // shell range set by a replay (link, history, saved query): keeps the conditions restored with it
  const replayScope = useRef<string | null>(null);

  const scope: SearchScope | null = tempScope ?? shell.scope;
  const allCorpora = corpora.data?.items ?? [];
  const allSubs = subcorpora.data?.items ?? [];
  const info = describeScope(scope, allCorpora, allSubs);
  const zh = zhCorpus(info.corpus);
  // 区分大小写 is for text that has case; chosen, it stays in sight whatever the range
  const caseShown = caseSensitive || casedCorpus(info.corpus);
  const parallel = !!info.corpus?.parallel;
  const block = corpusBlock(info.corpus);
  // a document-position part (B06): search and its CSV / XLSX export only; the other tools are off
  const semanticOff = hasPosition(scope) ? POSITION_OFF : block?.text;
  const shownMode = semanticOff ? "query" : mode;
  const corpusOf = (sc: SearchScope) => describeScope(sc, allCorpora, allSubs).corpus;
  const ctxOf = (sc: SearchScope): CtxMode => ctxPick ?? (corpusOf(sc)?.parallel ? "sentence" : "word");

  /* ---------- annotation layers for {pos=} / {dep=} (default: latest ready layer of the corpus) ---------- */
  const layersQ = useLayers(projectId);
  const allLayers = layersQ.data ?? [];
  const labelSetsQ = useLabelSets(projectId);
  const corpusLayers = allLayers.filter((l) => l.corpus_id === info.corpus?.id && l.status === "ready");
  const layerOf = (cid: string | undefined, kind: "pos" | "dep" | "span", pick = layerPick): string | null => {
    const p = pick.corpus === cid ? pick[kind] : undefined;
    return p === undefined ? (defaultLayer(allLayers, cid, kind)?.id ?? null) : p;
  };
  const pickLayer = (kind: "pos" | "dep" | "span") => layerOf(info.corpus?.id, kind);
  const posLayer = pickLayer("pos");
  const depLayer = pickLayer("dep");
  const spanLayer = pickLayer("span");
  const layerKinds = LAYER_KINDS.filter((k) => corpusLayers.some((l) => l.kind === k));
  // a layer other than the corpus default (latest ready layer) counts as set
  const layersSet = layerKinds.some((k) => pickLayer(k) !== (defaultLayer(allLayers, info.corpus?.id, k)?.id ?? null));
  const showLayers = layerKinds.length > 0 && (layersOpen || layersSet);
  const layersFolded = layerKinds.length > 0 && !showLayers;
  const chips = useChipsShown(
    ROW_WIDTH.base + (caseShown ? ROW_WIDTH.cased : 0) + (zh ? ROW_WIDTH.chinese : 0) + (layersFolded ? ROW_WIDTH.layers : 0),
    zh && caseShown,
    layersFolded,
  );
  // the folded tag names the layers in effect on hover
  const layerNames = layerKinds
    .map((k) => corpusLayers.find((l) => l.id === pickLayer(k)))
    .filter((l) => !!l)
    .map((l) => `${l.kind === "pos" ? "词性" : l.kind === "dep" ? "依存" : "片段"}：${l.name}`)
    .join("；");
  function layersFor(sc: SearchScope, pick = layerPick): SearchRequest["layers"] | undefined {
    const cid = corpusOf(sc)?.id;
    const [pos, dep, span] = LAYER_KINDS.map((k) => layerOf(cid, k, pick));
    return pos || dep || span ? { ...(pos ? { pos } : {}), ...(dep ? { dep } : {}), ...(span ? { span } : {}) } : undefined;
  }
  /** The choices a link has to carry: those that are not the corpus's default. */
  function chosenLayers(sc: SearchScope, pick = layerPick): LayerChoice | undefined {
    const cid = corpusOf(sc)?.id;
    if (!cid || pick.corpus !== cid) return undefined;
    const chosen = LAYER_KINDS.filter((k) => pick[k] !== undefined && (!layersQ.data || pick[k] !== (defaultLayer(allLayers, cid, k)?.id ?? null)));
    return chosen.length ? Object.fromEntries(chosen.map((k) => [k, pick[k]])) : undefined;
  }
  /** The choices without the index a link asked for. */
  const ownPick = (): LayerPick =>
    layerPick.linked ? { corpus: layerPick.corpus, ...Object.fromEntries(LAYER_KINDS.filter((k) => layerPick[k]).map((k) => [k, layerPick[k]])) } : layerPick;

  /* ---------- parse as you type, against the corpus searched (tagset, layers) ---------- */
  const scopeStr = scope ? JSON.stringify(scope) : "";
  const corpusReady = !!info.corpus && corpusUsable(info.corpus);
  // What the corpus offers (POS tags, tagset, layers): an empty query parsed with the scope.
  const corpusFacts = useQuery({
    queryKey: ["parse-corpus", scopeStr, info.corpus?.index_version],
    queryFn: () => api.post<ParseResult>("/search/parse", { query: "", scope }),
    enabled: !!scope && corpusReady,
    staleTime: 5 * 60 * 1000,
    retry: false,
    meta: { background: true },
  });
  const facts = corpusFacts.data?.corpus;
  const queryText = query.trim();
  // 按字符匹配 and 简繁通查 are for Chinese; a range without it is searched without them, the choice stays
  const effMatch: "word" | "substring" = zh ? match : "word";
  const effVariants = zh && variants;
  const alignedText = parallel ? alignedQuery.trim() : "";
  const alignedParse = useAlignedParse(parallel ? alignedQuery : "", scope && corpusReady ? scope : null);
  const alignedBad = !!alignedParse && !alignedParse.ok;
  // The query, match, range and translation condition are parsed together once all of them have settled: a replay that
  // changes them at once (saved query, history, link) never asks about the new match with the old query, and the line
  // and 检索 show only the parse of what is on screen. A condition that does not parse shows its error under its own box.
  const parseInput = JSON.stringify({
    query: queryText,
    match: effMatch,
    ...(scope && corpusReady ? { scope } : {}),
    ...(alignedText && alignedParse?.ok ? { aligned: { op: alignedOp, query: alignedText } } : {}),
  });
  const settledInput = useDebounced(parseInput, 300);
  const parseCurrent = settledInput === parseInput;
  const parseBody = useMemo(() => JSON.parse(settledInput) as ParseBody, [settledInput]);
  const parse = useQuery({ ...parseOptions(parseBody), enabled: parseBody.query.length > 0 });
  const parseShown = parseCurrent && queryText ? parse.data : undefined;
  const parseError = parseCurrent ? parse.error : null;
  const parseBad = !!parseShown && !parseShown.ok;
  // whether the query can be matched by character, asked while it is matched by word
  const asSubstring = useQuery({
    ...parseOptions({ ...parseBody, match: "substring" }),
    enabled: zh && parseCurrent && parseBody.match === "word" && parseBody.query.length > 0 && !!parse.data?.ok,
  });
  const substringOff = (effMatch === "substring" ? parseShown : parseCurrent && !parseBad ? asSubstring.data : undefined)?.error?.code === "VALIDATION_ERROR";

  /* ---------- search ---------- */
  const search = useQuery({
    queryKey: ["search", runId, req],
    // pages are bound to the search they started from: an expired one asks for a new search (contracts/p13.md §4.7)
    queryFn: () => api.post<SearchPage>("/search", req),
    enabled: !!req && !expired,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    // kept while the user works on other pages, so returning to 检索 shows the page without searching again
    gcTime: 30 * 60 * 1000,
    retry: false,
  });
  // No request: no result on screen, even while the query cache keeps the last page.
  const result = req ? search.data : undefined;
  // The page on screen belongs to the request in effect only once it has returned, not while the previous page is kept
  // during a new search; row actions and exports are bound to that returned pair.
  const resultFresh = !!result && !search.isPlaceholderData;
  // The card shows another query, range or condition than the results on screen were searched with: they are greyed
  // until 检索, or until the card is as it was.
  const base = req && (distBase ?? req);
  const crossOf = (v: boolean | null) => v ?? result?.parse.no_cross_default ?? null;
  const stale =
    !!base &&
    !corpora.isPending &&
    !subcorpora.isPending &&
    (queryText !== base.query ||
      rangeKey(scope) !== rangeKey(base.scope) ||
      alignedText !== (base.aligned?.query ?? "").trim() ||
      (!!alignedText && alignedOp !== base.aligned?.op) ||
      JSON.stringify(collocate ?? null) !== JSON.stringify(base.collocate ?? null) ||
      (!!held &&
        ((zhCorpus(corpusOf(base.scope)) && (match !== held.match || variants !== held.variants)) ||
          caseSensitive !== held.caseSensitive ||
          crossOf(noCross) !== crossOf(held.noCross) ||
          JSON.stringify(layersFor(base.scope)) !== JSON.stringify(layersFor(base.scope, held.layerPick)))));
  const shownReqRef = useRef<SearchRequest | null>(null);
  if (resultFresh) shownReqRef.current = req;
  const shownReq = resultFresh ? req : shownReqRef.current;
  // The corpus turned out to have no index: the corpora list says why, and nothing searches by itself once it is ready.
  const notReady = errorCode(search.error) === "CORPUS_NOT_READY";
  useEffect(() => {
    if (notReady) void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
  }, [notReady, projectId, qc]);
  useEffect(() => {
    if (notReady && block) setReq(null);
  }, [notReady, block]);

  // Poll the background count; once done, the page on screen is fetched again when it was unsorted or short.
  const { counts, error: pollError } = useCountPoll({
    req,
    result,
    placeholder: search.isPlaceholderData,
    post: (body) => api.post<SearchPage>("/search", body),
    refetch: (next) => {
      setRunId((k) => k + 1);
      setReq(next);
    },
    expired: setExpired,
    // the final count joins the cached pages of its search, so a return to 检索 shows it without counting again
    settled: (id, final, other) =>
      qc.setQueriesData<SearchPage>({ queryKey: ["search"] }, (old) => (old && old.search_id === id ? { ...old, counts: final, other_script: other } : old)),
    isExpired,
    paused: !!expired,
  });
  // a page of an expired search: the page shown before stays
  useEffect(() => {
    if (!isExpired(search.error)) return;
    setExpired(search.error);
    if (shownReqRef.current) setReq(shownReqRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.error]);

  const historyEntry = (r: SearchRequest, hits: number | null, pick = layerPick, seed = r.seed): HistoryEntry => ({
    query: r.query,
    scope: r.scope,
    scopeName: describeScope(r.scope, allCorpora, allSubs).name,
    hits,
    at: new Date().toISOString(),
    match: r.match,
    ...(r.no_cross != null ? { no_cross: r.no_cross } : {}),
    ...(r.script_variants ? { script_variants: true } : {}),
    ...(r.case_sensitive ? { case_sensitive: true } : {}),
    sort: r.sort,
    sort_mode: r.sort_mode ?? null,
    seed: r.sort === "random" ? (seed ?? null) : null,
    collocate: r.collocate ?? null,
    aligned: r.aligned ?? null,
    ...(chosenLayers(r.scope, pick) ? { layers: chosenLayers(r.scope, pick) } : {}),
  });
  // History keeps the final hit count and criteria.
  useEffect(() => {
    // the count of the search before stands in until this one has answered
    if (!req || !resultFresh || !counts?.complete || picked != null) return;
    // 不跨句、不跨标点 as a link brought it is no choice of the user's when it is the default
    const untouched = (replayedCross.current != null || noCross == null) && req.no_cross === result?.parse.no_cross_default;
    setHistory(pushHistory(me, projectId, historyEntry(untouched ? { ...req, no_cross: undefined } : req, counts.hits)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts?.complete, counts?.hits, req, resultFresh]);

  /* ---------- distribution (stats.distribution) ---------- */
  const distCorpusId = distBase ? describeScope(distBase.scope, allCorpora, allSubs).corpus?.id : undefined;
  const fields = useQuery({
    queryKey: ["metadata-fields", distCorpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${distCorpusId}/metadata-fields`),
    enabled: !!distCorpusId,
    staleTime: 5 * 60 * 1000,
    meta: { background: true },
  });
  const distFields = useMemo(() => distributionFields(fields.data ?? []), [fields.data]);
  const distSelected = distPick && distFields.includes(distPick) ? distPick : distFields[0];
  const distKey = distBase ? JSON.stringify(distBase) : "";
  // Re-paging keeps distBase, so the same computed field (and the cached stat) is reused. Searched again after the
  // index changed, the search has a distribution to compute anew.
  const distRun = distRuns[distKey];
  const distField = distBase && distRun && (picked != null || distRun.version === result?.index_version) ? distRun.field : null;
  const distBody =
    distBase && distField
      ? {
          scope: distBase.scope,
          query: distBase.query,
          field: distField,
          bins: 10,
          project_id: projectId,
          ...(distBase.aligned ? { aligned: distBase.aligned } : {}),
          ...(distBase.layers ? { layers: distBase.layers } : {}),
          index_version: distRun.version,
        }
      : null;
  const dist = useStatJob("distribution", distBody, projectId, 0, { quiet: true });
  const dRows = useMemo(() => (dist.stat ? distRows(dist.stat) : undefined), [dist.stat]);
  useEffect(() => {
    if (distField && resultFresh && isExpired(dist.error)) setExpired(dist.error);
  }, [distField, resultFresh, dist.error]);
  // A part counted before the index changed opens examples of the new index: they are not the hits it counts.
  const partOutdated = picked != null && resultFresh && !!distRun && distRun.version !== result.index_version;
  useEffect(() => {
    if (partOutdated) setExpired(new ApiError(409, "SEARCH_EXPIRED", "语料已更新，请重新检索"));
  }, [partOutdated]);

  /* ---------- actions ---------- */
  function insert(snippet: string) {
    const el = inputRef.current;
    const s = el?.selectionStart ?? query.length;
    const e = el?.selectionEnd ?? query.length;
    const r = insertAt(query, s, e, snippet);
    setQuery(r.value);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  }

  function run(opts?: {
    match?: "word" | "substring";
    noCross?: boolean | null;
    variants?: boolean;
    caseSensitive?: boolean;
    ctxMode?: CtxMode;
    sort?: SearchSort;
    sortMode?: "freq" | "alpha";
    seed?: number;
    collocate?: CollocateCondition | null;
    query?: string;
    scope?: SearchScope | null;
    layers?: SearchRequest["layers"];
    /** the layers chosen with this search, where they are not those on the card yet */
    pick?: LayerPick;
    aligned?: SearchRequest["aligned"] | null;
    /** another view of the same search (order, context, a distribution part): its distribution and link stay */
    sameSearch?: boolean;
    keepWithin?: boolean;
    /** a restored search opens on the page it was left on */
    page?: number;
  }): SearchRequest | undefined {
    const q = (opts?.query ?? query).trim();
    const sc = opts && "scope" in opts ? opts.scope : scope;
    if (!sc || !q) return;
    setOutdated(false);
    const corpus = corpusOf(sc);
    if (corpusBlock(corpus)) {
      // the notice under the query card says why; the conditions stay filled in
      setReq(null);
      return;
    }
    // a range the list does not have keeps what was asked for
    const scZh = !corpus || zhCorpus(corpus);
    const order = opts?.sort ?? sort;
    const cross = opts && "noCross" in opts ? opts.noCross : noCross;
    const near = opts && "collocate" in opts ? opts.collocate : collocate;
    const al = opts && "aligned" in opts ? opts.aligned : alignedQuery.trim() ? { op: alignedOp, query: alignedQuery.trim() } : null;
    const pick = opts?.pick ?? layerPick;
    const lay = opts?.layers ? { ...layersFor(sc, pick), ...opts.layers } : layersFor(sc, pick);
    const next: SearchRequest = {
      scope: sc,
      query: q,
      match: scZh ? (opts?.match ?? match) : "word",
      ...(cross != null ? { no_cross: cross } : {}),
      ...(scZh && (opts?.variants ?? variants) ? { script_variants: true } : {}),
      ...((opts?.caseSensitive ?? caseSensitive) ? { case_sensitive: true } : {}),
      ...(al && (!corpus || corpus.parallel) ? { aligned: al } : {}),
      ...(near ? { collocate: near } : {}),
      ...(lay ? { layers: lay } : {}),
      context: contextOf(opts?.ctxMode ?? ctxOf(sc)),
      sort: order,
      ...(byNeighbour(order) ? { sort_mode: opts?.sortMode ?? sortMode } : {}),
      ...(order === "random" ? { seed: opts?.seed ?? Math.floor(Math.random() * 1e9) } : {}),
      page: opts?.page ?? 1,
      page_size: PAGE_SIZE,
      include_tokens: true,
    };

    setExpired(null);
    setHeld(null);
    setRunId((n) => n + 1);
    setReq(next);
    setSelected(null);
    setExpanded(null);
    if (!opts?.keepWithin) {
      setWithin("");
      setWithinBase(null);
    }
    if (!opts?.sameSearch) {
      distOrigin.current = null;
      setPicked(null);
      const { match: m, no_cross, script_variants, case_sensitive, aligned, layers, collocate: c } = next;
      setDistBase({ query: q, scope: sc, match: m, no_cross, script_variants, case_sensitive, aligned, layers, collocate: c });
      const p = searchLink({ ...next, layers: chosenLayers(sc, pick) });
      lastParams.current = p.toString();
      setParams(p, { replace: true });
      // a search replayed with its 不跨句、不跨标点 is entered once counted, when the default is known
      if (replayedCross.current == null) setHistory(pushHistory(me, projectId, historyEntry(next, null, pick)));
    }
    return next;
  }

  /** The user's own search of what is on the card: a new query takes the corpus's default layers where a link asked for
   * the index. */
  function submit(opts?: Parameters<typeof run>[0]) {
    const pick = (opts?.query ?? query).trim() === base?.query ? layerPick : ownPick();
    replayedCross.current = null;
    if (pick !== layerPick) setLayerPick(pick);
    run({ ...opts, pick });
  }

  /** A condition changed on the search on screen: the same query is searched with it (an open distribution part closes). */
  function rerun(opts: Parameters<typeof run>[0]) {
    if (!base) return;
    run({ query: base.query, scope: base.scope, aligned: base.aligned ?? null, collocate: base.collocate ?? null, keepWithin: true, ...opts });
  }

  /** A condition switch on the card. The results on screen are searched again with it, unless the query or range on
   * the card is not theirs any more: then it only waits for 检索. */
  function switchTo(set: () => void, opts?: Parameters<typeof run>[0]) {
    if (stale && !held) setHeld({ match, noCross, variants, caseSensitive, layerPick });
    set();
    if (!stale && opts) rerun(opts);
  }

  /** Puts a search (link, history, the one a distribution part replaced) into the query card. */
  function fill(c: Conditions) {
    setMatch(c.match);
    setNoCross(c.noCross);
    setVariants(c.variants);
    setCaseSensitive(c.caseSensitive);
    setSort(c.sort);
    setSortMode(c.sortMode);
    setCollocate(c.collocate);
    setAlignedOp(c.aligned?.op ?? "+");
    setAlignedQuery(c.aligned?.query ?? "");
  }

  /** Sets the range for a replay (link, history, saved query) without clearing the conditions restored with it: the
   * shell shows the corpus or subcorpus, a filter or a document position in it is a temporary filter. */
  function setReplayScope(sc: SearchScope) {
    const norm: Scope = "subcorpus_id" in sc && sc.subcorpus_id ? { subcorpus_id: sc.subcorpus_id } : { corpus_id: (sc as { corpus_id: string }).corpus_id };
    const key = `${JSON.stringify(norm)}#${shell.scopePicks ?? 0}`;
    // an unchanged range fires no change to skip
    replayScope.current = key === shellScopeKey ? null : key;
    shell.setScope(norm);
    setTempScope(("filter" in sc && sc.filter) || hasPosition(sc) ? sc : null);
  }

  // Open from a link: ?q=…&scope=… (stats "回到例句", saved queries, palette). Waits for the corpora, which tell whether
  // the range can be searched and which conditions it takes, and for the layers when the link names some or its query
  // reads one.
  const listed = !corpora.isPending && !subcorpora.isPending;
  useEffect(() => {
    const s = params.toString();
    if (s === lastParams.current) return;
    const q = params.get("q");
    if (q && (!listed || ((params.get("layers") || kindsRead(q, parseAlignedParam(params.get("aligned"))).length > 0) && layersQ.isPending))) return;
    lastParams.current = s;
    const sc = parseScopeParam(params.get("scope"));
    // ?scope= alone (corpus or subcorpus links) sets the range without searching.
    if (sc) setReplayScope(sc);
    else setTempScope(null);
    if (!q) return;
    const effective = sc ?? shell.scope;
    const c = conditionsOf(params);
    // "回到例句" from a statistic names the annotation layers it was counted on, or the index (?layers=)
    let layers: LayerChoice | undefined;
    try {
      layers = params.get("layers") ? (JSON.parse(params.get("layers")!) as LayerChoice) : undefined;
    } catch {
      layers = undefined;
    }
    const cid = effective ? ("corpus_id" in effective ? effective.corpus_id : corpusOf(effective)?.id) : undefined;
    const pick: LayerPick = layers && cid ? { corpus: cid, ...layers, linked: true } : ownPick();
    setLayerPick(pick);
    setQuery(q);
    fill(c);
    replayedCross.current = c.noCross != null ? q.trim() : null;
    if (params.get("outdated") === "1") {
      setReq(null);
      setOutdated(true);
    } else if (effective) {
      const rawSeed = params.get("seed");
      run({ query: q, scope: effective, pick, seed: rawSeed && Number.isFinite(Number(rawSeed)) ? Number(rawSeed) : undefined, ...c });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, listed, layersQ.isPending]);

  // A restored search puts its link back (reload, share) without replaying it.
  useEffect(() => {
    if (!restored?.params) return;
    lastParams.current = restored.params;
    setParams(new URLSearchParams(restored.params), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Everything above, saved as the user leaves it (read back by the next visit without a link).
  const view: SearchView = {
    params: lastParams.current,
    shellScopeKey,
    expired,
    outdated,
    match,
    noCross,
    variants,
    caseSensitive,
    query,
    mode,
    tempScope,
    collocate,
    ctxPick,
    sort,
    sortMode,
    req,
    runId,
    within,
    withinOp,
    withinBase,
    posOn,
    distBase,
    picked,
    distPick,
    distRuns,
    alignedOp,
    alignedQuery,
    layerPick,
    held,
    layersOpen,
    distOrigin: distOrigin.current,
  };
  useEffect(() => saveSearchView(qc, projectId, view));

  // Demo visitors land on the project's latest saved query; without one the page stays empty (contracts/p12.md §7.3).
  const isDemo = useIsDemo();
  // 术语 on a hit row follows 钉住 (EvidenceProvider): hidden from viewers; demo visitors meet DemoGuard on 加入
  const allowTerm = isDemo || !project.data?.role || canWriteTerms(project.data);
  // 保存查询 and 抽样编码 write to the project
  const editorsOnly = isDemo || !project.data?.role || canEdit(project.data) ? null : EDITORS_ONLY;
  const bare = !params.get("q") && !params.get("scope");
  const landing = useDemoLanding(projectId, isDemo && bare && !req);
  useEffect(() => {
    const l = landing.saved;
    if (l && bare && !req) {
      setParams(savedQueryLink(l), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landing.saved]);

  // The project scope changed elsewhere, or was picked again in the breadcrumb or palette: a temporary filter no longer applies.
  // Only the user's own range switch clears them; a replay sets the range together with its conditions.
  const lastShellScope = useRef(shellScopeKey);
  useEffect(() => {
    if (lastShellScope.current === shellScopeKey) return;
    lastShellScope.current = shellScopeKey;
    const replay = replayScope.current === shellScopeKey;
    replayScope.current = null;
    if (replay) return;
    setTempScope(null);
    setCollocate(null);
  }, [shellScopeKey]);

  // Re-run when context length, sort, sort mode or the chosen annotation layers change on the active search, and once the
  // layers have arrived. A layer made meanwhile (抽样编码 makes one and leaves the page) does not search again.
  useEffect(() => {
    if (!req || block || stale) return;
    const sameCtx = req.context.unit === ctxOf(req.scope);
    const sameSort = req.sort === sort && (!byNeighbour(sort) || (req.sort_mode ?? "freq") === sortMode);
    // layers not loaded yet (a restored search on return): nothing to compare until they arrive
    const sameLayers = !layersQ.data || JSON.stringify(req.layers ?? null) === JSON.stringify(layersFor(req.scope) ?? null);
    if (sameCtx && sameSort && sameLayers) return;
    // a random order keeps its seed when only the context changes
    const seed = sameSort && req.sort === "random" ? req.seed : undefined;
    const same = { match: req.match, noCross, variants: !!req.script_variants, caseSensitive: !!req.case_sensitive, seed };
    // another layer finds other hits: a search of its own
    if (!sameLayers) {
      rerun(same);
      return;
    }
    const next = run({ ...same, query: req.query, scope: req.scope, aligned: req.aligned ?? null, collocate: req.collocate ?? null, sameSearch: true, keepWithin: true });
    // the link follows the request in effect, so reopening or sharing it shows the same order
    if (next && params.get("q") && picked == null) {
      const p = searchLink({ ...next, layers: chosenLayers(next.scope) });
      lastParams.current = p.toString();
      setParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctxPick, sort, sortMode, layerPick, !!layersQ.data]);

  /** 结果内筛选: the term becomes a same-sentence condition and the search runs again over all hits. */
  function applyWithin(term: string) {
    if (!req) return;
    const base = withinBase ?? req.query;
    if (!term.trim()) {
      if (withinBase == null) return;
      setQuery(base);
      run({ query: base, scope: req.scope, aligned: req.aligned ?? null, collocate: req.collocate ?? null });
      return;
    }
    const q = withCondition(base, withinOp, term);
    setQuery(q);
    run({ query: q, scope: req.scope, aligned: req.aligned ?? null, collocate: req.collocate ?? null, keepWithin: true });
    setWithinBase(base);
  }

  // A part opens its examples with the query and range of its row, so the examples are the hits the part counts.
  // Clearing the pick restores the search it replaced: conditions, context, order, seed and page.
  function pickDist(i: number | null) {
    setPicked(i);
    if (!distBase) return;
    const row = i == null ? undefined : dRows?.[i];
    if (!row) {
      const o = distOrigin.current;
      distOrigin.current = null;
      if (o) restoreSearch(o);
      return;
    }
    if (!distOrigin.current && req) distOrigin.current = req;
    run({ query: row.query || distBase.query, scope: row.scope, aligned: distBase.aligned ?? null, layers: distBase.layers, sameSearch: true, keepWithin: true });
  }

  function restoreSearch(o: SearchRequest) {
    const unit = o.context.unit;
    const c: Conditions = {
      match: o.match ?? "word",
      noCross,
      variants: !!o.script_variants,
      caseSensitive: !!o.case_sensitive,
      sort: o.sort,
      sortMode: o.sort_mode ?? "freq",
      collocate: o.collocate ?? null,
      aligned: o.aligned ?? null,
    };
    fill(c);
    if (unit !== ctxOf(o.scope)) setCtxPick(unit);
    run({ ...c, ctxMode: unit, seed: o.seed, query: o.query, scope: o.scope, layers: o.layers, page: o.page, sameSearch: true, keepWithin: true });
  }

  function changePage(page: number) {
    if (!req || !result || !resultFresh) return;
    setReq({ ...req, page, search_id: result.search_id });
    setSelected(null);
  }

  // Background export: "已开始导出", then a toast with 下载 when the job finishes (QA Q32).
  const exporter = useExportJob(projectId);
  // The search on screen once its page has returned (null while a new search is loading): a late export error
  // marks the page expired only when it belongs to this search.
  const liveSearchId = useRef<string | null>(null);
  liveSearchId.current = resultFresh ? result.search_id : null;
  /** A tool of the search `sid` found it expired: the page is, unless it shows another search by now. */
  function expire(e: unknown, sid: string | undefined) {
    if (sid && liveSearchId.current === sid) setExpired(e);
    else message.error(errorText(e));
  }
  // the basket shows why a hit was not pinned itself
  const pinExpired = useEvidence()?.expired;
  useEffect(() => {
    if (pinExpired && liveSearchId.current === pinExpired.searchId) setExpired(pinExpired.error);
  }, [pinExpired]);
  // The export is bound to the search on screen (its search_id and seed, contracts/p13.md §4.7).
  const exportAs = (format: "csv" | "xlsx") => {
    if (!req || !result || !resultFresh) return;
    const sid = result.search_id;
    const activeSeed = result.seed ?? req.seed;
    exporter.start(
      {
        url: "/search/export",
        body: {
          ...exportConditions(req),
          search_id: result.search_id,
          ...(activeSeed != null ? { seed: activeSeed } : {}),
          format,
          project_id: projectId,
        },
        label: format.toUpperCase(),
      },
      {
        // the hook already shows the error; only the search the export was started from is marked expired
        onError: (e) => {
          if (isExpired(e) && liveSearchId.current === sid) setExpired(e);
        },
      },
    );
  };
  // 导出整洁数据 (contracts/p10.md §三): one row per document of the current scope, hit columns for the current query
  const tidyExport = (format: "csv" | "xlsx") =>
    resultFresh &&
    exporter.start(
      {
        url: "/stats/tidy_export",
        body: { project_id: projectId, scope: req!.scope, queries: [req!.query], index_version: result.index_version, format },
        label: `整洁数据 ${format.toUpperCase()}`,
      },
      {
        onError: (e) => {
          if (isExpired(e) && liveSearchId.current === result.search_id) setExpired(e);
        },
      },
    );

  // what a saved query has no place for
  const notSaved = [alignedText && "译文条件", scope && chosenLayers(scope) && "选定的标注层"].filter((x) => !!x);
  const saveQuery = useMutation({
    mutationFn: (name: string) => {
      const activeSeed = sort === "random" ? ((resultFresh ? result?.seed : undefined) ?? req?.seed) : undefined;
      return api.post<SavedQuery>(`/projects/${projectId}/queries`, {
        name,
        query: query.trim(),
        scope,
        match: effMatch,
        no_cross: noCross,
        script_variants: effVariants,
        case_sensitive: caseSensitive,
        sort,
        ...(byNeighbour(sort) ? { sort_mode: sortMode } : {}),
        ...(activeSeed != null ? { seed: activeSeed } : {}),
        ...(collocate ? { collocate } : {}),
      });
    },
    onSuccess: (s) => {
      setSaving(false);
      message.success(`已保存查询「${s.name}」`);
      qc.invalidateQueries({ queryKey: ["queries", projectId] });
    },
  });

  // Page shortcuts: H history, P POS colouring.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "h" || e.key === "H") setHistOpen((o) => !o);
      else if (e.key === "p" || e.key === "P") setPosOn((o) => !o);
      else if (e.key === "Escape") setHistOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- assistant drawer context ---------- */
  const { setAssistantContext } = shell;
  // the search on screen counts while the page is on its range: after a switch of the corpus the old one is not sent
  const onRange = !!base && rangeKey(scope) === rangeKey(base.scope);
  useEffect(() => {
    const search = onRange && resultFresh ? searchRef(result) : undefined;
    const sc = search?.definition.scope ?? scope;
    setAssistantContext(
      sc
        ? {
            label: search && counts?.complete ? `当前检索 · ${fmt(counts.hits)} 命中` : describeScope(sc, allCorpora, allSubs).name,
            scope: sc,
            ...(search ? { search } : {}),
            ...(search && selected ? { hit_ids: [selected] } : {}),
          }
        : null,
    );
    return () => setAssistantContext(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts?.complete, counts?.hits, onRange, resultFresh, scopeStr, result?.search_id, selected, corpora.data, subcorpora.data]);

  /* ---------- rows ---------- */
  const terms = conditionTerms(result?.parse.conditions);
  // the rows' source names the range of the search they came from, not the range picked since
  const corpusName = shownReq ? (describeScope(shownReq.scope, allCorpora, allSubs).corpus?.name ?? "") : "";
  const alignedRefused =
    parseShown?.error?.field === "aligned.query"
      ? parseShown.error
      : search.error instanceof ApiError && search.error.details?.field === "aligned.query"
        ? { message: search.error.message, suggestion: search.error.details.suggestion }
        : null;
  // Why everything on the results is off: the search expired, or the card asks for another one.
  const resultsOff = expired ? errorText(expired) : stale ? CHANGED_OFF : null;
  // Row actions stay off while the rows are the previous search's page, too.
  const rowsOff = resultsOff ?? (!resultFresh ? PENDING_OFF : null);
  const hitCorpusId = req ? corpusOf(req.scope)?.id : undefined;
  const rows: (KwicRow & { hit: Hit })[] = (result?.items ?? []).map((h) => ({
      id: h.hit_id,
      left: h.left,
      match: h.match,
      right: h.right,
      source: h.document_title,
      locator: `句 ${sentenceNumbers(h)}`,
      aligned: h.aligned,
      noAligned: parallel,
      tokens: h.tokens,
      textMap: h.text_map,
      span: [h.start_cp, h.end_cp],
      evidence: result ? hitEvidence(h, searchRef(result), corpusName) : undefined,
      // a phrase may run across a sentence end; the server says so per hit
      actionsOff: rowsOff ?? (h.cross_sentence ? CROSS_SENTENCE_OFF : null),
      hit: h,
    }));
  const posAvailable = hasPos(rows);

  /* ---------- script (简/繁): recorded at import, else guessed from the hits ---------- */
  const script = info.corpus?.meta?.script ?? facts?.script ?? guessScript(rows.slice(0, 20).map((r) => r.left + r.match + r.right).join(""));
  /* ---------- span highlights (片段层): the spans of the page's sentences, one request per page ---------- */
  const markLayer = req?.layers?.span ?? null;
  const rowKey = (h: { document_id: string; sentence_index: number }) => `${h.document_id}:${h.sentence_index}`;
  const pageKeys = [...new Set((result?.items ?? []).map(rowKey))];
  const marksQ = useQuery({
    queryKey: ["span-marks", markLayer, pageKeys],
    enabled: !!markLayer && pageKeys.length > 0,
    staleTime: 60 * 1000,
    meta: { background: true },
    queryFn: () =>
      api.post<SpanMarks>("/search/span-marks", {
        layer_id: markLayer,
        sentences: pageKeys.map((k) => ({ document_id: k.slice(0, k.lastIndexOf(":")), sentence_index: Number(k.slice(k.lastIndexOf(":") + 1)) })),
      }),
  });
  const spanBy = new Map((marksQ.data?.items ?? []).map((x) => [rowKey(x), x.spans]));
  const markSet = labelSetsQ.data?.find((ls) => ls.id === allLayers.find((l) => l.id === markLayer)?.label_set_id);
  const markOrder = (markSet?.labels ?? []).map((l) => l.name);
  function rowMarks(r: KwicRow): KwicMark[] | undefined {
    const hit = rows.find((x) => x.id === r.id)?.hit;
    const ss = hit ? spanBy.get(rowKey(hit)) : undefined;
    const map = hit?.text_map;
    if (!ss || !map?.length) return undefined;
    // spans without a label (a sample's hits not coded yet) carry nothing to show
    return ss
      .filter((x) => x.status !== "rejected" && !!x.label)
      .map((x) => ({ start: shownAt(map, x.start_cp), end: shownAt(map, x.end_cp, true), label: x.label, color: labelColor(x.label, markOrder), suggested: x.status === "suggested" }));
  }
  const selectedRow = rows.find((r) => r.id === selected) ?? null;
  const selectedHit = selectedRow?.hit ?? null;
  // 双语对照 word links: the most recent ready word alignment layer whose source is the searched corpus.
  // 依存树 expander: the dependencies the search read. Without a layer these are the corpus's own CoNLL-U head / deprel
  // (B04), when the parse facts say it has them; else the corpus's default layer, if there is one.
  const ownDep = !!hitCorpusId && hitCorpusId === info.corpus?.id && !!facts?.layers.dep;
  const treeLayer = req ? (req.layers?.dep ?? (ownDep ? null : defaultLayer(allLayers, hitCorpusId, "dep")?.id) ?? null) : null;
  const nativeTree = !treeLayer && ownDep;
  const alignLayer =
    allLayers
      .filter((l) => l.kind === "alignment" && l.level === "word" && l.status === "ready" && (l.src_corpus_id ?? l.corpus_id) === hitCorpusId)
      .sort((a, b) => (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at))[0] ?? null;
  // the summary and the page footer read the same count: a finished count stays (it counts the rows shown); one
  // stopped by the search expiring is 未完成
  const shownCounts = expired && counts && !counts.complete ? { ...counts, failed: true } : counts;
  const total = shownCounts?.complete ? shownCounts.hits : null;
  const pages = result ? (total != null ? Math.max(1, Math.ceil(total / result.page_size)) : result.page + (result.items.length === result.page_size ? 1 : 0)) : 1;
  const from = result ? (result.page - 1) * result.page_size + 1 : 0;
  const posShown = posOn && posAvailable;
  const ctxShown = req ? ctxOf(req.scope) : "word";
  // 不跨句、不跨标点 as applied: the answer of the search on screen, else the parse of what is typed
  const asTyped = resultFresh && req!.query === queryText && scopeStr === JSON.stringify(req!.scope) && alignedText === (req!.aligned?.query ?? "");
  const crossNow = asTyped ? result.no_cross : parseShown?.no_cross_default;
  const lastCross = useRef(false);
  if (!queryText) lastCross.current = false;
  else if (crossNow != null) lastCross.current = crossNow;
  const crossShown = noCross ?? lastCross.current;
  // A link or history entry states 不跨句、不跨标点 in any case: equal to the default of its query it is not a change of
  // the user's, so the next query gets its own default.
  const crossDefault = asTyped ? result.parse.no_cross_default : parseShown?.no_cross_default;
  useEffect(() => {
    if (replayedCross.current == null || crossDefault == null) return;
    const its = replayedCross.current === queryText;
    replayedCross.current = null;
    if (its && noCross === crossDefault) setNoCross(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossDefault, queryText]);
  // 简繁通查: the query as searched, shown while it is the one typed
  const searchedText = effVariants && asTyped && req!.script_variants && result.searched_query !== queryText ? result.searched_query : null;
  const otherScript = resultFresh && counts?.complete ? result.other_script : null;
  const substringHits = req?.match !== "substring" && counts?.complete && counts.hits === 0 ? (counts.substring_hits ?? 0) : 0;
  // told elsewhere: under the query, under the translation condition, by the notice, or by 重新检索
  const shownSearchError = parseBad || alignedRefused || (notReady && block) || isExpired(search.error) ? null : search.error;
  const offFor = (tool: Parameters<typeof conditionOff>[2]) => conditionOff(req, resultFresh ? result.parse.no_cross_default : null, tool);
  // an open part is undone before another distribution: that one describes the whole search
  const distOff = (picked == null && offFor("distribution")) || undefined;
  const statsOff = offFor("breakdown");
  const tidyOff = offFor("tidy");
  // 抽样编码 takes every condition: it only waits for the count
  const sampleOff = editorsOnly ?? (!resultFresh ? PENDING_OFF : counts?.failed ? COUNT_FAILED : !counts?.complete ? "计数完成后可抽样" : !counts.hits ? "没有命中" : null);
  // the hits export is bound to the page on screen (it carries its search_id)
  const exportOff = !resultFresh ? PENDING_OFF : null;
  const otherScriptHint = otherScript && (
    <>
      <span className="grow">
        「{otherScript.query}」另有 <span className="num">{fmt(otherScript.hits)}</span> 条
      </span>
      <button
        className="btn xs"
        type="button"
        disabled={!!resultsOff}
        onClick={() => {
          setVariants(true);
          rerun({ variants: true });
        }}
      >
        打开简繁通查
      </button>
    </>
  );

  return (
    <>
      <PageHeader
        title="检索"
        actions={
          <>
            <SearchMode value={shownMode} onChange={setMode} semanticOff={semanticOff} />
            <DemoGuard action="saveQuery">
              <BarLabel label="保存查询" tip={editorsOnly ?? undefined}>
                <button className="btn s" type="button" onClick={() => setSaving(true)} disabled={!!editorsOnly || shownMode === "semantic" || !query.trim() || !scope || !!tempScope}>
                  <Icon name="plus" size={14} />
                  <span className="lbl">保存查询</span>
                </button>
              </BarLabel>
            </DemoGuard>
          </>
        }
      />
      <HistoryPanel
        open={histOpen}
        items={history}
        current={req ? historyEntry(noCross == null ? { ...req, no_cross: undefined } : req, null) : null}
        scopeName={(h) => (allCorpora.length ? describeScope(h.scope, allCorpora, allSubs).name : h.scopeName)}
        onClose={() => setHistOpen(false)}
        onPick={(h) => {
          setHistOpen(false);
          const c: Conditions = {
            match: h.match ?? "word",
            noCross: h.no_cross ?? null,
            variants: !!h.script_variants,
            caseSensitive: !!h.case_sensitive,
            sort: h.sort ?? "right3",
            sortMode: h.sort_mode ?? "freq",
            collocate: h.collocate ?? null,
            aligned: h.aligned ?? null,
          };
          setQuery(h.query);
          fill(c);
          setReplayScope(h.scope);
          const cid = corpusOf(h.scope)?.id;
          const pick: LayerPick = h.layers && cid ? { corpus: cid, ...h.layers, linked: true } : ownPick();
          setLayerPick(pick);
          replayedCross.current = null;
          run({ ...c, query: h.query, scope: h.scope, pick, seed: h.seed ?? undefined });
        }}
      />
      <div className="content">
        {shownMode === "semantic" ? (
          <SemanticSearch projectId={projectId} scope={scope} corpus={info.corpus} />
        ) : (
        <>
        <section className="card query-card" aria-label="查询">
          <form
            className="row"
            style={{ gap: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!parseBad && !alignedBad && !block) submit();
            }}
          >
            <Tip title="查询历史（H）">
              <button
                className="btn lg icon"
                type="button"
                aria-label="查询历史"
                aria-expanded={histOpen}
                data-hist-btn
                onClick={() => setHistOpen((o) => !o)}
              >
                <Icon name="history" size={18} />
              </button>
            </Tip>
            <label htmlFor="q" className="sr-only">
              查询式
            </label>
            <input
              id="q"
              ref={inputRef}
              className={`query-input ${parseBad ? "bad" : ""}`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={queryExample(info.corpus)}
              data-slash
            />
            <Tip title={block?.text}>
              <span className="tip-host">
                <button
                  className="btn p lg"
                  type="submit"
                  disabled={!queryText || !scope || parseBad || alignedBad || search.isFetching || !!block}
                >
                  {search.isFetching ? <span className="spin" /> : <Icon name="search" />}
                  检索
                </button>
              </span>
            </Tip>
          </form>
          <div className={`row wrap q-tools ${chips.tight ? "tight" : ""}`} ref={chips.row}>
            <span className="small muted" style={{ marginRight: 2 }}>
              插入
            </span>
            <PosPicker info={facts} word={wordExample(info.corpus)} onInsert={insert} />
            {CHIPS.slice(0, chips.shown).map(([label, snippet, tip]) => (
              <Tip key={label} title={chipTip(label, tip, zh)}>
                <button className="chip" type="button" onClick={() => insert(snippet)}>
                  {label}
                </button>
              </Tip>
            ))}
            <MoreSyntax from={chips.shown} zh={zh} onInsert={insert} />
            {layersFolded && (
              <>
                <span className="q-sep" aria-hidden />
                <FoldTag label="标注层" title={layerNames || undefined} onOpen={() => setLayersOpen(true)} />
              </>
            )}
            {/* 繁体 stays a tag; 简繁混合 is said on the 简繁通查 switch when there is one */}
            {(script === "traditional" || (script === "mixed" && !zh)) && <span className="tag t-gray">{scriptLabel[script]}</span>}
            {zh && queryText && <span className="q-sep" aria-hidden />}
            <div
              className="parse"
              aria-live="polite"
              // cut short in a tight row: the whole of it on hover
              onMouseEnter={(e) => {
                const el = e.currentTarget;
                const parts = [...el.children].map((c) => c.textContent?.trim()).filter(Boolean);
                el.title = el.scrollWidth > el.clientWidth || [...el.children].some((c) => c.scrollWidth > c.clientWidth) ? parts.join(" ") : "";
              }}
            >
              <ParseLine
                query={queryText}
                parse={parseShown}
                error={parseError}
                searched={searchedText}
                ready={!block && !alignedBad}
                onSuggest={(q) => {
                  setQuery(q);
                  submit({ query: q });
                }}
              />
            </div>
            <div className="q-match">
              {zh && (
                <Segmented<"word" | "substring">
                  size="small"
                  aria-label="匹配方式"
                  value={effMatch}
                  options={[
                    { value: "word", label: "整词匹配", title: "查「能源」不命中「新能源」" },
                    { value: "substring", label: "按字符匹配", disabled: substringOff, title: substringOff ? NOT_SUBSTRING : "查「能源」也命中「新能源」" },
                  ]}
                  onChange={(v) => switchTo(() => setMatch(v), { match: v })}
                />
              )}
              <Checkbox
                checked={crossShown}
                onChange={(e) => {
                  replayedCross.current = null;
                  switchTo(() => setNoCross(e.target.checked), { noCross: e.target.checked });
                }}
              >
                不跨句、不跨标点
              </Checkbox>
              {caseShown && (
                <Tip title={CASE_TIP}>
                  <span>
                    <Checkbox
                      checked={caseSensitive}
                      onChange={(e) => switchTo(() => setCaseSensitive(e.target.checked), { caseSensitive: e.target.checked })}
                    >
                      区分大小写
                    </Checkbox>
                  </span>
                </Tip>
              )}
              {zh && (
                <Tip title={`${script === "mixed" ? "简繁混合语料 · " : ""}汉字串同时检索简体与繁体写法`}>
                  <span className="pos-toggle">
                    <button
                      className="switch"
                      type="button"
                      role="switch"
                      aria-checked={variants}
                      aria-label="简繁通查"
                      onClick={() => switchTo(() => setVariants(!variants), { variants: !variants })}
                    />
                    <span>简繁通查</span>
                  </span>
                </Tip>
              )}
            </div>
          </div>
          {showLayers && (
            <div className="layer-pick">
              {layersSet ? (
                <span className="small muted">标注层</span>
              ) : (
                <button className="fold-head" type="button" aria-expanded onClick={() => setLayersOpen(false)}>
                  标注层
                  <Icon name="up" size={12} />
                </button>
              )}
              {layerKinds.map((kind) => {
                const opts = corpusLayers.filter((l) => l.kind === kind);
                const name = kind === "pos" ? "词性" : kind === "dep" ? "依存" : "片段";
                return (
                  <Select
                    key={kind}
                    size="small"
                    style={{ width: 200 }}
                    aria-label={`${name}层`}
                    value={(kind === "pos" ? posLayer : kind === "dep" ? depLayer : spanLayer) ?? ""}
                    // the results follow by themselves (see the effect on layerPick)
                    onChange={(v: string) =>
                      switchTo(() => setLayerPick((p) => ({ ...(p.corpus === info.corpus?.id ? p : { corpus: info.corpus?.id ?? null }), [kind]: v || null, linked: undefined })))
                    }
                    options={[{ value: "", label: kind === "span" ? "片段：不选" : `${name}：系统层` }, ...opts.map((l) => ({ value: l.id, label: `${name}：${l.name}` }))]}
                  />
                );
              })}
            </div>
          )}
          {parallel && (
            <AlignedInput
              op={alignedOp}
              query={alignedQuery}
              onOp={setAlignedOp}
              onQuery={setAlignedQuery}
              parse={alignedParse}
              refused={alignedRefused}
              onSubmit={() => !parseBad && !alignedBad && !block && submit()}
              onSuggest={(q) => {
                setAlignedQuery(q);
                submit({ aligned: { op: alignedOp, query: q } });
              }}
            />
          )}
          {!scope && (
            <div className="alert info">
              <Icon name="info" size={14} />
              <span>先选择范围</span>
              <ScopeSelect projectId={projectId} value={null} onChange={(sc) => shell.setScope(sc)} size="small" />
            </div>
          )}
          {!block && <IndexPendingNote corpus={info.corpus} />}
          {(tempScope || collocate) && (
            <div className="row wrap" style={{ gap: 8 }}>
              {tempScope && (
                <span className="filter-chip">
                  临时筛选 · {filterText(("filter" in tempScope && tempScope.filter) || {}, "position" in tempScope ? tempScope.position : undefined)}
                  <button
                    type="button"
                    aria-label="清除筛选"
                    onClick={() => {
                      setTempScope(null);
                      if (!stale && req && shell.scope) run({ query: req.query, scope: shell.scope });
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </span>
              )}
              {collocate && (
                <span className="filter-chip">
                  搭配词「{collocate.word}」· 左 {collocate.window_left} — 右 {collocate.window_right}
                  <button
                    type="button"
                    aria-label="清除搭配条件"
                    onClick={() => {
                      setCollocate(null);
                      if (!stale && req) run({ query: req.query, scope: req.scope, collocate: null });
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </span>
              )}
            </div>
          )}
        </section>

        <IndexNotice corpora={[info.corpus]} projectId={projectId} project={project.data} />
        {outdated && <OutdatedNote />}

        {landing.error && bare && !req && (
          <ErrorAlert error={landing.error}>
            <button className="btn xs" type="button" disabled={landing.retrying} onClick={landing.retry}>
              重试
            </button>
          </ErrorAlert>
        )}

        {!block && (result || shownSearchError || expired || search.isFetching) && (
          // also a query with a syntax error greys out the previous results (QA Q23)
          <section className={`results-row insp-host ${resultsOff || parseBad ? "res-off" : ""}`}>
            <div className="card grow" style={{ display: "flex", flexDirection: "column" }}>
              {(result || search.isFetching) && (
                <div className="res-sum">
                  <SummaryCounts
                    counts={shownCounts}
                    searching={search.isFetching && search.isPlaceholderData && !req?.search_id}
                    note={req?.aligned ? `译文${req.aligned.op === "+" ? "含" : "不含"} ${req.aligned.query}` : undefined}
                  />
                  {result && distBase && (
                    <DistributionPick
                      fields={distFields}
                      selected={distSelected}
                      onSelect={setDistPick}
                      onRun={() => {
                        // another distribution describes the search before the pick: an open part is undone first
                        if (picked != null) pickDist(null);
                        setDistRuns((r) => ({ ...r, [distKey]: { field: distSelected, version: result.index_version } }));
                      }}
                      field={distField}
                      running={dist.running}
                      job={dist.job}
                      error={dist.error}
                      off={resultsOff ?? distOff}
                    />
                  )}
                </div>
              )}
              {result && otherScriptHint && counts!.hits !== 0 && <div className="sum-hint">{otherScriptHint}</div>}
              {distField && (result || picked != null) && (
                <DistributionRow field={distField} rows={dRows} running={dist.running} error={isExpired(dist.error) ? null : dist.error} picked={picked} onPick={pickDist} disabled={!!resultsOff} />
              )}
              <div className="card-head kwic-head">
                <SegmentedCtx value={ctxShown} onChange={setCtxPick} disabled={!!resultsOff} />
                <SortMenu value={sort} sortMode={sortMode} onChange={setSort} onSortModeChange={setSortMode} off={resultsOff} />
                <Space.Compact size="small" className="within" role="group" aria-label="结果内筛选">
                  <Select
                    size="small"
                    value={withinOp}
                    onChange={setWithinOp}
                    disabled={!!resultsOff}
                    style={{ width: 72 }}
                    aria-label="筛选方式"
                    options={[
                      { value: "+", label: "含" },
                      { value: "-", label: "不含" },
                    ]}
                  />
                  <Tip title="作为同句条件重新检索全部结果，回车生效">
                    <Input
                      size="small"
                      placeholder="结果内筛选"
                      value={within}
                      onChange={(e) => {
                        setWithin(e.target.value);
                        if (!e.target.value && withinBase != null) applyWithin("");
                      }}
                      onPressEnter={() => applyWithin(within)}
                      style={{ width: 128 }}
                      disabled={!!resultsOff}
                      allowClear
                    />
                  </Tip>
                </Space.Compact>
                <span className="pos-toggle">
                  <Tip title={posAvailable ? "词性着色（P）" : "当前结果不含词性"}>
                    <button
                      className="switch"
                      type="button"
                      role="switch"
                      aria-checked={posShown}
                      aria-label="词性着色"
                      disabled={!posAvailable || !!resultsOff}
                      onClick={() => setPosOn((o) => !o)}
                    />
                  </Tip>
                  <span>词性</span>
                </span>
                <div className="grow" />
                {sortNote(result, counts) && (
                  <span className="muted sort-note" role="status" title={sortNote(result, counts) ?? undefined}>
                    {sortNote(result, counts)}
                  </span>
                )}
                <DemoGuard action="analyze">
                  <AnalyzeMenu
                    off={resultsOff}
                    projectId={projectId}
                    req={req}
                    result={resultFresh ? result : undefined}
                    statsOff={statsOff}
                    fields={distFields}
                    translations={parallel || !!req?.aligned}
                    sample={{ disabled: !!sampleOff, title: sampleOff ?? "从全部命中中抽样并逐条编码" }}
                    onSample={() => setSampling(true)}
                    onExpired={expire}
                  />
                </DemoGuard>
                <DemoGuard action="export">
                  <ExportMenu
                    busy={exporter.busy}
                    off={!req}
                    offTip={resultsOff}
                    hitsOff={exportOff}
                    tidyOff={tidyOff ?? (req && !resultFresh ? PENDING_OFF : null)}
                    onHits={exportAs}
                    onTidy={tidyExport}
                  />
                </DemoGuard>
              </div>
              {posShown && result && result.items.length > 0 && (
                <div className="pos-legend-row legend-list" aria-label="词性颜色">
                  {posLegend.map(([c, label]) => (
                    <span key={c} data-c={c}>
                      <i />
                      {label}
                    </span>
                  ))}
                </div>
              )}
              {shownSearchError ? <ErrorAlert error={shownSearchError} style={{ margin: 16 }} /> : null}
              {pollError ? <ErrorAlert error={pollError} style={{ margin: 16 }} /> : null}
              {expired ? (
                <ErrorAlert error={expired} style={{ margin: 16 }}>
                  <button className="btn xs" type="button" onClick={() => submit()}>
                    重新检索
                  </button>
                </ErrorAlert>
              ) : null}
              {counts?.failed && (
                <div className="alert warn" role="alert" style={{ margin: 16 }}>
                  <Icon name="info" size={14} />
                  <span className="grow">{counts.message || COUNT_FAILED}</span>
                </div>
              )}
              {search.isFetching && !result ? (
                <div className="col" style={{ padding: 16 }}>
                  {Array.from({ length: 6 }, (_, i) => (
                    <span key={i} className="skel h20" />
                  ))}
                </div>
              ) : result && result.items.length === 0 ? (
                <>
                  <Empty icon="searchx" text="没有命中" />
                  {substringHits > 0 && (
                    <div className="alert info" role="status" style={{ margin: "0 16px 16px" }}>
                      <Icon name="info" size={14} />
                      <span className="grow">
                        按整词匹配没有命中「{req!.query}」；按字符匹配有 <span className="num">{fmt(substringHits)}</span> 处。
                      </span>
                      <button
                        className="btn xs"
                        type="button"
                        disabled={!!resultsOff}
                        onClick={() => {
                          setMatch("substring");
                          rerun({ match: "substring" });
                        }}
                      >
                        改为按字符匹配
                      </button>
                    </div>
                  )}
                  {otherScriptHint && (
                    <div className="alert info" role="status" style={{ margin: "0 16px 16px" }}>
                      <Icon name="info" size={14} />
                      {otherScriptHint}
                    </div>
                  )}
                </>
              ) : (
                result && (
                  <div className="kwic-scroll" style={{ opacity: search.isFetching ? 0.55 : 1, transition: "opacity 200ms" }}>
                    <KwicTable
                      rows={rows}
                      wrap={ctxShown === "sentence" || ctxShown === "paragraph"}
                      breaks={ctxShown === "paragraph"}
                      terms={terms}
                      posColor={posShown}
                      selected={selected}
                      onSelect={setSelected}
                      expanded={expanded}
                      onExpand={setExpanded}
                      marks={markLayer ? rowMarks : undefined}
                      extraActions={
                        allowTerm
                          ? (r) => {
                              const hit = rows.find((x) => x.id === r.id)?.hit;
                              if (!hit) return null;
                              return (
                                <span className="act-term">
                                  {r.actionsOff ? (
                                    <Tip title={r.actionsOff}>
                                      <span className="tip-host">
                                        <button className="pin-btn" type="button" aria-label="加入术语例句" disabled>
                                          <Icon name="term" size={14} />
                                        </button>
                                      </span>
                                    </Tip>
                                  ) : (
                                    <TermExampleButton projectId={projectId} hit={hit} source={r.evidence?.source ?? hit.document_title} />
                                  )}
                                </span>
                              );
                            }
                          : undefined
                      }
                      renderExpanded={
                        treeLayer || nativeTree
                          ? (r) => {
                              const hit = rows.find((x) => x.id === r.id)?.hit;
                              return hit ? <SentenceTree layerId={treeLayer} corpusId={hitCorpusId} posLayerId={req?.layers?.pos ?? null} hit={hit} projectId={projectId} /> : null;
                            }
                          : undefined
                      }
                    />
                  </div>
                )
              )}
              {result && result.items.length > 0 && (
                <div className="card-foot" style={{ marginTop: "auto" }}>
                  <span className="num">
                    {fmt(from)}–{fmt(from + result.items.length - 1)} / {total != null ? fmt(total) : <span className="unit">{shownCounts?.failed ? "未完成" : "计算中"}</span>}
                  </span>
                  <div className="grow" />
                  <OffTip why={resultsOff}>
                    <Pager page={result.page} pages={pages} onChange={changePage} disabled={!!resultsOff} />
                  </OffTip>
                </div>
              )}
            </div>
            <ContextInspector
              hit={selectedHit}
              terms={terms}
              evidence={selectedRow?.evidence && !selectedRow.actionsOff ? selectedRow.evidence : null}
              alignLayer={alignLayer}
              projectId={projectId}
              parallel={parallel}
              onClose={() => setSelected(null)}
            />
          </section>
        )}
        </>
        )}
      </div>

      {/* a new search starts the form over: its number of hits and its query are the defaults */}
      <SampleDialog
        key={result?.search_id}
        open={sampling}
        onClose={() => setSampling(false)}
        projectId={projectId}
        search={result ? searchRef(result) : null}
        hits={counts?.complete ? counts.hits : null}
        madeSet={sampleSet}
        onSetMade={setSampleSet}
        onExpired={expire}
        onSearchAgain={() => submit()}
      />

      <Modal title="保存查询" open={saving} footer={null} onCancel={() => setSaving(false)} destroyOnHidden>
        <div className="col" style={{ marginBottom: 12, gap: 6 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <QueryChip q={query.trim()} />
            {conditionNames({ match: effMatch, no_cross: noCross, script_variants: effVariants, case_sensitive: caseSensitive }).map((t) => (
              <span key={t} className="tag t-gray">
                {t}
              </span>
            ))}
            {collocate && (
              <span className="tag t-line">
                搭配词「{collocate.word}」（左 {collocate.window_left} — 右 {collocate.window_right}）
              </span>
            )}
          </div>
          <span className="small muted">{info.name}</span>
          {notSaved.length > 0 && (
            <div className="alert warn" role="status">
              <Icon name="alert" size={14} />
              <span className="grow">{notSaved.join("、")}不会保存</span>
            </div>
          )}
        </div>
        <Form layout="vertical" onFinish={(v: { name: string }) => saveQuery.mutate(v.name.trim())} requiredMark={false}>
          <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, message: "请输入名称" }]}>
            <Input maxLength={100} autoFocus />
          </Form.Item>
          <ErrorAlert error={saveQuery.error} style={{ marginBottom: 12 }} />
          <button className="btn p" type="submit" disabled={saveQuery.isPending}>
            保存
          </button>
        </Form>
      </Modal>
    </>
  );
}

function SearchMode({ value, onChange, semanticOff }: { value: "query" | "semantic"; onChange: (v: "query" | "semantic") => void; semanticOff?: string }) {
  return (
    <div className="seg-mini" role="tablist" aria-label="检索方式">
      {(
        [
          ["query", "查询式"],
          ["semantic", "语义"],
        ] as const
      ).map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={value === v}
          disabled={v === "semantic" && !!semanticOff}
          title={v === "semantic" ? semanticOff : undefined}
          onClick={() => onChange(v)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function SegmentedCtx({ value, onChange, disabled }: { value: CtxMode; onChange: (v: CtxMode) => void; disabled?: boolean }) {
  const opts: [CtxMode, string, string?][] = [
    ["word", "10 词", "左 10 词、右为 10 减命中词数"],
    ["char", "40 字"],
    ["sentence", "整句"],
    ["paragraph", "整段"],
  ];
  return (
    <div className="seg-mini" role="tablist" aria-label="语境长度">
      {opts.map(([v, l, tip]) => (
        <button key={v} type="button" role="tab" aria-selected={value === v} title={tip} disabled={disabled} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function SortMenu({
  value,
  sortMode,
  onChange,
  onSortModeChange,
  off,
}: {
  value: SearchSort;
  sortMode: "freq" | "alpha";
  onChange: (v: SearchSort) => void;
  onSortModeChange: (m: "freq" | "alpha") => void;
  /** why the order cannot be changed now, shown on hover; else null */
  off?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const currentLabel = SORTS.find(([k]) => k === value)![1];
  const suffix = byNeighbour(value) && sortMode === "alpha" ? "（按字母）" : "";
  const button = (
    <button className="btn s" type="button" aria-label="排序" aria-haspopup="dialog" aria-expanded={open} disabled={!!off}>
      <span>
        排序：{currentLabel}
        {suffix}
      </span>
      <Icon name="down" size={12} />
    </button>
  );
  if (off) return <OffTip why={off}>{button}</OffTip>;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomLeft"
      content={
        <div className="sort-pop" role="menu" aria-label="排序选项">
          {SORTS.map(([k, label]) => (
            <button
              key={k}
              className={`sort-pop-item ${value === k ? "on" : ""}`}
              type="button"
              role="menuitemradio"
              aria-checked={value === k}
              onClick={() => {
                onChange(k);
                setOpen(false);
              }}
            >
              <span>{label}</span>
              {value === k && <Icon name="check" size={14} />}
            </button>
          ))}
          <div className="sort-pop-foot">
            <Segmented
              size="small"
              block
              value={sortMode}
              options={[
                { value: "freq", label: "按模式频次" },
                { value: "alpha", label: "按字母" },
              ]}
              onChange={(v) => onSortModeChange(v as "freq" | "alpha")}
            />
          </div>
        </div>
      }
    >
      {button}
    </Popover>
  );
}
