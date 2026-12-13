import type { DocSentence } from "../../api";
import { boundaryToCp, normalizeSelection } from "../annot/spans";

/** The sentence line that holds a node, and its number. */
export const lineOf = (node: Node | null): HTMLElement | null => (node instanceof Element ? node : (node?.parentElement ?? null))?.closest<HTMLElement>("[data-line]") ?? null;
export const lineNumber = (line: HTMLElement) => Number(line.dataset.line);

/** Part of a document in code points, and where it stands on the screen: its last line, and the top of its first. */
export interface TextSelection {
  start: number;
  end: number;
  rect: DOMRect;
  top: number;
}

/** One end of a selection → code point of the document. Ends beside the text of a sentence (its number, its translation)
 * snap to the start or end of that text; ends outside the lines to the line that follows, or to the end. */
function positionOf(root: HTMLElement, sentences: DocSentence[], node: Node, offset: number): number {
  const at = (line: HTMLElement) => sentences[lineNumber(line) - sentences[0].idx];
  const line = lineOf(node);
  if (line && root.contains(line)) {
    const text = line.querySelector("[data-text]")!;
    if (text.contains(node)) return boundaryToCp(text, node, offset) ?? at(line).end_cp;
    const before = node === line ? offset <= [...line.childNodes].indexOf(text as ChildNode) : !!(text.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
    return before ? at(line).start_cp : at(line).end_cp;
  }
  const point = document.createRange();
  point.setStart(node, offset);
  const lines = [...root.querySelectorAll<HTMLElement>("[data-line]")];
  let [lo, hi] = [0, lines.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (point.comparePoint(lines[mid], 0) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo < lines.length ? at(lines[lo]).start_cp : sentences[sentences.length - 1].end_cp;
}

/**
 * What is selected in the text, without spaces at either end and with combining characters whole; also across sentences.
 * Null when nothing is left.
 */
export function readSelection(root: HTMLElement, sentences: DocSentence[], range: Range): TextSelection | null {
  if (range.collapsed || !sentences.length) return null;
  const a = positionOf(root, sentences, range.startContainer, range.startOffset);
  const b = positionOf(root, sentences, range.endContainer, range.endOffset);
  // the sentences it runs over; each end is settled within its own
  const held = sentences.filter((s) => s.start_cp < b && s.end_cp > a);
  const part = (s: DocSentence) => normalizeSelection(s.text, Math.max(a, s.start_cp) - s.start_cp, Math.min(b, s.end_cp) - s.start_cp);
  const first = held.find(part);
  const last = held.reverse().find(part);
  if (!first || !last) return null;
  // a selection that ends before the first character of a line has an empty box there
  const rects = [...range.getClientRects()].filter((r) => r.width > 0);
  const whole = range.getBoundingClientRect();
  return { start: first.start_cp + part(first)!.start, end: last.start_cp + part(last)!.end, rect: rects[rects.length - 1] ?? whole, top: whole.top };
}
