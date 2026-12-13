import type { Layer, SearchDefinition, StatResult, StatRow } from "../../../api";
import { captionParts, type Condition, conditionsOf, type DocumentTitles } from "../../../features/search/definition";
import { fieldLabel } from "../../../features/search/fields";
import { distColumns, distRows, findColumn, fmtStat, num, rowLabel, TEXT_METRICS } from "../../../features/stats/columns";
import { statSearch } from "../../../features/stats/conditions";
import { effectLabel, statEffect } from "../../../features/stats/measures";
import { fiveNumber } from "../../../features/stats/p10Charts";
import { collocatePos, networkLayout } from "../../../features/stats/StatChart";
import { fmt, fmtFixed } from "../../../lib/format";
import { posCat } from "../../../lib/pos";
import type { BarFigure, Figure, Series } from "./draw";

export interface PaperOptions {
  /** 搭配: which of its two charts. */
  view?: "network" | "bar";
  /** 候选译法: dice or ll; 文本指标: the metric. */
  measure?: string;
  /** Keys of the rows to draw, for a card that shows some of them; else the first ten. */
  rows?: string[];
  /** Names for the conditions of its searches in the caption. */
  layers?: Pick<Layer, "id" | "name">[];
  documents?: DocumentTitles;
}

export interface Paper {
  figure: Figure;
  /** One line to paste as the caption, without 图 and its number. */
  caption: string;
}

type Params = Record<string, unknown>;
const PER_MILLION = "频次（每百万词）";
/** Writes the numbers per million words of one figure alike: whole from 1,000 on, else with two decimals. */
const perMillionText = (values: (number | null)[]) => {
  const digits = Math.max(...values.map((v) => v ?? 0)) >= 1000 ? 0 : 2;
  return (v: number) => fmtFixed(v, digits);
};
const UNITS: Record<string, string> = { word: "词形", lemma: "词元", pos: "词性", deprel: "依存关系", span_label: "片段标签", relation_label: "关系标签", left1: "左一词", right1: "右一词" };
const NO_VALUE = "（无）";

/** Joins the parts of a sentence, with a space between Chinese and what is not. */
function say(...parts: (string | number)[]): string {
  const han = (ch: string) => /[\u3400-\u9fff]/.test(ch);
  const word = (ch: string) => /[A-Za-z0-9%)\]]/.test(ch);
  return parts.map(String).reduce((a, b) => {
    const [x, y] = [a.slice(-1), b.charAt(0)];
    return a + ((han(x) && word(y)) || (word(x) && han(y)) ? " " : "") + b;
  }, "");
}

const metaField = (by: string) => fieldLabel(by.replace(/^meta:/, ""));
const numeric = (labels: string[]) => {
  const real = labels.filter((l) => l !== NO_VALUE);
  return real.length > 0 && real.every((l) => /^[-−]?\d+(\.\d+)?$/.test(l));
};

/** 前 12 个, or 第 101 至 112 个 of a later page of the table. */
function which(stat: StatResult, drawn: StatRow[]): string {
  const before = stat.paging ? (stat.paging.page - 1) * stat.paging.page_size : 0;
  return before ? `第 ${fmt(before + stat.rows.indexOf(drawn[0]) + 1)} 至 ${fmt(before + stat.rows.indexOf(drawn[drawn.length - 1]) + 1)} 个` : `前 ${drawn.length} 个`;
}

/** What the caption says in brackets: unit and parameters, the conditions of the searches, the range with its filter.
 * 关键词 names the range before them, and the one it is compared with here. */
function context(stat: StatResult, options: PaperOptions, params: (string | false | null | undefined)[]): string {
  const p = stat.params as Params;
  const items = stat.method === "compare" ? (p.items as { label: string; search?: { definition: SearchDefinition } }[]) : [];
  const own = statSearch(stat) ?? { query: "", scope: (stat.method === "keywords" ? p.target : p.scope) as SearchDefinition["scope"] };
  const texts = (d?: SearchDefinition) => (d?.scope ? conditionsOf(d, options) : []);
  const searches = items.length ? items.map((it) => texts(it.search?.definition)) : [texts(own)];
  // 对比: what all items share is said once, the rest with the name of its item
  const shared = searches[0].filter((c) => searches.every((list) => list.some((x) => x.text === c.text)));
  const isFilter = (c: Condition) => c.key.startsWith("filter:");
  const reference = stat.method === "keywords" ? (p.reference as SearchDefinition["scope"] & { name?: string }) : null;
  const conditions = [
    ...captionParts(shared.filter((c) => reference || !isFilter(c))),
    ...searches.flatMap((list, i) => {
      const rest = list.filter((c) => !shared.some((x) => x.text === c.text)).map((c) => c.text);
      return rest.length ? [`${items[i].label}：${rest.join(" · ")}`] : [];
    }),
  ];
  const stoplist = (p.stoplist as { name?: string } | null | undefined)?.name;
  const inside = [...params, p.case_sensitive === true && "区分大小写", typeof p.pos === "string" && p.pos && `词性 ${p.pos}`, stoplist && `停用词表「${stoplist}」`, ...conditions].filter(Boolean).join("，");
  const scopes = [...new Set((p.item_scopes as string[] | undefined) ?? [stat.scope.name])].join("、");
  const range = reference ? [`参照语料 ${reference.name ?? ""}`, ...captionParts(texts({ query: "", scope: reference }))] : [scopes, ...captionParts(shared.filter(isFilter))];
  return `（${inside}；${range.join("，")}）`;
}

