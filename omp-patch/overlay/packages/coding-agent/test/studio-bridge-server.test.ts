import { beforeEach } from "bun:test";
import { resetSettingsForTest } from "../src/config/settings";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgToolsApprovalMode } from "../src/tools/settings";
import { afterEach, describe, expect, test, vi } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { AgentPauseGate } from "@oh-my-pi/pi-agent-core";
import {
	createChallengeProof,
	type DecodedStudioFrame,
	encodeStudioFrame,
	StudioFrameDecoder,
	type StudioHelloResponse,
	type StudioSnapshotResponse,
	writeStudioReply,
} from "@oh-my-pi/pi-coding-agent/studio/bridge-protocol";
import { STUDIO_REPLY_LIMITS } from "../src/studio/generated/contracts/protocol";
import { StudioBridgeServer } from "@oh-my-pi/pi-coding-agent/studio/bridge-server";
import type { ComputerWorkspaceChange } from "../src/studio/computer-workspace-protocol";
import type { SessionWorktreeOperation } from "../src/studio/session-worktrees-protocol";
import { StudioSessionOptionsService } from "../src/studio/services/session-options-service";
import { SessionControlError } from "../src/studio/services/session-control-service";
import { StudioCommandManifestService } from "@oh-my-pi/pi-coding-agent/studio/services/command-manifest-service";
import { StudioInteractionGateway } from "@oh-my-pi/pi-coding-agent/studio/services/interaction-port";
import { StudioLiveService } from "@oh-my-pi/pi-coding-agent/studio/services/live-service";
import { StudioLoopService } from "@oh-my-pi/pi-coding-agent/studio/services/loop-service";
import { StudioPauseService } from "@oh-my-pi/pi-coding-agent/studio/services/pause-service";
import { StudioSecretsService } from "@oh-my-pi/pi-coding-agent/studio/services/secrets-service";
import { StudioForkGrantsService } from "../src/studio/services/fork-grants-service";
import { SessionManager } from "../src/session/session-manager";
import type { AgentSession } from "../src/session/agent-session";
import type { StudioForkGrantResponse } from "../src/studio/generated/contracts/protocol";
import type { StudioHostRuntime } from "@oh-my-pi/pi-coding-agent/studio/studio-host-mode";
import { VERSION } from "@oh-my-pi/pi-utils";
import { runtimeText, setRuntimeLocale } from "../src/studio/locale";

const servers: StudioBridgeServer[] = [];
const sockets: net.Socket[] = [];

function fakeLoopService(): StudioLoopService {
	return new StudioLoopService({
		action: () => "prompt",
		isBlocked: () => false,
		isVibeActive: () => false,
		submitPrompt: () => {},
		compact: () => {},
		reset: () => {},
		nowMs: Date.now,
		setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
		clearTimer: timer => clearTimeout(timer as NodeJS.Timeout),
	});
}

function fakeExtendedServices(session: Record<string, unknown>) {
	return {
		workbench: {
			views: { cancelClose: () => {} },
			secrets: new StudioSecretsService(session as never),
		},
		modes: {
			state: () => ({
				...((session.getPlanModeState as () => unknown)() === undefined
					? {}
					: { plan: { status: "active", planFilePath: "local://PLAN.md" } }),
			}),
			onChange: () => () => {},
			dispose: () => {},
		},
		tree: { getTree: () => ({ leafId: null, roots: [] }), navigate: async () => ({}), cancelReanswer: () => {} },
		fork: { fork: async () => ({ forked: true, sessionId: "session-test" }) },
		commands: new StudioCommandManifestService(session as never),
		agents: {
			list: () => [],
			onChange: () => () => {},
		},
		jobs: { list: () => [] },
		interaction: new StudioInteractionGateway(),
		btw: { onChange: () => () => {}, settle: async () => {} },
	};
}

afterEach(async () => {
	vi.restoreAllMocks();
	for (const socket of sockets.splice(0)) socket.destroy();
	for (const server of servers.splice(0)) {
		await Promise.race([
			server.stop(),
			Bun.sleep(2_000).then(() => {
				throw new Error("Studio Bridge teardown timed out");
			}),
		]);
	}
});

function fakeRuntime(runtimeId = "runtime-instance-test", runtimeEpoch = 7): StudioHostRuntime {
	const session = {
		messages: [],
		isStreaming: false,
		isCompacting: false,
		queuedMessageCount: 0,
		getPlanModeState: () => undefined,
		getGoalModeState: () => undefined,
		getVibeModeState: () => undefined,
		getPreciseModeState: () => undefined,
		getAgentId: () => undefined,
	};
	return {
		runtimeId,
		runtimeEpoch,
		sessionId: "session-test",
		session,
		services: {
			pause: new StudioPauseService(new AgentPauseGate()),
			loop: fakeLoopService(),
			live: new StudioLiveService(),
			...fakeExtendedServices(session),
		},
	} as unknown as StudioHostRuntime;
}

function sessionControlRuntime(): { runtime: StudioHostRuntime; session: Record<string, unknown> } {
	const session = {
		messages: [],
		isStreaming: false,
		isCompacting: false,
		queuedMessageCount: 0,
		followUpCalls: 0,
		getPlanModeState: () => undefined,
		getGoalModeState: () => undefined,
		getVibeModeState: () => undefined,
		getPreciseModeState: () => undefined,
		getAgentId: () => undefined,
		async followUp(_text: string) {
			this.followUpCalls += 1;
			this.queuedMessageCount += 1;
		},
		async resetSessionContext() {
			this.queuedMessageCount = 0;
			return { droppedCount: 4 };
		},
		async retry() {
			return false;
		},
		async prompt(_text: string) {
			return true;
		},
		async abort() {},
	};
	const runtime = {
		runtimeId: "runtime-instance-test",
		runtimeEpoch: 7,
		sessionId: "session-test",
		session,
		services: {
			pause: new StudioPauseService(new AgentPauseGate()),
			loop: fakeLoopService(),
			live: new StudioLiveService(),
			...fakeExtendedServices(session),
		},
	} as unknown as StudioHostRuntime;
	return { runtime, session };
}

async function bridgeFixture(): Promise<{ endpoint: string; tokenFile: string; token: string }> {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omp-studio-runtime-bridge-"));
	const token = crypto.randomBytes(32).toString("base64url");
	const tokenFile = path.join(directory, "bridge.token");
	await fs.writeFile(tokenFile, token, { encoding: "utf8", mode: 0o600 });
	return {
		endpoint:
			process.platform === "win32"
				? `\\\\.\\pipe\\omp-studio-runtime-${crypto.randomUUID()}`
				: path.join(directory, "bridge.sock"),
		tokenFile,
		token,
	};
}

