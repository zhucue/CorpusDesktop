import { useQueryClient } from "@tanstack/react-query";
import { Input, Popconfirm, Popover, Select, Tabs } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { LabelDef, Layer, Relation, SearchDefinition, SentenceSpans, Span } from "../../api";
import { DiffKey, DiffRows, diffCounts, type DiffKind } from "../../components/annot/DiffRows";
import { SpanText, type FlowPiece } from "../../components/annot/SpanText";
import { cpLength, cpSlice } from "../../components/annot/spans";
import { Empty, ErrorAlert, OutdatedNote, Skeleton, Tip } from "../../components/common";
import { InsertButton } from "../../components/global/excerpts";
import { InsertTable } from "../../components/global/InsertTable";
import { Icon } from "../../components/Icon";
import { fmt, fmtFixed } from "../../lib/format";
import { useSearchText } from "../search/definition";
import { AgreementTab } from "./Agreement";
import { useLabelSets, useLayerDocs } from "./data";
import { LabelPanel } from "./LabelPanel";
import {
  sampleOf,
  useAnnotatorView,
  useSampleActions,
  useSampleItems,
  useSampleSummary,
  useSpanActions,
  useSpanSentence,
  useSpanSentences,
  useSpanWindow,
  type SampleItem,
  type SampleMeta,
  type SampleSummary,
} from "./spanData";
import { labelName, labelValue, modelName, sourceText } from "./model";
import {
  flowRelations,
  flowSpans,
  isHumanSource,
  isSuggested,
  sampleKeyCommand,
  sampleState,
  sortSpans,
  spanDiffBlocks,
  spanKeyCommand,
  spanSentenceDone,
  stepSpan,
  type SampleCommand,
  type SpanCommand,
} from "./spanModel";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { controlKey, EditorBar, scrollWithin, Stream, typingTarget, useEditorFocus } from "./Stream";
import { StatsTab } from "./Tabs";
import { DemoGuard, promptDemo, useIsDemo } from "../demo/demo";
import { DEMO_KEYS, statusView } from "./Workspace";

type Tab = "edit" | "diff" | "stats" | "agreement";
type Sel = { kind: "span" | "rel"; id: string } | null;

type WorkspaceProps = {
  layer: Layer;
  layers: Layer[];
  projectId: string;
  canAnnotate: boolean;
  readOnlyNote?: string;
  canManage: boolean;
  leftTop?: React.ReactNode;
};

/** Span / relation review; a sample layer (layer.meta.sample) opens in sample mode. */
export default function SpanWorkspace(props: WorkspaceProps) {
  return sampleOf(props.layer) ? <SampleWorkspace {...props} /> : <SpanEditor {...props} />;
}

