import { expect, test } from "bun:test";
import { $ } from "bun";
import * as path from "node:path";
import { AgentPauseGate } from "@oh-my-pi/pi-agent-core";
import { Settings } from "../src/config/settings";
import { getPauseControlPort, getQueuedCompactionPort, registerPauseControlPort } from "../src/modes/types";
import { getRatchetBoundaryPort } from "../src/ratchet/prelude-definition";
import type { AgentSession } from "../src/session/agent-session";
import { resolveSessionCompactionSettings } from "../src/session/context-usage";
import { SessionManager } from "../src/session/session-manager";
import { THREAD_SERVICES, registerExtraThreadService } from "../src/thread/services/index";
import { createSessionEntryIdentity } from "../src/thread/session-publisher";
import {
	getComputerObservationPort,
	registerComputerObservationPort,
	type ComputerLifecycleEvent,
} from "../src/tools/computer/protocol";
import { registerComputerScope } from "../src/studio/computer-runtime-lifecycle";
import { installStudioRuntimePorts } from "../src/studio/runtime-ports";
import { SESSION_COMPACTION_ENTRY } from "../src/studio/session-compaction-protocol";
import { StudioPauseService } from "../src/studio/services/pause-service";
import { StudioQueuedCompactionService } from "../src/studio/services/queued-compaction-service";
import { installStudioRatchetBoundary } from "../src/studio/services/ratchet-boundary";

// A fresh process ensures another test's Studio imports cannot hide missing defaults or worker wiring.
async function isolatedRuntime(script: string): Promise<unknown> {
	const result = await $`${process.execPath} -e ${script}`
		.cwd(path.resolve(import.meta.dir, ".."))
		.quiet()
		.nothrow();
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	return JSON.parse(result.text());
}

test("unmounted runtimes omit host services without disabling native compaction or event publication", async () => {
	const state = await isolatedRuntime(`
		import { Settings } from "./src/config/settings";
		import { formatDaemonLocale } from "./src/daemon/client";
		import { getPauseControlPort, getQueuedCompactionPort } from "./src/modes/types";
		import { getRatchetBoundaryPort } from "./src/ratchet/prelude-definition";
		import { resolveSessionCompactionSettings } from "./src/session/context-usage";
		import { SessionManager } from "./src/session/session-manager";
		import { THREAD_SERVICES } from "./src/thread/services/index";
		import { createSessionEntryIdentity } from "./src/thread/session-publisher";
		import { getComputerObservationPort } from "./src/tools/computer/protocol";
		const manager = SessionManager.inMemory();
		try {
			const port = getComputerObservationPort();
			port.event({ kind: "run", identity: { runId: "r", sessionId: "s" }, phase: "running", at: 1 });
			port.consumeIntent("s", { role: "user" });
			port.deliver("s", "call", {});
			const ratchet = getRatchetBoundaryPort();
			await ratchet.enforce(process.cwd(), { action: "plan", flow: "unmounted" });
			await ratchet.setup(process.cwd(), { flow: "unmounted" });
			await ratchet.gate(process.cwd(), "unmounted", "candidate", {});
			const message = { role: "user", content: "hello", timestamp: 1 };
			const event = createSessionEntryIdentity(manager).prepare({ type: "message_start", message });
			console.log(JSON.stringify({
				pause: Boolean(getPauseControlPort()), queue: Boolean(getQueuedCompactionPort("s")),
				scoped: port.has("s"), permits: (await port.permits("s")).length,
				automatic: resolveSessionCompactionSettings(Settings.isolated({ "compaction.enabled": true }), null, manager).enabled,
				disabled: resolveSessionCompactionSettings(Settings.isolated({ "compaction.enabled": false }), null, manager).enabled,
				entryId: event.studioEntryId ?? null,
				studioThread: THREAD_SERVICES.some(service => service.name === "studio"),
				locale: formatDaemonLocale("中文", "English")
			}));
		} finally { await manager.close(); }
	`);
	expect(state).toEqual({
		pause: false,
		queue: false,
		scoped: false,
		permits: 0,
		automatic: true,
		disabled: false,
		entryId: null,
		studioThread: false,
		locale: "English",
	});
}, 20_000);

test("unmounted queue editing keeps attachments and unchanged rich documents", async () => {
	const state = await isolatedRuntime(`
		import { editQueuedRichText } from "./src/session/queued-messages";
		const image = { type: "image", n: 1, ref: 7 };
		const secret = { type: "secret", id: "token" };
		const original = ["hello ", secret, image];
		const pasted = [{ type: "paste", n: 1, wrapped: true, content: ["old text", image] }];
		console.log(JSON.stringify({
			plain: editQueuedRichText(["before"], "after"),
			unchanged: editQueuedRichText(original, "hello @s:token") === original,
			changed: editQueuedRichText(pasted, "new text"),
		}));
	`);
	expect(state).toEqual({
		plain: ["after"],
		unchanged: true,
		changed: ["new text", { type: "image", n: 1, ref: 7 }],
	});
}, 20_000);

