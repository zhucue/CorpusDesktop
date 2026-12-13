import { describe, expect, it } from "vitest";
import type { TableFilter } from "../src/api";
import { captionParts, conditionsOf, conditionText, scopeText } from "../src/features/search/definition";
import { filterText, filterTexts, meetsCondition, subcorpusFilter, windowText } from "../src/lib/conditions";
import samples from "../../../tests/fixtures/p19/api.json";

describe("条件的文字（contracts/p19.md 2.3）", () => {
  it.each(samples.filters.map((s) => [s.text, s.filter] as const))("%s", (text, filter) => {
    expect(filterText(filter as TableFilter)).toBe(text);
  });

  it("写出“空”和“包含”，一个字段一条；没有条件为空文字", () => {
    expect(filterTexts({ genre: ["新闻", null], author: { contains: "王" }, 版次: [null] })).toEqual(["体裁 新闻、空", "作者 包含“王”", "版次 空"]);
    expect(filterTexts({ 年份: { gte: 2021, lte: 2021 }, 体裁: ["记叙文"] })).toEqual(["体裁 记叙文", "年份 2021"]);
    expect(filterText({})).toBe("");
    expect(filterText(undefined)).toBe("");
  });
});

describe("检索的条件用同一种写法", () => {
  const filter = { year: { gte: 1990, lte: 1999 }, genre: ["新闻", "小说"] };
  const text = "年份 1990–1999 · 体裁 新闻、小说";
  const search = { query: "water", scope: { corpus_id: "c", filter }, case_sensitive: true };

  it("条件行、范围、图题中的临时筛选", () => {
    expect(conditionText(search)).toBe(`区分大小写 · ${text}`);
    expect(scopeText(search.scope, "作文")).toBe(`作文（临时筛选：${text}）`);
    expect(captionParts(conditionsOf(search, {}))).toEqual(["区分大小写", text]);
  });

  it("左右窗口：只写有的一边，词元和词性写明", () => {
    expect(windowText({ word: "supply", window_left: 0, window_right: 5 })).toBe("右 1–5 含 supply");
    expect(windowText({ word: "take", window_left: 5, window_right: 5, unit: "lemma" })).toBe("左 1–5、右 1–5 含词元 take");
    expect(windowText({ word: "place", window_left: 3, window_right: 0, pos: "n" })).toBe("左 1–3 含 place/n");
  });
});

describe("能不能存为子库", () => {
  it("多选和范围可以存", () => {
    const filter = { year: { gte: 1990, lte: 1999 }, genre: ["新闻"] };
    expect(subcorpusFilter(filter)).toEqual({ filter });
  });

  it("“包含”和标题筛选、“空”不能存，各有原因", () => {
    expect(subcorpusFilter({ author: { contains: "王" } })).toEqual({ problem: "“包含”条件不能存为子库" });
    expect(subcorpusFilter({ genre: ["新闻"] }, "news")).toEqual({ problem: "“包含”条件不能存为子库" });
    expect(subcorpusFilter({ genre: ["新闻", null] })).toEqual({ problem: "“空”条件不能存为子库" });
  });
});

describe("改过的值是否还符合条件", () => {
  it("范围含两端，空值不在任何范围内", () => {
    const range = { gte: 1990, lte: 1999 };
    expect([1989, 1990, 1999, 2000, null].map((v) => meetsCondition(range, v))).toEqual([false, true, true, false, false]);
    expect(meetsCondition({ gte: 1990 }, 2020)).toBe(true);
  });

  it("多选中的 null 指空；包含不分大小写；列表有一项符合即可", () => {
    expect(meetsCondition(["新闻", null], undefined)).toBe(true);
    expect(meetsCondition(["新闻"], null)).toBe(false);
    expect(meetsCondition({ contains: "smith" }, "Smith, J.")).toBe(true);
    expect(meetsCondition(["zh"], ["en", "zh"])).toBe(true);
    expect(meetsCondition([null], [])).toBe(true);
  });
});
