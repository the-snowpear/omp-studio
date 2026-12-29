import { describe, expect, spyOn, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import type { StudioAgentSessionEvent } from "@oh-my-pi/pi-coding-agent/thread/session-publisher";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { trackDownload } from "@oh-my-pi/pi-coding-agent/downloads/activity";
import type { StudioEventEnvelope } from "@oh-my-pi/pi-coding-agent/studio/bridge-protocol";
import type { ConversationRuntimeEvent } from "@oh-my-pi/pi-coding-agent/studio/conversation-protocol";
import { GENERATION_SPEED_ENTRY } from "@oh-my-pi/pi-coding-agent/studio/generation-speed";
import {
	buildStudioSessionTelemetry,
	type StudioTelemetrySessionPort,
} from "@oh-my-pi/pi-coding-agent/studio/session-telemetry";
import { StudioStateProjector } from "@oh-my-pi/pi-coding-agent/studio/state-projector";
import type { StudioHostRuntime } from "@oh-my-pi/pi-coding-agent/studio/studio-host-mode";
import { TempDir } from "@oh-my-pi/pi-utils";

const wait = (milliseconds: number): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve, milliseconds);
	});

function assistant(timestamp: number, output = 0): AssistantMessage {
	return {
		role: "assistant",
		timestamp,
		content: [],
		api: "openai-completions",
		model: "test",
		provider: "test",
		stopReason: "stop",
		duration: 2_000,
		ttft: 500,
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

function runtimeFixture(
	options: {
		readonly contextAvailable?: boolean;
		readonly negativeUsage?: boolean;
		readonly usedTokens?: () => number;
		readonly manager?: SessionManager;
	} = {},
): {
	readonly runtime: StudioHostRuntime;
	emitConversation(event: ConversationRuntimeEvent): void;
	emitSession(event: StudioAgentSessionEvent): void;
	changeSession(sessionId: string): void;
} {
	let conversationListener: ((event: ConversationRuntimeEvent) => void) | undefined;
	let sessionListener: ((event: StudioAgentSessionEvent) => void) | undefined;
	let sessionChange: (() => void) | undefined;
	const negative = options.negativeUsage === true;
	const runtime = {
		runtimeId: "runtime-telemetry",
		runtimeEpoch: 3,
		sessionId: options.manager?.getSessionId() ?? "session-telemetry",
		get sessionManager() {
			return runtime.session.sessionManager ?? {};
		},
		session: {
			sessionManager: options.manager,
			subscribe: (listener: (event: StudioAgentSessionEvent) => void) => {
				sessionListener = listener;
				return () => {
					sessionListener = undefined;
				};
			},
			registerSessionChangeCallback: (listener: () => void) => {
				sessionChange = listener;
				return () => {
					sessionChange = undefined;
				};
			},
			isStreaming: false,
			isCompacting: false,
			queuedMessageCount: 0,
			getAgentId: () => "Main",
			getSessionStats: () => ({
				tokens: {
					input: negative ? -1 : 11,
					output: negative ? -2 : 7,
					reasoning: negative ? -3 : 3,
					cacheRead: negative ? -4 : 5,
					cacheWrite: negative ? -5 : 2,
					total: negative ? -6 : 28,
				},
				cost: negative ? -7 : 0.25,
			}),
			getContextBreakdown: () =>
				options.contextAvailable === true
					? {
							contextWindow: 100,
							usedTokens: options.usedTokens === undefined ? 25 : options.usedTokens(),
							anchored: true,
							systemPromptTokens: 4,
							systemContextTokens: 3,
							systemToolsTokens: 2,
							skillsTokens: 1,
							messagesTokens: 15,
						}
					: undefined,
			messages: [
				{
					role: "assistant",
					stopReason: "stop",
					timestamp: "2026-08-16T00:00:00.000Z",
					usage: {
						input: negative ? -1 : 4,
						output: negative ? -1 : 3,
						reasoningTokens: negative ? -1 : 2,
						cacheRead: negative ? -1 : 1,
						cacheWrite: negative ? -1 : 1,
						totalTokens: negative ? -1 : 11,
						cost: { total: negative ? -1 : 0.1 },
					},
				},
			],
		},
		services: {
			pause: { state: () => ({ paused: false, pauseEpoch: 0 }), onChange: () => () => {} },
			loop: { state: () => undefined, onChange: () => () => {} },
			live: { state: () => ({ status: "off" }), onChange: () => () => {} },
			modes: { state: () => ({}), onChange: () => () => {} },
			commands: { manifestHash: () => "sha256:commands" },
			agents: { list: () => [], onChange: () => () => {} },
			jobs: { list: () => [] },
			conversation: {
				onEvent: (listener: (event: ConversationRuntimeEvent) => void) => {
					conversationListener = listener;
					return () => {
						if (conversationListener === listener) conversationListener = undefined;
					};
				},
			},
		},
	} as unknown as StudioHostRuntime;
	return {
		runtime,
		emitConversation(event) {
			conversationListener?.(event);
		},
		emitSession(event) {
			sessionListener?.(event);
		},
		changeSession(sessionId) {
			Reflect.set(runtime, "sessionId", sessionId);
			sessionChange?.();
		},
	};
}

describe("studio session telemetry", () => {
	test("hint compression follows structural activity categories, not localized labels", () => {
		const projector = new StudioStateProjector(runtimeFixture().runtime);
		const unrelated = trackDownload("Optimizing skills", { unit: "steps" });
		const skills = trackDownload("正在优化技能", { unit: "steps", category: "skills" });
		const mcp = trackDownload("MCP-Hinweise optimieren", { unit: "steps", category: "mcp" });
		try {
			expect(projector.snapshot().hintCompression).toEqual({ skills: 1, mcp: 1 });
			skills.done();
			expect(projector.snapshot().hintCompression).toEqual({ skills: 0, mcp: 1 });
			mcp.fail(new Error("connection reset"));
			expect(projector.snapshot().hintCompression).toBeUndefined();
		} finally {
			unrelated.done();
			skills.done();
			mcp.done();
			projector.dispose();
		}
	});

	test("snapshot clamps usage and marks an unknown context window", () => {
		const fixture = runtimeFixture({ negativeUsage: true });
		const projector = new StudioStateProjector(fixture.runtime);
		const telemetry = projector.snapshot().telemetry;
		expect(telemetry?.sessionId).toBe("session-telemetry");
		expect(telemetry?.tokens).toEqual({
			input: 0,
			output: 0,
			reasoning: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0,
			cost: 0,
		});
		expect(telemetry?.lastCompletedTurn).toMatchObject({ total: 0, cost: 0 });
		expect(telemetry?.context).toBeNull();
		expect(telemetry?.unavailableReason).toBe("model_context_unknown");
		projector.dispose();
	});

	test("delta bursts schedule nothing, other bursts coalesce, completion emits immediately, and dispose clears a timer", async () => {
		const fixture = runtimeFixture({ contextAvailable: true });
		const projector = new StudioStateProjector(fixture.runtime);
		const events: StudioEventEnvelope[] = [];
		projector.onEvent(event => events.push(event));
		const telemetryEvents = () => events.filter(event => event.event.kind === "session.telemetry.changed");
		// Telemetry only tracks the main session, so these must carry its id.
		const delta = {
			kind: "conversation.message.delta",
			sessionId: "session-telemetry",
		} as ConversationRuntimeEvent;
		fixture.emitConversation(delta);
		fixture.emitConversation(delta);
		fixture.emitConversation(delta);
		// A pure text delta cannot move any telemetry number, so it must not even
		// schedule a rebuild: the whole debounce window passes with nothing emitted.
		await wait(320);
		expect(telemetryEvents()).toHaveLength(0);
		const toolCompleted = {
			kind: "conversation.tool.completed",
			sessionId: "session-telemetry",
		} as ConversationRuntimeEvent;
		fixture.emitConversation(toolCompleted);
		fixture.emitConversation(toolCompleted);
		fixture.emitConversation(toolCompleted);
		expect(telemetryEvents()).toHaveLength(0);
		await wait(320);
		expect(telemetryEvents()).toHaveLength(1);
		fixture.emitSession({ type: "agent_end", messages: [] });
		fixture.emitConversation({
			kind: "conversation.turn.completed",
			sessionId: "session-telemetry",
		} as ConversationRuntimeEvent);
		expect(telemetryEvents()).toHaveLength(2);
		const latest = telemetryEvents().at(-1)?.event;
		expect(latest?.kind === "session.telemetry.changed" ? latest.telemetry.context?.percent : undefined).toBe(25);
		fixture.emitConversation(toolCompleted);
		projector.dispose();
		await wait(320);
		expect(telemetryEvents()).toHaveLength(2);
	});

	test("after worker revival the next turn keeps the reply that generation speed was recorded for", async () => {
		using dir = TempDir.createSync("@studio-speed-revival-");
		const original = SessionManager.create(dir.path(), dir.path());
		original.appendMessage({ role: "user", timestamp: 1_000, content: "first" });
		original.appendMessage(assistant(1_100, 100));
		const fixture = runtimeFixture({ manager: original });
		const projector = new StudioStateProjector(fixture.runtime);
		const file = original.getSessionFile()!;
		const reopen = () => SessionManager.open(file, dir.path(), undefined, { suppressBreadcrumb: true });
		await original.close();
		const revived = await reopen();
		try {
			Reflect.set(fixture.runtime.session, "sessionManager", revived);
			const prompt = { role: "user" as const, timestamp: 5_000, content: "second" };
			const reply = assistant(5_100, 200);
			const promptId = revived.appendMessage(prompt);
			fixture.emitSession({ type: "message_start", message: prompt, studioEntryId: promptId });
			fixture.emitSession({ type: "message_start", message: reply });
			const replyId = revived.appendMessage(reply);
			fixture.emitSession({ type: "message_end", message: reply, studioEntryId: replyId });
			fixture.emitSession({ type: "agent_end", messages: [] });
			expect(revived.getBranch().at(-1)).toMatchObject({
				customType: GENERATION_SPEED_ENTRY,
				parentId: replyId,
			});
		} finally {
			projector.dispose();
			await revived.close();
		}
		const next = await reopen();
		try {
			next.appendMessage({ role: "user", timestamp: 9_000, content: "third" });
			expect(next.buildSessionContext().messages.map(message => message.timestamp)).toEqual([
				1_000, 1_100, 5_000, 5_100, 9_000,
			]);
		} finally {
			await next.close();
		}
	});

	test("returning to an earlier branch replaces the projected speed history without retaining later turns", () => {
		const manager = SessionManager.inMemory();
		manager.appendMessage({ role: "user", timestamp: 1_000, content: "first" });
		const firstReplyId = manager.appendMessage(assistant(1_100, 100));
		manager.appendMessage({ role: "user", timestamp: 5_000, content: "second" });
		manager.appendMessage(assistant(5_100, 200));
		const projector = new StudioStateProjector(runtimeFixture({ manager }).runtime);
		try {
			expect(projector.snapshot().telemetry?.generationSpeed?.turns).toHaveLength(2);
			manager.branch(firstReplyId);
			projector.refreshTelemetry();
			const speed = projector.snapshot().telemetry?.generationSpeed;
			expect(speed?.turns).toHaveLength(1);
			expect(speed?.latestTurn).toMatchObject({ startedAt: 1_000, outputTokens: 100 });
		} finally {
			projector.dispose();
		}
	});

	test("native deltas publish sampled active speed at 500ms without rebuilding context and a session switch drops the old trace", () => {
		let now = 1_000;
		const clock = spyOn(Date, "now").mockImplementation(() => now);
		const fixture = runtimeFixture();
		const stats = spyOn(fixture.runtime.session, "getSessionStats");
		const projector = new StudioStateProjector(fixture.runtime);
		const events: StudioEventEnvelope[] = [];
		projector.onEvent(event => events.push(event));
		try {
			fixture.emitSession({
				type: "message_start",
				message: { role: "user", timestamp: now, content: "hello" },
				studioEntryId: "user-live",
			});
			now = 1_100;
			const message = assistant(now);
			fixture.emitSession({ type: "message_start", message, studioEntryId: "request-live" });
			const baseline = stats.mock.calls.length;
			const sendDelta = () =>
				fixture.emitSession({
					type: "message_update",
					message,
					assistantMessageEvent: {
						type: "toolcall_delta",
						contentIndex: 0,
						delta: "hello world",
						partial: message,
					},
				});
			now = 1_600;
			sendDelta();
			now = 1_700;
			sendDelta();
			now = 2_100;
			sendDelta();
			const emitted = events.filter(event => event.event.kind === "session.telemetry.changed");
			expect(emitted).toHaveLength(2);
			expect(stats.mock.calls).toHaveLength(baseline);
			const speed = projector.snapshot().telemetry?.generationSpeed;
			expect(speed?.latestTurn?.phase).toBe("generating");
			expect(speed?.latestTurn?.requests[0].samples).toHaveLength(1);
			expect(speed?.latestTurn?.requests[0].samples?.[0].atMs).toBe(600);
			expect(speed?.latestTurn?.outputTokens).toBe(0);
			expect(speed?.latestTurn?.generationMs).toBeUndefined();
			fixture.emitSession({ type: "message_end", message });
			const beforeCompletion = stats.mock.calls.length;
			fixture.emitSession({ type: "agent_end", messages: [] });
			expect(stats.mock.calls).toHaveLength(beforeCompletion + 1);
			expect(projector.snapshot().telemetry?.generationSpeed?.latestTurn?.phase).toBe("idle");
			fixture.changeSession("other-session");
			expect(projector.snapshot().telemetry?.sessionId).toBe("other-session");
			expect(projector.snapshot().telemetry?.generationSpeed?.turns).toEqual([]);
			expect(projector.snapshot().telemetry?.generationSpeed?.latestTurn).toBeUndefined();
		} finally {
			projector.dispose();
			stats.mockRestore();
			clock.mockRestore();
		}
	});

	test("refreshTelemetry recomputes immediately after an out-of-band context mutation", () => {
		let usedTokens = 80;
		const fixture = runtimeFixture({ contextAvailable: true, usedTokens: () => usedTokens });
		const projector = new StudioStateProjector(fixture.runtime);
		expect(projector.snapshot().telemetry?.context?.percent).toBe(80);
		// A manual compact commits without any AgentSessionEvent, so no
		// conversation event recomputes the cached snapshot.
		usedTokens = 20;
		expect(projector.snapshot().telemetry?.context?.percent).toBe(80);
		const events: StudioEventEnvelope[] = [];
		projector.onEvent(event => events.push(event));
		projector.refreshTelemetry();
		const emitted = events.filter(event => event.event.kind === "session.telemetry.changed");
		expect(emitted).toHaveLength(1);
		const telemetry = emitted[0]!.event;
		expect(telemetry.kind === "session.telemetry.changed" ? telemetry.telemetry.context?.percent : undefined).toBe(
			20,
		);
		expect(projector.snapshot().telemetry?.context?.percent).toBe(20);
		projector.dispose();
	});

	test("live projector and the shared builder produce identical telemetry for the same session port", () => {
		const fixture = runtimeFixture({ contextAvailable: true });
		const projector = new StudioStateProjector(fixture.runtime);
		const live = projector.snapshot().telemetry;
		if (live === undefined) throw new Error("expected live telemetry snapshot");
		const port = fixture.runtime.session as unknown as StudioTelemetrySessionPort;
		const recomputed = buildStudioSessionTelemetry({
			sessionId: "session-telemetry",
			session: port,
			capturedAt: live.capturedAt,
		});
		expect(recomputed).toEqual(live);
		projector.dispose();
	});

	test("native occupancy wins over billing and local weights only while a valid server anchor exists", () => {
		const reply = assistant(1_000, 12);
		Object.assign(reply.usage, { contextTokens: 30, server: { webSearch: 2, webFetch: 1 } });
		const session = {
			getSessionStats: () => ({
				tokens: { input: 100, output: 12, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 112 },
				cost: 0,
			}),
			getContextBreakdown: () => ({
				contextWindow: 100,
				anchored: true,
				usedTokens: 90,
				systemPromptTokens: 5,
				systemContextTokens: 1,
				instructionFilesTokens: 4,
				systemToolsTokens: 0,
				skillsTokens: 0,
				messagesTokens: 80,
			}),
			model: { toolSchemasInContext: false },
			messages: [reply],
			getServerManagedOccupancy: () =>
				reply.usage.contextTokensSource === "estimate" ? undefined : { tokens: 35, anchorMessage: reply },
		};
		const sample = () => buildStudioSessionTelemetry({ session, sessionId: "s", capturedAt: "now" });
		const live = sample();
		expect(live.context).toMatchObject({
			usedTokens: 35,
			percent: 35,
			contextTokensSource: "server",
			serverContextTokens: 30,
			instructionFilesTokens: 4,
			toolSchemasInContext: false,
		});
		expect(live.lastCompletedTurn).toMatchObject({
			contextTokens: 30,
			contextTokensSource: "server",
			server: { webSearch: 2, webFetch: 1 },
		});
		expect(live.tokens.total).toBe(112);
		reply.usage.contextTokensSource = "estimate";
		expect(sample().context).toMatchObject({ usedTokens: 90, contextTokensSource: "estimate" });
		expect(sample().lastCompletedTurn?.contextTokensSource).toBe("estimate");
	});

	test("the shared builder clamps non-finite usage to zero", () => {
		const telemetry = buildStudioSessionTelemetry({
			sessionId: "session-nan",
			capturedAt: "2026-08-16T00:00:00.000Z",
			session: {
				getSessionStats: () => ({
					tokens: {
						input: Number.NaN,
						output: Number.POSITIVE_INFINITY,
						reasoning: -1,
						cacheRead: 0,
						cacheWrite: 0,
						total: Number.NaN,
					},
					cost: Number.POSITIVE_INFINITY,
				}),
				getContextBreakdown: () => ({
					contextWindow: 200,
					anchored: false,
					usedTokens: Number.NaN,
					systemPromptTokens: 1.5,
					systemContextTokens: Number.POSITIVE_INFINITY,
					systemToolsTokens: 2,
					skillsTokens: 0,
					messagesTokens: 3,
				}),
				messages: [],
			},
		});
		expect(telemetry.tokens).toEqual({
			input: 0,
			output: 0,
			reasoning: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0,
			cost: 0,
		});
		expect(telemetry.context).toEqual({
			contextWindow: 200,
			usedTokens: 0,
			percent: 0,
			anchored: false,
			contextTokensSource: "estimate",
			instructionFilesTokens: 0,
			systemPromptTokens: 1,
			systemContextTokens: 0,
			systemToolsTokens: 2,
			skillsTokens: 0,
			messagesTokens: 3,
		});
		expect(telemetry.lastCompletedTurn).toBeUndefined();
	});

	test("aborted and error assistant turns never become lastCompletedTurn", () => {
		const usage = {
			input: 1,
			output: 2,
			reasoningTokens: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 3,
			cost: { total: 0.5 },
		};
		const telemetry = buildStudioSessionTelemetry({
			sessionId: "session-turns",
			capturedAt: "2026-08-16T00:00:00.000Z",
			session: {
				getSessionStats: () => ({
					tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					cost: 0,
				}),
				getContextBreakdown: () => undefined,
				messages: [
					{ role: "assistant", stopReason: "aborted", timestamp: 1, usage },
					{ role: "assistant", stopReason: "error", timestamp: 2, usage },
					{
						role: "assistant",
						stopReason: "stop",
						timestamp: 3,
						usage,
					},
				],
			},
		});
		expect(telemetry.lastCompletedTurn?.completedAt).toBe(new Date(3).toISOString());
		expect(telemetry.lastCompletedTurn?.total).toBe(3);
	});

	test("lastCompletedTurn derives TPS from the measured request duration only", () => {
		const baseUsage = {
			input: 100,
			output: 450,
			reasoningTokens: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 550,
			cost: { total: 0.01 },
		};
		const build = (message: Record<string, unknown>) =>
			buildStudioSessionTelemetry({
				sessionId: "session-tps",
				capturedAt: "2026-08-16T00:00:00.000Z",
				session: {
					getSessionStats: () => ({
						tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						cost: 0,
					}),
					getContextBreakdown: () => undefined,
					messages: [{ role: "assistant", stopReason: "stop", timestamp: 1, usage: baseUsage, ...message }],
				},
			});
		const measured = build({ duration: 10_000 });
		expect(measured.lastCompletedTurn?.durationMs).toBe(10_000);
		expect(measured.lastCompletedTurn?.tps).toBe(45);
		const unmeasured = build({});
		expect(unmeasured.lastCompletedTurn?.durationMs).toBeUndefined();
		expect(unmeasured.lastCompletedTurn?.tps).toBeUndefined();
		const bogus = build({ duration: Number.NaN });
		expect(bogus.lastCompletedTurn?.durationMs).toBeUndefined();
		expect(bogus.lastCompletedTurn?.tps).toBeUndefined();
		const tooShort = build({ duration: 50 });
		expect(tooShort.lastCompletedTurn?.durationMs).toBeUndefined();
		expect(tooShort.lastCompletedTurn?.tps).toBeUndefined();
		const zeroOutput = build({ duration: 5_000, usage: { ...baseUsage, output: 0 } });
		expect(zeroOutput.lastCompletedTurn?.durationMs).toBe(5_000);
		expect(zeroOutput.lastCompletedTurn?.tps).toBeUndefined();
	});
});
