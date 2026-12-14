import type { Annotation, AnnotationInput, AnnotStatus, LabelDef, LabelSet, Layer, LayerKind, SentenceAnnot } from "../../api";
import type { DiffToken } from "../../components/annot/DiffRows";
import type { GraphArc, GraphToken } from "../../components/annot/geometry";

/** One token as the editor shows it. Indices are 1-based; head 0 = root. */
export interface TokView {
  index: number;
  form: string;
  sysPos: string | null;
  /** pos layer: the tag; dep layer: the relation. */
  label: string | null;
  head: number | null;
  status: AnnotStatus;
  source: string;
  ann: Annotation | null;
}

/** jieba tag → UPOS, as engine.nlp.jieba_upos (the CoNLL-U export uses the same map). */
const JIEBA_UPOS: Record<string, string> = {
  n: "NOUN", nr: "PROPN", ns: "PROPN", nt: "PROPN", nz: "PROPN", v: "VERB", a: "ADJ", b: "ADJ", d: "ADV", p: "ADP", r: "PRON",
  m: "NUM", q: "NOUN", c: "CCONJ", u: "PART", y: "PART", e: "INTJ", o: "INTJ", w: "PUNCT", f: "NOUN", s: "NOUN", t: "NOUN",
};

/** UPOS for a token tag: UPOS tags as they are, lower-case jieba tags mapped (X when unknown). */
export function uposOf(tag: string | null | undefined): string | null {
  if (!tag) return null;
  if (!/^[a-z]/.test(tag)) return tag;
  if (tag === "eng") return "X";
  return JIEBA_UPOS[tag.slice(0, 2)] ?? JIEBA_UPOS[tag[0]] ?? "X";
}

export function annotationMap(s: SentenceAnnot): Map<number, Annotation> {
  return new Map(s.annotations.map((a) => [a.token_index, a]));
}

/**
 * Value shown for a token: the annotation's own value when it has one (suggestions included,
 * since Chinese dependency suggestions exist only in annotations), otherwise the system layer.
 */
export function tokenViews(s: SentenceAnnot, kind: LayerKind): TokView[] {
  const anns = annotationMap(s);
  return s.tokens.map((t) => {
    const a = anns.get(t.index) ?? null;
    const sysLabel = kind === "pos" ? t.system.pos : t.system.deprel;
    return {
      index: t.index,
      form: t.form,
      sysPos: t.system.pos,
      label: a?.label ?? a?.model_label ?? sysLabel,
      head: kind === "dep" ? (a?.head ?? a?.model_head ?? t.system.head) : null,
      status: a?.status ?? "suggested",
      source: a?.source ?? "system",
      ann: a,
    };
  });
}

export const isPending = (v: TokView) => v.status === "suggested";

export function sentenceStatus(s: SentenceAnnot): "pending" | "done" {
  const anns = annotationMap(s);
  const done = s.tokens.every((t) => {
    const st = anns.get(t.index)?.status;
    return !!st && st !== "suggested";
  });
  return done ? "done" : "pending";
}

/** Arcs for DepGraph; rejected tokens draw nothing. Tokens show UPOS, the tag set of the UD relations. */
export function graphOf(views: TokView[]): { tokens: GraphToken[]; arcs: GraphArc[] } {
  return {
    tokens: views.map((v) => ({ index: v.index, form: v.form, pos: uposOf(v.sysPos) })),
    arcs: views
      .filter((v) => v.head != null && v.status !== "rejected")
      .map((v) => ({ dep: v.index, head: v.head!, label: v.label ?? "", suggested: v.status === "suggested" })),
  };
}

/** Optimistic result of one token action. */
export function applyAction(s: SentenceAnnot, input: AnnotationInput, now = new Date().toISOString()): SentenceAnnot {
  const tok = s.tokens.find((t) => t.index === input.token_index);
  if (!tok) return s;
  const prev = annotationMap(s).get(input.token_index);
  const base: Annotation = prev ?? {
    id: `tmp-${input.token_index}`,
    token_index: input.token_index,
    label: null,
    head: null,
    model_label: null,
    model_head: null,
    source: "system",
    status: "suggested",
    revision: 0,
    updated_by: null,
    updated_at: now,
  };
  const next: Annotation = { ...base, updated_at: now, revision: base.revision + 1 };
  if (input.action === "confirm") next.status = "confirmed";
  else if (input.action === "reject") next.status = "rejected";
  else {
    next.status = "modified";
    if (input.label !== undefined) next.label = input.label;
    if (input.head !== undefined) next.head = input.head;
  }
  return withAnnotation(s, next);
}

