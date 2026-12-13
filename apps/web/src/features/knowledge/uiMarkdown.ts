import { createParser } from "@openuidev/react-lang";
import type { JobState, MessagePart, SearchDefinition, SearchOrder } from "../../api";
import { jobStateView } from "../../components/common";
import { jobKindLabels } from "../../components/global/TaskTray";
import { alignmentGraphHref } from "../../components/results/annot2Cards";
import { annotateUrl } from "../../components/results/annotCards";
import { fmtFixed, fmtValue } from "../../lib/format";
import { library } from "../../openui/library";
import { byLabel } from "../../openui/statCards";
import { parseJsonBlock } from "../../openui/UiBlock";
import { conditionText } from "../search/definition";
import { distributionBy, measureDigits, measureLabel } from "../stats/measures";
import { searchHref } from "../search/links";
import { knowledgeHref, locatorText } from "./data";

type Block = { component: string; props: Record<string, unknown> };
type Row = Record<string, unknown>;

let parser: ReturnType<typeof createParser> | null = null;

/** A ui part as `{component, props}`: the JSON fallback, or OpenUI Lang through the library's parser. */
export function uiBlocks(lang: string): Block[] {
  const json = parseJsonBlock(lang);
  if (json) return json;
  try {
    parser ??= createParser(library.toJSONSchema());
    const root = parser.parse(lang).root;
    return root ? [{ component: root.typeName, props: root.props }] : [];
  } catch {
    return [];
  }
}

// stored note text: plain hyphen-minus (the true minus is for the page only)
const cell = (v: unknown) => (v == null ? "" : String(typeof v === "number" ? fmtValue(v).replace("−", "-") : v)).replace(/\|/g, "\\|").replace(/\n/g, " ");
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r): r is Row => !!r && typeof r === "object") : []);
/** A column of a fixed number of decimals, as the card shows it. */
const fixed = (v: unknown, digits: number) => (typeof v === "number" ? fmtFixed(v, digits).replace("−", "-") : s(v));
const s = (v: unknown) => (v == null ? "" : String(v));

