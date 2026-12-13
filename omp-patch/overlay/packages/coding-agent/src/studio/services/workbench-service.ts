import { StudioExtensionLayers } from "./extension-layers-service";
import {
	createWorkbenchHandlers,
	type CoreWorkbenchOperation,
	type RuntimeModelChoice,
	type StudioLeftoverProcess,
	type StudioServiceRow,
	type WorkbenchOperation,
} from "../workbench-protocol";
import { runtimeText } from "../locale";
import { StudioSecretsService } from "./secrets-service";
import { StudioScheduledPromptsService } from "./scheduled-prompts-service";
import { StudioSamplingService } from "./sampling-service";
import { StudioManagedSkillsService } from "./managed-skills-service";
import type { StudioAgentHubService } from "./agent-hub-service";
import { StudioChromeRelayHostService } from "./chrome-relay-host-service";
import { StudioTodoBackendService } from "./todo-backend-service";
import { StudioSearchCredentialsService } from "./search-credentials-service";
import { inspectStudioAntigravity } from "./antigravity-readiness";
import { StudioCommitService } from "./commit-service";
import { StudioPromptHistoryService } from "./prompt-history-service";
import { StudioModelSystemTemplatesService } from "./model-system-templates-service";
import { StudioModelAuthService } from "./model-auth-service";
import { StudioModelRosterService } from "./model-roster-service";
import type { ModelServicesOperation } from "../model-services-protocol";
import { StudioQueuedCompactionService } from "./queued-compaction-service";
import { StudioRuntimeViews } from "./runtime-view-service";
import type { MCPManager } from "../../mcp/manager";
import { StudioEvaluationWorkspaceService } from "./evaluation-workspace-service";
import { StudioAdvisorConfigService } from "./advisor-config-service";
import { StudioContextViewService } from "./context-view-service";
import type { StudioModeControlService } from "./mode-control-service";
import { StudioSessionWorktreesService } from "./session-worktrees-service";
import { StudioSessionCompressionService } from "./session-compression-service";
import { StudioSessionPortabilityService } from "./session-portability-service";
import { StudioFeatureSettingsService } from "./feature-settings-service";
import { StudioSettingsRegistryService } from "./settings-registry-service";
import { StudioDisassemblerService } from "./disassembler-service";
import { StudioSessionTitlesService } from "./session-titles-service";
import { StudioPredictionService } from "./prediction-service";
import { StudioMaintenanceService } from "./maintenance-service";
import { StudioProcessDiagnosticsService } from "./process-diagnostics-service";
import { StudioArchiveService } from "./archive-service";
import { StudioAgentModelService } from "./agent-model-service";
import type { Model } from "@oh-my-pi/pi-ai";
import { StudioSessionRestoreService } from "./session-restore-service";
import { StudioRuntimeQueueService } from "./runtime-queue-service";
import { StudioNativePreferencesService } from "./native-preferences-service";
import { StudioRatchetService } from "./ratchet-service";
import { cfgLaunchEnabled } from "../../tools/settings";
import { StudioSessionGuiService } from "./session-gui-service";
import { StudioAgentBtwService } from "./agent-btw-service";
import { StudioResourceService } from "./resource-service";
import { StudioSkillshareService } from "./skillshare-service";
import { StudioLiveAudioService } from "./live-audio-service";
import { StudioMediaService } from "./media-service";
import { StudioBenchmarkService } from "./benchmark-service";
import { StudioRuntimeCatalogService } from "./runtime-catalog-service";
import { StudioJudgmentService } from "./judgment-service";
import { StudioRuntimeFeatureService } from "./runtime-feature-service";
import { StudioSessionOptionsService } from "./session-options-service";
import { StudioBrowserObservationService } from "./browser-observation-service";
import { StudioManagedBrowserService } from "./managed-browser-service";
import { activateStudioExtensionLink } from "./extension-links-service";
import { StudioComputerObservationService } from "./computer-observation-service";
import { StudioComputerWorkspaceService } from "./computer-workspace-service";
import { StudioAnnotationService } from "./annotation-service";
import { StudioAccountStatusService } from "./account-status-service";
import * as path from "node:path";
import { realpath } from "node:fs/promises";
import { Encoding, countTokens, killProcessFamily } from "@oh-my-pi/pi-natives";
import type { UnitSnapshot } from "../../daemon/protocol";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { heldShellProcesses } from "../../exec/bash-executor";
import { killLeftoverProcesses, listLeftoverProcesses, type LeftoverProcess } from "../../exec/session-processes";
import { adoptService, listServices, modeService, requestService, startService } from "../../launch/services";
import type { AgentSession } from "../../session/agent-session";
import { SessionControlError, type SessionControlService } from "./session-control-service";
export function projectService(daemon: UnitSnapshot, sessionId?: string): StudioServiceRow {
	return {
		name: daemon.key,
		scope:
			daemon.scope.kind === "project" && daemon.owner === sessionId && sessionId !== undefined
				? "session"
				: daemon.scope.kind,
		instanceId: daemon.id + ":" + daemon.generation,
		state: daemon.state,
		startedAt: daemon.startedAt,
		previewUrl: daemon.previewUrl,
		pid: daemon.pids[0],
		readyAt: daemon.readyAt,
		exitedAt: daemon.exitedAt,
		exitCode: daemon.exitCode,
		restartCount: daemon.restartCount,
		outputBytes: daemon.outputBytes,
		...(daemon.owner === undefined ? {} : { ownerId: daemon.owner, ownerAgentId: daemon.owner }),
		mode:
			daemon.policy.survive === "detached" ? "detached" : daemon.policy.hold === "persist" ? "persist" : "session",
		manageable: daemon.kind === "proc" && daemon.scope.kind !== "global",
		...(daemon.adopted === undefined ? {} : { adopted: daemon.adopted }),
	};
}

