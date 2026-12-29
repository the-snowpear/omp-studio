import { fitTranscriptFrame } from "../src/studio/generated/contracts/transcript-budget";
import type { ConversationMessageItem, ConversationContentBlock } from "../src/studio/generated/contracts/conversation";
import type { SessionId } from "../src/studio/generated/contracts/ids";
import { DeferredProjectionStore } from "../src/studio/services/deferred-projection-store";
import { describe, expect, spyOn, test } from "bun:test";
import * as os from "node:os";
import * as modelMentionSyntax from "@oh-my-pi/pi-coding-agent/session/model-mention-syntax";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import {
	CONVERSATION_LIMITS,
	parseConversationTranscriptPage,
} from "@oh-my-pi/pi-coding-agent/studio/conversation-protocol";
import * as conversationSanitizer from "@oh-my-pi/pi-coding-agent/studio/services/conversation-sanitizer";
import {
	durableProjection,
	projectConversationBranch,
	StudioSessionTranscriptError,
	StudioSessionTranscriptService,
} from "@oh-my-pi/pi-coding-agent/studio/services/session-transcript-service";
import { StudioStateProjector } from "@oh-my-pi/pi-coding-agent/studio/state-projector";
import type { StudioHostRuntime } from "@oh-my-pi/pi-coding-agent/studio/studio-host-mode";
import { TempDir } from "@oh-my-pi/pi-utils";

