import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as nativeFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { ChangeJournal } from "../src/commit/selective/journal";
import { ModelRegistry } from "../src/config/model-registry";
import { Settings } from "../src/config/settings";
import { createAgentSession } from "../src/sdk";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { modelMentionTag } from "../src/session/model-mention-syntax";
import { MODEL_MENTION_ENTRY_TYPE } from "../src/session/model-mentions";
import { SessionManager } from "../src/session/session-manager";
import { makeAssistantMessage } from "./session-manager/helpers";
import { compareSessionBranches, readSessionBranchGraph } from "../src/studio/services/session-tree-view";
import { StudioScriptedInteractionPort } from "../src/studio/services/interaction-port";
import { StudioTreeService } from "../src/studio/services/tree-service";
import { StudioRewindService } from "../src/studio/services/rewind-service";
import { bareSessionOptions } from "./helpers/sdk-bare-session";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0)) await close();
});
async function fixture(seed?: (manager: SessionManager) => void) {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-rewind-"));
	const cwd = path.join(directory, "workspace");
	await fs.mkdir(cwd);
	const manager = SessionManager.create(cwd, path.join(directory, "sessions"));
	seed?.(manager);
	const auth = await AuthStorage.create(path.join(directory, "auth.db"));
	const modelRegistry = new ModelRegistry(auth, path.join(directory, "models.yml"));
	const session = new AgentSession({
		agent: new Agent(),
		sessionManager: manager,
		settings: Settings.isolated({ "compaction.enabled": false }),
		modelRegistry,
	});
	const service = new StudioRewindService(session);
	const journal = ChangeJournal.at(manager.getArtifactsDir()!);
	const user = () => manager.appendMessage({ role: "user", content: "change files", timestamp: Date.now() });
	const finish = () => manager.appendCustomEntry("completion", {});
	const write = async (
		file: string,
		before: string | null,
		after: string | null,
		turnEntryId?: string,
		agent = "Main",
	) => {
		const absolute = path.resolve(cwd, file);
		journal.recordChange({ agent, tool: "write", path: absolute, before, after, turnEntryId });
		if (after === null) await fs.rm(absolute, { force: true });
		else await Bun.write(absolute, after);
		await journal.flush();
	};
	cleanup.push(async () => {
		await session.dispose();
		await manager.close();
		auth.close();
		await fs.rm(directory, { recursive: true, force: true });
	});
	return {
		directory,
		cwd,
		manager,
		modelRegistry,
		session,
		service,
		journal,
		user,
		finish,
		write,
		preview: (targetId: string) => service.preview({ sessionId: session.sessionId, targetId }),
	};
}

test("restore, delete-new and recreate-deleted are transactional and undo survives service restart", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("edit.txt", "before\n", "after\n", target);
	await f.write("new.txt", null, "new\n", target);
	await f.write("removed.txt", "deleted\n", null, target);
	const previous = f.finish();
	const preview = await f.preview(target);
	expect(preview.files).toMatchObject([
		{ path: "edit.txt", action: "restore", status: "clean", added: 1, removed: 1 },
		{ path: "new.txt", action: "delete", status: "clean", added: 0, removed: 1 },
		{ path: "removed.txt", action: "recreate", status: "clean", added: 1, removed: 0 },
	]);
	const result = await f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
	expect(f.manager.getLeafId()).toBeNull();
	expect(await Bun.file(path.join(f.cwd, "edit.txt")).text()).toBe("before\n");
	expect(await Bun.file(path.join(f.cwd, "new.txt")).exists()).toBe(false);
	expect(await Bun.file(path.join(f.cwd, "removed.txt")).text()).toBe("deleted\n");
	const reopened = await SessionManager.open(f.manager.getSessionFile()!, undefined, undefined, {
		suppressBreadcrumb: true,
	});
	try {
		expect(reopened.getLeafId()).toBeNull();
		expect(reopened.getEntry(target)).toBeUndefined();
		expect(reopened.getTreePosition()).toBeUndefined();
	} finally {
		await reopened.close();
	}
	const undone = await new StudioRewindService(f.session).undo({ rewindId: result.rewindId });
	expect(undone.undone).toBe(true);
	expect(f.manager.getLeafId()).toBe(previous);
	expect(await Bun.file(path.join(f.cwd, "edit.txt")).text()).toBe("after\n");
	expect(await Bun.file(path.join(f.cwd, "new.txt")).text()).toBe("new\n");
	expect(await Bun.file(path.join(f.cwd, "removed.txt")).exists()).toBe(false);
});

