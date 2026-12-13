import type { Hit, SearchResult } from "../../api";
import { InsertButton } from "../../components/global/excerpts";
import { lineText, markTerms, SourceName, splitHit } from "../../components/results/Kwic";
import { CROSS_SENTENCE_OFF, hitExcerpt, sentenceNumbers } from "../search/ContextInspector";
import { searchRef } from "../search/definition";

/**
 * The examples of a statistics row (contracts/p16.md 4.4): number, left context, hit, right context, source, and the
 * translation on a line below in a parallel corpus. A row opens nothing: its text can be copied, or the sentence inserted; the
 * name of the document leads to it.
 */
export function ExampleTable({ page, terms, parallel, to }: { page: SearchResult; terms: string[]; parallel: boolean; to?: (h: Hit) => string }) {
  const hits = page.items;
  return (
    <table className="tbl kwic ex-tbl">
      <colgroup>
        <col className="ex-no" />
        <col />
        <col style={{ width: hitWidth(hits) }} />
        <col />
        <col className="ex-src" />
        <col className="ex-ins" />
      </colgroup>
      <thead>
        <tr>
          <th />
          <th className="r">左语境</th>
          <th className="c">命中</th>
          <th>右语境</th>
          <th>出处</th>
          <th />
        </tr>
      </thead>
      {hits.map((h, i) => {
        const { hit, right } = shownHit(h);
        const place = `句 ${sentenceNumbers(h)}`;
        return (
          <tbody key={h.hit_id}>
            <tr>
              <td className="no num">{i + 1}</td>
              <td className="lc">
                <div className="lcw">
                  <span>{markTerms(h.left, terms, lineText)}</span>
                </div>
              </td>
              <td className="kw">{lineText(hit)}</td>
              <td className="rc">
                <div className="rt">{markTerms(right, terms, lineText)}</div>
              </td>
              <td className="src" title={`${h.document_title} · ${place}`}>
                <span className="src-line">
                  <SourceName to={to?.(h)}>{h.document_title}</SourceName>
                  <span className="loc">{place}</span>
                </span>
              </td>
              <td className="ins">
                <InsertButton input={hitExcerpt(h, searchRef(page))} off={h.cross_sentence ? CROSS_SENTENCE_OFF : null} />
              </td>
            </tr>
            {parallel && (
              <tr className="ex-al">
                <td />
                <td colSpan={5} title={h.aligned.map((a) => a.text).join(" ") || undefined}>
                  {h.aligned.length ? h.aligned.map((a) => a.text).join(" ") : "无对齐译文"}
                </td>
              </tr>
            )}
          </tbody>
        );
      })}
    </table>
  );
}

const shownHit = (h: Hit) => splitHit({ left: h.left, match: h.match, right: h.right, span: [h.start_cp, h.end_cp], textMap: h.text_map });

/** Wide enough for the longest hit, up to a third of a narrow card. */
const hitWidth = (hits: Hit[]) => Math.min(150, Math.max(50, ...hits.map((h) => 12 + [...shownHit(h).hit].reduce((w, ch) => w + (/[\u2e80-\uffff]/.test(ch) ? 13.5 : /\p{Lu}/u.test(ch) ? 10 : 7.8), 0))));
