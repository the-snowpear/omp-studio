import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { daemonClient, isolateDaemonForSmokeTest, probeDaemon, smokeTestDaemon } from "../src/daemon/client";
import { DAEMON_DIR_ENV, DAEMON_IDLE_EXIT_GRACE_ENV, DAEMON_TCP_ENV, DAEMON_WORKER_ARG } from "../src/daemon/protocol";
import { installStudioRuntimePorts } from "../src/studio/runtime-ports";
import { daemonLockHeld, IsolatedDaemon, isAlive, waitFor } from "./fixtures/daemon-harness";

installStudioRuntimePorts();

const envKeys = [DAEMON_DIR_ENV, DAEMON_TCP_ENV, DAEMON_IDLE_EXIT_GRACE_ENV, "OMP_STUDIO_LOCALE"] as const;
let previous: Record<string, string | undefined>;
beforeEach(() => {
	previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
});
afterEach(() => {
	mock.restore();
	for (const key of envKeys) {
		if (previous[key] === undefined) delete process.env[key];
		else process.env[key] = previous[key];
	}
});

async function connectedPid(): Promise<number> {
	const probe = await probeDaemon();
	if (!probe) throw new Error("The isolated smoke daemon is not answering");
	try {
		return probe.welcome.daemon.pid;
	} finally {
		probe.close();
	}
}

test("a fresh daemon survives its normal idle window until the first client, then exits promptly", async () => {
	const isolated = await IsolatedDaemon.create();
	const daemon = Bun.spawn([process.execPath, path.join(import.meta.dir, "../src/cli.ts"), DAEMON_WORKER_ARG], {
		env: {
			...process.env,
			[DAEMON_IDLE_EXIT_GRACE_ENV]: "50",
			PI_CODING_AGENT_DIR: path.join(isolated.dir, "agent"),
		},
		stdin: "ignore",
		stdout: "ignore",
		stderr: "inherit",
	});
	isolated.track(daemon.pid);
	try {
		await waitFor(daemonLockHeld, "the fresh daemon to acquire its lock");
		// No client has connected: even a caller delayed well past the 50 ms idle window can still dial.
		await Bun.sleep(1_000);
		expect(daemon.exitCode).toBeNull();
		const client = await probeDaemon();
		expect(client).toBeDefined();
		expect(client!.welcome.daemon.pid).toBe(daemon.pid);
		client!.close();
		await waitFor(() => daemon.exitCode !== null, "normal idle exit after the first client disconnects", 3_000);
		expect(await daemon.exited).toBe(0);
	} finally {
		await isolated.dispose();
	}
}, 60_000);

test("smoke holds its daemon across idle gaps and waits for process exit before deleting its directory", async () => {
	process.env[DAEMON_IDLE_EXIT_GRACE_ENV] = "50";
	const cleanup = await isolateDaemonForSmokeTest();
	const root = process.env[DAEMON_DIR_ENV]!;
	const pid = await connectedPid();
	try {
		await smokeTestDaemon();
		// Other worker probes may take much longer than the daemon's idle grace.
		await Bun.sleep(200);
		expect(await connectedPid()).toBe(pid);
		await smokeTestDaemon();
	} finally {
		await cleanup();
	}
	expect(isAlive(pid)).toBe(false);
	expect(await fs.stat(root).catch(() => undefined)).toBeUndefined();
	expect(process.env[DAEMON_DIR_ENV]).toBe(previous[DAEMON_DIR_ENV]);
	expect(process.env[DAEMON_TCP_ENV]).toBe(previous[DAEMON_TCP_ENV]);
}, 60_000);

