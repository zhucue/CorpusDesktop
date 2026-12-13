import { useIsFetching, useIsMutating, useQueryClient } from "@tanstack/react-query";
import { Dropdown, Input, Spin, Tooltip, type InputRef, type MenuProps } from "antd";
import { LogIn, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api } from "../../api";
import { DemoGuard, GetAccountDialog, useEndDemo, useIsDemo } from "../../features/demo/demo";
import { corpusState } from "../../lib/corpusReady";
import { useCorpora, useMe, useProject, useProjectId, useProjects, useSubcorpora } from "../../lib/data";
import { readJson, writeJson } from "../../lib/storage";
import { useTheme } from "../../theme/theme";
import { Avatar, Monogram, Tip } from "../common";
import { BrandMark } from "../common/BrandMark";
import { ErrorBoundary } from "../common/ErrorBoundary";
import CommandPalette from "../global/CommandPalette";
import { EvidenceBasket, EvidenceProvider } from "../global/evidence";
import KeysOverlay from "../global/KeysOverlay";
import { TaskTray } from "../global/TaskTray";
import { Icon, type IconName } from "../Icon";
import { pageIcon } from "../iconSets";
import { FeedbackButton, FeedbackDialog } from "./Feedback";
import { BarStepContext } from "./barLabel";
import { MainNarrowContext, pageKey, ShellProvider, useShell, useViewportWidth } from "./shell";

const AssistantDrawer = lazy(() => import("../../features/assistant/AssistantDrawer"));

const NAV: [string, string, IconName][] = [
  ["corpora", "语料库", pageIcon.corpora],
  ["search", "检索", pageIcon.search],
  ["stats", "统计", pageIcon.stats],
  ["annotate", "标注", pageIcon.annotate],
  ["knowledge", "知识库", pageIcon.knowledge],
  ["assistant", "助手", pageIcon.assistant],
  ["jobs", "任务", pageIcon.jobs],
];
export function usePageId(): string {
  return useLocation().pathname.split("/")[3] ?? "corpora";
}

function typing(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable='true']");
}

/** B16 tooltip on the right of the 60 px icon rail; nothing while the sidebar shows its labels. */
function RailTip({ title, show, children }: { title: React.ReactNode; show: boolean; children: React.ReactElement }) {
  return (
    <Tooltip title={show ? title : null} placement="right" mouseEnterDelay={0.3}>
      {children}
    </Tooltip>
  );
}

const SIDEBAR_KEY = "sidebar-collapsed";
/**
 * Opening the assistant at this width or less folds an expanded sidebar for the time the drawer is open (contracts/p12.md
 * §3.3, §七 1): at 1440 the expanded sidebar left the results narrower than at 1280 with the rail.
 */
const FOLD_WITH_ASSISTANT = 1520;
/** Below this width the sidebar starts folded when the user has not chosen (§3.3 rule 3). */
const FOLD_BY_DEFAULT = 1120;

/**
 * Sidebar state: the user's choice (button or `[`) is kept in localStorage; opening the assistant up to 1520 folds an
 * expanded sidebar without touching that choice, and a toggle while the drawer is open holds until it closes.
 */
function useSideCollapse(drawer: boolean, vw: number): { collapsed: boolean; toggle: () => void } {
  const [pref, setPref] = useState<boolean | null>(() => {
    const v = readJson<unknown>(SIDEBAR_KEY, null);
    return typeof v === "boolean" ? v : null;
  });
  const [whileDrawer, setWhileDrawer] = useState<boolean | null>(null);
  useEffect(() => {
    if (!drawer) setWhileDrawer(null);
  }, [drawer]);
  const base = pref ?? vw < FOLD_BY_DEFAULT;
  const collapsed = drawer ? (whileDrawer ?? (vw <= FOLD_WITH_ASSISTANT || base)) : base;
  const toggle = () => {
    const next = !collapsed;
    setPref(next);
    writeJson(SIDEBAR_KEY, next);
    if (drawer) setWhileDrawer(next);
  };
  return { collapsed, toggle };
}

/** Main column width, measured: below 760 the count cards go compact (§3.2 `main-narrow`). */
function useMeasureNarrow(ref: React.RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < 760));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