/** Span / relation review: text flow with spans, label panel, relations between two spans. */
function SpanEditor({
  layer,
  layers,
  projectId,
  canAnnotate,
  readOnlyNote = "查看者只读",
  canManage,
  leftTop,
}: {
  layer: Layer;
  layers: Layer[];
  projectId: string;
  canAnnotate: boolean;
  readOnlyNote?: string;
  canManage: boolean;
  leftTop?: React.ReactNode;
}) {
  const isDemo = useIsDemo();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const isRel = layer.kind === "relation";
  const spanLayer = isRel ? layers.find((l) => l.id === layer.base_layer_id) : layer;
  const spanLayerId = isRel ? (layer.base_layer_id ?? layer.id) : layer.id;
  // On a span layer, relations come from a relation layer built on it (the first one unless another is chosen).
  const relLayers = useMemo(() => (isRel ? [] : layers.filter((l) => l.kind === "relation" && l.base_layer_id === layer.id)), [isRel, layers, layer.id]);
  const [relPick, setRelPick] = useState<string | null | undefined>(undefined);
  const pickedRel = isRel ? null : relPick === undefined ? (relLayers[0] ?? null) : (relLayers.find((l) => l.id === relPick) ?? null);
  const relLayerId = isRel ? layer.id : (pickedRel?.id ?? null);

  const docs = useLayerDocs(layer.id);
  const seenStatus = useRef(layer.status);
  useEffect(() => {
    if (seenStatus.current === layer.status) return;
    seenStatus.current = layer.status;
    qc.invalidateQueries({ queryKey: ["layer-docs", layer.id] });
    qc.invalidateQueries({ queryKey: ["span-sentences", layer.id] });
  }, [layer.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const labelSets = useLabelSets(projectId);
  const spanSet = labelSets.data?.find((s) => s.id === spanLayer?.label_set_id);
  const relSet = labelSets.data?.find((s) => s.id === (isRel ? layer.label_set_id : pickedRel?.label_set_id));
  const spanOrder = useMemo(() => (spanSet?.labels ?? []).map((l) => l.name), [spanSet]);
  const docList = docs.data ?? [];

  const docParam = params.get("doc");
  const docId =
    docParam && (!docs.data || docList.some((d) => d.document_id === docParam))
      ? docParam
      : ((docList.find((d) => d.pending > 0) ?? docList[0])?.document_id ?? null);
  const doc = docList.find((d) => d.document_id === docId);

  const [statusFilter, setStatusFilter] = useState<"pending" | "all">("pending");
  const list = useSpanSentences(layer.id, docId, statusFilter);
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const sParam = params.get("s");
  const sIdx = sParam != null && sParam !== "" && docParam === docId ? Number(sParam) : (items[0]?.sentence_index ?? null);
  const inList = items.find((x) => x.sentence_index === sIdx);
  const one = useSpanSentence(layer.id, docId, sIdx, !inList && !list.isPending);
  const s: SentenceSpans | undefined = inList ?? one.data ?? undefined;

  const [view, setView] = useState<"sent" | "para">("sent");
  const win = useSpanWindow(layer.id, docId, sIdx, view === "para");
  const annot = useAnnotatorView(layer, canManage, projectId);
  const relOne = useSpanSentence(pickedRel?.id ?? "", docId, sIdx, !!pickedRel && view === "sent");
  const relWin = useSpanWindow(pickedRel?.id ?? "", docId, sIdx, !!pickedRel && view === "para");

  const flowSents = useMemo(() => {
    if (!s) return [];
    if (view !== "para" || !win.data) return [s];
    const around = win.data.items.filter((x) => x.document_id === s.document_id && Math.abs(x.sentence_index - s.sentence_index) <= 2);
    return [...around.filter((x) => x.sentence_index !== s.sentence_index), s].sort((a, b) => a.sentence_index - b.sentence_index);
  }, [s, view, win.data]);
  const spans = useMemo(() => flowSents.flatMap((x) => x.spans).filter(annot.keep), [flowSents, annot.keep]);
  // Sentences whose relations are shown: the reviewed relation layer's own, or the chosen relation layer's.
  const relSents = useMemo(() => {
    if (isRel) return flowSents;
    if (!pickedRel) return [];
    if (view === "para") return (relWin.data?.items ?? []).filter((x) => flowSents.some((f) => f.document_id === x.document_id && f.sentence_index === x.sentence_index));
    return relOne.data ? [relOne.data] : [];
  }, [isRel, pickedRel, view, flowSents, relOne.data, relWin.data]);
  const relations = useMemo(() => relSents.flatMap((x) => x.relations).filter(annot.keep), [relSents, annot.keep]);
  const ownSpans = useMemo(() => sortSpans((s?.spans ?? []).filter(annot.keep)), [s, annot.keep]);
  const ownRels = useMemo(
    () => relSents.filter((x) => x.document_id === s?.document_id && x.sentence_index === s?.sentence_index).flatMap((x) => x.relations).filter(annot.keep),
    [relSents, s, annot.keep],
  );
  const viewSpans = useMemo(() => flowSpans(spans, spanOrder), [spans, spanOrder]);
  const relLabels = relSet?.labels;
  // Arcs show the label's display name (e.g. 更正 for correction).
  const viewRels = useMemo(() => flowRelations(relations).map((r) => ({ ...r, label: labelName(relLabels, r.label) })), [relations, relLabels]);
  const pieces: FlowPiece[] = flowSents.map((x) => ({ key: `${x.sentence_index}`, cp: x.start_cp, text: x.text, dim: x.sentence_index !== s?.sentence_index }));
  const flowText = (a: number, b: number) => {
    const p = flowSents.find((x) => a >= x.start_cp && a < x.end_cp);
    return p ? cpSlice(p.text, a - p.start_cp, b - p.start_cp) : "";
  };

  const sentKey = `${docId}:${sIdx}`;
  const [selState, setSelState] = useState<{ key: string; sel: Sel }>({ key: "", sel: null });
  const [pendingState, setPendingState] = useState<{ key: string; start: number; end: number } | null>(null);
  const [draftState, setDraftState] = useState<{ key: string; from: string; to?: string } | null>(null);
  const sel = selState.key === sentKey ? selState.sel : null;
  const pending = pendingState?.key === sentKey ? pendingState : null;
  const draft = draftState?.key === sentKey ? draftState : null;
  const selSpan = sel?.kind === "span" ? spans.find((x) => x.id === sel.id) : undefined;
  const selRel = sel?.kind === "rel" ? relations.find((x) => x.id === sel.id) : undefined;
  const ownerOf = (spanId: string) => flowSents.find((x) => x.spans.some((y) => y.id === spanId)) ?? s;
  const select = (next: Sel) => {
    setSelState({ key: sentKey, sel: next });
    setPendingState(null);
  };
  const editorFocus = useEditorFocus();

  const [tab, setTab] = useState<Tab>(() => (["diff", "stats", "agreement"].includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "edit"));
  const searchRef = useRef<HTMLInputElement>(null);
  const act = useSpanActions({ listLayerId: layer.id, spanLayerId, relationLayerId: relLayerId, projectId });
  // Relations of a chosen relation layer live in that layer's sentence caches.
  const pickedAct = useSpanActions({ listLayerId: pickedRel?.id ?? layer.id, spanLayerId, relationLayerId: relLayerId, projectId });
  const relAct = isRel ? act : pickedAct;

  const pendingHere = ownSpans.filter(isSuggested).length + ownRels.filter(isSuggested).length;
  const remaining = docList.reduce((n, d) => n + d.pending, 0);

  function go(d: string | null, idx: number | null) {
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (d) n.set("doc", d);
        else n.delete("doc");
        if (idx == null) n.delete("s");
        else n.set("s", String(idx));
        return n;
      },
      { replace: true },
    );
  }

  async function moveSentence(delta: 1 | -1) {
    const i = items.findIndex((x) => x.sentence_index === sIdx);
    if (delta > 0 && i === items.length - 1 && list.hasNextPage) {
      const r = await list.fetchNextPage();
      const n = (r.data?.pages.flatMap((p) => p.items) ?? [])[i + 1];
      if (n) go(docId, n.sentence_index);
      return;
    }
    if (delta > 0 && i === items.length - 1) {
      const k = docList.findIndex((d) => d.document_id === docId);
      const next = docList.slice(k + 1).find((d) => d.pending > 0) ?? docList[k + 1];
      if (next) go(next.document_id, null);
      return;
    }
    const j = i < 0 ? 0 : Math.max(0, Math.min(items.length - 1, i + delta));
    const n = items[j];
    if (n && n.sentence_index !== sIdx) go(docId, n.sentence_index);
  }

  /** Next suggestion in this sentence after `fromId` (spans in text order, then relations), wrapping. */
  function advance(fromId: string) {
    const order: Sel[] = [...ownSpans.map((x) => ({ kind: "span" as const, id: x.id })), ...ownRels.map((x) => ({ kind: "rel" as const, id: x.id }))];
    const sugg = new Set([...ownSpans.filter(isSuggested).map((x) => x.id), ...ownRels.filter(isSuggested).map((x) => x.id)]);
    sugg.delete(fromId);
    const k = order.findIndex((o) => o!.id === fromId);
    for (let d = 1; d <= order.length; d++) {
      const o = order[(k + d + order.length) % order.length];
      if (o && sugg.has(o.id)) return select(o);
    }
  }

  function pick(label: LabelDef | string) {
    const name = typeof label === "string" ? label : labelValue(label);
    if (!s || !canAnnotate) return;
    if (draft?.to) {
      const from = draft.from;
      const to = draft.to;
      setDraftState(null);
      void relAct.createRelation(ownerOf(from)!, from, to, name).then((r) => r && select({ kind: "rel", id: r.id }));
      return;
    }
    if (pending) {
      setPendingState(null);
      void act.createSpan(s, pending.start, pending.end, name).then((r) => r && select({ kind: "span", id: r.id }));
      return;
    }
    if (selSpan) {
      const owner = ownerOf(selSpan.id)!;
      if (selSpan.label === name && selSpan.status !== "rejected") {
        if (selSpan.status === "suggested") void act.patchSpan(owner, selSpan, { action: "confirm" });
      } else void act.patchSpan(owner, selSpan, { action: "modify", label: name });
      advance(selSpan.id);
    } else if (selRel) {
      if (selRel.label === name && selRel.status !== "rejected") {
        if (selRel.status === "suggested") void relAct.patchRelation(s, selRel, { action: "confirm" });
      } else void relAct.patchRelation(s, selRel, { action: "modify", label: name });
      advance(selRel.id);
    }
  }

  function confirm() {
    if (!s || !canAnnotate) return;
    if (selSpan) {
      if (selSpan.status !== "confirmed") void act.patchSpan(ownerOf(selSpan.id)!, selSpan, { action: "confirm" });
      advance(selSpan.id);
    } else if (selRel) {
      if (selRel.status !== "confirmed") void relAct.patchRelation(s, selRel, { action: "confirm" });
      advance(selRel.id);
    } else {
      const first = ownSpans.find(isSuggested) ?? ownSpans[0];
      if (first) select({ kind: "span", id: first.id });
    }
  }

  function reject() {
    if (!s || !canAnnotate) return;
    if (selSpan && selSpan.status !== "rejected") {
      void act.patchSpan(ownerOf(selSpan.id)!, selSpan, { action: "reject" });
      advance(selSpan.id);
    } else if (selRel && selRel.status !== "rejected") {
      void relAct.patchRelation(s, selRel, { action: "reject" });
      advance(selRel.id);
    }
  }

  function startRelation() {
    if (!relLayerId || !selSpan || !canAnnotate) return;
    setDraftState({ key: sentKey, from: selSpan.id });
  }

  function run(cmd: SpanCommand) {
    if (isDemo && DEMO_KEYS[cmd.type] && promptDemo(DEMO_KEYS[cmd.type])) return;
    switch (cmd.type) {
      case "sentence":
        void moveSentence(cmd.delta);
        return;
      case "span": {
        const n = stepSpan(ownSpans, selSpan ?? null, cmd.delta);
        if (n) select({ kind: "span", id: n.id });
        return;
      }
      case "confirmSentence":
        if (!s || !canAnnotate) return;
        void act.confirmSentence(s, isRel ? "relation" : "span", annot.keep);
        select(null);
        void moveSentence(1);
        return;
      case "edit":
        searchRef.current?.focus();
        return;
      case "cancel":
        setPendingState(null);
        setDraftState(null);
        select(null);
        return;
      case "relation":
        startRelation();
        return;
      case "confirm":
        confirm();
        return;
      case "reject":
        reject();
        return;
      case "label":
        pick(cmd.label);
    }
  }

  const relMode = !!draft?.to || sel?.kind === "rel";
  const panelSet = relMode ? relSet : spanSet;
  const panelLabels = useMemo(() => panelSet?.labels ?? [], [panelSet]);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (tab !== "edit") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingTarget(e.target)) return;
      if (controlKey(e)) return;
      const cmd = spanKeyCommand(e, { labels: panelLabels, relations: !!relLayerId });
      if (!cmd) return;
      e.preventDefault();
      runRef.current(cmd);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tab, panelLabels, relLayerId]);

  function onSelectSpan(id: string | null, e: React.MouseEvent) {
    editorFocus.focus();
    if (draft && !draft.to) {
      if (id && id !== draft.from) setDraftState({ ...draft, to: id });
      else setDraftState(null);
      return;
    }
    if (id && e.shiftKey && relLayerId && selSpan && id !== selSpan.id && canAnnotate) {
      setDraftState({ key: sentKey, from: selSpan.id, to: id });
      return;
    }
    setDraftState(null);
    select(id ? { kind: "span", id } : null);
  }

  /* ---------- left ---------- */
  const stream = (
    <Stream
      title="句子"
      unit="句子"
      docs={docList}
      docsPending={docs.isPending}
      docId={docId}
      onDoc={(v) => go(v, null)}
      filter={statusFilter}
      onFilter={setStatusFilter}
      items={items.map((it) => ({ key: it.sentence_index, text: it.text, done: spanSentenceDone({ ...it, spans: it.spans.filter(annot.keep), relations: it.relations.filter(annot.keep) }, isRel ? "relation" : "span") }))}
      current={sIdx}
      onPick={(k) => go(docId, k)}
      loading={list.isPending}
      error={docs.error ?? list.error}
      hasMore={list.hasNextPage}
      loadingMore={list.isFetchingNextPage}
      onMore={() => list.fetchNextPage()}
    />
  );

  /* ---------- centre ---------- */
  const done = s ? spanSentenceDone({ ...s, spans: ownSpans, relations: ownRels }, isRel ? "relation" : "span") : false;
  const editor = (
    <section className="card ed-card" aria-label="编辑器" tabIndex={-1} ref={editorFocus.ref}>
      <div className="card-head">
        <h2>{relLayerId ? "片段与关系" : "片段"}</h2>
        {sIdx != null && (
          <span className="mono small muted ellipsis" style={{ maxWidth: 220 }}>
            {doc?.title ?? docId} · 句 {sIdx + 1}
          </span>
        )}
        {s && <span className={`tag ${done ? "t-ok" : "t-run"}`}>{done ? "已完成" : "待校对"}</span>}
        <div className="grow" />
        <span className="remain-head">
          剩余 <b className="num">{fmt(remaining)}</b> 句
        </span>
        <div className="seg-mini" role="tablist" aria-label="文本范围">
          <button type="button" role="tab" aria-selected={view === "sent"} onClick={() => setView("sent")}>
            句
          </button>
          <button type="button" role="tab" aria-selected={view === "para"} onClick={() => setView("para")}>
            段
          </button>
        </div>
        {s && <InsertButton label input={{ kind: "text", ref: { layer_id: layer.id, document_id: s.document_id, sentence_index: s.sentence_index, start_cp: s.start_cp, end_cp: s.end_cp }, text: s.text, source: `${layer.name} · ${doc?.title ?? s.document_id} · 句 ${s.sentence_index + 1}` }} />}
      </div>
      <div className="card-pad">
        <ErrorAlert error={one.error ?? win.error} />
        {!docId ? (
          <Empty icon="folderopen" text={docs.isPending ? "加载中" : "该层没有文档"} />
        ) : !s ? (
          list.isPending || one.isFetching ? <Skeleton rows={3} /> : <Empty icon="pilcrow" text="选择句子" />
        ) : (
          <>
            <EditorBar>
              {annot.options.length > 0 && (
                <Select size="small" style={{ width: 150 }} aria-label="标注者" value={annot.value ?? ""} options={annot.options} onChange={(v: string) => annot.setValue(v || null)} />
              )}
              {relLayers.length > 0 && (
                <Select
                  size="small"
                  style={{ width: 160 }}
                  aria-label="关系层"
                  value={pickedRel?.id ?? ""}
                  options={[{ value: "", label: "关系：不显示" }, ...relLayers.map((l) => ({ value: l.id, label: `关系：${l.name}` }))]}
                  onChange={(v: string) => setRelPick(v || null)}
                />
              )}
            </EditorBar>
            <SpanText
              key={sentKey}
              pieces={pieces}
              spans={viewSpans}
              relations={viewRels}
              selected={selSpan?.id ?? null}
              selectedRelation={selRel?.id ?? null}
              relFrom={draft?.from ?? null}
              pending={pending}
              onSelectText={canAnnotate ? (r) => (editorFocus.focus(), setDraftState(null), setSelState({ key: sentKey, sel: null }), setPendingState({ key: sentKey, ...r })) : undefined}
              onSelectSpan={onSelectSpan}
              onSelectRelation={(id) => (editorFocus.focus(), setDraftState(null), select({ kind: "rel", id }))}
              onBoundary={canAnnotate ? (id, start, end) => {
                const sp = spans.find((x) => x.id === id);
                if (sp) void act.patchSpan(ownerOf(id)!, sp, { action: "modify", start_cp: start, end_cp: end });
              } : undefined}
              label={s.text}
            />
          </>
        )}
      </div>
    </section>
  );

  /* ---------- right ---------- */
  const spanText = (id: string) => spans.find((x) => x.id === id)?.text ?? "?";
  const right = (
    <aside className="col gap-16" aria-label="标签">
      <section className="card card-pad col gap-12 cur-card" aria-label="当前">
        <div className="row between">
          <h2>当前</h2>
          {selSpan && <span className={`tag ${statusView[selSpan.status].cls}`}>{statusView[selSpan.status].label}</span>}
          {selRel && <span className={`tag ${statusView[selRel.status].cls}`}>{statusView[selRel.status].label}</span>}
          {pending && <span className="tag t-gray">新片段</span>}
        </div>
        {draft ? (
          <div className="col gap-8">
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="cur-form">{spanText(draft.from)}</span>
              <Icon name="right" size={14} />
              <span className="cur-form">{draft.to ? spanText(draft.to) : "…"}</span>
            </div>
            <span className="small muted">{draft.to ? "选择关系标签" : "点击目标片段"}</span>
            <button className="btn s" type="button" onClick={() => setDraftState(null)}>
              取消<span className="kbd">Esc</span>
            </button>
          </div>
        ) : pending ? (
          <div className="col gap-8">
            <span className="cur-form">{flowText(pending.start, pending.end)}</span>
            <span className="small muted">选择标签</span>
            <button className="btn s" type="button" onClick={() => setPendingState(null)}>
              取消<span className="kbd">Esc</span>
            </button>
          </div>
        ) : selSpan ? (
          <SpanCard
            span={selSpan}
            layer={spanLayer ?? layer}
            canAnnotate={canAnnotate}
            canRelate={!!relLayerId}
            annotator={annot.multi && annot.options.length ? annot.name(selSpan.annotator_id ?? "") : null}
            onConfirm={() => run({ type: "confirm" })}
            onReject={() => run({ type: "reject" })}
            onEdit={() => run({ type: "edit" })}
            onRelate={startRelation}
            onDelete={() => void act.deleteSpan(ownerOf(selSpan.id)!, selSpan).then((ok) => ok && select(null))}
            onPatch={(body) => void act.patchSpan(ownerOf(selSpan.id)!, selSpan, body)}
          />
        ) : selRel ? (
          <RelationCard
            rel={selRel}
            from={spanText(selRel.from_span_id)}
            to={spanText(selRel.to_span_id)}
            layer={layer}
            labels={relLabels}
            canAnnotate={canAnnotate}
            onConfirm={() => run({ type: "confirm" })}
            onReject={() => run({ type: "reject" })}
            onEdit={() => run({ type: "edit" })}
          />
        ) : (
          <span className="small muted">{canAnnotate ? "拖选文字新建片段，或点击片段" : "点击片段"}</span>
        )}
        <div className="remain">
          <span className="remain-n">
            本句 <b className="num">{pendingHere}</b> 处待确认
          </span>
          <span className="remain-act">
            <DemoGuard action="annotate">
              <Tip title="整句确认（Shift+Enter）">
                <button className="btn xs" type="button" data-demo-key="annot-sentence" disabled={(!canAnnotate && !isDemo) || (pendingHere === 0 && done)} onClick={() => run({ type: "confirmSentence" })}>
                  整句确认
                </button>
              </Tip>
            </DemoGuard>
          </span>
        </div>
        {!canAnnotate && !isDemo && <div className="small muted">{readOnlyNote}</div>}
      </section>
      <LabelPanel
        ref={searchRef}
        set={panelSet}
        current={selSpan && selSpan.status !== "rejected" ? selSpan.label : selRel && selRel.status !== "rejected" ? selRel.label : null}
        disabled={!canAnnotate || !(selSpan || selRel || pending || draft?.to)}
        colors="set"
        onPick={pick}
      />
      <section className="card card-pad" aria-label="快捷键">
        <div className="row" style={{ marginBottom: 10 }}>
          <Icon name="keyboard" size={14} className="muted" />
          <h2>快捷键</h2>
        </div>
        <div className="keys">
          <span>确认 / 拒绝</span>
          <span>
            <span className="kbd">Enter</span> <span className="kbd">Del</span>
          </span>
          <span>上一句 / 下一句</span>
          <span>
            <span className="kbd">K</span> <span className="kbd">J</span>
          </span>
          <span>选片段（按位置）</span>
          <span>
            <span className="kbd">←</span> <span className="kbd">→</span>
          </span>
          <span>整句确认</span>
          <span>
            <span className="kbd">Shift</span> <span className="kbd">Enter</span>
          </span>
          {relLayerId && (
            <>
              <span>连关系</span>
              <span>
                <span className="kbd">R</span> 或 <span className="kbd">Shift</span>+点击
              </span>
            </>
          )}
          <span>全部快捷键</span>
          <span>
            <span className="kbd">?</span>
          </span>
        </div>
      </section>
    </aside>
  );

  const tabs = [
    { key: "edit", label: <span className="row" style={{ gap: 6 }}><Icon name="pen" size={14} />编辑</span> },
    { key: "diff", label: <span className="row" style={{ gap: 6 }}><Icon name="diff" size={14} />预标差异</span> },
    { key: "stats", label: <span className="row" style={{ gap: 6 }}><Icon name="chart" size={14} />统计</span> },
    ...(layer.mode === "multi" ? [{ key: "agreement", label: <span className="row" style={{ gap: 6 }}><Icon name="users" size={14} />一致性</span> }] : []),
  ];

  return (
    <div className="ws">
      <div className="col gap-16 ws-left" style={{ minWidth: 0 }}>
        {leftTop}
        {stream}
      </div>
      <div className={`col gap-16 ws-center ${tab !== "edit" ? "wide" : ""}`} style={{ minWidth: 0 }}>
        <Tabs activeKey={tab} onChange={(k) => setTab(k as Tab)} items={tabs} />
        <div className="panel-in" key={tab}>
          {tab === "edit" ? (
            editor
          ) : tab === "diff" ? (
            <SpanDiffTab
              layer={layer}
              docId={docId}
              keep={annot.keep}
              onOpen={(idx) => {
                go(docId, idx);
                setTab("edit");
              }}
            />
          ) : tab === "stats" ? (
            <StatsTab layer={layer} />
          ) : (
            <AgreementTab layer={layer} labels={(isRel ? relSet : spanSet)?.labels ?? []} canAdjudicate={canManage} />
          )}
        </div>
      </div>
      {tab === "edit" && right}
    </div>
  );
}

