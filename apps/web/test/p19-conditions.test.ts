import { describe, expect, it } from "vitest";
import type { TableFilter } from "../src/api";
import { filterText, filterTexts, meetsCondition, subcorpusFilter } from "../src/lib/conditions";
import samples from "../../../tests/fixtures/p19/api.json";

describe("条件的文字（contracts/p19.md 2.3）", () => {
  it.each(samples.filters.map((s) => [s.text, s.filter] as const))("%s", (text, filter) => {
    expect(filterText(filter as TableFilter)).toBe(text);
  });

  it("写出“空”和“包含”，一个字段一条；没有条件为空文字", () => {
    expect(filterTexts({ genre: ["新闻", null], author: { contains: "王" }, 版次: [null] })).toEqual(["体裁 新闻、空", "作者 包含“王”", "版次 空"]);
    expect(filterText({})).toBe("");
    expect(filterText(undefined)).toBe("");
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
