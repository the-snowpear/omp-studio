import { describe, expect, test } from "bun:test";
import { getBundledModels } from "@oh-my-pi/pi-catalog/models";
import { TempDir } from "@oh-my-pi/pi-utils";
import { USER_INTERRUPT_LABEL } from "../src/session/messages";
import { StudioComposerAttachments } from "../src/studio/services/composer-attachment-service";
import type { AgentRef, AgentStatus, RegistryEvent } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { TaskStepState } from "@oh-my-pi/pi-coding-agent/task/task-details";
import {
	StudioAgentHubError,
	StudioAgentHubService,
	type StudioAgentLifecyclePort,
	type StudioAgentRegistryPort,
	type StudioAgentSpawnerPort,
	type StudioAgentSpawnRequest,
	type StudioAgentTelemetryPort,
	type StudioAgentUsage,
	type StudioConfirmationGate,
	type StudioIrcBusPort,
	type StudioLiveAgentPort,
	type StudioMessage,
	type StudioTranscriptReaderPort,
} from "@oh-my-pi/pi-coding-agent/studio/services/agent-hub-service";
import { parseStudioRequest, StudioFrameError } from "@oh-my-pi/pi-coding-agent/studio/bridge-protocol";

const SECRET_SESSION = "C:\\secret\\sessions\\agent-1.jsonl";
const SECRET_WORKTREE = "D:\\secret\\worktrees\\child-1";

function makeLiveAgent(streaming = false): StudioLiveAgentPort & { calls: string[] } {
	const calls: string[] = [];
	const withImages = (name: string, text: string, images?: readonly unknown[]): string =>
		images === undefined ? `${name}:${text}` : `${name}:${text}:images=${images.length}`;
	return {
		calls,
		isStreaming: streaming,
		async prompt(text, options) {
			calls.push(withImages("prompt", text, options?.images));
			return true;
		},
		async steer(text, images) {
			calls.push(withImages("steer", text, images));
		},
		async followUp(text, images) {
			calls.push(withImages("followUp", text, images));
		},
		async abort(options) {
			calls.push(`abort:${options?.reason ?? "none"}`);
		},
	};
}

function makeRef(id: string, overrides: Partial<AgentRef> = {}): AgentRef {
	return {
		id,
		displayName: id,
		kind: "sub",
		status: "running",
		session: null,
		sessionFile: null,
		createdAt: 1_700_000_000_000,
		lastActivity: 1_700_000_000_001,
		...overrides,
	} as unknown as AgentRef;
}

function makeRegistry() {
	const refs = new Map<string, AgentRef>();
	const listeners = new Set<(event: RegistryEvent) => void>();
	const registry: StudioAgentRegistryPort = {
		get: id => refs.get(id),
		list: () => [...refs.values()],
		onChange: listener => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	const emit = (event: RegistryEvent): void => {
		for (const listener of listeners) listener(event);
	};
	return {
		registry,
		refs,
		register(ref: AgentRef): void {
			refs.set(ref.id, ref);
			emit({ type: "registered", ref });
		},
		remove(id: string): void {
			const ref = refs.get(id);
			if (!ref) return;
			refs.delete(id);
			emit({ type: "removed", ref });
		},
		setStatus(id: string, status: AgentStatus): void {
			const ref = refs.get(id);
			if (!ref) return;
			ref.status = status;
			emit({ type: "status_changed", ref });
		},
		attachSession(id: string, session: unknown): void {
			const ref = refs.get(id);
			if (!ref) return;
			ref.session = session as AgentSession;
		},
	};
}

test("routes extension-agent messages through its operator mailbox and keeps terminal provenance", async () => {
	const { service, registry, irc } = makeHub();
	registry.register(
		makeRef("Ext", {
			runsElsewhere: true,
			parentId: "Main",
			history: { extension: { id: "example", name: "Example", steer: true, followUp: false } },
		}),
	);
	const sent: string[] = [];
	irc.irc.send = async message => {
		sent.push(`${message.from}:${message.to}:${message.body}`);
		return { to: message.to, outcome: "injected" };
	};
	let agent = service.get("Ext");
	expect(agent).toMatchObject({
		source: "extension",
		extensionName: "Example",
		capabilities: { canSteer: true, canFollowUp: false, canRevive: false },
	});
	await service.send({
		agentId: "Ext",
		expectedGeneration: agent.generation,
		mode: "steer",
		text: "recheck",
		callerAgentId: "Main",
	});
	await expect(
		service.send({
			agentId: "Ext",
			expectedGeneration: agent.generation,
			mode: "followUp",
			text: "more",
			callerAgentId: "Main",
		}),
	).rejects.toMatchObject({ code: "DELIVERY_FAILED" });
	expect(sent).toEqual(["@user:Ext:recheck"]);
	registry.setStatus("Ext", "idle");
	agent = service.get("Ext");
	await expect(
		service.send({
			agentId: "Ext",
			expectedGeneration: agent.generation,
			mode: "followUp",
			text: "more",
			callerAgentId: "Main",
		}),
	).rejects.toThrow();
	registry.setStatus("Ext", "parked");
	const parked = { agentId: "Ext", expectedGeneration: agent.generation, callerAgentId: "Main" };
	await expect(service.kill(parked)).rejects.toMatchObject({ code: "AGENT_TERMINAL" });
	await expect(service.revive(parked)).rejects.toMatchObject({ code: "NOT_REVIVABLE" });
	registry.remove("Ext");
	expect(service.get("Ext")).toMatchObject({
		source: "extension",
		extensionId: "example",
		capabilities: { canKill: false },
	});
	service.dispose();
});

function makeLifecycle(registry: ReturnType<typeof makeRegistry>, options: { failEnsureLive?: boolean } = {}) {
	const calls: string[] = [];
	const lifecycle: StudioAgentLifecyclePort = {
		async ensureLive(id) {
			calls.push(`ensureLive:${id}`);
			if (options.failEnsureLive) throw new Error(`${SECRET_SESSION}: revival failed`);
			const ref = registry.refs.get(id);
			if (ref?.status !== "parked") throw new Error(`${SECRET_SESSION}: unknown agent`);
			const live = makeLiveAgent();
			ref.session = live as unknown as AgentSession;
			ref.status = "idle";
			return ref.session;
		},
		async release(id, expected, options) {
			calls.push(`release:${id}:${options?.tombstone === true ? "tombstone" : "plain"}`);
			const ref = registry.refs.get(id);
			if (!ref || (expected !== undefined && ref !== expected)) return false;
			if (options?.tombstone === true) {
				ref.session = null;
				ref.status = "aborted";
			} else {
				registry.remove(id);
			}
			return true;
		},
		has(id, expected) {
			const ref = registry.refs.get(id);
			return ref !== undefined && (expected === undefined || ref === expected);
		},
	};
	return { lifecycle, calls: () => calls };
}

function makeIrc() {
	const unread = new Map<string, number>();
	const irc: StudioIrcBusPort = { unreadCount: id => unread.get(id) ?? 0 };
	return { irc, setUnread: (id: string, count: number) => unread.set(id, count) };
}

function makeSpawner() {
	const requests: StudioAgentSpawnRequest[] = [];
	let next: { agentId: string; jobId?: string } | Error = { agentId: "Child-1" };
	const spawner: StudioAgentSpawnerPort = {
		async spawn(request) {
			requests.push(request);
			if (next instanceof Error) throw next;
			return next;
		},
	};
	return {
		spawner,
		requests: () => requests,
		setNext: (value: { agentId: string; jobId?: string } | Error) => {
			next = value;
		},
	};
}

function makeTranscript(messages: StudioMessage[]) {
	const calls: { agentId: string; offset: number; limit: number }[] = [];
	const reader: StudioTranscriptReaderPort = {
		async read(args) {
			calls.push(args);
			const page = messages.slice(args.offset, args.offset + args.limit);
			return { messages: page, eof: args.offset + args.limit >= messages.length };
		},
	};
	return { reader, calls: () => calls };
}

function makeMessages(count: number): StudioMessage[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `m-${index}`,
		role: index % 2 === 0 ? "user" : "assistant",
		ts: 1_700_000_000_000 + index,
		text: `message ${index}`,
	}));
}