/**
 * Topbar compaction by the width the bar actually has (side, drawer and page actions all change it), not by the
 * viewport. Cumulative steps, styled as `fit-1` … `fit-7` on the bar:
 * 1 palette trigger as an icon · 2 has-asst rule: tools into 更多, tighter spacing (with the drawer open the project
 * crumb also keeps only its monogram) · 3 page-action labels hidden · 4 project crumb as its monogram, the 不限子库
 * placeholder as its chevron, 助手 as an icon, tighter page controls · 5 every page button as an icon, crumbs may shrink
 * to a readable minimum · 6 one compact scope button: no project crumb, the corpus shortened, the subcorpus as its
 * chevron · 7 page title hidden. The crumbs keep their full names (each up to its max width) through
 * step 3, so the bar runs out of room and steps up before a name is cut to a few characters. The open drawer sets
 * step 2 as the floor (§3.2). The bar steps up while it overflows and back down once the width it needed is there.
 */
const BAR_STEPS = 7;
const STEP_CLASS = Array.from({ length: BAR_STEPS + 1 }, (_, n) => Array.from({ length: n }, (_, i) => ` fit-${i + 1}`).join(""));
function useBarFit(floor: number) {
  const ref = useRef<HTMLElement>(null);
  const [level, setLevel] = useState(0);
  const need = useRef<number[]>([]);
  const step = Math.max(level, floor);
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    fit.current = () => {
      const el = ref.current;
      if (!el) return;
      if (el.scrollWidth > el.clientWidth + 1) {
        if (step < BAR_STEPS) {
          need.current[step] = el.scrollWidth;
          setLevel(step + 1);
        }
      } else if (step > floor && el.clientWidth >= (need.current[step - 1] ?? 0)) setLevel(step - 1);
    };
    fit.current();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => fit.current());
    ro.observe(el);
    const actions = el.querySelector(".tb-actions");
    if (actions) ro.observe(actions);
    return () => ro.disconnect();
  }, []);
  return [ref, step] as const;
}

const glyph = { className: "ic", size: 16, strokeWidth: 2, "aria-hidden": true } as const;

function NavList({ items, projectId, collapsed }: { items: [string, string, IconName][]; projectId: string; collapsed: boolean }) {
  const page = usePageId();
  const ref = useRef<HTMLElement>(null);
  const [ink, setInk] = useState<{ y: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const a = ref.current?.querySelector<HTMLAnchorElement>('a[aria-current="page"]');
    setInk(a ? { y: a.offsetTop, h: a.offsetHeight } : null);
  }, [page, collapsed]);
  return (
    <nav className="nav" ref={ref} aria-label={items.length > 1 ? "主导航" : "设置"}>
      <span
        className="nav-ink"
        aria-hidden
        style={{ opacity: ink ? 1 : 0, transform: `translateY(${ink?.y ?? 0}px)`, height: ink?.h ?? 40 }}
      />
      {items.map(([key, label, icon]) => (
        <RailTip key={key} title={label} show={collapsed}>
          <NavLink to={`/p/${projectId}/${key}`} aria-current={page === key ? "page" : undefined} aria-label={label}>
            <Icon name={icon} size={18} />
            <span className="nav-txt">{label}</span>
          </NavLink>
        </RailTip>
      ))}
    </nav>
  );
}

const ROLE_LABEL = { owner: "负责人", editor: "编辑者", annotator: "标注者", viewer: "查看者" } as const;

