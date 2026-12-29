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
import { isLiveVoiceModel, LIVE_VOICE_MODELS, type LiveVoiceModel } from "../../live/models";
import { LIVE_MODEL } from "../../live/protocol";
import { grokVoice, GROK_VOICES, STENCIL_VOICE_MODEL } from "../../live/voice-protocol";
import { hasCodexLogin, liveProviderOf } from "../../live/transport";
import { cfgLiveIdleStopMinutes, cfgLiveModel, liveHostDeviceChoice } from "../../live/settings";
import { cfgOffline } from "../../config/auxiliary-model-policy";
import { peekStencilAuth } from "../../stencil/credential";
import type { LiveDeviceControl, LiveVoiceChoice } from "../live-audio-protocol";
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
	readonly endedIdleAfterMinutes?: number;
	switchModel?(model: LiveVoiceModel): Promise<void>;
	readonly muted: boolean;
}
interface Capture {
	kind: "dictation" | "host";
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
	sdpOffer?: string;
	lease?: Capture;
	model?: LiveVoiceModel;
	ownerTimer?: NodeJS.Timeout;
	controller?: Controller;
	stopping?: Promise<void>;
	powerAssertion?: PowerAssertionHandle;
	started: boolean;
	closed: boolean;
}
type LiveCaptureTarget = Capture | WebRtcCapture;
const voiceIds = LIVE_VOICE_OPTIONS.map(option => option.value);
/** A saved Grok ID is not a GPT-Live voice. Custom endpoints have their own names. */
function voiceForModel(model: string | undefined, voice = ""): string {
	if (!model || !voice) return voice;
	if (model === STENCIL_VOICE_MODEL) return grokVoice(voice);
	return GROK_VOICES.some(id => id === voice.toLowerCase()) ? "" : voice;
}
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
					...(capture.lease
						? {
								voiceModel: capture.model,
								route: { kind: "host" as const, ...liveHostDeviceChoice(this.session.settings) },
							}
						: { sdpOffer: capture.sdpOffer }),
					extractAssistantText: message =>
						message.content
							.filter(part => part.type === "text")
							.map(part => part.text)
							.join("\n"),
					callbacks: {
						onVoiceModel: model => {
							if (this.#current() !== capture || capture.closed) return;
							if (capture.model && capture.model !== model) capture.voice = "";
							capture.model = model;
							this.#state.model = model;
							this.#state.voices = model === STENCIL_VOICE_MODEL ? GROK_VOICES : voiceIds;
							this.#state.voice = model === STENCIL_VOICE_MODEL ? grokVoice(capture.voice) : capture.voice;
						},
						onPhase: phase => {
							if (this.#current() !== capture || capture.closed) return;
							this.#state.phase = phase;
							if (phase === "listening") callbacks.onActive();
						},
						onLevels: (input, output) => {
							if (this.#current() !== capture || capture.closed) return;
							this.#state.inputLevel = this.#state.muted ? 0 : input;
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
								const idle = capture.controller?.endedIdleAfterMinutes;
								this.#state.ended = error ? "error" : idle !== undefined ? "idle" : "ended";
								if (idle !== undefined) this.#state.endedIdleAfterMinutes = idle;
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
			const { model } = this.#catalog();
			if (model === STENCIL_VOICE_MODEL)
				throw new StudioLiveError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText("Grok Voice 需要本机桌面音频设备。", "Grok Voice requires local desktop audio devices."),
				);
			const capture: WebRtcCapture = {
				kind: "webrtc",
				id: operation.audioId,
				sessionId: operation.sessionId,
				voice:
					operation.voice === ""
						? ""
						: voiceForModel(model, resolveLiveVoice(this.session.settings, operation.voice)),
				sdpOffer: operation.sdpOffer,
				started: false,
				closed: false,
			};
			this.#webrtc = capture;
			this.#touchWebRtcOwner(capture, 60_000);
			this.#state = {
				...blank(true),
				route: "webrtc",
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
			return { audioId: capture.id, sdpAnswer, state: { ...this.#catalog(), ...structuredClone(this.#state) } };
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

	#catalog(): Pick<LiveAudioState, "model" | "models" | "idleStopMinutes" | "agentWorking"> {
		const { settings, modelRegistry } = this.session;
		const common = {
			idleStopMinutes: cfgLiveIdleStopMinutes.get(settings),
			agentWorking: !!(this.session.isStreaming || this.session.isRunActive),
		};
		if (cfgLiveEndpoint.get(settings)?.trim()) return common;
		const storage = modelRegistry?.authStorage;
		const accounts = {
			codex: !!storage && hasCodexLogin(storage),
			stencil: peekStencilAuth(storage).status !== "missing",
		};
		const offline = cfgOffline.get(settings);
		const sessionProvider = liveProviderOf(this.session.model?.provider);
		const configured = cfgLiveProvider.get(settings);
		const provider =
			configured !== "auto" ? configured : offline ? sessionProvider : accounts.codex ? "codex" : "stencil";
		const model = provider === "stencil" ? cfgLiveModel.get(settings) : LIVE_MODEL;
		const models = Object.keys(LIVE_VOICE_MODELS)
			.filter(isLiveVoiceModel)
			.map((id): LiveVoiceChoice => {
				const { label, provider } = LIVE_VOICE_MODELS[id];
				const hostOnly = id === STENCIL_VOICE_MODEL;
				const blocked =
					offline && sessionProvider !== provider ? "offline" : !accounts[provider] ? "account" : undefined;
				return {
					id,
					label,
					provider,
					hostOnly,
					voices: hostOnly ? GROK_VOICES : voiceIds,
					...(blocked ? { blocked } : {}),
				};
			});
		return { ...common, model, models };
	}

	/** Called only by the authenticated desktop socket, never by a Bridge command or SDP offer. */
	async #deviceControl(lease: Capture, input: LiveDeviceControl): Promise<void> {
		if (
			lease !== this.#capture ||
			lease.closed ||
			!lease.socket ||
			lease.sessionId !== this.session.sessionId ||
			this.#disposed
		)
			throw new StudioLiveError("COMMAND_BLOCKED", "Live device detached");
		const call = this.#webrtc;
		if (input.kind === "mute") {
			if (!call?.controller || call.lease !== lease || typeof input.muted !== "boolean")
				throw new Error("No active device");
			if (call.controller.muted !== input.muted) call.controller.toggleMute();
			this.#state.muted = call.controller.muted;
			if (this.#state.muted) this.#state.inputLevel = 0;
			return;
		}
		const { model } = input;
		const catalog = this.#catalog();
		if (
			typeof model !== "string" ||
			!isLiveVoiceModel(model) ||
			!catalog.models?.some(row => row.id === model && !row.blocked)
		)
			throw new StudioLiveError("COMMAND_BLOCKED", "Live model is unavailable");
		const remember = () => {
			if (model === catalog.model) return;
			cfgLiveProvider.override(this.session.settings, LIVE_VOICE_MODELS[model].provider);
			if (model !== LIVE_MODEL) cfgLiveModel.override(this.session.settings, model);
		};
		if (input.kind === "switch") {
			if (!call?.controller?.switchModel || call.lease !== lease || call.closed) throw new Error("No active device");
			if (model === call.model) return;
			this.#touchWebRtcOwner(call, 60_000);
			await call.controller.switchModel(model);
			if (call.closed || this.#current() !== call) return;
			remember();
			this.#touchWebRtcOwner(call);
			return;
		}
		if (
			input.kind !== "start" ||
			call ||
			!this.#control ||
			typeof input.voice !== "string" ||
			input.voice.length > 128 ||
			input.voice.includes("\0")
		)
			throw new Error("Invalid Live device start");
		const capture: WebRtcCapture = {
			kind: "webrtc",
			lease,
			model,
			id: lease.id,
			sessionId: lease.sessionId,
			voice: voiceForModel(model, input.voice.trim()),
			started: false,
			closed: false,
		};
		this.#webrtc = capture;
		this.#state = {
			...blank(true),
			audioId: lease.id,
			model,
			route: "host",
			voice: capture.voice,
			attached: true,
			phase: "connecting",
		};
		this.#touchWebRtcOwner(capture, 60_000);
		try {
			const result = await this.#control.start(capture.id);
			if (
				capture.closed ||
				this.#current() !== capture ||
				capture.sessionId !== this.session.sessionId ||
				result.status !== "active" ||
				result.deviceId !== capture.id
			)
				throw new StudioLiveError("COMMAND_BLOCKED", "Live connection was cancelled");
			remember();
			this.#touchWebRtcOwner(capture);
		} catch (cause) {
			await this.#release(capture);
			throw cause;
		}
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
			const capture = await this.#prepareChannel(operation.sessionId, inspection);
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
		for (let i = branch.length - 1; i >= 0; --i) {
			const entry = branch[i]!;
			if (entry.type !== "custom") continue;
			if (entry.customType === "live-call") {
				if (typeof entry.data !== "object" || !entry.data || !("event" in entry.data)) continue;
				if (entry.data.event === "start") break;
				if (entry.data.event === "end") {
					state.ended =
						"error" in entry.data
							? "error"
							: "reason" in entry.data && entry.data.reason === "idle"
								? "idle"
								: "ended";
				}
				const usage = liveCallUsage(entry.data);
				if (usage) {
					if (!state.lastUsage) state.lastUsage = usage;
					else if ("mediaIndex" in entry.data) {
						state.lastUsage.seconds += usage.seconds;
						state.lastUsage.final &&= usage.final;
						for (const key of ["usdBudgetEquivalent", "paidCreditsEquivalent"] as const) {
							if (state.lastUsage[key] === undefined || usage[key] === undefined) delete state.lastUsage[key];
							else state.lastUsage[key] += usage[key];
						}
					}
				}
			}
			if (entry.customType !== "live-transcript" || state.transcripts.length >= 40) continue;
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
			if (
				operation.kind === "live.audio.prepare" &&
				operation.route === "host" &&
				this.#control &&
				this.#catalog().models
			) {
				const lease = await this.#prepareChannel(operation.sessionId);
				return { ...blank(true), route: "host", phase: "prepared", audioId: lease.id } satisfies LiveAudioState;
			}
			if (operation.kind === "live.audio.prepare" || operation.kind === "live.audio.start")
				throw new StudioLiveError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText("实时语音需要支持 WebRTC 的客户端。", "Live requires a client with WebRTC support."),
				);
			const lease = this.#capture;
			if (
				operation.kind === "live.audio.release" &&
				lease?.kind === "host" &&
				!lease.socket &&
				lease.id === operation.audioId &&
				lease.sessionId === operation.sessionId
			) {
				// A window may close before prepare returns. Once authenticated, only its socket can release the device.
				await this.#release(lease);
			} else if (operation.kind !== "live.audio.status") {
				const capture = this.#webrtc;
				if (
					!capture ||
					capture.lease ||
					operation.audioId !== capture.id ||
					capture.sessionId !== operation.sessionId
				)
					throw new StudioLiveError("COMMAND_BLOCKED", "This Live call has ended or belongs to another window");
				if (operation.kind === "live.audio.release") await this.#release(capture);
				else {
					if (!capture.controller || capture.closed)
						throw new StudioLiveError("COMMAND_BLOCKED", "Start Live before changing mute");
					if (capture.controller.muted !== operation.muted) capture.controller.toggleMute();
					this.#state.muted = capture.controller.muted;
				}
			}
			// Terminal usage is persisted asynchronously after a socket disconnect.
			if (this.#webrtc?.stopping) await this.#webrtc.stopping;
			const current = this.#webrtc?.sessionId === operation.sessionId ? this.#state : undefined;
			const state = current && current.attached ? current : this.#recentCall();
			if (current && !current.attached && current.ended) {
				state.ended ??= current.ended;
				if (state.ended === "idle" && current.endedIdleAfterMinutes !== undefined)
					state.endedIdleAfterMinutes = current.endedIdleAfterMinutes;
				if (current.error) {
					state.error = current.error;
					state.phase = "error";
				}
			}
			const endpoint = cfgLiveEndpoint.get(this.session.settings)?.trim() || undefined;
			const catalog = this.#catalog();
			const model = state.model ?? catalog.model;
			return {
				...catalog,
				...structuredClone(state),
				voices: model === STENCIL_VOICE_MODEL ? GROK_VOICES : voiceIds,
				voice: state.attached ? state.voice : voiceForModel(model, resolveLiveVoice(this.session.settings)),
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
	async #prepareChannel(sessionId: string, dictation?: DictationConfigurationInspection): Promise<Capture> {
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
			kind: dictation ? "dictation" : "host",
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
		if (dictation)
			capture.dictation = new StudioDictationCapture(
				id,
				dictation.configuration,
				{
					settings: this.session.settings,
					registry: this.session.modelRegistry,
					getSessionId: () => sessionId,
					getSessionProvider: () => this.session.model?.provider,
					configuration: {
						model: dictation.model,
						language: dictation.configuration.language,
						submitTrigger: dictation.configuration.submitTrigger,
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
					version: dictation ? 2 : 3,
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
		let authenticated = false,
			controlling = false;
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
				socket.setTimeout(capture.kind === "host" ? 5000 : 0);
				socket.write("OK\n");
				capture.dictation?.input({ kind: "snapshot" });
				void fs.unlink(capture.descriptor).catch(() => {});
			}
			try {
				if (capture.kind === "host") {
					if (pending.length > 4096) throw new Error("Live control frame too large");
					const newline = pending.indexOf(10);
					if (newline === -1) return;
					const frame = pending.subarray(0, newline).toString("utf8");
					pending = pending.subarray(newline + 1);
					socket.setTimeout(0);
					if (controlling || pending.length > 0) throw new Error("Live device busy");
					const control = JSON.parse(frame) as LiveDeviceControl;
					controlling = true;
					void this.#deviceControl(capture, control)
						.then(
							() => {
								if (!capture.closed) socket.write("OK\n");
							},
							() => {
								if (!this.#webrtc) socket.setTimeout(5000);
								if (!capture.closed) socket.write("NO\n");
							},
						)
						.finally(() => {
							controlling = false;
						});
					return;
				}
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
			if (!capture.closed) {
				const owner = this.#webrtc?.lease === capture ? this.#webrtc : capture;
				void this.#release(owner).catch(() => {});
			}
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
			if (capture.lease) this.#closeSocket(capture.lease);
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
		if (capture.kind === "webrtc" && capture.controller) await (capture.stopping ??= capture.controller.stop());
		if (this.#current() === capture) {
			this.#state.phase = "off";
			this.#state.inputLevel = this.#state.outputLevel = 0;
			this.#state.muted = false;
		}
	}
}
