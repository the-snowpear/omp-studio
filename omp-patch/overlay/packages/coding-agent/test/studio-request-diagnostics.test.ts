import { expect, it, spyOn } from "bun:test";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { getLogPath } from "@oh-my-pi/pi-utils";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { Settings } from "../src/config/settings";
import { AgentRegistry } from "../src/registry/agent-registry";
import type { AgentSession } from "../src/session/agent-session";
import { RequestTrace } from "../src/session/request-trace";
import { StudioProcessDiagnosticsService } from "../src/studio/services/process-diagnostics-service";
import { requestStall } from "../src/studio/services/request-diagnostics-service";
import { StudioRuntimeViews } from "../src/studio/services/runtime-view-service";
import type { StudioLiveAudioService } from "../src/studio/services/live-audio-service";
import type { LiveRequestDiagnostics } from "../src/studio/generated/contracts/process-diagnostics";
import { emptyMirrorState, RemoteAgentSession, SessionHostClient } from "../src/thread/remote-agent-session";
import { SESSION_HOST_SERVE, type SessionPublisher } from "../src/thread/session-publisher";
import { StudioStateProjector } from "../src/studio/state-projector";
import type { StudioHostRuntime } from "../src/studio/studio-host-mode";
import { assistantMessage, sonnet, useSessionHarness } from "./helpers/agent-session-9";

const h = useSessionHarness();
const model = sonnet();
function frame(event: string, tokens: number) {
	const data = JSON.stringify({ type: event, usage: { output_tokens: tokens }, text: "private payload" });
	return { event, data, raw: ["event: " + event, "data: " + data] };
}
function begin(session: AgentSession) {
	const buffer = session.rawSseDebugBuffer;
	return session.requests.begin(model).instrument({
		onResponse: response => buffer.recordResponse(response, model),
		onSseEvent: event => buffer.recordEvent(event, model),
	});
}
function panel(session: AgentSession) {
	const views = new StudioRuntimeViews(session, {} as StudioLiveAudioService);
	return (mode: "request" | "raw-sse" | "logs", agentId?: string, cursor?: number) =>
		views.execute({
			kind: "diagnostics.request.read",
			sessionId: session.sessionId,
			agentId,
			mode,
			cursor,
		}) as Promise<LiveRequestDiagnostics>;
}

