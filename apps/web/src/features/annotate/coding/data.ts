import { replaceEqualDeep, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api, type AnnotStatus, type DocumentSpans, type Layer, type LayerDocument, type LayerStats, type SpanItemPage } from "../../../api";
import { useMe } from "../../../lib/data";
import { listOf } from "../data";
import { annotatorNames, useMembers } from "../spanData";
import { spansKey, stateIn } from "./edits";
import { commonLabels, type CardItem, type DocumentState, type Label, type StatusFilter } from "./model";

/* What the coding page reads (contracts/p20.md §5). `who`: another annotator's annotations instead of the user's own. */

/** Suggestions arrive while a layer is pre-annotated. */
const POLL = 5000;

export function useLayerDocuments(layerId: string, who: string | undefined) {
  return useQuery({
    queryKey: ["layer-docs", layerId, ...(who ? [who] : [])],
    queryFn: async () => listOf(await api.get<LayerDocument[] | { items: LayerDocument[] }>(`/layers/${layerId}/documents`, { annotator_id: who })),
    meta: { background: true },
  });
}

/**
 * Whose annotations are shown of a layer of several annotators. Annotators see their own; owners and editors one
 * annotator's, or everyone's. Those who annotate themselves choose a name: without one the API gives their own
 * (services/api/annotators.visible).
 */
export function useAnnotators(layer: Layer, canManage: boolean, projectId: string) {
  const me = useMe();
  const shown = layer.mode === "multi" && canManage;
  const members = useMembers(shown ? projectId : undefined);
  const myId = me.data?.id;
  const listed = !!myId && (layer.annotators ?? []).includes(myId);
  const [pick, setPick] = useState<string | null>(null);
  const value = pick ?? (listed ? myId : null);
  const names = useMemo(() => annotatorNames((members.data?.items ?? []).filter((m) => layer.annotators?.includes(m.user_id))), [members.data, layer.annotators]);
  const name = (id: string) => names.get(id) ?? id.slice(0, 8);
  return {
    options: shown ? [...(listed ? [] : [{ value: "", label: "全部标注者" }]), ...(layer.annotators ?? []).map((id) => ({ value: id, label: name(id) }))] : [],
    value: value ?? "",
    choose: (id: string) => setPick(id || null),
    /** Another annotator's, asked for by id. */
    who: shown && value && value !== myId ? value : undefined,
    /** Those of several at once: each is named. */
    everyone: shown && !value,
    name,
  };
}

/** Annotations that are as they were stay the same objects, wherever they are in the list: only what changed is drawn again. */
function shareById<T extends { id: string }>(before: T[], now: T[]): T[] {
  const known = new Map(before.map((x) => [x.id, x]));
  const out = now.map((x) => replaceEqualDeep(known.get(x.id), x));
  return out.length === before.length && out.every((x, i) => x === before[i]) ? before : out;
}

function shareState(before: DocumentState | undefined, now: DocumentState): DocumentState {
  if (!before) return now;
  const out = { spans: shareById(before.spans, now.spans), relations: shareById(before.relations, now.relations), done: replaceEqualDeep(before.done, now.done) };
  return out.spans === before.spans && out.relations === before.relations && out.done === before.done ? before : out;
}

/** The annotations of a whole document, and its finished sentences. */
export const documentSpansQuery = (layerId: string, documentId: string, who: string | undefined, relationLayer: string | undefined) => ({
  queryKey: spansKey(layerId, documentId, who, relationLayer),
  queryFn: async () => stateIn(await api.get<DocumentSpans>(`/layers/${layerId}/documents/${documentId}/spans`, { annotator_id: who, relation_layer_id: relationLayer })),
  structuralSharing: (before: unknown, now: unknown) => shareState(before as DocumentState | undefined, now as DocumentState),
});

/** With the relations of another layer, or without any, the spans stay what they were until these have been read. */
export function useDocumentSpans(layerId: string, documentId: string | null, who: string | undefined, relationLayer: string | undefined, polled: boolean) {
  const query = documentSpansQuery(layerId, documentId ?? "", who, relationLayer);
  return useQuery({
    ...query,
    enabled: !!documentId,
    refetchInterval: polled ? POLL : false,
    placeholderData: (before: DocumentState | undefined, of?: { queryKey: readonly unknown[] }) => (before && of && query.queryKey.slice(0, -1).every((part, i) => part === of.queryKey[i]) ? { ...before, relations: [] } : undefined),
    meta: { background: true },
  });
}

/** Counts of the labels of a layer, as on its page 统计. */
export function useLayerStats(layerId: string | undefined, who?: string) {
  return useQuery({
    queryKey: ["layer-stats", layerId, ...(who ? [who] : [])],
    queryFn: () => api.get<LayerStats>(`/layers/${layerId}/stats`, { annotator_id: who }),
    enabled: !!layerId,
    meta: { background: true },
  });
}

/** The labels offered first. They stay as they were when the page opened: their places are learnt by hand. */
export function useCommonLabels(layerId: string | undefined, labels: Label[]): Label[] {
  const stats = useLayerStats(layerId);
  const [kept, keep] = useState<{ of: string; labels: Label[] } | null>(null);
  const ready = !!labels.length && !!layerId && !stats.isPending;
  if (ready && kept?.of !== layerId) keep({ of: layerId, labels: commonLabels(labels, stats.data?.labels ?? []) });
  return kept && kept.of === layerId ? kept.labels : commonLabels(labels, []);
}

export interface ItemFilter {
  label: string | null;
  status: StatusFilter;
  suggestions: boolean;
}

const PAGE = 100;
const SHOWN: AnnotStatus[] = ["confirmed", "modified"];

/** The cards of the whole layer. */
export function useSpanItems(layerId: string, who: string | undefined, relationLayer: string | undefined, { label, status, suggestions }: ItemFilter, enabled: boolean) {
  const statuses = status !== "all" ? [status] : suggestions ? undefined : SHOWN;
  return useInfiniteQuery({
    queryKey: ["span-items", layerId, who, relationLayer, label, statuses?.join()],
    queryFn: async ({ pageParam }) => {
      const page = await api.get<SpanItemPage>(`/layers/${layerId}/span-items`, {
        label: label ?? undefined,
        status: statuses,
        annotator_id: who,
        relation_layer_id: relationLayer,
        cursor: pageParam ?? undefined,
        page_size: PAGE,
      });
      const items = page.items.map(({ span, document_title, sentence_end_index, relations }): CardItem => {
        const other = new Map(relations.map((r) => [String(r.id), { ...r.other, id: String(r.other.id) }]));
        const own = stateIn({ spans: [span], relations, done: [] });
        return {
          span: own.spans[0],
          endIndex: sentence_end_index,
          relations: own.relations.map((relation) => ({ relation, other: other.get(relation.id)! })),
          document: { id: span.document_id, title: document_title },
        };
      });
      return { items, total: page.total, next_cursor: page.next_cursor };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled,
    meta: { background: true },
  });
}
