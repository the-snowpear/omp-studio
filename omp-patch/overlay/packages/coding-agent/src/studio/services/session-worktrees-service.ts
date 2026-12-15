import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { VcsGitRepo } from "@oh-my-pi/pi-natives";
import * as vcs from "@oh-my-pi/pi-natives/vcs";
import { getAgentDir, withFileLock, logger, pathIsWithinLexical } from "@oh-my-pi/pi-utils";
import { loadSkills, type Skill } from "../../extensibility/skills";
import { loadSlashCommands, type FileSlashCommand } from "../../extensibility/slash-commands";
import type { AgentSession } from "../../session/agent-session";
import type { SessionWorktree } from "../../worktree/backend";
import { readOvnfsRecords } from "../../worktree/ovnfs-records";
import { cfgSessionWorktreeScope } from "../../session/settings";
import { resolveResumeTarget, sessionDisplayName } from "../../session/session-listing";
import { SessionManager } from "../../session/session-manager";
import { FileSessionStorage } from "../../session/session-storage";
import {
	canAutoCreateWorktree,
	createSessionWorktree,
	defaultSessionWorktreeBranch,
	inspectSessionWorktree,
	planWorktreeExit,
	removeExitWorktrees,
	runSessionWorktreeHook,
	WorktreeHeadChangedError,
	type WorktreeExitPlan,
} from "../../session/session-worktree";
import { cfgWorktreeOnStart, cfgWorktreeOnExit } from "../../task/settings";
import type {
	SessionWorktreeRow,
	SessionWorktreeOperation,
	SessionWorktreeResultMap,
	WorktreeBase,
	WorktreeCreateStatus,
	WorktreeHookExecutionSummary,
	WorktreeHookStatus,
	WorktreeRefreshedItem,
	WorktreeRefreshedSummary,
	WorktreeRemovalPreview,
} from "../session-worktrees-protocol";
import type { SessionResumePreparation } from "../session-lifecycle-protocol";
import { runtimeText } from "../locale";
import type { StudioInteractionGateway } from "./interaction-port";
import { SessionControlError } from "./session-control-service";

interface OwnedWorktree {
	id: string;
	sessionId: string;
	operationId?: string;
	/** Repository-relative execution directory. Ownership and hooks always use the root. */
	prefix?: string;
	hook?: WorktreeHookExecutionSummary;
	worktree: SessionWorktree;
}
type CreateOperation = Extract<SessionWorktreeOperation, { kind: "worktrees.session.create" }>;
interface CreateTask {
	sessionId: string;
	cwd: string;
	controller: AbortController;
	status: WorktreeCreateStatus;
	registrationError?: SessionControlError;
}

function baseChanged(): SessionControlError {
	return new SessionControlError(
		"COMMAND_BLOCKED",
		runtimeText("基准分支已变化，请刷新后重新选择", "The base branch changed. Refresh and select it again."),
	);
}

function checkRefName(name: string): void {
	if (
		name.startsWith("-") ||
		name.endsWith(".") ||
		name.includes("..") ||
		name.includes("@{") ||
		/[\u0000-\u0020\u007f-\u009f~^:?*[\\]/u.test(name) ||
		name.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))
	)
		throw new SessionControlError("INVALID_ARGUMENT", runtimeText("分支名称无效。", "Invalid branch name."));
}

async function resolveBase(repository: VcsGitRepo, base: WorktreeBase, copy: boolean) {
	let ref: string | undefined;
	if (base.kind !== "head") {
		if (copy)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("仅从当前 HEAD 创建时可复制修改。", "Changes can only be copied from the current HEAD."),
			);
		checkRefName(base.name);
		ref = `${base.kind === "local" ? "refs/heads" : "refs/remotes"}/${base.name}`;
	}
	const oid = await (ref ? repository.resolveRef(ref) : repository.headSha()).catch(error => {
		if (vcs.isVcsError(error) && (error.code === "RefNotFound" || error.code === "ObjectNotFound")) return null;
		throw error;
	});
	if (!oid || oid !== base.expectedOid.toLowerCase()) throw baseChanged();
	return oid;
}

