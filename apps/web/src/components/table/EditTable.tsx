import { App, Pagination, Table } from "antd";
import type { ColumnType, TableProps } from "antd/es/table";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { meetsCondition } from "../../lib/conditions";
import { fmt } from "../../lib/format";
import { Empty, ErrorAlert, Skeleton } from "../common";
import { Icon } from "../Icon";
import { Cell, Context, type TableContext } from "./cells";
import { FilterChips, FilterForm, withCondition } from "./filters";
import { useLostNotice } from "./lost";
import { EditStore, editOf } from "./store";
import { columnLabel, filterField, type EditColumn, type EditTableProps, type Selection } from "./types";
import { PAGE_SIZES } from "./view";
import "./table.css";

const CHECK_WIDTH = 40;
const NONE: string[] = [];

/** The rows as the library gets them: the same array while the same rows stand in the same order. It draws all of them
 * for a new one, while the cells of a changed row draw themselves (Cell). */
function useSettled<T>(rows: T[] | undefined, same: (a: T, b: T) => boolean): T[] | undefined {
  const last = useRef(rows);
  const before = last.current;
  if (before !== rows && !(before && rows && before.length === rows.length && rows.every((row, i) => row === before[i] || same(row, before[i])))) last.current = rows;
  return last.current;
}

/**
 * A table edited in place; types.ts describes the columns and props. The page gives it a box of definite height: the
 * rows scroll inside, with toolbar, header and pages staying in view.
 */
