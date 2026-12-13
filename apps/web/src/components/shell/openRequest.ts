import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";

/** What a page is asked to open by the command palette: `navigate(page, { state: { open: "upload" } })`. */
export type OpenRequest = "upload" | "subcorpus" | "layer";

/** Opens a page's own dialog when it was asked for, once; a reload does not open it again. */
export function useOpenRequest(open: Partial<Record<OpenRequest, () => void>>) {
  const loc = useLocation();
  const navigate = useNavigate();
  const asked = (loc.state as { open?: OpenRequest } | null)?.open;
  useEffect(() => {
    if (!asked || !open[asked]) return;
    open[asked]();
    navigate(loc.pathname + loc.search, { replace: true });
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps
}
