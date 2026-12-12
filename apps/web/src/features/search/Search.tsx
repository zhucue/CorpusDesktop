import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Form, Input, Modal, Popover, Segmented, Select, Space } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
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
  type SearchRequest as BaseSearchRequest,
  type SearchResult,
  type SearchScope,
  type Span,
  type StatProfile,
} from "../../api";
import { ErrorAlert, Empty, IndexPendingNote, QueryChip, Tip } from "../../components/common";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { conditionTerms, hasPos, KwicTable, type KwicMark, type KwicRow } from "../../components/results/Kwic";
import { cpLength, labelColor } from "../../components/annot/spans";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useShell } from "../../components/shell/shell";
import { canWriteTerms, describeScope, useCorpora, useMe, useProjectId, useSubcorpora } from "../../lib/data";
import { fmt, fmtShortTime } from "../../lib/format";
import { useExportJob } from "../../lib/exportJob";
import { JobWait } from "../../lib/jobWait";
import { posLegend } from "../../lib/pos";
import {
  AntconcIndexNotice,
  antconcIndexBlockReason,
  checkAntconcQuery,
  PROFILE_OPTIONS,
} from "../stats/antconc";
import { distRows, type DistRow } from "../stats/columns";
import { useStatJob } from "../stats/useStatJob";
import { defaultLayer, useLabelSets, useLayers } from "../annotate/data";
import ContextInspector, { hitEvidence } from "./ContextInspector";
import SentenceTree from "./SentenceTree";
import TermExampleButton from "../knowledge/TermExampleButton";
import { useDebounced } from "../../lib/useDebounced";
import { loadHistory, pushHistory, sameHistoryEntry, type HistoryEntry } from "./history";
import { savedSearchView, saveSearchView } from "./lastSearch";
import { queryExample } from "./examples";
import { distributionFields, fieldLabel, filterText } from "./fields";
import { posGroups } from "./posTags";
import { convertScript, guessScript, scriptLabel } from "./script";
import { sortNote, useCountPoll, type SearchCounts, type SearchPage } from "./countPoll";
import { withCondition } from "./condition";
import {
  AlignedInput,
  AnalyzeMenu,
  COLLOCATE_OFF,
  ExportMenu,
  hasPosition,
  isAlignedError,
  parseAlignedParam,
  parseCollocateParam,
  PLATFORM_PROFILE_TIP,
  POSITION_OFF,
  SampleDialog,
} from "./SearchTools";
import SemanticSearch from "./SemanticSearch";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { useDemoLanding } from "../demo/landing";
import "./search.css";

const PAGE_SIZE = 50;

/** Syntax chips: the first five show on the query card after 词性 ▾, the rest sit under 更多语法 ▾. */
const CHIPS_SHOWN = 5;
const CHIPS: [string, string, string][] = [
  ["词/n", "/n", "词 + 词性"],
  ["$3", " $3 ", "中间最多 3 个词"],
  ["+条件", " +", "同句须出现"],
  ["-排除", " -", "同句不出现"],
  ['"精确"', '""', "精确词形"],
  ["$2-5", " $2-5 ", "中间 2 到 5 个词"],
  ["|", "|", "或"],
  ["*", "*", "任意词"],
  ["?", "?", "任意单字"],
  ["{pos=}", "{pos=}", "词性属性，可接在词后"],
  ["{dep=}", "{dep=}", "依存关系，可接在词后"],
  ["{lemma=}", "{lemma=}", "词元"],
  ["[标签]", "[]", "片段标签：[时态]、词[时态]、[时态:k=v]"],
];

/** AntConc profile syntax chips (frontend-design.md 4.16.8). */
const ANTCONC_CHIPS: [string, string, string][] = [
  ["*", "*", "任意词或任意字母串"],
  ["?", "?", "任意单字母"],
  ["|", "|", "或"],
];

const ANTCONC_SORTS: ["right3" | "left3" | "position" | "random", string][] = [
  ["right3", "右 1 › 右 2 › 右 3"],
  ["left3", "左 1 › 左 2 › 左 3"],
  ["position", "出处"],
  ["random", "随机"],
];

type CtxMode = "word" | "char" | "sentence" | "paragraph";

/** Why row actions and the hits export are off: the rows are the previous search's page, or the search expired. */
const PENDING_OFF = "检索完成后可用";
const EXPIRED_OFF = "检索结果已失效，请重新检索";
const CROSS_SENTENCE_OFF = "命中跨句，术语例句和证据篮只收单句";

function resolveUrlProfile(p: URLSearchParams, fallback: StatProfile): StatProfile {
  const raw = p.get("profile");
  if (raw === "antconc" || raw === "platform") return raw;
  // Legacy saved queries, help links and old stats links carry ?q= without ?profile=: open in platform profile (§2.4).
  if (p.get("q")) return "platform";
  return fallback;
}

function parseUrlSort(raw: string | null, prof: StatProfile): BaseSearchRequest["sort"] {
  if (prof === "antconc") {
    return raw === "left3" || raw === "position" || raw === "random" ? raw : "right3";
  }
  return raw === "left" || raw === "right" || raw === "random" ? raw : "position";
}

/** P11: 简繁通查 (contracts/p11.md §一); omitted = on for corpora with Chinese. */
type SearchRequest = BaseSearchRequest & { script_variants?: boolean };

/** Corpus has Chinese text (document languages from the index profile, else its declared language). */
function zhCorpus(c: { language?: string; meta?: { languages?: string[] } } | null | undefined): boolean {
  const langs = c?.meta?.languages?.length ? c.meta.languages : [c?.language ?? ""];
  return langs.some((l) => /^(zh|cmn|zho|chi)\b/i.test(l ?? ""));
}

/** Spans of a KWIC page's sentences, one request per page (POST /search/span-marks). */
type SpanMarks = { items: { document_id: string; sentence_index: number; spans: Pick<Span, "start_cp" | "end_cp" | "label" | "status">[] }[] };

const isExpired = (e: unknown) => e instanceof ApiError && e.code === "SEARCH_EXPIRED";
function withoutSearchId(r: SearchRequest): SearchRequest {
  const { search_id: _ignored, ...rest } = r;
  return rest;
}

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
  onSwitchToPlatform,
}: {
  query: string;
  parse: ParseResult | undefined;
  error: unknown;
  onSwitchToPlatform?: () => void;
}) {
  if (!query) return <span className="muted">输入查询式</span>;
  if (error) return <span className="bad">{errorText(error)}</span>;
  // the parse of the query and range on screen has not returned yet
  if (!parse) return <span className="muted">解析中…</span>;
  if (!parse.ok && parse.error) {
    if (parse.error.code === "ANTCONC_QUERY_UNSUPPORTED") {
      return (
        <>
          <span className="bad">
            <Icon name="alert" size={14} />
            AntConc 口径不支持词性等条件
          </span>
          {onSwitchToPlatform && (
            <button type="button" className="wordlink" onClick={onSwitchToPlatform}>
              切换到平台口径
            </button>
          )}
        </>
      );
    }
    const chars = Array.from(query);
    const p = parse.error.position;
    return (
      <>
        <span className="bad">
          <Icon name="alert" size={14} />第 {p + 1} 个字符：{parse.error.message}
        </span>
        <span className="q">
          {chars.slice(0, p).join("")}
          <span className="caret-mark">{chars[p] ?? " "}</span>
          {chars.slice(p + 1).join("")}
        </span>
      </>
    );
  }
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
      <span className="ok" style={{ marginLeft: 8 }}>
        <Icon name="check" size={14} />
        可检索
      </span>
    </>
  );
}

/**
 * Counts of the search, one line at the top of the result card: 命中 n 次 · n 句 · n 篇 (parallel corpora: n 对).
 * Final values straight away: rolling from the previous search's count read as a wrong number (QA Q24).
 */
