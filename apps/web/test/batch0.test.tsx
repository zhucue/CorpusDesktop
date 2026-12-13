/** P14 batch 0 (contracts/p14.md 第 0 批): the web side of the defect fixes. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Corpus, KbDocument, Layer, Project, Scope, StatResult, User } from "../src/api";

const shellListeners = new Set<() => void>();
const shellStore = { scope: { corpus_id: "c-en" } as Scope | null, scopePicks: 0 };
const shell = {
  projectId: "p1",
  get scope() {
    return shellStore.scope;
  },
  get scopePicks() {
    return shellStore.scopePicks;
  },
  setScope: (s: Scope | null) => {
    shellStore.scope = s;
    shellListeners.forEach((l) => l());
  },
  pickScope: (s: Scope) => {
    shellStore.scope = s;
    shellStore.scopePicks += 1;
    shellListeners.forEach((l) => l());
  },
  scopeInfo: { corpus: null, subcorpus: null, name: "" },
  assistantOpen: false,
  setAssistantOpen: () => {},
  assistantContext: null,
  setOpenSaved: () => {},
  setAssistantContext: () => {},
  openPalette: () => {},
  openKeys: () => {},
};
function useMockShell() {
  useSyncExternalStore(
    (l) => {
      shellListeners.add(l);
      return () => shellListeners.delete(l);
    },
    () => `${JSON.stringify(shellStore.scope)}#${shellStore.scopePicks}`,
  );
  return shell;
}
vi.mock("../src/components/shell/shell", () => ({ useShell: useMockShell, useOptionalShell: useMockShell }));
vi.mock("../src/components/shell/AppShell", () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock("../src/components/global/MethodAppendix", () => ({ MethodAppendix: () => <div data-testid="appendix" /> }));

import { ExcerptsProvider } from "../src/components/global/excerpts";
import CorpusDrawer from "../src/features/corpora/CorpusDrawer";
import { TableMappingFields, useTableMapping } from "../src/features/corpora/TableMapping";
import NewLayerDialog from "../src/features/annotate/NewLayerDialog";
import SpanWorkspace from "../src/features/annotate/SpanWorkspace";
import GuidelinesTab from "../src/features/knowledge/Guidelines";
import { queryExample } from "../src/features/search/examples";
import Search from "../src/features/search/Search";
import Stats from "../src/features/stats/Stats";
import { notifiedJobs, quietJobs, submittedJobs } from "../src/lib/data";
import { ran } from "./searchMock";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const apiErr = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

const OWNER: User = { id: "u1", email: "owner@test.edu", display_name: "负责人", is_admin: false };
const corpus = (id: string, name: string, language: string): Corpus => ({
  id,
  project_id: "p1",
  name,
  language,
  description: "",
  parallel: false,
  status: "ready",
  error: null,
  stats: { tokens: 40000, sentences: 1500, documents: 50 },
  meta: { languages: [language], indexed_at: "2026-12-07T00:00:00Z" },
  index_version: "v1",
  created_at: "2026-12-01T00:00:00Z",
});
const CORPORA = [corpus("c-en", "EEB 英文", "en"), corpus("c-zh", "环保中文", "zh")];

function commonGet(path: string) {
  const project: Project = { id: "p1", name: "测试项目", role: "owner", created_at: "2026-12-01T00:00:00Z" };
  if (path === "/api/auth/me") return json(OWNER);
  if (path === "/api/projects/p1") return json(project);
  if (path === "/api/projects") return json({ items: [project], total: 1 });
  if (path === "/api/corpora") return json({ items: CORPORA, total: CORPORA.length });
  if (path === "/api/projects/p1/jobs") return json({ items: [], total: 0, counts: { running: 0, queued: 0, failed: 0, succeeded_today: 0 } });
  if (path === "/api/stats/reference-wordlists" || path.endsWith("/metadata-fields")) return json([]);
  if (path.startsWith("/api/")) return json({ items: [], total: 0 });
  return json({});
}

let navigateTo: (to: string) => void = () => {};
let currentSearch = "";
function NavProbe() {
  const nav = useNavigate();
  currentSearch = useLocation().search;
  navigateTo = (to) => void nav(to);
  return null;
}

function renderWorkspace(initialEntry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["me"], OWNER); // signed in, as the app shell guarantees
  const view = render(
    <QueryClientProvider client={qc}>
      <App>
        <ExcerptsProvider projectId="p1">
          <MemoryRouter initialEntries={[initialEntry]}>
            <NavProbe />
            <Routes>
              <Route path="/p/:projectId/stats" element={<Stats />} />
              <Route path="/p/:projectId/search" element={<Search />} />
              <Route path="/p/:projectId/kb" element={<div>知识库</div>} />
            </Routes>
          </MemoryRouter>
        </ExcerptsProvider>
      </App>
    </QueryClientProvider>,
  );
  return { ...view, qc };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  notifiedJobs.clear();
  quietJobs.clear();
  submittedJobs.clear();
  shellStore.scope = { corpus_id: "c-en" };
  shellStore.scopePicks = 0;
});

/* ---------------------------------------------------------------- 1 new layer */

describe("new span layer", () => {
  it("creates a single-annotator layer without pre-annotation unless 模型预标 is ticked", async () => {
    const posts: Record<string, unknown>[] = [];
    const estimates: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/label-sets")
        return json([{ id: "ls-err", project_id: null, name: "learner-errors", kind: "span", language: null, labels: [{ id: "时态", name: "时态" }], created_at: "" }]);
      if (p === "/api/projects/p1/layers/estimate") {
        estimates.push(JSON.parse(String(init?.body)));
        return json({ documents: 50, sentences: 1500, units: 1500, batch_size: 20, model_calls: 75, basis: "按句" });
      }
      if (p === "/api/projects/p1/layers" && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return json({ id: "L1", kind: "span", status: "ready", job_id: null });
      }
      if (p === "/api/system/info") return json({ model_host: null });
      return commonGet(p);
    });
    const created = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <NewLayerDialog open projectId="p1" initialCorpus="c-en" onClose={() => {}} onCreated={created} />
        </App>
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog", {}, WAIT);
    fireEvent.click(within(dialog).getByRole("tab", { name: /片段/ }));
    const box = await within(dialog).findByRole("checkbox", { name: "模型预标" }, WAIT);
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).queryByText(/将调用模型约/)).toBeNull();
    await waitFor(() => expect(within(dialog).getByText("学习者偏误 · 1 个")).toBeTruthy(), WAIT);

    fireEvent.click(box);
    expect(await within(dialog).findByText(/将调用模型约/, {}, WAIT)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "新建并预标" })).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(within(dialog).getByRole("button", { name: "新建" }));
    await waitFor(() => expect(created).toHaveBeenCalled(), WAIT);
    expect(posts[0]).toMatchObject({ kind: "span", mode: "single", preannotate: false, corpus_id: "c-en" });
  }, SLOW);
});

