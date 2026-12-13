import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { setPlatformAPI } from "echarts/core";
import { describe, expect, it } from "vitest";
import type { StatResult } from "../src/api";
import { chartSvg } from "./chartSvg";
import { KwicTable, type KwicRow } from "../src/components/results/Kwic";
import { KwicTableCard, ResultContext } from "../src/components/results/cards";
import { statChartOption } from "../src/features/stats/StatChart";

const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ResultContext.Provider value={{ projectId: "p1", scope: { corpus_id: "c1" } }}>{node}</ResultContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
/** [left, hit, right] as the page shows them. */
const cells = (box: HTMLElement, i = 0) => {
  const tr = box.querySelectorAll("tr[data-row]")[i];
  return [".lcw", ".hit", ".rt"].map((s) => tr.querySelector(s)!.textContent);
};
const row = (r: Partial<KwicRow>): KwicRow => ({ id: "d1:5-7", left: "", match: "", right: "", source: "d1", ...r });

describe("the highlighted hit (contracts/p15.md 5.2)", () => {
  it("B47: only start_cp to end_cp is highlighted, what follows the word stays plain", () => {
    const { container } = wrap(
      <KwicTable
        rows={[
          row({ id: "a", left: "我们的", match: "公司 26.99 2023", right: "年", span: [3, 5], textMap: [[0, 0]] }),
          row({ id: "b", left: "save ", match: "energy-", right: "saving lights", span: [105, 111], textMap: [[0, 100]] }),
          // "Waste\n\nand, " : the line breaks inside the hit are one space in the row
          row({ id: "c", left: "", match: "Waste and, ", right: "then", span: [10, 20], textMap: [[0, 10], [6, 17]] }),
        ]}
      />,
    );
    expect(cells(container, 0)).toEqual(["我们的", "公司", " 26.99 2023年"]);
    expect(cells(container, 1)).toEqual(["save ", "energy", "-saving lights"]);
    expect(cells(container, 2)).toEqual(["", "Waste and", ", then"]);
  });

  it("B47: the same with word classes coloured and with annotations shown", () => {
    const energy = row({
      left: "save ",
      match: "energy-",
      right: "saving lights",
      span: [105, 111],
      textMap: [[0, 100]],
      tokens: [
        { form: "save", pos: "VERB", start_cp: 100, end_cp: 104 },
        { form: "energy", pos: "NOUN", start_cp: 105, end_cp: 111 },
        { form: "-", pos: "PUNCT", start_cp: 111, end_cp: 112 },
        { form: "saving", pos: "VERB", start_cp: 112, end_cp: 118 },
      ],
    });
    const pos = wrap(<KwicTable rows={[energy]} posColor />).container;
    expect(cells(pos)).toEqual(["save ", "energy", "-saving lights"]);
    expect([...pos.querySelectorAll(".pw")].map((e) => e.textContent)).toEqual(["save", "energy", "saving"]);
    const marked = wrap(<KwicTable rows={[energy]} marks={() => [{ start: 12, end: 18, label: "VP", color: 1 }]} />).container;
    expect(cells(marked)).toEqual(["save ", "energy", "-savingVP lights"]);
  });

  it("B47: the assistant's rows take the extent of the hit from its id", () => {
    const { container } = wrap(
      <KwicTableCard
        search_id="s1"
        query="policy"
        scope_name="EEB 英文"
        counts={{ hits: 2, sentences: 2, documents: 1 }}
        rows={[
          { hit_id: "d1:0-6", left: "", match: "Policy　　", right: "Framework", source: "EEB-E-001" },
          { hit_id: "a row id of another form", left: "the ", match: "policy", right: " of", source: "EEB-E-001" },
        ]}
        total={2}
      />,
    );
    expect(cells(container, 0)).toEqual(["", "Policy", "　　Framework"]);
    expect(container.querySelector(".src-n")!.getAttribute("href")).toMatch(/\/corpora\/documents\/d1\?at=0-6$/);
    expect(cells(container, 1)).toEqual(["the ", "policy", " of"]);
  });
});

describe("one hit, one line", () => {
  const HIT = row({ left: "the Chief\nInformation\r\n\r\nOfficer\n", match: "policy", right: "\nand its\naims", span: [33, 39], textMap: [[0, 0]] });

  it("B48: line breaks show as spaces; 整段 keeps them", () => {
    expect(cells(wrap(<KwicTable rows={[HIT]} />).container)).toEqual(["the Chief Information Officer ", "policy", " and its aims"]);
    expect(cells(wrap(<KwicTable rows={[HIT]} wrap />).container)).toEqual(["the Chief Information Officer ", "policy", " and its aims"]);
    expect(cells(wrap(<KwicTable rows={[HIT]} wrap breaks />).container)).toEqual([HIT.left, "policy", HIT.right]);
  });

  it("B48: a word is one box, so the edge of a column hides it whole; the text keeps its order for copying", () => {
    const { container } = wrap(
      <KwicTable rows={[row({ left: "the Chief's plan and 政府的 ", match: "policy", right: " on re-use, 政府", span: [25, 31], textMap: [[0, 0]] })]} terms={["plan and"]} />,
    );
    const words = (s: string) => [...container.querySelector(s)!.querySelectorAll(".w")].map((e) => e.textContent);
    expect(words(".lcw")).toEqual(["the", "Chief's", "plan", "and"]);
    expect(words(".rt")).toEqual(["on", "re-use,"]);
    expect(container.querySelector(".hit-2")!.textContent).toBe("plan and");
    expect(cells(container)).toEqual(["the Chief's plan and 政府的 ", "policy", " on re-use, 政府"]);
  });
});

