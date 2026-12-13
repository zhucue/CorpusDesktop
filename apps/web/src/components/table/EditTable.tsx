import { App, Pagination, Table } from "antd";
import type { ColumnType, TableProps } from "antd/es/table";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { meetsCondition } from "../../lib/conditions";
import { fmt } from "../../lib/format";
import { Empty, ErrorAlert, Skeleton } from "../common";
import { Icon } from "../Icon";
import { Cell, Context, type TableContext } from "./cells";
import { FilterChips, FilterForm, withCondition } from "./filters";
import { EditStore, editOf } from "./store";
import { columnLabel, filterField, type EditColumn, type EditTableProps, type Selection } from "./types";
import { PAGE_SIZES } from "./view";
import "./table.css";

const CHECK_WIDTH = 40;

/**
 * A table edited in place; types.ts describes the columns and props. The page gives it a box of definite height: the
 * rows scroll inside, with toolbar, header and pages staying in view.
 */
export function EditTable<T extends object>(props: EditTableProps<T>) {
  const { label, unit, columns, rows, total, rowId, rowName, loading, error, onReload, view, onView, meetsSearch, editable } = props;
  const { onSave, onRow, onPasteLines, guard, batch, selectable, toolbar, actions, empty, noMatch, currentRow, onRowClick } = props;
  const { message } = App.useApp();
  const root = useRef<HTMLDivElement>(null);
  const [store] = useState(() => new EditStore<T>());
  store.config = { rows: rows ?? [], columns, rowId, rowName, editable, onSave, onRow, onPasteLines, guard, onLost: (text) => void message.error(text) };

  useImperativeHandle(props.ref, () => ({ edit: (id, key) => store.open(id, key) }), [store]);
  useLayoutEffect(() => store.prune(), [store, rows]);

  // an editor with `enter: "stay"` closed: the keys of the page's rows work again
  const closed = useSyncExternalStore(store.subscribe, () => store.refocus === "root");
  useLayoutEffect(() => {
    if (!closed) return;
    store.refocus = null;
    root.current?.focus({ preventScroll: true });
  }, [closed, store]);

  useEffect(() => {
    if (currentRow != null) root.current?.querySelector("tr.et-current")?.scrollIntoView?.({ block: "nearest" });
  }, [currentRow, rows]);

  /* ---------- selection: kept across pages, gone with other conditions ---------- */
  const scope = JSON.stringify([view?.q ?? "", view?.filter ?? {}]);
  const [chosen, setChosen] = useState<{ scope: string; all: boolean; ids: string[] }>({ scope, all: false, ids: [] });
  const { all, ids } = chosen.scope === scope ? chosen : { all: false, ids: [] as string[] };
  const choose = (next: { all?: boolean; ids?: string[] }) => setChosen({ scope, all: next.all ?? false, ids: next.ids ?? [] });
  const pageIds = (rows ?? []).filter((r) => selectable?.(r) ?? true).map(rowId);
  const checks = !!batch && editable;
  const selection: Selection = { all, ids, count: all ? total : ids.length, clear: () => choose({}) };
  const pageFull = !all && pageIds.length > 0 && total > ids.length && pageIds.every((id) => ids.includes(id));

  /* ---------- filter, sort, page ---------- */
  const filter = view?.filter ?? {};
  const filtered = !!view && (!!view.q || Object.keys(filter).length > 0);
  const [sortKey, descending] = view?.sort?.startsWith("-") ? [view.sort.slice(1), true] : [view?.sort, false];

  /** An edited row that no longer meets the conditions has moved the following ones up a place. */
  const leftBehind = (row: T) =>
    (!!view!.q && meetsSearch?.(row, view!.q) === false) ||
    Object.entries(filter).some(([field, condition]) => {
      const column = columns.find((c) => c.filter && filterField(c) === field);
      const read = (column?.filter?.value as ((row: T) => unknown) | undefined) ?? column?.value;
      return !!read && !meetsCondition(condition, read(row));
    });
  const turn = (page: number, pageSize: number) => {
    if (pageSize !== view!.pageSize) return onView?.({ pageSize, page: 1 });
    if (page === view!.page + 1 && rows?.some(leftBehind)) {
      message.info("本页有改动，已重新读取");
      return onReload();
    }
    onView?.({ page });
  };

  const antColumns = columns.map((c): ColumnType<T> => {
    const field = filterField(c);
    return {
      key: c.key,
      title: c.title,
      width: c.grow ? undefined : c.width,
      minWidth: c.width,
      fixed: c.fixed ? "left" : undefined,
      align: c.align,
      className: c.align === "right" ? "num-col" : undefined,
      render: (_, row) => <Cell row={row} name={c.key} />,
      shouldCellUpdate: (row, before) => row !== before,
      ...(c.sort && view && { sorter: true, sortOrder: c.sort === sortKey ? (descending ? "descend" : "ascend") : null }),
      ...(c.filter &&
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
                onView?.({ filter: withCondition(filter, field, condition) });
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
    onView?.({ sort: order && sort ? (order === "descend" ? `-${sort}` : sort) : null });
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
          <Table<T>
            className="et-table"
            aria-label={label}
            rowKey={rowId}
            dataSource={rows}
            columns={antColumns}
            loading={{ spinning: !!loading, delay: 200 }}
            pagination={false}
            showSorterTooltip={false}
            tableLayout="fixed"
            scroll={{ x: columns.reduce((sum, c) => sum + c.width, checks ? CHECK_WIDTH : 0), y: "100%" }}
            locale={{
              emptyText: filtered ? (
                <Empty icon="search" text={noMatch}>
                  <button type="button" className="btn s" onClick={() => onView?.({ q: "", filter: {} })}>
                    清除筛选
                  </button>
                </Empty>
              ) : (
                empty
              ),
            }}
            rowClassName={(row) => (currentRow != null && rowId(row) === currentRow ? "et-current" : "")}
            onRow={(row) => ({
              onClick: onRowClick && (() => onRowClick(row)),
              "aria-current": currentRow != null && rowId(row) === currentRow ? true : undefined,
            })}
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
                    getCheckboxProps: (row) => ({ "aria-label": `选择「${rowName(row)}」`, disabled: selectable?.(row) === false }) as object,
                  }
                : undefined
            }
          />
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
