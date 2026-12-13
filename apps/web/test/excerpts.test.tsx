/** 摘录: 插入 on the pages (contracts/p17.md 2.2), with the answers of tests/fixtures/p17/api.json. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

// a page size of 2 leaves the third item unread (the real one is 200)
vi.mock("../src/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/api")>()), MAX_PAGE_SIZE: 2 }));

import type { Excerpt, ExcerptInput } from "../src/api";
import { ExcerptsProvider, InsertButton, excerptKey, useExcerpts } from "../src/components/global/excerpts";
import fixture from "../../../tests/fixtures/p17/api.json";

const WAIT = { timeout: 10_000 };
const SLOW = 30_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const { existing: _e, ...EXAMPLE } = fixture.example.response as unknown as Excerpt & { existing: boolean };

const D = "11111111-2222-3333-4444-555555555555";
const hit = (i: number): ExcerptInput => ({ kind: "example", ref: { hit_id: `${D}:${i * 10}-${i * 10 + 2}` }, text: `句 ${i}` });
const item = (i: number, over: Partial<Excerpt> = {}): Excerpt =>
  ({ ...EXAMPLE, id: `e${i}`, project_id: "p1", ref: { hit_id: `${D}:${i * 10}-${i * 10 + 2}`, document_id: D, start_cp: i * 10, end_cp: i * 10 + 2 }, ...over }) as Excerpt;

interface Call {
  method: string;
  path: string;
  body: any;
}
interface Server {
  items: Excerpt[];
  role?: string;
  /** What adding answers with. */
  add?: (body: any) => Response;
}

function serve(server: Server) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    const path = url.pathname.replace("/api", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (path === "/projects/p1") return json({ id: "p1", name: "P", role: server.role ?? "annotator" });
    if (path === "/projects/p1/excerpts" && method === "GET") {
      const page = Number(url.searchParams.get("page") ?? 1);
      return json({ items: server.items.slice((page - 1) * 2, page * 2), total: server.items.length });
    }
    if (path === "/projects/p1/excerpts/lookup") return json({ items: server.items.filter((x) => body.hit_ids.includes(x.ref.hit_id)) });
    if (path === "/projects/p1/excerpts" && method === "POST") return server.add!(body);
    if (path.startsWith("/excerpts/") && method === "DELETE") return new Response(null, { status: 204 });
    return json({});
  });
  return calls;
}

const Count = () => <output>{useExcerpts()!.total}</output>;

function show(children: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App>
        <MemoryRouter>
          <ExcerptsProvider projectId="p1">
            {children}
            <Count />
          </ExcerptsProvider>
        </MemoryRouter>
      </App>
    </QueryClientProvider>,
  );
}
const total = () => document.querySelector("output")!.textContent;
const deleted = (calls: Call[]) => calls.filter((c) => c.method === "DELETE").map((c) => c.path);

afterEach(() => vi.restoreAllMocks());