/* ---------------------------------------------------- 3 translation in sample coding */

describe("sample coding of a parallel corpus", () => {
  it("shows the aligned translation under the sentence", async () => {
    const layer = {
      id: "S1",
      project_id: "p1",
      corpus_id: "c1",
      corpus_name: "双语",
      kind: "span",
      name: "抽样",
      label_set_id: "ls1",
      source_model: "human",
      status: "ready",
      job_id: null,
      progress: { total: 1, suggested: 1, confirmed: 0, modified: 0, rejected: 0 },
      documents: { total: 1, done: 0 },
      error: null,
      created_by: "u1",
      created_at: "",
      updated_at: "",
      mode: "single",
      meta: { sample: { query: "书", scope: { corpus_id: "c1" }, aligned: null, n: 1, seed: 7, total_hits: 5, created_at: "" } },
    } as unknown as Layer;
    const span = { id: 11, document_id: "d1", sentence_index: 0, start_cp: 3, end_cp: 4, text: "书", label: "", attrs: {}, source: "sample:7", status: "suggested", model_label: "", revision: 1, annotator_id: "u1", updated_at: "" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/label-sets") return json({ items: [{ id: "ls1", project_id: "p1", name: "译法", kind: "span", language: null, labels: [{ id: "lit", name: "直译" }], created_at: "" }] });
      if (p === "/api/layers/S1/sample-items")
        return json({
          items: [
            {
              n: 1,
              span,
              document_title: "pair.tmx",
              sentence: { start_cp: 0, end_cp: 5, text: "我翻译书。" },
              aligned: [{ language: "en", text: "I translate books." }],
            },
          ],
        });
      if (p === "/api/layers/S1/sample-summary") return json({ total_hits: 5, sampled: 1, coded: 0, rejected: 0, seed: 7, labels: [] });
      return commonGet(p);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={["/p/p1/annotate?layer=S1"]}>
            <SpanWorkspace layer={layer} layers={[layer]} projectId="p1" canAnnotate canManage />
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(document.querySelector("mark")?.textContent).toBe("书"), WAIT);
    const al = document.querySelector(".sample-al")!;
    expect(al.textContent).toBe("EN · I translate books.");
  }, SLOW);
});

/* ------------------------------------------------------- 4 back to 检索 restores */

const EN_URL = "/p/p1/search?q=waste&corpus=c-en";

/** POST /search and /search/parse of a test search (two hits a page, 75 in all); else undefined */
function searchReply(path: string, init: RequestInit | undefined, bodies: Record<string, unknown>[]): Response | undefined {
  if (path === "/api/search/parse") {
    const b = JSON.parse(String(init?.body));
    return json({ ok: true, error: null, anchor: b.query ?? "", conditions: [], tokens: [] });
  }
  if (path !== "/api/search") return undefined;
  const b = JSON.parse(String(init?.body));
  bodies.push(b);
  const page = Number(b.page ?? 1);
  return json({
    search_id: "sid-1",
    ...ran(b),
    no_cross: b.no_cross ?? false,
    parse: { ok: true, error: null, anchor: b.query, conditions: [], tokens: [] },
    counts: { hits: 75, documents: 12, complete: true },
    sort_applied: true,
    items: [0, 1].map((i) => ({
      hit_id: `h-${page}-${i}`,
      document_id: "d1",
      document_title: `报告 ${page}-${i}`,
      sentence_index: i,
      left: "reduce food ",
      match: String(b.query),
      right: " in estates",
      start_cp: 10,
      end_cp: 15,
      metadata: {},
      aligned: [],
    })),
    page,
    page_size: 50,
  });
}

function mockSearch(bodies: Record<string, unknown>[], extra?: (path: string, init?: RequestInit) => Response | undefined) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://x");
    return extra?.(url.pathname, init) ?? searchReply(url.pathname, init, bodies) ?? commonGet(url.pathname);
  });
}

const settled = () => waitFor(() => expect(document.querySelector(".kwic-scroll")?.getAttribute("style") ?? "").toContain("opacity: 1"), WAIT);

describe("back to 检索", () => {
  it("shows the search as it was left: query, page and results, without searching again", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockSearch(bodies);
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!);
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ page: 2 }), WAIT);
    await settled();
    expect(screen.getByText("报告 2-0")).toBeTruthy();
    const sent = bodies.length;

    navigateTo("/p/p1/kb");
    await screen.findByText("知识库", {}, WAIT);
    navigateTo("/p/p1/search");
    await settled();
    expect((screen.getByLabelText("查询式") as HTMLInputElement).value).toBe("waste");
    expect(screen.getByText("报告 2-0")).toBeTruthy();
    expect(document.querySelector('button[aria-current="page"]')?.textContent).toBe("2");
    // the address is the search's own link again, and nothing was sent
    await waitFor(() => {
      expect(new URLSearchParams(currentSearch).get("q")).toBe("waste");
    }, WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(bodies).toHaveLength(sent);
  }, SLOW);

  it("after a range change elsewhere, behaves as a range change on the page: nothing is searched by itself", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockSearch(bodies);
    renderWorkspace(EN_URL);
    await waitFor(() => expect(bodies).toHaveLength(1), WAIT);
    await settled();
    navigateTo("/p/p1/kb");
    await screen.findByText("知识库", {}, WAIT);
    shell.pickScope({ corpus_id: "c-zh" });
    navigateTo("/p/p1/search");
    await waitFor(() => expect((screen.getByLabelText("查询式") as HTMLInputElement).value).toBe("waste"), WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(bodies).toHaveLength(1);
  }, SLOW);
});

/* ---------------------------------------------------------------- 8 examples */