export function projectLeftoverProcess(proc: LeftoverProcess): StudioLeftoverProcess {
	const cwd = (proc as LeftoverProcess & { cwd?: string }).cwd;
	return {
		pid: proc.pid,
		command: sanitizeText(proc.command).slice(0, 4096),
		kind: proc.kind,
		ignoresSighup: proc.kind === "nohup",
		startedAt: proc.startedAt,
		...(typeof cwd === "string" && cwd.trim().length > 0 ? { cwd } : {}),
	};
}

/** Uses the current worker's native ToolSession and its lifecycle/owner subscriptions. */
export class StudioWorkbenchService {
	agentHub?: StudioAgentHubService;
	readonly secrets: StudioSecretsService;
	readonly scheduledPrompts: StudioScheduledPromptsService;
	readonly sampling: StudioSamplingService;
	readonly managedSkills: StudioManagedSkillsService;
	readonly advisorConfig: StudioAdvisorConfigService;
	readonly contextView: StudioContextViewService;
	readonly titles: StudioSessionTitlesService;
	readonly prediction: StudioPredictionService;
	readonly maintenance: StudioMaintenanceService;
	readonly processDiagnostics: StudioProcessDiagnosticsService;
	readonly archive: StudioArchiveService;
	readonly agentModels: StudioAgentModelService;
	readonly sessionRestore: StudioSessionRestoreService;
	readonly runtimeQueue: StudioRuntimeQueueService;
	readonly queuedCompaction: StudioQueuedCompactionService;
	readonly nativePreferences: StudioNativePreferencesService;
	readonly featureSettings: StudioFeatureSettingsService;
	readonly extensionLayers: StudioExtensionLayers;
	readonly settingsRegistry: StudioSettingsRegistryService;
	readonly portability: StudioSessionPortabilityService;
	readonly compression: StudioSessionCompressionService;
	readonly worktrees: StudioSessionWorktreesService;
	planControl: StudioModeControlService | undefined;
	readonly evaluations: StudioEvaluationWorkspaceService;
	readonly ratchet: StudioRatchetService;
	readonly resources: StudioResourceService;
	readonly agentBtw: StudioAgentBtwService;
	readonly sessionGui: StudioSessionGuiService;
	readonly skillshare: StudioSkillshareService;
	readonly media: StudioMediaService;
	readonly benchmarks: StudioBenchmarkService;
	readonly modelSystemTemplates: StudioModelSystemTemplatesService;
	readonly modelAuth: StudioModelAuthService;
	readonly modelRoster: StudioModelRosterService;
	readonly promptHistory: StudioPromptHistoryService;
	#commit: StudioCommitService | undefined;
	readonly views: StudioRuntimeViews;
	readonly catalog: StudioRuntimeCatalogService;
	readonly judgments: StudioJudgmentService;
	readonly runtimeFeatures: StudioRuntimeFeatureService;
	readonly accounts: StudioAccountStatusService;
	readonly annotations: StudioAnnotationService;
	readonly sessionOptions: StudioSessionOptionsService;
	readonly disassembler: StudioDisassemblerService;
	readonly browserObservation: StudioBrowserObservationService;
	readonly managedBrowser: StudioManagedBrowserService;
	readonly relayHost: StudioChromeRelayHostService;
	readonly todoBackend: StudioTodoBackendService;
	readonly computerObservation: StudioComputerObservationService;
	readonly computerWorkspace: StudioComputerWorkspaceService;
	constructor(
		readonly session: AgentSession,
		readonly liveAudio = new StudioLiveAudioService(session),
		mcpManager?: MCPManager,
		readonly runtimeEpoch: () => number = () => 0,
		sessionControl?: SessionControlService,
	) {
		this.secrets = new StudioSecretsService(session, sessionControl);
		this.scheduledPrompts = new StudioScheduledPromptsService(session);
		this.sampling = new StudioSamplingService(session);
		this.managedSkills = new StudioManagedSkillsService(session);
		this.extensionLayers = new StudioExtensionLayers(session);
		this.advisorConfig = new StudioAdvisorConfigService(session);
		this.contextView = new StudioContextViewService(session);
		this.titles = new StudioSessionTitlesService(session);
		this.prediction = new StudioPredictionService(session);
		if (typeof session.runEphemeralTurn === "function") this.prediction.enableMessagePrediction(session);
		this.maintenance = new StudioMaintenanceService(session);
		this.processDiagnostics = new StudioProcessDiagnosticsService(session);
		this.archive = new StudioArchiveService(session);
		this.agentModels = new StudioAgentModelService(session);
		this.sessionRestore = new StudioSessionRestoreService(session);
		this.queuedCompaction = new StudioQueuedCompactionService(session);
		this.runtimeQueue = new StudioRuntimeQueueService(session, this.queuedCompaction);
		this.nativePreferences = new StudioNativePreferencesService(session);
		this.computerWorkspace = new StudioComputerWorkspaceService(session);
		this.featureSettings = new StudioFeatureSettingsService(session, this.computerWorkspace);
		this.accounts = new StudioAccountStatusService(session);
		this.settingsRegistry = new StudioSettingsRegistryService(
			session,
			this.accounts,
			this.featureSettings,
			this.nativePreferences,
		);
		this.portability = new StudioSessionPortabilityService(session);
		this.compression = new StudioSessionCompressionService(session);
		this.worktrees = new StudioSessionWorktreesService(session);
		this.ratchet = new StudioRatchetService(session);
		this.evaluations = new StudioEvaluationWorkspaceService(session);
		this.skillshare = new StudioSkillshareService(session);
		this.sessionGui = new StudioSessionGuiService(session);
		this.agentBtw = new StudioAgentBtwService(session);
		this.resources = new StudioResourceService(session);
		this.judgments = new StudioJudgmentService(session);
		this.runtimeFeatures = new StudioRuntimeFeatureService(session, mcpManager);
		this.catalog = new StudioRuntimeCatalogService(session, mcpManager, this.runtimeFeatures.mcpAuth);
		this.modelSystemTemplates = new StudioModelSystemTemplatesService(session);
		this.modelAuth = new StudioModelAuthService(session, this.accounts);
		this.modelRoster = new StudioModelRosterService(session);
		this.promptHistory = new StudioPromptHistoryService(session);
		this.views = new StudioRuntimeViews(session, liveAudio);
		this.views.modelServicesReader = operation => this.executeModelServices(operation);
		this.views.commitReader = operation => this.commit.execute(operation);
		this.views.promptHistoryReader = operation => this.promptHistory.execute(operation);
		this.benchmarks = new StudioBenchmarkService(session);
		this.media = new StudioMediaService(session);
		this.annotations = new StudioAnnotationService(session);
		this.sessionOptions = new StudioSessionOptionsService(session);
		this.disassembler = new StudioDisassemblerService(session);
		this.browserObservation = new StudioBrowserObservationService(session);
		this.managedBrowser = new StudioManagedBrowserService(session);
		this.relayHost = new StudioChromeRelayHostService(session);
		this.todoBackend = new StudioTodoBackendService(session);
		this.views.relayHostReader = operation => this.relayHost.execute(operation);
		this.computerObservation = new StudioComputerObservationService(session, undefined, this.computerWorkspace);
	}
	get commit(): StudioCommitService {
		return (this.#commit ??= new StudioCommitService(this.session, this.runtimeEpoch));
	}
	hasActiveWork(): boolean {
		return (
			this.processDiagnostics.running ||
			this.liveAudio.running ||
			this.skillshare.running ||
			this.modelAuth.isBusy() ||
			this.disassembler.running ||
			this.agentBtw.running ||
			this.benchmarks.running ||
			this.evaluations.running ||
			this.media.running ||
			this.prediction.running ||
			this.portability.running ||
			this.compression.running ||
			this.worktrees.running ||
			this.queuedCompaction.running ||
			this.ratchet.running ||
			this.maintenance.running ||
			this.runtimeFeatures.mcpAuth.running ||
			this.judgments.running ||
			this.managedBrowser.running ||
			this.browserObservation.running ||
			this.computerObservation.running ||
			this.computerWorkspace.running
		);
	}
	dispose(): void {
		this.#commit?.dispose();
		this.modelAuth.dispose();
		this.modelRoster.dispose();
		this.views.dispose();
		this.queuedCompaction.dispose();
		this.contextView.dispose();
		this.prediction.dispose();
		this.portability.dispose();
		this.compression.dispose();
		this.worktrees.dispose();
		this.maintenance.dispose();
		this.ratchet.dispose();
		this.evaluations.dispose();
		this.computerObservation.dispose();
		void this.computerWorkspace.dispose().catch(() => {});
		this.browserObservation.dispose();
		this.managedBrowser.dispose();
		this.runtimeFeatures.mcpAuth.dispose();
		this.disassembler.dispose();
		this.agentBtw.dispose();
		this.skillshare.dispose();
		this.accounts.dispose();
		this.benchmarks.dispose();
		this.media.dispose();
		this.liveAudio.dispose();
	}
	async executeModelServices(operation: ModelServicesOperation): Promise<unknown> {
		if (operation.kind === "models.available.refresh") return this.modelRoster.refreshAll(operation.sessionId);
		if (operation.kind === "models.available.read" || operation.kind === "models.available.release")
			return this.modelRoster.available(operation);
		if (operation.kind === "models.antigravity.readiness")
			return inspectStudioAntigravity(this.session, operation.sessionId);
		if (operation.kind.startsWith("models.systemTemplates."))
			return this.modelSystemTemplates.execute(
				operation as Extract<ModelServicesOperation, { kind: `models.systemTemplates.${string}` }>,
			);
		if (operation.kind.startsWith("models.auth."))
			return this.modelAuth.execute(operation as Extract<ModelServicesOperation, { kind: `models.auth.${string}` }>);
		if (operation.kind === "models.provider.roster.refresh")
			return this.modelRoster.refresh(operation.sessionId, operation.providerId);
		if (operation.kind === "models.accounts.resetPolicy.set")
			return this.accounts.setResetPolicy(operation.sessionId, operation.key, operation.mode);
		throw new SessionControlError("COMMAND_BLOCKED", "Unknown native model operation");
	}
	readonly #handlers = createWorkbenchHandlers({
		tan: operation => {
			const tan = this.views.tan;
			if (!tan) throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Tangent service is unavailable");
			return operation.kind === "tan.abort"
				? tan.abort(operation.sessionId, operation.tanId)
				: tan.followUp(operation.sessionId, operation.tanId, operation.text, operation.images);
		},
		agentSubcommands: operation => {
			const hub = this.agentHub;
			if (!hub) throw new SessionControlError("CAPABILITY_UNAVAILABLE", "Subagent commands are unavailable");
			if (operation.kind === "agent.view.focus") return hub.notifyFocusedAgent(operation.agentId);
			return hub.invokeCommand({ ...operation, callerAgentId: this.session.getAgentId() ?? "Main" });
		},
		secrets: operation => this.secrets.execute(operation),
		scheduledPrompts: operation => {
			if (operation.kind === "session.schedule.list") return this.scheduledPrompts.list(operation.sessionId);
			if (operation.kind === "session.schedule.add")
				return this.scheduledPrompts.add(operation.sessionId, operation.when, operation.text);
			if (operation.kind === "session.schedule.cancel")
				return this.scheduledPrompts.cancel(operation.sessionId, operation.id);
			return this.scheduledPrompts.cancelAll(operation.sessionId);
		},
		sampling: operation =>
			operation.kind === "session.sampling.get"
				? this.sampling.get(operation.sessionId)
				: this.sampling.set(operation.sessionId, operation.parameter, operation.value),
		sessionAccounts: operation => {
			if (operation.kind === "session.accounts.oauth.list") return this.accounts.listOAuth(operation.sessionId);
			if (operation.kind === "session.accounts.pin")
				return this.accounts.pin(operation.sessionId, operation.provider, operation.credentialId);
			return this.accounts.unpin(operation.sessionId, operation.provider);
		},
		managedSkills: operation => this.managedSkills.execute(operation),
		extensionLayers: operation => this.extensionLayers.execute(operation),
		settingsRegistry: operation => this.settingsRegistry.execute(operation),
		todoBackend: operation => this.todoBackend.execute(operation),
		mcpAuth: operation => this.runtimeFeatures.mcpAuth.execute(operation),
		relayHost: operation => this.relayHost.execute(operation),
		commit: operation => this.commit.execute(operation),
		promptHistory: operation => this.promptHistory.execute(operation),
		searchCredentials: operation => new StudioSearchCredentialsService(this.session).execute(operation),
		extensionLinks: operation => activateStudioExtensionLink(this.session, operation),
		webmcp: operation => this.managedBrowser.webMcpInvoke(operation),
		evaluations: operation => this.evaluations.execute(operation),
		advisorConfig: operation => this.advisorConfig.execute(operation),
		resources: operation => this.resources.local(operation),
		dictation: operation => this.liveAudio.dictation(operation),
		titles: operation => this.titles.execute(operation),
		prediction: operation => this.prediction.execute(operation),
		maintenance: operation => this.maintenance.execute(operation),
		processDiagnostics: operation => this.processDiagnostics.execute(operation),
		archive: operation => this.archive.execute(operation),
		agentModels: operation => this.agentModels.execute(operation),
		sessionRestore: operation => this.sessionRestore.execute(operation),
		runtimeQueue: operation => this.runtimeQueue.execute(operation),
		nativePreferences: operation => this.nativePreferences.execute(operation),
		featureSettings: operation => this.featureSettings.execute(operation),
		portability: operation => this.portability.execute(operation),
		compression: operation => this.compression.execute(operation),
		worktrees: operation => this.worktrees.execute(operation),
		planReview: operation => {
			if (!this.planControl)
				throw new SessionControlError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText("计划审查控制不可用。", "Plan review host unavailable"),
				);
			return this.planControl.executeReview(operation);
		},
		ratchet: operation => this.ratchet.execute(operation),
		computerObservation: operation => this.computerObservation.execute(operation),
		computerWorkspace: operation => this.computerWorkspace.execute(operation),
		browserObservation: operation =>
			operation.kind === "browser.managed.prepare"
				? this.managedBrowser.prepare(operation.sessionId)
				: this.browserObservation.execute(operation),
		disassembler: operation => this.disassembler.execute(operation),
		sessionOptions: operation => this.sessionOptions.execute(operation),
		sessionGui: operation => {
			if (operation.kind === "resource.read") return this.resources.read(operation);
			if (
				operation.kind === "agent.btw.read" ||
				operation.kind === "agent.btw.ask" ||
				operation.kind === "agent.btw.abort"
			)
				return this.agentBtw.execute(operation);
			if (operation.kind === "prediction.control") {
				if (operation.sessionId !== this.session.sessionId)
					throw new SessionControlError("COMMAND_BLOCKED", "Prediction session changed");
				return this.prediction.control(operation.action);
			}
			return this.sessionGui.execute(operation);
		},
		skillshare: operation => this.skillshare.execute(operation),
		liveAudio: operation => this.liveAudio.execute(operation),
		media: operation => this.media.execute(operation),
		benchmarks: operation => this.benchmarks.execute(operation),
		catalog: operation => this.catalog.execute(operation),
		judgments: operation => this.judgments.execute(operation),
		runtimeFeatures: operation => this.runtimeFeatures.execute(operation),
		annotations: operation => this.annotations.execute(operation),
	});
	async execute(operation: WorkbenchOperation): Promise<unknown> {
		const handle = this.#handlers.get(operation.kind);
		if (handle) return handle(operation);
		return this.#executeCore(operation as CoreWorkbenchOperation);
	}
	async #executeCore(operation: CoreWorkbenchOperation): Promise<unknown> {
		if (operation.kind === "accounts.logout") return this.accounts.logout(operation.sessionId, operation.accountId);
		if (operation.kind === "accounts.status") return this.accounts.get(operation.refresh);
		if (operation.kind === "accounts.status.details") return this.accounts.get(operation.refresh, true);
		if (operation.kind === "tokens.count") {
			const text = operation.text;
			return {
				bytes: Buffer.byteLength(text, "utf8"),
				chars: [...text].length,
				lines: text.length ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0,
				encodings: Object.values(Encoding).map(encoding => ({ encoding, tokens: countTokens(text, encoding) })),
			};
		}
		if (operation.kind === "runtime.models.describe") {
			const model = this.session.modelRegistry
				.getAvailable("all")
				.find(model => model.provider + "/" + model.id === operation.selector);
			if (!model) throw new SessionControlError("INVALID_ARGUMENT", "The selected model is unavailable");
			return { model: projectRuntimeModel(model, true) };
		}
		if (operation.kind === "runtime.models.list") {
			const models = this.session.modelRegistry
				.getAvailable("all")
				.filter(model => !operation.modelKind || (model.kind ?? "chat") === operation.modelKind)
				.map(model => projectRuntimeModel(model))
				.sort((left, right) => left.selector.localeCompare(right.selector));
			const start = operation.cursor ? models.findIndex(model => model.selector === operation.cursor) + 1 : 0;
			if (operation.cursor && start === 0)
				throw new SessionControlError("INVALID_ARGUMENT", "Model catalog changed; refresh the list");
			const page = models.slice(start, start + (operation.limit ?? 200));
			return {
				models: page,
				total: models.length,
				...(start + page.length < models.length && page.length
					? { nextCursor: page[page.length - 1]!.selector }
					: {}),
			};
		}
		if (operation.kind === "services.leftovers.list") {
			const enabled = cfgLaunchEnabled.get(this.session.settings);
			const leftovers = await this.#listLeftovers();
			return {
				enabled,
				leftovers: leftovers.map(projectLeftoverProcess),
			};
		}
		if (operation.kind === "services.leftovers.terminate") {
			const leftovers = await this.#listLeftovers();
			const selected = this.#selectLeftovers(leftovers, operation.pids, operation.includeNohup === true);
			let killed = killLeftoverProcesses(selected);
			if (operation.includeNohup === true) {
				const nohupPids = selected.filter(proc => proc.kind === "nohup").map(proc => proc.pid);
				if (nohupPids.length > 0) killed += killProcessFamily(nohupPids);
			}
			const remaining = await this.#listLeftovers();
			return { killed, remaining: remaining.map(projectLeftoverProcess) };
		}
		const session = this.session.studioToolSession;
		if (!session) throw new SessionControlError("COMMAND_BLOCKED", "Service context is unavailable");
		const enabled = cfgLaunchEnabled.get(session.settings);
		if (operation.kind === "services.leftovers.adopt") {
			const leftovers = await this.#listLeftovers();
			if (!leftovers.some(proc => proc.pid === operation.pid)) {
				throw new SessionControlError(
					"INVALID_ARGUMENT",
					`Process ${operation.pid} is not a leftover process of this session`,
				);
			}
			try {
				const { unit } = await adoptService(session, operation.name, operation.pid);
				return { service: projectService(unit, this.session.sessionId) };
			} catch (error) {
				throw new SessionControlError("COMMAND_BLOCKED", error instanceof Error ? error.message : String(error));
			}
		}
		if (operation.kind === "services.list") {
			const [project, global] = await Promise.all([
				listServices(session),
				requestService(session, { op: "list", scope: { kind: "global" } }),
			]);
			return {
				enabled,
				services: [...project, ...global.units]
					.slice(0, 500)
					.map(unit => projectService(unit, this.session.sessionId)),
			};
		}
		if (operation.kind === "services.start") {
			const spec = operation.spec;
			const root = await realpath(session.cwd);
			const cwd = await realpath(path.resolve(root, spec.cwd ?? "."));
			const relative = path.relative(root, cwd);
			if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
				throw new SessionControlError("INVALID_ARGUMENT", "Service directory must stay inside the workspace");
			const result = await startService(session, {
				...spec,
				cwd,
				replace: false,
				awaitReady: false,
				...(spec.ready ? { ready: { ...spec.ready, timeout: spec.ready.timeoutMs / 1000 } } : {}),
			});
			return { service: projectService(result.daemon, this.session.sessionId), readyTimedOut: result.readyTimedOut };
		}
		const target = (await listServices(session)).find(
			unit => unit.key === operation.name && projectService(unit).instanceId === operation.instanceId,
		);
		if (!target)
			throw new SessionControlError("COMMAND_BLOCKED", "Service instance changed; refresh before trying again");
		const named = { unit: target.id, generation: target.generation };
		if (operation.kind === "services.logs") {
			const result = await requestService(session, {
				op: "logs",
				...named,
				lines: operation.lines ?? 200,
				head: false,
				follow: false,
				timeoutMs: 1000,
				cursor: operation.cursor,
			});
			return {
				instanceId: operation.instanceId,
				text: sanitizeText(result.terminalOutput || result.text).slice(-65536),
				cursor: result.cursor,
				state: result.unit.state,
			};
		}
		const unit =
			operation.kind === "services.mode.set"
				? await modeService(session, operation.name, operation.mode, undefined, named)
				: (
						await requestService(
							session,
							operation.kind === "services.stop"
								? { op: "stop", ...named, timeoutMs: 5000 }
								: operation.kind === "services.restart"
									? { op: "restart", ...named }
									: { op: "send", ...named, data: operation.text },
						)
					).unit;
		if (operation.kind === "services.stop" && unit.generation !== named.generation)
			throw new SessionControlError("COMMAND_BLOCKED", "Service instance changed; refresh before trying again");
		return { service: projectService(unit, this.session.sessionId) };
	}

	async #listLeftovers(): Promise<LeftoverProcess[]> {
		const sessionId = this.session.sessionManager.getSessionId();
		const activePids = () =>
			(this.session.asyncJobManager?.getAllJobs() ?? []).flatMap(job =>
				job.status === "running" && job.process ? job.process.pids() : [],
			);
		const excluded = activePids();
		const held = heldShellProcesses(sessionId);
		const initial = listLeftoverProcesses(sessionId, held, excluded, activePids);
		if (initial.length === 0) return [];
		if (cfgLaunchEnabled.get(this.session.settings)) {
			const toolSession = this.session.studioToolSession;
			if (!toolSession) {
				throw new SessionControlError("COMMAND_BLOCKED", "Service context is unavailable");
			}
			try {
				const [project, global] = await Promise.all([
					listServices(toolSession, AbortSignal.timeout(5_000)),
					requestService(toolSession, { op: "list", scope: { kind: "global" } }, AbortSignal.timeout(5_000)).catch(
						() => ({ units: [] }),
					),
				]);
				for (const unit of [...project, ...global.units]) excluded.push(...unit.pids);
			} catch {
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					"Service registry could not be queried; refusing to inspect or modify leftover processes",
				);
			}
		}
		return listLeftoverProcesses(sessionId, held, excluded, activePids);
	}

	#selectLeftovers(
		leftovers: readonly LeftoverProcess[],
		pids: readonly number[] | undefined,
		includeNohup: boolean,
	): LeftoverProcess[] {
		if (pids === undefined) return [...leftovers];
		const byPid = new Map(leftovers.map(proc => [proc.pid, proc]));
		const selected: LeftoverProcess[] = [];
		for (const pid of new Set(pids)) {
			const match = byPid.get(pid);
			if (!match) {
				throw new SessionControlError(
					"INVALID_ARGUMENT",
					`Process ${pid} is not a leftover process of this session`,
				);
			}
			selected.push(match);
		}
		if (!includeNohup && selected.some(proc => proc.kind === "nohup")) {
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				"Selected leftover process ignores SIGHUP (nohup); pass includeNohup to terminate it",
			);
		}
		return selected;
	}
}