function SideNav({ collapsed, onToggle, tools }: { collapsed: boolean; onToggle: () => void; tools: React.ReactNode }) {
  const projectId = useProjectId();
  const project = useProject();
  const me = useMe();
  const demo = useIsDemo();
  const endDemo = useEndDemo();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { openPalette } = useShell();
  const name = project.data?.name ?? "";
  const roleLabel = ROLE_LABEL[project.data?.role ?? "viewer"];
  const who = me.data?.display_name || me.data?.email || "";

  async function logout() {
    try {
      await api.post("/auth/logout");
    } finally {
      qc.clear();
      navigate("/login", { replace: true });
    }
  }

  return (
    <aside className="side">
      <div className="side-head">
        <RailTip title="语料研究平台" show={collapsed}>
          <Link className="brand" to={`/p/${projectId}/corpora`} aria-label="语料研究平台">
            <BrandMark />
            <span className="brand-txt">语料研究平台</span>
          </Link>
        </RailTip>
        <RailTip title={collapsed ? "展开侧栏（[）" : "收起侧栏（[）"} show>
          <button className="btn ghost icon side-toggle" type="button" aria-label={collapsed ? "展开侧栏" : "收起侧栏"} aria-expanded={!collapsed} onClick={onToggle}>
            {collapsed ? <PanelLeftOpen {...glyph} /> : <PanelLeftClose {...glyph} />}
          </button>
        </RailTip>
      </div>
      <RailTip title={`${name} · 切换项目`} show={collapsed}>
        <span className="ps-host">
          <DemoGuard action="switchProject">
            <button className="btn project-switch" type="button" onClick={() => openPalette("项目")} aria-label="切换项目">
              <span className="row" style={{ gap: 8, minWidth: 0 }}>
                <Monogram name={name || "项目"} size="lg" />
                <span className="ellipsis ps-name">{name}</span>
              </span>
              <Icon name="down" size={14} className="ps-chev" />
            </button>
          </DemoGuard>
        </span>
      </RailTip>
      <NavList items={NAV} projectId={projectId} collapsed={collapsed} />
      <div className="side-spacer" />
      {tools}
      {!demo && <NavList items={[["settings", "设置", pageIcon.settings]]} projectId={projectId} collapsed={collapsed} />}
      {demo ? (
        <div className="me">
          <span className="grow sm muted me-info">未登录</span>
          <RailTip title="登录" show={collapsed}>
            <button className="btn s me-login" type="button" aria-label="登录" onClick={() => void endDemo()}>
              <LogIn {...glyph} className="ic me-login-ic" />
              <span className="me-info">登录</span>
            </button>
          </RailTip>
        </div>
      ) : (
        <div className="me">
          <RailTip title={`${who} · ${roleLabel}`} show={collapsed}>
            <span className="me-av">
              <Avatar name={who || "?"} />
            </span>
          </RailTip>
          <div className="sm grow me-info" style={{ minWidth: 0 }}>
            <div className="ellipsis" style={{ fontWeight: 500 }}>
              {who}
            </div>
            <div className="muted small">{roleLabel}</div>
          </div>
          <Tip title="退出登录">
            <button className="btn ghost icon me-out" type="button" aria-label="退出登录" onClick={logout}>
              <Icon name="logout" />
            </button>
          </Tip>
        </div>
      )}
    </aside>
  );
}

/** Demo visitors (contracts/p12.md §1.2): full-width bar above the shell, 36 px (`--banner-h`). */
function DemoBanner() {
  const endDemo = useEndDemo();
  const [account, setAccount] = useState(false);
  return (
    <div className="demo-bar">
      <span className="grow">示例项目，只能浏览和检索</span>
      <button className="btn xs ghost" type="button" onClick={() => setAccount(true)}>
        获取账号
      </button>
      <button className="btn xs p" type="button" onClick={() => void endDemo()}>
        登录
      </button>
      <GetAccountDialog open={account} onClose={() => setAccount(false)} />
    </div>
  );
}

type CrumbGroup = "项目" | "语料库" | "子库";
const NEW_PROJECT = "__new__";
const ANY_SUB = "__any__";

/** Menu entries of one breadcrumb segment: projects, the project's corpora, or the subcorpora of the corpus in scope. */
function useCrumbMenu(group: CrumbGroup): { items: MenuProps["items"]; selected: string[]; pick: (key: string) => void } {
  const { projectId, scopeInfo, pickScope: setScope } = useShell();
  const projects = useProjects();
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const navigate = useNavigate();
  const page = usePageId();
  if (group === "项目")
    return {
      items: [
        ...(projects.data?.items ?? []).map((p) => ({ key: p.id, label: p.name, icon: <Icon name="folder" size={14} /> })),
        { type: "divider" as const },
        { key: NEW_PROJECT, label: "新建项目", icon: <Icon name="plus" size={14} /> },
      ],
      selected: [projectId],
      pick: (key) => {
        if (key === NEW_PROJECT) navigate("/onboarding");
        else if (key !== projectId) navigate(`/p/${key}/${NAV.some(([k]) => k === page) || page === "settings" || page === "help" ? page : "corpora"}`);
      },
    };
  if (group === "语料库")
    return {
      items: (corpora.data?.items ?? []).map((c) => ({
        key: c.id,
        label: c.project_id === null ? `${c.name}（内置）` : c.name,
        icon: <Icon name="library" size={14} />,
        extra: corpusState(c),
      })),
      selected: scopeInfo.corpus ? [scopeInfo.corpus.id] : [],
      pick: (key) => setScope({ corpus_id: key }),
    };
  const corpusId = scopeInfo.corpus?.id;
  return {
    items: [
      { key: ANY_SUB, label: "不限子库" },
      ...(subs.data?.items ?? []).filter((s) => s.corpus_id === corpusId).map((s) => ({ key: s.id, label: s.name, icon: <Icon name="filter" size={14} /> })),
    ],
    selected: [scopeInfo.subcorpus?.id ?? ANY_SUB],
    pick: (key) => {
      if (key === ANY_SUB) {
        if (corpusId) setScope({ corpus_id: corpusId });
      } else setScope({ subcorpus_id: key });
    },
  };
}

