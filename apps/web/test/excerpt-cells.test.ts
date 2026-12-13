import { describe, expect, it } from "vitest";
import { cellText, headText } from "../src/features/excerpts/cell";
import type { StatResult } from "../src/api";
import { columnLabel } from "../src/features/stats/StatTable";
import labels from "../../../tests/fixtures/p17/labels.json";
import numbers from "../../../tests/fixtures/p17/numbers.json";

describe("cells of a table in 摘录", () => {
  it("read as tests/fixtures/p17/numbers.json says, which the Word export is tested with too", () => {
    for (const n of numbers as { method: string; key: string; value: number | null; expected: string; effect?: string; params?: Record<string, unknown> }[]) {
      const ref = n.method === "sample" ? { sample: {} } : { method: n.method as "frequency", params: n.params ?? {}, totals: n.effect ? { effect: n.effect } : {} };
      expect([n.method, n.key, cellText(n.key, n.value, ref as Parameters<typeof cellText>[2])]).toEqual([n.method, n.key, n.expected]);
    }
  });

  it("the columns are called as tests/fixtures/p17/labels.json says, on the page of a result and in 摘录", () => {
    expect(labels.length).toBeGreaterThan(0);
    for (const { method, key, label, params, totals, expected } of labels) {
      const stat = { method, params, totals } as unknown as StatResult;
      const named = [columnLabel(stat, { key, label, type: "string" }), headText({ key, label }, stat)];
      expect([method, label, ...named]).toEqual([method, label, expected, expected]);
    }
  });

  it("a word that is a number stays as it is, and a metadata field is named in Chinese", () => {
    expect(cellText("item", "1984", { method: "frequency" })).toBe("1984");
    expect(cellText("freq", 1984, { method: "frequency" })).toBe("1,984");
    expect(headText({ key: "value", label: "year" }, { method: "compare", params: {}, totals: {} as never })).toBe("年份");
    expect(headText({ key: "left", label: "左文" }, {})).toBe("左文");
    expect(cellText("n", 51, {})).toBe("51");
    expect(["a", "common", "b"].map((g) => cellText("group", g, { method: "sketch_diff", params: { lemma_a: "make", lemma_b: "take" } }))).toEqual(["make", "共同", "take"]);
  });
});
