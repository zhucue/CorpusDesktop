import { useMutation } from "@tanstack/react-query";
import { Checkbox, Input, Modal, Pagination } from "antd";
import { useState } from "react";
import { api, type Excerpt, type SearchRequest, type SearchResult, type SearchScope, type StatResult, type StatRow, type StatSearch, type TableContent } from "../../api";
import { useLayers } from "../../features/annotate/data";
import { sampleBase, type SampleSummary } from "../../features/annotate/spanData";
import { DemoGuard } from "../../features/demo/demo";
import { headText, type CellSource } from "../../features/excerpts/cell";
import { ThreeLines } from "../../features/excerpts/ThreeLines";
import { scopeText, searchRef, useDocumentTitles } from "../../features/search/definition";
import { effectLabel, statEffect } from "../../features/stats/measures";
import { methodLabels } from "../../features/stats/methodLabels";
import { STAT_PAGE_SIZE, useStatPage } from "../../features/stats/useStatJob";
import { describeScope, useCorpora, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { ErrorAlert, Skeleton, Tip } from "../common";
import { Icon } from "../Icon";
import { BarLabel } from "../shell/barLabel";
import { useExcerpts } from "./excerpts";
import { insertedColumns, say, searchTableTitle, useTableTitle } from "./tableTitle";
import "./insert.css";

/** What 插入表格 takes its rows from: the result as the page shows it. */
export type TableSource =
  | {
      /** Any page of the result. */
      stat: StatResult;
      /** Keys of the columns on the page, in its order; left out: insertedColumns. */
      columns?: string[];
      /** Every row in the order of the page, where the page puts them in order itself (每篇文档, 词汇画像, 近义词对比). */
      rows?: StatRow[];
      /** The page of the table on screen: 自选 starts there. */
      page?: number;
      /** With the words of the stoplist. */
      showHidden?: boolean;
    }
  | {
      /** The page of hits on screen, and the context and order it was asked for with. */
      result: SearchResult;
      request: Pick<SearchRequest, "context" | "sort" | "sort_mode" | "seed">;
    }
  | {
      /** The summary of a layer of 抽样编码. */
      layer: { id: string; name: string };
      summary: SampleSummary;
    };

/** The most rows of one table. */
const MOST = 50;

interface Row {
  key: string;
  values: Record<string, unknown>;
}
type Column = TableContent["columns"][number];

const contentOf = (columns: Column[], rows: Row[]): TableContent => ({ columns, rows: rows.map((r) => columns.map((c) => (r.values[c.key] ?? null) as TableContent["rows"][number][number])) });

/** 前 10 行, 前 20 行, 前 50 行: those there are rows for; 全部 n 行 where that is all of them. */
function rangesOf(total: number, first = "前"): [number, string][] {
  const steps = [10, 20, MOST].filter((n) => n < total);
  const list = steps.map((n, i): [number, string] => [n, `${i ? "前" : first} ${n} 行`]);
  return total <= MOST ? [...list, [total, `全部 ${fmt(total)} 行`]] : list;
}

/**
 * The dialog of 插入表格 (contracts/p17.md 2.3): title, columns, rows, the table as it will be, 插入. Without `rows` the
 * table is inserted whole.
 */
function TableDialog({
  name,
  line,
  cells,
  columns,
  shown,
  fixed,
  rows,
  whole,
  body,
  onClose,
}: {
  /** The suggested title. */
  name: string;
  /** The source under the table. */
  line: string;
  cells: CellSource;
  columns: Column[];
  /** Keys of the columns chosen at first. */
  shown: string[];
  /** The key of the column that stays: the words, the hits. */
  fixed?: string;
  rows?: {
    /** The first rows of the result; undefined while they load. */
    top: Row[] | undefined;
    ranges: [number, string][];
    /** The page 自选 chooses from, and the place of its first row in the result. */
    page: Row[] | undefined;
    from: number;
    pager?: React.ReactNode;
    error: unknown;
  };
  whole?: Row[];
  body: (title: string, columns: string[], keys: string[]) => object;
  onClose: () => void;
}) {
  const ex = useExcerpts()!;
  const [typed, setTyped] = useState<string | null>(null);
  const [cols, setCols] = useState<ReadonlySet<string>>(new Set(shown));
  const [range, setRange] = useState<number | "own">(rows?.ranges[0][0] ?? 0);
  // 自选: the rows chosen by their place in the result, kept while going through its pages
  const [own, setOwn] = useState<ReadonlyMap<string, number>>(new Map());
  const title = typed ?? name;
  const used = columns.filter((c) => cols.has(c.key));
  const choosing = range === "own";
  const visible = whole ?? (choosing ? rows!.page : rows!.top?.slice(0, range));
  const keys = choosing ? [...own].sort((a, b) => a[1] - b[1]).map(([k]) => k) : (visible ?? []).map((r) => r.key);

  const insert = useMutation({
    mutationFn: () => api.post<Excerpt & { existing: boolean }>(`/projects/${ex.projectId}/excerpts`, body(title.trim(), used.map((c) => c.key), keys)),
    onSuccess: ({ existing: _, ...item }) => {
      ex.inserted(item as Excerpt);
      onClose();
    },
  });

  const toggle = (row: Row, at: number) =>
    setOwn((old) => {
      const next = new Map(old);
      if (!next.delete(row.key)) next.set(row.key, at);
      return next;
    });
  return (
    <Modal
      title="插入表格"
      open
      centered
      width={720}
      rootClassName="modal-scroll"
      onCancel={onClose}
      onOk={() => insert.mutate()}
      okText="插入"
      cancelText="取消"
      okButtonProps={{ disabled: !title.trim() || !keys.length, loading: insert.isPending }}
      footer={(buttons) => (
        <div className="ins-foot">
          {choosing && (
            <span>
              已选 {own.size} 行{own.size >= MOST && `，最多 ${MOST} 行`}
            </span>
          )}
          {buttons}
        </div>
      )}
    >
      <div className="ins-form">
        <ErrorAlert error={insert.error} />
        <label htmlFor="ins-title">表题</label>
        <Input.TextArea id="ins-title" autoSize={{ maxRows: 4 }} maxLength={200} value={title} onChange={(e) => setTyped(e.target.value.replace(/\n/g, ""))} />
        {rows && (
          <>
            <span id="ins-cols">列</span>
            <div className="ins-cols" role="group" aria-labelledby="ins-cols">
              {columns.map((c) => (
                <Checkbox
                  key={c.key}
                  checked={cols.has(c.key)}
                  // the first column stays, and one more with it
                  disabled={c.key === fixed || (cols.has(c.key) && cols.size <= 2)}
                  onChange={(e) =>
                    setCols((old) => {
                      const next = new Set(old);
                      if (e.target.checked) next.add(c.key);
                      else next.delete(c.key);
                      return next;
                    })
                  }
                >
                  {headText(c, cells)}
                </Checkbox>
              ))}
            </div>
            <span>行</span>
            <div className="seg-mini" role="tablist" aria-label="行">
              {[...rows.ranges, ["own", "自选"] as const].map(([n, label]) => (
                <button key={n} type="button" role="tab" aria-selected={range === n} onClick={() => setRange(n)}>
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
        <span>预览</span>
        <div className="ins-preview" tabIndex={0} aria-label="预览">
          {rows?.error ? <ErrorAlert error={rows.error} /> : null}
          {visible ? (
            <ThreeLines
              content={contentOf(used, visible)}
              source={cells}
              lead={
                choosing
                  ? (i) => {
                      const on = own.has(visible[i].key);
                      const full = !on && own.size >= MOST;
                      return (
                        <Tip title={full ? `最多 ${MOST} 行` : null}>
                          <Checkbox checked={on} disabled={full} aria-label={`选择第 ${rows!.from + i + 1} 行`} onChange={() => toggle(visible[i], rows!.from + i)} />
                        </Tip>
                      );
                    }
                  : undefined
              }
            />
          ) : (
            !rows?.error && <Skeleton rows={4} />
          )}
          <p className="ins-line">{line}</p>
        </div>
        {choosing && rows?.pager}
      </div>
    </Modal>
  );
}

/** The source line of a statistic, as the server writes it (services/api/excerpts.py stat_source, stat_scope_text). */
function useStatLine(projectId: string, stat: StatResult): string {
  const p = stat.params as {
    window_left?: number;
    window_right?: number;
    scope?: SearchScope;
    search?: StatSearch;
    target?: SearchScope;
    reference?: { name: string; wordlist?: string } & SearchScope;
    items?: { search: StatSearch }[];
    item_scopes?: string[];
  };
  const { method, totals } = stat;
  const keywords = method === "keywords" && p.reference;
  const ranges: [SearchScope | undefined, string][] =
    method === "compare"
      ? p.items!.map((x, i) => [x.search.definition.scope, p.item_scopes![i]])
      : keywords
        ? [
            [p.target, stat.scope.name],
            [keywords.wordlist ? undefined : keywords, keywords.name],
          ]
        : [[p.search?.definition.scope ?? p.scope, stat.scope.name]];
  const documents = useDocumentTitles(projectId, ranges.map(([scope]) => scope));
  const names = ranges.map(([scope, name]) => scopeText(scope, name, documents));
  return [
    methodLabels[method],
    ...(method === "collocations" ? [`左 ${p.window_left} 右 ${p.window_right}`, `LL、${effectLabel(statEffect(stat))}`] : []),
    keywords ? `${names[0]}（${fmt(totals.target_tokens ?? 0)} 词）；参照：${names[1]}（${fmt(totals.ref_tokens ?? 0)} 词）` : [...new Set(names)].join("、"),
    ...(totals.tokens != null ? [`总词数 ${fmt(totals.tokens)}`] : []),
  ].join(" · ");
}

function StatDialog({ source, onClose }: { source: Extract<TableSource, { stat: StatResult }>; onClose: () => void }) {
  const { projectId } = useExcerpts()!;
  const { stat, rows: given, showHidden = false } = source;
  const [page, setPage] = useState(source.page ?? 1);
  // rows the page did not put in order itself come in its pages
  const paged = !given && !!stat.paging;
  const first = useStatPage(stat.id, 1, showHidden, paged);
  const current = useStatPage(stat.id, page, showHidden, paged);
  const all = given ?? stat.rows;
  const from = (page - 1) * STAT_PAGE_SIZE;
  const total = paged ? (first.data?.paging?.total ?? stat.paging!.total) : all.length;
  const name = useTableTitle(projectId, stat);
  const line = useStatLine(projectId, stat);
  // in the order of the page, what it does not show after it
  const shown = source.columns ?? insertedColumns(stat);
  const place = (key: string) => (shown.includes(key) ? shown.indexOf(key) : shown.length);
  return (
    <TableDialog
      name={name}
      line={line}
      cells={stat}
      columns={[...stat.columns].sort((a, b) => place(a.key) - place(b.key))}
      shown={shown}
      fixed={stat.columns.find((c) => c.key !== "rank")?.key}
      rows={{
        top: paged ? first.data?.rows : all,
        ranges: rangesOf(total),
        page: paged ? current.data?.rows : all.slice(from, from + STAT_PAGE_SIZE),
        from,
        pager: total > STAT_PAGE_SIZE && <Pagination size="small" align="end" current={page} pageSize={STAT_PAGE_SIZE} total={total} showSizeChanger={false} onChange={setPage} />,
        error: first.error ?? current.error,
      }}
      body={(title, columns, row_keys) => ({ kind: "table", stat_id: stat.id, row_keys, columns, title })}
      onClose={onClose}
    />
  );
}

const HIT_COLUMNS: Column[] = [
  { key: "n", label: "序号", type: "number" },
  { key: "left", label: "左文", type: "string" },
  { key: "match", label: "命中", type: "string" },
  { key: "right", label: "右文", type: "string" },
  { key: "source", label: "出处", type: "string" },
  { key: "aligned", label: "译文", type: "string" },
];

function HitsDialog({ source: { result, request }, onClose }: { source: Extract<TableSource, { result: SearchResult }>; onClose: () => void }) {
  const { projectId } = useExcerpts()!;
  const d = result.definition;
  const layers = useLayers(d.layers ? projectId : undefined).data;
  const documents = useDocumentTitles(projectId, [d.scope]);
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subcorpora = useSubcorpora(projectId).data?.items ?? [];
  const range = describeScope(d.scope, corpora, subcorpora);
  const columns = HIT_COLUMNS.filter((c) => c.key !== "aligned" || result.items.some((h) => h.aligned.length));
  const rows = result.items.map((h, i) => ({
    key: h.hit_id,
    values: {
      n: (result.page - 1) * result.page_size + i + 1,
      left: h.left,
      match: h.match,
      right: h.right,
      source: `${h.document_title} · 句 ${h.sentence_index + 1}`,
      aligned: h.aligned.map((a) => a.text).join("\n"),
    },
  }));
  return (
    <TableDialog
      name={searchTableTitle(result, { layers, documents })}
      line={`检索 · ${scopeText(d.scope, (range.subcorpus ?? range.corpus)?.name ?? "", documents)}`}
      cells={{}}
      columns={columns}
      shown={columns.map((c) => c.key)}
      fixed="match"
      rows={{ top: rows, ranges: rangesOf(rows.length, "本页前"), page: rows, from: 0, error: null }}
      body={(title, columns, hit_ids) => ({
        kind: "table",
        search: {
          ...searchRef(result),
          context: request.context,
          sort: request.sort,
          sort_mode: request.sort_mode,
          seed: request.sort === "random" ? (result.seed ?? request.seed) : undefined,
          page: result.page,
          page_size: result.page_size,
        },
        hit_ids,
        columns,
        title,
      })}
      onClose={onClose}
    />
  );
}

function SampleDialog({ source: { layer, summary }, onClose }: { source: Extract<TableSource, { summary: SampleSummary }>; onClose: () => void }) {
  const done = summary.sampled > 0 && summary.sampled === summary.reviewed;
  // as the server writes them (services/api/excerpts.py sample_table)
  const number = (key: string, label: string): Column => ({ key, label, type: "number" });
  const columns: Column[] = [
    { key: "name", label: "标签", type: "string" },
    number("count", "条数"),
    number("sample_pct", "占有效例句"),
    ...(!done
      ? []
      : summary.exhaustive
        ? [number("estimate", "全库条数")]
        : [
            number("ci_low", "占比 95% 区间下限"),
            number("ci_high", "占比 95% 区间上限"),
            number("estimate", "估计全库条数"),
            number("estimate_low", "条数 95% 区间下限"),
            number("estimate_high", "条数 95% 区间上限"),
          ]),
  ];
  return (
    <TableDialog
      name={`${say(layer.name, "的编码汇总")}（${summary.exhaustive ? "全部" : "抽样"} ${fmt(summary.sampled)} 条）`.slice(0, 200)}
      line={`抽样编码 · ${layer.name} · 占有效例句${sampleBase(summary)}`}
      cells={{ sample: {} }}
      columns={columns}
      shown={columns.map((c) => c.key)}
      whole={summary.labels.map((r) => ({ key: r.label, values: { ...r, sample_pct: r.pct } }))}
      body={(title) => ({ kind: "table", layer_id: layer.id, title })}
      onClose={onClose}
    />
  );
}

/** Whether there is a row to insert. */
function hasRows(source: TableSource): boolean {
  if ("stat" in source) return !source.stat.outdated && (source.rows ?? source.stat.rows).length > 0;
  if ("result" in source) return source.result.items.length > 0;
  return !source.summary.outdated && source.summary.labels.length > 0;
}

/** 插入表格: `source` null while there is nothing to insert, then no button; `off`: why it cannot be inserted now. */
export function InsertTable({ source, off, small }: { source: TableSource | null; off?: string | null; small?: boolean }) {
  const ex = useExcerpts();
  // the result as it was when the dialog opened: the page may go on to another one
  const [open, setOpen] = useState<TableSource | null>(null);
  if (!ex?.canAdd || !source || !hasRows(source)) return null;
  const close = () => setOpen(null);
  return (
    <>
      <DemoGuard action="excerpt">
        <BarLabel label="插入表格" tip={off}>
          <button className={`btn ${small ? "xs" : "s"}`} type="button" disabled={!!off} aria-haspopup="dialog" onClick={() => setOpen(source)}>
            <Icon name="insert" size={14} />
            <span className="lbl">插入表格</span>
          </button>
        </BarLabel>
      </DemoGuard>
      {open && ("stat" in open ? <StatDialog source={open} onClose={close} /> : "result" in open ? <HitsDialog source={open} onClose={close} /> : <SampleDialog source={open} onClose={close} />)}
    </>
  );
}
