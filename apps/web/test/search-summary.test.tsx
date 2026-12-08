import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SearchCounts } from "../src/features/search/countPoll";
import { SummaryCounts } from "../src/features/search/Search";

const done = { hits: 1234, sentences: 56, documents: 7, complete: true } as SearchCounts;

describe("search summary bar", () => {
  it("reads 命中 n 次 · n 句 · n 篇; a parallel corpus counts sentence pairs", () => {
    const { container, rerender } = render(<SummaryCounts counts={done} />);
    expect(container.textContent).toBe("命中1,234次·56句·7篇");
    rerender(<SummaryCounts counts={{ ...done, pairs: 40 }} parallel note="译文含 translate" />);
    expect(container.textContent).toBe("命中1,234次·56句·40对译文含 translate");
  });

  it("shows no number while the search or the count runs, or after the count fails", () => {
    const { container, rerender } = render(<SummaryCounts counts={done} searching />);
    expect(container.textContent).toBe("命中检索中");
    rerender(<SummaryCounts counts={{ ...done, complete: false }} />);
    expect(container.textContent).toBe("命中计算中");
    rerender(<SummaryCounts counts={{ ...done, complete: false, failed: true }} />);
    expect(container.textContent).toBe("命中未完成");
  });
});
