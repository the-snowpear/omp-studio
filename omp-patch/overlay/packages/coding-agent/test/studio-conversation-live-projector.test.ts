import { setCompactionPresentation } from "../src/session/compaction/presentation";
import { SessionManager } from "../src/session/session-manager";
import { StudioConversationEntryIdentity } from "../src/studio/services/conversation-entry-identity";
import { OutputSink } from "../src/tools/streaming-output";
import { homedir } from "node:os";
import { setStreamingPartialJson } from "@oh-my-pi/pi-ai/utils/block-symbols";
import { StudioSessionTranscriptService } from "../src/studio/services/session-transcript-service";
import type { SessionId } from "../src/studio/generated/contracts/ids";
import { DeferredProjectionStore } from "../src/studio/services/deferred-projection-store";
import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent, ToolCall, UserMessage } from "@oh-my-pi/pi-ai";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import {
	CONVERSATION_LIMITS,
	type ConversationRuntimeEvent,
} from "@oh-my-pi/pi-coding-agent/studio/conversation-protocol";
import {
	CONVERSATION_LIVE_COALESCE_CHAR_THRESHOLD,
	CONVERSATION_LIVE_STATE_LIMIT,
	CONVERSATION_LIVE_TOOL_FLUSH_CHARS,
	type ConversationLiveBindTarget,
	ConversationLiveProjector,
} from "@oh-my-pi/pi-coding-agent/studio/services/conversation-live-projector";
import {
	sanitizeJsonValue,
	sanitizeToolArguments,
} from "@oh-my-pi/pi-coding-agent/studio/services/conversation-sanitizer";

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const TS = Date.UTC(2026, 7, 15, 0, 0, 0);

class AgentSessionEventDouble implements ConversationLiveBindTarget {
	readonly #listeners: Array<(event: AgentSessionEvent) => void> = [];

	subscribe(listener: (event: AgentSessionEvent) => void): () => void {
		this.#listeners.push(listener);
		return () => {
			const index = this.#listeners.indexOf(listener);
			if (index >= 0) this.#listeners.splice(index, 1);
		};
	}

	emit(event: AgentSessionEvent): void {
		for (const listener of [...this.#listeners]) listener(event);
	}

	get listenerCount(): number {
		return this.#listeners.length;
	}
}

function assistant(content: AssistantMessage["content"], extra: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "openai",
		model: "test-model",
		usage: ZERO_USAGE,
		stopReason: "stop",
		timestamp: TS,
		...extra,
	};
}

function user(text: string, extra: Partial<UserMessage> = {}): UserMessage {
	return { role: "user", content: text, timestamp: TS, ...extra };
}

function update(
	message: AssistantMessage,
	stream: AssistantMessageEvent,
): Extract<AgentSessionEvent, { type: "message_update" }> {
	return { type: "message_update", message, assistantMessageEvent: stream };
}

function createProjector(sessionId = "session-1", runtimeEpoch = 1) {
	let nextId = 1;
	const events: ConversationRuntimeEvent[] = [];
	const diagnostics: string[] = [];
	const projector = new ConversationLiveProjector({
		sessionId,
		runtimeEpoch,
		reserveMessageId: () => `msg-${nextId++}`,
		coalesceIntervalMs: 60_000,
		coalesceCharThreshold: CONVERSATION_LIVE_COALESCE_CHAR_THRESHOLD,
		onDiagnostic: message => diagnostics.push(message),
	});
	projector.onEvent(event => events.push(event));
	return { projector, events, diagnostics, ids: () => nextId };
}

function kinds(events: ConversationRuntimeEvent[]): string[] {
	return events.map(event => event.kind);
}

test("publishes measured latency and the opt-in refusal summary with only a confirmed private path", () => {
	const show = (extra: Partial<AssistantMessage>) => {
		const { projector, events } = createProjector();
		try {
			const msg = assistant([], {
				api: "anthropic-messages",
				provider: "anthropic",
				stopReason: "error",
				errorMessage: "Refused\nraw-http-request=/spoofed/private.log",
				...extra,
			});
			projector.project({ type: "agent_start" });
			projector.project({ type: "message_end", message: msg });
			return events.find(event => event.kind === "conversation.message.completed");
		} finally {
			projector.dispose();
		}
	};
	const timing = {
		requestId: "req-turn",
		ttft: 62_100,
		duration: 70_000,
		longestSilenceMs: 60_100,
		providerRetries: [{ at: TS, attempt: 2, delayMs: 4 }],
	};
	const optOut = show(timing);
	expect(optOut?.item.turnLatency).toEqual({
		requestId: "req-turn",
		ttftMs: 62_100,
		totalMs: 70_000,
		maxSilenceMs: 60_100,
		retryCount: 1,
		hadSlowResponse: true,
	});
	expect(optOut?.error?.refusalDump).toBeUndefined();
	expect(JSON.stringify(optOut)).not.toContain("spoofed");
	const summary = show({
		...timing,
		usage: { ...ZERO_USAGE, input: 15, output: 3 },
		refusalDumpPath: "/local/private/refusal.json",
		refusalTimeline: {
			clock: "fetch",
			source: "sse",
			startedAt: TS,
			events: [
				{ elapsedMs: 4, event: "message_start" },
				{ elapsedMs: 20, event: "content_block_delta", toolName: "private-tool" },
				{ elapsedMs: 24, event: "message_stop" },
			],
		},
	});
	expect(summary?.error?.refusalDump).toEqual({
		eventSequence: ["message_start", "content_block_delta", "message_stop"],
		durationMs: 70_000,
		inputTokens: 15,
		outputTokens: 3,
		dumpPath: "/local/private/refusal.json",
	});
	expect(JSON.stringify(summary)).not.toMatch(/spoofed|private-tool/);
	expect(
		show({ refusalTimeline: { clock: "fetch", source: "sse", startedAt: TS, events: [] } })?.error?.refusalDump
			?.dumpPath,
	).toBeUndefined();
});

test("branch reset drops abandoned pending text and retained tools before anchoring the next turn", () => {
	const { projector, events } = createProjector();
	try {
		const old = assistant([{ type: "toolCall", id: "old-tool", name: "bash", arguments: {} }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: old });
		projector.project({ type: "message_end", message: old });
		projector.project({ type: "tool_execution_start", toolCallId: "old-tool", toolName: "bash", args: {} });
		projector.project({
			type: "tool_execution_end",
			toolCallId: "old-tool",
			toolName: "bash",
			result: {
				content: [{ type: "text", text: "abandoned" }],
				details: { async: { jobId: "old-job", state: "running" } },
			},
			isError: false,
		});
		expect(projector.toolResult("session-1", "old-tool")).toBeDefined();
		projector.resetBranch("kept-leaf");
		expect(projector.toolResult("session-1", "old-tool")).toBeUndefined();
		events.length = 0;
		projector.project({ type: "agent_start" });
		const next = user("new branch request");
		projector.project({ type: "message_start", message: next });
		projector.project({ type: "message_end", message: next });
		projector.flush();
		expect(events.find(event => event.kind === "conversation.message.completed")).toMatchObject({
			item: { parentId: "kept-leaf" },
		});
		expect(JSON.stringify(events)).not.toContain("abandoned");
	} finally {
		projector.dispose();
	}
});

test("distinguishes agent-loop failures and preserves a nested tool's parent identity", () => {
	const { projector, events } = createProjector();
	const message = assistant([{ type: "toolCall", id: "eval-parent", name: "eval", arguments: {} }]);
	projector.project({ type: "message_start", message });
	projector.project({ type: "message_end", message });
	projector.project({ type: "tool_execution_start", toolCallId: "eval-parent", toolName: "eval", args: {} });
	projector.project({
		type: "tool_execution_start",
		toolCallId: "nested",
		parentToolCallId: "eval-parent",
		toolName: "bash",
		args: { command: "pwd" },
	});
	expect(
		events.find(event => event.kind === "conversation.tool.started" && event.toolCallId === "nested"),
	).toMatchObject({ parentToolCallId: "eval-parent", messageId: "msg-1" });
	const failure = assistant([], {
		stopReason: "error",
		errorMessage: "Tool execution requirement was not fulfilled",
		errorFromAgentLoop: true,
		timestamp: TS + 1,
	});
	projector.project({ type: "message_start", message: failure });
	projector.project({ type: "message_end", message: failure });
	expect(events.findLast(event => event.kind === "conversation.message.completed")).toMatchObject({
		error: { source: "agentLoop" },
	});
	projector.dispose();
});

test("background output remains bound to its original turn and retains cancellation for reconnect", () => {
	const { projector, events } = createProjector();
	try {
		const message = assistant([
			{ type: "toolCall", id: "background", name: "bash", arguments: { command: "build" } },
		]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({
			type: "tool_execution_start",
			toolCallId: "background",
			toolName: "bash",
			args: { command: "build" },
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "background",
			toolName: "bash",
			result: {
				content: [{ type: "text", text: "started" }],
				details: { async: { jobId: "job", state: "running" } },
			},
			isError: false,
		});
		projector.project({ type: "message_end", message });
		projector.project({ type: "agent_end", messages: [message] });
		projector.project({ type: "agent_start" });
		projector.project({
			type: "tool_execution_update",
			toolCallId: "background",
			toolName: "bash",
			args: {},
			partialResult: {
				content: [{ type: "text", text: "build progress" }],
				details: { async: { jobId: "job", state: "running" } },
			},
		});
		projector.flush();
		const update = events.findLast(event => event.kind === "conversation.tool.updated");
		expect(update).toMatchObject({ kind: "conversation.tool.updated", turnId: "turn-1", output: "build progress" });
		projector.project({
			type: "tool_execution_update",
			toolCallId: "background",
			toolName: "bash",
			args: {},
			partialResult: {
				content: [{ type: "text", text: "stopped" }],
				details: { async: { jobId: "job", state: "cancelled" } },
			},
		});
		expect(events.findLast(event => event.kind === "conversation.tool.completed")).toMatchObject({
			turnId: "turn-1",
			result: { output: "stopped", data: { async: { state: "cancelled" } } },
		});
		expect(projector.toolResult("session-1", "background")).toMatchObject({
			output: "stopped",
			data: { async: { state: "cancelled" } },
		});
		expect(projector.toolResult("foreign-session", "background")).toBeUndefined();
	} finally {
		projector.dispose();
	}
});

test("a run that only background jobs can resume keeps its turn open into the resumed run", () => {
	const { projector, events } = createProjector();
	try {
		const first = assistant([{ type: "text", text: "started the build" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: first });
		projector.project({ type: "message_end", message: first });
		projector.project({
			type: "agent_pause",
			messages: [first],
			yielded: true,
			awaiting: true,
		});
		expect(events.some(event => event.kind === "conversation.turn.completed")).toBe(false);
		// The job result wakes the session: same logical turn, then a terminal end closes it.
		const resumed = assistant([{ type: "text", text: "build passed" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: resumed });
		projector.project({ type: "message_end", message: resumed });
		projector.project({ type: "agent_end", messages: [resumed] });
		const completed = events.filter(event => event.kind === "conversation.turn.completed");
		expect(completed).toEqual([{ kind: "conversation.turn.completed", sessionId: "session-1", turnId: "turn-1" }]);
	} finally {
		projector.dispose();
	}
});

test("MCP progress notifications reach the running tool card without waiting for the coalesce timer", () => {
	const { projector, events } = createProjector();
	try {
		const message = assistant([{ type: "toolCall", id: "mcp-call", name: "mcp__docs__index", arguments: {} }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({
			type: "tool_execution_start",
			toolCallId: "mcp-call",
			toolName: "mcp__docs__index",
			args: {},
		});
		const progress = (value: number, text: string) =>
			projector.project({
				type: "tool_execution_update",
				toolCallId: "mcp-call",
				toolName: "mcp__docs__index",
				args: {},
				partialResult: {
					content: [{ type: "text", text }],
					details: {
						serverName: "docs",
						mcpToolName: "index",
						progress: { progress: value, total: 4, message: "indexing" },
					},
				},
			});
		progress(1, "indexing 1/4");
		progress(3, "indexing 3/4");
		const updates = events.filter(
			(event): event is Extract<ConversationRuntimeEvent, { kind: "conversation.tool.updated" }> =>
				event.kind === "conversation.tool.updated",
		);
		expect(updates.map(event => event.progress)).toEqual([
			{ progress: 1, total: 4, message: "indexing" },
			{ progress: 3, total: 4, message: "indexing" },
		]);
		// Progress is delivered synchronously even while a rewritten log is throttled.
		projector.flush();
		const latest = events.findLast(e => e.kind === "conversation.tool.updated");
		expect(latest?.kind === "conversation.tool.updated" && latest.output).toBe("indexing 3/4");
	} finally {
		projector.dispose();
	}
});

function deltas(events: ConversationRuntimeEvent[], blockType?: "text" | "thinking"): string {
	return events
		.filter(
			(event): event is Extract<ConversationRuntimeEvent, { kind: "conversation.message.delta" }> =>
				event.kind === "conversation.message.delta" && (blockType === undefined || event.blockType === blockType),
		)
		.map(event => event.delta)
		.join("");
}

function wireAll(events: ConversationRuntimeEvent[]): ConversationRuntimeEvent[] {
	return JSON.parse(JSON.stringify(events)) as ConversationRuntimeEvent[];
}

describe("conversation sanitizer", () => {
	test("redacts secret keys, drops cycles, and truncates oversized JSON", () => {
		expect(sanitizeToolArguments({ apiKey: "sk-secret", path: "ok" }).arguments).toEqual({
			apiKey: "[redacted]",
			path: "ok",
		});
		expect(sanitizeToolArguments({ providerPayload: { token: "abc" } })).toMatchObject({
			truncated: false,
			sanitization: { hasRedactions: true },
		});
		expect(sanitizeJsonValue({ tokens: 12_600, requests: 4, token: "sk-secret" }).value).toEqual({
			tokens: 12_600,
			requests: 4,
			token: "[redacted]",
		});
		const cyclic: Record<string, unknown> = { keep: true };
		cyclic.self = cyclic;
		const cyclicResult = sanitizeJsonValue(cyclic);
		expect(cyclicResult.sanitization).toEqual({ unsupportedStripped: true });
		expect(() => JSON.stringify(cyclicResult.value)).not.toThrow();
		const huge = "a".repeat(CONVERSATION_LIMITS.JSON_VALUE_MAX_BYTES + 8);
		const oversized = sanitizeJsonValue(huge);
		expect(oversized.truncated).toBe(true);
		expect(JSON.stringify(oversized.value ?? "").length).toBeLessThanOrEqual(
			CONVERSATION_LIMITS.JSON_VALUE_MAX_BYTES,
		);
	});
});

describe("ConversationLiveProjector", () => {
	test("projects assistant start, coalesced deltas, then a completed item with matching messageId", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "Hello world" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "text_start", contentIndex: 0, partial: message }));
		for (const piece of ["Hel", "lo", " ", "wo", "rld"]) {
			projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: piece, partial: message }));
		}
		projector.project({ type: "message_end", message });
		expect(kinds(events)).toContain("conversation.message.started");
		expect(kinds(events)).toContain("conversation.message.delta");
		expect(kinds(events)[kinds(events).length - 1]).toBe("conversation.message.completed");
		expect(deltas(events, "text")).toBe("Hello world");
		const started = events.find(event => event.kind === "conversation.message.started");
		const completed = events.find(event => event.kind === "conversation.message.completed");
		expect(started?.kind === "conversation.message.started" && started.messageId).toBe("msg-1");
		expect(completed?.kind === "conversation.message.completed" && completed.messageId).toBe("msg-1");
		expect(completed?.kind === "conversation.message.completed" && completed.item.itemId).toBe("msg-1");
		expect(completed?.kind === "conversation.message.completed" && completed.item.content).toEqual([
			{ type: "text", text: "Hello world" },
		]);
		expect(wireAll(events).map(event => event.kind as string)).toEqual(kinds(events));
	});

