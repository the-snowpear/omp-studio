import { Settings } from "../src/config/settings";
import { SessionManager } from "../src/session/session-manager";
import { expect, it, mock } from "bun:test";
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
