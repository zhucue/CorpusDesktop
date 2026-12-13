import { useNavigate } from "react-router";
import type { AlignedCondition, EvidenceInput, StatColumn, StatMethod, StatResult, StatRow } from "../../api";
import { ClipText, Tip } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { Icon } from "../../components/Icon";
import { fmtValue } from "../../lib/format";
import { rowSearch, type RowSearch, searchHref } from "../search/links";
import { columnTip, fmtStat, num, rowLabel } from "./columns";
import { effectLabel, NO_SEARCH, statEffect } from "./measures";
import { methodLabels } from "./methodLabels";
import { fieldLabel } from "../search/fields";

/** The stat's annotation layers (params.layers), without empty entries. */
export function statLayers(stat: StatResult): { pos?: string; dep?: string; span?: string } | undefined {
  const l = (stat.params as { layers?: Record<string, string | null> } | null)?.layers;
  if (!l) return undefined;
  const out: Record<string, string> = {};
  for (const k of ["pos", "dep", "span"] as const) if (l[k]) out[k] = l[k]!;
  return Object.keys(out).length ? out : undefined;
}

/** The stat's translation condition (params.aligned). */
export const statAligned = (stat: StatResult) => (stat.params as { aligned?: AlignedCondition | null } | null)?.aligned ?? null;

/** URL of the search page for a stat row (回到例句): the search of the row, on the annotation layers and with the
 * translation condition of the whole result where the row names none. null: no search lists its hits. */
export function rowHref(projectId: string, stat: StatResult, row: RowSearch): string | null {
  const s = rowSearch({ ...row, search_layers: row.search_layers ?? statLayers(stat), search_aligned: row.search_aligned ?? statAligned(stat) });
  return s && searchHref(projectId, s);
}

/** Column whose number links to the examples (frequency-like). */
function linkColumn(stat: StatResult): string | undefined {
  // 译法: the co-occurring sentences open the search with the translation condition (target_freq is the target side).
  if (stat.method === "translations") return stat.columns.find((c) => c.key === "cooc")?.key;
  const keys = ["freq", "target_freq", "hits"];
  return stat.columns.find((c) => keys.includes(c.key))?.key ?? stat.columns.find((c) => c.type === "number")?.key;
}

export function rowEvidence(stat: StatResult, row: StatRow): EvidenceInput {
  const lk = linkColumn(stat);
  const v = lk ? row.values[lk] : null;
  return {
    kind: "stat_row",
    ref: { stat_id: stat.id, row_key: row.key, search_query: row.search_query ?? undefined, scope: row.search_scope },
    text: `${rowLabel(stat, row)}${v != null ? ` · ${fmtValue(v)}` : ""}`,
    source: `${methodLabels[stat.method]} · ${stat.scope.name}`,
  };
}

const LINKED = new Set<StatMethod>(["frequency", "ngrams", "collocations", "keywords", "distribution", "breakdown", "translations"]);

/** Columns kept for export & check only (frontend-design.md 4.16.5, 4.16.6). */
const EXPORT_ONLY = new Set(["target_norm_range", "ref_norm_range", "freq_scaled"]);

/**
 * Columns the table shows: without columns that are empty in every row (dispersion over one document), and without
 * 分布部分数 when the parts are the documents (it repeats 文档数).
 */
export function shownColumns(stat: StatResult): StatColumn[] {
  const parts = (stat.params as { parts?: unknown } | null)?.parts;
  return stat.columns.filter((c) => {
    if (c.key === "part_range" && (parts === "document" || parts === undefined)) return false;
    if (EXPORT_ONLY.has(c.key)) return false;
    return stat.rows.length === 0 || stat.rows.some((r) => r.values[c.key] != null && r.values[c.key] !== "");
  });
}

/** A column's name on the page: the likelihood and effect size in short (frontend-design.md 4.16.5, 4.16.6), and the
 *  group / value column of 文本指标 and 对比 by its metadata field's Chinese name. */
export function columnLabel(stat: StatResult, c: StatColumn): string {
  if (c.key === "likelihood") return "LL";
  if (c.key === "effect") return effectLabel(statEffect(stat));
  if ((c.key === "group" && stat.method === "text_metrics") || (c.key === "value" && stat.method === "compare")) return fieldLabel(c.label);
  return c.label;
}

