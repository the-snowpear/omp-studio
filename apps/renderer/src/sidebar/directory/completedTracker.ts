import type { ResidentSessionRow, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { sessionKey } from "./identity";
import type { SessionScopeKey, TargetId } from "./types";

const COMPLETED_TTL = 10 * 60_000;

/** One observer per target. Missing workers and connection resets break the transition chain. */
export class CompletedTracker {
  private previous = new Map<SessionScopeKey, ResidentSessionRow>();
  private readonly unread = new Map<SessionScopeKey, { workspaceId: WorkspaceId; expires: number }>();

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
      const prior = this.previous.get(key);
      // A retry or cancellation can retain the previous successful outcome.
      // Use the terminal event when available, and keep the older Host fallback.
      const { attention } = row;
      const completed = attention
        ? attention.terminal?.kind === "completed" && row.lastTurnOutcome !== "interrupted" && !attention.wait && !attention.ptyWaiting
        : modern ? row.lastTurnOutcome === "completed" : row.lastTurnOutcome !== "interrupted";
      if (row.phase !== "idle" || row.lastTurnError || !completed || focused === key) {
        if (this.unread.delete(key)) changed.add(row.workspaceId);
      } else if (prior?.phase === "running" && (!attention || attention.terminal?.id !== prior.attention?.terminal?.id)) {
        this.unread.set(key, { workspaceId: row.workspaceId, expires: this.now() + COMPLETED_TTL });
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

  expire(): Set<WorkspaceId> {
    const changed = new Set<WorkspaceId>();
    const now = this.now();
    for (const [key, { workspaceId, expires }] of this.unread) {
      if (expires > now) continue;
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