test("rewinding multiple turns removes only the active suffix, keeps billing and restores the original journal order", async () => {
	const f = await fixture();
	const shared = f.user();
	const a = f.manager.appendMessage(makeAssistantMessage());
	const target = f.user();
	const reply = makeAssistantMessage();
	reply.usage.cost.total = 2;
	f.manager.appendMessage(reply);
	const sibling = f.manager.appendMessageToBranch({ role: "user", content: "alternate", timestamp: Date.now() }, a);
	const later = f.user();
	const last = f.manager.appendMessage(makeAssistantMessage());
	const usage = f.manager.getUsageStatistics();
	const ids = f.manager.getBranch().map(entry => entry.id);
	const rewind = await f.service.execute({ targetId: target, restoreFiles: false });
	expect(f.manager.getBranch().map(entry => entry.id)).toEqual([shared, a]);
	expect(f.manager.getUsageStatistics()).toEqual(usage);
	const reopened = await SessionManager.open(f.manager.getSessionFile()!, undefined, undefined, {
		suppressBreadcrumb: true,
	});
	try {
		expect(reopened.getUsageStatistics()).toEqual(usage);
		expect(reopened.getEntry(later)).toBeUndefined();
		expect(reopened.getEntry(last)).toBeUndefined();
		expect(reopened.getBranch(sibling).map(entry => entry.id)).toEqual([shared, a, sibling]);
	} finally {
		await reopened.close();
	}
	await new StudioRewindService(f.session).undo({ rewindId: rewind.rewindId });
	expect(f.manager.getBranch().map(entry => entry.id)).toEqual(ids);
	expect(f.manager.getUsageStatistics()).toEqual(usage);
	expect(f.manager.getEntry(sibling)?.parentId).toBe(a);
});

test("an existing fork below a rewind keeps its shared prefix, not the discarded continuation", async () => {
	const f = await fixture();
	const target = f.user();
	const shared = f.manager.appendMessage(makeAssistantMessage());
	const old = f.user();
	const sibling = f.manager.appendMessageToBranch({ role: "user", content: "keep", timestamp: Date.now() }, shared);
	const result = await f.service.execute({ targetId: target, restoreFiles: false });
	expect(f.manager.getBranch(sibling).map(entry => entry.id)).toEqual([target, shared, sibling]);
	expect(f.manager.getEntry(old)).toBeUndefined();
	f.user();
	await expect(f.service.undo({ rewindId: result.rewindId })).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
});

test("explicit branch-map turn navigation keeps its historical path", async () => {
	const f = await fixture();
	const target = f.user();
	const previous = f.finish();
	await f.service.execute({ targetId: target, granularity: "turn", restoreFiles: false });
	expect(f.manager.getBranch(previous).map(entry => entry.id)).toEqual([target, previous]);
});

test("explicitly selected preview conflict authorizes only the previewed bytes, never later edits", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a.txt", "original", "agent", target);
	f.finish();
	await Bun.write(path.join(f.cwd, "a.txt"), "external-preview");
	const preview = await f.preview(target);
	expect(preview.files[0]?.status).toBe("conflict");
	await Bun.write(path.join(f.cwd, "a.txt"), "external-later");
	await expect(
		f.service.execute({
			targetId: target,
			restoreFiles: true,
			selectedPaths: ["a.txt"],
			previewToken: preview.previewToken,
		}),
	).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
	expect(await Bun.file(path.join(f.cwd, "a.txt")).text()).toBe("external-later");
	const fresh = await f.preview(target);
	const result = await f.service.execute({
		targetId: target,
		restoreFiles: true,
		selectedPaths: ["a.txt"],
		previewToken: fresh.previewToken,
	});
	await Bun.write(path.join(f.cwd, "a.txt"), "after-rewind-external");
	await expect(f.service.undo({ rewindId: result.rewindId })).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
	expect(f.manager.getLeafId()).toBeNull();
	await Bun.write(path.join(f.cwd, "a.txt"), "original");
	await f.service.undo({ rewindId: result.rewindId });
	expect(await Bun.file(path.join(f.cwd, "a.txt")).text()).toBe("external-later");
});

