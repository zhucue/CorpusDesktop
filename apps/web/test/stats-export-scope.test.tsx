import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { getProjectScope, resetScopeStore, setProjectScope, useProjectScope } from "../src/lib/scope";

function Probe({ id }: { id: string }) {
  const [scope] = useProjectScope("p1");
  return <span data-testid={id}>{scope ? JSON.stringify(scope) : "none"}</span>;
}

describe("project scope store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetScopeStore();
  });

  it("is one scope for every reader and persists per project", () => {
    render(
      <>
        <Probe id="stats" />
        <Probe id="crumbs" />
      </>,
    );
    expect(screen.getByTestId("stats").textContent).toBe("none");
    act(() => setProjectScope("p1", { corpus_id: "wiki" }));
    expect(screen.getByTestId("stats").textContent).toBe('{"corpus_id":"wiki"}');
    expect(screen.getByTestId("crumbs").textContent).toBe('{"corpus_id":"wiki"}');
    expect(JSON.parse(localStorage.getItem("scope:p1")!)).toEqual({ corpus_id: "wiki" });
    expect(getProjectScope("p2")).toBeNull();
    resetScopeStore();
    expect(getProjectScope("p1")).toEqual({ corpus_id: "wiki" });
  });

  it("stores only the corpus or subcorpus, never a temporary filter", () => {
    setProjectScope("p1", { corpus_id: "wiki", filter: { year: [2020] } } as never);
    expect(getProjectScope("p1")).toEqual({ corpus_id: "wiki" });
    setProjectScope("p1", { subcorpus_id: "s1" });
    expect(getProjectScope("p1")).toEqual({ subcorpus_id: "s1" });
  });
});
