import { Fragment, useEffect, useRef, type ReactNode } from "react";
import type { EvidenceInput, HitToken } from "../../api";
import { isPunctPos, posCat } from "../../lib/pos";
import { cpLength, cpSlice } from "../annot/spans";
import { PinButton } from "../global/evidence";
import { Icon } from "../Icon";
import "./kwic.css";

export interface KwicRow {
  id: string;
  left: string;
  match: string;
  right: string;
  source: string;
  /** Position inside the source, shown under it (句 747). */
  locator?: string;
  aligned?: { language: string; text: string }[];
  /** Parallel corpus row without an aligned sentence: says so instead of showing nothing. */
  noAligned?: boolean;
  tokens?: HitToken[];
  evidence?: EvidenceInput;
  /** why 钉住 (and the row's own actions such as 术语) are off for this row, else null */
  actionsOff?: string | null;
}

/** Wrap occurrences of literal condition terms (from "+term") in .hit-2. */
export function markTerms(text: string, terms: string[]): ReactNode {
  const words = terms.filter((t) => t.length > 0);
  if (!words.length || !text) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  const parts = text.split(re);
  return parts.map((p, i) => (i % 2 ? <span key={i} className="hit-2">{p}</span> : p));
}

/** Literal words from ParseResult conditions ("+文化" → 文化); skips pos-only or wildcard terms. */
export function conditionTerms(conditions: { op: "+" | "-"; text: string }[] | undefined): string[] {
  return (conditions ?? [])
    .filter((c) => c.op === "+")
    .flatMap((c) => c.text.split("|"))
    .map((t) => t.replace(/^"|"$/g, "").split("/")[0].trim())
    .filter((t) => t && !/[*?$]/.test(t));
}

/** A token placed in the row text (left + match + right, UTF-16 offsets). */
interface PosRun {
  start: number;
  end: number;
  form: string;
  pos: string;
}

/**
 * The row's tokens placed in its text, anchored at the hit: tokens only cover the hit's sentence, so the text of a
 * neighbouring sentence in a 40 字 context, or words the tagger skipped, stay plain instead of disappearing. Tokens
 * follow each other with at most whitespace between; the walk stops where they no longer match the text. A token
 * across the hit edge (翻译家 for 翻译) is coloured on both sides.
 */
export function posRuns(row: Pick<KwicRow, "left" | "match" | "right" | "tokens">): PosRun[] {
  const tokens = (row.tokens ?? []).filter((t) => t.form);
  const text = row.left + row.match + row.right;
  const mStart = row.left.length;
  const first = tokens.findIndex((t) => t.part === "match");
  if (first < 0) return [];
  const anchorForm = tokens[first].form;
  // the anchor token starts at or before the hit and reaches into it
  let anchor = -1;
  for (let i = Math.min(mStart, text.length - anchorForm.length); i >= Math.max(0, mStart - anchorForm.length + 1); i--)
    if (text.startsWith(anchorForm, i)) {
      anchor = i;
      break;
    }
  if (anchor < 0) anchor = text.indexOf(anchorForm, Math.max(0, mStart - anchorForm.length));
  if (anchor < 0) return [];
  const out: PosRun[] = [{ start: anchor, end: anchor + anchorForm.length, form: anchorForm, pos: tokens[first].pos ?? "" }];
  // forward: the rest of the hit and the right context
  let at = anchor + anchorForm.length;
  for (const t of tokens.slice(first + 1)) {
    let i = at;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (!text.startsWith(t.form, i)) break;
    out.push({ start: i, end: i + t.form.length, form: t.form, pos: t.pos ?? "" });
    at = i + t.form.length;
  }
  // backward: the left context
  at = anchor;
  for (const t of tokens.slice(0, first).reverse()) {
    let i = at;
    while (i > 0 && /\s/.test(text[i - 1])) i--;
    if (i < t.form.length || text.slice(i - t.form.length, i) !== t.form) break;
    out.unshift({ start: i - t.form.length, end: i, form: t.form, pos: t.pos ?? "" });
    at = i - t.form.length;
  }
  return out;
}

/** One part of a row (from, to: offsets in the row text) with the POS underlines of the tokens inside it. */
function PosText({ text, runs, from, to }: { text: string; runs: PosRun[]; from: number; to: number }) {
  const out: ReactNode[] = [];
  let at = from;
  for (const r of runs) {
    const s = Math.max(r.start, from);
    const e = Math.min(r.end, to);
    if (e <= s) continue;
    if (s > at) out.push(text.slice(at, s));
    const piece = text.slice(s, e);
    out.push(
      !r.pos || isPunctPos(r.pos) ? (
        piece
      ) : (
        <span key={s} className="pw" data-c={posCat(r.pos)} title={`${r.form} · ${r.pos}`}>
          {piece}
        </span>
      ),
    );
    at = e;
  }
  if (at < to) out.push(text.slice(at, to));
  return <>{out}</>;
}

const cjk = /[　-鿿＀-￯]/;

