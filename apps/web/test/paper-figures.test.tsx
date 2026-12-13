import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { setPlatformAPI } from "echarts/core";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchDefinition, StatResult, StatRow } from "../src/api";
import { DistributionChartCard, FreqChartCard, ResultContext } from "../src/components/results/cards";
import { ChartExport } from "../src/components/results/paper/ChartExport";
import { type BarFigure, type Figure, fits, paperSvg, withDpi } from "../src/components/results/paper/draw";
import { type PaperOptions, statPaper } from "../src/components/results/paper/fromStat";
import { COLORS, GROUPS, INK, LINES, PAPER } from "../src/components/results/paper/style";
import { fmtStat } from "../src/features/stats/columns";
import { fmt } from "../src/lib/format";
import { CompareChartCard } from "../src/openui/sketchCards";
import { barColors, levelColors } from "../src/theme/chartColors";

// jsdom has no canvas to measure text with: a Chinese character is as wide as it is high, the rest half of that.
const measure = (text: string, size: number) => Array.from(text).reduce((w, ch) => w + (ch > "\u2e80" ? 1 : 0.5), 0) * size;
setPlatformAPI({ measureText: (text: string, font?: string) => ({ width: measure(text, parseFloat(/([\d.]+)px/.exec(font ?? "")?.[1] ?? "12")) }) as TextMetrics });

// ---------- results as the server sends them ----------

type Column = [key: string, label: string, type?: string];
const definition = (query: string, more: Partial<SearchDefinition> = {}): SearchDefinition => ({ query, scope: { corpus_id: "c1" }, ...more });
function result(method: string, name: string, params: object, columns: Column[], rows: (string | number | null)[][], totals: object = {}): StatResult {
  return {
    id: "1a2b3c4d-0000",
    project_id: "p1",
    method,
    params: { scope: { corpus_id: "c1" }, ...params },
    scope: { corpus_id: "c1", subcorpus_id: null, name },
    totals,
    columns: columns.map(([key, label, type = "number"]) => ({ key, label, type })),
    rows: rows.map((cells) => ({ key: String(cells[0]), values: Object.fromEntries(columns.map(([key], i) => [key, cells[i]])) }) as unknown as StatRow),
    row_count: rows.length,
    outdated: false,
  } as unknown as StatResult;
}
const many = (n: number) => Array.from({ length: n }, (_, i) => i);
const words = (n: number) => many(n).map((i) => `词${i + 1}`);

const frequency = (n = 12, more: object = {}) =>
  result("frequency", "EEB 中文", { unit: "word", ...more }, [["word", "词", "string"], ["freq", "频次"], ["per_million", "每百万词"]], words(n).map((w, i) => [w, 400 - 10 * i, 4000.5 - 100 * i]));
const collocations = (n = 12, more: Partial<SearchDefinition> = {}, effect = (i: number) => 9.42 - i * 0.4) =>
  result(
    "collocations",
    "EEB 中文",
    { effect: "mi", window_left: 5, window_right: 5, search: { definition: definition("文化", more) } },
    [["collocate", "搭配词", "string"], ["freq", "共现频次"], ["effect", "MI"]],
    words(n).map((w, i) => [w, 40 - i, effect(i)]),
  );
const keywords = (more: object = {}, totals: object = {}) =>
  result(
    "keywords",
    "环保英文",
    { effect: "dice", target: { corpus_id: "c1" }, reference: { corpus_id: "c2", name: "BE06" }, ...more },
    [["word", "词", "string"], ["likelihood", "LL"], ["effect", "Dice"], ["target_pm", "目标"], ["ref_pm", "参照"]],
    many(25).map((i) => [`word${i}`, 900 - 30 * i, 0.03 - 0.001 * i, 10, 20]),
    totals,
  );
const distribution = (by: string, cats: string[]) =>
  result("distribution", "EEB 中文", { by, search: { definition: definition("文化") } }, [["value", by, "string"], ["tokens", "词数"], ["hits", "命中"], ["per_million", "每百万词"]], cats.map((c, i) => [c, 1000, i + 1, 10.5 * (i + 1)]));