/* ---------- current span / relation ---------- */

function SpanCard({
  span,
  layer,
  canAnnotate,
  canRelate,
  annotator,
  onConfirm,
  onReject,
  onEdit,
  onRelate,
  onDelete,
  onPatch,
}: {
  span: Span;
  layer: Layer;
  canAnnotate: boolean;
  canRelate: boolean;
  annotator: string | null;
  onConfirm: () => void;
  onReject: () => void;
  onEdit: () => void;
  onRelate: () => void;
  onDelete: () => void;
  onPatch: (body: { action: "modify"; start_cp?: number; end_cp?: number; attrs?: Record<string, string> }) => void;
}) {
  const isDemo = useIsDemo();
  const attrs = span.attrs ?? {};
  const move = (start: number, end: number) => {
    if (start < end && start >= 0) onPatch({ action: "modify", start_cp: start, end_cp: end });
  };
  return (
    <>
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <span className={`cur-form ${span.status === "rejected" ? "struck" : ""}`}>{span.text}</span>
        <span className={`mono sub ${span.status === "rejected" ? "struck" : ""}`}>{span.label}</span>
      </div>
      <dl className="kv" style={{ gridTemplateColumns: "56px 1fr", margin: 0 }}>
        <dt>来源</dt>
        <dd>{sourceText(span.source, layer.source_model, { modelLabel: span.model_label, status: span.status })}</dd>
        {span.model_label && span.model_label !== span.label && (
          <>
            <dt>预标</dt>
            <dd className="mono">{span.model_label}</dd>
          </>
        )}
        {annotator && (
          <>
            <dt>标注者</dt>
            <dd className="ellipsis">{annotator}</dd>
          </>
        )}
        <dt>位置</dt>
        <dd className="mono">
          {span.start_cp}–{span.end_cp}
        </dd>
        <dt>属性</dt>
        <dd>
          <span className="row wrap" style={{ gap: 4 }}>
            {Object.entries(attrs).map(([k, v]) => (
              <span key={k} className="tag t-gray mono">
                {k}={v}
              </span>
            ))}
            {canAnnotate && (
              <Popover trigger="click" placement="left" destroyOnHidden content={<AttrsEditor value={attrs} onSave={(a) => onPatch({ action: "modify", attrs: a })} />}>
                <button className="btn xs ghost" type="button" aria-label="编辑属性">
                  <Icon name="edit" size={14} />
                  {Object.keys(attrs).length ? "" : "添加"}
                </button>
              </Popover>
            )}
          </span>
        </dd>
      </dl>
      {canAnnotate && (
        <div className="bound-row" role="group" aria-label="边界">
          <span className="small muted">起点</span>
          <button className="btn xs" type="button" aria-label="起点左移" onClick={() => move(span.start_cp - 1, span.end_cp)}>
            −1
          </button>
          <button className="btn xs" type="button" aria-label="起点右移" onClick={() => move(span.start_cp + 1, span.end_cp)}>
            +1
          </button>
          <span className="small muted" style={{ marginLeft: 8 }}>
            终点
          </span>
          <button className="btn xs" type="button" aria-label="终点左移" onClick={() => move(span.start_cp, span.end_cp - 1)}>
            −1
          </button>
          <button className="btn xs" type="button" aria-label="终点右移" onClick={() => move(span.start_cp, span.end_cp + 1)}>
            +1
          </button>
        </div>
      )}
      <div className="act">
        <DemoGuard action="annotate">
          <button className="btn ok" type="button" data-demo-key="annot-confirm" disabled={!canAnnotate && !isDemo} onClick={onConfirm}>
            <Icon name="check" size={14} />
            确认<span className="kbd">Enter</span>
          </button>
        </DemoGuard>
        <DemoGuard action="annotate">
          <button className="btn" type="button" data-demo-key="annot-edit" disabled={!canAnnotate && !isDemo} onClick={onEdit}>
            <Icon name="edit" size={14} />
            修改<span className="kbd">E</span>
          </button>
        </DemoGuard>
        <DemoGuard action="annotate">
          <button className="btn danger" type="button" data-demo-key="annot-reject" disabled={!canAnnotate && !isDemo} onClick={onReject}>
            <Icon name="x" size={14} />
            拒绝<span className="kbd">Del</span>
          </button>
        </DemoGuard>
      </div>
      {canAnnotate && (canRelate || isHumanSource(span.source)) && (
        <div className="row" style={{ gap: 8 }}>
          {canRelate && (
            <button className="btn s grow" type="button" onClick={onRelate}>
              <Icon name="link" size={14} />
              连关系<span className="kbd">R</span>
            </button>
          )}
          {isHumanSource(span.source) && (
            <Popconfirm title="删除这个片段？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={onDelete}>
              <button className="btn s ghost danger" type="button">
                <Icon name="trash" size={14} />
                删除
              </button>
            </Popconfirm>
          )}
        </div>
      )}
    </>
  );
}