/** A span to highlight in a KWIC row; code points within left + match + right. */
export interface KwicMark {
  start: number;
  end: number;
  label: string;
  color?: number;
}

/** Text of one row part with span marks (offset = code point of the part's start in the row); other text keeps term marks. */
export function markSpans(text: string, offset: number, marks: KwicMark[], terms: string[]): ReactNode {
  const len = cpLength(text);
  const local = marks
    .map((m) => ({ ...m, start: Math.max(0, m.start - offset), end: Math.min(len, m.end - offset) }))
    .filter((m) => m.end > m.start)
    .sort((a, b) => a.start - b.start);
  if (!local.length) return markTerms(text, terms);
  const out: ReactNode[] = [];
  let at = 0;
  local.forEach((m, i) => {
    const start = Math.max(m.start, at);
    if (start > at) out.push(<Fragment key={`p${i}`}>{markTerms(cpSlice(text, at, start), terms)}</Fragment>);
    if (m.end > start)
      out.push(
        <mark key={`m${i}`} className="kspan" data-c={m.color} title={m.label || undefined}>
          {cpSlice(text, start, m.end)}
          {m.label && <span className="kspan-lab">{m.label}</span>}
        </mark>,
      );
    at = Math.max(at, m.end);
  });
  if (at < len) out.push(<Fragment key="rest">{markTerms(cpSlice(text, at), terms)}</Fragment>);
  return out;
}

/** Text written with spaces between words (English …), not CJK: clipped by whole words in the 40 字 view. */
const spaced = (t: string) => / /.test(t) && !cjk.test(t);

/** Left context clipped by whole words (QA Q75): words in reverse order as inline blocks in a right-to-left,
 * one-line box, so the words nearest the hit stay and earlier ones wrap out of sight. */
function LeftWords({ text, terms }: { text: string; terms: string[] }) {
  const words = text.split(/\s+/).filter(Boolean).reverse();
  return (
    <div className="lww" title={text}>
      {words.map((w, i) => (
        <span key={i} className="w">
          {markTerms(w, terms)}
        </span>
      ))}
    </div>
  );
}

export function hasPos(rows: KwicRow[]): boolean {
  return rows.some((r) => r.tokens?.some((t) => t.pos));
}

