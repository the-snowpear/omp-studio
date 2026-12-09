import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentSession } from "../src/session/agent-session";
import type { SessionEntry } from "../src/session/session-entries";
import { SessionManager } from "../src/session/session-manager";
import {
	projectRuntimeBranchNavigation,
	StudioSessionTranscriptService,
} from "../src/studio/services/session-transcript-service";
import { StudioTreeService } from "../src/studio/services/tree-service";

function entry(id: string, parentId: string | null, at: number, fields: Record<string, unknown> = {}): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(at).toISOString(),
		message: { role: "user", content: id },
		...fields,
	} as SessionEntry;
}

test("metadata does not create siblings and branch links choose newest content leaves, not latest metadata", () => {
	const entries = [
		entry("root", null, 1),
		entry("meta", "root", 2, { type: "custom" }),
		entry("left", "meta", 3),
		entry("right", "root", 4),
		entry("left-old", "left", 5),
		entry("left-new", "left", 8),
		entry("right-leaf", "right", 6),
		entry("late-usage", "left-old", 100, { type: "model_usage" }),
		entry("cursor", "right-leaf", 200, {
			type: "custom",
			customType: "studio-active-leaf",
			activeLeafId: "left-new",
		}),
	];
	const result = projectRuntimeBranchNavigation(entries, "left-new");
	expect(result.branches.get("left")).toEqual({ index: 1, total: 2, siblingLeaves: ["left-new", "right-leaf"] });
	expect(result.branches.get("right")?.index).toBe(2);
	expect(result.branches.has("meta")).toBe(false);
	expect(result.rootBranchNav).toBeUndefined();
	const root = projectRuntimeBranchNavigation(entries, null);
	expect(root.rootBranchNav).toEqual({ total: 1, latestLeafId: "left-new" });
});

test("only displayed transcript content participates and timestamp ties keep journal order", () => {
	const entries = [
		entry("root", null, 1),
		entry("hidden", "root", 2, { message: { role: "user", content: "hidden", synthetic: true } }),
		entry("summary", "root", 30, { type: "branch_summary", summary: "hidden" }),
		entry("a", "root", 5),
		entry("b", "hidden", 5),
		entry("invisible-extension", "a", 99, {
			type: "custom_message",
			display: false,
			customType: "extension",
			content: "hidden",
		}),
		entry("visible-extension", "a", 6, {
			type: "custom_message",
			display: true,
			customType: "extension",
			content: "visible",
		}),
		entry("tool", "b", 7, { message: { role: "toolResult", toolName: "read", toolCallId: "x", content: [] } }),
	];
	const result = projectRuntimeBranchNavigation(entries, "b");
	expect(result.branches.get("a")).toEqual({ index: 1, total: 2, siblingLeaves: ["visible-extension", "tool"] });
	expect(result.branches.has("hidden")).toBe(false);
	expect(result.branches.has("summary")).toBe(false);
});

test("every navigate persists an off-branch pointer and reload at root still offers history", async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-tree-nav-"));
	const manager = SessionManager.create(directory, path.join(directory, "sessions"));
	await manager.ensureOnDisk(); // Studio bootstrap materializes even zero-message sessions.
	try {
		const user = manager.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
		const original = manager.appendMessage({ role: "user", content: "next", timestamp: Date.now() });
		const session = {
			sessionId: manager.getSessionId(),
			sessionManager: manager,
			isStreaming: false,
			isCompacting: false,
			async navigateTree(targetId: string, options: { restoreRoot?: boolean; exactLeaf?: boolean }) {
				const leaf = options.restoreRoot
					? null
					: options.exactLeaf
						? targetId
						: manager.getEntry(targetId)!.parentId;
				if (leaf === null) manager.resetLeaf();
				else manager.branch(leaf);
				return { cancelled: false };
			},
		} as unknown as AgentSession;
		const tree = new StudioTreeService(session);
		await tree.navigate("rewind", { targetId: user });
		let reopened = await SessionManager.open(manager.getSessionFile()!, undefined, undefined, {
			suppressBreadcrumb: true,
		});
		try {
			expect(reopened.getLeafId()).toBeNull();
			const page = new StudioSessionTranscriptService(() => ({
				runtimeEpoch: 1,
				sessionId: reopened.getSessionId(),
				sessionManager: reopened,
			})).read();
			expect(page.items).toEqual([]);
			expect(page.rootBranchNav).toEqual({ total: 1, latestLeafId: original });
		} finally {
			await reopened.close();
		}
		await tree.navigate("back", { targetId: original, exactLeaf: true });
		reopened = await SessionManager.open(manager.getSessionFile()!, undefined, undefined, {
			suppressBreadcrumb: true,
		});
		try {
			expect(reopened.getLeafId()).toBe(original);
		} finally {
			await reopened.close();
		}
		await tree.navigate("root", { targetId: original, restoreRoot: true });
		await tree.navigate("root-again", { targetId: original, restoreRoot: true });
		expect(
			manager
				.getEntries()
				.filter(row => row.type === "custom" && row.customType === "studio-active-leaf")
				.every(row => "activeLeafId" in row),
		).toBe(true);
	} finally {
		await manager.close();
		await fs.rm(directory, { recursive: true, force: true });
	}
});
