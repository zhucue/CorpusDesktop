import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Tooltip } from "antd";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { MAX_PAGE_SIZE, api, errorCode, errorText, type Evidence, type EvidenceInput, type Job, type Page, type Project } from "../../api";
import { knowledgeHref } from "../../features/knowledge/data";
import { DemoGuard, useIsDemo } from "../../features/demo/demo";
import { EVIDENCE_MIME, NotePicker, basketNoteText, evidenceMarkdown, writeEvidenceToNote, type NoteTarget } from "../../features/knowledge/NotePicker";
import { canPin, isActiveJob, quietJobs, useJob, useJobCreated } from "../../lib/data";
import { JobDownloadLink, useJobDownload } from "../../lib/download";
import { queueNoticeKey, useQueueNotice } from "../../lib/jobWait";
import { cpSlice } from "../annot/spans";
import { reducedMotion } from "../../theme/motion";
import { OUTDATED_TEXT, Tip } from "../common";
import { Icon } from "../Icon";
import { evidenceIcon } from "../iconSets";
import { railCount } from "./TaskTray";
import { MethodAppendix } from "./MethodAppendix";

interface EvidenceState {
  items: Evidence[];
  /** Items in the project; more than items.length while only the first pages are loaded. */
  total: number;
  loadMore: () => void;
  loading: boolean;
  find: (input: EvidenceInput) => Evidence | undefined;
  toggle: (input: EvidenceInput, from?: HTMLElement | null) => void;
  remove: (id: string) => void;
  basketRef: React.RefObject<HTMLButtonElement | null>;
  bump: number;
  error: unknown;
  /** Whether the current project member may pin evidence (owner / editor / annotator, or demo visitors via DemoGuard). */
  canPin: boolean;
  /** The search of the last hit refused because the index had changed since: its page asks for a new search. */
  expired: { searchId: string; error: unknown } | null;
  /** A mounted pin button's key (pinKey); the provider looks such keys up while the basket is partly loaded. */
  watch: (key: string) => () => void;
}

const Ctx = createContext<EvidenceState | null>(null);
export const useEvidence = () => useContext(Ctx);

type EvKey = Pick<EvidenceInput, "kind" | "ref" | "text" | "source">;

/** The api's key of a hit: hit_id, which is "<document id>:<start_cp>-<end_cp>" (also for items saved without it). */
function hitKey(ref: EvidenceInput["ref"]): string | undefined {
  if (ref.hit_id) return ref.hit_id;
  if (ref.document_id && ref.start_cp != null && ref.end_cp != null) return `${ref.document_id}:${ref.start_cp}-${ref.end_cp}`;
  return undefined;
}

export function sameEvidence(a: EvKey, b: EvKey): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "hit" && (hitKey(a.ref) || hitKey(b.ref))) return hitKey(a.ref) === hitKey(b.ref);
  if (a.ref.hit_id || b.ref.hit_id) return a.ref.hit_id === b.ref.hit_id;
  if (a.ref.stat_id || b.ref.stat_id) return a.ref.stat_id === b.ref.stat_id && a.ref.row_key === b.ref.row_key;
  return a.text === b.text && a.source === b.source;
}

/** Lookup key of a pin (POST /evidence/lookup): hits and stat rows; text items have none. */
export function pinKey(input: EvKey): string | null {
  if (input.kind === "hit") {
    const k = hitKey(input.ref);
    return k ? `h:${k}` : null;
  }
  if (input.kind === "stat_row" && input.ref.stat_id && input.ref.row_key != null) return `s:${JSON.stringify([input.ref.stat_id, input.ref.row_key])}`;
  return null;
}

/** Basket items matching pin keys, in requests of at most 500 keys. */
async function lookupEvidence(projectId: string, keys: string[]): Promise<Evidence[]> {
  const out: Evidence[] = [];
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500);
    const body = {
      hit_ids: part.filter((k) => k.startsWith("h:")).map((k) => k.slice(2)),
      stat_rows: part.filter((k) => k.startsWith("s:")).map((k) => {
        const [stat_id, row_key] = JSON.parse(k.slice(2)) as [string, string];
        return { stat_id, row_key };
      }),
    };
    out.push(...(await api.post<{ items: Evidence[] }>(`/projects/${projectId}/evidence/lookup`, body)).items);
  }
  return out;
}