/** EEB 英文 against 英文 UD 样本 with the default parameters: the word, its Dice, its Log Ratio and its LL. */
const KEYWORDS: [string, number, number, number][] = [
  ["recycling", 0.0296, 6.8817, 112.6],
  ["GREEN", 0.0283, 6.8179, 107.7],
  ["waste", 0.0277, 6.7863, 105.4],
  ["food", 0.0149, 5.879, 56.0],
  ["EPD", 0.0143, 5.8235, 53.9],
  ["public", 0.0098, 5.2721, 36.7],
  ["Note", 0.0093, 5.1955, 34.8],
  ["PARK", 0.0079, 4.9585, 29.5],
  ["Limited", 0.0078, 4.9481, 29.3],
  ["total", 0.0073, 4.8404, 27.2],
  ["including", 0.0072, 4.8292, 27.0],
  ["Wan", 0.0069, 4.7717, 25.9],
  ["Hong", 0.0068, 4.748, 25.5],
  ["estates", 0.0065, 4.6872, 24.5],
  ["COMMUNITY", 0.0065, 4.6747, 24.3],
  ["Estate", 0.0065, 4.6747, 24.3],
  ["Kong", 0.0065, 4.6747, 24.3],
  ["Environmental", 0.0061, 4.5841, 22.8],
  ["tonnes", 0.006, 4.5571, 22.4],
  ["Tai", 0.0058, 4.5157, 21.7],
  ["House", 0.0057, 4.5016, 21.5],
  ["service", 0.0054, 4.399, 20.0],
  ["residential", 0.005, 4.3049, 18.8],
];

describe("keyword scatter (frontend-design.md 4.16.5)", () => {
  const CHAR = 6.2; // px of one character at 11 px; the line height is taken from a Chinese one
  setPlatformAPI({ measureText: (text: string) => ({ width: [...text].reduce((w, c) => w + (c > "\u2e80" ? 11 : CHAR), 0) }) as TextMetrics });
  const keywords = (effect: "dice" | "log_ratio") =>
    ({
      id: "kw",
      method: "keywords",
      params: { effect },
      totals: {},
      columns: [],
      rows: KEYWORDS.map(([word, dice, ratio, likelihood]) => ({ key: word, values: { word, effect: effect === "dice" ? dice : ratio, likelihood }, search: { query: word, scope: { corpus_id: "c1" } } })),
      row_count: KEYWORDS.length,
    }) as unknown as StatResult;
  type Box = { name: string; x0: number; x1: number; y0: number; y1: number };

  /** The words and the points as drawn. */
  function drawn(effect: "dice" | "log_ratio", width: number, height: number) {
    const svg = chartSvg((t, size) => statChartOption(t, keywords(effect), undefined, undefined, size), width, height);
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const at = (e: Element) => (/translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(e.getAttribute("transform") ?? "") ?? []).slice(1).map(Number);
    const points = [...doc.getElementsByTagName("path")].flatMap((e) => {
      const m = /^matrix\(4\.5,0,0,4\.5,([-\d.]+),([-\d.]+)\)$/.exec(e.getAttribute("transform") ?? "");
      return m ? [[Number(m[1]), Number(m[2])]] : [];
    });
    const names = new Set(KEYWORDS.map((k) => k[0]));
    const words = [...doc.getElementsByTagName("text")]
      .filter((e) => names.has(e.textContent ?? ""))
      .map((e): Box => {
        const [tx, ty] = at(e);
        const x = (tx ?? 0) + Number(e.getAttribute("x") ?? 0);
        const y = (ty ?? 0) + Number(e.getAttribute("y") ?? 0);
        const w = e.textContent!.length * CHAR;
        const anchor = e.getAttribute("text-anchor") ?? "start";
        const x0 = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
        expect(e.getAttribute("dominant-baseline")).toBe("central");
        return { name: e.textContent!, x0, x1: x0 + w, y0: y - 5.5, y1: y + 5.5 };
      });
    return { points, words };
  }

  it.each([
    ["dice", 960, 248],
    ["dice", 420, 320],
    ["log_ratio", 960, 248],
    ["log_ratio", 420, 320],
  ] as const)("B50: no word covers a point or another word (%s, %i × %i)", (effect, width, height) => {
    const { points, words } = drawn(effect, width, height);
    expect(points).toHaveLength(KEYWORDS.length);
    const clash: string[] = [];
    for (const w of words) {
      if (w.x0 < 0 || w.x1 > width || w.y0 < 0 || w.y1 > height) clash.push(`${w.name} is cut off`);
      points.forEach(([x, y], i) => {
        const dx = Math.max(w.x0 - x, 0, x - w.x1);
        const dy = Math.max(w.y0 - y, 0, y - w.y1);
        if (Math.hypot(dx, dy) < 4.5) clash.push(`${w.name} on the point of ${KEYWORDS[i][0]}`);
      });
      for (const o of words) if (o !== w && w.x0 < o.x1 && o.x0 < w.x1 && w.y0 < o.y1 && o.y0 < w.y1) clash.push(`${w.name} on ${o.name}`);
    }
    expect(clash).toEqual([]);
    // the strongest words keep theirs
    expect(words.map((w) => w.name)).toEqual(expect.arrayContaining(["recycling", "food", "public"]));
    expect(words.length).toBeGreaterThanOrEqual(5);
    expect(words.length).toBeLessThanOrEqual(12);
  });
});
