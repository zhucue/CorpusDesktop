import type { TableContent } from "../../api";
import { cellText, headText, type CellSource } from "./cell";
import "./excerpts.css";

/** A table as in a paper: three lines, numbers to the right, as the Word export writes it. `rows`: how many to show. */
export function ThreeLines({ content, source, rows, lead }: { content: TableContent; source: CellSource; rows?: number; /** A cell before each row: the checkbox of 自选. */ lead?: (i: number) => React.ReactNode }) {
  const { columns } = content;
  return (
    <div className="three-box">
      <table className="three">
        <thead>
          <tr>
            {lead && <th className="lead" />}
            {columns.map((c) => (
              <th key={c.key}>{headText(c, source)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {content.rows.slice(0, rows).map((r, i) => (
            <tr key={i}>
              {lead && <td className="lead">{lead(i)}</td>}
              {columns.map((c, j) => (
                <td key={c.key} className={c.key === "match" ? "mid" : c.key === "left" || c.type === "number" ? "end" : undefined}>
                  {cellText(c, r[j], source)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
