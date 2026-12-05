import { Settings } from "../src/config/settings";
import { expect, it, mock } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type Socket } from "node:net";
import type { AgentSession } from "../src/session/agent-session";
import { liveAudioSocketName, StudioLiveAudioService } from "../src/studio/services/live-audio-service";
import { StudioLiveService } from "../src/studio/services/live-service";
import { LIVE_VOICE_OPTIONS } from "../src/live/voices";

/** POSIX sockets live in the Host's short `OMP_STUDIO_SOCKET_DIR`; Windows uses named pipes. */
async function shortSocketDirectory(): Promise<string | undefined> {
	return process.platform === "win32" ? undefined : await mkdtemp(join("/tmp", "omp-la-"));
}
async function waitFor(check: () => boolean): Promise<void> {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await Bun.sleep(5);
	}
	throw new Error("Mock audio did not settle");
}
it("authenticates local PCM, uses the existing session, and releases on disconnect without reconnecting", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-live-audio-"));
	const socketDirectory = await shortSocketDirectory();
	const session = { sessionId: "one", settings: Settings.isolated() } as AgentSession;
	let starts = 0,
		stops = 0,
		frames = 0;
	const sockets: Socket[] = [];
	const audio = new StudioLiveAudioService(session, {
		directory,
		socketDirectory,
		createController: options => {
			expect(options.session).toBe(session);
			let stopped = false;
			let muted = false;
			let input: { stop(): void } | undefined;
			return {
				get muted() {
					return muted;
				},
				async start() {
					starts++;
					input = options.createAudioInput!((error, samples) => {
						expect(error).toBeNull();
						expect(samples[0]).toBeCloseTo(0.25);
						frames++;
					});
					options.callbacks.onPhase("listening");
					options.callbacks.onLevels(0.1, 0.2);
					for (let turn = 1; turn <= 45; turn++)
						options.callbacks.onTranscript({ role: "assistant", turn, text: "x".repeat(2100), final: true });
				},
				async stop() {
					if (stopped) return;
					stopped = true;
					stops++;
					input?.stop();
					options.callbacks.onTerminal();
				},
				toggleMute() {
					muted = !muted;
					options.callbacks.onPhase(muted ? "muted" : "listening");
				},
			};
		},
	});
	const control = new StudioLiveService(audio.factory);
	audio.bindControl(control);
	try {
		const prepared = await audio.execute({ kind: "live.audio.prepare", sessionId: "one", voice: "sol" });
		expect(starts).toBe(0);
		expect(prepared.phase).toBe("prepared");
		expect(JSON.stringify(prepared)).not.toContain(directory);
		const id = prepared.audioId!;
		const descriptor = JSON.parse(await readFile(join(directory, "audio", id + ".json"), "utf8"));
		if (socketDirectory !== undefined)
			expect(descriptor.endpoint).toBe(join(socketDirectory, liveAudioSocketName(id)));
		await expect(audio.execute({ kind: "live.audio.start", sessionId: "one", audioId: id })).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
		});
		expect(control.state().status).toBe("off");
		expect(starts).toBe(0);
		const denied = connect(descriptor.endpoint);
		sockets.push(denied);
		denied.on("error", () => {});
		await new Promise<void>(resolve => {
			denied.once("close", resolve);
			denied.once("connect", () => denied.write("0".repeat(64) + "\n"));
		});
		expect((await audio.execute({ kind: "live.audio.status", sessionId: "one" })).attached).toBe(false);
		const socket = connect(descriptor.endpoint);
		sockets.push(socket);
		socket.on("error", () => {});
		await new Promise<void>(resolve => {
			socket.once("data", data => {
				expect(data.toString()).toBe("OK\n");
				resolve();
			});
			socket.once("connect", () => socket.write(descriptor.token + "\n"));
		});
		await audio.execute({ kind: "live.audio.start", sessionId: "one", audioId: id });
		expect(starts).toBe(1);
		const frame = Buffer.alloc(8);
		frame.writeUInt32LE(4);
		frame.writeFloatLE(0.25, 4);
		socket.write(frame);
		await waitFor(() => frames === 1);
		const state = await audio.execute({ kind: "live.audio.status", sessionId: "one" });
		expect(state.transcripts).toHaveLength(40);
		expect(state.transcripts[0]!.text.length).toBe(2000);
		expect(JSON.stringify(state)).not.toContain(descriptor.token);
		const muted = await audio.execute({ kind: "live.audio.mute", sessionId: "one", audioId: id, muted: true });
		expect(muted.muted).toBe(true);
		await expect(
			audio.execute({ kind: "live.audio.release", sessionId: "wrong", audioId: id }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		socket.destroy();
		await waitFor(() => stops === 1);
		expect(control.state().status).toBe("off");
		expect((await audio.execute({ kind: "live.audio.status", sessionId: "one" })).phase).toBe("off");
		expect(starts).toBe(1);
		expect((await readdir(join(directory, "audio"))).filter(name => name.endsWith(".json"))).toEqual([]);
		const retry = await audio.execute({ kind: "live.audio.prepare", sessionId: "one" });
		expect(retry.audioId).not.toBe(id);
		expect(starts).toBe(1);
		await audio.execute({ kind: "live.audio.release", sessionId: "one", audioId: retry.audioId! });
	} finally {
		sockets.forEach(socket => socket.destroy());
		control.dispose();
		audio.dispose();
		await Bun.sleep(20);
		await rm(directory, { recursive: true, force: true });
		if (socketDirectory !== undefined) await rm(socketDirectory, { recursive: true, force: true });
	}
});

