import type { SessionHistoryEntry, SessionHistoryReadModel, SessionId } from "@omp-studio/client-contract";
import { isPlaceholderSessionTitle } from "../sidebar/sessionTitle";

type ProjectHistoryCache = Readonly<Record<string, { readonly model?: SessionHistoryReadModel }>>;

export type SessionHistoryMetadataPatch = Partial<Pick<SessionHistoryEntry, "title" | "pinned" | "status">>;

export function sessionHistoryEntryWithPatch(
  model: SessionHistoryReadModel | undefined,
  sessionId: SessionId,
  patch: SessionHistoryMetadataPatch,
): SessionHistoryReadModel | undefined {
  if (model === undefined) return undefined;
  let changed = false;
  const entries = model.entries.map(entry => {
    if (entry.sessionId !== sessionId || Object.entries(patch).every(([key, value]) => entry[key as keyof SessionHistoryEntry] === value)) return entry;
    changed = true;
    return { ...entry, ...patch };
  });
  return changed ? { ...model, entries } : model;
}

export function sessionHistoryCacheWithPatch(
  cache: ProjectHistoryCache,
  sessionId: SessionId,
  patch: SessionHistoryMetadataPatch,
): ProjectHistoryCache {
  let next: Record<string, ProjectHistoryCache[string]> | undefined;
  for (const [workspaceId, state] of Object.entries(cache)) {
    const model = sessionHistoryEntryWithPatch(state.model, sessionId, patch);
    if (model === undefined || model === state.model) continue;
    next ??= { ...cache };
    next[workspaceId] = { ...state, model };
  }
  return next ?? cache;
}

/** Prefer a non-placeholder title while read models converge across scopes. */
export function bestSessionHistoryEntry(
  entries: readonly (SessionHistoryEntry | undefined)[],
  sessionId: SessionId | undefined,
): SessionHistoryEntry | undefined {
  if (sessionId === undefined) return undefined;
  const matching = entries.filter((entry): entry is SessionHistoryEntry => entry?.sessionId === sessionId);
  return matching.find(entry => !isPlaceholderSessionTitle(entry.title)) ?? matching[0];
}
