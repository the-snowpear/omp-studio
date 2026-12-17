import type { SessionHistoryEntry, SessionHistoryReadModel, ThreadId } from "@omp-studio/client-contract";

export type ArchivedDeleteOutcome =
  | { readonly threadId: ThreadId; readonly status: "deleted"; readonly cleanupWarning?: string }
  | { readonly threadId: ThreadId; readonly status: "failed"; readonly reason: string };

export type DeleteArchivedSessions = (
  entries: readonly SessionHistoryEntry[],
  onProgress: (processed: number) => void,
) => Promise<readonly ArchivedDeleteOutcome[]>;

/** Keep Home and the full history page free of confirmed removals, including
 * when a background refresh returns a snapshot taken before the receipt. */
export function withoutDeletedSessions(model: SessionHistoryReadModel, deleted: ReadonlySet<string>): SessionHistoryReadModel {
  const entries = model.entries.filter(entry => !deleted.has(entry.historyId) && !deleted.has(entry.sessionId ?? ""));
  return entries.length === model.entries.length ? model : { entries, total: Math.max(0, model.total - (model.entries.length - entries.length)) };
}