describe("query examples", () => {
  it("follow the corpus language", () => {
    expect(queryExample(CORPORA[1])).toBe("需要/v +工作");
    expect(queryExample(CORPORA[0])).toBe("take/v +place");
    expect(queryExample({ language: "zh-en", meta: { languages: ["zh", "en"] } })).toBe("需要/v +工作");
    expect(queryExample({ language: "fr" })).toBe("langue/n");
    expect(queryExample({ language: "auto", meta: { languages: ["de"] } })).toBe("Sprache/n");
    expect(queryExample(null)).toBe("需要/v +工作");
  });

  it("the query box shows the example of the corpus searched", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    mockSearch([]);
    renderWorkspace("/p/p1/search");
    const input = await screen.findByLabelText("查询式", {}, WAIT);
    await waitFor(() => expect(input.getAttribute("placeholder")).toBe("take/v +place"), WAIT);
  }, SLOW);
});

/* ------------------------------------------------- 5 saved result of another range */

const NGRAM: StatResult = {
  id: "ang-1",
  project_id: "p1",
  method: "ngrams",
  params: { scope: { corpus_id: "c-en" }, n: 3, contains: "waste", min_freq: 1, min_range: 1 },
  scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" },
  index_version: "v1",
  totals: { tokens: 35401, ngram_tokens: 35301, types: 29100, docs: 50, rows_total: 1, hidden: 0, rows_visible: 1 },
  columns: [
    { key: "rank", label: "名次", type: "number" },
    { key: "ngram", label: "n-gram", type: "string" },
    { key: "freq", label: "频次", type: "number" },
    { key: "range", label: "文档数", type: "number" },
  ],
  rows: [{ key: "municipal solid waste", hidden: false, values: { rank: 1, ngram: "municipal solid waste", freq: 64, range: 27 }, search: { query: "municipal solid waste", scope: { corpus_id: "c-en" } } }],
  row_count: 1,
  paging: { page: 1, page_size: 100, total: 1, show_hidden: false },
  created_at: "2026-12-09T10:00:00Z",
};

describe("opening a saved result", () => {
  it("keeps the project range, says the result's range differs and offers to switch", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/stats/ang-1") return json(NGRAM);
      return commonGet(p);
    });
    renderWorkspace("/p/p1/stats?stat=ang-1");
    expect(await screen.findByText("与当前范围「环保中文」不同", {}, WAIT)).toBeTruthy();
    expect(shellStore.scope).toEqual({ corpus_id: "c-zh" });
    expect(screen.getByText("municipal solid waste")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "按此范围继续" }));
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-en" }), WAIT);
    await waitFor(() => expect(screen.queryByText(/与当前范围/)).toBeNull(), WAIT);
    expect(screen.getByText("municipal solid waste")).toBeTruthy();
  }, SLOW);

  it("says nothing when the result is of the current range", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/stats/ang-1") return json(NGRAM);
      return commonGet(p);
    });
    renderWorkspace("/p/p1/stats?stat=ang-1");
    expect(await screen.findByText("municipal solid waste", {}, WAIT)).toBeTruthy();
    expect(screen.queryByText(/与当前范围/)).toBeNull();
    expect(screen.queryByRole("button", { name: "按此范围继续" })).toBeNull();
  }, SLOW);
});

/* ------------------------------------------------------------- 6 guideline conflicts */

describe("guideline save conflict", () => {
  it("keeps the whole local draft, including text typed while the latest version loads, merges it and saves what was sent", async () => {
    const v1 = {
      id: "g1",
      project_id: "p1",
      kind: "guideline",
      title: "偏误规范",
      body: "规则一",
      meta: { label_set_id: "ls1" },
      status: "ready",
      updated_at: "2026-12-11T01:00:00Z",
    } as unknown as KbDocument;
    let server = v1;
    let hold = false;
    let release: (() => void) | null = null;
    let holdPatch = false;
    let releasePatch: (() => void) | null = null;
    const patches: Record<string, unknown>[] = [];
    const sets = [
      { id: "ls1", project_id: "p1", name: "偏误", kind: "span", language: null, labels: [{ id: "a", name: "A" }], created_at: "" },
      { id: "ls2", project_id: "p1", name: "译法", kind: "span", language: null, labels: [{ id: "b", name: "B" }], created_at: "" },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/kb/documents/g1" && init?.method === "PATCH") {
        const b = JSON.parse(String(init.body));
        patches.push(b);
        if (b.base_updated_at !== server.updated_at) return apiErr(409, "GUIDELINE_CONFLICT", "规范已被他人更新，请载入最新版本后合并");
        if (holdPatch) await new Promise<void>((r) => (releasePatch = r));
        server = { ...server, title: b.title, body: b.body, meta: b.meta, updated_at: "2026-12-11T03:00:00Z" };
        return json(server);
      }
      if (p === "/api/kb/documents/g1") {
        if (hold) await new Promise<void>((r) => (release = r));
        return json(server);
      }
      if (p === "/api/label-sets") return json(sets);
      return commonGet(p);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <GuidelinesTab projectId="p1" docs={[v1]} editable selected="g1" onSelect={() => {}} />
        </App>
      </QueryClientProvider>,
    );
    const editor = () => screen.getByLabelText("规范正文") as HTMLTextAreaElement;
    const titleInput = () => screen.getByLabelText("规范标题") as HTMLInputElement;
    fireEvent.click(await screen.findByRole("button", { name: /编辑/ }, WAIT));
    fireEvent.change(titleInput(), { target: { value: "我的规范" } });
    fireEvent.change(editor(), { target: { value: editor().value + "\n我的规则" } });
    // meanwhile another member saves a new title, body and label set
    server = { ...v1, title: "偏误规范（修订）", body: "规则一\n他人的规则", meta: { label_set_id: "ls2" }, updated_at: "2026-12-11T02:00:00Z" };
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const alert = await screen.findByRole("alert", {}, WAIT);
    expect(alert.textContent).toContain("规范已被他人更新，请载入最新版本后合并");
    expect(patches[0]).toMatchObject({ title: "我的规范", body: "规则一\n我的规则", base_updated_at: "2026-12-11T01:00:00Z" });
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    // the editor still holds the local text
    expect(editor().value).toBe("规则一\n我的规则");
    expect(titleInput().value).toBe("我的规范");

    hold = true;
    fireEvent.click(within(alert).getByRole("button", { name: "载入最新版本" }));
    await waitFor(() => expect(release).not.toBeNull(), WAIT);
    // locked while loading; a line typed anyway is still kept
    expect(editor().readOnly).toBe(true);
    fireEvent.change(editor(), { target: { value: editor().value + "\n又一句" } });
    release!();
    await waitFor(() => expect((screen.getByLabelText("规范正文") as HTMLTextAreaElement).value).toBe("规则一\n他人的规则"), WAIT);
    expect((screen.getByLabelText("规范正文") as HTMLTextAreaElement).readOnly).toBe(false);
    expect((screen.getByLabelText("规范标题") as HTMLInputElement).value).toBe("偏误规范（修订）");
    expect((screen.getByLabelText("你的正文") as HTMLTextAreaElement).value).toBe("规则一\n我的规则\n又一句");
    expect(screen.getByText("我的规范")).toBeTruthy();
    expect(screen.getByText("「偏误」")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "使用你的标题" }));
    fireEvent.click(screen.getByRole("button", { name: "使用你的标签集" }));
    expect((screen.getByLabelText("规范标题") as HTMLInputElement).value).toBe("我的规范");
    fireEvent.change(editor(), { target: { value: editor().value + "\n我的规则\n又一句" } });
    holdPatch = true;
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(patches).toHaveLength(2), WAIT);
    // locked while the save runs; what is saved and shown is what the server stored
    await waitFor(() => expect(editor().readOnly).toBe(true), WAIT);
    expect(titleInput().readOnly).toBe(true);
    expect(screen.getAllByLabelText("关联标签集")[0].closest(".ant-select")!.classList.contains("ant-select-disabled")).toBe(true);
    fireEvent.change(editor(), { target: { value: editor().value + "\n（保存中补写）" } });
    releasePatch!();
    expect(patches[1]).toMatchObject({
      title: "我的规范",
      body: "规则一\n他人的规则\n我的规则\n又一句",
      meta: { label_set_id: "ls1" },
      base_updated_at: "2026-12-11T02:00:00Z",
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull(), WAIT);
    await waitFor(() => expect(screen.queryByLabelText("规范正文")).toBeNull(), WAIT);
    expect(qc.getQueryData<KbDocument>(["kb-doc", "g1"])?.body).toBe("规则一\n他人的规则\n我的规则\n又一句");
    expect(screen.queryByText(/保存中补写/)).toBeNull();
  }, SLOW);
});

