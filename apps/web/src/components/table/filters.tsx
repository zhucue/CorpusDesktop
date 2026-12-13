import { Checkbox, Input, InputNumber } from "antd";
import { useEffect, useRef, useState } from "react";
import type { TableCondition, TableFilter } from "../../api";
import { conditionValue, inOrder } from "../../lib/conditions";
import { Icon } from "../Icon";
import { composing } from "./cells";
import { columnLabel, filterField, type ColumnFilter, type EditColumn } from "./types";

type Value = string | number | null;
interface Draft {
  contains: string;
  from: number | null;
  to: number | null;
  values: Value[];
}

function draftOf(c: TableCondition | undefined): Draft {
  const none: Draft = { contains: "", from: null, to: null, values: [] };
  if (c === undefined) return none;
  if (Array.isArray(c)) return { ...none, values: c };
  if (typeof c !== "object") return { ...none, values: [c] };
  return "contains" in c ? { ...none, contains: c.contains } : { ...none, from: c.gte ?? null, to: c.lte ?? null };
}

function conditionOf(type: ColumnFilter["type"], d: Draft): TableCondition | undefined {
  if (d.values.length) return d.values;
  if (type === "text") return d.contains.trim() ? { contains: d.contains.trim() } : undefined;
  if (d.from === null && d.to === null) return undefined;
  const [from, to] = d.from !== null && d.to !== null && d.from > d.to ? [d.to, d.from] : [d.from, d.to];
  return { ...(from !== null && { gte: from }), ...(to !== null && { lte: to }) };
}

/** What a header funnel opens. For text and number 空 stands alone; among values it is one more choice. */
export function FilterForm({
  filter,
  label,
  open,
  value,
  onApply,
}: {
  filter: ColumnFilter;
  label: string;
  open: boolean;
  value: TableCondition | undefined;
  onApply: (condition: TableCondition | undefined) => void;
}) {
  const [d, setDraft] = useState(() => draftOf(value));
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setDraft(draftOf(value));
    if (filter.type === "values") return;
    const t = setTimeout(() => first.current?.querySelector("input")?.focus(), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (change: Partial<Draft>) => setDraft((now) => ({ ...now, ...change }));
  const toggle = (v: Value) => set({ values: d.values.includes(v) ? d.values.filter((x) => x !== v) : [...d.values, v] });
  const empty = filter.empty !== false && (
    <Checkbox checked={d.values.includes(null)} onChange={() => toggle(null)}>
      空
    </Checkbox>
  );
  const off = d.values.includes(null);
  return (
    <div
      className="et-filter"
      role="dialog"
      aria-label={`筛选${label}`}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !composing(e) && (e.target as HTMLElement).tagName === "INPUT") onApply(conditionOf(filter.type, d));
      }}
    >
      <div ref={first} className="et-filter-body">
        {filter.type === "text" && <Input size="small" aria-label="包含" placeholder="包含" value={d.contains} disabled={off} onChange={(e) => set({ contains: e.target.value })} />}
        {filter.type === "number" && (
          <span className="et-range">
            从
            <InputNumber size="small" aria-label="从" controls={false} value={d.from} disabled={off} onChange={(from) => set({ from })} />
            到
            <InputNumber size="small" aria-label="到" controls={false} value={d.to} disabled={off} onChange={(to) => set({ to })} />
          </span>
        )}
        {filter.type === "values" &&
          filter.options?.map((o) => (
            <Checkbox key={String(o.value)} checked={d.values.includes(o.value)} onChange={() => toggle(o.value)}>
              {o.label ?? String(o.value)}
            </Checkbox>
          ))}
        {empty}
      </div>
      <div className="et-filter-foot">
        <button type="button" className="btn xs ghost" onClick={() => onApply(undefined)}>
          清除
        </button>
        <button type="button" className="btn xs p" onClick={() => onApply(conditionOf(filter.type, d))}>
          确定
        </button>
      </div>
    </div>
  );
}

export function withCondition(filter: TableFilter, field: string, condition: TableCondition | undefined): TableFilter {
  const { [field]: _, ...rest } = filter;
  return condition === undefined ? rest : { ...rest, [field]: condition };
}

/** The conditions above the table, each with a cross that takes it away. */
export function FilterChips<T>({ filter, columns, onFilter }: { filter: TableFilter; columns: EditColumn<T>[]; onFilter: (filter: TableFilter) => void }) {
  return inOrder(filter).map(([field, condition]) => {
    const column = columns.find((c) => c.filter && filterField(c) === field);
    if (column?.filter?.hidden) return null;
    const options = column?.filter?.options;
    const text = `${column ? columnLabel(column) : field} ${conditionValue(condition, (v) => (v === null ? "空" : (options?.find((o) => o.value === v)?.label ?? String(v))))}`;
    return (
      <span className="et-chip" key={field}>
        <span className="ellipsis" title={text}>
          {text}
        </span>
        <button type="button" aria-label={`去掉条件“${text}”`} onClick={() => onFilter(withCondition(filter, field, undefined))}>
          <Icon name="x" size={12} />
        </button>
      </span>
    );
  });
}
