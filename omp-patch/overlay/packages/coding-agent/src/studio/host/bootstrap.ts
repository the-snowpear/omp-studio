import { setHeadlessPtyRunner } from "../../tools/bash-interactive";
import { runHeadlessBashPty } from "../services/headless-bash-pty";
import { setCommitPreludeDrafts } from "../../commit/selective/prelude-definition";
import { commitDraftStoreFor } from "../services/commit-drafts";
import type { MCPManager } from "../../mcp/manager";
import type { StudioIdleMaintenance } from "../services/idle-maintenance-service";
import type { StudioExtensionModes } from "../services/extension-modes";
import type { StudioCfgService } from "../services/cfg-service";
import { cfgPlanDefaultOnStartup, cfgPlanEnabled } from "../../plan-mode/settings";
import type { StudioWorkbenchService } from "../services/workbench-service";
import type { StudioUpgradeService } from "../services/upgrade-service";
import * as crypto from "node:crypto";
import { logger, postmortem } from "@oh-my-pi/pi-utils";
import type { StudioEvaluationService } from "../services/evaluation-service";
import type { CustomTool } from "../../extensibility/custom-tools/types";
import type { ExtensionUIContext, ToolDefinition } from "../../extensibility/extensions";
import { AgentRegistry } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
import type { SessionManager } from "../../session/session-manager";
import type { ToolUiFactory } from "../../tools/context";
import { StudioBridgeServer } from "../bridge-server";
import { createStudioRemoteUiFactory } from "../remote-extension-ui";
import { setStudioThreadInteraction } from "../services/studio-thread-service";
import type { StudioAgentConversationService } from "../services/agent-conversation-service";
import type { StudioAgentHubService } from "../services/agent-hub-service";
import type { StudioBtwService } from "../services/btw-service";
import type { StudioCommandManifestService } from "../services/command-manifest-service";
import type { ConversationProjectorHub } from "../services/conversation-projector-hub";
import type { StudioFastPrewalkService } from "../services/fast-prewalk-service";
import type { StudioForkService } from "../services/fork-service";
import type { StudioForkGrantsService } from "../services/fork-grants-service";
import type { StudioRewindService } from "../services/rewind-service";
import type { StudioHandoffService } from "../services/handoff-service";
import type { StudioInteractionGateway } from "../services/interaction-port";
import type { StudioJobService } from "../services/job-service";
import type { StudioLiveService, StudioLiveSessionFactory } from "../services/live-service";
import type { StudioLoopService } from "../services/loop-service";
import type { StudioModeControlService } from "../services/mode-control-service";
import type { StudioModelControlService } from "../services/model-control-service";
import type { StudioOmfgService } from "../services/omfg-service";
import type { StudioPauseService } from "../services/pause-service";
import type { StudioPermissionControlService } from "../services/permission-control-service";
import type { StudioRuntimeSettingsService } from "../services/runtime-settings-service";
import type { StudioSessionTranscriptService } from "../services/session-transcript-service";
import type { StudioTanService } from "../services/tan-service";
import type { StudioTreeService } from "../services/tree-service";
import type { StudioTimeTravelBoundary } from "../services/time-travel-boundary";
import { watchStudioParentFromEnv } from "../parent-watchdog";
import type { StudioPredictionService } from "../services/prediction-service";
import {
	createSessionSlot,
	sessionFileOf,
	hydratePersistedStudioAgents,
	type StudioSessionSlot,
} from "./session-recreate";
import {
	createStudioMainWorkerSupervisor,
	initializeStudioExtensions,
	type StudioMainWorkerSupervisor,
} from "./worker-supervisor";
import "../runtime-ports";
import { createStudioRuntimeServices, type StudioWorkerLifecycle } from "./runtime-services";

export interface StudioBridgeConfiguration {
	endpoint?: string;
	tokenFile?: string;
	runtimeEpoch?: number;
}

export type StudioWorkerResidency = "active" | "sleeping" | "recycling" | "reviving" | "dormant" | "failed";

export interface StudioHostRuntime {
	readonly runtimeId: string;
	readonly runtimeEpoch: number;
	readonly sessionId: string;
	readonly session: AgentSession;
	readonly sessionManager: SessionManager;
	readonly resumedFromSessionId?: string;
	readonly workerResidency?: () => StudioWorkerResidency;
	readonly workerGeneration?: () => number;
	readonly ensureWorkerLive?: () => Promise<void>;
	onWorkerStateChange?(listener: () => void): () => void;
	readonly services: Readonly<{
		pause: StudioPauseService;
		loop: StudioLoopService;
		live: StudioLiveService;
		modes: StudioModeControlService;
		extensionModes: StudioExtensionModes;
		idleMaintenance: StudioIdleMaintenance;
		models: StudioModelControlService;
		permissions?: StudioPermissionControlService;
		settings: StudioRuntimeSettingsService;
		cfg?: StudioCfgService;
		prediction?: StudioPredictionService;
		tree: StudioTreeService;
		fork: StudioForkService;
		forkGrants: StudioForkGrantsService;
		rewind: StudioRewindService;
		handoff: StudioHandoffService;
		fastPrewalk: StudioFastPrewalkService;
		commands: StudioCommandManifestService;
		btw: StudioBtwService;
		upgrade: StudioUpgradeService;
		workbench: StudioWorkbenchService;
		interaction: StudioInteractionGateway;
		omfg: StudioOmfgService;
		tan: StudioTanService;
		agents: StudioAgentHubService;
		jobs: StudioJobService;
		evaluation: StudioEvaluationService;
		transcript: StudioSessionTranscriptService;
		agentConversation: StudioAgentConversationService;
		conversation?: ConversationProjectorHub;
		timeTravel?: StudioTimeTravelBoundary;
	}>;
	readonly bridgeConfig: Readonly<StudioBridgeConfiguration>;
	waitForShutdown(): Promise<void>;
	requestShutdown(): void;
	dispose(): void;
}