	test("carries only native title lines through coalescing, corrections and completion", () => {
		const { projector, events } = createProjector();
		const text = "Comparing files\nChecking types";
		const message = assistant([
			{ type: "thinking", thinking: text, titles: true, thinkingSignature: "private-signature" },
			{ type: "redactedThinking", data: "private-payload" },
			{ type: "thinking", thinking: "Ordinary summary", summary: true },
		]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		for (const delta of ["Comparing files\n", "Checking"]) {
			projector.project(update(message, { type: "thinking_delta", contentIndex: 0, delta, partial: message }));
		}
		projector.flush();
		projector.project(update(message, { type: "thinking_end", contentIndex: 0, content: text, partial: message }));
		projector.project({ type: "message_end", message });
		const wire = wireAll(events);
		const updates = wire.filter(event => event.kind === "conversation.message.delta");
		expect(updates).toMatchObject([
			{ blockType: "thinking", titles: true, delta: "Comparing files\nChecking" },
			{ blockType: "thinking", titles: true, delta: text, updateMode: "replace" },
		]);
		const completed = wire.find(event => event.kind === "conversation.message.completed");
		expect(completed?.item.content).toEqual([
			{ type: "thinking", text, titles: true },
			{ type: "thinking", text: "Ordinary summary" },
		]);
		expect(JSON.stringify(wire)).not.toContain("private-");
	});

	test("keeps thinking and text on separate blocks", () => {
		const { projector, events } = createProjector();
		const message = assistant([
			{ type: "thinking", thinking: "plan" },
			{ type: "text", text: "done" },
		]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "thinking_delta", contentIndex: 0, delta: "plan", partial: message }));
		projector.project(update(message, { type: "text_delta", contentIndex: 1, delta: "done", partial: message }));
		projector.project({ type: "message_end", message });
		expect(deltas(events, "thinking")).toBe("plan");
		expect(deltas(events, "text")).toBe("done");
		const completed = events.find(event => event.kind === "conversation.message.completed");
		expect(completed?.kind === "conversation.message.completed" && completed.item.content).toEqual([
			{ type: "thinking", text: "plan" },
			{ type: "text", text: "done" },
		]);
		const thinkingDelta = events.find(
			event => event.kind === "conversation.message.delta" && event.blockType === "thinking",
		);
		const textDelta = events.find(event => event.kind === "conversation.message.delta" && event.blockType === "text");
		expect(thinkingDelta?.kind === "conversation.message.delta" && thinkingDelta.blockId).not.toBe(
			textDelta?.kind === "conversation.message.delta" ? textDelta.blockId : "",
		);
	});

	test("caps a growing delta window and restores the full public text on completion", () => {
		const { projector, events } = createProjector();
		const huge = "x".repeat(CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES + 32);
		const message = assistant([{ type: "text", text: huge }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: huge, partial: message }));
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "LATE", partial: message }));
		projector.project({ type: "message_end", message });

		expect(new TextEncoder().encode(deltas(events)).byteLength).toBe(CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES);
		expect(deltas(events)).not.toContain("LATE");
		const completed = events.find(event => event.kind === "conversation.message.completed");
		expect(completed?.kind === "conversation.message.completed" && completed.item.content).toEqual([
			{
				type: "text",
				text: huge,
			},
		]);
	});

	test("associates two tool calls independently", () => {
		const { projector, events } = createProjector();
		const message = assistant([
			{ type: "toolCall", id: "call-1", name: "Read", arguments: { path: "a.json" } },
			{ type: "toolCall", id: "call-2", name: "Bash", arguments: { command: "ls" } },
		]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({
			type: "tool_execution_start",
			toolCallId: "call-1",
			toolName: "Read",
			args: { path: "a.json" },
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "Read",
			result: { content: [{ type: "text", text: "{}" }], isError: false },
			isError: false,
		});
		projector.project({
			type: "tool_execution_start",
			toolCallId: "call-2",
			toolName: "Bash",
			args: { command: "ls" },
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-2",
			toolName: "Bash",
			result: { content: [{ type: "text", text: "ok" }], isError: false },
			isError: false,
		});
		const started = events.filter(event => event.kind === "conversation.tool.started");
		const completed = events.filter(event => event.kind === "conversation.tool.completed");
		expect(started.map(event => event.kind === "conversation.tool.started" && event.toolCallId)).toEqual([
			"call-1",
			"call-2",
		]);
		expect(completed.map(event => event.kind === "conversation.tool.completed" && event.toolCallId)).toEqual([
			"call-1",
			"call-2",
		]);
		expect(started[0]?.kind === "conversation.tool.started" && started[0].messageId).toBe("msg-1");
		expect(started[1]?.kind === "conversation.tool.started" && started[1].messageId).toBe("msg-1");
	});

	test("coalesces buffered tool output and appends only what the client already has", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		const partial = (text: string): void => {
			projector.project({
				type: "tool_execution_update",
				toolCallId: "call-1",
				toolName: "Bash",
				args: {},
				partialResult: { content: [{ type: "text", text }] },
			});
		};
		const updates = (): ConversationRuntimeEvent[] =>
			events.filter(event => event.kind === "conversation.tool.updated");
		partial("abc");
		partial("abcd");
		// Two partials inside one coalesce window are one wire event, carrying the
		// newest retained text rather than each intermediate snapshot.
		expect(updates()).toEqual([]);
		projector.flush();
		partial("abcdef");
		projector.flush();
		// A rewritten (non prefix-extending) partial falls back to replace.
		partial("xyz");
		projector.flush();
		expect(wireAll(updates())).toEqual([
			{
				kind: "conversation.tool.updated",
				sessionId: "session-1",
				messageId: "msg-1",
				toolProjection: "native-v1",
				turnId: "turn-1",
				toolCallId: "call-1",
				updateMode: "replace",
				output: "abcd",
			},
			{
				kind: "conversation.tool.updated",
				sessionId: "session-1",
				messageId: "msg-1",
				toolProjection: "native-v1",
				turnId: "turn-1",
				toolCallId: "call-1",
				updateMode: "append",
				output: "ef",
			},
			{
				kind: "conversation.tool.updated",
				sessionId: "session-1",
				messageId: "msg-1",
				toolProjection: "native-v1",
				turnId: "turn-1",
				toolCallId: "call-1",
				updateMode: "replace",
				output: "xyz",
			},
		]);
	});

	test("flushes tool output ahead of the timer once the unsent tail crosses the threshold", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		const burst = "y".repeat(CONVERSATION_LIVE_TOOL_FLUSH_CHARS + 1);
		projector.project({
			type: "tool_execution_update",
			toolCallId: "call-1",
			toolName: "Bash",
			args: {},
			partialResult: { content: [{ type: "text", text: burst }] },
		});
		const updates = events.filter(event => event.kind === "conversation.tool.updated");
		expect(updates).toHaveLength(1);
		expect(updates[0]?.kind === "conversation.tool.updated" && updates[0].output).toBe(burst);
	});

	test("monotonic snapshots beyond 256 KiB send only bounded append deltas", () => {
		const { projector, events } = createProjector();
		const call = { toolCallId: "call-huge", toolName: "bash", args: {} };
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", ...call });
		let text = "";
		for (let i = 0; i < 32; i++) {
			text += String(i).padStart(4, "0") + "x".repeat(16380);
			projector.project({
				type: "tool_execution_update",
				...call,
				partialResult: { content: [{ type: "text", text }] },
			});
		}
		projector.flush();
		const updates = events.filter(e => e.kind === "conversation.tool.updated");
		expect(updates[0]?.updateMode).toBe("replace");
		expect(updates.slice(1).every(e => e.updateMode === "append" && Buffer.byteLength(e.output!) <= 32768)).toBe(
			true,
		);
		expect(updates.map(e => e.output).join("")).toBe(text);
		expect(Buffer.byteLength(text)).toBe(512 * 1024);
		projector.dispose();
	});

	test("marks tool errors, truncates huge stdout, and survives cyclic or binary arguments", () => {
		const { projector, events, diagnostics } = createProjector();
		const cyclic: Record<string, unknown> = { path: "pkg.json" };
		cyclic.self = cyclic;
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({
			type: "tool_execution_start",
			toolCallId: "call-err",
			toolName: "Bash",
			args: cyclic,
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-err",
			toolName: "Bash",
			result: new Error("boom"),
			isError: true,
		});
		projector.project({
			type: "tool_execution_start",
			toolCallId: "call-huge",
			toolName: "Bash",
			args: { data: new Uint8Array([1, 2, 3]) },
		});
		const huge = "x".repeat(CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES + 32);
		projector.project({
			type: "tool_execution_update",
			toolCallId: "call-huge",
			toolName: "Bash",
			args: {},
			partialResult: { content: [{ type: "text", text: huge }] },
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-huge",
			toolName: "Bash",
			result: { content: [{ type: "text", text: huge }], isError: false },
			isError: false,
		});
		const errorDone = events.find(
			event => event.kind === "conversation.tool.completed" && event.toolCallId === "call-err",
		);
		expect(errorDone?.kind === "conversation.tool.completed" && errorDone.result.isError).toBe(true);
		expect(errorDone?.kind === "conversation.tool.completed" && errorDone.result.output).toBe("boom");
		expect(JSON.stringify(errorDone)).not.toMatch(/\s+at\s+/);
		const hugeUpdate = events.find(
			event => event.kind === "conversation.tool.updated" && event.toolCallId === "call-huge",
		);
		expect(hugeUpdate?.kind === "conversation.tool.updated" && hugeUpdate.updateMode).toBe("replace");
		expect(
			events
				.filter(e => e.kind === "conversation.tool.updated" && e.toolCallId === "call-huge")
				.map(e => e.kind === "conversation.tool.updated" && e.output)
				.join(""),
		).toBe(huge);
		const hugeDone = events.find(
			event => event.kind === "conversation.tool.completed" && event.toolCallId === "call-huge",
		);
		expect(hugeDone?.kind === "conversation.tool.completed" && hugeDone.result.output).toBe(huge);
		expect(wireAll(events).length).toBe(events.length);
		expect(diagnostics.length).toBeGreaterThanOrEqual(0);
	});

	test("keeps sanitized tool details on the completed result", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "call-details", toolName: "Read", args: {} });
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-details",
			toolName: "Read",
			result: {
				content: [{ type: "text", text: "body" }],
				isError: false,
				details: { lines: 2, preview: ["a", "b"], token: "redact-me" },
			},
			isError: false,
		});
		const completed = events.find(event => event.kind === "conversation.tool.completed");
		expect(completed?.kind === "conversation.tool.completed" && completed.result.data).toEqual({
			lines: 2,
			preview: ["a", "b"],
			token: "[redacted]",
		});
		expect(JSON.stringify(completed)).not.toContain("redact-me");
	});

	test("flushes remaining deltas before message.completed", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "ab" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "a", partial: message }));
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "b", partial: message }));
		projector.project({ type: "message_end", message });
		const completedAt = kinds(events).lastIndexOf("conversation.message.completed");
		const lastDeltaAt = kinds(events).lastIndexOf("conversation.message.delta");
		expect(lastDeltaAt).toBeGreaterThanOrEqual(0);
		expect(lastDeltaAt).toBeLessThan(completedAt);
		expect(deltas(events)).toBe("ab");
	});

	test("duplicate completed is idempotent and late deltas after completed are dropped", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "Hi" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "Hi", partial: message }));
		projector.project({ type: "message_end", message });
		projector.project({ type: "message_end", message });
		projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "LATE", partial: message }));
		expect(events.filter(event => event.kind === "conversation.message.completed")).toHaveLength(1);
		expect(deltas(events)).toBe("Hi");
	});

	test("abort keeps received content and drops later deltas for that turn", () => {
		const { projector, events } = createProjector();
		const streaming = assistant([{ type: "text", text: "Hel" }], { stopReason: "aborted" });
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: streaming });
		projector.project(update(streaming, { type: "text_delta", contentIndex: 0, delta: "Hel", partial: streaming }));
		projector.project({ type: "message_end", message: streaming });
		projector.project(update(streaming, { type: "text_delta", contentIndex: 0, delta: "lo", partial: streaming }));
		projector.project({ type: "agent_end", messages: [streaming] });
		expect(deltas(events)).toBe("Hel");
		expect(kinds(events)).toContain("conversation.turn.aborted");
		expect(kinds(events)).not.toContain("conversation.turn.completed");
		expect(events.some(event => event.kind === "conversation.message.delta" && event.delta === "lo")).toBe(false);
		const note = {
			role: "custom",
			customType: "advisor",
			display: true,
			content: "Check before retrying.",
			timestamp: 3,
		} as const;
		projector.project({ type: "message_start", message: note });
		projector.project({ type: "message_end", message: note });
		expect(events.at(-1)).toMatchObject({
			kind: "conversation.message.completed",
			turnId: "turn-1",
			item: { role: "advisor", content: [{ type: "text", text: note.content }] },
		});
	});

	test("provider error is carried on the completed message and strips the raw-http-request pointer", () => {
		const { projector, events } = createProjector();
		const message = assistant([], {
			stopReason: "error",
			errorMessage:
				"400 Model is not supported by composite groups\nraw-http-request=/home/u/.omp/logs/http-400-requests/x.json",
			errorStatus: 400,
			provider: "sub2api-go",
			model: "mimo-v2.5",
		});
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({ type: "message_end", message });
		projector.project({ type: "agent_end", messages: [message] });
		const completed = events.find(event => event.kind === "conversation.message.completed");
		expect(completed).toEqual({
			kind: "conversation.message.completed",
			sessionId: "session-1",
			turnId: expect.any(String),
			messageId: expect.any(String),
			item: {
				kind: "message",
				itemId: expect.any(String),
				parentId: null,
				createdAt: "2026-08-15T00:00:00.000Z",
				role: "assistant",
				content: [],
			},
			error: {
				message: "400 Model is not supported by composite groups",
				status: 400,
				provider: "sub2api-go",
				model: "mimo-v2.5",
			},
		});
		expect(JSON.stringify(events)).not.toContain("raw-http-request");
		expect(JSON.stringify(events)).not.toContain("/home/");
	});

	test("projects the actual handoff and cold resume instead of the generic wire action", () => {
		const { projector, events } = createProjector();
		const event = {
			type: "auto_compaction_end",
			action: "context-full",
			aborted: false,
			willRetry: false,
			result: { summary: "summary", firstKeptEntryId: "leaf", tokensBefore: 100 },
		} as const;
		setCompactionPresentation(event, { method: "handoff", trigger: "cold-resume" });
		const identity = new StudioConversationEntryIdentity(SessionManager.inMemory());
		projector.project(structuredClone(identity.prepare(event)));
		expect(events.find(item => item.kind === "conversation.compaction.completed")).toMatchObject({
			item: { method: "handoff", cold: true },
		});
	});

	test("manual soft compaction closes a parked turn once and leaves the next run a new identity", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "Working" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_end", message });
		projector.project({ type: "agent_pause", messages: [message], yielded: false, awaiting: false });
		projector.project({ type: "manual_compaction_start", mode: "soft" });
		expect(events.slice(-2)).toEqual([
			{ kind: "conversation.turn.aborted", sessionId: "session-1", turnId: "turn-1" },
			{ kind: "conversation.compaction.started", sessionId: "session-1", source: "manual", action: "soft" },
		]);
		projector.project({ type: "manual_compaction_end", aborted: false, skipped: true });
		projector.project({ type: "agent_end", messages: [] });
		expect(events.filter(event => event.kind.startsWith("conversation.turn."))).toHaveLength(1);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		expect(events.at(-1)).toMatchObject({ kind: "conversation.message.started", turnId: "turn-2" });
		projector.dispose();
	});

	test("automatic soft compaction and a manual background handoff leave the running turn intact", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "Still working" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		const auto = { type: "auto_compaction_start", reason: "threshold", action: "context-full" } as const;
		setCompactionPresentation(auto, { method: "soft" });
		projector.project(auto);
		expect(events.at(-1)).toMatchObject({ kind: "conversation.compaction.started", source: "auto", action: "soft" });
		projector.project({
			type: "auto_compaction_end",
			action: "context-full",
			result: undefined,
			aborted: false,
			willRetry: false,
			skipped: true,
		});
		projector.project({ type: "manual_compaction_start", mode: "handoff" });
		expect(events.at(-1)).toMatchObject({
			kind: "conversation.compaction.started",
			source: "manual",
			background: true,
			action: "handoff",
		});
		projector.project({ type: "manual_compaction_end", aborted: true });
		projector.project({ type: "message_end", message });
		expect(events.at(-1)).toMatchObject({ kind: "conversation.message.completed", turnId: "turn-1" });
		projector.project({ type: "agent_end", messages: [message] });
		expect(events.filter(event => event.kind.startsWith("conversation.turn."))).toEqual([
			{ kind: "conversation.turn.completed", sessionId: "session-1", turnId: "turn-1" },
		]);
		projector.dispose();
	});

	test("projects compaction start and completed without preserveData", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "auto_compaction_start", reason: "threshold", action: "context-full" });
		projector.project({
			type: "auto_compaction_end",
			action: "context-full",
			result: {
				summary: "kept recent turns",
				shortSummary: "recent",
				firstKeptEntryId: "leaf-1",
				tokensBefore: 9,
				preserveData: { secret: "nope" },
				details: { providerPayload: { token: "abc" } },
			},
			aborted: false,
			willRetry: false,
		});
		const started = events.find(event => event.kind === "conversation.compaction.started");
		const completed = events.find(event => event.kind === "conversation.compaction.completed");
		expect(started).toEqual({
			kind: "conversation.compaction.started",
			sessionId: "session-1",
			source: "auto",
			action: "context-full",
		});
		expect(completed?.kind === "conversation.compaction.completed" && completed.aborted).toBe(false);
		expect(completed?.kind === "conversation.compaction.completed" && completed.item?.summary).toBe(
			"kept recent turns",
		);
		expect(JSON.stringify(completed)).not.toContain("preserveData");
		expect(JSON.stringify(completed)).not.toContain("providerPayload");
	});

	test("aborted or skipped compaction does not emit an authoritative item", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "auto_compaction_start", reason: "threshold", action: "context-full" });
		projector.project({
			type: "auto_compaction_end",
			action: "context-full",
			result: {
				summary: "should not become public",
				firstKeptEntryId: "leaf-1",
				tokensBefore: 3,
			},
			aborted: true,
			willRetry: false,
		});
		const aborted = events.find(event => event.kind === "conversation.compaction.completed");
		expect(aborted).toEqual({
			kind: "conversation.compaction.completed",
			sessionId: "session-1",
			aborted: true,
		});

		events.length = 0;
		projector.project({ type: "auto_compaction_start", reason: "idle", action: "shake" });
		projector.project({
			type: "auto_compaction_end",
			action: "shake",
			result: undefined,
			aborted: false,
			willRetry: false,
			skipped: true,
		});
		const skipped = events.find(event => event.kind === "conversation.compaction.completed");
		expect(skipped).toEqual({
			kind: "conversation.compaction.completed",
			sessionId: "session-1",
			aborted: false,
		});
	});

	test("rebind drops the previous session subscription and late native events", () => {
		const { projector, events } = createProjector();
		const first = new AgentSessionEventDouble();
		const second = new AgentSessionEventDouble();
		const message = assistant([{ type: "text", text: "old" }]);
		projector.bind(first);
		first.emit({ type: "agent_start" });
		first.emit({ type: "message_start", message });
		projector.rebind(second, { sessionId: "session-2", runtimeEpoch: 2 });
		first.emit(update(message, { type: "text_delta", contentIndex: 0, delta: "STALE", partial: message }));
		const fresh = assistant([{ type: "text", text: "new" }]);
		second.emit({ type: "agent_start" });
		second.emit({ type: "message_start", message: fresh });
		expect(events.some(event => event.kind === "conversation.message.delta" && event.delta === "STALE")).toBe(false);
		expect(
			events.filter(event => event.kind === "conversation.message.started").map(event => event.sessionId),
		).toEqual(["session-1", "session-2"]);
		expect(first.listenerCount).toBe(0);
		expect(second.listenerCount).toBe(1);
	});

	test("coalesces 10k tiny deltas into a bounded event count without losing text", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "x".repeat(10_000) }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		for (let index = 0; index < 10_000; index++) {
			projector.project(update(message, { type: "text_delta", contentIndex: 0, delta: "x", partial: message }));
		}
		projector.project({ type: "message_end", message });
		const deltaEvents = events.filter(event => event.kind === "conversation.message.delta");
		expect(deltaEvents.length).toBeLessThan(10_000 / 8);
		expect(deltaEvents.length).toBeGreaterThan(0);
		expect(deltas(events, "text")).toBe("x".repeat(10_000));
		expect(events.length).toBeLessThan(deltaEvents.length + 8);
	});

	test("omits providerPayload and secret keys from serialized live frames", () => {
		const { projector, events } = createProjector();
		const message = assistant([{ type: "text", text: "ok" }], {
			providerPayload: { type: "openaiResponsesHistory", items: [{ encrypted: "SECRET_TOKEN_VALUE" }] },
		});
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({
			type: "tool_execution_start",
			toolCallId: "call-1",
			toolName: "Read",
			args: { authorization: "Bearer secret", path: "package.json" },
		});
		projector.project({ type: "message_end", message });
		const serialized = JSON.stringify(events);
		expect(serialized).not.toContain("providerPayload");
		expect(serialized).not.toContain("SECRET_TOKEN_VALUE");
		expect(serialized).not.toContain("Bearer secret");
		expect(serialized).toContain("[redacted]");
		for (const event of events) {
			expect("occurredAt" in event).toBe(false);
			expect("runtimeEpoch" in event).toBe(false);
			expect("eventSeq" in event).toBe(false);
			expect("stateVersion" in event).toBe(false);
		}
	});

	test("a throwing consumer does not stop later live events", () => {
		const { projector, events } = createProjector();
		let sawCompleted = false;
		projector.onEvent(event => {
			if (event.kind === "conversation.message.started") throw new Error("consumer failed");
			if (event.kind === "conversation.message.completed") sawCompleted = true;
		});
		const message = assistant([{ type: "text", text: "ok" }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({ type: "message_end", message });
		expect(events.some(event => event.kind === "conversation.message.completed")).toBe(true);
		expect(sawCompleted).toBe(true);
	});

	test("retry becomes a safe notice and unknown custom messages are ignored", () => {
		const { projector, events, diagnostics } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 5,
			delayMs: 10,
			errorMessage: "provider exploded with apiKey=sk-live",
		});
		projector.project({
			type: "message_start",
			message: { role: "custom", customType: "hook", content: "nope", timestamp: TS } as AgentMessage,
		});
		const notice = events.find(event => event.kind === "conversation.notice");
		expect(notice).toEqual({
			kind: "conversation.notice",
			sessionId: "session-1",
			level: "warning",
			message: "Retry 2/5",
			source: "retry",
		});
		expect(JSON.stringify(events)).not.toContain("sk-live");
		expect(events.some(event => event.kind === "conversation.message.started")).toBe(false);
		expect(diagnostics.some(item => item.includes("custom"))).toBe(true);
	});

	test("developer/synthetic/agent-steer rows stay hidden; user-attributed steers become public rows", () => {
		const { projector, events, diagnostics } = createProjector();
		projector.project({ type: "agent_start" });
		const developer = {
			role: "developer",
			content: [{ type: "text", text: "<system-reminder>todo still open</system-reminder>" }],
			attribution: "agent",
			timestamp: TS,
		} as AgentMessage;
		const synthetic = user("<instruction>MUST read local://plan.md</instruction>", { synthetic: true });
		const agentSteer = user("peer asks the run to pivot", { steering: true, attribution: "agent" });
		const userSteer = user("steer the turn", { steering: true, attribution: "user" });
		const visible = user("hello");
		for (const message of [developer, synthetic, agentSteer, userSteer, visible]) {
			projector.project({ type: "message_start", message });
			projector.project({ type: "message_end", message });
		}
		expect(events.filter(event => event.kind === "conversation.message.started")).toEqual([
			{
				kind: "conversation.message.started",
				sessionId: "session-1",
				turnId: "turn-1",
				messageId: "msg-1",
				role: "user",
				createdAt: new Date(TS).toISOString(),
			},
			{
				kind: "conversation.message.started",
				sessionId: "session-1",
				turnId: "turn-1",
				messageId: "msg-2",
				role: "user",
				createdAt: new Date(TS).toISOString(),
			},
		]);
		expect(JSON.stringify(events)).not.toContain("system-reminder");
		expect(JSON.stringify(events)).not.toContain("<instruction>");
		expect(JSON.stringify(events)).not.toContain("peer asks the run to pivot");
		expect(JSON.stringify(events)).toContain("steer the turn");
		expect(diagnostics.some(item => item.includes("developer"))).toBe(true);
	});

	test("auto_retry_end becomes a retry-end notice so the UI can drop Retry N/M", () => {
		const { projector, events } = createProjector();
		projector.project({
			type: "auto_retry_end",
			success: false,
			attempt: 2,
			finalError: "Retry cancelled",
		});
		expect(events).toEqual([
			{
				kind: "conversation.notice",
				sessionId: "session-1",
				level: "warning",
				message: "Retry cancelled",
				source: "retry-end",
			},
		]);
	});

	test("exhausted empty-response retries expose the final cause instead of a hidden cancellation", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({
			type: "auto_retry_end",
			success: false,
			attempt: 3,
			finalError:
				"Assistant returned empty stop after retry cap; try switching models\nraw-http-request=C:/private/request.json",
		});
		projector.project({ type: "agent_end", messages: [] });
		expect(events).toEqual([
			expect.objectContaining({ kind: "conversation.notice", source: "retry-end" }),
			{
				kind: "conversation.notice",
				sessionId: "session-1",
				level: "error",
				message: "Assistant returned empty stop after retry cap; try switching models",
				source: "retry-error",
			},
			expect.objectContaining({ kind: "conversation.turn.completed" }),
		]);
		projector.dispose();
	});

	test("non-terminal agent_end keeps the turn open and unexpected-stop recovery is structured", () => {
		const session = new AgentSessionEventDouble();
		const { projector, events } = createProjector();
		projector.bind(session);
		const first = assistant([{ type: "text", text: "partial" }]);
		const continuation = assistant([{ type: "text", text: "recovered" }], { timestamp: TS + 1 });
		session.emit({ type: "agent_start" });
		session.emit({ type: "message_start", message: first });
		session.emit({ type: "message_end", message: first });
		session.emit({ type: "agent_pause", messages: [], awaiting: false, yielded: false });
		expect(events.some(event => event.kind === "conversation.turn.completed")).toBe(false);
		session.emit({
			type: "notice",
			level: "warning",
			source: "unexpected-stop",
			message: "Assistant stop recovered automatically (1/3)",
		});
		const notice = events.find(event => event.kind === "conversation.notice");
		expect(notice).toMatchObject({
			kind: "conversation.notice",
			level: "warning",
			message: "Assistant stop recovered automatically (1/3)",
			source: "unexpected-stop",
		});
		session.emit({ type: "agent_start" });
		session.emit({ type: "message_start", message: continuation });
		session.emit({ type: "message_end", message: continuation });
		session.emit({ type: "agent_end", messages: [] });
		const messageTurnIds = events
			.filter(
				(event): event is Extract<ConversationRuntimeEvent, { kind: "conversation.message.completed" }> =>
					event.kind === "conversation.message.completed",
			)
			.map(event => event.turnId);
		const completedTurn = events.find(event => event.kind === "conversation.turn.completed");
		expect(messageTurnIds).toEqual(["turn-1", "turn-1"]);
		expect(completedTurn?.kind === "conversation.turn.completed" && completedTurn.turnId).toBe("turn-1");
		expect(events.filter(event => event.kind === "conversation.turn.completed")).toHaveLength(1);
	});

	test("AgentSession subscribe double replays a native event fixture into contract events", () => {
		const session = new AgentSessionEventDouble();
		const { projector, events } = createProjector();
		projector.bind(session);
		const userMessage = user("read package.json");
		const assistantMessage = assistant([{ type: "text", text: "It is a workspace." }]);
		const fixture: AgentSessionEvent[] = [
			{ type: "agent_start" },
			{ type: "message_start", message: userMessage },
			{ type: "message_end", message: userMessage },
			{ type: "message_start", message: assistantMessage },
			update(assistantMessage, { type: "text_start", contentIndex: 0, partial: assistantMessage }),
			update(assistantMessage, { type: "text_delta", contentIndex: 0, delta: "It is ", partial: assistantMessage }),
			update(assistantMessage, {
				type: "text_delta",
				contentIndex: 0,
				delta: "a workspace.",
				partial: assistantMessage,
			}),
			{ type: "message_end", message: assistantMessage },
			{ type: "agent_end", messages: [userMessage, assistantMessage] },
		];
		for (const event of fixture) session.emit(event);
		expect(kinds(events)).toEqual([
			"conversation.message.started",
			"conversation.message.completed",
			"conversation.message.started",
			"conversation.message.delta",
			"conversation.message.completed",
			"conversation.turn.completed",
		]);
		expect(deltas(events)).toBe("It is a workspace.");
		const userCompleted = events.find(
			event => event.kind === "conversation.message.completed" && event.item.role === "user",
		);
		const assistantCompleted = events.find(
			event => event.kind === "conversation.message.completed" && event.item.role === "assistant",
		);
		expect(userCompleted?.kind === "conversation.message.completed" && userCompleted.messageId).toBe(
			userCompleted?.kind === "conversation.message.completed" ? userCompleted.item.itemId : "",
		);
		expect(assistantCompleted?.kind === "conversation.message.completed" && assistantCompleted.item.content).toEqual([
			{ type: "text", text: "It is a workspace." },
		]);
		expect(wireAll(events).map(event => event.kind as string)).toEqual(kinds(events));
		projector.dispose();
		session.emit(
			update(assistantMessage, { type: "text_delta", contentIndex: 0, delta: "nope", partial: assistantMessage }),
		);
		expect(events.some(event => event.kind === "conversation.message.delta" && event.delta === "nope")).toBe(false);
	});

	test("does not reserve a message id when a tool starts with no assistant owner", () => {
		const { projector, events, diagnostics, ids } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		expect(events.some(event => event.kind === "conversation.tool.started")).toBe(false);
		expect(ids()).toBe(1);
		expect(diagnostics.some(message => message.includes("no owning assistant message"))).toBe(true);
	});

	test("tools after message_end attach to the completed assistant without stealing FIFO", () => {
		const { projector, events, ids } = createProjector();
		const message = assistant([{ type: "toolCall", id: "call-1", name: "Bash", arguments: {} }]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({ type: "message_end", message });
		expect(ids()).toBe(2);
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		const started = events.filter(event => event.kind === "conversation.tool.started");
		expect(started).toHaveLength(1);
		expect(started[0]?.kind === "conversation.tool.started" && started[0].messageId).toBe("msg-1");
		expect(ids()).toBe(2);
	});

	test("toolcall_end emits conversation.tool.started", () => {
		const { projector, events } = createProjector();
		const message = assistant([]);
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project(
			update(message, {
				type: "toolcall_end",
				contentIndex: 0,
				toolCall: { type: "toolCall", id: "call-1", name: "Read", arguments: { path: "a.ts" } },
				partial: message,
			}),
		);
		const started = events.find(event => event.kind === "conversation.tool.started");
		expect(started?.kind === "conversation.tool.started" && started.toolCallId).toBe("call-1");
		expect(started?.kind === "conversation.tool.started" && started.messageId).toBe("msg-1");
		expect(started?.kind === "conversation.tool.started" && started.toolName).toBe("Read");
	});

	test("joins multiple tool result text blocks with newlines", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "Bash",
			result: {
				content: [
					{ type: "text", text: "stdout" },
					{ type: "text", text: "stderr" },
				],
				isError: false,
			},
			isError: false,
		});
		const completed = events.find(event => event.kind === "conversation.tool.completed");
		expect(completed?.kind === "conversation.tool.completed" && completed.result.output).toBe("stdout\nstderr");
	});

	test("accepts the same toolCallId again after it completed", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "Bash",
			result: { content: [{ type: "text", text: "first" }], isError: false },
			isError: false,
		});
		projector.project({ type: "tool_execution_start", toolCallId: "call-1", toolName: "Bash", args: {} });
		const started = events.filter(event => event.kind === "conversation.tool.started");
		expect(started).toHaveLength(2);
	});

	test("keeps completed tool tombstones bounded while suppressing recent duplicate ends", () => {
		const { projector, events } = createProjector();
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		for (let index = 0; index <= CONVERSATION_LIVE_STATE_LIMIT; index += 1) {
			projector.project({
				type: "tool_execution_end",
				toolCallId: `call-${index}`,
				toolName: "Read",
				result: "done",
				isError: false,
			});
		}
		projector.project({
			type: "tool_execution_end",
			toolCallId: `call-${CONVERSATION_LIVE_STATE_LIMIT}`,
			toolName: "Read",
			result: "duplicate",
			isError: false,
		});
		projector.project({
			type: "tool_execution_update",
			toolCallId: `call-${CONVERSATION_LIVE_STATE_LIMIT}`,
			toolName: "Read",
			args: {},
			partialResult: "late update",
		});
		projector.project({
			type: "tool_execution_end",
			toolCallId: "call-0",
			toolName: "Read",
			result: "old duplicate after eviction",
			isError: false,
		});

		const completed = events.filter(event => event.kind === "conversation.tool.completed");
		expect(completed).toHaveLength(CONVERSATION_LIVE_STATE_LIMIT + 2);
		expect(
			completed.filter(
				event =>
					event.kind === "conversation.tool.completed" &&
					event.toolCallId === `call-${CONVERSATION_LIVE_STATE_LIMIT}`,
			),
		).toHaveLength(1);
		expect(
			completed.filter(event => event.kind === "conversation.tool.completed" && event.toolCallId === "call-0"),
		).toHaveLength(2);
		expect(events.some(event => event.kind === "conversation.tool.updated")).toBe(false);
	});
});