/* ------------------------------------------------ review fixes: stats ranges */

describe("stats results and the project range", () => {
  const FILTERED = { corpus_id: "c-en", filter: { genre: ["news"] } };
  // computed on an older index than the corpus's
  const OLD = { index_version: "v0" };
  const OLD_FILTERED_NGRAM = {
    ...NGRAM,
    ...OLD,
    params: { ...NGRAM.params, scope: FILTERED, schema: 2, snapshot: {}, stoplist: null },
    scope: { ...NGRAM.scope, filter: FILTERED.filter },
  } as StatResult;
  const COMPARE = {
    ...NGRAM,
    id: "cmp",
    method: "compare",
    scope: { corpus_id: "c-zh", subcorpus_id: null, name: "环保中文" },
    params: { items: [["A", "能源", "c-zh"], ["B", "waste", "c-en"]].map(([label, query, corpus_id]) => ({ label, search: { definition: { query, scope: { corpus_id } } } })), test: "none" },
    totals: { items: 2 },
    rows: [],
    row_count: 0,
  } as unknown as StatResult;
  // hit breakdown of a span-layer query
  const OLD_SPAN_BREAKDOWN = {
    ...NGRAM,
    id: "bd-1",
    method: "breakdown",
    params: {
      search: { definition: { query: "language[用词]", scope: { corpus_id: "c-en" }, layers: { span: "layer-reviewed-1" } } },
      by: "word",
      min_freq: 1,
    },
    ...OLD,
    totals: { hits: 1, tokens: 40000 },
    columns: [
      { key: "item", label: "项", type: "string" },
      { key: "hits", label: "命中", type: "number" },
    ],
    rows: [{ key: "language", hidden: false, values: { item: "language", hits: 1 }, search: { query: "language", scope: { corpus_id: "c-en" } } }],
  } as unknown as StatResult;
  // keywords of a filtered target against 环保中文
  const OLD_KEYWORDS = {
    ...NGRAM,
    id: "kw-1",
    method: "keywords",
    ...OLD,
    params: {
      target: { corpus_id: "c-en", subcorpus_id: null, filter: FILTERED.filter, position: null },
      reference: { corpus_id: "c-zh", subcorpus_id: null, name: "环保中文" },
      likelihood: "ll4",
      threshold: "p05_bonf",
      effect: "dice",
      show_negative: false,
      min_freq: 1,
      min_range: 1,
      snapshot: {},
    },
    scope: { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文", filter: FILTERED.filter },
    totals: { target_docs: 7, target_tokens: 1000, ref_docs: 50, ref_tokens: 40000, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 10, critical: 18.8, rows_total: 0, hidden: 0, rows_visible: 0 },
    columns: [],
    rows: [],
    row_count: 0,
  } as unknown as StatResult;
  /** the POSTs to /stats/*, with their path */
  type Post = Record<string, unknown> & { path?: string };
  function mockStats(results: StatResult[], posts: Post[]) {
    const searches: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      const hit = results.find((r) => p === `/api/stats/${r.id}`);
      if (hit && (init?.method ?? "GET") === "GET") return json(hit);
      if (init?.method === "POST" && p.startsWith("/api/stats/")) {
        posts.push(Object.defineProperty(JSON.parse(String(init.body)), "path", { value: p, enumerable: false }));
        return apiErr(422, "STOP", "已记录请求");
      }
      return searchReply(p, init, searches) ?? commonGet(p);
    });
  }
  const recompute = () => screen.findByText("重算", { selector: "button" }, WAIT);
  /** 计算 on the parameter card: the range it sends */
  async function compute(posts: Post[]) {
    const n = posts.length;
    const unfold = screen.queryByText("调整参数");
    if (unfold) fireEvent.click(unfold);
    const run = await waitFor(() => {
      const b = document.querySelector<HTMLButtonElement>("button.params-run");
      expect(b).not.toBeNull();
      return b!;
    }, WAIT);
    fireEvent.click(run);
    await waitFor(() => expect(posts).toHaveLength(n + 1), WAIT);
    return posts[n].scope;
  }
  /** 重算: the request it sends */
  async function rerun(posts: Post[]) {
    const n = posts.length;
    fireEvent.click(await recompute());
    await waitFor(() => expect(posts).toHaveLength(n + 1), WAIT);
    const sent = posts[n];
    for (const k of ["method", "snapshot", "stoplist"]) expect(sent).not.toHaveProperty(k);
    return sent;
  }

  it("重算 sends the result's stored request, filter included, whatever the current range and card", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const posts: Post[] = [];
    mockStats([OLD_FILTERED_NGRAM], posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    expect(await screen.findByText("与当前范围「环保中文」不同", {}, WAIT)).toBeTruthy();
    expect(document.querySelector(".res-basis")!.textContent).toContain("EEB 英文（体裁 = news）");
    const first = await rerun(posts);
    expect(first.path).toBe("/api/stats/ngrams");
    expect(first).toEqual({ scope: FILTERED, n: 3, contains: "waste", min_freq: 1, min_range: 1, project_id: "p1" });
    expect(shellStore.scope).toEqual({ corpus_id: "c-zh" });
    // 按此范围继续 takes the corpus only; 重算 still runs on the result's own range
    fireEvent.click(screen.getByRole("button", { name: "按此范围继续" }));
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-en" }), WAIT);
    expect(await compute(posts)).toEqual({ corpus_id: "c-en" });
    // the card edited since: 重算 still sends the stored request, and the card keeps the edit
    const item = [...document.querySelectorAll(".ant-form-item")].find((el) => el.querySelector("label")?.textContent === "包含词")!;
    fireEvent.change(item.querySelector("input")!, { target: { value: "food" } });
    expect(await rerun(posts)).toEqual(first);
    expect(item.querySelector("input")!.value).toBe("food");
  }, SLOW);

  it("a compare result opened in between: back on the n-gram, 重算 keeps its filter", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const posts: Post[] = [];
    mockStats([OLD_FILTERED_NGRAM, COMPARE], posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    await recompute();
    navigateTo("/p/p1/stats?stat=cmp");
    await waitFor(() => expect(document.querySelector('.tools [role="tab"][aria-selected=true]')?.textContent).toContain("对比"), WAIT);
    expect(screen.queryByText("按此范围继续")).toBeNull();
    fireEvent.click([...document.querySelectorAll<HTMLElement>(".tools [role=tab]")].find((el) => /n-gram/i.test(el.textContent ?? ""))!);
    expect((await rerun(posts)).scope).toEqual(FILTERED);
    expect(shellStore.scope).toEqual({ corpus_id: "c-en" });
  }, SLOW);

  it("重算 of a span-layer breakdown keeps its layer", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const posts: Post[] = [];
    mockStats([OLD_SPAN_BREAKDOWN], posts);
    renderWorkspace("/p/p1/stats?stat=bd-1");
    const sent = await rerun(posts);
    expect(sent.path).toBe("/api/stats/breakdown");
    expect(sent).toMatchObject({ by: "word", search: { definition: { query: "language[用词]", scope: { corpus_id: "c-en" }, layers: { span: "layer-reviewed-1" } } } });
  }, SLOW);

  it("重算 of keywords whose reference is the current range sends the stored target, filter and reference", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const posts: Post[] = [];
    mockStats([OLD_KEYWORDS], posts);
    renderWorkspace("/p/p1/stats?stat=kw-1");
    // the summary names the result's own target with its filter
    expect(await screen.findByText(/目标 EEB 英文（体裁 = news）/, {}, WAIT)).toBeTruthy();
    const sent = await rerun(posts);
    expect(sent.path).toBe("/api/stats/keywords");
    expect(sent).toMatchObject({ likelihood: "ll4", threshold: "p05_bonf", effect: "dice" });
    expect(sent.target).toMatchObject(FILTERED);
    expect(sent.reference).toEqual({ corpus_id: "c-zh" });
  }, SLOW);

  it("重算 with no project range sends the stored range", async () => {
    shellStore.scope = null;
    const posts: Post[] = [];
    mockStats([OLD_FILTERED_NGRAM], posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    await screen.findByText("未选当前范围", {}, WAIT);
    expect((await rerun(posts)).scope).toEqual(FILTERED);
  }, SLOW);

  it("the parameter card computes on the project range, never with an opened result's filter", async () => {
    shellStore.scope = { corpus_id: "c-en" };
    const posts: Post[] = [];
    mockStats([OLD_FILTERED_NGRAM], posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    await recompute();
    expect(await compute(posts)).toEqual({ corpus_id: "c-en" });
    // the assistant's range control
    shell.setScope({ corpus_id: "c-zh" });
    expect(await compute(posts)).toEqual({ corpus_id: "c-zh" });
    // the breadcrumb
    shell.pickScope({ corpus_id: "c-en" });
    expect(await compute(posts)).toEqual({ corpus_id: "c-en" });
    // a search link on another range, then back
    navigateTo("/p/p1/search?q=waste&corpus=c-zh");
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-zh" }), WAIT);
    await settled();
    navigateTo("/p/p1/stats");
    expect(await compute(posts)).toEqual({ corpus_id: "c-zh" });
    shell.setScope({ corpus_id: "c-en" });
    expect(await compute(posts)).toEqual({ corpus_id: "c-en" });
  }, SLOW);

  it("按此范围继续 on a keywords result restores its range and reference", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const keywords = {
      ...NGRAM,
      method: "keywords",
      params: { target: { corpus_id: "c-en" }, reference: { corpus_id: "c-zh", name: "环保中文" }, min_freq: 1, min_range: 1, threshold: "p05", likelihood: "ll4", effect: "dice" },
    } as unknown as StatResult;
    mockStats([keywords], []);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    fireEvent.click(await screen.findByText("按此范围继续", {}, WAIT));
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-en" }), WAIT);
    fireEvent.click(await screen.findByText("调整参数", {}, WAIT));
    const item = [...document.querySelectorAll(".ant-form-item")].find((el) => el.querySelector("label")?.textContent === "参照")!;
    await waitFor(() => expect(item.querySelector(".ant-select-selection-item")?.textContent).toContain("环保中文"), WAIT);
  }, SLOW);

  it("按此范围继续 on keywords whose target is a filtered part of its reference: the card has no reference, never an earlier one", async () => {
    shellStore.scope = { corpus_id: "c-zh" };
    const kw = (id: string, target: Record<string, unknown>, reference: Record<string, unknown>) =>
      ({
        ...NGRAM,
        id,
        method: "keywords",
        ...OLD,
        params: { target, reference, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", show_negative: false, min_freq: 1, min_range: 1 },
        totals: { target_docs: 7, target_tokens: 1000, ref_docs: 50, ref_tokens: 40000, likelihood: "ll4", threshold: "p05_bonf", effect: "dice", m: 10, critical: 18.8, rows_total: 0, hidden: 0, rows_visible: 0 },
        columns: [],
        rows: [],
        row_count: 0,
      }) as unknown as StatResult;
    const be06 = kw("kw-be06", { corpus_id: "c-en" }, { wordlist: "be06", name: "BE06" });
    const part = kw("kw-part", { corpus_id: "c-en", filter: { year: [2022] } }, { corpus_id: "c-en", subcorpus_id: null, name: "EEB 英文" });
    const posts: Post[] = [];
    mockStats([be06, part], posts);
    renderWorkspace("/p/p1/stats?stat=kw-be06");
    // the range notice has its own line, off the title row with 方法说明 and 导出
    expect((await screen.findByText("按此范围继续", {}, WAIT)).closest(".res-head")).toBeNull();
    fireEvent.click(screen.getByText("按此范围继续"));
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-en" }), WAIT);
    shell.setScope({ corpus_id: "c-zh" });
    navigateTo("/p/p1/stats?stat=kw-part");
    await screen.findByText(/目标 EEB 英文（年份 = 2022）/, {}, WAIT);
    fireEvent.click(await screen.findByText("调整参数", {}, WAIT));
    const item = () => [...document.querySelectorAll(".ant-form-item")].find((el) => el.querySelector("label")?.textContent === "参照")!;
    // opened on 环保中文: the card's reference is this result's, not the BE06 of the result before
    await waitFor(() => expect(item().querySelector(".ant-select-selection-item")?.textContent).toBe("EEB 英文"), WAIT);
    fireEvent.click(await screen.findByText("按此范围继续", {}, WAIT));
    await waitFor(() => expect(shellStore.scope).toEqual({ corpus_id: "c-en" }), WAIT);
    await waitFor(() => expect(item().textContent).toContain("原结果的目标是该语料的筛选部分，参数卡不带筛选，请另选参照"), WAIT);
    expect(item().querySelector(".ant-select-selection-item")).toBeNull();
    expect(item().textContent).not.toContain("BE06");
    expect(item().textContent).toContain("选择参照");
    // 重算 still sends the stored input
    const sent = await rerun(posts);
    expect(sent.target).toMatchObject({ corpus_id: "c-en", filter: { year: [2022] } });
    expect(sent.reference).toEqual({ corpus_id: "c-en" });
  }, SLOW);

  it("with no project range the parameter card has no range and asks for one", async () => {
    shellStore.scope = null;
    const posts: Record<string, unknown>[] = [];
    mockStats([NGRAM], posts);
    renderWorkspace("/p/p1/stats?stat=ang-1");
    await screen.findByText("未选当前范围", {}, WAIT);
    fireEvent.click(await screen.findByText("调整参数", {}, WAIT));
    const item = [...document.querySelectorAll(".ant-form-item")].find((el) => el.querySelector("label")?.textContent === "范围")!;
    expect(item.textContent).not.toContain("EEB 英文");
    fireEvent.click(document.querySelector<HTMLButtonElement>("button.params-run")!);
    expect(await within(item as HTMLElement).findByText("请选择范围", {}, WAIT)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 200));
    expect(posts).toHaveLength(0);
  }, SLOW);
});