export function EditTable<T extends object>(props: EditTableProps<T>) {
  const { label, unit, columns, rows, total, rowId, rowName, loading, error, onReload, view, onView, meetsSearch, editable } = props;
  const { onSave, onRow, enterTo, goesOn, onPasteLines, guard, batch, selectable, toolbar, actions, empty, noMatch, currentRow, onRowClick } = props;
  const { message } = App.useApp();
  const root = useRef<HTMLDivElement>(null);
  const own = useRef(props);
  own.current = props;
  const [store] = useState(() => new EditStore<T>());
  store.config = { rows: rows ?? [], columns, rowId, rowName, editable, onSave, onRow, enterTo, goesOn, onPasteLines, onRowClick, guard, onLost: useLostNotice() };

  useLayoutEffect(() => store.rowsChanged(), [store, rows]);
  useEffect(() => {
    store.enter();
    return () => store.leave();
  }, [store]);
  const settled = useSettled(rows, (a, b) => rowId(a) === rowId(b) && rowName(a) === rowName(b) && selectable?.(a) === selectable?.(b));

  // The library moves the header with the rows, not the rows with the header, which the browser scrolls to show the
  // button the focus is on. `told`: where the rows stood last; a header there only followed them.
  useEffect(() => {
    const el = root.current!;
    let told = 0;
    const follow = ({ target }: Event) => {
      const { classList, scrollLeft, parentElement } = target as HTMLElement;
      if (classList?.contains("ant-table-body")) told = scrollLeft;
      if (!classList?.contains("ant-table-header") || Math.abs(scrollLeft - told) < 1) return;
      const body = parentElement!.querySelector(".ant-table-body");
      if (body) body.scrollLeft = scrollLeft;
    };
    el.addEventListener("scroll", follow, true);
    return () => el.removeEventListener("scroll", follow, true);
  }, []);

  // an editor with `enter: "stay"` closed: the keys of the page's rows work again
  const closed = useSyncExternalStore(store.subscribe, () => store.refocus === "root");
  useLayoutEffect(() => {
    if (!closed) return;
    store.refocus = null;
    root.current?.focus({ preventScroll: true });
  }, [closed, store]);

  /* ---------- selection: kept across pages, gone with other conditions ---------- */
  const scope = JSON.stringify([view?.q ?? "", view?.filter ?? {}]);
  const [chosen, setChosen] = useState<{ scope: string; all: boolean; ids: string[] }>({ scope, all: false, ids: [] });
  const { all, ids } = chosen.scope === scope ? chosen : { all: false, ids: NONE };
  const choose = (next: { all?: boolean; ids?: string[] }) => setChosen({ scope, all: next.all ?? false, ids: next.ids ?? [] });
  const pageIds = useMemo(() => (settled ?? []).filter((r) => own.current.selectable?.(r) ?? true).map((r) => own.current.rowId(r)), [settled]);
  const checks = !!batch && editable;
  const selection: Selection = { all, ids, count: all ? total : ids.length, clear: () => choose({}) };
  const pageFull = !all && pageIds.length > 0 && total > ids.length && pageIds.every((id) => ids.includes(id));

  useImperativeHandle(
    props.ref,
    () => ({
      edit: (id, key) => store.open(id, key),
      save: (id, key, value) => store.set(id, key, value),
      focus: () => root.current?.focus({ preventScroll: true }),
      whenIdle: store.whenIdle,
      removed: (id) => {
        store.forget(id);
        setChosen((now) => ({ ...now, ids: now.ids.filter((x) => x !== id) }));
      },
    }),
    [store],
  );

  /* ---------- filter, sort, page ---------- */
  const filter = view?.filter ?? {};
  const filtered = !!view && (!!view.q || Object.keys(filter).length > 0);
  const [sortKey, descending] = view?.sort?.startsWith("-") ? [view.sort.slice(1), true] : [view?.sort, false];

  /** An edited row that no longer meets the conditions has moved the following ones up a place; one the server does not
   * have yet has not. */
  const leftBehind = (row: T) =>
    selectable?.(row) !== false &&
    ((!!view!.q && meetsSearch?.(row, view!.q) === false) ||
      Object.entries(filter).some(([field, condition]) => {
        const column = columns.find((c) => c.filter && filterField(c) === field);
        const read = (column?.filter?.value as ((row: T) => unknown) | undefined) ?? column?.value;
        return !!read && !meetsCondition(condition, read(row));
      }));
  const turn = (page: number, pageSize: number) => {
    if (pageSize !== view!.pageSize) return onView?.({ pageSize, page: 1 });
    if (page === view!.page + 1 && rows?.some(leftBehind)) {
      message.info("本页有改动，已重新读取");
      return onReload();
    }
    onView?.({ page });
  };

  const first = rows?.[0];
  const entryId = first && editable ? rowId(first) : null;
  const entryKey = first && editable ? columns.find((c) => editOf(c, first))?.key : null;
  // what decides how every cell looks; the page's functions are read from the store, so new ones redraw nothing
  const guarded = !!guard;
  const context = useMemo(
    () => ({ store, columns, entry: entryId && entryKey ? { id: entryId, key: entryKey } : null, editable, guarded }) as unknown as TableContext<never>,
    [store, columns, entryId, entryKey, editable, guarded],
  );

  // The library is asked again only when what it lays out changed: not for another current row, a value saved, or
  // whatever else the page draws while the user goes through the rows.
  const clickable = !!onRowClick;
  const none = settled?.length ? null : empty;
  const table = useMemo(() => {
    const antColumns = columns.map((c): ColumnType<T> => {
      const field = filterField(c);
      return {
        key: c.key,
        title: c.title,
        width: c.grow ? undefined : c.width,
        minWidth: c.width,
        fixed: c.fixed === true ? "left" : c.fixed,
        align: c.align,
        className: c.align === "right" ? "num-col" : undefined,
        render: (_, row) => <Cell id={own.current.rowId(row)} name={c.key} />,
        shouldCellUpdate: (row, before) => row !== before,
        ...(c.sort && view && { sorter: true, sortOrder: c.sort === sortKey ? (descending ? "descend" : "ascend") : null }),
        ...(c.filter &&
          !c.filter.hidden &&
          view && {
            filtered: field in filter,
            filterIcon: (
              <span role="img" aria-label={`筛选${columnLabel(c)}`}>
                <Icon name="filter" size={12} />
              </span>
            ),
            filterDropdown: ({ visible, close }) => (
              <FilterForm
                filter={c.filter!}
                label={columnLabel(c)}
                open={visible}
                value={filter[field]}
                onApply={(condition) => {
                  close();
                  own.current.onView?.({ filter: withCondition(filter, field, condition) });
                }}
              />
            ),
          }),
      };
    });

    const onChange: TableProps<T>["onChange"] = (_page, _filters, sorter, { action }) => {
      if (action !== "sort") return;
      const { columnKey, order } = Array.isArray(sorter) ? sorter[0] : sorter;
      const sort = columns.find((c) => c.key === columnKey)?.sort;
      own.current.onView?.({ sort: order && sort ? (order === "descend" ? `-${sort}` : sort) : null });
    };

    return (
      <Table<T>
        className="et-table"
        aria-label={label}
        rowKey={(row) => own.current.rowId(row)}
        dataSource={settled}
        columns={antColumns}
        loading={{ spinning: !!loading, delay: 200 }}
        pagination={false}
        showSorterTooltip={false}
        tableLayout="fixed"
        scroll={{ x: columns.reduce((sum, c) => sum + c.width, checks ? CHECK_WIDTH : 0), y: "100%" }}
        locale={{
          emptyText: filtered ? (
            <Empty icon="search" text={noMatch}>
              <button type="button" className="btn s" onClick={() => own.current.onView?.({ q: "", filter: {} })}>
                清除筛选
              </button>
            </Empty>
          ) : (
            none
          ),
        }}
        onRow={
          clickable
            ? (row) => ({
                onClick: () => {
                  const id = own.current.rowId(row);
                  own.current.onRowClick!(store.rowAt(id) ?? row);
                },
              })
            : undefined
        }
        onChange={onChange}
        rowSelection={
          checks
            ? {
                fixed: true,
                columnWidth: CHECK_WIDTH,
                preserveSelectedRowKeys: true,
                selectedRowKeys: all ? pageIds : ids,
                onChange: (keys) => choose({ ids: keys as string[] }),
                getTitleCheckboxProps: () => ({ "aria-label": "选择本页" }) as object,
                getCheckboxProps: (row) => ({ "aria-label": `选择「${own.current.rowName(row)}」`, disabled: own.current.selectable?.(row) === false }) as object,
              }
            : undefined
        }
      />
    );
    // the page's functions are read from `own` when they are needed
  }, [settled, columns, view, filtered, loading, label, noMatch, none, clickable, checks, scope, all, ids, pageIds]); // eslint-disable-line react-hooks/exhaustive-deps

  // the current row: marked by hand, the others need not be drawn for it; in view also when the table gets lower
  useLayoutEffect(() => {
    const tr = currentRow == null ? null : root.current?.querySelector(`tr[data-row-key=${JSON.stringify(currentRow)}]`);
    if (!tr) return;
    tr.classList.add("et-current");
    tr.setAttribute("aria-current", "true");
    const show = () => tr.scrollIntoView?.({ block: "nearest" });
    show();
    const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(show);
    sized?.observe(root.current!);
    return () => {
      sized?.disconnect();
      tr.classList.remove("et-current");
      tr.removeAttribute("aria-current");
    };
  }, [currentRow, table, error]);

  return (
    <div className="et" ref={root} tabIndex={-1}>
      {checks && selection.count > 0 ? (
        <div className="et-bar" role="toolbar" aria-label="选中的行">
          <span className="et-count">
            已选 {fmt(selection.count)} {unit}
            {pageFull && (
              <>
                {" · "}
                <button type="button" className="et-link" onClick={() => choose({ all: true })}>
                  选中全部 {fmt(total)} {unit}
                </button>
              </>
            )}
          </span>
          {batch(selection)}
          <button type="button" className="btn s ghost" onClick={selection.clear}>
            取消选择
          </button>
        </div>
      ) : (
        (toolbar || actions || Object.keys(filter).length > 0) && (
          <div className="et-bar">
            {toolbar}
            <FilterChips filter={filter} columns={columns} onFilter={(next) => onView?.({ filter: next })} />
            <div className="grow" />
            {actions}
          </div>
        )
      )}
      {error ? (
        <div className="et-fill">
          <ErrorAlert error={error}>
            <button type="button" className="btn xs" onClick={onReload}>
              重试
            </button>
          </ErrorAlert>
        </div>
      ) : !rows ? (
        <div className="et-fill">
          <Skeleton rows={12} />
        </div>
      ) : (
        <Context.Provider value={context}>
          {table}
          {view && total > 0 && (
            <div className="et-foot">
              <Pagination
                size="small"
                current={view.page}
                pageSize={view.pageSize}
                total={total}
                pageSizeOptions={PAGE_SIZES}
                showSizeChanger
                showTotal={(n) => `共 ${fmt(n)} ${unit}`}
                onChange={turn}
              />
            </div>
          )}
        </Context.Provider>
      )}
    </div>
  );
}

/** For `onRow`: the page's answer with one row replaced. */
export const replaceRow = <T extends { id: string }, P extends { items: T[] }>(page: P | undefined, row: T): P | undefined =>
  page && { ...page, items: page.items.map((r) => (r.id === row.id ? row : r)) };

export type { EditColumn };