const breakdown = () =>
  result("breakdown", "Tatoeba", { by: "left1", search: { definition: definition("意思", { aligned: { op: "+", query: "meaning" } }) } }, [["item", "左一词", "string"], ["freq", "命中"], ["pct", "占比"]], words(12).map((w, i) => [w, 30 - i, 3]));
const translations = () =>
  result("translations", "Tatoeba", { measure: "dice", search: { definition: definition("意思") } }, [["item", "译文词", "string"], ["cooc", "共现"], ["dice", "Dice"], ["ll", "LL"]], words(15).map((w, i) => [w, 30 - i, 0.5 - i / 40, 90 - i]));
const textMetrics = () =>
  result(
    "text_metrics",
    "学习者作文",
    { group_by: "native_language" },
    [["title", "文档", "string"], ["native_language", "母语", "string"], ["mean_sentence_length", "平均句长"], ["sttr", "STTR"]],
    many(9).map((i) => [`d${i}`, i < 6 ? "日语" : "韩语", i === 5 ? null : 10 + i, 0.5]),
    { groups: { mean_sentence_length: [{ value: "韩语", documents: 3 }, { value: "日语", documents: 6 }] } },
  );
const vocabulary = () =>
  result("vocab_profile", "学习者作文", { by: "level", vocab_list: { name: "HSK 3.0" } }, [["value", "水平", "string"], ["words", "词数"], ["off_list", "表外 %"], ["level_1", "1 级 %"], ["level_2", "2 级 %"]], [["初级", 900, 10, 70, 20], ["高级", 900, 15, 50, 35]]);
const compare = (labels: string[], by: string | null, cats: string[] = [], more: Partial<SearchDefinition>[] = []) =>
  by
    ? result(
        "compare",
        "EEB 英文",
        { by, items: labels.map((label, i) => ({ label, search: { definition: definition(label, more[i]) } })) },
        [["value", by, by === "year" ? "number" : "string"], ...labels.map((l, i): Column => [`per_million_${i + 1}`, `${l} 每百万词`])],
        cats.map((c, j) => [by === "year" ? Number(c) : c, ...labels.map((_, i) => 100.25 * (i + 1) + j)]),
      )
    : result("compare", "EEB 英文", { items: labels.map((label) => ({ label, search: { definition: definition(label) } })) }, [["item", "比较项", "string"], ["hits", "命中"], ["per_million", "每百万词"]], labels.map((l, i) => [l, 5, 100.25 * (i + 1)]));

const paper = (stat: StatResult, options?: PaperOptions) => statPaper(stat, options)!;
const caption = (stat: StatResult, options?: PaperOptions) => paper(stat, options).caption;

// ---------- reading a drawing ----------

const open = (svg: string) => {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
  return doc.documentElement;
};
const texts = (root: Element) => Array.from(root.getElementsByTagName("text"));
/** The lengths of the bars along x: rectangles with the outline of a bar that start at the axis. */
function barLengths(root: Element, fill: string): number[] {
  return Array.from(root.getElementsByTagName("path"))
    .filter((p) => p.getAttribute("fill")?.toUpperCase() === fill.toUpperCase())
    .map((p) => {
      const xs = Array.from(p.getAttribute("d")!.matchAll(/([MLH])\s*(-?[\d.]+)/g)).map((m) => Number(m[2]));
      const rel = /^M(-?[\d.]+)[ ,](-?[\d.]+)l(-?[\d.]+)/.exec(p.getAttribute("d")!);
      return rel ? Number(rel[3]) : Math.max(...xs) - Math.min(...xs);
    });
}

