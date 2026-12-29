import { capabilityVersion } from "./bridge-capabilities";
import { StudioDomainError } from "./domain-error";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import { logger, VERSION } from "@oh-my-pi/pi-utils";
import { RUNTIME_VIEW_KINDS } from "./runtime-views-protocol";
import { CONTEXT_VIEW_KINDS } from "./context-view-protocol";
import { isComputerWorkspaceQuery, type ComputerWorkspaceQuery } from "./computer-workspace-protocol";
import { SessionControlError } from "./services/session-control-service";
import { setRuntimeLocale } from "./locale";
import { forkGrantFailure } from "./services/fork-grants-service";
import { STUDIO_RUNTIME_READY_TIMEOUT_MS } from "./generated/contracts/protocol";
import type {
	StudioForkGrantRequest,
	StudioForkGrantResultMap,
	StudioProtocolError,
} from "./generated/contracts/protocol";
import { isConcurrentStudioOperation } from "./command-arbiter";
import { StudioBridgeDispatcher } from "./bridge-dispatcher";
import {
	createChallengeProof,
	encodeStudioFrame,
	writeStudioReply,
	parseStudioHelloRequest,
	parseStudioRequest,
	STUDIO_IMPLEMENTED_CAPABILITIES,
	STUDIO_LIMITED_CAPABILITIES,
	STUDIO_PROTOCOL_VERSION,
	StudioFrameDecoder,
	StudioFrameError,
	type StudioHelloResponse,
	type StudioRequest,
	type StudioReceipt,
	stableImplementedManifestHash,
} from "./bridge-protocol";
import { StudioStateProjector } from "./state-projector";
import type { StudioBridgeLifecycle, StudioHostRuntime } from "./studio-host-mode";

const UPSTREAM_COMMIT = "b5d5c0788df0edc83b960a1765eae2158de9b53e";
/**
 * Must match `omp-patch/patches/series.json` `patchsetVersion`. The Runtime
 * reports `${VERSION}-${PATCHSET_VERSION}` in its Studio Hello, and packaging
 * refuses to sign an artifact whose probed identity disagrees with the series,
 * so a stale value here fails the build (see `scripts/build-omp-host.mjs`).
 */
const PATCHSET_VERSION = "studio.11";

/** Reads and interrupts must not wait for `core.prompt` to finish. Prompt holds
 *  `#dispatchQueue` for the whole turn, including 503 auto-retry backoff. */
const CONCURRENT_DISPATCH_OPERATION_KINDS = new Set<string>([
	"runtime.shutdown",
	...CONTEXT_VIEW_KINDS,
	...RUNTIME_VIEW_KINDS,
	"session.owner.update",
	"runtime.snapshot",
	"session.transcript.read",
	"session.transcript.readBlock",
	"agent.conversation.read",
	"interaction.respond",
	"tui.transfer",
]);

/**
 * Outbound budget for event frames on the single authenticated socket. A slow
 * Electron peer otherwise makes Node retain every pending Buffer without bound,
 * because `socket.write()`'s back-pressure signal is the only thing that says so.
 *
 * `DEFAULT_MAX_CONTROL_FRAME_BYTES` (bridge-protocol) caps one frame at 1 MiB, so
 * the budget has to clear several maximum-size frames before it can call a peer
 * congested — a `conversation.tool.updated` carrying a build log plus the
 * `state.changed` behind it are normal traffic, not a stall. 8 MiB is that mark:
 * eight worst-case frames of headroom, and small enough that a wedged peer cannot
 * grow the Runtime's heap by more than one screenful of pending output.
 *
 * Dropping an event opens an `eventSeq` gap, which the Host turns into a resync
 * plus a fresh snapshot request (`StudioRuntimeSessionController`); receipts and
 * snapshot responses are never budgeted, because a dropped receipt has no such
 * remedy and would hang its request until the timeout.
 */