const CRUMB_CLASS: Record<CrumbGroup, string> = { 项目: "c-project", 语料库: "c-corpus", 子库: "c-sub" };

/** Menus longer than this get a name filter at the top. */
const CRUMB_FILTER_AT = 8;

function Crumb({ group, label, last, placeholder, mono }: { group: CrumbGroup; label: string; last: boolean; placeholder?: boolean; mono?: boolean }) {
  const menu = useCrumbMenu(group);
  const demo = useIsDemo();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const filterRef = useRef<InputRef>(null);
  const all = menu.items ?? [];
  const long = all.filter((i) => i && "label" in i).length > CRUMB_FILTER_AT;
  const needle = q.trim().toLowerCase();
  const items = needle ? all.filter((i) => i && "label" in i && String(i.label).toLowerCase().includes(needle)) : all;
  const show = (o: boolean) => {
    setOpen(o);
    if (!o) setQ("");
    else if (long) setTimeout(() => filterRef.current?.focus(), 0);
  };
  // the full name on hover once the bar has to shorten it
  const button = (
    <button type="button" className={`crumb ${last ? "last" : ""} ${placeholder ? "placeholder" : ""}`} aria-haspopup="menu" aria-label={`切换${group}：${label}`} title={label}>
      {mono && <Monogram name={label || "项目"} />}
      <span className="crumb-lbl">{label}</span>
      <Icon name="down" size={12} className="crumb-chev" />
    </button>
  );
  // The demo visitor has one project: switching is gated like the sidebar's project button.
  if (demo && group === "项目") return <DemoGuard action="switchProject">{button}</DemoGuard>;
  return (
    <Dropdown
      trigger={["click"]}
      open={open}
      onOpenChange={show}
      menu={{
        items,
        selectable: true,
        selectedKeys: menu.selected,
        onClick: ({ key }) => {
          show(false);
          menu.pick(key);
        },
        style: { maxHeight: 360, overflowY: "auto" },
      }}
      popupRender={
        long
          ? (node) => (
              <div className="crumb-pop">
                <Input ref={filterRef} size="small" allowClear placeholder={`筛选${group}`} aria-label={`筛选${group}`} value={q} onChange={(e) => setQ(e.target.value)} />
                {items.length ? node : <div className="crumb-none">无匹配</div>}
              </div>
            )
          : undefined
      }
    >
      {button}
    </Dropdown>
  );
}

/** Breadcrumb scope bar: 项目 › 语料库 › 子库; each segment opens a menu that switches it. */
export function ScopeCrumbs({ depth = 3 }: { depth?: 1 | 3 }) {
  const project = useProject();
  const { scopeInfo } = useShell();
  const name = project.data?.name ?? "";
  const segs: { label: string; group: CrumbGroup; placeholder?: boolean; mono?: boolean }[] = [{ label: name, group: "项目", mono: true }];
  if (depth === 3) {
    segs.push(scopeInfo.corpus ? { label: scopeInfo.corpus.name, group: "语料库" } : { label: "选择语料库", group: "语料库", placeholder: true });
    if (scopeInfo.subcorpus) segs.push({ label: scopeInfo.subcorpus.name, group: "子库" });
    else if (scopeInfo.corpus) segs.push({ label: "不限子库", group: "子库", placeholder: true });
  }
  return (
    <nav className="crumbs" aria-label="范围">
      {segs.map((s, i) => (
        <span key={s.group} className={`row crumb-seg ${CRUMB_CLASS[s.group]}`} style={{ gap: 2, minWidth: 0 }}>
          {i > 0 && <Icon name="right" className="sep" />}
          <Crumb group={s.group} label={s.label} last={i === segs.length - 1} placeholder={s.placeholder} mono={s.mono} />
        </span>
      ))}
    </nav>
  );
}

