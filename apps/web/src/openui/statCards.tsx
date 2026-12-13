import { useContext } from "react";
import { Link } from "react-router";
import { Empty } from "../components/common";
import { Card, ResultContext, type RowKey, RowLink, useOpenRow, useRowInsert } from "../components/results/cards";
import { Icon } from "../components/Icon";
import type { StatResult, StoplistSnapshot } from "../api";
import { useConditionText } from "../features/search/definition";
import { statSearch } from "../features/stats/conditions";
import { TRANSLATIONS_NOTE } from "../features/stats/measures";
import { useStatResult } from "../features/stats/useStatJob";
import { fmt, fmtFixed } from "../lib/format";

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
/** 词形, 左一词, or the metadata field a breakdown is by. */
export const byLabel = (by: string) => BY_LABELS[by] ?? (by.startsWith("meta:") ? by.slice(5) : by);

/* ---------- BreakdownTable ---------- */
export interface BreakdownTableProps {
  stat_id: string;
  query: string;
  by: string;
  rows: ({ item: string; hits: number; pct: number; per_million: number } & RowKey)[];
}

/** The query a card's result counted; the one written on the card until the result is here. */
const queryOf = (stat: StatResult | undefined, written: string) => (stat && statSearch(stat)?.query) ?? written;

/** The conditions of the search a card's result counted. */
function Conditions({ stat }: { stat: StatResult | undefined }) {
  const { projectId } = useContext(ResultContext);
  const search = stat && statSearch(stat);
  const text = useConditionText(projectId, [search]);
  return search && text(search) ? <span className="ou-cond"> · {text(search)}</span> : null;
}

export function BreakdownTableCard(p: BreakdownTableProps) {
  const open = useOpenRow(p.stat_id);
  const insert = useRowInsert(p.stat_id);
  const rows = p.rows ?? [];
  const stat = useStatResult(p.stat_id).data;
  return (
    <Card
      component="BreakdownTable"
      icon="listordered"
      title="命中分解"
      meta={
        <>
          {queryOf(stat, p.query)} · 按{byLabel(p.by)}
          <Conditions stat={stat} />
        </>
      }
      right={`${fmt(rows.length)} 项`}
      foot={<StatFoot statId={p.stat_id} />}
    >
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
                  <td className="r acts">
                    <RowLink row={r} open={open} />
                    {insert(r, r.item)}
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
  rows: ({ item: string; cooc: number; pct: number; score: number } & RowKey)[];
}

export function TranslationTableCard(p: TranslationTableProps) {
  const open = useOpenRow(p.stat_id);
  const insert = useRowInsert(p.stat_id);
  const rows = p.rows ?? [];
  const measure = p.measure === "ll" ? "LL" : "Dice";
  const stat = useStatResult(p.stat_id).data;
  const stoplist = stat?.params.stoplist as StoplistSnapshot | null | undefined;
  return (
    <Card
      component="TranslationTable"
      icon="languages"
      title="候选译法"
      meta={
        <>
          {queryOf(stat, p.query)}
          <Conditions stat={stat} />
          {stoplist && <span className="ou-cond"> · 停用词表「{stoplist.name}」隐藏 {fmt(stat?.totals.hidden ?? 0)} 项</span>}
        </>
      }
      right={`${fmt(rows.length)} 项`}
      foot={<StatFoot statId={p.stat_id} />}
    >
      {rows.length > 0 && <p className="ou-caveat">{TRANSLATIONS_NOTE}</p>}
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
                  <td className="r num">{fmtFixed(r.pct, 3)}</td>
                  <td className="r num" style={{ color: "var(--accent)", fontWeight: 600 }}>
                    {fmtFixed(r.score, 3)}
                  </td>
                  <td className="r acts">
                    <RowLink row={r} open={open} />
                    {insert(r, r.item)}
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