/* ------------------------------------------- review fixes: search on return */

describe("search state kept for a return", () => {
  const leave = async () => {
    navigateTo("/p/p1/kb");
    await screen.findByText("知识库", {}, WAIT);
  };
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  const EXPIRED = () => apiErr(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索");
  const exportHits = async () => {
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith("导出") && !b.disabled)!);
    fireEvent.click(await screen.findByText(/命中.*CSV/i, {}, WAIT));
  };
  /** The rows stay with their count (a finished count stays, one still running is 未完成, in the summary and the
   *  page footer alike); 整句, sort, paging, export, analysis and pin are off and clicking them sends nothing. */
  async function expectReadOnly(calls: unknown[], row: string, count: string) {
    await screen.findByText("重新检索", { selector: "button" }, WAIT);
    expect(screen.getByText(row)).toBeTruthy();
    expect(document.querySelector(".sum-counts")?.textContent).toContain(count);
    expect(document.querySelector(".card-foot")?.textContent).toContain(`/ ${count}`);
    const n = calls.length;
    const sentence = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="语境长度"] button')].find((b) => b.textContent === "整句");
    const pages = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="分页"] button')];
    const off = [
      sentence,
      document.querySelector<HTMLButtonElement>('button[aria-label="排序"]'),
      ...pages,
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith("分析")),
    ];
    expect(pages.length).toBeGreaterThan(0);
    for (const b of off) {
      expect(b?.disabled).toBe(true);
      fireEvent.click(b!);
    }
    // 导出 itself is off and says why on hover
    const exp = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith("导出"))!;
    expect(exp.disabled).toBe(true);
    fireEvent.click(exp);
    expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item")).toBeNull();
    fireEvent.mouseEnter(exp.closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("检索结果已失效，请重新检索");
    // a row's pin (not clicked: in the test DOM the click would reach the row and open its context)
    // 钉住 is 插入 since contracts/p17.md 2.2
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="插入"]')?.disabled).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(calls).toHaveLength(n);
  }
  /** 重新检索: one new search with the current settings, after which the result is usable again */
  async function expectOneNewSearch(calls: Record<string, unknown>[]) {
    const n = calls.length;
    fireEvent.click(button("重新检索")!);
    await waitFor(() => expect(calls).toHaveLength(n + 1), WAIT);
    expect(calls[n].search_id).toBeUndefined();
    expect(calls[n]).toMatchObject({ query: "waste", page: 1 });
    await waitFor(() => expect(button("重新检索")).toBeUndefined(), WAIT);
    const sentence = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="语境长度"] button')].find((b) => b.textContent === "整句");
    expect(sentence?.disabled).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(calls).toHaveLength(n + 1);
  }
  async function returnToSearch() {
    await leave();
    navigateTo("/p/p1/search");
  }

  it("an export found expired: the result is read-only, on the page and after a return, until 重新检索", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockSearch(bodies, (p) => (p === "/api/search/export" ? EXPIRED() : undefined));
    renderWorkspace(EN_URL);
    await settled();
    await exportHits();
    await expectReadOnly(bodies, "报告 1-0", "75");
    await returnToSearch();
    await expectReadOnly(bodies, "报告 1-0", "75");
    expect(bodies).toHaveLength(1);
    await expectOneNewSearch(bodies);
  }, SLOW);

  it("an expired search whose page left the cache is not searched again on return; 重新检索 runs one new search", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockSearch(bodies, (p) => (p === "/api/search/export" ? EXPIRED() : undefined));
    const { qc } = renderWorkspace(EN_URL);
    await settled();
    await exportHits();
    await screen.findByText("重新检索", {}, WAIT);
    await leave();
    qc.removeQueries({ queryKey: ["search"] });
    navigateTo("/p/p1/search");
    await screen.findByText("重新检索", {}, WAIT);
    await new Promise((r) => setTimeout(r, 300));
    expect(bodies).toHaveLength(1);
    await expectOneNewSearch(bodies);
  }, SLOW);

  it("a page found expired: the page shown before stays read-only, on the page and after a return, until 重新检索", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockSearch(bodies, (p, init) => {
      if (p !== "/api/search") return undefined;
      const b = JSON.parse(String(init?.body));
      if (b.page !== 2) return undefined;
      bodies.push(b);
      return EXPIRED();
    });
    renderWorkspace(EN_URL);
    await settled();
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!);
    await expectReadOnly(bodies, "报告 1-0", "75");
    expect(bodies.map((b) => b.page)).toEqual([1, 2]);
    await returnToSearch();
    await expectReadOnly(bodies, "报告 1-0", "75");
    expect(bodies).toHaveLength(2);
    await expectOneNewSearch(bodies);
  }, SLOW);

  it("a count found expired: no more counting, read-only on the page and after a return, until 重新检索", async () => {
    const calls: Record<string, unknown>[] = [];
    mockSearch([], (p, init) => {
      if (p !== "/api/search") return undefined;
      const b = JSON.parse(String(init?.body));
      calls.push(b);
      if (b.search_id) return EXPIRED();
      return json({
        search_id: "s1",
        ...ran(b),
        page: 1,
        page_size: 50,
        sort_applied: true,
        counts: { complete: false },
        parse: { ok: true, conditions: [], tokens: [] },
        items: [{ hit_id: "i1", document_id: "d1", document_title: "研究例句", sentence_index: 0, left: "food ", match: "waste", right: ".", metadata: {}, aligned: [], start_cp: 5, end_cp: 10 }],
      });
    });
    renderWorkspace(EN_URL);
    await settled();
    await waitFor(() => expect(calls).toHaveLength(2), WAIT);
    await expectReadOnly(calls, "研究例句", "未完成");
    await returnToSearch();
    await expectReadOnly(calls, "研究例句", "未完成");
    await new Promise((r) => setTimeout(r, 3250));
    expect(calls).toHaveLength(2);
    await expectOneNewSearch(calls);
  }, SLOW);

  it("a count finished in the background is shown on return without counting again", async () => {
    const calls: Record<string, unknown>[] = [];
    mockSearch([], (p, init) => {
      if (p !== "/api/search") return undefined;
      const b = JSON.parse(String(init?.body));
      calls.push(b);
      return json({
        search_id: "s1",
        ...ran(b),
        page: 1,
        page_size: 50,
        sort_applied: true,
        counts: b.search_id ? { complete: true, hits: 1, documents: 1, sentences: 1 } : { complete: false },
        parse: { ok: true, conditions: [], tokens: [] },
        items: [{ hit_id: "i1", document_id: "d1", document_title: "研究例句", sentence_index: 0, left: "food ", match: "waste", right: ".", metadata: {}, aligned: [], start_cp: 5, end_cp: 10 }],
      });
    });
    renderWorkspace(EN_URL);
    await settled();
    await waitFor(() => expect(calls).toHaveLength(2), WAIT);
    await waitFor(() => expect(document.querySelector(".sum-pending")).toBeNull(), WAIT);
    await leave();
    navigateTo("/p/p1/search");
    await settled();
    expect(document.querySelector(".sum-pending")).toBeNull();
    await new Promise((r) => setTimeout(r, 3250));
    expect(calls).toHaveLength(2);
  }, SLOW);
});