const usage = {
	input: 1,
	output: 1,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 2,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function userMessage(text: string) {
	return { role: "user" as const, content: text, timestamp: Date.now() };
}

function assistantMessage(
	content: Array<
		| { type: "text"; text: string }
		| { type: "thinking"; thinking: string; titles?: boolean; thinkingSignature?: string }
		| { type: "redactedThinking"; data: string }
		| { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
	>,
) {
	return {
		role: "assistant" as const,
		content,
		api: "anthropic-messages" as const,
		provider: "anthropic" as const,
		model: "claude-sonnet-4-20250514",
		usage,
		stopReason: "stop" as const,
		timestamp: Date.now(),
	};
}

function toolResult(toolCallId: string, toolName: string, text: string, isError = false) {
	return {
		role: "toolResult" as const,
		toolCallId,
		toolName,
		content: [{ type: "text" as const, text }],
		isError,
		timestamp: Date.now(),
	};
}

function serviceFor(manager: SessionManager, runtimeEpoch = 3) {
	return new StudioSessionTranscriptService(() => ({
		runtimeEpoch,
		sessionId: manager.getSessionId(),
		sessionManager: manager,
	}));
}

describe("StudioSessionTranscriptService", () => {
	test("usage starts at an invoked skill, not at a later agent-loaded one", async () => {
		const manager = SessionManager.inMemory();
		try {
			manager.appendCustomMessageEntry("skill-prompt", "review", true, undefined, "user", 1000);
			manager.appendCustomMessageEntry("skill-prompt", "auto", true, undefined, "agent", 2000);
			const items = projectConversationBranch(manager.getBranch());
			expect(items[0]).toMatchObject({ role: "extension", turnStartedAt: 1000 });
			expect(items[1]).not.toHaveProperty("turnStartedAt");
		} finally {
			await manager.close();
		}
	});
	test("voice turns and reported call duration replay as display-only notices", async () => {
		const manager = SessionManager.inMemory();
		try {
			manager.appendCustomEntry("live-call", { event: "start", callId: "private" });
			manager.appendCustomEntry("live-transcript", { role: "user", text: "Check this file" });
			manager.appendCustomEntry("live-transcript", { role: "assistant", text: "Done", delegationId: "private" });
			manager.appendCustomEntry("live-call", {
				event: "usage",
				usage: { seconds: 64 },
				final: true,
				estimate: { usdBudgetEquivalent: 0.1 },
			});
			const items = projectConversationBranch(manager.getBranch());
			expect(items).toMatchObject([
				{ role: "extension", excludeFromContext: true, liveNotice: { kind: "speech", speaker: "user" } },
				{ role: "extension", excludeFromContext: true, liveNotice: { kind: "speech", speaker: "assistant" } },
				{
					role: "extension",
					excludeFromContext: true,
					liveNotice: { kind: "usage", usage: { seconds: 64, final: true, usdBudgetEquivalent: 0.1 } },
				},
			]);
			expect(JSON.stringify(items)).not.toContain("private");
		} finally {
			await manager.close();
		}
	});
	test("restores durable latency and retry annotations when replaying a completed reply", async () => {
		const manager = SessionManager.inMemory();
		try {
			manager.appendMessage({
				...assistantMessage([{ type: "text", text: "Slow reply" }]),
				requestId: "req-persisted",
				ttft: 5,
				duration: 80_000,
				longestSilenceMs: 61_000,
				providerRetries: [{ at: 100, attempt: 1, delayMs: 4 }],
			});
			const items = projectConversationBranch(manager.getBranch());
			expect(items[0]).toMatchObject({
				turnLatency: {
					requestId: "req-persisted",
					ttftMs: 5,
					totalMs: 80_000,
					maxSilenceMs: 61_000,
					retryCount: 1,
					hadSlowResponse: true,
				},
			});
		} finally {
			await manager.close();
		}
	});
	test("a later background job cannot replace an older result with a reused tool-call id", async () => {
		const manager = SessionManager.inMemory();
		try {
			manager.appendMessage(assistantMessage([{ type: "toolCall", id: "reused", name: "bash", arguments: {} }]));
			manager.appendMessage({
				...toolResult("reused", "bash", "older output"),
				details: { async: { jobId: "older-job", state: "running" } },
			});
			const later = {
				type: "toolResult" as const,
				toolCallId: "reused",
				isError: false,
				output: "later output",
				data: { async: { jobId: "later-job", state: "completed" } },
			};
			const different = JSON.stringify(projectConversationBranch(manager.getBranch(), () => later));
			expect(different).toContain("older output");
			expect(different).not.toContain("later output");
			const same = JSON.stringify(
				projectConversationBranch(manager.getBranch(), () => ({
					...later,
					data: { async: { jobId: "older-job", state: "completed" } },
				})),
			);
			expect(same).toContain("later output");
			expect(same).not.toContain("older output");
		} finally {
			await manager.close();
		}
	});
	test("notes and native compaction payloads stay persisted but outside the public transcript", () => {
		using tempDir = TempDir.createSync("@omp-studio-native-payload-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const userId = manager.appendMessage(userMessage("retain this request"));
		manager.appendCustomEntry("experimental_context_notes", { version: 1, text: "private-notebook-content" });
		manager.appendCompaction("public summary", "summary", userId, 60000, {
			preserveData: { anthropicCompaction: { encryptedContent: "opaque-native-replay" } },
			details: { kind: "experimental-context-rollover", version: 1 },
		});
		const before = JSON.stringify(manager.getBranch());
		const page = serviceFor(manager).read();
		const publicText = JSON.stringify(page);
		expect(publicText).toContain("public summary");
		expect(publicText).not.toContain("private-notebook-content");
		expect(publicText).not.toContain("opaque-native-replay");
		expect(JSON.stringify(manager.getBranch())).toBe(before);
	});
	test("empty branch returns no items and a usable head cursor", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-empty-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const service = serviceFor(manager);
		const page = service.read();
		expect(page.items).toEqual([]);
		expect(page.hasMoreBefore).toBe(false);
		expect(page.olderCursor).toBeUndefined();
		expect(page.branchLeafId).toBeNull();
		expect(page.headCursor.length).toBeGreaterThan(0);
		expect(service.read({ cursor: page.headCursor }).items).toEqual([]);
		expect(parseConversationTranscriptPage(page).headCursor).toBe(page.headCursor);
	});

	test("replays only public thinking titles without signatures or redacted payloads", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-titles-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		manager.appendMessage(
			assistantMessage([
				{
					type: "thinking",
					thinking: "Comparing files\nChecking types",
					titles: true,
					thinkingSignature: "private-signature",
				},
				{ type: "redactedThinking", data: "private-payload" },
				{ type: "thinking", thinking: "Ordinary summary" },
			]),
		);
		const [item] = serviceFor(manager).read().items;
		expect(item?.kind === "message" && item.content).toEqual([
			{ type: "thinking", text: "Comparing files\nChecking types", titles: true },
			{ type: "thinking", text: "Ordinary summary" },
		]);
	});

	test("maps user and assistant multi-block messages with stable SessionEntry ids", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-blocks-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const userId = manager.appendMessage(userMessage("hello\nworld"));
		const assistantId = manager.appendMessage(
			assistantMessage([
				{ type: "thinking", thinking: "plan first" },
				{ type: "text", text: "working" },
				{ type: "toolCall", id: "call-1", name: "Read", arguments: { path: "package.json" } },
			]),
		);
		const page = serviceFor(manager).read();
		expect(page.items.map(item => item.itemId)).toEqual([userId, assistantId]);
		expect(page.items[0]).toMatchObject({
			kind: "message",
			itemId: userId,
			role: "user",
			content: [{ type: "text", text: "hello\nworld" }],
		});
		expect(page.items[1]).toMatchObject({
			kind: "message",
			itemId: assistantId,
			parentId: userId,
			role: "assistant",
			content: [
				{ type: "thinking", text: "plan first" },
				{ type: "text", text: "working" },
				{ type: "toolCall", toolCallId: "call-1", toolName: "Read", arguments: { path: "package.json" } },
			],
		});
	});

	test("omits developer/synthetic/agent-steer rows; keeps user-attributed steers on the public page", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-harness-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const userId = manager.appendMessage(userMessage("hello"));
		manager.appendMessage({
			role: "developer",
			content: [
				{
					type: "text",
					text: "<system-reminder>\nYou stopped with 2 incomplete todo item(s):\n</system-reminder>",
				},
			],
			attribution: "agent",
			timestamp: Date.now(),
		});
		manager.appendMessage({
			role: "user",
			content: "<instruction>MUST read local://annotation-channel-v2-plan.md</instruction>",
			synthetic: true,
			timestamp: Date.now(),
		});
		manager.appendMessage({
			role: "user",
			content: "peer asks the run to pivot",
			steering: true,
			attribution: "agent",
			timestamp: Date.now(),
		});
		const steerId = manager.appendMessage({
			role: "user",
			content: "steer the turn",
			steering: true,
			attribution: "user",
			timestamp: Date.now(),
		});
		const assistantId = manager.appendMessage(assistantMessage([{ type: "text", text: "done" }]));
		const page = serviceFor(manager).read();
		expect(page.items.map(item => item.itemId)).toEqual([userId, steerId, assistantId]);
		expect(page.items.map(item => (item.kind === "message" ? item.role : item.kind))).toEqual([
			"user",
			"user",
			"assistant",
		]);
		const serialized = JSON.stringify(page);
		expect(serialized).not.toContain("system-reminder");
		expect(serialized).not.toContain("<instruction>");
		expect(serialized).not.toContain("peer asks the run to pivot");
		expect(serialized).toContain("steer the turn");
	});

	test("maps successful and failed tool results without leaking providerPayload", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-tools-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		manager.appendMessage(userMessage("read it"));
		manager.appendMessage(
			assistantMessage([{ type: "toolCall", id: "call-ok", name: "Read", arguments: { path: "a.ts" } }]),
		);
		manager.appendMessage(toolResult("call-ok", "Read", '{"ok":true}', false));
		manager.appendMessage(
			assistantMessage([{ type: "toolCall", id: "call-bad", name: "Bash", arguments: { command: "nope" } }]),
		);
		manager.appendMessage(toolResult("call-bad", "Bash", "exit 1", true));
		manager.appendMessage({
			role: "user",
			content: "secret turn",
			timestamp: Date.now(),
			providerPayload: { type: "openaiResponsesHistory", items: [{ token: "sk-leak" }] },
		});
		const page = serviceFor(manager).read();
		const ok = page.items.find(
			item =>
				item.kind === "message" &&
				item.content.some(block => block.type === "toolResult" && block.toolCallId === "call-ok"),
		);
		const err = page.items.find(
			item =>
				item.kind === "message" &&
				item.content.some(block => block.type === "toolResult" && block.toolCallId === "call-bad"),
		);
		expect(ok).toMatchObject({
			kind: "message",
			content: [
				{ type: "toolCall", toolCallId: "call-ok", toolName: "Read" },
				{ type: "toolResult", toolCallId: "call-ok", toolName: "Read", output: '{"ok":true}', isError: false },
			],
		});
		expect(err).toMatchObject({
			kind: "message",
			content: [
				{ type: "toolCall", toolCallId: "call-bad", toolName: "Bash" },
				{ type: "toolResult", toolCallId: "call-bad", toolName: "Bash", output: "exit 1", isError: true },
			],
		});
		expect(JSON.stringify(page)).not.toContain("providerPayload");
		expect(JSON.stringify(page)).not.toContain("sk-leak");
	});

	test("maps compaction and reset, and ignores branch_summary", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-markers-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const userId = manager.appendMessage(userMessage("before"));
		const compactId = manager.appendCompaction("long summary", "short", userId, 12, {
			preserveData: { preserve: true },
			fromExtension: false,
			details: {
				secret: "nope",
			},
		});
		const resetId = manager.appendResetBoundary();
		manager.branchWithSummary(resetId, "abandoned sibling summary");
		const page = serviceFor(manager).read();
		expect(page.items.map(item => item.kind)).toEqual(["message", "compaction", "resetBoundary"]);
		expect(page.items[1]).toMatchObject({
			kind: "compaction",
			itemId: compactId,
			summary: "long summary",
			shortSummary: "short",
		});
		expect(JSON.stringify(page.items[1])).not.toContain("preserve");
		expect(JSON.stringify(page.items[1])).not.toContain("nope");
		expect(page.items[2]).toMatchObject({ kind: "resetBoundary", itemId: resetId });
		expect(JSON.stringify(page)).not.toContain("abandoned sibling summary");
	});

	test("latest and older pages have no duplicates, gaps, or order inversions", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-pages-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const ids = ["one", "two", "three", "four", "five"].map(text => manager.appendMessage(userMessage(text)));
		const service = serviceFor(manager);
		const latest = service.read({ limit: 2 });
		expect(latest.items.map(item => item.itemId)).toEqual(ids.slice(-2));
		expect(latest.hasMoreBefore).toBe(true);
		expect(latest.olderCursor).toBeDefined();
		const middle = service.read({ cursor: latest.olderCursor, limit: 2 });
		expect(middle.items.map(item => item.itemId)).toEqual(ids.slice(1, 3));
		const oldest = service.read({ cursor: middle.olderCursor, limit: 2 });
		expect(oldest.items.map(item => item.itemId)).toEqual(ids.slice(0, 1));
		expect(oldest.hasMoreBefore).toBe(false);
		const seen = [...oldest.items, ...middle.items, ...latest.items].map(item => item.itemId);
		expect(seen).toEqual(ids);
		expect(new Set(seen).size).toBe(ids.length);
	});

	test("pages only expand their own bodies and retain delayed results across reused call ids", async () => {
		const manager = SessionManager.inMemory();
		manager.appendCustomEntry("model_mention", { agent: "m1", selector: "provider/model", name: "Model" });
		const tag = modelMentionSyntax.modelMentionTag({ agent: "m1", selector: "provider/model", name: "Model" });
		const olderUser = manager.appendMessage(userMessage(`older ${tag}`));
		const olderCall = manager.appendMessage(
			assistantMessage([{ type: "toolCall", id: "reused", name: "bash", arguments: { command: "older" } }]),
		);
		const latestUser = manager.appendMessage(userMessage(`latest ${tag}`));
		manager.appendMessage({
			...toolResult("reused", "bash", "older output"),
			details: { async: { jobId: "older-job", state: "running" } },
		});
		const latestCall = manager.appendMessage(
			assistantMessage([{ type: "toolCall", id: "reused", name: "bash", arguments: { command: "latest" } }]),
		);
		manager.appendMessage({
			...toolResult("reused", "bash", "latest persisted output"),
			details: { async: { jobId: "latest-job", state: "running" } },
		});
		let resultReads = 0;
		const service = new StudioSessionTranscriptService(() => ({
			runtimeEpoch: 3,
			sessionId: manager.getSessionId(),
			sessionManager: manager,
			toolResult: toolCallId => {
				resultReads++;
				return {
					type: "toolResult",
					toolCallId,
					isError: false,
					output: "latest live output",
					data: { async: { jobId: "latest-job", state: "completed" } },
				};
			},
		}));
		const expansion = spyOn(modelMentionSyntax, "expandModelMentionTags");
		const argumentsProjection = spyOn(conversationSanitizer, "sanitizeToolArguments");
		try {
			const head = service.headCursor();
			expect(expansion).not.toHaveBeenCalled();
			expect(argumentsProjection).not.toHaveBeenCalled();
			expect(resultReads).toBe(0);
			const latest = service.read({ limit: 2 });
			expect(latest.headCursor).toBe(head);
			expect(latest.items.map(item => item.itemId)).toEqual([latestUser, latestCall]);
			expect(latest.items[0]).toMatchObject({ content: [{ type: "text", text: "latest ^provider/model" }] });
			expect(expansion.mock.calls.map(([text]) => text)).toEqual([`latest ${tag}`]);
			expect(argumentsProjection.mock.calls.map(([args]) => args)).toEqual([{ command: "latest" }]);
			expect(resultReads).toBe(1);
			expect(JSON.stringify(latest.items)).toContain("latest live output");
			expect(JSON.stringify(latest.items)).not.toContain("older output");

			const older = service.read({ cursor: latest.olderCursor, limit: 2 });
			expect(older.items.map(item => item.itemId)).toEqual([olderUser, olderCall]);
			expect(older.hasMoreBefore).toBe(false);
			expect(JSON.stringify(older.items)).toContain("older output");
			expect(JSON.stringify(older.items)).not.toContain("latest live output");
			expect(older.items[1]).toMatchObject({
				content: [
					{ type: "toolCall", toolCallId: "reused" },
					{ type: "toolResult", toolCallId: "reused", data: { async: { jobId: "older-job", state: "unknown" } } },
				],
			});
			expect(resultReads).toBe(2);
		} finally {
			expansion.mockRestore();
			argumentsProjection.mockRestore();
			await manager.close();
		}
	});

	test("sibling branches do not leak into the active transcript", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-sibling-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const rootId = manager.appendMessage(userMessage("root"));
		const siblingId = manager.appendMessage(userMessage("sibling"));
		manager.branch(rootId);
		const keptId = manager.appendMessage(userMessage("kept"));
		const page = serviceFor(manager).read();
		const ids = page.items.map(item => item.itemId);
		expect(ids).toEqual([rootId, keptId]);
		expect(ids).not.toContain(siblingId);
		expect(manager.getEntries().some(entry => entry.id === siblingId)).toBe(true);
	});

	test("old cursors become stale after a branch change and tampering is invalid", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-stale-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const rootId = manager.appendMessage(userMessage("root"));
		manager.appendMessage(userMessage("leaf-a"));
		const service = serviceFor(manager);
		const page = service.read({ limit: 1 });
		const head = page.headCursor;
		manager.branch(rootId);
		manager.appendMessage(userMessage("leaf-b"));
		expect(() => service.read({ cursor: head })).toThrow(StudioSessionTranscriptError);
		try {
			service.read({ cursor: head });
		} catch (error) {
			expect(error).toBeInstanceOf(StudioSessionTranscriptError);
			expect((error as StudioSessionTranscriptError).code).toBe("CURSOR_STALE");
		}
		const flipped = `${head.slice(0, -1)}${head.endsWith("a") ? "b" : "a"}`;
		try {
			service.read({ cursor: flipped });
		} catch (error) {
			expect(error).toBeInstanceOf(StudioSessionTranscriptError);
			expect((error as StudioSessionTranscriptError).code).toBe("INVALID_ARGUMENT");
		}
		expect(() => service.read({ cursor: "not-a-cursor" })).toThrow(StudioSessionTranscriptError);
	});

	test("redacts secret keys and shortens home paths", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-redact-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const homeFile = `${os.homedir()}${os.homedir().includes("\\") ? "\\" : "/"}secret-file.json`;
		manager.appendMessage(
			assistantMessage([
				{
					type: "toolCall",
					id: "call-secret",
					name: "Read",
					arguments: {
						apiKey: "sk-live",
						token: "abc",
						password: "hunter2",
						authorization: "Bearer xyz",
						cookie: "sid=1",
						secret: "hidden",
						path: homeFile,
					},
				},
			]),
		);
		const page = serviceFor(manager).read();
		const serialized = JSON.stringify(page);
		expect(serialized).not.toContain("sk-live");
		expect(serialized).not.toContain("hunter2");
		expect(serialized).not.toContain("Bearer xyz");
		expect(serialized).toContain("[redacted]");
		expect(serialized).not.toContain(os.homedir());
		expect(serialized).toContain("~");
	});

	test("huge tool results are truncated and stay within the page byte budget", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-huge-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const huge = "x".repeat(CONVERSATION_LIMITS.PAGE_MAX_BYTES + 4096);
		manager.appendMessage(toolResult("call-huge", "Bash", huge, false));
		const page = serviceFor(manager).read();
		const block =
			page.items[0] && page.items[0].kind === "message"
				? page.items[0].content.find(item => item.type === "toolResult")
				: undefined;
		expect(block).toMatchObject({
			type: "toolResult",
			truncated: true,
			omissions: { output: { state: "deferred" } },
		});
		expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeLessThanOrEqual(
			CONVERSATION_LIMITS.PAGE_MAX_BYTES,
		);
		expect(parseConversationTranscriptPage(page).items).toHaveLength(1);
	});

	test("page byte fitting preserves assistant and tool shells before truncating payloads", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-page-fit-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const payload = "x".repeat(20 * 1024);
		const expectedIds = [manager.appendMessage(userMessage("run tools"))];
		for (let index = 1; index <= 49; index++) {
			const toolCallId = `call-${index}`;
			expectedIds.push(
				manager.appendMessage(
					assistantMessage([{ type: "toolCall", id: toolCallId, name: "Read", arguments: { argument: payload } }]),
				),
			);
			manager.appendMessage(toolResult(toolCallId, "Read", payload));
		}
		const page = serviceFor(manager).read({ limit: 50 });

		expect(page.hasMoreBefore).toBe(false);
		expect(page.items.map(item => item.itemId)).toEqual(expectedIds);
		for (const item of page.items.slice(1)) {
			expect(item.kind).toBe("message");
			if (item.kind !== "message") continue;
			const call = item.content.find(block => block.type === "toolCall");
			const result = item.content.find(block => block.type === "toolResult");
			expect(call?.type).toBe("toolCall");
			expect(result?.type).toBe("toolResult");
			if (call?.type !== "toolCall" || result?.type !== "toolResult") continue;
			expect(call.toolCallId).toBe(result.toolCallId);
			expect(call.truncated).toBe(true);
			expect(result.truncated).toBe(true);
			expect(result.output?.length ?? 0).toBeLessThan(payload.length);
		}
		expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeLessThanOrEqual(
			CONVERSATION_LIMITS.PAGE_MAX_BYTES,
		);
		expect(parseConversationTranscriptPage(page).items).toHaveLength(expectedIds.length);
	});

	test("illegal custom entries do not crash the reader", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-custom-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		manager.appendCustomEntry("evil", circular);
		const userId = manager.appendMessage(userMessage("still readable"));
		const page = serviceFor(manager).read();
		expect(page.items.map(item => item.itemId)).toEqual([userId]);
	});

	test("no active session is an explicit error, not a fake empty page", () => {
		const service = new StudioSessionTranscriptService(() => ({
			runtimeEpoch: 1,
			sessionId: "",
			sessionManager: undefined,
		}));
		try {
			service.read();
			throw new Error("expected no-session error");
		} catch (error) {
			expect(error).toBeInstanceOf(StudioSessionTranscriptError);
			expect((error as StudioSessionTranscriptError).code).toBe("COMMAND_BLOCKED");
		}
	});

	test("head cursor comes from the service and only changes after persist", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-head-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const transcript = serviceFor(manager);
		const runtime = {
			runtimeId: "runtime-transcript",
			runtimeEpoch: 3,
			sessionId: manager.getSessionId(),
			sessionManager: manager,
			session: {
				isStreaming: false,
				isCompacting: false,
				queuedMessageCount: 0,
				getAgentId: () => "Main",
			},
			services: {
				transcript,
				pause: { state: () => ({ paused: false, pauseEpoch: 0 }), onChange: () => () => {} },
				loop: { state: () => undefined, onChange: () => () => {} },
				live: { state: () => ({ status: "off" }), onChange: () => () => {} },
				modes: { state: () => ({}), onChange: () => () => {} },
				commands: { manifestHash: () => "sha256:commands" },
				agents: { list: () => [], onChange: () => () => {} },
				jobs: { list: () => [] },
			},
		} as unknown as StudioHostRuntime;
		const projector = new StudioStateProjector(runtime);
		const emptyCursor = transcript.headCursor();
		expect(projector.response("snap-empty").messagesCursor).toBe(emptyCursor);
		const beforePersist = projector.response("snap-live").messagesCursor;
		expect(beforePersist).toBe(emptyCursor);
		manager.appendMessage(userMessage("persisted"));
		const afterPersist = transcript.headCursor();
		expect(afterPersist).not.toBe(emptyCursor);
		expect(projector.response("snap-persisted").messagesCursor).toBe(afterPersist);
		projector.dispose();
	});
});

