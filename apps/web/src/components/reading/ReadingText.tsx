import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import type { DocSentence } from "../../api";
import { translationsOf } from "./data";
import { lineNumber, lineOf, readSelection, type TextSelection } from "./selection";
import { followTarget, intoView, lineAt, lineInView, type LineRange } from "./scroll";
import { Lines, type ReadingRow, type ReadingSide } from "./Sentence";
import "./reading.css";

export interface ReadingHandle {
  /** The box the text scrolls in. */
  scroller: HTMLElement;
  /** The sentence being read: the current one while it is in view, else the first that is. */
  inView: () => number | null;
  /** Brings a mark or a sentence into view: to the middle, or not at all while it can be seen. */
  reveal: (at: { mark: string } | { line: number }) => void;
}

/** Sentences passed over together while nothing of them changes. */
const RUN = 100;

export interface ReadingTextProps<R extends ReadingRow> {
  ref?: Ref<ReadingHandle>;
  /** One segment of a document (useSentences). Give another segment another `key`. */
  sentences: DocSentence[];
  language?: string;
  /** The sentences the text opens at, in the middle of the view; a new object goes there again. */
  target?: LineRange | null;
  /** Light blue: the sentences opened at, or the one clicked last. */
  current?: LineRange | null;
  onCurrent?: (idx: number) => void;
  /** Parallel text: the translation beside the sentences, or under each. */
  translation?: "beside" | "below";
  /** Stays at the top while the text scrolls: the names of the columns. */
  head?: ReactNode;
  /** After the last sentence. */
  foot?: ReactNode;

  /** Marks and whatever `Side` shows, by sentence number. Keep the objects of unchanged sentences. */
  rows?: ReadonlyMap<number, R>;
  Side?: ReadingSide<R>;
  /** Selecting text: called when the pointer is released. The selection stays on the page. */
  onSelectText?: (selection: TextSelection) => void;
  /** A click on a mark; of nested marks the inner one. */
  onMark?: (id: string, e: MouseEvent) => void;
  /** Drawn over the text, placed from its top left corner. */
  children?: ReactNode;
}

/**
 * The text of a document, a sentence a line (contracts/p20.md §2.2, §2.5). All sentences of the segment are in the page, so
 * that selecting, copying and Ctrl+F work as in any page; each is drawn again only when something of its own changes.
 */
export function ReadingText<R extends ReadingRow = ReadingRow>(props: ReadingTextProps<R>) {
  const { sentences, target, current, onCurrent, translation, rows, Side, onSelectText, onMark } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const translations = useMemo(() => (translation ? translationsOf(sentences) : null), [sentences, translation]);

  const at = useRef(current);
  at.current = current;
  useImperativeHandle(
    props.ref,
    () => ({
      scroller: scroller.current!,
      inView: () => lineInView(scroller.current!, text.current!, at.current),
      reveal: (to) => intoView(scroller.current!, text.current!, "line" in to ? lineAt(text.current!, to.line) : text.current!.querySelector(`[data-mark="${CSS.escape(to.mark)}"]`)),
    }),
    [],
  );
  const runs = useMemo(() => Array.from({ length: Math.ceil(sentences.length / RUN) }, (_, i) => i * RUN), [sentences]);

  useLayoutEffect(() => (target ? followTarget(scroller.current!, text.current!, target) : undefined), [target]);
  // Page Down, Space and the arrow keys scroll the text without a click into it
  useEffect(() => scroller.current!.focus({ preventScroll: true }), []);

  /* ---------- pointer: which text is being selected, what a click means ---------- */
  const latest = useRef({ sentences, onSelectText });
  latest.current = { sentences, onSelectText };
  const pressed = (e: PointerEvent) => {
    if (e.button !== 0 || !text.current) return;
    // a selection stays in the column it began in
    const column = (e.target as Element).closest(".rd-tgt") ? "tgt" : "src";
    text.current.dataset.select = column;
    if (column === "tgt" || !onSelectText) return;
    // also when the pointer is released outside the text, after scrolling it
    const released = () => {
      document.removeEventListener("pointercancel", cancelled);
      // a click on a selection takes it away only after this event
      setTimeout(() => {
        const s = document.getSelection();
        const { sentences, onSelectText } = latest.current;
        const found = text.current && s?.rangeCount ? readSelection(text.current, sentences, s.getRangeAt(0)) : null;
        if (found) onSelectText?.(found);
      });
    };
    const cancelled = () => document.removeEventListener("pointerup", released);
    document.addEventListener("pointerup", released, { once: true });
    document.addEventListener("pointercancel", cancelled, { once: true });
  };
  const clicked = (e: MouseEvent) => {
    const line = lineOf(e.target as Node);
    // the end of a selection is no click, nor is a press on a button or link in the line
    if (!line || !document.getSelection()?.isCollapsed || (e.target as Element).closest("button, a")) return;
    const mark = (e.target as Element).closest<HTMLElement>("[data-mark]")?.dataset.mark;
    if (mark && onMark) onMark(mark, e);
    else onCurrent?.(lineNumber(line));
  };

  return (
    <div className="rd" ref={scroller} tabIndex={0} role="region" aria-label="正文">
      {props.head}
      <div className={`rd-text${translation ? ` ${translation}` : ""}`} ref={text} lang={props.language} onPointerDown={pressed} onClick={clicked}>
        {runs.map((from) => (
          <Lines key={from} sentences={sentences} translations={translations} from={from} to={Math.min(from + RUN, sentences.length)} rows={rows} current={current} Side={Side} />
        ))}
        {props.children}
      </div>
      {props.foot}
    </div>
  );
}
