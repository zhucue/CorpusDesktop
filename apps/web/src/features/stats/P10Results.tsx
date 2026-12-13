import { Select } from "antd";
import { useCallback, useMemo } from "react";
import type { CompareTestResult, SearchDefinition, StatColumn, StatResult, StatRow, TextMetricGroup } from "../../api";
import { ClipText, Tip } from "../../components/common";
import { InsertButton } from "../../components/global/excerpts";
import { rowInput, useTableTitle } from "../../components/global/tableTitle";
import { EChart, type ChartSize, type ChartTokens } from "../../components/results/EChart";
import { fmt, fmtFixed, fmtValue } from "../../lib/format";
import { levelColors } from "../../theme/chartColors";
import { useOpenSearch } from "../search/links";
import { COLUMN_TIPS, columnDigits, findColumn, fmtStat, num, rowLabel, TEXT_METRICS } from "./columns";
import { fieldLabel, toScope } from "./formParts";
import { NO_SEARCH, sketchExamples } from "./measures";
import { rowProps } from "./StatTable";
import { boxplotOption, multiOption, stackedOption, type Series } from "./p10Charts";

/** A column's page text (fixed decimals, true minus), "—" when empty. */
const colText = (key: string, v: unknown) => (num(v) == null ? "—" : fmtStat(key, v));
/** A statistic outside the columns (test values, group mean and SD): two decimals, or more when its column has more. */
const measure = (v: unknown, key?: string) => {
  const n = num(v);
  return n == null ? "—" : fmtFixed(n, key ? Math.max(2, columnDigits(key)) : 2);
};

/** p values: three decimals, small ones as < 0.001. */
export function fmtP(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  return p < 0.001 ? "< 0.001" : p.toFixed(3);
}

function HeadLabel({ k, label }: { k: string; label: string }) {
  const tip = COLUMN_TIPS[k];
  return tip ? (
    <Tip title={tip}>
      <span className="col-tip">{label}</span>
    </Tip>
  ) : (
    <>{label}</>
  );
}

function ChartCard({ title, children, extra }: { title: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="card card-pad col gap-16">
      <div className="row between">
        <h2>{title}</h2>
        {extra}
      </div>
      {children}
    </div>
  );
}

// ---------- 文本指标 ----------

/** text_metrics totals.groups (per metric: [{value, documents, mean, sd}]) as one entry per value; the document
 * count is that of the first metric (words: every document of the group). */
export function metricGroups(stat: StatResult): TextMetricGroup[] {
  const g = stat.totals.groups as unknown;
  if (Array.isArray(g)) return g as TextMetricGroup[];
  if (g && typeof g === "object") {
    const byValue = new Map<string, TextMetricGroup>();
    for (const [metric, list] of Object.entries(g as NonNullable<StatResult["totals"]["groups"]>)) {
      for (const e of list ?? []) {
        const cur = byValue.get(String(e.value)) ?? { value: String(e.value), documents: e.documents, mean: {}, sd: {} };
        cur.mean[metric] = e.mean;
        cur.sd[metric] = e.sd;
        byValue.set(cur.value, cur);
      }
    }
    return [...byValue.values()];
  }
  return [];
}

const metricLabel = (stat: StatResult, key: string) => stat.columns.find((c) => c.key === key)?.label ?? TEXT_METRICS.find((m) => m.key === key)?.label ?? key;

export function notesOf(stat: StatResult): string[] {
  const n = stat.totals.notes;
  return Array.isArray(n) ? n : n ? [n] : [];
}

/** The row value that names a document's group: `group`, or the group_by field itself. */
function groupKey(stat: StatResult): string | null {
  const field = (stat.params as { group_by?: string | null }).group_by;
  if (!field) return null;
  if (stat.columns.some((c) => c.key === "group") || stat.rows.some((r) => "group" in r.values)) return "group";
  return field;
}