test("preview line totals describe overwriting current bytes and show zero for already restored files", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("conflict.txt", "baseline\n", "agent\n", target);
	await f.write("restored.txt", "baseline\n", "agent\n", target);
	f.finish();
	await Bun.write(path.join(f.cwd, "conflict.txt"), "external\nextra\n");
	await Bun.write(path.join(f.cwd, "restored.txt"), "baseline\n");

	expect((await f.preview(target)).files).toMatchObject([
		{ path: "conflict.txt", status: "conflict", added: 1, removed: 2 },
		{ path: "restored.txt", status: "already_reverted", added: 0, removed: 0 },
	]);
});

for (const action of ["execute", "undo"] as const)
	test(`${action} rolls back committed files without overwriting a later file edited during staging`, async () => {
		const f = await fixture();
		const target = f.user();
		await f.write("a", "old-a", "new-a", target);
		await f.write("b", "old-b", "new-b", target);
		const previousLeaf = f.finish();
		const preview = await f.preview(target);
		const execute = () =>
			f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
		const rewind = action === "undo" ? await execute() : undefined;
		const a = path.join(f.cwd, "a");
		const b = path.join(f.cwd, "b");
		const entriesBefore = f.manager.getEntries().length;
		const rename = nativeFs.promises.rename;
		let firstContentAtConflict: string | undefined;
		const spy = spyOn(nativeFs.promises, "rename").mockImplementation(async (from, to) => {
			await rename(from, to);
			if (String(to).startsWith(`${b}.`) && String(to).endsWith(".rewind-tmp")) {
				firstContentAtConflict = await Bun.file(a).text();
				await Bun.write(b, "external-b");
			}
		});
		try {
			await expect(rewind ? f.service.undo({ rewindId: rewind.rewindId }) : execute()).rejects.toMatchObject({
				code: "REWIND_CONFLICT",
			});
		} finally {
			spy.mockRestore();
		}
		expect(firstContentAtConflict).toBe(rewind ? "new-a" : "old-a");
		expect(await Bun.file(a).text()).toBe(rewind ? "old-a" : "new-a");
		expect(await Bun.file(b).text()).toBe("external-b");
		expect(f.manager.getLeafId()).toBe(rewind ? null : previousLeaf);
		const backups = path.join(f.manager.getArtifactsDir()!, "rewind-undo");
		if (rewind) {
			// The original completed record is still usable after resolving the conflict.
			expect(await fs.readdir(backups)).toEqual([`${rewind.rewindId}.json`]);
			await Bun.write(b, "old-b");
			await f.service.undo({ rewindId: rewind.rewindId });
			expect(f.manager.getLeafId()).toBe(previousLeaf);
			expect(await Bun.file(a).text()).toBe("new-a");
			expect(await Bun.file(b).text()).toBe("new-b");
		} else {
			expect(await fs.readdir(backups)).toEqual([]);
			expect(f.manager.getEntries()).toHaveLength(entriesBefore);
		}
	});

test("stale branch preview is rejected even when stale file overwrite is explicitly requested", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a", "0", "1", target);
	f.finish();
	const preview = await f.preview(target);
	f.user();
	await expect(
		f.service.execute({
			targetId: target,
			restoreFiles: true,
			previewToken: preview.previewToken,
			allowStaleOverwrite: true,
		}),
	).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("1");
});

test("failed tree navigation rolls already restored files back and leaves the original branch", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a", "0", "1", target);
	const previous = f.finish();
	const preview = await f.preview(target);
	const navigate = spyOn(f.session, "navigateTree");
	navigate.mockRejectedValueOnce(new Error("navigation failure"));
	try {
		await expect(
			f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken }),
		).rejects.toThrow("navigation failure");
	} finally {
		navigate.mockRestore();
	}
	expect(f.manager.getLeafId()).toBe(previous);
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("1");
});

