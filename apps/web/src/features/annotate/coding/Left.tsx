import { useQueries } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LayerDocument } from "../../../api";
import { Empty, ErrorAlert, Skeleton, Tip } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { segmentOf, sentencesQuery } from "../../../components/reading";
import { fmt } from "../../../lib/format";
import { scrollWithin } from "../../../components/annot/scroll";
import type { Scope } from "./Cards";
import type { Labels } from "./model";
import { Seg } from "./Seg";

const PAGE = 200;

/** How much of a long list is drawn: more of it when its end comes near. */
function useGrowing(length: number, least = 0) {
  const [limit, setLimit] = useState(PAGE);
  const to = Math.max(limit, least);
  const onScroll = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    if (to < length && el.scrollHeight - el.scrollTop - el.clientHeight < 400) setLimit(to + PAGE);
  };
  return { to, onScroll };
}

/** The left column of the coding page (contracts/p20.md §2.5): the documents of the layer, or what is left of this one. */
export function Documents({ docs, current, todo, onDocument, children, error, onRetry }: { docs: LayerDocument[] | undefined; current: string | null; todo: number | null; onDocument: (id: string) => void; children: React.ReactNode; error: unknown; onRetry: () => void }) {
  const [tab, setTab] = useState<"docs" | "todo">("docs");
  const [q, setQ] = useState<string | null>(null);
  const needle = q?.trim().toLowerCase() ?? "";
  const shown = useMemo(() => (needle ? (docs ?? []).filter((d) => d.title.toLowerCase().includes(needle)) : (docs ?? [])), [docs, needle]);
  const at = shown.findIndex((d) => d.document_id === current);
  const { to, onScroll } = useGrowing(shown.length, at + 20);
  const list = useRef<HTMLDivElement>(null);
  const read = !!docs;
  useLayoutEffect(() => {
    if (list.current) scrollWithin(list.current, list.current.querySelector(".on"));
  }, [current, read, tab]);
  return (
    <section className="cd-pane" aria-label="文档">
      <header className="cd-ph">
        <Seg
          label="文档"
          value={tab}
          onChange={setTab}
          options={[
            { value: "docs", label: "文档" },
            {
              value: "todo",
              label: <>待办{todo !== null && <span className="num">{fmt(todo)}</span>}</>,
            },
          ]}
        />
        <span className="grow" />
        {tab === "docs" && (
          <Tip title="查找文档">
            <button type="button" className={`cd-ib${q !== null ? " on" : ""}`} aria-label="查找文档" aria-expanded={q !== null} onClick={() => setQ(q === null ? "" : null)}>
              <Icon name="search" size={14} />
            </button>
          </Tip>
        )}
      </header>
      {tab === "docs" && q !== null && (
        <div className="cd-find">
          <input className="input" autoFocus value={q} placeholder="标题" aria-label="按标题查找" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setQ(null))} />
        </div>
      )}
      <div className="cd-pb">
        {tab === "todo" ? (
          children
        ) : error && !docs ? (
          <div className="cd-fault">
            <ErrorAlert error={error}>
              <button type="button" className="btn xs" onClick={onRetry}>
                重试
              </button>
            </ErrorAlert>
          </div>
        ) : !docs ? (
          <Skeleton rows={6} />
        ) : !shown.length ? (
          <Empty icon="folderopen" text={docs.length ? "没有匹配的文档" : "该层没有文档"} />
        ) : (
          <div className="cd-tree" ref={list} onScroll={onScroll}>
            {shown.slice(0, to).map((d) => {
              const on = d.document_id === current;
              return (
                <button key={d.document_id} type="button" className={`cd-tr${on ? " on" : ""}`} aria-current={on || undefined} title={d.title} onClick={() => onDocument(d.document_id)}>
                  <Icon name="filetext" size={14} />
                  <span className="grow ellipsis">{d.title}</span>
                  <span className={`num${d.sentences > 0 && d.done >= d.sentences ? " ok" : ""}`}>
                    {fmt(d.done)} / {fmt(d.sentences)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

/** The sentences not finished yet. Those of another segment of a long document are read as the list comes to them. */
export function Todo({ corpusId, documentId, total, done, current, onLine, onNext }: { corpusId: string; documentId: string; total: number; done: ReadonlySet<number>; current: number | null; onLine: (idx: number) => void; onNext: (() => void) | null }) {
  const open = useMemo(() => Array.from({ length: total }, (_, i) => i).filter((i) => !done.has(i)), [total, done]);
  const { to, onScroll } = useGrowing(open.length, current === null ? 0 : open.indexOf(current) + 20);
  const shown = open.slice(0, to);
  const segments = [...new Set(shown.map(segmentOf))];
  const read = useQueries({ queries: segments.map((from) => sentencesQuery(corpusId, documentId, from)) });
  const text = (idx: number) => read[segments.indexOf(segmentOf(idx))]?.data?.items[idx - segmentOf(idx)]?.text ?? "";
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (list.current) scrollWithin(list.current, list.current.querySelector(".on"));
  }, [current]);
  if (!open.length)
    return (
      <Empty icon="check" text="本篇没有待办">
        {onNext && (
          <button type="button" className="btn s" onClick={onNext}>
            下一篇待办
          </button>
        )}
      </Empty>
    );
  return (
    <div className="cd-tree" ref={list} onScroll={onScroll}>
      {shown.map((idx) => (
        <button key={idx} type="button" className={`cd-tr${idx === current ? " on" : ""}`} aria-current={idx === current || undefined} onClick={() => onLine(idx)}>
          <span className="cd-no num">{fmt(idx + 1)}</span>
          <span className="grow ellipsis">{text(idx).slice(0, 80)}</span>
        </button>
      ))}
    </div>
  );
}

/** The labels of the layer with their counts; a click keeps the spans of one. */
export function LabelTree({ labels, counts, scope, onScope, label, onLabel, ready, error, onRetry }: { labels: Labels; counts: ReadonlyMap<string, number>; scope: Scope; onScope: (s: Scope) => void; label: string | null; onLabel: (l: string | null) => void; ready: boolean; error: unknown; onRetry: () => void }) {
  return (
    <section className="cd-pane" aria-label="标签">
      <header className="cd-ph">
        <h2>标签</h2>
        <span className="grow" />
        <Seg
          label="计数范围"
          value={scope}
          onChange={onScope}
          options={[
            { value: "doc", label: "本篇" },
            { value: "layer", label: "全层" },
          ]}
        />
      </header>
      <div className="cd-pb">
        {error && !ready ? (
          <div className="cd-fault">
            <ErrorAlert error={error}>
              <button type="button" className="btn xs" onClick={onRetry}>
                重试
              </button>
            </ErrorAlert>
          </div>
        ) : !ready ? (
          <Skeleton rows={8} />
        ) : !labels.list.length ? (
          <Empty icon="tags" text="这个标签集没有标签" />
        ) : (
          <div className="cd-tree">
            {labels.list.map((l) => {
              const n = counts.get(l.value) ?? 0;
              const row = (
                <button type="button" className={`cd-tr${label === l.value ? " on" : ""}`} data-c={l.color} style={{ ["--d" as string]: l.depth }} aria-pressed={label === l.value} onClick={() => onLabel(label === l.value ? null : l.value)}>
                  <i className="cd-sw" />
                  <span className="grow ellipsis">{l.name}</span>
                  {l.key && <kbd>{l.key}</kbd>}
                  <span className={`num${n ? "" : " z"}`}>{fmt(n)}</span>
                </button>
              );
              return (
                <Tip key={l.value} title={l.description && l.description !== l.name ? l.description : null}>
                  {row}
                </Tip>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