async function newBranch(repository: VcsGitRepo, rows: OwnedWorktree[], name?: string) {
	if (name !== undefined) {
		checkRefName(name);
		if (name === "HEAD" || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._/-]*$/u.test(name))
			throw new SessionControlError("INVALID_ARGUMENT", runtimeText("分支名称无效。", "Invalid branch name."));
	}
	const stem = name ?? defaultSessionWorktreeBranch();
	let branch = stem;
	let suffix = 2;
	while (rows.some(row => row.worktree.branch === branch) || (await repository.refExists(`refs/heads/${branch}`))) {
		if (name !== undefined)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(`分支 ${name} 已存在，请更换名称。`, `Branch ${name} already exists. Choose another name.`),
			);
		branch = `${stem}-${suffix++}`;
	}
	return branch;
}

function recoveredHook(owned: OwnedWorktree): WorktreeHookExecutionSummary {
	if (owned.hook) return owned.hook;
	return {
		state: "warning",
		startedAt: 0,
		finishedAt: 0,
		durationMs: 0,
		warnings: [
			runtimeText("初始化结果未知，请检查后手动继续。", "Initialization result unknown. Review before continuing."),
		],
	};
}
interface RefreshedItemKeyed {
	key: string;
	item: WorktreeRefreshedItem;
}
const clean = (cause: unknown) =>
	String(cause instanceof Error ? cause.message : cause)
		.replace(/[\u0000-\u001f]/gu, " ")
		.slice(0, 1024) || "Worktree operation failed";