test("second-file undo failure restores both files and the rewound branch", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a", "old-a", "new-a", target);
	await f.write("b", "old-b", "new-b", target);
	f.finish();
	const preview = await f.preview(target);
	const result = await f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
	const rename = nativeFs.promises.rename;
	let failed = false;
	const stub = spyOn(nativeFs.promises, "rename").mockImplementation(async (from, to) => {
		if (String(to) === path.join(f.cwd, "b") && !failed) {
			failed = true;
			throw Object.assign(new Error("disk failure"), { code: "EIO" });
		}
		return rename(from, to);
	});
	try {
		await expect(f.service.undo({ rewindId: result.rewindId })).rejects.toThrow("disk failure");
	} finally {
		stub.mockRestore();
	}
	expect(failed).toBe(true);
	expect(f.manager.getLeafId()).toBeNull();
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("old-a");
	expect(await Bun.file(path.join(f.cwd, "b")).text()).toBe("old-b");
	await f.service.undo({ rewindId: result.rewindId });
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("new-a");
});

test("unsafe journal paths, directories and junction escapes cannot write outside the workspace", async () => {
	const f = await fixture();
	const target = f.user();
	const outside = path.join(f.directory, "outside");
	await fs.mkdir(outside);
	await Bun.write(path.join(outside, "a"), "outside");
	await fs.symlink(outside, path.join(f.cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
	await fs.mkdir(path.join(f.cwd, "directory"));
	for (const file of ["../outside/a", ".git/config", "linked/a", "directory", "bad\0path"])
		f.journal.recordChange({
			agent: "Main",
			tool: "write",
			path: path.resolve(f.cwd, file),
			before: "old",
			after: "new",
			turnEntryId: target,
		});
	await f.journal.flush();
	f.finish();
	const preview = await f.preview(target);
	expect(preview.files.every(file => file.status === "unrevertible" && file.reason === "unsafe_path")).toBe(true);
	await expect(
		f.service.execute({
			targetId: target,
			restoreFiles: true,
			selectedPaths: ["linked/a"],
			previewToken: preview.previewToken,
		}),
	).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	expect(await Bun.file(path.join(outside, "a")).text()).toBe("outside");
});

test("path replacement after preview is refused and earlier files are rolled back", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a", "old", "new", target);
	await f.write("b", "old", "new", target);
	const previous = f.finish();
	const preview = await f.preview(target);
	await fs.unlink(path.join(f.cwd, "b"));
	await fs.mkdir(path.join(f.cwd, "b"));
	await expect(
		f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken }),
	).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	expect(f.manager.getLeafId()).toBe(previous);
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("new");
});

test("subagent-only tool writes can be previewed, rewound and undone despite an invalid history timestamp", async () => {
	const f = await fixture();
	const target = f.user();
	f.manager.getEntry(f.finish())!.timestamp = "invalid timestamp";
	const childManager = SessionManager.inMemory(f.cwd);
	childManager.adoptArtifactManager(f.manager.getArtifactManager());
	try {
		const { session: child } = await createAgentSession({
			...bareSessionOptions(),
			cwd: f.cwd,
			agentDir: f.directory,
			settings: Settings.isolated(),
			model: getBundledModel("openai", "gpt-4o-mini")!,
			modelRegistry: f.modelRegistry,
			sessionManager: childManager,
			taskDepth: 1,
			rootSessionId: f.manager.getSessionId(),
			parentAgentId: "Main",
			agentId: "rewind-child",
			toolNames: ["write"],
			restrictToolNames: true,
			rules: [],
		});
		try {
			childManager.appendMessage({ role: "user", content: "child task", timestamp: Date.now() });
			await Bun.write(path.join(f.cwd, "changed.txt"), "baseline\n");
			const write = child.getToolByName("write")!;
			await write.execute("create", { path: "created.txt", content: "created\n" });
			await write.execute("modify", { path: "changed.txt", content: "updated\n" });
		} finally {
			await child.dispose();
		}
	} finally {
		await childManager.close();
	}
	const previous = f.finish();
	const preview = await f.preview(target);
	expect(preview.approximate).toBe(true);
	expect(preview.files).toMatchObject([
		{ path: "created.txt", action: "delete", status: "clean", approximate: true },
		{ path: "changed.txt", action: "restore", status: "clean", approximate: true },
	]);
	// The shared journal must not claim that a child-only ID is a root turn ID.
	expect((await f.journal.read()).map(record => record.turnEntryId)).toEqual([undefined, undefined]);
	const result = await f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
	expect(await Bun.file(path.join(f.cwd, "created.txt")).exists()).toBe(false);
	expect(await Bun.file(path.join(f.cwd, "changed.txt")).text()).toBe("baseline\n");
	await f.service.undo({ rewindId: result.rewindId });
	expect(f.manager.getLeafId()).toBe(previous);
	expect(await Bun.file(path.join(f.cwd, "created.txt")).text()).toBe("created\n");
	expect(await Bun.file(path.join(f.cwd, "changed.txt")).text()).toBe("updated\n");
});

