import { Component, useLayoutEffect, useRef, type RefObject } from "react";
import type { DocSentence } from "../../../api";
import type { ReadingHandle, ReadingSide } from "../../../components/reading";
import { fmt } from "../../../lib/format";
import type { Bar, CodingRow } from "./model";

/*
 * Beside the text: the tick of each sentence, and a column of bars for every label in use (contracts/p20.md 2.5). A bar
 * runs along the lines its span is on, which only the laid out text can tell: bars are drawn with their sentence and
 * put in place together afterwards, all at first and when the text changes its width, later those of changed sentences.
 */

/** A column of bars. */
export interface Strip {
  label: string;
  name: string;
  color: number;
  /** The name of its place in the style sheet: bars refer to it, so that they need not be drawn again when a column is added. */
  slot: string;
}

/** Above this number of labels the columns are narrow and have no names. */
export const NAMED = 8;
/** Between the top of a bar and the line it is on. */
const INSET = 5;

export const StripHead = ({ strips }: { strips: Strip[] }) => (
  <div className="cd-strips-head" aria-hidden>
    <div>
      {strips.map((s) => (
        <span key={s.label} data-c={s.color} data-hint={s.name}>
          {strips.length <= NAMED && <em>{[...s.name].slice(0, 4).join("")}</em>}
          <i />
        </span>
      ))}
    </div>
  </div>
);

const Bars = ({ bars, slot }: { bars: Bar[]; slot: (label: string) => string }) =>
  bars.map((b) => (
    <b
      key={b.id}
      className={`cd-bar${b.suggested ? " sg" : ""}${b.before ? " bf" : ""}${b.after ? " af" : ""}`}
      data-bar={b.id}
      data-label={b.label}
      data-c={b.color}
      style={{ right: `var(--${slot(b.label)}, 0)` }}
    />
  ));

export const tickText = (row: CodingRow | undefined) =>
  row?.failed ? "没有保存，点此重试" : row?.done ? "已完成" : row?.pending ? `采纳 ${fmt(row.pending)} 条建议并完成（Shift+Enter）` : "完成（Shift+Enter）";

/** What stands at the right of a sentence. Without the right to code there is no tick. */
export function sideOf(ticks: boolean, slot: (label: string) => string): ReadingSide<CodingRow> {
  return function Side({ sentence, row }: { sentence: DocSentence; row: CodingRow | undefined }) {
    return (
      <>
        {ticks && (
          <button type="button" className={`cd-tick${row?.done ? " on" : ""}${row?.failed ? " err" : ""}`} data-tick={sentence.idx} data-hint={tickText(row)} aria-pressed={!!row?.done} aria-label={`句 ${sentence.idx + 1}：${tickText(row)}`} tabIndex={-1} />
        )}
        {!!row?.bars.length && <Bars bars={row.bars} slot={slot} />}
      </>
    );
  };
}

/** Puts the bars of some lines where their spans are: everything is measured before anything is moved. */
function placeBars(lines: Iterable<HTMLElement>, leading: number) {
  const moves: [HTMLElement, number, number][] = [];
  for (const line of lines) {
    const bars = line.querySelectorAll<HTMLElement>("[data-bar]");
    if (!bars.length) continue;
    const top = line.getBoundingClientRect().top;
    const extent = new Map<string, [number, number]>();
    for (const part of line.querySelectorAll<HTMLElement>(".rd-m > [data-cp]")) {
      const boxes = part.getClientRects();
      if (!boxes.length) continue;
      const a = boxes[0];
      const b = boxes[boxes.length - 1];
      // the middle of a line of text stays where it is whatever room is kept above it
      const from = (a.top + a.bottom) / 2 - top;
      const to = (b.top + b.bottom) / 2 - top;
      for (let mark = part.parentElement; mark?.dataset.mark; mark = mark.parentElement) {
        const at = extent.get(mark.dataset.mark);
        if (at) extent.set(mark.dataset.mark, [Math.min(at[0], from), Math.max(at[1], to)]);
        else extent.set(mark.dataset.mark, [from, to]);
      }
    }
    for (const bar of bars) {
      const at = extent.get(bar.dataset.bar!);
      if (!at) continue;
      const from = at[0] - leading / 2 + (bar.classList.contains("bf") ? 0 : INSET);
      const to = at[1] + leading / 2 - (bar.classList.contains("af") ? 0 : INSET);
      moves.push([bar, from, to - from]);
    }
  }
  for (const [bar, top, height] of moves) {
    bar.style.top = `${top}px`;
    bar.style.height = `${height}px`;
  }
}

/** Keeps the bars in place: `segment` names the text on the page, `rows` what is marked in it. */
export function useBars(text: RefObject<ReadingHandle | null>, segment: string, rows: ReadonlyMap<number, CodingRow>) {
  const placed = useRef<{ segment: string; rows: ReadonlyMap<number, CodingRow> } | null>(null);
  const leadingOf = (scroller: HTMLElement) => parseFloat(getComputedStyle(scroller).getPropertyValue("--rd-leading")) || 32;
  useLayoutEffect(() => {
    const scroller = text.current?.scroller;
    if (!scroller) return;
    const before = placed.current?.segment === segment ? placed.current.rows : null;
    placed.current = { segment, rows };
    const changed: HTMLElement[] = [];
    if (!before) changed.push(...scroller.querySelectorAll<HTMLElement>("[data-line]"));
    else if (before !== rows)
      for (const [idx, row] of rows)
        if (row !== before.get(idx) && row.bars.length) {
          const line = scroller.querySelector<HTMLElement>(`[data-line="${idx}"]`);
          if (line) changed.push(line);
        }
    if (changed.length) placeBars(changed, leadingOf(scroller));
  }, [text, segment, rows]);
  useLayoutEffect(() => {
    const scroller = text.current?.scroller;
    const box = scroller?.querySelector<HTMLElement>(".rd-text");
    if (!scroller || !box || typeof ResizeObserver === "undefined") return;
    let width = box.clientWidth;
    let side = getComputedStyle(box).getPropertyValue("--rd-side");
    const again = () => {
      const now = getComputedStyle(box).getPropertyValue("--rd-side");
      if (box.clientWidth === width && now === side) return;
      width = box.clientWidth;
      side = now;
      placeBars(scroller.querySelectorAll<HTMLElement>("[data-line]"), leadingOf(scroller));
    };
    const ro = new ResizeObserver(again);
    ro.observe(box);
    return () => ro.disconnect();
  }, [text, segment]);
}

/** A column more or less changes the width of the text: the line being read stays where it is on the screen. */
export class KeepLine extends Component<{ text: RefObject<ReadingHandle | null>; of: unknown }> {
  getSnapshotBeforeUpdate(before: Readonly<{ of: unknown }>): { line: number; top: number } | null {
    const at = before.of !== this.props.of ? this.props.text.current : null;
    const line = at?.inView();
    const el = line == null ? null : at!.scroller.querySelector(`[data-line="${line}"]`);
    return el ? { line: line!, top: el.getBoundingClientRect().top } : null;
  }
  componentDidUpdate(_: unknown, __: unknown, was: { line: number; top: number } | null) {
    const scroller = this.props.text.current?.scroller;
    const el = was && scroller?.querySelector(`[data-line="${was.line}"]`);
    if (el && scroller) scroller.scrollTop += el.getBoundingClientRect().top - was.top;
  }
  render() {
    return null;
  }
}
