import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { App } from "antd";
import { useCallback, useRef, useState } from "react";
import {
  MAX_PAGE_SIZE,
  api,
  errorText,
  type Alignment,
  type AlignmentPatch,
  type CursorPage,
  type Layer,
  type Member,
  type Page,
  type Relation,
  type SearchDefinition,
  type SentencePair,
  type SamplePatch,
  type SentenceSpans,
  type Span,
} from "../../api";
import { notSaved } from "../../components/table";
import { useMe } from "../../lib/data";
import { fmt, personName } from "../../lib/format";
import { codedSpan, effectiveAlignPatch } from "./spanModel";

export const SPAN_PAGE = 20;

/* Span and relation ids are numbers in the API; the editor keys DOM nodes by id, so they are kept as strings here. */
const normSpan = (x: Span): Span => ({ ...x, id: String(x.id) });
const normRel = (r: Relation): Relation => ({ ...r, id: String(r.id), from_span_id: String(r.from_span_id), to_span_id: String(r.to_span_id) });
const normSentence = (s: SentenceSpans): SentenceSpans => ({ ...s, spans: (s.spans ?? []).map(normSpan), relations: (s.relations ?? []).map(normRel) });
const normPage = (p: CursorPage<SentenceSpans>): CursorPage<SentenceSpans> => ({ ...p, items: p.items.map(normSentence) });

export function useMembers(projectId: string | undefined) {
  return useQuery({
    queryKey: ["members", projectId],
    queryFn: () => api.get<Page<Member>>(`/projects/${projectId}/members`, { page_size: MAX_PAGE_SIZE }),
    enabled: !!projectId,
    staleTime: 60 * 1000,
  });
}

/**
 * What each annotator is called, by user id: the name, or the e-mail before @ of an account without one (the full
 * address as tooltip); the whole address when two annotators are called the same.
 */
export function annotatorNames(people: Pick<Member, "user_id" | "email" | "display_name">[]): Map<string, string> {
  const own = (p: (typeof people)[number]) => personName(p.display_name, p.email?.split("@")[0]) || p.user_id.slice(0, 8);
  const all = people.map(own);
  return new Map(people.map((p, i) => [p.user_id, all.filter((n) => n === all[i]).length > 1 ? p.email || all[i] : all[i]]));
}

/* ---------- spans ---------- */

/** The sentences of a document with their spans: the user's own on a layer of several annotators, or those of `who`. */
export function useSpanSentences(layerId: string, docId: string | null, who: string | undefined) {
  return useInfiniteQuery({
    queryKey: ["span-sentences", layerId, docId, who],
    queryFn: async ({ pageParam }) =>
      normPage(
        await api.get<CursorPage<SentenceSpans>>(`/layers/${layerId}/spans`, {
          document_id: docId ?? undefined,
          cursor: pageParam ?? undefined,
          page_size: SPAN_PAGE,
          status: "all",
          annotator_id: who,
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: !!docId,
  });
}

function useRefresh(layerIds: (string | null | undefined)[], projectId: string) {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      qc.invalidateQueries({ queryKey: ["layers", projectId] });
      for (const id of layerIds) {
        if (!id) continue;
        qc.invalidateQueries({ queryKey: ["layer-docs", id] });
        qc.invalidateQueries({ queryKey: ["layer-stats", id] });
        qc.invalidateQueries({ queryKey: ["agreement", id] });
      }
    }, 800);
  };
}

/* ---------- alignment ---------- */

export function useAlignPairs(layerId: string, docId: string | null) {
  return useInfiniteQuery({
    queryKey: ["align-pairs", layerId, docId],
    queryFn: ({ pageParam }) =>
      api.get<CursorPage<SentencePair>>(`/layers/${layerId}/alignments`, { src_document_id: docId ?? undefined, cursor: pageParam ?? undefined, page_size: SPAN_PAGE }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: !!docId,
    staleTime: Infinity,
  });
}

/** Pairs of one source sentence (cursor before it, page size 1); [] when the sentence is not in the layer. */
export async function fetchSentencePairs(layerId: string, docId: string, idx: number): Promise<SentencePair[]> {
  const page = await api.get<CursorPage<SentencePair>>(`/layers/${layerId}/alignments`, {
    src_document_id: docId,
    cursor: idx > 0 ? `${docId}:${idx - 1}` : undefined,
    page_size: 1,
  });
  return page.items.filter((p) => p.src.document_id === docId && p.src.sentence_index === idx);
}

/** A source sentence opened by link (?s=) that the loaded pair list does not contain. */
export function useAlignPair(layerId: string, docId: string | null, idx: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ["align-one", layerId, docId, idx],
    queryFn: () => fetchSentencePairs(layerId, docId!, idx!),
    enabled: enabled && !!docId && idx != null,
    staleTime: Infinity,
  });
}