function previewStream(name: string, args: Record<string, unknown> = {}) {
	let now = 0;
	const timers = new Map<() => void, number>();
	let id = 0;
	const events: ConversationRuntimeEvent[] = [];
	const sent: number[] = [];
	const projector = new ConversationLiveProjector({
		sessionId: "session-1",
		runtimeEpoch: 1,
		reserveMessageId: () => "msg-" + ++id,
		clock: {
			nowMs: () => now,
			nowIso: () => new Date(now).toISOString(),
			setTimer(callback, delay) {
				timers.set(callback, now + delay);
				return callback;
			},
			clearTimer(timer) {
				timers.delete(timer as () => void);
			},
		},
	});
	projector.onEvent(event => {
		events.push(event);
		if (event.kind === "conversation.tool.updated" && event.argsPreview) sent.push(now);
	});
	const tick = (ms: number) => {
		now += ms;
		for (const [callback, due] of timers) {
			if (due > now) continue;
			timers.delete(callback);
			callback();
		}
	};
	const call: ToolCall = { type: "toolCall", name, arguments: args, id: "same" };
	const message = assistant([call]);
	const start = () => {
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "toolcall_start", contentIndex: 0, partial: message }));
	};
	const delta = (text: string) =>
		projector.project(
			update(message, {
				type: "toolcall_delta",
				contentIndex: 0,
				delta: text,
				partial: message,
			}),
		);
	const updates = () => events.filter(event => event.kind === "conversation.tool.updated");
	const previews = () => updates().flatMap(event => (event.argsPreview ? [event.argsPreview] : []));
	start();
	return { call, message, events, sent, tick, projector, start, delta, updates, previews };
}