it("reads, pages and restarts only the selected agent even without provider IDs", async () => {
	const main = h.create({ agentId: "Main" }).session;
	const child = h.create({ agentId: "child" }).session;
	const foreign = h.create({ agentId: "other" }).session;
	const registry = AgentRegistry.global();
	// Exercise the actual mirror and worker handlers. The child mirror's raw buffer has no subscribers.
	const { sessionStats, effectiveExtensionRoots, hasPendingWake, ...state } = emptyMirrorState();
	const worker = new RemoteAgentSession({
		key: "worker:child",
		home: "worker:child" as never,
		agentId: "child",
		messages: [],
		state: {
			...state,
			sessionId: child.sessionId,
			pendingWake: hasPendingWake,
			ownSessionStats: sessionStats,
			extensionRoots: effectiveExtensionRoots,
		},
		host: new SessionHostClient({
			id: 0,
			call: (async (kind: "observeRequest" | "restartObservedRequest", slug?: string, cursor?: number) => {
				const publisher = { session: child } as SessionPublisher;
				return kind === "observeRequest"
					? SESSION_HOST_SERVE.observeRequest(publisher, slug, cursor)
					: SESSION_HOST_SERVE.restartObservedRequest(publisher, slug);
			}) as never,
			callSync: () => {
				throw new Error("Unexpected sync RPC");
			},
			notify: () => {},
		}),
	});
	const refs = [
		registry.register({ id: "Main", displayName: "Main", kind: "main", session: main }),
		registry.register({ id: "child", displayName: "Child", kind: "sub", parentId: "Main", session: worker }),
		registry.register({ id: "other", displayName: "Other", kind: "main", session: foreign }),
	];
	try {
		const mainHooks = begin(main),
			childHooks = begin(child);
		mainHooks.onSseEvent?.(frame("content_block_delta", 99));
		await childHooks.onResponse?.({
			status: 200,
			headers: { authorization: "private key", "content-type": "text/event-stream" },
		});
		for (let i = 0; i < 102; i++) childHooks.onSseEvent?.(frame("message_delta", 7));
		const side = RequestTrace.forModel(model).instrument({
			onSseEvent: row => child.rawSseDebugBuffer.recordEvent(row, model),
		});
		side.onSseEvent?.(frame("content_block_delta", 77));
		const read = panel(main);
		const one = await read("raw-sse", "child");
		expect(one).toMatchObject({
			phase: "streaming",
			eventCount: 102,
			truncated: true,
			responseHeaders: { "content-type": "text/event-stream" },
		});
		expect(JSON.stringify(one)).not.toMatch(
			/private|authorization|content_block_delta|output_tokens[^0-9]+(?:77|99)/,
		);
		const two = await read("raw-sse", "child", one.nextCursor);
		expect(two.rawSseLines).toHaveLength(6);
		expect(two.truncated).toBe(false);
		expect(await read("request", "other").catch(error => error.code)).toBe("CAPABILITY_UNAVAILABLE");
		const process = new StudioProcessDiagnosticsService(main);
		const abort = { kind: "diagnostics.request.abortAndRetry", sessionId: main.sessionId, agentId: "child" } as const;
		expect(await process.execute(abort)).toEqual({ retried: true });
		expect(childHooks.stallSignal?.aborted).toBe(true);
		expect(mainHooks.stallSignal?.aborted).toBe(false);
		expect(await process.execute(abort).catch(error => error.code)).toBe("COMMAND_BLOCKED");
		child.requests.finish(assistantMessage(model, [], { stopReason: "aborted", ttft: 123 }));
		expect(await read("request", "child")).toMatchObject({ phase: "aborted", ttftMs: 123 });
		expect(await process.execute(abort).catch(error => error.code)).toBe("COMMAND_BLOCKED");

		const log = getLogPath();
		await mkdir(dirname(log), { recursive: true });
		const line = (sessionId: string, message: string) =>
			JSON.stringify({ sessionId, level: "warn", timestamp: new Date().toISOString(), message });
		await appendFile(
			log,
			[
				line(main.sessionId, "request private-user"),
				line(child.sessionId, "retry secret-token"),
				line(foreign.sessionId, "timeout private-other"),
			].join("\n") + "\n",
		);
		const logs = await read("logs", "child");
		expect(logs.logLines?.some(row => row.endsWith("[warn] retry"))).toBe(true);
		expect(JSON.stringify(logs.logLines)).not.toMatch(/private|secret-token|timeout|\[warn\] request/);
		expect((await read("logs", "child", logs.nextCursor)).logLines).toEqual([]);
	} finally {
		for (const ref of refs.reverse()) registry.unregister(ref.id);
		worker.close("done");
	}
});

it("drops the former request when a live main session adopts another conversation", async () => {
	const { session } = h.create({ agentId: "Main" });
	const prev = session.sessionManager.getSessionId();
	const view = new StudioRuntimeViews(session, {} as StudioLiveAudioService);
	const hooks = begin(session);
	hooks.onSseEvent?.(frame("message_delta", 37));
	session.requests.finish(assistantMessage(model, []));
	await session.newSession();
	const current = session.sessionManager.getSessionId();
	expect(current).not.toBe(prev);
	expect(await view.execute({ kind: "diagnostics.request.read", sessionId: current, mode: "raw-sse" })).toMatchObject({
		phase: "idle",
		rawSseLines: [],
	});
	expect(await view.execute({ kind: "diagnostics.request.read", sessionId: prev }).catch(error => error.code)).toBe(
		"COMMAND_BLOCKED",
	);
});

