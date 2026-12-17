import type { OutboxEntry } from "@omp-studio/client-contract";
import type { DirectoryRank } from "./types";

export const INITIAL_FAMILY_LIMIT = 6;
export const FAMILY_PAGE_SIZE = 10;

export function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function activityTier(row: DirectoryRank): 1 | 2 | 3 {
  return row.wait ? 1 : row.running ? 2 : 3;
}

export function directoryTier(row: DirectoryRank): 0 | 1 | 2 | 3 {
  return row.pinned ? 0 : activityTier(row);
}

export function compareRank(a: DirectoryRank, b: DirectoryRank): number {
  return directoryTier(a) - directoryTier(b)
    || activityTier(a) - activityTier(b)
    || b.activeAt - a.activeAt
    || compareId(a.sortId, b.sortId);
}

/** A folded child can lift its family. A detached child is a separate root. */
export function familyRank(parent: DirectoryRank, member: DirectoryRank): DirectoryRank {
  const wait = parent.wait ?? member.wait;
  return {
    sortId: parent.sortId,
    pinned: parent.pinned || member.pinned,
    ...(wait && { wait }),
    running: parent.running || member.running,
    activeAt: Math.max(parent.activeAt, member.activeAt),
  };
}

export type DeliveryActivity = "waiting" | "running" | "error" | "confirmed" | "withdrawn";
const phases = {
  approval: "waiting", paused: "waiting", worktree: "waiting",
  queued: "running", preparing: "running", launch: "running", dispatching: "running",
  failed: "error", unknown: "error",
  submitted: "confirmed", cancelled: "withdrawn", removed: "withdrawn",
} satisfies Record<OutboxEntry["phase"], DeliveryActivity>;

export function deliveryActivity(entry: OutboxEntry): DeliveryActivity {
  const state = phases[entry.phase];
  if (state === "confirmed" || state === "withdrawn" || state === "error") return state;
  if (entry.launch?.state.phase === "failed") return "error";
  if (entry.launch?.state.phase === "warning") return "waiting";
  return state;
}

export function submissionTime(entry: OutboxEntry, draftTime: number | undefined, firstSeen: number): number {
  return entry.submittedAt ? Date.parse(entry.submittedAt) : draftTime ?? firstSeen;
}
