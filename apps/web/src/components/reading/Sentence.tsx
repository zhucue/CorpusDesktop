import { memo, type ComponentType, type ReactNode } from "react";
import type { AlignedSentence, DocSentence } from "../../api";
import { fmt } from "../../lib/format";
import { cpLength, cpToUtf16, segmentText, spanLevels } from "../annot/spans";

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
    let node: ReactNode = (
      <span key={part.start} data-cp={s.start_cp + part.start}>
        {s.text.slice(cpToUtf16(s.text, part.start), cpToUtf16(s.text, part.end))}
      </span>
    );
    for (const id of [...part.ids].reverse()) {
      const m = byId.get(id)!;
      node = (
        <span key={part.start} className={`rd-m${m.suggested ? " sg" : ""}${m.selected ? " on" : ""}`} data-mark={id} data-c={m.color} style={{ ["--lv" as string]: levels.get(id) }}>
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

export const Sentence = memo(Line) as typeof Line;
