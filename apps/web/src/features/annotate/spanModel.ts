import type { Alignment, AlignmentPatch, AnnotStatus, LabelDef, PairToken, SamplePatch, SentenceSpans, Span, SpanPatch } from "../../api";
import type { DiffToken } from "../../components/annot/DiffRows";
import { fmtFixed } from "../../lib/format";
import { labelForKey, labelValue, type KeyLike } from "./model";

export const isSuggested = (x: { status: AnnotStatus }) => x.status === "suggested";
export const isHumanSource = (source: string) => source === "human" || source.startsWith("human");

/** Text order: by start, the longer span first when two start together, then id (stable for equal extents). */
export function sortSpans<T extends Span>(spans: T[]): T[] {
  return [...spans].sort((a, b) => a.start_cp - b.start_cp || b.end_cp - a.end_cp || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
}

/**
 * Span diff as P3 diff tokens: model label above, human value below; human-made spans have no model value.
 * `show` limits the span rows (a span crossing sentences is listed once); relations still name every span.
 */
export function spanDiffTokens(s: SentenceSpans, show: (x: Span) => boolean = () => true): DiffToken[] {
  const text = new Map(s.spans.map((x) => [x.id, x.text]));
  return [
    ...sortSpans(s.spans.filter(show)).map((x) => ({
      form: x.text,
      // reviewing rewrites source to human:…; model_label keeps the pre-annotation (null for human-made spans)
      model: x.model_label ?? (isHumanSource(x.source) ? "" : x.label),
      human: x.status === "suggested" ? "" : x.label,
      status: x.status,
    })),
    ...s.relations.map((r) => ({
      form: `${text.get(r.from_span_id) ?? "?"} → ${text.get(r.to_span_id) ?? "?"}`,
      model: r.model_label ?? (isHumanSource(r.source) ? "" : r.label),
      human: r.status === "suggested" ? "" : r.label,
      status: r.status,
    })),
  ];
}

/** Diff rows per sentence in list order; a span that crosses sentences appears only in the first one. */
export function spanDiffBlocks(sentences: SentenceSpans[]): { s: SentenceSpans; toks: DiffToken[] }[] {
  const seen = new Set<string>();
  return sentences
    .map((s) => ({ s, toks: spanDiffTokens(s, (x) => (seen.has(x.id) ? false : (seen.add(x.id), true))) }))
    .filter((b) => b.toks.length > 0);
}

/** Optimistic span state after an action. */
export function patchedSpan(s: Span, body: { action: "confirm" | "modify" | "reject"; label?: string; start_cp?: number; end_cp?: number; attrs?: Record<string, string> }): Span {
  if (body.action === "confirm") return { ...s, status: "confirmed" };
  if (body.action === "reject") return { ...s, status: "rejected" };
  return {
    ...s,
    status: "modified",
    label: body.label ?? s.label,
    start_cp: body.start_cp ?? s.start_cp,
    end_cp: body.end_cp ?? s.end_cp,
    attrs: body.attrs ?? s.attrs,
  };
}

const sameNums = (a: number[] | null | undefined, b: number[] | null | undefined) =>
  JSON.stringify([...(a ?? [])].sort((x, y) => x - y)) === JSON.stringify([...(b ?? [])].sort((x, y) => x - y));
const sameAttrs = (a: Record<string, string> | null | undefined, b: Record<string, string> | null | undefined) =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

/**
 * The request to send for a span action: a "modify" that changes nothing confirms a suggestion and is skipped
 * otherwise (null), so an unchanged span is not recorded as modified. Modifying a rejected span restores it.
 */
export function effectiveSpanPatch(s: Span, body: SpanPatch): SpanPatch | null {
  if (body.action !== "modify" || s.status === "rejected") return body;
  const changed =
    (body.label !== undefined && body.label !== s.label) ||
    (body.start_cp !== undefined && body.start_cp !== s.start_cp) ||
    (body.end_cp !== undefined && body.end_cp !== s.end_cp) ||
    (body.attrs !== undefined && !sameAttrs(body.attrs, s.attrs));
  if (changed) return body;
  return s.status === "suggested" ? { action: "confirm" } : null;
}

/** Same rule for alignments: unchanged tokens and target sentence confirm a suggestion. */
export function effectiveAlignPatch(a: Alignment, body: AlignmentPatch, tgtSentence: number | null | undefined): AlignmentPatch | null {
  if (body.action !== "modify" || a.status === "rejected") return body;
  const changed =
    (body.src_tokens !== undefined && !sameNums(body.src_tokens, a.src_tokens)) ||
    (body.tgt_tokens !== undefined && !sameNums(body.tgt_tokens, a.tgt_tokens)) ||
    (body.tgt_sentence_index !== undefined && body.tgt_sentence_index !== (a.tgt_sentence_index ?? tgtSentence));
  if (changed) return body;
  return a.status === "suggested" ? { action: "confirm" } : null;
}

/* ---------- keyboard ---------- */

export type SpanCommand =
  | { type: "confirm" }
  | { type: "confirmSentence" }
  | { type: "reject" }
  | { type: "card"; delta: 1 | -1 }
  | { type: "sentence"; delta: 1 | -1 }
  | { type: "label"; label: string }
  | { type: "write" }
  | { type: "labels" }
  | { type: "relation" }
  | { type: "cancel" };

/**
 * Keys of the coding page (contracts/p20.md §2.6): digits / letters give labels, Enter accepts, Shift+Enter finishes the
 * sentence, Del rejects or deletes, ↑/↓ go through the cards, J/K through the sentences, Tab writes the correction, R
 * starts a relation, E opens all labels, Esc goes back.
 */
export function spanKeyCommand(e: KeyLike, ctx: { labels: LabelDef[]; relations: boolean; writing?: boolean }): SpanCommand | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === "Enter") return e.shiftKey ? { type: "confirmSentence" } : { type: "confirm" };
  if (e.shiftKey && e.key.length > 1) return null;
  switch (e.key) {
    case "Delete":
    case "Backspace":
      return { type: "reject" };
    case "ArrowDown":
      return { type: "card", delta: 1 };
    case "ArrowUp":
      return { type: "card", delta: -1 };
    case "Tab":
      return ctx.writing ? { type: "write" } : null;
    case "Escape":
      return { type: "cancel" };
  }
  const k = e.key.toLowerCase();
  if (k === "j") return { type: "sentence", delta: 1 };
  if (k === "k") return { type: "sentence", delta: -1 };
  if (k === "e") return { type: "labels" };
  if (k === "r" && ctx.relations) return { type: "relation" };
  const l = labelForKey(e.key, ctx.labels);
  return l ? { type: "label", label: labelValue(l) } : null;
}