function RelationCard({
  rel,
  from,
  to,
  layer,
  labels,
  canAnnotate,
  onConfirm,
  onReject,
  onEdit,
}: {
  rel: Relation;
  from: string;
  to: string;
  layer: Layer;
  labels: LabelDef[] | undefined;
  canAnnotate: boolean;
  onConfirm: () => void;
  onReject: () => void;
  onEdit: () => void;
}) {
  const isDemo = useIsDemo();
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="cur-form">{from}</span>
        <Icon name="right" size={14} />
        <span className="cur-form">{to}</span>
      </div>
      <dl className="kv" style={{ gridTemplateColumns: "56px 1fr", margin: 0 }}>
        <dt>关系</dt>
        <dd className={`mono ${rel.status === "rejected" ? "struck" : ""}`}>{labelName(labels, rel.label)}</dd>
        <dt>来源</dt>
        <dd>{sourceText(rel.source, layer.source_model, { modelLabel: rel.model_label ?? null, status: rel.status })}</dd>
      </dl>
      <div className="act">
        <DemoGuard action="annotate">
          <button className="btn ok" type="button" data-demo-key="annot-confirm" disabled={!canAnnotate && !isDemo} onClick={onConfirm}>
            <Icon name="check" size={14} />
            确认<span className="kbd">Enter</span>
          </button>
        </DemoGuard>
        <DemoGuard action="annotate">
          <button className="btn" type="button" data-demo-key="annot-edit" disabled={!canAnnotate && !isDemo} onClick={onEdit}>
            <Icon name="edit" size={14} />
            修改<span className="kbd">E</span>
          </button>
        </DemoGuard>
        <DemoGuard action="annotate">
          <button className="btn danger" type="button" data-demo-key="annot-reject" disabled={!canAnnotate && !isDemo} onClick={onReject}>
            <Icon name="x" size={14} />
            拒绝<span className="kbd">Del</span>
          </button>
        </DemoGuard>
      </div>
    </>
  );
}