function makeTelemetry(
	live: Record<string, { usage?: StudioAgentUsage; model?: string; summary?: string }> = {},
): StudioAgentTelemetryPort & { notify: (agentId: string) => void } {
	const listeners = new Map<string, Set<() => void>>();
	return {
		liveUsage: agentId => live[agentId]?.usage,
		liveModel: agentId => live[agentId]?.model,
		liveSummary: agentId => live[agentId]?.summary,
		refresh: () => {},
		onChange: (agentId, listener) => {
			let set = listeners.get(agentId);
			if (!set) {
				set = new Set();
				listeners.set(agentId, set);
			}
			set.add(listener);
			const currentSet = set;
			return () => currentSet.delete(listener);
		},
		notify(agentId: string): void {
			for (const listener of listeners.get(agentId) ?? []) listener();
		},
	};
}

function makeHub(
	options: {
		session?: AgentSession;
		gate?: StudioConfirmationGate;
		activeJobIdsFor?: (agentId: string) => string[];
		messages?: StudioMessage[];
		failEnsureLive?: boolean;
		telemetry?: StudioAgentTelemetryPort;
		taskProgressFor?: (
			agentId: string,
		) => { taskSteps?: TaskStepState; queued?: boolean; taskSummary?: string } | undefined;
	} = {},
) {
	const registry = makeRegistry();
	const lifecycle = makeLifecycle(registry, { failEnsureLive: options.failEnsureLive });
	const irc = makeIrc();
	const spawner = makeSpawner();
	const transcript = makeTranscript(options.messages ?? []);
	const service = new StudioAgentHubService(
		registry.registry,
		lifecycle.lifecycle,
		irc.irc,
		spawner.spawner,
		transcript.reader,
		{
			session: options.session,
			confirmationGate: options.gate,
			activeJobIdsFor: options.activeJobIdsFor,
			...(options.taskProgressFor === undefined ? {} : { taskProgressFor: options.taskProgressFor }),
			...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
		},
	);
	return { service, registry, lifecycle, irc, spawner, transcript };
}

const acceptingGate: StudioConfirmationGate = () => true;
const denyingGate: StudioConfirmationGate = () => false;