function table(head: string[], rows: unknown[][]): string {
  if (!rows.length) return "";
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

const STATUS: Record<string, string> = { suggested: "建议", confirmed: "已确认", modified: "已修改", rejected: "拒绝" };

/** Text table or link standing in for one result component in a note. */
export function blockMarkdown(b: Block, projectId: string): string {
  const p = b.props ?? {};
  const statLink = p.stat_id ? `\n\n[在统计中打开](/p/${projectId}/stats?stat=${encodeURIComponent(s(p.stat_id))})` : "";
  switch (b.component) {
    case "KwicTable": {
      // a card without its search (an old conversation, a semantic search) has no result page to open
      const d = p.mode === "semantic" ? undefined : (p.definition as SearchDefinition | undefined);
      const order = p.order as SearchOrder | undefined;
      const of = [`\`${s(p.query)}\``, d && conditionText(d, undefined, undefined, order?.sample), s(p.scope_name)].filter(Boolean).join(" · ");
      return `**KWIC** ${of}\n\n${table(
        ["左语境", "命中", "右语境", "出处"],
        rowsOf(p.rows).map((r) => [r.left, r.match, r.right, r.source]),
      )}${d ? `\n\n[打开完整结果](${searchHref(projectId, d, order)})` : ""}`;
    }
    case "FreqChart":
      return `**${s(p.title) || "频次"}**（${s(p.unit)}）\n\n${table(["项", "值", "每百万"], rowsOf(p.rows).map((r) => [r.label, r.value, r.per_million]))}${statLink}`;
    case "CollocationTable":
      return `**搭配** ${s(p.node)} · 左 ${s(p.window_left)} — 右 ${s(p.window_right)} · 按 ${measureLabel(p.measure)} 排序\n\n${table(["搭配词", "共现", measureLabel(p.measure)], rowsOf(p.rows).map((r) => [r.collocate, r.freq, fixed(r.score, measureDigits(p.measure))]))}${statLink}`;
    case "KeywordTable":
      return `**关键词** ${s(p.target)} 对 ${s(p.reference)}\n\n${table(["词", "目标", "参照", measureLabel(p.measure)], rowsOf(p.rows).map((r) => [r.word, r.target_freq, r.reference_freq, fixed(r.score, measureDigits(p.measure))]))}${statLink}`;
    case "DistributionChart":
      return `**分布** ${distributionBy(s(p.field))}\n\n${table([s(p.field) === "document" ? "文档" : "区间", "命中", "每百万词"], rowsOf(p.rows).map((r) => [r.bin, r.hits, r.per_million]))}${statLink}`;
    case "BreakdownTable": {
      const by = byLabel(s(p.by));
      return `**命中分解** \`${s(p.query)}\` · 按${by}\n\n${table([by, "命中", "占比 %", "每百万词"], rowsOf(p.rows).map((r) => [r.item, r.hits, fixed(r.pct, 3), fixed(r.per_million, 3)]))}${statLink}`;
    }
    case "TranslationTable":
      return `**候选译法** \`${s(p.query)}\`\n\n${table(["译文词", "共现句", "占命中句 %", measureLabel(p.measure)], rowsOf(p.rows).map((r) => [r.item, r.cooc, fixed(r.pct, 3), fixed(r.score, 3)]))}${statLink}`;
    case "WordSketch":
      return `**词汇画像** ${[s(p.lemma), s(p.pos)].filter(Boolean).join(" · ")}\n\n${table(["关系", "搭配词", "频次", "logDice"], rowsOf(p.relations).flatMap((rel) => rowsOf(rel.rows).map((r) => [rel.relation, r.collocate, r.freq, fixed(r.logdice, 2)])))}${statLink}`;
    case "SketchDiff": {
      const [a, b] = [s(p.lemma_a), s(p.lemma_b)];
      const sides = [[`偏 ${a}`, p.a], ["共同", p.common], [`偏 ${b}`, p.b]] as const;
      return `**近义词对比** ${a} / ${b}\n\n${table(["", "搭配词", "关系", a, b, "差"], sides.flatMap(([side, rows]) => rowsOf(rows).map((r) => [side, r.collocate, r.relation, r.freq_a, r.freq_b, fixed(r.diff, 2)])))}${statLink}`;
    }
    case "CompareChart": {
      const series = rowsOf(p.series).map((x) => ({ name: s(x.name), values: Array.isArray(x.values) ? x.values : [] }));
      const categories = Array.isArray(p.categories) ? p.categories : [];
      return `**${s(p.title) || "对比"}**（${s(p.unit)}）\n\n${table(["", ...series.map((x) => x.name)], categories.map((c, i) => [c, ...series.map((x) => x.values[i])]))}${statLink}`;
    }
    case "ExcerptCard":
    case "EvidenceCard":
      return `> ${s(p.text)}\n>\n> —— ${s(p.source)}`;
    case "JobStatus":
      return `${jobKindLabels[s(p.kind)] ?? ""}任务 #${s(p.job_id).slice(0, 8)}：${jobStateView[p.state as JobState]?.label ?? ""}（[打开任务](/p/${projectId}/jobs?job=${encodeURIComponent(s(p.job_id))})）`;
    case "Callout":
      return `> ${s(p.text)}`;
    case "DependencyTree":
      return `**依存树** 句 ${Number(p.sentence_index ?? 0) + 1}：${rowsOf(p.tokens)
        .map((t) => `${s(t.form)}/${s(t.pos)}`)
        .join(" ")}\n\n[在标注中打开](/p/${projectId}/annotate?doc=${encodeURIComponent(s(p.document_id))}&s=${s(p.sentence_index)})`;
    case "AnnotationDiff":
      return `**预标差异** 句 ${Number(p.sentence_index ?? 0) + 1}\n\n${table(["词", "预标", "人工", "状态"], rowsOf(p.tokens).map((t) => [t.form, t.model, t.status === "rejected" ? "" : t.human, STATUS[s(t.status)]]))}`;
    case "TermCard": {
      const tr = rowsOf(p.translations).map((t) => s(t.text)).filter(Boolean).join("、");
      const ex = rowsOf(p.examples).map((x) => `- ${s(x.text)}（${s(x.source)}）`);
      return [`**${s(p.term)}**${tr ? `（${tr}）` : ""}：${s(p.definition)}`, ...ex, `[打开术语](${knowledgeHref(projectId, { tab: "terms", term: s(p.term_id), tq: s(p.term) })})`].join("\n");
    }
    case "KbCitation":
      return rowsOf(p.items)
        .map((x, i) => {
          const loc = locatorText(x.locator as never);
          return `${i + 1}. [${s(x.title)}${loc ? ` · ${loc}` : ""}](${knowledgeHref(projectId, { doc: s(x.document_id), chunk: s(x.chunk_id) })})：${s(x.text)}`;
        })
        .join("\n");
    case "SpanView": {
      const text = [...s(p.text)];
      const spans = rowsOf(p.spans).map((x) => ({ text: text.slice(Number(x.start), Number(x.end)).join(""), label: s(x.label) }));
      const relations = rowsOf(p.relations).map((r) => `- ${spans[Number(r.from)]?.text ?? ""} → ${spans[Number(r.to)]?.text ?? ""}：${s(r.label)}`);
      return [
        `**片段标注** 句 ${Number(p.sentence_index ?? 0) + 1}：${s(p.text)}`,
        table(["片段", "标签"], spans.map((x) => [x.text, x.label])),
        relations.join("\n"),
        `[在标注中打开](${annotateUrl(projectId, { doc: s(p.document_id), s: Number(p.sentence_index ?? 0), kind: "span" })})`,
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    case "AlignmentGraph": {
      const words = (tokens: unknown, at: unknown) => (Array.isArray(tokens) && Array.isArray(at) ? at.map((n) => s(tokens[Number(n) - 1])).join(" ") : "");
      return `**词对齐**\n\n${table(["原文", "译文"], rowsOf(p.links).map((l) => [words(p.src_tokens, l.src), words(p.tgt_tokens, l.tgt)]))}\n\n[在标注中打开](${alignmentGraphHref(projectId, p)})`;
    }
    default:
      return "（这里的结果没有写入笔记，请在对话中查看）";
  }
}

/** An assistant answer as Markdown: text parts as written, ui parts as tables or links. */
export function messageMarkdown(parts: MessagePart[], projectId: string): string {
  return parts
    .map((p) => {
      if (p.type === "text") return p.text.trim();
      if (p.type === "ui") return uiBlocks(p.lang).map((b) => blockMarkdown(b, projectId)).join("\n\n");
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}