/* --------------------------------------------- review fixes: table mapping */

describe("table column mapping", () => {
  it("imports the other columns of each file automatically, the columns picked (none at first), or none", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/imports/preview")
        return json({
          columns: ["Unnamed: 0", "text"],
          rows: [["0", "First."]],
          defaults: { text: ["text"], title: null, language: null, metadata: null },
        });
      return commonGet(p);
    });
    // the second file has no row index but a year of its own
    const files = [new File(["Unnamed: 0,text\n0,First.\n"], "a.csv", { type: "text/csv" }), new File(["text,year\nSecond.,2021\n"], "b.csv", { type: "text/csv" })];
    function Probe() {
      const state = useTableMapping(files);
      return (
        <>
          <TableMappingFields state={state} />
          <output data-testid="mapping">{JSON.stringify({ ...state.mapping, ready: state.ready })}</output>
        </>
      );
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <Probe />
        </App>
      </QueryClientProvider>,
    );
    const state = () => JSON.parse(screen.getByTestId("mapping").textContent!) as { metadata: string[] | null; ready: boolean };
    await waitFor(() => expect(state()).toMatchObject({ metadata: null, ready: true }), WAIT);
    const modeSelect = () => screen.getAllByLabelText("元数据导入方式")[0].closest(".ant-select")!;
    expect(modeSelect().textContent).toContain("自动导入其余列（按每个文件）");
    const choose = async (select: Element, title: string) => {
      fireEvent.mouseDown(select.querySelector(".ant-select-selector")!);
      const option = await waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>(".ant-select-dropdown .ant-select-item-option")].find((o) => o.getAttribute("title") === title);
        expect(found).toBeDefined();
        return found!;
      }, WAIT);
      fireEvent.click(option);
    };
    // 指定列 starts with nothing picked: the upload waits for a column or another mode
    await choose(modeSelect(), "指定列");
    await waitFor(() => expect(state()).toMatchObject({ metadata: [], ready: false }), WAIT);
    expect(modeSelect().textContent).toContain("指定列");
    const columns = screen.getAllByLabelText("元数据列")[0].closest(".ant-select")!;
    expect(columns.textContent).toContain("选择列，或改选导入方式");
    expect(columns.classList.contains("ant-select-status-error")).toBe(true);
    // the row index only when picked
    await choose(columns, "Unnamed: 0");
    await waitFor(() => expect(state()).toMatchObject({ metadata: ["Unnamed: 0"], ready: true }), WAIT);
    await choose(modeSelect(), "不导入元数据");
    await waitFor(() => expect(state()).toMatchObject({ metadata: [], ready: true }), WAIT);
    expect(screen.queryAllByLabelText("元数据列")).toHaveLength(0);
    await choose(modeSelect(), "自动导入其余列（按每个文件）");
    await waitFor(() => expect(state()).toMatchObject({ metadata: null, ready: true }), WAIT);
  }, SLOW);

  it("a worksheet without data: says so, and another can be chosen", async () => {
    const sheets = ["数据", "空表"];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p !== "/api/imports/preview") return commonGet(p);
      if ((init!.body as FormData).get("sheet") === "空表") return json({ error: { code: "PARSE_ERROR", message: "a.xlsx 工作表 空表 没有数据", details: { sheets } } }, 422);
      return json({ columns: ["text"], rows: [["First."]], sheets, defaults: { text: ["text"], title: null, language: null, metadata: null, sheet: "数据" } });
    });
    const files = [new File(["x"], "a.xlsx")];
    function Probe() {
      const state = useTableMapping(files);
      return (
        <>
          <TableMappingFields state={state} />
          <output data-testid="ready">{String(state.ready)}</output>
        </>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App>
          <Probe />
        </App>
      </QueryClientProvider>,
    );
    const sheet = () => screen.getAllByLabelText("工作表")[0].closest(".ant-select")!;
    const choose = async (title: string) => {
      fireEvent.mouseDown(sheet().querySelector(".ant-select-selector")!);
      fireEvent.click(await waitFor(() => document.querySelector(`.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="${title}"]`)!, WAIT));
    };
    const ready = (v: string) => waitFor(() => expect(screen.getByTestId("ready").textContent).toBe(v), WAIT);
    await ready("true");
    await choose("空表");
    expect(await screen.findByText(/a.xlsx 工作表 空表 没有数据/, {}, WAIT)).toBeTruthy();
    expect(sheet().textContent).toContain("空表");
    await ready("false");
    await choose("数据");
    await ready("true");
    expect(screen.queryByText(/a.xlsx 工作表 空表 没有数据/)).toBeNull();
  }, SLOW);

  it("a column made the title leaves the columns picked: with none left, the upload waits", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p === "/api/imports/preview")
        return json({ columns: ["text", "heading"], rows: [["First.", "One"]], defaults: { text: ["text"], title: null, language: null, metadata: null } });
      return commonGet(p);
    });
    const files = [new File(["text,heading\nFirst.,One\n"], "a.csv", { type: "text/csv" })];
    function Probe() {
      const state = useTableMapping(files);
      return (
        <>
          <TableMappingFields state={state} />
          <output data-testid="mapping">{JSON.stringify({ ...state.mapping, ready: state.ready })}</output>
        </>
      );
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <Probe />
        </App>
      </QueryClientProvider>,
    );
    const state = () => JSON.parse(screen.getByTestId("mapping").textContent!) as { metadata: string[] | null; title: string | null; ready: boolean };
    await waitFor(() => expect(state()).toMatchObject({ metadata: null, ready: true }), WAIT);
    const select = (label: string) => [...document.querySelectorAll(".table-map-grid > label")].find((l) => l.textContent === label)!.nextElementSibling!;
    const choose = async (el: Element, title: string) => {
      fireEvent.mouseDown(el.querySelector(".ant-select-selector")!);
      const option = await waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")].find((o) => o.getAttribute("title") === title);
        expect(found).toBeDefined();
        return found!;
      }, WAIT);
      fireEvent.click(option);
    };
    await choose(screen.getAllByLabelText("元数据导入方式")[0].closest(".ant-select")!, "指定列");
    const columns = () => screen.getAllByLabelText("元数据列")[0].closest(".ant-select")!;
    await choose(columns(), "heading");
    await waitFor(() => expect(state()).toMatchObject({ metadata: ["heading"], ready: true }), WAIT);
    await choose(select("标题列"), "heading");
    await waitFor(() => expect(state()).toMatchObject({ title: "heading", metadata: [], ready: false }), WAIT);
    expect(columns().classList.contains("ant-select-status-error")).toBe(true);
    expect(columns().textContent).toContain("选择列，或改选导入方式");
  }, SLOW);
});

