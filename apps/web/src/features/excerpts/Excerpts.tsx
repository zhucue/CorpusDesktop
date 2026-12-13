import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Dropdown } from "antd";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText, type Excerpt, type Hit, type Page } from "../../api";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { excerptPages, useExcerpts } from "../../components/global/excerpts";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { Icon } from "../../components/Icon";
import { pageIcon } from "../../components/iconSets";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { routes } from "../../components/shell/routes";
import { useProjectId } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt } from "../../lib/format";
import { useKeptScroll } from "../../lib/keptScroll";
import { DemoGuard, useIsDemo } from "../demo/demo";
import ContextInspector from "../search/ContextInspector";
import { ExcerptCard } from "./ExcerptCard";
import "./excerpts.css";

const PAGE_SIZE = 50;
const FORMATS = { docx: "Word", xlsx: "例句表 XLSX", csv: "例句表 CSV" } as const;
type Format = keyof typeof FORMATS;
const EXPORTS = { items: (Object.keys(FORMATS) as Format[]).map((key) => ({ key, label: FORMATS[key] })) };

/** 我加的, kept in this tab: the address says it, and a plain /excerpts goes by what was chosen last. */
function useMine(projectId: string) {
  const [params, setParams] = useSearchParams();
  const key = `excerpts-mine:${projectId}`;
  const mine = params.get("mine") === "1";
  const asked = params.has("mine");
  useEffect(() => {
    if (asked) sessionStorage.setItem(key, "1");
    else if (sessionStorage.getItem(key)) setParams({ mine: "1" }, { replace: true });
  }, [asked, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (on: boolean) => {
    if (!on) sessionStorage.removeItem(key);
    setParams(on ? { mine: "1" } : {}, { replace: true });
  };
  return [mine, choose] as const;
}

function useCards(projectId: string, mine: boolean) {
  const url = `/projects/${projectId}/excerpts`;
  const list = useInfiniteQuery({
    queryKey: [...excerptPages(projectId), "list", mine],
    queryFn: ({ pageParam }) => api.get<Page<Excerpt>>(url, { page: pageParam, page_size: PAGE_SIZE, ...(mine ? { mine: 1 } : {}) }),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (pages.length * PAGE_SIZE < last.total ? pages.length + 1 : undefined),
  });
  const own = useQuery({
    queryKey: [...excerptPages(projectId), "own"],
    queryFn: () => api.get<Page<Excerpt>>(url, { page: 1, page_size: 1, mine: 1 }).then((p) => p.total),
    meta: { background: true },
  });
  // one added meanwhile moves the rest down a place: it comes with two pages
  const items = [...new Map((list.data?.pages ?? []).flatMap((p) => p.items).map((x) => [x.id, x])).values()];
  return { list, items, total: list.data?.pages.at(-1)?.total ?? 0, own: own.data };
}

/** 导出 ▾ and 导出所选 ▾. */
function ExportMenu({ label, busy, disabled, primary, onPick }: { label: string; busy: boolean; disabled?: boolean; primary?: boolean; onPick: (format: Format) => void }) {
  return (
    <DemoGuard action="export">
      <Dropdown trigger={["click"]} placement="bottomRight" disabled={disabled || busy} menu={{ ...EXPORTS, onClick: ({ key }) => onPick(key as Format) }}>
        <BarLabel label={label}>
          <button className={`btn s ${primary ? "p" : ""}`} type="button" disabled={disabled || busy} aria-haspopup="menu">
            {busy ? <span className="spin" /> : <Icon name="download" size={14} />}
            <span className="lbl">{label}</span>
            <Icon name="down" size={12} />
          </button>
        </BarLabel>
      </Dropdown>
    </DemoGuard>
  );
}

/** 摘录 (contracts/p17.md 2.5). */
export default function Excerpts() {
  const projectId = useProjectId();
  return <ExcerptsOf key={projectId} projectId={projectId} />;
}

function ExcerptsOf({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const { message, modal } = App.useApp();
  const demo = useIsDemo();
  const canAdd = useExcerpts()?.canAdd;
  const [mine, setMine] = useMine(projectId);
  const { list, items, total, own } = useCards(projectId, mine);
  const all = useExcerpts()?.total ?? 0;
  useKeptScroll(() => document.documentElement, items.length > 0);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [context, setContext] = useState<{ id: string; hit: Hit } | null>(null);
  const [appendix, setAppendix] = useState(false);
  const exporter = useExportJob(projectId);

  const choose = (id: string, on: boolean) =>
    setChosen((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const gone = (id: string) => {
    choose(id, false);
    setContext((c) => (c?.id === id ? null : c));
  };
  const run = (format: Format, what: object) => exporter.start({ url: `/projects/${projectId}/excerpts/export`, body: { format, ...what }, label: FORMATS[format] });
  const clear = useMutation({
    mutationFn: () => api.del(`/projects/${projectId}/excerpts?mine=true`),
    onSuccess: () => {
      setChosen(new Set());
      setContext(null);
      void qc.invalidateQueries({ queryKey: ["excerpts", projectId] });
      message.success("已清空");
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const askClear = () =>
    modal.confirm({
      title: `删除你加入的 ${fmt(own)} 条摘录？`,
      content: "备注会一并删除。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => clear.mutateAsync().catch(() => {}),
    });

  const none = !!list.data && items.length === 0;
  return (
    <>
      <PageHeader
        title="摘录"
        actions={
          <>
            <DemoGuard action="methods">
              <BarLabel label="方法附录">
                <button className="btn s" type="button" disabled={!all} onClick={() => setAppendix(true)}>
                  <Icon name="scrolltext" size={14} />
                  <span className="lbl">方法附录</span>
                </button>
              </BarLabel>
            </DemoGuard>
            <ExportMenu label="导出" busy={exporter.busy} disabled={!items.length} onPick={(format) => run(format, mine ? { mine: true } : {})} />
          </>
        }
      />
      <div className="content">
        <div className="insp-host">
          <div className="ex-list">
            {chosen.size > 0 ? (
              <div className="ex-bar chosen" role="toolbar" aria-label="已选的摘录">
                <b>已选 {fmt(chosen.size)} 条</b>
                <ExportMenu primary label="导出所选" busy={exporter.busy} onPick={(format) => run(format, { excerpt_ids: [...chosen] })} />
                <button className="btn s ghost" type="button" onClick={() => setChosen(new Set())}>
                  取消选择
                </button>
              </div>
            ) : (
              (all > 0 || mine) && (
                <div className="ex-bar">
                  <div className="seg-mini" role="tablist" aria-label="加入人">
                    {[false, true].map((m) => (
                      <button key={String(m)} type="button" role="tab" aria-selected={mine === m} onClick={() => setMine(m)}>
                        {m ? "我加的" : "全部"} <span className="tnum">{m ? fmt(own) : fmt(all)}</span>
                      </button>
                    ))}
                  </div>
                  {(demo || !!own) && (
                    <DemoGuard action="excerpt">
                      <button className="btn xs ghost danger" type="button" disabled={clear.isPending} onClick={askClear}>
                        清空我加的
                      </button>
                    </DemoGuard>
                  )}
                </div>
              )
            )}
            {list.isPending && [0, 1, 2].map((i) => (
              <section className="card" key={i} aria-hidden>
                <Skeleton rows={3} />
              </section>
            ))}
            {list.error && !items.length && (
              <section className="card">
                <ErrorAlert error={list.error} style={{ margin: 16 }}>
                  <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
                    重试
                  </button>
                </ErrorAlert>
              </section>
            )}
            {none && (
              <section className="card">
                {mine ? (
                  <Empty icon={pageIcon.excerpts} text="你还没有加入摘录" />
                ) : (
                  <Empty icon={pageIcon.excerpts} text={canAdd ? "还没有摘录。在结果行点“插入”加入。" : "还没有摘录"}>
                    {canAdd && (
                      <Link className="btn s p" to={routes.search(projectId)}>
                        去检索
                      </Link>
                    )}
                  </Empty>
                )}
              </section>
            )}
            {items.map((x) => (
              <ExcerptCard key={x.id} item={x} checked={chosen.has(x.id)} onCheck={(on) => choose(x.id, on)} onGone={() => gone(x.id)} onContext={(hit) => setContext({ id: x.id, hit })} />
            ))}
            {items.length > 0 && list.error && <ErrorAlert error={list.error} />}
            {items.length > 0 && list.hasNextPage && (
              <button className="btn s ex-next" type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage && <span className="spin" />}
                加载更多
                <span className="muted tnum">
                  {fmt(items.length)} / {fmt(total)}
                </span>
              </button>
            )}
          </div>
          <ContextInspector hit={context?.hit ?? null} terms={[]} excerpt={null} projectId={projectId} parallel={!!context?.hit.aligned.length} onClose={() => setContext(null)} />
        </div>
      </div>
      {appendix && <MethodAppendix projectId={projectId} excerpts onClose={() => setAppendix(false)} />}
    </>
  );
}