export function useAlignActions(layerId: string, projectId: string) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const refresh = useRefresh([layerId], projectId);

  /** A pair is one source sentence with one target (or none); a source sentence can have several pairs. */
  const same = (a: SentencePair, b: SentencePair) =>
    a.src.document_id === b.src.document_id &&
    a.src.sentence_index === b.src.sentence_index &&
    (a.tgt?.document_id ?? null) === (b.tgt?.document_id ?? null) &&
    (a.tgt?.sentence_index ?? null) === (b.tgt?.sentence_index ?? null);
  function put(p: SentencePair, fn: (p: SentencePair) => SentencePair) {
    qc.setQueriesData<InfiniteData<CursorPage<SentencePair>>>({ queryKey: ["align-pairs", layerId, p.src.document_id] }, (d) =>
      d ? { ...d, pages: d.pages.map((pg) => ({ ...pg, items: pg.items.map((x) => (same(x, p) ? fn(x) : x)) })) } : d,
    );
    qc.setQueriesData<SentencePair[]>({ queryKey: ["align-one", layerId, p.src.document_id] }, (d) => (d ? d.map((x) => (same(x, p) ? fn(x) : x)) : d));
  }
  const setAlignments = (p: SentencePair, alignments: Alignment[]) => put(p, (x) => ({ ...x, alignments }));
  const replace = (p: SentencePair, id: Alignment["id"], a: Alignment) => put(p, (x) => ({ ...x, alignments: x.alignments.map((y) => (y.id === id ? a : y)) }));

  function fail(e: unknown) {
    message.error(errorText(e));
    qc.invalidateQueries({ queryKey: ["align-pairs", layerId] });
    qc.invalidateQueries({ queryKey: ["align-one", layerId] });
  }

  async function patchOne(p: SentencePair, a: Alignment, request: AlignmentPatch): Promise<Alignment> {
    const body = effectiveAlignPatch(a, request, p.tgt?.sentence_index);
    if (!body) return a;
    const r = await api.patch<Alignment>(`/layers/${layerId}/alignments/${a.id}`, body);
    replace(p, a.id, r);
    return r;
  }

  /** New alignment for the pair's source sentence; the target defaults to the pair's target. */
  async function create(
    p: SentencePair,
    tmpId: string,
    body: { tgt_document_id?: string; tgt_sentence_index?: number; src_tokens?: number[]; tgt_tokens?: number[] },
  ): Promise<Alignment> {
    const r = await api.post<Alignment>(`/layers/${layerId}/alignments`, {
      src_document_id: p.src.document_id,
      src_sentence_index: p.src.sentence_index,
      tgt_document_id: body.tgt_document_id ?? p.tgt?.document_id,
      tgt_sentence_index: body.tgt_sentence_index ?? p.tgt?.sentence_index,
      ...(body.src_tokens ? { src_tokens: body.src_tokens, tgt_tokens: body.tgt_tokens } : {}),
    });
    put(p, (x) => ({ ...x, alignments: x.alignments.some((y) => y.id === tmpId) ? x.alignments.map((y) => (y.id === tmpId ? r : y)) : [...x.alignments, r] }));
    return r;
  }

  /** Run steps in order after an optimistic update; reload the pair list when one fails. */
  async function run(steps: (() => Promise<unknown>)[]): Promise<boolean> {
    try {
      for (const s of steps) await s();
      refresh();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  return { setAlignments, patchOne, create, run };
}

/* ---------- multi-annotator view ---------- */

/**
 * Whose annotations the editor shows on a multi-annotator layer: annotators see their own (the API filters);
 * owners and editors choose one annotator or everyone. Single-mode layers show everything.
 */
export function useAnnotatorView(layer: Layer, canManage: boolean, projectId: string) {
  const me = useMe();
  const members = useMembers(layer.mode === "multi" && canManage ? projectId : undefined);
  const multi = layer.mode === "multi";
  const myId = me.data?.id;
  const [pick, setPick] = useState<string | null | undefined>(undefined);
  const value = pick !== undefined ? pick : multi && myId && (layer.annotators ?? []).includes(myId) ? myId : null;
  const name = (id: string) => {
    const p = members.data?.items.find((m) => m.user_id === id) ?? (id === myId ? me.data : undefined);
    return personName(p?.display_name, p?.email) || id.slice(0, 8);
  };
  const options = multi && canManage ? [{ value: "", label: "全部标注者" }, ...(layer.annotators ?? []).map((id) => ({ value: id, label: name(id) }))] : [];
  const keep = useCallback((x: { annotator_id: string | null }) => !multi || !value || x.annotator_id == null || x.annotator_id === value, [multi, value]);
  return { multi, value, setValue: (v: string | null) => setPick(v), options, keep, name };
}

/* ---------- sample layers (contracts/p8.md §五) ---------- */

/** layer.meta.sample of a sample layer (types.ts has no `meta` yet; kept here until merged). */
export interface SampleMeta {
  n: number;
  seed: number;
  created_at: string;
  /** Layers of before words were counted this way name their search here, without its count. */
  query?: string;
  scope?: SearchDefinition["scope"];
  aligned?: SearchDefinition["aligned"] | null;
}

export function sampleOf(layer: Layer): SampleMeta | null {
  const meta = (layer as Layer & { meta?: { sample?: SampleMeta } }).meta;
  return layer.kind === "span" && meta?.sample ? meta.sample : null;
}

export interface SampleItem {
  n: number;
  span: Span & { document_id: string; sentence_index: number | null };
  document_title: string;
  /** All the sentences the hit runs through; the last one is sentence_end_index. */
  sentence: { start_cp: number; end_cp: number; text: string } | null;
  sentence_end_index: number | null;
  /** Parallel corpora: the sentences aligned to them (as in search hits). */
  aligned: { language: string; text: string }[];
  /** Why the last code was not saved. */
  reason?: string;
}

/** One label: its hits in the sample, and the hits of the whole search they stand for (contracts/p15-a.md §4). */
export interface SampleSummaryRow {
  label: string;
  name: string;
  count: number;
  /** Share 0–1 of the valid hits with its 95% interval; null without valid ones. */
  pct: number | null;
  ci_low: number | null;
  ci_high: number | null;
  /** Hits of the whole search, by the reviewed ones; null until all drawn are reviewed. */
  estimate: number | null;
  estimate_low: number | null;
  estimate_high: number | null;
}

export interface SampleSummary {
  /** null: sampled before words were counted this way. */
  total_hits: number | null;
  sampled: number;
  /** valid + rejected */
  reviewed: number;
  valid: number;
  rejected: number;
  seed: number | null;
  /** Every hit of the search was drawn and reviewed: the numbers are counts, not estimates. */
  exhaustive: boolean;
  estimate_valid: number | null;
  outdated?: boolean;
  /** What to do about a layer of before. */
  notice?: string;
  labels: SampleSummaryRow[];
}

/** The base of the shares of a summary, as the server writes it (services/api/excerpts.py sample_source). */
export const sampleBase = (s: SampleSummary) => `（共 ${fmt(s.valid)} 条${s.reviewed < s.sampled ? `，基于已审阅 ${fmt(s.reviewed)} / ${fmt(s.sampled)} 条` : ""}）`;

/** The hits drawn and the search they were drawn from (null for a layer of before). */
export interface SampleItems {
  items: SampleItem[];
  search: SearchDefinition | null;
}

export function useSampleItems(layerId: string) {
  return useQuery({
    queryKey: ["sample-items", layerId],
    queryFn: async (): Promise<SampleItems> => {
      const r = await api.get<{ items: SampleItem[]; search?: SearchDefinition | null }>(`/layers/${layerId}/sample-items`);
      return { items: r.items.map((x) => ({ ...x, span: { ...x.span, id: String(x.span.id) } })), search: r.search ?? null };
    },
    staleTime: Infinity,
  });
}

export function useSampleSummary(layerId: string) {
  return useQuery({
    queryKey: ["sample-summary", layerId],
    queryFn: () => api.get<SampleSummary>(`/layers/${layerId}/sample-summary`),
    staleTime: 30 * 1000,
  });
}

/** Coding and noting the hits of a sample. A code shows at once and the summary after it was saved; not saved, the
 * code of before is back with the reason beside it. */
export function useSampleActions(layerId: string, projectId: string) {
  const qc = useQueryClient();
  const refresh = useRefresh([layerId], projectId);
  const put = (id: string, change: (x: SampleItem) => SampleItem) =>
    qc.setQueryData<SampleItems>(["sample-items", layerId], (d) => d && { ...d, items: d.items.map((x) => (x.span.id === id ? change(x) : x)) });
  const send = (id: string, body: SamplePatch) => api.patch<Span>(`/layers/${layerId}/spans/${id}`, body);
  // codes on their way: those of one hit go out one after the other, and only the last answer is shown
  const coding = useRef(new Map<string, { saved: Span; changes: number; last: Promise<void> }>());

  function code(item: SampleItem, body: Exclude<SamplePatch, { action: "note" }>) {
    const { id } = item.span;
    const own = coding.current.get(id) ?? { saved: item.span, changes: 0, last: Promise.resolve() };
    coding.current.set(id, own);
    const change = ++own.changes;
    put(id, (x) => ({ ...x, span: codedSpan(x.span, body), reason: undefined }));
    own.last = own.last.then(async () => {
      let reason: string | undefined;
      try {
        own.saved = await send(id, body);
        qc.invalidateQueries({ queryKey: ["sample-summary", layerId] });
        refresh();
      } catch (e) {
        reason = notSaved(e);
      }
      if (change !== own.changes) return;
      coding.current.delete(id);
      put(id, (x) => ({ ...x, span: { ...x.span, ...own.saved, id, note: x.span.note }, reason }));
    });
  }

  /** Resolves with the hit of the answer; the table keeps a note that was not saved. */
  async function note(item: SampleItem, text: string | null): Promise<SampleItem> {
    const saved = await send(item.span.id, { action: "note", note: text });
    return { ...item, span: { ...item.span, note: saved.note } };
  }
  const putNote = (item: SampleItem) => put(item.span.id, (x) => ({ ...x, span: { ...x.span, note: item.span.note } }));
  return { code, note, putNote };
}