test("mounting the computer port restores scoped permits, revocation and delivery boundaries", async () => {
	const previous = getComputerObservationPort();
	const controller = new AbortController();
	const events: ComputerLifecycleEvent[] = [];
	const boundaries: string[] = [];
	const release = registerComputerScope({
		owns: sessionId => sessionId === "seam-session",
		authorize: () => ({ signal: controller.signal, revision: 3 }),
		event: event => events.push(event),
		consumeIntent: () => boundaries.push("started"),
		deliver: () => boundaries.push("delivered"),
	});
	try {
		registerComputerObservationPort(undefined);
		expect(getComputerObservationPort().has("seam-session")).toBe(false);
		getComputerObservationPort().consumeIntent("seam-session", {});
		expect(boundaries).toEqual([]);
		installStudioRuntimePorts();
		const port = getComputerObservationPort();
		expect(port.has("seam-session")).toBe(true);
		expect(port.has("unrelated-session")).toBe(false);
		const [permit] = await port.permits("seam-session");
		expect(permit?.revision).toBe(3);
		controller.abort();
		expect(permit?.signal.aborted).toBe(true);
		port.consumeIntent("seam-session", {});
		port.event({ kind: "run", identity: { sessionId: "seam-session", runId: "r" }, phase: "running", at: 1 });
		port.deliver("seam-session", "call", {});
		port.deliver("unrelated-session", "call", {});
		expect(boundaries).toEqual(["started", "delivered"]);
		expect(events.map(event => event.kind)).toEqual(["run"]);
	} finally {
		release();
		registerComputerObservationPort(previous);
	}
});

test("pause and queued compaction ports operate on the registered authority and release session ownership", async () => {
	installStudioRuntimePorts();
	const previousPause = getPauseControlPort();
	const gate = new AgentPauseGate();
	const pause = new StudioPauseService(gate);
	const states: boolean[] = [];
	registerPauseControlPort(pause);
	const unsubscribe = getPauseControlPort()!.onChange(state => states.push(state.paused));
	const manager = SessionManager.inMemory();
	const compactions: Array<string | undefined> = [];
	const barriers = new Set<string>();
	const queued = new StudioQueuedCompactionService({
		sessionManager: manager,
		registerSessionChangeCallback: () => () => {},
		agent: { isPaused: false },
		queuedMessageCount: 0,
		waitForIdle: async () => {},
		waitForAdmittedSubmissions: async () => {},
		waitForRunEnd: async () => {},
		beginStudioQueueBarrier: (id: string) => barriers.add(id),
		releaseStudioQueueBarrier: (id: string) => barriers.delete(id),
		compact: async (instructions?: string) => {
			compactions.push(instructions);
		},
	} as unknown as AgentSession);
	try {
		const epoch = getPauseControlPort()!.pause().pauseEpoch;
		expect(gate.paused).toBe(true);
		getPauseControlPort()!.resume(epoch);
		expect(gate.paused).toBe(false);
		expect(states).toEqual([true, false]);
		const control = getQueuedCompactionPort(manager.getSessionId())!;
		control.enqueue("preserve decisions");
		expect(control.running).toBe(true);
		expect(barriers.size).toBe(1);
		await control.wait();
		expect(compactions).toEqual(["preserve decisions"]);
		expect(control.running).toBe(false);
		expect(barriers.size).toBe(0);
	} finally {
		unsubscribe();
		registerPauseControlPort(previousPause);
		queued.dispose();
		await manager.close();
	}
	expect(getQueuedCompactionPort(manager.getSessionId())).toBeUndefined();
});

test("mounted session ports preserve persisted entry identities and conversation compaction overrides", async () => {
	installStudioRuntimePorts();
	const manager = SessionManager.inMemory();
	try {
		const settings = Settings.isolated({ "compaction.enabled": true, "compaction.thresholdTokens": 90_000 });
		manager.appendCustomEntry(SESSION_COMPACTION_ENTRY, { sessionId: manager.getSessionId(), input: "150k" });
		expect(resolveSessionCompactionSettings(settings, null, manager).thresholdTokens).toBe(150_000);
		const identity = createSessionEntryIdentity(manager);
		const message = { role: "user" as const, content: "retained message", timestamp: 7 };
		const started = identity.prepare({ type: "message_start", message });
		const persisted = manager.appendMessage(message);
		const ended = identity.prepare({ type: "message_end", message });
		expect(started.studioEntryId).toBe(persisted);
		expect(ended.studioEntryId).toBe(persisted);
	} finally {
		await manager.close();
	}
});

