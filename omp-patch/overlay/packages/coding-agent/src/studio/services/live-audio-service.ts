import { liveCallUsage, projectLiveNotice } from "../generated/contracts/transcript-projection";
import { sanitizePublicText } from "./conversation-sanitizer";
import { runtimeText } from "../locale";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { LiveSessionController, type LiveSessionControllerOptions } from "../../live/controller";
import {
	cfgLiveEndpoint,
	cfgLiveApiKey,
	cfgLiveSleepPrevention,
	cfgLiveProvider,
	liveAudioProcessing,
	resolveLiveVoice,
} from "../../live/settings";
import { LIVE_VOICE_OPTIONS } from "../../live/voices";
import type { AgentSession } from "../../session/agent-session";
import { startPowerAssertion, type PowerAssertionHandle } from "../../session/power-assertion-backend";
import { isSttModelCached } from "../../stt/downloader";
import { resolveSttModelSpec } from "../../stt/models";
import type {
	DictationChannel,
	DictationConfiguration,
	DictationInput,
	DictationOperation,
	DictationState,
} from "../dictation-protocol";
import { type LiveAudioOperation, type LiveAudioState } from "../live-audio-protocol";
import { StudioLiveError, type StudioLiveService, type StudioLiveSessionFactory } from "./live-service";
import { StudioDictationCapture } from "./dictation-capture";
import { KeybindingsManager } from "../../config/keybindings/keybindings";
import { inspectDictationConfiguration, type DictationConfigurationInspection } from "./dictation-configuration";

