import type { QueryClient } from "@tanstack/react-query";
import type { User } from "../../api";
import { workspaceState, type WorkspaceTool } from "../../components/shell/workspace";

/** 语义 of 检索 is left in a state of its own. */
type Tool = WorkspaceTool | "semantic";

/*
 * Each tool of 检索与统计 as it was left, per signed-in user and project, for the life of the tab: going back to it (nav,
 * tabs, palette) shows the same search or result, page, chosen row and scroll position. A reload starts from the address.
 */

function key(qc: QueryClient, projectId: string, tool: Tool): string | null {
  const me = qc.getQueryData<User>(["me"]);
  return me?.id ? `${me.id}\0${projectId}\0${tool}` : null;
}

export function keptView<T>(qc: QueryClient, projectId: string, tool: Tool): T | undefined {
  const k = key(qc, projectId, tool);
  return k ? (workspaceState.get(k) as T | undefined) : undefined;
}

export function keepView(qc: QueryClient, projectId: string, tool: Tool, view: unknown) {
  const k = key(qc, projectId, tool);
  if (k) workspaceState.set(k, view);
}