test("mounted ratchet boundaries reject other flows and publish setup and gate transitions", async () => {
	installStudioRuntimePorts();
	const calls: string[] = [];
	const release = installStudioRatchetBoundary(
		process.cwd(),
		"seam-flow",
		2,
		() => false,
		async variant => {
			calls.push(variant);
		},
		true,
		async parameters => {
			calls.push(String(parameters.action));
		},
	);
	try {
		const port = getRatchetBoundaryPort();
		await expect(port.enforce(process.cwd(), { flow: "another-flow", action: "plan" })).rejects.toThrow("one flow");
		await port.setup(process.cwd(), { flow: "seam-flow", action: "plan" });
		await port.gate(process.cwd(), "seam-flow", "candidate", {});
		expect(calls).toEqual(["plan", "candidate"]);
	} finally {
		release();
	}
});

test("thread service registration is repeatable and extra services boot before executor", () => {
	installStudioRuntimePorts();
	installStudioRuntimePorts();
	const service = { name: "seam-test" };
	const release = registerExtraThreadService(service);
	const releaseDuplicate = registerExtraThreadService(service);
	try {
		releaseDuplicate();
		const names = THREAD_SERVICES.map(candidate => candidate.name);
		expect(names.filter(name => name === "studio")).toEqual(["studio"]);
		expect(names.filter(name => name === service.name)).toEqual([service.name]);
		expect(names.indexOf("studio")).toBeLessThan(names.indexOf("executor"));
		expect(names.indexOf(service.name)).toBeLessThan(names.indexOf("executor"));
	} finally {
		release();
	}
	expect(THREAD_SERVICES.some(candidate => candidate.name === service.name)).toBe(false);
});

test("settings startup mounts daemon localization and tracks zh to en to zh without reloading", async () => {
	expect(
		await isolatedRuntime(`
		import "./src/studio/settings-defaults";
		import { formatDaemonLocale } from "./src/daemon/client";
		const values = ["zh", "en", "zh"].map(locale => {
			process.env.OMP_STUDIO_LOCALE = locale;
			return formatDaemonLocale("中文", "English");
		});
		console.log(JSON.stringify(values));
	`),
	).toEqual(["中文", "English", "中文"]);
}, 20_000);

test("standalone computer worker processes retain action evidence on failure without a Studio port", async () => {
	const result = await isolatedRuntime(`
		import { ComputerWorkerCore } from "./src/tools/computer/worker";
		import { getComputerObservationPort } from "./src/tools/computer/protocol";
		const messages = [];
		const done = Promise.withResolvers();
		let receive;
		const native = {
			capabilities: { backend: "fake", capture: true, input: true, ax: true, globalEscape: true, screenLocked: false, displayAsleep: false },
			screenState: { screenLocked: false, displayAsleep: false }, escapeStops: 0,
			controlState: () => ({ active: false }), cancel() {}, releaseControl() {}, retire() {}, setRunDeadline() {},
			holdDisplayUntilReleased() {}, releaseDisplayAwake() {}, close: async () => {},
			listWindows: async () => [{ id: "7", app: "test", title: "Editor", width: 1, height: 1, x: 0, y: 0, focused: true }],
			typeText: async () => ({ unconfirmed: "no receipt", focusReturn: { handedBack: false, previousPid: 21, frontPid: 34 } })
		};
		new ComputerWorkerCore({
			send(message) { messages.push(message); if (message.type === "result") done.resolve(); },
			onMessage(handler) { receive = handler; return () => {}; }, close() {}
		}, () => native);
		receive({
			type: "run", id: "r", timeoutMs: 5000,
			code: "const win = await desktop.window('7'); await win.type('never-publish-input'); throw new Error('private-error');",
			escape: { key: "seam", acknowledged: 0 },
			session: { cwd: process.cwd(), sessionId: "s", display: "all", captureMaxWidth: 1280, captureMaxHeight: 896, readOnly: false, takeover: "fallback", activity: { runId: "outer-run", sessionId: "s", toolCallId: "eval-call" } }
		});
		await done.promise;
		receive({ type: "close" });
		process.stdout.write(JSON.stringify({
			mounted: getComputerObservationPort().has("s"),
			events: messages.filter(message => message.type === "activity").map(message => message.event),
			failed: messages.some(message => message.type === "result" && !message.ok)
		}));
	`);
	expect(result).toMatchObject({
		mounted: false,
		failed: true,
		events: expect.arrayContaining([
			expect.objectContaining({ kind: "action", method: "typeText", phase: "running" }),
			expect.objectContaining({
				kind: "action",
				method: "typeText",
				phase: "completed",
				mode: "takeover",
				unconfirmed: "no receipt",
				identity: { runId: "outer-run", sessionId: "s", toolCallId: "eval-call" },
				focusReturn: { handedBack: false, previousPid: 21, frontPid: 34 },
			}),
		]),
	});
	expect(JSON.stringify(result)).not.toContain("never-publish-input");
	expect(JSON.stringify(result)).not.toContain("private-error");
}, 20_000);
