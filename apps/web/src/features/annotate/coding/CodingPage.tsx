import { App, Select } from "antd";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { errorText, type DocSentence, type DocumentSpan, type ExcerptInput, type Layer, type Relation, type SpanPatch } from "../../../api";
import type { FlowRelation } from "../../../components/annot/RelationArcs";
import { Empty, ErrorAlert, Skeleton } from "../../../components/common";
import { InsertButton, useExcerpts } from "../../../components/global/excerpts";
import { ReadingText, segmentsOf, useSentences, type ReadingHandle, type TextSelection } from "../../../components/reading";
import { routes } from "../../../components/shell/routes";
import { useCorpus, useMe, useProject } from "../../../lib/data";
import { fmt } from "../../../lib/format";
import { canWriteLayer, useLabelSets } from "../data";
import { effectiveSpanPatch, isSuggested, spanKeyCommand, type SpanCommand } from "../spanModel";
import { controlKey, typingTarget } from "../Stream";
import { Arcs } from "./Arcs";
import { isOwnWork, type CardActions, type CardProps, type Editor } from "./Card";
import { Cards, type Scope } from "./Cards";
import { documentSpansQuery, useAnnotators, useCommonLabels, useDocumentSpans, useLayerDocuments, useLayerStats, useSpanItems } from "./data";
import { useEdits, type Edit } from "./edits";
import { Handles } from "./Handles";
import { barsAt, Hints } from "./Hints";
import { LabelBar, type Anchor } from "./LabelBar";
import { Documents, LabelTree, Todo } from "./Left";
import {
  arcRoom,
  buildRows,
  cardSpans,
  countLabels,
  FIX,
  labelsOf,
  lineNames,
  matches,
  nextSuggested,
  pendingOf,
  relationsBySpan,
  sentenceAt,
  shows,
  sourceOf,
  suggestionsIn,
  textOf,
  withUsed,
  type CardItem,
  type CardRelation,
  type CodingRow,
  type DocumentState,
  type StatusFilter,
} from "./model";
import { PreannotationNote, UnsavedNote } from "./Notes";
import { ReaderHead } from "./ReaderHead";
import { KeepLine, NAMED, sideOf, StripHead, useBars, type Strip } from "./Strips";
import { useDemoAsk } from "./useDemoAsk";
import { usePlace } from "./usePlace";
import { useWide } from "./useWide";
import "./coding.css";

const EMPTY: DocumentState = { spans: [], relations: [], done: [] };
const NO_ROWS: ReadonlyMap<number, CodingRow> = new Map();
const NO_RELATIONS: CardRelation[] = [];
const NO_EDITS: Edit[] = [];

interface Selected {
  document: string;
  span: string;
  relation: string | null;
  editor: Editor;
  /** The text goes to it, once for each such object; not for what was chosen in the text itself. */
  go: object | null;
}

/** What waits for a label: selected text, or a relation drawn to its second span. */
type Draft = { document: string; anchor: Anchor } & ({ kind: "text"; start: number; end: number; /** The browser's own selection is gone. */ drawn: boolean } | { kind: "relation"; from: string; to: string });

interface Props {
  layer: Layer;
  layers: Layer[];
  projectId: string;
  canManage: boolean;
  readOnlyNote: string;
  /** Pre-annotates again: the whole layer, or what failed. */
  onRetry: (body?: object) => void;
}