describe("figures for papers (contracts/p15-d.md)", () => {
  const all: [string, StatResult, PaperOptions?][] = [
    ["频次", frequency()],
    ["搭配网络", collocations()],
    ["搭配条形", collocations(), { view: "bar" }],
    ["关键词", keywords({ items: ["word0", "word1"] })],
    ["分布", distribution("position", ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"])],
    ["分布，体裁", distribution("genre", ["新闻", "小说", "学术"])],
    ["命中分解", breakdown()],
    ["候选译法", translations()],
    ["文本指标", textMetrics()],
    ["词汇等级", vocabulary()],
    ["对比", compare(["big", "large"], null)],
    ["对比，体裁", compare(many(10).map((i) => `w${i}`), "genre", ["新闻", "小说"])],
    ["对比，年份", compare(many(10).map((i) => `w${i}`), "year", ["2019", "2020", "2021"])],
  ];

  it.each(all)("%s: real size, six elements, plain colours, 9 pt, one font for each text, all on the page", (_, stat, options) => {
    const { figure } = paper(stat, options);
    for (const width of ["half", "full"] as const) {
      if (!fits(figure, width)) continue;
      const root = open(paperSvg(figure, width).svg);
      const cm = width === "full" ? 15 : 7.5;
      expect(root.getAttribute("width")).toBe(`${cm}cm`);
      const [, , w, h] = root.getAttribute("viewBox")!.split(" ").map(Number);
      expect(w / h).toBeCloseTo(cm / parseFloat(root.getAttribute("height")!), 2);
      const inner = Array.from(root.getElementsByTagName("*"));
      expect([...new Set(inner.map((e) => e.tagName))].filter((t) => !["g", "path", "circle", "polygon", "text"].includes(t))).toEqual([]);
      // no transparency, no names of colours: Word reads these only
      expect(inner.flatMap((e) => [e.getAttribute("fill"), e.getAttribute("stroke")]).filter((c) => c && c !== "none" && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c))).toEqual([]);
      for (const t of texts(root)) {
        // black, or white on a dark circle
        expect(figure.kind === "network" ? [INK, PAPER] : [INK]).toContain(t.getAttribute("fill")!.toUpperCase());
        expect(t.getAttribute("font-size")).toBe("12");
        const han = /[\u3000-\u9fff\uff00-\uffef]/.test(t.textContent!);
        expect(t.getAttribute("font-family")!.startsWith(han ? "SimSun" : "'Times New Roman'")).toBe(true);
        expect(han && /[A-Za-z0-9]/.test(t.textContent!)).toBe(false);
        if (t.getAttribute("transform")) continue; // the name of an upright axis
        const x = Number(t.getAttribute("x"));
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x + measure(t.textContent!, 12)).toBeLessThanOrEqual(w + 0.5);
        expect(Number(t.getAttribute("y"))).toBeLessThanOrEqual(h);
      }
    }
  });

  it("writes the numbers of the rows drawn, on bars as long as these", () => {
    const stat = frequency();
    const root = open(paperSvg(paper(stat).figure, "full").svg);
    const written = texts(root).map((t) => t.textContent);
    for (const r of stat.rows.slice(0, 10)) expect(written).toContain(fmt(Number(r.values.per_million)));
    expect(written).not.toContain(fmt(Number(stat.rows[10].values.per_million)));
    const bars = barColors(COLORS, stat.rows.slice(0, 10).map((r) => Number(r.values.per_million))).flatMap((c) => barLengths(root, c));
    expect(bars).toHaveLength(10);
    bars.forEach((b, i) => expect(b / bars[0]).toBeCloseTo((4000.5 - 100 * i) / 4000.5, 2));
  });

  it("writes the numbers per million words of one figure alike: whole from 1,000 on, else with two decimals", () => {
    const labels = (stat: StatResult, options?: PaperOptions) => {
      const f = paper(stat, options).figure as BarFigure;
      return f.series[0].values.map((v) => f.text(v!));
    };
    expect(labels(compare(["a", "b", "c"], null))).toEqual(["100.25", "200.50", "300.75"]);
    const large = compare(["a", "b"], null);
    large.rows[1].values.per_million = 1000;
    expect(labels(large)).toEqual(["100", "1,000"]);
    expect(labels(distribution("genre", ["新闻", "小说"]))).toEqual(["10.50", "21.00"]);
    // the others stay as in the table
    const dice = translations();
    expect(labels(dice)).toEqual(dice.rows.slice(0, 10).map((r) => fmtStat("dice", r.values.dice, dice)));
  });

  it("makes a network as high as what is drawn, its key close below", () => {
    for (const n of [2, 12]) {
      const { svg, height } = paperSvg(paper(collocations(n)).figure, "full");
      const root = open(svg);
      const key = texts(root).find((t) => t.textContent!.startsWith("线宽"))!;
      const keyTop = Number(key.getAttribute("y")) - 12;
      const ys = [
        ...Array.from(root.getElementsByTagName("circle")).map((c) => [Number(c.getAttribute("cy")) - Number(c.getAttribute("r")), Number(c.getAttribute("cy")) + Number(c.getAttribute("r"))]).filter(([y]) => y < keyTop),
        ...texts(root).map((t) => Number(t.getAttribute("y"))).filter((y) => y < keyTop).map((y) => [y - 10, y + 2]),
      ];
      const top = Math.min(...ys.map(([a]) => a));
      const bottom = Math.max(...ys.map(([, b]) => b));
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(10);
      expect(keyTop - bottom).toBeGreaterThan(0);
      expect(keyTop - bottom).toBeLessThan(16);
      expect(height).toBeGreaterThan(Number(key.getAttribute("y")));
    }
  });

  it("stands every collocate around the query itself, with its part of speech where it has one", () => {
    const stat = collocations(17);
    stat.rows[3].values.collocate = "发展/NOUN";
    const figure = paper(stat).figure;
    expect(fits(figure, "half")).toBe(false);
    const written = texts(open(paperSvg(figure, "full").svg)).map((t) => t.textContent).join("|");
    expect(written).toContain("文化");
    for (const w of words(12).filter((w) => w !== "词4")) expect(written).toContain(w.slice(1));
    expect(written).not.toContain("节点");
    expect(written).toContain("9.42");
  });

  it("has ten fills and ten lines that all differ, slanting lines only where the colours run out", () => {
    expect(new Set(GROUPS.map((g) => JSON.stringify(g))).size).toBe(10);
    expect(GROUPS.map((g) => !!g.lines)).toEqual(many(10).map((i) => i > 7));
    expect(new Set(LINES.map((l) => JSON.stringify(l))).size).toBe(10);
  });

  it("gives colours a meaning: deeper for a larger value and a higher level, grey outside the levels, one for each part of speech", () => {
    const fillsOf = (figure: Figure) => Array.from(open(paperSvg(figure, "full").svg).getElementsByTagName("*")).map((e) => e.getAttribute("fill")?.toLowerCase());
    expect(barColors(COLORS, [10, 10, 5])[0]).toBe(barColors(COLORS, [10, 10, 5])[1]);
    const light = (c: string) => [1, 3, 5].reduce((sum, i) => sum + parseInt(c.slice(i, i + 2), 16), 0);
    const bars = barColors(COLORS, [10, 8, 5, 1]).map(light);
    expect([...bars].sort((a, b) => a - b)).toEqual(bars);

    const figure = paper(vocabulary()).figure as BarFigure;
    expect(figure.series.map((s) => !!s.off)).toEqual(figure.series.map((s) => s.name === "表外"));
    const stack = fillsOf(figure);
    for (const c of [...levelColors(COLORS, figure.series.length - 1), COLORS.other]) expect(stack).toContain(c.toLowerCase());

    const tagged = collocations();
    tagged.rows.forEach((r, i) => (r.values.pos = ["NOUN", "VERB"][i % 2]));
    const { svg } = paperSvg(paper(tagged).figure, "full");
    const written = texts(open(svg)).map((t) => t.textContent);
    expect(written).toEqual(expect.arrayContaining(["名词", "动词", "线宽表示"]));
    expect(written).not.toContain("形容词");
    expect(fillsOf(paper(tagged).figure)).toEqual(expect.arrayContaining(COLORS.series.slice(0, 2).map((c) => c.toLowerCase())));
    expect(texts(open(paperSvg(paper(collocations()).figure, "full").svg)).map((t) => t.textContent)).toContain("线宽和颜色深浅表示");
  });

  it("offers the widths of §4.3", () => {
    const bars = (cats: string[], groups = 1, more: Partial<BarFigure> = {}): Figure => ({
      kind: "bar",
      cats,
      series: many(groups).map((g) => ({ name: `组${g}`, values: cats.map((_, i) => i + g + 1) })),
      text: String,
      catName: "体裁",
      valName: "频次（每百万词）",
      ...more,
    });
    const offered = (f: Figure) => [fits(f, "half"), fits(f, "full")];
    expect(offered(bars(many(14).map(() => "社论与评论")))).toEqual([true, true]);
    expect(offered(bars(many(9).map(() => "社论与评论"), 5))).toEqual([false, true]);
    expect(offered({ kind: "box", groups: many(10).map(() => ({ name: "葡萄牙语", note: "（32 篇）", box: [1, 2, 3, 4, 5] })), catName: "母语", valName: "平均句长（词）" })).toEqual([false, true]);
    expect(offered(bars(many(50).map((i) => `${2 * i}–${2 * i + 2}%`), 1, { ordered: true }))).toEqual([false, true]);
    expect(offered(bars(many(37).map((i) => `作者 ${i}`)))).toEqual([false, true]);
    expect(offered(bars(many(38).map((i) => `作者 ${i}`)))).toEqual([false, false]);
    expect(offered(bars(many(120).map((i) => `作者 ${i}`)))).toEqual([false, false]);
  });

  it("writes long names and names with & < and quotes in full", () => {
    const names = ["R&D <第 3 卷>", '"可持续发展"专题研究论文集，2018 年至 2023 年的修订版与全部附录', "https://example.edu/a-very-long-name-without-any-space-in-it"];
    const all = texts(open(paperSvg(paper(distribution("source", names)).figure, "full").svg));
    const joined = all.map((t) => t.textContent).join("").replace(/\s/g, "");
    for (const n of names) expect(joined).toContain(n.replace(/\s/g, ""));
    // no line starts with the mark that closes the one before
    const starts = new Map<string, [x: number, text: string]>();
    for (const t of all) {
      const [x, y] = [Number(t.getAttribute("x")), t.getAttribute("y")!];
      if (x < (starts.get(y)?.[0] ?? Infinity)) starts.set(y, [x, t.textContent!]);
    }
    expect([...starts.values()].filter(([, text]) => /^[，。、）>]/.test(text))).toEqual([]);
  });

  it("breaks a line at a year without a value", () => {
    const stat = compare(["big"], "year", ["2019", "2020", "2021"]);
    stat.rows[1].values.per_million_1 = null;
    expect(paper(stat).figure).toMatchObject({ kind: "line", series: [{ values: [100.25, null, 102.25] }] });
  });

  it("is the same whatever the theme of the page", () => {
    const { figure } = paper(frequency());
    const light = paperSvg(figure, "full").svg;
    const root = document.documentElement;
    root.setAttribute("data-theme", "dark");
    root.style.setProperty("--surface", "#161A22");
    root.style.setProperty("--text-2", "#B4BCC8");
    try {
      expect(paperSvg(figure, "full").svg).toBe(light);
    } finally {
      root.removeAttribute("data-theme");
      root.removeAttribute("style");
    }
  });

  it("puts 600 dpi into a PNG", () => {
    const png = new Uint8Array(45).map((_, i) => i);
    const out = withDpi(png);
    const view = new DataView(out.buffer);
    expect(String.fromCharCode(...out.slice(37, 41))).toBe("pHYs");
    expect([view.getUint32(33), view.getUint32(41), view.getUint32(45), out[49]]).toEqual([9, 23622, 23622, 1]);
    // zlib.crc32 of the name and these nine bytes
    expect(view.getUint32(50)).toBe(0x14944341);
    expect([...out.slice(54)]).toEqual([...png.slice(33)]);
  });
});