export interface StudioBridgeLifecycle {
	start(runtime: StudioHostRuntime): Promise<void>;
	stop(): Promise<void>;
}

export type StudioHostTuiRunner = (runtime: StudioHostRuntime) => Promise<void>;

export type RunStudioHostMode = (
	session: AgentSession,
	bridgeConfig: StudioBridgeConfiguration,
	runTui: StudioHostTuiRunner,
	dependencies?: StudioHostModeDependencies,
) => Promise<void>;

export interface StudioHostModeDependencies {
	mcpManager?: MCPManager;
	resumedFromSessionId?: string;
	createBridge?: () => StudioBridgeLifecycle;
	createRuntimeId?: () => string;
	tanCustomTools?: (CustomTool | ToolDefinition)[];
	liveSessionFactory?: StudioLiveSessionFactory;
	/**
	 * Tool UI context setter from session creation. When present, the
	 * Studio headless Runtime installs a per-tool-call Remote UI factory
	 * through it (plan §2.5) and invalidates it on dispose.
	 */
	setToolUIContext?: (uiContext: ExtensionUIContext | ToolUiFactory | undefined, hasUI: boolean) => void;
	/** Recreate the main AgentSession from its persisted session file. */
	recreateSession?: (sessionFile: string) => Promise<AgentSession>;
	/** The Host launched a fresh session, rather than resuming a previous one. */
	freshSession?: boolean;
	workerIdleSleepMs?: number;
	workerIdleRecycleMs?: number;
	nowMs?: () => number;
	/** Starts watching the desktop Host; defaults to the pid in `OMP_STUDIO_PARENT_PID`. */
	watchParent?: (onLost: () => void) => () => void;
	/** Hard-exit budget once the Host is gone; defaults to 15 s. */
	hostLossExit?: { readonly delayMs: number; readonly exit: (code: number) => void };
}

/**
 * The desktop Host is gone, so nobody will read results or answer prompts.
 * Stop Live and the loop, abort the turn and shut down without the
 * `runtime.shutdown` drain, which would wait for that turn to finish. A stuck
 * cleanup cannot keep the process alive past the hard-exit budget.
 */
export function abortForHostLoss(
	runtime: StudioHostRuntime,
	hardExit: { readonly delayMs: number; readonly exit: (code: number) => void } = {
		delayMs: 15_000,
		exit: code => process.exit(code),
	},
): void {
	logger.warn("Studio desktop host is gone; shutting the Runtime down");
	const timer = setTimeout(() => hardExit.exit(1), hardExit.delayMs);
	timer.unref?.();
	try {
		runtime.services.loop.disable();
	} catch {}
	void runtime.services.live.stop().catch(() => undefined);
	void runtime.session.abort({ goalReason: "internal", reason: "OMP Studio exited" }).catch(() => undefined);
	runtime.requestShutdown();
}

function createConfiguredBridge(bridgeConfig: StudioBridgeConfiguration): StudioBridgeLifecycle {
	if (
		bridgeConfig.endpoint === undefined ||
		bridgeConfig.tokenFile === undefined ||
		!Number.isSafeInteger(bridgeConfig.runtimeEpoch) ||
		(bridgeConfig.runtimeEpoch as number) <= 0
	) {
		throw new Error("studio-host mode requires --bridge-endpoint, --bridge-token-file, and --bridge-runtime-epoch");
	}
	return new StudioBridgeServer(bridgeConfig.endpoint, bridgeConfig.tokenFile);
}