const DEFAULT_MAX_OUTBOUND_EVENT_BYTES = 8 * 1024 * 1024;

export interface StudioBridgeServerOptions {
	handshakeTimeoutMs?: number;
	now?: () => Date;
	/** Outbound event-frame budget in bytes; tests shrink it. */
	maxOutboundEventBytes?: number;
	/**
	 * Pending outbound bytes on the authenticated socket. Defaults to the socket's
	 * own `writableLength`. Injectable because a real socket only reports a backlog
	 * once kernel buffers fill, which no fast test can arrange.
	 */
	pendingOutboundBytes?: (socket: net.Socket) => number;
}

/** Log categories, never request payloads or potentially secret-bearing error messages. */
function bridgeErrorCategory(error: unknown): string {
	if (error instanceof StudioFrameError) return "frame";
	if (error instanceof SyntaxError) return "syntax";
	if (error instanceof TypeError) return "type";
	if (error instanceof RangeError) return "range";
	return error instanceof Error ? "runtime" : typeof error;
}

async function consumeBridgeToken(tokenFile: string): Promise<string> {
	const claimed = `${tokenFile}.claimed-${process.pid}-${crypto.randomUUID()}`;
	await fs.rename(tokenFile, claimed);
	try {
		const token = await fs.readFile(claimed, "utf8");
		if (token.length === 0) throw new Error("Studio Bridge token is empty");
		return token;
	} finally {
		await fs.rm(claimed, { force: true });
	}
}

export class StudioBridgeServer implements StudioBridgeLifecycle {
	readonly #endpoint: string;
	readonly #tokenFile: string;
	readonly #handshakeTimeoutMs: number;
	readonly #now: () => Date;
	readonly #maxOutboundEventBytes: number;
	readonly #pendingOutboundBytes: (socket: net.Socket) => number;
	readonly #sockets = new Set<net.Socket>();
	#server: net.Server | undefined;
	#authenticatedSocket: net.Socket | undefined;
	#congested = false;
	#droppedEvents = 0;
	#token: string | undefined;
	#runtime: StudioHostRuntime | undefined;
	#projector: StudioStateProjector | undefined;
	#dispatcher: StudioBridgeDispatcher | undefined;
	#unsubscribeProjector: (() => void) | undefined;
	#unsubscribeComputer: (() => void) | undefined;
	#unsubscribeTimeTravel: (() => void) | undefined;
	#timeTravelCapture = false;
	#dispatchQueue = Promise.resolve();
	#firstSnapshot: PromiseWithResolvers<"ready" | "stopped" | "timeout"> | undefined;
	#stopped = false;

