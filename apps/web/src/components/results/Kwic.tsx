import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import type { CollocateCondition, ExcerptInput, HitToken } from "../../api";
import { isPunctPos, posCat } from "../../lib/pos";
import { cpLength, cpSlice } from "../annot/spans";
import { Tip } from "../common";
import { InsertButton } from "../global/excerpts";
import { Icon } from "../Icon";
import "./kwic.css";

export interface KwicRow {
  id: string;
  left: string;
  match: string;
  right: string;
  source: string;
  /** Where the document of the source opens, at the hit. */
  to?: string;
  /** Position inside the source, shown under it (句 747). */
  locator?: string;
  aligned?: { language: string; text: string }[];
  /** Parallel corpus row without an aligned sentence: says so instead of showing nothing. */
  noAligned?: boolean;
  tokens?: HitToken[];
  /** Hit.text_map: places the hit and the tokens in the text. */
  textMap?: [number, number][];
  /** The hit in its document, start_cp to end_cp; without it the whole `match` is the hit. */
  span?: [number, number];
  excerpt?: ExcerptInput;
  /** why 插入 (and the row's own actions such as 术语) are off for this row, else null */
  actionsOff?: string | null;
}

/** A line break with the spaces around it. */
const BREAK = /\s*[\r\n]\s*/g;
const oneLine = (text: string) => text.replace(BREAK, " ");

/** Words written with spaces between them; Chinese and Japanese text is cut between characters. */
const WORD = /[^\s\u2e80-\uffff]+/g;

type Leaf = (text: string) => ReactNode;

/** Text on one line. Each word is a box of its own: the ellipsis at the edge of a column hides it whole (kwic.css). */
export const lineText: Leaf = (text) => {
  const s = oneLine(text);
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(WORD)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    at = m.index + m[0].length;
    out.push(
      <span key={m.index} className="w">
        {m[0]}
      </span>,
    );
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
};

/** A letter or digit of a script that writes its words apart. */
const SPACED = "(?![\\u2e80-\\uffff])[\\p{L}\\p{N}]";
/** A term as it stands in running text: a whole word, or anywhere in Chinese and Japanese text. */
const termPattern = (t: string) => {
  const literal = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const spaced = (end: "^" | "$") => new RegExp(end === "^" ? `^${SPACED}` : `${SPACED}$`, "u").test(t);
  return `${spaced("^") ? `(?<!${SPACED})` : ""}${literal}${spaced("$") ? `(?!${SPACED})` : ""}`;
};

/** Wrap occurrences of literal condition terms (from "+term") in .hit-2. `leaf` draws the text itself. */
export function markTerms(text: string, terms: string[], leaf: Leaf = (s) => s): ReactNode {
  const words = terms.filter((t) => t.length > 0);
  if (!words.length || !text) return leaf(text);
  const re = new RegExp(`(${words.map(termPattern).join("|")})`, "giu");
  const parts = text.split(re);
  return parts.map((p, i) => (i % 2 ? <span key={i} className="hit-2">{leaf(p)}</span> : <Fragment key={i}>{leaf(p)}</Fragment>));
}

/** Literal words from ParseResult conditions ("+文化" → 文化), and the collocate of the search; skips pos-only or
 * wildcard terms, and a lemma, whose forms are not known here. */
export function conditionTerms(conditions: { op: "+" | "-"; text: string }[] | undefined, near?: CollocateCondition | null): string[] {
  const words = (conditions ?? [])
    .filter((c) => c.op === "+")
    .flatMap((c) => c.text.split("|"))
    .map((t) => t.replace(/^"|"$/g, "").split("/")[0].trim())
    .filter((t) => t && !/[*?$]/.test(t));
  return near && near.unit !== "lemma" ? [...words, near.word] : words;
}

/** Where a document code point stands in left + match + right (code points; text_map of the hit). `end`: an exclusive
 *  end, which belongs to the piece before it. Positions outside the shown text come out below 0 or past its end. */