describe("projectConversationBranch", () => {
	test("inserts an orphan toolResult in chronological order", () => {
		const items = projectConversationBranch([
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-08-15T00:00:01.000Z",
				message: { role: "user", content: "hi", timestamp: 1 },
			},
			{
				type: "message",
				id: "orphan",
				parentId: "u1",
				timestamp: "2026-08-15T00:00:02.000Z",
				message: {
					role: "toolResult",
					toolCallId: "missing",
					toolName: "Bash",
					content: [{ type: "text", text: "out" }],
					isError: false,
					timestamp: 2,
				},
			},
			{
				type: "message",
				id: "u2",
				parentId: "orphan",
				timestamp: "2026-08-15T00:00:03.000Z",
				message: { role: "user", content: "later", timestamp: 3 },
			},
		] as never);
		expect(items.map(item => item.itemId)).toEqual(["u1", "orphan", "u2"]);
	});

	test("empty toolCallIds pair onto the parent call and stay unique across assistants", () => {
		const items = projectConversationBranch([
			{
				type: "message",
				id: "a1",
				parentId: null,
				timestamp: "2026-08-15T00:00:01.000Z",
				message: {
					role: "assistant",
					content: [
						{ type: "unsupported" },
						{ type: "text", text: 42 },
						{ type: "text", text: "working" },
						{ type: "image", mimeType: "image/png", data: "private-image" },
						{ type: "toolCall", id: "", name: "Bash", arguments: {} },
					],
					timestamp: 1,
				},
			},
			{
				type: "message",
				id: "r1",
				parentId: "a1",
				timestamp: "2026-08-15T00:00:02.000Z",
				message: {
					role: "toolResult",
					toolCallId: "",
					toolName: "Bash",
					content: [{ type: "text", text: "one" }],
					isError: false,
					timestamp: 2,
				},
			},
			{
				type: "message",
				id: "a2",
				parentId: "r1",
				timestamp: "2026-08-15T00:00:03.000Z",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "", name: "Read", arguments: {} }],
					timestamp: 3,
				},
			},
		] as never);
		expect(items.map(item => item.itemId)).toEqual(["a1", "a2"]);
		const first = items[0];
		const second = items[1];
		expect(first?.kind).toBe("message");
		expect(second?.kind).toBe("message");
		if (first?.kind !== "message" || second?.kind !== "message") return;
		const firstCall = first.content.find(block => block.type === "toolCall");
		const firstResult = first.content.find(block => block.type === "toolResult");
		const secondCall = second.content.find(block => block.type === "toolCall");
		expect(firstCall?.type === "toolCall" && firstCall.toolCallId).toBe("tool:a1:2");
		expect(firstResult?.type === "toolResult" && firstResult.output).toBe("one");
		expect(
			firstCall?.type === "toolCall" &&
				firstResult?.type === "toolResult" &&
				firstCall.toolCallId === firstResult.toolCallId,
		).toBe(true);
		expect(
			secondCall?.type === "toolCall" &&
				firstCall?.type === "toolCall" &&
				secondCall.toolCallId !== firstCall.toolCallId,
		).toBe(true);
	});

	test("over-long toolCallIds stay unique after bounding", () => {
		const prefix = "x".repeat(CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS);
		const items = projectConversationBranch([
			{
				type: "message",
				id: "a1",
				parentId: null,
				timestamp: "2026-08-15T00:00:01.000Z",
				message: {
					role: "assistant",
					content: [
						{ type: "toolCall", id: `${prefix}a`, name: "Bash", arguments: {} },
						{ type: "toolCall", id: `${prefix}b`, name: "Read", arguments: {} },
					],
					timestamp: 1,
				},
			},
		] as never);
		const message = items[0];
		expect(message?.kind).toBe("message");
		if (message?.kind !== "message") return;
		const ids = message.content.filter(block => block.type === "toolCall").map(block => block.toolCallId);
		expect(ids).toHaveLength(2);
		expect(ids[0]).not.toBe(ids[1]);
		expect(ids.every(id => id.length <= CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS)).toBe(true);
	});

	test("skips malformed compaction entries and keeps advisor indexing aligned with projection", () => {
		const items = projectConversationBranch([
			{
				type: "compaction",
				id: "c-missing",
				parentId: null,
				timestamp: "2026-08-15T00:00:01.000Z",
				summary: undefined,
			},
			{
				type: "compaction",
				id: "c-nonstring",
				parentId: "c-missing",
				timestamp: "2026-08-15T00:00:02.000Z",
				summary: 123,
			},
			{
				type: "compaction",
				id: "c-blank",
				parentId: "c-nonstring",
				timestamp: "2026-08-15T00:00:03.000Z",
				summary: "   \n  ",
			},
			{
				type: "compaction",
				id: "c-valid",
				parentId: "c-blank",
				timestamp: "2026-08-15T00:00:04.000Z",
				summary: "kept summary",
			},
			{
				type: "custom_message",
				id: "adv-empty-blocks",
				parentId: "c-valid",
				timestamp: "2026-08-15T00:00:05.000Z",
				customType: "advisor",
				display: true,
				content: [
					{ type: "text", text: "" },
					{ type: "text", text: "" },
				],
			},
			{
				type: "custom_message",
				id: "adv-nonstring",
				parentId: "adv-empty-blocks",
				timestamp: "2026-08-15T00:00:06.000Z",
				customType: "advisor",
				display: true,
				content: [{ type: "text", text: 42 }],
			},
			{
				type: "custom_message",
				id: "adv-fallback",
				parentId: "adv-nonstring",
				timestamp: "2026-08-15T00:00:07.000Z",
				customType: "advisor",
				display: true,
				content: [
					{ type: "text", text: "first line" },
					{ type: "text", text: "second line" },
				],
			},
			{
				type: "custom_message",
				id: "adv-notes",
				parentId: "adv-fallback",
				timestamp: "2026-08-15T00:00:08.000Z",
				customType: "advisor",
				display: true,
				details: { notes: [{ advisor: "reviewer", severity: "concern", note: "check edge case" }] },
				content: "",
			},
		] as never);
		expect(items.map(item => item.itemId)).toEqual(["c-valid", "adv-fallback", "adv-notes"]);
		expect(items[0]).toMatchObject({ kind: "compaction", summary: "kept summary" });
		expect(items[1]).toMatchObject({
			kind: "message",
			role: "advisor",
			content: [{ type: "text", text: "first line\nsecond line" }],
		});
		expect(items[2]).toMatchObject({
			kind: "message",
			role: "advisor",
			content: [{ type: "text", advisor: "reviewer", severity: "concern", text: "check edge case" }],
		});
	});
});