export function createStudioHostRuntime(
	session: AgentSession,
	bridgeConfig: StudioBridgeConfiguration,
	createRuntimeId: () => string = crypto.randomUUID,
	tanCustomTools?: (CustomTool | ToolDefinition)[],
	liveSessionFactory?: StudioLiveSessionFactory,
	workerLifecycle: StudioWorkerLifecycle = {
		residency: () => "active",
		generation: () => 0,
		ensureLive: async () => {},
		onChange: () => () => {},
	},
	resumedFromSessionId?: string,
	mcpManager?: MCPManager,
): StudioHostRuntime {
	const runtimeId = createRuntimeId();
	const graph = createStudioRuntimeServices({
		runtimeId,
		session,
		bridgeConfig,
		tanCustomTools,
		liveSessionFactory,
		workerLifecycle,
		mcpManager,
	});
	const shutdownSignal = Promise.withResolvers<void>();
	let shutdownRequested = false;
	return Object.freeze({
		runtimeId,
		...(resumedFromSessionId ? { resumedFromSessionId } : {}),
		runtimeEpoch: bridgeConfig.runtimeEpoch as number,
		get sessionId() {
			return session.sessionManager.getSessionId();
		},
		session,
		get sessionManager() {
			return session.sessionManager;
		},
		workerResidency: workerLifecycle.residency,
		workerGeneration: workerLifecycle.generation,
		ensureWorkerLive: workerLifecycle.ensureLive,
		onWorkerStateChange: workerLifecycle.onChange,
		services: graph.services,
		bridgeConfig: Object.freeze({ ...bridgeConfig }),
		waitForShutdown: () => shutdownSignal.promise,
		requestShutdown: () => {
			if (shutdownRequested) return;
			shutdownRequested = true;
			shutdownSignal.resolve();
		},
		dispose: graph.dispose,
	});
}

export async function runStudioHostMode(
	session: AgentSession,
	bridgeConfig: StudioBridgeConfiguration,
	runTui: StudioHostTuiRunner,
	dependencies: StudioHostModeDependencies = {},
): Promise<void> {
	setCommitPreludeDrafts(commitDraftStoreFor);
	setHeadlessPtyRunner(runHeadlessBashPty);
	const bridge = dependencies.createBridge?.() ?? createConfiguredBridge(bridgeConfig);
	const slot =
		dependencies.recreateSession === undefined ? (session as StudioSessionSlot) : createSessionSlot(session);
	const supervisorRef = { current: undefined as StudioMainWorkerSupervisor | undefined };
	const runtime = createStudioHostRuntime(
		slot,
		bridgeConfig,
		dependencies.createRuntimeId,
		dependencies.tanCustomTools,
		dependencies.liveSessionFactory,
		{
			residency: () => supervisorRef.current?.residency() ?? "active",
			generation: () => supervisorRef.current?.generation() ?? 0,
			ensureLive: async () => await supervisorRef.current?.ensureLive(),
			onChange: listener => supervisorRef.current?.onChange(listener) ?? (() => {}),
		},
		dependencies.resumedFromSessionId,
		dependencies.mcpManager,
	);
	const supervisor: StudioMainWorkerSupervisor =
		dependencies.recreateSession === undefined
			? {
					residency: () => "active",
					generation: () => 0,
					ensureLive: async () => {},
					onChange: () => () => {},
					dispose: async () => {},
				}
			: createStudioMainWorkerSupervisor(slot, runtime, dependencies);
	supervisorRef.current = supervisor;
	const unregisterCleanup = postmortem.register(`studio-host-bridge:${runtime.runtimeId}`, () => bridge.stop());
	const stopParentWatch = (dependencies.watchParent ?? watchStudioParentFromEnv)(() =>
		abortForHostLoss(runtime, dependencies.hostLossExit),
	);

	try {
		if (!slot.isChatMode) await hydratePersistedStudioAgents(AgentRegistry.global(), sessionFileOf(slot));
		await runtime.services.commands.refresh();
		// A headless Studio worker has no InteractiveMode to apply this default.
		// Revivals, resumes, handoffs and sessions with an explicit mode keep their state.
		if (
			!slot.isChatMode &&
			dependencies.freshSession &&
			!(process.stdin.isTTY && process.stdout.isTTY) &&
			cfgPlanEnabled.get(slot.settings) &&
			cfgPlanDefaultOnStartup.get(slot.settings) &&
			slot.sessionManager.buildSessionContext().messages.length === 0 &&
			!slot.sessionManager.getEntries().some(entry => entry.type === "mode_change")
		) {
			await runtime.services.modes.enterPlan();
		}
		// The Host owns this identity once the Bridge is ready. Materialize even
		// an empty session so a restart can --resume it before the first message.
		await slot.sessionManager.ensureOnDisk();
		await bridge.start(runtime);
		// Install the Remote UI factory so Ask / tool dialogs surface as
		// interaction cards on the Bridge (plan §2.5). The interactive TUI
		// branch (TTY) replaces it with its own UIContext when it starts.
		dependencies.setToolUIContext?.(createStudioRemoteUiFactory(runtime.services.interaction), true);
		setStudioThreadInteraction(runtime.services.interaction);
		if (!(process.stdin.isTTY && process.stdout.isTTY)) await initializeStudioExtensions(session, runtime);
		// Arm only after Bridge and tool UI are ready: overdue prompts may run immediately.
		slot.scheduledPrompts?.start();
		await runTui(runtime);
	} finally {
		setCommitPreludeDrafts(undefined);
		setHeadlessPtyRunner(undefined);
		stopParentWatch();
		unregisterCleanup();
		try {
			await bridge.stop();
		} finally {
			// Invalidate the factory so late tool contexts fail closed instead
			// of opening interactions on a dead bridge.
			dependencies.setToolUIContext?.(undefined, false);
			setStudioThreadInteraction(undefined);
			await supervisor.dispose();
			runtime.dispose();
		}
	}
}