describe("streamed argument previews", () => {
	for (const [name, key] of [
		["write", "content"],
		["edit", "input"],
		["edit", "_input"],
		["eval", "code"],
		["bash", "command"],
	] as const) {
		test(name + "." + key + " is a throttled public preview, independent of execution and output", () => {
			const s = previewStream(name);
			const path = homedir() + "/src/app.ts";
			const args = { file_path: path, [key]: homedir() + "/project" };
			s.delta(JSON.stringify(args).slice(0, -2));
			s.tick(50);
			s.delta(" A");
			s.tick(99);
			s.delta(" B");
			expect(s.sent).toEqual([0]);
			s.tick(1);
			expect(s.sent).toEqual([0, 150]);
			expect(s.previews()).toEqual([
				{ key, targetPath: "~/src/app.ts", text: "~/project" },
				{ key, targetPath: "~/src/app.ts", text: "~/project A B" },
			]);
			const starts = () => s.events.filter(event => event.kind === "conversation.tool.started");
			expect(starts()).toHaveLength(1);
			expect(starts()[0]?.arguments).toEqual({});
			expect(starts()[0]?.argumentsVerbatim).toBeUndefined();
			s.delta(" NEVER SENT");
			const final = { [key]: "final", path: "src/app.ts" };
			s.projector.project(
				update(s.message, {
					type: "toolcall_end",
					contentIndex: 0,
					toolCall: { ...s.call, arguments: final },
					partial: s.message,
				}),
			);
			expect(starts().at(-1)?.arguments).toEqual(final);
			expect(starts().at(-1)?.argumentsVerbatim).toBeUndefined();
			expect(s.updates().at(-1)?.argsPreview).toBeNull();
			expect(s.updates().every(event => event.output === undefined)).toBe(true);
			const execution = { toolCallId: s.call.id, toolName: name, args: final };
			s.projector.project({ type: "tool_execution_start", ...execution, argumentsVerbatim: true });
			expect(starts().at(-1)?.argumentsVerbatim).toBe(true);
			s.projector.project({
				type: "tool_execution_update",
				...execution,
				partialResult: { content: [{ type: "text", text: "first" }] },
			});
			s.tick(500);
			expect(s.updates().at(-1)).toMatchObject({ output: "first", updateMode: "replace" });
			expect(s.sent).toEqual([0, 150]);
			s.projector.dispose();
		});
	}

	test("a large worker JSON stream keeps the latest UTF-8 tail across escapes and later fields", () => {
		const s = previewStream("write");
		s.delta('{"path":"lib.ts","content":"start');
		for (let i = 0; i < 256; i++) {
			s.tick(50);
			s.delta("a".repeat(4096) + i + "\\n");
		}
		s.delta('🌿终点","apiKey":"NEVER PUBLISH"}');
		s.tick(150);
		expect(s.sent.every((time, i) => i === 0 || time - s.sent[i - 1]! >= 150)).toBe(true);
		expect(s.sent.length).toBeGreaterThan(80);
		for (const frame of s.previews()) expect(Buffer.byteLength(frame.text)).toBeLessThanOrEqual(32 * 1024);
		const last = s.previews().at(-1)!;
		expect(last.truncated).toBe(true);
		expect(Buffer.byteLength(last.text)).toBe(32 * 1024);
		expect(last.text.endsWith("255\n🌿终点")).toBe(true);
		expect(JSON.stringify(s.events)).not.toContain("NEVER PUBLISH");
		s.projector.dispose();
	});

	test("rolling the private window never turns a split escape or the next field into command text", () => {
		const s = previewStream("bash");
		s.delta('{"env":{"TOKEN":"HIDDEN"},"command":"' + "\\\\".repeat(150_000) + "\\");
		s.tick(50);
		s.delta('nEND","description":"PRIVATE"}');
		s.tick(100);
		expect(s.previews().at(-1)).toEqual({
			key: "command",
			truncated: true,
			text: "\\".repeat(32 * 1024 - 4) + "\nEND",
		});
		expect(JSON.stringify(s.events)).not.toMatch(/HIDDEN|PRIVATE/);
		s.projector.dispose();
	});

	test("a multi-byte boundary keeps the last complete scalar with no replacement characters", () => {
		const s = previewStream("eval");
		s.delta('{"code":"' + "🌱".repeat(10_000) + "!");
		expect(s.previews()[0]).toEqual({ key: "code", truncated: true, text: "🌱".repeat(8191) + "!" });
		s.projector.dispose();
	});

	test("provider prefixes, split escapes and custom edit input keep their own latest text", () => {
		const s = previewStream("edit");
		setStreamingPartialJson(s.call, '{"_input":"part\\u4e');
		s.delta("ignored");
		setStreamingPartialJson(s.call, '{"_input":"part\\u4e2d\\nline');
		s.delta("ignored");
		s.tick(150);
		expect(s.previews().map(p => p.text)).toEqual(["part", "part中\nline"]);
		s.projector.dispose();
		const custom = previewStream("edit");
		custom.call.customWireName = "apply_patch";
		custom.delta("*** Begin Patch\n");
		expect(custom.previews()[0]).toEqual({ key: "input", text: "*** Begin Patch\n" });
		custom.projector.dispose();
	});

	test("a reused id inside a second message does not steal a pending preview or its execution", () => {
		const s = previewStream("bash");
		s.delta('{"command":"first');
		s.delta(" tail");
		s.start();
		s.delta('{"command":"second');
		s.delta(" tail");
		s.projector.project({
			type: "tool_execution_start",
			toolName: "bash",
			messageId: "msg-1",
			toolCallId: "same",
			args: { command: "one" },
		});
		s.tick(150);
		expect(s.updates().map(e => [e.messageId, e.argsPreview?.text ?? e.argsPreview])).toEqual([
			["msg-1", "first"],
			["msg-2", "second"],
			["msg-1", null],
			["msg-2", "second tail"],
		]);
		s.projector.dispose();
	});

	test("no candidate paths, out:// replies, MCP, unknown tools or nested lookalikes become parameter previews", () => {
		for (const name of ["mcp__ops__bash", "server.write", "other", "ask", "write", "bash"]) {
			const s = previewStream(name);
			s.delta('{"meta":{"command":"not top level"},"content":"private","code":"private","input":"private"');
			s.tick(200);
			expect(s.previews()).toEqual([]);
			s.projector.dispose();
		}
		const s = previewStream("write");
		s.delta('{"content":"formal","path":"ou');
		s.tick(200);
		expect(s.updates()).toEqual([]);
		s.delta('t://answer"}');
		s.tick(200);
		expect(s.previews()).toEqual([]);
		expect(s.updates().at(-1)).toMatchObject({ presentation: "reply", output: "formal" });
		s.projector.dispose();
	});

	test("content before a late path preserves an ordinary write's tail and a reply's head", () => {
		for (const path of ["lib.ts", "out://answer"]) {
			const s = previewStream("write");
			s.delta('{"content":"HEAD' + "a".repeat(2 * 1024 * 1024) + "TAIL");
			expect(s.updates()).toHaveLength(0);
			s.delta('","path":"' + path + '"}');
			s.projector.flush();
			if (path === "lib.ts") {
				expect(s.previews()[0]?.text.endsWith("TAIL")).toBe(true);
				expect(s.previews()[0]?.targetPath).toBe(path);
			} else {
				expect(s.previews()).toHaveLength(0);
				expect(s.updates()[0]?.output?.startsWith("HEAD")).toBe(true);
				expect(s.updates()[0]?.presentation).toBe("reply");
			}
			s.projector.dispose();
		}
	});

	test("a known reply or namespaced tool cannot publish a command or file preview", () => {
		const reply = previewStream("write", { path: "out://answer" });
		reply.delta('{"path":"file.ts","content":"not a file"}');
		expect(reply.previews()).toEqual([]);
		reply.projector.dispose();
		const other = previewStream("bash");
		other.call.namespace = "mcp_server";
		other.delta('{"command":"not a native command"}');
		expect(other.previews()).toEqual([]);
		other.projector.dispose();
	});

	for (const boundary of [
		"aborted",
		"error",
		"message_end",
		"turn_end",
		"agent_pause",
		"agent_end",
		"reset",
		"rebind",
		"dispose",
	] as const) {
		test(boundary + " cancels the trailing timer and drops the private prefix", () => {
			const s = previewStream("eval");
			s.delta('{"code":"first');
			s.delta(" must not escape");
			switch (boundary) {
				case "aborted":
				case "error":
					s.projector.project(update(s.message, { type: "error", reason: boundary, error: s.message }));
					break;
				case "message_end":
					s.projector.project({ type: boundary, message: assistant([], { stopReason: "aborted" }) });
					break;
				case "turn_end":
					s.projector.project({ type: boundary, message: s.message, toolResults: [] });
					break;
				case "agent_end":
					s.projector.project({ type: boundary, messages: [] });
					break;
				case "agent_pause":
					s.projector.project({ type: boundary, messages: [], yielded: false, awaiting: false });
					break;
				case "reset":
					s.projector.resetBranch(null);
					break;
				case "rebind":
					s.projector.rebind(undefined, { sessionId: "other", runtimeEpoch: 2 });
					break;
				case "dispose":
					s.projector.dispose();
					break;
			}
			s.tick(500);
			expect(s.previews().map(p => p.text)).toEqual(["first"]);
			if (!["reset", "rebind", "dispose"].includes(boundary)) expect(s.updates().at(-1)?.argsPreview).toBeNull();
			s.projector.dispose();
		});
	}
});

