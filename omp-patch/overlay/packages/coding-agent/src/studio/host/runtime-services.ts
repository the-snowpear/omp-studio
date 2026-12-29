import { cfgDisplayStepSummaries } from "../../modes/settings";
import { journalCompletion } from "../../session/model-usage-journal";
import {
	buildStepDigest,
	normalizeStepSummary,
	requestStepSummary,
	STEP_SUMMARY_PURPOSE,
} from "../../step-summary/step-summarizer";
import { runtimeText } from "../locale";
import { sendStudioBtwInjection, returnAsideQuestions } from "../services/btw-injection";
import { isAgentViewSession, isLocalAgentSession, type AgentViewSession } from "../../session/agent-session-handle";
import { readModelMentions } from "../../session/model-mentions";
import type { MCPManager } from "../../mcp/manager";
import { cfgGcAutoCompress } from "../../cli/gc-settings";
import { scheduleGcAutoCompress } from "../../cli/gc-auto-compress";
import { StudioIdleMaintenance } from "../services/idle-maintenance-service";
import { StudioExtensionModes } from "../services/extension-modes";
import { StudioCfgService } from "../services/cfg-service";
import { createStudioAuthBroker } from "../services/auth-broker-service";
import { cfgBtwInject, cfgLoopConditionTimeoutMs, cfgLoopMode } from "../../modes/settings";
import { StudioLiveAudioService } from "../services/live-audio-service";
import { expandModelMentionTags } from "../../session/model-mention-syntax";
import { StudioWorkbenchService } from "../services/workbench-service";
import { StudioUpgradeService } from "../services/upgrade-service";
import * as crypto from "node:crypto";
import { logger } from "@oh-my-pi/pi-utils";
import type { CustomTool } from "../../extensibility/custom-tools/types";
import type { ToolDefinition } from "../../extensibility/extensions";
import { evaluateLoopCondition } from "../../modes/loop-condition";
import { AgentRegistry } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
import type { SessionManager } from "../../session/session-manager";
import { StudioAgentConversationService } from "../services/agent-conversation-service";
import { StudioBtwService } from "../services/btw-service";
import { StudioCommandManifestService } from "../services/command-manifest-service";
import { DeferredProjectionStore } from "../services/deferred-projection-store";
import { ConversationLiveProjector } from "../services/conversation-live-projector";
import { ConversationProjectorHub } from "../services/conversation-projector-hub";
import { createRuntimePerformanceSampler } from "../services/runtime-performance";
import { StudioFastPrewalkService } from "../services/fast-prewalk-service";
import { StudioForkService } from "../services/fork-service";
import { StudioForkGrantsService } from "../services/fork-grants-service";
import { StudioRewindService } from "../services/rewind-service";
import { StudioHandoffService } from "../services/handoff-service";
import { StudioInteractionGateway } from "../services/interaction-port";
import { bindTextToolConsent } from "../services/text-tool-consent";
import { StudioLiveService, type StudioLiveSessionFactory } from "../services/live-service";
import { StudioLoopService } from "../services/loop-service";
import { StudioModeControlService } from "../services/mode-control-service";
import { StudioModelControlService } from "../services/model-control-service";
import { studioPauseService } from "../services/pause-service";
import { StudioPermissionControlService } from "../services/permission-control-service";
import { StudioRuntimeSettingsService } from "../services/runtime-settings-service";
import {
	StudioSessionTranscriptService,
	completedMessageBranchNav,
	durableProjection,
} from "../services/session-transcript-service";
import { StudioTreeService } from "../services/tree-service";
import { StudioTimeTravelBoundary } from "../services/time-travel-boundary";
import { sessionFileOf, hydratePersistedStudioAgents } from "./session-recreate";
import { createStudioEvalBridge } from "./eval-bridge";
import type { StudioBridgeConfiguration, StudioHostRuntime, StudioWorkerResidency } from "./bootstrap";
import { createStudioAgentServices } from "./agent-adapters";
import { createStudioOmfgService, createStudioTanService, studioToolSession } from "./task-adapters";
import { attachApprovalObserver } from "./approval-observer";

export interface StudioWorkerLifecycle {
	residency: () => StudioWorkerResidency;
	generation: () => number;
	ensureLive: () => Promise<void>;
	onChange: (listener: () => void) => () => void;
}