	constructor(endpoint: string, tokenFile: string, options: StudioBridgeServerOptions = {}) {
		if (endpoint.length === 0 || tokenFile.length === 0)
			throw new TypeError("Studio Bridge endpoint and token file are required");
		this.#endpoint = endpoint;
		this.#tokenFile = tokenFile;
		this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
		this.#now = options.now ?? (() => new Date());
		this.#maxOutboundEventBytes = options.maxOutboundEventBytes ?? DEFAULT_MAX_OUTBOUND_EVENT_BYTES;
		this.#pendingOutboundBytes = options.pendingOutboundBytes ?? (socket => socket.writableLength);
		if (!Number.isSafeInteger(this.#maxOutboundEventBytes) || this.#maxOutboundEventBytes < 0) {
			throw new TypeError("Studio Bridge outbound event budget must be a non-negative integer");
		}
	}

	async start(runtime: StudioHostRuntime): Promise<void> {
		if (this.#server !== undefined) throw new Error("Studio Bridge is already started");
		this.#runtime = runtime;
		this.#projector = new StudioStateProjector(runtime);
		this.#dispatcher = new StudioBridgeDispatcher(runtime, this.#projector, () => {});
		this.#unsubscribeTimeTravel = runtime.services.timeTravel?.subscribe(request => {
			if (!this.#timeTravelCapture) {
				runtime.services.timeTravel?.complete(request.requestId);
				return;
			}
			const socket = this.#authenticatedSocket;
			if (!socket || socket.destroyed) {
				runtime.services.timeTravel?.complete(request.requestId, "Host is disconnected");
				return;
			}
			socket.write(encodeStudioFrame(`time-travel:${request.requestId}`, runtime.runtimeEpoch, request));
		});
		this.#unsubscribeProjector = this.#projector.onEvent(event => {
			try {
				const socket = this.#authenticatedSocket;
				if (socket === undefined || socket.destroyed) return;
				if (!this.#admitEventFrame(socket)) return;
				socket.write(encodeStudioFrame(`event:${event.eventSeq}`, runtime.runtimeEpoch, event));
			} catch (error) {
				logger.warn("Studio Bridge event frame failed", {
					requestId: `event:${event.eventSeq}`,
					errorCategory: bridgeErrorCategory(error),
				});
			}
		});
		this.#unsubscribeComputer = runtime.services.workbench?.computerWorkspace?.subscribe(event => {
			const socket = this.#authenticatedSocket;
			if (!socket || socket.destroyed || !this.#admitEventFrame(socket)) return;
			try {
				socket.write(
					encodeStudioFrame(`computer:${event.revision}`, runtime.runtimeEpoch, {
						type: "computer.event",
						runtimeEpoch: runtime.runtimeEpoch,
						stateVersion: this.#projector?.stateVersion ?? 0,
						occurredAt: this.#now().toISOString(),
						event,
					}),
				);
			} catch (error) {
				logger.warn("Studio Bridge computer event frame failed", {
					requestId: `computer:${event.revision}`,
					errorCategory: bridgeErrorCategory(error),
				});
			}
		});
		this.#token = await consumeBridgeToken(this.#tokenFile);
		this.#firstSnapshot = Promise.withResolvers<"ready" | "stopped" | "timeout">();
		const server = net.createServer(socket => this.#accept(socket));
		this.#server = server;
		const listening = Promise.withResolvers<void>();
		server.once("listening", listening.resolve);
		server.once("error", listening.reject);
		if (process.platform === "win32") {
			server.listen({ path: this.#endpoint, readableAll: false, writableAll: false });
		} else {
			server.listen(this.#endpoint);
		}
		try {
			await listening.promise;
			if (process.platform !== "win32") await fs.chmod(this.#endpoint, 0o600);
			// Cold discovery can delay the first snapshot beyond one socket's authentication window.
			const snapshotTimeout = setTimeout(
				() => this.#firstSnapshot?.resolve("timeout"),
				STUDIO_RUNTIME_READY_TIMEOUT_MS,
			);
			try {
				const outcome = await this.#firstSnapshot.promise;
				if (outcome === "timeout") throw new Error("Studio Bridge initial snapshot timed out");
				if (outcome === "stopped") throw new Error("Studio Bridge stopped before initial snapshot");
			} finally {
				clearTimeout(snapshotTimeout);
			}
		} catch (error) {
			await this.stop();
			throw error;
		}
	}

	async stop(): Promise<void> {
		if (this.#stopped) return;
		this.#stopped = true;
		this.#firstSnapshot?.resolve("stopped");
		for (const socket of this.#sockets) socket.destroy();
		this.#sockets.clear();
		this.#authenticatedSocket = undefined;
		this.#runtime?.services.forkGrants?.disconnect();
		this.#congested = false;
		this.#droppedEvents = 0;
		const server = this.#server;
		this.#server = undefined;
		if (server?.listening) {
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
		if (process.platform !== "win32") await fs.rm(this.#endpoint, { force: true });
		this.#token = undefined;
		this.#runtime = undefined;
		this.#unsubscribeComputer?.();
		this.#unsubscribeComputer = undefined;
		this.#unsubscribeTimeTravel?.();
		this.#unsubscribeTimeTravel = undefined;
		this.#unsubscribeProjector?.();
		this.#unsubscribeProjector = undefined;
		this.#projector?.dispose();
		this.#projector = undefined;
		this.#dispatcher?.dispose();
		this.#dispatcher = undefined;
	}

	/**
	 * Admit or drop one outbound event frame. Event frames are the only droppable
	 * traffic: a gap in `eventSeq` sends the Host back to `snapshot-required` and
	 * it re-requests a snapshot, so state converges. One warning per congestion
	 * episode — a peer that stopped reading must not also flood the log.
	 */
	#admitEventFrame(socket: net.Socket): boolean {
		const pending = this.#pendingOutboundBytes(socket);
		if (pending <= this.#maxOutboundEventBytes) {
			if (this.#congested) {
				logger.warn("Studio Bridge peer resumed reading", { droppedEvents: this.#droppedEvents });
				this.#congested = false;
				this.#droppedEvents = 0;
			}
			return true;
		}
		this.#droppedEvents += 1;
		if (!this.#congested) {
			this.#congested = true;
			logger.warn("Studio Bridge peer is not draining; dropping event frames until it recovers", {
				pendingBytes: pending,
				budgetBytes: this.#maxOutboundEventBytes,
			});
		}
		return false;
	}

	#accept(socket: net.Socket): void {
		if (this.#authenticatedSocket?.destroyed) this.#authenticatedSocket = undefined;
		if (this.#stopped || this.#authenticatedSocket !== undefined) {
			socket.destroy();
			return;
		}
		this.#sockets.add(socket);
		const decoder = new StudioFrameDecoder();
		let authenticated = false;
		let replyParts = false;
		const timeout = setTimeout(() => socket.destroy(), this.#handshakeTimeoutMs);
		socket.once("close", () => {
			clearTimeout(timeout);
			this.#sockets.delete(socket);
			if (this.#authenticatedSocket === socket) {
				this.#authenticatedSocket = undefined;
				this.#timeTravelCapture = false;
				this.#runtime?.services.timeTravel?.disconnect();
				this.#runtime?.services.forkGrants?.disconnect();
				// Congestion is a property of one peer; a reconnect starts even.
				this.#congested = false;
				this.#droppedEvents = 0;
			}
		});
		socket.once("error", error => {
			logger.debug("Studio Bridge socket failed", { errorCategory: bridgeErrorCategory(error) });
			socket.destroy();
		});
		socket.on("data", chunk => {
			let activeRequestId: string | undefined;
			if (authenticated) {
				try {
					const frames = decoder.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
					for (const frame of frames) {
						activeRequestId = frame.header.frameId;
						const runtime = this.#runtime;
						const dispatcher = this.#dispatcher;
						if (
							runtime === undefined ||
							dispatcher === undefined ||
							frame.header.runtimeEpoch !== runtime.runtimeEpoch
						)
							throw new Error("Stale Runtime epoch");
						const locale = frame.body as { type?: string; locale?: unknown };
						if (locale.type === "studio.locale") {
							if (locale.locale !== "zh" && locale.locale !== "en") throw new Error("Invalid Studio locale");
							setRuntimeLocale(locale.locale);
							continue;
						}
						if (
							frame.body &&
							typeof frame.body === "object" &&
							"type" in frame.body &&
							frame.body.type === "timeTravel.capture.result"
						) {
							const result = frame.body as unknown as {
								requestId: string;
								runtimeEpoch: number;
								error?: string;
							};
							if (result.runtimeEpoch !== runtime.runtimeEpoch || typeof result.requestId !== "string")
								throw new Error("Invalid snapshot result");
							runtime.services.timeTravel?.complete(result.requestId, result.error);
							continue;
						}
						const forkGrant = frame.body as StudioForkGrantRequest;
						if (forkGrant.type === "studio.forkGrants.request") {
							// Envelope only; the private executing service owns operation validation.
							// No payload/error/request identifier from this channel enters generic logs.
							activeRequestId = undefined;
							if (
								typeof forkGrant.requestId !== "string" ||
								!forkGrant.requestId ||
								forkGrant.requestId.length > 256 ||
								forkGrant.runtimeEpoch !== runtime.runtimeEpoch
							)
								throw forkGrantFailure();
							const requestId = forkGrant.requestId;
							const send = (
								value:
									| { ok: true; result: StudioForkGrantResultMap[keyof StudioForkGrantResultMap] }
									| { ok: false; error: StudioProtocolError },
							): void => {
								if (!socket.destroyed && socket === this.#authenticatedSocket)
									socket.write(
										encodeStudioFrame(requestId, runtime.runtimeEpoch, {
											type: "studio.forkGrants.result",
											requestId,
											runtimeEpoch: runtime.runtimeEpoch,
											...value,
										}),
									);
							};
							void runtime.services.forkGrants
								.execute(forkGrant.operation)
								.then(
									result => send({ ok: true, result }),
									() => send({ ok: false, error: forkGrantFailure().toProtocolError() }),
								)
								.catch(() => socket.destroy());
							continue;
						}
						const computer = frame.body as {
							type?: string;
							requestId?: string;
							runtimeEpoch?: number;
							operation?: ComputerWorkspaceQuery;
						};
						if (computer.type === "computer.query") {
							if (
								typeof computer.requestId !== "string" ||
								!computer.requestId ||
								computer.runtimeEpoch !== runtime.runtimeEpoch ||
								!computer.operation ||
								!isComputerWorkspaceQuery(computer.operation.kind)
							)
								throw new Error("Invalid Computer query envelope");
							activeRequestId = computer.requestId;
							const requestId = computer.requestId;
							const send = (value: object): void => {
								if (!socket.destroyed && socket === this.#authenticatedSocket)
									socket.write(
										encodeStudioFrame(requestId, runtime.runtimeEpoch, {
											type: "computer.result",
											requestId,
											runtimeEpoch: runtime.runtimeEpoch,
											...value,
										}),
									);
							};
							void runtime.services.workbench.computerWorkspace
								.query(computer.operation)
								.then(
									result => send({ ok: true, result }),
									error =>
										send({
											ok: false,
											error: {
												code: error instanceof SessionControlError ? error.code : "COMMAND_FAILED",
												message: error instanceof Error ? error.message : "Computer query failed",
												retryable: false,
											},
										}),
								)
								.catch(error => {
									logger.warn("Studio Bridge computer result frame failed", {
										requestId,
										errorCategory: bridgeErrorCategory(error),
									});
									socket.destroy();
								});
							continue;
						}
						let request: StudioRequest;
						try {
							request = parseStudioRequest(frame.body);
						} catch (error) {
							// Domain input errors occur after envelope validation. Leave malformed frames fatal.
							if (!(error instanceof StudioDomainError)) throw error;
							const { requestId, runtimeEpoch } = frame.body as StudioRequest;
							if (runtimeEpoch !== runtime.runtimeEpoch) throw error;
							const receipt: StudioReceipt = {
								type: "studio.receipt",
								requestId,
								runtimeEpoch,
								stateVersion: this.#projector!.stateVersion,
								status: "rejected",
								error: error.toProtocolError(),
							};
							socket.write(encodeStudioFrame(`receipt-rejected:${requestId}`, runtimeEpoch, receipt));
							continue;
						}
						activeRequestId = request.requestId;
						if (request.runtimeEpoch !== runtime.runtimeEpoch) throw new Error("Stale Runtime epoch");
						if (request.operation.kind === "runtime.snapshot") {
							this.#timeTravelCapture = request.operation.timeTravelCapture === true;
							replyParts = request.operation.replyParts === true;
						}
						const dispatch = () =>
							dispatcher.dispatch(request, (frameId, body) => {
								if (socket.destroyed || this.#authenticatedSocket !== socket) return;
								writeStudioReply(frameId, runtime.runtimeEpoch, body, replyParts, (frame, final) => {
									if (socket.destroyed || this.#authenticatedSocket !== socket) return false;
									if (final && body.type === "studio.snapshot") {
										socket.write(frame, () => this.#firstSnapshot?.resolve("ready"));
									} else socket.write(frame);
									return true;
								});
							});
						if (
							CONCURRENT_DISPATCH_OPERATION_KINDS.has(request.operation.kind) ||
							isConcurrentStudioOperation(request.operation)
						) {
							void dispatch().catch(error => {
								logger.warn("Studio Bridge concurrent dispatch failed", {
									requestId: request.requestId,
									errorCategory: bridgeErrorCategory(error),
								});
								socket.destroy();
							});
						} else {
							this.#dispatchQueue = this.#dispatchQueue.then(dispatch).catch(error => {
								logger.warn("Studio Bridge queued dispatch failed", {
									requestId: request.requestId,
									errorCategory: bridgeErrorCategory(error),
								});
								socket.destroy();
							});
						}
					}
				} catch (error) {
					logger.debug("Studio Bridge request frame failed", {
						requestId: activeRequestId,
						errorCategory: bridgeErrorCategory(error),
					});
					socket.destroy();
				}
				return;
			}
			try {
				const frames = decoder.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
				if (frames.length === 0) return;
				activeRequestId = frames[0]?.header.frameId;
				if (frames.length !== 1 || frames[0]?.header.runtimeEpoch !== 0) throw new Error("Invalid hello frame");
				const hello = parseStudioHelloRequest(frames[0].body);
				activeRequestId = hello.requestId;
				if (!hello.supportedProtocolVersions.includes(STUDIO_PROTOCOL_VERSION)) {
					socket.destroy();
					return;
				}
				const token = this.#token;
				const runtime = this.#runtime;
				if (token === undefined || runtime === undefined) throw new Error("Studio Bridge is not initialized");
				const response: StudioHelloResponse = {
					type: "studio.hello.result",
					requestId: hello.requestId,
					selectedProtocolVersion: STUDIO_PROTOCOL_VERSION,
					runtimeVersion: `${VERSION}-${PATCHSET_VERSION}`,
					upstreamVersion: VERSION,
					upstreamCommit: UPSTREAM_COMMIT,
					runtimeInstanceId: runtime.runtimeId,
					runtimeEpoch: runtime.runtimeEpoch,
					capabilityManifest: {
						profile: "limited",
						generatedAt: this.#now().toISOString(),
						hash: stableImplementedManifestHash("capabilities"),
						capabilities: STUDIO_IMPLEMENTED_CAPABILITIES.map(id => {
							const limited = STUDIO_LIMITED_CAPABILITIES[id];
							const version = capabilityVersion(id);
							return {
								id,
								grade: (limited === undefined ? "stable" : "limited") as "stable" | "limited",
								version,
								evidence: `studio-runtime:${id}:v${version}`,
								...(limited === undefined ? {} : { limitations: [...limited.limitations] }),
							};
						}),
					},
					commandManifestHash: runtime.services.commands.manifestHash(),
					stateVersion: this.#projector?.stateVersion ?? 0,
					challengeProof: createChallengeProof(token, hello.challenge, runtime.runtimeId),
				};
				socket.write(encodeStudioFrame(`hello-result:${hello.requestId}`, runtime.runtimeEpoch, response));
				authenticated = true;
				clearTimeout(timeout);
				this.#authenticatedSocket = socket;
			} catch (error) {
				logger.debug("Studio Bridge handshake failed", {
					requestId: activeRequestId,
					errorCategory: bridgeErrorCategory(error),
				});
				socket.destroy();
			}
		});
	}
}
