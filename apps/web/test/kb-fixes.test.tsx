import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KbHits } from "../src/features/knowledge/KbSearch";
import type { KbSearchResult } from "../src/api";
import { excerptMarkdown } from "../src/features/knowledge/Notes";
import { extractSummary } from "../src/features/knowledge/Terms";
import { isGone } from "../src/features/settings/ProjectGate";
import { ApiError } from "../src/api";

afterEach(() => vi.restoreAllMocks());

describe("摘录 quoted in a note (contracts/p17.md 2.8)", () => {
  it("formats a quote exactly like the API block", () => {
    expect(excerptMarkdown({ text: "甲\n\n乙", source: "QA 平行", ref: { search_query: "翻译" } })).toBe("> 甲\n>\n> 乙\n>\n> —— QA 平行；查询式：`翻译`");
    expect(excerptMarkdown({ text: "甲", source: "", ref: {} })).toBe("> 甲");
  });
});

describe("small fixes", () => {
  it("says why extracted terms were skipped (Q63)", () => {
    expect(extractSummary({ created: 0, skipped: 1, candidates: 1, skipped_existing: ["文化差异"], pool: 1 })).toBe(
      "抽取完成：新增 0 条待确认；跳过 1 条（术语表中已有：文化差异）",
    );
    expect(extractSummary({ created: 0, skipped: 0, candidates: 0, skipped_existing: [], pool: 0, min_freq: 2 })).toContain("没有出现 2 次及以上");
  });

  it("treats a 404 project as no longer a member (Q72)", () => {
    expect(isGone(new ApiError(404, "NOT_FOUND", "项目不存在"))).toBe(true);
    expect(isGone(new ApiError(403, "FORBIDDEN", "x"))).toBe(false);
  });
});


describe("KB search relevance (Q64)", () => {
  const hit = (id: string, relevance: "high" | "medium" | "low") => ({
    chunk: { id, document_id: "d1", ordinal: 0, text: `片段 ${id}`, locator: null },
    document: { id: "d1", title: "文献", kind: "literature" as const, source: "a.pdf" },
    score: 0.03,
    relevance,
  });
  it("shows 相关度 高/中/低 instead of scores and folds low hits", () => {
    const result = { items: [hit("1", "high"), hit("2", "medium"), hit("3", "low")], terms: [] } as unknown as KbSearchResult;
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter>
            <KbHits projectId="p1" q="显化" result={result} />
          </MemoryRouter>
        </App>
      </QueryClientProvider>,
    );
    expect(screen.getAllByTestId("kb-hit")).toHaveLength(2);
    expect(screen.queryByText("0.030")).toBeNull();
    expect(screen.getByText("高")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /另有 1 条低相关结果/ }));
    expect(screen.getAllByTestId("kb-hit")).toHaveLength(3);
  });
});
