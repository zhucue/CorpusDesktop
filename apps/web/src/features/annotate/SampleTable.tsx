import { Select } from "antd";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router";
import type { LabelDef, Layer, SearchDefinition } from "../../api";
import { labelColor, cpLength, cpSlice } from "../../components/annot/spans";
import { Empty, ErrorAlert, OutdatedNote, Skeleton } from "../../components/common";
import { InsertTable } from "../../components/global/InsertTable";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { Icon } from "../../components/Icon";
import { routes } from "../../components/shell/routes";
import { EditTable, type EditColumn, type EditTableHandle } from "../../components/table";
import { useCorpora } from "../../lib/data";
import { fmt, fmtFixed } from "../../lib/format";
import { DemoGuard, promptDemo, useIsDemo } from "../demo/demo";
import { useSearchText } from "../search/definition";
import { useLabelSets } from "./data";
import { keyHint, labelName, labelValue } from "./model";
import "./sample.css";
import { sampleBase, sampleOf, useSampleActions, useSampleItems, useSampleSummary, type SampleItem, type SampleSummary } from "./spanData";
import { sampleKeyCommand, sampleState } from "./spanModel";
import { controlKey, typingTarget } from "./Stream";

const EXCLUDE = "排除";
/** 排除 among the labels of the filter; no label is a line break. */
const REJECTED = "\n";
/** More labels than this are chosen from a list. */
const PILLS = 6;

/* ---------- the summary: design 23.3 ---------- */

type Reviewed = Pick<SampleSummary, "valid" | "rejected">;

/** 已审阅 13 / 20（有效 11，排除 2）; only the number once all are. */
function reviewedText(sampled: number, { valid, rejected }: Reviewed): string {
  const n = valid + rejected;
  return `已审阅 ${n > 0 && n === sampled ? fmt(n) : `${fmt(n)} / ${fmt(sampled)}`}${n ? `（有效 ${fmt(valid)}，排除 ${fmt(rejected)}）` : ""}`;
}

/** 全部命中 1,000 · 抽样 100 · 已审阅 100（有效 50，排除 50）· 估计有效命中约 500 条. `now`: what is coded on the page,
 * ahead of the summary while codes are being saved. */
export function summaryLine(s: SampleSummary, now: Reviewed = s): string {
  const valid = s.exhaustive ? `有效命中 ${fmt(s.valid)} 条` : s.estimate_valid != null ? `估计有效命中约 ${fmt(s.estimate_valid)} 条` : null;
  const parts = [s.total_hits != null ? `全部命中 ${fmt(s.total_hits)}` : null, `抽样 ${fmt(s.sampled)}`, reviewedText(s.sampled, now)].filter(Boolean).join(" · ");
  return valid ? `${parts}· ${valid}` : parts;
}

const pctText = (v: number) => `${fmtFixed(v * 100, 1)}%`;

/** A label in its colour: the set's own, else one of the eight by its place in the set. */
const colourOf = (label: string, labels: LabelDef[]) => {
  const own = labels.find((l) => labelValue(l) === label)?.color;
  return own ? { style: { "--pc": own, "--pbg": `color-mix(in srgb, ${own} 16%, var(--surface))`, "--pfg": "var(--text)" } as CSSProperties } : { "data-c": labelColor(label, labels.map(labelValue)) };
};

const keyOf = (label: string, labels: LabelDef[]) => {
  const i = labels.findIndex((l) => labelValue(l) === label);
  return i < 0 ? null : keyHint(i);
};

/** Which rows show: all, by their state, or those with one label. */
interface Show {
  state?: "todo" | "coded" | "rejected";
  label?: string;
}
const meets = (x: SampleItem, show: Show) => (!show.state || sampleState(x.span) === show.state) && (!show.label || x.span.label === show.label);
const sameShow = (a: Show, b: Show) => a.state === b.state && a.label === b.label;

/** One column per label: its examples, its share of the valid ones and, with all drawn reviewed, its hits in the whole
 * search. Shares and estimates are those of the server; the counts follow the codes on the page. */
