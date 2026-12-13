import { Select } from "antd";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Empty, ErrorAlert, Skeleton } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { fmt } from "../../../lib/format";
import { Card, type CardProps } from "./Card";
import { STATUS_NAMES, type CardItem, type Labels, type StatusFilter } from "./model";

export type Scope = "doc" | "layer";

const PAGE = 100;
/** From this far to either end of the list, more of it is drawn. */
const NEAR = 600;

interface Props {
  scope: Scope;
  onScope: (s: Scope) => void;
  labels: Labels;
  label: string | null;
  onLabel: (l: string | null) => void;
  status: StatusFilter;
  onStatus: (s: StatusFilter) => void;
  /** Suggestions in the range and label chosen; null while they are hidden. */
  pending: number | null;
  /** All that the filters let through, also those not read yet. */
  total: number | null;
  items: CardItem[] | null;
  /** Says what list this is: a new one begins at its top. */
  list: string;
  error: unknown;
  onRetry: () => void;
  /** Reads more of the whole layer. */
  onMore?: () => void;
  selected: string | null;
  card: (item: CardItem) => Omit<CardProps, "item">;
  /** 连到…: what is being linked. */
  linking: string | null;
  onUnlink: () => void;
  /** The column lies over the text: it can be closed. */
  onClose?: () => void;
}

/** The right column of the coding page (contracts/p20.md §2.6). */
export function Cards(props: Props) {
  const { scope, onScope, labels, label, onLabel, status, onStatus, pending, total, items, linking } = props;
  let body: ReactNode;
  if (props.error && !items)
    body = (
      <div className="cd-fault">
        <ErrorAlert error={props.error}>
          <button type="button" className="btn xs" onClick={props.onRetry}>
            重试
          </button>
        </ErrorAlert>
      </div>
    );
  else if (!items) body = <Skeleton rows={8} />;
  else if (!items.length) body = <Empty icon="highlighter" text="没有片段" />;
  else body = <List key={props.list} items={items} selected={props.selected} card={props.card} onMore={props.onMore} />;
  return (
    <section className="cd-pane cd-cards" aria-label="片段">
      <header className="cd-ph">
        <h2>
          片段{total !== null && <span className="num">{fmt(total)}</span>}
        </h2>
        <span className="grow" />
        {props.onClose && (
          <button type="button" className="cd-ib" aria-label="收起片段" onClick={props.onClose}>
            <Icon name="x" size={14} />
          </button>
        )}
      </header>
      <div className="cd-filters">
        <Select
          size="small"
          aria-label="范围"
          popupMatchSelectWidth={false}
          value={scope}
          onChange={onScope}
          options={[
            { value: "doc", label: "本篇" },
            { value: "layer", label: "全层" },
          ]}
        />
        <Select
          size="small"
          aria-label="标签"
          popupMatchSelectWidth={false}
          showSearch
          optionFilterProp="label"
          value={label ?? ""}
          onChange={(v) => onLabel(v || null)}
          options={[{ value: "", label: "全部标签" }, ...labels.list.map((l) => ({ value: l.value, label: l.name }))]}
        />
        <Select size="small" aria-label="状态" popupMatchSelectWidth={false} value={status} onChange={onStatus} options={STATUS_NAMES.filter(([s]) => s !== "suggested" || pending !== null).map(([value, label]) => ({ value, label }))} />
        <span className="grow" />
        {pending !== null && (
          <button type="button" className="cd-pending" aria-pressed={status === "suggested"} onClick={() => onStatus(status === "suggested" ? "all" : "suggested")}>
            待校对 <b className="num">{fmt(pending)}</b>
          </button>
        )}
      </div>
      {linking !== null && (
        <div className="cd-linking" role="status">
          <span className="grow">从“{linking}”连到：点另一张卡片或正文中的片段</span>
          <button type="button" className="btn xs ghost" onClick={props.onUnlink}>
            取消<kbd>Esc</kbd>
          </button>
        </div>
      )}
      <div className="cd-pb">{body}</div>
    </section>
  );
}

/** A hundred cards at a time, around the selected one when it is further on; more as the list is scrolled to either end. */
function List({ items, selected, card, onMore }: Pick<Props, "selected" | "card" | "onMore"> & { items: CardItem[] }) {
  const box = useRef<HTMLDivElement>(null);
  const at = selected === null ? -1 : items.findIndex((x) => x.span.id === selected);
  const [range, setRange] = useState({ from: 0, to: PAGE });
  let { from, to } = range;
  if (at >= 0 && (at < from || at >= to)) {
    // near by, the list grows: an input open in a card stays; far off, it begins anew around the card
    if (at >= to && at < to + PAGE) to = at + PAGE / 2;
    else if (at < from && at >= from - PAGE) from = Math.max(0, at - PAGE / 2);
    else {
      from = Math.max(0, at - PAGE / 2);
      to = from + PAGE;
    }
    setRange({ from, to });
  }
  useLayoutEffect(() => {
    const list = box.current;
    const el = selected !== null && list?.querySelector<HTMLElement>(`[data-card="${CSS.escape(selected)}"]`);
    if (!el || !list) return;
    const view = list.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    if (top < view.top) list.scrollTop += top - view.top;
    else if (bottom > view.bottom) list.scrollTop += Math.min(top - view.top, bottom - view.bottom + 12);
  }, [selected, at]);
  const scrolled = () => {
    const el = box.current!;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR) {
      if (to < items.length) setRange({ from, to: to + PAGE });
      else onMore?.();
    }
    if (el.scrollTop < NEAR / 2 && from > 0) setRange({ from: Math.max(0, from - PAGE), to });
  };
  return (
    <div className="cd-list" ref={box} onScroll={scrolled} role="list" aria-label="片段">
      {items.slice(from, to).map((item) => (
        <Card key={item.span.id} item={item} {...card(item)} />
      ))}
    </div>
  );
}
