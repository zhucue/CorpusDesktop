import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api, errorCode, type AnnotStatus, type DocumentSpan, type Relation, type SentenceSpans, type Span, type SpanPatch } from "../../../api";
import { routes } from "../../../components/shell/routes";
import { unsavedIn } from "../../../lib/unsaved";
import { isSuggested, patchedSpan } from "../spanModel";
import type { CardItem, DocumentState } from "./model";

/*
 * Saving on the coding page (contracts/p20.md 2.8): a change shows at once and is sent after it, one at a time and in
 * order. One that could not be saved stays on the page with its reason until it is tried again or given up; the others
 * go on, except those to the same span or relation. A second after the last one is saved the page reads its document
 * and its counts again.
 */

export type RelationAction = { action: "confirm" | "modify" | "reject"; label?: string };

/** `crosses`: the span runs on into the next sentence. Such a span does not finish a sentence (services/api/spans._open). */
export type Change =
  | { type: "create"; span: DocumentSpan; crosses?: boolean }
  /** `text`: that of its new ends. */
  | { type: "span"; id: string; body: SpanPatch; text?: string; line?: number; crosses?: boolean }
  | { type: "note"; id: string; note: string | null }
  | { type: "delete"; id: string }
  | { type: "relate"; relation: Relation; layer: string; crosses?: boolean }
  | { type: "relation"; id: string; body: RelationAction; layer: string; crosses?: boolean }
  | { type: "unrelate"; id: string; layer: string }
  /** 完成: the sentence is reviewed, and the suggestions it had on the page are accepted. */
  | { type: "finish"; line: number; suggestions: string[] };

export interface Edit {
  key: number;
  document: string;
  change: Change;
  /** Where its failure shows: the span of that id, or a sentence. */
  at: { span: string } | { line: number };
  status: "waiting" | "sending" | "failed";
  error?: unknown;
}

/** What a change touches: a later change to the same waits for it. */
function touched({ change: c }: Edit): string[] {
  if (c.type === "create") return [c.span.id];
  if (c.type === "relate") return [c.relation.id, c.relation.from_span_id, c.relation.to_span_id];
  return c.type === "finish" ? [] : [c.id];
}

/* ---------- a change on the page ---------- */

type Kind = "span" | "relation";

interface CodedLayer {
  id: string;
  name: string;
  kind: Kind;
  /** The layer its spans are in. */
  spanLayer: string;
  projectId: string;
}

/** Finished as soon as a sentence has annotations and none is a suggestion; what the server counts differently comes with
 * the next reading. */
function finished(state: DocumentState, kind: Kind, line: number | undefined): DocumentState {
  if (line === undefined || state.done.includes(line)) return state;
  const spans = state.spans.filter((x) => x.sentence_index === line);
  const ids = new Set(spans.map((x) => x.id));
  const rows = kind === "span" ? spans : state.relations.filter((x) => ids.has(x.from_span_id));
  return rows.length && !rows.some(isSuggested) ? { ...state, done: [...state.done, line] } : state;
}

const replace = <T extends { id: string }>(list: T[], id: string, fn: (x: T) => T) => list.map((x) => (x.id === id ? fn(x) : x));

const STATUS = { confirm: "confirmed", reject: "rejected", modify: "modified" } as const;

function apply(state: DocumentState, kind: Kind, { change: c, status }: Edit): DocumentState {
  const lineOf = (id: string) => state.spans.find((x) => x.id === id)?.sentence_index;
  const relationLine = (id: string) => lineOf(state.relations.find((x) => x.id === id)?.from_span_id ?? "");
  const line = (at: Kind, idx: number | undefined) => (kind === at && !("crosses" in c && c.crosses) ? idx : undefined);
  switch (c.type) {
    case "create":
      return state.spans.some((x) => x.id === c.span.id) ? state : finished({ ...state, spans: [...state.spans, c.span] }, kind, line("span", c.span.sentence_index));
    case "span":
      return finished(
        { ...state, spans: replace(state.spans, c.id, (x) => ({ ...(patchedSpan(x, c.body) as DocumentSpan), text: c.text ?? x.text, sentence_index: c.line ?? x.sentence_index })) },
        kind,
        line("span", c.line ?? lineOf(c.id)),
      );
    case "note":
      return { ...state, spans: replace(state.spans, c.id, (x) => ({ ...x, note: c.note })) };
    case "delete":
      // one that could not be deleted is still there
      if (status === "failed") return state;
      return { ...state, spans: state.spans.filter((x) => x.id !== c.id), relations: state.relations.filter((r) => r.from_span_id !== c.id && r.to_span_id !== c.id) };
    case "relate":
      return finished({ ...state, relations: [...state.relations, c.relation] }, kind, line("relation", lineOf(c.relation.from_span_id)));
    case "relation": {
      const { action, label } = c.body;
      const next = { ...state, relations: replace(state.relations, c.id, (r) => ({ ...r, label: label ?? r.label, status: STATUS[action] })) };
      return finished(next, kind, line("relation", relationLine(c.id)));
    }
    case "unrelate":
      return status === "failed" ? state : { ...state, relations: state.relations.filter((r) => r.id !== c.id) };
    case "finish": {
      const done = state.done.includes(c.line) ? state.done : [...state.done, c.line];
      const confirm = <T extends { id: string; status: AnnotStatus }>(x: T): T => (isSuggested(x) && c.suggestions.includes(x.id) ? { ...x, status: "confirmed" } : x);
      return kind === "span" ? { ...state, done, spans: state.spans.map(confirm) } : { ...state, done, relations: state.relations.map(confirm) };
    }
  }
}

