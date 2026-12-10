import { useNavigate } from "react-router";
import type { AlignedCondition, CollocateCondition, EvidenceInput, SearchRequest, SearchScope, StatColumn, StatProfile, StatResult, StatRow } from "../../api";
import { Tip } from "../../components/common";
import { PinButton } from "../../components/global/evidence";
import { Icon } from "../../components/Icon";
import { fmtValue } from "../../lib/format";
import { effectLabel } from "./antconc";
import { columnTip, fmtStat, num, rowLabel, statProfile } from "./columns";
import { methodLabels } from "./methodLabels";
import { fieldLabel } from "../search/fields";


/**
 * URL of the search page for a stat row ("回到例句"):
 * ?q=查询式&scope=<JSON>[&profile=antconc|platform][&layers=<JSON>][&aligned=<JSON>][&collocate=<JSON>].
 */
export function rowSearchHref(
  projectId: string,
  query: string,
  scope: SearchScope,
  layers?: SearchRequest["layers"],
  aligned?: AlignedCondition | null,
  profile?: StatProfile,
  collocate?: CollocateCondition | null,
): string {
  const p = new URLSearchParams({ q: query, scope: JSON.stringify(scope) });
  if (profile) p.set("profile", profile);
  // rows counted on annotation layers ({pos=}, {dep=}, [标签]) must search the same layers
  if (layers && Object.keys(layers).length) p.set("layers", JSON.stringify(layers));
  if (aligned?.query) p.set("aligned", JSON.stringify({ op: aligned.op, query: aligned.query }));
  if (collocate?.word) {
    p.set(
      "collocate",
      JSON.stringify({
        word: collocate.word,
        window_left: collocate.window_left,
        window_right: collocate.window_right,
      }),
    );
  }
  return `/p/${projectId}/search?${p.toString()}`;
}