export function PageHeader({
  title,
  actions,
  crumbs = 3,
  busy,
}: {
  title: string;
  actions?: React.ReactNode;
  crumbs?: 0 | 1 | 3;
  busy?: boolean;
}) {
  const fetching = useIsFetching({ predicate: (q) => !q.meta?.background && q.state.fetchStatus === "fetching" });
  const mutating = useIsMutating();
  const { mode, toggle } = useTheme();
  const { projectId, openPalette, openKeys, assistantOpen, setAssistantOpen } = useShell();
  const page = usePageId();
  const demo = useIsDemo();
  const [spun, setSpun] = useState(false);
  const drawer = assistantOpen && page !== "assistant";
  const [barRef, step] = useBarFit(drawer ? 2 : 0);
  const trigger = (
    <button className="cmdk-trigger" type="button" onClick={() => openPalette("")} aria-label="打开命令面板">
      <Icon name="search" size={14} />
      <span className="grow">搜索或跳转</span>
      <kbd>Ctrl K</kbd>
    </button>
  );
  return (
    <header ref={barRef} className={`topbar${STEP_CLASS[step]}${busy || fetching + mutating > 0 ? " busy" : ""}`}>
      <h1>{title}</h1>
      {crumbs > 0 && <ScopeCrumbs depth={crumbs === 1 ? 1 : 3} />}
      <div className="grow" />
      {actions && (
        <BarStepContext.Provider value={step}>
          <div className="tb-actions">{actions}</div>
        </BarStepContext.Provider>
      )}
      {page !== "assistant" && (
        <Tip title={step >= 4 ? "助手" : null}>
          <button
            className={`btn s ${assistantOpen ? "on" : "soft"}`}
            type="button"
            onClick={() => setAssistantOpen(!assistantOpen)}
            aria-pressed={assistantOpen}
            aria-label="助手"
          >
            <Icon name="spark" size={14} />
            <span className="lbl">助手</span>
          </button>
        </Tip>
      )}
      <div className="tb-tools">
        {step >= 1 ? <Tip title="搜索或跳转（Ctrl K）">{trigger}</Tip> : trigger}
        {step >= 2 ? (
          <MoreMenu demo={demo} />
        ) : (
          <>
        {!demo && <FeedbackButton />}
        <Tip title="帮助">
          <Link className={`btn ghost icon ${page === "help" ? "on" : ""}`} to={`/p/${projectId}/help`} aria-label="帮助">
            <Icon name="bookopen" />
          </Link>
        </Tip>
        <Tip title="快捷键（?）">
          <button className="btn ghost icon" type="button" aria-label="快捷键" onClick={openKeys}>
            <Icon name="keyboard" />
          </button>
        </Tip>
        <Tip title="深色 / 浅色">
          <button
            className={`btn ghost icon theme-btn ${spun ? "spin-once" : ""}`}
            type="button"
            aria-label="切换深色模式"
            onClick={() => {
              toggle();
              setSpun((s) => !s);
            }}
          >
            <Icon name={mode === "dark" ? "moon" : "sun"} />
          </button>
        </Tip>
          </>
        )}
      </div>
      <div className="topbar-prog" aria-hidden />
    </header>
  );
}


/** 更多 (⋯) from step 2 of the bar (always while the assistant drawer is open): 反馈问题 (not in the demo), 帮助, 快捷键, 切换深色模式. */
function MoreMenu({ demo }: { demo: boolean }) {
  const { projectId, openKeys } = useShell();
  const { mode, toggle } = useTheme();
  const navigate = useNavigate();
  const [feedback, setFeedback] = useState(false);
  const items: MenuProps["items"] = [
    ...(demo ? [] : [{ key: "feedback", label: "反馈问题", icon: <Icon name="feedback" size={14} /> }]),
    { key: "help", label: "帮助", icon: <Icon name="bookopen" size={14} /> },
    { key: "keys", label: "快捷键", icon: <Icon name="keyboard" size={14} /> },
    { key: "theme", label: "切换深色模式", icon: <Icon name={mode === "dark" ? "moon" : "sun"} size={14} /> },
  ];
  const pick = (key: string) => {
    if (key === "feedback") setFeedback(true);
    else if (key === "help") navigate(`/p/${projectId}/help`);
    else if (key === "keys") openKeys();
    else if (key === "theme") toggle();
  };
  return (
    <>
      <Tip title="更多">
        <span className="tip-host">
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items, onClick: ({ key }) => pick(key) }}>
            <button className="btn ghost icon" type="button" aria-label="更多" aria-haspopup="menu">
              <Icon name="more" />
            </button>
          </Dropdown>
        </span>
      </Tip>
      {!demo && <FeedbackDialog open={feedback} onClose={() => setFeedback(false)} />}
    </>
  );
}

