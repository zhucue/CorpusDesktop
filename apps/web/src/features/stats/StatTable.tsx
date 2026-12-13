import type { EvidenceInput, SearchDefinition, StatColumn, StatResult, StatRow } from "../../api";
import { ClipText, Tip } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { fmtValue } from "../../lib/format";
import { useOpenSearch } from "../search/links";
import { columnTip, fmtStat, num, rowLabel } from "./columns";
import { scopeNames } from "./conditions";
import { effectLabel, statEffect } from "./measures";
import { methodLabels } from "./methodLabels";
import { fieldLabel } from "../search/fields";

/** Column whose number links to the examples (frequency-like). */
function linkColumn(stat: StatResult): string | undefined {
  // 候选译法: the co-occurring sentences open the search with the translation condition (target_freq is the target side).
  if (stat.method === "translations") return stat.columns.find((c) => c.key === "cooc")?.key;
  const keys = ["freq", "target_freq", "hits"];
  return stat.columns.find((c) => keys.includes(c.key))?.key ?? stat.columns.find((c) => c.type === "number")?.key;
}

export function rowEvidence(stat: StatResult, row: StatRow): EvidenceInput {
  const lk = linkColumn(stat);
  const v = lk ? row.values[lk] : null;
  return {
    kind: "stat_row",
    ref: { stat_id: stat.id, row_key: row.key },
    text: `${rowLabel(stat, row)}${v != null ? ` · ${fmtValue(v)}` : ""}`,
    source: `${methodLabels[stat.method]} · ${scopeNames(stat)}`,
  };
}

/** Columns kept for export & check only (frontend-design.md 4.16.5, 4.16.6). */
const EXPORT_ONLY = new Set(["target_norm_range", "ref_norm_range", "freq_scaled"]);

/** 关键词: what stands after LL and the effect size, so that those two show without scrolling. */
const KEYWORD_LAST = new Set(["target_range", "ref_range", "target_pm", "ref_pm"]);

/**
 * Columns the table shows: without columns that are empty in every row (dispersion over one document), and without
 * those that repeat another: 分布部分数 when the parts are the documents (文档数); in 对比 the 查询式 of items called by
 * it, and the one 范围 of them all, which stands above the table.
 */
export function shownColumns(stat: StatResult): StatColumn[] {
  const parts = (stat.params as { parts?: unknown } | null)?.parts;
  const shown = stat.columns.filter((c) => {
    if (c.key === "part_range" && (parts === "document" || parts === undefined)) return false;
    if (EXPORT_ONLY.has(c.key)) return false;
    if (stat.method === "compare" && c.key === "query" && stat.rows.every((r) => r.values.query === r.values.label)) return false;
    if (stat.method === "compare" && c.key === "scope" && new Set(stat.rows.map((r) => r.values.scope)).size < 2) return false;
    return stat.rows.length === 0 || stat.rows.some((r) => r.values[c.key] != null && r.values[c.key] !== "");
  });
  const last = (c: StatColumn) => stat.method === "keywords" && KEYWORD_LAST.has(c.key);
  return [...shown.filter((c) => !last(c)), ...shown.filter(last)];
}

/** A column's name on the page: the likelihood and effect size in short (frontend-design.md 4.16.5, 4.16.6), and the
 *  group column of 文本指标, 对比 and 词汇等级 by its metadata field's Chinese name. */
export function columnLabel(stat: StatResult, c: StatColumn): string {
  if (c.key === "likelihood") return "LL";
  if (c.key === "effect") return effectLabel(statEffect(stat));
  if (c.key === { text_metrics: "group", compare: "value", vocab_profile: "item" }[stat.method as string]) return fieldLabel(c.label);
  // where the head wraps, a band (1001–2000 %) stays in one piece
  if (stat.method === "vocab_profile") return c.label.replace("–", "–\u2060").replace(/ %$/, "\u00a0%");
  return c.label;
}

function Cell({ col, value, stat }: { col: StatColumn; value: unknown; stat: StatResult }) {
  if (value == null || value === "") return <span className="muted">—</span>;
  if (col.type === "number") return <>{fmtStat(col.key, value, stat)}</>;
  return <>{String(value)}</>;
}

/** A row that shows its examples beside the table: a click on it, its numbers and 钉住 aside, or Enter on the row. */
export function rowProps(row: StatRow, selectedKey: string | null | undefined, onSelect: ((row: StatRow) => void) | undefined) {
  if (!onSelect) return {};
  return {
    tabIndex: 0,
    "aria-selected": row.key === selectedKey,
    onClick: (e: React.MouseEvent) => !(e.target as Element).closest("button, a") && onSelect(row),
    onKeyDown: (e: React.KeyboardEvent) => e.key === "Enter" && e.target === e.currentTarget && onSelect(row),
  };
}