/** One group of lying bars over rows of the table, each with the number of its cell. */
function rowBars(stat: StatResult, rows: StatRow[], key: string, catName: string, valName: string): BarFigure {
  const values = rows.map((r) => num(r.values[key]) ?? 0);
  return {
    kind: "bar",
    lying: true,
    cats: rows.map((r) => rowLabel(stat, r)),
    series: [{ name: "", values }],
    text: key === "per_million" ? perMillionText(values) : (v) => fmtStat(key, v, stat),
    counts: key === "freq",
    catName,
    valName,
  };
}

function frequency(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const grams = stat.method === "ngrams";
  const rows = options.rows ? stat.rows.filter((r) => options.rows!.includes(r.key)) : stat.rows.slice(0, 10);
  // 每百万 of an n-gram is counted on the n-grams, not on the words: its figure shows the count
  const perMillion = !grams && stat.columns.some((c) => c.key === "per_million");
  const name = grams ? `${p.n ?? 2}-gram` : (UNITS[String(p.unit ?? "word")] ?? "项");
  const first = (stat.paging?.page ?? 1) === 1 && rows.every((r, i) => r === stat.rows[i]);
  const what = first ? say("频次最高的", rows.length, "个", name) : say(rows.length, "个", name, "的频次");
  return {
    figure: rowBars(stat, rows, perMillion ? "per_million" : "freq", name, perMillion ? PER_MILLION : "频次（次）"),
    caption: what + context(stat, options, [perMillion ? "每百万词" : "次"]),
  };
}

function collocations(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const node = statSearch(stat)?.query ?? "";
  const span = `左 ${stat.totals.window_left ?? p.window_left ?? 5} 右 ${stat.totals.window_right ?? p.window_right ?? 5}`;
  if (options.view === "bar") {
    const rows = stat.rows.slice(0, 10);
    return {
      figure: rowBars(stat, rows, "freq", "搭配词", "共现频次（次）"),
      caption: `“${node}”${which(stat, rows)}搭配词的共现频次${context(stat, options, [span])}`,
    };
  }
  const measure = effectLabel(statEffect(stat));
  const rows = networkLayout(stat).collocates.map((c) => c.r);
  const tagged = rows.some((r) => collocatePos(r) != null);
  // the words the node avoids are left out of a network
  const skipped = rows.some((r, i) => r !== stat.rows[i]);
  return {
    figure: {
      kind: "network",
      node,
      measure,
      text: (v) => fmtStat("effect", v, stat),
      layout: (size, across) => {
        const { center, collocates, vals } = networkLayout(stat, size, across);
        return {
          center: { x: center.x, y: center.y, r: center.size / 2 },
          nodes: collocates.map((c) => ({ x: c.x, y: c.y, r: c.rad, value: vals[c.i], pos: tagged ? posCat(collocatePos(c.r)) : null, name: [c.name, collocatePos(c.r)].filter(Boolean).join("/") })),
        };
      },
    },
    caption: `“${node}”的搭配网络${context(stat, options, [`${skipped ? `${measure} 为正的` : ""}${which(stat, rows)}搭配词`, !skipped && measure, span])}`,
  };
}

function keywords(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const effect = statEffect(stat);
  const name = `效应量 ${effectLabel(effect)}${effect === "pct_diff" ? "（%）" : ""}`;
  const chosen = Array.isArray(p.items) && p.items.length > 0;
  const negative = !!(stat.totals.negative || p.show_negative);
  const value = (r: StatRow, key: string) => num(r.values[key]) ?? 0;
  const rows = stat.rows.filter((r) => num(r.values.effect) != null && num(r.values.likelihood) != null);
  const what = chosen ? "指定词" : negative ? "负关键词" : "关键词";
  const total = stat.totals.rows_visible ?? stat.row_count;
  const all = rows.length >= total;
  return {
    figure: {
      kind: "points",
      points: rows.map((r) => ({
        x: value(r, "effect"),
        y: Math.max(value(r, "likelihood"), 0.01),
        name: rowLabel(stat, r),
        hollow: chosen ? value(r, "target_pm") < value(r, "ref_pm") : negative,
      })),
      xName: name,
      yName: "对数似然值 LL（对数刻度）",
      groups: ["目标多", "参照多"],
    },
    caption: say(stat.scope.name, "的", all ? "" : which(stat, rows), what) + context(stat, options, [all && `共 ${fmt(rows.length)} 个`, `效应量 ${effectLabel(effect)}`]),
  };
}

