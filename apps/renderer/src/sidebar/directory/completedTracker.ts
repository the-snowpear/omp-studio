import type { ResidentSessionRow, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { sessionKey } from "./identity";
import type { SessionScopeKey, TargetId } from "./types";

/** A terminal belongs to a turn, not a phase. Compaction can hide running,
 * and cancellation can leave the previous turn's successful terminal in place. */
function completionChange(prior: ResidentSessionRow | undefined, row: ResidentSessionRow, modern: boolean) {
  const { phase, attention, lastTurnOutcome } = row;
  if (phase === "running" || phase === "waiting" || row.lastTurnError || lastTurnOutcome === "interrupted"
    || attention?.wait || attention?.ptyWaiting || attention?.terminal?.kind === "error") return "clear";
  if (!prior || phase !== "idle") return "keep";
  if (attention) {
    const terminal = attention.terminal;
    return terminal?.kind === "completed" && terminal.id !== prior.attention?.terminal?.id ? "complete" : "keep";
  }
  // Without event identity only a witnessed running → idle transition is evidence.
  return prior.phase === "running" && (!modern || lastTurnOutcome === "completed") ? "complete" : "keep";
}

/** One observer per target. Missing workers and connection resets break the transition chain. */
export class CompletedTracker {
  private previous = new Map<SessionScopeKey, ResidentSessionRow>();
  private readonly unread = new Map<SessionScopeKey, { workspaceId: WorkspaceId; completedAt: number }>();

  constructor(private readonly targetId: TargetId, private readonly now: () => number = Date.now) {}

  resetConnection() {
    this.previous.clear();
  }

  observe(rows: readonly ResidentSessionRow[], modern: boolean, focused?: SessionScopeKey): Set<WorkspaceId> {
    const next = new Map<SessionScopeKey, ResidentSessionRow>();
    const changed = new Set<WorkspaceId>();
    for (const row of rows) {
      const key = sessionKey(this.targetId, row.workspaceId, row.sessionId);
      next.set(key, row);
      const change = focused === key ? "clear" : completionChange(this.previous.get(key), row, modern);
      if (change === "clear") {
        if (this.unread.delete(key)) changed.add(row.workspaceId);
      } else if (change === "complete") {
        this.unread.set(key, { workspaceId: row.workspaceId, completedAt: this.now() });
        changed.add(row.workspaceId);
      }
    }
    this.previous = next;
    return changed;
  }

  has(workspaceId: WorkspaceId, sessionId: SessionId): boolean {
    return this.unread.has(sessionKey(this.targetId, workspaceId, sessionId));
  }

  markViewed(workspaceId: WorkspaceId, sessionId: SessionId): boolean {
    return this.unread.delete(sessionKey(this.targetId, workspaceId, sessionId));
  }

  forget(workspaceId: WorkspaceId, sessionId: SessionId) {
    this.previous.delete(sessionKey(this.targetId, workspaceId, sessionId));
    this.markViewed(workspaceId, sessionId);
  }

  expire(cutoff: number): Set<WorkspaceId> {
    const changed = new Set<WorkspaceId>();
    for (const [key, { workspaceId, completedAt }] of this.unread) {
      if (completedAt > cutoff) continue;
      this.unread.delete(key);
      changed.add(workspaceId);
    }
    return changed;
  }

  clear() {
    this.previous.clear();
    this.unread.clear();
  }
}