export function SummaryCounts({
  counts,
  searching,
  note,
  parallel,
  antconc,
}: {
  counts: SearchCounts | null;
  /** A new search is running: the previous counts are not shown. */
  searching?: boolean;
  /** The translation condition, e.g. 译文含 translate. */
  note?: string;
  /** Parallel corpus: sentence pairs, not documents (one document per language side). */
  parallel?: boolean;
  /** AntConc profile counts bar shows only hits and documents (frontend-design.md 4.16.8). */
  antconc?: boolean;
}) {
  const pending = searching ? "检索中" : !counts ? "检索中" : !counts.complete ? (counts.failed ? "未完成" : "计算中") : null;
  const third = parallel ? counts?.pairs ?? counts?.sentences : counts?.documents;
  return (
    <div className="sum-counts" role="status" aria-label="计数">
      <span className="sum-k">命中</span>
      {pending ? (
        <span className="sum-pending">{pending}</span>
      ) : antconc ? (
        <>
          <b className="num">{fmt(counts!.hits)}</b>
          <span>次</span>
          <span className="sum-sep">·</span>
          <b className="num">{fmt(counts!.documents ?? 0)}</b>
          <span>篇</span>
        </>
      ) : (
        <>
          <b className="num">{fmt(counts!.hits)}</b>
          <span>次</span>
          <span className="sum-sep">·</span>
          <b className="num">{fmt(counts!.sentences)}</b>
          <span>句</span>
          <span className="sum-sep">·</span>
          <b className="num">{fmt(third ?? 0)}</b>
          <span>{parallel ? "对" : "篇"}</span>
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
function PosPicker({ info, onInsert }: { info: ParseCorpus | undefined; onInsert: (snippet: string) => void }) {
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
            {info ? `${tagsetText(info.tagset_name)} · 写作 词/标签，如 语言/${tags.find((t) => t.tag === "NOUN" || t.tag === "n")?.tag ?? tags[0]?.tag ?? "n"}` : "选择语料库后列出词性"}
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

/** 更多语法 ▾: the syntax chips beyond the first five, each with what it does. */
function MoreSyntax({ onInsert }: { onInsert: (snippet: string) => void }) {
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
          {CHIPS.slice(CHIPS_SHOWN).map(([label, snippet, tip]) => (
            <button
              key={label}
              className="syntax-item"
              type="button"
              aria-label={`${label}：${tip}`}
              onClick={() => {
                setOpen(false);
                onInsert(snippet);
              }}
            >
              <span className="chip">{label}</span>
              <span className="syntax-tip">{tip}</span>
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
  tip,
}: {
  off?: string;
  tip?: string;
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
    <div className="sum-dist" role="group" aria-label="分布" title={off ?? tip}>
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
            <button className="btn xs" type="button" disabled={!!off} title={off ?? tip} onClick={onRun}>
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
  currentReq,
  onPick,
  onClose,
  scopeName,
}: {
  open: boolean;
  items: HistoryEntry[];
  currentReq: SearchRequest | null;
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
          const isCurrent =
            !!currentReq &&
            sameHistoryEntry(h, {
              query: currentReq.query,
              scope: currentReq.scope,
              profile: currentReq.profile ?? "platform",
              match: currentReq.match ?? "word",
              collocate: currentReq.collocate ?? null,
              aligned: currentReq.aligned ?? null,
            });
          const extra = [
            h.profile === "antconc" ? "AntConc 口径" : null,
            h.match === "substring" ? "按字符" : null,
            h.collocate?.word ? `搭配「${h.collocate.word}」` : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <button
              key={`${h.query}-${h.profile ?? "platform"}-${i}`}
              className={`hist-item ${isCurrent ? "on" : ""}`}
              type="button"
              style={{ ["--i" as string]: i }}
              onClick={() => onPick(h)}
              tabIndex={open ? 0 : -1}
            >
              <QueryChip q={h.query} />
              <span className="num">{h.hits != null ? `${fmt(h.hits)} 次` : ""}</span>
              <span className="meta">
                {scopeName(h)}
                {extra ? ` · ${extra}` : ""}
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

type DistBase = { query: string; scope: SearchScope; aligned?: SearchRequest["aligned"] };
type LayerPick = { corpus: string | null; pos?: string | null; dep?: string | null; span?: string | null };

/** The page state kept between visits (lastSearch.ts). */
interface SearchView {
  /** the link of the search on screen */
  params: string;
  /** the shell range when left */
  shellScopeKey: string;
  /** the AntConc search on screen was found expired: restored read-only, with nothing requested until 重新检索 */
  expired: unknown;
  profile: StatProfile;
  match: "word" | "substring";
  query: string;
  mode: "query" | "semantic";
  tempScope: SearchScope | null;
  collocate: CollocateCondition | null;
  ctxMode: CtxMode;
  sort: SearchRequest["sort"];
  sortMode: "freq" | "alpha";
  req: SearchRequest | null;
  runId: number;
  within: string;
  withinOp: "+" | "-";
  withinBase: string | null;
  variantsPick: { corpus: string | undefined; on: boolean } | null;
  posOn: boolean;
  distBase: DistBase | null;
  picked: number | null;
  distPick: string | null;
  distRuns: Record<string, string>;
  alignedOp: "+" | "-";
  alignedQuery: string;
  layerPick: LayerPick;
  layersOpen: boolean;
  alignedOpen: boolean;
  distOrigin: SearchRequest | null;
  baseSearched: { key: string; query: string } | null;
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
  const defaultProfile: StatProfile = project.data?.stat_profile ?? "antconc";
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

  const initialProfile = restored?.profile ?? resolveUrlProfile(params, defaultProfile);
  const [profile, setProfile] = useState<StatProfile>(initialProfile);
  const profileFixedRef = useRef<boolean>(Boolean(restored || params.get("profile") || params.get("q")));
  const [match, setMatch] = useState<"word" | "substring">(() => restored?.match ?? (params.get("match") === "substring" ? "substring" : "word"));
  const [query, setQuery] = useState(restored?.query ?? "");
  const [mode, setMode] = useState<"query" | "semantic">(restored?.mode ?? "query");
  const [tempScope, setTempScope] = useState<SearchScope | null>(restored?.tempScope ?? null); // filtered scope from stats links
  const [collocate, setCollocate] = useState<CollocateCondition | null>(() => (restored ? restored.collocate : parseCollocateParam(params.get("collocate"))));
  const [ctxMode, setCtxMode] = useState<CtxMode>(() => restored?.ctxMode ?? (initialProfile === "antconc" ? "word" : "char"));
  const [sort, setSort] = useState<SearchRequest["sort"]>(() => restored?.sort ?? parseUrlSort(params.get("sort"), initialProfile));
  const [sortMode, setSortMode] = useState<"freq" | "alpha">(() => restored?.sortMode ?? (params.get("sort_mode") === "alpha" ? "alpha" : "freq"));
  const [req, setReq] = useState<SearchRequest | null>(restored?.req ?? null);
  // part of the results' cache key: a restored search shows the page it left without searching again
  const [runId, setRunId] = useState(restored?.runId ?? 0);
  // An AntConc search found expired (its export, a page or its count answered 409, here or before leaving the page):
  // its rows stay on screen read-only, and nothing is requested, until 重新检索 runs a new search.
  const [expired, setExpired] = useState<unknown>(restored?.expired ?? null);
  const [selected, setSelected] = useState<string | null>(null);
  const [within, setWithin] = useState(restored?.within ?? "");
  const [withinOp, setWithinOp] = useState<"+" | "-">(restored?.withinOp ?? "+");
  // the query before 结果内筛选 added its condition; restored when the filter is cleared
  const [withinBase, setWithinBase] = useState<string | null>(restored?.withinBase ?? null);
  const [variantsPick, setVariantsPick] = useState<{ corpus: string | undefined; on: boolean } | null>(restored?.variantsPick ?? null);
  const [posOn, setPosOn] = useState(restored?.posOn ?? false);
  const [histOpen, setHistOpen] = useState(false);
  // history per account and project (contracts/p12.md §7.1)
  const me = useMe().data;
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory(me, projectId));
  const [saving, setSaving] = useState(false);
  const [distBase, setDistBase] = useState<DistBase | null>(restored?.distBase ?? null);
  const [picked, setPicked] = useState<number | null>(restored?.picked ?? null);
  const [distPick, setDistPick] = useState<string | null>(restored?.distPick ?? null); // field chosen in the select
  const [distRuns, setDistRuns] = useState<Record<string, string>>(restored?.distRuns ?? {}); // search (query + scope) → computed field
  const [expanded, setExpanded] = useState<string | null>(null);
  const [alignedOp, setAlignedOp] = useState<"+" | "-">(restored?.alignedOp ?? "+");
  const [alignedQuery, setAlignedQuery] = useState(restored?.alignedQuery ?? "");
  const [sampling, setSampling] = useState(false);
  const [layerPick, setLayerPick] = useState<LayerPick>(restored?.layerPick ?? { corpus: null });
  // 标注层 / 译文条件 rows of the query card: a light tag until opened, open while they hold a value
  const [layersOpen, setLayersOpen] = useState(restored?.layersOpen ?? false);
  const [alignedOpen, setAlignedOpen] = useState(restored?.alignedOpen ?? false);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastParams = useRef<string>("");
  // the AntConc search a distribution part's (platform) examples replaced; restored when the pick is cleared
  const distOrigin = useRef<SearchRequest | null>(restored?.distOrigin ?? null);
  // shell range set by a replay (link, history, saved query): keeps the conditions restored with it
  const replayScope = useRef<string | null>(null);

  const scope: SearchScope | null = tempScope ?? shell.scope;
  // a document-position part (B06): search and its CSV / XLSX export only; the other tools are off
  const shownMode = hasPosition(scope) ? "query" : mode;
  const allCorpora = corpora.data?.items ?? [];
  const allSubs = subcorpora.data?.items ?? [];
  const info = describeScope(scope, allCorpora, allSubs);
  const zh = zhCorpus(info.corpus);
  const isAntconc = profile === "antconc";
  const effectiveMatch: "word" | "substring" = isAntconc && zh ? match : "word";
  const variants = variantsPick && variantsPick.corpus === info.corpus?.id ? variantsPick.on : zh;

  // Follow the project's default profile once it loads on a fresh open without URL query/profile or user edits.
  useEffect(() => {
    if (profileFixedRef.current || req || query.trim()) return;
    if (defaultProfile !== profile) {
      setProfile(defaultProfile);
      setCtxMode(defaultProfile === "antconc" ? "word" : "char");
      setSort(defaultProfile === "antconc" ? "right3" : "position");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultProfile]);

  /* ---------- annotation layers for {pos=} / {dep=} (default: latest ready layer of the corpus) ---------- */
  const layersQ = useLayers(projectId);
  const allLayers = layersQ.data ?? [];
  const labelSetsQ = useLabelSets(projectId);
  const corpusLayers = allLayers.filter((l) => l.corpus_id === info.corpus?.id && l.status === "ready");
  const pickLayer = (kind: "pos" | "dep" | "span"): string | null => {
    const p = layerPick.corpus === info.corpus?.id ? layerPick[kind] : undefined;
    return p === undefined ? (defaultLayer(allLayers, info.corpus?.id, kind)?.id ?? null) : p;
  };
  const posLayer = pickLayer("pos");
  const depLayer = pickLayer("dep");
  const spanLayer = pickLayer("span");
  const layerKinds = (["pos", "dep", "span"] as const).filter((k) => corpusLayers.some((l) => l.kind === k));
  // a layer other than the corpus default (latest ready layer) counts as set
  const layersSet = layerKinds.some((k) => pickLayer(k) !== (defaultLayer(allLayers, info.corpus?.id, k)?.id ?? null));
  const showLayers = !isAntconc && layerKinds.length > 0 && (layersOpen || layersSet);
  // the folded tag names the layers in effect on hover
  const layerNames = layerKinds
    .map((k) => corpusLayers.find((l) => l.id === pickLayer(k)))
    .filter((l) => !!l)
    .map((l) => `${l.kind === "pos" ? "词性" : l.kind === "dep" ? "依存" : "片段"}：${l.name}`)
    .join("；");
  function layersFor(sc: SearchScope): SearchRequest["layers"] | undefined {
    const cid = describeScope(sc, allCorpora, allSubs).corpus?.id;
    const same = cid === info.corpus?.id;
    const pos = same ? posLayer : (defaultLayer(allLayers, cid, "pos")?.id ?? null);
    const dep = same ? depLayer : (defaultLayer(allLayers, cid, "dep")?.id ?? null);
    const span = same ? spanLayer : (defaultLayer(allLayers, cid, "span")?.id ?? null);
    return pos || dep || span ? { ...(pos ? { pos } : {}), ...(dep ? { dep } : {}), ...(span ? { span } : {}) } : undefined;
  }

  /* ---------- parse as you type, against the corpus searched (tagset, layers) ---------- */
  const scopeStr = scope ? JSON.stringify(scope) : "";
  const corpusReady = info.corpus?.status === "ready" || info.corpus?.status === "stale";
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
  // The query, profile, match and range are parsed together once all of them have settled: a replay that changes them
  // at once (saved query, history, link) never asks about the new match with the old query, and the line and 检索
  // show only the parse of what is on screen, never the previous query's or range's while the new one is pending.
  const parseInput = JSON.stringify({
    query: query.trim(),
    profile,
    match: effectiveMatch,
    scope: scope && corpusReady ? scope : null,
  });
  const settledInput = useDebounced(parseInput, 300);
  const parseCurrent = settledInput === parseInput;
  const parseArgs = useMemo(
    () => JSON.parse(settledInput) as { query: string; profile: StatProfile; match: "word" | "substring"; scope: SearchScope | null },
    [settledInput],
  );
  const parse = useQuery({
    queryKey: ["parse", parseArgs.profile, parseArgs.match, parseArgs.query, parseArgs.scope ? JSON.stringify(parseArgs.scope) : ""],
    queryFn: () =>
      api.post<ParseResult>(
        "/search/parse",
        parseArgs.profile === "antconc"
          ? { profile: "antconc", query: parseArgs.query, match: parseArgs.match, ...(parseArgs.scope ? { scope: parseArgs.scope } : {}) }
          : { query: parseArgs.query, ...(parseArgs.scope ? { scope: parseArgs.scope } : {}) },
      ),
    enabled: parseArgs.query.length > 0,
    staleTime: Infinity,
    meta: { background: true },
  });
  const localAntconcCheck = isAntconc && query.trim() ? checkAntconcQuery(query.trim()) : null;
  const serverParseShown = parseCurrent ? parse.data : undefined;
  const parseError = parseCurrent ? parse.error : null;
  const parseShown: ParseResult | undefined =
    localAntconcCheck && !localAntconcCheck.ok
      ? serverParseShown && !serverParseShown.ok
        ? serverParseShown
        : {
            ok: false,
            anchor: "",
            conditions: [],
            tokens: [],
            error: {
              position: localAntconcCheck.position,
              message: localAntconcCheck.message,
              code: localAntconcCheck.code,
            },
          }
      : serverParseShown;
  const parseBad = !!parseShown && !parseShown.ok;

  /* ---------- search ---------- */
  const search = useQuery({
    queryKey: ["search", runId, req],
    // SEARCH_EXPIRED: the platform profile searches again without search_id (contracts/p1.md); the AntConc profile
    // binds paging to the search it started and asks for a new search (contracts/p13.md §4.7).
    queryFn: async () => {
      try {
        return await api.post<SearchPage>("/search", req);
      } catch (e) {
        if (!isExpired(e) || !req?.search_id || req.profile === "antconc") throw e;
        message.info(errorText(e));
        return api.post<SearchPage>("/search", withoutSearchId(req));
      }
    },
    enabled: !!req && !expired,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    // kept while the user works on other pages, so returning to 检索 shows the page without searching again
    gcTime: 30 * 60 * 1000,
    retry: false,
  });
  // No request (cleared by a profile switch): no result on screen, even while the query cache keeps the last page.
  const result = req ? search.data : undefined;
  // The page on screen belongs to the request in effect only once it has returned, not while the previous page is kept
  // during a new search; row actions and exports are bound to that returned pair.
  const resultFresh = !!result && !search.isPlaceholderData;
  const shownReqRef = useRef<SearchRequest | null>(null);
  if (resultFresh) shownReqRef.current = req;
  const shownReq = resultFresh ? req : shownReqRef.current;
  const searchErrCode = errorCode(search.error);
  const isSearchIndexErr = isAntconc && (searchErrCode === "ANTCONC_INDEX_PENDING" || searchErrCode === "ANTCONC_INDEX_FAILED");
  useEffect(() => {
    if (isSearchIndexErr) void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
  }, [isSearchIndexErr, projectId, qc]);
  const noticeCorpus =
    isSearchIndexErr &&
    searchErrCode === "ANTCONC_INDEX_PENDING" &&
    info.corpus &&
    info.corpus.antconc_index?.state !== "building" &&
    info.corpus.antconc_index?.state !== "failed"
      ? { ...info.corpus, antconc_index: { ...info.corpus.antconc_index, state: "building" as const } }
      : info.corpus;
  const indexBlockReason = antconcIndexBlockReason(profile, [noticeCorpus]);
  useEffect(() => {
    if (isAntconc && req && searchErrCode === "ANTCONC_INDEX_PENDING" && info.corpus?.antconc_index?.state === "ready") {
      setRunId((n) => n + 1);
    }
  }, [isAntconc, req, searchErrCode, info.corpus?.antconc_index?.state]);

  // 简繁通查: the query as searched (Han strings with their other spellings), for the tools that count the
  // same hits (distribution, breakdown, translations, sampling, tidy export)
  const searched = result?.searched_query && req && result.searched_query !== req.query ? result.searched_query : null;
  const toolReq = req && searched ? { ...req, query: searched } : req;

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
    expired: (r) => {
      if (r.profile === "antconc") {
        setExpired(new ApiError(409, "SEARCH_EXPIRED", "检索结果已失效"));
        return;
      }
      setRunId((k) => k + 1);
      setReq(withoutSearchId(r));
    },
    // the final count joins the cached pages of its search, so a return to 检索 shows it without counting again
    settled: (id, final) =>
      qc.setQueriesData<SearchPage>({ queryKey: ["search"] }, (old) => (old && old.search_id === id ? { ...old, counts: final } : old)),
    isExpired,
    paused: !!expired,
  });
  // an AntConc page of an expired search: the search is expired and the page shown before stays
  useEffect(() => {
    if (req?.profile !== "antconc" || !isExpired(search.error)) return;
    setExpired(search.error);
    if (shownReqRef.current) setReq(shownReqRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.error]);

  // History keeps the final hit count and criteria.
  useEffect(() => {
    if (!req || !counts?.complete || picked != null) return;
    const reqProf: StatProfile = req.profile ?? "platform";
    setHistory(
      pushHistory(me, projectId, {
        query: req.query,
        scope: req.scope,
        scopeName: info.name,
        hits: counts.hits,
        at: new Date().toISOString(),
        profile: reqProf,
        match: reqProf === "antconc" ? (req.match ?? "word") : undefined,
        sort: req.sort,
        sort_mode: reqProf === "antconc" && (req.sort === "right3" || req.sort === "left3") ? (req.sort_mode ?? "freq") : null,
        seed: req.sort === "random" ? (req.seed ?? (resultFresh ? result?.seed : null) ?? null) : null,
        collocate: reqProf === "antconc" ? (req.collocate ?? null) : null,
        aligned: reqProf === "platform" ? (req.aligned ?? null) : null,
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts?.complete, counts?.hits, req?.query, req?.profile, req?.match, req?.sort, req?.sort_mode, result?.seed]);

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
  // The query the distribution counts: the base search's query as searched (简繁通查 expanded), read from the base
  // search's own returned page. A distribution part's examples on screen never change it, so opening them does not
  // recompute the distribution.
  const baseSearched = useRef<{ key: string; query: string } | null>(restored?.baseSearched ?? null);
  if (resultFresh && picked == null && req && distBase && req.query === distBase.query) {
    baseSearched.current = { key: distKey, query: searched ?? req.query };
  }
  const distQuery = baseSearched.current?.key === distKey ? baseSearched.current.query : null;
  // Re-paging keeps distBase, so the same computed field (and the cached stat) is reused.
  const distField = distBase ? (distRuns[distKey] ?? null) : null;
  const distBody =
    distBase && distField && distQuery
      ? {
          scope: distBase.scope,
          query: distQuery,
          field: distField,
          bins: 10,
          project_id: projectId,
          ...(distBase.aligned ? { aligned: distBase.aligned } : {}),
        }
      : null;
  const dist = useStatJob("distribution", distBody, projectId, 0, { quiet: true });
  const dRows = useMemo(() => (dist.stat ? distRows(dist.stat) : undefined), [dist.stat]);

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
    profile?: StatProfile;
    match?: "word" | "substring";
    ctxMode?: CtxMode;
    sort?: SearchRequest["sort"];
    sortMode?: "freq" | "alpha";
    seed?: number;
    collocate?: CollocateCondition | null;
    query?: string;
    scope?: SearchScope | null;
    fromDist?: boolean;
    layers?: SearchRequest["layers"];
    aligned?: SearchRequest["aligned"] | null;
    keepWithin?: boolean;
    variants?: boolean;
    /** a restored search opens on the page it was left on */
    page?: number;
  }): SearchRequest | undefined {
    const q = (opts?.query ?? query).trim();
    const sc = opts && "scope" in opts ? opts.scope : scope;
    if (!sc || !q) return;
    const prof: StatProfile = opts?.profile ?? profile;
    const scCorpus = describeScope(sc, allCorpora, allSubs).corpus;
    const scZh = zhCorpus(scCorpus);
    const effCtx: CtxMode = opts?.ctxMode ?? (prof === "antconc" ? ctxMode : ctxMode === "word" ? "char" : ctxMode);
    const effSort: SearchRequest["sort"] =
      opts?.sort ??
      (prof === "antconc"
        ? sort === "left" || sort === "right"
          ? "right3"
          : sort
        : sort === "right3" || sort === "left3"
          ? "position"
          : sort);
    const effSortMode: "freq" | "alpha" = opts?.sortMode ?? sortMode;
    const rawMatch = opts?.match ?? match;
    // When corpora haven't loaded yet (`!allCorpora.length`), keep explicit `"substring"` from URL/history; otherwise require Chinese corpus.
    const effMatch: "word" | "substring" = prof === "antconc" && (scZh || (!allCorpora.length && rawMatch === "substring")) ? rawMatch : "word";
    const effCollocate: CollocateCondition | null = prof === "antconc" ? (opts && "collocate" in opts ? (opts.collocate ?? null) : collocate) : null;

    let next: SearchRequest;
    if (prof === "antconc") {
      next = {
        profile: "antconc",
        match: effMatch,
        scope: sc,
        query: q,
        context: effCtx === "word" ? { unit: "word", size: 10 } : { unit: effCtx, size: 40 },
        sort: effSort,
        ...(effSort === "right3" || effSort === "left3" ? { sort_mode: effSortMode } : {}),
        ...(effCollocate ? { collocate: effCollocate } : {}),
        page: opts?.page ?? 1,
        page_size: PAGE_SIZE,
        include_tokens: false,
      };
    } else {
      const scParallel = !!scCorpus?.parallel;
      const al = opts && "aligned" in opts ? opts.aligned : scParallel && alignedQuery.trim() ? { op: alignedOp, query: alignedQuery.trim() } : null;
      next = {
        profile: "platform",
        scope: sc,
        query: q,
        context: { unit: effCtx === "word" ? "char" : effCtx, size: 40 },
        sort: effSort,
        page: opts?.page ?? 1,
        page_size: PAGE_SIZE,
        include_tokens: true,
      };
      const scVariants = opts?.variants ?? (variantsPick && variantsPick.corpus === scCorpus?.id ? variantsPick.on : scZh);
      if (scZh || scVariants) next.script_variants = scVariants;
      const lay = opts?.layers ? { ...layersFor(sc), ...opts.layers } : layersFor(sc);
      if (lay) next.layers = lay;
      if (al) next.aligned = al;
    }
    if (effSort === "random") next.seed = opts?.seed ?? Math.floor(Math.random() * 1e9);

    setExpired(null);
    setRunId((n) => n + 1);
    setReq(next);
    setSelected(null);
    setExpanded(null);
    if (!opts?.fromDist) distOrigin.current = null;
    if (!opts?.keepWithin) {
      setWithin("");
      setWithinBase(null);
    }
    if (!opts?.fromDist) {
      setPicked(null);
      setDistBase({ query: q, scope: sc, aligned: next.aligned });
      const p: Record<string, string> = { q, scope: JSON.stringify(sc), profile: prof };
      if (prof === "antconc" && effMatch === "substring") p.match = "substring";
      if (effSort !== (prof === "antconc" ? "right3" : "position")) p.sort = effSort;
      if (prof === "antconc" && (effSort === "right3" || effSort === "left3") && effSortMode !== "freq") p.sort_mode = effSortMode;
      if (effSort === "random" && next.seed != null) p.seed = String(next.seed);
      if (next.aligned) p.aligned = JSON.stringify(next.aligned);
      if (next.collocate) p.collocate = JSON.stringify(next.collocate);
      lastParams.current = new URLSearchParams(p).toString();
      setParams(p, { replace: true });
      setHistory(
        pushHistory(me, projectId, {
          query: q,
          scope: sc,
          scopeName: describeScope(sc, allCorpora, allSubs).name,
          hits: null,
          at: new Date().toISOString(),
          profile: prof,
          match: prof === "antconc" ? effMatch : undefined,
          sort: effSort,
          sort_mode: prof === "antconc" && (effSort === "right3" || effSort === "left3") ? effSortMode : null,
          seed: effSort === "random" ? (next.seed ?? null) : null,
          collocate: effCollocate,
          aligned: next.aligned ?? null,
        }),
      );
    }
    return next;
  }

  function switchProfile(next: StatProfile) {
    if (next === profile) return;
    profileFixedRef.current = true;
    setProfile(next);
    setExpired(null);
    setReq(null);
    setRunId((n) => n + 1);
    setSelected(null);
    setExpanded(null);
    setPicked(null);
    setDistBase(null);
    distOrigin.current = null;
    setCollocate(null);
    setMatch("word");

    let nextScope = scope;
    let nextCtx: CtxMode = ctxMode;
    let nextSort: SearchRequest["sort"] = sort;
    const nextSortMode: "freq" | "alpha" = "freq";

    if (next === "antconc") {
      nextCtx = "word";
      nextSort = "right3";
      setCtxMode("word");
      setSort("right3");
      setSortMode("freq");
      setWithin("");
      setWithinBase(null);
      setAlignedQuery("");
      setAlignedOpen(false);
      setPosOn(false);
      if (tempScope && "filter" in tempScope && tempScope.position) {
        const { position: _pos, ...rest } = tempScope;
        const cleaned = Object.keys(rest.filter).length > 0 ? rest : null;
        setTempScope(cleaned);
        nextScope = cleaned ?? shell.scope;
      }
    } else {
      nextCtx = ctxMode === "word" ? "char" : ctxMode;
      nextSort = sort === "right3" || sort === "left3" ? "position" : sort;
      setCtxMode(nextCtx);
      setSort(nextSort);
    }

    const q = query.trim();
    if (!q || !nextScope) return;
    if (next === "antconc") {
      if (!checkAntconcQuery(q).ok) return;
      if (antconcIndexBlockReason("antconc", [describeScope(nextScope, allCorpora, allSubs).corpus])) return;
    }
    run({
      profile: next,
      query: q,
      scope: nextScope,
      match: "word",
      ctxMode: nextCtx,
      sort: nextSort,
      sortMode: nextSortMode,
      collocate: null,
      aligned: null,
    });
  }

  /** Sets the shell range for a replay (link, history, saved query) without clearing the conditions restored with it. */
  function setReplayScope(sc: Scope) {
    const norm = "subcorpus_id" in sc && sc.subcorpus_id ? { subcorpus_id: sc.subcorpus_id } : { corpus_id: (sc as { corpus_id: string }).corpus_id };
    const key = `${JSON.stringify(norm)}#${shell.scopePicks ?? 0}`;
    // an unchanged range fires no change to skip
    replayScope.current = key === shellScopeKey ? null : key;
    shell.setScope(sc);
  }

  // Open from a link: ?q=…&scope=… (stats "回到例句", saved queries, palette).
  useEffect(() => {
    const s = params.toString();
    if (s === lastParams.current) return;
    lastParams.current = s;
    const q = params.get("q");
    const sc = parseScopeParam(params.get("scope"));
    // ?scope= alone (corpus or subcorpus links) sets the range without searching.
    if (sc && "filter" in sc) setTempScope(sc);
    else {
      setTempScope(null);
      if (sc) setReplayScope(sc as Scope);
    }
    if (!q) {
      if (params.get("profile") === "antconc" || params.get("profile") === "platform") {
        const p = params.get("profile") as StatProfile;
        profileFixedRef.current = true;
        setProfile(p);
        setCtxMode(p === "antconc" ? "word" : "char");
        setSort(p === "antconc" ? "right3" : "position");
      }
      return;
    }
    const urlProf = resolveUrlProfile(params, defaultProfile);
    const urlMatch: "word" | "substring" = urlProf === "antconc" && params.get("match") === "substring" ? "substring" : "word";
    const urlSort = parseUrlSort(params.get("sort"), urlProf);
    const urlSortMode: "freq" | "alpha" = params.get("sort_mode") === "alpha" ? "alpha" : "freq";
    const rawSeed = params.get("seed");
    const urlSeed = rawSeed != null && rawSeed !== "" && Number.isFinite(Number(rawSeed)) ? Number(rawSeed) : undefined;
    const urlCollocate = urlProf === "antconc" ? parseCollocateParam(params.get("collocate")) : null;
    const urlCtx: CtxMode = urlProf === "antconc" ? "word" : "char";

    profileFixedRef.current = true;
    setProfile(urlProf);
    setMatch(urlMatch);
    setCtxMode(urlCtx);
    setSort(urlSort);
    setSortMode(urlSortMode);
    setCollocate(urlCollocate);
    setQuery(q);
    const effective = sc ?? shell.scope;
    // "回到例句" from a statistic counted on annotation layers carries them (?layers=)
    let urlLayers: SearchRequest["layers"] | undefined;
    try {
      urlLayers = urlProf === "platform" && params.get("layers") ? (JSON.parse(params.get("layers")!) as SearchRequest["layers"]) : undefined;
    } catch {
      urlLayers = undefined;
    }
    if (urlLayers && effective) {
      const cid = "corpus_id" in effective ? effective.corpus_id : describeScope(effective, allCorpora, allSubs).corpus?.id;
      if (cid) setLayerPick({ corpus: cid, ...urlLayers });
    }
    // 译文条件 from stats rows / assistant links: ?aligned=<JSON {op, query}>
    const urlAligned = urlProf === "platform" ? parseAlignedParam(params.get("aligned")) : null;
    setAlignedOp(urlAligned?.op ?? "+");
    setAlignedQuery(urlAligned?.query ?? "");
    if (effective) {
      run({
        profile: urlProf,
        match: urlMatch,
        ctxMode: urlCtx,
        sort: urlSort,
        sortMode: urlSortMode,
        seed: urlSeed,
        collocate: urlCollocate,
        query: q,
        scope: effective,
        layers: urlLayers,
        aligned: urlAligned,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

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
    profile,
    match,
    query,
    mode,
    tempScope,
    collocate,
    ctxMode,
    sort,
    sortMode,
    req,
    runId,
    within,
    withinOp,
    withinBase,
    variantsPick,
    posOn,
    distBase,
    picked,
    distPick,
    distRuns,
    alignedOp,
    alignedQuery,
    layerPick,
    layersOpen,
    alignedOpen,
    distOrigin: distOrigin.current,
    baseSearched: baseSearched.current,
  };
  useEffect(() => saveSearchView(qc, projectId, view));

  // Demo visitors land on the project's latest saved query; without one the page stays empty (contracts/p12.md §7.3).
  const isDemo = useIsDemo();
  // 术语 on a hit row follows 钉住 (EvidenceProvider): hidden from viewers; demo visitors meet DemoGuard on 加入
  const allowTerm = isDemo || !project.data?.role || canWriteTerms(project.data);
  const bare = !params.get("q") && !params.get("scope");
  const landing = useDemoLanding(projectId, isDemo && bare && !req);
  useEffect(() => {
    const l = landing.saved;
    if (l && bare && !req) {
      const nextParams: Record<string, string> = {
        q: l.query,
        scope: JSON.stringify(l.scope),
        profile: l.profile ?? "platform",
      };
      if (l.match && l.match !== "word") nextParams.match = l.match;
      if (l.sort) nextParams.sort = l.sort;
      if (l.sort_mode) nextParams.sort_mode = l.sort_mode;
      if (l.seed != null) nextParams.seed = String(l.seed);
      if (l.collocate?.word) nextParams.collocate = JSON.stringify(l.collocate);
      setParams(nextParams, { replace: true });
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

  // Re-run when context length, sort, sort mode or annotation layers change on the active search.
  useEffect(() => {
    if (!req) return;
    const reqProf = req.profile ?? "platform";
    if (reqProf !== profile) return;
    const wantCtx = ctxMode === "word" ? { unit: "word", size: 10 } : { unit: ctxMode, size: 40 };
    const sameCtx = req.context.unit === wantCtx.unit && (req.context.size ?? 0) === (wantCtx.size ?? 0);
    const sameSort =
      req.sort === sort &&
      (reqProf !== "antconc" || (sort !== "right3" && sort !== "left3") || (req.sort_mode ?? "freq") === sortMode);
    const wantLayers = reqProf === "antconc" ? undefined : layersFor(req.scope);
    // layers not loaded yet (a restored search on return): nothing to compare until they arrive
    const sameLayers = !layersQ.data || JSON.stringify(req.layers ?? null) === JSON.stringify(wantLayers ?? null);
    if (sameCtx && sameSort && sameLayers) return;
    const next = run({
      profile: reqProf,
      match: req.match,
      collocate: req.collocate ?? null,
      query: req.query,
      scope: req.scope,
      fromDist: true,
      aligned: req.aligned ?? null,
      keepWithin: true,
      // a random order keeps its seed when only the context changes
      seed: sameSort && req.sort === "random" ? req.seed : undefined,
    });
    // the link follows the request in effect, so reopening or sharing it shows the same order
    if (next && params.get("q") && picked == null) {
      const p = new URLSearchParams(params);
      if (next.sort !== (reqProf === "antconc" ? "right3" : "position")) p.set("sort", next.sort);
      else p.delete("sort");
      if (next.sort_mode && next.sort_mode !== "freq") p.set("sort_mode", next.sort_mode);
      else p.delete("sort_mode");
      if (next.sort === "random" && next.seed != null) p.set("seed", String(next.seed));
      else p.delete("seed");
      if (p.toString() !== params.toString()) {
        lastParams.current = p.toString();
        setParams(p, { replace: true });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctxMode, sort, sortMode, posLayer, depLayer, spanLayer]);

  /** 结果内筛选: the term becomes a same-sentence condition and the search runs again over all hits. */
  function applyWithin(term: string) {
    if (!req) return;
    const base = withinBase ?? req.query;
    if (!term.trim()) {
      if (withinBase == null) return;
      setQuery(base);
      run({ query: base, scope: req.scope, aligned: req.aligned ?? null });
      return;
    }
    const q = withCondition(base, withinOp, term);
    setQuery(q);
    run({ query: q, scope: req.scope, aligned: req.aligned ?? null, keepWithin: true });
    setWithinBase(base);
  }

  function toggleVariants(on: boolean) {
    setVariantsPick({ corpus: info.corpus?.id, on });
    if (req) run({ query: req.query, scope: req.scope, fromDist: true, aligned: req.aligned ?? null, keepWithin: true, variants: on });
  }

  // The distribution is counted in the platform profile with the base search's query as searched (distBody). A part
  // opens its examples in the platform profile with that query and the part's own range, expanding 简繁 only as the
  // base search did (an AntConc search expands nothing), so the examples are the hits the part counts. Clearing the
  // pick restores the search it replaced: profile, conditions, context, order, seed and page.
  function pickDist(i: number | null) {
    setPicked(i);
    if (!distBase) return;
    if (i == null || !dRows?.[i]) {
      const o = distOrigin.current;
      distOrigin.current = null;
      if (o) restoreSearch(o);
      return;
    }
    if (!distOrigin.current && req) distOrigin.current = req;
    const origin = distOrigin.current;
    const fromAntconc = origin?.profile === "antconc";
    if (fromAntconc) {
      setProfile("platform");
      setMatch("word");
      setCtxMode("char");
      setSort("position");
      setCollocate(null);
    }
    run({
      profile: "platform",
      ...(fromAntconc ? { match: "word" as const, ctxMode: "char" as const, sort: "position" as const, collocate: null } : {}),
      query: dRows[i].query || distBody?.query || distBase.query,
      scope: dRows[i].scope,
      variants: fromAntconc ? false : !!origin?.script_variants,
      aligned: distBase.aligned ?? null,
      fromDist: true,
      keepWithin: true,
    });
  }

  function restoreSearch(o: SearchRequest) {
    const oProf: StatProfile = o.profile ?? "platform";
    const oCtx: CtxMode = o.context.unit === "word" ? "word" : (o.context.unit as CtxMode);
    const oSortMode = o.sort_mode ?? "freq";
    setProfile(oProf);
    setMatch(o.match ?? "word");
    setCtxMode(oCtx);
    setSort(o.sort);
    setSortMode(oSortMode);
    setCollocate(o.collocate ?? null);
    run({
      profile: oProf,
      match: o.match ?? "word",
      ctxMode: oCtx,
      sort: o.sort,
      sortMode: oSortMode,
      seed: o.seed,
      collocate: o.collocate ?? null,
      query: o.query,
      scope: o.scope,
      aligned: o.aligned ?? null,
      layers: o.layers,
      variants: o.script_variants,
      page: o.page,
      fromDist: true,
      keepWithin: true,
    });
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
  // AntConc: the export is bound to the search on screen (its search_id and seed, contracts/p13.md §4.7).
  const exportAs = (format: "csv" | "xlsx") => {
    if (!req || !result || !resultFresh) return;
    const sid = result.search_id;
    const activeSeed = result.seed ?? req.seed;
    exporter.start(
      {
        url: "/search/export",
        body: {
          ...withoutSearchId(req),
          ...(req.profile === "antconc" ? { search_id: result.search_id } : {}),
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
    exporter.start({ url: "/stats/tidy_export", body: { project_id: projectId, scope: req!.scope, queries: [toolReq!.query], format }, label: `整洁数据 ${format.toUpperCase()}` });

  const saveQuery = useMutation({
    mutationFn: (name: string) => {
      const activeSeed = sort === "random" ? ((resultFresh ? result?.seed : undefined) ?? req?.seed) : undefined;
      return api.post<SavedQuery>(`/projects/${projectId}/queries`, {
        name,
        query: query.trim(),
        scope,
        profile,
        ...(isAntconc
          ? {
              match: effectiveMatch,
              sort,
              ...(sort === "right3" || sort === "left3" ? { sort_mode: sortMode } : {}),
              ...(activeSeed != null ? { seed: activeSeed } : {}),
              ...(collocate ? { collocate } : {}),
            }
          : {
              sort,
              ...(activeSeed != null ? { seed: activeSeed } : {}),
            }),
      });
    },
    onSuccess: (s) => {
      setSaving(false);
      message.success(`已保存查询「${s.name}」`);
      qc.invalidateQueries({ queryKey: ["queries", projectId] });
    },
  });

  // Page shortcuts: H history, P POS colouring (platform profile only).
  const isAntconcRef = useRef(isAntconc);
  isAntconcRef.current = isAntconc;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "h" || e.key === "H") setHistOpen((o) => !o);
      else if ((e.key === "p" || e.key === "P") && !isAntconcRef.current) setPosOn((o) => !o);
      else if (e.key === "Escape") setHistOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- assistant drawer context ---------- */
  const { setAssistantContext } = shell;
  useEffect(() => {
    const sc = req && !("filter" in req.scope) ? (req.scope as Scope) : shell.scope;
    setAssistantContext(
      req
        ? {
            label: counts?.complete ? `当前检索 · ${fmt(counts.hits)} 命中` : describeScope(sc, allCorpora, allSubs).name,
            scope: sc,
            query: req.query,
            search_id: result?.search_id,
            hit_ids: selected ? [selected] : undefined,
          }
        : sc
          ? { label: describeScope(sc, allCorpora, allSubs).name, scope: sc }
          : null,
    );
    return () => setAssistantContext(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts?.complete, counts?.hits, req, shell.scope, result?.search_id, selected]);

  /* ---------- rows ---------- */
  const terms = conditionTerms(result?.parse.conditions);
  // the rows' source names the range of the search they came from, not the range picked since
  const corpusName = shownReq ? (describeScope(shownReq.scope, allCorpora, allSubs).corpus?.name ?? "") : "";
  const parallel = !!info.corpus?.parallel;
  const showAligned = !isAntconc && parallel && (alignedOpen || !!alignedQuery.trim());
  const alignedError = !isAntconc && isAlignedError(search.error) ? search.error : null;
  // Row actions stay off while the rows are the previous search's page or the search has expired.
  const rowsOff = expired ? EXPIRED_OFF : !resultFresh ? PENDING_OFF : null;
  const rows: (KwicRow & { hit: Hit })[] = (result?.items ?? []).map((h) => ({
      id: h.hit_id,
      left: h.left,
      match: h.match,
      right: h.right,
      source: h.document_title,
      locator: `句 ${h.sentence_index + 1}`,
      aligned: h.aligned,
      noAligned: parallel,
      tokens: h.tokens,
      evidence: shownReq ? hitEvidence(h, shownReq.query, shownReq.scope, corpusName) : undefined,
      // AntConc hits may run across a sentence end (文档内跨句); the server says so per hit
      actionsOff: rowsOff ?? (h.cross_sentence ? CROSS_SENTENCE_OFF : null),
      hit: h,
    }));
  const posAvailable = hasPos(rows);

  /* ---------- script (简/繁): recorded at import, else guessed from the hits; zero-hit hint (QA Q36) ---------- */
  const script = info.corpus?.meta?.script ?? facts?.script ?? guessScript(rows.slice(0, 20).map((r) => r.left + r.match + r.right).join(""));
  const zeroHits = !isAntconc && !!req && !!counts?.complete && counts.hits === 0 && /[一-鿿]/.test(req.query) && !req.search_id && !result?.script_variants;
  const altScript = useQuery({
    queryKey: ["script-alt", req],
    enabled: zeroHits,
    staleTime: Infinity,
    retry: false,
    meta: { background: true },
    queryFn: async () => {
      for (const to of ["traditional", "simplified"] as const) {
        const alt = convertScript(req!.query, to);
        if (alt === req!.query) continue;
        const r = await api.post<SearchResult>("/search", { ...withoutSearchId(req!), query: alt, page: 1, page_size: 1, include_tokens: false });
        if (r.counts.hits !== 0) return { query: alt, to, hits: r.counts.complete ? r.counts.hits : null };
      }
      return null;
    },
  });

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
    if (!hit || !ss) return undefined;
    const rowStart = hit.start_cp - cpLength(hit.left);
    // spans without a label (a sample's hits not coded yet) carry nothing to show
    return ss
      .filter((x) => x.status !== "rejected" && !!x.label)
      .map((x) => ({ start: x.start_cp - rowStart, end: x.end_cp - rowStart, label: x.label, color: labelColor(x.label, markOrder) }));
  }
  // 依存树 expander: the dependency layer the search used, else the corpus default; hidden without one.
  const treeLayer = req ? (req.layers?.dep ?? defaultLayer(allLayers, describeScope(req.scope, allCorpora, allSubs).corpus?.id, "dep")?.id ?? null) : null;
  const selectedRow = rows.find((r) => r.id === selected) ?? null;
  const selectedHit = selectedRow?.hit ?? null;
  // 双语对照 word links: the most recent ready word alignment layer whose source is the searched corpus.
  const hitCorpusId = req ? describeScope(req.scope, allCorpora, allSubs).corpus?.id : undefined;
  // No dependency layer: the corpus's own CoNLL-U head / deprel (B04), when the parse facts say it has them.
  const nativeTree = !treeLayer && !!hitCorpusId && hitCorpusId === info.corpus?.id && !!facts?.layers.dep;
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
  const posShown = !isAntconc && posOn && posAvailable;
  const reqAntconc = req?.profile === "antconc";
  // a distribution part's examples show the 简繁 expansion they were searched with (pickDist)
  const variantsShown = picked != null && req?.profile === "platform" ? !!req.script_variants : variants;
  const substringHits =
    reqAntconc && (req?.match ?? "word") === "word" && !!counts?.complete && counts.hits === 0 ? (counts.substring_hits ?? 0) : 0;
  // an expired search is told once, by its own notice with 重新检索
  const shownSearchError = parseBad || alignedError || isSearchIndexErr || isExpired(search.error) ? null : search.error;
  const distOff = hasPosition(distBase?.scope) ? POSITION_OFF : req?.collocate ? COLLOCATE_OFF : undefined;
  const tidyOff = hasPosition(req?.scope) ? POSITION_OFF : req?.collocate ? COLLOCATE_OFF : null;
  // the hits export is bound to the page on screen (an AntConc export carries its search_id)
  const exportOff = !resultFresh ? PENDING_OFF : null;
  const sampleDisabled = !req || !counts?.complete || !counts.hits || hasPosition(req.scope) || !!req.collocate;
  const sampleTitle = hasPosition(req?.scope)
    ? POSITION_OFF
    : req?.collocate
      ? COLLOCATE_OFF
      : !counts?.complete
        ? "计数完成后可抽样"
        : reqAntconc
          ? PLATFORM_PROFILE_TIP
          : "从全部命中中抽样并逐条编码";

  return (
    <>
      <PageHeader
        title="检索"
        actions={
          <>
            <SearchMode value={shownMode} onChange={setMode} semanticOff={hasPosition(scope) ? POSITION_OFF : undefined} />
            <DemoGuard action="saveQuery">
              <BarLabel label="保存查询">
                <button className="btn s" type="button" onClick={() => setSaving(true)} disabled={shownMode === "semantic" || !query.trim() || !scope || !!tempScope}>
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
        currentReq={req}
        scopeName={(h) => (allCorpora.length ? describeScope(h.scope, allCorpora, allSubs).name : h.scopeName)}
        onClose={() => setHistOpen(false)}
        onPick={(h) => {
          setHistOpen(false);
          const hProf: StatProfile = h.profile ?? "platform";
          const hMatch: "word" | "substring" = hProf === "antconc" && h.match === "substring" ? "substring" : "word";
          const hCtx: CtxMode = hProf === "antconc" ? (profile === "antconc" ? ctxMode : "word") : ctxMode === "word" ? "char" : ctxMode;
          const hSort: SearchRequest["sort"] = h.sort ?? (hProf === "antconc" ? "right3" : "position");
          const hSortMode: "freq" | "alpha" = h.sort_mode === "alpha" ? "alpha" : "freq";
          const hCollocate = hProf === "antconc" ? (h.collocate ?? null) : null;
          const hAligned = hProf === "platform" ? (h.aligned ?? null) : null;
          profileFixedRef.current = true;
          setProfile(hProf);
          setMatch(hMatch);
          setCtxMode(hCtx);
          setSort(hSort);
          setSortMode(hSortMode);
          setCollocate(hCollocate);
          setAlignedOp(hAligned?.op ?? "+");
          setAlignedQuery(hAligned?.query ?? "");
          setQuery(h.query);
          if ("filter" in h.scope) setTempScope(h.scope);
          else {
            setTempScope(null);
            setReplayScope(h.scope as Scope);
          }
          run({
            profile: hProf,
            match: hMatch,
            ctxMode: hCtx,
            sort: hSort,
            sortMode: hSortMode,
            seed: hSort === "random" && h.seed != null ? h.seed : undefined,
            collocate: hCollocate,
            aligned: hAligned,
            query: h.query,
            scope: h.scope,
          });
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
              if (!parseBad) run();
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
              placeholder={queryExample(info.corpus, profile)}
              data-slash
            />
            <Tip title={indexBlockReason || undefined}>
              <span className="tip-host">
                <button
                  className="btn p lg"
                  type="submit"
                  disabled={!query.trim() || !scope || parseBad || search.isFetching || !!indexBlockReason}
                >
                  {search.isFetching ? <span className="spin" /> : <Icon name="search" />}
                  检索
                </button>
              </span>
            </Tip>
          </form>
          <div className="row wrap q-tools">
            <span className="small muted" style={{ marginRight: 2 }}>
              插入
            </span>
            {isAntconc ? (
              ANTCONC_CHIPS.map(([label, snippet, tip]) => (
                <Tip key={label} title={tip}>
                  <button className="chip" type="button" onClick={() => insert(snippet)}>
                    {label}
                  </button>
                </Tip>
              ))
            ) : (
              <>
                <PosPicker info={facts} onInsert={insert} />
                {CHIPS.slice(0, CHIPS_SHOWN).map(([label, snippet, tip]) => (
                  <Tip key={label} title={tip}>
                    <button className="chip" type="button" onClick={() => insert(snippet)}>
                      {label}
                    </button>
                  </Tip>
                ))}
                <MoreSyntax onInsert={insert} />
                {((layerKinds.length > 0 && !showLayers) || (parallel && !showAligned)) && <span className="q-sep" aria-hidden />}
                {layerKinds.length > 0 && !showLayers && <FoldTag label="标注层" title={layerNames || undefined} onOpen={() => setLayersOpen(true)} />}
                {parallel && !showAligned && <FoldTag label="译文条件" onOpen={() => setAlignedOpen(true)} />}
                {/* 繁体 stays a tag; 简繁混合 is said on the 简繁通查 switch when there is one */}
                {(script === "traditional" || (script === "mixed" && !zh)) && <span className="tag t-gray">{scriptLabel[script]}</span>}
                {zh && (
                  <Tip title={`${script === "mixed" ? "简繁混合语料 · " : ""}汉字串同时检索简体与繁体写法`}>
                    <span className="pos-toggle">
                      <button className="switch" type="button" role="switch" aria-checked={variantsShown} aria-label="简繁通查" onClick={() => toggleVariants(!variantsShown)} />
                      <span>简繁通查</span>
                    </span>
                  </Tip>
                )}
              </>
            )}
            <div className="parse" aria-live="polite">
              <ParseLine
                query={query.trim()}
                parse={parseShown}
                error={parseError}
                onSwitchToPlatform={isAntconc ? () => switchProfile("platform") : undefined}
              />
            </div>
            <div className="grow" />
            <div className="q-profile-tools">
              <span className="profile-bar">
                <Segmented
                  size="small"
                  value={profile}
                  options={PROFILE_OPTIONS}
                  onChange={(v) => switchProfile(v as StatProfile)}
                />
              </span>
              {isAntconc && zh && (
                <Tip title="按完整词匹配，查「能源」不命中「新能源」；关闭后按字符匹配">
                  <span className="pos-toggle">
                    <button
                      className="switch"
                      type="button"
                      role="switch"
                      aria-checked={effectiveMatch === "word"}
                      aria-label="整词匹配"
                      onClick={() => {
                        const nextMatch = effectiveMatch === "word" ? "substring" : "word";
                        setMatch(nextMatch);
                        if (req) run({ query: req.query, scope: req.scope, match: nextMatch, collocate });
                      }}
                    />
                    <span>整词匹配</span>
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
                    onChange={(v: string) => setLayerPick((p) => ({ ...(p.corpus === info.corpus?.id ? p : { corpus: info.corpus?.id ?? null }), [kind]: v || null }))}
                    options={[{ value: "", label: kind === "span" ? "片段：不选" : `${name}：系统层` }, ...opts.map((l) => ({ value: l.id, label: `${name}：${l.name}` }))]}
                  />
                );
              })}
            </div>
          )}
          {showAligned && (
            <AlignedInput
              op={alignedOp}
              query={alignedQuery}
              onOp={setAlignedOp}
              onQuery={setAlignedQuery}
              scope={scope && corpusReady ? scope : null}
              error={alignedError}
              onSubmit={() => !parseBad && run()}
              onFold={alignedQuery.trim() ? undefined : () => setAlignedOpen(false)}
              autoFocus={alignedOpen}
            />
          )}
          {!scope && (
            <div className="alert info">
              <Icon name="info" size={14} />
              <span>先选择范围</span>
              <ScopeSelect projectId={projectId} value={null} onChange={(sc) => shell.setScope(sc)} size="small" />
            </div>
          )}
          {!isAntconc && <IndexPendingNote corpus={info.corpus} />}
          {(tempScope || (isAntconc && collocate)) && (
            <div className="row wrap" style={{ gap: 8 }}>
              {tempScope && (
                <span className="filter-chip">
                  临时筛选 · {"filter" in tempScope ? filterText(tempScope.filter, tempScope.position) : ""}
                  <button
                    type="button"
                    aria-label="清除筛选"
                    onClick={() => {
                      setTempScope(null);
                      if (req && shell.scope) run({ query: req.query, scope: shell.scope });
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </span>
              )}
              {isAntconc && collocate && (
                <span className="filter-chip">
                  搭配词「{collocate.word}」· 左 {collocate.window_left} — 右 {collocate.window_right}
                  <button
                    type="button"
                    aria-label="清除搭配条件"
                    onClick={() => {
                      setCollocate(null);
                      if (req) run({ query: req.query, scope: req.scope, collocate: null });
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </span>
              )}
            </div>
          )}
        </section>

        <AntconcIndexNotice
          profile={profile}
          corpora={[noticeCorpus]}
          projectId={projectId}
          project={project.data}
          me={me}
          isDemo={isDemo}
          actionLabel="检索"
        />

        {landing.error && bare && !req && (
          <ErrorAlert error={landing.error}>
            <button className="btn xs" type="button" disabled={landing.retrying} onClick={landing.retry}>
              重试
            </button>
          </ErrorAlert>
        )}

        {(result || shownSearchError || expired || search.isFetching) && (
          // a query with a syntax error greys out the previous results (QA Q23)
          <section className="results-row insp-host" style={parseBad ? { opacity: 0.45 } : undefined}>
            <div className="card grow" style={{ display: "flex", flexDirection: "column" }}>
              {(result || search.isFetching) && (
                <div className="res-sum">
                  <SummaryCounts
                    counts={shownCounts}
                    searching={search.isFetching && search.isPlaceholderData && !req?.search_id}
                    note={req?.aligned ? `译文${req.aligned.op === "+" ? "含" : "不含"} ${req.aligned.query}` : undefined}
                    parallel={parallel}
                    antconc={reqAntconc}
                  />
                  {result && distBase && (
                    <DistributionPick
                      fields={distFields}
                      selected={distSelected}
                      onSelect={setDistPick}
                      onRun={() => {
                        // another distribution describes the search before the pick: an open part is undone first
                        if (picked != null) pickDist(null);
                        setDistRuns((r) => ({ ...r, [distKey]: distSelected }));
                      }}
                      field={distField}
                      running={dist.running}
                      job={dist.job}
                      error={dist.error}
                      off={expired ? EXPIRED_OFF : distOff}
                      tip={reqAntconc ? PLATFORM_PROFILE_TIP : undefined}
                    />
                  )}
                </div>
              )}
              {distField && (result || picked != null) && (
                <DistributionRow field={distField} rows={dRows} running={dist.running} error={dist.error} picked={picked} onPick={pickDist} disabled={!!expired} />
              )}
              <div className="card-head kwic-head">
                <SegmentedCtx value={ctxMode} onChange={setCtxMode} antconc={isAntconc} disabled={!!expired} />
                {isAntconc ? (
                  <AntconcSortMenu
                    value={sort === "left3" || sort === "position" || sort === "random" ? sort : "right3"}
                    sortMode={sortMode}
                    onChange={setSort}
                    onSortModeChange={setSortMode}
                    disabled={!!expired}
                  />
                ) : (
                  <Select
                    size="small"
                    value={sort}
                    onChange={setSort}
                    disabled={!!expired}
                    style={{ width: 116 }}
                    aria-label="排序"
                    options={[
                      { value: "position", label: "按出处" },
                      { value: "left", label: "按左语境" },
                      { value: "right", label: "按右语境" },
                      { value: "random", label: "随机" },
                    ]}
                  />
                )}
                {!isAntconc && (
                  <>
                    <Space.Compact size="small" className="within" role="group" aria-label="结果内筛选">
                      <Select
                        size="small"
                        value={withinOp}
                        onChange={setWithinOp}
                        disabled={!!expired}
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
                          disabled={!!expired}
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
                          disabled={!posAvailable || !!expired}
                          onClick={() => setPosOn((o) => !o)}
                        />
                      </Tip>
                      <span>词性</span>
                    </span>
                  </>
                )}
                <div className="grow" />
                {sortNote(result, counts) && (
                  <span className="muted sort-note" role="status" title={sortNote(result, counts) ?? undefined}>
                    {sortNote(result, counts)}
                  </span>
                )}
                <DemoGuard action="analyze">
                  <AnalyzeMenu
                    off={!!expired}
                    projectId={projectId}
                    req={toolReq}
                    fields={distFields}
                    translations={parallel || !!req?.aligned}
                    sample={{
                      disabled: sampleDisabled,
                      title: sampleTitle,
                    }}
                    onSample={() => setSampling(true)}
                  />
                </DemoGuard>
                <DemoGuard action="export">
                  <ExportMenu
                    busy={exporter.busy}
                    off={!req}
                    offTip={expired ? EXPIRED_OFF : null}
                    hitsOff={exportOff}
                    tidyOff={tidyOff ?? (req && !resultFresh ? PENDING_OFF : null)}
                    tidyTip={reqAntconc ? PLATFORM_PROFILE_TIP : undefined}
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
                  <button className="btn xs" type="button" onClick={() => run()}>
                    重新检索
                  </button>
                </ErrorAlert>
              ) : null}
              {counts?.failed && (
                <div className="alert warn" role="alert" style={{ margin: 16 }}>
                  <Icon name="info" size={14} />
                  <span className="grow">{counts.message || "计数失败，请缩小范围或加条件"}</span>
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
                        onClick={() => {
                          setMatch("substring");
                          run({ query: req!.query, scope: req!.scope, match: "substring", collocate });
                        }}
                      >
                        改为按字符匹配
                      </button>
                    </div>
                  )}
                  {!reqAntconc && altScript.data && (
                    <div className="alert info" style={{ margin: "0 16px 16px" }}>
                      <Icon name="info" size={14} />
                      <span className="grow">
                        该库为{altScript.data.to === "traditional" ? "繁体" : "简体"}，试试「{altScript.data.query}」
                        {altScript.data.hits != null ? `（${fmt(altScript.data.hits)} 次）` : ""}
                      </span>
                      <button
                        className="btn xs"
                        type="button"
                        onClick={() => {
                          setQuery(altScript.data!.query);
                          run({ query: altScript.data!.query });
                        }}
                      >
                        检索「{altScript.data.query}」
                      </button>
                    </div>
                  )}
                </>
              ) : (
                result && (
                  <div className="kwic-scroll" style={{ opacity: search.isFetching ? 0.55 : 1, transition: "opacity 200ms" }}>
                    <KwicTable
                      rows={rows}
                      wrap={ctxMode === "sentence" || ctxMode === "paragraph"}
                      rawContext={reqAntconc}
                      terms={reqAntconc ? [] : terms}
                      posColor={posShown}
                      selected={selected}
                      onSelect={setSelected}
                      expanded={expanded}
                      onExpand={setExpanded}
                      marks={!reqAntconc && markLayer ? rowMarks : undefined}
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
                  <Pager page={result.page} pages={pages} onChange={changePage} disabled={!!expired} />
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

      <SampleDialog open={sampling} onClose={() => setSampling(false)} projectId={projectId} req={toolReq} query={req?.query} hits={counts?.complete ? counts.hits : null} />

      <Modal title="保存查询" open={saving} footer={null} onCancel={() => setSaving(false)} destroyOnHidden>
        <div className="col" style={{ marginBottom: 12, gap: 6 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <QueryChip q={query.trim()} />
            <span className={`tag ${isAntconc ? "t-info" : "t-gray"}`}>
              {isAntconc ? `AntConc 口径${effectiveMatch === "substring" ? " · 按字符" : ""}` : "平台口径"}
            </span>
            {isAntconc && collocate && (
              <span className="tag t-line">
                搭配词「{collocate.word}」（左 {collocate.window_left} — 右 {collocate.window_right}）
              </span>
            )}
          </div>
          <span className="small muted">{info.name}</span>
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

function SegmentedCtx({ value, onChange, antconc, disabled }: { value: CtxMode; onChange: (v: CtxMode) => void; antconc?: boolean; disabled?: boolean }) {
  const opts: [CtxMode, string, string?][] = antconc
    ? [
        ["word", "10 词", "左 10 词、右为 10 减命中词数"],
        ["char", "40 字"],
        ["sentence", "整句"],
        ["paragraph", "整段"],
      ]
    : [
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

function AntconcSortMenu({
  value,
  sortMode,
  onChange,
  onSortModeChange,
  disabled,
}: {
  value: "right3" | "left3" | "position" | "random";
  sortMode: "freq" | "alpha";
  onChange: (v: "right3" | "left3" | "position" | "random") => void;
  onSortModeChange: (m: "freq" | "alpha") => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const currentLabel = ANTCONC_SORTS.find(([k]) => k === value)?.[1] ?? "右 1 › 右 2 › 右 3";
  const suffix = (value === "right3" || value === "left3") && sortMode === "alpha" ? "（按字母）" : "";
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomLeft"
      content={
        <div className="sort-pop" role="menu" aria-label="排序选项">
          {ANTCONC_SORTS.map(([k, label]) => (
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
      <button className="btn s" type="button" aria-label="排序" aria-haspopup="dialog" aria-expanded={open} disabled={disabled}>
        <span>
          排序：{currentLabel}
          {suffix}
        </span>
        <Icon name="down" size={12} />
      </button>
    </Popover>
  );
}