/* ------------------------------------------------ review fixes: hidden fields */

describe("editing a document's metadata", () => {
  it("keeps a hidden row number and refuses a new field of the same name", async () => {
    const doc = { id: "d1", corpus_id: "c-en", title: "记录", metadata: { idx: 128, genre_index: "keep", genre: "memo" }, sentences: 1, tokens: 2 };
    const patches: { metadata: Record<string, unknown> }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = new URL(String(input), "http://x").pathname;
      if (p.endsWith("/semantic-index")) return json({ status: "none", can_build: false, sentences: 1, languages: ["en"] });
      if (p === "/api/corpora/c-en") return json(CORPORA[0]);
      if (p.endsWith("/documents")) return json({ items: [doc], total: 1 });
      if (p.endsWith("/documents/d1") && init?.method === "PATCH") {
        patches.push(JSON.parse(String(init.body)));
        return json(doc);
      }
      return commonGet(p);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["me"], OWNER);
    render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={["/p/p1/corpora"]}>
            <Routes>
              <Route path="/p/:projectId/corpora" element={<CorpusDrawer corpusId="c-en" onClose={() => {}} />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    const edit = await screen.findByRole("button", { name: "编辑文档「记录」" }, WAIT);
    fireEvent.click(edit);
    await screen.findByLabelText("第 1 行字段", {}, WAIT);
    const keys = [...document.querySelectorAll<HTMLInputElement>(".meta-row input:first-child")].map((e) => e.value);
    expect(keys).not.toContain("idx");
    expect(keys).toContain("genre_index");
    fireEvent.click(screen.getByText("添加字段", { selector: "button" }));
    fireEvent.change(screen.getByLabelText("第 3 行字段"), { target: { value: "idx" } });
    fireEvent.change(screen.getByLabelText("第 3 行值"), { target: { value: "99" } });
    fireEvent.click(screen.getByText("保存", { selector: "button" }));
    expect(await screen.findByText("「idx」与文档已有的行号字段重名，请换一个名称", {}, WAIT)).toBeTruthy();
    expect(patches).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("第 3 行字段"), { target: { value: "note" } });
    fireEvent.click(screen.getByText("保存", { selector: "button" }));
    await waitFor(() => expect(patches).toHaveLength(1), WAIT);
    expect(patches[0].metadata).toEqual({ idx: 128, genre_index: "keep", genre: "memo", note: 99 });
  }, SLOW);
});
