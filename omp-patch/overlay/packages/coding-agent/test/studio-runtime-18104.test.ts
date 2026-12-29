import { expect, test, mock, setSystemTime, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { TempDir, getAgentDir, setAgentDir, setWorktreesDir } from "@oh-my-pi/pi-utils";
import { readArchiveEntries } from "@oh-my-pi/pi-utils/ar";
import { Settings } from "../src/config/settings";
import { cfgTaskAgentAccountPools, cfgWorktreeClone, cfgWorktreeOnStart } from "../src/task/settings";
import {
	createSessionWorktree,
	defaultSessionWorktreeBranch,
	WorktreeHeadChangedError,
} from "../src/session/session-worktree";
import { cfgComposerPredictions } from "../src/modes/settings";
import { cfgRetryFallbackOn } from "../src/session/settings";
import { SessionManager } from "../src/session/session-manager";
import { closeSessionIndex } from "../src/session/session-index";
import type { AgentSession } from "../src/session/agent-session";
import type { EphemeralTurnOptions } from "../src/session/agent-session-types";
import { StudioFeatureSettingsService } from "../src/studio/services/feature-settings-service";
import { StudioSessionPortabilityService } from "../src/studio/services/session-portability-service";
import { StudioSessionWorktreesService } from "../src/studio/services/session-worktrees-service";
import { StudioMediaFiles } from "../src/studio/services/media-files";
import { StudioMessagePrediction } from "../src/studio/services/message-prediction";
import { StudioSessionCompressionService } from "../src/studio/services/session-compression-service";
import type { PortableExport, SessionImportPreview } from "../src/studio/session-portability-protocol";
import { validateSessionWorktreeOperation } from "../src/studio/session-worktrees-protocol";
import type {
	SessionWorktreeOperation,
	SessionWorktreeResultMap,
	SessionWorktreeRow,
	WorktreeCreateStatus,
	WorktreeRemovalPreview,
} from "../src/studio/session-worktrees-protocol";
import type { AgentSessionEvent } from "../src/session/agent-session-events";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { makeAssistantMessage } from "./session-manager/helpers";
test("feature settings preserve an empty account pool, reject malformed restrictions, and fence a session switch", async () => {
	const settings = Settings.isolated();
	const session = { sessionId: "main", settings } as AgentSession;
	const service = new StudioFeatureSettingsService(session);
	await service.execute({
		kind: "preferences.features.set",
		sessionId: "main",
		key: "task.agentAccountPools",
		scope: "session",
		value: { reviewer: { anthropic: [] } },
	});
	expect(cfgTaskAgentAccountPools.get(settings).reviewer?.anthropic).toEqual([]);
	await expect(
		service.execute({
			kind: "preferences.features.set",
			sessionId: "main",
			key: "task.agentAccountPools",
			scope: "session",
			value: { reviewer: { anthropic: "all" } },
		}),
	).rejects.toThrow();
	expect(cfgTaskAgentAccountPools.get(settings).reviewer?.anthropic).toEqual([]);
	await service.execute({
		kind: "preferences.features.set",
		sessionId: "main",
		key: "retry.fallbackOn",
		scope: "session",
		value: "usage-limit",
	});
	expect(cfgRetryFallbackOn.get(settings)).toBe("usage-limit");
	await expect(
		service.execute({
			kind: "preferences.features.set",
			sessionId: "stale",
			key: "retry.fallbackOn",
			scope: "session",
			value: "any",
		}),
	).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(cfgRetryFallbackOn.get(settings)).toBe("usage-limit");
});

test("session archives import as forks without overwriting the source, and anonymous exports remove user prose", async () => {
	const temp = TempDir.createSync("@studio-portability-"),
		originalAgentDir = getAgentDir(),
		originalEnv = process.env.PI_CODING_AGENT_DIR;
	let manager: SessionManager | undefined;
	let service: StudioSessionPortabilityService | undefined;
	try {
		setAgentDir(temp.join("agent"));
		const cwd = temp.join("workspace");
		await fs.mkdir(cwd);
		manager = SessionManager.create(cwd);
		manager.appendMessage({ role: "user", content: "private customer text 87419", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage());
		await manager.flush();
		const sessionId = manager.getSessionId(),
			sourceFile = manager.getSessionFile()!;
		const source = await fs.readFile(sourceFile);
		const media = new StudioMediaFiles(temp.join("media"));
		const session = {
			sessionId,
			sessionManager: manager,
			settings: Settings.isolated(),
			isStreaming: false,
			isCompacting: false,
		} as AgentSession;
		service = new StudioSessionPortabilityService(session, media);
		const packed = (await service.execute({
			kind: "session.portability.pack",
			sessionId,
			targetSessionId: sessionId,
		})) as PortableExport;
		const outputDirectory = path.join(
			media.directory,
			"outputs",
			createHash("sha256").update(sessionId).digest("hex"),
		);
		const bytes = await fs.readFile(path.join(outputDirectory, packed.asset.artifactId + ".bin"));
		const transferId = crypto.randomUUID(),
			artifactId = crypto.randomUUID(),
			inputs = path.join(media.directory, "inputs");
		await fs.mkdir(inputs, { recursive: true });
		await fs.writeFile(path.join(inputs, transferId + ".bin"), bytes);
		await fs.writeFile(
			path.join(inputs, transferId + ".json"),
			JSON.stringify({
				artifactId: transferId,
				name: "session.tar",
				kind: "transcript",
				mimeType: "application/x-tar",
				bytes: bytes.length,
				sha256: createHash("sha256").update(bytes).digest("hex"),
			}),
		);
		const review = (await service.execute({
			kind: "session.portability.prepare",
			sessionId,
			artifactId,
			targetCwd: cwd,
			inputTransfers: [{ artifactId, transferId }],
		})) as SessionImportPreview;
		expect(review.conflicts).toBe(true);
		const imported = (await service.execute({
			kind: "session.portability.import",
			sessionId,
			token: review.token,
		})) as { sessionId: string; mode: string };
		expect(imported.mode).toBe("forked");
		expect(imported.sessionId).not.toBe(sessionId);
		expect(await fs.readFile(sourceFile)).toEqual(source);
		await expect(
			service.execute({ kind: "session.portability.import", sessionId, token: review.token }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const anonymous = (await service.execute({
			kind: "session.portability.anonymize",
			sessionId,
			targetSessionId: sessionId,
		})) as PortableExport;
		const contents = await readArchiveEntries({
			path: path.join(outputDirectory, anonymous.asset.artifactId + ".bin"),
			format: "zip",
		});
		const text = [...contents.values()].map(value => new TextDecoder().decode(value)).join("\n");
		expect(text).not.toContain("private customer text 87419");
		expect(text).toContain("redacted");
	} finally {
		service?.dispose();
		await manager?.close();
		closeSessionIndex();
		setAgentDir(originalAgentDir);
		if (originalEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
		await temp.remove();
	}
});

function git(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", "-c", "user.name=Studio Test", "-c", "user.email=test@example.test", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode) throw Error(result.stderr.toString());
	return result.stdout.toString().trim();
}

type CreateInput = Omit<Extract<SessionWorktreeOperation, { kind: "worktrees.session.create" }>, "kind" | "sessionId">;

async function launchFixture() {
	const temp = TempDir.createSync("@studio-worktree-launch-");
	const originalAgentDir = getAgentDir();
	const originalEnv = process.env.PI_CODING_AGENT_DIR;
	const originalWorktrees = process.env.OMP_WORKTREE_DIR;
	const repo = temp.join("repo");
	const project = path.join(repo, "project");
	await fs.mkdir(project, { recursive: true });
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "core.autocrlf", "false");
	git(repo, "config", "core.hooksPath", temp.join("hooks"));
	await Bun.write(path.join(project, "file.txt"), "A\n");
	await Bun.write(path.join(repo, ".gitignore"), "ignored.txt\n");
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "A");
	const a = git(repo, "rev-parse", "HEAD");
	git(repo, "switch", "-qc", "develop");
	await Bun.write(path.join(project, "file.txt"), "B\n");
	git(repo, "commit", "-qam", "B");
	const b = git(repo, "rev-parse", "HEAD");
	git(repo, "update-ref", "refs/remotes/origin/develop", b);
	git(repo, "switch", "-q", "main");
	git(repo, "worktree", "add", "-q", temp.join("occupied"), "develop");
	const settings = Settings.isolated({ "isolation.backend": "rcopy", "worktree.cleanSource": true });
	const sessionId = crypto.randomUUID();
	const session = {
		sessionId,
		sessionManager: { getSessionId: () => sessionId, getCwd: () => project },
		settings,
		messages: [],
		refreshSkillsAndCommands: mock(async () => {}),
	} as unknown as AgentSession;
	const service = new StudioSessionWorktreesService(session);
	setAgentDir(temp.join("agent"));
	delete process.env.OMP_WORKTREE_DIR;
	setWorktreesDir(temp.join("worktrees"));
	const create = (input: CreateInput, runtime = service) =>
		runtime.execute({
			kind: "worktrees.session.create",
			sessionId,
			...input,
		}) as Promise<SessionWorktreeResultMap["worktrees.session.create"]>;
	const status = (operationId: string, runtime = service) =>
		runtime.execute({
			kind: "worktrees.session.create.status",
			sessionId,
			operationId,
		}) as Promise<WorktreeCreateStatus>;
	const cancel = (operationId: string) =>
		service.execute({ kind: "worktrees.session.create.cancel", sessionId, operationId });
	return {
		repo,
		project,
		temp,
		a,
		b,
		settings,
		sessionId,
		session,
		service,
		create,
		status,
		cancel,
		async [Symbol.asyncDispose]() {
			service.dispose();
			setWorktreesDir(undefined);
			if (originalWorktrees === undefined) delete process.env.OMP_WORKTREE_DIR;
			else process.env.OMP_WORKTREE_DIR = originalWorktrees;
			setAgentDir(originalAgentDir);
			if (originalEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
			await temp.remove();
		},
	};
}

test("pinned remote and occupied local bases preserve the source and restore the matching subdirectory", async () => {
	await using f = await launchFixture();
	const { repo, project, a, b, settings, sessionId, service, create, status } = f;
	const base = { kind: "remote", name: "origin/develop", expectedOid: b } as const;
	const operationId = crypto.randomUUID();
	// Force the same short name to resolve to A if the namespace is lost.
	git(repo, "branch", "origin/develop", a);
	await Bun.write(path.join(project, "file.txt"), "staged\n");
	git(repo, "add", ".");
	await Bun.write(path.join(project, "file.txt"), "unstaged\n");
	await Bun.write(path.join(repo, "untracked.txt"), "new\n");
	await Bun.write(path.join(repo, "ignored.txt"), "ignored\n");
	const source = () => [
		git(repo, "branch", "--show-current"),
		git(repo, "rev-parse", "HEAD"),
		git(repo, "diff", "--cached"),
		git(repo, "diff"),
		git(repo, "status", "--porcelain"),
	];
	const before = source();
	const remote = await create({ base, operationId, freshOnly: true });
	const root = remote.worktree.directory;
	expect(remote.cwd).toBe(path.join(root, "project"));
	expect(git(root, "rev-parse", "HEAD")).toBe(b);
	expect(git(root, "branch", "--show-current")).toBe(remote.worktree.branch);
	expect(await Bun.file(path.join(root, "project", "file.txt")).text()).toBe("B\n");
	expect(await Bun.file(path.join(root, "untracked.txt")).exists()).toBe(false);
	expect(await service.execute({ kind: "worktrees.session.open", sessionId, id: remote.worktree.id })).toEqual({
		cwd: remote.cwd,
	});
	expect(await status(operationId)).toMatchObject({
		phase: "created",
		worktreeId: remote.worktree.id,
		hook: remote.hook,
	});
	expect(await f.cancel(operationId)).toEqual({ cancelled: false });
	const inventory = () => [git(repo, "worktree", "list", "--porcelain"), git(repo, "branch", "--list")];
	const recorded = inventory();
	git(repo, "update-ref", "refs/remotes/origin/develop", a);
	const recovered = new StudioSessionWorktreesService(f.session);
	try {
		expect(await status(operationId, recovered)).toMatchObject({ phase: "created", hook: remote.hook });
		expect(await create({ base, operationId, freshOnly: true }, recovered)).toEqual(remote);
		expect(f.session.refreshSkillsAndCommands).toHaveBeenCalledTimes(1);
	} finally {
		recovered.dispose();
	}
	const staleId = crypto.randomUUID();
	await expect(create({ base, operationId: staleId })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(await status(staleId)).toMatchObject({ phase: "failed" });
	git(repo, "update-ref", "-d", "refs/remotes/origin/develop");
	await expect(create({ base })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	await expect(create({ branch: remote.worktree.branch })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	await expect(
		create({ base: { kind: "local", name: "develop", expectedOid: b }, keepChanges: true }),
	).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	expect(inventory()).toEqual(recorded);
	cfgWorktreeClone.override(settings, false);
	const named = { branch: "wt/保留", base: { kind: "local", name: "develop", expectedOid: b } } as const;
	validateSessionWorktreeOperation({ kind: "worktrees.session.create", sessionId, ...named });
	const local = await create(named);
	expect(git(local.worktree.directory, "branch", "--show-current")).toBe(named.branch);
	expect(git(local.worktree.directory, "rev-parse", "HEAD")).toBe(b);
	expect(await Bun.file(path.join(local.worktree.directory, "ignored.txt")).exists()).toBe(false);
	cfgWorktreeClone.override(settings, true);
	const copy = await create({ base: { kind: "head", expectedOid: a }, keepChanges: true });
	expect(git(copy.worktree.directory, "rev-parse", "HEAD")).toBe(a);
	expect(await Bun.file(path.join(copy.worktree.directory, "project", "file.txt")).text()).toBe("unstaged\n");
	expect(await Bun.file(path.join(copy.worktree.directory, "untracked.txt")).text()).toBe("new\n");
	expect(source()).toEqual(before);
	expect(await Bun.file(path.join(repo, "untracked.txt")).text()).toBe("new\n");
	expect(await Bun.file(path.join(repo, "ignored.txt")).text()).toBe("ignored\n");
}, 20000);

test("automatic names pick the first free suffix and explicit names are never rewritten", async () => {
	await using f = await launchFixture();
	const now = new Date(2026, 3, 5, 6, 7, 8);
	const stem = defaultSessionWorktreeBranch(now);
	git(f.repo, "branch", stem);
	git(f.repo, "branch", `${stem}-3`);
	setSystemTime(now);
	try {
		expect((await f.create({})).worktree.branch).toBe(`${stem}-2`);
		await expect(f.create({ branch: stem })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect((await f.create({})).worktree.branch).toBe(`${stem}-4`);
	} finally {
		setSystemTime();
	}
});

test("registry failure reports the retained checkout and does not repeat a completed native creation", async () => {
	await using f = await launchFixture();
	const operationId = crypto.randomUUID();
	const root = await fs.realpath(f.repo);
	const key = createHash("sha256")
		.update(process.platform === "win32" ? root.toLowerCase() : root)
		.digest("hex");
	const registry = path.join(getAgentDir(), "studio", "worktrees", `${key}.json`);
	// Block only the atomic rename, after the locked lookup has succeeded.
	const flush = vi.spyOn(f.settings, "flush").mockImplementationOnce(async () => {
		await fs.mkdir(registry);
	});
	try {
		await expect(f.create({ operationId, branch: "wt/retained" })).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
			message: expect.stringContaining("wt/retained"),
		});
	} finally {
		flush.mockRestore();
		await fs.rmdir(registry);
	}
	const after = git(f.repo, "worktree", "list", "--porcelain");
	expect(after).toContain("refs/heads/wt/retained");
	expect(await f.status(operationId)).toMatchObject({ phase: "failed", branch: "wt/retained" });
	await expect(f.create({ operationId })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(git(f.repo, "worktree", "list", "--porcelain")).toBe(after);
});

test("subdirectory missing on the selected base leaves a manageable root without opening it as the project", async () => {
	await using f = await launchFixture();
	const { repo, sessionId, service, status } = f;
	const operationId = crypto.randomUUID();
	const projectTree = git(repo, "rev-parse", "HEAD:project");
	const other = git(repo, "commit-tree", projectTree, "-m", "no project directory");
	git(repo, "branch", "other", other);
	const request = { operationId, base: { kind: "local", name: "other", expectedOid: other } } as const;
	await expect(f.create(request)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	const failed = await status(operationId);
	expect(failed.phase).toBe("failed");
	const { worktrees } = (await service.execute({ kind: "worktrees.session.list", sessionId })) as {
		worktrees: SessionWorktreeRow[];
	};
	expect(worktrees).toMatchObject([{ id: failed.worktreeId, missing: false }]);
	const row = worktrees[0]!;
	await expect(service.execute({ kind: "worktrees.session.open", sessionId, id: row.id })).rejects.toMatchObject({
		code: "COMMAND_BLOCKED",
	});
	await fs.symlink(f.project, path.join(row.directory, "project"), process.platform === "win32" ? "junction" : "dir");
	await expect(f.create(request)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(git(row.directory, "rev-parse", "HEAD")).toBe(other);
});

test("cancellation before checkout creates nothing; in-flight checkout is registered without starting the hook", async () => {
	await using f = await launchFixture();
	const { repo, create, service, status, sessionId, cancel } = f;
	const initial = git(repo, "worktree", "list", "--porcelain");
	const early = crypto.randomUUID();
	const pending = create({ operationId: early });
	const preparing = status(early);
	const accepted = cancel(early);
	await expect(pending).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	expect(await preparing).toMatchObject({ phase: "preparing" });
	expect(await accepted).toEqual({ cancelled: true });
	expect(await status(early)).toMatchObject({ phase: "cancelled" });
	expect(git(repo, "worktree", "list", "--porcelain")).toBe(initial);
	const operationId = crypto.randomUUID();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const flush = vi.spyOn(f.settings, "flush").mockImplementationOnce(async () => {
		entered.resolve();
		await release.promise;
	});
	const checkout = create({ operationId, branch: "wt/cancelled" });
	try {
		await Promise.race([entered.promise, checkout]);
		expect(await status(operationId)).toMatchObject({ phase: "checking-out", branch: "wt/cancelled" });
		expect(await status(early)).toEqual({ operationId: early, phase: "unknown" });
		expect(await cancel(early)).toEqual({ cancelled: false });
		expect(
			await service.execute({ kind: "worktrees.session.create.cancel", sessionId: "another", operationId }),
		).toEqual({ cancelled: false });
		expect(await cancel(operationId)).toEqual({ cancelled: true });
	} finally {
		release.resolve();
		flush.mockRestore();
	}
	await expect(checkout).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	const stopped = await status(operationId);
	expect(stopped).toMatchObject({ phase: "cancelled", worktreeId: expect.any(String) });
	expect(f.session.refreshSkillsAndCommands).not.toHaveBeenCalled();
	const recovered = new StudioSessionWorktreesService(f.session);
	try {
		expect(await status(operationId, recovered)).toMatchObject({
			phase: "created",
			worktreeId: stopped.worktreeId,
			hook: { state: "warning" },
		});
		expect(await recovered.execute({ kind: "worktrees.session.list", sessionId })).toMatchObject({
			worktrees: [{ id: stopped.worktreeId, branch: "wt/cancelled" }],
		});
		expect(await status(early, recovered)).toEqual({ operationId: early, phase: "unknown" });
	} finally {
		recovered.dispose();
	}
});

test("cancellation during initialization waits for the active rescan and keeps the worktree", async () => {
	await using f = await launchFixture();
	const operationId = crypto.randomUUID();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	f.session.refreshSkillsAndCommands = async () => {
		started.resolve();
		await release.promise;
	};
	let hookPhase: Promise<WorktreeCreateStatus> | undefined;
	const unsubscribe = f.service.onHookStatusChange(event => {
		if (event.state === "running") hookPhase = f.status(operationId);
	});
	const pending = f.create({ operationId });
	try {
		await Promise.race([started.promise, pending]);
		expect(await hookPhase).toMatchObject({ phase: "running-hook", worktreeId: expect.any(String) });
		expect(await f.cancel(operationId)).toEqual({ cancelled: true });
		expect(await f.status(operationId)).toMatchObject({ phase: "refreshing" });
	} finally {
		release.resolve();
		unsubscribe();
	}
	await expect(pending).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	const result = await f.status(operationId);
	expect(result.phase).toBe("cancelled");
	expect(f.service.hookStatus().state).not.toBe("running");
	const opened = (await f.service.execute({
		kind: "worktrees.session.open",
		sessionId: f.sessionId,
		id: result.worktreeId!,
	})) as { cwd: string };
	expect(git(opened.cwd, "rev-parse", "HEAD")).toBe(f.a);
});

test("a pinned copy checks HEAD again at the native boundary and a failed hook is not replayed", async () => {
	await using f = await launchFixture();
	const { repo, settings, b, create, status, temp } = f;
	await expect(
		createSessionWorktree(repo, settings, "wt/stale-copy", { baseCommit: b, keepChanges: true }),
	).rejects.toBeInstanceOf(WorktreeHeadChangedError);
	expect(git(repo, "branch", "--list", "wt/stale-copy")).toBe("");
	const hook = temp.join("hooks", "post-checkout");
	await Bun.write(hook, "#!/bin/sh\necho setup >> hook-log\nexit 1\n");
	await fs.chmod(hook, 0o755);
	const operationId = crypto.randomUUID();
	const result = await create({ operationId });
	expect(result.hook?.state).toBe("warning");
	expect(await status(operationId)).toMatchObject({ phase: "created", hook: result.hook });
	expect(await create({ operationId })).toEqual(result);
	expect(await Bun.file(path.join(result.worktree.directory, "hook-log")).text()).toBe("setup\n");
});

test("worktree removal preserves files changed after review and startup policy fences the first prompt", async () => {
	const temp = TempDir.createSync("@studio-worktrees-"),
		originalAgentDir = getAgentDir(),
		originalEnv = process.env.PI_CODING_AGENT_DIR,
		originalWorktrees = process.env.OMP_WORKTREE_DIR;
	let manager: SessionManager | undefined;
	let service: StudioSessionWorktreesService | undefined;
	try {
		setAgentDir(temp.join("agent"));
		// Runner temp roots can be aliases (/var on macOS or a Windows short path).
		// Reproduce that on every platform without requiring a particular runner.
		const worktrees = temp.join("wt-real"),
			worktreeAlias = temp.join("wt-alias");
		await fs.mkdir(worktrees);
		await fs.symlink(worktrees, worktreeAlias, process.platform === "win32" ? "junction" : "dir");
		setWorktreesDir(worktreeAlias);
		const cwd = temp.join("repo");
		await fs.mkdir(cwd);
		git(cwd, "init", "-q", "-b", "main");
		// CLI Git and the native checkout must agree regardless of machine-wide CRLF defaults.
		git(cwd, "config", "core.autocrlf", "false");
		await fs.writeFile(path.join(cwd, "source.txt"), "source\n");
		git(cwd, "add", ".");
		git(cwd, "commit", "-qm", "initial");
		manager = SessionManager.create(cwd);
		const settings = Settings.isolated();
		cfgWorktreeOnStart.override(settings, "ask");
		const sessionId = manager.getSessionId();
		let providerSessionId = sessionId;
		const session = {
			get sessionId() {
				return providerSessionId;
			},
			sessionManager: manager,
			messages: [],
			settings,
			isStreaming: false,
			isCompacting: false,
		} as unknown as AgentSession;
		service = new StudioSessionWorktreesService(session);
		await expect(service.ensureStartResolved()).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		// Plan approval and /clear rotate the provider identity, not the Studio session.
		providerSessionId = crypto.randomUUID();
		expect(await service.execute({ kind: "worktrees.session.startPolicy", sessionId })).toMatchObject({
			eligible: true,
			policy: "ask",
		});
		await service.execute({ kind: "worktrees.session.continueHere", sessionId });
		providerSessionId = crypto.randomUUID();
		await service.ensureStartResolved();
		const created = (await service.execute({
			kind: "worktrees.session.create",
			sessionId,
			branch: "wt/review-test",
			keepChanges: false,
		})) as { worktree: SessionWorktreeRow };
		const aliasedSession = {
			...session,
			sessionId: "alias-reader",
			sessionManager: {
				getSessionId: () => "alias-reader",
				getCwd: () => path.join(worktreeAlias, path.basename(created.worktree.directory)),
			},
		} as unknown as AgentSession;
		const aliased = new StudioSessionWorktreesService(aliasedSession);
		try {
			const listing = (await aliased.execute({
				kind: "worktrees.session.list",
				sessionId: aliasedSession.sessionId,
			})) as { worktrees: SessionWorktreeRow[] };
			expect(listing.worktrees.find(row => row.id === created.worktree.id)?.current).toBe(true);
		} finally {
			aliased.dispose();
		}
		const review = (await service.execute({
			kind: "worktrees.session.remove.prepare",
			sessionId,
			id: created.worktree.id,
		})) as WorktreeRemovalPreview;
		await fs.writeFile(path.join(created.worktree.directory, "new-work.txt"), "do not remove");
		const result = (await service.execute({
			kind: "worktrees.session.remove.apply",
			sessionId,
			token: review.token,
		})) as { removed: boolean; messages: string[] };
		expect(result.removed).toBe(false);
		expect(result.messages.join(" ")).toContain("changed");
		expect(await fs.readFile(path.join(created.worktree.directory, "new-work.txt"), "utf8")).toBe("do not remove");
		await expect(
			service.execute({
				kind: "worktrees.session.remove.prepare",
				sessionId,
				id: created.worktree.id,
			}),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	} finally {
		service?.dispose();
		await manager?.close();
		closeSessionIndex();
		setWorktreesDir(undefined);
		if (originalWorktrees === undefined) delete process.env.OMP_WORKTREE_DIR;
		else process.env.OMP_WORKTREE_DIR = originalWorktrees;
		setAgentDir(originalAgentDir);
		if (originalEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
		await temp.remove();
	}
});

test("message suggestions require opt-in, cancel when a draft appears, and still account for a late reply", async () => {
	const settings = Settings.isolated();
	const reply = Promise.withResolvers<{ replyText: string; assistantMessage: AssistantMessage }>();
	const usage = mock(() => {}),
		publish = mock(() => {}),
		run = mock(async (options: EphemeralTurnOptions) => {
			const result = await reply.promise;
			// Native side turns report billed messages through onUsage, even after cancellation.
			options.onUsage?.(result.assistantMessage);
			return result;
		});
	const assistant = {
		role: "assistant",
		content: [{ type: "text", text: "Completed" }],
		timestamp: 1,
	} as AssistantMessage;
	const listeners = new Set<(event: AgentSessionEvent) => void>();
	const session = {
		sessionId: "main",
		settings,
		model: { id: "test", provider: "test", api: "openai-completions" },
		messages: [assistant],
		isStreaming: false,
		isCompacting: false,
		ephemeralMaxTokensPreservesRequest: () => true,
		runEphemeralTurn: run,
		waitForIdle: async () => {},
		subscribe: (listener: (event: AgentSessionEvent) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		sessionManager: { getSessionId: () => "main", getLeafId: () => "leaf", appendModelUsage: usage },
	} as unknown as AgentSession;
	const service = new StudioMessagePrediction(session, publish);
	try {
		service.update("channel", 1, true);
		expect(run).not.toHaveBeenCalled();
		cfgComposerPredictions.override(settings, true);
		service.update("channel", 2, true);
		expect(run).toHaveBeenCalledTimes(1);
		const request = run.mock.calls[0]![0];
		service.update("channel", 3, false);
		expect(request.signal?.aborted).toBe(true);
		publish.mockClear();
		reply.resolve({
			replyText: "Add regression coverage",
			assistantMessage: {
				...assistant,
				api: "openai-completions",
				provider: "test",
				model: "test",
				usage: {
					input: 1,
					output: 2,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 3,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
			},
		});
		await run.mock.results[0]!.value;
		expect(publish).not.toHaveBeenCalled();
		expect(usage).toHaveBeenCalledTimes(1);
	} finally {
		service.dispose();
	}
	expect(listeners.size).toBe(0);
});

test("compression rechecks reviewed files and leaves compressed session bytes readable", async () => {
	const temp = TempDir.createSync("@studio-compression-"),
		originalAgentDir = getAgentDir(),
		originalEnv = process.env.PI_CODING_AGENT_DIR;
	let manager: SessionManager | undefined;
	let service: StudioSessionCompressionService | undefined;
	try {
		setAgentDir(temp.join("agent"));
		const cwd = temp.join("workspace");
		await fs.mkdir(cwd);
		manager = SessionManager.create(cwd);
		manager.appendMessage({ role: "user", content: "compressible session content ".repeat(10000), timestamp: 1 });
		manager.appendMessage(makeAssistantMessage());
		await manager.flush();
		const file = manager.getSessionFile()!;
		await manager.close();
		manager = undefined;
		const old = new Date(Date.now() - 10 * 86400000);
		await fs.utimes(file, old, old);
		service = new StudioSessionCompressionService({
			sessionId: "maintenance",
			settings: Settings.isolated(),
		} as AgentSession);
		const scan = await service.execute({ kind: "maintenance.compression.scan", sessionId: "maintenance" });
		if (!scan.summary?.supported) {
			expect(scan.phase).toBe("complete");
			expect(scan.token).toBeUndefined();
			await expect(
				service.execute({
					kind: "maintenance.compression.apply",
					sessionId: "maintenance",
					token: crypto.randomUUID(),
				}),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			return;
		}
		expect(scan.summary.candidates).toBeGreaterThan(0);
		await fs.appendFile(file, "\n");
		const skipped = await service.execute({
			kind: "maintenance.compression.apply",
			sessionId: "maintenance",
			token: scan.token!,
		});
		expect(skipped.summary?.compressed).toBe(0);
		const before = await fs.readFile(file);
		await fs.utimes(file, old, old);
		const fresh = await service.execute({ kind: "maintenance.compression.scan", sessionId: "maintenance" });
		const applied = await service.execute({
			kind: "maintenance.compression.apply",
			sessionId: "maintenance",
			token: fresh.token!,
		});
		expect(applied.summary?.errors).toEqual([]);
		expect(applied.summary?.compressed).toBeGreaterThan(0);
		expect(await fs.readFile(file)).toEqual(before);
		await expect(
			service.execute({ kind: "maintenance.compression.apply", sessionId: "maintenance", token: fresh.token! }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	} finally {
		service?.dispose();
		await manager?.close();
		closeSessionIndex();
		setAgentDir(originalAgentDir);
		if (originalEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
		await temp.remove();
	}
});
