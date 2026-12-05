import { logger } from "@oh-my-pi/pi-utils";
import { MAIN_AGENT_ID } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
import { createDefaultToolUiContext } from "../../tools/context";
import { initializeExtensions } from "../../modes/runtime-init";
import { StudioRuntimeCommandError } from "../command-arbiter";
import { createStudioRemoteUiFactory } from "../remote-extension-ui";
import { setStudioThreadInteraction } from "../services/studio-thread-service";
import type { StudioHostRuntime, StudioHostModeDependencies, StudioWorkerResidency } from "./bootstrap";
import type { StudioSessionSlot } from "./session-recreate";
export interface StudioMainWorkerSupervisor {
	readonly residency: () => StudioWorkerResidency;
	readonly generation: () => number;
	readonly ensureLive: () => Promise<void>;
	readonly onChange: (listener: () => void) => () => void;
	dispose(): Promise<void>;
}

export async function initializeStudioExtensions(session: AgentSession, runtime: StudioHostRuntime): Promise<void> {
	const uiContext = createDefaultToolUiContext(session.sessionId);
	await initializeExtensions(session, {
		mode: "rpc",
		...(uiContext ? { uiContext } : {}),
		onShutdown: () => runtime.requestShutdown(),
		reportSendError: (action, error) => logger.warn("Studio extension send failed", { action, error: error.message }),
		reportRuntimeError: error => logger.warn("Studio extension runtime failed", { error }),
	});
	session.extensionRunner?.setApprovalResolutionObserver?.(event => {
		if (event.by !== "extension") return;
		runtime.services.interaction.notifyExternalApprovalResolution({
			by: "extension",
			toolCallId: event.toolCallId,
			toolName: event.toolName,
			approved: event.approved,
			...(event.reason === undefined ? {} : { reason: event.reason }),
		});
	});
}