export function withAnnotation(s: SentenceAnnot, a: Annotation): SentenceAnnot {
  const rest = s.annotations.filter((x) => x.token_index !== a.token_index);
  const out: SentenceAnnot = { ...s, annotations: [...rest, a].sort((p, q) => p.token_index - q.token_index) };
  return { ...out, status: sentenceStatus(out) };
}

/** Restore one token's annotation (or its absence) after a failed request. */
export function restoreToken(s: SentenceAnnot, tokenIndex: number, prev: Annotation | undefined): SentenceAnnot {
  if (prev) return withAnnotation(s, prev);
  const out = { ...s, annotations: s.annotations.filter((x) => x.token_index !== tokenIndex) };
  return { ...out, status: sentenceStatus(out) };
}

/** Optimistic whole-sentence confirm: suggested → confirmed. */
export function confirmAll(s: SentenceAnnot, kind: LayerKind, now = new Date().toISOString()): SentenceAnnot {
  let out = s;
  for (const v of tokenViews(s, kind))
    if (isPending(v)) out = applyAction(out, { document_id: s.document_id, sentence_index: s.sentence_index, token_index: v.index, action: "confirm" }, now);
  return out;
}

/* ---------- diff ---------- */

export function diffTokens(s: SentenceAnnot, kind: LayerKind): DiffToken[] {
  const views = tokenViews(s, kind);
  const form = new Map(views.map((v) => [v.index, v.form]));
  const headText = (h: number | null) => (h == null ? "" : h === 0 ? "root" : (form.get(h) ?? String(h)));
  return views.map((v) => {
    const a = v.ann;
    const t = s.tokens.find((x) => x.index === v.index)!;
    if (kind === "pos") {
      const model = a?.model_label ?? t.system.pos ?? "";
      return { form: v.form, model, human: v.status === "suggested" ? "" : (v.label ?? ""), status: v.status };
    }
    const mLabel = a?.model_label ?? t.system.deprel ?? "";
    const mHead = a?.model_head ?? t.system.head;
    return {
      form: v.form,
      model: `${mLabel}→${headText(mHead)}`,
      human: v.status === "suggested" ? "" : `${v.label ?? ""}→${headText(v.head)}`,
      status: v.status,
    };
  });
}

/* ---------- labels and keys ---------- */

/** Letters after 1–9; E, J, K, P are taken by edit, sentence navigation and POS colouring. */
const LETTERS = "abcdfghilmnoqrstuvwxyz";

export function keyHint(i: number): string | null {
  if (i < 9) return String(i + 1);
  const l = LETTERS[i - 9];
  return l ? l.toUpperCase() : null;
}

export function labelForKey(key: string, labels: LabelDef[]): LabelDef | null {
  if (/^[1-9]$/.test(key)) return labels[Number(key) - 1] ?? null;
  if (key.length !== 1) return null;
  const i = LETTERS.indexOf(key.toLowerCase());
  return i >= 0 ? (labels[9 + i] ?? null) : null;
}

export type Command =
  | { type: "confirm" }
  | { type: "confirmSentence" }
  | { type: "reject" }
  | { type: "token"; delta: 1 | -1 }
  | { type: "sentence"; delta: 1 | -1 }
  | { type: "label"; label: string }
  | { type: "edit" }
  | { type: "posColor" };

export interface KeyLike {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/** Keyboard reducer for the editor: which command a key press means. */
export function keyCommand(e: KeyLike, ctx: { kind: LayerKind; labels: LabelDef[] }): Command | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case "Enter":
      return e.shiftKey ? { type: "confirmSentence" } : { type: "confirm" };
    case "Delete":
    case "Backspace":
      return ctx.kind === "pos" ? { type: "reject" } : null;
    case "ArrowRight":
      return { type: "token", delta: 1 };
    case "ArrowLeft":
      return { type: "token", delta: -1 };
  }
  const k = e.key.toLowerCase();
  if (k === "j") return { type: "sentence", delta: 1 };
  if (k === "k") return { type: "sentence", delta: -1 };
  if (k === "e") return { type: "edit" };
  if (k === "p") return { type: "posColor" };
  const l = labelForKey(e.key, ctx.labels);
  return l ? { type: "label", label: labelValue(l) } : null;
}

