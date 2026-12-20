import type { GitDiffReadModel, StudioClient, WorkspaceId } from "@omp-studio/client-contract";

const reads = new WeakMap<StudioClient, Map<string, Promise<GitDiffReadModel>>>();
/** Coalesce a simultaneous gutter/panel read. No cached patch survives the last consumer. */
export function readGitPatch(client: StudioClient, workspaceId: WorkspaceId, path: string, target: GitDiffReadModel["target"], revision?: string) {
  let pending = reads.get(client);
  if (!pending) { pending = new Map(); reads.set(client, pending); }
  const key = JSON.stringify([workspaceId, path, target, revision]);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = client.query("git.diff.get", { workspaceId, path, target }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
