import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Select, Tabs } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api, type Alignment, type Layer, type SentencePair } from "../../api";
import { toggleLink, type LinkGroup } from "../../components/annot/align";
import { AlignGraph } from "../../components/annot/AlignGraph";
import { Empty, Skeleton } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { Icon } from "../../components/Icon";
import { useCorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { AgreementTab } from "./Agreement";
import { AlignmentStatsCard } from "./AlignStats";
import { useLayerDocs } from "./data";
import { useAlignActions, useAlignPair, useAlignPairs, useAnnotatorView } from "./spanData";
import { fmtScore, isSuggested, pairDone, tokenForms } from "./spanModel";
import { controlKey, Stream, typingTarget } from "./Stream";
import { StatsTab } from "./Tabs";
import { sourceText, statusView } from "./Workspace";
import { DemoGuard, promptDemo, useIsDemo } from "../demo/demo";

type Tab = "edit" | "stats" | "agreement";

/** GET /layers/{id}/target-sentences: a page of the target document's sentences in order. */
interface TargetPage {
  items: { sentence_index: number; text: string }[];
  total: number;
  next_start: number | null;
}

const TARGET_PAGE = 100;

const groupsOf = (alignments: Alignment[]): LinkGroup[] =>
  alignments.filter((a) => a.level !== "sentence").map((a) => ({ id: a.id, src: a.src_tokens ?? [], tgt: a.tgt_tokens ?? [], status: a.status }));

/** Bilingual alignment review: source and target columns, word links toggled by clicking, sentence target select. */
export default function AlignWorkspace({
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
  const docs = useLayerDocs(layer.id);
  const seenStatus = useRef(layer.status);
  useEffect(() => {
    if (seenStatus.current === layer.status) return;
    seenStatus.current = layer.status;
    qc.invalidateQueries({ queryKey: ["layer-docs", layer.id] });
    qc.invalidateQueries({ queryKey: ["align-pairs", layer.id] });
  }, [layer.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const corpora = useCorpora(projectId);
  const cname = (id: string | null | undefined) => corpora.data?.items.find((c) => c.id === id)?.name ?? "";
  const word = layer.level !== "sentence";
  const docList = docs.data ?? [];
  const docParam = params.get("doc");
  const docId =
    docParam && (!docs.data || docList.some((d) => d.document_id === docParam))
      ? docParam
      : ((docList.find((d) => d.pending > 0) ?? docList[0])?.document_id ?? null);
  const doc = docList.find((d) => d.document_id === docId);

  const list = useAlignPairs(layer.id, docId);
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const sParam = params.get("s");
  const sIdx = sParam != null && sParam !== "" && docParam === docId ? Number(sParam) : (items[0]?.src.sentence_index ?? null);
  const annot = useAnnotatorView(layer, canManage, projectId);
  // A source sentence can have several targets (one pair each) or none (tgt null).
  const listPairs = useMemo(() => items.filter((p) => p.src.sentence_index === sIdx), [items, sIdx]);
  // A pair opened by link (AlignmentGraph card, search inspector) may lie beyond the loaded pages.
  const one = useAlignPair(layer.id, docId, sIdx, listPairs.length === 0 && !list.isPending && sIdx != null);
  const pairs = listPairs.length ? listPairs : (one.data ?? []);
  const srcRows = useMemo(() => {
    const m = new Map<number, SentencePair[]>();
    for (const p of items) m.set(p.src.sentence_index, [...(m.get(p.src.sentence_index) ?? []), p]);
    return [...m.values()];
  }, [items]);
  const mine = (p: SentencePair) => p.alignments.filter(annot.keep);
  const here = pairs.flatMap(mine);
  const suggested = here.filter(isSuggested).length;
  const remaining = docList.reduce((n, d) => n + d.pending, 0);
  const fallbackTgtDoc = items.find((p) => p.tgt)?.tgt?.document_id;
  const act = useAlignActions(layer.id, projectId);
  const [tab, setTab] = useState<Tab>(() => (["stats", "agreement"].includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "edit"));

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

  async function movePair(delta: 1 | -1) {
    const keys = srcRows.map((r) => r[0].src.sentence_index);
    const i = keys.indexOf(sIdx ?? -1);
    if (delta > 0 && i === keys.length - 1 && list.hasNextPage) {
      const r = await list.fetchNextPage();
      const n = (r.data?.pages.flatMap((p) => p.items) ?? []).find((p) => p.src.sentence_index > (sIdx ?? -1));
      if (n) go(docId, n.src.sentence_index);
      return;
    }
    if (delta > 0 && i === keys.length - 1) {
      const k = docList.findIndex((d) => d.document_id === docId);
      const next = docList.slice(k + 1).find((d) => d.pending > 0) ?? docList[k + 1];
      if (next) go(next.document_id, null);
      return;
    }
    const n = keys[i < 0 ? 0 : Math.max(0, Math.min(keys.length - 1, i + delta))];
    if (n != null && n !== sIdx) go(docId, n);
  }

  /** Word links: optimistic groups, then the API operations in order. */
  function toggle(p: SentencePair, i: number, j: number) {
    if (!canAnnotate) return;
    const groups = groupsOf(mine(p));
    const { ops, next } = toggleLink(groups, i, j);
    const keepOthers = p.alignments.filter((a) => !groups.some((g) => g.id === a.id));
    const asAlign = (g: LinkGroup): Alignment => {
      const old = p.alignments.find((a) => a.id === g.id);
      return old
        ? { ...old, src_tokens: g.src, tgt_tokens: g.tgt, status: g.status }
        : { id: g.id, level: "word", src_tokens: g.src, tgt_tokens: g.tgt, score: null, source: "human", status: "confirmed", revision: 0, annotator_id: annot.value };
    };
    act.setAlignments(p, [...keepOthers, ...next.map(asAlign)]);
    let tmp = 0;
    void act.run(
      ops.map((op) => () => {
        if (op.op === "create") return act.create(p, `tmp:${tmp++}`, { src_tokens: op.src, tgt_tokens: op.tgt });
        const a = p.alignments.find((x) => x.id === op.id)!;
        return op.op === "reject" ? act.patchOne(p, a, { action: "reject" }) : act.patchOne(p, a, { action: "modify", src_tokens: op.src, tgt_tokens: op.tgt });
      }),
    );
  }

  function setAll(status: "confirmed" | "rejected") {
    if (!canAnnotate) return;
    const steps: (() => Promise<unknown>)[] = [];
    for (const p of pairs) {
      const todo = mine(p).filter((a) => (status === "confirmed" ? a.status === "suggested" : a.status !== "rejected"));
      if (!todo.length) continue;
      act.setAlignments(p, p.alignments.map((a) => (todo.includes(a) ? { ...a, status } : a)));
      for (const a of todo) steps.push(() => act.patchOne(p, a, { action: status === "confirmed" ? "confirm" : "reject" }));
    }
    if (steps.length) void act.run(steps);
  }

  const sentRow = (p: SentencePair) => mine(p).find((a) => a.level === "sentence");
  /** Target sentences of the current source sentence that are aligned (pair row not rejected). */
  const activeTargets = pairs.filter((p) => p.tgt && sentRow(p) && sentRow(p)!.status !== "rejected").map((p) => p.tgt!.sentence_index);
  const tgtDoc = pairs.find((p) => p.tgt)?.tgt?.document_id ?? fallbackTgtDoc;
  // Target choices: a page from a little before the current targets (or the source position); a number typed in the
  // box jumps to that sentence, other text searches the target document.
  const [tInput, setTInput] = useState("");
  const [tq, setTq] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTq(tInput.trim()), 300);
    return () => clearTimeout(t);
  }, [tInput]);
  const near = Math.max(0, (activeTargets.length ? Math.min(...activeTargets) : (sIdx ?? 0)) - 20);
  const jump = /^\d+$/.test(tq) ? Math.max(Number(tq) - 1, 0) : null;
  const firstStart = jump ?? (tq ? 0 : near);
  const targets = useInfiniteQuery({
    queryKey: ["align-targets", layer.id, tgtDoc, jump == null ? tq : "", firstStart],
    queryFn: ({ pageParam }) =>
      api.get<TargetPage>(`/layers/${layer.id}/target-sentences`, { document_id: tgtDoc, start: pageParam, page_size: TARGET_PAGE, ...(tq && jump == null ? { q: tq } : {}) }),
    initialPageParam: firstStart,
    getNextPageParam: (last) => last.next_start ?? undefined,
    enabled: !word && !!tgtDoc && tab === "edit",
    staleTime: 5 * 60 * 1000,
  });
  const targetItems = targets.data?.pages.flatMap((p) => p.items) ?? [];
  const targetTotal = targets.data?.pages[0]?.total;

  /**
   * Sentence level: the source sentence's targets become `next` — 1:1, 1:n (several), none (empty); n:1 is the same
   * target chosen for several source sentences. New targets are created, dropped ones rejected, re-chosen ones confirmed.
   */
  function setTargets(next: number[]) {
    if (!canAnnotate || !pairs.length || !tgtDoc) return;
    const steps: (() => Promise<unknown>)[] = [];
    const have = new Set<number>();
    for (const p of pairs) {
      const r = sentRow(p);
      if (!p.tgt || !r) continue;
      have.add(p.tgt.sentence_index);
      const want = next.includes(p.tgt.sentence_index);
      if (!want && r.status !== "rejected") steps.push(() => act.patchOne(p, r, { action: "reject" }));
      if (want && r.status === "rejected") steps.push(() => act.patchOne(p, r, { action: "confirm" }));
    }
    for (const i of next) if (!have.has(i)) steps.push(() => act.create(pairs[0], `tmp:${i}`, { tgt_document_id: tgtDoc, tgt_sentence_index: i }));
    if (!steps.length) return;
    void act.run(steps).then((ok) => {
      // a new target is a new pair: reload so the editor and the right panel show it
      void qc.invalidateQueries({ queryKey: ["align-pairs", layer.id, docId] });
      void qc.invalidateQueries({ queryKey: ["align-one", layer.id, docId] });
      return ok;
    });
  }

  const runRef = useRef({ setAll, movePair, isDemo });
  runRef.current = { setAll, movePair, isDemo };
  useEffect(() => {
    if (tab !== "edit") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (controlKey(e)) return;
      const k = e.key.toLowerCase();
      // demo visitor: Enter / Del answer like a click on 确认 / 拒绝 (the 登录后可标注 popover)
      const demoKey = e.key === "Enter" ? "annot-confirm" : e.key === "Delete" || e.key === "Backspace" ? "annot-reject" : null;
      if (runRef.current.isDemo && demoKey && promptDemo(demoKey)) {
        e.preventDefault();
        return;
      }
      if (e.key === "Enter") {
        runRef.current.setAll("confirmed");
        void runRef.current.movePair(1);
      } else if (e.key === "Delete" || e.key === "Backspace") runRef.current.setAll("rejected");
      else if (k === "j") void runRef.current.movePair(1);
      else if (k === "k") void runRef.current.movePair(-1);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tab]);

  /** Target sentence choices: the loaded pages of the target document, plus the chosen targets (always shown). */
  function targetOptions() {
    const seen = new Map<number, string>();
    if (!tq) for (const p of items) if (p.tgt && p.tgt.document_id === tgtDoc) seen.set(p.tgt.sentence_index, p.tgt.text);
    for (const p of pairs) if (p.tgt && p.tgt.document_id === tgtDoc) seen.set(p.tgt.sentence_index, p.tgt.text);
    for (const t of targetItems) seen.set(t.sentence_index, t.text);
    return [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([i, t]) => ({ value: i, label: `句 ${i + 1} · ${t}`, short: `句 ${i + 1}` }));
  }

  const stream = (
    <Stream
      title="句对"
      unit="句对"
      docs={docList}
      docsPending={docs.isPending}
      docId={docId}
      onDoc={(v) => go(v, null)}
      items={srcRows.map((r) => ({ key: r[0].src.sentence_index, text: r[0].src.text, done: r.every((p) => pairDone(mine(p))) }))}
      current={sIdx}
      onPick={(k) => go(docId, k)}
      loading={list.isPending}
      error={docs.error ?? list.error}
      hasMore={list.hasNextPage}
      loadingMore={list.isFetchingNextPage}
      onMore={() => list.fetchNextPage()}
    />
  );

  const pairHead = (p: SentencePair) => {
    const al = mine(p);
    const sent = al.find((a) => a.level === "sentence");
    const score = sent?.score ?? (al.length === 1 ? al[0].score : null);
    return (
      <div className="row small bi-head">
        <span className="mono muted grow ellipsis">{p.tgt ? `句 ${p.src.sentence_index + 1} ↔ 句 ${p.tgt.sentence_index + 1}` : `句 ${p.src.sentence_index + 1}`}</span>
        {sent && <span className={`tag ${statusView[sent.status].cls}`}>{statusView[sent.status].label}</span>}
        {sent && <span className="muted">{sourceText(sent.source, layer.source_model)}</span>}
        {score != null && (
          <span className="muted">
            候选分数 <b className="mono">{fmtScore(score)}</b>
          </span>
        )}
      </div>
    );
  };

  const editor = (
    <section className="card ed-card" aria-label="双语对照">
      <div className="card-head">
        <h2>{word ? "词对齐" : "句对齐"}</h2>
        {sIdx != null && (
          <span className="mono small muted ellipsis" style={{ maxWidth: 240 }}>
            {doc?.title ?? docId} · 句 {sIdx + 1}
          </span>
        )}
        {pairs.length > 0 && <span className={`tag ${suggested ? "t-run" : "t-ok"}`}>{suggested ? `${suggested} 条建议` : "已确认"}</span>}
        <div className="grow" />
        <span className="remain-head">
          剩余 <b className="num">{fmt(remaining)}</b> 句
        </span>
        {annot.options.length > 0 && (
          <Select size="small" style={{ width: 150 }} aria-label="标注者" value={annot.value ?? ""} options={annot.options} onChange={(v: string) => annot.setValue(v || null)} />
        )}
        <div className="legend">
          <span>
            <span className="lg-s" />
            建议
          </span>
          <span>
            <span className="lg-c" />
            已确认
          </span>
        </div>
        {pairs[0] && (
          <PinButton
            input={{ kind: "text", ref: { document_id: pairs[0].src.document_id }, text: `${pairs[0].src.text} ↔ ${pairs.map((p) => p.tgt?.text ?? "").join(" ")}`, source: `${layer.name} · 句 ${pairs[0].src.sentence_index + 1}` }}
          />
        )}
      </div>
      <div className="col card-pad">
        {!docId ? (
          <Empty icon="folderopen" text={docs.isPending ? "加载中" : "该层没有文档"} />
        ) : pairs.length === 0 ? (
          list.isPending || one.isFetching ? <Skeleton rows={4} /> : <Empty icon="languages" text="选择句对" />
        ) : (
          pairs.map((p) => (
            <div className="bi-pair" key={`${p.tgt?.document_id}:${p.tgt?.sentence_index}`}>
              {pairHead(p)}
              {word && p.tgt ? (
                <>
                  <div className="row small muted">
                    <span className="grow ellipsis">{cname(layer.src_corpus_id) || "原文"}</span>
                    <span className="grow ellipsis" style={{ textAlign: "right" }}>
                      {cname(layer.tgt_corpus_id) || "译文"}
                    </span>
                  </div>
                  <AlignGraph
                    key={`${docId}:${sIdx}:${p.tgt.sentence_index}`}
                    src={tokenForms(p.src.tokens)}
                    tgt={tokenForms(p.tgt.tokens)}
                    links={groupsOf(mine(p)).map((g) => ({ key: String(g.id), src: g.src, tgt: g.tgt, status: g.status }))}
                    onToggle={canAnnotate ? (i, j) => toggle(p, i, j) : undefined}
                  />
                </>
              ) : (
                <div className="sent-pair">
                  <div className="sp-src">{p.src.text}</div>
                  <div className={`sp-link ${mine(p).find((a) => a.level === "sentence")?.status ?? "none"}`} aria-hidden />
                  <div className="sp-tgt">{p.tgt ? p.tgt.text : <span className="muted">未对齐</span>}</div>
                </div>
              )}
            </div>
          ))
        )}
        {!word && pairs.length > 0 && (
          <div className="row small" style={{ gap: 8, marginTop: 4 }}>
            <span className="muted" style={{ flexShrink: 0 }}>
              目标句
            </span>
            <Select
              mode="multiple"
              size="small"
              style={{ flex: 1, minWidth: 0 }}
              aria-label="目标句"
              placeholder="未对齐"
              disabled={!canAnnotate || !tgtDoc}
              loading={targets.isFetching}
              value={activeTargets}
              options={targetOptions()}
              optionLabelProp="short"
              showSearch
              filterOption={false}
              searchValue={tInput}
              onSearch={setTInput}
              onBlur={() => setTInput("")}
              notFoundContent={targets.isFetching ? "加载中" : "没有匹配的句子"}
              onChange={(v: number[]) => setTargets(v)}
              onPopupScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24 && targets.hasNextPage && !targets.isFetchingNextPage) void targets.fetchNextPage();
              }}
              popupRender={(menu) => (
                <>
                  {menu}
                  {targetTotal != null && (
                    <div className="small muted" style={{ padding: "4px 12px" }}>
                      {tq && jump == null ? `匹配 ${fmt(targetTotal)} 句` : `共 ${fmt(targetTotal)} 句，输入句号跳转或输入文字查找`}
                    </div>
                  )}
                </>
              )}
            />
          </div>
        )}
      </div>
    </section>
  );

  const right = (
    <aside className="col gap-16" aria-label="当前句对">
      <section className="card card-pad col gap-12 cur-card" aria-label="当前">
        <div className="row between">
          <h2>当前</h2>
          {pairs.length > 0 && <span className={`tag ${suggested ? "t-run" : "t-ok"}`}>{suggested ? "待确认" : "已完成"}</span>}
        </div>
        {pairs.length ? (
          <>
            <dl className="kv" style={{ gridTemplateColumns: "64px 1fr", margin: 0 }}>
              <dt>目标句</dt>
              <dd>
                {word ? (
                  pairs.filter((p) => p.tgt).map((p) => `句 ${p.tgt!.sentence_index + 1}`).join("、") || "未对齐"
                ) : activeTargets.length ? (
                  <span className="tgt-list">
                    {[...activeTargets].sort((a, b) => a - b).map((i) => (
                      <span key={i} className="tag t-gray">
                        句 {i + 1}
                      </span>
                    ))}
                    {activeTargets.length > 1 && <span className="small muted">1:{activeTargets.length}</span>}
                  </span>
                ) : (
                  "未对齐"
                )}
              </dd>
              {word && (
                <>
                  <dt>词对</dt>
                  <dd className="num">{fmt(groupsOf(here).filter((g) => g.status !== "rejected").reduce((n, g) => n + g.src.length * g.tgt.length, 0))}</dd>
                </>
              )}
            </dl>
            <div className="act two">
              <DemoGuard action="annotate">
                <button
                  className="btn ok"
                  type="button"
                  data-demo-key="annot-confirm"
                  disabled={!canAnnotate && !isDemo}
                  onClick={() => {
                    setAll("confirmed");
                    void movePair(1);
                  }}
                >
                  <Icon name="check" size={14} />
                  确认<span className="kbd">Enter</span>
                </button>
              </DemoGuard>
              <DemoGuard action="annotate">
                <button className="btn danger" type="button" data-demo-key="annot-reject" disabled={!canAnnotate && !isDemo} onClick={() => setAll("rejected")}>
                  <Icon name="x" size={14} />
                  拒绝<span className="kbd">Del</span>
                </button>
              </DemoGuard>
            </div>
            <div className="remain">
              <span className="small muted">本句</span>
              <span className="num">{suggested}</span>
              <span className="small muted">条待确认</span>
            </div>
          </>
        ) : (
          <span className="small muted">选择句对</span>
        )}
        {!canAnnotate && !isDemo && <div className="small muted">{readOnlyNote}</div>}
      </section>
      <section className="card card-pad" aria-label="快捷键">
        <div className="row" style={{ marginBottom: 10 }}>
          <Icon name="keyboard" size={14} className="muted" />
          <h2>快捷键</h2>
        </div>
        <div className="keys">
          {word && (
            <>
              <span>加 / 删连线</span>
              <span className="small">点原词，再点译词</span>
            </>
          )}
          <span>确认 / 拒绝</span>
          <span>
            <span className="kbd">Enter</span> <span className="kbd">Del</span>
          </span>
          <span>上一句 / 下一句</span>
          <span>
            <span className="kbd">K</span> <span className="kbd">J</span>
          </span>
        </div>
      </section>
    </aside>
  );

  const tabs = [
    { key: "edit", label: <span className="row" style={{ gap: 6 }}><Icon name="columns" size={14} />双语对照</span> },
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
        <Tabs className="stat-tabs" activeKey={tab} onChange={(k) => setTab(k as Tab)} items={tabs} />
        <div className="panel-in" key={tab}>
          {tab === "edit" ? (
            editor
          ) : tab === "stats" ? (
            <div className="col gap-20">
              <AlignmentStatsCard projectId={projectId} layers={layers.filter((l) => l.id === layer.id)} initial={layer.id} />
              <StatsTab layer={layer} />
            </div>
          ) : (
            <AgreementTab layer={layer} labels={[]} canAdjudicate={canManage} />
          )}
        </div>
      </div>
      {tab === "edit" && right}
    </div>
  );
}

