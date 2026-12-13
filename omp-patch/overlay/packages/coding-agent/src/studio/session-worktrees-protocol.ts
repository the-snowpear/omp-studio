import * as path from "node:path";
import type { SessionResumePreparation } from "./session-lifecycle-protocol";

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

	id: string;
	branch: string;
	directory: string;
	sessionId: string;
	current: boolean;
	dirty: boolean;
	hasCommits: boolean;
	detached: boolean;
	missing: boolean;
	reason?: string;
}
export interface WorktreeStartPolicy {
	eligible: boolean;
	policy: "off" | "ask" | "create";
	reason?: string;
}
export interface WorktreeRemovalPreview {
	token: string;
	expiresAt: number;
	worktree: SessionWorktreeRow;
	keepBranch: boolean;
}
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
	| {
			kind: "worktrees.session.resume.prepare";
			sessionId: string;
			targetSessionId: string;
			scope: "directory" | "repo";
			executionWorkspaceId?: string;
			/** Host-resolved private path, never accepted from a client. */
			executionCwd?: string;
	  }
	| { kind: "worktrees.session.list"; sessionId: string }
	| { kind: "worktrees.session.hookStatus"; sessionId: string }
	| { kind: "worktrees.session.startPolicy"; sessionId: string }
	| { kind: "worktrees.session.continueHere"; sessionId: string }
	| {
			kind: "worktrees.session.create";
			sessionId: string;
			base?: WorktreeBase;
			operationId?: string;
			branch?: string;
			keepChanges?: boolean;
			freshOnly?: boolean;
	  }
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
	"worktrees.session.create": {
		worktree: SessionWorktreeRow;
		workspaceId?: string;
		cwd?: string;
		hook?: WorktreeHookExecutionSummary;
	};
	"worktrees.session.create.status": WorktreeCreateStatus;
	"worktrees.session.create.cancel": { cancelled: boolean };
	"worktrees.session.open": { workspaceId?: string; cwd?: string };
	"worktrees.session.remove.prepare": WorktreeRemovalPreview;
	"worktrees.session.remove.apply": { removed: boolean; messages: string[] };
}
export const SESSION_WORKTREE_KINDS = [
	"worktrees.session.resume.list",
	"worktrees.session.resume.prepare",
	"worktrees.session.list",
	"worktrees.session.hookStatus",
	"worktrees.session.startPolicy",
	"worktrees.session.continueHere",
	"worktrees.session.create",
	"worktrees.session.create.status",
	"worktrees.session.create.cancel",
	"worktrees.session.open",
	"worktrees.session.remove.prepare",
	"worktrees.session.remove.apply",
] as const;
export function isSessionWorktreeKind(kind: string): kind is SessionWorktreeOperation["kind"] {
	return (SESSION_WORKTREE_KINDS as readonly string[]).includes(kind);
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid worktree data");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 512): void {
	if (typeof value !== "string" || !value || value.length > max || /[\u0000-\u001f]/u.test(value))
		throw Error("Invalid worktree text");
}
function uuid(value: unknown): void {
	text(value, 36);
	if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value as string))
		throw Error("Invalid worktree identity");
}
function flag(value: unknown): void {
	if (typeof value !== "boolean") throw Error("Invalid worktree flag");
}
export function validateSessionWorktreeOperation(value: unknown): void {
	const resume = value as {
		kind?: string;
		sessionId?: unknown;
		targetSessionId?: unknown;
		scope?: unknown;
		executionWorkspaceId?: unknown;
		executionCwd?: unknown;
	};
	if (resume.kind === "worktrees.session.resume.list" || resume.kind === "worktrees.session.resume.prepare") {
		text(resume.sessionId, 128);
		if (resume.kind.endsWith("prepare")) {
			text(resume.targetSessionId, 128);
			if (resume.executionWorkspaceId !== undefined) text(resume.executionWorkspaceId, 128);
			if (resume.executionCwd !== undefined) {
				text(resume.executionCwd, 32768);
				if (!path.isAbsolute(resume.executionCwd as string)) throw Error("Execution workspace must be absolute");
			}
		}
		if (resume.scope !== undefined && resume.scope !== "directory" && resume.scope !== "repo")
			throw Error("Invalid resume scope");
		return;
	}
	const row = object(value);
	text(row.sessionId, 128);
	if (typeof row.kind !== "string" || !isSessionWorktreeKind(row.kind)) throw Error("Unknown worktree operation");
	if (row.kind === "worktrees.session.create") {
		if (row.operationId !== undefined) uuid(row.operationId);
		if (row.base !== undefined) {
			const base = object(row.base);
			if (typeof base.expectedOid !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(base.expectedOid))
				throw Error("Invalid worktree base commit");
			if (base.kind === "local" || base.kind === "remote") {
				text(base.name, 4096);
				if (row.keepChanges === true) throw Error("Worktree changes can only be copied from HEAD");
			} else if (base.kind !== "head") throw Error("Invalid worktree base kind");
		}
		if (row.branch !== undefined) {
			text(row.branch, 150);
			if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(row.branch as string)) throw Error("Invalid branch name");
		}
		if (row.keepChanges !== undefined) flag(row.keepChanges);
		if (row.freshOnly !== undefined) flag(row.freshOnly);
	} else if (row.kind === "worktrees.session.create.status" || row.kind === "worktrees.session.create.cancel") {
		uuid(row.operationId);
	} else if (row.kind === "worktrees.session.open" || row.kind === "worktrees.session.remove.prepare") {
		uuid(row.id);
	} else if (row.kind === "worktrees.session.remove.apply") {
		uuid(row.token);
	}
}