function Cell({ col, value, stat }: { col: StatColumn; value: unknown; stat: StatResult }) {
  if (value == null || value === "") return <span className="muted">—</span>;
  if (col.type === "number") return <>{fmtStat(col.key, value, stat)}</>;
  return <>{String(value)}</>;
}

/** Result table: numbers right-aligned in mono; the frequency number and "回到例句" open the search page. */
export function StatTable({
  stat,
  projectId,
  highlight,
  selected,
  selectedKey,
  cellBar,
  cellBarMax,
}: {
  stat: StatResult;
  projectId: string;
  highlight?: string;
  selected?: number | null;
  selectedKey?: string | null;
  cellBar?: string;
  /** the largest value of cellBar in the whole result, where the table shows one page of it */
  cellBarMax?: number;
}) {
  const navigate = useNavigate();
  const link = linkColumn(stat);
  const barMax = cellBarMax ?? (cellBar ? Math.max(...stat.rows.map((r) => num(r.values[cellBar]) ?? 0), 1) : 1);
  const go = (row: RowSearch) => {
    const href = rowHref(projectId, stat, row);
    if (href) navigate(href);
  };
  /** P10 compare rows with by: hits_{i} opens item i's search narrowed to the row's value. */
  const itemSearch = (key: string, row: StatRow) => {
    const m = /^hits_(\d+)$/.exec(key);
    const s = m ? row.searches?.[Number(m[1]) - 1] : undefined;
    return s?.search_query ? s : undefined;
  };
  const columns = shownColumns(stat);
  // what a row is about (word, document, value): it stays at the left edge while the numbers scroll
  const firstStr = stat.columns.find((x) => x.type === "string");
  // results of these methods have a search per row, except the odd row that cannot be put into one
  const linked = LINKED.has(stat.method);
  // a rank column (名次) numbers the rows already
  const numbered = !stat.columns.some((c) => c.key === "rank");

  return (
    <table className="tbl mid stat-tbl">
      <thead>
        <tr>
          {numbered && <th style={{ width: 44 }}>#</th>}
          {columns.map((c) => {
            const tip = columnTip(stat, c);
            return (
              <th key={c.key} className={c.type === "number" ? "r" : c === firstStr ? "stat-lead" : undefined}>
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
          <th className="stat-acts" style={{ width: 96 }} />
        </tr>
      </thead>
      <tbody className="stagger">
        {stat.rows.map((row, i) => {
          const isSel = selectedKey != null ? row.key === selectedKey : selected === i;
          const rowCls = [isSel ? "sel" : "", row.hidden ? "row-hidden" : ""].filter(Boolean).join(" ") || undefined;
          return (
            <tr key={`${row.key}-${row.order ?? i}`} style={{ ["--i" as string]: i }} className={rowCls}>
              {numbered && <td className="mono muted small">{i + 1}</td>}
              {columns.map((c) => {
                const v = row.values[c.key];
                const isNum = c.type === "number";
                const isPrimaryLabel = c === firstStr;
                return (
                  <td
                    key={c.key}
                    className={isNum ? "r num" : isPrimaryLabel ? "stat-lead" : undefined}
                    style={
                      c.key === highlight
                        ? { color: "var(--accent)", fontWeight: 600 }
                        : isPrimaryLabel
                          ? { fontWeight: 500 }
                          : undefined
                    }
                  >
                    {itemSearch(c.key, row) && v != null ? (
                      <button
                        className="numlink"
                        type="button"
                        onClick={() => {
                          const s = itemSearch(c.key, row)!;
                          go({ ...s, search_layers: s.search_layers ?? row.search_layers });
                        }}
                      >
                        <Cell col={c} value={v} stat={stat} />
                      </button>
                    ) : c.key === link && row.search_query && v != null ? (
                      <button className="numlink" type="button" onClick={() => go(row)}>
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
                <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                  {stat.method === "text_metrics" || row.searches ? null : row.search_query ? (
                    <button className="back" type="button" onClick={() => go(row)}>
                      回到例句
                      <Icon name="right" size={14} />
                    </button>
                  ) : linked ? (
                    <Tip title={NO_SEARCH}>
                      <span className="tip-host">
                        <button className="back" type="button" disabled>
                          回到例句
                          <Icon name="right" size={14} />
                        </button>
                      </span>
                    </Tip>
                  ) : null}
                  <PinButton input={rowEvidence(stat, row)} />
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
