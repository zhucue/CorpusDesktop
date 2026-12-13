import { useQuery } from "@tanstack/react-query";
import { Modal } from "antd";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { MAX_PAGE_SIZE, api, type KbDocument, type Page, type StatMethod, type Term } from "../../api";
import { useIsDemo } from "../../features/demo/demo";
import { knowledgeHref } from "../../features/knowledge/data";
import { useSaved } from "../../features/results/data";
import { methodLabels } from "../../features/stats/methodLabels";
import { corpusState } from "../../lib/corpusReady";
import { canEdit, listOf, useCorpora, useMe, useProject, useProjects, useSubcorpora } from "../../lib/data";
import { fmtCount } from "../../lib/format";
import { useDebounced } from "../../lib/useDebounced";
import { useTheme } from "../../theme/theme";
import { Icon, type IconName } from "../Icon";
import { kbDocIcon, kbIcon, pageIcon, savedIcon, statIcon } from "../iconSets";
import { useLogout } from "../shell/AccountMenu";
import { FeedbackDialog } from "../shell/Feedback";
import { NewProjectDialog } from "../shell/NewProjectDialog";
import type { OpenRequest } from "../shell/openRequest";
import { routes, savedHref } from "../shell/routes";
import { useShell } from "../shell/shell";

interface Item {
  group: string;
  label: string;
  meta?: string;
  icon: IconName;
  run: () => void;
}