interface Controller {
	readonly sdpAnswer?: string;
	start(): Promise<void>;
	stop(): Promise<void>;
	toggleMute(): void;
	readonly muted: boolean;
}
interface Capture {
	kind: "dictation";
	id: string;
	sessionId: string;
	token: string;
	endpoint: string;
	descriptor: string;
	server: Server;
	peers: Set<Socket>;
	socket?: Socket;
	timer?: NodeJS.Timeout;
	expiresAt: number;
	dictation?: StudioDictationCapture;
	closed: boolean;
}
interface WebRtcCapture {
	kind: "webrtc";
	id: string;
	sessionId: string;
	voice: string;
	sdpOffer: string;
	ownerTimer?: NodeJS.Timeout;
	controller?: Controller;
	powerAssertion?: PowerAssertionHandle;
	started: boolean;
	closed: boolean;
}
type LiveCaptureTarget = Capture | WebRtcCapture;
const voiceIds = LIVE_VOICE_OPTIONS.map(option => option.value);
const blank = (available: boolean): LiveAudioState => ({
	available,
	attached: false,
	voice: "",
	voices: voiceIds,
	phase: "off",
	muted: false,
	inputLevel: 0,
	outputLevel: 0,
	transcripts: [],
});
const MAX_UNIX_SOCKET_PATH_BYTES = 103;
const MAX_PENDING_AUDIO_BYTES = 128 * 1024;
const MAX_OUTBOUND_DICTATION_BYTES = 512 * 1024;
/** Same deterministic name as the Desktop Host, including macOS sun_path budget. */
export function liveAudioSocketName(audioId: string): string {
	return `a-${createHash("sha256").update(audioId).digest("hex").slice(0, 16)}.sock`;
}
/** Private authenticated audio transport. No audio, temporary text or credentials enter the ledger. */
export class StudioLiveAudioService {
	readonly #root: string | undefined;
	readonly #socketDirectory: string | undefined;
	readonly #available: boolean;
	readonly #unsubscribe: () => void;
	#capture: Capture | undefined;
	#webrtc: WebRtcCapture | undefined;
	#current(): LiveCaptureTarget | undefined {
		return this.#webrtc ?? this.#capture;
	}
	#dictationKeybindings: KeybindingsManager | undefined;
	#state: LiveAudioState;
	#disposed = false;
	#control: StudioLiveService | undefined;
	#operations: Promise<unknown> = Promise.resolve();
	readonly factory: StudioLiveSessionFactory;

	constructor(
		readonly session: AgentSession,
		readonly options: {
			directory?: string;
			socketDirectory?: string;
			createController?: (options: LiveSessionControllerOptions) => Controller;
			startPowerAssertion?: typeof startPowerAssertion;
			prepareTimeoutMs?: number;
			webRtcOwnerTimeoutMs?: number;
			dictationFlushTimeoutMs?: number;
		} = {},
	) {
		this.#root = options.directory ?? process.env.OMP_STUDIO_MEDIA_ROOT;
		this.#socketDirectory = options.socketDirectory ?? process.env.OMP_STUDIO_SOCKET_DIR;
		this.#available = !!this.#root && (process.platform === "win32" || !!this.#socketDirectory);
		this.#state = blank(this.#available);
		this.factory = {
			create: callbacks => {
				const capture = this.#webrtc;
				if (
					!capture ||
					capture.closed ||
					capture.id !== callbacks.deviceId ||
					capture.sessionId !== this.session.sessionId ||
					capture.started
				)
					throw new StudioLiveError(
						"COMMAND_BLOCKED",
						"Attach this window's authenticated microphone before starting Live",
					);
				capture.started = true;
				this.#state.phase = "connecting";
				const controller = (this.options.createController ?? (options => new LiveSessionController(options)))({
					session: this.session,
					voice: capture.voice || undefined,
					sdpOffer: capture.sdpOffer,
					extractAssistantText: message =>
						message.content
							.filter(part => part.type === "text")
							.map(part => part.text)
							.join("\n"),
					callbacks: {
						onPhase: phase => {
							if (this.#current() !== capture || capture.closed) return;
							this.#state.phase = phase;
							if (phase === "listening") callbacks.onActive();
						},
						onLevels: (input, output) => {
							if (this.#current() !== capture || capture.closed) return;
							this.#state.inputLevel = input;
							this.#state.outputLevel = output;
						},
						onTranscript: transcript => {
							if (this.#current() !== capture || capture.closed || !transcript) return;
							const item = { ...transcript, text: transcript.text.slice(-2000) };
							const index = this.#state.transcripts.findIndex(
								row => row.role === item.role && row.turn === item.turn,
							);
							if (index >= 0) this.#state.transcripts[index] = item;
							else this.#state.transcripts.push(item);
							this.#state.transcripts = this.#state.transcripts.slice(-40);
						},
						onTerminal: error => {
							if (this.#current() === capture) {
								this.#state.phase = error ? "error" : "off";
								if (error)
									this.#state.error = runtimeText(
										"实时语音已停止，请检查服务、麦克风和网络。",
										"Live stopped. Check the provider, microphone and network.",
									);
								this.#state.inputLevel = this.#state.outputLevel = 0;
							}
							this.#closeSocket(capture);
							callbacks.onTerminal(error ? new Error("Live connection failed") : undefined);
						},
					},
				});
				capture.controller = controller;
				return {
					start: async () => {
						await controller.start();
						if (capture.closed || this.#current() !== capture) return;
						const mode = cfgLiveSleepPrevention.get(this.session.settings);
						if (mode !== "off") {
							capture.powerAssertion = (this.options.startPowerAssertion ?? startPowerAssertion)({
								reason: "omp live call",
								idle: true,
								display: mode === "display",
								system: false,
								user: false,
							});
						}
					},
					stop: () => this.#release(capture),
				};
			},
		};
		this.#unsubscribe =
			session.registerSessionChangeCallback?.(() => {
				const capture = this.#current();
				if (capture && capture.sessionId !== session.sessionId) {
					if (capture.kind === "dictation") capture.dictation?.input({ kind: "cancel" });
					void this.#release(capture).catch(() => {});
				}
			}) ?? (() => {});
	}
	bindControl(control: StudioLiveService): void {
		this.#control = control;
	}
	get running(): boolean {
		const capture = this.#current();
		return (
			!!capture &&
			(!capture.closed || (capture.kind !== "dictation" && !["off", "error"].includes(this.#state.phase)))
		);
	}
	dispose(): void {
		this.#disposed = true;
		this.#unsubscribe();
		const capture = this.#current();
		if (capture) void this.#release(capture).catch(() => {});
	}

	async connectWebRtc(operation: {
		sessionId: string;
		audioId: string;
		sdpOffer: string;
		voice?: string;
	}): Promise<{ audioId: string; sdpAnswer: string; state: LiveAudioState }> {
		const reserve = this.#operations.then(() => {
			if (this.#disposed || operation.sessionId !== this.session.sessionId)
				throw new StudioLiveError("COMMAND_BLOCKED", "Live requires the active session");
			if (!operation.sdpOffer?.trim()) throw new StudioLiveError("INVALID_ARGUMENT", "WebRTC requires an SDP offer");
			if (this.running)
				throw new StudioLiveError("COMMAND_BLOCKED", "Stop Live or dictation before starting another call");
			if (!this.#control) throw new StudioLiveError("CAPABILITY_UNAVAILABLE", "Live controller is unavailable");
			const capture: WebRtcCapture = {
				kind: "webrtc",
				id: operation.audioId,
				sessionId: operation.sessionId,
				voice: operation.voice === "" ? "" : (resolveLiveVoice(this.session.settings, operation.voice) ?? ""),
				sdpOffer: operation.sdpOffer,
				started: false,
				closed: false,
			};
			this.#webrtc = capture;
			this.#touchWebRtcOwner(capture, 60_000);
			this.#state = {
				...blank(true),
				audioId: capture.id,
				provider: cfgLiveProvider.get(this.session.settings),
				processing: liveAudioProcessing(this.session.settings),
				voice: capture.voice,
				attached: true,
				phase: "connecting",
			};
			return capture;
		});
		this.#operations = reserve.catch(() => {});
		const capture = await reserve;
		try {
			// Only reservation is serialized: mute/stop can interrupt an in-flight connection.
			await this.#control!.start(capture.id);
			if (capture.closed || this.#current() !== capture || capture.sessionId !== this.session.sessionId)
				throw new StudioLiveError("COMMAND_BLOCKED", "Live connection was cancelled");
			const sdpAnswer = capture.controller?.sdpAnswer;
			if (!sdpAnswer)
				throw new StudioLiveError("CAPABILITY_UNAVAILABLE", "The Live provider did not negotiate WebRTC");
			this.#touchWebRtcOwner(capture);
			return { audioId: capture.id, sdpAnswer, state: structuredClone(this.#state) };
		} catch (error) {
			await this.#release(capture);
			throw error;
		}
	}

	webRtcStatus(sessionId: string, audioId?: string): Promise<LiveAudioState> {
		const capture = this.#webrtc;
		if (capture && !capture.closed && capture.sessionId === sessionId && capture.id === audioId)
			this.#touchWebRtcOwner(capture);
		return this.execute({ kind: "live.audio.status", sessionId });
	}

	#touchWebRtcOwner(capture: WebRtcCapture, timeoutMs = this.options.webRtcOwnerTimeoutMs ?? 5000): void {
		if (capture.ownerTimer) clearTimeout(capture.ownerTimer);
		capture.ownerTimer = setTimeout(() => {
			void this.#release(capture).catch(() => {});
		}, timeoutMs);
		capture.ownerTimer.unref();
	}

	async #inspect(): Promise<DictationConfigurationInspection> {
		const inspection = inspectDictationConfiguration(this.session, this.#available);
		const { configuration, model } = inspection;
		this.#dictationKeybindings ??= KeybindingsManager.create();
		this.#dictationKeybindings.reload();
		configuration.hotkeys = {
			pushToTalk: this.#dictationKeybindings.keysFor("app.stt.pushToTalk"),
			toggle: this.#dictationKeybindings.keysFor("app.stt.toggle"),
		};
		if (!configuration.cloud)
			configuration.downloadRequired = !(await isSttModelCached(resolveSttModelSpec(model?.id).key));
		if (this.running && !configuration.blockedReason)
			configuration.blockedReason = this.#capture?.kind === "dictation" ? "capture-active" : "live-active";
		return inspection;
	}

	dictation(operation: DictationOperation): Promise<DictationState | DictationConfiguration | DictationChannel> {
		// Open/Live prepare share a queue: asynchronous cache inspection must not
		// allow two windows to reserve different captures concurrently.
		const work = this.#operations.then(async () => {
			if (this.#disposed || operation.sessionId !== this.session.sessionId)
				throw new StudioLiveError("COMMAND_BLOCKED", "Dictation requires the active session");
			const inspection = await this.#inspect();
			const { configuration } = inspection;
			if (this.#disposed || operation.sessionId !== this.session.sessionId)
				throw new StudioLiveError("COMMAND_BLOCKED", "Session changed while inspecting dictation");
			if (operation.kind === "dictation.inspect") return configuration;
			if (operation.kind === "dictation.cancel") {
				const capture = this.#capture;
				if (
					!capture ||
					capture.kind !== "dictation" ||
					capture.id !== operation.audioId ||
					capture.sessionId !== operation.sessionId
				)
					throw new StudioLiveError("COMMAND_BLOCKED", "Dictation capture expired or belongs to another session");
				capture.dictation?.input({ kind: "cancel" });
				await this.#release(capture);
				return {
					available: configuration.available,
					enabled: configuration.enabled,
					phase: "off" as const,
					text: "",
					model: configuration.model,
					language: configuration.language,
					cloud: configuration.cloud,
					localModels: configuration.localModels,
					transcriptionApi: configuration.transcriptionApi,
					downloadRequired: configuration.downloadRequired,
					...(configuration.downloadSize ? { downloadSize: configuration.downloadSize } : {}),
				};
			}
			if (operation.configurationId !== configuration.configurationId)
				throw new StudioLiveError(
					"COMMAND_BLOCKED",
					"Voice configuration changed; inspect dictation before opening a channel",
				);
			if (configuration.blockedReason)
				throw new StudioLiveError("COMMAND_BLOCKED", `Dictation is not ready: ${configuration.blockedReason}`);
			const capture = await this.#prepareDictation(operation.sessionId, inspection);
			return {
				protocolVersion: 2 as const,
				audioId: capture.id,
				sessionId: capture.sessionId,
				expiresAt: capture.expiresAt,
				configuration,
			};
		});
		this.#operations = work.catch(() => {});
		return work;
	}

	/** An idle panel follows the selected branch and never reuses another session's audio state. */
	#recentCall(): LiveAudioState {
		const state = blank(this.#available);
		const branch = this.session.sessionManager?.getBranchView?.() ?? [];
		for (let i = branch.length - 1; i >= 0 && state.transcripts.length < 40; --i) {
			const entry = branch[i]!;
			if (entry.type !== "custom") continue;
			if (entry.customType === "live-call") {
				if (typeof entry.data === "object" && entry.data && "event" in entry.data && entry.data.event === "start")
					break;
				state.lastUsage ??= liveCallUsage(entry.data);
			}
			if (entry.customType !== "live-transcript") continue;
			const message = projectLiveNotice(entry, sanitizePublicText);
			const block = message?.content[0];
			if (message?.liveNotice?.kind === "speech" && block?.type === "text")
				state.transcripts.push({
					role: message.liveNotice.speaker,
					turn: i,
					text: block.text.slice(-2000),
					final: true,
				});
		}
		state.transcripts.reverse();
		return state;
	}

	execute(operation: LiveAudioOperation): Promise<LiveAudioState> {
		const work = this.#operations.then(async () => {
			if (this.#disposed || operation.sessionId !== this.session.sessionId)
				throw new StudioLiveError("COMMAND_BLOCKED", "Live audio requires the active session");
			if (operation.kind === "live.audio.prepare" || operation.kind === "live.audio.start")
				throw new StudioLiveError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText("实时语音需要支持 WebRTC 的客户端。", "Live requires a client with WebRTC support."),
				);
			if (operation.kind !== "live.audio.status") {
				const capture = this.#webrtc;
				if (!capture || operation.audioId !== capture.id || capture.sessionId !== operation.sessionId)
					throw new StudioLiveError("COMMAND_BLOCKED", "This Live call has ended or belongs to another window");
				if (operation.kind === "live.audio.release") await this.#release(capture);
				else {
					if (!capture.controller || capture.closed)
						throw new StudioLiveError("COMMAND_BLOCKED", "Start Live before changing mute");
					if (capture.controller.muted !== operation.muted) capture.controller.toggleMute();
					this.#state.muted = capture.controller.muted;
				}
			}
			const state =
				this.#webrtc?.sessionId === operation.sessionId && this.#state.phase !== "off"
					? this.#state
					: this.#recentCall();
			const endpoint = cfgLiveEndpoint.get(this.session.settings)?.trim() || undefined;
			return {
				...structuredClone(state),
				voice: state.phase === "off" ? (resolveLiveVoice(this.session.settings) ?? "") : state.voice,
				provider: cfgLiveProvider.get(this.session.settings),
				processing: liveAudioProcessing(this.session.settings),
				endpoint,
				apiKeyConfigured: !!cfgLiveApiKey.get(this.session.settings),
			};
		});
		this.#operations = work.catch(() => {});
		return work;
	}

	#socketEndpoint(id: string): string {
		const endpoint = this.#socketDirectory ? path.join(this.#socketDirectory, liveAudioSocketName(id)) : undefined;
		if (!endpoint || Buffer.byteLength(endpoint, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES)
			throw new StudioLiveError("CAPABILITY_UNAVAILABLE", "The desktop audio socket directory is unavailable");
		return endpoint;
	}
	async #prepareDictation(sessionId: string, dictation: DictationConfigurationInspection): Promise<Capture> {
		const { configuration } = dictation;
		if (!this.#root || !this.#available)
			throw new StudioLiveError("CAPABILITY_UNAVAILABLE", "The desktop audio boundary is unavailable");
		if (this.running)
			throw new StudioLiveError(
				"COMMAND_BLOCKED",
				"Stop the current Live call or dictation before preparing another",
			);
		const id = randomUUID(),
			token = randomBytes(32).toString("hex");
		const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\omp-studio-audio-${id}` : this.#socketEndpoint(id);
		const descriptor = path.join(this.#root, "audio", `${id}.json`);
		const server = createServer(socket => this.#peer(capture, socket));
		const capture: Capture = {
			kind: "dictation",
			id,
			sessionId,
			token,
			endpoint,
			descriptor,
			server,
			peers: new Set(),
			closed: false,
			expiresAt: Date.now() + (this.options.prepareTimeoutMs ?? 30000),
		};
		capture.timer = setTimeout(() => {
			void this.#release(capture).catch(() => {});
		}, this.options.prepareTimeoutMs ?? 30000);
		capture.timer.unref?.();
		this.#webrtc = undefined;
		this.#capture = capture;
		capture.dictation = new StudioDictationCapture(
			id,
			configuration,
			{
				settings: this.session.settings,
				registry: this.session.modelRegistry,
				getSessionId: () => sessionId,
				getSessionProvider: () => this.session.model?.provider,
				configuration: {
					model: dictation.model,
					language: configuration.language,
					submitTrigger: configuration.submitTrigger,
				},
			},
			{
				flushTimeoutMs: this.options.dictationFlushTimeoutMs,
				currentConfigurationId: () =>
					inspectDictationConfiguration(this.session, this.#available).configuration.configurationId,
				send: event => {
					const socket = capture.socket;
					if (!socket || capture.closed) return;
					const line = JSON.stringify(event) + "\n";
					if (socket.writableLength + Buffer.byteLength(line) > MAX_OUTBOUND_DICTATION_BYTES) {
						void this.#release(capture).catch(() => {});
						return;
					}
					socket.write(line);
				},
				close: () => this.#closeSocket(capture, true),
			},
		);
		try {
			await fs.mkdir(path.dirname(descriptor), { recursive: true, mode: 0o700 });
			const listening = Promise.withResolvers<void>();
			server.once("error", listening.reject);
			server.listen(endpoint, () => {
				server.removeListener("error", listening.reject);
				listening.resolve();
			});
			await listening.promise;
			server.on("error", () => {
				void this.#release(capture).catch(() => {});
			});
			if (capture.closed || sessionId !== this.session.sessionId || this.#disposed)
				throw new Error("Session changed while preparing audio");
			await fs.writeFile(
				descriptor,
				JSON.stringify({
					version: 2,
					audioId: id,
					sessionId,
					endpoint,
					token,
					expiresAt: capture.expiresAt,
				}),
				{ mode: 0o600, flag: "wx" },
			);
			if (capture.closed || sessionId !== this.session.sessionId || this.#disposed) {
				await fs.unlink(descriptor).catch(() => {});
				throw new Error("Session changed while publishing audio descriptor");
			}
			return capture;
		} catch (error) {
			await this.#release(capture);
			throw error;
		}
	}

	#peer(capture: Capture, socket: Socket): void {
		if (capture.closed || capture.socket || capture.peers.size >= 4) {
			socket.destroy();
			return;
		}
		capture.peers.add(socket);
		socket.setTimeout(3000, () => socket.destroy());
		let authenticated = false;
		let pending = Buffer.alloc(0);
		socket.on("error", () => {});
		socket.on("data", data => {
			if (typeof data === "string" || capture.closed || pending.length + data.length > MAX_PENDING_AUDIO_BYTES) {
				socket.destroy();
				return;
			}
			pending = Buffer.concat([pending, data]);
			if (!authenticated) {
				if (pending.length < 65) return;
				if (
					capture.socket ||
					pending[64] !== 10 ||
					!timingSafeEqual(Buffer.from(capture.token), pending.subarray(0, 64))
				) {
					socket.destroy();
					return;
				}
				authenticated = true;
				capture.socket = socket;
				pending = pending.subarray(65);
				if (capture.timer) clearTimeout(capture.timer);
				capture.timer = undefined;
				socket.setTimeout(0);
				socket.write("OK\n");
				capture.dictation?.input({ kind: "snapshot" });
				void fs.unlink(capture.descriptor).catch(() => {});
			}
			try {
				while (pending.length >= 4 && !capture.closed) {
					const header = pending.readUInt32LE(0),
						control = (header & 0x80000000) !== 0,
						length = header & 0x7fffffff;
					if (control) {
						if (!capture.dictation || length < 1 || length > 4096) throw new Error("Invalid audio control frame");
						if (pending.length < length + 4) break;
						const input = JSON.parse(pending.toString("utf8", 4, length + 4)) as DictationInput;
						pending = pending.subarray(length + 4);
						if (
							!input ||
							typeof input !== "object" ||
							!["start", "recording", "drain", "stop", "cancel", "snapshot", "ping"].includes(input.kind)
						)
							throw new Error("Unknown audio control");
						if (
							input.kind === "start" &&
							(!["click", "hold", "toggle", "retry"].includes(input.mode) ||
								typeof input.configurationId !== "string")
						)
							throw new Error("Invalid dictation start");
						if (
							input.kind === "drain" &&
							(typeof input.requestId !== "string" || !input.requestId || input.requestId.length > 128)
						)
							throw new Error("Invalid dictation drain");
						capture.dictation.input(input);
						if (capture.dictation.phase === "recording") socket.setTimeout(5000);
						else socket.setTimeout(0);
						continue;
					}
					if (length < 4 || length > 12800 || length % 4) throw new Error("Invalid PCM frame");
					if (pending.length < length + 4) break;
					const samples = new Float32Array(length / 4);
					for (let i = 0; i < samples.length; i++) {
						const value = pending.readFloatLE(4 + i * 4);
						if (!Number.isFinite(value) || Math.abs(value) > 1) throw new Error("Invalid PCM sample");
						samples[i] = value;
					}
					pending = pending.subarray(4 + length);
					capture.dictation?.consumeAudio(samples);
				}
			} catch {
				if (capture.dictation)
					capture.dictation.fail("AUDIO_PROTOCOL_ERROR", "The private dictation audio channel failed");
				else socket.destroy();
			}
		});
		socket.once("close", () => {
			capture.peers.delete(socket);
			if (capture.socket !== socket) return;
			capture.socket = undefined;
			if (!capture.closed) void this.#release(capture).catch(() => {});
		});
	}

	#closeSocket(capture: LiveCaptureTarget, graceful = false): void {
		if (capture.kind === "webrtc") {
			const assertion = capture.powerAssertion;
			capture.powerAssertion = undefined;
			assertion?.stop();
			if (capture.ownerTimer) clearTimeout(capture.ownerTimer);
			capture.ownerTimer = undefined;
			capture.closed = true;
			if (this.#webrtc === capture) this.#state.attached = false;
			return;
		}
		if (capture.closed) return;
		capture.closed = true;
		if (capture.timer) clearTimeout(capture.timer);
		capture.timer = undefined;
		capture.dictation?.dispose();
		for (const peer of capture.peers) {
			if (graceful && peer === capture.socket) {
				peer.setTimeout(0);
				peer.end();
				peer.destroySoon();
			} else peer.destroy();
		}
		capture.socket = undefined;
		capture.peers.clear();
		if (capture.server.listening) capture.server.close();
		else capture.server.once("listening", () => capture.server.close());
		void fs.unlink(capture.descriptor).catch(() => {});
		if (this.#capture === capture) this.#capture = undefined;
	}
	async #release(capture: LiveCaptureTarget): Promise<void> {
		this.#closeSocket(capture);
		if (capture.kind === "webrtc") await capture.controller?.stop();
		if (this.#current() === capture) {
			this.#state.phase = "off";
			this.#state.inputLevel = this.#state.outputLevel = 0;
			this.#state.muted = false;
		}
	}
}