it("preparation expiry never opens a provider connection", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-live-expiry-"));
	const socketDirectory = await shortSocketDirectory();
	const audio = new StudioLiveAudioService({ sessionId: "one", settings: Settings.isolated() } as AgentSession, {
		directory,
		socketDirectory,
		prepareTimeoutMs: 50,
		createController: () => {
			throw new Error("Expired input must not create a controller");
		},
	});
	try {
		const prepared = await audio.execute({ kind: "live.audio.prepare", sessionId: "one" });
		await Bun.sleep(80);
		expect((await audio.execute({ kind: "live.audio.status", sessionId: "one" })).phase).toBe("off");
		expect(() => audio.factory.create({ deviceId: prepared.audioId, onActive() {}, onTerminal() {} })).toThrow(
			"Attach this window",
		);
	} finally {
		audio.dispose();
		await Bun.sleep(10);
		await rm(directory, { recursive: true, force: true });
		if (socketDirectory !== undefined) await rm(socketDirectory, { recursive: true, force: true });
	}
});

it("derives the same socket name as the desktop Host", () => {
	// The same vector is asserted in Studio's packages/studio-host/test/socket-paths.test.ts.
	expect(liveAudioSocketName("00000000-0000-4000-8000-000000000000")).toBe("a-db8055e0e0307d5a.sock");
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

it.skipIf(process.platform === "win32")(
	"reports audio unavailable instead of failing to bind without a short socket directory",
	async () => {
		const directory = await mkdtemp(join(tmpdir(), "studio-live-nosocket-"));
		const session = { sessionId: "one", settings: Settings.isolated() } as AgentSession;
		const missing = new StudioLiveAudioService(session, { directory, socketDirectory: "" });
		const tooLong = new StudioLiveAudioService(session, {
			directory,
			socketDirectory: join("/tmp", "x".repeat(100)),
		});
		try {
			expect((await missing.execute({ kind: "live.audio.status", sessionId: "one" })).available).toBe(false);
			await expect(missing.execute({ kind: "live.audio.prepare", sessionId: "one" })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE",
			});
			await expect(tooLong.execute({ kind: "live.audio.prepare", sessionId: "one" })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE",
			});
		} finally {
			missing.dispose();
			tooLong.dispose();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
