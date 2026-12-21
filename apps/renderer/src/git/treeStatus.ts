/**
 * Git status decorations for the Explorer file tree.
 *
 * The repository read model carries two porcelain columns per file (index +
 * worktree). A tree row can only carry one signal, so states are combined into
 * a single display status here, and statuses are propagated to ancestor
 * directories so collapsed folders still surface descendant changes (the same
 * behaviour as VS Code's explorer decorations). Shared by the real tree and
 * the preview fixtures.
 */

import type { GitFileChange } from "@omp-studio/client-contract";
import { workspacePathForRepositoryFile } from "./workspacePaths";

export type TreeGitStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

/** Folder propagation order: attention-worthy first, noisy newcomers last. */
const PRIORITY: Readonly<Record<TreeGitStatus, number>> = {
  conflicted: 6,
  deleted: 5,
  renamed: 4,
  modified: 3,
  added: 2,
  untracked: 1,
};

export function combineGitFileState(change: GitFileChange): TreeGitStatus | undefined {
  if (change.conflicted || change.index === "conflicted" || change.worktree === "conflicted") return "conflicted";
  if (change.index === "untracked" || change.worktree === "untracked") return "untracked";
  if (change.index === "deleted" || change.worktree === "deleted") return "deleted";
  // Copied entries render like renames — both are "content now lives at a new path".
  if (change.index === "renamed" || change.index === "copied" || change.worktree === "renamed" || change.worktree === "copied") return "renamed";
  if (change.index === "added" || change.worktree === "added") return "added";
  if (change.index === "modified" || change.worktree === "modified") return "modified";
  return undefined;
}

export function buildGitStatusLookup(changes: ReadonlyArray<GitFileChange>, workspacePrefix = ""): ReadonlyMap<string, TreeGitStatus> {
  const lookup = new Map<string, TreeGitStatus>();
  const raise = (path: string, status: TreeGitStatus): void => {
    const current = lookup.get(path);
    if (current === undefined || PRIORITY[status] > PRIORITY[current]) lookup.set(path, status);
  };
  for (const change of changes) {
    const path = workspacePathForRepositoryFile(change.path, workspacePrefix);
    if (path === undefined) continue;
    const status = combineGitFileState(change);
    if (status === undefined) continue;
    raise(path, status);
    const segments = path.split("/");
    segments.pop();
    for (let depth = 1; depth <= segments.length; depth += 1) raise(segments.slice(0, depth).join("/"), status);
  }
  return lookup;
}

/** Color and accessible text describe the same consolidated status. */
export const GIT_STATUS_META = {
  modified: { letter: "M", className: "m", zh: "已修改", en: "Modified" },
  added: { letter: "A", className: "a", zh: "已暂存新增", en: "Staged addition" },
  deleted: { letter: "D", className: "d", zh: "已删除", en: "Deleted" },
  renamed: { letter: "R", className: "r", zh: "已重命名", en: "Renamed" },
  untracked: { letter: "U", className: "u", zh: "未跟踪", en: "Untracked" },
  conflicted: { letter: "!", className: "x", zh: "存在冲突", en: "Conflicted" },
} as const satisfies Record<TreeGitStatus, { letter: string; className: string; zh: string; en: string }>;