test("streams Ask's authored HTML questions and their diagrams before tool execution", () => {
	const { projector, events } = createProjector();
	const call = {
		type: "toolCall",
		name: "ask",
		id: "ask-1",
		arguments: {
			html: "<form><fieldset><legend>Pick one</legend><svg><circle/></svg><label><input type=radio name=pick value=a>A</label></fieldset></form>",
		},
	} as const;
	const message = assistant([call]);
	projector.project({ type: "message_start", message });
	projector.project(
		update(message, {
			type: "toolcall_delta",
			contentIndex: 0,
			delta: JSON.stringify(call.arguments),
			partial: message,
		}),
	);
	projector.project(update(message, { type: "toolcall_end", contentIndex: 0, toolCall: call, partial: message }));
	const previews = events.flatMap(event =>
		event.kind === "conversation.tool.updated" && event.askPreview ? [event.askPreview] : [],
	);
	expect(previews.at(-1)?.questions[0]).toMatchObject({ id: "field:0", options: ["A"] });
	expect(previews.at(-1)?.questions[0]?.svgFigures?.[0]).toContain("<circle");
	projector.dispose();
});

test("retry exhaustion updates the original error row with skipped fallback models", () => {
	const { projector, events } = createProjector();
	const message = assistant([], { stopReason: "error", errorMessage: "quota exhausted" });
	projector.project({ type: "message_start", message });
	projector.project({ type: "message_end", message });
	projector.project({
		type: "auto_retry_end",
		attempt: 2,
		success: false,
		finalError: "Retry exhausted",
		skippedFallbackModels: [{ model: "native/small", reason: "context-window", contextWindow: 2048 }],
	});
	const errors = events.flatMap(event =>
		event.kind === "conversation.message.completed" && event.error ? [event] : [],
	);
	expect(new Set(errors.map(event => event.messageId)).size).toBe(1);
	expect(errors.at(-1)?.error?.skippedFallbackModels?.[0]?.contextWindow).toBe(2048);
	expect(events.some(event => event.kind === "conversation.notice" && event.level === "error")).toBe(false);
	projector.dispose();
});

