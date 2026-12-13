import type { TableContent } from "../../api";
import { cellText, headText, type CellSource } from "./cell";
import "./excerpts.css";

/** The columns of a table of hits that share its width and wrap; the others are as wide as what they hold. */
const PASSAGES = ["left", "right", "aligned"];

/** The source of a hit in one line: a long title is cut, 句 n stays. */
function Source({ text }: { text: string }) {
  const at = text.lastIndexOf(" · ");
  return (
    <span className="three-src" title={text}>
      <span>{at < 0 ? text : text.slice(0, at)}</span>
      {at >= 0 && <span>{text.slice(at)}</span>}
    </span>
  );
}

/** A table as in a paper: three lines, numbers to the right, as the Word export writes it. `rows`: how many to show. */
export function ThreeLines({ content, source, rows, lead }: { content: TableContent; source: CellSource; rows?: number; /** A cell before each row: the checkbox of 自选. */ lead?: (i: number) => React.ReactNode }) {
  const { columns } = content;
  // only the tables of hits have 命中
  const hits = columns.some((c) => c.key === "match");
  const passages = hits ? columns.filter((c) => PASSAGES.includes(c.key)).length : 0;
  const cell = (c: TableContent["columns"][number], text: string) => (!hits ? text : c.key === "match" ? <span className="three-hit">{text}</span> : c.key === "source" ? <Source text={text} /> : text);
  return (
    <div className="three-box">
      <table className={`three ${passages ? "hits" : ""}`}>
        <thead>
          <tr>
            {lead && <th className="lead" />}
            {columns.map((c) => (
              <th key={c.key} style={passages && PASSAGES.includes(c.key) ? { width: `${100 / passages}%` } : undefined}>
                {headText(c, source)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {content.rows.slice(0, rows).map((r, i) => (
            <tr key={i}>
              {lead && <td className="lead">{lead(i)}</td>}
              {columns.map((c, j) => (
                <td key={c.key} className={c.key === "match" ? "mid" : c.key === "left" ? "end pass" : c.type === "number" ? "end" : PASSAGES.includes(c.key) && hits ? "pass" : undefined}>
                  {cell(c, cellText(c, r[j], source))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