describe("StudioSessionTranscriptService turn-boundary pagination", () => {
	test("snaps mid-turn pagination cuts to turn boundaries without gaps or duplicates", () => {
		using tempDir = TempDir.createSync("@omp-studio-transcript-turn-snap-");
		const manager = SessionManager.create(tempDir.path(), tempDir.path());
		const expectedIds: string[] = [manager.appendMessage(userMessage("first prompt"))];
		for (let index = 1; index <= 44; index++) {
			const callId = `call-${index}`;
			expectedIds.push(
				manager.appendMessage(
					assistantMessage([{ type: "toolCall", id: callId, name: "Read", arguments: { path: "a.ts" } }]),
				),
			);
			manager.appendMessage(toolResult(callId, "Read", "ok"));
		}
		const secondUserId = manager.appendMessage(userMessage("second prompt"));
		expectedIds.push(secondUserId);
		for (let index = 45; index <= 108; index++) {
			const callId = `call-${index}`;
			expectedIds.push(
				manager.appendMessage(
					assistantMessage([{ type: "toolCall", id: callId, name: "Read", arguments: { path: "b.ts" } }]),
				),
			);
			manager.appendMessage(toolResult(callId, "Read", "ok"));
		}
		const service = serviceFor(manager);
		const latest = service.read({ limit: 50 });
		expect(latest.items[0]?.itemId).toBe(secondUserId);
		expect(latest.hasMoreBefore).toBe(true);
		expect(latest.olderCursor).toBeDefined();
		const older = service.read({ cursor: latest.olderCursor, limit: 50 });
		expect(older.items[0]?.itemId).toBe(expectedIds[0]);
		expect(older.hasMoreBefore).toBe(false);
		expect([...older.items, ...latest.items].map(item => item.itemId)).toEqual(expectedIds);
	});
});

