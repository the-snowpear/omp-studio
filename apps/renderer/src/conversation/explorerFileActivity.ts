import type { JsonValue } from "@omp-studio/client-contract";
import { stripFileSelector } from "./filePathMeta";

export type ExplorerFileActivity = {
  readonly reading: readonly string[];
  readonly writing: readonly string[];
};

export const EMPTY_EXPLORER_FILE_ACTIVITY: ExplorerFileActivity = { reading: [], writing: [] };

export type ExplorerLiveTool = {
  readonly toolCallId: string;
  readonly toolName?: string;
  readonly status: "started" | "updated" | "completed" | "failed";
  readonly arguments?: JsonValue;
};

function normalizePath(path: string): string | undefined {
  const normalized = stripFileSelector(path).replaceAll("\\", "/").trim();
  if (!normalized || normalized.includes(" → ")) return undefined;
  return normalized;
}

export function fileActivityMatches(
  treePath: string,
  activityPaths: readonly string[],
  isDir: boolean,
): boolean {
  const tree = normalizePath(treePath);
  if (tree === undefined || activityPaths.length === 0) return false;
  for (const raw of activityPaths) {
    const path = normalizePath(raw);
    if (path === undefined) continue;
    if (path === tree || path.endsWith(`/${tree}`)) return true;
    if (isDir && (path.startsWith(`${tree}/`) || path.includes(`/${tree}/`))) return true;
  }
  return false;
}

export function explorerRowActivity(
  treePath: string,
  isDir: boolean,
  activity: ExplorerFileActivity,
): { readonly reading: boolean; readonly writing: boolean } {
  return {
    reading: fileActivityMatches(treePath, activity.reading, isDir),
    writing: fileActivityMatches(treePath, activity.writing, isDir),
  };
}