describe("WP-050/051/053 StudioAgentHubService", () => {
	test("isolated parked agents expose all patches and reject revive and send before lifecycle calls", async () => {
		const { service, registry, lifecycle } = makeHub();
		registry.register(
			makeRef("Isolated", {
				status: "parked",
				parentId: "Main",
				sessionFile: SECRET_SESSION,
				history: {
					isolated: true,
					patchPath: "main.patch",
					nestedPatchPaths: ["nested-0.patch", "nested-1.patch"],
				},
			}),
		);
		const snapshot = service.get("Isolated");
		expect(snapshot).toMatchObject({
			isolated: true,
			canRevive: false,
			nestedPatchPaths: ["nested-0.patch", "nested-1.patch"],
		});
		await expect(
			service.revive({ agentId: "Isolated", expectedGeneration: snapshot.generation, callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "NOT_REVIVABLE" });
		await expect(
			service.send({
				agentId: "Isolated",
				expectedGeneration: snapshot.generation,
				text: "continue",
				mode: "prompt",
				callerAgentId: "Main",
			}),
		).rejects.toMatchObject({ code: "NOT_REVIVABLE" });
		expect(lifecycle.calls()).toEqual([]);
	});
	test("list/get return bounded path-free DTOs", async () => {
		const { service, registry, irc } = makeHub({
			activeJobIdsFor: id => (id === "Worker" ? ["job-1"] : []),
		});
		registry.register(makeRef("Main", { kind: "main", status: "running" }));
		registry.register(
			makeRef("Worker", {
				status: "running",
				parentId: "Main",
				activity: "running tests",
				session: makeLiveAgent() as unknown as AgentSession,
			}),
		);
		registry.register(makeRef("Parked-1", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }));
		irc.setUnread("Worker", 2);

		const roster = service.list();
		expect(roster.map(s => s.agentId).sort()).toEqual(["Main", "Parked-1", "Worker"]);
		expect(JSON.stringify(roster)).not.toContain("secret");
		expect(JSON.stringify(roster)).not.toContain("jsonl");

		const worker = service.get("Worker");
		expect(worker).toMatchObject({
			agentId: "Worker",
			generation: 1,
			parentAgentId: "Main",
			kind: "sub",
			displayName: "Worker",
			status: "running",
			assignment: "running tests",
			hasLiveSession: true,
			hasTranscript: true,
			unreadCount: 2,
			activeJobIds: ["job-1"],
		});
		expect(service.list({ limit: 2 })).toHaveLength(2);
		expect(service.get("Parked-1")).toMatchObject({ status: "parked", hasLiveSession: false, hasTranscript: true });
		expect(() => service.get("Missing")).toThrow(StudioAgentHubError);
	});

	test("generation CAS: stale mutations fail closed with the latest snapshot", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate });
		const live = makeLiveAgent();
		registry.register(
			makeRef("Child-1", { status: "idle", parentId: "Main", session: live as unknown as AgentSession }),
		);
		expect(service.get("Child-1").generation).toBe(1);
		await service.send({
			agentId: "Child-1",
			expectedGeneration: 1,
			text: "hi",
			mode: "prompt",
			callerAgentId: "Main",
		});
		expect(live.calls).toEqual(["prompt:hi"]);
		await expect(
			service.send({ agentId: "Child-1", expectedGeneration: 9, text: "hi", mode: "prompt", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT", snapshot: { generation: 1 } });
		await expect(
			service.kill({ agentId: "Child-1", expectedGeneration: 9, callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT", snapshot: { generation: 1 } });
		await expect(
			service.revive({ agentId: "Child-1", expectedGeneration: 9, callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT" });
		await expect(
			service.release({ agentId: "Child-1", expectedGeneration: 9, callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT" });
	});

	test("delivery mode selects prompt vs steer vs followUp on the native live port", async () => {
		const { service, registry } = makeHub();
		const idle = makeLiveAgent(false);
		const running = makeLiveAgent(true);
		registry.register(
			makeRef("Idle-1", { status: "idle", parentId: "Main", session: idle as unknown as AgentSession }),
		);
		registry.register(
			makeRef("Busy-1", { status: "running", parentId: "Main", session: running as unknown as AgentSession }),
		);

		const woken = await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "do it",
			mode: "prompt",
			callerAgentId: "Main",
		});
		expect(woken.outcome).toBe("woken");
		const queuedPrompt = await service.send({
			agentId: "Busy-1",
			expectedGeneration: 1,
			text: "do it",
			mode: "prompt",
			callerAgentId: "Main",
		});
		expect(queuedPrompt.outcome).toBe("queued");
		const steered = await service.send({
			agentId: "Busy-1",
			expectedGeneration: 1,
			text: "steer now",
			mode: "steer",
			callerAgentId: "Main",
		});
		expect(steered.outcome).toBe("injected");
		const followUp = await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "later",
			mode: "followUp",
			callerAgentId: "Main",
		});
		expect(followUp.outcome).toBe("queued");
		const idleSteer = await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "aside",
			mode: "steer",
			callerAgentId: "Main",
		});
		expect(idleSteer.outcome).toBe("queued");

		expect(idle.calls).toEqual(["prompt:do it", "followUp:later", "steer:aside"]);
		expect(running.calls).toEqual(["prompt:do it", "steer:steer now"]);
		expect(() =>
			parseStudioRequest({
				type: "studio.request",
				requestId: "empty-message",
				runtimeEpoch: 1,
				operation: { kind: "agent.send", agentId: "Idle-1", expectedGeneration: 1, text: "", mode: "prompt" },
			}),
		).toThrow(StudioFrameError);
	});

	test("a running remote agent receives follow-ups using its actual session handle", async () => {
		const { service, registry } = makeHub();
		const sent: unknown[] = [];
		const child = {
			isStreaming: true,
			prompt: async (text: string, options: unknown) => {
				sent.push({ text, options });
				return true;
			},
		};
		registry.register(makeRef("Remote", { parentId: "Main", session: child as unknown as AgentSession }));
		const request = { agentId: "Remote", expectedGeneration: 1, text: "Continue", callerAgentId: "Main" };
		for (const mode of ["followUp", "prompt"] as const) {
			expect(await service.send({ ...request, mode })).toMatchObject({ outcome: "queued" });
			expect(sent.at(-1)).toMatchObject({ text: "Continue", options: { streamingBehavior: "followUp" } });
		}
	});

	test("agent audio uses the sender's attachment and the recipient's model for every delivery path", async () => {
		using dir = TempDir.createSync("studio-agent-audio-");
		const session = {
			sessionId: "parent",
			sessionManager: { getArtifactsDir: () => dir.path() },
		} as unknown as AgentSession;
		const { service, registry } = makeHub({ session });
		const input = new StudioComposerAttachments(session);
		const sent: unknown[] = [];
		const child = {
			...makeLiveAgent(),
			model: getBundledModels("stencil").find(model => model.input.includes("audio")),
			prompt: async (_: string, options: unknown) => {
				sent.push(options);
				return true;
			},
			steer: async (_: string, _images: unknown, options: unknown) => {
				sent.push(options);
			},
			followUp: async (_: string, _images: unknown, options: unknown) => {
				sent.push(options);
			},
		};
		registry.register(makeRef("Listener", { parentId: "Main", session: child as unknown as AgentSession }));
		try {
			const data = Buffer.from(
				"524946462800000057415645666d74201000000001000100803e0000007d000002001000646174610400000000000000",
				"hex",
			).toString("base64");
			const { uri } = await input.import({ name: "recording.wav", data });
			const request = {
				agentId: "Listener",
				expectedGeneration: 1,
				text: "Listen",
				callerAgentId: "Main",
				richText: ["Listen ", { type: "audio", n: 1, link: uri }] as const,
			};
			for (const mode of ["prompt", "steer", "followUp"] as const) {
				await service.send({ ...request, mode });
				expect(sent.at(-1)).toMatchObject({
					audios: [{ type: "audio", data, mimeType: "audio/wav" }],
					richText: request.richText,
				});
			}
			child.model = undefined;
			await expect(service.send({ ...request, mode: "prompt" })).rejects.toThrow();
			expect(sent).toHaveLength(3);
		} finally {
			await input.dispose();
		}
	});

	test("send forwards optional images to prompt, steer, and followUp", async () => {
		const { service, registry } = makeHub();
		const live = makeLiveAgent(false);
		registry.register(
			makeRef("Idle-1", { status: "idle", parentId: "Main", session: live as unknown as AgentSession }),
		);
		const image = { type: "image", mimeType: "image/png", data: "abc" };
		await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "[图1]",
			mode: "prompt",
			callerAgentId: "Main",
			images: [image],
		});
		await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "[图1]",
			mode: "steer",
			callerAgentId: "Main",
			images: [image],
		});
		await service.send({
			agentId: "Idle-1",
			expectedGeneration: 1,
			text: "[图1]",
			mode: "followUp",
			callerAgentId: "Main",
			images: [image],
		});
		expect(live.calls).toEqual(["prompt:[图1]:images=1", "steer:[图1]:images=1", "followUp:[图1]:images=1"]);
	});

	test("send to a parked agent revives through the lifecycle port and reports revived", async () => {
		const { service, registry, lifecycle } = makeHub();
		registry.register(makeRef("Parked-1", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }));
		const result = await service.send({
			agentId: "Parked-1",
			expectedGeneration: 1,
			text: "wake up",
			mode: "followUp",
			callerAgentId: "Main",
		});
		expect(result.outcome).toBe("revived");
		expect(result.generation).toBe(2);
		expect(result.snapshot).toMatchObject({ status: "idle", generation: 2, hasLiveSession: true });
		expect(lifecycle.calls()).toEqual(["ensureLive:Parked-1"]);
		// The stale generation now conflicts.
		await expect(
			service.send({ agentId: "Parked-1", expectedGeneration: 1, text: "x", mode: "prompt", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT", snapshot: { generation: 2 } });
	});

	test("keeps the queued task summary and native todo phases independent from latest activity", () => {
		const { service, registry } = makeHub({
			taskProgressFor: () => ({ queued: true, taskSummary: "Complete assignment thoroughly: inspect\nbranches" }),
		});
		const session = {
			...makeLiveAgent(),
			getTodoPhases: () => [
				{ name: "Review", tasks: [{ content: "Inspect diff", status: "in_progress", notes: ["not projected"] }] },
			],
		};
		registry.register(
			makeRef("Worker", { parentId: "Main", activity: "Read file", session: session as unknown as AgentSession }),
		);
		const worker = service.get("Worker");
		expect(worker).toMatchObject({ assignment: "Read file", taskSummary: "inspect branches", queued: true });
		expect(worker.todoPlan).toEqual({
			phases: [{ name: "Review", tasks: [{ content: "Inspect diff", status: "in_progress" }] }],
			truncated: false,
		});
		service.dispose();
	});

	test("stop fences the current turn and leaves the registration available for steering", async () => {
		const { service, registry, lifecycle } = makeHub();
		const live = makeLiveAgent(true);
		registry.register(makeRef("Worker", { parentId: "Main", session: live as unknown as AgentSession }));
		const target = { agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" };
		await expect(service.stop({ ...target, expectedGeneration: 2 })).rejects.toMatchObject({
			code: "AGENT_GENERATION_CONFLICT",
		});
		await service.stop(target);
		expect(live.calls).toEqual([`abort:${USER_INTERRUPT_LABEL}`]);
		expect(lifecycle.calls()).toEqual([]);
		expect(service.get("Worker")).toMatchObject({ generation: 1, hasLiveSession: true });
		registry.setStatus("Worker", "idle");
		await expect(service.stop(target)).rejects.toMatchObject({ code: "READ_ONLY_TARGET" });
		expect(live.calls).toHaveLength(1);
		service.dispose();
	});

	test("kill aborts the live session, tombstones at the killed generation, and never re-matches", async () => {
		const { service, registry, lifecycle } = makeHub({ gate: acceptingGate });
		const live = makeLiveAgent(true);
		registry.register(
			makeRef("Worker", {
				status: "running",
				parentId: "Main",
				session: live as unknown as AgentSession,
				sessionFile: SECRET_SESSION,
			}),
		);
		const killed = await service.kill({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		expect(killed).toMatchObject({ killed: true });
		expect(killed.snapshot).toMatchObject({ status: "aborted", generation: 1, hasLiveSession: false });
		expect(live.calls).toEqual([`abort:${USER_INTERRUPT_LABEL}`]);
		expect(lifecycle.calls()).toEqual(["release:Worker:tombstone"]);
		// Terminal snapshot semantics: messaging and duplicate kills fail closed.
		await expect(
			service.send({ agentId: "Worker", expectedGeneration: 1, text: "hi", mode: "prompt", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_TERMINAL", snapshot: { status: "aborted", generation: 1 } });
		await expect(
			service.kill({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "AGENT_TERMINAL",
			snapshot: { status: "aborted", generation: 1 },
		});
		// Aborted refs are hidden from the default roster and shown as terminal.
		expect(service.list().map(s => s.agentId)).not.toContain("Worker");
		expect(service.list({ includeTerminal: true }).map(s => s.agentId)).toContain("Worker");
		// Releasing the tombstone removes it entirely.
		const released = await service.release({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		expect(released).toMatchObject({ released: true, gone: true });
		expect(() => service.get("Worker")).toThrow(StudioAgentHubError);
	});

	test("kill proceeds without a confirmation gate and is not blocked by a denying gate", async () => {
		const { service, registry, lifecycle } = makeHub();
		registry.register(makeRef("Worker", { status: "idle", parentId: "Main" }));
		const killed = await service.kill({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		expect(killed).toMatchObject({ killed: true, snapshot: { status: "aborted", generation: 1 } });
		expect(lifecycle.calls()).toEqual(["release:Worker:tombstone"]);
		const denied = makeHub({ gate: denyingGate });
		denied.registry.register(makeRef("W2", { status: "idle", parentId: "Main" }));
		await expect(
			denied.service.kill({ agentId: "W2", expectedGeneration: 1, callerAgentId: "Main" }),
		).resolves.toMatchObject({ killed: true });
	});

	test("release requires a confirmation boundary with destructive metadata", async () => {
		const { service, registry } = makeHub();
		registry.register(makeRef("Worker", { status: "parked", parentId: "Main" }));
		await expect(
			service.release({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "CONFIRMATION_REQUIRED",
			action: { kind: "release", agentId: "Worker", generation: 1, risk: "destructive" },
		});
		const denied = makeHub({ gate: denyingGate });
		denied.registry.register(makeRef("W2", { status: "parked", parentId: "Main" }));
		await expect(
			denied.service.release({ agentId: "W2", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "CONFIRMATION_DENIED",
		});
	});

	test("protected and read-only targets cannot be killed, revived, or messaged", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate });
		registry.register(
			makeRef("Main", { kind: "main", status: "running", session: makeLiveAgent() as unknown as AgentSession }),
		);
		registry.register(makeRef("Advisor-1", { kind: "advisor", status: "idle", parentId: "Main" }));
		await expect(
			service.kill({ agentId: "Main", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "PROTECTED_TARGET",
		});
		await expect(
			service.send({
				agentId: "Advisor-1",
				expectedGeneration: 1,
				text: "hi",
				mode: "prompt",
				callerAgentId: "Main",
			}),
		).rejects.toMatchObject({ code: "READ_ONLY_TARGET" });
		await expect(
			service.kill({ agentId: "Advisor-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "READ_ONLY_TARGET",
		});
		await expect(
			service.revive({ agentId: "Advisor-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "READ_ONLY_TARGET",
		});
	});

	test("release removes parked agents as a non-kill terminal record; live agents are not releasable", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate });
		registry.register(makeRef("Parked-1", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }));
		const released = await service.release({ agentId: "Parked-1", expectedGeneration: 1, callerAgentId: "Main" });
		expect(released).toMatchObject({ released: true, gone: false });
		expect(released.snapshot).toMatchObject({ status: "released", generation: 1, hasTranscript: true });
		expect(service.get("Parked-1")).toMatchObject({ status: "released", generation: 1 });
		expect(service.list().map(s => s.agentId)).not.toContain("Parked-1");
		expect(service.list({ includePersisted: true }).map(s => s.agentId)).toContain("Parked-1");
		expect(service.list({ includeTerminal: true }).map(s => s.agentId)).toContain("Parked-1");
		// Releasing the terminal record removes it completely.
		const again = await service.release({ agentId: "Parked-1", expectedGeneration: 1, callerAgentId: "Main" });
		expect(again).toMatchObject({ released: true, gone: true });
		expect(() => service.get("Parked-1")).toThrow(StudioAgentHubError);

		const { service: siblingHub, registry: siblingRegistry } = makeHub({ gate: acceptingGate });
		siblingRegistry.register(
			makeRef("ChildA", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		siblingRegistry.register(
			makeRef("Parked-B", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }),
		);
		await siblingHub.release({ agentId: "Parked-B", expectedGeneration: 1, callerAgentId: "Main" });
		await expect(
			siblingHub.release({ agentId: "Parked-B", expectedGeneration: 1, callerAgentId: "ChildA" }),
		).rejects.toMatchObject({ code: "NOT_OWNER" });

		const { service: second, registry: secondRegistry } = makeHub({ gate: acceptingGate });
		secondRegistry.register(
			makeRef("Live-1", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		await expect(
			second.release({ agentId: "Live-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "NOT_RELEASABLE",
			snapshot: { status: "idle" },
		});
	});

	test("revive only accepts parked agents and never leaks native lifecycle errors", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate });
		registry.register(makeRef("Parked-1", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }));
		registry.register(
			makeRef("Idle-1", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		const revived = await service.revive({ agentId: "Parked-1", expectedGeneration: 1, callerAgentId: "Main" });
		expect(revived).toMatchObject({ revived: true, generation: 2 });
		expect(revived.snapshot).toMatchObject({ status: "idle", generation: 2, hasLiveSession: true });
		await expect(
			service.revive({ agentId: "Idle-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			code: "NOT_REVIVABLE",
		});

		const failing = makeHub({ gate: acceptingGate, failEnsureLive: true });
		failing.registry.register(
			makeRef("Failing-1", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }),
		);
		await expect(
			failing.service.revive({ agentId: "Failing-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "LIFECYCLE_ERROR" });
		// The native failure message must never reach the caller.
		await expect(
			failing.service.revive({ agentId: "Failing-1", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({ message: expect.not.stringContaining("secret") });
	});

	test("owner scope: main controls descendants, children cannot control siblings or parents", async () => {
		const { service, registry } = makeHub();
		registry.register(
			makeRef("Main", { kind: "main", status: "idle", session: makeLiveAgent() as unknown as AgentSession }),
		);
		registry.register(
			makeRef("ChildA", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		registry.register(
			makeRef("ChildB", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		registry.register(
			makeRef("GrandchildA", {
				status: "idle",
				parentId: "ChildA",
				session: makeLiveAgent() as unknown as AgentSession,
			}),
		);
		// Main controls its descendants and itself.
		await expect(
			service.send({ agentId: "ChildB", expectedGeneration: 1, text: "hi", mode: "prompt", callerAgentId: "Main" }),
		).resolves.toMatchObject({ outcome: "woken" });
		await expect(
			service.send({ agentId: "Main", expectedGeneration: 1, text: "self", mode: "prompt", callerAgentId: "Main" }),
		).resolves.toMatchObject({ outcome: "woken" });
		// A child controls its own descendant.
		await expect(
			service.send({
				agentId: "GrandchildA",
				expectedGeneration: 1,
				text: "go",
				mode: "prompt",
				callerAgentId: "ChildA",
			}),
		).resolves.toMatchObject({ outcome: "woken" });
		// A child cannot control its sibling or its parent.
		await expect(
			service.send({
				agentId: "ChildB",
				expectedGeneration: 1,
				text: "hi",
				mode: "prompt",
				callerAgentId: "ChildA",
			}),
		).rejects.toMatchObject({ code: "NOT_OWNER" });
		await expect(
			service.send({ agentId: "Main", expectedGeneration: 1, text: "hi", mode: "prompt", callerAgentId: "ChildA" }),
		).rejects.toMatchObject({ code: "NOT_OWNER" });
	});

	test("spawn delegates to the native spawner port and reports a starting row", async () => {
		const { service, registry, spawner } = makeHub();
		const started = await service.spawn({
			definition: "researcher",
			assignment: "summarize the docs",
			context: "shared context",
			async: true,
			isolation: "patch",
			effort: "hi",
			callerAgentId: "Main",
		});
		expect(started).toEqual({ agentId: "Child-1", jobId: undefined, status: "starting" });
		expect(spawner.requests()).toEqual([
			{
				definition: "researcher",
				assignment: "summarize the docs",
				context: "shared context",
				async: true,
				isolation: "patch",
				effort: "hi",
				callerAgentId: "Main",
			},
		]);
		expect(service.get("Child-1")).toMatchObject({ status: "starting", kind: "sub", parentAgentId: "Main" });
		// Mutations on a starting agent fail closed.
		await expect(
			service.send({ agentId: "Child-1", expectedGeneration: 1, text: "hi", mode: "prompt", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_STARTING" });
		// Once the native registry reports the ref, the real snapshot takes over.
		registry.register(
			makeRef("Child-1", {
				status: "running",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
			}),
		);
		expect(service.get("Child-1")).toMatchObject({ status: "running", generation: 1 });
		expect(service.list().map(s => s.agentId)).toContain("Child-1");
	});

	test("ordered user steps reach one native spawn and retain one agent/job identity", async () => {
		const { service, spawner } = makeHub();
		spawner.setNext({ agentId: "Child-steps", jobId: "job-steps" });
		const steps = ["inspect", "plan", "implement", "test", "report"];
		const result = await service.spawn({ definition: "task", steps, async: true, callerAgentId: "Main" });
		expect(result).toEqual({ agentId: "Child-steps", jobId: "job-steps", status: "starting" });
		expect(spawner.requests()).toEqual([{ definition: "task", steps, async: true, callerAgentId: "Main" }]);
		expect(service.list()).toMatchObject([{ agentId: "Child-steps", parentAgentId: "Main" }]);
	});

	test("retains the native stopped step state when releasing an agent removes its live progress source", async () => {
		let taskSteps: TaskStepState | undefined = {
			prompts: ["inspect", "implement", "report"],
			sent: 2,
			completed: 1,
			phase: "budget",
			reason: "Native request budget reached",
		};
		const { service, registry } = makeHub({
			gate: acceptingGate,
			taskProgressFor: () => (taskSteps ? { taskSteps } : undefined),
		});
		registry.register(makeRef("Child-steps", { status: "parked", parentId: "Main", sessionFile: "child.jsonl" }));
		expect(service.get("Child-steps").taskSteps).toEqual(taskSteps);
		await service.release({ agentId: "Child-steps", expectedGeneration: 1, callerAgentId: "Main" });
		const recorded = taskSteps;
		taskSteps = undefined;
		expect(service.get("Child-steps").taskSteps).toEqual(recorded);
	});

	test("spawn validation stays at the protocol boundary and native failure stays path-free", async () => {
		const { service, spawner } = makeHub();
		for (const operation of [
			{ kind: "agent.spawn", definition: "", assignment: "x" },
			{ kind: "agent.spawn", definition: "d", assignment: "x", isolation: "sandbox" },
		]) {
			expect(() =>
				parseStudioRequest({ type: "studio.request", requestId: "invalid-spawn", runtimeEpoch: 1, operation }),
			).toThrow(StudioFrameError);
		}
		spawner.setNext(new Error(`${SECRET_WORKTREE}: policy rejected`));
		await expect(
			service.spawn({ definition: "researcher", assignment: "summarize", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "SPAWN_FAILED", message: expect.not.stringContaining("secret") });
	});

	test("transcript reads use opaque bounded cursors and reject tampering and stale generations", async () => {
		const { service, registry } = makeHub({ messages: makeMessages(5) });
		registry.register(makeRef("Worker", { status: "idle", parentId: "Main", sessionFile: SECRET_SESSION }));
		const first = await service.readTranscript({ agentId: "Worker", limit: 2 });
		expect(first).toMatchObject({ generation: 1, eof: false });
		expect(first.messages.map(m => m.id)).toEqual(["m-0", "m-1"]);
		expect(first.nextCursor).toBeDefined();
		expect(typeof first.cursor).toBe("string");
		expect(first.cursor.includes("m-0")).toBeFalse();
		expect(JSON.stringify(first)).not.toContain("secret");

		const second = await service.readTranscript({ agentId: "Worker", cursor: first.nextCursor, limit: 2 });
		expect(second.messages.map(m => m.id)).toEqual(["m-2", "m-3"]);
		const third = await service.readTranscript({ agentId: "Worker", cursor: second.nextCursor, limit: 2 });
		expect(third.messages.map(m => m.id)).toEqual(["m-4"]);
		expect(third.eof).toBe(true);
		expect(third.nextCursor).toBeUndefined();

		// Malformed and tampered cursors fail closed.
		await expect(service.readTranscript({ agentId: "Worker", cursor: "not-a-cursor" })).rejects.toMatchObject({
			code: "INVALID_CURSOR",
		});
		const tampered = `${first.cursor.slice(0, -1)}${first.cursor.endsWith("A") ? "B" : "A"}`;
		await expect(service.readTranscript({ agentId: "Worker", cursor: tampered })).rejects.toMatchObject({
			code: "INVALID_CURSOR",
		});
		// Stale generation cursors are rejected after a revive.
		registry.setStatus("Worker", "parked");
		registry.attachSession("Worker", null);
		await service.revive({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		await expect(service.readTranscript({ agentId: "Worker", cursor: first.cursor })).rejects.toMatchObject({
			code: "STALE_CURSOR",
		});
		expect((await service.readTranscript({ agentId: "Worker", cursor: undefined, limit: 100 })).generation).toBe(2);
	});

	test("transcript output is bounded and unavailable agents fail closed", async () => {
		const big = makeMessages(3);
		big[1] = { ...big[1], text: "x".repeat(200_000) };
		const { registry, transcript } = makeHub({ messages: big });
		registry.register(makeRef("Worker", { status: "idle", parentId: "Main", sessionFile: SECRET_SESSION }));
		const service2 = new StudioAgentHubService(
			registry.registry,
			makeLifecycle(registry).lifecycle,
			{ unreadCount: () => 0 },
			makeSpawner().spawner,
			transcript.reader,
			{ transcriptMessageLimit: 10 },
		);
		const page = await service2.readTranscript({ agentId: "Worker", limit: 500 });
		expect(page.messages).toHaveLength(3);
		expect(page.messages[1].text).toHaveLength(10);
		expect(transcript.calls().at(-1)).toMatchObject({ limit: 100 });

		const { service: other, registry: otherRegistry } = makeHub();
		otherRegistry.register(makeRef("NoTranscript", { status: "idle", parentId: "Main" }));
		await expect(other.readTranscript({ agentId: "NoTranscript" })).rejects.toMatchObject({
			code: "TRANSCRIPT_UNAVAILABLE",
		});
		await expect(other.readTranscript({ agentId: "Missing" })).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
	});

	test("re-registration after removal is a new native generation; old ids never re-match", async () => {
		const { service, registry } = makeHub();
		registry.register(
			makeRef("Child-1", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		expect(service.get("Child-1").generation).toBe(1);
		registry.remove("Child-1");
		registry.register(
			makeRef("Child-1", { status: "idle", parentId: "Main", session: makeLiveAgent() as unknown as AgentSession }),
		);
		expect(service.get("Child-1").generation).toBe(2);
		await expect(
			service.send({ agentId: "Child-1", expectedGeneration: 1, text: "hi", mode: "prompt", callerAgentId: "Main" }),
		).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT", snapshot: { generation: 2 } });
	});

	test("onChange emits bounded snapshots on registry events", async () => {
		const { service, registry } = makeHub();
		const seen: string[] = [];
		const unsubscribe = service.onChange(snapshot =>
			seen.push(`${snapshot.agentId}:${snapshot.status}:${snapshot.generation}`),
		);
		registry.register(makeRef("Child-1", { status: "idle", parentId: "Main" }));
		registry.setStatus("Child-1", "parked");
		unsubscribe();
		registry.setStatus("Child-1", "idle");
		expect(seen).toEqual(["Child-1:idle:1", "Child-1:parked:1"]);
	});

	test("path-leak regression: snapshots and errors never carry native filesystem text", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate, failEnsureLive: true });
		registry.register(
			makeRef("Worker", {
				status: "running",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
				sessionFile: SECRET_SESSION,
			}),
		);
		const serialized = JSON.stringify(service.list({ includeTerminal: true }));
		expect(serialized).not.toContain("secret");
		expect(serialized).not.toContain("jsonl");
		expect(serialized).not.toContain("worktree");
		expect(serialized).not.toContain("C:\\");
		await service.kill({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		expect(JSON.stringify(service.get("Worker"))).not.toContain("secret");
		registry.register(makeRef("P2", { status: "parked", parentId: "Main", sessionFile: SECRET_SESSION }));
		await expect(
			service.revive({ agentId: "P2", expectedGeneration: 1, callerAgentId: "Main" }),
		).rejects.toMatchObject({
			message: expect.not.stringContaining("secret"),
		});
	});

	test("history telemetry passes through to parked refs without live sessions", () => {
		const { service, registry } = makeHub();
		registry.register(
			makeRef("Parked-1", {
				status: "parked",
				parentId: "Main",
				sessionFile: SECRET_SESSION,
				history: {
					modelRole: "@smol",
					resolvedModel: "gemini-3.6-flash",
					resolvedModelIsFallback: false,
					metrics: {
						tokens: 12_600,
						requests: 9,
						tools: 14,
						cost: 0.51,
						durationMs: 167_000,
						durationKind: "active",
						contextTokens: 31_200,
						contextWindow: 128_000,
					},
					readOnly: false,
					outputPath: "agent-parked.md",
					patchPath: "agent-parked.patch",
					branchName: "omp/agent-parked",
				},
			}),
		);
		expect(service.get("Parked-1")).toMatchObject({
			usage: { tokens: 12_600, requests: 9, tools: 14, cost: 0.51 },
			modelRole: "@smol",
			resolvedModel: "gemini-3.6-flash",
			readOnly: false,
			outputPath: "agent-parked.md",
			patchPath: "agent-parked.patch",
			branchName: "omp/agent-parked",
		});
		expect(service.get("Parked-1").modelIsFallback).toBeUndefined();
	});

	test("live telemetry wins over persisted history and fills summary only without activity", () => {
		const telemetry = makeTelemetry({
			Worker: {
				usage: { tokens: 100, requests: 2, tools: 3, cost: 0.02, durationMs: 5_000, durationKind: "active" },
				model: "gpt-5-mini",
				summary: "latest assistant gist",
			},
		});
		const { service, registry } = makeHub({ telemetry });
		registry.register(
			makeRef("Worker", {
				status: "idle",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
				history: {
					resolvedModel: "stale-model",
					resolvedModelIsFallback: true,
					metrics: { tokens: 1, requests: 1, tools: 1, cost: 0.01, durationMs: 1_000 },
				},
			}),
		);
		registry.register(
			makeRef("Busy", {
				status: "running",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
				activity: "running Grep",
			}),
		);
		const worker = service.get("Worker");
		expect(worker.usage).toMatchObject({ tokens: 100, requests: 2, tools: 3, cost: 0.02 });
		expect(worker.resolvedModel).toBe("gpt-5-mini");
		// Live model is authoritative; the persisted fallback marker must not leak.
		expect(worker.modelIsFallback).toBeUndefined();
		expect(worker.summary).toBe("latest assistant gist");
		// Running agents keep the activity gist and never read a summary.
		expect(service.get("Busy").summary).toBeUndefined();
		expect(service.get("Busy").assignment).toBe("running Grep");
	});

	test("telemetry change events debounce into roster emissions", async () => {
		const telemetry = makeTelemetry({
			Worker: { usage: { tokens: 10, requests: 1, tools: 1, cost: 0.01, durationMs: 1_000 } },
		});
		const { service, registry } = makeHub({ telemetry });
		const seen: string[] = [];
		const unsubscribe = service.onChange(snapshot =>
			seen.push(`${snapshot.agentId}:${snapshot.usage?.tokens ?? -1}`),
		);
		registry.register(
			makeRef("Worker", {
				status: "running",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
			}),
		);
		seen.length = 0;
		telemetry.notify("Worker");
		telemetry.notify("Worker");
		telemetry.notify("Worker");
		expect(seen).toEqual([]);
		await new Promise(resolve => setTimeout(resolve, 400));
		expect(seen).toHaveLength(1);
		expect(seen[0]).toBe("Worker:10");
		unsubscribe();
		service.dispose();
	});

	test("kill keeps history usage and artifacts on the terminal record", async () => {
		const { service, registry } = makeHub({ gate: acceptingGate });
		registry.register(
			makeRef("Worker", {
				status: "running",
				parentId: "Main",
				session: makeLiveAgent() as unknown as AgentSession,
				history: {
					modelRole: "@worker",
					resolvedModel: "gpt-5-mini",
					resolvedModelIsFallback: true,
					metrics: { tokens: 3_300, requests: 2, tools: 2, cost: 0.14, durationMs: 38_000 },
					outputPath: "agent-worker.md",
				},
			}),
		);
		await service.kill({ agentId: "Worker", expectedGeneration: 1, callerAgentId: "Main" });
		expect(service.get("Worker")).toMatchObject({
			status: "aborted",
			usage: { tokens: 3_300, cost: 0.14 },
			modelRole: "@worker",
			resolvedModel: "gpt-5-mini",
			modelIsFallback: true,
			outputPath: "agent-worker.md",
		});
	});
});

test("per-call selections and ordered steps reach native policy without losing assignment whitespace", async () => {
	const { service, spawner } = makeHub();
	try {
		const assignment = "\nSummarize the docs.  \n\n| file | status |\n";
		await service.spawn({
			definition: "researcher",
			assignment,
			model: ["mock/exact:high"],
			callerAgentId: "Main",
		});
		expect(spawner.requests()[0]).toMatchObject({ model: ["mock/exact:high"], assignment });
		const steps = ["\nRead the docs.  \n", "Summarize the findings."];
		await service.spawn({
			definition: "researcher",
			steps,
			effort: "hi",
			callerAgentId: "Main",
		});
		expect(spawner.requests()).toHaveLength(2);
		expect(spawner.requests()[1]).toMatchObject({ steps, effort: "hi" });
		expect(spawner.requests()[1]!.assignment).toBeUndefined();
	} finally {
		service.dispose();
	}
});
