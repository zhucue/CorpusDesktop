import { keepPreviousData, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { MAX_PAGE_SIZE, api, errorCode, errorText, type Excerpt, type ExcerptInput, type Page, type Project } from "../../api";
import { DemoGuard, useIsDemo } from "../../features/demo/demo";
import { canPin } from "../../lib/data";
import { reducedMotion } from "../../theme/motion";
import { Tip } from "../common";
import { Icon } from "../Icon";
import { routes } from "../shell/routes";

/*
 * 摘录 (contracts/p17.md): what every page inserts into. The newest items of the project are read once for the buttons
 * 插入 and the count in the sidebar; the page 摘录 reads its own list, page by page (features/excerpts).
 */

interface ExcerptsState {
  projectId: string;
  /** Items in the project. */
  total: number;
  find: (input: ExcerptInput) => Excerpt | undefined;
  /** Inserts the item, or takes it out when it is in. */
  toggle: (input: ExcerptInput, from?: HTMLElement | null) => void;
  /** An item a dialog has inserted (插入表格, 插入图). */
  inserted: (item: Excerpt) => void;
  /** The row 摘录 of the sidebar: where what is inserted flies to. */
  rowRef: React.RefObject<HTMLAnchorElement | null>;
  /** Goes up with each item inserted: the count jumps. */
  bump: number;
  /** Whether the user may insert: owner, editor, annotator; a demo visitor meets the DemoGuard. */
  canAdd: boolean;
  /** The search of the last hit refused because the index had changed since: its page asks for a new search. */
  expired: { searchId: string; error: unknown } | null;
  /** The key of a button on screen (excerptKey): looked up when its item may be beyond the items read. */
  watch: (key: string) => () => void;
}

const Ctx = createContext<ExcerptsState | null>(null);
export const useExcerpts = () => useContext(Ctx);

type Keyed = Pick<Excerpt, "kind" | "ref">;

/** What the server keeps one item of: a hit by its place, a row of a result. Text and whole tables have none. */
export function excerptKey({ kind, ref }: Keyed): string | null {
  if (kind === "example") {
    const r = ref as Excerpt["ref"];
    const id = r.hit_id ?? (r.document_id && r.start_cp != null && r.end_cp != null ? `${r.document_id}:${r.start_cp}-${r.end_cp}` : null);
    return id && `h:${id}`;
  }
  return kind === "table" && ref.stat_id && ref.row_key != null ? `s:${JSON.stringify([ref.stat_id, ref.row_key])}` : null;
}

function sameItem(item: Excerpt, input: ExcerptInput): boolean {
  const key = excerptKey(input as Keyed);
  if (key) return excerptKey(item) === key;
  return input.kind === "text" && item.kind === "text" && item.text === input.text && item.source === input.source;
}

/** Items of the keys given, in requests of at most 500. */
async function lookup(projectId: string, keys: string[]): Promise<Excerpt[]> {
  const out: Excerpt[] = [];
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500);
    const body = {
      hit_ids: part.filter((k) => k.startsWith("h:")).map((k) => k.slice(2)),
      stat_rows: part.filter((k) => k.startsWith("s:")).map((k) => {
        const [stat_id, row_key] = JSON.parse(k.slice(2)) as [string, string];
        return { stat_id, row_key };
      }),
    };
    out.push(...(await api.post<{ items: Excerpt[] }>(`/projects/${projectId}/excerpts/lookup`, body)).items);
  }
  return out;
}

/** The request that inserts an item. */
function requestOf(input: ExcerptInput) {
  if (input.kind === "example") return { kind: input.kind, ref: input.ref };
  if (input.kind === "table") return { kind: input.kind, ...input.ref, columns: input.columns, title: input.title };
  return { kind: input.kind, ref: input.ref, text: input.text, source: input.source };
}

/* ---------- the lists kept ---------- */

const newest = (projectId: string) => ["excerpts", projectId, "newest"];
const looked = (projectId: string) => ["excerpts", projectId, "lookup"];
/** What the page 摘录 reads: its list ("list") and its count of the user's own. */
export const excerptPages = (projectId: string) => ["excerpts", projectId, "pages"];

function changeLists(qc: QueryClient, projectId: string, change: (list: Excerpt[]) => Excerpt[]) {
  const page = (p: Page<Excerpt>) => ({ ...p, items: change(p.items) });
  qc.setQueryData<Page<Excerpt>>(newest(projectId), (old) => old && page(old));
  qc.setQueriesData<Excerpt[]>({ queryKey: looked(projectId) }, (old) => old && change(old));
  qc.setQueriesData<InfiniteData<Page<Excerpt>>>({ queryKey: [...excerptPages(projectId), "list"] }, (old) => old && { ...old, pages: old.pages.map(page) });
}

/** An item changed on the server: the same in every list kept. */
export const putExcerpt = (qc: QueryClient, item: Excerpt) => changeLists(qc, item.project_id, (list) => list.map((x) => (x.id === item.id ? item : x)));

