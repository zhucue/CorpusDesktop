import { useContext } from "react";
import { Link } from "react-router";
import { Empty } from "../components/common";
import { Card, ResultContext, RowLink, type RowSearch, useNoLinkTip, useOpenRow } from "../components/results/cards";
import { Icon } from "../components/Icon";
import { fmt, fmtFixed } from "../lib/format";

type Aligned = { op: "+" | "-"; query: string };

export function StatFoot({ statId }: { statId: string }) {
  const { projectId } = useContext(ResultContext);
  return (
    <Link className="btn xs" to={`/p/${projectId}/stats?stat=${encodeURIComponent(statId)}`}>
      <Icon name="external" size={14} />
      在统计中打开
    </Link>
  );
}

const BY_LABELS: Record<string, string> = { word: "词形", lemma: "词元", pos: "词性", left1: "左一词", right1: "右一词" };
const byLabel = (by: string) => BY_LABELS[by] ?? (by.startsWith("meta:") ? by.slice(5) : by);

/* ---------- BreakdownTable ---------- */
export interface BreakdownTableProps {
  stat_id: string;
  query: string;
  by: string;
  rows: ({ item: string; hits: number; pct: number; per_million: number } & RowSearch)[];
}

export function BreakdownTableCard(p: BreakdownTableProps) {
  const open = useOpenRow();
  const rows = p.rows ?? [];
  const noLink = useNoLinkTip(p.stat_id, rows);
  return (
    <Card component="BreakdownTable" icon="listordered" title="命中分解" meta={`${p.query} · 按${byLabel(p.by)}`} right={`${fmt(rows.length)} 项`} foot={<StatFoot statId={p.stat_id} />}>
      <div className="ou-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {rows.length === 0 ? (
          <Empty icon="barchart" text="无结果" />
        ) : (
          <table className="tbl mid">
            <thead>
              <tr>
                <th>{byLabel(p.by)}</th>
                <th className="r">命中</th>
                <th className="r">占比 %</th>
                <th className="r">每百万词</th>
                <th />
              </tr>
            </thead>
            <tbody className="stagger">
              {rows.map((r, i) => (
                <tr key={i} style={{ ["--i" as string]: i }}>
                  <td style={{ fontWeight: 500 }}>{r.item}</td>
                  <td className="r num">{fmt(r.hits)}</td>
                  <td className="r num">{fmtFixed(r.pct, 3)}</td>
                  <td className="r num">{fmtFixed(r.per_million, 3)}</td>
                  <td className="r">
                    <RowLink row={r} tip={noLink(r.item)} onOpen={() => open(r)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

/* ---------- TranslationTable ---------- */
export interface TranslationTableProps {
  stat_id: string;
  query: string;
  measure: string;
  rows: ({ item: string; cooc: number; pct: number; score: number; search_aligned?: Aligned } & RowSearch)[];
}

/** A translation row opens the search page with its search_query plus search_aligned; a row without both has no 例句 link. */
export function TranslationTableCard(p: TranslationTableProps) {
  const open = useOpenRow();
  const rows = p.rows ?? [];
  const noLink = useNoLinkTip(p.stat_id, rows);
  const measure = p.measure === "ll" ? "LL" : "Dice";
  return (
    <Card component="TranslationTable" icon="languages" title="译法" meta={p.query} right={`${fmt(rows.length)} 项`} foot={<StatFoot statId={p.stat_id} />}>
      <div className="ou-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {rows.length === 0 ? (
          <Empty icon="barchart" text="无结果" />
        ) : (
          <table className="tbl mid">
            <thead>
              <tr>
                <th>译文词</th>
                <th className="r">共现句</th>
                <th className="r">占命中句 %</th>
                <th className="r">{measure}</th>
                <th />
              </tr>
            </thead>
            <tbody className="stagger">
              {rows.map((r, i) => (
                <tr key={i} style={{ ["--i" as string]: i }}>
                  <td style={{ fontWeight: 500 }}>{r.item}</td>
                  <td className="r num">{fmt(r.cooc)}</td>
                  <td className="r num">{fmtFixed(r.pct, 2)}</td>
                  <td className="r num" style={{ color: "var(--accent)", fontWeight: 600 }}>
                    {fmtFixed(r.score, 2)}
                  </td>
                  <td className="r">
                    <RowLink
                      row={{ ...r, search_query: r.search_aligned?.query ? r.search_query : null }}
                      tip={noLink(r.item)}
                      onOpen={() => open(r, { aligned: r.search_aligned })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}