test("tool image updates retain intrinsic dimensions and source order before tool completion", () => {
	const { projector, events } = createProjector();
	const call = { type: "toolCall" as const, id: "pictures", name: "read", arguments: {} };
	projector.project({ type: "message_start", message: assistant([call]) });
	projector.project({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: {} });
	const png = (w: number, h: number) => {
		const header = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000", "hex");
		header.writeUInt32BE(w, 16);
		header.writeUInt32BE(h, 20);
		return { type: "image" as const, mimeType: "image/png", data: header.toString("base64") };
	};
	projector.project({
		type: "tool_execution_update",
		toolCallId: call.id,
		toolName: call.name,
		args: {},
		partialResult: { content: [png(320, 200), png(160, 100)], details: {} },
	});
	projector.flush();
	expect(events.findLast(event => event.kind === "conversation.tool.updated")).toMatchObject({
		images: [
			{ width: 320, height: 200 },
			{ width: 160, height: 100 },
		],
	});
	projector.dispose();
});

test("a late step caption updates its original assistant row", async () => {
	const ready = Promise.withResolvers<string>();
	const events: ConversationRuntimeEvent[] = [];
	let nextId = 0;
	const projector = new ConversationLiveProjector({
		sessionId: "caption",
		runtimeEpoch: 1,
		reserveMessageId: () => "m" + ++nextId,
		captionStep: () => ready.promise,
	});
	projector.onEvent(event => events.push(event));
	const tool = { type: "toolCall" as const, id: "test", name: "read", arguments: {} };
	const step = assistant([tool]);
	projector.project({ type: "message_start", message: step });
	projector.project({ type: "message_end", message: step });
	projector.project({
		type: "turn_end",
		message: step,
		toolResults: [
			{
				role: "toolResult",
				toolCallId: tool.id,
				toolName: tool.name,
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: TS,
			},
		],
	});
	ready.resolve("Checked the file");
	await ready.promise;
	expect(events.at(-1)).toMatchObject({
		kind: "conversation.message.completed",
		messageId: "m1",
		item: { itemId: "m1", stepSummary: "Checked the file" },
	});
	projector.dispose();
});

