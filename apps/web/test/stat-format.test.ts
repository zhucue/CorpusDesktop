import { describe, expect, it } from "vitest";
import { columnDigits, fmtStat } from "../src/features/stats/columns";
import { fmtDuration, fmtFixed } from "../src/lib/format";

describe("fmtFixed", () => {
  it("keeps exactly the given decimals with separators", () => {
    expect(fmtFixed(5910.8, 2)).toBe("5,910.80");
    expect(fmtFixed(0.7, 2)).toBe("0.70");
    expect(fmtFixed(0, 2)).toBe("0.00");
    expect(fmtFixed(12345, 0)).toBe("12,345");
  });

  it("writes negatives with a true minus sign, never −0", () => {
    expect(fmtFixed(-10.614, 2)).toBe("−10.61");
    expect(fmtFixed(-1234.5, 2)).toBe("−1,234.50");
    expect(fmtFixed(-0.001, 2)).toBe("0.00");
    expect(fmtFixed(-0.4, 0)).toBe("0");
  });
});

describe("stat columns on the page", () => {
  it("counts have no decimals; measures two, the methods in pages three; ΔP and small ratios four", () => {
    for (const k of ["freq", "hits", "tokens", "doc_freq", "target_freq", "ref_freq", "cooc", "freq_a", "words", "hits_2"]) expect(columnDigits(k)).toBe(0);
    for (const k of ["per_million", "ll", "logdice", "log_ratio", "diff", "pct", "dp"]) expect(columnDigits(k)).toBe(2);
    for (const k of ["ttr", "sttr", "lexical_density"]) expect(columnDigits(k)).toBe(4);
    const paged = (effect: string) => ({ method: "collocations" as const, params: { effect }, totals: {} });
    for (const k of ["per_million", "likelihood", "effect"]) expect(columnDigits(k, paged("mi"))).toBe(3);
    expect(columnDigits("effect", paged("delta_p_node"))).toBe(4);
    expect(columnDigits("freq", paged("mi"))).toBe(0);
    expect(columnDigits("dice", { method: "translations", params: { measure: "dice" }, totals: {} })).toBe(3);
  });

  it("lines up a column: one number of decimals whatever the value", () => {
    expect([6253.77, 5910.8, 61.9, 0].map((v) => fmtStat("per_million", v))).toEqual(["6,253.77", "5,910.80", "61.90", "0.00"]);
    expect([0.69, 0.7, 0.77].map((v) => fmtStat("ttr", v))).toEqual(["0.6900", "0.7000", "0.7700"]);
    expect(fmtStat("freq", 22382)).toBe("22,382");
    expect(fmtStat("effect", 0.00493, { method: "collocations", params: { effect: "delta_p_node" }, totals: {} })).toBe("0.0049");
  });

  it("negative measures take the true minus; the raw value is unchanged", () => {
    const row = { diff: -0.01, log_ratio: -9.66 };
    expect(fmtStat("diff", row.diff)).toBe("−0.01");
    expect(fmtStat("log_ratio", row.log_ratio)).toBe("−9.66");
    expect(row).toEqual({ diff: -0.01, log_ratio: -9.66 });
  });

  it("prints the 对比 field value as is, numeric strings as numbers, other text unchanged", () => {
    expect(fmtStat("value", 2020)).toBe("2020");
    expect(fmtStat("value", -2.5)).toBe("−2.5");
    expect(fmtStat("value", 0.125)).toBe("0.125");
    expect(fmtStat("per_million", "12.5")).toBe("12.50");
    expect(fmtStat("per_million", "n/a")).toBe("n/a");
    expect(fmtStat("per_million", null)).toBe("");
  });
});

describe("fmtDuration", () => {
  it("rounds the whole seconds before splitting off minutes", () => {
    expect(fmtDuration(2_100)).toBe("2.1 秒");
    expect(fmtDuration(59_900)).toBe("59.9 秒");
    expect(fmtDuration(59_960)).toBe("1 分 0 秒");
    expect(fmtDuration(119_800)).toBe("2 分 0 秒");
    expect(fmtDuration(125_400)).toBe("2 分 5 秒");
  });
});