describe("插入", () => {
  it("inserts with the ids alone, says so, and 撤销 takes it out again", async () => {
    const calls = serve({ items: [], add: () => json({ ...item(1), existing: false }) });
    show(<InsertButton input={hit(1)} label />);
    fireEvent.click(await screen.findByRole("button", { name: "插入" }, WAIT));
    expect(await screen.findByText("已加入摘录", {}, WAIT)).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ kind: "example", ref: { hit_id: hit(1).kind === "example" ? `${D}:10-12` : "" } });
    expect((await screen.findByRole("button", { name: "移出摘录" }, WAIT)).getAttribute("aria-pressed")).toBe("true");
    expect(total()).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: /撤\s*销/ }));
    await waitFor(() => expect(deleted(calls)).toEqual(["/excerpts/e1"]), WAIT);
    await waitFor(() => expect(total()).toBe("0"), WAIT);
  }, SLOW);

  it("takes an item out with a second click, and asks first when it has a note", async () => {
    const calls = serve({ items: [item(1), item(2, { note: "第三章用" })], add: () => json({ ...item(1), existing: false }) });
    show(
      <>
        <div data-testid="r1">
          <InsertButton input={hit(1)} />
        </div>
        <div data-testid="r2">
          <InsertButton input={hit(2)} />
        </div>
      </>,
    );
    fireEvent.click(await within(screen.getByTestId("r1")).findByRole("button", { name: "移出摘录" }, WAIT));
    await waitFor(() => expect(deleted(calls)).toEqual(["/excerpts/e1"]), WAIT);
    // one's own comes back with 撤销
    fireEvent.click(await screen.findByRole("button", { name: "撤销" }, WAIT));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.path === "/projects/p1/excerpts").map((c) => c.body)).toEqual([{ kind: "example", ref: hit(1).ref }]), WAIT);
    fireEvent.click(within(screen.getByTestId("r2")).getByRole("button", { name: "移出摘录" }));
    expect((await screen.findAllByText("删除这条例句？", {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.getByText("备注会一并删除。")).toBeTruthy();
    expect(deleted(calls)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^删\s*除$/ }));
    await waitFor(() => expect(deleted(calls)).toEqual(["/excerpts/e1", "/excerpts/e2"]), WAIT);
  }, SLOW);

  // B177
  it("someone else's item says whose it is and is asked about before it goes, with no way back as one's own", async () => {
    const calls = serve({ role: "editor", items: [item(1, { created_by_name: "张三", actions: ["delete"] })] });
    show(<InsertButton input={hit(1)} />);
    const button = await screen.findByRole("button", { name: "移出摘录" }, WAIT);
    fireEvent.mouseEnter(button);
    expect(await screen.findByText("张三 加入的", {}, WAIT)).toBeTruthy();
    fireEvent.click(button);
    expect(await screen.findByText("张三 加入的。", {}, WAIT)).toBeTruthy();
    expect(deleted(calls)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^删\s*除$/ }));
    expect(await screen.findByText("已移出摘录", {}, WAIT)).toBeTruthy();
    expect(deleted(calls)).toEqual(["/excerpts/e1"]);
    expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
  }, SLOW);

  it("someone else's item is on and cannot be taken out without the right to", async () => {
    serve({ items: [item(1, { created_by_name: "张三", actions: [] })] });
    show(<InsertButton input={hit(1)} />);
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "张三已加入摘录" }, WAIT);
    expect(button.disabled).toBe(true);
    expect(button.classList.contains("on")).toBe(true);
  }, SLOW);

  it("finds items beyond those read, and an item the server had already is not counted twice", async () => {
    const calls = serve({ items: [item(1), item(2), item(3)], add: () => json({ ...item(4, { created_by_name: "李四", actions: [] }), existing: true }) });
    show(
      <>
        <div data-testid="r3">
          <InsertButton input={hit(3)} label />
        </div>
        <div data-testid="r4">
          <InsertButton input={hit(4)} label />
        </div>
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("r3").textContent).toBe("已加入"), WAIT);
    expect(calls.filter((c) => c.path.endsWith("/lookup")).at(-1)!.body).toEqual({ hit_ids: [`${D}:30-32`, `${D}:40-42`], stat_rows: [] });
    fireEvent.click(within(screen.getByTestId("r4")).getByRole("button"));
    expect(await screen.findByText("李四已加入摘录", {}, WAIT)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("r4").textContent).toBe("已加入"), WAIT);
    expect(total()).toBe("3");
  }, SLOW);

  it("keeps the search refused as expired for its page, and shows the reason given for a greyed button", async () => {
    const refused = fixture.errors.find((e) => e.response.error.code === "SEARCH_EXPIRED")!;
    const calls = serve({ items: [], add: () => json(refused.response, refused.status) });
    const search = (fixture.example.request as any).ref.search;
    const Expired = () => <i>{useExcerpts()!.expired?.searchId}</i>;
    show(
      <>
        <InsertButton input={{ kind: "example", ref: { hit_id: `${D}:10-12`, search }, text: "句" }} />
        <InsertButton input={hit(2)} off="命中跨句" className="off" />
        <Expired />
      </>,
    );
    fireEvent.click((await screen.findAllByRole("button", { name: "插入" }, WAIT))[0]);
    await waitFor(() => expect(document.querySelector("i")!.textContent).toBe(search.search_id), WAIT);
    const off = document.querySelector<HTMLButtonElement>(".off")!;
    expect(off.disabled).toBe(true);
    fireEvent.mouseEnter(off.closest(".tip-host")!);
    expect((await screen.findByRole("tooltip", undefined, WAIT)).textContent).toBe("命中跨句");
    expect(calls.filter((c) => c.method === "POST" && !c.path.endsWith("lookup"))).toHaveLength(1);
  }, SLOW);

  it("is not there for a viewer", async () => {
    serve({ items: [item(1)], role: "viewer" });
    show(<InsertButton input={hit(1)} />);
    await waitFor(() => expect(total()).toBe("1"), WAIT);
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull(), WAIT);
  }, SLOW);

  it("a hit is known by its place, a row by its result; text and whole tables have no such key", () => {
    expect(excerptKey({ kind: "example", ref: { document_id: D, start_cp: 1, end_cp: 2 } })).toBe(`h:${D}:1-2`);
    expect(excerptKey({ kind: "table", ref: { stat_id: "s", row_key: "supply" } })).toBe('s:["s","supply"]');
    expect(excerptKey({ kind: "table", ref: { stat_id: "s" } })).toBeNull();
    expect(excerptKey({ kind: "text", ref: {} })).toBeNull();
  });
});