/** KWIC table: right-aligned left context, centred match, right context with aligned sentence, source, pin. */
export function KwicTable({
  rows,
  terms = [],
  posColor = false,
  selected,
  onSelect,
  compact,
  offset,
  expanded,
  onExpand,
  renderExpanded,
  expandLabel = "依存树",
  extraActions,
  marks,
  onRowVisible,
  wrap = false,
  rawContext = false,
}: {
  rows: KwicRow[];
  terms?: string[];
  posColor?: boolean;
  selected?: string | null;
  onSelect?: (id: string) => void;
  compact?: boolean;
  offset?: number;
  /** Row expander (e.g. 依存树); shown only when renderExpanded is given. */
  expanded?: string | null;
  onExpand?: (id: string | null) => void;
  renderExpanded?: (row: KwicRow) => ReactNode;
  expandLabel?: string;
  /** More row buttons before the pin (e.g. 加入术语例句). */
  extraActions?: (row: KwicRow) => ReactNode;
  /** Span highlights per row (P5 片段层); ignored while POS colouring is on. */
  marks?: (row: KwicRow) => KwicMark[] | undefined;
  /** Called once a row scrolls into view (lazy loading of row data). */
  onRowVisible?: (id: string) => void;
  /** Whole sentences / paragraphs: contexts and translations wrap instead of being clipped. */
  wrap?: boolean;
  /** AntConc profile: render API-returned left / match / right verbatim without frontend re-splitting. */
  rawContext?: boolean;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const visibleRef = useRef(onRowVisible);
  visibleRef.current = onRowVisible;
  const ids = rows.map((r) => r.id).join("|");
  useEffect(() => {
    const el = body.current;
    if (!el || !visibleRef.current) return;
    const trs = [...el.querySelectorAll<HTMLElement>("tr[data-row]")];
    if (typeof IntersectionObserver === "undefined") {
      trs.forEach((tr) => visibleRef.current?.(tr.dataset.row!));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          visibleRef.current?.((e.target as HTMLElement).dataset.row!);
          io.unobserve(e.target);
        }
    });
    trs.forEach((tr) => io.observe(tr));
    return () => io.disconnect();
  }, [ids, !!onRowVisible]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = (offset != null ? 1 : 0) + 5;
  // labelled buttons (QA Q27): 依存 / 术语 / 钉住 ≈ 52 px each; the compact card keeps icons only
  const actionCount = 1 + (renderExpanded ? 1 : 0) + (extraActions ? 1 : 0);
  const actionWidth = 8 + (compact ? 28 : 54) * actionCount;
  return (
    <table className={`tbl kwic ${posColor ? "poscolor" : ""} ${wrap ? "wrap" : ""} ${compact ? "compact" : ""} ${rawContext ? "raw-ctx" : ""}`}>
      <colgroup>
        {offset != null && <col style={{ width: 52 }} />}
        {/* left and right context share the free width equally */}
        <col />
        <col style={{ width: compact ? 72 : 110 }} />
        <col />
        <col style={{ width: compact ? 96 : 150 }} />
        <col style={{ width: actionWidth }} />
      </colgroup>
      {!compact && (
        <thead>
          <tr>
            {offset != null && <th>#</th>}
            <th className="r">左语境</th>
            <th style={{ textAlign: "center" }}>命中</th>
            <th>右语境</th>
            <th>出处</th>
            <th />
          </tr>
        </thead>
      )}
      <tbody className="stagger" ref={body}>
        {rows.map((r, i) => {
          const runs = posColor && r.tokens?.length ? posRuns(r) : null;
          const pos = !!runs?.length;
          const full = pos ? r.left + r.match + r.right : "";
          const ml = r.left.length;
          const me = ml + r.match.length;
          const open = !!renderExpanded && expanded === r.id;
          const mk = !pos ? marks?.(r) : undefined;
          const lLen = mk?.length ? cpLength(r.left) : 0;
          const mLen = mk?.length ? cpLength(r.match) : 0;
          const translations = (
            <>
              {r.aligned?.map((a, k) => (
                <div className="al" key={k} title={a.text}>
                  {a.language && <b>{a.language.toUpperCase()} · </b>}
                  {a.text}
                </div>
              ))}
              {r.noAligned && !r.aligned?.length && <div className="al none">无对齐译文</div>}
            </>
          );
          // full table: the translation is a compact second line across the three context columns
          const subRow = !compact && (!!r.aligned?.length || !!r.noAligned);
          return (
            <Fragment key={r.id}>
            <tr
              key={r.id}
              data-row={r.id}
              className={[selected === r.id ? "sel" : "", subRow ? "has-al" : ""].filter(Boolean).join(" ") || undefined}
              style={{ ["--i" as string]: i }}
              onClick={onSelect ? () => onSelect(r.id) : undefined}
              aria-selected={onSelect ? selected === r.id : undefined}
            >
              {offset != null && <td className="mono muted small">{offset + i + 1}</td>}
              <td className="lc">
                {!rawContext && !pos && !mk?.length && !wrap && spaced(r.left) ? (
                  <LeftWords text={r.left} terms={terms} />
                ) : (
                  <div className="lcw">
                    <span>
                      {rawContext ? (
                        r.left
                      ) : pos ? (
                        <PosText text={full} runs={runs!} from={0} to={ml} />
                      ) : mk?.length ? (
                        markSpans(r.left, 0, mk, terms)
                      ) : (
                        markTerms(r.left, terms)
                      )}
                    </span>
                  </div>
                )}
              </td>
              <td className="kw">
                <span className="hit" data-testid="kwic-match">
                  {rawContext ? r.match : pos ? <PosText text={full} runs={runs!} from={ml} to={me} /> : mk?.length ? markSpans(r.match, lLen, mk, []) : r.match}
                </span>
              </td>
              <td className="rc">
                <div className="rt">
                  {rawContext ? (
                    r.right
                  ) : pos ? (
                    <PosText text={full} runs={runs!} from={me} to={full.length} />
                  ) : mk?.length ? (
                    markSpans(r.right, lLen + mLen, mk, terms)
                  ) : (
                    markTerms(r.right, terms)
                  )}
                </div>
                {!subRow && translations}
              </td>
              <td className="src" title={r.locator ? `${r.source} · ${r.locator}` : r.source}>
                {compact ? (
                  <>
                    {r.source}
                    {r.locator && <span className="loc">{r.locator}</span>}
                  </>
                ) : (
                  <span className="src-line">
                    <span className="src-n">{r.source}</span>
                    {r.locator && <span className="loc">{r.locator}</span>}
                  </span>
                )}
              </td>
              <td className="row-acts">
                {renderExpanded && (
                  <button
                    className={`pin-btn exp-btn ${open ? "exp-on" : ""}`}
                    type="button"
                    aria-label={expandLabel}
                    title={expandLabel}
                    aria-expanded={open}
                    onClick={(e) => {
                      e.stopPropagation();
                      onExpand?.(open ? null : r.id);
                    }}
                  >
                    <Icon name="tree" size={14} />
                    {!compact && <span className="act-l">{expandLabel.slice(0, 2)}</span>}
                  </button>
                )}
                {extraActions?.(r)}
                {r.evidence && <PinButton input={r.evidence} label={!compact} off={r.actionsOff} />}
              </td>
            </tr>
            {subRow && (
              <tr
                className={`kwic-al ${selected === r.id ? "sel" : ""}`}
                style={{ ["--i" as string]: i }}
                onClick={onSelect ? () => onSelect(r.id) : undefined}
              >
                {offset != null && <td />}
                <td colSpan={3}>{translations}</td>
                <td colSpan={2} />
              </tr>
            )}
            {open && (
              <tr className="kwic-exp">
                <td colSpan={cols}>{renderExpanded!(r)}</td>
              </tr>
            )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