export function shownAt(map: [number, number][], cp: number, end = false): number {
  let k = 0;
  while (k + 1 < map.length && (end ? map[k + 1][1] < cp : map[k + 1][1] <= cp)) k++;
  const at = map[k][0] + (cp - map[k][1]);
  return k + 1 < map.length ? Math.min(at, map[k + 1][0]) : at;
}

/** The row split at the end of its hit. The `match` of a 10 词 context runs up to the next word: the space, punctuation
 *  or number after the hit reads on with the right context. */
export function splitHit(r: Pick<KwicRow, "left" | "match" | "right" | "span" | "textMap">): { hit: string; right: string } {
  const all = cpLength(r.match);
  const [from, to] = r.span ?? [0, all];
  const len = r.span && r.textMap?.length ? shownAt(r.textMap, to, true) - cpLength(r.left) : to - from;
  if (len <= 0 || len >= all) return { hit: r.match, right: r.right };
  return { hit: cpSlice(r.match, 0, len), right: cpSlice(r.match, len) + r.right };
}

/** Start and end of a hit from its id (document:start-end), for rows that carry nothing else of its place. */
export function spanOfId(hitId: string): [number, number] | undefined {
  const m = /:(\d+)-(\d+)$/.exec(hitId);
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/** A token placed in the row text (left + match + right, UTF-16 offsets). */
interface PosRun {
  start: number;
  end: number;
  form: string;
  pos: string;
}

/** The row's tokens placed in its text by their code points; a token cut by the edge of the context keeps the part shown. */
export function posRuns(row: Pick<KwicRow, "left" | "match" | "right" | "tokens" | "textMap">): PosRun[] {
  const { tokens, textMap: map } = row;
  if (!tokens?.length || !map?.length) return [];
  const at: number[] = []; // UTF-16 offset of each code point
  let n = 0;
  for (const ch of row.left + row.match + row.right) {
    at.push(n);
    n += ch.length;
  }
  at.push(n);
  const clamp = (i: number) => at[Math.max(0, Math.min(at.length - 1, i))];
  return tokens
    .map((t) => ({ start: clamp(shownAt(map, t.start_cp)), end: clamp(shownAt(map, t.end_cp, true)), form: t.form, pos: t.pos ?? "" }))
    .filter((r) => r.end > r.start);
}

/** One part of a row (from, to: offsets in the row text) with the POS underlines of the tokens inside it. With `line`
 *  each word is a box of its own, as in lineText; a word can hold several tokens (don't, re-use). */
function PosText({ text, runs, from, to, line }: { text: string; runs: PosRun[]; from: number; to: number; line: boolean }) {
  const plain = line ? oneLine : (s: string) => s;
  const pieces = (a: number, b: number) => {
    const out: ReactNode[] = [];
    let at = a;
    for (const r of runs) {
      const s = Math.max(r.start, a);
      const e = Math.min(r.end, b);
      if (e <= s) continue;
      if (s > at) out.push(plain(text.slice(at, s)));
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
    if (at < b) out.push(plain(text.slice(at, b)));
    return out;
  };
  if (!line) return <>{pieces(from, to)}</>;
  const out: ReactNode[] = [];
  let at = from;
  for (const m of text.slice(from, to).matchAll(WORD)) {
    const s = from + m.index;
    if (s > at) out.push(<Fragment key={`t${at}`}>{pieces(at, s)}</Fragment>);
    at = s + m[0].length;
    out.push(
      <span key={s} className="w">
        {pieces(s, at)}
      </span>,
    );
  }
  if (at < to) out.push(<Fragment key={`t${at}`}>{pieces(at, to)}</Fragment>);
  return <>{out}</>;
}

/** A span to highlight in a KWIC row; code points within left + match + right. */
export interface KwicMark {
  start: number;
  end: number;
  label: string;
  color?: number;
  /** not confirmed yet: dashed, as on the annotation page */
  suggested?: boolean;
}

/** Text of one row part with span marks (offset = code point of the part's start in the row); other text keeps term marks. */
export function markSpans(text: string, offset: number, marks: KwicMark[], terms: string[], leaf: Leaf = (s) => s): ReactNode {
  const len = cpLength(text);
  const local = marks
    .map((m) => ({ ...m, start: Math.max(0, m.start - offset), end: Math.min(len, m.end - offset) }))
    .filter((m) => m.end > m.start)
    .sort((a, b) => a.start - b.start);
  if (!local.length) return markTerms(text, terms, leaf);
  const out: ReactNode[] = [];
  let at = 0;
  local.forEach((m, i) => {
    const start = Math.max(m.start, at);
    if (start > at) out.push(<Fragment key={`p${i}`}>{markTerms(cpSlice(text, at, start), terms, leaf)}</Fragment>);
    if (m.end > start)
      out.push(
        <mark key={`m${i}`} className={m.suggested ? "kspan suggested" : "kspan"} data-c={m.color} title={m.label ? `${m.label}${m.suggested ? "（待确认）" : ""}` : undefined}>
          {leaf(cpSlice(text, start, m.end))}
          {m.label && <span className="kspan-lab">{m.label}</span>}
        </mark>,
      );
    at = Math.max(at, m.end);
  });
  if (at < len) out.push(<Fragment key="rest">{markTerms(cpSlice(text, at), terms, leaf)}</Fragment>);
  return out;
}

export function hasPos(rows: KwicRow[]): boolean {
  return rows.some((r) => r.tokens?.some((t) => t.pos));
}

/** The hit; one that is cut off at the width of its column shows in full on hover. */
function Hit({ full, children }: { full: string | null; children: ReactNode }) {
  const hit = (
    <span className="hit" data-testid="kwic-match">
      {children}
    </span>
  );
  return full ? <Tip title={full}>{hit}</Tip> : hit;
}

/** The document in the source of a hit, a link to it where there is one; the row itself is not chosen with it. */
export function SourceName({ to, children }: { to?: string; children: string }) {
  return to ? (
    <Link className="src-n" to={to} onClick={(e) => e.stopPropagation()}>
      {children}
    </Link>
  ) : (
    <span className="src-n">{children}</span>
  );
}

/** KWIC table: right-aligned left context, centred match, right context with aligned sentence, source, 插入. */
export function KwicTable({
  rows,
  terms = [],
  posColor = false,
  selected,
  onSelect,
  compact,
  icons = compact,
  offset,
  expanded,
  onExpand,
  renderExpanded,
  expandLabel = "依存树",
  extraActions,
  marks,
  wrap = false,
  breaks = false,
}: {
  rows: KwicRow[];
  terms?: string[];
  posColor?: boolean;
  selected?: string | null;
  onSelect?: (id: string) => void;
  compact?: boolean;
  /** The row buttons without their names, which show on hover. */
  icons?: boolean;
  offset?: number;
  /** Row expander (e.g. 依存树); shown only when renderExpanded is given. */
  expanded?: string | null;
  onExpand?: (id: string | null) => void;
  renderExpanded?: (row: KwicRow) => ReactNode;
  expandLabel?: string;
  /** More row buttons before 插入 (e.g. 加入术语例句). */
  extraActions?: (row: KwicRow) => ReactNode;
  /** Span highlights per row (P5 片段层); ignored while POS colouring is on. */
  marks?: (row: KwicRow) => KwicMark[] | undefined;
  /** Whole sentences / paragraphs: contexts and translations wrap instead of being clipped. */
  wrap?: boolean;
  /** 整段: the line breaks of the text show; in the other contexts they are spaces. */
  breaks?: boolean;
}) {
  const cols = (offset != null ? 1 : 0) + 5;
  // labelled buttons (QA Q27): 依存 and 术语 ≈ 54 px, 插入 up to 66 px once it reads 已加入
  const actionWidth = (compact ? 6 : 12) + (icons ? 28 : 66) + (icons ? 28 : 54) * ((renderExpanded ? 1 : 0) + (extraActions ? 1 : 0));
  // wide enough for the longest hit on the page with its span label, within limits that leave room for the contexts
  const [hitMin, hitMax] = compact ? [56, 120] : [icons ? 84 : 110, 200];
  const widthOf = (text: string, wide: number, narrow: number) => [...text].reduce((w, ch) => w + (ch > "\u2e7f" ? wide : narrow), 0);
  const hitNeeds = (r: KwicRow) => {
    const { hit } = splitHit(r);
    const from = cpLength(r.left);
    const to = from + cpLength(hit);
    const labelled = !posColor && marks?.(r)?.some((m) => m.label && m.end > from && m.start < to);
    return compact ? 14 + widthOf(hit, 13, 7.2) : (labelled ? 64 : 28) + widthOf(hit, 15, 8.5);
  };
  const hitWidth = Math.min(hitMax, Math.max(hitMin, ...rows.map(hitNeeds)));
  // the card: no wider than its sources, the contexts get the rest
  const sourceWidth = compact ? Math.min(96, 10 + Math.max(0, ...rows.map((r) => Math.max(widthOf(r.source, 11, 7), widthOf(r.locator ?? "", 11, 7))))) : 150;
  const leaf: Leaf = breaks ? (s) => s : lineText;
  return (
    <table className={`tbl kwic ${posColor ? "poscolor" : ""} ${wrap ? "wrap" : ""} ${compact ? "compact" : ""} ${icons ? "icons" : ""}`} style={{ ["--hit-w" as string]: `${hitWidth}px` }}>
      <colgroup>
        {offset != null && <col style={{ width: 52 }} />}
        {/* left and right context share the free width equally */}
        <col />
        <col style={{ width: hitWidth }} />
        <col />
        <col style={{ width: sourceWidth }} />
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
      <tbody className="stagger">
        {rows.map((r, i) => {
          const runs = posColor && r.tokens?.length ? posRuns(r) : null;
          const pos = !!runs?.length;
          const full = pos ? r.left + r.match + r.right : "";
          const { hit, right } = splitHit(r);
          const ml = r.left.length;
          const me = ml + hit.length;
          const open = !!renderExpanded && expanded === r.id;
          const mk = !pos ? marks?.(r) : undefined;
          const lLen = mk?.length ? cpLength(r.left) : 0;
          const mLen = mk?.length ? cpLength(hit) : 0;
          const part = (text: string, from: number, to: number, cpFrom: number, term: string[]) =>
            pos ? <PosText text={full} runs={runs!} from={from} to={to} line={!breaks} /> : mk?.length ? markSpans(text, cpFrom, mk, term, leaf) : markTerms(text, term, leaf);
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
          // the translation is a compact second line across the three context columns
          const subRow = !!r.aligned?.length || !!r.noAligned;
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
                <div className="lcw">
                  <span>{part(r.left, 0, ml, 0, terms)}</span>
                </div>
              </td>
              <td className="kw">
                <Hit full={(compact || !wrap) && hitNeeds(r) > hitWidth ? oneLine(hit) : null}>{part(hit, ml, me, lLen, [])}</Hit>
              </td>
              <td className="rc">
                <div className="rt">{part(right, me, full.length, lLen + mLen, terms)}</div>
              </td>
              <td className="src" title={r.locator ? `${r.source} · ${r.locator}` : r.source}>
                {compact ? (
                  <>
                    <SourceName to={r.to}>{r.source}</SourceName>
                    {r.locator && <span className="loc">{r.locator}</span>}
                  </>
                ) : (
                  <span className="src-line">
                    <SourceName to={r.to}>{r.source}</SourceName>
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
                    {!icons && <span className="act-l">{expandLabel.slice(0, 2)}</span>}
                  </button>
                )}
                {extraActions?.(r)}
                {r.excerpt && <InsertButton input={r.excerpt} label={!icons} off={r.actionsOff} />}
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