test("a persisted step caption belongs to its assistant, and a cold-compaction marker joins the real entry", () => {
	const timestamp = new Date().toISOString();
	const entries = [
		{
			type: "message",
			id: "step",
			parentId: null,
			timestamp,
			message: assistantMessage([{ type: "text", text: "Working" }]),
		},
		{
			type: "model_usage",
			id: "caption",
			parentId: "step",
			purpose: "step-summary",
			completion: { reply: "Summary: Read the file." },
			timestamp,
		},
		{ type: "compaction", id: "compact", parentId: "step", summary: "Prior work", method: "spotlight", timestamp },
		{
			type: "custom_message",
			id: "marker",
			parentId: "compact",
			customType: "idle-compaction-marker",
			display: true,
			content: "Spotlight compacted",
			details: { method: "spotlight", trigger: "cold-resume", tokensBefore: 220000 },
			timestamp,
		},
	] as Parameters<typeof projectConversationBranch>[0];
	const items = projectConversationBranch(entries);
	expect(items).toHaveLength(2);
	expect(items[0]).toMatchObject({ itemId: "step", stepSummary: "Read the file" });
	expect(items[1]).toMatchObject({ itemId: "compact", method: "spotlight", cold: true });
});

test("deferred text falls back after memory eviction, follows appends, and cannot cross a rewind", async () => {
	const manager = SessionManager.inMemory();
	const projections = new DeferredProjectionStore(1024 * 1024);
	const scope = {
		sessionId: manager.getSessionId() as import("../src/studio/generated/contracts/ids").SessionId,
		runtimeEpoch: 3,
	};
	const service = new StudioSessionTranscriptService(() => ({ ...scope, projections, sessionManager: manager }));
	const text = "x".repeat(900_000);
	const add = (value: string) => {
		const id = manager.appendMessage(userMessage(value));
		const item = service.read({ limit: 1 }).items[0];
		const omitted = item?.kind === "message" && item.content[0]?.omissions?.text;
		if (item?.kind !== "message" || !omitted || omitted.state !== "deferred")
			throw new Error("Expected a recoverable field");
		projections.retain(scope, { ...item, content: [{ type: "text", text: value }] }, item, id);
		return omitted.ref;
	};
	try {
		const parent = manager.appendMessage(userMessage("before"));
		const ref = add(text);
		projections.capture(scope)!(() => true);
		expect(projections.diagnostics.persisted).toBe(1);
		add("y" + text);
		expect(projections.diagnostics).toMatchObject({ pending: 1, persisted: 0 });
		const input = { sessionId: scope.sessionId, ref: ref.ref, version: ref.version, offset: 840_000 };
		expect(service.readBlock(input).text).toBe(text.slice(input.offset));
		manager.branch(parent);
		expect(() => service.readBlock(input)).toThrow(/changed/);
	} finally {
		projections.clear();
		await manager.close();
	}
});

