/** Git models use repository paths; Explorer and file documents use workspace paths. */
export function repositoryPathForWorkspaceFile(path: string, workspacePrefix = ""): string {
  return workspacePrefix ? `${workspacePrefix}/${path}` : path;
}

export function workspacePathForRepositoryFile(path: string, workspacePrefix = ""): string | undefined {
  if (!workspacePrefix) return path;
  const prefix = `${workspacePrefix}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

/** Git paths always use `/` as the directory separator; `\` is a literal filename character. */
export function splitGitPath(path: string): { readonly name: string; readonly dir: string } {
  const index = path.lastIndexOf("/");
  if (index < 0) return { name: path, dir: "" };
  return { name: path.slice(index + 1), dir: `${path.slice(0, index)}/` };
}