const executionDirectory = async (cwd: string): Promise<string | undefined> => {
	try {
		const directory = await fs.realpath(cwd);
		return (await fs.stat(directory)).isDirectory() ? directory : undefined;
	} catch {
		return undefined;
	}
};
async function targetDirectory(owned: OwnedWorktree): Promise<string> {
	const root = owned.worktree.path;
	const target = path.resolve(root, owned.prefix ?? "");
	const directory = pathIsWithinLexical(root, target) ? await executionDirectory(target) : undefined;
	if (!directory || !pathIsWithinLexical(root, directory) || (owned.prefix && !path.relative(root, directory)))
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText(
				`已保留工作树 ${root}，但项目目录不存在或超出工作树范围：${target}`,
				`Worktree retained at ${root}, but the project directory is missing or outside the worktree: ${target}`,
			),
		);
	return directory;
}
const equalPath = async (a: string, b: string): Promise<boolean> => {
	try {
		const [left, right] = await Promise.all([fs.realpath(a), fs.realpath(b)]);
		return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
	} catch {
		// Missing or inaccessible directories cannot prove ownership.
		return false;
	}
};
function snapshotSessionSkills(session: AgentSession): RefreshedItemKeyed[] {
	const skills: readonly Skill[] = Array.isArray(session.skills) ? session.skills : [];
	return skills.map(skill => ({
		key: `${skill.name}\0${skill.source ?? ""}`,
		item: {
			name: clean(skill.name),
			description: clean(skill.description ?? ""),
			source: clean(skill.source ?? ""),
			location: "session",
		},
	}));
}
function snapshotSessionCommands(session: AgentSession): RefreshedItemKeyed[] {
	const slash: readonly FileSlashCommand[] = Array.isArray(session.slashCommands) ? session.slashCommands : [];
	const custom = Array.isArray(session.customCommands) ? session.customCommands : [];
	const items: RefreshedItemKeyed[] = slash.map(cmd => ({
		key: `${cmd.name}\0${cmd.source ?? ""}`,
		item: {
			name: clean(cmd.name),
			description: clean(cmd.description ?? ""),
			source: clean(cmd.source ?? ""),
			location: "session",
		},
	}));
	for (const cmd of custom) {
		const name = cmd.command?.name;
		if (!name) continue;
		const source = cmd.extensionPath ?? "";
		items.push({
			key: `${name}\0${source}`,
			item: {
				name: clean(name),
				description: clean(cmd.command.description ?? ""),
				source: clean(source),
				location: "session",
			},
		});
	}
	return items;
}
async function snapshotProjectDirItems(
	session: AgentSession,
	cwd: string,
	location: "session" | "worktree",
): Promise<{ skills: RefreshedItemKeyed[]; commands: RefreshedItemKeyed[] }> {
	try {
		const skillSettings = session.skillsSettings;
		const [loadedSkills, loadedCommands] = await Promise.all([
			loadSkills({
				cwd,
				enabled: skillSettings?.enabled,
				enableClaudeProject: skillSettings?.enableClaudeProject,
				enablePiUser: false,
				enablePiProject: skillSettings?.enablePiProject,
				enableAgentsUser: false,
				enableAgentsProject: skillSettings?.enableAgentsProject,
				customDirectories: [],
				ignoredSkills: skillSettings?.ignoredSkills,
				includeSkills: skillSettings?.includeSkills,
				extensionRoots: session.effectiveExtensionRoots,
			}),
			loadSlashCommands({ cwd, extensionRoots: session.effectiveExtensionRoots }),
		]);
		const skills = loadedSkills.skills
			.filter(skill => skill._source?.level === "project")
			.map(skill => ({
				key: `${skill.name}\0${skill.source ?? ""}`,
				item: {
					name: clean(skill.name),
					description: clean(skill.description ?? ""),
					source: clean(skill.source ?? ""),
					location,
				},
			}));
		const commands = loadedCommands
			.filter(cmd => cmd._source?.level === "project")
			.map(cmd => ({
				key: `${cmd.name}\0${cmd.source ?? ""}`,
				item: {
					name: clean(cmd.name),
					description: clean(cmd.description ?? ""),
					source: clean(cmd.source ?? ""),
					location,
				},
			}));
		return { skills, commands };
	} catch {
		return { skills: [], commands: [] };
	}
}
function diffRefreshedItems(
	before: readonly RefreshedItemKeyed[],
	after: readonly RefreshedItemKeyed[],
): {
	added: WorktreeRefreshedItem[];
	removed: string[];
} {
	const beforeKeys = new Set(before.map(entry => entry.key));
	const afterKeys = new Set(after.map(entry => entry.key));
	const added: WorktreeRefreshedItem[] = [];
	const seenAdded = new Set<string>();
	for (const entry of after) {
		if (!beforeKeys.has(entry.key) && !seenAdded.has(entry.key)) {
			seenAdded.add(entry.key);
			added.push(entry.item);
		}
	}
	const removed: string[] = [];
	const seenRemoved = new Set<string>();
	for (const entry of before) {
		if (!afterKeys.has(entry.key) && !seenRemoved.has(entry.item.name)) {
			seenRemoved.add(entry.item.name);
			removed.push(entry.item.name);
		}
	}
	return { added: added.slice(0, 100), removed: removed.slice(0, 100) };
}
export class StudioSessionWorktreesService {
	#pending:
		| { owner: string; preview: WorktreeRemovalPreview; plan: WorktreeExitPlan[]; owned: OwnedWorktree }
		| undefined;
	#busy = false;
	#createTask: CreateTask | undefined;
	#disposed = false;
	#startDecisionSession: string | undefined;
	#hookStatus: WorktreeHookStatus = { state: "idle", warnings: [] };
	#hookListeners = new Set<(status: WorktreeHookStatus) => void>();
	interaction: StudioInteractionGateway | undefined;
	constructor(readonly session: AgentSession) {}
	get running(): boolean {
		return this.#busy;
	}
	hookStatus(): WorktreeHookStatus {
		return structuredClone(this.#hookStatus);
	}
	onHookStatusChange(listener: (status: WorktreeHookStatus) => void): () => void {
		this.#hookListeners.add(listener);
		return () => {
			this.#hookListeners.delete(listener);
		};
	}
	#setHookStatus(status: WorktreeHookStatus): void {
		this.#hookStatus = status;
		const copy = structuredClone(status);
		for (const listener of this.#hookListeners) listener(copy);
	}
	dispose(): void {
		this.#disposed = true;
		this.#createTask?.controller.abort();
		this.#pending = undefined;
		this.#hookListeners.clear();
	}
	async ensureStartResolved(): Promise<void> {
		if (
			this.#startDecisionSession === this.session.sessionManager.getSessionId() ||
			this.session.messages.length ||
			cfgWorktreeOnStart.get(this.session.settings) === "off"
		)
			return;
		if (await canAutoCreateWorktree(this.session.sessionManager.getCwd()))
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				"Choose the session worktree before sending the first prompt",
			);
	}
	#check(id: string): void {
		if (this.#disposed || id !== this.session.sessionManager.getSessionId())
			throw new SessionControlError("COMMAND_BLOCKED", "Worktree session changed");
	}
	async #registry(): Promise<string> {
		const cwd = this.session.sessionManager.getCwd(),
			repository = vcs.git(cwd);
		const root = await fs.realpath(repository?.primaryRoot() ?? cwd);
		return path.join(
			getAgentDir(),
			"studio",
			"worktrees",
			createHash("sha256")
				.update(process.platform === "win32" ? root.toLowerCase() : root)
				.digest("hex") + ".json",
		);
	}
	async #load(file: string): Promise<OwnedWorktree[]> {
		try {
			const stat = await fs.lstat(file);
			if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1048576) throw Error("Invalid worktree registry");
			const rows: unknown = JSON.parse(await fs.readFile(file, "utf8"));
			if (!Array.isArray(rows) || rows.length > 1000) throw Error("Invalid worktree registry");
			for (const row of rows) {
				if (
					!row ||
					typeof row !== "object" ||
					typeof row.id !== "string" ||
					!/^[a-f0-9-]{36}$/u.test(row.id) ||
					typeof row.sessionId !== "string" ||
					(row.operationId !== undefined && typeof row.operationId !== "string") ||
					(row.prefix !== undefined && (typeof row.prefix !== "string" || path.isAbsolute(row.prefix))) ||
					!row.worktree
				)
					throw Error("Invalid managed worktree");
				for (const key of ["path", "sourceCwd", "branch", "baseCommit"])
					if (typeof row.worktree[key] !== "string" || !row.worktree[key])
						throw Error("Invalid managed worktree path");
				if (!path.isAbsolute(row.worktree.path) || !path.isAbsolute(row.worktree.sourceCwd))
					throw Error("Invalid worktree registry path");
			}
			return rows as OwnedWorktree[];
		} catch (cause) {
			if ((cause as { code?: string }).code === "ENOENT") return [];
			throw cause;
		}
	}
	async #save(file: string, rows: OwnedWorktree[]): Promise<void> {
		const temporary = file + "." + crypto.randomUUID() + ".partial";
		try {
			const data = JSON.stringify(rows);
			// Never replace a readable registry with one that exceeds the loader's limit.
			if (Buffer.byteLength(data) > 1048576)
				throw Error(runtimeText("工作树登记文件已满。", "The managed worktree registry is full."));
			await fs.writeFile(temporary, data, { flag: "wx", mode: 0o600 });
			await fs.rename(temporary, file);
		} finally {
			await fs.unlink(temporary).catch(() => {});
		}
	}
	async #row(owned: OwnedWorktree): Promise<SessionWorktreeRow> {
		const base = {
			id: owned.id,
			branch: owned.worktree.branch,
			directory: owned.worktree.path,
			backend: owned.worktree.ovnfs ? ("ovnfs" as const) : ("git" as const),
			sourceDirectory: owned.worktree.sourceCwd,
			sessionId: owned.sessionId,
			current: await this.#current(owned),
		};
		try {
			const stat = await fs.lstat(owned.worktree.path);
			if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Worktree directory is unavailable");
			const state = await inspectSessionWorktree(owned.worktree);
			return { ...base, dirty: state.dirty, hasCommits: state.moved, detached: state.offBranch, missing: false };
		} catch (cause) {
			return { ...base, dirty: false, hasCommits: true, detached: false, missing: true, reason: clean(cause) };
		}
	}
	async #current(owned: OwnedWorktree): Promise<boolean> {
		const cwd = this.session.sessionManager.getCwd();
		if (await equalPath(owned.worktree.path, cwd)) return true;
		if (!owned.prefix) return false;
		const directory = await targetDirectory(owned).catch(() => undefined);
		return directory !== undefined && equalPath(directory, cwd);
	}
	async #leases(owned: OwnedWorktree): Promise<() => void> {
		const repository = vcs.git(owned.worktree.sourceCwd);
		if (
			!repository ||
			(!owned.worktree.ovnfs &&
				!(
					await Promise.all((await repository.worktrees()).map(row => equalPath(row.path, owned.worktree.path)))
				).some(Boolean))
		)
			throw Error("Worktree is no longer registered in its source repository");
		const sessions = await SessionManager.list(owned.worktree.path);
		if (owned.prefix) {
			const directory = await targetDirectory(owned).catch(() => undefined);
			if (directory && directory !== owned.worktree.path) sessions.push(...(await SessionManager.list(directory)));
		}
		const releases: Array<() => void> = [];
		try {
			for (const session of sessions) {
				const release = new FileSessionStorage().claimSession(session.id, session.path);
				if (!release) throw Error("A live session still owns this worktree");
				releases.push(release);
			}
			return () => {
				for (const release of releases) release();
			};
		} catch (cause) {
			for (const release of releases) release();
			throw cause;
		}
	}
	async #createStatus(sessionId: string, operationId: string): Promise<WorktreeCreateStatus> {
		const unknown = { operationId, phase: "unknown" } as const;
		const task = this.#createTask;
		if (task?.sessionId === sessionId)
			return task.status.operationId === operationId ? structuredClone(task.status) : unknown;
		// A restarted runtime has no active task. Never schedule work from a read.
		const rows = await this.#load(await this.#registry());
		if (this.#disposed || this.session.sessionManager.getSessionId() !== sessionId) return unknown;
		if (this.#createTask !== task) return this.#createStatus(sessionId, operationId);
		const owned = rows.find(row => row.sessionId === sessionId && row.operationId === operationId);
		if (!owned) return unknown;
		return {
			operationId,
			phase: "created",
			branch: owned.worktree.branch,
			worktreeId: owned.id,
			hook: recoveredHook(owned),
		};
	}
	#checkpoint(task: CreateTask): void {
		this.#check(task.sessionId);
		if (this.session.sessionManager.getCwd() !== task.cwd)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("项目目录已变化。", "The project directory changed."),
			);
		if (task.controller.signal.aborted)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("工作树创建已取消。", "Worktree creation cancelled."),
			);
	}
	async #initialize(task: CreateTask, owned: OwnedWorktree): Promise<WorktreeHookExecutionSummary> {
		const { worktree } = owned;
		const startedAt = Date.now();
		task.status.phase = "running-hook";
		this.#setHookStatus({
			state: "running",
			worktreeId: owned.id,
			branch: worktree.branch,
			worktreePath: worktree.path,
			startedAt,
			warnings: [],
		});
		const beforeSkills = snapshotSessionSkills(this.session);
		const beforeCommands = snapshotSessionCommands(this.session);
		const session = this.session;
		this.#checkpoint(task);
		const warnings = await runSessionWorktreeHook(worktree, {
			get isDisposed() {
				return (
					session.isDisposed ||
					task.controller.signal.aborted ||
					session.sessionManager.getSessionId() !== task.sessionId ||
					session.sessionManager.getCwd() !== task.cwd
				);
			},
			refreshSkillsAndCommands() {
				task.status.phase = "refreshing";
				return session.refreshSkillsAndCommands();
			},
		});
		this.#checkpoint(task);
		task.status.phase = "refreshing";
		const loaded = await snapshotProjectDirItems(session, worktree.path, "worktree");
		this.#checkpoint(task);
		const skills = diffRefreshedItems(beforeSkills, [...snapshotSessionSkills(session), ...loaded.skills]);
		const commands = diffRefreshedItems(beforeCommands, [...snapshotSessionCommands(session), ...loaded.commands]);
		const refreshed: WorktreeRefreshedSummary = {
			skillsCount: loaded.skills.length,
			commandsCount: loaded.commands.length,
			addedSkills: skills.added,
			addedCommands: commands.added,
			removedSkills: skills.removed,
			removedCommands: commands.removed,
		};
		const finishedAt = Date.now();
		return {
			state: warnings.length ? "warning" : "succeeded",
			startedAt,
			finishedAt,
			durationMs: finishedAt - startedAt,
			warnings,
			refreshed,
		};
	}
	async #createLocked(
		operation: CreateOperation,
		task: CreateTask,
		file: string,
	): Promise<SessionWorktreeResultMap["worktrees.session.create"]> {
		this.#checkpoint(task);
		const rows = await this.#load(file);
		this.#checkpoint(task);
		const { sessionId, operationId, keepChanges = false, base } = operation;
		const { status } = task;
		const existing = operationId && rows.find(row => row.sessionId === sessionId && row.operationId === operationId);
		if (existing) {
			status.worktreeId = existing.id;
			status.branch = existing.worktree.branch;
			status.hook = recoveredHook(existing);
			const worktree = await this.#row(existing);
			if (worktree.missing)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					worktree.reason ?? runtimeText("工作树不可用。", "Worktree unavailable."),
				);
			return { worktree, cwd: await targetDirectory(existing), hook: status.hook };
		}
		const { cwd } = task;
		if (rows.length >= 1000)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("已达到受管工作树数量上限。", "Managed worktree limit reached."),
			);
		const repository = vcs.git(cwd);
		if (!repository) throw baseChanged();
		const prefix = repository.prefixOf(cwd);
		if (prefix == null)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("找不到项目目录。", "Project directory unavailable."),
			);
		const eligible = !operation.freshOnly || (await canAutoCreateWorktree(cwd, this.session.settings));
		const branch = await newBranch(repository, rows, operation.branch);
		const baseCommit = base ? await resolveBase(repository, base, keepChanges) : undefined;
		this.#checkpoint(task);
		if (
			operation.freshOnly &&
			(!eligible || this.#startDecisionSession === sessionId || this.session.messages.length)
		)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"当前会话已不再满足自动创建工作树的条件。",
					"The session is no longer eligible for an automatic worktree",
				),
			);
		if (this.session.isStreaming || this.session.isCompacting)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("请等待当前会话空闲。", "Wait until the current session is idle"),
			);
		status.branch = branch;
		status.phase = "checking-out";
		const worktree = await createSessionWorktree(cwd, this.session.settings, branch, { keepChanges, baseCommit });
		// Native checkout cannot be interrupted. Register first, even on cancellation or session change.
		const owned: OwnedWorktree = {
			id: crypto.randomUUID(),
			sessionId,
			operationId,
			prefix: prefix && prefix !== "." ? prefix : undefined,
			worktree,
		};
		rows.unshift(owned);
		try {
			await this.#save(file, rows);
			status.worktreeId = owned.id;
			this.#checkpoint(task);
			const hook = await this.#initialize(task, owned);
			status.hook = hook;
			this.#setHookStatus({ ...this.#hookStatus, ...hook });
			if (operationId) {
				owned.hook = hook;
				await this.#save(file, rows);
			}
			this.#checkpoint(task);
			const row = await this.#row(owned);
			if (row.missing) throw Error(row.reason ?? runtimeText("工作树不可用。", "Worktree unavailable."));
			return { worktree: row, cwd: await targetDirectory(owned), hook };
		} catch (cause) {
			if (cause instanceof SessionControlError) throw cause;
			const error = new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					`已创建分支 ${branch} 和工作树 ${worktree.path}，请检查后再继续：${clean(cause)}`,
					`Branch ${branch} and worktree ${worktree.path} were created. Review before continuing: ${clean(cause)}`,
				),
			);
			if (!status.worktreeId) task.registrationError = error;
			throw error;
		}
	}
	async #create(operation: CreateOperation) {
		const { sessionId, operationId = crypto.randomUUID() } = operation;
		const previous = this.#createTask;
		if (
			previous?.sessionId === sessionId &&
			previous.status.operationId === operationId &&
			previous.registrationError
		)
			throw previous.registrationError;
		const task: CreateTask = {
			sessionId,
			cwd: this.session.sessionManager.getCwd(),
			controller: new AbortController(),
			status: { operationId, phase: "preparing", startedAt: Date.now() },
		};
		this.#createTask = task;
		try {
			const file = await this.#registry();
			this.#checkpoint(task);
			await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
			const result = await withFileLock(file + ".lock", () => this.#createLocked(operation, task, file), {
				signal: task.controller.signal,
			});
			this.#checkpoint(task);
			task.status.phase = "created";
			if (operation.freshOnly) this.#startDecisionSession = sessionId;
			return result;
		} catch (cause) {
			task.status.phase = task.controller.signal.aborted ? "cancelled" : "failed";
			if (this.#hookStatus.state === "running") {
				const finishedAt = Date.now();
				this.#setHookStatus({
					...this.#hookStatus,
					state: "failed",
					finishedAt,
					durationMs: finishedAt - (this.#hookStatus.startedAt ?? finishedAt),
					warnings: [clean(cause)],
				});
			}
			if (cause instanceof WorktreeHeadChangedError) throw baseChanged();
			if (!(cause instanceof SessionControlError)) this.#checkpoint(task);
			throw cause;
		}
	}
	async execute(operation: SessionWorktreeOperation): Promise<unknown> {
		if (
			operation.kind === "worktrees.session.create.status" ||
			operation.kind === "worktrees.session.create.cancel"
		) {
			const { sessionId, operationId } = operation;
			const current = !this.#disposed && sessionId === this.session.sessionManager.getSessionId();
			if (operation.kind === "worktrees.session.create.status")
				return current ? this.#createStatus(sessionId, operationId) : { operationId, phase: "unknown" };
			const task = this.#createTask;
			if (
				!current ||
				!task ||
				task.sessionId !== sessionId ||
				task.status.operationId !== operationId ||
				!["preparing", "checking-out", "running-hook", "refreshing"].includes(task.status.phase)
			)
				return { cancelled: false };
			task.controller.abort();
			return { cancelled: true };
		}
		this.#check(operation.sessionId);
		if (operation.kind === "worktrees.session.hookStatus") return this.hookStatus();
		if (operation.kind === "worktrees.session.resume.list" || operation.kind === "worktrees.session.resume.prepare") {
			const cwd = this.session.sessionManager.getCwd();
			const scope = operation.scope ?? cfgSessionWorktreeScope.get(this.session.settings);
			const listing = await SessionManager.listForPicker(cwd, undefined, new FileSessionStorage(), scope);
			const sessions = await listing.complete;
			this.#check(operation.sessionId);
			if (operation.kind === "worktrees.session.resume.list") {
				const ovnfs = await readOvnfsRecords();
				return {
					scope,
					sessions: sessions.slice(0, 200).map(info => {
						// Match the native picker's bounded first-prompt and conversation preview.
						const first = info.firstMessage === "(no messages)" ? "" : info.firstMessage.trim();
						const rest = info.allMessagesText.startsWith(info.firstMessage)
							? info.allMessagesText.slice(info.firstMessage.length).trim()
							: "";
						return {
							sessionId: info.id,
							title: sessionDisplayName(info),
							modifiedAt: info.modified.toISOString(),
							currentDirectory: path.resolve(info.cwd) === path.resolve(cwd),
							directoryName: path.basename(info.cwd),
							...(() => {
								const record = ovnfs.find(row => path.resolve(row.root) === path.resolve(info.cwd));
								return record ? { backend: "ovnfs" as const, sourceDirectory: record.source } : {};
							})(),
							messageCount: info.messageCount,
							...(info.status ? { status: info.status } : {}),
							...(first ? { firstMessage: first.length > 1200 ? `${first.slice(0, 1200)}…` : first } : {}),
							...(rest ? { conversationExcerpt: rest.length > 1200 ? `…${rest.slice(-1200)}` : rest } : {}),
							...(info.continuationOf ? { continuationOf: info.continuationOf } : {}),
						};
					}),
					truncated: sessions.length > 200,
				};
			}
			const selected = sessions.find(info => info.id === operation.targetSessionId);
			if (!selected)
				throw new SessionControlError("INVALID_ARGUMENT", "Session is outside the selected resume scope");
			const target = await resolveResumeTarget(selected.id, cwd);
			this.#check(operation.sessionId);
			if (!target) throw new SessionControlError("INVALID_ARGUMENT", "Resume session is unavailable");
			const recordedCwd = target.session.cwd;
			let executionCwd = await executionDirectory(recordedCwd);
			if (operation.executionCwd !== undefined) {
				const chosen = await executionDirectory(operation.executionCwd);
				if (!chosen)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						runtimeText("所选执行工作区不可用。", "The selected execution workspace is unavailable"),
					);
				if (executionCwd && !(await equalPath(executionCwd, chosen))) {
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						runtimeText(
							"保存的会话目录仍存在；请在该工作区恢复会话。",
							"The saved session directory still exists; resume it in that workspace",
						),
					);
				}
				executionCwd = chosen;
			} else if (!executionCwd && (await SessionManager.isStrandedIn(target.session, cwd))) {
				// Native evidence says this removed worktree belongs to the already selected
				// workspace. Actual relocation is still owned by native resume at startup.
				executionCwd = await executionDirectory(cwd);
			}
			this.#check(operation.sessionId);
			return {
				targetSessionId: target.session.id,
				requestedSessionId: selected.id,
				recordedCwd,
				cwd: recordedCwd,
				...(executionCwd === undefined ? {} : { executionCwd }),
				requiresWorkspaceSelection: executionCwd === undefined,
			} satisfies SessionResumePreparation;
		}
		if (operation.kind === "worktrees.session.continueHere") {
			this.#startDecisionSession = operation.sessionId;
			return { continued: true };
		}
		if (operation.kind === "worktrees.session.startPolicy") {
			const eligible =
				this.#startDecisionSession !== operation.sessionId &&
				!this.session.messages.length &&
				!this.session.isStreaming &&
				!this.session.isCompacting &&
				(await canAutoCreateWorktree(this.session.sessionManager.getCwd()));
			return {
				eligible,
				policy: cfgWorktreeOnStart.get(this.session.settings),
				...(!eligible ? { reason: "Only a fresh session in a primary Git checkout can start a worktree" } : {}),
			};
		}
		if (operation.kind === "worktrees.session.list") {
			const rows = await this.#load(await this.#registry());
			return {
				worktrees: await Promise.all(rows.slice(0, 100).map(row => this.#row(row))),
				truncated: rows.length > 100,
			};
		}
		if (this.#busy) throw new SessionControlError("COMMAND_BLOCKED", "A worktree operation is already running");
		this.#busy = true;
		try {
			if (operation.kind === "worktrees.session.create") return await this.#create(operation);
			const file = await this.#registry();
			await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
			return await withFileLock(file + ".lock", async () => {
				const rows = await this.#load(file);
				this.#check(operation.sessionId);
				if (operation.kind === "worktrees.session.remove.apply") {
					const pending = this.#pending;
					this.#pending = undefined;
					if (
						!pending ||
						pending.owner !== operation.sessionId ||
						pending.preview.token !== operation.token ||
						pending.preview.expiresAt < Date.now()
					)
						throw new SessionControlError("COMMAND_BLOCKED", "Worktree removal preview expired");
					const release = await this.#leases(pending.owned);
					try {
						const messages = await removeExitWorktrees(pending.plan);
						const removed = !(await fs.lstat(pending.owned.worktree.path).catch(() => undefined));
						if (removed)
							await this.#save(
								file,
								rows.filter(row => row.id !== pending.owned.id),
							);
						return { removed, messages: messages.slice(0, 20).map(clean) };
					} finally {
						release();
					}
				}
				const owned = rows.find(row => row.id === operation.id);
				if (!owned) throw Error("Unknown managed worktree");
				const row = await this.#row(owned);
				if (row.missing) throw Error(row.reason ?? "Worktree unavailable");
				if (operation.kind === "worktrees.session.open") return { cwd: await targetDirectory(owned) };
				if (row.current || row.dirty || row.detached)
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						"Switch away and save all worktree changes before removing it",
					);
				const release = await this.#leases(owned);
				try {
					const messages: string[] = [],
						plan = await planWorktreeExit(
							[owned.worktree],
							"ask",
							async () => true,
							message => messages.push(message),
						);
					if (plan.length !== 1) throw Error(messages.join("; ") || "Worktree cannot be removed");
					const preview: WorktreeRemovalPreview = {
						token: crypto.randomUUID(),
						expiresAt: Date.now() + 300000,
						worktree: row,
						keepBranch: row.hasCommits,
					};
					this.#pending = { owner: operation.sessionId, owned, preview, plan };
					return preview;
				} finally {
					release();
				}
			});
		} finally {
			this.#busy = false;
		}
	}
	async cleanupOnShutdown(): Promise<void> {
		const policy = cfgWorktreeOnExit.get(this.session.settings);
		if (policy === "keep") return;
		const file = await this.#registry();
		await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
		await withFileLock(file + ".lock", async () => {
			const rows = await this.#load(file);
			for (const owned of rows) {
				if (!(await this.#current(owned))) continue;
				try {
					const release = await this.#leases(owned);
					try {
						const plan = await planWorktreeExit(
							[owned.worktree],
							policy,
							async (title, message) =>
								this.interaction
									? this.interaction.confirm({
											commandId: "worktree-exit:" + owned.id,
											title,
											message,
											destructive: true,
										})
									: false,
							message => logger.warn(message),
						);
						for (const message of await removeExitWorktrees(plan))
							this.session.emitNotice("info", message, "worktree-exit");
						if (!(await fs.lstat(owned.worktree.path).catch(() => undefined)))
							rows.splice(rows.indexOf(owned), 1);
					} finally {
						release();
					}
				} catch (cause) {
					logger.warn("Kept session worktree during shutdown", { error: clean(cause) });
				}
			}
			await this.#save(file, rows);
		});
	}
}
