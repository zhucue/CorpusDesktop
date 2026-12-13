import { Link, type To } from "react-router";
import type { Hit, SearchDefinition, SearchOrder, StatResult, StatRow } from "../../api";
import { ClipText, Empty, ErrorAlert, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { Chain } from "../../components/results/Chain";
import { conditionTerms } from "../../components/results/Kwic";
import { fmt, fmtFixed, fmtPct } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { useEndDemo } from "../demo/demo";
import type { SearchCounts } from "../search/countPoll";
import { useOpenSearch } from "../search/links";
import { columnTip, fmtStat, num, rowLabel } from "../stats/columns";
import { Plot } from "../stats/DocumentTable";
import { ExampleTable } from "../stats/ExampleTable";
import type { useExamples } from "../stats/examples";
import { columnLabel } from "../stats/StatTable";
import type { ToolState } from "./useWord";

/** A card: what it shows, the parameters it was computed with (null: not here yet), and its tool. */
export function Card({ name, title, params, open, children }: { name: string; title: string; params?: string | null; open?: { to: To; state?: unknown; text: string }; children: React.ReactNode }) {
  return (
    <section className={`card wd-card wd-${name}`} aria-label={title}>
      <div className="wd-head">
        <h2>{title}</h2>
        {params !== undefined && <span className="wd-params">{params === null ? <span className="skel" /> : <ClipText>{params}</ClipText>}</span>}
        {open && (
          <Link className="wd-open" to={open.to} state={open.state}>
            {open.text}
            <Icon name="right" size={12} />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/** As many lines as the rows to come, so that the card keeps its height; above them where the job stands. */
function Waiting({ rows, job }: { rows: number; job?: ToolState["job"] }) {
  const { done, total } = job?.progress ?? { done: 0, total: null };
  return (
    <div aria-busy>
      <div className="wd-state tnum">
        <JobWait job={job}>{job?.state === "running" && `计算中${total ? ` · ${fmt(done)} / ${fmt(total)}` : ""}`}</JobWait>
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div className="wd-line" key={i}>
          <span className="skel" />
        </div>
      ))}
    </div>
  );
}

/** A statistic once it is there; until then, or without it, where it stands. */
export function ToolBody({ tool, rows, onRetry, children }: { tool: ToolState; rows: number; onRetry: () => void; children: (stat: StatResult) => React.ReactNode }) {
  const retry = (
    <button className="btn xs" type="button" onClick={onRetry}>
      重试
    </button>
  );
  if (tool.error) return <Failed error={tool.error}>{retry}</Failed>;
  if (tool.failed)
    return (
      <Empty icon="ban" text="已取消">
        {retry}
      </Empty>
    );
  return tool.stat ? children(tool.stat) : <Waiting rows={rows} job={tool.job} />;
}

export function Failed({ error, children }: { error: unknown; children: React.ReactNode }) {
  return (
    <div className="wd-failed">
      <ErrorAlert error={error}>{children}</ErrorAlert>
    </div>
  );
}

/** Where a demo visitor would have the statistics. */
export function LoginToCompute() {
  const login = useEndDemo();
  return (
    <Empty icon="sigma" text="登录后可计算">
      <button className="btn s" type="button" onClick={() => void login()}>
        登录
      </button>
    </Empty>
  );
}

/** A number of the first card with its unit, its name under it. */
function Figure({ label, unit, tip, children }: { label: string; unit?: string; tip?: string; children: React.ReactNode }) {
  return (
    <div className="wd-fig">
      <span>
        <Tip title={tip}>
          <b>{children}</b>
        </Tip>
        {unit && <span className="unit">{unit}</span>}
      </span>
      <span className="lb">{label}</span>
    </div>
  );
}

/** 命中, 每百万词 and 文档 of the word; `about`: the conditions they all have. The hits are there before the rest, and a
 * demo visitor has them alone. */
export function Figures({ definition, counts, stat, demo, about, onHits }: { definition?: SearchDefinition; counts: SearchCounts | null; stat?: StatResult; demo: boolean; about: string; onHits: (d: SearchDefinition) => void }) {
  const t = stat?.totals;
  const hits = counts?.complete ? counts.hits : t?.hits;
  return (
    <div className="wd-figs">
      <Figure label="命中" unit={hits == null ? undefined : "次"} tip={hits == null ? undefined : `${about} · 命中 ${fmt(hits)} 次`}>
        {definition && hits != null ? (
          <button className="numlink" type="button" onClick={() => onHits(definition)}>
            {fmt(hits)}
          </button>
        ) : definition && !counts?.failed ? (
          <span className="wait">计数中</span>
        ) : definition ? (
          "—"
        ) : (
          <span className="skel" />
        )}
      </Figure>
      {t ? (
        <>
          <Figure label="每百万词" tip={`${about} · 命中 ${fmt(t.hits)} / 总词数 ${fmt(t.tokens)} × 1,000,000`}>
            {fmtFixed(t.per_million, 2)}
          </Figure>
          <Figure label={`文档 · ${fmtPct((t.documents_hit ?? 0) / (t.documents || 1), 1)}`} unit={`/ ${fmt(t.documents)} 篇`} tip={`${about} · 有命中的文档 ${fmt(t.documents_hit)} / 全部文档 ${fmt(t.documents)} × 100%`}>
            {fmt(t.documents_hit)}
          </Figure>
        </>
      ) : (
        !demo &&
        ["每百万词", "文档"].map((label) => (
          <Figure key={label} label={label}>
            <span className="skel" />
          </Figure>
        ))
      )}
    </div>
  );
}

/** The documents the word is most evenly used in, as 每篇文档 of 分布 begins. */
export function Documents({ stat, projectId, about }: { stat: StatResult; projectId: string; about: string }) {
  const open = useOpenSearch(projectId);
  return (
    <div className="wd-list wd-docs" data-full={stat.rows.length >= 5 || undefined}>
      <table className="tbl mid wd-tbl">
        <thead>
          <tr>
            <th>文档</th>
            <th className="r">命中</th>
            <th>篇内分布</th>
          </tr>
        </thead>
        <tbody>
          {stat.rows.slice(0, 5).map((row) => {
            const name = rowLabel(stat, row);
            return (
              <tr key={row.key}>
                <td>
                  <span className="wd-doc" title={name}>
                    {name}
                  </span>
                </td>
                <td className="r num">
                  <Tip title={`${about} · ${name} · 命中 ${fmt(num(row.values.hits))} 次，全文 ${fmt(num(row.values.tokens))} 词`}>
                    <button className="numlink" type="button" onClick={() => row.search && open(row.search)}>
                      {fmt(num(row.values.hits))}
                    </button>
                  </Tip>
                </td>
                <td>
                  <Plot cells={row.plot ?? []} segments={row.values.segments} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The first ten rows of a list as its tool has them. */
export function TopRows({ stat, projectId, keys, tip }: { stat: StatResult; projectId: string; keys: string[]; tip: (row: StatRow, key: string) => string }) {
  const open = useOpenSearch(projectId);
  const [name, ...numbers] = keys.map((k) => stat.columns.find((c) => c.key === k)!);
  const rows = stat.rows.slice(0, 10);
  return (
    <div className="wd-list" data-full={rows.length === 10 || undefined}>
      <table className="tbl mid wd-tbl">
        <thead>
          <tr>
            <th>{columnLabel(stat, name)}</th>
            {numbers.map((c) => {
              const formula = columnTip(stat, c);
              return (
                <th className={`r n-${c.key}`} key={c.key}>
                  <Tip title={formula}>
                    <span className={formula && "col-tip"}>{columnLabel(stat, c)}</span>
                  </Tip>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td className="wd-name">
                <ClipText>{rowLabel(stat, row)}</ClipText>
              </td>
              {numbers.map((c, at) => {
                const text = fmtStat(c.key, row.values[c.key], stat);
                const { search } = row;
                return (
                  <td className="r num" key={c.key}>
                    <Tip title={tip(row, c.key)}>
                      {at === 0 && search ? (
                        <button className="numlink" type="button" onClick={() => open(search)}>
                          {text}
                        </button>
                      ) : (
                        <span>{text}</span>
                      )}
                    </Tip>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The first examples in the order chosen, with the chain of 2.6 above them. */
export function Examples({ word, examples, parallel, order, onOrder, to }: { word: string; examples: ReturnType<typeof useExamples>; parallel: boolean; order: SearchOrder; onOrder: (next: SearchOrder) => void; to?: (hit: Hit) => string }) {
  const { page, error, retry } = examples;
  return (
    <>
      <Chain search={{ query: word }} order={order} onOrder={onOrder} />
      {error ? (
        <Failed error={error}>
          <button className="btn xs" type="button" onClick={retry}>
            重试
          </button>
        </Failed>
      ) : (
        <div className="wd-exs" data-pairs={parallel || undefined}>
          {page ? <ExampleTable page={page} terms={conditionTerms(page.parse.conditions, page.definition.collocate)} parallel={parallel} to={to} /> : <Waiting rows={10} />}
        </div>
      )}
    </>
  );
}

/** Without a hit: the searches that find some, as 检索 offers them. */
export function OtherSearches({ page, counts, onOpen }: { page: NonNullable<ReturnType<typeof useExamples>["page"]>; counts: SearchCounts; onOpen: (d: SearchDefinition) => void }) {
  const other = page.other_script;
  return (
    <>
      {!!counts.substring_hits && (
        <div className="alert info" role="status">
          <Icon name="info" size={14} />
          <span className="grow">
            按字符匹配有 <span className="num">{fmt(counts.substring_hits)}</span> 处
          </span>
          <button className="btn xs" type="button" onClick={() => onOpen({ ...page.definition, match: "substring" })}>
            改为按字符匹配
          </button>
        </div>
      )}
      {other && (
        <div className="alert info" role="status">
          <Icon name="info" size={14} />
          <span className="grow">
            「{other.query}」另有 <span className="num">{fmt(other.hits)}</span> 条
          </span>
          <button className="btn xs" type="button" onClick={() => onOpen({ ...page.definition, script_variants: true })}>
            打开简繁通查
          </button>
        </div>
      )}
    </>
  );
}
