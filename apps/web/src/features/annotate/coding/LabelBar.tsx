import { Popover } from "antd";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../../components/Icon";
import type { Label } from "./model";

const keepSelection = (e: React.MouseEvent) => e.preventDefault();

/** Every label, with a filter: ↑ ↓ go through them, Enter picks. */
export function LabelList({ labels, current, onPick, onClose }: { labels: Label[]; current?: string | null; onPick: (value: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? labels.filter((l) => `${l.value} ${l.name} ${l.description ?? ""}`.toLowerCase().includes(needle)) : labels;
  const [at, setAt] = useState(() => Math.max(0, labels.findIndex((l) => l.value === current)));
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    list.current?.querySelector(".at")?.scrollIntoView?.({ block: "nearest" });
  }, [at, q]);
  if (!labels.length) return <div className="cd-none">这个标签集没有标签</div>;
  return (
    <div className="cd-labels">
      <input
        ref={input}
        className="input"
        value={q}
        placeholder="筛选标签"
        aria-label="筛选标签"
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (shown.length) setAt((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
          } else if (e.key === "Enter" && shown[at]) {
            e.preventDefault();
            onPick(shown[at].value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div ref={list} role="listbox" aria-label="标签">
        {shown.map((l, i) => (
          <button
            key={l.value}
            type="button"
            role="option"
            aria-selected={l.value === current}
            className={i === at ? "at" : undefined}
            data-c={l.color}
            tabIndex={-1}
            style={{ ["--d" as string]: needle ? 0 : l.depth }}
            onMouseDown={keepSelection}
            onMouseMove={() => setAt(i)}
            onClick={() => onPick(l.value)}
          >
            <i className="cd-sw" />
            <span className="grow ellipsis" title={l.description}>
              {l.name}
            </span>
            {l.key && <kbd>{l.key}</kbd>}
          </button>
        ))}
        {!shown.length && <div className="cd-none">没有匹配的标签</div>}
      </div>
    </div>
  );
}

/** Where the bar belongs on the screen now, and the column it keeps to while it fits; null while that is out of view. */
export type Anchor = () => { top: number; bottom: number; left: number; column?: { left: number; right: number } } | null;

const GAP = 6;
const EDGE = 8;

/**
 * 标签条 (contracts/p20.md §2.6): under the text just selected, or under the span a relation was drawn to. It goes with
 * the text while that scrolls.
 */
export function LabelBar({
  anchor,
  name,
  common,
  labels,
  listOpen,
  onList,
  onPick,
  children,
}: {
  anchor: Anchor;
  name: string;
  /** Null: the user cannot label, the bar only holds `children`. */
  common: Label[] | null;
  labels: Label[];
  listOpen: boolean;
  onList: (open: boolean) => void;
  onPick: (value: string) => void;
  children?: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const where = useRef(anchor);
  where.current = anchor;
  useLayoutEffect(() => {
    const el = bar.current!;
    const place = () => {
      const at = where.current();
      el.style.visibility = at ? "visible" : "hidden";
      if (!at) return;
      const { offsetWidth: w, offsetHeight: h } = el;
      const below = at.bottom + GAP + h + EDGE <= window.innerHeight;
      const { left, right } = at.column ?? { left: 0, right: window.innerWidth };
      const x = Math.max(left + EDGE, Math.min(at.left, right - w - EDGE));
      el.style.left = `${Math.max(EDGE, Math.min(x, window.innerWidth - w - EDGE))}px`;
      el.style.top = `${below ? at.bottom + GAP : Math.max(EDGE, at.top - GAP - h)}px`;
    };
    place();
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [anchor, common, children]);
  return (
    <div ref={bar} className="cd-bar-labels" role="toolbar" aria-label={name} onMouseDown={keepSelection}>
      {common && (
        <>
          {common.map((l) => (
            <button key={l.value} type="button" data-c={l.color} onClick={() => onPick(l.value)}>
              <i />
              {l.name}
              {l.key && <kbd>{l.key}</kbd>}
            </button>
          ))}
          <Popover
            open={listOpen}
            onOpenChange={onList}
            trigger="click"
            placement="bottomLeft"
            arrow={false}
            destroyOnHidden
            classNames={{ root: "cd-pop" }}
            content={<LabelList labels={labels} onPick={onPick} onClose={() => onList(false)} />}
          >
            <button type="button" aria-haspopup="listbox" aria-expanded={listOpen}>
              全部
              <Icon name="down" size={14} />
            </button>
          </Popover>
        </>
      )}
      {common && children && <span className="vs" />}
      {children}
    </div>
  );
}
