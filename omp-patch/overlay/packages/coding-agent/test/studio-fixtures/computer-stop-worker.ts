import { type MessagePort, parentPort } from "node:worker_threads";
import { Settings } from "../../src/config/settings";
import type { AgentSession } from "../../src/session/agent-session";
import { studioThreadService } from "../../src/studio/services/studio-thread-service";
import { setCurrentThreadId, type ThreadId } from "../../src/thread/identity";
import type { SubagentMainApi, SubagentWorkerApi } from "../../src/thread/protocol";
import { type RpcFrame, RpcLink } from "../../src/thread/rpc";
import { registerLocalSession } from "../../src/thread/session-directory";
import type { ToolSession } from "../../src/tools";
import { registerComputerController } from "../../src/tools/computer/owner-state";
import type {
	ComputerSessionSnapshot,
	ComputerWorkerInbound,
	ComputerWorkerOutbound,
} from "../../src/tools/computer/protocol";
import { ComputerSupervisor, type ComputerWorkerHandle } from "../../src/tools/computer/supervisor";
import { ComputerWorkerCore, type NativeDesktopSession } from "../../src/tools/computer/worker";

export interface ComputerStopProbe {
	acquire(): Promise<unknown>;
	startTool(): Promise<void>;
	nativeDraining(): Promise<boolean>;
	releaseNative(): Promise<void>;
	toolAborted(): Promise<void>;
	releaseTool(): Promise<void>;
	close(): Promise<void>;
}
interface Boot {
	threadId: ThreadId;
	key: string;
	sessionId: string;
	studio: unknown;
	register(probe: ComputerStopProbe): Promise<void>;
}

function workerHandle(native: NativeDesktopSession): ComputerWorkerHandle {
	let receive: (message: ComputerWorkerInbound) => void;
	const listeners = new Set<(message: ComputerWorkerOutbound) => void>();
	new ComputerWorkerCore(
		{
			send: message =>
				queueMicrotask(() => {
					for (const listener of listeners) listener(message);
				}),
			onMessage: listener => {
				receive = listener;
				return () => {};
			},
			close() {},
		},
		() => native,
	);
	return {
		send: message => queueMicrotask(() => receive(message)),
		onMessage: listener => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		onError: () => () => {},
		terminate: async () => {},
	};
}

async function boot(
	{ threadId, key, sessionId, studio, register }: Boot,
	link: RpcLink<SubagentWorkerApi, SubagentMainApi>,
) {
	setCurrentThreadId(threadId);
	await studioThreadService.boot?.(studio, link);
	const owner = `computer-owner-${key}`;
	const session = {
		instanceKey: key,
		sessionManager: { getSessionId: () => sessionId },
		studioEvalKernelOwnerId: owner,
	} as AgentSession;
	registerLocalSession(session);
	const nativeDraining = Promise.withResolvers<boolean>();
	const releaseNative = Promise.withResolvers<void>();
	const toolStarted = Promise.withResolvers<void>();
	const toolAborted = Promise.withResolvers<void>();
	const releaseTool = Promise.withResolvers<void>();
	let acquired = false;
	const native: Pick<
		NativeDesktopSession,
		| "escapeStops"
		| "controlState"
		| "acquireControl"
		| "cancel"
		| "releaseControl"
		| "retire"
		| "setRunDeadline"
		| "settle"
		| "close"
	> = {
		escapeStops: 0,
		controlState: () => ({ active: acquired }),
		async acquireControl() {
			acquired = true;
			return { active: true };
		},
		cancel() {},
		releaseControl() {
			acquired = false;
		},
		retire() {},
		setRunDeadline() {},
		async settle() {
			nativeDraining.resolve(acquired);
			await releaseNative.promise;
			acquired = false;
		},
		close: async () => {},
	};
	const toolSession = {
		settings: Settings.isolated(),
		getToolContext: () =>
			({
				hasUI: true,
				ui: { confirm: async () => true },
			}) as unknown as import("@oh-my-pi/pi-agent-core").AgentToolContext,
		getEvalKernelOwnerId: () => session.studioEvalKernelOwnerId,
	} as ToolSession;
	const controller = new ComputerSupervisor(
		toolSession,
		() => workerHandle(native as NativeDesktopSession),
		undefined,
		async (_name, _args, { signal }) => {
			signal?.addEventListener("abort", () => toolAborted.resolve(), { once: true });
			toolStarted.resolve();
			await releaseTool.promise;
			return null;
		},
		{ read: () => 0, forget() {} },
	);
	const unregister = registerComputerController(owner, controller);
	const snapshot: ComputerSessionSnapshot = {
		cwd: process.cwd(),
		sessionId,
		display: "active",
		agentCursor: false,
		captureMaxWidth: 1280,
		captureMaxHeight: 896,
		takeover: "fallback",
		readOnly: false,
	};
	await register({
		acquire: async () =>
			(await controller.run('return await desktop.control.acquire({ reason: "test" })', 5_000, snapshot))
				.returnValue,
		startTool: () => {
			void controller.run("await tool.waitForStop()", 5_000, snapshot).catch(() => {});
			return toolStarted.promise;
		},
		nativeDraining: () => nativeDraining.promise,
		releaseNative: async () => releaseNative.resolve(),
		toolAborted: () => toolAborted.promise,
		releaseTool: async () => releaseTool.resolve(),
		close: async () => {
			unregister();
			await controller.close();
		},
	});
}

const port = parentPort!;
port.once("message", (init: { sync: MessagePort; counter: SharedArrayBuffer }) => {
	const link = new RpcLink<SubagentWorkerApi, SubagentMainApi>(
		{
			send: frame => port.postMessage(frame),
			listen: handler => {
				const listener = (frame: RpcFrame) => handler(frame);
				port.on("message", listener);
				return () => port.off("message", listener);
			},
		},
		{ name: "computer-stop-fixture", sync: { port: init.sync, counter: new Int32Array(init.counter) } },
	);
	link.handle("boot", globals => boot(globals as unknown as Boot, link));
	port.postMessage({ ready: true });
});
