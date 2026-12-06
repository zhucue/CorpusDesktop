import { useSavedQueries } from "../../lib/data";

/**
 * The search a demo visitor lands on (contracts/p12.md §1.2, §7.3): the project's latest saved query, as read on
 * this visit. Without one the search page stays empty. A failed read shows as a failure with 重试.
 */
export function useDemoLanding(projectId: string, enabled: boolean) {
  const queries = useSavedQueries(enabled ? projectId : undefined);
  const fresh = enabled && queries.isFetchedAfterMount && queries.status === "success";
  return {
    saved: fresh ? queries.data.items[0] : undefined,
    error: enabled && queries.isError ? queries.error : null,
    retry: () => void queries.refetch(),
    retrying: queries.isFetching,
  };
}