/** Key / value attributes of a span. Empty keys are dropped. */
export function AttrsEditor({ value, onSave }: { value: Record<string, string>; onSave: (attrs: Record<string, string>) => void }) {
  const [rows, setRows] = useState<[string, string][]>(() => (Object.keys(value).length ? Object.entries(value) : [["", ""]]));
  const set = (i: number, k: 0 | 1, v: string) => setRows((r) => r.map((x, j) => (j === i ? ((k === 0 ? [v, x[1]] : [x[0], v]) as [string, string]) : x)));
  return (
    <div className="col gap-8 attrs-ed" style={{ width: 260 }}>
      {rows.map(([k, v], i) => (
        <div className="row" key={i} style={{ gap: 6 }}>
          <Input size="small" value={k} placeholder="属性" aria-label="属性名" onChange={(e) => set(i, 0, e.target.value)} />
          <Input size="small" value={v} placeholder="值" aria-label="属性值" onChange={(e) => set(i, 1, e.target.value)} />
          <button className="btn xs ghost icon" type="button" aria-label="删除属性" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      <div className="row between">
        <button className="btn xs ghost" type="button" onClick={() => setRows((r) => [...r, ["", ""]])}>
          <Icon name="plus" size={14} />
          添加
        </button>
        <button className="btn xs p" type="button" onClick={() => onSave(Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v.trim()])))}>
          保存
        </button>
      </div>
    </div>
  );
}

