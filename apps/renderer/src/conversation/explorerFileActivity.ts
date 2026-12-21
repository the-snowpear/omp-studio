import { stripFileSelector } from "./filePathMeta";

export type ExplorerFileActivity = {
  readonly reading: readonly string[];
  readonly writing: readonly string[];
};

export const EMPTY_EXPLORER_FILE_ACTIVITY: ExplorerFileActivity = { reading: [], writing: [] };

function normalizePath(path: string): string | undefined {
  const normalized = stripFileSelector(path).replaceAll("\\", "/").trim();
  if (!normalized || normalized.includes(" → ")) return undefined;
  return normalized;
}

function fileActivityMatches(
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