test("legacy child IDs between main writes restore the shared baseline, while known sibling turns stay excluded", async () => {
	const f = await fixture();
	const parent = f.user();
	const target = f.user();
	const sibling = f.manager.appendMessageToBranch(
		{ role: "user", content: "sibling branch", timestamp: Date.now() },
		parent,
	);
	await f.write("shared.txt", "baseline", "main", target);
	await f.write("shared.txt", "main", "child", "foreign-child-turn", "rewind-child");
	await f.write("shared.txt", "child", "main-final", target);
	await f.write("sibling.txt", "old-sibling", "new-sibling", sibling);
	f.finish();

	const preview = await f.preview(target);
	expect(preview.files).toMatchObject([{ path: "shared.txt", status: "clean", approximate: true }]);
	await f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
	expect(await Bun.file(path.join(f.cwd, "shared.txt")).text()).toBe("baseline");
	expect(await Bun.file(path.join(f.cwd, "sibling.txt")).text()).toBe("new-sibling");
});

test("legacy records replay from the earlier base and are marked approximate; gaps/binary stay disabled", async () => {
	const f = await fixture();
	const first = f.user();
	await f.write("history", "base", "first", first);
	f.finish();
	const target = f.user();
	await f.write("history", "first", "second");
	await f.write("binary", "text", "\0binary", target);
	await f.write("gap", "base", "a", target);
	await f.write("gap", "external", "b", target);
	f.finish();
	const preview = await f.preview(target);
	expect(preview.files.find(file => file.path === "history")).toMatchObject({ status: "clean", approximate: true });
	expect(preview.files.find(file => file.path === "binary")).toMatchObject({
		status: "unrevertible",
		reason: "binary_or_too_large",
	});
	expect(preview.files.find(file => file.path === "gap")).toMatchObject({
		status: "unrevertible",
		reason: "history_gap",
	});
	await f.service.execute({
		targetId: target,
		restoreFiles: true,
		selectedPaths: ["history"],
		previewToken: preview.previewToken,
	});
	expect(await Bun.file(path.join(f.cwd, "history")).text()).toBe("first");
});

test("rewind restores a model tag as an editable selector even when its registration leaves the active branch", async () => {
	let target = "";
	const mention = { agent: "m1", selector: "provider/model", name: "Model" };
	const f = await fixture(manager => {
		target = manager.appendMessage({
			role: "user",
			content: `Ask ${modelMentionTag(mention)}`,
			timestamp: Date.now(),
		});
		manager.appendCustomEntry(MODEL_MENTION_ENTRY_TYPE, mention);
	});
	const result = await f.service.execute({ targetId: target, restoreFiles: false });
	expect(f.manager.getLeafId()).toBeNull();
	expect(result.editorText).toBe("Ask ^provider/model");
});

test("conversation-only rewinds remain undoable and retain only the latest ten records", async () => {
	const f = await fixture();
	let oldest = "";
	for (let i = 0; i < 11; i++) {
		const target = f.user();
		const previous = f.finish();
		const result = await f.service.execute({ targetId: target, restoreFiles: false });
		if (i === 0) oldest = result.rewindId;
		await f.service.undo({ rewindId: result.rewindId });
		expect(f.manager.getLeafId()).toBe(previous);
	}
	const records = (await fs.readdir(path.join(f.manager.getArtifactsDir()!, "rewind-undo"))).filter(file =>
		file.endsWith(".json"),
	);
	expect(records).toHaveLength(10);
	expect(records).not.toContain(`${oldest}.json`);
	const leaf = f.manager.getLeafId();
	await expect(f.service.undo({ rewindId: oldest })).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
	expect(f.manager.getLeafId()).toBe(leaf);
});