/** An item is gone. The page 摘录 is read again: the items after it move up a place. */
export function dropExcerpt(qc: QueryClient, projectId: string, id: string) {
  changeLists(qc, projectId, (list) => list.filter((x) => x.id !== id));
  qc.setQueryData<Page<Excerpt>>(newest(projectId), (old) => old && { ...old, total: Math.max(0, old.total - 1) });
  void qc.invalidateQueries({ queryKey: excerptPages(projectId) });
}

function addExcerpt(qc: QueryClient, item: Excerpt, isNew: boolean) {
  qc.setQueryData<Page<Excerpt>>(newest(item.project_id), (old) =>
    old && !old.items.some((x) => x.id === item.id) ? { items: [item, ...old.items], total: old.total + (isNew ? 1 : 0) } : old,
  );
  putExcerpt(qc, item);
  void qc.invalidateQueries({ queryKey: excerptPages(item.project_id) });
}

/** Every item of the project, newest first, for a list to pick from (笔记, 术语); read while `enabled`. */
export function useAllExcerpts(projectId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["excerpts", projectId, "all"],
    queryFn: async () => {
      const items: Excerpt[] = [];
      for (let page = 1; ; page++) {
        const next = await api.get<Page<Excerpt>>(`/projects/${projectId}/excerpts`, { page, page_size: MAX_PAGE_SIZE });
        items.push(...next.items);
        if (!next.items.length || items.length >= next.total) return items;
      }
    },
    enabled: enabled && !!projectId,
  });
}

/* ---------- inserting ---------- */

function flyTo(from: HTMLElement, to: HTMLElement, text: string) {
  if (reducedMotion() || !from.animate) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const f = document.createElement("div");
  f.className = "fly";
  f.textContent = text;
  f.style.transform = `translate(${a.left}px, ${a.top}px)`;
  // shrinks towards its left end, which lands on the icon of 摘录 in the sidebar (also in the 60 px rail)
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
  const done = () => f.remove();
  anim.finished.then(done, done);
}

const NOTICE = "excerpt";