interface StudioRuntimeServiceOptions {
	runtimeId: string;
	session: AgentSession;
	bridgeConfig: StudioBridgeConfiguration;
	tanCustomTools?: (CustomTool | ToolDefinition)[];
	liveSessionFactory?: StudioLiveSessionFactory;
	workerLifecycle: StudioWorkerLifecycle;
	mcpManager?: MCPManager;
}

/** Assemble resident services and own their subscriptions and disposal. */
export function createStudioRuntimeServices({
	runtimeId,
	session,
	bridgeConfig,
	tanCustomTools,
	liveSessionFactory,
	workerLifecycle,
	mcpManager,
}: StudioRuntimeServiceOptions): Pick<StudioHostRuntime, "services" | "dispose"> {
	const credentialBroker = createStudioAuthBroker(session);
	if (cfgGcAutoCompress.get(session.settings))
		void scheduleGcAutoCompress(session.settings.getAgentDir()).catch(error =>
			logger.warn("Studio background compression failed", { error: String(error) }),
		);
	if (!Number.isSafeInteger(bridgeConfig.runtimeEpoch) || (bridgeConfig.runtimeEpoch as number) <= 0) {
		throw new Error("Studio Host Runtime epoch must be a positive safe integer");
	}
	const loop = new StudioLoopService({
		action: () => cfgLoopMode.get(session.settings),
		isBlocked: () =>
			studioPauseService.state().paused ||
			session.isRunActive ||
			session.isStreaming ||
			session.isCompacting ||
			session.isBackgroundCompacting ||
			session.hasPostPromptWork,
		isVibeActive: () => session.getVibeModeState()?.enabled === true || modes.vibeTransitionPending,
		submitPrompt: async prompt => {
			await session.prompt(prompt);
		},
		compact: async () => {
			await session.compact();
		},
		reset: async () => {
			await session.resetSessionContext();
		},
		nowMs: Date.now,
		setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
		clearTimer: timer => clearTimeout(timer as NodeJS.Timeout),
		evaluateCondition: (condition, signal) =>
			evaluateLoopCondition(condition, {
				cwd: session.sessionManager.getCwd(),
				sessionId: session.sessionManager.getSessionId(),
				timeoutMs: cfgLoopConditionTimeoutMs.get(session.settings),
				signal,
			}),
		onStatus: message => session.emitNotice("info", message, "loop"),
		onError: error => session.emitNotice("error", error instanceof Error ? error.message : String(error), "loop"),
	});
	const unsubscribeLoopPause = studioPauseService.onChange(() => loop.interruptPending());
	const liveAudio = new StudioLiveAudioService(session);
	const live = new StudioLiveService(liveSessionFactory ?? liveAudio.factory);
	liveAudio.bindControl(live);
	const projections = new DeferredProjectionStore();
	const modes = new StudioModeControlService(session, (reviewId, body) =>
		projections
			.authority({
				runtimeEpoch: bridgeConfig.runtimeEpoch as number,
				sessionId: session.sessionManager.getSessionId(),
			})
			.reference({ itemId: reviewId, blockIndex: 0, part: "text" }, body),
	);
	const extensionModes = new StudioExtensionModes(session, modes, loop);
	const models = new StudioModelControlService(session);
	const workbench = new StudioWorkbenchService(
		session,
		liveAudio,
		mcpManager,
		() => bridgeConfig.runtimeEpoch as number,
	);
	workbench.planControl = modes;
	const permissions = new StudioPermissionControlService(session);
	const settings = new StudioRuntimeSettingsService(session);
	const prediction = workbench.prediction;
	const timeTravel = new StudioTimeTravelBoundary(session, bridgeConfig.runtimeEpoch as number);
	session.setBeforeNextUserTurn(async () => {
		await workbench.worktrees.ensureStartResolved();
		await models.applyPending();
		await modes.applyPending();
		await permissions.applyPending();
		attachQueueCapture();
		await timeTravel.capture("before");
	});
	session.setAfterUserTurn?.(() => timeTravel.capture("after"));
	const interaction = new StudioInteractionGateway((message, level) =>
		session.emitNotice(level, message, "extension"),
	);
	let unbindTextTools = bindTextToolConsent(session, interaction);
	const attachApprovals = () => {
		attachApprovalObserver(session, interaction);
		unbindTextTools();
		unbindTextTools = bindTextToolConsent(session, interaction);
	};
	const idleMaintenance = new StudioIdleMaintenance(
		session,
		loop,
		interaction,
		() => workerLifecycle.residency() === "active",
	);
	workbench.views.searchReader = input => interaction.readSearch(input);
	workbench.views.formReader = (id, generation) => interaction.readForm(id, generation);
	workbench.modelAuth.interaction = interaction;
	workbench.worktrees.interaction = interaction;
	workbench.runtimeFeatures.mcpAuth.interaction = interaction;
	modes.interaction = interaction;
	const cfg = new StudioCfgService(session, interaction);
	session.setResetConsentHandler?.(async ({ provider, message, settingKeys }) => {
		const choice = await interaction.select({
			commandId: `reset-consent:${provider}:${crypto.randomUUID()}`,
			title: message,
			options: [
				{
					id: "Yes",
					label: runtimeText("本次兑换并记住此窗口", "Redeem this time and remember for this window"),
					description: runtimeText(
						`只将本次适用的 ${settingKeys.join(", ")} 设为允许，不批准其他窗口。`,
						`Allow ${settingKeys.join(", ")} for this window only without approving other windows.`,
					),
				},
				{
					id: "No",
					label: runtimeText(
						"保留重置并关闭此窗口自动兑换",
						"Keep resets and disable auto-redeem for this window",
					),
					description: runtimeText(
						`只将 ${settingKeys.join(", ")} 设为不允许；其他窗口保持原策略。`,
						`Disallow ${settingKeys.join(", ")} for this window only; keep the existing policy for other windows.`,
					),
				},
			],
		});
		return choice === "Yes" || choice === "No" ? choice : undefined;
	});
	const forkGrants = new StudioForkGrantsService(
		session,
		runtimeId,
		bridgeConfig.runtimeEpoch as number,
		workerLifecycle.generation,
	);
	const fork = new StudioForkService(session, forkGrants);
	const tree = new StudioTreeService(session, interaction);
	const rewind = new StudioRewindService(session, tree);
	workbench.views.draftHold = holding => loop.setDraftHold(holding);
	workbench.views.rewindReader = operation => rewind.preview(operation);
	const handoff = new StudioHandoffService(session);
	const fastPrewalk = new StudioFastPrewalkService(session);
	const commands = new StudioCommandManifestService(session, (args, signal) =>
		workbench.commit.prepareFromArgs(args, signal),
	);
	const btw = new StudioBtwService(session, {
		injectEnabled: () => cfgBtwInject.get(session.settings),
		sendInjection: (text, sessionId, images, signal) =>
			sendStudioBtwInjection(session, text, sessionId, images, signal),
		// steeringTarget is the Enter default, not a restriction on explicit working questions.
		asideEnabled: () => session.isRunActive,
		returnQuestions: (id, pending, stopped) => returnAsideQuestions(session, id, pending, stopped),
	});
	workbench.runtimeFeatures.injectBtw = id => btw.inject(id);
	const omfg = createStudioOmfgService(session, interaction);
	const registry = AgentRegistry.global();
	const tan = createStudioTanService(session, registry, tanCustomTools);
	workbench.views.tan = tan;
	const toolSession = studioToolSession(session);
	const { agents, jobs } = createStudioAgentServices(session, registry, interaction, toolSession);
	workbench.agentHub = agents;
	workbench.views.agentPeersReader = () => agents.listPeers();
	const transcript = new StudioSessionTranscriptService(() => ({
		projections,
		reviewDocument: () => modes.reviewDocument,
		runtimeEpoch: bridgeConfig.runtimeEpoch as number,
		sessionId: session.sessionManager.getSessionId(),
		sessionManager: session.sessionManager,
		toolResult: (toolCallId, itemId, jobId) =>
			mainConversation.toolResult(session.sessionManager.getSessionId(), toolCallId, itemId, jobId),
	}));
	const createConversationProjector = (
		target: AgentViewSession,
		runtimeEpoch: number,
		agentId?: string,
	): ConversationLiveProjector => {
		const currentTarget = (): AgentViewSession => {
			if ("current" in target && typeof target.current === "function") {
				return target.current();
			}
			return target;
		};
		const localManager = (): SessionManager | undefined => {
			const resolved = currentTarget();
			return isLocalAgentSession(resolved) ? resolved.sessionManager : undefined;
		};
		const projector = new ConversationLiveProjector({
			projections,
			...(agentId && { agentId, parentSessionId: session.sessionManager.getSessionId() }),
			persistedLeaf: () => currentTarget().sessionManager.getLeafId(),
			settleProjection: async scope => {
				const owner = currentTarget();
				if (isLocalAgentSession(owner)) await owner.settleInFlightMessagePersistence();
				const manager = owner.sessionManager;
				if (manager.getSessionId() !== scope.sessionId) return () => false;
				return durableProjection(scope, projections, manager.getBranch(), manager.getEntries?.());
			},
			branchNav: (id, message) => {
				const manager = localManager();
				return manager ? completedMessageBranchNav(manager, id, message) : undefined;
			},
			restoreModelMentions: text =>
				text.includes("<model ")
					? expandModelMentionTags(
							text,
							agent =>
								readModelMentions(target.sessionManager.getBranch()).find(mention => mention.agent === agent)
									?.selector,
						)
					: text,
			sessionId: target.sessionManager.getSessionId(),
			runtimeEpoch,
			reserveMessageId: input => localManager()?.reserveMessageId(input.role) ?? crypto.randomUUID().slice(-8),
			reserveCustomMessageId: input =>
				localManager()?.reserveCustomMessageId(input.customType, input.timestamp) ?? crypto.randomUUID().slice(-8),
			reserveCompactionId: () => localManager()?.reserveCompactionId() ?? crypto.randomUUID().slice(-8),
			releaseCompactionId: id => {
				localManager()?.releaseCompactionId(id);
			},
			captionStep: async (event, id) => {
				const owner = currentTarget();
				if (
					!isLocalAgentSession(owner) ||
					!cfgDisplayStepSummaries.get(owner.settings) ||
					owner.isAborting ||
					event.message.role !== "assistant"
				)
					return undefined;
				const manager = owner.sessionManager;
				const sessionId = manager.getSessionId();
				const digest = buildStepDigest(event.message, event.toolResults, owner.obfuscator);
				await owner.settleInFlightMessagePersistence();
				if (owner.isDisposed || manager.getSessionId() !== sessionId || !manager.getEntry(id)) return undefined;
				const journal = journalCompletion(
					{
						appendModelUsage: manager.appendModelUsage.bind(manager),
						getSessionId: () => sessionId,
						getLeafId: () => id,
					},
					{ purpose: STEP_SUMMARY_PURPOSE, role: "tiny" },
				);
				const reply = await requestStepSummary(owner, digest, journal);
				return reply && manager.getSessionId() === sessionId && manager.getBranch().some(entry => entry.id === id)
					? normalizeStepSummary(reply)
					: undefined;
			},
			persistedCompactionMethod: id => {
				const entry = target.sessionManager.getBranch().findLast(entry => entry.id === id);
				return entry?.type === "compaction" ? entry.method : undefined;
			},
			lookupPersistedCompactionId: ({ summary }) => {
				const manager = target.sessionManager;
				if (typeof manager.getBranch !== "function") return undefined;
				const branch = manager.getBranch();
				for (let index = branch.length - 1; index >= 0; index--) {
					const entry = branch[index];
					if (entry.type === "compaction" && entry.summary === summary) return entry.id;
				}
				return undefined;
			},
		});
		projector.bind(target);
		return projector;
	};
	const mainConversation = createConversationProjector(session, bridgeConfig.runtimeEpoch as number);
	const conversation = new ConversationProjectorHub({
		main: mainConversation,
		registry,
		runtimeEpoch: () => bridgeConfig.runtimeEpoch as number,
		createChild: ref =>
			ref.session === null || !isAgentViewSession(ref.session)
				? undefined
				: createConversationProjector(ref.session, bridgeConfig.runtimeEpoch as number, ref.id),
	});
	const agentConversation = new StudioAgentConversationService({
		registry,
		projections,
		parentSessionId: () => session.sessionManager.getSessionId(),
		toolResult: sessionId => (toolCallId, itemId, jobId) =>
			conversation.toolResult(sessionId, toolCallId, itemId, jobId),
		runtimeEpoch: () => bridgeConfig.runtimeEpoch as number,
	});
	const performanceSampler = createRuntimePerformanceSampler({
		counters: () => ({
			...conversation.getDiagnostics(),
			workerResidency: ["active", "sleeping", "recycling", "reviving", "dormant", "failed"].indexOf(
				workerLifecycle.residency(),
			),
			workerGeneration: workerLifecycle.generation(),
		}),
		// Dedicated numerical diagnostic sink; never used to infer business state.
		emit: line => {
			process.stderr.write(`[studio.performance] ${line}\n`);
		},
	});
	performanceSampler.start();
	let disposed = false;
	let loopSessionId = session.sessionManager.getSessionId();
	let unsubscribeQueueCapture = () => {};
	const attachQueueCapture = () => {
		unsubscribeQueueCapture();
		const agent = session.agent;
		unsubscribeQueueCapture =
			agent?.addBeforeQueuedMessageDequeueHook?.(async () => {
				const queued = [...agent.peekSteeringQueue(), ...agent.peekFollowUpQueue()];
				if (!queued.some(message => message.role === "user")) return;
				await timeTravel.capture("before");
			}) ?? (() => {});
	};
	attachQueueCapture();
	attachApprovalObserver(session, interaction);
	const unsubscribeSessionChange =
		typeof session.registerSessionChangeCallback === "function"
			? session.registerSessionChangeCallback(() => {
					btw.endWorkingSpan(true);
					modes.restorePrecise();
					attachQueueCapture();
					attachApprovals();
					session.scheduledPrompts?.start();
					const nextSessionId = session.sessionManager.getSessionId();
					if (nextSessionId !== loopSessionId) {
						loopSessionId = nextSessionId;
						if (loop.state() !== undefined) loop.disable();
						loop.setDraftHold(false);
					}
					if (typeof session.sessionManager.clearReservedMessageIds === "function") {
						session.sessionManager.clearReservedMessageIds();
					}
					mainConversation.rebind(session, {
						sessionId: session.sessionManager.getSessionId(),
						runtimeEpoch: bridgeConfig.runtimeEpoch as number,
					});
					void hydratePersistedStudioAgents(registry, sessionFileOf(session), () => !disposed);
				})
			: () => {};
	let boundWorkerGeneration = workerLifecycle.generation();
	const unsubscribeWorkerRevive = workerLifecycle.onChange(() => {
		if (workerLifecycle.residency() !== "active") return;
		const nextGeneration = workerLifecycle.generation();
		if (nextGeneration === boundWorkerGeneration) return;
		boundWorkerGeneration = nextGeneration;
		attachQueueCapture();
		attachApprovals();
		if (typeof session.sessionManager.clearReservedMessageIds === "function") {
			session.sessionManager.clearReservedMessageIds();
		}
		mainConversation.rebind(session, {
			sessionId: session.sessionManager.getSessionId(),
			runtimeEpoch: bridgeConfig.runtimeEpoch as number,
		});
	});
	const unsubscribeRun = session.subscribeRunState?.(state => {
		if (state === "running") btw.endWorkingSpan(true);
	});
	const unsubscribe = session.subscribe(event => {
		if (event.type === "agent_end") {
			if (!session.isRunActive) {
				const last = event.messages.findLast(message => message.role === "assistant");
				btw.endWorkingSpan(last?.stopReason === "aborted" || last?.stopReason === "error");
			}
			loop.scheduleNext();
		}
	});
	return Object.freeze({
		services: Object.freeze({
			pause: studioPauseService,
			loop,
			live,
			modes,
			extensionModes,
			idleMaintenance,
			models,
			permissions,
			settings,
			prediction,
			cfg,
			tree,
			fork,
			forkGrants,
			rewind,
			handoff,
			fastPrewalk,
			commands,
			btw,
			upgrade: new StudioUpgradeService(session, btw),
			workbench,
			interaction,
			omfg,
			tan,
			agents,
			jobs,
			evaluation: createStudioEvalBridge(session, toolSession, jobs),
			transcript,
			agentConversation,
			conversation,
			timeTravel,
		}),
		dispose: () => {
			if (disposed) return;
			disposed = true;
			forkGrants.dispose();
			credentialBroker.close();
			performanceSampler.dispose();
			unsubscribeQueueCapture();
			unbindTextTools();
			session.extensionRunner?.setApprovalResolutionObserver?.(undefined);
			timeTravel.dispose();
			session.setBeforeNextUserTurn(undefined);
			session.setAfterUserTurn?.(undefined);
			session.setResetConsentHandler?.(undefined);
			cfg.dispose();
			unsubscribeRun?.();
			unsubscribe();
			unsubscribeSessionChange();
			unsubscribeWorkerRevive();
			unsubscribeLoopPause();
			conversation.dispose();
			projections.clear();
			if (typeof session.sessionManager.clearReservedMessageIds === "function") {
				session.sessionManager.clearReservedMessageIds();
			}
			loop.dispose();
			live.dispose();
			workbench.dispose();
			idleMaintenance.dispose();
			extensionModes.dispose();
			modes.dispose();
			btw.dispose();
			agents.dispose();
			agentConversation.dispose();
		},
	});
}
