import { Input, InputNumber, type InputProps, Popover, Segmented } from "antd";
import { Fragment, useEffect, useRef, useState } from "react";
import type { CollocateCondition, SearchDefinition, SearchOrder, SearchSample, SearchSort } from "../../api";
import { byNeighbour, joinQuery, orderOf, orderText, sampleText, type SentenceCondition, sentenceText, splitQuery } from "../../features/search/chain";
import { isOneWord, ONE_WORD } from "../../features/word/oneWord";
import { windowText } from "../../lib/conditions";
import { fmt } from "../../lib/format";
import { ClipText, Tip } from "../common";
import { Icon } from "../Icon";
import "./chain.css";

/** The two parts of a search the filters are in: the query with its + and - conditions, and the window. */
export type ChainFilters = Pick<SearchDefinition, "query" | "collocate">;

/**
 * The search behind a list of hits as a row of capsules (contracts/p21.md 2.5): main query › filters › order › sample.
 * The order can always be changed. With `edit` the filters and the sample can be too; without it they only show.
 */
export function Chain({
  search,
  order,
  onOrder,
  edit,
  off,
}: {
  search: ChainFilters;
  order: SearchOrder;
  /** Another order, or with `edit` another sample. */
  onOrder: (next: SearchOrder) => void;
  edit?: {
    /** The capsule of the main query was clicked. */
    onQuery: () => void;
    /** Why filters with one added or changed cannot be searched; null when they can. */
    refuse: (next: ChainFilters) => Promise<string | null>;
    /** Searches with other filters. */
    onFilters: (next: ChainFilters) => void;
  };
  /** Why nothing can be changed now, shown on hover. */
  off?: string | null;
}) {
  // the capsule whose popover is open: a condition by its number, or by name; "add" the menu of +
  const [open, setOpen] = useState<number | "window" | "order" | "sample" | "add" | "add-filter" | "add-sample" | null>(null);
  const { main, conditions } = splitQuery(search.query);
  const near = search.collocate ?? null;
  const now = orderOf(order);
  // the filter being checked, until its popover is closed or the filters are others
  const checking = useRef<object | null>(null);
  useEffect(
    () => () => {
      checking.current = null;
    },
    [open, search.query, JSON.stringify(near)], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { sort, sort_mode, sample } = now;

  /** The filters with `next` in the place of one of them, or after them; null takes that one away. */
  const changed = (at: number | "window" | null, next: Filter | null): ChainFilters => {
    const list = [...conditions];
    let window = at === "window" ? null : near;
    if (next && "op" in next) list.splice(typeof at === "number" ? at : list.length, 1, next);
    else {
      if (typeof at === "number") list.splice(at, 1);
      window = next ?? window;
    }
    return { query: joinQuery(main, list), collocate: window ?? undefined };
  };
  const filterForm = (at: number | "window" | null) => (
    <FilterForm
      start={at === "window" ? near : at === null ? null : conditions[at]}
      taken={!!near && at !== "window"}
      onApply={async (next) => {
        const filters = changed(at, next);
        const mine = (checking.current = {});
        const why = await edit!.refuse(filters);
        if (checking.current !== mine) return null;
        if (why) return why;
        setOpen(null);
        edit!.onFilters(filters);
        return null;
      }}
    />
  );
  const sampleForm = (
    <SampleForm
      start={sample ?? null}
      onApply={(next) => {
        setOpen(null);
        onOrder({ ...now, sample: next });
      }}
    />
  );
  const close = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setOpen(null);
  };
  const popover = (key: NonNullable<typeof open>, shown: boolean, content: React.ReactNode, button: React.ReactElement) => (
    <Popover
      open={shown && !off}
      onOpenChange={(o) => setOpen(o ? key : null)}
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      destroyOnHidden
      content={<div onKeyDown={close}>{content}</div>}
    >
      {button}
    </Popover>
  );
  const capsule = (key: NonNullable<typeof open>, text: string, content: React.ReactNode, onRemove?: () => void) => (
    <Fragment key={key}>
      <Icon name="right" size={12} />
      <span className="cap">
        {content ? (
          popover(
            key,
            open === key,
            content,
            <button className="cap-t" type="button" aria-haspopup="dialog" aria-expanded={open === key} disabled={!!off}>
              <ClipText>{text}</ClipText>
            </button>,
          )
        ) : (
          <span className="cap-t">
            <ClipText>{text}</ClipText>
          </span>
        )}
        {onRemove && (
          <button className="cap-x" type="button" aria-label={`去掉“${text}”`} disabled={!!off} onClick={onRemove}>
            <Icon name="x" size={12} />
          </button>
        )}
      </span>
    </Fragment>
  );

  const row = (
    <div className="chain" role="group" aria-label="筛选、排序与抽样" data-off={!!off || undefined}>
      {edit ? (
        <button className="cap cap-q" type="button" disabled={!!off} onClick={edit.onQuery}>
          <ClipText>{main}</ClipText>
        </button>
      ) : (
        <span className="cap cap-q">
          <ClipText>{main}</ClipText>
        </span>
      )}
      {conditions.map((c, i) => capsule(i, sentenceText(c), edit && filterForm(i), edit && (() => edit.onFilters(changed(i, null)))))}
      {near && capsule("window", windowText(near), edit && filterForm("window"), edit && (() => edit.onFilters(changed("window", null))))}
      {capsule(
        "order",
        orderText(now),
        <OrderMenu order={now} onPick={onOrder} onClose={() => setOpen(null)} />,
        sort === "right3" && sort_mode === "freq" ? undefined : () => onOrder({ ...orderOf(), sample }),
      )}
      {sample && capsule("sample", sampleText(sample), edit && sampleForm, edit && (() => onOrder({ ...now, sample: null })))}
      {edit &&
        popover(
          "add",
          open === "add" || open === "add-filter" || open === "add-sample",
          open === "add-filter" ? (
            filterForm(null)
          ) : open === "add-sample" ? (
            sampleForm
          ) : (
            <div className="cap-menu" role="menu" aria-label="添加筛选或抽样">
              <button className="mi" type="button" role="menuitem" onClick={() => setOpen("add-filter")}>
                筛选
              </button>
              <button className="mi" type="button" role="menuitem" disabled={!!sample} onClick={() => setOpen("add-sample")}>
                抽样
              </button>
            </div>
          ),
          <button className="cap-add" type="button" title="添加筛选或抽样" aria-label="添加筛选或抽样" aria-haspopup="menu" disabled={!!off}>
            <Icon name="plus" size={14} />
          </button>,
        )}
    </div>
  );
  return off ? <Tip title={off}>{row}</Tip> : row;
}