test("tool argument redaction has no recovery path, and a large public RichText body is serialized once", async () => {
	const manager = SessionManager.inMemory();
	try {
		const text = "hello".repeat(80_000);
		manager.appendMessage({ ...userMessage(text), richText: [{ type: "md", data: text }] });
		const itemId = manager.appendMessage(
			assistantMessage([
				{ type: "toolCall", id: "private", name: "read", arguments: { password: "do-not-publish", path: "notes" } },
			]),
		);
		const service = serviceFor(manager);
		const page = service.read();
		expect(JSON.stringify(page)).not.toContain("do-not-publish");
		expect(JSON.stringify(page).split(text)).toHaveLength(2);
		expect(page.items[1]).toMatchObject({ content: [{ sanitizations: { arguments: { hasRedactions: true } } }] });
		const row = page.items[1];
		if (row?.kind === "message") {
			expect(row.content[0]?.omissions).toBeUndefined();
			expect(row.content[0]?.truncated).toBeUndefined();
		}
		const sessionId = manager.getSessionId() as import("../src/studio/generated/contracts/ids").SessionId;
		expect(() =>
			service.readBlock({ sessionId, relocate: { itemId, part: "arguments", toolCallId: "private" } }),
		).toThrow(/unavailable/);
	} finally {
		await manager.close();
	}
});