async function fileExists(file: string): Promise<boolean> {
	try {
		await fs.access(file);
		return true;
	} catch {
		return false;
	}
}

async function waitForTokenConsumption(tokenFile: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (!(await fileExists(tokenFile))) {
			await new Promise<void>(resolve => setImmediate(resolve));
			return;
		}
		await Bun.sleep(1);
	}
	throw new Error("Studio Bridge did not consume its token file");
}

async function connect(endpoint: string): Promise<net.Socket> {
	for (let attempt = 0; attempt < 100; attempt++) {
		const socket = await new Promise<net.Socket | undefined>(resolve => {
			const candidate = net.createConnection(endpoint);
			candidate.once("connect", () => resolve(candidate));
			candidate.once("error", () => {
				candidate.destroy();
				resolve(undefined);
			});
		});
		if (socket !== undefined) {
			sockets.push(socket);
			return socket;
		}
		await Bun.sleep(1);
	}
	throw new Error("Studio Bridge endpoint did not start listening");
}

async function receiveFrame(socket: net.Socket): Promise<DecodedStudioFrame> {
	const decoder = new StudioFrameDecoder();
	return new Promise<DecodedStudioFrame>((resolve, reject) => {
		socket.on("data", chunk => {
			try {
				const frame = decoder.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk)[0];
				if (frame !== undefined) resolve(frame);
			} catch (error) {
				reject(error);
			}
		});
		socket.once("error", reject);
	});
}

async function receiveFrames(socket: net.Socket, count: number): Promise<DecodedStudioFrame[]> {
	const decoder = new StudioFrameDecoder();
	return new Promise<DecodedStudioFrame[]>((resolve, reject) => {
		const frames: DecodedStudioFrame[] = [];
		const onData = (chunk: Buffer) => {
			try {
				frames.push(...decoder.push(chunk));
				if (frames.length >= count) {
					socket.off("data", onData);
					resolve(frames.slice(0, count));
				}
			} catch (error) {
				socket.off("data", onData);
				reject(error);
			}
		};
		socket.on("data", onData);
		socket.once("error", reject);
	});
}

async function collectFramesFor(socket: net.Socket, durationMs: number): Promise<DecodedStudioFrame[]> {
	const decoder = new StudioFrameDecoder();
	const frames: DecodedStudioFrame[] = [];
	const onData = (chunk: Buffer) => {
		frames.push(...decoder.push(chunk));
	};
	socket.on("data", onData);
	await Bun.sleep(durationMs);
	socket.off("data", onData);
	return frames;
}

/**
 * Collect with one decoder until the predicate holds or the deadline passes.
 * A second `collectFramesFor` cannot be chained after the first: its decoder
 * dies with any partially buffered frame and the next chunk starts mid-frame.
 */
async function collectFramesUntil(
	socket: net.Socket,
	satisfied: (frames: DecodedStudioFrame[]) => boolean,
	timeoutMs: number,
): Promise<DecodedStudioFrame[]> {
	const decoder = new StudioFrameDecoder();
	const frames: DecodedStudioFrame[] = [];
	const onData = (chunk: Buffer) => {
		frames.push(...decoder.push(chunk));
	};
	socket.on("data", onData);
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !satisfied(frames)) await Bun.sleep(5);
	socket.off("data", onData);
	return frames;
}

function frameStatus(frame: DecodedStudioFrame): string | undefined {
	return (frame.body as { status?: string }).status;
}

function isStudioEvent(frame: DecodedStudioFrame): boolean {
	return (frame.body as { type?: string }).type === "studio.event";
}

async function exchangeSnapshot(
	socket: net.Socket,
	requestId: string,
	runtimeEpoch = 7,
): Promise<StudioSnapshotResponse> {
	const response = receiveFrame(socket);
	socket.write(
		encodeStudioFrame(`snapshot-request:${requestId}`, runtimeEpoch, {
			type: "studio.request",
			requestId,
			runtimeEpoch,
			operation: { kind: "runtime.snapshot" },
		}),
	);
	return (await response).body as StudioSnapshotResponse;
}

function sendHello(socket: net.Socket, challenge: string, versions = [1]): void {
	socket.write(
		encodeStudioFrame("hello-request", 0, {
			type: "studio.hello",
			requestId: `request-${challenge}`,
			supportedProtocolVersions: versions,
			requiredProfile: "full-parity-v1",
			challenge,
		}),
	);
}