/** Public model facts only; endpoints, headers and credential material stay in Runtime. */
export function projectRuntimeModel(model: Model, includeExecution = false): RuntimeModelChoice {
	const compat = model.compat as Record<string, unknown> | undefined;
	return {
		selector: model.provider + "/" + model.id,
		name: model.name,
		provider: model.provider,
		kind: model.kind ?? "chat",
		image: model.input.includes("image"),
		reasoning: model.reasoning,
		snapcompactShape: model.snapcompactShape,
		...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
		...(model.maxTokens === null ? {} : { maxTokens: model.maxTokens }),
		...(model.webSearch ? { webSearch: model.webSearch } : {}),
		...(includeExecution
			? {
					...(model.serviceTiers ? { serviceTiers: [...model.serviceTiers] } : {}),
					...(model.promptCache ? { promptCache: { ...model.promptCache } } : {}),
					...(model.promptCacheConfig ? { promptCacheConfig: { ...model.promptCacheConfig } } : {}),
					compatibility: {
						...(typeof compat?.supportsMessageThreads === "boolean"
							? { supportsMessageThreads: compat.supportsMessageThreads }
							: {}),
						...(typeof compat?.toolNamePrefix === "string" ? { toolNamePrefix: compat.toolNamePrefix } : {}),
						...(typeof compat?.statefulResponses === "boolean"
							? { statefulResponses: compat.statefulResponses }
							: {}),
						...(model.preferWebsockets === undefined ? {} : { preferWebsockets: model.preferWebsockets }),
						...(model.useResponsesLite === undefined ? {} : { useResponsesLite: model.useResponsesLite }),
					},
				}
			: {}),
	};
}