test("temporary-directory EBUSY only warns after a successful daemon probe, in both locales", async () => {
	for (const locale of ["zh", "en"]) {
		process.env.OMP_STUDIO_LOCALE = locale;
		const cleanup = await isolateDaemonForSmokeTest();
		const root = process.env[DAEMON_DIR_ENV]!;
		try {
			await smokeTestDaemon();
			// A transient lock is retried silently. Only a persistent lock should produce a warning.
			const remove = spyOn(fs, "rm").mockRejectedValue(
				Object.assign(new Error("EBUSY: daemon.db"), { code: "EBUSY" }),
			);
			let diagnostic = "";
			const stderr = spyOn(process.stderr, "write").mockImplementation(chunk => {
				diagnostic += String(chunk);
				return true;
			});
			try {
				await cleanup();
				expect(diagnostic).toContain("EBUSY");
				expect(diagnostic).toContain(locale === "zh" ? "无法清理" : "could not remove");
			} finally {
				remove.mockRestore();
				stderr.mockRestore();
			}
		} finally {
			await cleanup();
			await fs.rm(root, { recursive: true, force: true });
		}
	}
}, 90_000);

test("worker probes cannot replace an exited smoke daemon with a detached daemon", async () => {
	const cleanup = await isolateDaemonForSmokeTest();
	const pid = await connectedPid();
	try {
		const firstPing = await (await daemonClient()).request({ op: "ping" });
		expect(firstPing.pid).toBe(pid);
		process.kill(pid, "SIGKILL");
		await waitFor(() => !isAlive(pid), "the smoke daemon to exit between worker probes");

		const worker = await daemonClient();
		await expect(worker.request({ op: "ping" })).rejects.toBeInstanceOf(Error);
		await expect(smokeTestDaemon()).rejects.toBeInstanceOf(Error);
		const replacement = await probeDaemon();
		try {
			expect(replacement).toBeUndefined();
		} finally {
			replacement?.close();
		}
	} finally {
		// Also reclaim a replacement if this regression test fails against old code.
		const remaining = await probeDaemon();
		if (remaining) {
			try {
				const remainingPid = remaining.welcome.daemon.pid;
				if (remainingPid !== pid) {
					await remaining.request({ op: "shutdown" });
					remaining.close();
					await waitFor(() => !isAlive(remainingPid), "the replacement daemon to exit");
				}
			} finally {
				remaining.close();
			}
		}
		await cleanup();
	}
}, 60_000);

test("an exited smoke daemon is not replaced and cleanup EBUSY cannot hide its real probe failure", async () => {
	const cleanup = await isolateDaemonForSmokeTest();
	const root = process.env[DAEMON_DIR_ENV]!;
	try {
		const pid = await connectedPid();
		process.kill(pid, "SIGKILL");
		await waitFor(() => !isAlive(pid), "the smoke daemon to exit");
		let probeFailure: unknown;
		let observed: unknown;
		const remove = spyOn(fs, "rm").mockRejectedValueOnce(
			Object.assign(new Error("EBUSY: daemon.db"), { code: "EBUSY" }),
		);
		try {
			try {
				await smokeTestDaemon();
			} catch (error) {
				probeFailure = error;
				throw error;
			} finally {
				await cleanup();
			}
		} catch (error) {
			observed = error;
		} finally {
			remove.mockRestore();
		}
		expect(probeFailure).toBeInstanceOf(Error);
		expect(observed).toBe(probeFailure);
	} finally {
		await cleanup();
		await fs.rm(root, { recursive: true, force: true });
	}
}, 60_000);

test("cleanup of an earlier smoke never shuts down a daemon selected by a later isolation", async () => {
	const firstCleanup = await isolateDaemonForSmokeTest();
	const firstPid = await connectedPid();
	try {
		const secondCleanup = await isolateDaemonForSmokeTest();
		const secondPid = await connectedPid();
		try {
			await firstCleanup();
			expect(isAlive(firstPid)).toBe(false);
			expect(await connectedPid()).toBe(secondPid);
			await smokeTestDaemon();
		} finally {
			await secondCleanup();
		}
		expect(isAlive(secondPid)).toBe(false);
	} finally {
		await firstCleanup();
	}
}, 90_000);
