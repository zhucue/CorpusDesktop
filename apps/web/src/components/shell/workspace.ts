import type { StatMethod } from "../../api";
import { routes } from "./routes";

/*
 * What 检索与统计 keeps for this browser tab: the tool used last, so the sidebar goes back to it, and the state each
 * tool was left in (page, scroll, chosen row). 退出 empties both.
 */

export type WorkspaceTool = "word" | "search" | StatMethod;

const TOOL = "workspace-tool:";

/** Kept by the workspace as the user leaves a tool; the key starts with the user's and the project's number. */
export const workspaceState = new Map<string, unknown>();

export function rememberTool(projectId: string, tool: WorkspaceTool) {
  try {
    sessionStorage.setItem(TOOL + projectId, tool);
  } catch {
    /* storage unavailable */
  }
}

/** The address of 检索与统计: the tool used last in this tab, 检索 when there is none. */
export function workspaceHref(projectId: string): string {
  let tool: string | null = null;
  try {
    tool = sessionStorage.getItem(TOOL + projectId);
  } catch {
    /* storage unavailable */
  }
  if (tool === "word") return routes.word(projectId);
  return tool && tool !== "search" ? routes.stats(projectId, tool as StatMethod) : routes.search(projectId);
}

export function clearWorkspace() {
  workspaceState.clear();
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(TOOL)) sessionStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