const ORDERS: [SearchSort, string][] = [
  ["right3", "右 3 词（右 1 › 右 2 › 右 3）"],
  ["left3", "左 3 词（左 1 › 左 2 › 左 3）"],
  ["position", "出处"],
  ["random", "随机"],
];

/** The four orders, and for those by neighbouring words how the patterns follow each other. */
function OrderMenu({ order, onPick, onClose }: { order: SearchOrder; onPick: (next: SearchOrder) => void; onClose: () => void }) {
  return (
    <div className="cap-menu" role="menu" aria-label="排序">
      {ORDERS.map(([sort, label]) => (
        <button
          key={sort}
          className={`mi ${order.sort === sort ? "on" : ""}`}
          type="button"
          role="menuitemradio"
          aria-checked={order.sort === sort}
          onClick={() => {
            onClose();
            if (order.sort !== sort) onPick({ ...order, sort, seed: sort === "random" ? Math.floor(Math.random() * 1e9) : null });
          }}
        >
          <span className="t">{label}</span>
          {order.sort === sort && <Icon name="check" size={14} />}
        </button>
      ))}
      <Segmented<"freq" | "alpha">
        size="small"
        block
        disabled={!byNeighbour(order.sort)}
        value={order.sort_mode ?? "freq"}
        options={[
          { value: "freq", label: "按模式频次" },
          { value: "alpha", label: "按字母" },
        ]}
        onChange={(sort_mode) => onPick({ ...order, sort_mode })}
      />
    </div>
  );
}

type Filter = SentenceCondition | CollocateCondition;

const WINDOW_TAKEN = "已有一个左右窗口筛选，点它可以修改";

/** What a form was refused for, and the field it is about. */
interface Refusal<F> {
  at: F;
  text: string;
}

const Why = ({ why }: { why: Refusal<string> | null }) =>
  why && (
    <p className="field-err" role="alert">
      {why.text}
    </p>
  );