test("a restart-base gap cannot silently discard external edits inside the rewind interval", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("restart", "original", "agent-one", target);
	const restarted = new ChangeJournal(f.manager.getArtifactsDir()!);
	restarted.recordChange({
		agent: "Main",
		tool: "write",
		path: path.join(f.cwd, "restart"),
		before: "external-between",
		after: "agent-two",
		turnEntryId: target,
	});
	await restarted.flush();
	await Bun.write(path.join(f.cwd, "restart"), "agent-two");
	f.finish();
	const preview = await f.preview(target);
	expect(preview.files).toMatchObject([{ path: "restart", status: "unrevertible", reason: "history_gap" }]);
	await expect(
		f.service.execute({
			targetId: target,
			restoreFiles: true,
			selectedPaths: ["restart"],
			previewToken: preview.previewToken,
		}),
	).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	expect(await Bun.file(path.join(f.cwd, "restart")).text()).toBe("agent-two");
});

test("fully rolled-back failures do not leak pending undo records", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("a", "old", "new", target);
	f.finish();
	for (let i = 0; i < 11; i++) {
		const preview = await f.preview(target);
		const navigate = spyOn(f.session, "navigateTree").mockRejectedValueOnce(new Error("cancelled"));
		try {
			await expect(
				f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken }),
			).rejects.toThrow("cancelled");
		} finally {
			navigate.mockRestore();
		}
	}
	expect(await fs.readdir(path.join(f.manager.getArtifactsDir()!, "rewind-undo"))).toEqual([]);
	expect(await Bun.file(path.join(f.cwd, "a")).text()).toBe("new");
});

test.skipIf(process.platform === "win32")("undo recreates a deleted executable with its original mode", async () => {
	const f = await fixture();
	const target = f.user();
	await f.write("run.sh", null, "#!/bin/sh\n", target);
	await fs.chmod(path.join(f.cwd, "run.sh"), 0o755);
	f.finish();
	const preview = await f.preview(target);
	const result = await f.service.execute({ targetId: target, restoreFiles: true, previewToken: preview.previewToken });
	await f.service.undo({ rewindId: result.rewindId });
	expect((await fs.stat(path.join(f.cwd, "run.sh"))).mode & 0o777).toBe(0o755);
});

test("untracked shell warning uses native resolution facts, not command text", async () => {
	const f = await fixture();
	const target = f.user();
	f.manager.appendMessage({
		role: "toolResult",
		toolCallId: "shell",
		toolName: "bash",
		content: [],
		isError: false,
		timestamp: Date.now(),
		details: { trace: { units: [{ nodes: [{ k: "simple", state: "ok", res: "native", argv: ["git", "push"] }] }] } },
	});
	expect((await f.preview(target)).hasUntrackedShellCommands).toBe(false);
	f.manager.appendMessage({
		role: "toolResult",
		toolCallId: "external",
		toolName: "bash",
		content: [],
		isError: false,
		timestamp: Date.now(),
		details: {
			trace: { units: [{ nodes: [{ k: "simple", state: "ok", res: "external", argv: ["harmless-name"] }] }] },
		},
	});
	expect((await f.preview(target)).hasUntrackedShellCommands).toBe(true);
});