/**
 * The inspector is a drawer over the results area (app.css); Esc closes it through its own close button, unless the
 * key belongs to a dialog, menu or dropdown.
 */
function closeInspector(e: KeyboardEvent) {
  if (e.defaultPrevented) return;
  if (e.target instanceof Element && e.target.closest(".ant-modal-root, .ant-drawer, .ant-dropdown, .ant-popover, .ant-select")) return;
  const close = document.querySelector<HTMLButtonElement>(".main .inspector .card-head button[aria-label^='关闭']");
  if (close && close.offsetParent !== null) close.click();
}

function ShellFrame() {
  const projectId = useProjectId();
  const page = usePageId();
  const loc = useLocation();
  const shell = useShell();
  const demo = useIsDemo();
  const vw = useViewportWidth();
  const [panel, setPanel] = useState<"tray" | "ev" | null>(null);
  const drawer = shell.assistantOpen && page !== "assistant";
  const side = useSideCollapse(drawer, vw);
  const mainRef = useRef<HTMLElement>(null);
  const narrow = useMeasureNarrow(mainRef);
  const toggleSide = useRef(side.toggle);
  toggleSide.current = side.toggle;

  useEffect(() => {
    if (!panel) return;
    const close = (e: MouseEvent) => {
      // Element, not HTMLElement: a press on the button's SVG icon is inside too (then the button's click toggles it)
      if (!(e.target instanceof Element) || !e.target.closest(".side-tools")) setPanel(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [panel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPanel(null);
        closeInspector(e);
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        const f = document.querySelector<HTMLElement>("[data-slash]");
        if (f) {
          e.preventDefault();
          f.focus();
        }
      } else if (e.key === "[") {
        e.preventDefault();
        toggleSide.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const cls = ["app", drawer && "has-asst", side.collapsed && "side-collapsed", narrow && "main-narrow", demo && "demo"].filter(Boolean).join(" ");
  // 任务 and 证据篮 at the foot of the sidebar; their panels open beside it (app.css .side-panel)
  const tools = (
    <div className="side-tools" role="group" aria-label="任务与证据篮">
      <TaskTray projectId={projectId} rail={side.collapsed} open={panel === "tray"} onToggle={() => setPanel(panel === "tray" ? null : "tray")} />
      <EvidenceBasket projectId={projectId} rail={side.collapsed} open={panel === "ev"} onToggle={() => setPanel(panel === "ev" ? null : "ev")} />
    </div>
  );
  return (
    <MainNarrowContext.Provider value={narrow}>
      {demo && <DemoBanner />}
      <div className={cls}>
        <SideNav collapsed={side.collapsed} onToggle={side.toggle} tools={tools} />
        <main className="main" ref={mainRef}>
          <ErrorBoundary key={pageKey(loc.pathname)} resetKey={loc.pathname}>
            <Suspense fallback={<Spin style={{ margin: 80 }} />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
        {drawer && (
          <Suspense fallback={null}>
            <AssistantDrawer onClose={() => shell.setAssistantOpen(false)} />
          </Suspense>
        )}
      </div>
    </MainNarrowContext.Provider>
  );
}

export default function AppShell() {
  const projectId = useProjectId();
  const page = usePageId();
  const [palette, setPalette] = useState<{ open: boolean; q: string }>({ open: false, q: "" });
  const [keys, setKeys] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("last-project", projectId);
    } catch {
      /* storage unavailable */
    }
  }, [projectId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setKeys(false);
        setPalette((p) => ({ open: !p.open, q: "" }));
        return;
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        setKeys((k) => !k);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ShellProvider projectId={projectId} openPalette={(q = "") => setPalette({ open: true, q })} openKeys={() => setKeys(true)}>
      <EvidenceProvider projectId={projectId}>
        <ShellFrame />
        <PaletteHost open={palette.open} q={palette.q} onClose={() => setPalette({ open: false, q: "" })} />
        <KeysOverlay open={keys} page={page} onClose={() => setKeys(false)} />
      </EvidenceProvider>
    </ShellProvider>
  );
}

function PaletteHost({ open, q, onClose }: { open: boolean; q: string; onClose: () => void }) {
  const { projectId, scope, pickScope } = useShell();
  return <CommandPalette open={open} initial={q} projectId={projectId} onClose={onClose} scope={scope} setScope={pickScope} />;
}
