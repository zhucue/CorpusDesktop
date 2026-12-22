import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Recipe } from "../src/features/replicate/api";
import ReplicateDrawer from "../src/features/replicate/ReplicateDrawer";
import { ExportDemoAnchor, ExportMenu } from "../src/features/search/SearchTools";

// P13 phase 2 S2: 导出 ▾ › 在 AntConc 中复现 on the search page (contracts/p13-2.md §9.1, §9.2, §9.4)

const WAIT = { timeout: 10_000 };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const MEMBER = { id: "u", email: "a@b.cn", display_name: "甲", is_admin: false, is_demo: false };
const VISITOR = { ...MEMBER, id: "d", is_demo: true };

function wrap(node: React.ReactNode, me: unknown = MEMBER) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], me);
  return render(
    <QueryClientProvider client={client}>
      <App>
        <MemoryRouter>{node}</MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}

function menu(props: { off?: string | null; me?: unknown } = {}) {
  const onHits = vi.fn();
  const onOpen = vi.fn();
  const onCheck = vi.fn();
  wrap(
    <>
      <ExportMenu busy={false} off={false} itemsOff={null} onHits={onHits} onTidy={vi.fn()} replicate={{ off: props.off ?? null, onOpen }} check={{ off: props.off ?? null, onOpen: onCheck }} />
      <ExportDemoAnchor />
    </>,
    props.me,
  );
  fireEvent.click(screen.getByRole("button", { name: /导出/ }));
  return { onHits, onOpen, onCheck };
}

const item = (name: string) => screen.findByRole("menuitem", { name: new RegExp(name) }, WAIT);

afterEach(() => vi.restoreAllMocks());

describe("导出 ▾ › 在 AntConc 中复现", () => {
  it("comes after a divider and opens the drawer", async () => {
    const { onOpen } = menu();
    fireEvent.click(await item("在 AntConc 中复现"));
    expect(onOpen).toHaveBeenCalled();
  });

  it("waits for the count: off, saying why", async () => {
    const { onOpen } = menu({ off: "计数完成后可用" });
    const entry = await item("在 AntConc 中复现");
    expect(entry.getAttribute("aria-disabled")).toBe("true");
    expect(entry.querySelector("[title]")?.getAttribute("title")).toBe("计数完成后可用");
    fireEvent.click(entry);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("a demo visitor opens the menu: 命中 CSV asks to sign in, 在 AntConc 中复现 works", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ open: true, signup_hint: "" }));
    const { onHits, onOpen } = menu({ me: VISITOR });
    fireEvent.click(await item("命中 CSV"));
    expect(await screen.findByText("登录后可导出", undefined, WAIT)).toBeTruthy();
    expect(onHits).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /导出/ }));
    fireEvent.click(await item("在 AntConc 中复现"));
    expect(onOpen).toHaveBeenCalled();
  });

  it("核对 AntConc follows; a demo visitor is asked to sign in", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ open: true, signup_hint: "" }));
    const { onCheck } = menu({ me: VISITOR });
    fireEvent.click(await item("核对 AntConc"));
    expect(await screen.findByText("登录后可核对结果", undefined, WAIT)).toBeTruthy();
    expect(onCheck).not.toHaveBeenCalled();
  });
});

const RECIPE: Recipe = {
  version: 1,
  source: { kind: "search", search_key: "k", name: "KWIC · 「must」· LCQ 英文", created_at: "2026-12-22T04:00:00Z" },
  method: "search",
  tool: "KWIC",
  antconc_versions: ["4.4.1", "4.4.2"],
  supported: true,
  reason: null,
  checkable: true,
  check_reason: null,
  corpora: [],
  stoplist: null,
  steps: [{ id: "run", title: "运行并核对数字", lines: ["点 Start。"], values: [] }],
  expect: { panel: [], status: [{ label: "Total Hits:", value: "11" }], columns: ["File", "KPF", "Hit"], rows: [["0001_a.txt", "3", "must"]] },
  text: "在 AntConc 中复现：…",
};

describe("the drawer of a search", () => {
  it("asks POST /search/recipe with the search, and the package with the same body", async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://x").pathname;
      calls.push({ method: init?.method ?? "GET", path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return path === "/api/search/recipe/package"
        ? new Response("zip", { status: 200, headers: { "Content-Disposition": "attachment; filename=\"a.zip\"" } })
        : json(RECIPE);
    });
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const body = { definition: { query: "must", scope: { corpus_id: "c1" } }, sort: "right3", sort_mode: "freq", project_id: "p1" };
    wrap(<ReplicateDrawer projectId="p1" target={{ kind: "search", body, key: "k1" }} onClose={() => {}} />);
    expect(await screen.findByText("Total Hits:", undefined, WAIT)).toBeTruthy();
    expect(calls[0]).toEqual({ method: "POST", path: "/api/search/recipe", body });
    fireEvent.click(screen.getByRole("button", { name: /下载复现包/ }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/search/recipe/package")).toBe(true), WAIT);
    expect(calls.find((c) => c.path === "/api/search/recipe/package")).toEqual({ method: "POST", path: "/api/search/recipe/package", body });
  });

  it("Esc closes it", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(RECIPE));
    const onClose = vi.fn();
    wrap(<ReplicateDrawer projectId="p1" target={{ kind: "search", body: {}, key: "k2" }} onClose={onClose} />);
    await screen.findByText("运行并核对数字", undefined, WAIT);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
