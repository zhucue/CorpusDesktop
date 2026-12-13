import { Spin } from "antd";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { GetAccountDialog, useEndDemo, useIsDemo } from "../../features/demo/demo";
import { useProjectId } from "../../lib/data";
import { readJson, writeJson } from "../../lib/storage";
import { ErrorBoundary } from "../common/ErrorBoundary";
import CommandPalette from "../global/CommandPalette";
import { EvidenceBasket, EvidenceProvider } from "../global/evidence";
import KeysOverlay from "../global/KeysOverlay";
import { TaskTray } from "../global/TaskTray";
import { MainNarrowContext, pageKey, ShellProvider, usePageId, useShell, useViewportWidth } from "./shell";
import SideNav from "./SideNav";

export { PageHeader } from "./PageHeader";

const AssistantDrawer = lazy(() => import("../../features/assistant/AssistantDrawer"));

function typing(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable='true']");
}

const SIDEBAR_KEY = "sidebar-collapsed";
/** Opening the assistant at this width or less folds the sidebar while the drawer is open. */
const FOLD_WITH_ASSISTANT = 1520;
/** Below this width the sidebar starts folded when the user has not chosen. */
const FOLD_BY_DEFAULT = 1280;

/**
 * Sidebar state: the user's choice (button or `[`) is kept in localStorage; opening the assistant up to 1520 folds an
 * expanded sidebar without touching that choice, and a toggle while the drawer is open holds until it closes.
 */
function useSideFold(drawer: boolean, vw: number): { rail: boolean; toggle: () => void } {
  const [pref, setPref] = useState<boolean | null>(() => {
    const v = readJson<unknown>(SIDEBAR_KEY, null);
    return typeof v === "boolean" ? v : null;
  });
  const [whileDrawer, setWhileDrawer] = useState<boolean | null>(null);
  useEffect(() => {
    if (!drawer) setWhileDrawer(null);
  }, [drawer]);
  const base = pref ?? vw < FOLD_BY_DEFAULT;
  const rail = drawer ? (whileDrawer ?? (vw <= FOLD_WITH_ASSISTANT || base)) : base;
  const toggle = () => {
    const next = !rail;
    setPref(next);
    writeJson(SIDEBAR_KEY, next);
    if (drawer) setWhileDrawer(next);
  };
  return { rail, toggle };
}

/** Main column width, measured: below 760 the count cards go compact (`main-narrow`). */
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

/** Demo visitors (contracts/p12.md §1.2): full-width bar above the shell, 36 px (`--banner-h`). */
function DemoBanner() {
  const endDemo = useEndDemo();
  const [account, setAccount] = useState(false);
  return (
    <div className="demo-bar">
      <span className="grow">示例课题，只能浏览和检索</span>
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
  const side = useSideFold(drawer, vw);
  const mainRef = useRef<HTMLElement>(null);
  const narrow = useMeasureNarrow(mainRef);
  const toggleSide = useRef(side.toggle);
  toggleSide.current = side.toggle;

  useEffect(() => {
    if (!panel) return;
    const close = (e: MouseEvent) => {
      // Element, not HTMLElement: a press on the button's SVG icon is inside too (then the button's click toggles it)
      if (!(e.target instanceof Element) || !e.target.closest(".side-tool-host")) setPanel(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [panel]);
  useEffect(() => setPanel(null), [loc.pathname]);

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

  const cls = ["app", drawer && "has-asst", side.rail && "folded", narrow && "main-narrow", demo && "demo"].filter(Boolean).join(" ");
  const tools = (
    <>
      <TaskTray projectId={projectId} rail={side.rail} open={panel === "tray"} onToggle={() => setPanel(panel === "tray" ? null : "tray")} />
      <EvidenceBasket projectId={projectId} rail={side.rail} open={panel === "ev"} onToggle={() => setPanel(panel === "ev" ? null : "ev")} />
    </>
  );
  return (
    <MainNarrowContext.Provider value={narrow}>
      {demo && <DemoBanner />}
      <div className={cls}>
        <SideNav rail={side.rail} onToggle={side.toggle} tools={tools} />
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
        <CommandPalette open={palette.open} initial={palette.q} onClose={() => setPalette({ open: false, q: "" })} />
        <KeysOverlay open={keys} page={page} onClose={() => setKeys(false)} />
      </EvidenceProvider>
    </ShellProvider>
  );
}
