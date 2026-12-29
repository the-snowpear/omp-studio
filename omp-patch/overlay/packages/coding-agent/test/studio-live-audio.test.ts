import { Settings } from "../src/config/settings";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { once } from "node:events";
import { STENCIL_VOICE_MODEL, GROK_VOICES } from "../src/live/voice-protocol";
import { STENCIL_LIVE_MODEL } from "../src/live/public-protocol";
import { SessionManager } from "../src/session/session-manager";
import { expect, it, mock, vi } from "bun:test";
import * as natives from "@oh-my-pi/pi-natives";
import { LiveSessionController } from "../src/live/controller";
import { LiveTransport } from "../src/live/transport";
import { VoiceTransport } from "../src/live/voice-transport";
import { cfgLiveModel, cfgLiveProvider } from "../src/live/settings";
import { StencilCredential } from "../src/stencil/credential";
import type { AgentSessionEvent } from "../src/session/agent-session-events";
import type { AgentSession } from "../src/session/agent-session";
import { liveAudioSocketName, StudioLiveAudioService } from "../src/studio/services/live-audio-service";
import { StudioLiveService } from "../src/studio/services/live-service";
import { LIVE_VOICE_OPTIONS } from "../src/live/voices";

it("keeps Live on the caller's peer, bounds transcripts and rejects legacy PCM without opening a host device", async () => {
	const session = {
		sessionId: "one",
		settings: Settings.isolated({ "live.provider": "stencil", "live.autoGain": false }),
		sessionManager: SessionManager.inMemory(),
	} as AgentSession;
	const start = mock(() => {});
	session.sessionManager.appendCustomEntry("live-call", { event: "usage", usage: { seconds: 83 } });
	const audio = new StudioLiveAudioService(session, {
		createController: options => {
			expect(options.session).toBe(session);
			expect(options.voice).toBeUndefined();
			expect(options.sdpOffer).toBe("offer");
			let muted = false;
			return {
				sdpAnswer: "answer",
				get muted() {
					return muted;
				},
				async start() {
					start();
					options.callbacks.onPhase("listening");
					session.sessionManager.appendCustomEntry("live-call", { event: "start" });
					for (let turn = 1; turn <= 45; turn++)
						options.callbacks.onTranscript({ role: "assistant", turn, text: "x".repeat(2100), final: true });
				},
				async stop() {
					session.sessionManager.appendCustomEntry("live-transcript", { role: "user", text: "After reconnect" });
					session.sessionManager.appendCustomEntry("live-call", {
						event: "usage",
						usage: { seconds: 64 },
						final: true,
					});
					session.sessionManager.appendCustomEntry("live-call", { event: "end" });
					options.callbacks.onTerminal();
				},
				toggleMute() {
					muted = !muted;
				},
			};
		},
	});
	const control = new StudioLiveService(audio.factory);
	audio.bindControl(control);
	try {
		await expect(audio.execute({ kind: "live.audio.prepare", sessionId: "one" })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
		});
		expect(start).not.toHaveBeenCalled();
		expect(await audio.webRtcStatus("one")).toMatchObject({
			voice: "",
			provider: "stencil",
			processing: { autoGain: false },
		});
		await audio.connectWebRtc({ sessionId: "one", audioId: "peer", sdpOffer: "offer" });
		const state = await audio.webRtcStatus("one", "peer");
		expect(state.transcripts).toHaveLength(40);
		expect(state.transcripts[0]!.text.length).toBe(2000);
		expect(JSON.stringify(state)).not.toContain("offer");
		expect(
			(await audio.execute({ kind: "live.audio.mute", sessionId: "one", audioId: "peer", muted: true })).muted,
		).toBe(true);
		await expect(
			audio.execute({ kind: "live.audio.release", sessionId: "wrong", audioId: "peer" }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(state.lastUsage).toBeUndefined();
		const closed = await audio.execute({ kind: "live.audio.release", sessionId: "one", audioId: "peer" });
		expect(closed).toMatchObject({
			phase: "off",
			lastUsage: { seconds: 64, final: true },
			transcripts: [{ role: "user", text: "After reconnect" }],
		});
		expect((await audio.webRtcStatus("one")).lastUsage).toEqual(closed.lastUsage);
		expect(start).toHaveBeenCalledTimes(1);
	} finally {
		control.dispose();
		audio.dispose();
		await session.sessionManager.close();
	}
});

it("derives the same socket name as the desktop Host", () => {
	// The same vector is asserted in Studio's packages/studio-host/test/socket-paths.test.ts.
	expect(liveAudioSocketName("00000000-0000-4000-8000-000000000000")).toBe("a-db8055e0e0307d5a.sock");
});

it("reports live.audio.status unavailable when initialized without an audio root or socket directory", async () => {
	const previousRoot = process.env.OMP_STUDIO_MEDIA_ROOT;
	const previousSocketDir = process.env.OMP_STUDIO_SOCKET_DIR;
	delete process.env.OMP_STUDIO_MEDIA_ROOT;
	delete process.env.OMP_STUDIO_SOCKET_DIR;
	const audio = new StudioLiveAudioService({ sessionId: "one", settings: Settings.isolated() } as AgentSession);
	try {
		const state = await audio.execute({ kind: "live.audio.status", sessionId: "one" });
		expect(state.available).toBe(false);
	} finally {
		audio.dispose();
		if (previousRoot === undefined) delete process.env.OMP_STUDIO_MEDIA_ROOT;
		else process.env.OMP_STUDIO_MEDIA_ROOT = previousRoot;
		if (previousSocketDir === undefined) delete process.env.OMP_STUDIO_SOCKET_DIR;
		else process.env.OMP_STUDIO_SOCKET_DIR = previousSocketDir;
	}
});

it("loads all 26 native Live voice IDs without display-label translation", async () => {
	const audio = new StudioLiveAudioService({ sessionId: "one", settings: Settings.isolated() } as AgentSession);
	try {
		const state = await audio.execute({ kind: "live.audio.status", sessionId: "one" });
		expect(state.voices).toEqual(LIVE_VOICE_OPTIONS.map(voice => voice.value));
		expect(new Set(state.voices).size).toBe(26);
		expect(state.voices).toContain("haetsal");
		expect(state.voices).toContain("viola");
	} finally {
		audio.dispose();
	}
});

for (const mode of ["off", "idle", "display"] as const) {
	for (const end of ["stop", "dispose", "terminal"] as const) {
		it(`holds Live power for ${mode} until ${end}, independently of agent turns`, async () => {
			const release = mock(() => {});
			const acquire = mock(() => ({ stop: release }));
			let terminal: (() => void) | undefined;
			const audio = new StudioLiveAudioService(
				{
					sessionId: "one",
					settings: Settings.isolated({ "live.sleepPrevention": mode }),
				} as AgentSession,
				{
					startPowerAssertion: acquire,
					createController: options => {
						terminal = () => options.callbacks.onTerminal();
						return {
							sdpAnswer: "answer",
							muted: false,
							toggleMute() {},
							async start() {
								options.callbacks.onPhase("listening");
							},
							async stop() {
								options.callbacks.onTerminal();
							},
						};
					},
				},
			);
			const control = new StudioLiveService(audio.factory);
			audio.bindControl(control);
			try {
				expect(acquire).not.toHaveBeenCalled();
				await audio.connectWebRtc({ sessionId: "one", audioId: "power", sdpOffer: "offer" });
				expect(acquire).toHaveBeenCalledTimes(mode === "off" ? 0 : 1);
				if (mode !== "off")
					expect(acquire).toHaveBeenCalledWith({
						reason: "omp live call",
						idle: true,
						display: mode === "display",
						system: false,
						user: false,
					});
				expect(release).not.toHaveBeenCalled();
				if (end === "stop") await control.stop();
				else if (end === "dispose") audio.dispose();
				else terminal!();
				expect(release).toHaveBeenCalledTimes(mode === "off" ? 0 : 1);
				await control.stop();
				audio.dispose();
				expect(release).toHaveBeenCalledTimes(mode === "off" ? 0 : 1);
			} finally {
				control.dispose();
				audio.dispose();
			}
		});
	}
}

async function attachDevice(directory: string, audioId: string) {
	const descriptor = JSON.parse(await readFile(join(directory, "audio", `${audioId}.json`), "utf8"));
	expect(descriptor.version).toBe(3);
	const socket = connect(descriptor.endpoint);
	const send = async (value: unknown) => {
		const reply = once(socket, "data");
		socket.write((typeof value === "string" ? value : JSON.stringify(value)) + "\n");
		expect((await reply)[0].toString().trim()).toBe("OK");
	};
	await send(descriptor.token);
	return { socket, send };
}

for (const end of ["disconnect", "idle"] as const) {
	it(`starts Grok only on the authenticated socket, switches while muted and releases on ${end}`, async () => {
		const directory = await mkdtemp(join(process.platform === "win32" ? tmpdir() : "/tmp", "live-"));
		const session = {
			sessionId: "one",
			settings: Settings.isolated({
				"live.provider": "stencil",
				"live.model": STENCIL_VOICE_MODEL,
				"live.voice": "zenith",
				"live.sleepPrevention": "off",
			}),
			modelRegistry: {
				authStorage: {
					keys: { source: () => ({ kind: "env" }) },
					credentials: { hasOAuth: () => false, get: () => undefined },
				},
			},
			sessionManager: SessionManager.inMemory(),
		} as unknown as AgentSession;
		const started = mock(() => {});
		const stopped = Promise.withResolvers<void>();
		let idle: (() => void) | undefined;
		const audio = new StudioLiveAudioService(session, {
			directory,
			socketDirectory: directory,
			createController: ({ callbacks, route, sdpOffer, voice }) => {
				expect(route?.kind).toBe("host");
				expect(sdpOffer).toBeUndefined();
				expect(voice).toBe("zenith");
				let muted = false,
					idleMinutes: number | undefined;
				idle = () => {
					idleMinutes = 10;
					callbacks.onTerminal();
				};
				return {
					get muted() {
						return muted;
					},
					get endedIdleAfterMinutes() {
						return idleMinutes;
					},
					async start() {
						started();
						callbacks.onVoiceModel?.(STENCIL_VOICE_MODEL);
						callbacks.onPhase("listening");
					},
					toggleMute() {
						muted = !muted;
						callbacks.onPhase(muted ? "muted" : "listening");
					},
					async switchModel(model) {
						callbacks.onVoiceModel?.(model);
					},
					async stop() {
						stopped.resolve();
						await Bun.sleep(15);
						session.sessionManager.appendCustomEntry("live-call", {
							event: "usage",
							usage: { seconds: 7 },
							final: true,
						});
						callbacks.onTerminal();
					},
				};
			},
		});
		const control = new StudioLiveService(audio.factory);
		audio.bindControl(control);
		const prepare = () => audio.execute({ kind: "live.audio.prepare", route: "host", sessionId: "one" });
		try {
			expect(await audio.webRtcStatus("one")).toMatchObject({
				model: STENCIL_VOICE_MODEL,
				voices: GROK_VOICES,
				idleStopMinutes: 10,
			});
			await expect(
				audio.connectWebRtc({ sessionId: "one", audioId: "peer", sdpOffer: "offer" }),
			).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
			const cancelled = await prepare();
			await audio.execute({ kind: "live.audio.release", sessionId: "one", audioId: cancelled.audioId! });
			const audioId = (await prepare()).audioId!;
			await expect(audio.execute({ kind: "live.audio.start", audioId, sessionId: "one" })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE",
			});
			const { socket, send } = await attachDevice(directory, audioId);
			expect(started).not.toHaveBeenCalled();
			await send({ kind: "start", model: STENCIL_VOICE_MODEL, voice: "zenith" });
			expect(started).toHaveBeenCalledTimes(1);
			expect(await audio.webRtcStatus("one", audioId)).toMatchObject({
				route: "host",
				attached: true,
				voice: "zenith",
			});
			await expect(audio.execute({ kind: "live.audio.release", audioId, sessionId: "one" })).rejects.toMatchObject({
				code: "COMMAND_BLOCKED",
			});
			await send({ kind: "mute", muted: true });
			await send({ kind: "switch", model: STENCIL_LIVE_MODEL });
			expect(await audio.webRtcStatus("one", audioId)).toMatchObject({
				muted: true,
				model: STENCIL_LIVE_MODEL,
				voice: "",
			});
			if (end === "idle") {
				const closed = once(socket, "close");
				idle!();
				await closed;
				expect(await audio.webRtcStatus("one")).toMatchObject({
					attached: false,
					ended: "idle",
					endedIdleAfterMinutes: 10,
				});
			} else {
				socket.destroy();
				await stopped.promise;
				expect(await audio.webRtcStatus("one")).toMatchObject({
					attached: false,
					lastUsage: { seconds: 7, final: true },
				});
			}
			expect(audio.running).toBe(false);
			expect(await audio.webRtcStatus("one")).toMatchObject({ model: STENCIL_LIVE_MODEL, voice: "" });
		} finally {
			control.dispose();
			audio.dispose();
			await session.sessionManager.close();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

it("mutes each native source before its first frame and closes it before a pending send and final billing", async () => {
	const order: string[] = [];
	const voices: (string | undefined)[] = [];
	const records: object[] = [];
	const sending = Promise.withResolvers<void>();
	const sent = Promise.withResolvers<void>();
	const final = Promise.withResolvers<void>();
	const originalSocket = globalThis.WebSocket;
	let emit!: (event: AgentSessionEvent) => void;
	const session = {
		sessionId: "one",
		messages: [],
		settings: Settings.isolated({ "live.provider": "stencil" }),
		modelRegistry: { authStorage: {} },
		sessionManager: { appendCustomEntry: (_type: string, data: object) => records.push(data) },
		subscribe(listener: typeof emit) {
			emit = listener;
			return () => {};
		},
	} as unknown as AgentSession;
	const controller = new LiveSessionController({
		session,
		route: { kind: "host" },
		voiceModel: STENCIL_VOICE_MODEL,
		voice: "zenith",
		extractAssistantText: () => "Update",
		callbacks: { onPhase() {}, onLevels() {}, onTranscript() {}, onTerminal() {} },
	});
	try {
		vi.spyOn(StencilCredential.prototype, "resolve").mockResolvedValue("fixture");
		vi.spyOn(LiveTransport.prototype, "send").mockImplementation(async () => {
			sending.resolve();
			await sent.promise;
		});
		for (const name of ["LiveSocketAudio", "LiveWebRtcPeer"] as const) {
			const spy = vi.spyOn(natives, name) as unknown as { mockImplementation(fn: () => object): void };
			spy.mockImplementation(function () {
				let muted = false;
				return {
					setMuted(value: boolean) {
						muted = value;
					},
					async open() {
						order.push(`socket.open:${muted}`);
					},
					async createOffer() {
						order.push(`peer.open:${muted}`);
						return "offer";
					},
					async acceptAnswer() {},
					async waitForOpen() {},
					stats: () => ({}),
					async close() {
						order.push(`${name}.close`);
					},
				};
			});
		}
		globalThis.WebSocket = class {
			static OPEN = 1;
			readyState = 1;
			onopen?: () => void;
			onmessage?: (event: { data: string }) => void;
			constructor() {
				queueMicrotask(() =>
					this.onopen ? this.onopen() : this.receive({ type: "session.created", session: { id: "grok" } }),
				);
			}
			receive(data: object) {
				this.onmessage?.({ data: JSON.stringify(data) });
			}
			send(text: string) {
				const { type, session } = JSON.parse(text);
				if (type === "session.update") {
					voices.push(session.voice);
					this.receive({ type: "session.updated", session: { id: "grok" } });
				} else if (type === "session.start") {
					voices.push(session.audio?.output.voice);
					this.receive({ type: "session.created", transport: { type: "webrtc", sdp: "answer" } });
				} else if (type === "session.close") {
					order.push("usage.request");
					void final.promise.then(() => this.receive({ type: "session.closed", usage: { seconds: 17 } }));
				}
			}
			close() {
				order.push("socket.close");
			}
		} as unknown as typeof WebSocket;
		await controller.start();
		controller.toggleMute();
		await controller.switchRoute({ kind: "host", inputDevice: "usb" });
		expect(order.at(-1)).toBe("socket.open:true");
		await controller.switchModel(STENCIL_LIVE_MODEL);
		expect(voices).toEqual(["zenith", "zenith", undefined]);
		expect(order.at(-1)).toBe("peer.open:true");
		emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } } as AgentSessionEvent);
		await sending.promise;
		const stopping = controller.stop();
		expect(order.slice(-2)).toEqual(["LiveWebRtcPeer.close", "usage.request"]);
		sent.resolve();
		final.resolve();
		await stopping;
		expect(records).toContainEqual(expect.objectContaining({ event: "usage", final: true, usage: { seconds: 17 } }));
		expect(records.at(-1)).toMatchObject({ event: "end" });
	} finally {
		sent.resolve();
		final.resolve();
		await controller.stop();
		globalThis.WebSocket = originalSocket;
		vi.restoreAllMocks();
	}
});

it("does not reopen Grok audio when credentials resolve after cancellation", async () => {
	const abort = new AbortController();
	const credential = Promise.withResolvers<string>();
	const open = mock(async () => {
		throw new Error("Unexpected microphone open");
	});
	const close = mock(async () => {});
	try {
		vi.spyOn(StencilCredential.prototype, "resolve").mockReturnValue(credential.promise);
		const audio = vi.spyOn(natives, "LiveSocketAudio") as unknown as { mockImplementation(fn: () => object): void };
		audio.mockImplementation(function () {
			return { open, close };
		});
		const transport = new VoiceTransport({
			authStorage: {} as AgentSession["modelRegistry"]["authStorage"],
			sessionId: "one",
			instructions: "",
			signal: abort.signal,
			callbacks: { onEvent() {}, onLevels() {} },
		});
		const connecting = transport.connect();
		abort.abort();
		expect(close).toHaveBeenCalledTimes(1);
		credential.resolve("fixture");
		await expect(connecting).rejects.toThrow();
		expect(open).not.toHaveBeenCalled();
	} finally {
		vi.restoreAllMocks();
	}
});

for (const outcome of ["failed", "cancelled", "connected"] as const) {
	it(`only remembers a native model after a successful start (${outcome})`, async () => {
		const directory = await mkdtemp(join(process.platform === "win32" ? tmpdir() : "/tmp", "live-"));
		const settings = Settings.isolated({ "live.voice": "zenith" });
		cfgLiveProvider.override(settings, "codex");
		const session = {
			sessionId: "one",
			settings,
			modelRegistry: {
				authStorage: {
					keys: { source: () => ({ kind: "env" }) },
					credentials: { hasOAuth: () => true, get: () => undefined },
				},
			},
		} as unknown as AgentSession;
		const started = Promise.withResolvers<string | undefined>();
		const finish = Promise.withResolvers<void>();
		const stopped = Promise.withResolvers<void>();
		const audio = new StudioLiveAudioService(session, {
			directory,
			socketDirectory: directory,
			createController: ({ callbacks, voiceModel }) => ({
				muted: false,
				toggleMute() {},
				async start() {
					started.resolve(voiceModel);
					await finish.promise;
					callbacks.onPhase("listening");
				},
				async stop() {
					callbacks.onTerminal();
					stopped.resolve();
				},
			}),
		});
		const control = new StudioLiveService(audio.factory);
		audio.bindControl(control);
		const selection = () => [cfgLiveProvider.get(settings), cfgLiveModel.get(settings)];
		try {
			expect((await audio.webRtcStatus("one")).voice).toBe("");
			const lease = await audio.execute({ kind: "live.audio.prepare", sessionId: "one", route: "host" });
			const { socket } = await attachDevice(directory, lease.audioId!);
			const reply = once(socket, outcome === "connected" ? "data" : "close");
			socket.write(`${JSON.stringify({ kind: "start", model: STENCIL_VOICE_MODEL, voice: "zenith" })}\n`);
			expect(await started.promise).toBe(STENCIL_VOICE_MODEL);
			expect(selection()).toEqual(["codex", STENCIL_LIVE_MODEL]);
			if (outcome === "cancelled") {
				socket.destroy();
				await stopped.promise;
			}
			if (outcome === "failed") finish.reject(new Error("connection failed"));
			else finish.resolve();
			await reply;
			if (outcome === "cancelled") await Bun.sleep(0); // Let the late start finish.
			expect(selection()).toEqual(
				outcome === "connected" ? ["stencil", STENCIL_VOICE_MODEL] : ["codex", STENCIL_LIVE_MODEL],
			);
		} finally {
			finish.resolve();
			await control.stop();
			audio.dispose();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