/** The value stored in annotations for a label (its id; name is the display name). */
export const labelValue = (l: LabelDef) => l.id || l.name;

const LABEL_SETS: Record<string, string> = {
  upos: "UD 通用词性",
  jieba: "北大词性",
  "ud-deprel": "UD 依存关系",
  "learner-errors": "学习者偏误",
  "translation-strategies": "翻译策略",
  "error-correction": "偏误更正",
};

/** What a label set is called: the built-in ones are stored under a key, a project's own under its name. */
export const labelSetName = (s: Pick<LabelSet, "name" | "project_id">) => (s.project_id === null && LABEL_SETS[s.name]) || s.name;

/** Display name of a stored label value in a label set (the value itself when unknown). */
export function labelName(labels: LabelDef[] | undefined, value: string | null | undefined): string {
  if (value == null) return "";
  return labels?.find((l) => l.id === value || l.name === value)?.name ?? value;
}

/** A stored source as shown: what wrote the values, or the name of the model the administrator set up. */
export function modelName(model: string | null | undefined): string {
  if (!model) return "";
  if (model === "system") return "语料自带标注";
  if (model === "human") return "人工";
  if (model === "llm") return "模型";
  // an alignment layer names each of its sources
  return model
    .split(/( [+/] )/)
    .map((x) => (/^(jieba|stanza)\b/i.test(x) ? "自动标注" : /^minilm$/i.test(x) ? "自动对齐" : x === "sentence_alignments" ? "导入句对齐" : x))
    .join("");
}

/**
 * Where a value comes from. Reviewed rows keep their origin: a confirmed model suggestion reads
 * "模型建议 · 人工确认" (modified: 人工修改, rejected: 人工拒绝); rows created by hand read 人工.
 */
export function sourceText(source: string, model: string, origin?: { modelLabel?: string | null; status?: AnnotStatus }): string {
  if (source === "system") return model.startsWith("sentence_alignments") ? "导入句对齐" : modelName(model) || "语料自带标注";
  if (source.startsWith("model:")) return modelName(source.slice(6));
  if (source === "human" || source.startsWith("human:")) {
    if (origin?.modelLabel == null) return "人工";
    const from = model === "system" ? "语料自带" : "模型建议";
    const how = origin.status === "modified" ? "人工修改" : origin.status === "rejected" ? "人工拒绝" : "人工确认";
    return `${from} · ${how}`;
  }
  return source;
}

/** Next token after `from` that still needs review, wrapping; null when none is left. */
export function nextPending(views: TokView[], from: number): number | null {
  const n = views.length;
  const start = views.findIndex((v) => v.index === from);
  for (let k = 1; k <= n; k++) {
    const v = views[(start + k + n) % n];
    if (v && isPending(v)) return v.index;
  }
  return null;
}

/** What a layer says whose pre-annotation was cancelled: its state is "failed" too. */
export const CANCELLED = "预标已取消";

/** How far a layer is: the finished sentences of one that is coded in the text, the reviewed annotations of the others. */
export function layerDone({ kind, meta, sentences, progress: p }: Pick<Layer, "kind" | "meta" | "sentences" | "progress">): { done: number; total: number; pct: number } {
  const coded = (kind === "span" || kind === "relation") && !meta?.sample;
  const { done, total } = coded && sentences ? sentences : { done: p.confirmed + p.modified + p.rejected, total: p.total };
  // 100% is for a layer with nothing left to do
  return { done, total, pct: total ? Math.min(Math.round((done / total) * 100), done < total ? 99 : 100) : 0 };
}

/**
 * Pre-annotation request that redoes the sentences listed in progress.failed_sentences: their documents and one
 * sentence range covering them (sentence_range applies to each document; reviewed rows are kept by the API).
 */
export function failedRetryBody(failed: unknown[] | undefined): { document_ids: string[]; sentence_range: { start: number; end: number } } | null {
  const items = (failed ?? []).filter(
    (f): f is { document_id: string; sentence_index: number } =>
      !!f && typeof (f as { document_id?: unknown }).document_id === "string" && Number.isInteger((f as { sentence_index?: unknown }).sentence_index),
  );
  if (!items.length) return null;
  const idx = items.map((f) => f.sentence_index);
  return { document_ids: [...new Set(items.map((f) => f.document_id))], sentence_range: { start: Math.min(...idx), end: Math.max(...idx) + 1 } };
}
