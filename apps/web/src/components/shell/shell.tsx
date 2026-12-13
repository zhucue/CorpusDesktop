import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Scope, SearchRef, SearchScope } from "../../api";
import { corpusBlock, corpusUsable } from "../../lib/corpusReady";
import { describeScope, useCorpora, useSubcorpora, type ScopeInfo } from "../../lib/data";
import { getProjectScope, useProjectScope } from "../../lib/scope";

function onResize(cb: () => void) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}

/** Viewport width, as the CSS breakpoints see it (contracts/p12.md §3.2). */
export function useViewportWidth(): number {
  return useSyncExternalStore(onResize, () => window.innerWidth, () => 1440);
}

/** The page of the project on screen: the part of the address after /p/:projectId. */
export const usePageId = () => useLocation().pathname.split("/")[3] ?? "overview";

/** The main column is narrower than 760 px (`main-narrow` on the shell root): count cards go compact. */
export const MainNarrowContext = createContext(false);
export const useMainNarrow = () => useContext(MainNarrowContext);

/** What the assistant drawer should know about the page it was opened from. */
export interface AssistantContext {
  label: string; // e.g. "当前检索 · 1,284 命中"
  /** 一词概览: the word on screen. */
  word?: string;
  /** The range searched, with its temporary filter. */
  scope: SearchScope | null;
  /** Search page: the search on screen and the selected hits (sent to the agent as page context). */
  search?: SearchRef;
  hit_ids?: string[];
}

interface ShellState {
  projectId: string;
  scope: Scope | null;
  setScope: (s: Scope | null) => void;
  /** An explicit pick (breadcrumb, palette): counted, so a page drops its temporary range even when the value is the same. */
  pickScope: (s: Scope) => void;
  scopePicks: number;
  scopeInfo: ScopeInfo;
  assistantOpen: boolean;
  setAssistantOpen: (open: boolean) => void;
  /** The question the drawer opened with (askOnOpen). */
  assistantPrefill: string | null;
  assistantContext: AssistantContext | null;
  setAssistantContext: (c: AssistantContext | null) => void;
  /** The saved search or statistic the workspace shows, by its id: the sidebar selects it. */
  openSaved: string | null;
  setOpenSaved: (id: string | null) => void;
  /** The page needs the width: the sidebar is folded while it is open (useFoldedSide). */
  sideFolded: boolean;
  setSideFolded: (folded: boolean) => void;
  openPalette: (query?: string) => void;
  openKeys: () => void;
}

const Ctx = createContext<ShellState | null>(null);

export function useShell(): ShellState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useShell outside AppShell");
  return v;
}

/** Safe variant for components that may render outside the shell (onboarding, tests). */
export function useOptionalShell(): ShellState | null {
  return useContext(Ctx);
}

/** Folds the sidebar while the component is on the page; it comes back as it was. */
export function useFoldedSide() {
  const fold = useOptionalShell()?.setSideFolded;
  useLayoutEffect(() => {
    fold?.(true);
    return () => fold?.(false);
  }, [fold]);
}

/**
 * Key of the routed page: a new pathname mounts a fresh page (and error boundary). The assistant's session id is
 * left out, so a new conversation getting its URL keeps its stream, input and errors (B15).
 */
export const pageKey = (pathname: string) => pathname.replace(/\/assistant\/[^/]+\/?$/, "/assistant");

/**
 * A question for the assistant from a page outside the shell (the guide's 问助手): the project opened next starts with
 * the drawer open and the question in its box.
 */
let asked: string | null = null;
export const askOnOpen = (question: string) => {
  asked = question;
};

export function ShellProvider({
  projectId,
  openPalette,
  openKeys,
  children,
}: {
  projectId: string;
  openPalette: (q?: string) => void;
  openKeys: () => void;
  children: React.ReactNode;
}) {
  // One scope per project for every page (lib/scope): stats tabs, search, breadcrumb and palette share it.
  const [scope, setScope] = useProjectScope(projectId);
  // range picks counted per project: a pick in another project leaves this one's temporary search conditions alone
  const [picks, setPicks] = useState<Record<string, number>>({});
  const scopePicks = picks[projectId] ?? 0;
  const pickScope = useCallback(
    (s: Scope) => {
      setScope(s);
      setPicks((m) => ({ ...m, [projectId]: (m[projectId] ?? 0) + 1 }));
    },
    [setScope, projectId],
  );
  const [assistantOpen, setOpen] = useState(asked !== null);
  const [assistantPrefill, setPrefill] = useState(asked);
  useEffect(() => {
    asked = null;
  }, []);
  const setAssistantOpen = useCallback((open: boolean) => {
    setOpen(open);
    setPrefill(null);
  }, []);
  const [openSaved, setOpenSaved] = useState<string | null>(null);
  const [assistantContext, setAssistantContext] = useState<AssistantContext | null>(null);
  const [sideFolded, setSideFolded] = useState(false);
  const corpora = useCorpora(projectId);
  const subcorpora = useSubcorpora(projectId);

  // Default to the first corpus that can be searched once the list arrives, else to one that soon can.
  const items = corpora.data?.items;
  useEffect(() => {
    // the range as it is now: the page inside may just have set the one of its link
    if (getProjectScope(projectId) || !items) return;
    const first = items.find(corpusUsable) ?? items.find((c) => corpusBlock(c)?.kind === "wait");
    if (first) setScope({ corpus_id: first.id });
  }, [projectId, scope, items, setScope]);

  // A range that was deleted, here or since the last visit, gives way to the default. One that a link named and is
  // gone stays: the page it opened says so.
  const had = useRef({ projectId, scope });
  const read = !!items && !!subcorpora.data && !corpora.isFetching && !subcorpora.isFetching;
  useEffect(() => {
    if (had.current.projectId !== projectId) had.current = { projectId, scope };
    if (!scope || !read) return;
    if (describeScope(scope, items!, subcorpora.data!.items).corpus) had.current = { projectId, scope };
    else if (had.current.scope === scope) setScope(null);
  }, [projectId, scope, read, items, subcorpora.data, setScope]);

  // A finished index build counts the words of subcorpora again.
  const qc = useQueryClient();
  const versions = items?.map((c) => `${c.id}:${c.index_version ?? ""}`).join();
  const seen = useRef(versions);
  useEffect(() => {
    if (seen.current && versions && seen.current !== versions) void qc.invalidateQueries({ queryKey: ["subcorpora", projectId] });
    seen.current = versions;
  }, [versions, projectId, qc]);

  const scopeInfo = useMemo(
    () => describeScope(scope, corpora.data?.items ?? [], subcorpora.data?.items ?? []),
    [scope, corpora.data, subcorpora.data],
  );

  const value: ShellState = {
    projectId,
    scope,
    setScope,
    pickScope,
    scopePicks,
    scopeInfo,
    assistantOpen,
    setAssistantOpen,
    assistantPrefill,
    assistantContext,
    setAssistantContext,
    openSaved,
    setOpenSaved,
    sideFolded,
    setSideFolded,
    openPalette,
    openKeys,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
