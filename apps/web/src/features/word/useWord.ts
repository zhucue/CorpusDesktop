import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, api, type Job, type Scope, type SearchOrder } from "../../api";
import { isActiveJob, quietJobs } from "../../lib/data";
import { useIsDemo } from "../demo/demo";
import { orderOf } from "../search/chain";
import { sameOrder } from "../search/links";
import { useExamples } from "../stats/examples";
import type { Scrolled } from "../stats/ScrollBox";
import { useStatJob } from "../stats/useStatJob";

/** The statistics of 一词概览, in the order they are submitted: n-gram last, it takes longest. */
const TOOLS = ["distribution", "collocations", "ngrams"] as const;
export type WordTool = (typeof TOOLS)[number];

/** One word on the page, kept for the tab: its range, the order of the examples and how far the page was scrolled. */
export interface WordView {
  word: string;
  scope: Scope;
  /** Another number asks the server again. */
  run: number;
  /** 重试 of one card. */
  tries: Partial<Record<WordTool, number>>;
  order: SearchOrder;
  scrolled: Scrolled;
}

export type ToolState = ReturnType<typeof useStatJob>;

const DEFAULT_ORDER = orderOf();

/**
 * The numbers of 一词概览 (contracts/p21.md 2.4): a search, and once it has hits the three statistics of that search with
 * the parameters the tools start with. A demo visitor gets the search alone.
 */
export function useWord(projectId: string, view: WordView | null, ready: boolean, onRetry: (tool: WordTool) => void) {
  const qc = useQueryClient();
  const isDemo = useIsDemo();
  const asked = view && ready ? { scope: view.scope, query: view.word } : null;
  const first = useExamples(asked, DEFAULT_ORDER, view?.run);
  const ordered = view && !sameOrder(view.order, DEFAULT_ORDER);
  const other = useExamples(ordered ? asked : null, view?.order ?? DEFAULT_ORDER, view?.run);

  const { page, counts } = first;
  const none = !!counts?.complete && counts.hits === 0;
  const count = !!page && !none && !isDemo;
  const tries = view?.tries ?? {};
  const body = { project_id: projectId, origin: "overview" };
  const search = page && { definition: page.definition, index_version: page.index_version };
  const runKey = (tool: WordTool) => (view?.run ?? 0) + (tries[tool] ?? 0);
  const sent = (tool: WordTool, s: ToolState) => !!tries[tool] || !!s.job || !!s.error;

  // kept like the search, so that coming back shows the numbers of one index version
  const quiet = { quiet: true, keep: true };
  const distribution = useStatJob("distribution", count ? { ...body, by: "document", search } : null, projectId, runKey("distribution"), quiet);
  // one after the other, so that they queue in this order
  const collocations = useStatJob("collocations", count && sent("distribution", distribution) ? { ...body, search } : null, projectId, runKey("collocations"), quiet);
  const ngrams = useStatJob(
    "ngrams",
    count && sent("distribution", distribution) && sent("collocations", collocations) ? { ...body, scope: page.definition.scope, contains: page.definition.query } : null,
    projectId,
    runKey("ngrams"),
    quiet,
  );
  const tools = { distribution, collocations, ngrams };

  // a result deleted in the meantime is computed again
  const gone = TOOLS.find((t) => tools[t].job?.state === "succeeded" && tools[t].error instanceof ApiError && (tools[t].error as ApiError).status === 404);
  useEffect(() => {
    if (gone) onRetry(gone);
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = async (sending: Job | Promise<Job>) => {
    const made = await sending;
    // a tool may have been computing the same already: that job is not of this page
    if (made.origin !== body.origin) return;
    if (!isActiveJob(qc.getQueryData<Job>(["job", made.id]) ?? made)) return;
    quietJobs.add(made.id);
    await api.post(`/jobs/${made.id}/cancel`);
    void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
  };
  /** Cancels what the word on the page has not finished, also a job whose number has not come back yet. */
  const cancelRest = () => {
    const runs = TOOLS.map(runKey); // the time 计算 was pressed, so of no other word
    for (const q of qc.getQueryCache().findAll({ queryKey: ["stat-run"] })) {
      const sending = (q.promise ?? q.state.data) as Job | Promise<Job> | undefined;
      // one that was refused, or has just finished, needs no cancelling
      if (sending && runs.includes(q.queryKey[3] as number)) cancel(sending).catch(() => {});
    }
  };

  return { page, counts, none, error: first.error, examples: ordered ? other : first, ...tools, cancelRest };
}