/** Result table: numbers right-aligned in mono; the frequency number opens the search page, the row its examples. */
export function StatTable({
  stat,
  projectId,
  highlight,
  selectedKey,
  onSelect,
  cellBar,
  cellBarMax,
}: {
  stat: StatResult;
  projectId: string;
  highlight?: string;
  selectedKey?: string | null;
  /** the rows have examples: the one chosen */
  onSelect?: (row: StatRow) => void;
  cellBar?: string;
  /** the largest value of cellBar in the whole result, where the table shows one page of it */
  cellBarMax?: number;
}) {
  const go = useOpenSearch(projectId);
  const link = linkColumn(stat);
  const barMax = cellBarMax ?? (cellBar ? Math.max(...stat.rows.map((r) => num(r.values[cellBar]) ?? 0), 1) : 1);
  /** The search a cell opens: that of the row, or of the item whose hits it counts (对比 by a field: hits_1 …). */
  const cellSearch = (key: string, row: StatRow): SearchDefinition | null | undefined =>
    row.searches ? row.searches[Number(/^hits_(\d+)$/.exec(key)?.[1]) - 1]?.search : key === link ? row.search : undefined;
  const columns = shownColumns(stat);
  // what a row is about (word, document, value): it stays at the left edge while the numbers scroll
  const firstStr = stat.columns.find((x) => x.type === "string");
  // a rank column (名次) numbers the rows already
  const numbered = !stat.columns.some((c) => c.key === "rank");

  return (
    <table className={`tbl mid stat-tbl ${stat.method === "text_metrics" || stat.method === "vocab_profile" ? "many" : ""}`}>
      <thead>
        <tr>
          {numbered && <th className="stat-rank">#</th>}
          {columns.map((c) => {
            const tip = columnTip(stat, c);
            return (
              <th key={c.key} className={c.key === "rank" ? "r stat-rank" : c.type === "number" ? "r" : c === firstStr ? "stat-lead" : undefined}>
                {tip ? (
                  <Tip title={tip}>
                    <span className="col-tip">{columnLabel(stat, c)}</span>
                  </Tip>
                ) : (
                  columnLabel(stat, c)
                )}
                {c.unit ? <span className="muted"> · {c.unit}</span> : null}
              </th>
            );
          })}
          <th className="stat-acts" />
        </tr>
      </thead>
      <tbody className="stagger">
        {stat.rows.map((row, i) => {
          const rowCls = [row.key === selectedKey ? "sel" : "", row.hidden ? "row-hidden" : ""].filter(Boolean).join(" ") || undefined;
          return (
            <tr key={`${row.key}-${row.order ?? i}`} style={{ ["--i" as string]: i }} className={rowCls} {...rowProps(row, selectedKey, onSelect)}>
              {numbered && <td className="num stat-rank">{fmtValue(row.order ?? i + 1)}</td>}
              {columns.map((c) => {
                const v = row.values[c.key];
                const isNum = c.type === "number";
                const isPrimaryLabel = c === firstStr;
                const search = v == null ? undefined : cellSearch(c.key, row);
                return (
                  <td
                    key={c.key}
                    className={c.key === "rank" ? "r num stat-rank" : isNum ? "r num" : isPrimaryLabel ? "stat-lead" : undefined}
                    style={
                      c.key === highlight
                        ? { color: "var(--accent)", fontWeight: 600 }
                        : isPrimaryLabel
                          ? { fontWeight: 500 }
                          : undefined
                    }
                  >
                    {search ? (
                      <button className="numlink" type="button" onClick={() => go(search)}>
                        <Cell col={c} value={v} stat={stat} />
                      </button>
                    ) : isPrimaryLabel ? (
                      <span className="row" style={{ gap: 6 }}>
                        <ClipText>
                          <Cell col={c} value={v} stat={stat} />
                        </ClipText>
                        {row.hidden && <span className="tag t-gray stop-tag">停用词</span>}
                      </span>
                    ) : (
                      <Cell col={c} value={v} stat={stat} />
                    )}
                    {c.key === cellBar && (
                      <span className="cell-bar" style={{ ["--i" as string]: i }}>
                        <i style={{ ["--v" as string]: `${(((num(v) ?? 0) / barMax) * 100).toFixed(0)}%` }} />
                      </span>
                    )}
                  </td>
                );
              })}
              <td className="r stat-acts">
                <PinButton input={rowEvidence(stat, row)} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