describe("suggested captions (contracts/p15-d.md §2.2)", () => {
  it("names the content, the unit or parameters and the corpus", () => {
    expect(caption(frequency())).toBe("频次最高的 10 个词形（每百万词；EEB 中文）");
    expect(caption(collocations())).toBe("“文化”的搭配网络（前 12 个搭配词，MI，左 5 右 5；EEB 中文）");
    expect(caption(collocations(), { view: "bar" })).toBe("“文化”前 10 个搭配词的共现频次（左 5 右 5；EEB 中文）");
    expect(caption(keywords())).toBe("环保英文的关键词（共 25 个，效应量 Dice；参照语料 BE06）");
    expect(caption(distribution("genre", ["新闻", "小说"]))).toBe("“文化”在各体裁的频次（每百万词；EEB 中文）");
    expect(caption(distribution("position", ["0–50%", "50–100%"]))).toBe("“文化”在文档各位置的频次（每百万词；EEB 中文）");
    expect(caption(breakdown())).toBe("“意思”按左一词分解的前 10 项（命中数，译文含 meaning；Tatoeba）");
    expect(caption(translations())).toBe("“意思”的前 10 个候选译法（Dice；Tatoeba）");
    expect(caption(textMetrics())).toBe("按母语分组的平均句长（箱为上下四分位，须为最小值和最大值；学习者作文）");
    expect(caption(vocabulary())).toBe("按水平分组的词汇等级覆盖率（HSK 3.0；学习者作文）");
    expect(caption(compare(["big", "large"], "genre", ["新闻"]))).toBe("“big”、“large”在各体裁的频次（每百万词；EEB 英文）");
    expect(caption(compare(words(6), "genre", ["新闻"]))).toBe("6 项在各体裁的频次（每百万词；EEB 英文）");
  });

  it("names conditions, a filter of the range and a later page", () => {
    const filtered = collocations(12, { no_cross: true, scope: { corpus_id: "c1", filter: { genre: "news" } } });
    filtered.paging = { page: 2, page_size: 100, total: 130, show_hidden: false };
    expect(caption(filtered)).toBe("“文化”的搭配网络（第 101 至 112 个搭配词，MI，左 5 右 5，不跨句、不跨标点；EEB 中文，体裁 news）");
    const own = compare(["big", "large"], "genre", ["新闻"], [{ case_sensitive: true }, {}]);
    expect(caption(own)).toBe("“big”、“large”在各体裁的频次（每百万词，big：区分大小写；EEB 英文）");
    expect(caption(keywords({ reference: { corpus_id: "c2", name: "BE06", filter: { genre: "news" } } }))).toBe("环保英文的关键词（共 25 个，效应量 Dice；参照语料 BE06，体裁 news）");
  });

  it("counts what is drawn: the words the node avoids are not in a network", () => {
    expect(caption(collocations(14, {}, (i) => 3 - i))).toBe("“文化”的搭配网络（前 3 个搭配词，MI，左 5 右 5；EEB 中文）");
    expect(caption(collocations(14, {}, (i) => i - 3))).toBe("“文化”的搭配网络（MI 为正的前 10 个搭配词，左 5 右 5；EEB 中文）");
  });

  it("takes the rows a card shows", () => {
    const { figure, caption: text } = paper(frequency(), { rows: ["词2", "词3"] });
    expect((figure as BarFigure).cats).toEqual(["词2", "词3"]);
    expect(text).toBe("2 个词形的频次（每百万词；EEB 中文）");
  });

  it("has no figure for the results without a chart", () => {
    expect(statPaper(distribution("document", ["a"]))).toBeNull();
    expect(statPaper({ ...frequency(), outdated: true })).toBeNull();
    expect(statPaper(result("word_sketch", "EEB", {}, [["item", "词", "string"]], [["a"]]))).toBeNull();
  });
});

