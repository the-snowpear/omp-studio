import type { SessionResumePreparation } from "./session-lifecycle.js";

export interface SessionResumeRow {
  backend?: "git" | "ovnfs";
  sourceDirectory?: string;

  sessionId: string;
  title: string;
  modifiedAt: string;
  currentDirectory: boolean;
  continuationOf?: string;
  directoryName?: string;
  messageCount?: number;
  status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
  firstMessage?: string;
  conversationExcerpt?: string;
}
export interface SessionWorktreeRow {
  backend?: "git" | "ovnfs";
  sourceDirectory?: string;
   id: string; branch: string; directory: string; sessionId: string; current: boolean; dirty: boolean; hasCommits: boolean; detached: boolean; missing: boolean; reason?: string }
export interface WorktreeStartPolicy { eligible: boolean; policy: "off" | "ask" | "create"; reason?: string }
export interface WorktreeRemovalPreview { token: string; expiresAt: number; worktree: SessionWorktreeRow; keepBranch: boolean }
export type WorktreeHookState = "idle" | "running" | "succeeded" | "warning" | "failed";
export interface WorktreeRefreshedItem {
  name: string;
  description: string;
  source: string;
  location?: "session" | "worktree";
}
export interface WorktreeRefreshedSummary {
  skillsCount: number;
  commandsCount: number;
  addedSkills: WorktreeRefreshedItem[];
  addedCommands: WorktreeRefreshedItem[];
  removedSkills: string[];
  removedCommands: string[];
}
export interface WorktreeHookExecutionSummary {
  state: "succeeded" | "warning" | "failed";
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  warnings: string[];
  refreshed?: WorktreeRefreshedSummary;
}
export interface WorktreeHookStatus {
  state: WorktreeHookState;
  worktreeId?: string;
  branch?: string;
  worktreePath?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  warnings: string[];
  refreshed?: WorktreeRefreshedSummary;
}
export type WorktreeBase =
  | { kind: "head"; expectedOid: string }
  | { kind: "local" | "remote"; name: string; expectedOid: string };
export interface WorktreeCreateStatus {
  operationId: string;
  phase: "unknown" | "preparing" | "checking-out" | "running-hook" | "refreshing" | "created" | "cancelled" | "failed";
  startedAt?: number;
  branch?: string;
  worktreeId?: string;
  completed?: number;
  total?: number;
  hook?: WorktreeHookExecutionSummary;
}
export type SessionWorktreeOperation =
  | { kind: "worktrees.session.resume.list"; sessionId: string; scope?: "directory" | "repo" }
  | { kind: "worktrees.session.resume.prepare"; sessionId: string; targetSessionId: string; scope: "directory" | "repo"; executionWorkspaceId?: string; /** Host-resolved private path. */ executionCwd?: string }
  | { kind: "worktrees.session.list"; sessionId: string }
  | { kind: "worktrees.session.hookStatus"; sessionId: string }
  | { kind: "worktrees.session.startPolicy"; sessionId: string }
  | { kind: "worktrees.session.continueHere"; sessionId: string }
  | { kind: "worktrees.session.create"; sessionId: string; branch?: string; keepChanges?: boolean; freshOnly?: boolean; base?: WorktreeBase; operationId?: string }
  | { kind: "worktrees.session.create.status"; sessionId: string; operationId: string }
  | { kind: "worktrees.session.create.cancel"; sessionId: string; operationId: string }
  | { kind: "worktrees.session.open"; sessionId: string; id: string }
  | { kind: "worktrees.session.remove.prepare"; sessionId: string; id: string }
  | { kind: "worktrees.session.remove.apply"; sessionId: string; token: string };
export interface SessionWorktreeResultMap {
  "worktrees.session.resume.list": { scope: "directory" | "repo"; sessions: SessionResumeRow[]; truncated: boolean };
  "worktrees.session.resume.prepare": SessionResumePreparation;
  "worktrees.session.list": { worktrees: SessionWorktreeRow[]; truncated: boolean };
  "worktrees.session.hookStatus": WorktreeHookStatus;
  "worktrees.session.startPolicy": WorktreeStartPolicy;
  "worktrees.session.continueHere": { continued: true };
  "worktrees.session.create": { worktree: SessionWorktreeRow; workspaceId?: string; cwd?: string; hook?: WorktreeHookExecutionSummary };
  "worktrees.session.create.status": WorktreeCreateStatus;
  "worktrees.session.create.cancel": { cancelled: boolean };
  "worktrees.session.open": { workspaceId?: string; cwd?: string };
  "worktrees.session.remove.prepare": WorktreeRemovalPreview;
  "worktrees.session.remove.apply": { removed: boolean; messages: string[] };
}
export const SESSION_WORKTREE_KINDS = [
  "worktrees.session.resume.list", "worktrees.session.resume.prepare", "worktrees.session.list", "worktrees.session.hookStatus",
  "worktrees.session.startPolicy", "worktrees.session.continueHere", "worktrees.session.create",
  "worktrees.session.create.status", "worktrees.session.create.cancel", "worktrees.session.open",
  "worktrees.session.remove.prepare", "worktrees.session.remove.apply",
] as const;
export function isSessionWorktreeKind(kind: string): kind is SessionWorktreeOperation["kind"] { return (SESSION_WORKTREE_KINDS as readonly string[]).includes(kind); }