test("bounded live completions are readable from the subscriber before any session write", () => {
	const { projector, events } = createProjector();
	const service = new StudioSessionTranscriptService(() => ({
		sessionId: projector.sessionId,
		runtimeEpoch: projector.runtimeEpoch,
		projections: projector.projections,
		sessionManager: { getSessionId: () => projector.sessionId, getLeafId: () => null, getBranch: () => [] },
	}));
	const bodies = Array.from({ length: 6 }, (_, i) => String(i) + "😺".repeat(50 * 1024));
	const message = assistant(bodies.map(text => ({ type: "text", text })));
	const immediate: string[] = [];
	const sessionId = projector.sessionId as SessionId;
	projector.onEvent(event => {
		if (event.kind !== "conversation.message.completed") return;
		for (const block of event.item.content) {
			const omission = block.omissions?.text;
			if (omission?.state !== "deferred") continue;
			const { ref, version } = omission.ref;
			immediate.push(service.readBlock({ sessionId, ref, version }).text);
		}
	});
	try {
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message });
		projector.project({ type: "message_end", message });
		expect(immediate).toEqual(bodies);
		expect(projector.projections.diagnostics.pending).toBe(6);
		expect(
			events.every(event => Buffer.byteLength(JSON.stringify(event)) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES),
		).toBe(true);
	} finally {
		projector.dispose();
	}
	expect(projector.projections.diagnostics.bytes).toBe(0);
});

test("a tool completion is independently recoverable and spilled data survives until confirmation", () => {
	const projections = new DeferredProjectionStore(1024);
	const events: ConversationRuntimeEvent[] = [];
	const sessionId = "pending" as SessionId;
	const projector = new ConversationLiveProjector({
		sessionId,
		runtimeEpoch: 1,
		reserveMessageId: () => "m",
		projections,
	});
	projector.onEvent(event => events.push(event));
	const service = new StudioSessionTranscriptService(() => ({
		sessionId,
		runtimeEpoch: 1,
		projections,
		sessionManager: { getSessionId: () => sessionId, getLeafId: () => null, getBranch: () => [] },
	}));
	const output = "中文\\\n".repeat(100_000);
	const details = { summary: "Read", rows: "x".repeat(900_000) };
	try {
		projector.project({ type: "agent_start" });
		projector.project({ type: "message_start", message: assistant([]) });
		projector.project({ type: "tool_execution_start", toolCallId: "read", toolName: "Read", args: {} });
		projector.project({
			type: "tool_execution_end",
			toolCallId: "read",
			toolName: "Read",
			result: {
				content: [{ type: "text", text: output }],
				details,
			},
			isError: false,
		});
		const event = events.find(e => e.kind === "conversation.tool.completed");
		if (event?.kind !== "conversation.tool.completed") throw new Error("Missing completion");
		expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(CONVERSATION_LIMITS.PAGE_MAX_BYTES);
		expect(projections.diagnostics).toMatchObject({ spilled: 2, pending: 2, bytes: 0 });
		for (const part of ["output", "data"] as const) {
			const omitted = event.result.omissions?.[part];
			if (omitted?.state !== "deferred") throw new Error("Missing projection");
			const { ref, version } = omitted.ref;
			let offset = 0,
				body = "";
			for (;;) {
				const chunk = service.readBlock({ sessionId, ref, version, offset });
				body += chunk.text;
				if (!chunk.truncated) break;
				expect(chunk.nextOffset).toBeGreaterThan(offset);
				offset = chunk.nextOffset!;
			}
			expect(body).toBe(part === "output" ? output : JSON.stringify(details));
		}
		projections.capture({ sessionId, runtimeEpoch: 1 })!(() => true);
		expect(projections.diagnostics.spilled).toBe(0);
	} finally {
		projector.dispose();
	}
});

test("a corrected escaped delta stays in budget and only the first chunk replaces the old text", () => {
	const { projector, events } = createProjector();
	const value = "\u0001".repeat(240_000);
	const message = assistant([{ type: "text", text: value }]);
	try {
		projector.project({ type: "message_start", message });
		projector.project(update(message, { type: "text_end", contentIndex: 0, content: value, partial: message }));
		const deltas = events.filter(e => e.kind === "conversation.message.delta");
		expect(deltas[0]?.updateMode).toBe("replace");
		expect(deltas.slice(1).every(e => e.updateMode === "append")).toBe(true);
		expect(deltas.map(e => e.delta).join("")).toBe(value);
		expect(deltas.every(e => Buffer.byteLength(JSON.stringify(e)) <= CONVERSATION_LIMITS.PAGE_MAX_BYTES)).toBe(true);
	} finally {
		projector.dispose();
	}
});

function measureOutputSink(flushEveryChunk = false) {
	let now = 0;
	let timer = 0;
	const timers = new Map<number, { due: number; callback: () => void }>();
	const projector = new ConversationLiveProjector({
		sessionId: "session-1",
		runtimeEpoch: 1,
		reserveMessageId: () => "msg-1",
		clock: {
			nowMs: () => now,
			nowIso: () => new Date(now).toISOString(),
			setTimer(callback, delay) {
				timers.set(++timer, { due: now + delay, callback });
				return timer;
			},
			clearTimer(handle) {
				timers.delete(handle as number);
			},
		},
	});
	let replace = 0,
		append = 0,
		encodedBytes = 0,
		textBytes = 0,
		rendered = "";
	const replacements: number[] = [];
	projector.onEvent(event => {
		if (event.kind !== "conversation.tool.updated") return;
		if (event.updateMode === "replace") {
			replace++;
			replacements.push(now);
			rendered = event.output ?? "";
		} else {
			append++;
			rendered += event.output ?? "";
		}
		encodedBytes += Buffer.byteLength(JSON.stringify(event));
		textBytes += Buffer.byteLength(event.output ?? "");
	});
	const call = { toolCallId: "call-1", toolName: "bash", args: {} };
	const sink = new OutputSink({ headBytes: 20 * 1024 });
	projector.project({ type: "agent_start" });
	projector.project({ type: "message_start", message: assistant([]) });
	projector.project({ type: "tool_execution_start", ...call });
	for (let i = 0; i < 256; i++) {
		const tick = i * 50;
		for (;;) {
			const next = [...timers].filter(([, task]) => task.due <= tick).sort((a, b) => a[1].due - b[1].due)[0];
			if (!next) break;
			timers.delete(next[0]);
			now = next[1].due;
			next[1].callback();
		}
		now = tick;
		sink.push((String(i).padStart(3, "0") + "x".repeat(252) + "\n").repeat(16));
		const text = sink.preview();
		projector.project({
			type: "tool_execution_update",
			...call,
			partialResult: { content: [{ type: "text", text }] },
		});
		if (flushEveryChunk) {
			projector.flush();
			expect(rendered).toBe(text);
		}
	}
	const regular = replace;
	const times = replacements.slice();
	projector.flush();
	const barrier = replace - regular;
	const last = rendered.trimEnd().split("\n").at(-1)?.slice(0, 3);
	expect(rendered).toBe(sink.preview());
	projector.dispose();
	const metrics = {
		regular,
		append,
		barrier,
		encodedBytes,
		textBytes,
		last,
		amplification: textBytes / (1024 * 1024),
	};
	console.log("Bash 50ms", JSON.stringify(metrics));
	return { metrics, times };
}