type ResultBlock = Extract<ConversationContentBlock, { type: "toolResult" }>;

function pendingFixture(memory: number) {
	const manager = SessionManager.inMemory();
	const projections = new DeferredProjectionStore(memory);
	const scope = { sessionId: manager.getSessionId() as SessionId, runtimeEpoch: 5 };
	const call = { type: "toolCall" as const, id: "shared", name: "bash", arguments: {} };
	const addCall = () => manager.appendMessage(assistantMessage([call]));
	addCall();
	manager.appendMessage(toolResult(call.id, "bash", "earlier result"));
	const itemId = addCall();
	const location = { itemId, toolCallId: call.id, part: "output" as const };
	const service = new StudioSessionTranscriptService(() => ({ ...scope, projections, sessionManager: manager }));
	const block = (output?: string): ResultBlock => ({
		type: "toolResult",
		toolName: "bash",
		toolCallId: call.id,
		isError: false,
		toolProjection: "native-v1",
		output,
	});
	function retain(result: ResultBlock) {
		const item: ConversationMessageItem = {
			kind: "message",
			role: "assistant",
			createdAt: new Date().toISOString(),
			itemId,
			parentId: null,
			content: [result],
		};
		const shown = fitTranscriptFrame(
			[item],
			items => items[0] as ConversationMessageItem,
			projections.authority(scope),
		)!;
		projections.retain(scope, item, shown, itemId);
		const omission = shown.content[0]?.omissions?.output;
		return omission?.state === "deferred" ? omission.ref : undefined;
	}
	return {
		manager,
		scope,
		projections,
		service,
		location,
		block,
		retain,
		confirm: () => projections.capture(scope)?.(durableProjection(scope, projections, manager.getBranch())),
		async close() {
			projections.clear();
			await manager.close();
		},
	};
}