describe("WP-011 Studio Bridge runtime server", () => {
	test("fork grant export stays private without receipts or event sequence changes", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		const manager = SessionManager.inMemory(path.dirname(fixture.tokenFile));
		const secret = "private-bridge-fork-value";
		Object.assign(runtime.session, {
			sessionId: "session-test",
			sessionManager: manager,
			obfuscator: { getNamedSecrets: () => [{ id: "e-kept", value: secret, ephemeral: true, n: 1 }] },
		});
		const grants = new StudioForkGrantsService(
			runtime.session as AgentSession,
			runtime.runtimeId,
			runtime.runtimeEpoch,
		);
		Object.assign(runtime.services, { forkGrants: grants });
		const offer = grants.capture([], [{ type: "secret", id: "e-kept", ephemeral: true, n: 1 }]);
		offer.bind("clone-id");
		offer.dispose();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		try {
			const started = server.start(runtime);
			await waitForTokenConsumption(fixture.tokenFile);
			const socket = await connect(fixture.endpoint);
			const helloFrame = receiveFrame(socket);
			sendHello(socket, "fork-grants");
			const hello = (await helloFrame).body as StudioHelloResponse;
			expect(hello.capabilityManifest.capabilities.some(capability => capability.id === "studio.forkGrants")).toBe(
				true,
			);
			const before = await exchangeSnapshot(socket, "before-fork-grants");
			await started;
			const received = receiveFrame(socket);
			socket.write(
				encodeStudioFrame("grant-export", 7, {
					type: "studio.forkGrants.request",
					requestId: "grant-export",
					runtimeEpoch: 7,
					operation: { kind: "export", sourceSessionId: "session-test", newSessionId: "clone-id" },
				}),
			);
			const response = (await received).body as StudioForkGrantResponse<"export">;
			expect(response).toMatchObject({
				type: "studio.forkGrants.result",
				ok: true,
				result: { package: { grants: [{ value: secret }] } },
			});
			const after = await exchangeSnapshot(socket, "after-fork-grants");
			expect(after.lastEventSeq).toBe(before.lastEventSeq);
			expect(after.terminalReceipts).toEqual(before.terminalReceipts);
			expect(JSON.stringify(after)).not.toContain(secret);
		} finally {
			grants.dispose();
			await manager.close();
		}
	});
	test("authenticated language changes affect Runtime copy without receipts or event sequence changes", async () => {
		const previous = process.env.OMP_STUDIO_LOCALE;
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		setRuntimeLocale("zh");
		try {
			const started = server.start(fakeRuntime());
			await waitForTokenConsumption(fixture.tokenFile);
			const socket = await connect(fixture.endpoint);
			const helloFrame = receiveFrame(socket);
			sendHello(socket, "locale");
			const hello = (await helloFrame).body as StudioHelloResponse;
			expect(hello.capabilityManifest.capabilities.some(capability => capability.id === "studio.locale")).toBe(true);
			socket.write(encodeStudioFrame("locale-en", hello.runtimeEpoch, { type: "studio.locale", locale: "en" }));
			const english = await exchangeSnapshot(socket, "snapshot-en");
			await started;
			expect(runtimeText("Agent 提问", "Agent Question")).toBe("Agent Question");
			socket.write(encodeStudioFrame("locale-zh", hello.runtimeEpoch, { type: "studio.locale", locale: "zh" }));
			const chinese = await exchangeSnapshot(socket, "snapshot-zh");
			expect(runtimeText("Agent 提问", "Agent Question")).toBe("Agent 提问");
			expect(chinese.lastEventSeq).toBe(english.lastEventSeq);
		} finally {
			if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
			else process.env.OMP_STUDIO_LOCALE = previous;
		}
	});
	test("forking with a large draft image returns the complete editor without breaking the next snapshot", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		const data = "YWJj".repeat(360_000);
		const result = {
			forked: true,
			editorText: "草稿",
			editorImages: [{ type: "image", mimeType: "image/png", data }],
		};
		Object.assign(runtime.services.fork, { fork: async () => result });
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "large-draft");
		const { capabilityManifest } = (await hello).body as StudioHelloResponse;
		expect(capabilityManifest.capabilities.some(row => row.id === "bridge.replyParts")).toBe(true);
		const snapshot = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("start", 7, {
				type: "studio.request",
				requestId: "initial",
				runtimeEpoch: 7,
				operation: { kind: "runtime.snapshot", replyParts: true },
			}),
		);
		await snapshot;
		await started;
		const received = collectFramesUntil(
			socket,
			frames =>
				frames.some(frame => {
					const event = frame.body as { status?: string; type?: string; final?: boolean };
					return event.final === true || (!!event.status && event.status !== "accepted");
				}),
			2000,
		);
		socket.write(
			encodeStudioFrame("fork", 7, {
				type: "studio.request",
				requestId: "fork",
				runtimeEpoch: 7,
				operation: { kind: "session.fork", mode: "before-user", targetId: "prompt" },
			}),
		);
		const frames = await received;
		expect(frames.some(frame => frameStatus(frame) === "failed")).toBe(false);
		const parts = frames
			.map(frame => frame.body as { type?: string; data: string })
			.filter(body => body.type === "studio.reply.part");
		expect(parts.length).toBeGreaterThan(1);
		const reply = JSON.parse(Buffer.concat(parts.map(part => Buffer.from(part.data, "base64"))).toString());
		expect(reply.result.editorImages[0].data === data).toBe(true);
		expect(reply.result.editorText).toBe("草稿");
		const after = await exchangeSnapshot(socket, "after");
		expect(after.terminalReceipts.map(row => row.status)).toEqual(["completed"]);
		expect(JSON.stringify(after).includes("editorImages")).toBe(false);
	});

	test("workbench views return one terminal result without publishing or recording a command", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		Object.assign(runtime.session, {
			sessionId: runtime.sessionId,
			settings: Settings.isolated({ modelRoleStorage: "session" }),
		});
		Object.assign(runtime.services, {
			settings: { get: () => ({ values: {} }), snapshot: () => ({}), activation: () => ({}) },
		});
		const sessionOptions = new StudioSessionOptionsService(runtime.session);
		Object.assign(runtime.services.workbench, { execute: sessionOptions.execute.bind(sessionOptions) });
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "workbench");
		const manifest = ((await hello).body as StudioHelloResponse).capabilityManifest;
		expect(manifest.capabilities.some(row => row.id === "runtime.views.workbenchRead")).toBe(true);
		const before = await exchangeSnapshot(socket, "initial");
		await started;
		for (const [read, result] of [
			[{ kind: "runtime.settings.get" }, { values: {} }],
			[{ kind: "models.presets.list", sessionId: "session-test" }, { presets: [] }],
			[
				{ kind: "session.modelRoles.get", sessionId: "session-test" },
				{ storage: "session", target: "session", overrides: {} },
			],
		] as const) {
			const received = receiveFrame(socket);
			socket.write(
				encodeStudioFrame(read.kind, 7, {
					type: "studio.request",
					requestId: read.kind,
					runtimeEpoch: 7,
					operation: { kind: "runtime.views.workbenchRead", sessionId: "session-test", read },
				}),
			);
			expect((await received).body).toMatchObject({ type: "studio.receipt", status: "completed", result });
		}
		const turns = [
			{ question: "describe", answer: "a", images: [{ type: "image", mimeType: "image/png", data: "YWJj" }] },
		];
		Object.assign(runtime.services, {
			upgrade: { execute: async ({ topicId }: { topicId: string }) => ({ topicId, turns }) },
		});
		// Values from the sampling editor are checked once by the Runtime. A rejected edit
		// is recoverable on this same connection, like a failed service call.
		const invalid = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("sampling", 7, {
				type: "studio.request",
				requestId: "sampling",
				runtimeEpoch: 7,
				operation: { kind: "session.sampling.set", sessionId: "session-test", parameter: "topP", value: 2 },
			}),
		);
		expect((await invalid).body).toMatchObject({
			requestId: "sampling",
			type: "studio.receipt",
			status: "rejected",
			error: { code: "INVALID_ARGUMENT" },
		});
		const topic = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("topic-view", 7, {
				type: "studio.request",
				requestId: "topic-view",
				runtimeEpoch: 7,
				operation: {
					kind: "runtime.views.workbenchRead",
					sessionId: "session-test",
					read: { kind: "btw.history.read", topicId: "topic" },
				},
			}),
		);
		expect((await topic).body).toMatchObject({
			type: "studio.receipt",
			status: "completed",
			result: { topicId: "topic", turns },
		});
		// A legacy reader never negotiates reply parts. Its next read must still work.
		Object.assign(runtime.services.workbench, { execute: async () => ({ presets: ["x".repeat(1_048_576)] }) });
		const oversized = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("large-view", 7, {
				type: "studio.request",
				requestId: "large-view",
				runtimeEpoch: 7,
				operation: {
					kind: "runtime.views.workbenchRead",
					sessionId: "session-test",
					read: { kind: "models.presets.list", sessionId: "session-test" },
				},
			}),
		);
		expect((await oversized).body).toMatchObject({
			type: "studio.receipt",
			requestId: "large-view",
			status: "outcome_unknown",
			error: { code: "OUTCOME_UNKNOWN", retryable: false },
		});
		const rejected = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("stale-view", 7, {
				type: "studio.request",
				requestId: "stale-view",
				runtimeEpoch: 7,
				operation: {
					kind: "runtime.views.workbenchRead",
					sessionId: "previous-session",
					read: { kind: "models.presets.list", sessionId: "previous-session" },
				},
			}),
		);
		expect((await rejected).body).toMatchObject({ status: "rejected", error: { code: "COMMAND_BLOCKED" } });
		const after = await exchangeSnapshot(socket, "after-views");
		expect(after.lastEventSeq).toBe(before.lastEventSeq);
	});
	test("worktree progress and cancellation bypass an outstanding create receipt", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		const sessionId = runtime.sessionId;
		const operationId = crypto.randomUUID();
		Object.assign(runtime.session, { settings: Settings.isolated() });
		const release = Promise.withResolvers<void>();
		let cancelled = false;
		Object.assign(runtime.services.workbench, {
			async execute(op: SessionWorktreeOperation) {
				if (op.kind === "worktrees.session.create") {
					await release.promise;
					if (cancelled) throw new SessionControlError("COMMAND_BLOCKED", "Cancelled");
					throw Error("Create was not cancelled");
				}
				if (op.kind === "worktrees.session.create.status")
					return {
						operationId: op.operationId,
						phase: op.operationId === operationId ? "checking-out" : "unknown",
					};
				if (op.kind === "worktrees.session.create.cancel") {
					if (op.operationId === operationId) cancelled = true;
					return { cancelled: op.operationId === operationId };
				}
				throw Error("Unexpected worktree operation");
			},
		});
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "worktree-create");
		await hello;
		await exchangeSnapshot(socket, "initial");
		await started;
		const send = (requestId: string, operation: object) => {
			socket.write(
				encodeStudioFrame(requestId, 7, { type: "studio.request", requestId, runtimeEpoch: 7, operation }),
			);
		};
		const terminal = async (requestId: string) => {
			const match = (frame: DecodedStudioFrame) => {
				const body = frame.body as { requestId?: string; status?: string };
				return body.requestId === requestId && body.status !== "accepted";
			};
			const frames = await collectFramesUntil(socket, batch => batch.some(match), 1500);
			return frames.find(match)?.body;
		};
		try {
			const accepted = receiveFrame(socket);
			send("create", { kind: "worktrees.session.create", sessionId, operationId });
			expect((await accepted).body).toMatchObject({ requestId: "create", status: "accepted" });
			const read = { kind: "worktrees.session.create.status", sessionId, operationId };
			const cancel = { kind: "worktrees.session.create.cancel", sessionId, operationId };
			for (const [requestId, operation, result] of [
				["view", { kind: "runtime.views.workbenchRead", sessionId, read }, { operationId, phase: "checking-out" }],
				["other", { ...cancel, operationId: crypto.randomUUID() }, { cancelled: false }],
				["poll", read, { operationId, phase: "checking-out" }],
				["cancel", cancel, { cancelled: true }],
			] as const) {
				const replies = terminal(requestId);
				send(requestId, operation);
				expect(await replies).toMatchObject({ requestId, status: "completed", result });
			}
			const finished = terminal("create");
			release.resolve();
			expect(await finished).toMatchObject({
				requestId: "create",
				status: "failed",
				error: { code: "COMMAND_BLOCKED" },
			});
		} finally {
			release.resolve();
		}
	});
	test("Computer query and increment use private envelopes without command receipts or Studio event sequence", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		let listener: ((event: ComputerWorkspaceChange) => void) | undefined;
		Object.assign(runtime.services, {
			workbench: {
				...runtime.services.workbench,
				computerWorkspace: {
					subscribe(callback: (event: ComputerWorkspaceChange) => void) {
						listener = callback;
						return () => {};
					},
					async query(operation: { sessionId: string }) {
						return { sessionId: operation.sessionId, revision: 99 };
					},
				},
			},
		});
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "computer-query");
		await hello;
		const snapshot = await exchangeSnapshot(socket, "initial");
		await started;
		const received = receiveFrames(socket, 2);
		socket.write(
			encodeStudioFrame("computer-read", 7, {
				type: "computer.query",
				requestId: "computer-read",
				runtimeEpoch: 7,
				operation: { kind: "computer.workspace.get", sessionId: "session-test" },
			}),
		);
		listener?.({ kind: "reset", sessionId: "session-test", revision: 100 });
		const frames = await received;
		expect(frames.map(frame => (frame.body as { type: string }).type).sort()).toEqual([
			"computer.event",
			"computer.result",
		]);
		expect(frames.find(frame => (frame.body as { type: string }).type === "computer.event")?.body).toMatchObject({
			stateVersion: snapshot.snapshot.stateVersion,
			event: { revision: 100 },
		});
		expect(frames.find(frame => (frame.body as { type: string }).type === "computer.result")?.body).toMatchObject({
			requestId: "computer-read",
			ok: true,
			result: { revision: 99 },
		});
	});
	test("writeStudioReply falls back to outcome_unknown above maxBytes and stops when the socket closes mid-reply", () => {
		const oversizedFrames: Buffer[] = [];
		writeStudioReply(
			"oversized-parts",
			7,
			{
				type: "studio.receipt",
				requestId: "oversized-parts",
				runtimeEpoch: 7,
				stateVersion: 1,
				status: "completed",
				result: { payload: "x".repeat(STUDIO_REPLY_LIMITS.maxBytes) },
			},
			true,
			frame => {
				oversizedFrames.push(frame);
				return true;
			},
		);
		expect(oversizedFrames).toHaveLength(1);
		const decoder = new StudioFrameDecoder();
		const [decoded] = decoder.push(oversizedFrames[0]!);
		expect(decoded?.body).toMatchObject({
			type: "studio.receipt",
			requestId: "oversized-parts",
			status: "outcome_unknown",
			error: { code: "OUTCOME_UNKNOWN", retryable: false },
		});
		expect(decoded).toBeDefined();
		const body = decoded!.body as Record<string, unknown>;
		expect("result" in body).toBe(false);

		const partialFrames: Buffer[] = [];
		writeStudioReply(
			"aborted-parts",
			7,
			{
				type: "studio.receipt",
				requestId: "aborted-parts",
				runtimeEpoch: 7,
				stateVersion: 1,
				status: "completed",
				result: { payload: "y".repeat(STUDIO_REPLY_LIMITS.partBytes * 3) },
			},
			true,
			frame => {
				partialFrames.push(frame);
				return false;
			},
		);
		expect(partialFrames).toHaveLength(1);
	});

	test("authenticates hello, consumes the token file, and reports only implemented capability grade", async () => {
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile, {
			now: () => new Date("2026-08-11T00:00:00.000Z"),
		});
		servers.push(server);
		const started = server.start(fakeRuntime());
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const responsePromise = receiveFrame(socket);
		sendHello(socket, "challenge-one");
		const responseFrame = await responsePromise;
		const response = responseFrame.body as StudioHelloResponse;
		const snapshot = await exchangeSnapshot(socket, "snapshot-one");
		await started;
		expect(response.runtimeInstanceId).toBe("runtime-instance-test");
		expect(response.runtimeEpoch).toBe(7);
		expect(response.upstreamVersion).toBe(VERSION);
		// The `studio.<n>` suffix is derived from `omp-patch/patches/series.json` and
		// bumps whenever fork content changes, so assert the composition rather than
		// the number. The exact value is pinned outside this tree:
		// `scripts/build-omp-host.mjs` refuses to package unless the constant, the
		// series, and the probed binary all agree.
		expect(response.runtimeVersion).toMatch(new RegExp(`^${VERSION.replace(/\./gu, "\\.")}-studio\\.\\d+$`, "u"));
		expect(responseFrame.header.runtimeEpoch).toBe(response.runtimeEpoch);
		expect(response.capabilityManifest.profile).toBe("limited");
		const capabilityIds = response.capabilityManifest.capabilities.map(entry => entry.id);
		expect(capabilityIds).toContain("runtime.shutdown");
		expect(capabilityIds).toContain("live.start");
		expect(capabilityIds).toContain("operator.manifest.get");
		expect(capabilityIds).toContain("session.history");
		expect(capabilityIds).toContain("session.transcript.read");
		expect(capabilityIds).toContain("session.modelRoles.get");
		expect(capabilityIds).not.toContain("live.audio.start");
		for (const id of ["live.audio.prepare", "btw.aside"]) {
			expect(response.capabilityManifest.capabilities.find(entry => entry.id === id)?.version).toBe(2);
		}
		expect(new Set(capabilityIds).size).toBe(capabilityIds.length);
		expect(response.capabilityManifest.capabilities.find(entry => entry.id === "live.start")).toMatchObject({
			grade: "limited",
		});
		expect(response.capabilityManifest.capabilities.find(entry => entry.id === "loop.enable")).toMatchObject({
			grade: "limited",
			limitations: ["Token limits are unsupported; use turns or minutes"],
		});
		expect(response.challengeProof).toBe(
			createChallengeProof(fixture.token, "challenge-one", "runtime-instance-test"),
		);
		expect(snapshot).toEqual({
			type: "studio.snapshot",
			requestId: "snapshot-one",
			snapshot: {
				runtimeId: "runtime-instance-test",
				runtimeEpoch: 7,
				stateVersion: 0,
				sessionId: "session-test",
				workerResidency: "active",
				workerGeneration: 0,
				sessionCapabilities: { browser: { active: false }, computer: { active: false } },
				isStreaming: false,
				isCompacting: false,
				waitingForApproval: false,
				ptyInputWaits: [],
				activeMode: "normal",
				approvalMode: "yolo",
				pause: { paused: false },
				live: { status: "off" },
				pendingMessages: 0,
				scheduledPromptsCount: 0,
				activeCommandIds: [],
				agentsRevision: 0,
				jobsRevision: 0,
				modelCatalogRevision: 0,
				agents: [],
				jobs: [],
				runtimeIdentity: {
					current: expect.objectContaining({ version: VERSION }),
					history: [expect.objectContaining({ version: VERSION })],
				},
				telemetry: {
					sessionId: "session-test",
					capturedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
					tokens: {
						input: 0,
						output: 0,
						reasoning: 0,
						cacheRead: 0,
						cacheWrite: 0,
						total: 0,
						cost: 0,
					},
					context: null,
					generationSpeed: { turns: [] },
					unavailableReason: "model_context_unknown",
				},
			},
			commandManifestHash: expect.stringMatching(/^sha256:/),
			capabilityHash: expect.stringMatching(/^sha256:/),
			lastEventSeq: 0,
			messagesCursor: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
			terminalReceipts: [],
		});
		expect(await fileExists(fixture.tokenFile)).toBe(false);
	});

	test("executes pause/resume with receipts, state events, pause epoch fencing, and replay", async () => {
		const fixture = await bridgeFixture();
		const runtime = fakeRuntime();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-pause");
		await hello;
		await exchangeSnapshot(socket, "snapshot-pause");
		await started;

		const pausedFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("pause-request", 7, {
				type: "studio.request",
				requestId: "pause-one",
				runtimeEpoch: 7,
				expectedStateVersion: 0,
				idempotencyKey: "pause-key",
				operation: { kind: "runtime.pause" },
			}),
		);
		const [pauseAccepted, pauseEvent, pauseCompleted] = await pausedFrames;
		expect((pauseAccepted!.body as { status: string }).status).toBe("accepted");
		expect((pauseEvent!.body as { event: { snapshot: { pause: unknown } } }).event.snapshot.pause).toEqual({
			paused: true,
			pauseEpoch: 1,
			pausedAt: expect.any(String),
		});
		expect((pauseCompleted!.body as { status: string; result: { pauseEpoch: number } }).status).toBe("completed");
		expect((pauseCompleted!.body as { result: { pauseEpoch: number } }).result.pauseEpoch).toBe(1);

		const staleResponse = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("resume-stale", 7, {
				type: "studio.request",
				requestId: "resume-stale",
				runtimeEpoch: 7,
				expectedStateVersion: 1,
				operation: { kind: "runtime.resume", expectedPauseEpoch: 0 },
			}),
		);
		expect((await staleResponse).body).toMatchObject({
			status: "rejected",
			error: { code: "STATE_VERSION_CONFLICT", details: { reason: "STALE_PAUSE_EPOCH" } },
		});

		const resumedFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("resume-request", 7, {
				type: "studio.request",
				requestId: "resume-one",
				runtimeEpoch: 7,
				expectedStateVersion: 1,
				operation: { kind: "runtime.resume", expectedPauseEpoch: 1 },
			}),
		);
		const [, resumeEvent, resumeCompleted] = await resumedFrames;
		expect((resumeEvent!.body as { event: { snapshot: { pause: unknown } } }).event.snapshot.pause).toEqual({
			paused: false,
		});
		expect((resumeCompleted!.body as { status: string }).status).toBe("completed");

		const replayResponse = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("pause-replay", 7, {
				type: "studio.request",
				requestId: "pause-replay",
				runtimeEpoch: 7,
				idempotencyKey: "pause-key",
				operation: { kind: "runtime.pause" },
			}),
		);
		expect((await replayResponse).body).toMatchObject({ status: "completed", requestId: "pause-replay" });
	});

	test("executes queue.enqueue with truthful receipts and rejects session.drop with INTERACTION_REQUIRED", async () => {
		const fixture = await bridgeFixture();
		const { runtime, session } = sessionControlRuntime();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-session-control");
		await hello;
		await exchangeSnapshot(socket, "snapshot-session-control");
		await started;

		const enqueueFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("enqueue-request", 7, {
				type: "studio.request",
				requestId: "enqueue-one",
				runtimeEpoch: 7,
				expectedStateVersion: 0,
				idempotencyKey: "enqueue-key",
				operation: { kind: "queue.enqueue", text: "run the checks" },
			}),
		);
		const [enqueueAccepted, enqueueEvent, enqueueCompleted] = await enqueueFrames;
		expect((enqueueAccepted!.body as { status: string }).status).toBe("accepted");
		expect(
			(enqueueEvent!.body as { event: { snapshot: { pendingMessages: number } } }).event.snapshot.pendingMessages,
		).toBe(1);
		expect((enqueueCompleted!.body as { status: string }).status).toBe("completed");
		expect((enqueueCompleted!.body as { result: { queued: true; pendingMessages: number } }).result).toEqual({
			queued: true,
			pendingMessages: 1,
		});
		expect(session.followUpCalls).toBe(1);

		const dropFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("drop-request", 7, {
				type: "studio.request",
				requestId: "drop-one",
				runtimeEpoch: 7,
				operation: { kind: "session.drop" },
			}),
		);
		const [dropAccepted, stateChanged, interactionRequired] = await dropFrames;
		expect(dropAccepted!.body).toMatchObject({ status: "accepted" });
		expect((stateChanged!.body as { event: { kind: string } }).event.kind).toBe("state.changed");
		const interaction = (
			interactionRequired!.body as {
				event: { request: { interactionId: string; commandId: string } };
			}
		).event.request;
		const cancelled = receiveFrames(socket, 4);
		socket.write(
			encodeStudioFrame("drop-cancel", 7, {
				type: "studio.request",
				requestId: "drop-cancel",
				runtimeEpoch: 7,
				operation: {
					kind: "interaction.respond",
					interactionId: interaction.interactionId,
					commandId: interaction.commandId,
					decision: "cancel",
				},
			}),
		);
		const cancelledFrames = await cancelled;
		expect(cancelledFrames.map(frame => (frame.body as { type: string }).type)).toContain("studio.event");
		expect(cancelledFrames.map(frame => (frame.body as { requestId?: string }).requestId)).toContain("drop-cancel");
		expect(cancelledFrames.map(frame => (frame.body as { requestId?: string }).requestId)).toContain("drop-one");
		// The Runtime emits an interaction.resolved event on cancel so the Host
		// can clear its pending card (plan §1.2).
		expect(
			cancelledFrames.some(
				frame =>
					(frame.body as { event?: { kind?: string; outcome?: string } }).event?.kind === "interaction.resolved" &&
					(frame.body as { event?: { outcome?: string } }).event?.outcome === "cancelled",
			),
		).toBe(true);
	});

	test("rejects an unsupported protocol without authenticating", async () => {
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(fakeRuntime()).catch(error => error as Error);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
		sendHello(socket, "challenge-version", [2]);
		await closed;
		await server.stop();
		expect(await started).toBeInstanceOf(Error);
	});

	test("closes an oversized frame before body allocation", async () => {
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(fakeRuntime()).catch(error => error as Error);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
		const prefix = Buffer.alloc(4);
		prefix.writeUInt32BE(1024 * 1024 + 1);
		socket.write(prefix);
		await closed;
		await server.stop();
		expect(await started).toBeInstanceOf(Error);
	});

	test("reconnects with a fresh challenge and the same process identity", async () => {
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(fakeRuntime());
		await waitForTokenConsumption(fixture.tokenFile);
		const first = await connect(fixture.endpoint);
		const firstResponse = receiveFrame(first);
		sendHello(first, "challenge-first");
		expect(((await firstResponse).body as StudioHelloResponse).challengeProof).toBe(
			createChallengeProof(fixture.token, "challenge-first", "runtime-instance-test"),
		);
		const firstSnapshot = await exchangeSnapshot(first, "snapshot-first");
		await started;
		const firstClosed = new Promise<void>(resolve => first.once("close", () => resolve()));
		first.destroy();
		await firstClosed;

		const second = await connect(fixture.endpoint);
		const secondResponse = receiveFrame(second);
		sendHello(second, "challenge-second");
		const response = (await secondResponse).body as StudioHelloResponse;
		const secondSnapshot = await exchangeSnapshot(second, "snapshot-second");
		expect(response.runtimeInstanceId).toBe("runtime-instance-test");
		expect(response.runtimeEpoch).toBe(7);
		expect(response.challengeProof).toBe(
			createChallengeProof(fixture.token, "challenge-second", "runtime-instance-test"),
		);
		expect(secondSnapshot.snapshot).toEqual(firstSnapshot.snapshot);
	});

	test("a command accepted on an old socket never writes its receipt to a reconnected socket", async () => {
		const fixture = await bridgeFixture();
		const { runtime, session } = sessionControlRuntime();
		const control = session as {
			queuedMessageCount: number;
			followUpCalls: number;
			followUp(text: string): Promise<void>;
		};
		const release = Promise.withResolvers<void>();
		control.followUp = async () => {
			control.followUpCalls += 1;
			await release.promise;
			control.queuedMessageCount += 1;
		};
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const first = await connect(fixture.endpoint);
		const firstHello = receiveFrame(first);
		sendHello(first, "challenge-old-command");
		await firstHello;
		await exchangeSnapshot(first, "snapshot-old-command");
		await started;

		const accepted = receiveFrame(first);
		first.write(
			encodeStudioFrame("old-enqueue", 7, {
				type: "studio.request",
				requestId: "old-enqueue",
				runtimeEpoch: 7,
				operation: { kind: "queue.enqueue", text: "delayed" },
			}),
		);
		expect((await accepted).body).toMatchObject({ requestId: "old-enqueue", status: "accepted" });
		const firstClosed = new Promise<void>(resolve => first.once("close", () => resolve()));
		first.destroy();
		await firstClosed;

		const second = await connect(fixture.endpoint);
		const secondHello = receiveFrame(second);
		sendHello(second, "challenge-new-command");
		await secondHello;
		await exchangeSnapshot(second, "snapshot-new-command");
		const collected = collectFramesFor(second, 200);
		release.resolve();
		const frames = await collected;
		expect(frames.some(frame => (frame.body as { type?: string }).type === "studio.event")).toBe(true);
		expect(
			frames.some(
				frame =>
					(frame.body as { type?: string }).type === "studio.receipt" &&
					(frame.body as { requestId?: string }).requestId === "old-enqueue",
			),
		).toBe(false);
	});

	test("rejects a snapshot request fenced to a stale Runtime epoch", async () => {
		const fixture = await bridgeFixture();
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(fakeRuntime()).catch(error => error as Error);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-stale");
		await hello;
		const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
		socket.write(
			encodeStudioFrame("snapshot-request:stale", 6, {
				type: "studio.request",
				requestId: "snapshot-stale",
				runtimeEpoch: 6,
				operation: { kind: "runtime.snapshot" },
			}),
		);
		await closed;
		await server.stop();
		expect(await started).toBeInstanceOf(Error);
	});

	test("permissions.mode.set persists on demand and overrides otherwise; snapshot reflects the mode", async () => {
		const fixture = await bridgeFixture();
		let flushed = 0;
		const settings = Settings.isolated({ "tools.approvalMode": "yolo" });
		vi.spyOn(settings, "flush").mockImplementation(async () => {
			flushed += 1;
		});
		const session = {
			isStreaming: false,
			isCompacting: false,
			queuedMessageCount: 0,
			getPlanModeState: () => undefined,
			getGoalModeState: () => undefined,
			getVibeModeState: () => undefined,
			getPreciseModeState: () => undefined,
			getAgentId: () => undefined,
			settings,
		};
		const runtime = {
			runtimeId: "runtime-instance-test",
			runtimeEpoch: 7,
			sessionId: "session-test",
			session,
			services: {
				pause: new StudioPauseService(new AgentPauseGate()),
				loop: fakeLoopService(),
				live: new StudioLiveService(),
				...fakeExtendedServices(session),
			},
		} as unknown as StudioHostRuntime;
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-permissions");
		await hello;
		await exchangeSnapshot(socket, "snapshot-permissions");
		await started;

		const persistFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("permissions-persist", 7, {
				type: "studio.request",
				requestId: "perm-persist",
				runtimeEpoch: 7,
				operation: { kind: "permissions.mode.set", mode: "write", persist: true },
			}),
		);
		const [persistAccepted, stateEvent, persistCompleted] = await persistFrames;
		expect(persistAccepted!.body).toMatchObject({ status: "accepted" });
		expect((stateEvent!.body as { event: { snapshot: { approvalMode: string } } }).event.snapshot.approvalMode).toBe(
			"write",
		);
		expect(persistCompleted!.body).toMatchObject({
			status: "completed",
			result: { mode: "write", persisted: true },
		});
		expect(cfgToolsApprovalMode.get(settings)).toBe("write");
		expect(flushed).toBe(1);

		const overrideFrames = receiveFrames(socket, 3);
		socket.write(
			encodeStudioFrame("permissions-override", 7, {
				type: "studio.request",
				requestId: "perm-override",
				runtimeEpoch: 7,
				operation: { kind: "permissions.mode.set", mode: "always-ask", persist: false },
			}),
		);
		const [, overrideStateEvent, overrideCompleted] = await overrideFrames;
		expect(
			(overrideStateEvent!.body as { event: { snapshot: { approvalMode: string } } }).event.snapshot.approvalMode,
		).toBe("always-ask");
		expect(overrideCompleted!.body).toMatchObject({
			status: "completed",
			result: { mode: "always-ask", persisted: false },
		});
		expect(flushed).toBe(1); // non-persistent override never flushes

		// An invalid mode is a frame-level protocol violation: the server
		// closes the socket instead of answering a malformed request.
		const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
		socket.write(
			encodeStudioFrame("permissions-invalid", 7, {
				type: "studio.request",
				requestId: "perm-invalid",
				runtimeEpoch: 7,
				operation: { kind: "permissions.mode.set", mode: "root", persist: false },
			}),
		);
		await closed;
	});

	test("core.abort completes while core.prompt still holds the serial dispatch queue", async () => {
		const fixture = await bridgeFixture();
		const { runtime, session } = sessionControlRuntime();
		const control = session as {
			abortCalls: number;
			prompt(text: string): Promise<boolean>;
			abort(): Promise<void>;
		};
		const releasePrompt = Promise.withResolvers<void>();
		control.abortCalls = 0;
		control.prompt = async () => {
			await releasePrompt.promise;
			return true;
		};
		control.abort = async () => {
			control.abortCalls += 1;
		};
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-abort-during-prompt");
		await hello;
		await exchangeSnapshot(socket, "snapshot-abort-during-prompt");
		await started;

		const promptAccepted = receiveFrame(socket);
		socket.write(
			encodeStudioFrame("prompt-held", 7, {
				type: "studio.request",
				requestId: "prompt-held",
				runtimeEpoch: 7,
				operation: { kind: "core.prompt", text: "retry me" },
			}),
		);
		expect((await promptAccepted).body).toMatchObject({ requestId: "prompt-held", status: "accepted" });

		socket.write(
			encodeStudioFrame("abort-now", 7, {
				type: "studio.request",
				requestId: "abort-now",
				runtimeEpoch: 7,
				operation: { kind: "core.abort" },
			}),
		);
		const abortFrames = await collectFramesFor(socket, 400);
		expect(control.abortCalls).toBe(1);
		expect(
			abortFrames.some(
				frame =>
					(frame.body as { requestId?: string; status?: string }).requestId === "abort-now" &&
					(frame.body as { status?: string }).status === "completed",
			),
		).toBe(true);
		expect(
			abortFrames.some(
				frame =>
					(frame.body as { requestId?: string; status?: string }).requestId === "prompt-held" &&
					(frame.body as { status?: string }).status === "completed",
			),
		).toBe(false);

		releasePrompt.resolve();
		const promptDone = await collectFramesFor(socket, 200);
		expect(
			promptDone.some(
				frame =>
					(frame.body as { requestId?: string; status?: string }).requestId === "prompt-held" &&
					(frame.body as { status?: string }).status === "completed",
			),
		).toBe(true);
	});

	for (const operation of [
		{ kind: "job.cancel", jobId: "running-job", expectedGeneration: 1 },
		{ kind: "agent.kill", agentId: "running-agent", expectedGeneration: 1 },
		{ kind: "btw.ask", question: "What has changed?" },
	]) {
		test(`${operation.kind} completes before a held main prompt`, async () => {
			const fixture = await bridgeFixture();
			const { runtime, session } = sessionControlRuntime();
			const releasePrompt = Promise.withResolvers<void>();
			Object.assign(session, {
				prompt: async () => {
					await releasePrompt.promise;
					return true;
				},
			});
			let interrupts = 0;
			const interrupt = async () => {
				interrupts++;
				return { completed: true };
			};
			Object.assign(runtime.services.jobs, { cancel: interrupt });
			Object.assign(runtime.services.agents, { kill: interrupt });
			Object.assign(runtime.services.btw, { ask: interrupt });
			const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile);
			servers.push(server);
			const started = server.start(runtime);
			await waitForTokenConsumption(fixture.tokenFile);
			const socket = await connect(fixture.endpoint);
			const hello = receiveFrame(socket);
			sendHello(socket, "challenge-mid-turn");
			await hello;
			await exchangeSnapshot(socket, "snapshot-mid-turn");
			await started;
			try {
				const accepted = receiveFrame(socket);
				socket.write(
					encodeStudioFrame("held-main", 7, {
						type: "studio.request",
						requestId: "held-main",
						runtimeEpoch: 7,
						operation: { kind: "core.prompt", text: "keep running" },
					}),
				);
				expect((await accepted).body).toMatchObject({ requestId: "held-main", status: "accepted" });
				socket.write(
					encodeStudioFrame("interrupt", 7, {
						type: "studio.request",
						requestId: "interrupt",
						runtimeEpoch: 7,
						operation,
					}),
				);
				const frames = await collectFramesFor(socket, 400);
				expect(interrupts).toBe(1);
				expect(
					frames.some(frame => {
						const body = frame.body as { requestId?: string; status?: string };
						return body.requestId === "interrupt" && body.status === "completed";
					}),
				).toBe(true);
				expect(
					frames.some(frame => {
						const body = frame.body as { requestId?: string; status?: string };
						return body.requestId === "held-main" && body.status === "completed";
					}),
				).toBe(false);
			} finally {
				releasePrompt.resolve();
			}
			const finished = await collectFramesFor(socket, 100);
			expect(
				finished.some(frame => {
					const body = frame.body as { requestId?: string; status?: string };
					return body.requestId === "held-main" && body.status === "completed";
				}),
			).toBe(true);
		});
	}

	test("a peer that never drains stops the outbound event backlog from growing", async () => {
		const fixture = await bridgeFixture();
		const { runtime } = sessionControlRuntime();
		// Pad the roster so one state.changed frame is worth measuring against the
		// budget; the bare fixture snapshot is well under a kilobyte.
		const padding = "y".repeat(64 * 1024);
		const agents = runtime.services.agents as unknown as { list: () => unknown[] };
		agents.list = () => [
			{
				agentId: "agent-padded",
				generation: 1,
				kind: "task",
				displayName: padding,
				status: "idle",
				updatedAt: "2026-08-11T00:00:00.000Z",
				hasTranscript: false,
			},
		];
		const budget = 128 * 1024;
		const requests = 40;
		let baseline: number | undefined;
		let peakPending = 0;
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile, {
			maxOutboundEventBytes: budget,
			// Model a peer that reads nothing: every byte written after the initial
			// snapshot is still outstanding. A real socket only reports a backlog
			// once its kernel buffer fills, which no fast test can arrange.
			pendingOutboundBytes: socket => {
				baseline ??= socket.bytesWritten;
				const pending = socket.bytesWritten - baseline;
				peakPending = Math.max(peakPending, pending);
				return pending;
			},
		});
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-backlog");
		await hello;
		await exchangeSnapshot(socket, "snapshot-backlog");
		await started;

		const collected = collectFramesUntil(
			socket,
			frames => frames.filter(frame => frameStatus(frame) === "completed").length >= requests,
			5_000,
		);
		for (let index = 0; index < requests; index++) {
			socket.write(
				encodeStudioFrame(`enqueue-backlog-${index}`, 7, {
					type: "studio.request",
					requestId: `enqueue-backlog-${index}`,
					runtimeEpoch: 7,
					operation: { kind: "queue.enqueue", text: `queued ${index}` },
				}),
			);
		}
		const frames = await collected;
		// Unbudgeted, 40 padded snapshots leave >2.5 MiB pending on the socket.
		expect(peakPending).toBeLessThan(budget + 3 * padding.length);
		expect(frames.filter(isStudioEvent).length).toBeLessThan(requests);
		expect(frames.filter(frame => frameStatus(frame) === "completed")).toHaveLength(requests);
	});

	test("serves snapshots and receipts while congested events are dropped, leaving an eventSeq gap", async () => {
		const fixture = await bridgeFixture();
		const { runtime } = sessionControlRuntime();
		let congested = true;
		const server = new StudioBridgeServer(fixture.endpoint, fixture.tokenFile, {
			maxOutboundEventBytes: 4096,
			pendingOutboundBytes: () => (congested ? 1024 * 1024 : 0),
		});
		servers.push(server);
		const started = server.start(runtime);
		await waitForTokenConsumption(fixture.tokenFile);
		const socket = await connect(fixture.endpoint);
		const hello = receiveFrame(socket);
		sendHello(socket, "challenge-congested");
		await hello;
		// Hello and snapshot writes are never budgeted: a dropped receipt has no
		// resync remedy and would hang its request until the timeout.
		const snapshot = await exchangeSnapshot(socket, "snapshot-congested");
		expect(snapshot.snapshot.stateVersion).toBe(0);
		await started;

		const droppedRun = collectFramesUntil(
			socket,
			frames => frames.filter(frame => frameStatus(frame) === "completed").length >= 1,
			2_000,
		);
		socket.write(
			encodeStudioFrame("enqueue-congested", 7, {
				type: "studio.request",
				requestId: "enqueue-congested",
				runtimeEpoch: 7,
				operation: { kind: "queue.enqueue", text: "queued while congested" },
			}),
		);
		const droppedFrames = await droppedRun;
		expect(droppedFrames.map(frameStatus)).toEqual(["accepted", "completed"]);
		expect(droppedFrames.filter(isStudioEvent)).toHaveLength(0);

		congested = false;
		const recoveredRun = collectFramesUntil(socket, frames => frames.some(isStudioEvent), 2_000);
		socket.write(
			encodeStudioFrame("enqueue-recovered", 7, {
				type: "studio.request",
				requestId: "enqueue-recovered",
				runtimeEpoch: 7,
				operation: { kind: "queue.enqueue", text: "queued after recovery" },
			}),
		);
		const recovered = (await recoveredRun).filter(isStudioEvent);
		expect(recovered).toHaveLength(1);
		// eventSeq 1 was dropped: the Host sees the gap and re-requests a snapshot.
		expect(recovered[0]!.body as { eventSeq: number; event: { kind: string } }).toMatchObject({
			eventSeq: 2,
			event: { kind: "state.changed" },
		});
	});
});

beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
});