/** null: 每篇文档 is a table without a chart. */
function distribution(stat: StatResult, options: PaperOptions): Paper | null {
  const p = stat.params as Params;
  const by = String(p.by ?? "position");
  if (by === "document") return null;
  const rows = distRows(stat);
  const columns = distColumns(stat);
  const perMillion = rows.some((r) => r.perMillion != null);
  const key = columns.tokens?.key ?? "tokens";
  const position = by === "position";
  const cats = rows.map((r) => r.label);
  return {
    figure: {
      kind: "bar",
      ordered: position || numeric(cats),
      cats,
      series: [{ name: "", values: rows.map((r) => (perMillion ? r.perMillion : r.tokens)) }],
      text: perMillion ? perMillionText(rows.map((r) => r.perMillion)) : (v) => fmtStat(key, v),
      catName: position ? `文档位置（等分 ${rows.length} 段）` : metaField(by),
      valName: perMillion ? PER_MILLION : "词数（词）",
    },
    caption:
      (position ? `“${statSearch(stat)?.query ?? ""}”在文档各位置的` : `“${statSearch(stat)?.query ?? ""}”在${say("各", metaField(by), "的")}`) +
      (perMillion ? "频次" : "词数") +
      context(stat, options, [perMillion ? "每百万词" : "词"]),
  };
}

function breakdown(stat: StatResult, options: PaperOptions): Paper {
  const by = String((stat.params as Params).by ?? "word");
  const name = UNITS[by] ?? metaField(by);
  const rows = stat.rows.slice(0, 10);
  return {
    figure: rowBars(stat, rows, "freq", name, "命中数（次）"),
    caption: `“${statSearch(stat)?.query ?? ""}”${say("按", name, "分解的前", rows.length, "项")}${context(stat, options, ["命中数"])}`,
  };
}

function translations(stat: StatResult, options: PaperOptions): Paper {
  const measure = options.measure ?? String((stat.params as Params).measure ?? "dice");
  const rows = stat.rows.slice(0, 10);
  return {
    figure: rowBars(stat, rows, measure, "译文词", measure === "ll" ? "对数似然值 LL" : "Dice 系数"),
    caption: `“${statSearch(stat)?.query ?? ""}”的前 ${rows.length} 个候选译法${context(stat, options, [measure === "ll" ? "LL" : "Dice"])}`,
  };
}

/** Metrics counted in words. */
const IN_WORDS = ["mtld", "mean_sentence_length", "mean_dependency_distance"];

function textMetrics(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const field = typeof p.group_by === "string" ? p.group_by : null;
  const metrics = stat.columns.filter((c) => TEXT_METRICS.some((m) => m.key === c.key));
  const metric = metrics.find((c) => c.key === options.measure) ?? metrics[0];
  // the order of the group table
  const listed = Object.values(stat.totals.groups ?? {}).flat() as { value: string }[];
  const values = new Map<string, number[]>(listed.map((g) => [String(g.value), []]));
  for (const r of stat.rows) {
    const v = num(r.values[metric.key]);
    const name = field ? String(r.values.group ?? r.values[field] ?? NO_VALUE) : "全部";
    if (!values.has(name)) values.set(name, []);
    if (v != null) values.get(name)!.push(v);
  }
  return {
    figure: {
      kind: "box",
      groups: [...values].map(([name, list]) => ({ name, note: `（${fmt(list.length)} 篇）`, box: fiveNumber(list) })),
      catName: field ? fieldLabel(field) : "",
      valName: metric.label + (IN_WORDS.includes(metric.key) ? "（词）" : ""),
    },
    caption:
      (field ? say("按", fieldLabel(field), "分组的", metric.label) : say("各篇文档的", metric.label)) +
      context(stat, options, ["箱为上下四分位", "须为最小值和最大值", metric.key === "sttr" && `STTR 窗口 ${fmt(Number(p.sttr_window ?? 1000))} 词`]),
  };
}

