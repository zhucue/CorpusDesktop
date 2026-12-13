import { describe, expect, it } from "vitest";
import { distributionFields, fieldLabel, internalField } from "../src/features/search/fields";
import { joinQuery, splitQuery } from "../src/features/search/chain";
import { convertScript, guessScript } from "../src/features/search/script";

describe("search page helpers (QA 2026-10-28)", () => {
  it("converts between simplified and traditional for the zero-hit hint", () => {
    expect(convertScript("为", "traditional")).toBe("為");
    expect(convertScript("中国/PROPN", "traditional")).toBe("中國/PROPN");
    expect(convertScript("與時並進", "simplified")).toBe("与时并进");
    expect(convertScript("语言 +文化", "traditional")).toBe("語言 +文化");
  });

  it("guesses the script of a sample", () => {
    expect(guessScript("該劇兩位編劇在寫劇本時，幾乎參考了所有有關的資料")).toBe("traditional");
    expect(guessScript("该剧两位编剧在写剧本时，几乎参考了所有有关的资料")).toBe("simplified");
    expect(guessScript("文化")).toBeNull();
  });

  it("orders distribution fields time / genre first and hides ids", () => {
    const fields = distributionFields([
      { field: "page_id", type: "number" },
      { field: "part", type: "number", values: [1] },
      { field: "tatoeba_lang", type: "string", values: ["cmn", "eng"] },
      { field: "genre", type: "string", values: ["新闻", "小说"] },
      { field: "year", type: "number" },
      { field: "url", type: "string" },
      { field: "dump", type: "string", values: ["20261001"] },
    ]);
    expect(fields).toEqual(["year", "genre", "position"]);
    expect(fieldLabel("year")).toBe("年份");
    expect(internalField("revision_id") && internalField("part") && !internalField("genre")).toBe(true);
  });
});

describe("同句条件 in the query and as capsules (contracts/p21.md 2.5)", () => {
  it("adds a term as a same-sentence condition", () => {
    const { main, conditions } = splitQuery("语言 ");
    expect(joinQuery(main, [...conditions, { op: "+", text: "文化" }])).toBe("语言 +文化");
    expect(joinQuery(splitQuery("the /n").main, [{ op: "-", text: "not" }])).toBe("the /n -not");
  });

  // as POST /search/parse reads them
  it.each([
    ["water", "water", []],
    ['water +climate change -"oil"', "water", ["+climate change", '-"oil"']],
    ['"the" water +policy|law', '"the" water', ["+policy|law"]],
    ["语言/n +文化 -研究/v", "语言/n", ["+文化", "-研究/v"]],
    ["{pos=NOUN, dep=root} +x", "{pos=NOUN, dep=root}", ["+x"]],
    ["go[时态:k=v, k2=a|b] -z", "go[时态:k=v, k2=a|b]", ["-z"]],
    ["well-known $2-5 x +a-b", "well-known $2-5 x", ["+a-b"]],
  ])("splits %s", (query, main, conditions) => {
    const parts = splitQuery(query);
    expect([parts.main, parts.conditions.map((c) => c.op + c.text)]).toEqual([main, conditions]);
    expect(joinQuery(parts.main, parts.conditions)).toBe(query);
  });
});