export function ExcerptsProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const qc = useQueryClient();
  const { message, modal } = App.useApp();
  const isDemo = useIsDemo();
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.get<Project>(`/projects/${projectId}`), enabled: !!projectId });
  const canAdd = isDemo || !project.data?.role || canPin(project.data);
  const rowRef = useRef<HTMLAnchorElement | null>(null);
  const [bump, setBump] = useState(0);
  const list = useQuery({
    queryKey: newest(projectId),
    queryFn: () => api.get<Page<Excerpt>>(`/projects/${projectId}/excerpts`, { page: 1, page_size: MAX_PAGE_SIZE }),
    enabled: !!projectId,
    meta: { background: true },
  });
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const total = list.data?.total ?? 0;

  // Buttons whose item may be older than the items read: one lookup for the keys on screen at a time.
  const counts = useRef(new Map<string, number>());
  const [watched, setWatched] = useState<string[]>([]);
  const watch = useCallback((k: string) => {
    const m = counts.current;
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
  const older = useQuery({
    queryKey: [...looked(projectId), watched],
    enabled: partial && watched.length > 0,
    placeholderData: keepPreviousData,
    meta: { background: true },
    queryFn: () => lookup(projectId, watched),
  });
  const found = useMemo(() => (partial ? (older.data ?? []) : []), [partial, older.data]);
  const find = useCallback((input: ExcerptInput) => items.find((x) => sameItem(x, input)) ?? found.find((x) => sameItem(x, input)), [items, found]);

  const [expired, setExpired] = useState<ExcerptsState["expired"]>(null);
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/excerpts/${id}`),
    onSuccess: (_, id) => dropExcerpt(qc, projectId, id),
    onError: (e) => void message.error(errorText(e)),
  });
  const { mutate: undo } = del;
  /** Says that an item is in, with the way to take it out again. `link`: 打开摘录. */
  const added = useCallback(
    (id: string, link?: boolean) =>
      message.success({
        key: NOTICE,
        duration: 5,
        content: (
          <span className="ins-done">
            已加入摘录
            {link && (
              <Link to={routes.excerpts(projectId)} onClick={() => message.destroy(NOTICE)}>
                打开摘录
              </Link>
            )}
            <button
              className="ins-undo"
              type="button"
              onClick={() => {
                message.destroy(NOTICE);
                undo(id);
              }}
            >
              撤销
            </button>
          </span>
        ),
      }),
    [message, projectId, undo],
  );
  /** Says that an item is out; `back`: puts it in again. */
  const removed = useCallback(
    (back?: () => void) =>
      message.info({
        key: NOTICE,
        duration: 5,
        content: (
          <span className="ins-done">
            已移出摘录
            {back && (
              <button
                className="ins-undo"
                type="button"
                onClick={() => {
                  message.destroy(NOTICE);
                  back();
                }}
              >
                撤销
              </button>
            )}
          </span>
        ),
      }),
    [message],
  );
  const add = useMutation({
    mutationFn: (input: ExcerptInput) => api.post<Excerpt & { existing: boolean }>(`/projects/${projectId}/excerpts`, requestOf(input)),
    onSuccess: ({ existing, ...item }) => {
      const before = [...items, ...found].find((x) => x.id === item.id);
      addExcerpt(qc, item as Excerpt, !existing);
      setBump((n) => n + 1);
      if (!existing) added(item.id);
      else message.info({ key: NOTICE, content: before?.outdated && !item.outdated ? "已更新摘录中的这一条" : item.actions.includes("edit") ? "已在摘录中" : addedBy(item) });
    },
    onError: (e, input) => {
      message.error(errorText(e));
      const searchId = input.kind === "example" && input.ref.search?.search_id;
      if (searchId && errorCode(e) === "SEARCH_EXPIRED") setExpired({ searchId, error: e });
    },
  });

  const toggle = useCallback(
    (input: ExcerptInput, from?: HTMLElement | null) => {
      const item = find(input);
      // one of before is inserted again, which brings it up to date
      if (item && !renewable(item)) {
        const own = item.actions.includes("edit");
        // one's own comes back with 撤销; another's would come back as one's own
        const remove = () => del.mutate(item.id, { onSuccess: () => removed(own ? () => add.mutate(input) : undefined) });
        if (own && !item.note) remove();
        else modal.confirm({ ...removal(item), onOk: remove });
        return;
      }
      if (from && rowRef.current) flyTo(from, rowRef.current, input.text);
      add.mutate(input);
    },
    [find, add, del, removed, modal],
  );

  const inserted = useCallback(
    (item: Excerpt) => {
      addExcerpt(qc, item, true);
      setBump((n) => n + 1);
      added(item.id, true);
    },
    [qc, added],
  );

  const value: ExcerptsState = { projectId, total, find, toggle, inserted, rowRef, bump, canAdd, expired, watch };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The user's own item from before words were counted this way. */
const renewable = (item: Excerpt) => !!item.outdated && item.actions.includes("edit");

export const EXCERPT_KINDS: Record<Excerpt["kind"], string> = { example: "例句", table: "表", figure: "图", text: "文字" };

/** The question before an item is deleted, the same at 插入 and on the page 摘录. */
export function removal(x: Excerpt) {
  const what = EXCERPT_KINDS[x.kind];
  return {
    title: x.title ? `删除${what}「${x.title}」？` : `删除这条${what}？`,
    content: [!x.actions.includes("edit") && `${x.created_by_name} 加入的。`, x.note && "备注会一并删除。"].filter(Boolean).join(""),
    okText: "删除",
    okButtonProps: { danger: true },
    cancelText: "取消",
  };
}

const addedBy = (item: Excerpt) => `${item.created_by_name}${/[!-~]$/.test(item.created_by_name) ? " " : ""}已加入摘录`;

/**
 * 插入 for one hit, row, sentence or passage (contracts/p17.md 2.2). Nothing outside a project and for viewers. `label`:
 * the word beside the icon; without it the button of a table row shows on hover and focus. `off`: why it cannot be
 * inserted now.
 */
export function InsertButton({ input, className = "", label, off }: { input: ExcerptInput; className?: string; label?: boolean; off?: string | null }) {
  const ex = useExcerpts();
  const isDemo = useIsDemo();
  const key = excerptKey(input as Keyed);
  const watch = ex?.watch;
  const canAdd = ex?.canAdd;
  useEffect(() => (watch && key && canAdd && !off ? watch(key) : undefined), [watch, key, canAdd, off]);
  if (!ex || !canAdd) return null;
  const item = off ? undefined : ex.find(input);
  const on = !!item && !renewable(item);
  const others = on && !isDemo && !item.actions.includes("delete") ? addedBy(item) : null;
  const blocked = off ?? others;
  const name = on ? (others ?? "移出摘录") : "插入";
  const button = (
    <button
      type="button"
      className={`pin-btn ins-btn ${on ? "on" : ""} ${className}`}
      aria-label={name}
      aria-pressed={on}
      disabled={!!blocked}
      onClick={(e) => {
        e.stopPropagation();
        ex.toggle(input, e.currentTarget);
      }}
    >
      <Icon name="insert" />
      {label && <span className="act-l">{on ? "已加入" : "插入"}</span>}
    </button>
  );
  return (
    <Tip title={blocked ?? (on ? (item.actions.includes("edit") ? "已在摘录中，点此移出" : `${item.created_by_name} 加入的`) : label ? null : "插入")}>
      {blocked ? <span className="tip-host">{button}</span> : <DemoGuard action="excerpt">{button}</DemoGuard>}
    </Tip>
  );
}