it("tracks the real Advisor loop independently of its parent, including shared-buffer raw frames", async () => {
	const settings = Settings.isolated({ "compaction.enabled": false });
	settings.setModelRole("advisor", model.provider + "/" + model.id);
	const started = Promise.withResolvers<AbortSignal | undefined>();
	const release = Promise.withResolvers<void>();
	const done = createMockModel({ handler: { content: ["advisor done"] } });
	const { session } = h.create({
		agentId: "Main",
		settings,
		advisorStreamFn: async (selected, context, options) => {
			await options?.onResponse?.({ status: 200, headers: { "content-type": "text/event-stream" } }, selected);
			options?.onSseEvent?.(frame("message_start", 5), selected);
			started.resolve(options?.stallSignal);
			await release.promise;
			return done.stream(selected, context, options);
		},
	});
	expect(session.setAdvisorEnabled(true)).toBe(true);
	const mainHooks = begin(session);
	mainHooks.onSseEvent?.(frame("content_block_delta", 99));
	const run = session.getAdvisorAgent()!.prompt("review this local fixture");
	try {
		const stalled = await started.promise;
		const read = panel(session);
		const advisor = await read("raw-sse", "Main/advisor");
		expect(advisor).toMatchObject({ phase: "streaming", eventCount: 1 });
		expect(advisor.rawSseLines?.join(" ")).toContain("message_start");
		expect(advisor.rawSseLines?.join(" ")).not.toMatch(/content_block_delta|private/);
		expect((await read("raw-sse")).rawSseLines?.join(" ")).not.toContain("message_start");
		const process = new StudioProcessDiagnosticsService(session);
		expect(
			await process.execute({
				kind: "diagnostics.request.abortAndRetry",
				sessionId: session.sessionId,
				agentId: "Main/advisor",
			}),
		).toEqual({ retried: true });
		expect(stalled?.aborted).toBe(true);
		expect(mainHooks.stallSignal?.aborted).toBe(false);
	} finally {
		release.resolve();
		await run;
	}
	expect(await panel(session)("request", "Main/advisor")).toMatchObject({ phase: "completed" });
});

it("pushes a snapshot on the 20-second deadline without a token, and clears it after completion", async () => {
	const { session } = h.create({ agentId: "Main" });
	const traced = session.requests.begin(model),
		hooks = traced.instrument({});
	hooks.onSseEvent?.({ event: "ping", data: "", raw: [": keepalive"] });
	const now = Date.now();
	expect(requestStall(traced, "Main", traced.startedAt + 19_999)).toBeUndefined();
	expect(requestStall(traced, "Main", traced.startedAt + 20_000)).toMatchObject({
		phase: "waiting-response",
		keepaliveCount: 1,
		eventCount: 0,
	});
	hooks.onProviderRetry?.({
		at: now,
		attempt: 3,
		status: 529,
		delayMs: 60_000,
		reason: "overloaded private response",
	});
	expect(requestStall(traced, "Main", now + 20_000)).toMatchObject({
		phase: "retrying",
		retry: { attempt: 3, status: 529, nextRetryAt: now + 60_000, message: "overloaded" },
	});
	const ticks = { onChange: () => () => {} };
	const runtime = {
		runtimeId: "test",
		runtimeEpoch: 1,
		sessionId: session.sessionId,
		session,
		sessionManager: session.sessionManager,
		services: {
			pause: { ...ticks, state: () => ({ paused: false, pauseEpoch: 0 }) },
			loop: { ...ticks, state: () => undefined },
			live: { ...ticks, state: () => ({ status: "off" }) },
			modes: { ...ticks, state: () => ({}) },
			agents: { ...ticks, list: () => [] },
			jobs: { list: () => [] },
		},
	} as unknown as StudioHostRuntime;
	const clock = spyOn(Date, "now").mockImplementation(() => new Date().getTime() + 19_950);
	const projector = new StudioStateProjector(runtime);
	try {
		const appeared = Promise.withResolvers<void>(),
			cleared = Promise.withResolvers<void>();
		projector.onEvent(({ event }) => {
			if (event.kind === "state.changed") {
				if (event.snapshot.requestStall?.phase === "retrying") appeared.resolve();
				else if (!event.snapshot.requestStall) cleared.resolve();
			}
		});
		await appeared.promise;
		session.requests.finish(assistantMessage(model, []));
		await cleared.promise;
		expect(projector.snapshot().requestStall).toBeUndefined();
	} finally {
		projector.dispose();
		clock.mockRestore();
	}
});
