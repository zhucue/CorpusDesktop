import { skipToken, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { ApiError, type Job, type Layer } from "../../api";
import { isActiveJob, jobQuery } from "../../lib/data";
import { readAgain } from "./coding/edits";

export const isPreannotating = (layer: Pick<Layer, "status">) => layer.status === "preannotating" || layer.status === "created";

/** Everything read of the layers: a pre-annotation adds to any of it. */
function rereadLayers(qc: QueryClient, projectId: string) {
  readAgain(qc, projectId);
  for (const key of ["annot-sentences", "annot-sentence", "align-pairs", "align-one", "layer-diff"]) void qc.invalidateQueries({ queryKey: [key] });
}

/** The job each layer waits for, by the id of the layer. */
type Waiting = Readonly<Record<string, string>>;
const NONE: Waiting = {};

/**
 * Pre-annotations sent off from here: their layers count as being pre-annotated from that moment until the job has
 * ended, whatever state the server still gives them. What is on the page is read again when a pre-annotation ends, also
 * one that somebody else began.
 */
export function usePreannotations(projectId: string, read: Layer[]): { layers: Layer[]; begun: (layer: string, job: Job) => void } {
  const qc = useQueryClient();
  // kept beside the pages, so that coming back to 标注 goes on waiting
  const key = ["preannotations", projectId];
  const waiting = useQuery<Waiting>({ queryKey: key, queryFn: skipToken, gcTime: Infinity }).data ?? NONE;
  const jobs = useQueries({ queries: Object.values(waiting).map((id) => jobQuery(id, 2000)) });
  const ended = Object.keys(waiting)
    .filter((_, i) => (jobs[i].data ? !isActiveJob(jobs[i].data) : jobs[i].error instanceof ApiError && jobs[i].error.status === 404))
    .join();
  useEffect(() => {
    if (!ended) return;
    const over = ended.split(",");
    // first the state the layers have now: they must not go back to the one from before
    void qc.invalidateQueries({ queryKey: ["layers", projectId] }).then(() => qc.setQueryData<Waiting>(key, (now = NONE) => Object.fromEntries(Object.entries(now).filter(([layer]) => !over.includes(layer)))));
  }, [ended, projectId, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  const layers = useMemo(() => read.map((l) => (waiting[l.id] ? { ...l, status: "preannotating" as const, job_id: waiting[l.id] } : l)), [read, waiting]);
  const busy = useRef<string[]>([]);
  useEffect(() => {
    const now = layers.filter(isPreannotating).map((l) => l.id);
    if (busy.current.some((id) => !now.includes(id))) rereadLayers(qc, projectId);
    busy.current = now;
  }, [layers, projectId, qc]);

  return { layers, begun: (layer, job) => void qc.setQueryData<Waiting>(key, (now) => ({ ...now, [layer]: job.id })) };
}