/* ---------- what the server answered ---------- */

const spanIn = (x: Span | DocumentSpan): DocumentSpan => ({ ...(x as DocumentSpan), id: String(x.id) });
const relationIn = (r: Relation): Relation => ({ ...r, id: String(r.id), from_span_id: String(r.from_span_id), to_span_id: String(r.to_span_id) });
export const stateIn = (d: DocumentState): DocumentState => ({ spans: d.spans.map(spanIn), relations: d.relations.map(relationIn), done: d.done });

/** A card after a change to what it shows. */
function itemOf(item: CardItem, now: DocumentState, name = (id: string) => id): CardItem | null {
  const span = now.spans.find((x) => x.id === name(item.span.id));
  if (!span) return null;
  const relations = item.relations.flatMap(({ relation, other }) => {
    const found = now.relations.find((x) => x.id === name(relation.id));
    return found ? [{ relation: found, other: { ...other, id: name(other.id) } }] : [];
  });
  return { ...item, span, relations };
}

/** Ids are numbers in the API. */
const idOut = (id: string): string | number => (/^\d+$/.test(id) ? Number(id) : id);

/** The annotations of a document as read: `who`: another annotator's; `relations`: the relation layer read with a span layer. */
export const spansKey = (layerId: string, documentId: string, who = "", relations = "") => ["doc-spans", layerId, documentId, who, relations];

/** Nothing to try again: it is there already, or the sentence has suggestions that were not on the page. */
const REFUSED = ["SPAN_EXISTS", "RELATION_EXISTS", "SUGGESTIONS_CHANGED"];

const SETTLED = 1000;

/** The documents and the counts of the layers, read again. A span counts in its own layer and in the relation layers on it. */
export function readAgain(qc: QueryClient, projectId: string) {
  for (const key of [["layers", projectId], ["doc-spans"], ["layer-docs"], ["layer-stats"], ["span-items"], ["span-sentences"], ["agreement"], ["disagreements"]]) void qc.invalidateQueries({ queryKey: key });
}

export class Edits {
  private edits: Edit[] = [];
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private count = 0;
  private busy = false;
  /** Annotations made on this page keep the id they got here: server id → id on the page, and back. */
  private here = new Map<string, string>();
  private there = new Map<string, string>();
  private renamed = new WeakMap<object, object>();
  /** Told of a change that is dropped because the server has it otherwise. */
  onRefused: (error: unknown) => void = () => {};