/** The stat's annotation layers (params.layers), without empty entries. */
export function statLayers(stat: StatResult): SearchRequest["layers"] | undefined {
  const l = (stat.params as { layers?: Record<string, string | null> } | null)?.layers;
  if (!l) return undefined;
  const out: Record<string, string> = {};
  for (const k of ["pos", "dep", "span"] as const) if (l[k]) out[k] = l[k]!;
  return Object.keys(out).length ? out : undefined;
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

/**
 * Columns the table shows: without columns that are empty in every row (dispersion over one document), and without
 * 分布部分数 when the parts are the documents (it repeats 文档频率).
 */
export function shownColumns(stat: StatResult): StatColumn[] {
  const profile = statProfile(stat);
  const parts = (stat.params as { parts?: unknown } | null)?.parts;
  const docParts = (parts === "document" || parts === undefined) && stat.columns.some((c) => c.key === "doc_freq");
  return stat.columns.filter((c) => {
    if (c.key === "range" && docParts && stat.method === "frequency") return false;
    // AntConc keywords keep target_norm_range and ref_norm_range for export & check only (frontend-design.md 4.16.5).
    if (profile === "antconc" && stat.method === "keywords" && (c.key === "target_norm_range" || c.key === "ref_norm_range")) return false;
    // AntConc collocations keep freq_scaled for export & check only (frontend-design.md 4.16.6).
    if (profile === "antconc" && stat.method === "collocations" && c.key === "freq_scaled") return false;
    return stat.rows.length === 0 || stat.rows.some((r) => r.values[c.key] != null && r.values[c.key] !== "");
  });
}

/** A column's name on the page: AntConc LL / effect short labels (frontend-design.md 4.16.5, 4.16.6), and the group / value
 *  column of 文本指标 and 对比 by its metadata field's Chinese name. */
export function columnLabel(stat: StatResult, c: StatColumn): string {
  if (statProfile(stat) === "antconc") {
    if (c.key === "likelihood") return "LL";
    if (c.key === "effect") {
      const eff = stat.totals?.effect ?? (stat.params as { effect?: string } | null)?.effect ?? (stat.method === "collocations" ? "mi" : "dice");
      return effectLabel(eff);
    }
  }
  if ((c.key === "group" && stat.method === "text_metrics") || (c.key === "value" && stat.method === "compare")) return fieldLabel(c.label);
  return c.label;
}

/** Keyword columns computed with 0.5 smoothing when a count is 0 (row.values.smoothed). */
const SMOOTHED_COLUMNS = new Set(["pct_diff", "odds_ratio"]);

function Cell({ col, value, profile }: { col: StatColumn; value: unknown; profile: StatProfile }) {
  if (value == null || value === "") return <span className="muted">—</span>;
  if (col.type === "number") return <>{fmtStat(col.key, value, profile)}</>;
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
  ranks,
}: {
  stat: StatResult;
  projectId: string;
  highlight?: string;
  selected?: number | null;
  selectedKey?: string | null;
  cellBar?: string;
  /** Original 1-based positions for platform results when hidden stopword rows are filtered out. */
  ranks?: number[];
}) {
  const navigate = useNavigate();
  const profile = statProfile(stat);
  const link = linkColumn(stat);
  const barMax = cellBar ? Math.max(...stat.rows.map((r) => num(r.values[cellBar]) ?? 0), 1) : 1;
  const go = (q: string | null | undefined, row: StatRow) =>
    q &&
    navigate(
      rowSearchHref(
        projectId,
        q,
        row.search_scope,
        row.search_layers ?? statLayers(stat),
        row.search_aligned,
        row.search_profile ?? profile,
        row.search_collocate,
      ),
    );
  /** P10 compare rows with by: hits_{i} opens item i's search narrowed to the row's value. */
  const itemSearch = (key: string, row: StatRow) => {
    const m = /^hits_(\d+)$/.exec(key);
    const s = m ? row.searches?.[Number(m[1]) - 1] : undefined;
    return s?.search_query ? s : undefined;
  };
  const platformColl = stat.method === "collocations" && profile !== "antconc";
  const columns = shownColumns(stat);
  const firstStr = stat.columns.find((x) => x.type === "string");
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
              <th key={c.key} className={c.type === "number" ? "r" : undefined}>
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
          <th style={{ width: platformColl ? 150 : 96 }} />
        </tr>
      </thead>
      <tbody className="stagger">
        {stat.rows.map((row, i) => {
          const isSel = selectedKey != null ? row.key === selectedKey : selected === i;
          const rowCls = [isSel ? "sel" : "", row.hidden ? "row-hidden" : ""].filter(Boolean).join(" ") || undefined;
          return (
            <tr key={`${row.key}-${row.order ?? i}`} style={{ ["--i" as string]: i }} className={rowCls}>
              {numbered && <td className="mono muted small">{ranks?.[i] ?? i + 1}</td>}
              {columns.map((c) => {
                const v = row.values[c.key];
                const isNum = c.type === "number";
                const isPrimaryLabel = c === firstStr;
                return (
                  <td
                    key={c.key}
                    className={isNum ? "r num" : undefined}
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
                          navigate(rowSearchHref(projectId, s.search_query!, s.search_scope, row.search_layers ?? statLayers(stat), undefined, "platform"));
                        }}
                      >
                        <Cell col={c} value={v} profile={profile} />
                      </button>
                    ) : c.key === link && row.search_query && v != null ? (
                      <button className="numlink" type="button" onClick={() => go(row.search_query, row)}>
                        <Cell col={c} value={v} profile={profile} />
                      </button>
                    ) : isPrimaryLabel && row.hidden ? (
                      <span className="row" style={{ gap: 6 }}>
                        <span>
                          <Cell col={c} value={v} profile={profile} />
                        </span>
                        <span className="tag t-gray stop-tag">停用词</span>
                      </span>
                    ) : (
                      <Cell col={c} value={v} profile={profile} />
                    )}
                    {SMOOTHED_COLUMNS.has(c.key) && row.values.smoothed && v != null ? <span className="muted"> 平滑</span> : null}
                    {c.key === cellBar && (
                      <span className="cell-bar" style={{ ["--i" as string]: i }}>
                        <i style={{ ["--v" as string]: `${(((num(v) ?? 0) / barMax) * 100).toFixed(0)}%` }} />
                      </span>
                    )}
                  </td>
                );
              })}
              <td className="r">
                <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                  {platformColl ? (
                    <>
                      <button className="back" type="button" disabled={!row.search_query} onClick={() => go(row.search_query, row)} title="节点词在左、搭配词在右">
                        右侧
                        <Icon name="right" size={14} />
                      </button>
                      <button className="back" type="button" disabled={!row.search_query_reverse} onClick={() => go(row.search_query_reverse, row)} title="搭配词在左、节点词在右">
                        左侧
                        <Icon name="right" size={14} />
                      </button>
                    </>
                  ) : stat.method === "text_metrics" || row.searches || !row.search_query ? null : (
                    // a row without a query (an item no search can find) has no examples to open
                    <button className="back" type="button" onClick={() => go(row.search_query, row)}>
                      回到例句
                      <Icon name="right" size={14} />
                    </button>
                  )}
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