/* ---------- diff ---------- */

const KIND_VIEW: [DiffKind, string, string][] = [
  ["changed", "改动", "var(--warning-solid)"],
  ["confirmed", "确认", "var(--success-solid)"],
  ["rejected", "拒绝", "var(--error-solid)"],
  ["pending", "待办", "var(--text-4)"],
];

/** 预标差异 for spans and relations: model label vs human result per sentence (P3 DiffRows). */
function SpanDiffTab({ layer, docId, keep, onOpen }: { layer: Layer; docId: string | null; keep: (x: { annotator_id: string | null }) => boolean; onOpen: (idx: number) => void }) {
  const q = useSpanSentences(layer.id, docId, "all");
  const [filter, setFilter] = useState<DiffKind | "all">("all");
  const blocks = useMemo(() => spanDiffBlocks(q.data?.pages.flatMap((p) => p.items) ?? [], keep).map((b) => ({ ...b, c: diffCounts(b.toks) })), [q.data, keep]);
  const total = blocks.reduce((acc, b) => ({ changed: acc.changed + b.c.changed, confirmed: acc.confirmed + b.c.confirmed, rejected: acc.rejected + b.c.rejected, pending: acc.pending + b.c.pending }), { changed: 0, confirmed: 0, rejected: 0, pending: 0 });
  const shown = filter === "all" ? blocks : blocks.filter((b) => b.c[filter] > 0);
  return (
    <section className="card" aria-label="预标差异">
      <div className="card-head">
        <DiffKey modelSource={modelName(layer.source_model)} />
      </div>
      <div className="card-pad" style={{ paddingBottom: 6 }}>
        <div className="diff-sum" role="group" aria-label="差异计数">
          <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            全部 <b>{fmt(blocks.length)}</b> 句
          </button>
          {KIND_VIEW.map(([k, label, color]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(filter === k ? "all" : k)} data-kind={k}>
              <span className="dot" style={{ color }} />
              {label} <b>{fmt(total[k])}</b>
            </button>
          ))}
        </div>
      </div>
      <ErrorAlert error={q.error} style={{ margin: 16 }} />
      {q.isPending && docId ? (
        <Skeleton rows={4} />
      ) : shown.length === 0 && !q.error ? (
        <Empty icon="squaredashed" text="本文档没有片段" />
      ) : (
        <div className="diff-list">
          {shown.map(({ s, toks, c }, i) => (
            <div className="diff-blk" key={s.sentence_index} style={{ ["--i" as string]: Math.min(i, 12) }}>
              <div className="row">
                <span className="mono small muted grow ellipsis">
                  句 {s.sentence_index + 1} · {s.text}
                </span>
                {c.changed > 0 && <span className="tag t-warn">{c.changed} 处改动</span>}
                {c.rejected > 0 && <span className="tag t-err">{c.rejected} 处拒绝</span>}
                {c.pending > 0 && <span className="tag t-gray">{c.pending} 处待办</span>}
                <button className="btn xs ghost" type="button" onClick={() => onOpen(s.sentence_index)}>
                  <Icon name="edit" size={14} />
                  编辑
                </button>
              </div>
              <DiffRows tokens={toks} showKey={false} unit="处" />
            </div>
          ))}
        </div>
      )}
      {q.hasNextPage && (
        <div className="card-foot">
          <button className="btn s ghost" type="button" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage && <span className="spin" />}
            加载更多
          </button>
        </div>
      )}
    </section>
  );
}


/* ---------- sample mode (contracts/p8.md §五) ---------- */

const pctText = (v: number) => `${fmtFixed(v * 100, 1)}%`;

/** 已审阅 13 / 20（有效 11，排除 2）; once all are reviewed only their number where `short`. */
function reviewedText(s: Pick<SampleSummary, "sampled" | "reviewed" | "valid" | "rejected">, short = false): string {
  const of = short && s.reviewed > 0 && s.reviewed === s.sampled ? fmt(s.reviewed) : `${fmt(s.reviewed)} / ${fmt(s.sampled)}`;
  return `已审阅 ${of}${s.reviewed ? `（有效 ${fmt(s.valid)}，排除 ${fmt(s.rejected)}）` : ""}`;
}

function sampleStateView(item: SampleItem, labels: LabelDef[] | undefined): { text: string; cls: string } {
  const st = sampleState(item.span);
  if (st === "rejected") return { text: "排除", cls: "t-err" };
  if (st === "coded") return { text: labelName(labels, item.span.label), cls: "t-ok" };
  return { text: item.span.label ? `${labelName(labels, item.span.label)}?` : "未审阅", cls: "t-gray" };
}