for (const memory of [1024, 2_000_000]) {
	test("a reused call cannot confirm another owner's pending field, including late callbacks: " + memory, async () => {
		const q = pendingFixture(memory);
		try {
			const body = "B".repeat(820_000);
			q.retain(q.block("A".repeat(820_000)));
			const changed = q.projections.capture(q.scope)!;
			q.retain(q.block(body));
			const previous = q.projections.capture(q.scope)!;
			const { ref, version } = q.retain(q.block(body))!;
			const check = () => {
				for (const target of [{ ref, version }, { relocate: q.location }]) {
					expect(q.service.readBlock({ sessionId: q.scope.sessionId, ...target, offset: 819_990 }).text).toBe(
						"BBBBBBBBBB",
					);
				}
			};
			check();
			q.confirm();
			expect(q.projections.diagnostics).toMatchObject({ pending: 1, spilled: memory < body.length ? 1 : 0 });
			check();
			q.manager.appendMessage(toolResult("shared", "bash", body));
			const durable = durableProjection(q.scope, q.projections, q.manager.getBranch());
			changed(durable);
			previous(durable);
			expect(q.projections.diagnostics.pending).toBe(1);
			check();
			q.confirm();
			expect(q.projections.diagnostics).toMatchObject({ pending: 0, spilled: 0 });
			check();
			q.retain(q.block(body));
			const old = q.projections.capture(q.scope)!;
			q.projections.clear(q.scope);
			q.retain(q.block(body));
			old(durable);
			expect(q.projections.diagnostics.pending).toBe(1);
		} finally {
			await q.close();
		}
	});
}

for (const replacement of ["NEW", "", undefined]) {
	test(
		"a settled job revokes the 820004 byte pending receipt even for inline or inaccessible output: " +
			String(replacement),
		async () => {
			const q = pendingFixture(1024);
			try {
				const receipt = "OLD-" + "x".repeat(820_000);
				const data = { async: { jobId: "bg", state: "running" } };
				q.manager.appendMessage({ ...toolResult("shared", "bash", receipt), details: data });
				const { ref, version } = q.retain({ ...q.block(receipt), data })!;
				const old = q.projections.capture(q.scope)!;
				const sessionId = q.scope.sessionId;
				expect(q.service.readBlock({ sessionId, ref, version }).text.startsWith("OLD-")).toBe(true);
				const complete = { async: { jobId: "bg", state: "completed" } };
				q.retain({
					...q.block(replacement),
					data: complete,
					...(replacement === undefined && { toolProjection: "mcp-summary" as const }),
				});
				old(() => true);
				q.confirm();
				expect(q.projections.diagnostics.pending).toBe(1);
				expect(() => q.service.readBlock({ sessionId, ref, version })).toThrow();
				const relocated = () =>
					q.service.readBlock({ sessionId, relocate: { ...q.location, previousVersion: version }, offset: 101 });
				if (replacement === undefined) expect(relocated).toThrow(/unavailable/);
				else {
					expect(relocated().text).toBe(replacement);
					q.manager.appendCustomEntry("job_result", {
						toolCallId: "shared",
						messageId: q.location.itemId,
						result: { ...toolResult("shared", "bash", replacement), details: complete },
					});
					q.confirm();
					expect(q.projections.diagnostics.pending).toBe(0);
					expect(relocated().text).toBe(replacement);
				}
			} finally {
				await q.close();
			}
		},
	);
}

test("same public arguments and ref require execution evidence and unmodified paths", async () => {
	const manager = SessionManager.inMemory();
	const call = {
		type: "toolCall" as const,
		name: "bash",
		id: "same",
		executionId: "exec",
		arguments: { command: "" },
	};
	const itemId = manager.appendMessage(assistantMessage([call]));
	manager.appendCustomEntry("tool_execution_start", {
		toolCallId: "same",
		executionId: "exec",
		argumentsVerbatim: true,
	});
	const projections = new DeferredProjectionStore();
	const sessionId = manager.getSessionId() as SessionId;
	const branch = manager.getBranch();
	const source = branch.find(item => item.id === itemId)!;
	const service = new StudioSessionTranscriptService(() => ({
		runtimeEpoch: 1,
		sessionId,
		projections,
		sessionManager: { getSessionId: () => sessionId, getLeafId: () => manager.getLeafId(), getBranch: () => branch },
	}));
	const read = (prefix: string, proof: boolean) => {
		const args = { command: prefix + "/" + "x".repeat(821_000) };
		if (source.type === "message") source.message = assistantMessage([{ ...call, arguments: args }]);
		const start = branch.find(entry => entry.type === "custom");
		if (start?.type === "custom")
			start.data = { toolCallId: "same", executionId: "exec", ...(proof && { argumentsVerbatim: true }) };
		const item = service.read().items[0] as ConversationMessageItem;
		const projected = item.content[0];
		const omission = projected?.omissions?.arguments;
		expect(projected).not.toHaveProperty("argumentsVerbatim");
		if (omission?.state !== "deferred") throw new Error("expected a deferred argument");
		const { ref, version } = omission.ref;
		const slice = service.readBlock({ sessionId, ref, version });
		return { ref, version, proof: slice.argumentsVerbatim };
	};
	try {
		const literal = read("~", true);
		expect(literal.proof).toBe(true);
		expect(read(os.homedir(), true)).toEqual({ ...literal, proof: undefined });
		expect(read("~", false)).toEqual({ ...literal, proof: undefined });
	} finally {
		projections.clear();
		await manager.close();
	}
});