function vocabProfile(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const whole = stat.columns.some((c) => c.key === "level");
  const coverage = findColumn(stat.columns, /coverage|pct/i, /覆盖率|%/)?.key ?? "coverage";
  const series: Series[] = whole
    ? stat.rows.map((r) => ({ name: String(r.values.level ?? r.key), values: [num(r.values[coverage])], off: r.key === "off_list" || r.values.level === "表外" }))
    : stat.columns
        .filter((c) => /^(level_\d+|off_list)$/.test(c.key))
        .map((c) => ({ name: c.label.replace(/\s*%$/, ""), values: stat.rows.map((r) => num(r.values[c.key])), off: c.key === "off_list" }));
  const by = String(p.by ?? "corpus");
  const field = whole ? "语料" : by === "document" ? "文档" : metaField(by);
  const list = (p.vocab_list as { name?: string } | undefined)?.name;
  return {
    figure: {
      kind: "bar",
      lying: true,
      stacked: true,
      cats: whole ? [stat.scope.name] : stat.rows.map((r) => rowLabel(stat, r)),
      series: [...series.filter((s) => !s.off), ...series.filter((s) => s.off)],
      text: (v) => fmtStat(coverage, v),
      catName: field,
      valName: "词次覆盖率（%）",
    },
    caption: (whole ? "" : by === "document" ? "各篇文档的" : say("按", field, "分组的")) + "词汇等级覆盖率" + context(stat, options, [list]),
  };
}

function compare(stat: StatResult, options: PaperOptions): Paper {
  const p = stat.params as Params;
  const items = p.items as { label: string; search?: { definition: SearchDefinition } }[];
  const by = typeof p.by === "string" && p.by ? p.by : null;
  const rows = options.rows && !by ? stat.rows.filter((r) => options.rows!.includes(r.key)) : stat.rows;
  const cats = rows.map((r) => rowLabel(stat, r));
  const columns = by ? stat.columns.filter((c) => /^per_million_\d+$/.test(c.key)) : stat.columns.filter((c) => c.key === "per_million");
  const names = { catName: by ? fieldLabel(by) : "比较项", valName: PER_MILLION };
  const series = columns.map((c) => ({ name: c.label.replace(/\s*每百万词$/, ""), values: rows.map((r) => num(r.values[c.key])) }));
  const figure: Figure =
    by && stat.columns[0]?.type === "number" ? { kind: "line", cats, series, ...names } : { kind: "bar", cats, series, text: perMillionText(series.flatMap((s) => s.values)), ...names };

  const labels = by ? series.map((s) => s.name) : cats;
  // an item called after its query is quoted like the query of every other figure, one with a name of its own is not
  const isQuery = (label: string) => items.some((it) => it.label === label && it.search?.definition.query === label);
  const named = labels.length > 4 ? `${labels.length} 项` : labels.map((l) => (isQuery(l) ? `“${l}”` : l)).join("、");
  // one query in several ranges: its items are named after these, so the query is said as well
  const queries = new Set(items.map((it) => it.search?.definition.query ?? ""));
  const query = queries.size === 1 ? [...queries][0] : "";
  const other = !!query && !labels.includes(query);
  const what = say(...(other ? [`“${query}”`, "在"] : []), named, ...(by ? [other ? "各" : "在各", fieldLabel(by)] : other ? ["中"] : []), "的频次");
  return { figure, caption: what + context(stat, options, ["每百万词"]) };
}

/** Whether there is a number to draw: a result can have rows without any. */
function hasValues(figure: Figure): boolean {
  if (figure.kind === "points") return figure.points.length > 0;
  if (figure.kind === "box") return figure.groups.some((g) => g.box);
  return figure.kind === "network" || figure.series.some((s) => s.values.some((v) => v != null));
}

/** The figure for papers of a result and a line for its caption; null when the result has no chart. The columns are
 * those of the chart on the page; the numbers read as the cells of its table, but for those per million words. */
export function statPaper(stat: StatResult, options: PaperOptions = {}): Paper | null {
  const paper = stat.outdated || !stat.rows.length ? null : byMethod(stat, options);
  return paper && hasValues(paper.figure) ? paper : null;
}

function byMethod(stat: StatResult, options: PaperOptions): Paper | null {
  switch (stat.method) {
    case "frequency":
    case "ngrams":
      return frequency(stat, options);
    case "collocations":
      return options.view !== "bar" && !stat.rows.some((r) => (num(r.values.effect) ?? 0) > 0) ? null : collocations(stat, options);
    case "keywords":
      return keywords(stat, options);
    case "distribution":
      return distribution(stat, options);
    case "breakdown":
      return breakdown(stat, options);
    case "translations":
      return translations(stat, options);
    case "text_metrics":
      return textMetrics(stat, options);
    case "vocab_profile":
      return vocabProfile(stat, options);
    case "compare":
      return compare(stat, options);
    default:
      return null;
  }
}
