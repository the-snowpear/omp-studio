import { describe, expect, test } from "bun:test";
import type { AssistantMessage, UserMessage } from "@oh-my-pi/pi-ai";
import {
	buildGenerationSpeedTelemetry,
	StudioGenerationSpeedCollector,
} from "@oh-my-pi/pi-coding-agent/studio/generation-speed";
import type { GenerationSpeedTrace } from "@oh-my-pi/pi-coding-agent/studio/generated/contracts/telemetry";

function user(timestamp: number): UserMessage {
	return { role: "user", content: "Run the task", timestamp };
}

function assistant(
	timestamp: number,
	output: number,
	timing: { duration?: number; ttft?: number } = {},
): AssistantMessage {
	return {
		role: "assistant",
		timestamp,
		...timing,
		content: [{ type: "text", text: "done" }],
		api: "openai-completions",
		provider: "test",
		model: "test",
		stopReason: "stop",
		usage: {
			input: 100,
			output,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 100 + output,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

function delta(
	collector: StudioGenerationSpeedCollector,
	message: AssistantMessage,
	at: number,
	text = "word",
	type: "text_delta" | "thinking_delta" | "toolcall_delta" = "text_delta",
): void {
	collector.accept(
		{
			type: "message_update",
			message,
			assistantMessageEvent: { type, delta: text, contentIndex: 0, partial: message },
		},
		at,
	);
}

function collector(persist: (trace: GenerationSpeedTrace) => void = () => {}): StudioGenerationSpeedCollector {
	return new StudioGenerationSpeedCollector({ turns: [] }, text => text.length, persist);
}

describe("generation speed telemetry", () => {
	test("one user turn aggregates two final requests, samples visible deltas only, and leaves tool/TTFT gaps", () => {
		const stored: GenerationSpeedTrace[] = [];
		const speed = collector(trace => stored.push(trace));
		speed.accept({ type: "message_start", message: user(1_000), studioEntryId: "u1" }, 1_000);
		const first = assistant(1_100, 120, { duration: 2_000, ttft: 700 });
		first.content.push({ type: "toolCall", id: "t1", name: "read", arguments: {} });
		speed.accept({ type: "message_start", message: first, studioEntryId: "a1" }, 1_100);
		expect(speed.snapshot().latestTurn?.phase).toBe("waiting");
		expect(speed.snapshot().latestTurn?.requests[0].samples).toBeUndefined();
		delta(speed, first, 1_800, "think", "thinking_delta");
		speed.accept({ type: "message_start", message: { ...user(1_900), steering: true, attribution: "user" } }, 1_900);
		delta(speed, first, 2_200, "args", "toolcall_delta");
		expect(speed.snapshot().latestTurn?.outputTokens).toBe(0);
		expect(speed.snapshot().latestTurn?.generationMs).toBeUndefined();
		speed.accept({ type: "message_end", message: first, studioEntryId: "a1" }, 3_100);
		speed.accept({ type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: {} }, 3_200);
		expect(speed.snapshot().latestTurn?.phase).toBe("tool");
		speed.accept(
			{ type: "tool_execution_end", toolCallId: "t1", toolName: "read", result: { content: [] }, isError: false },
			13_200,
		);
		const second = assistant(13_300, 80, { duration: 1_400, ttft: 400 });
		speed.accept({ type: "message_start", message: second, studioEntryId: "a2" }, 13_300);
		expect(speed.snapshot().latestTurn?.outputTokens).toBe(120);
		delta(speed, second, 13_700);
		delta(speed, second, 14_300);
		speed.accept({ type: "message_end", message: second, studioEntryId: "a2" }, 14_700);
		speed.accept({ type: "agent_end", messages: [] }, 14_800);
		const view = speed.snapshot();
		expect(view.turns).toEqual([
			{
				id: "u1",
				startedAt: 1_000,
				completedAt: 14_800,
				outputTokens: 200,
				inputTokens: 200,
				totalTokens: 400,
				generationMs: 2_300,
				ttftMs: 700,
				requestCount: 2,
				toolCallCount: 1,
			},
		]);
		expect(view.latestTurn?.tools).toEqual([{ id: "t1", tool: "read", startedAt: 3_200, completedAt: 13_200 }]);
		expect(view.latestTurn?.requests.map(request => request.samples)).toEqual([
			[
				{ atMs: 700, tps: 10 },
				{ atMs: 1_100, tps: 8 },
			],
			[
				{ atMs: 400, tps: 8 },
				{ atMs: 1_000, tps: 8 },
			],
		]);
		expect(view.latestTurn?.sampleSource).toBe("local-tokenizer");
		expect(view.latestTurn?.phase).toBe("idle");
		expect(stored).toHaveLength(1);
		// The billed count never rescales the observed bucket curve.
		expect(stored[0].requests[0].samples?.[0].tps).toBe(10);
	});

	test("unknown TTFT keeps total usage but suppresses the whole-turn mean; synthetic prompts do not create turns", () => {
		const known = assistant(2_000, 80, { duration: 2_000, ttft: 400 });
		const unknown = assistant(5_000, 300, { duration: 10_000 });
		const view = buildGenerationSpeedTelemetry("s1", [
			user(1_000),
			known,
			{ ...user(4_500), synthetic: true },
			unknown,
			user(20_000),
			assistant(21_000, 90, { duration: 2_000, ttft: 500 }),
		]);
		expect(view.turns).toHaveLength(2);
		expect(view.turns[0]).toMatchObject({ outputTokens: 380, inputTokens: 200, totalTokens: 580, requestCount: 2 });
		expect(view.turns[0].generationMs).toBeUndefined();
		expect(view.turns[1].generationMs).toBe(1_500);
		expect(view.latestTurn?.requests[0].samples).toBeUndefined();
		expect(view.latestTurn?.sampleSource).toBeUndefined();
	});

	test("a user entry persisted before observer attachment is counted once when its start event arrives", () => {
		const stored: GenerationSpeedTrace[] = [];
		const initial = buildGenerationSpeedTelemetry("session", [user(1_000)]);
		const speed = new StudioGenerationSpeedCollector(
			initial,
			text => text.length,
			trace => stored.push(trace),
		);
		speed.accept({ type: "message_start", message: user(1_000), studioEntryId: "durable-user" }, 1_000);
		const response = assistant(1_100, 120, { duration: 2_000, ttft: 500 });
		speed.accept({ type: "message_start", message: response }, 1_100);
		delta(speed, response, 1_600);
		speed.accept({ type: "message_end", message: response }, 3_100);
		speed.accept({ type: "agent_end", messages: [] }, 3_200);
		expect(speed.snapshot().turns).toHaveLength(1);
		expect(speed.snapshot().turns[0]).toMatchObject({ id: "durable-user", outputTokens: 120, requestCount: 1 });
		expect(stored).toHaveLength(1);
	});

	test("parallel background tools keep their intervals without masking an actively generating request", () => {
		const speed = collector();
		speed.accept({ type: "message_start", message: user(1_000) }, 1_000);
		const response = assistant(1_100, 120, { duration: 2_000, ttft: 500 });
		speed.accept({ type: "message_start", message: response }, 1_100);
		delta(speed, response, 1_600);
		for (const id of ["background-1", "background-2"]) {
			speed.accept({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: {} }, 1_700);
			expect(speed.snapshot().latestTurn?.phase).toBe("generating");
		}
		speed.accept(
			{
				type: "tool_execution_end",
				toolCallId: "background-1",
				toolName: "bash",
				result: { content: [] },
				isError: false,
			},
			1_800,
		);
		expect(speed.snapshot().latestTurn?.phase).toBe("generating");
		expect(speed.snapshot().latestTurn?.tools[0].completedAt).toBe(1_800);
		speed.accept({ type: "message_end", message: response }, 3_100);
		expect(speed.snapshot().latestTurn?.phase).toBe("tool");
		expect(speed.snapshot().latestTurn?.tools[1].completedAt).toBeUndefined();
	});

	test("long streams stay bounded and restarting or observing another session never shares a live bucket", () => {
		const first = collector();
		const other = collector();
		first.accept({ type: "message_start", message: user(1_000), studioEntryId: "user-a" }, 1_000);
		const response = assistant(2_000, 50_000, { duration: 600_000, ttft: 500 });
		first.accept({ type: "message_start", message: response }, 2_000);
		for (let index = 1; index <= 1_000; index++) delta(first, response, 2_000 + index * 500);
		first.accept({ type: "message_end", message: response }, 602_000);
		first.accept({ type: "agent_end", messages: [] }, 602_100);
		const saved = first.snapshot();
		expect(saved.latestTurn?.requests[0].samples).toHaveLength(256);
		expect(saved.latestTurn?.samplesTruncated).toBe(true);
		expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(40 * 1024);
		expect(other.snapshot().turns).toEqual([]);
		const restored = new StudioGenerationSpeedCollector(
			saved,
			text => text.length,
			() => {},
		);
		expect(restored.snapshot()).toEqual(saved);
		other.accept({ type: "message_start", message: user(700_000), studioEntryId: "user-b" }, 700_000);
		other.accept({ type: "message_start", message: assistant(700_100, 100) }, 700_100);
		expect(other.snapshot().latestTurn?.requests[0].samples).toBeUndefined();
		expect(restored.snapshot()).toEqual(saved);
	});
});