/** Sample layer: hits one by one in sampling order (hit sentence and its translation), label keys, summary with 95% Wilson intervals. */
function SampleWorkspace({ layer, projectId, canAnnotate, readOnlyNote = "查看者只读", leftTop }: WorkspaceProps) {
  const isDemo = useIsDemo();
  const sample = sampleOf(layer) as SampleMeta;
  const [params, setParams] = useSearchParams();
  const itemsQ = useSampleItems(layer.id);
  const summary = useSampleSummary(layer.id);
  const labelSets = useLabelSets(projectId);
  const set = labelSets.data?.find((x) => x.id === layer.label_set_id);
  const labels = useMemo(() => set?.labels ?? [], [set]);
  const items = useMemo(() => itemsQ.data?.items ?? [], [itemsQ.data]);
  // a layer of before has its search only in its own record
  const own: SearchDefinition | null = sample.query && sample.scope ? { query: sample.query, scope: sample.scope, aligned: sample.aligned ?? undefined } : null;
  const searchText = useSearchText(projectId, itemsQ.data?.search ?? own);
  const act = useSampleActions(layer.id, projectId);
  const [filter, setFilter] = useState<"todo" | "all">("all");
  const [method, setMethod] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const nParam = Number(params.get("n") || 0);
  const firstTodo = items.find((x) => sampleState(x.span) === "todo")?.n;
  const cur = items.find((x) => x.n === (nParam || firstTodo)) ?? items[0];
  const valid = items.filter((x) => sampleState(x.span) === "coded").length;
  const rejected = items.filter((x) => sampleState(x.span) === "rejected").length;
  const allDone = items.length > 0 && valid + rejected === items.length;
  const shown = filter === "all" ? items : allDone ? [] : items.filter((x) => sampleState(x.span) === "todo" || x.n === cur?.n);

  function go(n: number) {
    setHint(null);
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set("n", String(n));
        q.delete("doc");
        q.delete("s");
        return q;
      },
      { replace: true },
    );
  }
  function move(delta: 1 | -1) {
    if (!cur) return;
    const i = items.findIndex((x) => x.n === cur.n);
    const next = items[Math.max(0, Math.min(items.length - 1, i + delta))];
    if (next) go(next.n);
  }
  /** After coding: the next unreviewed hit after the current one (wrapping), else the next one. */
  function advance() {
    if (!cur) return;
    const i = items.findIndex((x) => x.n === cur.n);
    for (let d = 1; d < items.length; d++) {
      const x = items[(i + d) % items.length];
      if (sampleState(x.span) === "todo") return go(x.n);
    }
    move(1);
  }
  function pick(label: string) {
    if (!cur || !canAnnotate) return;
    const sp = cur.span;
    if (sp.label === label && (sp.status === "confirmed" || sp.status === "modified")) return advance();
    void act(cur, sp.label === label && sp.status === "suggested" ? { action: "confirm" } : { action: "modify", label });
    advance();
  }
  function confirm() {
    if (!cur || !canAnnotate) return;
    if (cur.span.label === "") {
      setHint("先选择标签（数字键）");
      return;
    }
    if (cur.span.status === "suggested" || cur.span.status === "rejected") void act(cur, { action: "confirm" });
    advance();
  }
  function exclude() {
    if (!cur || !canAnnotate) return;
    if (cur.span.status !== "rejected") void act(cur, { action: "reject" });
    advance();
  }
  function run(cmd: SampleCommand) {
    // demo visitor: confirm, reject and label keys answer like a click on 确认 / 排除 (no 修改 button here)
    if (isDemo && cmd.type !== "move" && promptDemo(cmd.type === "reject" ? "annot-reject" : "annot-confirm")) return;
    if (cmd.type === "move") move(cmd.delta);
    else if (cmd.type === "label") pick(cmd.label);
    else if (cmd.type === "confirm") confirm();
    else exclude();
  }
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingTarget(e.target) || controlKey(e)) return;
      const cmd = sampleKeyCommand(e, labels);
      if (!cmd) return;
      e.preventDefault();
      runRef.current(cmd);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [labels]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollWithin(listRef.current, listRef.current?.querySelector(".sent.on"));
  }, [cur?.n, shown.length]);

  const sent = cur?.sentence;
  const a = sent && cur ? cur.span.start_cp - sent.start_cp : 0;
  const b = sent && cur ? cur.span.end_cp - sent.start_cp : 0;
  const view = cur ? sampleStateView(cur, labels) : null;

  const list = (
    <section className="card stream-card" aria-label="抽样命中">
      <div className="row between" style={{ padding: "2px 6px 8px" }}>
        <h2>抽样命中</h2>
        <div className="seg-mini" role="tablist" aria-label="命中范围">
          <button type="button" role="tab" aria-selected={filter === "todo"} onClick={() => setFilter("todo")}>
            未审阅
          </button>
          <button type="button" role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")}>
            全部
          </button>
        </div>
      </div>
      <div className="col gap-4 stream" ref={listRef}>
        {itemsQ.isPending ? (
          <Skeleton rows={5} />
        ) : shown.length === 0 ? (
          <Empty icon="circlecheck" text={filter === "todo" ? "已全部审阅" : "没有抽样命中"} />
        ) : (
          shown.map((x) => {
            const on = x.n === cur?.n;
            const v = sampleStateView(x, labels);
            return (
              <button
                key={x.n}
                className={`sent ${on ? "on" : ""} ${sampleState(x.span) !== "todo" ? "done" : ""}`}
                type="button"
                aria-current={on ? "true" : undefined}
                onClick={() => go(x.n)}
              >
                <span className="n">{x.n}</span>
                <span className="grow hit-text">
                  <HitSnippet item={x} />
                </span>
                <span className={`tag ${v.cls}`}>{v.text}</span>
              </button>
            );
          })
        )}
      </div>
    </section>
  );

  const editor = (
    <section className="card ed-card" aria-label="抽样编码">
      <div className="card-head">
        <h2>抽样编码</h2>
        <span className="sample-n">{reviewedText({ sampled: items.length || sample.n, reviewed: valid + rejected, valid, rejected })}</span>
        <span className="sample-q ellipsis" title={searchText}>
          {searchText}
        </span>
      </div>
      <div className="card-pad col gap-12">
        <ErrorAlert error={itemsQ.error ?? labelSets.error} />
        {!cur ? (
          itemsQ.isPending ? (
            <Skeleton rows={3} />
          ) : (
            <Empty icon="squaredashed" text="没有抽样命中" />
          )
        ) : (
          <>
            <div className="row" style={{ gap: 8 }}>
              <span className="mono small muted">
                第 {cur.n} 条 · {cur.document_title}
                {cur.span.sentence_index != null ? ` · 句 ${cur.span.sentence_index + 1}` : ""}
                {cur.sentence_end_index != null && cur.sentence_end_index !== cur.span.sentence_index ? `–${cur.sentence_end_index + 1}` : ""}
              </span>
              {view && <span className={`tag ${view.cls}`}>{view.text}</span>}
            </div>
            <p style={{ fontSize: 18, lineHeight: 1.8, margin: 0 }}>
              {sent ? (
                <>
                  {cpSlice(sent.text, 0, a)}
                  <mark>{cpSlice(sent.text, a, b)}</mark>
                  {cpSlice(sent.text, b, cpLength(sent.text))}
                </>
              ) : (
                <mark>{cur.span.text}</mark>
              )}
            </p>
            {cur.aligned?.map((al, k) => (
              <p key={k} className="sample-al">
                {al.language && <b>{al.language.toUpperCase()} · </b>}
                {al.text}
              </p>
            ))}
            {/* one row: 确认 / 排除 share the width, 上一条 / 下一条 stay compact on the right */}
            <div className="act sample">
              <DemoGuard action="annotate">
                <button className="btn ok" type="button" data-demo-key="annot-confirm" disabled={!canAnnotate && !isDemo} onClick={confirm}>
                  <Icon name="check" size={14} />
                  确认<span className="kbd">Enter</span>
                </button>
              </DemoGuard>
              <DemoGuard action="annotate">
                <button className="btn danger" type="button" data-demo-key="annot-reject" disabled={!canAnnotate && !isDemo} onClick={exclude}>
                  <Icon name="x" size={14} />
                  排除<span className="kbd">X</span>
                </button>
              </DemoGuard>
              <button className="btn s ghost" type="button" onClick={() => move(-1)}>
                上一条<span className="kbd">K</span>
              </button>
              <button className="btn s ghost" type="button" onClick={() => move(1)}>
                下一条<span className="kbd">J</span>
              </button>
            </div>
            {hint && (
              <span className="small" role="status">
                {hint}
              </span>
            )}
            {!canAnnotate && !isDemo && <span className="small muted">{readOnlyNote}</span>}
          </>
        )}
      </div>
    </section>
  );

  return (
    <div className="ws">
      <div className="col gap-16 ws-left" style={{ minWidth: 0 }}>
        {leftTop}
        {list}
      </div>
      <div className="col gap-16 ws-center" style={{ minWidth: 0 }}>
        {editor}
        <SampleSummaryCard layer={layer} data={summary.data} error={summary.error} pending={summary.isPending} onMethod={() => setMethod(true)} />
      </div>
      <aside className="col gap-16" aria-label="标签">
        <LabelPanel
          set={set}
          current={cur && cur.span.status !== "rejected" && cur.span.label ? cur.span.label : null}
          disabled={!canAnnotate || !cur}
          colors="set"
          onPick={(l) => pick(labelValue(l))}
        />
      </aside>
      {method && <MethodAppendix projectId={projectId} layerIds={[layer.id]} onClose={() => setMethod(false)} />}
    </div>
  );
}