function Summary({ data, counts, rejected, labels, show, onShow }: { data: SampleSummary; counts: Map<string, number>; rejected: number; labels: LabelDef[]; show: Show; onShow: (show: Show) => void }) {
  const done = data.reviewed > 0 && data.reviewed === data.sampled;
  const whole = done && !data.outdated;
  const interval = whole && !data.exhaustive;
  const shareOf = data.reviewed ? sampleBase(data) : "";
  const ci = interval && <span className="muted">95% 区间</span>;
  const head = (name: string, key: string | null, of: Show, colour?: object) => (
    <button type="button" className="smp-lab" aria-pressed={sameShow(show, of)} title={name} onClick={() => onShow(sameShow(show, of) ? {} : of)}>
      {colour && <i {...colour} />}
      <span className="ellipsis">{name}</span>
      {key && <kbd>{key}</kbd>}
    </button>
  );
  return (
    <div className="smp-sum" role="region" aria-label="抽样汇总" tabIndex={-1}>
      <table>
        <thead>
          <tr>
            {/* as wide as the names of the rows get, or the columns would move with every code */}
            <td style={{ minWidth: `calc(17em + ${3 * fmt(data.sampled).length + 4}ch + 40px)` }} />
            {data.labels.map((r) => (
              <th key={r.label} scope="col">
                {head(r.name, keyOf(r.label, labels), { state: "coded", label: r.label }, colourOf(r.label, labels))}
              </th>
            ))}
            <th scope="col">{head(EXCLUDE, "X", { state: "rejected" })}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">条数</th>
            {data.labels.map((r) => (
              <td key={r.label}>{fmt(counts.get(r.label) ?? 0)}</td>
            ))}
            <td>{fmt(rejected)}</td>
          </tr>
          <tr>
            <th scope="row">
              占有效例句{shareOf}
              {ci}
            </th>
            {data.labels.map((r) => (
              <td key={r.label}>
                {r.pct == null ? "—" : pctText(r.pct)}
                {interval && r.ci_low != null && r.ci_high != null && `（${pctText(r.ci_low)}–${pctText(r.ci_high)}）`}
              </td>
            ))}
            <td />
          </tr>
          {whole && (
            <tr>
              <th scope="row">
                {data.exhaustive ? "全库条数" : `估计全库条数（按已审阅 ${fmt(data.reviewed)} 条推算）`}
                {ci}
              </th>
              {data.labels.map((r) => (
                <td key={r.label}>
                  {r.estimate == null ? "—" : data.exhaustive ? fmt(r.estimate) : `约 ${fmt(r.estimate)}`}
                  {interval && r.estimate_low != null && r.estimate_high != null && `（${fmt(r.estimate_low)}–${fmt(r.estimate_high)}）`}
                </td>
              ))}
              <td />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- cells ---------- */

/** The whole sentences of a hit with the hit in bold, and where they stand. */
function Example({ item: { span, sentence, sentence_end_index: end, document_title }, href, onOpen }: { item: SampleItem; href: string; onOpen: () => void }) {
  const from = sentence ? span.start_cp - sentence.start_cp : 0;
  const to = sentence ? span.end_cp - sentence.start_cp : 0;
  const first = span.sentence_index;
  return (
    <>
      <p className="smp-text">
        {sentence && cpSlice(sentence.text, 0, from)}
        <b>{sentence ? cpSlice(sentence.text, from, to) : span.text}</b>
        {sentence && cpSlice(sentence.text, to, cpLength(sentence.text))}
      </p>
      <p className="smp-src">
        <Link className="src-doc" to={href} onClick={onOpen}>
          {document_title}
        </Link>
        {first != null && ` · 句 ${first + 1}${end != null && end !== first ? `–${end + 1}` : ""}`}
      </p>
    </>
  );
}

/** Gives a hit a code (a label, or null to exclude it); the code it has already is taken back. */
type PickCode = (item: SampleItem, code: string | null) => void;

/** The codes of one hit: all of them, or a list to choose from when there are many. The focus stays with the table. */
function Codes({ item, labels, onPick }: { item: SampleItem; labels: LabelDef[]; onPick: PickCode }) {
  const [open, setOpen] = useState(false);
  const state = sampleState(item.span);
  const pill = (code: string | null, on: boolean) => (
    <button
      key={code ?? EXCLUDE}
      type="button"
      role="radio"
      aria-checked={on}
      tabIndex={-1}
      className={`smp-pill${on ? " on" : ""}${code === null ? " no" : ""}`}
      {...(code !== null && colourOf(code, labels))}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onPick(item, code)}
    >
      {code === null ? EXCLUDE : labelName(labels, code)}
    </button>
  );
  const own = state === "coded" ? item.span.label : null;
  const codes = labels.map(labelValue);
  const many = codes.length > PILLS;
  return (
    <div className="smp-codes" role="radiogroup" aria-label={`第 ${item.n} 条的编码`} data-demo-key={`sample-${item.n}`}>
      {!many && codes.map((c) => pill(c, c === own))}
      {/* a label that has left the set since */}
      {!many && own !== null && !codes.includes(own) && pill(own, true)}
      {many &&
        (open ? (
          <Select
            className="smp-pick"
            size="small"
            aria-label={`第 ${item.n} 条的编码`}
            autoFocus
            defaultOpen
            showSearch
            optionFilterProp="label"
            popupMatchSelectWidth={false}
            value={own ?? undefined}
            options={labels.map((l) => ({ value: labelValue(l), label: l.name }))}
            optionRender={({ value, label }) => (
              <span className="smp-opt">
                <i {...colourOf(String(value), labels)} />
                <span className="grow">{label}</span>
                {keyOf(String(value), labels) && <kbd>{keyOf(String(value), labels)}</kbd>}
              </span>
            )}
            onSelect={(code: string) => {
              setOpen(false);
              onPick(item, code);
            }}
            onOpenChange={(o) => !o && setOpen(false)}
          />
        ) : (
          <button type="button" className={`smp-pick${own ? " on" : ""}`} aria-haspopup="listbox" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(true)}>
            {own !== null && <i {...colourOf(own, labels)} />}
            <span className="grow ellipsis">{own === null ? "选择编码" : labelName(labels, own)}</span>
            <Icon name="down" size={12} />
          </button>
        ))}
      {pill(null, state === "rejected")}
    </div>
  );
}

/** The code of a hit for those who cannot change it. */
function Code({ item, labels }: { item: SampleItem; labels: LabelDef[] }) {
  const state = sampleState(item.span);
  if (state === "todo") return <span className="muted">未编码</span>;
  return (
    <span className={`smp-pill on${state === "rejected" ? " no" : ""}`} {...(state === "coded" && colourOf(item.span.label, labels))}>
      {state === "coded" ? labelName(labels, item.span.label) : EXCLUDE}
    </span>
  );
}

/* ---------- the page ---------- */

const WIDE = "(min-width: 1440px)";
const onWide = (changed: () => void) => {
  const query = window.matchMedia?.(WIDE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};
const isWide = () => !!window.matchMedia?.(WIDE).matches;

/** The current hit, `n` in the address. The address follows a moment after the keys, which would otherwise draw the
 * whole shell again with each of them; `write` does it at once, for a link that leaves the page. */
function useCurrent(): [at: number | null, setAt: (n: number) => void, write: (n: number) => void] {
  const [params, setParams] = useSearchParams();
  const linked = Number(params.get("n")) || null;
  const [at, setAt] = useState(linked);
  const written = useRef(linked);
  useEffect(() => {
    if (linked === written.current) return;
    written.current = linked;
    setAt(linked);
  }, [linked]);
  const write = (n: number) => {
    written.current = n;
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        next.set("n", String(n));
        for (const k of ["doc", "s"]) next.delete(k);
        return next;
      },
      { replace: true },
    );
  };
  useEffect(() => {
    if (at === null || at === written.current) return;
    const t = setTimeout(() => write(at), 300);
    return () => clearTimeout(t);
  }, [at, setParams]); // eslint-disable-line react-hooks/exhaustive-deps
  return [at, setAt, write];
}

/** 抽样编码 (contracts/p19.md §2.4): the hits drawn for a layer as one table, coded with the keys, over their summary. */
export default function SampleTable({ layer, projectId, canAnnotate, readOnlyNote }: { layer: Layer; projectId: string; canAnnotate: boolean; readOnlyNote?: string }) {
  const demo = useIsDemo();
  const sample = sampleOf(layer)!;
  const hits = useSampleItems(layer.id);
  const summary = useSampleSummary(layer.id);
  const labelSets = useLabelSets(projectId);
  const labels = useMemo(() => labelSets.data?.find((x) => x.id === layer.label_set_id)?.labels ?? [], [labelSets.data, layer.label_set_id]);
  const corpora = useCorpora(projectId);
  const items = useMemo(() => hits.data?.items ?? [], [hits.data]);
  // a layer of before has its search only in its own record
  const own: SearchDefinition | null = sample.query && sample.scope ? { query: sample.query, scope: sample.scope, aligned: sample.aligned ?? undefined } : null;
  const searchText = useSearchText(projectId, hits.data?.search ?? own);
  const { code, note, putNote } = useSampleActions(layer.id, projectId);
  const wide = useSyncExternalStore(onWide, isWide);
  const table = useRef<EditTableHandle>(null);
  const [method, setMethod] = useState(false);

  /* ---------- rows and the current one ---------- */
  const [show, setShow] = useState<Show>({});
  const [at, setAt, write] = useCurrent();
  // a row coded here stays where it is until the rows are filtered again, also when it no longer meets the filter
  const [kept, setKept] = useState<ReadonlySet<number>>(new Set());
  const shown = useMemo(() => items.filter((x) => meets(x, show) || kept.has(x.n)), [items, show, kept]);
  const here = items.find((x) => x.n === at) ?? null;
  const current = here && shown.includes(here) ? here : null;

  const firstTodo = (from: SampleItem[]) => from.find((x) => sampleState(x.span) === "todo") ?? from[0];
  useEffect(() => {
    if (!here && items.length) setAt(firstTodo(items).n);
  }, [here, items, setAt]);

  const choose = (next: Show) => {
    const rows = items.filter((x) => meets(x, next));
    setShow(next);
    setKept(new Set());
    if (rows.length && !(here && rows.includes(here))) setAt(firstTodo(rows).n);
  };
  const move = (delta: 1 | -1) => {
    const next = current ? shown[shown.indexOf(current) + delta] : shown[0];
    if (next) setAt(next.n);
  };
  const pick = (item: SampleItem, to: string | null, onward: boolean) => {
    const state = sampleState(item.span);
    const again = to === null ? state === "rejected" : state === "coded" && item.span.label === to;
    code(item, again ? { action: "clear" } : to === null ? { action: "reject" } : { action: "modify", label: to });
    const i = shown.indexOf(item);
    const next = onward && !again ? [...shown.slice(i + 1), ...shown.slice(0, Math.max(i, 0))].find((x) => sampleState(x.span) === "todo") : undefined;
    setKept((now) => new Set(now).add(item.n));
    setAt((next ?? item).n);
  };

  const can = canAnnotate || demo;
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || typingTarget(e.target) || controlKey(e)) return;
    const command = sampleKeyCommand(e, labels);
    if (!command || (!can && command.type !== "move")) return;
    // Tab belongs to the table only where the focus is in it, or nowhere
    if (command.type === "note" && e.target !== document.body && !(e.target as Element).closest?.(".smp-rows .et")) return;
    e.preventDefault();
    if (command.type === "move") return move(command.delta);
    // a key held down would go on into the rows that follow
    if (!current || e.repeat) return;
    if (demo) return void promptDemo(`sample-${current.n}`);
    if (command.type === "note") table.current?.edit(String(current.n), "note");
    else pick(current, command.type === "label" ? command.label : null, true);
  };
  const latest = { onKey, pick, write };
  const run = useRef(latest);
  run.current = latest;
  useEffect(() => {
    const listen = (e: KeyboardEvent) => run.current.onKey(e);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  /* ---------- columns ---------- */
  const parallel = corpora.data?.items.find((c) => c.id === layer.corpus_id)?.parallel || items.some((x) => x.aligned?.length);
  const columns = useMemo<EditColumn<SampleItem>[]>(
    () => [
      { key: "n", title: "序号", width: 44, value: (x) => x.n },
      { key: "text", title: "例句", width: 240, grow: true, wrap: true, value: (x) => x.sentence?.text ?? x.span.text, render: (x) => <Example item={x} href={routes.document(projectId, layer.corpus_id, x.span.document_id, { s: x.span.sentence_index ?? undefined, e: x.sentence_end_index ?? undefined })} onOpen={() => run.current.write(x.n)} /> },
      ...(parallel
        ? [
            {
              key: "aligned",
              title: "译文",
              width: 240,
              grow: true,
              wrap: true,
              value: () => null,
              render: (x: SampleItem) =>
                x.aligned?.length ? (
                  x.aligned.map((a, i) => (
                    <p key={i} className="smp-text" lang={a.language || undefined}>
                      {a.language && <span className="muted">{a.language.toUpperCase()} · </span>}
                      {a.text}
                    </p>
                  ))
                ) : (
                  <span className="muted">无对齐译文</span>
                ),
            },
          ]
        : []),
      {
        key: "code",
        title: "编码",
        width: wide ? 240 : 220,
        wrap: true,
        value: (x) => x.span.label,
        render: (x) => (
          <>
            {!can ? (
              <Code item={x} labels={labels} />
            ) : demo ? (
              <DemoGuard action="annotate">
                <div>
                  <Codes item={x} labels={labels} onPick={() => {}} />
                </div>
              </DemoGuard>
            ) : (
              <Codes
                item={x}
                labels={labels}
                onPick={(item, to) => {
                  run.current.pick(item, to, false);
                  table.current?.focus();
                }}
              />
            )}
            {x.reason && (
              <p className="smp-reason" role="alert">
                {x.reason}
              </p>
            )}
          </>
        ),
      },
      {
        key: "note",
        title: <span className="smp-note-head">备注</span>,
        label: "备注",
        width: wide ? 180 : 36,
        wrap: true,
        value: (x) => x.span.note ?? null,
        render: (_, value) => {
          const text = value ? String(value) : undefined;
          return wide ? (
            <span className="smp-note" title={text}>
              {text}
            </span>
          ) : (
            (text || can) && (
              <span className={`smp-note-ic${text ? " on" : ""}`} title={text ?? "备注"}>
                <Icon name="note" size={14} />
              </span>
            )
          );
        },
        edit: { type: "textarea", maxLength: 5000, enter: "stay", ...(!wide && { minWidth: 320, under: true }) },
      },
    ],
    [parallel, wide, can, demo, labels, projectId, layer.corpus_id],
  );

  /* ---------- numbers ---------- */
  const { counts, valid, rejected } = useMemo(() => {
    const counts = new Map<string, number>();
    let rejected = 0;
    for (const { span } of items) {
      const state = sampleState(span);
      if (state === "coded") counts.set(span.label, (counts.get(span.label) ?? 0) + 1);
      else if (state === "rejected") rejected++;
    }
    return { counts, rejected, valid: [...counts.values()].reduce((a, b) => a + b, 0) };
  }, [items]);
  const data = summary.data;
  const reload = () => void hits.refetch();
  const seg = (text: string, of: Show) => (
    <button type="button" role="tab" aria-selected={sameShow(show, of)} onClick={() => choose(of)}>
      {text}
    </button>
  );

  return (
    <section className="card smp" aria-label="抽样编码">
      <header className="smp-head">
        <div className="grow">
          <p className="sample-q ellipsis" title={searchText}>
            {searchText}
          </p>
          {data && <p className="sample-sum">{summaryLine(data, hits.data ? { valid, rejected } : data)}</p>}
        </div>
        <InsertTable source={data ? { layer, summary: data } : null} />
        <DemoGuard action="methods">
          <button className="btn s" type="button" onClick={() => setMethod(true)}>
            <Icon name="info" size={14} />
            方法说明
          </button>
        </DemoGuard>
      </header>
      {data?.notice && <OutdatedNote text={data.notice} style={{ margin: "0 16px 12px" }} />}
      <ErrorAlert error={(data ? null : summary.error) ?? (labelSets.data ? null : labelSets.error)} style={{ margin: "0 16px 12px" }} />
      {data ? <Summary data={data} counts={counts} rejected={rejected} labels={labels} show={show} onShow={choose} /> : summary.isPending && <Skeleton rows={4} />}
      <div className="smp-rows">
        <EditTable<SampleItem>
          ref={table}
          label="抽样编码"
          unit="条"
          columns={columns}
          rows={labelSets.isPending || !hits.data ? undefined : shown}
          total={shown.length}
          rowId={(x) => String(x.n)}
          rowName={(x) => `第 ${x.n} 条`}
          error={hits.data ? null : hits.error}
          onReload={reload}
          editable={can}
          onSave={({ row, value }) => note(row, value as string | null)}
          onRow={putNote}
          guard={demo ? (cell) => <DemoGuard action="annotate">{cell}</DemoGuard> : undefined}
          currentRow={current && String(current.n)}
          onRowClick={(x) => setAt(x.n)}
          toolbar={
            <>
              <div className="seg-mini" role="tablist" aria-label="按编码筛选">
                {seg(`未编码 ${fmt(items.length - valid - rejected)}`, { state: "todo" })}
                {seg(`全部 ${fmt(items.length)}`, {})}
              </div>
              <Select
                size="small"
                className="smp-filter"
                aria-label="编码"
                placeholder="编码"
                allowClear
                popupMatchSelectWidth={false}
                value={show.label ?? (show.state === "rejected" ? REJECTED : undefined)}
                options={[...labels.map((l) => ({ value: labelValue(l), label: l.name })), { value: REJECTED, label: EXCLUDE }]}
                onChange={(v?: string) => choose(v === undefined ? {} : v === REJECTED ? { state: "rejected" } : { state: "coded", label: v })}
              />
            </>
          }
          actions={!can && readOnlyNote && <span className="muted">{readOnlyNote}</span>}
          empty={
            !items.length ? (
              <Empty icon="squaredashed" text="该检索没有可抽样的命中" />
            ) : show.state === "todo" ? (
              <Empty icon="circlecheck" text="已全部审阅" />
            ) : (
              <Empty icon="search" text="没有这个编码的例句" />
            )
          }
        />
      </div>
      {method && <MethodAppendix projectId={projectId} layerIds={[layer.id]} onClose={() => setMethod(false)} />}
    </section>
  );
}
