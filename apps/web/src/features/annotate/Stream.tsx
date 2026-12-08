import { Select } from "antd";
import { useCallback, useEffect, useRef } from "react";
import type { LayerDocument } from "../../api";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { fmt } from "../../lib/format";
import { scrollWithin } from "../../components/annot/scroll";

export { scrollWithin };

export interface StreamItem {
  key: number;
  text: string;
  done: boolean;
}

/** Left column of the span and alignment workspaces: document select, pending/all filter and the sentence (pair) list. */
export function Stream({
  title,
  unit,
  docs,
  docsPending,
  docId,
  onDoc,
  filter,
  onFilter,
  items,
  current,
  onPick,
  loading,
  error,
  hasMore,
  loadingMore,
  onMore,
}: {
  title: string;
  unit: string;
  docs: LayerDocument[];
  docsPending: boolean;
  docId: string | null;
  onDoc: (id: string) => void;
  filter?: "pending" | "all";
  onFilter?: (f: "pending" | "all") => void;
  items: StreamItem[];
  current: number | null;
  onPick: (key: number) => void;
  loading: boolean;
  error: unknown;
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const doc = docs.find((d) => d.document_id === docId);
  useEffect(() => {
    scrollWithin(ref.current, ref.current?.querySelector(".sent.on"));
  }, [current, docId, items.length]);
  // A sentence opened further down (link, 统计 → 回到例句): load the list up to it so it shows and is highlighted.
  const lastKey = items[items.length - 1]?.key;
  useEffect(() => {
    if (loadsUpTo(current, lastKey, items.some((x) => x.key === current), hasMore, loadingMore)) onMore();
  }, [current, lastKey, hasMore, loadingMore]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card stream-card" aria-label={title}>
      <div className="row between" style={{ padding: "2px 6px 8px" }}>
        <h2>{title}</h2>
        {onFilter && (
          <div className="seg-mini" role="tablist" aria-label={`${title}范围`}>
            <button type="button" role="tab" aria-selected={filter === "pending"} onClick={() => onFilter("pending")}>
              待办
            </button>
            <button type="button" role="tab" aria-selected={filter === "all"} onClick={() => onFilter("all")}>
              全部
            </button>
          </div>
        )}
      </div>
      <div style={{ padding: "0 4px 8px" }}>
        <Select
          size="small"
          style={{ width: "100%" }}
          value={docId ?? undefined}
          placeholder="选择文档"
          aria-label="文档"
          loading={docsPending}
          onChange={onDoc}
          showSearch
          optionFilterProp="title"
          options={docs.map((d) => ({
            value: d.document_id,
            title: d.title,
            label: (
              <span className="row between" style={{ gap: 8 }}>
                <span className="ellipsis">{d.title}</span>
                <span className="mono small muted">
                  {fmt(d.done)} / {fmt(d.sentences)}
                </span>
              </span>
            ),
          }))}
        />
      </div>
      <ErrorAlert error={error} style={{ margin: "0 4px 8px" }} />
      {doc && (
        <div className="row small muted doc-counts">
          <span>
            已完成 <b className="num">{fmt(doc.done)}</b>
          </span>
          <span>
            待办 <b className="num">{fmt(doc.pending)}</b>
          </span>
        </div>
      )}
      <div className="col gap-4 stream" ref={ref}>
        {loading && docId ? (
          <Skeleton rows={5} />
        ) : items.length === 0 && docId ? (
          <Empty icon="circlecheck" text={filter === "pending" ? `本文档没有待办${unit}` : `没有${unit}`}>
            {filter === "pending" && onFilter && (
              <button className="btn s" type="button" onClick={() => onFilter("all")}>
                显示全部
              </button>
            )}
          </Empty>
        ) : (
          items.map((it) => {
            const on = it.key === current;
            return (
              <button
                key={it.key}
                className={`sent ${on ? "on" : ""} ${it.done ? "done" : ""}`}
                type="button"
                aria-current={on ? "true" : undefined}
                onClick={() => onPick(it.key)}
              >
                <span className="n">{it.key + 1}</span>
                <span className="grow">{it.text}</span>
                {it.done ? <Icon name="check" size={14} className="st" /> : on ? <span className="dot pulse" /> : null}
              </button>
            );
          })
        )}
        {hasMore && (
          <button className="btn s ghost" type="button" disabled={loadingMore} onClick={onMore}>
            {loadingMore ? <span className="spin" /> : null}
            加载更多
          </button>
        )}
      </div>
    </section>
  );
}

/** Top line of the editor body: optional controls on the left, the 建议 / 已确认 key on the right. */
export function EditorBar({ children }: { children?: React.ReactNode }) {
  return (
    <div className="ed-bar">
      {children}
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
    </div>
  );
}

/** Whether the sentence list should load its next page to reach `current` (at most ~15 pages ahead). */
export function loadsUpTo(current: number | null, lastKey: number | undefined, listed: boolean, hasMore: boolean, loadingMore: boolean): boolean {
  return current != null && lastKey != null && !listed && hasMore && !loadingMore && lastKey < current && current - lastKey <= 300;
}

/** The editor ignores single-key shortcuts while typing or inside overlays. */
export function typingTarget(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest("input, textarea, select, [contenteditable='true'], .ant-modal-wrap, .ant-select-dropdown, .ant-popover");
}

const CONTROLS = "button, a, [role='button'], [role='tab'], [role='switch']";

// The control the mouse last pressed, while it keeps focus. :focus-visible cannot tell it from a tabbed one:
// browsers switch it on for a clicked button as soon as any key (an arrow, Enter itself) is pressed, so Enter
// pressed a clicked boundary button again (B10).
let clicked: Element | null = null;
if (typeof document !== "undefined") {
  const opts = { capture: true };
  document.addEventListener("pointerdown", (e) => {
    clicked = e.target instanceof Element ? e.target.closest(CONTROLS) : null;
  }, opts);
  document.addEventListener("focusin", (e) => {
    if (e.target !== clicked) clicked = null; // Tab, arrow keys between tabs, focus back from a closed dialog
  }, opts);
}

/**
 * Enter / Space are left to a focused control, except the one the mouse clicked that merely kept focus: there they
 * are the editor keys (Enter confirms). Controls reached with Tab, arrow keys or a closed dialog keep them.
 */
export function controlKey(e: KeyboardEvent): boolean {
  if (e.key !== "Enter" && e.key !== " ") return false;
  const t = e.target;
  if (!(t instanceof Element)) return false;
  const control = t.closest(CONTROLS);
  return !!control && control !== clicked;
}

/** Focus target of the editor card (tabIndex −1): clicks on tokens and spans move focus here. */
export function useEditorFocus() {
  const ref = useRef<HTMLElement>(null);
  const focus = useCallback(() => {
    const el = ref.current;
    if (el && el.ownerDocument.activeElement !== el) el.focus({ preventScroll: true });
  }, []);
  return { ref, focus };
}