/** The hit in its sentence for the hit list: left context cut to a few characters so the hit stays on the first line.
 * A word the cut goes through is left out whole. */
function HitSnippet({ item }: { item: SampleItem }) {
  const sent = item.sentence;
  if (!sent) return <b className="hit">{item.span.text}</b>;
  const a = item.span.start_cp - sent.start_cp;
  const b = item.span.end_cp - sent.start_cp;
  const left = a > 14 ? `…${cpSlice(sent.text, a - 11, a).replace(/^(\p{Script=Latin}+|.)/su, "")}` : cpSlice(sent.text, 0, a);
  return (
    <>
      {left}
      <b className="hit">{cpSlice(sent.text, a, b)}</b>
      {cpSlice(sent.text, b, cpLength(sent.text))}
    </>
  );
}

/** 全部命中 1,000 · 抽样 100 · 已审阅 100（有效 50，排除 50）· 估计有效命中约 500 条 (contracts/p15-a.md §2.5). */
export function summaryLine(s: SampleSummary): string {
  const valid = s.exhaustive ? `有效命中 ${fmt(s.valid)} 条` : s.estimate_valid != null ? `估计有效命中约 ${fmt(s.estimate_valid)} 条` : null;
  const parts = [s.total_hits != null ? `全部命中 ${fmt(s.total_hits)}` : null, `抽样 ${fmt(s.sampled)}`, reviewedText(s, true)].filter(Boolean).join(" · ");
  return valid ? `${parts}· ${valid}` : parts;
}

/** The labels of a sample, first as a share of its valid hits; with all drawn hits reviewed also as hits of the whole
 * search: estimated with an interval, or counted when nothing was left out of the sample. */
function SampleSummaryCard({ layer, data, error, pending, onMethod }: { layer: Layer; data: SampleSummary | undefined; error: unknown; pending: boolean; onMethod: () => void }) {
  const done = !!data && data.reviewed > 0 && data.reviewed === data.sampled;
  const whole = done && !data.outdated;
  const interval = whole && !data.exhaustive;
  const shareOf = data?.reviewed ? `（共 ${fmt(data.valid)} 条${done ? "" : `，基于已审阅 ${fmt(data.reviewed)} / ${fmt(data.sampled)} 条`}）` : "";
  return (
    <section className="card" aria-label="抽样汇总">
      <div className="card-head">
        <h2>汇总</h2>
        <div className="grow" />
        <InsertTable source={data ? { layer, summary: data } : null} />
        <DemoGuard action="methods">
          <button className="btn s" type="button" onClick={onMethod}>
            <Icon name="info" size={14} />
            方法说明
          </button>
        </DemoGuard>
      </div>
      <ErrorAlert error={error} style={{ margin: 16 }} />
      {data?.notice && <OutdatedNote text={data.notice} style={{ margin: "16px 16px 0" }} />}
      {pending ? (
        <Skeleton rows={3} />
      ) : data ? (
        <>
          <p className="sample-sum">{summaryLine(data)}</p>
          <table className="tbl sample-tbl">
            <thead>
              <tr>
                <th>标签</th>
                <th className="r">条数</th>
                <th className="r">
                  占有效例句<span className="of">{shareOf}</span>
                  {interval && <span className="ci">95% 区间</span>}
                </th>
                {whole && (
                  <th className="r">
                    {data.exhaustive ? "全库条数" : "估计全库条数"}
                    {!data.exhaustive && <span className="of">（按已审阅 {fmt(data.reviewed)} 条推算）</span>}
                    {interval && <span className="ci">95% 区间</span>}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.labels.map((r) => (
                <tr key={r.label}>
                  <td>{r.name}</td>
                  <td className="r num">{fmt(r.count)}</td>
                  <td className="r num">
                    {r.pct == null ? "—" : pctText(r.pct)}
                    {interval && r.ci_low != null && r.ci_high != null && `（${pctText(r.ci_low)}–${pctText(r.ci_high)}）`}
                  </td>
                  {whole && (
                    <td className="r num">
                      {r.estimate == null ? "—" : data.exhaustive ? fmt(r.estimate) : `约 ${fmt(r.estimate)}`}
                      {interval && r.estimate_low != null && r.estimate_high != null && `（${fmt(r.estimate_low)}–${fmt(r.estimate_high)}）`}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </section>
  );
}
