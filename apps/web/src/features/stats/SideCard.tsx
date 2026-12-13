import { Select } from "antd";
import type { SearchOrder, StatMethod } from "../../api";
import { ClipText, Empty, ErrorAlert } from "../../components/common";
import { Icon } from "../../components/Icon";
import { Chain } from "../../components/results/Chain";
import { conditionTerms } from "../../components/results/Kwic";
import { hitPlace, routes } from "../../components/shell/routes";
import { describeScope, useCorpora, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { useOpenSearch } from "../search/links";
import { ExampleTable } from "./ExampleTable";
import { type RowExamples, useExamples } from "./examples";
import { NO_SEARCH } from "./measures";
import { ScrollBox, type Scrolled } from "./ScrollBox";

/** 图 / 例句 at the head of the card beside the table; a method without a chart has the words 例句 alone. */
export type Side = "chart" | "examples";
function SideSwitch({ side, onSide }: { side: Side; onSide: (s: Side) => void }) {
  return (
    <div className="seg-mini beside-seg" role="tablist" aria-label="图或例句">
      <button type="button" role="tab" aria-selected={side === "chart"} onClick={() => onSide("chart")}>
        图
      </button>
      <button type="button" role="tab" aria-selected={side === "examples"} onClick={() => onSide("examples")}>
        例句
      </button>
    </div>
  );
}

/**
 * The card beside the result table (contracts/p16.md 4.4): the chart, or the first examples of the chosen row. They are
 * read when they show. The chart stays in place under them, for 导出图表.
 */
export function SideCard({
  projectId,
  method,
  side,
  onSide,
  row,
  choice,
  onChoice,
  order,
  onOrder,
  scrolled,
  chart,
  onClose,
}: {
  projectId: string;
  method: StatMethod;
  side: Side;
  onSide: (s: Side) => void;
  /** the chosen row, null for none */
  row: RowExamples | null;
  /** which of the row's searches */
  choice: number;
  onChoice: (i: number) => void;
  /** of the examples, whatever row is chosen */
  order: SearchOrder;
  onOrder: (next: SearchOrder) => void;
  scrolled: Scrolled;
  /** null: the method has no chart, and the card closes */
  chart: { title: React.ReactNode; extra?: React.ReactNode; body: React.ReactNode } | null;
  onClose: () => void;
}) {
  const open = useOpenSearch(projectId);
  const examples = side === "examples";
  const picked = row?.searches[choice] ?? row?.searches[0];
  const search = picked?.search ?? null;
  const { page, counts, loading, error, retry } = useExamples(examples ? search : null, order);
  const found = !search ? null : counts?.complete ? (method === "translations" ? `${fmt(counts.sentences)} 句` : `${fmt(counts.hits)} 次`) : !error && "计算中";
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subs = useSubcorpora(projectId).data?.items ?? [];
  const corpus = describeScope(search?.scope, corpora, subs).corpus;
  const parallel = !!corpus?.parallel;
  const terms = conditionTerms(page?.parse.conditions, page?.definition.collocate);

  return (
    <section className="card beside-card" aria-label={examples ? "例句" : "图"}>
      <div className="card-head beside-head">
        {chart ? <SideSwitch side={side} onSide={onSide} /> : <h2>例句</h2>}
        {examples ? (
          row && (
            <>
              <span className="beside-title">
                <ClipText>{row.label}</ClipText>
                {found && <span className="beside-count num-text"> · {found}</span>}
              </span>
              {row.searches.length > 1 && (
                <Select
                  size="small"
                  aria-label="例句取自"
                  className="beside-pick"
                  popupMatchSelectWidth={false}
                  value={row.searches.indexOf(picked!)}
                  onChange={onChoice}
                  options={row.searches.map((s, i) => ({ value: i, label: s.label }))}
                />
              )}
            </>
          )
        ) : (
          <span className="beside-title">{chart?.title}</span>
        )}
        <div className="grow" />
        {!examples && chart?.extra}
        {!chart && (
          <button className="btn ghost icon" type="button" aria-label="关闭例句" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {examples && search && <Chain search={search} order={order} onOrder={onOrder} />}
      <div className="beside-body">
        {chart && (
          <div className="beside-chart" data-off={examples || undefined} aria-hidden={examples || undefined}>
            {chart.body}
          </div>
        )}
        {examples &&
          (!row ? (
            <Empty icon="quote" text="点表中的一行看例句" />
          ) : !search ? (
            <Empty icon="searchx" text={NO_SEARCH} />
          ) : error ? (
            <div className="card-pad">
              <ErrorAlert error={error}>
                <button className="btn xs" type="button" onClick={retry}>
                  重试
                </button>
              </ErrorAlert>
            </div>
          ) : loading || !page ? (
            <div className="ex-skel" aria-busy>
              {Array.from({ length: 10 }, (_, i) => (
                <span key={i} className="skel" />
              ))}
            </div>
          ) : page.items.length === 0 ? (
            <Empty icon="searchx" text="没有命中" />
          ) : (
            <ScrollBox key={`${row.key}-${choice}`} className="ex-scroll" name="examples" scrolled={scrolled}>
              <ExampleTable page={page} terms={terms} parallel={parallel} to={corpus ? (h) => routes.document(projectId, corpus.id, h.document_id, hitPlace(h)) : undefined} />
            </ScrollBox>
          ))}
      </div>
      {examples && search && (
        <div className="beside-foot">
          <button className="btn s ghost" type="button" onClick={() => open(search, order)}>
            <Icon name="external" size={14} />
            在检索中打开
          </button>
        </div>
      )}
    </section>
  );
}
