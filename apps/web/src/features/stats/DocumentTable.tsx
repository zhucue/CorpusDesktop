import { Pagination } from "antd";
import { useMemo } from "react";
import type { StatResult, StatRow } from "../../api";
import { ClipText, Tip } from "../../components/common";
import { InsertButton } from "../../components/global/excerpts";
import { rowInput, useTableTitle } from "../../components/global/tableTitle";
import { Icon } from "../../components/Icon";
import { fmt, fmtFixed } from "../../lib/format";
import { useOpenSearch } from "../search/links";
import { columnTip, num, rowLabel } from "./columns";
import { ScrollBox, type Scrolled } from "./ScrollBox";
import { rowProps } from "./StatTable";
import { STAT_PAGE_SIZE } from "./useStatJob";

/** Cells of the strip a hit can fall into. */
const CELLS = 200;

/** Where in the document the hits are: one line for each, the start of the document on the left. The whole document fits
 * the width of the column. */
export function Plot({ cells, segments }: { cells: number[]; segments: unknown }) {
  const text = `十段各 ${(segments as number[]).join("、")} 次`;
  return (
    <Tip title={text}>
      <svg className="doc-plot" viewBox={`0 0 ${CELLS} 14`} preserveAspectRatio="none" height={14} role="img" aria-label={text}>
        <path d={cells.map((x) => `M${x + 0.5} 0V14`).join("")} />
      </svg>
    </Tip>
  );
}

export interface DocumentSort {
  key: string;
  desc: boolean;
}

/** The rows of 每篇文档 in the order of one of its columns. */
export function documentRows(stat: StatResult, sort: DocumentSort): StatRow[] {
  const sign = sort.desc ? -1 : 1;
  const value = (v: unknown) => num(v) ?? 0;
  return [...stat.rows].sort((a, b) => {
    const [x, y] = [a.values[sort.key], b.values[sort.key]];
    return sign * (sort.key === "document" ? String(x).localeCompare(String(y), "zh", { numeric: true }) : value(x) - value(y));
  });
}

/**
 * 每篇文档 of a distribution (contracts/p15-b.md §2.3), the numbers of AntConc's Plot: the documents with a hit, most
 * even first. `stat` has all the rows: they are sorted and paged here.
 */
export function DocumentTable({
  stat,
  projectId,
  page,
  sort,
  onView,
  selectedKey,
  onSelect,
  scrolled,
}: {
  stat: StatResult;
  projectId: string;
  page: number;
  sort: DocumentSort;
  onView: (page: number, sort: DocumentSort) => void;
  selectedKey: string | null;
  onSelect: (row: StatRow) => void;
  scrolled: Scrolled;
}) {
  const open = useOpenSearch(projectId);
  const rows = useMemo(() => documentRows(stat, sort), [stat, sort]);
  const inserted = { title: useTableTitle(projectId, stat), columns: stat.columns.map((c) => c.key) };
  return (
    <>
      <ScrollBox key={`${page} ${sort.key} ${sort.desc}`} className="stat-scroll" name="table" scrolled={scrolled}>
        <table className="tbl mid stat-tbl">
          <thead>
            <tr>
              {stat.columns.map((c) => {
                const on = sort.key === c.key;
                const tip = columnTip(stat, c);
                const head = (
                  <button
                    type="button"
                    className="th-sort"
                    onClick={() => onView(1, { key: c.key, desc: on ? !sort.desc : c.type === "number" })}
                  >
                    <span className={tip ? "col-tip" : undefined}>{c.label}</span>
                    {on && <Icon name={sort.desc ? "down" : "up"} size={12} />}
                  </button>
                );
                return (
                  <th key={c.key} className={c.type === "number" ? "r" : "stat-lead"} aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"}>
                    {tip ? <Tip title={tip}>{head}</Tip> : head}
                  </th>
                );
              })}
              <th style={{ width: CELLS }}>篇内分布</th>
              <th className="stat-acts" />
            </tr>
          </thead>
          <tbody>
            {rows.slice((page - 1) * STAT_PAGE_SIZE, page * STAT_PAGE_SIZE).map((row) => (
              <tr key={row.key} className={row.key === selectedKey ? "sel" : undefined} {...rowProps(row, selectedKey, onSelect)}>
                <td className="stat-lead" style={{ fontWeight: 500 }}>
                  <ClipText>{rowLabel(stat, row)}</ClipText>
                </td>
                <td className="r num">
                  <button className="numlink" type="button" onClick={() => row.search && open(row.search)}>
                    {fmt(num(row.values.hits) ?? 0)}
                  </button>
                </td>
                <td className="r num">{fmt(num(row.values.tokens) ?? 0)}</td>
                <td className="r num">{fmtFixed(num(row.values.per_million) ?? 0, 3)}</td>
                <td className="r num" style={{ color: "var(--accent)", fontWeight: 600 }}>
                  {fmtFixed(num(row.values.dispersion) ?? 0, 3)}
                </td>
                <td>
                  <Plot cells={row.plot ?? []} segments={row.values.segments} />
                </td>
                <td className="r stat-acts">
                  <InsertButton input={rowInput(stat, row, inserted)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      {rows.length > STAT_PAGE_SIZE && (
        <div className="res-pager">
          <Pagination size="small" current={page} pageSize={STAT_PAGE_SIZE} total={rows.length} showSizeChanger={false} onChange={(next) => onView(next, sort)} />
        </div>
      )}
    </>
  );
}