/** `metric`: what the box plot shows; undefined: the first. */
export function TextMetricsView({
  stat,
  table,
  metric: chosen,
  onMetric,
  insert,
}: {
  stat: StatResult;
  table: React.ReactNode;
  metric: string | undefined;
  onMetric: (key: string) => void;
  /** 插入图 */
  insert: React.ReactNode;
}) {
  const groups = metricGroups(stat);
  const field = (stat.params as { group_by?: string | null }).group_by ?? null;
  const metricCols = stat.columns.filter((c) => c.type === "number" && TEXT_METRICS.some((m) => m.key === c.key));
  const metric = chosen ?? metricCols[0]?.key ?? "";
  const gk = groupKey(stat);
  const boxes = useMemo(() => {
    const by = new Map<string, number[]>();
    for (const g of groups) by.set(String(g.value), []);
    for (const r of stat.rows) {
      const v = num(r.values[metric]);
      const name = gk ? String(r.values[gk] ?? "（无）") : "全部";
      if (!by.has(name)) by.set(name, []);
      if (v != null) by.get(name)!.push(v);
    }
    return [...by.entries()].map(([name, values]) => ({ name, values }));
  }, [stat, metric, gk, groups]);
  const build = useCallback((t: ChartTokens, size?: ChartSize) => boxplotOption(t, boxes, metricLabel(stat, metric), size), [boxes, metric, stat]);
  const metricsInGroups = metricCols.filter((c) => groups.some((g) => g.mean && c.key in g.mean));
  const chart = metricCols.length > 0 && (
    <ChartCard
      title={`箱线图 · ${metricLabel(stat, metric)}`}
      extra={
        <div className="row" style={{ gap: 8 }}>
          <Select size="small" value={metric} onChange={onMetric} style={{ width: 170 }} aria-label="图表指标" options={metricCols.map((c) => ({ value: c.key, label: c.label }))} />
          {insert}
        </div>
      }
    >
      <EChart build={build} height={260} label="文本指标箱线图" />
    </ChartCard>
  );

  // the notes sit under the result head (ResultView); the group summary is full width above the box plot
  return (
    <div className="col gap-20">
      {table}
      {groups.length === 0 ? (
        chart
      ) : (
        <>
          <div className="card">
            <div className="card-head">
              <h2>分组汇总 · {fieldLabel(field ?? "")}</h2>
              <span className="res-meta">均值 ± SD</span>
            </div>
            <div className="stat-scroll">
              <table className="tbl mid stat-tbl many" aria-label="分组汇总">
                <thead>
                  <tr>
                    <th className="stat-lead">{fieldLabel(field ?? "")}</th>
                    <th className="r">文档数</th>
                    {metricsInGroups.map((c) => (
                      <th key={c.key} className="r">
                        <HeadLabel k={c.key} label={c.label} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.value}>
                      <td className="stat-lead" style={{ fontWeight: 500 }}>
                        <ClipText>{g.value}</ClipText>
                      </td>
                      <td className="r num">{colText("documents", g.documents)}</td>
                      {metricsInGroups.map((c) => (
                        <td key={c.key} className="r num">
                          {g.mean?.[c.key] == null ? (
                            "—"
                          ) : (
                            <>
                              {measure(g.mean[c.key], c.key)} <span className="sd">± {measure(g.sd?.[c.key], c.key)}</span>
                            </>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {chart}
        </>
      )}
    </div>
  );
}

// ---------- 词汇等级 ----------

const OFF_LIST = "表外";
const isOffList = (c: { key: string; label: string }) => c.label === OFF_LIST || c.key === "off_list";
const LEVEL_COLUMN = /^(level_\d+|off_list)$/;
const stripPct = (label: string) => label.replace(/\s*%$/, "");

/** Long shape (by=corpus): one row per level. Wide shape (by=document / field): one row per part, a column per level. */
function vocabSeries(stat: StatResult): { categories: string[]; series: (Series & { off: boolean })[] } {
  const levelCol = stat.columns.find((c) => c.key === "level");
  if (levelCol) {
    const cov = findColumn(stat.columns, /coverage|pct/i, /覆盖率|%/);
    return {
      categories: [stat.scope.name],
      series: stat.rows.map((r) => {
        const name = String(r.values.level ?? r.key);
        return { name, values: [num(cov ? r.values[cov.key] : null)], off: isOffList({ key: r.key, label: name }) };
      }),
    };
  }
  const cols = stat.columns.filter((c) => c.type === "number" && LEVEL_COLUMN.test(c.key));
  const rows = stat.rows.slice(0, 60);
  return {
    categories: rows.map((r) => rowLabel(stat, r)),
    series: cols.map((c) => ({ name: stripPct(c.label), values: rows.map((r) => num(r.values[c.key])), off: isOffList({ key: c.key, label: stripPct(c.label) }) })),
  };
}

/** by=corpus: the most frequent off-list words (totals.off_list), each back to its examples. */
function OffListWords({ stat, projectId }: { stat: StatResult; projectId: string }) {
  const open = useOpenSearch(projectId);
  const words = stat.totals.off_list ?? [];
  if (!words.length) return null;
  const scope = toScope(stat.params.scope) ?? toScope(stat.scope);
  // compact columns of 词 · 词次 under the chart
  return (
    <section className="off-words" aria-label="表外词">
      <div className="off-head">
        <h3>表外词 · 前 {words.length}</h3>
        <span className="res-meta">词次</span>
      </div>
      <ul className="offlist">
        {words.map((w) => (
          <li key={w.item}>
            <span className="ellipsis" title={w.item}>
              {w.item}
            </span>
            {w.search_query ? (
              <button className="numlink" type="button" onClick={() => open({ scope, query: w.search_query! })}>
                {colText("freq", w.freq)}
              </button>
            ) : (
              <span className="num">{colText("freq", w.freq)}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function VocabView({ stat, projectId, table, insert }: { stat: StatResult; projectId: string; table: React.ReactNode; /** 插入图 */ insert: React.ReactNode }) {
  const { categories, series } = useMemo(() => vocabSeries(stat), [stat]);
  const build = useCallback(
    (t: ChartTokens, size?: ChartSize) => {
      const levels = levelColors(t.chart, series.filter((s) => !s.off).length);
      return stackedOption(t, categories, series, series.map((s) => (s.off ? t.chart.other : levels.shift()!)), size);
    },
    [categories, series],
  );
  return (
    <div className="res res-two">
      {table}
      <section className="card beside-card" aria-label="图">
        <div className="card-head beside-head">
          <span className="beside-title">等级覆盖率 · 词次 %</span>
          <div className="grow" />
          {insert}
        </div>
        <div className="beside-body vocab-side">
          <EChart build={build} height={Math.max(120, categories.length * 28 + 70)} label="词汇等级堆叠柱图" />
          <OffListWords stat={stat} projectId={projectId} />
        </div>
      </section>
    </div>
  );
}

// ---------- 对比 ----------

function pmColumns(stat: StatResult): StatColumn[] {
  const nums = stat.columns.filter((c) => c.type === "number");
  const pm = nums.filter((c) => c.unit === "每百万词" || /per_?million|_pm$|^pm_/i.test(c.key) || /每百万/.test(c.label));
  return pm.length ? pm : nums;
}

const PARTLY = "两组文档有部分重叠，只做描述性对比";
type Cell = (label: string, v: string, more?: { tip?: string; /** the words after the number */ unit?: string }) => React.ReactNode;
const TEST_NAMES = { wilcoxon: "Wilcoxon 符号秩检验", mann_whitney: "Mann-Whitney 检验" };

/** What two items differ in and the test, in one strip above the comparison: a name, then value pairs on one line. */
export function TestCard({ stat }: { stat: StatResult }) {
  const test = stat.totals.test;
  const diff = stat.totals.comparison;
  if (!test && !diff) return null;
  const cell: Cell = (label, v, { tip, unit } = {}) => {
    const pair = (
      <span className="tv">
        <span className="tk">{label}</span>
        <b className="num">{v}</b>
        {unit && <span> {unit}</span>}
      </span>
    );
    return tip ? <Tip title={tip}>{pair}</Tip> : pair;
  };
  const partly = diff?.documents === "overlap";
  return (
    <div className="card test-strip" aria-label="检验结果">
      {diff && (
        <div className="test-line">
          <h3>两项差异</h3>
          {diff.documents === "same" && cell("频率比", diff.ratio == null ? "—" : measure(diff.ratio))}
          {diff.documents === "disjoint" && (
            <>
              {cell("LL", `${measure(diff.ll)}${diff.significance ? ` ${diff.significance}` : ""}`)}
              {cell("Log Ratio", colText("log_ratio", diff.log_ratio))}
            </>
          )}
          {partly && <span>{PARTLY}</span>}
        </div>
      )}
      {diff?.parallel && <div className="test-line">两项分别来自原文和译文，不是独立样本</div>}
      {/* the reason of an overlap is the line above */}
      {test && test.method !== "spearman" && !(partly && test.reason) && <GroupTest test={test} cell={cell} />}
      {/* one row per item, so the numbers line up */}
      {test?.method === "spearman" && (
        <div className="test-line">
          <h3>Spearman · {fieldLabel(test.field)}</h3>
          <table className="tbl test-tbl" aria-label="Spearman">
            <thead>
              <tr>
                <th>项</th>
                <th className="r">ρ</th>
                <th className="r">p</th>
                <th className="r">n（篇）</th>
              </tr>
            </thead>
            <tbody>
              {test.items.map((it) => {
                const tip = it.rho == null ? "文档不足 3 篇，或数值全部相同" : undefined;
                return (
                  <tr key={it.label}>
                    <td style={{ fontWeight: 500 }}>{it.label}</td>
                    <td className="r num" title={tip}>
                      {measure(it.rho)}
                    </td>
                    <td className="r num" title={tip}>
                      {fmtP(it.p)}
                    </td>
                    <td className="r num">{fmtValue(it.n)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 两组比较: the test the system chose by the documents of the two items, or why there is none. */
function GroupTest({ test, cell }: { test: Exclude<CompareTestResult, { method: "spearman" }>; cell: Cell }) {
  const paired = test.method === "wilcoxon";
  const n = fmt(test.n ?? 0);
  const unit = paired ? "对" : "篇";
  return (
    <div className="test-line">
      <h3>{test.method ? TEST_NAMES[test.method] : "两组比较"}</h3>
      {test.reason ? (
        <span>{test.reason}</span>
      ) : (
        <>
          {paired ? cell("V", fmtValue(test.v)) : cell("U", fmtValue(test.u))}
          {cell("Z", test.z == null ? "—" : fmtFixed(test.z, 3))}
          {cell("p", fmtP(test.p))}
          {cell("r", test.r == null ? "—" : fmtFixed(test.r, 3), { tip: `r = |Z| / √n，n 为 ${n} ${unit}` })}
          {cell("n", n, { unit: `${unit}${paired ? (test.zeros ? `（另有 ${fmt(test.zeros)} 对相同，未计入）` : "") : `（${fmt(test.n1)} / ${fmt(test.n2)}）`}` })}
        </>
      )}
    </div>
  );
}

export const compareTitle = (stat: StatResult) => {
  const by = (stat.params as { by?: string | null }).by;
  return by ? `每百万词 · 按 ${fieldLabel(by)}` : "每百万词";
};

export function CompareChart({ stat }: { stat: StatResult }) {
  const by = (stat.params as { by?: string | null }).by;
  const { categories, series, kind } = useMemo(() => {
    const cats = stat.rows.map((r) => rowLabel(stat, r));
    if (!by) {
      const pm = findColumn(stat.columns, /per_?million/i, /每百万/);
      return { categories: cats, series: [{ name: "每百万词", values: stat.rows.map((r) => num(pm ? r.values[pm.key] : null)) }], kind: "bar" as const };
    }
    const cols = pmColumns(stat);
    // a numeric field (年份) reads as a line; its value column is typed number
    const numeric = stat.columns[0]?.type === "number";
    return {
      categories: cats,
      series: cols.map((c) => ({ name: c.label.replace(/\s*每百万词$/, ""), values: stat.rows.map((r) => num(r.values[c.key])) })),
      kind: numeric ? ("line" as const) : ("bar" as const),
    };
  }, [stat, by]);
  const build = useCallback((t: ChartTokens, size?: ChartSize) => multiOption(t, categories, series, kind, "每百万词", size), [categories, series, kind]);
  return <EChart build={build} height={280} label="对比图" />;
}

// ---------- 词汇画像 / 近义词对比 ----------

/** Relation columns in totals.relations order ({key, label}); rows grouped by values.relation (the key).
 *  When two relations share a Chinese title after stripping `(code)`, `dup` marks them so the header appends `· code`. */
function relationsOf(stat: StatResult): { name: string; code: string; dup: boolean; rows: StatRow[] }[] {
  const by = new Map<string, { name: string; code: string; rows: StatRow[] }>();
  const add = (key: string, label: string) => by.set(key, { ...relationName(label, key), rows: [] });
  for (const r of stat.totals.relations ?? []) add(r.key, r.label);
  for (const r of stat.rows) {
    const key = String(r.values.relation ?? "");
    if (!by.has(key)) add(key, String(r.values.relation_label ?? key));
    by.get(key)!.rows.push(r);
  }
  const list = [...by.values()];
  const counts = new Map<string, number>();
  for (const r of list) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  return list.map((r) => ({ ...r, dup: (counts.get(r.name) ?? 0) > 1 && !!r.code && r.code !== r.name }));
}

/** 所修饰的词（amod） → 所修饰的词, with the UD code kept for the hover. */
function relationName(label: string, key: string): { name: string; code: string } {
  const m = /^(.+?)\s*[（(]([^（()）]+)[)）]\s*$/.exec(label);
  return m ? { name: m[1], code: m[2] } : { name: label, code: key };
}

function collocateOf(stat: StatResult, r: StatRow): string {
  const c = findColumn(stat.columns, /^(collocate|item|lemma|word)$/);
  if (c && r.values[c.key] != null) return String(r.values[c.key]);
  const s = stat.columns.find((x) => x.type === "string" && x.key !== "relation");
  return s && r.values[s.key] != null ? String(r.values[s.key]) : r.key;
}

/** A count of 词汇画像 or 近义词对比 and the way to its examples; 0 has none. */
export function SketchCount({ stat, count, text, onOpen }: { stat: StatResult | null | undefined; count: unknown; text: string; onOpen: (() => void) | null }) {
  if (!num(count)) return <>{text}</>;
  if (!onOpen) return <span title={NO_SEARCH}>{text}</span>;
  return (
    <button className="numlink" type="button" title={sketchExamples(stat)} onClick={onOpen}>
      {text}
    </button>
  );
}

interface SketchProps {
  stat: StatResult;
  projectId: string;
  selectedKey: string | null;
  onSelect: (row: StatRow) => void;
}

/** The last cell of a collocate: 插入. */
const InsertCell = ({ stat, row, title }: { stat: StatResult; row: StatRow; title: string }) => (
  <td className="stat-acts">
    <InsertButton input={rowInput(stat, row, { title })} />
  </td>
);

function SketchView({ stat, projectId, selectedKey, onSelect }: SketchProps) {
  const open = useOpenSearch(projectId);
  const title = useTableTitle(projectId, stat);
  const rels = relationsOf(stat);
  return (
    <div className="sketch-grid">
      {rels.map((rel) => {
        const label = rel.dup ? `${rel.name} · ${rel.code}` : rel.name;
        return (
        <section className="card sketch-col" key={rel.code + rel.name} aria-label={label}>
          <div className="card-head">
            <h3 title={rel.code}>
              {rel.name}
              {rel.dup && (
                <span className="sketch-code">
                  {" · "}
                  <span className="mono">{rel.code}</span>
                </span>
              )}
            </h3>
            <span className="res-meta num">{rel.rows.length}</span>
          </div>
          {rel.rows.length === 0 ? (
            <div className="sketch-none muted">无</div>
          ) : (
            <div className="sketch-body">
            <table className="tbl mid stat-tbl">
              <thead>
                <tr>
                  <th>搭配词</th>
                  <th className="r">共现频次</th>
                  <th className="r">
                    <HeadLabel k="logdice" label="logDice" />
                  </th>
                  <th className="stat-acts" />
                </tr>
              </thead>
              <tbody>
                {rel.rows.map((r) => (
                  <tr key={r.key} className={r.key === selectedKey ? "sel" : undefined} {...rowProps(r, selectedKey, onSelect)}>
                    <td>{collocateOf(stat, r)}</td>
                    <td className="r num">
                      <SketchCount stat={stat} count={r.values.freq} text={colText("freq", r.values.freq)} onOpen={r.search ? () => open(r.search!) : null} />
                    </td>
                    <td className="r num">{colText("logdice", r.values.logdice)}</td>
                    <InsertCell stat={stat} row={r} title={title} />
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </section>
        );
      })}
    </div>
  );
}

type Side = "a" | "common" | "b";
const SIDES: Side[] = ["a", "common", "b"];

/** Side of a sketch-diff row: the API's `side`, else exclusive collocates by zero frequency. */
export function sideOf(r: StatRow): Side {
  const s = String(r.values.group ?? r.values.side ?? "").toLowerCase();
  if (s === "a") return "a";
  if (s === "b") return "b";
  if (s === "common" || s === "both") return "common";
  const fa = num(r.values.freq_a) ?? 0;
  const fb = num(r.values.freq_b) ?? 0;
  if (fa > 0 && fb === 0) return "a";
  if (fb > 0 && fa === 0) return "b";
  return "common";
}

/** The rows of one side, the most distinctive first. */
function sideRows(rows: StatRow[], side: Side): StatRow[] {
  const diff = (r: StatRow) => num(r.values.diff) ?? 0;
  return rows.filter((r) => sideOf(r) === side).sort((x, y) => (side === "b" ? diff(x) - diff(y) : diff(y) - diff(x)));
}

/** The rows of 词汇画像 and 近义词对比 as they stand on the page, from the top down. */
export const sketchRows = (stat: StatResult): StatRow[] =>
  relationsOf(stat).flatMap(({ rows }) => (stat.method === "sketch_diff" ? SIDES.flatMap((side) => sideRows(rows, side)) : rows));

function SketchDiffView({ stat, projectId, selectedKey, onSelect }: SketchProps) {
  const open = useOpenSearch(projectId);
  const title = useTableTitle(projectId, stat);
  const p = stat.params as { lemma_a?: string; lemma_b?: string };
  const a = p.lemma_a ?? "A";
  const b = p.lemma_b ?? "B";
  const rels = relationsOf(stat);
  const list = (rows: StatRow[], side: Side) => {
    const sorted = sideRows(rows, side);
    // each count opens the examples of its own word
    const freq = (key: "freq_a" | "freq_b", r: StatRow, search: SearchDefinition | null | undefined) => (
      <SketchCount stat={stat} count={r.values[key]} text={colText(key, r.values[key])} onOpen={search ? () => open(search) : null} />
    );
    return (
      <table className="tbl mid stat-tbl">
        <thead>
          <tr>
            <th>搭配词</th>
            <th className="r">{a}</th>
            <th className="r">{b}</th>
            <th className="r">
              <HeadLabel k="diff" label="diff" />
            </th>
            <th className="stat-acts" />
          </tr>
        </thead>
        <tbody>
          {/* an empty column keeps its header, so the three columns stay aligned */}
          {!sorted.length && (
            <tr className="diff-empty">
              <td colSpan={5}>{side === "common" ? "无共同搭配" : "无搭配"}</td>
            </tr>
          )}
          {sorted.map((r) => (
            <tr key={r.key} className={r.key === selectedKey ? "sel" : undefined} {...rowProps(r, selectedKey, onSelect)}>
              <td>{collocateOf(stat, r)}</td>
              <td className="r num">{freq("freq_a", r, r.search)}</td>
              <td className="r num">{freq("freq_b", r, r.search_b)}</td>
              <td className="r num">{colText("diff", r.values.diff)}</td>
              <InsertCell stat={stat} row={r} title={title} />
            </tr>
          ))}
        </tbody>
      </table>
    );
  };
  return (
    <div className="col gap-12">
      {rels.map((rel) => {
        const label = rel.dup ? `${rel.name} · ${rel.code}` : rel.name;
        return (
        <section className="card" key={rel.code + rel.name} aria-label={label}>
          <div className="card-head">
            <h3 title={rel.code}>
              {rel.name}
              {rel.dup && (
                <span className="sketch-code">
                  {" · "}
                  <span className="mono">{rel.code}</span>
                </span>
              )}
            </h3>
          </div>
          <div className="diff-cols">
            {SIDES.map((side) => {
              const name = { a: `偏 ${a}`, common: "共同", b: `偏 ${b}` }[side];
              return (
                <div key={side} className="diff-col" aria-label={name}>
                  <h4>{name}</h4>
                  {list(rel.rows, side)}
                </div>
              );
            })}
          </div>
        </section>
        );
      })}
    </div>
  );
}

/** The relations of 词汇画像 and 近义词对比 under the head of the result. */
export const SketchBody = (props: SketchProps) => (props.stat.method === "sketch_diff" ? <SketchDiffView {...props} /> : <SketchView {...props} />);