/* ---------- alignment ---------- */

/** Token forms in order (strings or `{index?, form}`; indices are 1-based). */
export function tokenForms(tokens: PairToken[] | undefined): string[] {
  const list = (tokens ?? []).map((t, i) => (typeof t === "string" ? { index: i + 1, form: t } : { index: t.index ?? i + 1, form: t.form }));
  return list.sort((a, b) => a.index - b.index).map((t) => t.form);
}

export function pairDone(alignments: Alignment[]): boolean {
  return !alignments.some(isSuggested);
}

export function fmtScore(v: number | null | undefined): string {
  return v == null || Number.isNaN(v) ? "—" : fmtFixed(v, 2);
}

/** κ / α display. */
export function fmtKappa(v: number | null | undefined): string {
  // rounded as the value is stored (0.355 is 0.35499… → 0.35), then the shared sign and digits (true minus)
  return v == null || Number.isNaN(v) ? "—" : fmtFixed(Number(v.toFixed(2)), 2);
}

/** Landis & Koch bands. */
export function kappaBand(v: number | null | undefined): { text: string; cls: "" | "mid" | "low" } {
  if (v == null) return { text: "", cls: "" };
  if (v >= 0.8) return { text: "一致性高", cls: "" };
  if (v >= 0.6) return { text: "一致性较好", cls: "" };
  if (v >= 0.4) return { text: "一致性中等", cls: "mid" };
  return { text: "一致性低", cls: "low" };
}

/* ---------- sample coding (contracts/p19.md §2.4) ---------- */

export type SampleCommand = { type: "label"; label: string } | { type: "reject" } | { type: "move"; delta: 1 | -1 } | { type: "note" };

/** Keys of the coding table: digits / letters give the current row a label, X / Del excludes it, Enter, ↓, J and ↑, K
 * move, Tab opens its note. */
export function sampleKeyCommand(e: KeyLike, labels: LabelDef[]): SampleCommand | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  switch (e.key) {
    case "Enter":
    case "ArrowDown":
      return { type: "move", delta: 1 };
    case "ArrowUp":
      return { type: "move", delta: -1 };
    case "Tab":
      return { type: "note" };
    case "Delete":
    case "Backspace":
      return { type: "reject" };
  }
  const k = e.key.toLowerCase();
  if (k === "x") return { type: "reject" };
  if (k === "j") return { type: "move", delta: 1 };
  if (k === "k") return { type: "move", delta: -1 };
  const l = labelForKey(e.key, labels);
  return l ? { type: "label", label: labelValue(l) } : null;
}

/** A sample hit is coded once it has a label and is no longer a suggestion; rejected hits are not counted. */
export function sampleState(s: { label: string; status: AnnotStatus }): "todo" | "coded" | "rejected" {
  if (s.status === "rejected") return "rejected";
  return s.label !== "" && s.status !== "suggested" ? "coded" : "todo";
}

/** A hit as the server leaves it after a code was given or taken back. */
export function codedSpan<S extends Pick<Span, "label" | "status">>(s: S, body: Exclude<SamplePatch, { action: "note" }>): S {
  if (body.action === "modify") return { ...s, label: body.label, status: "modified" };
  return body.action === "reject" ? { ...s, status: "rejected" } : { ...s, label: "", status: "suggested" };
}