test("block rewind retains the chosen tool and its result, leaves the old branch reachable, and undoes exactly", async () => {
	const f = await fixture();
	const split = f.user();
	const assistant = f.manager.appendMessage({
		...makeAssistantMessage(),
		stopReason: "toolUse",
		content: [
			{ type: "thinking", thinking: "Plan" },
			{ type: "toolCall", id: "one", name: "read", arguments: {} },
			{ type: "toolCall", id: "two", name: "write", arguments: {} },
		],
	});
	for (const [id, name] of [
		["one", "read"],
		["two", "write"],
	] as const) {
		f.manager.appendMessage({
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text: id }],
			isError: false,
			timestamp: Date.now(),
		});
	}
	await f.write("same-turn", "old", "new", split);
	const old = f.manager.appendMessage({
		...makeAssistantMessage(),
		content: [{ type: "text", text: "Finished both" }],
	});
	const pick = {
		sessionId: f.session.sessionId,
		targetId: assistant,
		granularity: "toolCall" as const,
		toolCallId: "one",
		blockIndex: 1,
	};
	const graph = await readSessionBranchGraph(f.manager);
	expect(graph.nodes.find(node => node.messageId === assistant && node.blockIndex === 1)?.toolCallId).toBe("one");
	const preview = await f.service.preview(pick);
	expect(preview.files.find(row => row.path === "same-turn")?.status).toBe("unrevertible");
	await expect(
		f.service.execute({
			...pick,
			blockIndex: 2,
			toolCallId: "two",
			restoreFiles: false,
			previewToken: preview.previewToken,
		}),
	).rejects.toMatchObject({ code: "REWIND_CONFLICT" });
	const rewind = await f.service.execute({ ...pick, previewToken: preview.previewToken, restoreFiles: false });
	expect(rewind.newLeafId).toBe(f.manager.getLeafId());
	const kept = f.manager
		.getBranchView()
		.filter(entry => entry.type === "message" && entry.message.role === "toolResult");
	expect(
		kept.map(entry => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId),
	).toEqual(["one"]);
	const comparison = await compareSessionBranches(f.manager, split);
	expect(comparison.branches.length).toBe(2);
	expect(comparison.branches.some(branch => branch.entries.some(entry => entry.preview === "Finished both"))).toBe(
		true,
	);
	await f.service.undo({ rewindId: rewind.rewindId });
	expect(f.manager.getLeafId()).toBe(old);
	expect(await Bun.file(path.join(f.cwd, "same-turn")).text()).toBe("new");
});

test.each(["Studio", "CLI"])(
	"%s fork messages keep their owner while the shared prefix stays rewindable",
	async source => {
		const f = await fixture();
		const split = f.user();
		await f.manager.ensureOnDisk();
		const fork =
			source === "Studio"
				? (await f.manager.cloneBranch(split))!
				: await SessionManager.forkFrom(f.manager.getSessionFile()!, f.cwd, f.manager.getSessionDir(), undefined, {
						copyArtifacts: false,
						suppressBreadcrumb: true,
					});
		const forkId = fork.getSessionId();
		const other = fork.appendMessage({ role: "user", content: "fork only", timestamp: Date.now() });
		await fork.close();
		const local = f.user();
		const graph = await readSessionBranchGraph(f.manager);
		const shared = graph.nodes.find(node => node.id === split);
		expect(shared?.forkedSessionIds).toEqual([forkId]);
		expect(shared?.ownerSessionId).toBeUndefined();
		expect(graph.nodes.find(node => node.id === local)?.ownerSessionId).toBeUndefined();
		expect(graph.nodes.find(node => node.id === other)?.ownerSessionId).toBe(forkId);
		await f.preview(split);
		const comparison = await compareSessionBranches(f.manager, split);
		expect(comparison.branches.find(branch => branch.forkedSessionId === forkId)?.firstPrompt).toBe("fork only");
	},
);

test("rewinding to a previous Ask commits a new sibling answer and undo restores the original branch", async () => {
	const f = await fixture();
	f.user();
	const html = '<form><label><input name="q" type="text">Answer</label></form>';
	f.manager.appendMessage({
		...makeAssistantMessage(),
		stopReason: "toolUse",
		content: [{ type: "toolCall", id: "ask-1", name: "ask", arguments: { html } }],
	});
	const old = f.manager.appendMessage({
		role: "toolResult",
		toolName: "ask",
		toolCallId: "ask-1",
		content: [{ type: "text", text: "Old answer" }],
		isError: false,
		timestamp: Date.now(),
	});
	const tree = new StudioTreeService(f.session, new StudioScriptedInteractionPort([{ data: { q: "New answer" } }]));
	const rewind = new StudioRewindService(f.session, tree);
	const result = await rewind.execute(
		{ targetId: old, granularity: "message", restoreFiles: false, reopenAsk: true },
		"rewind-ask",
	);
	expect(result.newLeafId).not.toBe(old);
	expect(f.manager.getEntry(old)).toBeDefined();
	expect(JSON.stringify(f.manager.getEntry(result.newLeafId!))).toContain("New answer");
	await rewind.undo({ rewindId: result.rewindId });
	expect(f.manager.getLeafId()).toBe(old);
});