/** 阅读编码 (contracts/p20.md §2.4–2.8): the documents and labels, the text with its annotations, and their cards. */
export function CodingPage({ layer, layers, projectId, canManage, readOnlyNote, onRetry }: Props) {
  const { message, modal } = App.useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data;
  const role = useProject().data?.role;
  const [demo, askDemo, demoPlace] = useDemoAsk();
  const canInsert = !!useExcerpts()?.canAdd;

  /* ---------- the layers ---------- */
  const kind = layer.kind === "relation" ? "relation" : "span";
  const spanLayer = kind === "relation" ? (layers.find((l) => l.id === layer.base_layer_id) ?? layer) : layer;
  const relationLayers = useMemo(() => layers.filter((l) => l.kind === "relation" && l.base_layer_id === spanLayer.id), [layers, spanLayer.id]);
  /** Undefined: the first; null: none. */
  const [overlay, setOverlay] = useState<string | null>();
  const relationLayer = kind === "relation" ? layer : ((overlay === undefined ? relationLayers[0] : relationLayers.find((l) => l.id === overlay)) ?? null);
  const annotators = useAnnotators(layer, canManage, projectId);
  const { who, everyone } = annotators;

  // a visitor of the demo project has every control, each asks to sign in
  const writes = (l: Layer | null) => !!l && (demo || (!who && canWriteLayer(l, me?.id, role)));
  const canCode = writes(layer);
  const canSpans = writes(spanLayer);
  const canRelations = writes(relationLayer);
  const isMine = (x: DocumentSpan) => demo || spanLayer.mode !== "multi" || x.annotator_id === me?.id;

  /* ---------- the labels ---------- */
  const sets = useLabelSets(projectId);
  const setOf = (l: Layer | null) => sets.data?.find((s) => s.id === l?.label_set_id)?.labels;
  const spanDefs = setOf(spanLayer);
  const relationDefs = setOf(relationLayer);
  const spanLabels = useMemo(() => labelsOf(spanDefs ?? []), [spanDefs]);
  const relationLabels = useMemo(() => labelsOf(relationDefs ?? []), [relationDefs]);
  const commonSpans = useCommonLabels(spanLayer.id, spanLabels.list);
  const commonRelations = useCommonLabels(relationLayer?.id, relationLabels.list);

  /* ---------- the document ---------- */
  const docs = useLayerDocuments(layer.id, who);
  const list = docs.data;
  const place = usePlace((list?.find((d) => d.pending > 0) ?? list?.[0])?.document_id ?? null);
  const docId = place.document;
  const doc = list?.find((d) => d.document_id === docId);
  const outside = !!list && !!docId && !doc;
  const corpus = useCorpus(layer.corpus_id);
  const sentences = useSentences(layer.corpus_id, docId ?? "", place.segment, !!docId && !outside);
  const items = sentences.data?.items;
  const total = sentences.data?.total ?? doc?.sentences ?? null;
  const following = segmentsOf(total ?? 0).find((x) => x.from > place.segment);

  const busy = layer.status === "preannotating" || layer.status === "created";
  const [edits, queue] = useEdits(me?.id, { id: layer.id, name: layer.name, kind, spanLayer: spanLayer.id, projectId });
  // while the relations of another layer are read the spans are those on the page
  const saved = useDocumentSpans(layer.id, outside ? null : docId, who, kind === "span" ? relationLayer?.id : undefined, busy && !queue.length);
  const state = useMemo(() => (saved.data && docId ? (who ? saved.data : edits.view(saved.data, queue, relationLayer?.id, docId)) : null), [saved.data, docId, who, edits, queue, relationLayer?.id]);
  const now = state ?? EMPTY;
  const done = useMemo(() => new Set(now.done), [now.done]);
  const spanById = useMemo(() => new Map(now.spans.map((x) => [x.id, x])), [now.spans]);

  useEffect(() => {
    edits.onRefused = (error) => void message.info(errorText(error));
  }, [edits, message]);

  /* ---------- what is shown ---------- */
  const [suggestionsOn, setSuggestions] = useState(true);
  const suggested = (l: Layer | null) => !!l && (l.source_model !== "human" || l.progress.suggested > 0);
  const hasSuggestions = suggested(layer) || suggested(relationLayer) || now.spans.some((x) => x.model_label !== null);
  const suggestions = suggestionsOn || !hasSuggestions;
  const [translationOn, setTranslation] = useState(true);
  const parallel = !!corpus.data?.parallel;
  const [scope, setScopeTo] = useState<Scope>("doc");
  const [label, setLabelTo] = useState<string | null>(null);
  const [statusFilter, setStatusTo] = useState<StatusFilter>("all");

  const [chosen, setSelected] = useState<Selected | null>(null);
  const selected = chosen && chosen.document === docId && spanById.has(chosen.span) ? chosen : null;
  const span = selected ? spanById.get(selected.span)! : null;
  const relation = selected?.relation ? (now.relations.find((r) => r.id === selected.relation) ?? null) : null;
  const [drafted, setDraft] = useState<Draft | null>(null);
  const draft = drafted?.document === docId ? drafted : null;
  const [linked, setLink] = useState<{ document: string; from: string } | null>(null);
  const link = linked && linked.document === docId && spanById.has(linked.from) ? linked : null;
  const [listOpen, setListOpen] = useState(false);
  const [drag, setDrag] = useState<{ id: string; start: number; end: number } | null>(null);

  // another choice of what is listed begins without a selection: it might not be in the list
  const afresh =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setSelected(null);
    };
  const setScope = afresh(setScopeTo);
  const setLabel = afresh(setLabelTo);
  const setStatus = afresh(setStatusTo);

  /* ---------- counts ---------- */
  const codeLabels = kind === "relation" ? relationLabels : spanLabels;
  const coded: { label: string; status: DocumentSpan["status"] }[] = kind === "relation" ? now.relations : now.spans;
  const stats = useLayerStats(layer.id, who);
  const counts = useMemo(
    () => (scope === "doc" ? countLabels(coded, suggestions) : new Map((stats.data?.labels ?? []).map((l) => [l.label, suggestions ? l.count : l.confirmed + l.modified]))),
    [scope, coded, suggestions, stats.data],
  );
  const tree = useMemo(() => withUsed(codeLabels, counts.keys()), [codeLabels, counts]);
  const toReview = useMemo(() => {
    if (!hasSuggestions || !suggestions) return null;
    if (scope === "doc") return coded.filter((x) => isSuggested(x) && (!label || x.label === label)).length;
    return (stats.data?.labels ?? []).filter((l) => !label || l.label === label).reduce((n, l) => n + l.count - l.confirmed - l.modified, 0);
  }, [hasSuggestions, suggestions, scope, coded, label, stats.data]);

  /* ---------- the text ---------- */
  const reading = useRef<ReadingHandle>(null);
  const reader = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const shownSpans = useMemo(() => {
    const shown = now.spans.filter((x) => shows(x, suggestions) || x.id === selected?.span);
    return drag ? shown.map((x) => (x.id === drag.id ? { ...x, start_cp: drag.start, end_cp: drag.end } : x)) : shown;
  }, [now.spans, suggestions, selected?.span, drag]);
  const shownById = useMemo(() => new Map(shownSpans.map((x) => [x.id, x])), [shownSpans]);
  const flow = useMemo(
    () =>
      now.relations
        .filter((r) => (shows(r, suggestions) || r.id === selected?.relation) && shownById.has(r.from_span_id) && shownById.has(r.to_span_id))
        .map((r): FlowRelation => ({ id: r.id, from: r.from_span_id, to: r.to_span_id, label: relationLabels.name(r.label), status: r.status })),
    [now.relations, suggestions, selected?.relation, shownById, relationLabels],
  );
  const room = useMemo(() => arcRoom(flow, shownById), [flow, shownById]);
  const pending = useMemo(() => pendingOf(now, kind), [now, kind]);
  const failed = useMemo(() => queue.filter((e) => e.status === "failed"), [queue]);
  const failedLines = useMemo(() => new Set(failed.flatMap((e) => (e.document === docId && "line" in e.at ? [e.at.line] : []))), [failed, docId]);
  const marked = draft?.kind === "text" && draft.drawn ? draft : null;
  const before = useRef<{ of: DocSentence[] | undefined; rows: ReadonlyMap<number, CodingRow> }>({ of: undefined, rows: NO_ROWS });
  const rows = useMemo(() => {
    if (!items) return NO_ROWS;
    const rows = buildRows(
      { sentences: items, spans: shownSpans, color: spanLabels.color, selected: selected?.span ?? null, draft: marked && { start: marked.start, end: marked.end }, done, pending, failed: failedLines, space: room.space },
      before.current.of === items ? before.current.rows : NO_ROWS,
    );
    before.current = { of: items, rows };
    return rows;
  }, [items, shownSpans, spanLabels, selected?.span, marked, done, pending, failedLines, room.space]);

  // a column of bars for each label used in the document
  const strips = useMemo(() => {
    const used = new Set(now.spans.filter((x) => shows(x, suggestions)).map((x) => x.label));
    return withUsed(spanLabels, used).list.flatMap((l, i): Strip[] => (used.has(l.value) ? [{ label: l.value, name: l.name, color: l.color, slot: `x${i}` }] : []));
  }, [now.spans, suggestions, spanLabels]);
  const slots = useRef(new Map<string, string>());
  slots.current = new Map(strips.map((s) => [s.label, s.slot]));
  const Side = useMemo(() => sideOf(canCode, (value) => slots.current.get(value) ?? "x"), [canCode]);
  const text = `${docId}:${place.segment}`;
  useBars(reading, text, rows);

  /* ---------- the cards ---------- */
  const relationsOf = useMemo(
    () => relationsBySpan(now, (r) => r.id === selected?.relation || (kind === "relation" ? matches(r, label, statusFilter, suggestions) : shows(r, suggestions))),
    [now, selected?.relation, kind, label, statusFilter, suggestions],
  );
  const title = doc?.title ?? "";
  const itemOf = useCallback(
    (x: DocumentSpan): CardItem => {
      const inside = !!items?.length && x.end_cp > items[0].start_cp && x.end_cp <= items[items.length - 1].end_cp;
      const endIndex = inside ? Math.max(x.sentence_index, sentenceAt(items, x.end_cp - 1).idx) : x.sentence_index;
      return { span: x, endIndex, relations: relationsOf.get(x.id) ?? NO_RELATIONS, document: { id: x.document_id, title } };
    },
    [items, relationsOf, title],
  );
  const filter = { label, status: statusFilter, suggestions };
  const listed = useMemo(() => cardSpans(now, kind, { label, status: statusFilter, suggestions, selected: null }).length, [now, kind, label, statusFilter, suggestions]);
  const layerItems = useSpanItems(layer.id, who, kind === "span" ? relationLayer?.id : undefined, filter, scope === "layer");
  const selectedId = selected?.span ?? null;
  const cards = useMemo(() => {
    if (scope === "doc") return state && cardSpans(state, kind, { label, status: statusFilter, suggestions, selected: selectedId }).map(itemOf);
    if (!layerItems.data) return null;
    const read = layerItems.data.pages.flatMap((p) => p.items).flatMap((item) => {
      const seen = who ? item : edits.item(item, queue, relationLayer?.id);
      if (!seen) return [];
      const here = seen.document.id === docId ? spanById.get(seen.span.id) : undefined;
      return [here ? itemOf(here) : seen];
    });
    // not read yet, or not one of the list: it comes first
    const extra = selectedId && !read.some((x) => x.span.id === selectedId) ? spanById.get(selectedId) : undefined;
    return extra ? [itemOf(extra), ...read] : read;
  }, [scope, state, kind, label, statusFilter, suggestions, selectedId, itemOf, layerItems.data, who, edits, queue, relationLayer?.id, docId, spanById]);
  const cardTotal = scope === "doc" ? (state ? listed : null) : (layerItems.data?.pages[0].total ?? null);

  /* ---------- changing ---------- */
  const sentenceOf = (cp: number) => sentenceAt(items!, cp);
  const crosses = (start: number, end: number) => !!items?.length && sentenceOf(start) !== sentenceOf(end - 1);
  const crossing = (id: string) => {
    const x = spanById.get(id);
    return !!x && crosses(x.start_cp, x.end_cp);
  };
  const byHand = () => ({ source: `human:${me?.id}`, model_label: null, revision: 1, status: "confirmed" as const });
  const owner = (l: Layer) => (l.mode === "multi" ? (me?.id ?? null) : l.created_by);

  const addSpan = (start: number, end: number, value: string): DocumentSpan => {
    const line = sentenceOf(start).idx;
    const made: DocumentSpan = {
      ...byHand(),
      id: edits.newId(),
      document_id: docId!,
      sentence_index: line,
      start_cp: start,
      end_cp: end,
      text: textOf(items!, start, end),
      label: value,
      attrs: {},
      note: null,
      model_attrs: null,
      annotator_id: owner(spanLayer),
      updated_at: new Date().toISOString(),
    };
    edits.push(docId!, { type: "create", span: made, crosses: crosses(start, end) }, { span: made.id });
    return made;
  };
  const patchSpan = ({ span: x, document: of }: CardItem, request: SpanPatch) => {
    const body = effectiveSpanPatch(x, request);
    if (!body) return;
    const { start_cp: start, end_cp: end } = body;
    const moved = start !== undefined && end !== undefined ? { text: textOf(items!, start, end), line: sentenceOf(start).idx } : {};
    edits.push(of.id, { type: "span", id: x.id, body, ...moved, crosses: of.id === docId && crosses(start ?? x.start_cp, end ?? x.end_cp) }, { span: x.id });
  };
  const patchRelation = (item: CardItem, r: Relation, body: { action: "confirm" | "modify" | "reject"; label?: string }) =>
    edits.push(item.document.id, { type: "relation", id: r.id, body, layer: relationLayer!.id, crosses: item.document.id === docId && crossing(r.from_span_id) }, { span: item.span.id });

  /** Selects a card; one of another document opens that. Where relations are coded its first one to review comes with it. */
  const select = (item: CardItem, relation?: string | null, editor: Editor = null, inText = false) => {
    const own = item.relations.map((x) => x.relation);
    const first = kind === "relation" && relation === undefined ? ((own.find(isSuggested) ?? own[0])?.id ?? null) : (relation ?? null);
    setSelected({ document: item.document.id, span: item.span.id, relation: first, editor, go: inText ? null : {} });
    setDraft(null);
    setListOpen(false);
    const line = item.span.sentence_index;
    const here = item.document.id === docId && !!items && line >= place.segment && line < place.segment + items.length;
    if (here) place.setCurrent(line);
    else place.open(item.document.id, { s: line });
  };
  const selectId = (id: string, relation?: string | null, inText = false) => {
    const x = spanById.get(id);
    if (x) select(itemOf(x), relation, null, inText);
  };
  /** The keys of the page, Page Down among them, work again after an input has closed. */
  const backToText = () =>
    void setTimeout(() => {
      if (document.activeElement === document.body) reading.current?.scroller.focus({ preventScroll: true });
    });

  /** On to the next suggestion of the list: a span's, or a relation's. */
  const advance = (item: CardItem, relation?: string) => {
    const all = (cards ?? []).flatMap((card) =>
      relation ? card.relations.flatMap(({ relation: r }) => (r.from_span_id === card.span.id ? [{ id: r.id, status: r.status, card }] : [])) : [{ id: card.span.id, status: card.span.status, card }],
    );
    const next = nextSuggested(all, relation ?? item.span.id);
    if (next) select(next.card, relation && next.id);
    return !!next;
  };

  const relationIn = (item: CardItem, id: string | undefined) => item.relations.find((x) => x.relation.id === id)?.relation;
  const answer = (item: CardItem, id: string | undefined, action: "confirm" | "reject") => {
    if (demo) return askDemo();
    const r = relationIn(item, id);
    const x = r ?? item.span;
    if (x.status === (action === "confirm" ? "confirmed" : "rejected")) return;
    if (r) patchRelation(item, r, { action });
    else patchSpan(item, { action });
    if (!isSuggested(x) || !advance(item, r?.id)) select(item, r?.id ?? null);
  };
  const relabel = (item: CardItem, value: string, id?: string) => {
    if (demo) return askDemo();
    const r = relationIn(item, id);
    if (!r) patchSpan(item, { action: "modify", label: value });
    else if (r.label !== value || r.status === "rejected") patchRelation(item, r, { action: "modify", label: value });
    else if (isSuggested(r)) patchRelation(item, r, { action: "confirm" });
    select(item, r?.id ?? (kind === "relation" ? undefined : null));
  };

  const taken = (what: string, undo: () => void) =>
    void message.success({
      key: "coding",
      duration: 5,
      content: (
        <span className="ins-done">
          {what}
          <button
            className="ins-undo"
            type="button"
            onClick={() => {
              message.destroy("coding");
              undo();
            }}
          >
            撤销
          </button>
        </span>
      ),
    });
  const removeRelation = (item: CardItem, r: Relation) => {
    const of = { layer: relationLayer!.id };
    const at = { span: item.span.id };
    edits.push(item.document.id, { type: "unrelate", id: r.id, ...of }, at);
    if (selected?.relation === r.id) setSelected({ ...selected, relation: null });
    taken("已删除关系", () => {
      if (!edits.withdraw((c) => c.type === "unrelate" && c.id === r.id)) edits.push(item.document.id, { type: "relate", relation: { ...r, ...byHand(), id: edits.newId() }, ...of }, at);
    });
  };
  const removeSpan = async (item: CardItem) => {
    const x = item.span;
    const of = item.document.id;
    const ends = (r: Relation) => edits.same(r.from_span_id, x.id) || edits.same(r.to_span_id, x.id);
    // those of every relation layer go with it, not only of the one shown
    let n = now.relations.filter(ends).length;
    try {
      for (const l of relationLayers) if (l.id !== relationLayer?.id || saved.isPlaceholderData) n += (await qc.fetchQuery(documentSpansQuery(spanLayer.id, of, undefined, l.id))).relations.filter(ends).length;
    } catch (e) {
      return void message.error(errorText(e));
    }
    const remove = () => {
      edits.push(of, { type: "delete", id: x.id }, { span: x.id });
      setSelected(null);
    };
    if (n > 0) return void modal.confirm({ title: "删除这个片段？", content: `一并删除 ${fmt(n)} 条关系。`, okText: "删除", okButtonProps: { danger: true }, cancelText: "取消", onOk: remove });
    remove();
    taken("已删除", () => {
      if (edits.withdraw((c) => c.type === "delete" && c.id === x.id)) return;
      const again = { ...x, ...byHand(), id: edits.newId() };
      edits.push(of, { type: "create", span: again }, { span: again.id });
    });
  };

  /* ---------- labelling ---------- */
  const visible = (top: number, bottom: number, left: number) => {
    const view = reading.current?.scroller.getBoundingClientRect();
    return view && bottom > view.top && top < view.bottom ? { top: Math.max(top, view.top), bottom: Math.min(bottom, view.bottom), left, column: view } : null;
  };
  const onSelectText = ({ start, end, rect, top }: TextSelection) => {
    if ((!canSpans && !canInsert) || !docId || !state) return;
    // it goes with the text: kept from the corner of the text, not of the screen
    const box = () => reader.current?.querySelector(".rd-text")?.getBoundingClientRect();
    const origin = box();
    if (!origin) return;
    const from = { top: top - origin.top, bottom: rect.bottom - origin.top, left: rect.left - origin.left };
    setSelected(null);
    setLink(null);
    setListOpen(false);
    place.setCurrent(sentenceOf(start).idx);
    setDraft({
      document: docId,
      kind: "text",
      start,
      end,
      drawn: false,
      anchor: () => {
        const at = box();
        return at ? visible(at.top + from.top, at.top + from.bottom, at.left + from.left) : null;
      },
    });
  };
  const atMark = (id: string): Anchor => () => {
    const parts = [...(reader.current?.querySelectorAll(`[data-mark="${CSS.escape(id)}"]`) ?? [])].flatMap((el) => [...el.getClientRects()]);
    const last = parts[parts.length - 1];
    return last ? visible(parts[0].top, last.bottom, last.left) : null;
  };
  const atCard = (id: string): Anchor => () => root.current?.querySelector(`[data-card="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? null;
  const linkTo = (from: string, to: string, anchor: Anchor) => {
    if (from === to || !docId) return;
    setLink(null);
    if (demo) return askDemo();
    setDraft({ document: docId, kind: "relation", from, to, anchor });
    setListOpen(false);
  };
  const startLink = (item: CardItem) => {
    if (demo) return askDemo();
    if (!canRelations || item.document.id !== docId) return;
    setDraft(null);
    setLink({ document: docId, from: item.span.id });
  };
  const dropDraft = () => {
    setDraft(null);
    setListOpen(false);
    document.getSelection()?.removeAllRanges();
    backToText();
  };
  const give = (value: string) => {
    if (!draft || !docId) return;
    if (demo) return askDemo();
    dropDraft();
    const at = { document: docId, editor: null, go: null };
    if (draft.kind === "relation") {
      const same = now.relations.find((r) => r.from_span_id === draft.from && r.to_span_id === draft.to && r.label === value && r.status !== "rejected");
      if (same) {
        message.info("已有相同的关系");
        return selectId(draft.from, same.id, true);
      }
      const made: Relation = { ...byHand(), id: edits.newId(), from_span_id: draft.from, to_span_id: draft.to, label: value, annotator_id: owner(relationLayer!) };
      edits.push(docId, { type: "relate", relation: made, layer: relationLayer!.id, crosses: crossing(draft.from) }, { span: draft.from });
      return setSelected({ ...at, span: draft.from, relation: made.id });
    }
    const same = now.spans.find((x) => x.start_cp === draft.start && x.end_cp === draft.end && x.label === value && x.status !== "rejected" && isMine(x));
    if (same) {
      message.info("已有相同范围与标签的片段");
      return selectId(same.id, undefined, true);
    }
    setSelected({ ...at, span: addSpan(draft.start, draft.end, value).id, relation: null });
  };
  const openList = (open: boolean) => {
    setListOpen(open);
    // the browser's selection goes to the filter of the list
    if (open) setDraft((d) => (d?.kind === "text" ? { ...d, drawn: true } : d));
    else backToText();
  };

  /* ---------- sentences ---------- */
  const goTo = (idx: number) => {
    if (!docId) return;
    setSelected(null);
    setDraft(null);
    if (items && idx >= place.segment && idx < place.segment + items.length) {
      place.setCurrent(idx);
      reading.current?.reveal({ line: idx });
    } else place.open(docId, { s: idx });
  };
  const here = () => place.current?.from ?? reading.current?.inView() ?? null;
  const nextDocument = () => {
    const at = list?.findIndex((d) => d.document_id === docId) ?? -1;
    return [...(list ?? []).slice(at + 1), ...(list ?? []).slice(0, Math.max(0, at))].find((d) => d.pending > 0) ?? null;
  };
  const openNext = () => {
    const next = nextDocument();
    if (next) place.open(next.document_id);
    else message.info("没有待办的文档了");
  };
  const move = (delta: 1 | -1) => {
    const at = here();
    if (at === null || total === null) return;
    if (!place.current) goTo(at);
    else if (at + delta >= total) openNext();
    else goTo(Math.max(0, at + delta));
  };
  const finish = (idx: number, then?: () => void) => {
    if (demo) return askDemo();
    // what is accepted is what was there to be seen: nothing before the annotations have been read
    if (!canCode || !docId || !items?.[idx - place.segment] || !state) return;
    const accepted = suggestionsIn(state, kind, idx);
    const stuck = failed.filter((e) => e.document === docId && "line" in e.at && e.at.line === idx);
    const n = accepted.length;
    const run = () => {
      edits.push(docId, { type: "finish", line: idx, suggestions: accepted }, { line: idx });
      then?.();
    };
    if (stuck.length) edits.retry(stuck.map((e) => e.key));
    else if (n > 0 && !suggestions)
      return void modal.confirm({
        title: `这一句还有 ${fmt(n)} 条没有显示的模型建议，完成会全部采纳`,
        okText: "采纳并完成",
        cancelText: "显示建议",
        onOk: run,
        onCancel: () => setSuggestions(true),
      });
    else if (n > 0 || !done.has(idx)) return run();
    then?.();
  };
  const finishAndGoOn = () => {
    const at = here();
    if (at === null || total === null) return;
    finish(at, () => {
      for (let d = 1; d < total; d++) if (!done.has((at + d) % total)) return goTo((at + d) % total);
      place.setCurrent(at);
    });
  };

  /* ---------- the controls of the cards ---------- */
  const docked = useWide(root);
  const [over, setOver] = useState(false);
  const act: CardActions = {
    select: (item, relation, editor) => {
      if (demo && editor) return askDemo();
      if (!link) return select(item, relation, editor);
      if (item.document.id === docId) linkTo(link.from, item.span.id, atCard(item.span.id));
      else message.info("只能连到同一篇文档中的片段");
    },
    edit: (editor) => {
      if (editor && demo) return askDemo();
      setSelected((s) => s && { ...s, editor });
      if (!editor) backToText();
    },
    accept: (item, relation) => answer(item, relation, "confirm"),
    reject: (item, relation) => answer(item, relation, "reject"),
    relabel,
    attrs: (item, attrs) => (demo ? askDemo() : patchSpan(item, { action: "modify", attrs })),
    note: (item, note) => (demo ? askDemo() : edits.push(item.document.id, { type: "note", id: item.span.id, note: note || null }, { span: item.span.id })),
    link: startLink,
    remove: (item, relation) => {
      if (demo) return askDemo();
      const r = relationIn(item, relation);
      if (r) removeRelation(item, r);
      else void removeSpan(item);
    },
    follow: (item, other) => {
      const entry = item.relations.find((x) => x.other.id === other);
      if (item.document.id === docId) return selectId(other, kind === "relation" ? entry?.relation.id : null);
      if (!entry) return;
      setSelected({ document: item.document.id, span: other, relation: null, editor: null, go: {} });
      place.open(item.document.id, { s: entry.other.sentence_index });
    },
    retry: (keys) => edits.retry(keys),
    discard: (keys) => edits.discard(keys),
  };
  // one object for good: a card is drawn again for its own changes only
  const acts = useRef(act);
  acts.current = act;
  const [steady] = useState(() => Object.fromEntries(Object.keys(act).map((k) => [k, (...args: never[]) => (acts.current[k as keyof CardActions] as (...a: never[]) => void)(...args)])) as unknown as CardActions);

  /** The whole sentences around a passage, to insert; its source ends with `parts`. */
  const passage = (start: number, end: number, parts: (string | null | undefined)[]): ExcerptInput | null => {
    if (!items?.length || !doc || start < items[0].start_cp || end > items[items.length - 1].end_cp) return null;
    const [a, b] = [sentenceOf(start), sentenceOf(end - 1)];
    return {
      kind: "text",
      ref: { layer_id: layer.id, document_id: doc.document_id, sentence_index: a.idx, start_cp: a.start_cp, end_cp: b.end_cp },
      text: textOf(items, a.start_cp, b.end_cp),
      source: sourceOf([doc.title, lineNames(a.idx, b.idx), ...parts]),
    };
  };
  const fix = span?.attrs?.[FIX];
  const ofCard = span && passage(span.start_cp, span.end_cp, [spanLabels.name(span.label), fix ? `${span.text} → ${fix}` : span.text]);
  const insert = useMemo(() => ofCard, [JSON.stringify(ofCard)]); // eslint-disable-line react-hooks/exhaustive-deps
  const failedAt = useMemo(() => {
    const out = new Map<string, Edit[]>();
    for (const e of failed) if ("span" in e.at) out.set(e.at.span, [...(out.get(e.at.span) ?? []), e]);
    return out;
  }, [failed]);
  const card = (item: CardItem): Omit<CardProps, "item"> => {
    const on = selectedId === item.span.id;
    return {
      selected: on,
      relation: on ? selected!.relation : null,
      editor: on ? selected!.editor : null,
      labels: spanLabels,
      relationLabels,
      relational: kind === "relation",
      titled: scope === "layer",
      annotator: everyone && item.span.annotator_id ? annotators.name(item.span.annotator_id) : null,
      canSpan: canSpans && isMine(item.span),
      canRelation: canRelations,
      canLink: canRelations,
      failed: failedAt.get(item.span.id) ?? NO_EDITS,
      insert: on ? insert : null,
      act: steady,
    };
  };

  /* ---------- the pointer in the text ---------- */
  const onMark = (id: string, e: React.MouseEvent) => {
    if (id === "draft") return;
    if (link) linkTo(link.from, id, atMark(id));
    else if (e.shiftKey && selected && canRelations) linkTo(selected.span, id, atMark(id));
    else selectId(id, undefined, true);
  };
  const onCurrent = (idx: number) => {
    setSelected(null);
    setDraft(null);
    setLink(null);
    place.setCurrent(idx);
  };
  const pointer = useRef({ onMark, onCurrent, onSelectText });
  pointer.current = { onMark, onCurrent, onSelectText };
  const [handlers] = useState(() => ({
    onMark: (id: string, e: React.MouseEvent) => pointer.current.onMark(id, e),
    onCurrent: (idx: number) => pointer.current.onCurrent(idx),
    onSelectText: (s: TextSelection) => pointer.current.onSelectText(s),
  }));
  const onReaderClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const tick = el.closest<HTMLElement>("[data-tick]");
    if (tick) {
      place.setCurrent(Number(tick.dataset.tick));
      return finish(Number(tick.dataset.tick));
    }
    const bar = el.closest<HTMLElement>("[data-bar]");
    if (!bar) return;
    // of several on one line each click takes the next
    const bars = barsAt(bar, e.clientY);
    const at = bars.findIndex((b) => b.dataset.bar === selectedId);
    const id = (bars.length > 1 ? bars[(at + 1) % bars.length] : bar).dataset.bar!;
    if (link) return linkTo(link.from, id, atMark(id));
    setOver(true);
    selectId(id, undefined, true);
  };
  const onDown = (e: React.MouseEvent) => {
    const el = e.target as Element;
    // Shift + click extends the browser's selection; here it links
    if (e.shiftKey && selected && el.closest("[data-mark]")) e.preventDefault();
    if (draft && e.button === 0 && !el.closest(".cd-bar-labels, .cd-pop")) {
      setDraft(null);
      setListOpen(false);
      if (!el.closest(".rd")) document.getSelection()?.removeAllRanges();
    }
  };

  /* ---------- keys ---------- */
  const editableSpan = !!span && canSpans && isMine(span);
  const run = (cmd: SpanCommand) => {
    const item = span && itemOf(span);
    const onRelation = item && relation ? relation.id : undefined;
    const x = relation ?? span;
    const canChange = relation ? canRelations : editableSpan;
    switch (cmd.type) {
      case "sentence":
        return move(cmd.delta);
      case "card": {
        if (!cards?.length) return;
        const at = cards.findIndex((c) => c.span.id === selectedId);
        if (at >= 0) return void (cards[at + cmd.delta] && select(cards[at + cmd.delta]));
        // from the sentence being read
        const line = here() ?? 0;
        const after = cards.findIndex((c) => c.document.id === docId && c.span.sentence_index >= line);
        return select(cards[after < 0 ? cards.length - 1 : cmd.delta > 0 ? after : Math.max(0, after - 1)]);
      }
      case "confirm": {
        if (item && x) {
          if (!canChange) return;
          if (x.status === "suggested" || x.status === "rejected") return answer(item, onRelation, "confirm");
          return void advance(item, onRelation);
        }
        const line = here() ?? 0;
        const open = (cards ?? []).filter((c) => c.document.id === docId && (kind === "relation" ? c.relations.some((r) => isSuggested(r.relation)) : isSuggested(c.span)));
        const first = open.find((c) => c.span.sentence_index >= line) ?? open[0];
        return first && select(first);
      }
      case "reject":
        if (!item || !x || !canChange) return;
        return isOwnWork(x) ? act.remove(item, onRelation) : answer(item, onRelation, "reject");
      case "label":
        if (draft) return give(cmd.label);
        return item && canChange ? relabel(item, cmd.label, onRelation) : undefined;
      case "write":
        setOver(true);
        return act.edit(spanLabels.fixes || fix !== undefined ? "fix" : "note");
      case "labels":
        if (draft) return canSpans || draft.kind === "relation" ? openList(true) : undefined;
        if (!item || !canChange) return;
        setOver(true);
        return act.edit(onRelation ? `rel:${onRelation}` : "label");
      case "relation":
        if (!item) return;
        setOver(true);
        return startLink(item);
      case "confirmSentence":
        return finishAndGoOn();
      case "cancel":
        // 登录后可标注 closes by itself, before anything of the page
        if (demo && document.querySelector(".demo-pop:not(.ant-popover-hidden)")) return;
        if (draft) return dropDraft();
        if (link) return setLink(null);
        if (selected) return setSelected(null);
        return setOver(false);
    }
  };
  const keyed = useRef({ run, labels: spanLabels.defs, relations: false, writing: false });
  const forRelation = draft ? draft.kind === "relation" : !!relation;
  keyed.current = {
    run,
    labels: forRelation ? relationLabels.defs : draft && !canSpans ? [] : spanLabels.defs,
    relations: canRelations,
    writing: editableSpan && !draft,
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingTarget(e.target) || controlKey(e)) return;
      const { run, labels, relations, writing } = keyed.current;
      // Tab is the browser's again outside the columns of the page
      const inside = e.target === document.body || !!root.current?.contains(e.target as Node);
      const cmd = spanKeyCommand(e, { labels, relations, writing: writing && inside });
      if (!cmd) return;
      e.preventDefault();
      run(cmd);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // the text follows a card
  const go = selected?.go;
  const ready = !!items && !!state;
  // another annotator's annotations are waited for with the text where it is
  const onScreen = useRef("");
  useEffect(() => {
    if (ready) onScreen.current = text;
  }, [ready, text]);
  useLayoutEffect(() => {
    if (go && ready && selectedId) reading.current?.reveal({ mark: selectedId });
  }, [go, ready, text]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the page ---------- */
  const at = list?.findIndex((d) => d.document_id === docId) ?? -1;
  const neighbour = (i: number) => {
    const d = at < 0 ? undefined : list?.[i];
    return d ? { title: d.title, open: () => place.open(d.document_id) } : null;
  };
  const left = state && total !== null ? Math.max(0, total - now.done.length) : null;
  const shownDocs = useMemo(() => (left === null ? list : list?.map((d) => (d.document_id === docId ? { ...d, done: now.done.length, pending: left } : d))), [list, docId, left, now.done.length]);
  const fault = sentences.error && !items ? sentences : saved.error && !saved.data ? saved : null;
  let body: ReactNode;
  if (docs.error && !list) body = <Empty icon="folderopen" text="文档没有读到" />;
  else if (list && !list.length) body = <Empty icon="folderopen" text="该层没有文档" />;
  else if (outside) body = <Empty icon="filetext" text="这篇文档不在该层的范围内" />;
  else if (fault)
    body = (
      <div className="cd-fault">
        <ErrorAlert error={fault.error}>
          <button type="button" className="btn xs" onClick={() => void fault.refetch()}>
            重试
          </button>
        </ErrorAlert>
      </div>
    );
  else if (!items || (!state && onScreen.current !== text) || !corpus.data || sets.isPending) body = <Skeleton rows={12} />;
  else if (!items.length) body = <Empty icon="filetext" text="没有句子" />;
  else
    body = (
      <ReadingText
        key={text}
        ref={reading}
        sentences={items}
        language={corpus.data.language}
        target={place.target}
        current={place.current}
        translation={parallel && translationOn ? "below" : undefined}
        head={strips.length > 0 && <StripHead strips={strips} />}
        foot={
          following && (
            <div className="cd-following">
              <button type="button" className="btn s" onClick={() => place.open(docId!, { from: following.from })}>
                下一段
              </button>
            </div>
          )
        }
        rows={rows}
        Side={Side}
        {...handlers}
      >
        <Arcs
          relations={flow}
          spans={shownById}
          level={room.level}
          first={place.segment}
          drawn={rows}
          selected={selected}
          onSelect={(r) => {
            setOver(true);
            selectId(r.from, r.id, true);
          }}
        />
        {span && editableSpan && !draft && (
          <Handles
            text={reading}
            sentences={items}
            span={{ id: span.id, start: drag?.start ?? span.start_cp, end: drag?.end ?? span.end_cp }}
            drawn={rows}
            onDrag={(ends) => setDrag(ends && { id: span.id, ...ends })}
            onSave={({ start, end }) => (demo ? askDemo() : patchSpan(itemOf(span), { action: "modify", start_cp: start, end_cp: end }))}
          />
        )}
      </ReadingText>
    );

  // where the columns of bars are: 8 px from the right, the last label nearest
  const columns: Record<string, string | number> = { "--n": strips.length, "--digits": fmt(total ?? 0).length };
  strips.forEach((s, i) => (columns[`--${s.slot}`] = `calc(8px + ${strips.length - 1 - i} * var(--strip) + (var(--strip) - 4px) / 2)`));
  const offered = draft?.kind === "relation" ? { name: "关系标签", common: commonRelations, all: relationLabels.list } : { name: "标签", common: canSpans ? commonSpans : null, all: spanLabels.list };
  const ofDraft = draft?.kind === "text" && canInsert ? passage(draft.start, draft.end, [layer.name, textOf(items!, draft.start, draft.end)]) : null;

  return (
    <div className={`cd${docked ? "" : " over"}`} ref={root} onMouseDownCapture={onDown}>
      <div className="cd-left">
        <Documents docs={shownDocs} current={docId} todo={left} onDocument={(id) => id !== docId && place.open(id)} error={docs.error} onRetry={() => void docs.refetch()}>
          {docId && left !== null && !outside ? (
            <Todo key={docId} corpusId={layer.corpus_id} documentId={docId} total={total!} done={done} current={place.current?.from ?? null} onLine={goTo} onNext={nextDocument() ? openNext : null} />
          ) : outside || !docId ? null : (
            <Skeleton rows={6} />
          )}
        </Documents>
        <LabelTree
          labels={tree}
          counts={counts}
          scope={scope}
          onScope={setScope}
          label={label}
          onLabel={setLabel}
          ready={!!sets.data && (scope === "doc" || !!stats.data)}
          error={sets.error ?? (scope === "layer" ? stats.error : null)}
          onRetry={() => void (sets.error ? sets.refetch() : stats.refetch())}
        />
      </div>
      <section className="cd-pane cd-reader" aria-label="阅读">
        <ReaderHead
          title={doc?.title ?? null}
          corpus={layer.corpus_name}
          sentences={outside ? null : total}
          layer={layer}
          layers={layers.filter((l) => (l.kind === "span" || l.kind === "relation") && !l.meta?.sample)}
          onLayer={(l) => void navigate(l.corpus_id === layer.corpus_id && docId ? routes.layer(projectId, l.id, docId, { s: here() ?? undefined }) : routes.layer(projectId, l.id))}
          relationLayers={kind === "span" ? relationLayers : []}
          relationLayer={relationLayer}
          onRelationLayer={setOverlay}
          suggestions={hasSuggestions ? suggestionsOn : null}
          onSuggestions={(on) => {
            setSuggestions(on);
            if (on) return;
            if (statusFilter === "suggested") setStatusTo("all");
            setSelected(null);
          }}
          translation={parallel ? translationOn : null}
          onTranslation={setTranslation}
          segment={place.segment}
          onSegment={(from) => docId && place.open(docId, { from })}
          readOnly={canCode ? null : who ? "只能修改自己的标注" : readOnlyNote}
          previous={neighbour(at - 1)}
          next={neighbour(at + 1)}
          cards={docked ? null : { count: cardTotal, open: over, toggle: () => setOver(!over) }}
        />
        {annotators.options.length > 0 && (
          <div className="cd-who-row">
            <Select size="small" aria-label="标注者" popupMatchSelectWidth={false} value={annotators.value} options={annotators.options} onChange={afresh(annotators.choose)} />
          </div>
        )}
        <PreannotationNote layer={layer} canRetry={canManage} onRetry={onRetry} />
        <UnsavedNote edits={failed} onRetry={(keys) => edits.retry(keys)} onDiscard={(keys) => edits.discard(keys)} />
        <div className={`cd-pb cd-text${strips.length > NAMED ? " many" : strips.length ? "" : " none"}${canCode ? "" : " still"}`} ref={reader} style={columns as CSSProperties} onClick={onReaderClick}>
          {body}
        </div>
      </section>
      {(docked || over) && (
        <Cards
          scope={scope}
          onScope={setScope}
          labels={tree}
          label={label}
          onLabel={setLabel}
          status={statusFilter}
          onStatus={setStatus}
          pending={toReview}
          total={cardTotal}
          items={scope === "doc" && (outside || (list && !list.length)) ? [] : cards}
          list={`${scope}:${scope === "doc" ? docId : ""}:${label}:${statusFilter}:${who}`}
          error={scope === "doc" ? saved.error : layerItems.error}
          onRetry={() => void (scope === "doc" ? saved.refetch() : layerItems.refetch())}
          onMore={scope === "layer" && layerItems.hasNextPage && !layerItems.isFetchingNextPage ? () => void layerItems.fetchNextPage() : undefined}
          selected={selectedId}
          card={card}
          linking={link && spanById.get(link.from)!.text}
          onUnlink={() => setLink(null)}
          onClose={docked ? undefined : () => setOver(false)}
        />
      )}
      {draft && (offered.common || ofDraft) && (
        <LabelBar key={draft.kind === "text" ? `${draft.start}:${draft.end}` : `${draft.from}>${draft.to}`} anchor={draft.anchor} name={offered.name} common={offered.common} labels={offered.all} listOpen={listOpen} onList={openList} onPick={give}>
          {ofDraft && <InsertButton input={ofDraft} label />}
        </LabelBar>
      )}
      <Hints of={root} labelName={spanLabels.name} />
      <KeepLine text={reading} of={`${strips.length}:${relationLayer?.id}:${who}:${!saved.data || saved.isPlaceholderData}`} />
      {demoPlace}
    </div>
  );
}
