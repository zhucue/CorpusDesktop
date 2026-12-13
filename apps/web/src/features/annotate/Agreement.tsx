import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Input, Select } from "antd";
import { useState } from "react";
import { api, errorText, type Adjudication, type Agreement, type CursorPage, type Disagreement, type LabelDef, type Layer } from "../../api";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { fmt, fmtValue, personName } from "../../lib/format";
import { labelName } from "./model";
import { fmtKappa, kappaBand } from "./spanModel";

const NONE = "∅";
const KIND_NAMES: Record<string, string> = { token: "词", span: "片段", relation: "关系", alignment: "对齐" };

/** Sentence text with the disputed words marked (marks: [start, end) code points). */
export function MarkedText({ text, marks }: { text: string; marks: [number, number][] }) {
  const cps = [...text];
  const sorted = [...marks].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: React.ReactNode[] = [];
  let at = 0;
  sorted.forEach(([a, b], i) => {
    const s = Math.max(a, at);
    if (s > at) out.push(cps.slice(at, s).join(""));
    if (b > s) out.push(<mark key={i}>{cps.slice(s, b).join("")}</mark>);
    at = Math.max(at, b);
  });
  if (at < cps.length) out.push(cps.slice(at).join(""));
  return <>{out}</>;
}

export function useAgreement(layerId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["agreement", layerId],
    queryFn: () => api.get<Agreement>(`/layers/${layerId}/agreement`),
    enabled: !!layerId && enabled,
    staleTime: 30 * 1000,
    meta: { background: true },
  });
}

/** Mean pairwise κ (the layer-list gauge). */
export function meanKappa(a: Agreement | undefined): number | null {
  const ks = (a?.pairwise ?? []).map((p) => p.kappa).filter((k): k is number => typeof k === "number");
  return ks.length ? ks.reduce((x, y) => x + y, 0) / ks.length : null;
}

export function KappaGauge({ value, annotators }: { value: number | null; annotators: number }) {
  const band = kappaBand(value);
  const pct = value == null ? 0 : Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <span className={`gauge ${band.cls}`} title={annotators > 2 ? `Cohen's κ，${annotators} 名标注者两两平均` : "Cohen's κ"}>
      <svg viewBox="0 0 40 22" aria-hidden>
        <path className="bg" d="M4 20 A16 16 0 0 1 36 20" pathLength={100} />
        <path className="fg" d="M4 20 A16 16 0 0 1 36 20" pathLength={100} style={{ ["--v" as string]: pct }} />
      </svg>
      <span>
        <b className="num" style={{ fontWeight: 600, color: "var(--text)" }}>
          κ = {fmtKappa(value)}
        </b>{" "}
        {band.text}
      </span>
    </span>
  );
}

/**
 * What each annotator is called, by user id: the name, or the e-mail before @ of an account without one (the full
 * address as tooltip); the whole address when two annotators are called the same.
 */
export function annotatorNames(people: Agreement["annotators"]): Map<string, string> {
  const own = (p: Agreement["annotators"][number]) => personName(p.display_name, p.email?.split("@")[0]) || p.user_id.slice(0, 8);
  const all = people.map(own);
  return new Map(people.map((p, i) => [p.user_id, all.filter((n) => n === all[i]).length > 1 ? p.email || all[i] : all[i]]));
}