/** The command palette (contracts/p16.md 3.4): every section, project, range, saved result and action by name. */
export default function CommandPalette({ open, initial, onClose }: { open: boolean; initial: string; onClose: () => void }) {
  const navigate = useNavigate();
  const loc = useLocation();
  const { projectId, scope, scopeInfo, pickScope, openKeys } = useShell();
  const { mode, toggle: toggleTheme } = useTheme();
  const logout = useLogout();
  const me = useMe();
  const project = useProject();
  const projects = useProjects();
  const corpora = useCorpora(projectId);
  const subcorpora = useSubcorpora(projectId);
  const saved = useSaved(open ? projectId : undefined, { page_size: MAX_PAGE_SIZE });
  // Demo visitor: page jumps, corpus switching and saved results only (contracts/p12.md §1.2).
  const isDemo = useIsDemo();
  const [q, setQ] = useState(initial);
  const [active, setActive] = useState(0);
  const [dialog, setDialog] = useState<"project" | "feedback" | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ(initial);
      setActive(0);
      setTimeout(() => inputRef.current?.select(), 0);
    }
  }, [open, initial]);

  const go = (to: string, ask?: OpenRequest) => () => navigate(to, ask && { state: { open: ask } });
  /** 账号 and 管理后台 lead back to this page. */
  const leave = (to: string) => () => navigate(to, { state: { back: loc.pathname + loc.search } });
  const editable = canEdit(project.data) && !isDemo;
  const methods = (Object.keys(methodLabels) as StatMethod[]).filter((m) => m !== "translations" || scopeInfo.corpus?.parallel);
  const current = (m: string, on: boolean) => (on ? `当前 · ${m}` : m);
  const named = (group: string) => (label: string, icon: IconName, run: () => void, meta?: string): Item => ({ group, label, icon, run, meta });
  const section = named("分区");
  const action = named("操作");
  const items: Item[] = [
    section("概览", pageIcon.overview, go(routes.overview(projectId))),
    section("语料", pageIcon.corpora, go(routes.corpora(projectId))),
    section("检索", pageIcon.search, go(routes.search(projectId))),
    section("一词概览", pageIcon.word, go(routes.word(projectId))),
    ...methods.map((m) => section(methodLabels[m], statIcon[m] ?? pageIcon.stats, go(routes.stats(projectId, m)), "统计")),
    section("标注", pageIcon.annotate, go(routes.annotate(projectId))),
    section("资料", pageIcon.knowledge, go(routes.knowledge(projectId))),
    section("摘录", pageIcon.excerpts, go(routes.excerpts(projectId))),
    section("最近结果", pageIcon.results, go(routes.results(projectId))),
    section("全部任务", pageIcon.jobs, go(routes.jobs(projectId))),
    section("全部对话", pageIcon.assistant, go(routes.assistant(projectId))),
    ...(isDemo ? [] : (projects.data?.items ?? [])).map((p) => named("课题")(p.name, "folder", go(routes.overview(p.id)), p.id === projectId ? "当前" : undefined)),
    ...(corpora.data?.items ?? []).map((c) =>
      named("语料与子库")(
        c.name,
        "db",
        () => pickScope({ corpus_id: c.id }),
        current(corpusState(c) ?? `${fmtCount(c.stats.tokens)} 词`, !!scope && "corpus_id" in scope && scope.corpus_id === c.id),
      ),
    ),
    ...(subcorpora.data?.items ?? []).map((s) =>
      named("语料与子库")(s.name, "filter", () => pickScope({ subcorpus_id: s.id }), current(`${fmtCount(s.stats.tokens)} 词`, !!scope && "subcorpus_id" in scope && scope.subcorpus_id === s.id)),
    ),
    ...(saved.data?.items ?? []).map((s) => named("保存的检索与统计")(s.name, savedIcon[s.kind], go(savedHref(projectId, s)), s.summary)),
    ...(editable || (me.data?.is_admin && !isDemo) ? [action("上传语料", "upload", go(routes.corpora(projectId), "upload"))] : []),
    ...(editable ? [action("新建子库", "filter", go(routes.corpora(projectId), "subcorpus")), action("新建标注层", pageIcon.annotate, go(routes.annotate(projectId), "layer"))] : []),
    ...(isDemo
      ? []
      : [
          action("新建课题", "plus", () => setDialog("project")),
          action("课题设置", pageIcon.settings, go(routes.settings(projectId))),
          action("成员", "users", go(routes.settings(projectId, "members"))),
          action("账号", "key", leave(routes.account)),
          action("数据与隐私", "shield", leave(routes.privacy)),
        ]),
    action("切换深色模式", mode === "dark" ? "moon" : "sun", toggleTheme),
    action("快捷键", "keyboard", openKeys),
    action("帮助", "bookopen", go(routes.help(projectId))),
    ...(isDemo ? [] : [action("反馈问题", "feedback", () => setDialog("feedback"))]),
    ...(me.data?.is_admin ? [action("管理后台", "server", leave(routes.admin()))] : []),
    ...(isDemo ? [] : [action("退出", "logout", () => void logout())]),
  ];

  const needle = q.trim().toLowerCase();
  const kbQ = useDebounced(q.trim(), 250);
  const kbOn = open && Array.from(kbQ).length >= 2 && !isDemo;
  const kbDocs = useQuery({
    queryKey: ["palette-kb-docs", projectId, kbQ],
    queryFn: async () => listOf(await api.get<KbDocument[] | Page<KbDocument>>(`/projects/${projectId}/kb/documents`, { q: kbQ, page_size: 8 })),
    enabled: kbOn,
    staleTime: 30_000,
    meta: { background: true },
  });
  const kbTerms = useQuery({
    queryKey: ["palette-kb-terms", projectId, kbQ],
    queryFn: async () => listOf(await api.get<Term[] | Page<Term>>(`/projects/${projectId}/kb/terms`, { q: kbQ, page_size: 8 })),
    enabled: kbOn,
    staleTime: 30_000,
    meta: { background: true },
  });
  const kindName: Record<string, string> = { literature: "文献", url: "网页", guideline: "规范", note: "笔记" };
  // matched by the server: shown without the local text filter
  const remote: Item[] = kbOn
    ? [
        ...(kbDocs.data ?? []).slice(0, 8).map((d) => named("文献")(d.title, kbDocIcon(d.kind, d.source, d.title), go(knowledgeHref(projectId, { doc: d.id })), kindName[d.kind] ?? d.kind)),
        ...(kbTerms.data ?? []).slice(0, 8).map((t) => named("术语")(t.term, kbIcon.term, go(knowledgeHref(projectId, { tab: "terms", term: t.id, tq: t.term })), t.translations?.[0]?.text ?? t.language)),
      ]
    : [];
  const shown = [...(needle ? items.filter((it) => `${it.group} ${it.label} ${it.meta ?? ""}`.toLowerCase().includes(needle)) : items), ...remote];
  const groups: [string, { it: Item; idx: number }[]][] = [];
  shown.forEach((it, idx) => {
    let g = groups.find((x) => x[0] === it.group);
    if (!g) groups.push((g = [it.group, []]));
    g[1].push({ it, idx });
  });
  const at = Math.min(active, shown.length - 1);

  function pick(it: Item | undefined) {
    if (!it) return;
    onClose();
    it.run();
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Tab") {
      e.preventDefault();
      if (!shown.length) return;
      const up = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey);
      const next = (at + (up ? -1 : 1) + shown.length) % shown.length;
      setActive(next);
      listRef.current?.querySelector(`#cmd-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(shown[at]);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onCancel={onClose}
        footer={null}
        closable={false}
        width={640}
        style={{ top: "12vh" }}
        className="cmdk"
        destroyOnHidden
      >
        <div className="cmdk-in">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            placeholder="搜索分区、课题、语料、保存的检索与统计、文献、术语"
            aria-label="搜索"
            aria-controls="cmdk-list"
            aria-activedescendant={shown.length ? `cmd-${at}` : undefined}
            autoComplete="off"
            autoFocus
          />
          <kbd>Esc</kbd>
        </div>
        <div className="cmdk-list" id="cmdk-list" role="listbox" ref={listRef}>
          {shown.length === 0 && <div className="cmdk-empty">没有匹配“{q}”的结果</div>}
          {groups.map(([g, list]) => (
            <div key={g} role="group" aria-label={g}>
              <div className="cmdk-group">{g}</div>
              {list.map(({ it, idx }) => (
                <div
                  key={idx}
                  id={`cmd-${idx}`}
                  role="option"
                  aria-selected={idx === at}
                  className={`cmdk-item ${idx === at ? "on" : ""}`}
                  onMouseMove={() => setActive(idx)}
                  onClick={() => pick(it)}
                >
                  <Icon name={it.icon} />
                  <span>{it.label}</span>
                  {it.meta && <span className="meta" title={it.meta}>{it.meta}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="dlg-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </Modal>
      <NewProjectDialog open={dialog === "project"} onClose={() => setDialog(null)} />
      <FeedbackDialog open={dialog === "feedback"} onClose={() => setDialog(null)} />
    </>
  );
}