export function createStudioMainWorkerSupervisor(
	slot: StudioSessionSlot,
	runtime: StudioHostRuntime,
	options: Pick<
		StudioHostModeDependencies,
		"recreateSession" | "workerIdleSleepMs" | "workerIdleRecycleMs" | "nowMs" | "setToolUIContext"
	>,
): StudioMainWorkerSupervisor {
	const sleepMs = options.workerIdleSleepMs ?? 3 * 60_000;
	const recycleMs = options.workerIdleRecycleMs ?? 5 * 60_000;
	const now = options.nowMs ?? Date.now;
	if (!Number.isSafeInteger(sleepMs) || sleepMs <= 0)
		throw new TypeError("workerIdleSleepMs must be a positive integer");
	if (!Number.isSafeInteger(recycleMs) || recycleMs <= sleepMs) {
		throw new TypeError("workerIdleRecycleMs must be greater than workerIdleSleepMs");
	}
	let state: StudioWorkerResidency = "active";
	let generation = 0;
	let idleSince = now();
	let timer: NodeJS.Timeout | undefined;
	let disposed = false;
	let queue: Promise<unknown> = Promise.resolve();
	let revival: Promise<void> | undefined;
	const listeners = new Set<() => void>();

	const emit = (next: StudioWorkerResidency): void => {
		if (state === next) return;
		state = next;
		for (const listener of Array.from(listeners)) {
			try {
				listener();
			} catch {
				// Worker lifecycle observers must never affect Runtime control flow.
			}
		}
	};

	const blocked = (): boolean => {
		if (
			runtime.services.workbench.liveAudio.running ||
			["connecting", "active", "stopping"].includes(runtime.services.live.state().status)
		)
			return true;
		if (runtime.services.idleMaintenance.keepWorkerLive()) return true;
		if (runtime.services.workbench.skillshare.running || runtime.services.workbench.modelAuth.isBusy()) return true;
		if (
			runtime.services.workbench.disassembler.running ||
			runtime.services.workbench.agentBtw.running ||
			runtime.services.workbench.benchmarks.running ||
			runtime.services.workbench.evaluations.running ||
			runtime.services.workbench.media.running ||
			runtime.services.workbench.prediction.running ||
			runtime.services.workbench.portability.running ||
			runtime.services.workbench.compression.running ||
			runtime.services.workbench.worktrees.running
		)
			return true;
		if (
			slot.isRunActive ||
			slot.isStreaming ||
			slot.isCompacting ||
			slot.isBackgroundCompacting ||
			slot.hasPostPromptWork ||
			slot.queuedMessageCount > 0 ||
			(slot.scheduledPrompts?.prompts.length ?? 0) > 0 ||
			slot.hasHeldQueuedMessages
		)
			return true;
		if (runtime.services.interaction.pending() !== undefined) return true;
		return runtime.services.jobs
			.list({
				callerAgentId: slot.getAgentId?.() ?? MAIN_AGENT_ID,
				includeRecent: false,
			})
			.some(job => (job as { status?: string }).status === "running");
	};

	const arm = (): void => {
		if (disposed) return;
		if (timer !== undefined) clearTimeout(timer);
		const elapsed = now() - idleSince;
		const delay = state === "sleeping" ? Math.max(1, recycleMs - elapsed) : Math.max(1, sleepMs - elapsed);
		timer = setTimeout(() => {
			timer = undefined;
			void serialized(async () => {
				if (disposed || blocked()) {
					idleSince = now();
					if (state !== "active") emit("active");
					arm();
					return;
				}
				const elapsedNow = now() - idleSince;
				if (state === "active" && elapsedNow < sleepMs) {
					arm();
					return;
				}
				if (state === "active") {
					emit("sleeping");
					arm();
					return;
				}
				if (elapsedNow < recycleMs) {
					arm();
					return;
				}
				await recycle();
			}).catch(error => {
				emit("failed");
				logger.warn("Studio main Worker recycle failed", { error: String(error) });
			});
		}, delay);
		timer.unref?.();
	};

	const touch = (): void => {
		idleSince = now();
		if (state === "sleeping") emit("active");
		arm();
	};

	const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
		const run = queue.then(operation, operation);
		queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};

	const recycle = async (): Promise<void> => {
		if (blocked()) {
			touch();
			return;
		}
		emit("recycling");
		try {
			await slot.sessionManager.ensureOnDisk();
			await slot.sessionManager.flush();
			await slot.disposeCurrent();
			generation += 1;
			emit("dormant");
		} catch (error) {
			emit("failed");
			throw error;
		}
	};

	const revive = async (): Promise<void> => {
		if (state === "active") {
			touch();
			return;
		}
		if (revival !== undefined) return await revival;
		const recreateSession = options.recreateSession;
		if (recreateSession === undefined) {
			emit("failed");
			throw new StudioRuntimeCommandError(
				"COMMAND_BLOCKED",
				"Main Worker cannot be revived without a session factory",
			);
		}
		const sessionFile = slot.sessionManager.getSessionFile();
		if (sessionFile === undefined || sessionFile.length === 0) {
			emit("failed");
			throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Main Worker has no persisted session file to revive");
		}
		revival = serialized(async () => {
			emit("reviving");
			let next: AgentSession | undefined;
			let replaced = false;
			try {
				next = await recreateSession(sessionFile);
				slot.replace(next);
				replaced = true;
				options.setToolUIContext?.(createStudioRemoteUiFactory(runtime.services.interaction), true);
				setStudioThreadInteraction(runtime.services.interaction);
				if (!(process.stdin.isTTY && process.stdout.isTTY)) await initializeStudioExtensions(next, runtime);
				runtime.services.modes.rebindSettings();
				runtime.services.extensionModes.rebind();
				runtime.services.idleMaintenance.rebind();
				runtime.services.workbench.prediction.enableMessagePrediction(next);
				runtime.services.cfg?.rebind();
				generation += 1;
				idleSince = now();
				emit("active");
				// Rebind observers before any overdue prompt is delivered.
				next.scheduledPrompts?.start();
				arm();
			} catch (error) {
				if (replaced) {
					await slot.disposeCurrent().catch(() => undefined);
				} else if (next !== undefined) {
					await next.dispose?.().catch(() => undefined);
				}
				emit("failed");
				throw error;
			} finally {
				revival = undefined;
			}
		});
		return await revival;
	};

	const unsubscribe = slot.subscribe(() => touch());
	arm();
	return {
		residency: () => state,
		generation: () => generation,
		ensureLive: async () => {
			if (disposed) throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Runtime Worker is disposed");
			if (state === "active") {
				touch();
				return;
			}
			await revive();
		},
		onChange: listener => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		dispose: async () => {
			if (disposed) return;
			disposed = true;
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
			unsubscribe();
			await queue.catch(() => undefined);
			await slot.disposeCurrent();
			listeners.clear();
		},
	};
}
