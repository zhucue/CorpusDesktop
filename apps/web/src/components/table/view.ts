import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { TableFilter } from "../../api";
import type { TableView } from "./types";

export const PAGE_SIZES = [50, 100, 200];

function readFilter(raw: string | null): TableFilter {
  try {
    const value = JSON.parse(raw ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Search, filter, sort and page of a table, kept in the address (`q`, `filter`, `sort`, `page`, `size`) so that they
 * survive a reload and coming back; other parameters stay. Everything but a page change goes back to page 1. */
export function useTableView(): [TableView, (change: Partial<TableView>) => void] {
  const [params, setParams] = useSearchParams();
  const [q, filter, sort, page, size] = ["q", "filter", "sort", "page", "size"].map((k) => params.get(k));
  const view = useMemo<TableView>(
    () => ({ q: q ?? "", filter: readFilter(filter), sort, page: Math.max(1, Number(page) || 1), pageSize: PAGE_SIZES.includes(Number(size)) ? Number(size) : PAGE_SIZES[0] }),
    [q, filter, sort, page, size],
  );
  const change = useCallback(
    (c: Partial<TableView>) =>
      setParams(
        (now) => {
          const next = new URLSearchParams(now);
          const put = (k: string, v: string | null | undefined) => (v ? next.set(k, v) : next.delete(k));
          if (c.q !== undefined) put("q", c.q.trim());
          if (c.filter) put("filter", Object.keys(c.filter).length ? JSON.stringify(c.filter) : null);
          if (c.sort !== undefined) put("sort", c.sort);
          if (c.pageSize) put("size", c.pageSize === PAGE_SIZES[0] ? null : String(c.pageSize));
          put("page", c.page && c.page > 1 ? String(c.page) : null);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return [view, change];
}

/** The same view as parameters of a list endpoint. */
export const viewQuery = (v: TableView) => ({
  q: v.q || undefined,
  filter: Object.keys(v.filter).length ? JSON.stringify(v.filter) : undefined,
  sort: v.sort ?? undefined,
  page: v.page,
  page_size: v.pageSize,
});