function flyTo(from: HTMLElement, to: HTMLElement, text: string): Promise<void> {
  if (reducedMotion() || !from.animate) return Promise.resolve();
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const f = document.createElement("div");
  f.className = "fly";
  f.textContent = text;
  f.style.transform = `translate(${a.left}px, ${a.top}px)`;
  // shrinks towards its left end, which lands on the basket icon in the sidebar (also in the 60 px rail)
  f.style.transformOrigin = "0 50%";
  document.body.appendChild(f);
  const dx = b.left + Math.min(12, b.width / 4) - a.left;
  const dy = b.top + b.height / 2 - 12 - a.top;
  const anim = f.animate(
    [
      { transform: `translate(${a.left}px, ${a.top}px) scale(1)`, opacity: 1 },
      { transform: `translate(${a.left + dx * 0.55}px, ${a.top + dy * 0.45 - 70}px) scale(.85)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${a.left + dx}px, ${a.top + dy}px) scale(.3)`, opacity: 0.2 },
    ],
    { duration: 650, easing: "cubic-bezier(.45,0,.25,1)" },
  );
  return anim.finished.then(
    () => f.remove(),
    () => f.remove(),
  );
}

export function EvidenceProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const isDemo = useIsDemo();
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.get<Project>(`/projects/${projectId}`), enabled: !!projectId });
  const allowPin = isDemo || !project.data?.role || canPin(project.data);
  const basketRef = useRef<HTMLButtonElement | null>(null);
  const [bump, setBump] = useState(0);
  const key = ["evidence", projectId];
  // pages of MAX_PAGE_SIZE loaded so far; 加载更多 raises it and refetches pages 1..n under the same key
  const pages = useRef(1);
  const list = useQuery({
    queryKey: key,
    queryFn: async () => {
      let out: Page<Evidence> = { items: [], total: 0 };
      for (let page = 1; page <= pages.current; page++) {
        const p = await api.get<Page<Evidence>>(`/projects/${projectId}/evidence`, { page, page_size: MAX_PAGE_SIZE });
        const seen = new Set(out.items.map((x) => x.id));
        out = { items: [...out.items, ...p.items.filter((x) => !seen.has(x.id))], total: p.total };
        if (page * MAX_PAGE_SIZE >= p.total) break;
      }
      return out;
    },
  });
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const total = list.data?.total ?? 0;

  // Pin buttons of rows whose item may sit beyond the loaded pages: one lookup for the keys mounted at a time.
  const watchCounts = useRef(new Map<string, number>());
  const [watched, setWatched] = useState<string[]>([]);
  const watch = useCallback((k: string) => {
    const m = watchCounts.current;
    const sync = () => {
      const next = [...m.keys()].sort();
      setWatched((old) => (old.length === next.length && old.every((x, i) => x === next[i]) ? old : next));
    };
    m.set(k, (m.get(k) ?? 0) + 1);
    sync();
    return () => {
      const n = (m.get(k) ?? 1) - 1;
      if (n > 0) m.set(k, n);
      else m.delete(k);
      sync();
    };
  }, []);
  const partial = !!list.data && total > items.length;
  const lookup = useQuery({
    queryKey: [...key, "lookup", watched],
    enabled: partial && watched.length > 0,
    placeholderData: keepPreviousData,
    meta: { background: true },
    queryFn: () => lookupEvidence(projectId, watched),
  });
  const found = useMemo(() => (partial ? (lookup.data ?? []) : []), [partial, lookup.data]);
  const loadMore = useCallback(() => {
    pages.current = Math.max(pages.current, Math.ceil(items.length / MAX_PAGE_SIZE)) + 1;
    void qc.invalidateQueries({ queryKey: ["evidence", projectId] });
  }, [items.length, qc, projectId]);

  const [expired, setExpired] = useState<EvidenceState["expired"]>(null);
  const add = useMutation({
    mutationFn: (input: EvidenceInput) => api.post<Evidence & { existing?: boolean }>(`/projects/${projectId}/evidence`, input),
    onSuccess: (ev) => {
      // The api returns the existing item when this hit is already in the basket (e.g. added by the assistant,
      // or on a page not loaded yet): it joins the loaded items, the project total stays. An item from before words
      // were counted this way comes back with the text, source and reference of this pin.
      const was = items.find((x) => x.id === ev.id) ?? found.find((x) => x.id === ev.id);
      if (ev.existing) message.info(was?.outdated ? "已更新证据篮中的这一条" : "已在证据篮中");
      const put = (list: Evidence[]) => list.map((x) => (x.id === ev.id ? ev : x));
      qc.setQueryData<Page<Evidence>>(key, (old) =>
        old && !old.items.some((x) => x.id === ev.id) ? { items: [...old.items, ev], total: old.total + (ev.existing ? 0 : 1) } : old && { ...old, items: put(old.items) },
      );
      qc.setQueriesData<Evidence[]>({ queryKey: [...key, "lookup"] }, (old) => old && put(old));
      setBump((n) => n + 1);
    },
    onError: (e, input) => {
      message.error(errorText(e));
      const search = input.ref.search;
      const searchId = search && "search_id" in search && search.search_id;
      if (searchId && errorCode(e) === "SEARCH_EXPIRED") setExpired({ searchId, error: e });
    },
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/evidence/${id}`),
    onSuccess: (_, id) => {
      // the item may be one found by lookup, outside the loaded pages: the total drops either way
      qc.setQueryData<Page<Evidence>>(key, (old) => (old ? { items: old.items.filter((x) => x.id !== id), total: Math.max(0, old.total - 1) } : old));
      qc.setQueriesData<Evidence[]>({ queryKey: [...key, "lookup"] }, (old) => old?.filter((x) => x.id !== id));
    },
    onError: (e) => message.error(errorText(e)),
  });

  const find = useCallback((input: EvidenceInput) => items.find((e) => sameEvidence(e, input)) ?? found.find((e) => sameEvidence(e, input)), [items, found]);

  const toggle = useCallback(
    (input: EvidenceInput, from?: HTMLElement | null) => {
      const existing = find(input);
      // an outdated item is pinned again to bring it up to date
      if (existing && !existing.outdated) {
        del.mutate(existing.id);
        message.info("已移出证据篮");
        return;
      }
      const flight = from && basketRef.current ? flyTo(from, basketRef.current, input.text) : Promise.resolve();
      add.mutate(input);
      void flight;
    },
    [find, add, del, message],
  );

  const value: EvidenceState = { items, total, loadMore, loading: list.isFetching, find, toggle, remove: (id) => del.mutate(id), basketRef, bump, error: list.error, canPin: allowPin, expired, watch };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Pin to evidence basket. Renders nothing outside an EvidenceProvider or for read-only viewers. label: show 钉住 / 已钉 next to the icon. */
export function PinButton({
  input,
  className,
  label,
  off,
}: {
  input: EvidenceInput;
  className?: string;
  label?: boolean;
  /** why the hit cannot be pinned now (shown on hover over the greyed button), else null */
  off?: string | null;
}) {
  const ev = useEvidence();
  const ref = useRef<HTMLButtonElement>(null);
  const k = pinKey(input);
  const watch = ev?.watch;
  useEffect(() => (watch && k && ev?.canPin && !off ? watch(k) : undefined), [watch, k, ev?.canPin, off]);
  if (!ev || !ev.canPin) return null;
  if (off) {
    return (
      <Tip title={off}>
        <span className="tip-host">
          <button type="button" className={`pin-btn ${className ?? ""}`} aria-label="钉住到证据篮" disabled>
            <Icon name="pin" />
            {label && <span className="act-l">钉住</span>}
          </button>
        </span>
      </Tip>
    );
  }
  const item = ev.find(input);
  const on = !!item && !item.outdated;
  return (
    <DemoGuard action="evidence">
      <button
        ref={ref}
        type="button"
        className={`pin-btn ${on ? "on" : ""} ${className ?? ""}`}
        aria-label={on ? "移出证据篮" : "钉住到证据篮"}
        title={on ? "移出证据篮" : "钉住到证据篮"}
        aria-pressed={on}
        onClick={(e) => {
          e.stopPropagation();
          ev.toggle(input, ref.current);
        }}
      >
        <Icon name="pin" />
        {label && <span className="act-l">{on ? "已钉" : "钉住"}</span>}
      </button>
    </DemoGuard>
  );
}

/** Basket line for one item: a pinned hit shows its sentence with the match in bold and the aligned translations;
 * a statistics row shows 「项」 method value (QA Q60 / Q76). */
function EvidenceBody({ it }: { it: Evidence }) {
  const r = it.ref;
  if (it.kind === "hit" && r.sentence && r.match) {
    const [a, b] = r.match;
    return (
      <>
        <span className="ev-t" title={r.sentence} style={{ whiteSpace: "normal", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical" }}>
          {cpSlice(r.sentence, 0, a)}
          <b>{cpSlice(r.sentence, a, b)}</b>
          {cpSlice(r.sentence, b)}
        </span>
        {r.aligned?.map((x, i) => (
          <span key={i} className="ev-s" style={{ fontFamily: "inherit", fontSize: 12, whiteSpace: "normal" }}>
            {x.language.toUpperCase()} · {x.text}
          </span>
        ))}
        <span className="ev-s" title={it.source}>
          {it.source}
          {r.search_query ? ` · ${r.search_query}` : ""}
        </span>
      </>
    );
  }
  if (it.kind === "stat_row") {
    // text "项 · 值", source "方法 · 范围" (features/stats/StatTable rowEvidence)
    const m = /^(.*) · ([^·]+)$/.exec(it.text);
    const [method, ...rest] = it.source.split(" · ");
    return (
      <>
        <span className="ev-t" title={it.text}>
          {m ? (
            <>
              「{m[1]}」 {method} <b className="num">{m[2]}</b>
            </>
          ) : (
            it.text
          )}
        </span>
        <span className="ev-s" title={it.source}>
          {m ? rest.join(" · ") : it.source}
        </span>
      </>
    );
  }
  return (
    <>
      <span className="ev-t" title={it.text}>
        {it.text}
      </span>
      <span />
      <span className="ev-s" title={it.source}>
        {it.source}
        {r.search_query ? ` · ${r.search_query}` : ""}
      </span>
    </>
  );
}

/** Basket export as a background job: toast at the top, download when done. */
function useBasketExport(projectId: string) {
  const { message } = App.useApp();
  const download = useJobDownload();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const start = useMutation({
    mutationFn: (format: "csv" | "xlsx" | "docx") => api.post<Job>(`/projects/${projectId}/evidence/export`, { format }),
    onSuccess: (j, format) => {
      quietJobs.add(j.id);
      setJobId(j.id);
      jobCreated(projectId);
      message.info({ key: queueNoticeKey(j.id), content: `已开始导出 ${format.toUpperCase()}` });
    },
    onError: (e) => message.error(errorText(e)),
  });
  useQueueNotice(jobId ? job.data : null, `导出 ${(start.variables ?? "").toUpperCase()}`.trim());
  useEffect(() => {
    const j = job.data;
    if (!j || j.id !== jobId || isActiveJob(j)) return;
    setJobId(null);
    if (j.state !== "succeeded") {
      message.error(`导出失败：${j.error?.message ?? "任务已取消"}`);
      return;
    }
    const name = typeof j.result?.filename === "string" ? j.result.filename : "";
    void download(j.id, name);
    message.success({
      content: (
        <span>
          导出完成，
          <JobDownloadLink jobId={j.id} filename={name}>
            下载 {name}
          </JobDownloadLink>
        </span>
      ),
      duration: 6,
    });
  }, [job.data, jobId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { start: start.mutate, busy: start.isPending || !!jobId };
}


/** 证据篮 at the foot of the sidebar; `rail` is the 60 px icon rail (label in a tip, count as a badge). */
export function EvidenceBasket({ projectId, open, onToggle, rail = false }: { projectId: string; open: boolean; onToggle: () => void; rail?: boolean }) {
  const ev = useEvidence();
  const { message } = App.useApp();
  const exportJob = useBasketExport(projectId);
  const [clearing, setClearing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [appendix, setAppendix] = useState(false);
  if (!ev) return null;
  const n = ev.items.length;

  /** One evidence ref per item; the API appends each quote block once (Q58). */
  async function toNote(t: NoteTarget) {
    const { note, added, skipped } = await writeEvidenceToNote(projectId, t, ev!.items);
    message[added ? "success" : "info"](
      <span>
        {basketNoteText(note.title, added, skipped)}，<Link to={knowledgeHref(projectId, { tab: "notes", doc: note.id })}>打开笔记</Link>
      </span>,
    );
  }

  /** Only the current user's items (DELETE ?mine=true); other members' pins stay. */
  async function clearMine() {
    setClearing(true);
    try {
      await api.del(`/projects/${projectId}/evidence?mine=true`);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="side-tool-host">
      <div className={`side-panel ${open ? "open" : ""}`} id="ev-panel" role="dialog" aria-label="证据篮">
        <div className="dp-head">
          <Icon name="basket" size={14} />
          <b className="grow">证据篮</b>
          <span className="small muted tnum">{ev.total > n ? `显示 ${n} / 共 ${ev.total}` : `${n} 条`}</span>
        </div>
        <div className="dp-body">
          {ev.error ? (
            <div className="alert err" style={{ margin: 6 }}>
              {errorText(ev.error)}
            </div>
          ) : n === 0 ? (
            <div className="empty" style={{ padding: "24px 12px" }}>
              <span className="empty-ic" aria-hidden>
                <Icon name="pin" size={20} />
              </span>
              <span className="sm">暂无证据，点行尾的钉住图标添加</span>
            </div>
          ) : (
            ev.items.map((it, i) => (
              <div
                className="ev-item"
                key={it.id}
                style={{ animationDelay: `${i * 30}ms` }}
                draggable
                onDragStart={(e) => {
                  // drop into a note editor: Markdown quote as text, the item for the 引用 record
                  e.dataTransfer.setData("text/plain", `\n\n${evidenceMarkdown(it)}\n\n`);
                  e.dataTransfer.setData(EVIDENCE_MIME, JSON.stringify({ id: it.id, text: it.text, source: it.source, ref: it.ref }));
                  e.dataTransfer.effectAllowed = "copy";
                }}
              >
                <span className="ev-k">
                  <Icon name={evidenceIcon[it.kind] ?? "quote"} />
                </span>
                <EvidenceBody it={it} />
                {it.outdated && <span className="ev-s ev-old">{OUTDATED_TEXT}</span>}
                <span style={{ gridColumn: 3, gridRow: 1 }}>
                  <DemoGuard action="evidence">
                    <Tip title="移出证据篮">
                      <button className="pin-btn" type="button" aria-label="移出证据篮" onClick={() => ev.remove(it.id)}>
                        <Icon name="x" />
                      </button>
                    </Tip>
                  </DemoGuard>
                </span>
              </div>
            ))
          )}
          {!ev.error && ev.total > n && (
            <div className="row" style={{ justifyContent: "center", padding: 8 }}>
              <button className="btn xs" type="button" disabled={ev.loading} onClick={ev.loadMore}>
                加载更多
              </button>
            </div>
          )}
        </div>
        <div className="dp-foot">
          <DemoGuard action="evidence">
            <button className="btn xs" type="button" disabled={!n} onClick={() => setPicking(true)}>
              <Icon name="note" size={14} />
              加入笔记
            </button>
          </DemoGuard>
          <DemoGuard action="export">
            <button className="btn xs" type="button" disabled={!n || exportJob.busy} onClick={() => exportJob.start("xlsx")}>
              <Icon name="download" size={14} />
              XLSX
            </button>
          </DemoGuard>
          <DemoGuard action="export">
            <button className="btn xs" type="button" disabled={!n || exportJob.busy} onClick={() => exportJob.start("docx")}>
              <Icon name="download" size={14} />
              DOCX
            </button>
          </DemoGuard>
          <DemoGuard action="evidence">
            <button className="btn xs" type="button" disabled={!n} onClick={() => setAppendix(true)}>
              <Icon name="filetext" size={14} />
              生成方法附录
            </button>
          </DemoGuard>
          <div className="grow" />
          <DemoGuard action="evidence">
            <ClearButton disabled={!ev.total || clearing} onConfirm={clearMine} projectId={projectId} />
          </DemoGuard>
        </div>
      </div>
      {appendix && <MethodAppendix projectId={projectId} evidence onClose={() => setAppendix(false)} />}
      <NotePicker open={picking} projectId={projectId} title={`加入笔记 · ${n} 条证据`} defaultTitle="证据摘录" onClose={() => setPicking(false)} onPick={toNote} />
      <Tooltip title={rail ? `证据篮（${ev.total} 条）` : null} placement="right" mouseEnterDelay={0.3}>
        <button
          ref={ev.basketRef}
          className={`side-tool ${open ? "on" : ""}`}
          type="button"
          aria-expanded={open}
          aria-controls="ev-panel"
          aria-label={`证据篮（${ev.total} 条）`}
          onClick={onToggle}
        >
          <Icon name="basket" size={18} />
          <span className="nav-txt">证据篮</span>
          {ev.total > 0 && (
            <span className="cnt bump" key={ev.bump}>
              {rail ? railCount(ev.total) : ev.total}
            </span>
          )}
        </button>
      </Tooltip>
    </div>
  );
}

function ClearButton({ disabled, onConfirm, projectId }: { disabled: boolean; onConfirm: () => Promise<void>; projectId: string }) {
  const qc = useQueryClient();
  const [armed, setArmed] = useState(false);
  return (
    <button
      // armed (second click clears): stays red whatever the hover or focus
      className={`btn xs ghost danger ${armed ? "armed" : ""}`}
      type="button"
      disabled={disabled}
      onBlur={() => setArmed(false)}
      onClick={async () => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        await onConfirm();
        qc.invalidateQueries({ queryKey: ["evidence", projectId] });
      }}
    >
      {armed ? "确认清空我钉的" : "清空我钉的"}
    </button>
  );
}
