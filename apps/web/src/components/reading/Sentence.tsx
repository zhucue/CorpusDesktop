import { Fragment, memo, type ComponentType, type ReactNode } from "react";
import type { AlignedSentence, DocSentence } from "../../api";
import { fmt } from "../../lib/format";
import { cpLength, cpSlice, cpToUtf16, graphemeBounds, segmentText, spanLevels } from "../annot/spans";
import type { LineRange } from "./scroll";

/** A stretch of text that is marked: a span, with its label's colour. Positions in code points of the document; it may
 * begin or end in another sentence. */
export interface ReadingMark {
  id: string;
  start: number;
  end: number;
  /** 1–8 (labelColor). */
  color: number;
  /** A suggestion of the model: a dashed line without a ground. */
  suggested?: boolean;
  selected?: boolean;
  /** Selected text that has no label yet. */
  draft?: boolean;
  /** Room kept above the line the mark begins on, in px: the arcs that start from it. */
  space?: number;
}

/** What a page knows of one sentence beyond its text. A new object draws that sentence again, and no other. */
export interface ReadingRow {
  marks?: ReadingMark[];
}

/** What a page puts to the right of every sentence, e.g. its tick. */
export type ReadingSide<R extends ReadingRow> = ComponentType<{ sentence: DocSentence; row: R | undefined }>;

/** The text cut at the ends of its marks; the mark with the lowest line is the outermost. */
function marked(s: DocSentence, marks: ReadingMark[]): ReactNode {
  const length = cpLength(s.text);
  const here = marks
    .map((m) => ({ ...m, start: Math.max(0, m.start - s.start_cp), end: Math.min(length, m.end - s.start_cp) }))
    .filter((m) => m.start < m.end);
  const levels = spanLevels(here);
  const byId = new Map(here.map((m) => [m.id, m]));
  return segmentText(length, here, levels).map((part) => {
    const text = s.text.slice(cpToUtf16(s.text, part.start), cpToUtf16(s.text, part.end));
    const space = Math.max(0, ...marks.map((m) => (m.space && m.start - s.start_cp === part.start ? m.space : 0)));
    let node: ReactNode;
    if (space) {
      // the first character alone keeps the room: the rest of the mark may be on the next line
      const first = graphemeBounds(text)[1] ?? 0;
      const rest = text.slice(cpToUtf16(text, first));
      node = (
        <Fragment key={part.start}>
          <span className="rd-up" data-cp={s.start_cp + part.start} style={{ ["--rd-space" as string]: `${space}px` }}>
            {cpSlice(text, 0, first)}
          </span>
          {rest && <span data-cp={s.start_cp + part.start + first}>{rest}</span>}
        </Fragment>
      );
    } else
      node = (
        <span key={part.start} data-cp={s.start_cp + part.start}>
          {text}
        </span>
      );
    for (const id of [...part.ids].reverse()) {
      const m = byId.get(id)!;
      node = (
        <span key={part.start} className={`rd-m${m.suggested ? " sg" : ""}${m.draft ? " dr" : ""}${m.selected ? " on" : ""}`} data-mark={id} data-c={m.color} style={{ ["--lv" as string]: levels.get(id) }}>
          {node}
        </span>
      );
    }
    return node;
  });
}

interface SentenceProps<R extends ReadingRow> {
  sentence: DocSentence;
  /** Its translations, in a document that shows them. */
  translation?: AlignedSentence[];
  row: R | undefined;
  current: boolean;
  Side?: ReadingSide<R>;
}

/**
 * One sentence: its number, the text, the translation, and what the page adds at the right. The number is drawn by the
 * style sheet, so that it is neither copied nor found by Ctrl+F.
 */
function Line<R extends ReadingRow>({ sentence: s, translation, row, current, Side }: SentenceProps<R>) {
  return (
    <div className={`rd-line${s.paragraph ? " p" : ""}${current ? " cur" : ""}`} data-line={s.idx} data-n={fmt(s.idx + 1)} aria-current={current || undefined}>
      <div className="rd-src" data-text>
        {row?.marks?.length ? marked(s, row.marks) : <span data-cp={s.start_cp}>{s.text}</span>}
      </div>
      {translation && (
        <div className="rd-tgt">
          {translation.map((a) => (
            <div key={`${a.document_id}:${a.sentence_index}`} lang={a.language}>
              {a.text}
            </div>
          ))}
        </div>
      )}
      {Side && <Side sentence={s} row={row} />}
    </div>
  );
}

const Sentence = memo(Line) as typeof Line;

interface LinesProps<R extends ReadingRow> {
  sentences: DocSentence[];
  translations: AlignedSentence[][] | null;
  /** The lines drawn, counted from the first of `sentences`. */
  from: number;
  to: number;
  rows?: ReadonlyMap<number, R>;
  current?: LineRange | null;
  Side?: ReadingSide<R>;
}

const holds = (range: LineRange | null | undefined, idx: number) => !!range && idx >= range.from && idx <= range.to;

/** A run of sentences: passed over as a whole while nothing of them changes, which a long text needs to keep up with typing. */
function Run<R extends ReadingRow>({ sentences, translations, from, to, rows, current, Side }: LinesProps<R>) {
  return (
    <>
      {sentences.slice(from, to).map((s, i) => (
        <Sentence key={s.idx} sentence={s} translation={translations?.[from + i]} row={rows?.get(s.idx)} current={holds(current, s.idx)} Side={Side} />
      ))}
    </>
  );
}

function unchanged<R extends ReadingRow>(a: LinesProps<R>, b: LinesProps<R>): boolean {
  if (a.sentences !== b.sentences || a.translations !== b.translations || a.Side !== b.Side || a.from !== b.from || a.to !== b.to) return false;
  if (a.rows === b.rows && a.current === b.current) return true;
  for (let i = a.from; i < a.to; i++) {
    const { idx } = a.sentences[i];
    if (a.rows?.get(idx) !== b.rows?.get(idx) || holds(a.current, idx) !== holds(b.current, idx)) return false;
  }
  return true;
}

export const Lines = memo(Run, unchanged) as typeof Run;
