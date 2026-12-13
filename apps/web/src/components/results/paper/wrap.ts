/** Characters of Chinese text, its full-width punctuation with them (for a pattern with the u flag). */
export const HAN_CHAR = "\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\ufe30-\\ufe4f\\uff00-\\uffef\\u{20000}-\\u{3ffff}";

/** What stays on one line: a Chinese character or a word, with the punctuation that opens and closes it. */
const PIECES = new RegExp(`\\s+|[（【《“‘]*(?:[${HAN_CHAR}]|[^\\s|${HAN_CHAR}]+\\|*)[，。、；：！？）】》”’,.;:!?%)\\]>]*|\\|+`, "gu");

/** The width of the longest word: lines of at least that cut none. */
export const longestWord = (s: string, widthOf: (word: string) => number) => Math.max(0, ...(s.match(PIECES) ?? []).map((p) => widthOf(p.trim())));

/** A text in lines of at most `max`, as `widthOf` measures them; a word longer than that is cut. */
export function wrap(s: string, max: number, widthOf: (line: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  const end = () => {
    if (line.trim()) lines.push(line.trim());
    line = "";
  };
  for (const piece of s.match(PIECES) ?? []) {
    if (widthOf(line + piece) <= max) {
      line += piece;
      continue;
    }
    end();
    for (const ch of piece.trim()) {
      if (widthOf(line + ch) > max) end();
      line += ch;
    }
  }
  end();
  return lines;
}