/** A filter as it is added or changed: 同句 含 / 不含, or a word in the window. A refused one stays as it was typed. */
function FilterForm({
  start,
  taken,
  onApply,
}: {
  start: Filter | null;
  /** Another filter is the one window there can be. */
  taken: boolean;
  onApply: (next: Filter) => Promise<string | null>;
}) {
  const sentence = start && "op" in start ? start : null;
  const near = start && "word" in start ? start : null;
  const [kind, setKind] = useState<"sentence" | "window">(near ? "window" : "sentence");
  const [op, setOp] = useState<"+" | "-">(sentence?.op ?? "+");
  const [text, setText] = useState(sentence?.text ?? (near ? `${near.word}${near.pos ? `/${near.pos}` : ""}` : ""));
  const [left, setLeft] = useState(near?.window_left ?? 5);
  const [right, setRight] = useState(near?.window_right ?? 5);
  const [why, setWhy] = useState<Refusal<"text" | "window"> | null>(null);
  const [busy, setBusy] = useState(false);
  const value = text.trim();
  const lemma = kind === "window" && near?.unit === "lemma";
  const apply = async () => {
    if (!value || busy) return;
    const [word, pos] = /^(.+)\/([^/]+)$/.exec(value)?.slice(1) ?? [value];
    if (kind === "window" && !left && !right) return setWhy({ at: "window", text: "左右窗口不能都为 0" });
    if (kind === "window" && (!isOneWord(word) || /[\s*?|"{}[\]]/.test(pos ?? ""))) return setWhy({ at: "text", text: ONE_WORD });
    setBusy(true);
    const refused = await onApply(kind === "sentence" ? { op, text: value } : { word, window_left: left, window_right: right, unit: near?.unit ?? "word", ...(pos ? { pos } : {}) });
    setWhy(refused ? { at: "text", text: refused } : null);
    setBusy(false);
  };
  const side = (label: string, n: number, set: (n: number) => void) => (
    <label>
      {label}
      <InputNumber min={0} max={10} precision={0} value={n} status={why?.at === "window" ? "error" : undefined} onChange={(v) => set(v ?? 0)} />
    </label>
  );
  return (
    <form
      className="cap-form"
      aria-label="筛选"
      onSubmit={(e) => {
        e.preventDefault();
        void apply();
      }}
    >
      <Segmented<"sentence" | "window">
        block
        value={kind}
        options={[
          { value: "sentence", label: "同句" },
          { value: "window", label: "左右窗口", disabled: taken, title: taken ? WINDOW_TAKEN : "" },
        ]}
        onChange={(k) => {
          setKind(k);
          setWhy(null);
        }}
      />
      <div className="cap-line">
        {kind === "sentence" && (
          <Segmented<"+" | "-">
            value={op}
            options={[
              { value: "+", label: "含" },
              { value: "-", label: "不含" },
            ]}
            onChange={setOp}
          />
        )}
        <label>
          {lemma && "词元"}
          <Input
            autoFocus
            aria-label={kind === "sentence" ? "同句条件" : lemma ? "词元" : "词"}
            placeholder={kind === "sentence" ? "词或词组" : lemma ? "词元" : "词"}
            value={text}
            status={why?.at === "text" ? "error" : undefined}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
      </div>
      {kind === "window" && (
        <div className="cap-line">
          {side("左", left, setLeft)}
          {side("右", right, setRight)}
        </div>
      )}
      <Why why={why} />
      <button className="btn p s" type="submit" disabled={!value || busy}>
        {busy && <span className="spin" />}
        应用
      </button>
    </form>
  );
}

const MOST_ROWS = 500;
const MOST_SEED = 2147483647;

/** How many rows to draw, and with which seed. What is out of range stays as it was typed, and the range is written. */
function SampleForm({ start, onApply }: { start: SearchSample | null; onApply: (next: SearchSample) => void }) {
  const [size, setSize] = useState(String(start?.size ?? 100));
  const [seed, setSeed] = useState(String(start?.seed ?? ""));
  const [why, setWhy] = useState<Refusal<"size" | "seed"> | null>(null);
  const apply = () => {
    const within = (text: string, min: number, max: number) => /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;
    if (!within(size, 1, MOST_ROWS)) return setWhy({ at: "size", text: `条数为 1–${MOST_ROWS} 的整数` });
    if (seed && !within(seed, 0, MOST_SEED)) return setWhy({ at: "seed", text: `种子为 0–${fmt(MOST_SEED)} 的整数，留空为随机` });
    onApply({ size: Number(size), seed: seed ? Number(seed) : null });
  };
  const field = (label: string, at: "size" | "seed", value: string, set: (v: string) => void, props: InputProps) => (
    <label>
      {label}
      <Input {...props} inputMode="numeric" value={value} status={why?.at === at ? "error" : undefined} onChange={(e) => set(e.target.value.trim())} />
    </label>
  );
  return (
    <form
      className="cap-form"
      aria-label="抽样"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <div className="cap-line">
        {field("条数", "size", size, setSize, { autoFocus: true })}
        {field("种子", "seed", seed, setSeed, { placeholder: "随机" })}
      </div>
      <Why why={why} />
      <button className="btn p s" type="submit" disabled={!size}>
        应用
      </button>
    </form>
  );
}