/** Annotator progress, pairwise κ matrix, α and per-label κ. */
export function AgreementView({ data, labels }: { data: Agreement; labels?: LabelDef[] }) {
  const people = data.annotators;
  const names = annotatorNames(people);
  const name = (id: string) => names.get(id) ?? id.slice(0, 8);
  const cell = (a: string, b: string) => data.pairwise.find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a));
  const mean = meanKappa(data);
  return (
    <div className="col gap-20">
      <section className="grid-4" aria-label="一致性">
        <div className="card card-pad">
          <div className="stat-label">标注者</div>
          <div className="count">
            <span className="n">{fmt(people.length)}</span>
          </div>
        </div>
        <div className="card card-pad">
          <div className="stat-label">{people.length > 2 ? "κ 两两平均" : "Cohen's κ"}</div>
          <div className="count">
            <span className="n" data-testid="kappa-mean">
              {fmtKappa(mean)}
            </span>
          </div>
        </div>
        <div className="card card-pad">
          <div className="stat-label">Krippendorff's α</div>
          <div className="count">
            <span className="n" data-testid="alpha">
              {fmtKappa(data.alpha)}
            </span>
          </div>
        </div>
        {data.lenient ? (
          <div className="card card-pad">
            <div className="stat-label">重叠宽松</div>
            {/* two values: each on its own short line so the card keeps the height of the others */}
            <div className="count kpi-pair" data-testid="lenient">
              <span>
                <i>κ</i>
                {fmtKappa(meanKappa({ ...data, pairwise: data.lenient.pairwise }))}
              </span>
              <span>
                <i>α</i>
                {fmtKappa(data.lenient.alpha)}
              </span>
            </div>
          </div>
        ) : (
          <div className="card card-pad">
            <div className="stat-label">比较单位</div>
            <div className="count">
              <span className="n">{fmt(Math.max(0, ...data.pairwise.map((p) => p.n)))}</span>
            </div>
          </div>
        )}
      </section>
      <div className="annot-stats">
        <section className="card" aria-label="两两一致性">
          <div className="card-head">
            <h2>两两 κ</h2>
            <span className="small muted">n = 共同完成的单位</span>
          </div>
          {people.length < 2 ? (
            <Empty icon="users" text="不足两名标注者" />
          ) : (
            <div className="stat-scroll">
              <table className="tbl kappa-tbl" data-testid="kappa-table">
                <thead>
                  <tr>
                    <th />
                    {people.map((p) => (
                      <th key={p.user_id} className="r ellipsis" title={p.email}>
                        {name(p.user_id)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {people.map((row) => (
                    <tr key={row.user_id}>
                      <th className="ellipsis" title={row.email} scope="row">
                        {name(row.user_id)}
                      </th>
                      {people.map((col) => {
                        if (col.user_id === row.user_id)
                          return (
                            <td key={col.user_id} className="r muted">
                              —
                            </td>
                          );
                        const c = cell(row.user_id, col.user_id);
                        return (
                          <td key={col.user_id} className={`r num k-${kappaBand(c?.kappa).cls || "hi"}`} data-pair={`${row.user_id}:${col.user_id}`}>
                            {fmtKappa(c?.kappa)}
                            {c && <span className="small muted"> · {fmt(c.n)}</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card" aria-label="标注者进度">
          <div className="card-head">
            <h2>标注者进度</h2>
          </div>
          <table className="tbl">
            <tbody>
              {people.map((p) => (
                <tr key={p.user_id}>
                  <td className="ellipsis" style={{ maxWidth: 200 }} title={p.email}>
                    {name(p.user_id)}
                  </td>
                  <td className="r tnum" style={{ width: 120 }}>
                    已完成 {fmt(p.done)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      {data.per_label.length > 0 && (
        <section className="card" aria-label="按标签">
          <div className="card-head">
            <h2>按标签 κ</h2>
            <span className="small muted">n = 至少一人标了该标签的单位</span>
          </div>
          <table className="tbl">
            <tbody>
              {[...data.per_label]
                .sort((a, b) => (a.kappa ?? -2) - (b.kappa ?? -2))
                .map((l) => (
                  <tr key={l.label}>
                    <td className={l.label === NONE ? "" : "mono"} title={l.label === NONE ? "一方标了片段、另一方在该处没有标注" : undefined}>
                      {l.label === NONE ? "未标注" : labelName(labels, l.label)}
                    </td>
                    <td className={`r num k-${kappaBand(l.kappa).cls || "hi"}`} style={{ width: 90 }}>
                      {fmtKappa(l.kappa)}
                    </td>
                    <td className="r num muted" style={{ width: 110, whiteSpace: "nowrap" }}>
                      {l.n != null ? `n = ${fmt(l.n)}` : ""}
                    </td>
                    <td className="small muted" style={{ width: 110 }}>
                      {kappaBand(l.kappa).text}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

/** A disagreement value as text: labels, spans `text [label]`, alignment pairs. */
export function valueText(v: unknown, name: (label: string) => string = (l) => l): string {
  if (v == null) return "未标注";
  if (typeof v === "string") return v === NONE ? "未标注" : name(v);
  if (typeof v === "number") return fmtValue(v);
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => valueText(x, name)).join("；");
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.src_tokens) || Array.isArray(o.tgt_tokens)) return `${(o.src_tokens as number[] | undefined)?.join(",") ?? ""} → ${(o.tgt_tokens as number[] | undefined)?.join(",") ?? ""}`;
  if (o.label === null && "label" in o) return "无（拒绝）";
  if (typeof o.label === "string") {
    const where = typeof o.text === "string" ? o.text : o.start_cp != null ? `${o.start_cp}–${o.end_cp}` : "";
    const head = typeof o.head === "number" ? ` → ${o.head}` : "";
    return where ? `${where} [${name(o.label)}]` : `${name(o.label)}${head}`;
  }
  if (o.status === "rejected") return "拒绝";
  return JSON.stringify(v);
}

const isAdjudicated = (d: Disagreement) => !!d.adjudicated;

function Adjudicate({
  d,
  layerId,
  labels,
  canAdjudicate,
  email,
  who,
}: {
  d: Disagreement;
  layerId: string;
  labels: LabelDef[];
  canAdjudicate: boolean;
  email: (id: string, fallback?: string) => string;
  who: (id: string, fallback?: string) => string;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [custom, setCustom] = useState<string>("");
  const name = (l: string) => labelName(labels, l);
  const first = d.values.find((v) => v.value != null)?.value;
  const labelish = typeof first === "string" || (!!first && typeof first === "object" && typeof (first as { label?: unknown }).label === "string");
  const save = useMutation({
    mutationFn: (final: unknown) => api.post<Adjudication>(`/layers/${layerId}/adjudicate`, { target_kind: d.target_kind, target_key: d.target_key, final }),
    onSuccess: () => {
      message.success("已仲裁");
      qc.invalidateQueries({ queryKey: ["disagreements", layerId] });
      qc.invalidateQueries({ queryKey: ["agreement", layerId] });
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const final = d.final ?? (d.adjudicated && typeof d.adjudicated === "object" ? d.adjudicated.final : undefined);
  function customValue(): unknown {
    if (!custom) return undefined;
    if (typeof first === "string" || first == null) return custom;
    if (labelish) return { ...(first as object), label: custom };
    try {
      return JSON.parse(custom);
    } catch {
      return undefined;
    }
  }
  return (
    <div className="disagree" data-key={d.target_key}>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono small muted" style={{ flexShrink: 0 }}>
          {d.sentence_index != null ? `句 ${d.sentence_index + 1}` : d.target_key}
        </span>
        {d.target_text && <b className="dis-target">{d.target_text}</b>}
        <span className="grow" />
        <span className="tag t-gray">{KIND_NAMES[d.target_kind] ?? d.target_kind}</span>
        {isAdjudicated(d) && (
          <span className="tag t-ok" data-testid="adjudicated">
            已仲裁
          </span>
        )}
      </div>
      {d.text && (
        <div className="dis-sent">
          <MarkedText text={d.text} marks={d.marks ?? []} />
        </div>
      )}
      <div className="col gap-4">
        {d.values.map((v) => (
          <div className="row dis-val" key={v.annotator_id}>
            <span className="ellipsis dis-who" title={email(v.annotator_id, v.email)}>
              {who(v.annotator_id, v.email)}
            </span>
            <span className="mono grow">{valueText(v.value, name)}</span>
            {canAdjudicate && (
              <button className="btn xs" type="button" disabled={save.isPending} onClick={() => save.mutate(v.value ?? (labelish ? { label: null } : v.value))}>
                采用
              </button>
            )}
          </div>
        ))}
        {final !== undefined && (
          <div className="row dis-val final">
            <span className="dis-who">仲裁</span>
            <span className="mono grow">{valueText(final, name)}</span>
          </div>
        )}
      </div>
      {canAdjudicate && (
        <div className="row" style={{ gap: 6 }}>
          {labelish && labels.length ? (
            <Select size="small" style={{ width: 200 }} placeholder="改为其他标签" aria-label="仲裁标签" value={custom || undefined} onChange={setCustom} showSearch options={labels.map((l) => ({ value: l.id || l.name, label: l.name }))} />
          ) : (
            <Input size="small" style={{ width: 240 }} className="mono" placeholder={labelish ? "标签" : "JSON"} aria-label="仲裁值" value={custom} onChange={(e) => setCustom(e.target.value)} />
          )}
          <button
            className="btn xs p"
            type="button"
            disabled={save.isPending || customValue() === undefined}
            onClick={() => {
              const v = customValue();
              if (v !== undefined) save.mutate(v);
            }}
          >
            设为结果
          </button>
        </div>
      )}
    </div>
  );
}

/** 一致性 tab of a multi-annotator layer. */
export function AgreementTab({ layer, labels, canAdjudicate }: { layer: Layer; labels: LabelDef[]; canAdjudicate: boolean }) {
  const q = useAgreement(layer.id);
  const dis = useInfiniteQuery({
    queryKey: ["disagreements", layer.id],
    enabled: canAdjudicate, // owners and editors only (403 otherwise)
    queryFn: ({ pageParam }) => api.get<CursorPage<Disagreement>>(`/layers/${layer.id}/disagreements`, { cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const [only, setOnly] = useState(true);
  const items = (dis.data?.pages.flatMap((p) => p.items) ?? []).filter((d) => !only || !isAdjudicated(d));
  const email = (id: string, fallback?: string) => fallback ?? q.data?.annotators.find((a) => a.user_id === id)?.email ?? id.slice(0, 8);
  const names = annotatorNames(q.data?.annotators ?? []);
  const who = (id: string, fallback?: string) => names.get(id) ?? email(id, fallback).split("@")[0];
  return (
    <div className="col gap-20">
      <ErrorAlert error={q.error} />
      {q.data ? <AgreementView data={q.data} labels={labels} /> : !q.error && <Skeleton rows={6} />}
      {canAdjudicate && (
      <section className="card" aria-label="分歧">
        <div className="card-head">
          <h2>分歧</h2>
          <div className="grow" />
          <span className="pos-toggle">
            <button className="switch" type="button" role="switch" aria-checked={only} aria-label="只看未仲裁" onClick={() => setOnly((v) => !v)} />
            只看未仲裁
          </span>
        </div>
        <ErrorAlert error={dis.error} style={{ margin: 16 }} />
        {dis.isPending ? (
          <Skeleton rows={4} />
        ) : items.length === 0 && !dis.error ? (
          <Empty icon="circlecheck" text={only ? "没有未仲裁的分歧" : "没有分歧"} />
        ) : (
          <div className="diff-list">
            {items.map((d) => (
              <Adjudicate key={`${d.target_kind}:${d.target_key}`} d={d} layerId={layer.id} labels={labels} canAdjudicate={canAdjudicate} email={email} who={who} />
            ))}
          </div>
        )}
        {dis.hasNextPage && (
          <div className="card-foot">
            <button className="btn s ghost" type="button" disabled={dis.isFetchingNextPage} onClick={() => dis.fetchNextPage()}>
              {dis.isFetchingNextPage && <span className="spin" />}
              加载更多
            </button>
          </div>
        )}
      </section>
      )}
    </div>
  );
}
