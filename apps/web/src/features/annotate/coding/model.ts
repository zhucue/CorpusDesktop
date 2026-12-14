import type { AnnotStatus, DocSentence, DocumentSpan, LabelDef, Relation } from "../../../api";
import { ARC_LEVEL, relationLabelWidth, sharedArcs, stackArcs } from "../../../components/annot/geometry";
import { cpSlice, labelColor } from "../../../components/annot/spans";
import type { ReadingMark, ReadingRow } from "../../../components/reading";
import { keyHint, labelValue } from "../model";
import { isSuggested, sortSpans } from "../spanModel";

/* What the coding page (contracts/p20.md 2.4–2.8) shows, worked out from the annotations of a document. */

/** Every annotation of a document that the user sees, with what is not saved yet. */
export interface DocumentState {
  spans: DocumentSpan[];
  relations: Relation[];
  /** Numbers of the finished sentences. */
  done: number[];
}

/** The attribute that holds the corrected wording. */
export const FIX = "改正";
/** Label sets with this label are for errors: their spans ask for the correction. */
const ERROR = "偏误";

/* ---------- labels ---------- */

export interface Label {
  /** Stored in the annotations. */
  value: string;
  name: string;
  /** 1–8 */
  color: number;
  /** The key that gives it, always the same. */
  key: string | null;
  description?: string;
  /** Levels under its topmost label. */
  depth: number;
}