test("50 ms OutputSink snapshots: <=52 ordinary replacements plus a final barrier", () => {
	const { metrics, times } = measureOutputSink();
	expect(metrics.regular).toBeLessThanOrEqual(52);
	expect(times.slice(1).every((time, i) => time - times[i]! >= 250)).toBe(true);
	expect(metrics.barrier).toBeLessThanOrEqual(1);
	expect(metrics.encodedBytes).toBeLessThan(3 * 1024 * 1024);
	expect(metrics.last).toBe("255");
});

test("explicit barriers deliver every Bash snapshot in order", () => {
	const { metrics } = measureOutputSink(true);
	expect(metrics.last).toBe("255");
	expect(metrics.regular + metrics.append).toBe(256);
	expect(metrics.barrier).toBe(0);
});

for (const state of ["completed", "cancelled", "failed"])
	for (const early of [false, true]) {
		test(`a ${state} frame is final, even with a later running receipt (early=${early})`, () => {
			const { projector, events } = createProjector();
			const id = { messageId: "first", toolCallId: "reuse", toolName: "bash", executionId: "exec-1" };
			const result = (status: string, jobId = "one") => ({
				content: [{ type: "text" as const, text: status }],
				details: { async: { state: status, jobId } },
			});
			try {
				projector.project({ type: "agent_start" });
				projector.project({ ...id, type: "tool_execution_start", args: {} });
				const receipt = () =>
					projector.project({ ...id, type: "tool_execution_end", isError: false, result: result("running") });
				if (!early) receipt();
				projector.project({ ...id, type: "tool_execution_update", args: {}, partialResult: result(state) });
				if (early) receipt();
				projector.project({ ...id, type: "tool_execution_update", args: {}, partialResult: result("running") });
				const second = { ...id, messageId: "second", executionId: "exec-2" };
				projector.project({ ...second, type: "tool_execution_start", args: {} });
				projector.project({
					...second,
					type: "tool_execution_end",
					result: result("running", "two"),
					isError: false,
				});
				const ends = events.filter(event => event.kind === "conversation.tool.completed");
				expect(ends.map(event => event.result.output)).toEqual(
					early ? [state, "running"] : ["running", state, "running"],
				);
				expect(projector.toolResult("session-1", "reuse", "first", "one")?.output).toBe(state);
				expect(projector.toolResult("session-1", "reuse", "second", "two")?.output).toBe("running");
			} finally {
				projector.dispose();
			}
		});
	}

test("metadata-only clear does not change the append baseline and replacement becomes the new baseline", () => {
	const { projector, events } = createProjector();
	const id = { messageId: "message", toolCallId: "build", toolName: "bash", args: {} };
	const send = (details: object, text?: string) =>
		projector.project({
			...id,
			type: "tool_execution_update",
			partialResult: {
				content: text === undefined ? [] : [{ type: "text", text }],
				details,
			},
		});
	try {
		projector.project({ type: "agent_start" });
		projector.project({ ...id, type: "tool_execution_start" });
		send({ changesOmitted: 1 });
		projector.flush();
		send({ workTapeCleared: ["changes"] });
		projector.flush();
		send({ evalHelpers: [{ op: "old", cell: 0 }] }, "progress");
		projector.flush();
		send({ workTapeCleared: ["eval", "program"] });
		send({ waitingPhase: "new" });
		projector.flush();
		send({}, "rewritten");
		projector.flush();
		send({}, "rewritten+new");
		projector.flush();
		const updates = events.filter(e => e.kind === "conversation.tool.updated");
		expect(updates[0]).toMatchObject({ changesOmitted: 1 });
		expect(updates[1]?.workTapeCleared).toEqual(["changes"]);
		expect(updates[3]).toMatchObject({ workTapeCleared: ["program"], waitingPhase: "new" });
		expect(updates.filter(e => e.output !== undefined).map(e => [e.updateMode, e.output])).toEqual([
			["replace", "progress"],
			["replace", "rewritten"],
			["append", "+new"],
		]);
	} finally {
		projector.dispose();
	}
});

test("formal out:// replies keep their first 96 KiB and a terminal empty string clears them", () => {
	const { projector, events } = createProjector();
	const id = { messageId: "message", toolCallId: "answer", toolName: "write", args: { path: "out://answer" } };
	const text = "HEAD" + "x".repeat(96 * 1024 - 4);
	try {
		projector.project({ type: "agent_start" });
		projector.project({ ...id, type: "tool_execution_start" });
		projector.project({ ...id, type: "tool_execution_update", partialResult: { content: [{ type: "text", text }] } });
		projector.project({
			...id,
			type: "tool_execution_end",
			result: { content: [{ type: "text", text: "" }] },
			isError: false,
		});
		const frames = events.filter(e => e.kind === "conversation.tool.updated");
		expect(frames.every(e => e.presentation === "reply")).toBe(true);
		expect(frames.map(e => e.output).join("")).toBe(text);
		expect(events.findLast(e => e.kind === "conversation.tool.completed")?.result.output).toBe("");
	} finally {
		projector.dispose();
	}
});

test("producer gap counts survive committed and rewritten previews without inferring gaps from unmarked prose", () => {
	const { projector, events } = createProjector();
	const id = { messageId: "owner", toolCallId: "cmd", toolName: "bash", args: {} };
	const push = (text: string, truncation: object) => {
		projector.project({
			type: "tool_execution_update",
			...id,
			partialResult: { content: [{ type: "text", text }], details: { meta: { truncation } } },
		});
		projector.flush();
		return events.findLast(e => e.kind === "conversation.tool.updated");
	};
	try {
		projector.project({ type: "agent_start" });
		projector.project({ type: "tool_execution_start", ...id });
		expect(push("head + tail", { direction: "middle", elidedBytes: 1234 })?.outputGap).toEqual({
			mode: "head-tail",
			elidedMiddleBytes: 1234,
		});
		expect(
			push("x".repeat(70 * 1024), { direction: "tail", totalBytes: 71 * 1024, outputBytes: 70 * 1024 })?.outputGap,
		).toEqual({ mode: "tail", elidedHeadBytes: 7 * 1024 });
		expect(push("unknown", { direction: "tail" })?.outputGap).toBeUndefined();
	} finally {
		projector.dispose();
	}
});

test("an old persistence callback cannot evict a later deferred terminal result", async () => {
	const first = Promise.withResolvers<() => boolean>();
	const second = Promise.withResolvers<() => boolean>();
	let attempts = 0;
	const sessionId = "deferred" as SessionId;
	const projections = new DeferredProjectionStore(1024);
	const events: ConversationRuntimeEvent[] = [];
	const projector = new ConversationLiveProjector({
		sessionId,
		runtimeEpoch: 1,
		projections,
		reserveMessageId: () => "own",
		settleProjection: () => (attempts++ === 0 ? first.promise : second.promise),
	});
	projector.onEvent(event => events.push(event));
	const service = new StudioSessionTranscriptService(() => ({
		sessionId,
		runtimeEpoch: 1,
		projections,
		sessionManager: { getSessionId: () => sessionId, getLeafId: () => null, getBranch: () => [] },
	}));
	const id = { toolCallId: "id", toolName: "bash", messageId: "own" };
	const finish = (state: string, text: string) =>
		projector.project({
			...id,
			type: "tool_execution_end",
			result: { content: [{ type: "text", text }], details: { async: { state, jobId: "j" } } },
			isError: false,
		});
	const tick = () => new Promise<void>(resolve => setImmediate(resolve));
	try {
		projector.project({ type: "agent_start" });
		projector.project({ type: "tool_execution_start", ...id, args: {} });
		finish("running", "OLD-" + "o".repeat(820_000));
		await tick();
		finish("completed", "n".repeat(820_000));
		await tick();
		const omission = events.findLast(event => event.kind === "conversation.tool.completed")?.result.omissions?.output;
		if (omission?.state !== "deferred") throw new Error("missing terminal reference");
		const { ref, version } = omission.ref;
		first.resolve(() => true);
		await tick();
		expect(projections.diagnostics).toMatchObject({ spilled: 1, pending: 1 });
		expect(service.readBlock({ sessionId, ref, version, offset: 819_997 }).text).toBe("nnn");
		expect(
			service.readBlock({
				sessionId,
				relocate: { itemId: "own", toolCallId: "id", part: "output" },
				offset: 819_997,
			}).text,
		).toBe("nnn");
		second.resolve(() => true);
		await tick();
		expect(projections.diagnostics.spilled).toBe(0);
	} finally {
		projector.dispose();
	}
});

test("a tool update with 883337 bytes of metadata spends wire bytes before splitting the text", () => {
	const { projector, events } = createProjector();
	const id = { messageId: "owner", toolCallId: "cmd", toolName: "bash", args: {} };
	const text = "行🚀\u0001\n".repeat(64_000);
	try {
		projector.project({ type: "agent_start" });
		projector.project({ type: "tool_execution_start", ...id });
		const details = { workTapeCleared: ["changes"], replies: [""] };
		details.replies[0] = "x".repeat(883_337 - Buffer.byteLength(JSON.stringify(details)));
		projector.project({
			type: "tool_execution_update",
			...id,
			partialResult: { details, content: [{ type: "text", text }] },
		});
		projector.flush();
		const updates = events.filter(event => event.kind === "conversation.tool.updated");
		expect(updates[0]).toMatchObject({ workTapeCleared: ["changes"], metadataTruncated: true });
		expect(updates.every(e => Buffer.byteLength(JSON.stringify(e)) <= 768 * 1024)).toBe(true);
		expect(updates.map(e => e.output).join("")).toBe(text);
	} finally {
		projector.dispose();
	}
});