  constructor(
    private qc: QueryClient,
    readonly user: string | undefined,
    private layer: CodedLayer,
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  all = () => this.edits;
  /** What failed, when the page that would show it has been left. */
  lost = () => {
    const failed = this.edits.filter((e) => e.status === "failed");
    const { id, name, projectId } = this.layer;
    return failed.length && !this.listeners.size ? { key: `unsaved:${id}`, name, count: failed.length, to: routes.layer(projectId, id, failed[0].document) } : null;
  };
  private set(edits: Edit[]) {
    this.edits = edits;
    this.listeners.forEach((fn) => fn());
  }

  /** An id for an annotation the server does not know yet. */
  newId = () => `new-${++this.count}`;

  /* ---------- reading ---------- */

  private name = (id: string) => this.here.get(id) ?? id;
  /** Whether two ids name the same annotation: one read from the server, one of this page. */
  same = (a: string, b: string) => this.name(a) === this.name(b);
  private rename<T extends DocumentSpan | Relation>(x: T): T {
    const ids = "from_span_id" in x ? [x.id, x.from_span_id, x.to_span_id] : [x.id];
    if (!ids.some((id) => this.here.has(id))) return x;
    let out = this.renamed.get(x) as T | undefined;
    if (!out) {
      out = "from_span_id" in x ? { ...x, id: this.name(x.id), from_span_id: this.name(x.from_span_id), to_span_id: this.name(x.to_span_id) } : { ...x, id: this.name(x.id) };
      this.renamed.set(x, out);
    }
    return out;
  }

  /** What the server has, with everything that is not saved yet. Annotations without a change stay the same objects.
   * `relations`: the layer whose relations are in it. */
  view(saved: DocumentState, edits: Edit[], relations: string | undefined, documentId?: string): DocumentState {
    const base = this.here.size ? { ...saved, spans: saved.spans.map((x) => this.rename(x)), relations: saved.relations.map((x) => this.rename(x)) } : saved;
    return edits.filter((e) => (!documentId || e.document === documentId) && (!("layer" in e.change) || e.change.layer === relations)).reduce((state, e) => apply(state, this.layer.kind, e), base);
  }

  /** A card of the whole layer with what is not saved yet; null when its span is being deleted. */
  item(item: CardItem, edits: Edit[], relations: string | undefined): CardItem | null {
    const { span, relations: entries } = item;
    const mine = edits.filter((e) => e.document === item.document.id);
    if (!mine.length && !this.here.size) return item;
    const seen = this.view({ spans: [span], relations: entries.map((x) => x.relation), done: [] }, mine.filter((e) => e.change.type !== "create" && e.change.type !== "relate"), relations);
    return itemOf(item, seen, (id) => this.name(id));
  }

  /* ---------- changing ---------- */

  /** The annotations of the user in a document, with whichever relations: changes go to these. */
  private own(document: string, change?: Change) {
    const relations = change && "layer" in change && this.layer.kind === "span" ? [change.layer] : [];
    return { queryKey: ["doc-spans", this.layer.id, document, "", ...relations], predicate: (q: { state: { data: unknown } }) => q.state.data !== undefined };
  }

  push(document: string, change: Change, at: Edit["at"]) {
    clearTimeout(this.timer);
    // an answer on its way was read before this change
    void this.qc.cancelQueries(this.own(document));
    this.set([...this.edits, { key: ++this.count, document, change, at, status: "waiting" }]);
    void this.send();
  }

  /** Takes a change back that has not left yet; false when it is too late. */
  withdraw(match: (c: Change) => boolean): boolean {
    const found = this.edits.find((e) => e.status !== "sending" && match(e.change));
    if (found) this.set(this.edits.filter((e) => e !== found));
    return !!found;
  }

  retry(keys: number[]) {
    this.set(this.edits.map((e) => (keys.includes(e.key) && e.status === "failed" ? { ...e, status: "waiting", error: undefined } : e)));
    void this.send();
  }

  /** Gives changes up, with what was done to the same annotation after them. */
  discard(keys: number[]) {
    this.drop(keys);
    void this.send();
  }

  private drop(keys: number[]) {
    const gone = new Set(this.edits.filter((e) => keys.includes(e.key)));
    for (const e of this.edits) if (e.status === "waiting" && [...gone].some((g) => g.key < e.key && touched(g).some((id) => touched(e).includes(id)))) gone.add(e);
    this.set(this.edits.filter((e) => !gone.has(e)));
  }

  private held(e: Edit) {
    const ids = touched(e);
    return this.edits.some((f) => f.status === "failed" && f.key < e.key && touched(f).some((id) => ids.includes(id)));
  }

  private async send() {
    if (this.busy) return;
    const next = this.edits.find((e) => e.status === "waiting" && !this.held(e));
    if (!next) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.reload(), SETTLED);
      return;
    }
    this.busy = true;
    // nothing on the page changes with it: no one is told
    const sending: Edit = { ...next, status: "sending" };
    this.edits = this.edits.map((e) => (e === next ? sending : e));
    try {
      const save = await this.request(next);
      void this.qc.cancelQueries(this.own(next.document));
      // a sentence it finished stays finished until the document is read again
      const kept = (d: DocumentState): DocumentState => ({ ...save(d), done: this.view(d, [next], "layer" in next.change ? next.change.layer : undefined).done });
      this.qc.setQueriesData<DocumentState>(this.own(next.document, next.change), (d) => d && kept(d));
      this.qc.setQueriesData<InfiniteData<{ items: CardItem[] }>>({ queryKey: ["span-items", this.layer.id] }, (d) => {
        const changed = (item: CardItem) => (item.document.id === next.document ? itemOf(item, save({ spans: [item.span], relations: item.relations.map((x) => x.relation), done: [] })) : item);
        return d && { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map(changed).filter((x) => x !== null) })) };
      });
      this.set(this.edits.filter((e) => e !== sending));
    } catch (error) {
      if (REFUSED.includes(errorCode(error) ?? "")) {
        this.drop([sending.key]);
        this.onRefused(error);
      } else {
        this.set(this.edits.map((e) => (e === sending ? { ...e, status: "failed", error } : e)));
        const lost = this.lost();
        if (lost) unsavedIn(this.qc).tell(lost);
      }
    }
    this.busy = false;
    void this.send();
  }

  /** Sends a change. Resolves to what it makes of the document as read from the server. */
  private async request({ document, change: c }: Edit): Promise<(d: DocumentState) => DocumentState> {
    const out = (id: string) => idOut(this.there.get(id) ?? id);
    const known = (id: string, real: unknown) => {
      this.here.set(String(real), id);
      this.there.set(id, String(real));
    };
    const spans = `/layers/${this.layer.spanLayer}/spans`;
    // a span over two sentences has no sentence of its own in this answer
    const put = (answer: Span, line: number) => {
      const span = spanIn(answer);
      return (d: DocumentState): DocumentState => {
        const full = { ...span, sentence_index: span.sentence_index ?? line };
        return d.spans.some((x) => x.id === span.id) ? { ...d, spans: replace(d.spans, span.id, () => full) } : { ...d, spans: [...d.spans, full] };
      };
    };
    const patch = async (id: string, body: object, line?: number) => {
      const answer = await api.patch<Span>(`${spans}/${out(id)}`, body);
      return (d: DocumentState): DocumentState => {
        const real = String(answer.id);
        return { ...d, spans: replace(d.spans, real, (x) => ({ ...x, ...spanIn(answer), sentence_index: spanIn(answer).sentence_index ?? line ?? x.sentence_index })) };
      };
    };
    switch (c.type) {
      case "create": {
        const { start_cp, end_cp, label, attrs, note } = c.span;
        const answer = await api.post<Span>(spans, { document_id: document, start_cp, end_cp, label, ...(attrs && Object.keys(attrs).length ? { attrs } : {}), ...(note ? { note } : {}) });
        known(c.span.id, answer.id);
        return put(answer, c.span.sentence_index);
      }
      case "span":
        return patch(c.id, c.body, c.line);
      case "note":
        return patch(c.id, { action: "note", note: c.note });
      case "delete": {
        await api.del(`${spans}/${out(c.id)}`);
        const real = String(out(c.id));
        return (d) => ({ ...d, spans: d.spans.filter((x) => x.id !== real), relations: d.relations.filter((r) => r.from_span_id !== real && r.to_span_id !== real) });
      }
      case "relate": {
        const { from_span_id, to_span_id, label } = c.relation;
        const answer = relationIn(await api.post<Relation>(`/layers/${c.layer}/relations`, { from_span_id: out(from_span_id), to_span_id: out(to_span_id), label }));
        known(c.relation.id, answer.id);
        return (d) => ({ ...d, relations: [...d.relations.filter((r) => r.id !== answer.id), answer] });
      }
      case "relation": {
        const answer = relationIn(await api.patch<Relation>(`/layers/${c.layer}/relations/${out(c.id)}`, c.body));
        return (d) => ({ ...d, relations: replace(d.relations, answer.id, () => answer) });
      }
      case "unrelate": {
        await api.del(`/layers/${c.layer}/relations/${out(c.id)}`);
        const real = String(out(c.id));
        return (d) => ({ ...d, relations: d.relations.filter((r) => r.id !== real) });
      }
      case "finish": {
        const answer = await api.post<SentenceSpans>(`/layers/${this.layer.id}/sentences/${document}/${c.line}/confirm`, { suggestions: c.suggestions.map(out) });
        const saved = new Map<string, DocumentSpan | Relation>((this.layer.kind === "span" ? answer.spans.map(spanIn) : answer.relations.map(relationIn)).map((x) => [x.id, x]));
        const take = <T extends { id: string; status: string }>(x: T): T => (saved.has(x.id) ? { ...x, status: saved.get(x.id)!.status } : x);
        return (d) => ({
          ...d,
          ...(this.layer.kind === "span" ? { spans: d.spans.map(take) } : { relations: d.relations.map(take) }),
        });
      }
    }
  }

  private reload() {
    clearTimeout(this.timer);
    readAgain(this.qc, this.layer.projectId);
  }
}

/** The changes of a layer. Those of every layer that has been open are kept: what is not saved is still there on coming back to it. */
export function useEdits(user: string | undefined, layer: CodedLayer): [Edits, Edit[]] {
  const qc = useQueryClient();
  const { queues } = unsavedIn(qc);
  const key = `${user}:${layer.id}`;
  let edits = queues.get(key) as Edits | undefined;
  if (!edits) queues.set(key, (edits = new Edits(qc, user, layer)));
  return [edits, useSyncExternalStore(edits.subscribe, edits.all)];
}