/** The labels of a set in the order of the tree, each under its parent; colours and keys go by the order of the set. */
export function labelTree(defs: LabelDef[]): Label[] {
  const known = new Set(defs.map(labelValue));
  const under = new Map<string | null, { def: LabelDef; i: number }[]>();
  defs.forEach((def, i) => {
    const parent = def.parent && def.parent !== labelValue(def) && known.has(def.parent) ? def.parent : null;
    under.set(parent, [...(under.get(parent) ?? []), { def, i }]);
  });
  const out: Label[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const { def, i } of under.get(parent) ?? []) {
      out.push({ value: labelValue(def), name: def.name, color: (i % 8) + 1, key: keyHint(i), description: def.description, depth });
      walk(labelValue(def), depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export interface Labels {
  list: Label[];
  /** As the label set gives them, for the keys. */
  defs: LabelDef[];
  name: (value: string) => string;
  color: (value: string) => number;
  /** Whether its spans ask for a correction. */
  fixes: boolean;
}

export function labelsOf(defs: LabelDef[]): Labels {
  const list = labelTree(defs);
  const byValue = new Map(list.map((l) => [l.value, l]));
  return { list, defs, name: (v) => byValue.get(v)?.name ?? v, color: (v) => byValue.get(v)?.color ?? labelColor(v, []), fixes: list.some((l) => l.name === ERROR) };
}

/** Also the labels that are used but no longer in the set, after the others. */
export function withUsed(labels: Labels, used: Iterable<string>): Labels {
  const known = new Set(labels.list.map((l) => l.value));
  const more = [...new Set(used)].filter((v) => v && !known.has(v)).sort();
  return more.length ? { ...labels, list: [...labels.list, ...more.map((v): Label => ({ value: v, name: v, color: labels.color(v), key: null, depth: 0 }))] } : labels;
}

/** The labels offered first: those used most, then the first of the set. */
export function commonLabels(labels: Label[], counts: { label: string; count: number }[], n = 6): Label[] {
  const used = [...counts].sort((a, b) => b.count - a.count).flatMap((c) => labels.filter((l) => l.value === c.label));
  return [...used, ...labels.filter((l) => !used.includes(l))].slice(0, n);
}

/* ---------- sentences ---------- */

/** The sentence of a segment that holds a code point; a point between two belongs to the one before. */
export function sentenceAt(sentences: DocSentence[], cp: number): DocSentence {
  let [lo, hi] = [0, sentences.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sentences[mid].start_cp <= cp) lo = mid;
    else hi = mid - 1;
  }
  return sentences[lo];
}

/** The text of a range of the document; between sentences a line break or space, as they are apart. */
export function textOf(sentences: DocSentence[], start: number, end: number): string {
  const held = sentences.filter((s) => s.start_cp < end && s.end_cp > start);
  return held.reduce((text, s, i) => {
    const gap = i && s.start_cp > held[i - 1].end_cp ? " " : "";
    return text + gap + cpSlice(s.text, Math.max(0, start - s.start_cp), Math.min(end, s.end_cp) - s.start_cp);
  }, "");
}

/* ---------- which annotations show ---------- */

/** 模型建议 off hides what the model suggested; what was rejected shows only where it is asked for. */
export const shows = (x: { status: AnnotStatus }, suggestions: boolean) => x.status !== "rejected" && (suggestions || x.status !== "suggested");

export function countLabels(items: { label: string; status: AnnotStatus }[], suggestions: boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of items) if (shows(x, suggestions)) out.set(x.label, (out.get(x.label) ?? 0) + 1);
  return out;
}

/* ---------- the lines of the text ---------- */

/** One bar beside the lines a span runs over. */
export interface Bar {
  id: string;
  label: string;
  color: number;
  suggested: boolean;
  /** The span comes from the sentence before, goes on in the next. */
  before: boolean;
  after: boolean;
}

export interface CodingRow extends ReadingRow {
  bars: Bar[];
  done: boolean;
  /** Suggestions that finishing the sentence accepts. */
  pending: number;
  /** Finishing it could not be saved. */
  failed: boolean;
  /** What the row was made from: a row of the same is kept. */
  of: { spans: DocumentSpan[]; space: number[]; selected: string | null; draft: string };
}

export interface RowsInput {
  sentences: DocSentence[];
  /** Spans to draw, in any order. */
  spans: DocumentSpan[];
  color: (label: string) => number;
  selected: string | null;
  /** Selected text without a label yet. */
  draft: { start: number; end: number } | null;
  done: ReadonlySet<number>;
  pending: ReadonlyMap<number, number>;
  failed: ReadonlySet<number>;
  /** Room for the arcs above the line a span begins on (arcRoom). */
  space: ReadonlyMap<string, number>;
}

const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const NONE: DocumentSpan[] = [];

/** The rows of a segment by sentence number. Those nothing has changed in are the ones of `before`, so that their
 * sentences are not drawn again; a sentence without anything has no row. */
export function buildRows(input: RowsInput, before: ReadonlyMap<number, CodingRow>): Map<number, CodingRow> {
  const { sentences, spans, draft } = input;
  const rows = new Map<number, CodingRow>();
  if (!sentences.length) return rows;
  const first = sentences[0];
  const last = sentences[sentences.length - 1];
  const held = new Map<number, DocumentSpan[]>();
  for (const span of spans) {
    if (span.end_cp <= first.start_cp || span.start_cp >= last.end_cp) continue;
    for (let i = sentenceAt(sentences, span.start_cp).idx - first.idx; i < sentences.length && sentences[i].start_cp < span.end_cp; i++) {
      const { idx } = sentences[i];
      const here = held.get(idx);
      if (here) here.push(span);
      else held.set(idx, [span]);
    }
  }
  const drafted = (s: DocSentence) => !!draft && draft.start < s.end_cp && draft.end > s.start_cp;
  for (const s of sentences) {
    const here = held.get(s.idx) ?? NONE;
    const done = input.done.has(s.idx);
    const pending = input.pending.get(s.idx) ?? 0;
    const failed = input.failed.has(s.idx);
    const space = here.map((x) => input.space.get(x.id) ?? 0);
    const mark = drafted(s) ? `${draft!.start}:${draft!.end}` : "";
    if (!here.length && !done && !pending && !failed && !mark) continue;
    const selected = input.selected && here.some((x) => x.id === input.selected) ? input.selected : null;
    const old = before.get(s.idx);
    if (old && old.done === done && old.pending === pending && old.failed === failed && old.of.selected === selected && old.of.draft === mark && same(old.of.spans, here) && same(old.of.space, space)) {
      rows.set(s.idx, old);
      continue;
    }
    const marks = here.map((x, i): ReadingMark => ({ id: x.id, start: x.start_cp, end: x.end_cp, color: input.color(x.label), suggested: isSuggested(x), selected: x.id === selected, space: space[i] }));
    if (mark) marks.push({ id: "draft", start: draft!.start, end: draft!.end, color: 1, draft: true });
    rows.set(s.idx, {
      marks,
      // the text still shows what was rejected while it is selected, the columns do not
      bars: here.filter((x) => x.status !== "rejected").map((x) => ({ id: x.id, label: x.label, color: input.color(x.label), suggested: isSuggested(x), before: x.start_cp < s.start_cp, after: x.end_cp > s.end_cp })),
      done,
      pending,
      failed,
      of: { spans: here, space, selected, draft: mark },
    });
  }
  return rows;
}

/** Suggestions by the sentence they start in: those of the layer that is coded. */
export function pendingOf(state: DocumentState, kind: "span" | "relation"): Map<number, number> {
  const out = new Map<number, number>();
  const add = (line: number) => out.set(line, (out.get(line) ?? 0) + 1);
  if (kind === "span") {
    for (const x of state.spans) if (isSuggested(x)) add(x.sentence_index);
  } else {
    const lines = new Map(state.spans.map((x) => [x.id, x.sentence_index]));
    for (const x of state.relations) if (isSuggested(x)) add(lines.get(x.from_span_id) ?? -1);
  }
  return out;
}

/** The suggestions of one sentence, by id. */
export function suggestionsIn(state: DocumentState, kind: "span" | "relation", line: number): string[] {
  const spans = state.spans.filter((x) => x.sentence_index === line);
  if (kind === "span") return spans.filter(isSuggested).map((x) => x.id);
  const starts = new Set(spans.map((x) => x.id));
  return state.relations.filter((x) => isSuggested(x) && starts.has(x.from_span_id)).map((x) => x.id);
}

/* ---------- relations over the lines ---------- */

/** About the width of a character: arcs are stacked by it before anything is measured. */
const CHAR = 8;
const MOST_LEVELS = 4;

export const pairKey = (x: { from: string; to: string }) => `${x.from}>${x.to}`;

/** The level of each arc and the room needed for it above the line of its upper end, the one that comes first in the text,
 * so that arcs never run over the line above. */
export function arcRoom(relations: { id: string; from: string; to: string; label: string }[], spans: ReadonlyMap<string, DocumentSpan>): { level: Map<string, number>; space: Map<string, number> } {
  const level = new Map<string, number>();
  const space = new Map<string, number>();
  const lines = new Map<number, { key: string; upper: string; lo: number; hi: number; mx: number; lw: number; lvl: number }[]>();
  for (const shared of sharedArcs(relations)) {
    const a = spans.get(shared[0].from);
    const b = spans.get(shared[0].to);
    if (!a || !b) continue;
    const upper = a.start_cp <= b.start_cp ? a : b;
    const middle = (x: DocumentSpan) => ((x.start_cp + x.end_cp) / 2) * CHAR;
    const ends = a.sentence_index === b.sentence_index ? [middle(a), middle(b)] : [middle(upper), middle(upper)];
    const arc = { key: pairKey(shared[0]), upper: upper.id, lo: Math.min(...ends), hi: Math.max(...ends), mx: (ends[0] + ends[1]) / 2, lw: shared.reduce((w, x) => w + relationLabelWidth(x.label), 0), lvl: 1 };
    const line = lines.get(upper.sentence_index);
    if (line) line.push(arc);
    else lines.set(upper.sentence_index, [arc]);
  }
  for (const arcs of lines.values()) {
    stackArcs(arcs);
    for (const { key, upper, lvl } of arcs) {
      const at = Math.min(lvl, MOST_LEVELS);
      level.set(key, at);
      space.set(upper, Math.max(space.get(upper) ?? 0, at * ARC_LEVEL + 8));
    }
  }
  return { level, space };
}

/* ---------- cards ---------- */

export type StatusFilter = AnnotStatus | "all";
export const STATUS_NAMES: [StatusFilter, string][] = [
  ["all", "全部状态"],
  ["suggested", "模型建议"],
  ["confirmed", "已确认"],
  ["modified", "已修改"],
  ["rejected", "已拒绝"],
];

/** A relation as the card of one of its spans tells it. */
export interface CardRelation {
  relation: Relation;
  /** The span at the other end. */
  other: { id: string; text: string; sentence_index: number };
}

export interface CardItem {
  span: DocumentSpan;
  /** The sentence it ends in. */
  endIndex: number;
  relations: CardRelation[];
  document: { id: string; title: string };
}

export const matches = (x: { label: string; status: AnnotStatus }, label: string | null, status: StatusFilter, suggestions: boolean) =>
  (!label || x.label === label) && (status === "all" ? shows(x, suggestions) : x.status === status);

/**
 * The spans that have a card, in the order of the text: those of the label and status asked for, or those at either
 * end of such a relation when relations are coded. The selected one keeps its card; without a relation it comes first.
 */
export function cardSpans(state: DocumentState, kind: "span" | "relation", filter: { label: string | null; status: StatusFilter; suggestions: boolean; selected: string | null }): DocumentSpan[] {
  const { label, status, suggestions, selected } = filter;
  if (kind === "span") return sortSpans(state.spans.filter((x) => x.id === selected || matches(x, label, status, suggestions)));
  const ends = new Set(state.relations.filter((x) => matches(x, label, status, suggestions)).flatMap((x) => [x.from_span_id, x.to_span_id]));
  const shown = sortSpans(state.spans.filter((x) => ends.has(x.id)));
  const extra = selected && !ends.has(selected) ? state.spans.find((x) => x.id === selected) : undefined;
  return extra ? [extra, ...shown] : shown;
}

/** The relations of every span, those rejected left out unless asked for. */
export function relationsBySpan(state: DocumentState, shown: (r: Relation) => boolean): Map<string, CardRelation[]> {
  const spans = new Map(state.spans.map((x) => [x.id, x]));
  const out = new Map<string, CardRelation[]>();
  const add = (id: string, other: string, relation: Relation) => {
    const span = spans.get(other);
    if (span && spans.has(id)) out.set(id, [...(out.get(id) ?? []), { relation, other: span }]);
  };
  for (const r of state.relations)
    if (shown(r)) {
      add(r.from_span_id, r.to_span_id, r);
      add(r.to_span_id, r.from_span_id, r);
    }
  return out;
}

/** The next suggestion after `id` in the order of `list`, going round; null when there is no other. */
export function nextSuggested<T extends { id: string; status: AnnotStatus }>(list: T[], id: string | null): T | null {
  const at = list.findIndex((x) => x.id === id);
  for (let d = 1; d <= list.length; d++) {
    const x = list[(at + d + list.length) % list.length];
    if (x.id !== id && isSuggested(x)) return x;
  }
  return null;
}

/** 句 4, 句 4–5 */
export const lineNames = (from: number, to: number) => `句 ${from + 1}${to > from ? `–${to + 1}` : ""}`;

const SOURCE_TEXT = 80;
/** Where an inserted sentence comes from: essay-02 · 句 4 · 偏误 · many informations. */
export function sourceOf(parts: (string | null | undefined)[]): string {
  const short = (x: string) => ([...x].length > SOURCE_TEXT ? `${[...x].slice(0, SOURCE_TEXT).join("")}…` : x);
  return parts.filter((x): x is string => !!x).map(short).join(" · ");
}