describe("results with numbers missing", () => {
  /** The result with these columns empty in every row. */
  const without = (stat: StatResult, ...keys: string[]): StatResult => ({ ...stat, rows: stat.rows.map((r) => ({ ...r, values: { ...r.values, ...Object.fromEntries(keys.map((k) => [k, null])) } })) });
  it.each<[string, StatResult, PaperOptions?]>([
    ["关键词", without(keywords(), "effect")],
    ["搭配网络", without(collocations(), "effect")],
    ["分布", without(distribution("genre", ["新闻", "小说"]), "per_million", "tokens")],
    ["文本指标", without(textMetrics(), "mean_sentence_length")],
    ["词汇等级", without(vocabulary(), "off_list", "level_1", "level_2")],
    ["对比", without(compare(["big", "large"], null), "per_million")],
    ["对比，年份", without(compare(["big"], "year", ["2001", "2002"]), "per_million_1")],
  ])("%s: no figure, and nothing breaks", (_name, stat, options) => {
    expect(statPaper(stat, options)).toBeNull();
  });
});

describe("导出图表 (contracts/p15-d.md §2.1)", () => {
  const saved: string[] = [];
  const copied = vi.fn(() => Promise.resolve());
  beforeEach(() => {
    saved.length = 0;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copied } });
  });
  afterEach(() => vi.restoreAllMocks());
  const show = (stat: StatResult, more: { off?: string; view?: "bar" | "network" } = {}) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <App>
          <ChartExport stat={stat} projectId="p1" {...more} />
        </App>
      </QueryClientProvider>,
    );
  const button = () => screen.getByRole("button", { name: /导出图表/ }) as HTMLButtonElement;

  it("says why there is nothing to export", async () => {
    const { unmount } = show(frequency(), { off: "计算中" });
    expect(button().disabled).toBe(true);
    unmount();
    show(distribution("author", many(120).map((i) => `作者 ${i}`)));
    expect(button().disabled).toBe(true);
    fireEvent.mouseEnter(button().parentElement!);
    expect(await screen.findByText("类别太多，一页放不下")).toBeTruthy();
  });

  it("exports at the width chosen, offers the caption and keeps the width for the next chart", async () => {
    const first = show(distribution("genre", ["新闻", "小说"]));
    fireEvent.click(button());
    const half = await screen.findByRole("tab", { name: "半页 7.5 cm" });
    expect(screen.getByRole("tab", { name: "整页 15 cm" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(half);
    fireEvent.click(screen.getByRole("button", { name: "SVG" }));
    expect(await screen.findByText("已导出 SVG")).toBeTruthy();
    expect(saved).toEqual(["分布-EEB 中文-1a2b3c4d-7.5cm.svg"]);
    const text = "“文化”在各体裁的频次（每百万词；EEB 中文）";
    expect(screen.getByText(`建议图题：${text}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy());
    expect(copied).toHaveBeenCalledWith(text);
    await waitFor(() => expect(screen.queryByText(`建议图题：${text}`)).toBeNull(), { timeout: 4000 });
    first.unmount();

    // a network is always as wide as the page
    const second = show(collocations());
    fireEvent.click(button());
    const off = (await screen.findByRole("tab", { name: "半页 7.5 cm" })) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(off.title).toBe("网络图只有整页");
    expect(screen.getByRole("tab", { name: "整页 15 cm" }).getAttribute("aria-selected")).toBe("true");
    second.unmount();

    show(collocations(), { view: "bar" });
    fireEvent.click(button());
    expect((await screen.findByRole("tab", { name: "半页 7.5 cm" })).getAttribute("aria-selected")).toBe("true");
  });
});

describe("导出图表 under the cards of an answer (contracts/p15-d.md §2.1)", () => {
  const blobs: Blob[] = [];
  beforeEach(() => {
    blobs.length = 0;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => `blob:${blobs.push(b)}`, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });
  const read = (b: Blob) =>
    new Promise<string>((done) => {
      const r = new FileReader();
      r.onload = () => done(String(r.result));
      r.readAsText(b);
    });
  /** The results the server has; a page of 5 rows of those of more. */
  const serve = (...stats: StatResult[]) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://x");
      const stat = stats.find((s) => url.pathname.endsWith(`/stats/${s.id}`));
      const size = Number(url.searchParams.get("page_size") ?? 5);
      const page = Number(url.searchParams.get("page") ?? 1);
      const body = stat ? { ...stat, rows: stat.rows.slice((page - 1) * size, page * size), paging: { page, page_size: size, total: stat.rows.length } } : { error: { code: "NOT_FOUND", message: "统计结果不存在" } };
      return new Response(JSON.stringify(body), { status: stat ? 200 : 404, headers: { "Content-Type": "application/json" } });
    });
  const show = (node: React.ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App>
          <MemoryRouter>
            <ResultContext.Provider value={{ projectId: "p1", scope: null }}>{node}</ResultContext.Provider>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
  const button = () => screen.getByRole("button", { name: /导出图表/ }) as HTMLButtonElement;
  async function exported(node: React.ReactNode): Promise<string> {
    const { unmount } = show(node);
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("tab", { name: "整页 15 cm" }));
    fireEvent.click(screen.getByRole("button", { name: "SVG" }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    unmount();
    return read(blobs.pop()!);
  }
  const reason = async (node: React.ReactNode, text: string) => {
    const { unmount } = show(node);
    expect(button().disabled).toBe(true);
    fireEvent.mouseEnter(button().parentElement!);
    expect(await screen.findByText(text)).toBeTruthy();
    unmount();
  };

  it("draws the result itself, not the numbers on the card: the same file as on the statistics page", async () => {
    const few = { ...frequency(5), id: "f1" };
    const years = { ...distribution("meta:year", many(12).map((i) => String(2001 + i))), id: "d1" };
    const both = { ...compare(["甲", "乙"], "year", ["2001", "2002"]), id: "c1" };
    serve(few, years, both);
    const rows = [1, 0].map((i) => ({ label: "写错", value: 1 + i, key: few.rows[i].key }));
    expect(await exported(<FreqChartCard stat_id="f1" title="词频" unit="次" rows={rows} top={10} />)).toBe(paperSvg(paper(few, { rows: rows.map((r) => r.key) }).figure, "full").svg);
    // all pages of the result, though the card has two of its rows
    expect(await exported(<DistributionChartCard stat_id="d1" field="meta:year" rows={[{ bin: "2001", hits: 9, per_million: 9 }, { bin: "2002", hits: 9, per_million: 9 }]} />)).toBe(paperSvg(paper(years).figure, "full").svg);
    expect(await exported(<CompareChartCard stat_id="c1" title="对比" unit="每百万词" categories={["2001"]} series={[{ name: "甲", values: [1] }]} chart="bar" />)).toBe(paperSvg(paper(both).figure, "full").svg);
  });

  it("says why there is none: an old card, a result deleted or of an older version, a row it does not list, 每篇文档", async () => {
    serve({ ...frequency(5), id: "f1" }, { ...frequency(5), id: "old", outdated: true }, { ...distribution("document", ["a"]), id: "doc" });
    const card = (id: string, key?: string) => <FreqChartCard stat_id={id} title="词频" unit="次" rows={[{ label: "词1", value: 1, key }]} top={10} />;
    await reason(card("f1"), "旧版本结果，请重新检索或重算");
    await reason(card("old", "词1"), "旧版本结果，请重新检索或重算");
    await reason(card("gone", "词1"), "统计结果不存在");
    await reason(card("f1", "词9"), "卡中有的行不在结果的前 5 项里");
    await reason(<DistributionChartCard stat_id="doc" field="document" rows={[{ bin: "a", hits: 1, per_million: 1 }]} />, "每篇文档的分布没有图表");
  });

  it("colours its bars as the chart on the page", () => {
    show(<FreqChartCard stat_id="" title="词频" unit="次" rows={[{ label: "甲", value: 10, key: "甲" }, { label: "乙", value: 4, key: "乙" }]} top={10} />);
    const probe = document.createElement("i");
    const css = (c: string) => ((probe.style.background = c), probe.style.background);
    expect([...document.querySelectorAll<HTMLElement>(".hbar .track i")].map((i) => i.style.background)).toEqual(barColors(COLORS, [10, 4]).map(css));
  });
});
