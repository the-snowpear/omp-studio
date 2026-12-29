import { logger } from "@oh-my-pi/pi-utils";
import { Tokenizer } from "@oh-my-pi/pi-agent-core/tokenizer";
import type { Model } from "@oh-my-pi/pi-ai";
import type { StudioAgentSessionEvent } from "../thread/session-publisher";
import {
	buildGenerationSpeedTelemetry,
	GENERATION_SPEED_ENTRY,
	StudioGenerationSpeedCollector,
} from "./generation-speed";
import * as AIError from "@oh-my-pi/pi-ai/error";
import { requestStall, watchRequestStall } from "./services/request-diagnostics-service";
import { projectTodoPlan } from "./services/agent-hub-service";
import { watchShellOutput } from "./services/job-output";
import { readStudioPtyInputWaits } from "./services/job-inspect";
import { readSessionCapabilities } from "./services/composer-mentions-service";
import { MENTIONABLE_PRELUDES } from "../eval/mentionable-preludes";
import { sessionWaitingForApproval } from "./services/pending-approvals";
import { onAgentMeshRosterChanged } from "../irc/mesh";
import { onDownloadActivity } from "../downloads/activity";
import { StudioHandoffService } from "./services/handoff-service";
import { pauseWorkStatus } from "../slash-commands/builtin-control";
import { cfgToolsApprovalMode } from "../tools/settings";
import { cfgHindsightApiToken } from "../hindsight/settings";
import {
	currentRuntimeIdentity,
	type RuntimeIdentity,
	runtimeIdentityHistory,
	sameRuntimeIdentity,
} from "../session/runtime-identity";
import type { SessionEntry } from "../session/session-entries";
import {
	type StudioEventEnvelope,
	type StudioInteractionRequiredEvent,
	type StudioInteractionResolvedEvent,
	type StudioOperatorStateSnapshot,
	type StudioPendingInteraction,
	type StudioReceipt,
	type StudioRetryState,
	type StudioRuntimeIdentitySnapshot,
	type StudioSessionTelemetry,
	type StudioSnapshotResponse,
	stableImplementedManifestHash,
} from "./bridge-protocol";
import type { ConversationRuntimeEvent } from "./conversation-protocol";
import { CONVERSATION_MESSAGE_DELTA_INCREMENTS_STATE_VERSION } from "./conversation-protocol";
import type { StudioBtwSnapshot } from "./services/btw-service";
import type { StudioLiveService } from "./services/live-service";
import type { StudioLoopService } from "./services/loop-service";
import type { StudioModeControlService } from "./services/mode-control-service";
import type { StudioPauseService } from "./services/pause-service";
import { StudioSessionTranscriptService } from "./services/session-transcript-service";
import { buildStudioSessionTelemetry } from "./session-telemetry";
import type { StudioHostRuntime } from "./studio-host-mode";

function conversationAdvancesStateVersion(kind: ConversationRuntimeEvent["kind"]): boolean {
	if (kind === "conversation.message.delta") return CONVERSATION_MESSAGE_DELTA_INCREMENTS_STATE_VERSION;
	return (
		kind === "conversation.message.completed" ||
		kind === "conversation.tool.completed" ||
		kind === "conversation.turn.completed" ||
		kind === "conversation.turn.aborted" ||
		kind === "conversation.compaction.completed"
	);
}

function goalStatus(status: string): "off" | "active" | "paused" | "complete" {
	switch (status) {
		case "active":
			return "active";
		case "paused":
		case "budget-limited":
			return "paused";
		case "complete":
			return "complete";
		default:
			return "off";
	}
}

function cloneSnapshot(snapshot: StudioOperatorStateSnapshot): StudioOperatorStateSnapshot {
	return structuredClone(snapshot);
}

/**
 * Equality key for `commitStateChange`. `stateVersion` is normalized out
 * because the commit is what bumps it: keeping it would make every key differ
 * from the previously committed one and turn the equality check into a no-op.
 * One serialization per call, cached next to `#committedSnapshot`, replaces the
 * two `JSON.stringify` passes this comparison used to cost — the path runs
 * several times a second while subagents stream.
 */
function stateComparisonKey(snapshot: StudioOperatorStateSnapshot): string {
	return JSON.stringify({ ...snapshot, stateVersion: 0 });
}

const PLAN_BODY_MAX_CHARS = 32 * 1024;

interface SessionTitlePort {
	getSessionName?: () => string | undefined;
	readonly titleSource?: "user" | "auto";
	onSessionNameChanged?: (listener: () => void) => () => void;
}

function truncatePlanBody(body: string): string {
	return body.length <= PLAN_BODY_MAX_CHARS ? body : body.slice(0, PLAN_BODY_MAX_CHARS);
}

export class StudioStateProjector {
	#unsubscribeEvaluations: (() => void) | undefined;
	#unsubscribeTan: (() => void) | undefined;
	readonly #runtime: StudioHostRuntime;
	readonly #pauseService: StudioPauseService;
	readonly #loopService: StudioLoopService;
	readonly #liveService: StudioLiveService;
	readonly #modeService: StudioModeControlService;
	readonly #listeners = new Set<(event: StudioEventEnvelope) => void>();
	readonly #terminalReceipts: StudioReceipt[] = [];
	#pauseRefresh: NodeJS.Timeout | undefined;
	readonly #unsubscribePause: () => void;
	readonly #unsubscribeLoop: () => void;
	readonly #unsubscribeLive: () => void;
	readonly #unsubscribeModes: () => void;
	readonly #unsubscribeModel: () => void;
	readonly #unsubscribeHints: () => void;
	readonly #unsubscribePeers: () => void;
	readonly #hintJobs = new Map<number, "skills" | "mcp">();
	readonly #unsubscribeTaskModel: () => void;
	#modelCatalogRevision = 0;
	#unsubscribeCatalog: (() => void) | undefined;
	readonly #unsubscribeAgents: () => void;
	#unsubscribeJobs: () => void = () => {};
	#unsubscribeMemoryCredential: () => void = () => {};
	#unsubscribeCapabilities: () => void = () => {};
	#unsubscribeSessionTitle: () => void = () => {};
	#unsubscribeRequests: () => void = () => {};
	#unsubscribeScheduledPrompts: () => void = () => {};
	readonly #unsubscribeSessionChange: () => void;
	readonly #unsubscribeConversation: () => void;
	readonly #unsubscribeWorker: () => void;
	#committedSnapshot: StudioOperatorStateSnapshot | undefined;
	/**
	 * Change-detection key for `#committedSnapshot`, computed lazily so a commit
	 * driven by a conversation event never pays for a serialization no
	 * `commitStateChange` will read. `undefined` means "recompute on demand".
	 */
	#committedKey: string | undefined;
	#stateVersion = 0;
	#eventSeq = 0;
	#pendingInteraction: StudioPendingInteraction | undefined;
	#agentsRevision = 0;
	#jobsRevision = 0;
	#ownedTranscript: StudioSessionTranscriptService | undefined;
	#stateCommitTimer: ReturnType<typeof setTimeout> | undefined;
	#stateCommitQueued = false;
	#lastCoalescedCommitAt = 0;
	#watchedSpotlightProbe?: Promise<void>;
	#activePromptId: string | undefined;
	#disposed = false;
	#telemetryTimer: ReturnType<typeof setTimeout> | undefined;
	#telemetryInFlight = false;
	#telemetryQueued = false;
	#lastRateAt = 0;
	#telemetrySnapshot: StudioSessionTelemetry;
	#generationSpeed: StudioGenerationSpeedCollector | undefined;
	#speedSession: StudioHostRuntime["session"] | undefined;
	#speedSessionId: string | undefined;
	#speedBranch: readonly SessionEntry[] | undefined;
	#speedTokenizer: { model: Model | undefined; tokenizer: Tokenizer } | undefined;
	#retry: StudioRetryState | undefined;
	#retrySessionId: string | undefined;
	#awaitingAsyncWork = false;
	#identity: { sessionId: string; history: Array<RuntimeIdentity | null> } | undefined;

	constructor(runtime: StudioHostRuntime) {
		this.#runtime = runtime;
		this.#pauseService = runtime.services.pause;
		this.#loopService = runtime.services.loop;
		this.#liveService = runtime.services.live;
		this.#modeService = runtime.services.modes;
		this.#telemetrySnapshot = this.#telemetry();
		this.#committedSnapshot = this.snapshot();
		this.#unsubscribePause = this.#pauseService.onChange(state => {
			clearInterval(this.#pauseRefresh);
			this.#pauseRefresh = state.paused ? setInterval(() => this.commitStateChange(), 1000) : undefined;
			this.#pauseRefresh?.unref();
			this.commitStateChange();
		});
		this.#unsubscribeLoop = this.#loopService.onChange(() => this.commitStateChange());
		this.#unsubscribeLive = this.#liveService.onChange(() => this.commitStateChange());
		this.#unsubscribeModes = this.#modeService.onChange(() => this.commitStateChange());
		// The model pill must stay truthful no matter who switched: Bridge, the
		// `studio-host` TUI, a Plan-role transition, or a retry fallback.
		this.#unsubscribePeers = onAgentMeshRosterChanged(() => {
			this.#agentsRevision++;
			this.commitStateChange();
		});
		this.#unsubscribeHints = onDownloadActivity(activity => {
			const kind = activity.category;
			if (!kind) return;
			if (activity.state === "running") {
				if (this.#hintJobs.has(activity.id)) return;
				this.#hintJobs.set(activity.id, kind);
			} else if (!this.#hintJobs.delete(activity.id)) return;
			this.commitStateChange();
		});
		this.#unsubscribeModel =
			runtime.session.subscribe?.(event => {
				this.#collectGenerationSpeed(event);
				if (event.type === "auto_retry_start") {
					this.#retrySessionId = runtime.sessionManager.getSessionId();
					this.#retry = {
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						nextRetryAt: Date.now() + Math.max(0, Math.ceil(event.delayMs)),
						reason: AIError.is(event.errorId ?? 0, AIError.Flag.UsageLimit) ? "usage-limit" : "retry",
					};
					this.commitStateChange();
				} else if (
					event.type === "auto_retry_end" ||
					(event.type === "message_start" && event.message.role === "assistant")
				) {
					if (this.#retry !== undefined) {
						this.#retry = undefined;
						this.commitStateChange();
					}
				}
				if (event.type === "agent_start" || event.type === "agent_pause" || event.type === "agent_end") {
					// A non-terminal end that only a background-job result resumes is
					// not a finished run: surface it until a run starts or settles.
					const awaiting = event.type === "agent_pause" && event.awaiting;
					if (awaiting !== this.#awaitingAsyncWork) {
						this.#awaitingAsyncWork = awaiting;
						this.commitStateChange();
					}
				}
				if (event.type === "todo_updated" || event.type === "queue_update") this.#scheduleStateCommit();
				if (event.type === "advisor_cost_changed") this.#scheduleTelemetry(false);
				if (event.type === "model_changed" || event.type === "thinking_level_changed") this.commitStateChange();
			}) ?? (() => {});
		// Bridge-side Task subagent model switches carry their own signal; TUI
		// alt+p writes go through the settings override layer with no event and
		// surface on the next unrelated state commit instead.
		this.#unsubscribeTaskModel = runtime.services.models?.onChange(() => this.commitStateChange()) ?? (() => {});
		this.#unsubscribeAgents = runtime.services.agents.onChange(() => {
			this.#agentsRevision += 1;
			this.#scheduleStateCommit();
		});
		let unsubscribeJobManager = () => {};
		const bindJobManager = (): void => {
			unsubscribeJobManager();
			const manager = runtime.session.asyncJobManager;
			const onJobsChanged = (): void => {
				this.#jobsRevision += 1;
				this.#scheduleStateCommit();
			};
			// Widgets refresh in the background while shown; their registry pushes
			// those repaints separately from job state changes.
			const unsubscribeOutput = manager && watchShellOutput(manager, onJobsChanged);
			const unsubscribeJobs = manager?.onJobsChanged(onJobsChanged) ?? (() => {});
			const unsubscribeWidgets = manager?.widgets?.subscribe(onJobsChanged) ?? (() => {});
			unsubscribeJobManager = () => {
				unsubscribeOutput?.();
				unsubscribeJobs();
				unsubscribeWidgets();
			};
		};
		bindJobManager();
		const bindMemoryCredential = (): void => {
			this.#unsubscribeMemoryCredential();
			this.#unsubscribeMemoryCredential = runtime.services.settings
				? cfgHindsightApiToken.listen(runtime.session.settings, () => {
						this.commitStateChange();
					})
				: () => {};
		};
		bindMemoryCredential();
		const bindCapabilities = (): void => {
			this.#unsubscribeCapabilities();
			const tools = runtime.session.studioToolSession;
			const commit = () => this.#scheduleStateCommit();
			const listeners = tools
				? [
						...MENTIONABLE_PRELUDES.map(prelude => prelude.setting.listen(tools.settings, commit)),
						tools.mcpManager?.addToolsChangedListener(commit),
					]
				: [];
			this.#unsubscribeCapabilities = () => {
				for (const unsubscribe of listeners) unsubscribe?.();
			};
		};
		bindCapabilities();
		this.#unsubscribeJobs = () => unsubscribeJobManager();
		let boundTitleManager: SessionTitlePort | undefined;
		const bindSessionTitle = (): void => {
			const residency = runtime.workerResidency?.() ?? "active";
			if (residency !== "active" && residency !== "sleeping") {
				this.#unsubscribeSessionTitle();
				this.#unsubscribeSessionTitle = () => {};
				boundTitleManager = undefined;
				return;
			}
			const sessionManager = runtime.sessionManager as SessionTitlePort | undefined;
			if (sessionManager === boundTitleManager) return;
			this.#unsubscribeSessionTitle();
			boundTitleManager = sessionManager;
			const onSessionNameChanged = sessionManager?.onSessionNameChanged;
			this.#unsubscribeSessionTitle =
				typeof onSessionNameChanged === "function" && sessionManager !== undefined
					? onSessionNameChanged.call(sessionManager, () => this.commitStateChange())
					: () => {};
		};
		bindSessionTitle();
		const bindScheduledPrompts = (): void => {
			this.#unsubscribeScheduledPrompts();
			this.#unsubscribeScheduledPrompts =
				runtime.session.scheduledPrompts?.subscribe(() => this.commitStateChange()) ?? (() => {});
		};
		bindScheduledPrompts();
		const bindRequests = () => {
			this.#unsubscribeRequests();
			const residency = runtime.workerResidency?.() ?? "active";
			this.#unsubscribeCatalog?.();
			this.#unsubscribeCatalog =
				residency === "active" || residency === "sleeping"
					? runtime.session.modelRegistry?.onCatalogLanded?.(() => {
							this.#modelCatalogRevision++;
							this.#scheduleStateCommit();
						})
					: undefined;
			this.#unsubscribeRequests =
				residency === "active" || residency === "sleeping"
					? watchRequestStall(runtime.session.requests, () => this.#scheduleStateCommit())
					: () => {};
		};
		bindRequests();
		this.#unsubscribeSessionChange =
			typeof runtime.session.registerSessionChangeCallback === "function"
				? runtime.session.registerSessionChangeCallback(() => {
						this.#activePromptId = undefined;
						this.#generationSpeed = undefined;
						this.#lastRateAt = 0;
						this.refreshTelemetry();
						bindJobManager();
						bindMemoryCredential();
						bindCapabilities();
						bindSessionTitle();
						bindScheduledPrompts();
						bindRequests();
						this.commitStateChange();
					})
				: () => {};
		this.#unsubscribeEvaluations = runtime.services.workbench?.evaluations?.subscribe((id, revision) =>
			this.#emitEvent({ kind: "evaluation.changed", id, revision }),
		);
		this.#unsubscribeTan = runtime.services.tan?.onChange?.((sessionId, tan) =>
			this.#emitEvent({ kind: "tan.changed", sessionId, tan }),
		);
		this.#unsubscribeConversation =
			runtime.services.conversation?.onEvent(event => this.#emitConversation(event)) ?? (() => {});
		this.#unsubscribeWorker =
			runtime.onWorkerStateChange?.(() => {
				bindJobManager();
				bindMemoryCredential();
				bindCapabilities();
				bindSessionTitle();
				bindScheduledPrompts();
				bindRequests();
				this.commitStateChange();
			}) ?? (() => {});
	}

	get stateVersion(): number {
		return this.#stateVersion;
	}

	get lastEventSeq(): number {
		return this.#eventSeq;
	}

	snapshot(): StudioOperatorStateSnapshot {
		const workerResidency = this.#runtime.workerResidency?.() ?? "active";
		const workerGeneration = this.#runtime.workerGeneration?.() ?? 0;
		// A recycled Worker releases its in-memory transcript and closes its
		// SessionManager. Keep serving the last committed read model while the
		// old Worker is being torn down or revived (or after a failed recycle)
		// instead of dereferencing that terminal object.
		// The next state change still goes through commitStateChange and updates the
		// residency/generation fields monotonically.
		if (
			(workerResidency === "recycling" ||
				workerResidency === "reviving" ||
				workerResidency === "dormant" ||
				workerResidency === "failed") &&
			this.#committedSnapshot !== undefined
		) {
			return cloneSnapshot({
				...this.#committedSnapshot,
				requestStall: undefined,
				workerResidency,
				workerGeneration,
				stateVersion: this.stateVersion,
			});
		}
		const sessionManager = this.#runtime.sessionManager as SessionTitlePort | undefined;
		const sessionTitle = sessionManager?.getSessionName?.();
		const header = this.#runtime.sessionManager?.getHeader?.();
		const modes = this.#modeService.state();
		const plan = modes.plan;
		const goal = modes.goal;
		const vibe = modes.vibe;
		const loop = this.#loopService.state();
		const live = this.#liveService.state();
		const model = this.#runtime.services.models?.state();
		const taskModel = this.#runtime.services.models?.taskState();
		const activeMode =
			goal?.status === "active"
				? "goal"
				: plan?.status === "active" || plan?.status === "review"
					? "plan"
					: vibe?.enabled
						? "vibe"
						: modes.precise?.enabled
							? "precise"
							: "normal";
		const rootAgentId = this.#runtime.session.getAgentId() ?? "Main";
		const jobs = this.#runtime.services.jobs.list({ callerAgentId: rootAgentId, includeRecent: true });
		const jobAgents = jobs.length === 0 ? [] : this.#runtime.services.jobs.agentLinks(jobs, rootAgentId);
		const awaitingAsyncWork = this.#awaitingAsyncWork && this.#runtime.session.isRunActive;
		const runtimeIdentity = this.#runtimeIdentity();
		const retryActive =
			this.#retry !== undefined && this.#retrySessionId === this.#runtime.sessionManager.getSessionId();
		const lastTurn = this.#runtime.session.isStreaming ? undefined : this.#lastTurnTail();
		const lastTurnOutcome = lastTurn?.outcome;
		const lastTurnError = retryActive ? undefined : lastTurn?.error;
		const scheduled = this.#runtime.session.scheduledPrompts?.prompts ?? [];
		const sessionCapabilities = readSessionCapabilities(this.#runtime.session, this.#activePromptId);
		// The idle preview can start an access check. Its result may change the proposed method.
		const probe = this.#runtime.session.spotlightAccessProbe?.();
		if (probe && probe !== this.#watchedSpotlightProbe) {
			this.#watchedSpotlightProbe = probe;
			void probe
				.then(() => {
					if (!this.#disposed) this.#scheduleStateCommit();
				})
				.catch(() => {});
		}
		const snapshot: StudioOperatorStateSnapshot = {
			runtimeId: this.#runtime.runtimeId,
			runtimeEpoch: this.#runtime.runtimeEpoch,
			stateVersion: this.stateVersion,
			sessionId: this.#runtime.sessionId,
			...(header?.studioSessionKind === "chat"
				? { sessionKind: "chat", chatSystemPrompt: header.studioChatSystemPrompt ?? { mode: "default" } }
				: {}),
			...(this.#runtime.resumedFromSessionId ? { resumedFromSessionId: this.#runtime.resumedFromSessionId } : {}),
			...(header?.continuationOf ? { continuationOf: header.continuationOf } : {}),
			workerResidency,
			workerGeneration,
			...(sessionTitle === undefined ? {} : { sessionTitle }),
			...(sessionManager?.titleSource === undefined ? {} : { sessionTitleSource: sessionManager.titleSource }),
			isStreaming: this.#runtime.session.isStreaming,
			requestStall: requestStall(this.#runtime.session.requests?.live, rootAgentId),
			sessionCapabilities,
			isCompacting: this.#runtime.session.isCompacting,
			...(this.#hintJobs.size
				? {
						hintCompression: {
							skills: [...this.#hintJobs.values()].filter(kind => kind === "skills").length,
							mcp: [...this.#hintJobs.values()].filter(kind => kind === "mcp").length,
						},
					}
				: {}),
			compactionMode: StudioHandoffService.running(this.#runtime.session)
				? "handoff"
				: this.#runtime.session.isCompacting || this.#runtime.session.isBackgroundCompacting
					? "normal"
					: undefined,
			activeMode,
			approvalMode: this.#runtime.services.permissions?.state() ?? this.#approvalMode(),
			pause:
				this.#pauseService.state().paused && typeof this.#runtime.session.getAdvisorStatusOverview === "function"
					? { ...this.#pauseService.state(), ...pauseWorkStatus(this.#runtime.session) }
					: this.#pauseService.state(),
			// Service- and projector-owned members go in by reference: the literal
			// is local and `cloneSnapshot` below deep-copies it before it escapes,
			// so cloning them here only copied the same bytes twice per snapshot.
			...(this.#pendingInteraction === undefined ? {} : { pendingInteraction: this.#pendingInteraction }),
			...(loop === undefined ? {} : { loop }),
			modelCatalogRevision: this.#modelCatalogRevision,
			...(model === undefined ? {} : { model }),
			...(taskModel === undefined ? {} : { taskModel }),
			live,
			todoPlan: projectTodoPlan(this.#runtime.session.getTodoPhases?.()),
			pendingMessages: this.#runtime.session.queuedMessageCount,
			scheduledPromptsCount: scheduled.length,
			...(scheduled[0] ? { nextScheduledAt: scheduled[0].dueAt } : {}),
			waitingForApproval: sessionWaitingForApproval(this.#runtime.sessionManager),
			ptyInputWaits: readStudioPtyInputWaits(this.#runtime.session),
			activeCommandIds: [],
			agentsRevision: this.#agentsRevision,
			jobsRevision: this.#jobsRevision,
			agents: this.#runtime.services.agents.list({ includeTerminal: true, includePersisted: true }),
			jobs,
			...(jobAgents.length > 0 ? { jobAgents } : {}),
			...(awaitingAsyncWork ? { awaitingAsyncWork: true } : {}),
			// A running turn has nothing to resume, and reading the branch on every
			// streaming state change would walk the whole session per token flush.
			...(this.#runtime.session.isStreaming
				? {}
				: {
						...(lastTurnOutcome === undefined ? {} : { lastTurnOutcome }),
						...(lastTurnError === undefined ? {} : { lastTurnError }),
					}),
			...(runtimeIdentity === undefined ? {} : { runtimeIdentity }),
			telemetry: this.#telemetrySnapshot,
			...(this.#retry === undefined || this.#retrySessionId !== this.#runtime.sessionManager.getSessionId()
				? {}
				: { retry: { ...this.#retry } }),
			...(this.#runtime.services.settings === undefined
				? {}
				: {
						runtimeSettings: this.#runtime.services.settings.snapshot(),
						runtimeSettingsActivation: this.#runtime.services.settings.activation(),
					}),
			...(this.#runtime.session.compactionSpeculation === undefined
				? {}
				: { compactionSpeculation: this.#runtime.session.compactionSpeculation }),
		};
		if (plan !== undefined) {
			snapshot.plan = {
				status: plan.status,
				...(plan.planFilePath ? { planReference: plan.planFilePath } : {}),
				...(plan.status === "review" || plan.reviewHidden ? { reviewHidden: !!plan.reviewHidden } : {}),
				...(plan.body && plan.body.length > PLAN_BODY_MAX_CHARS
					? { bodyTruncated: true as const, bodyRef: this.#modeService.reviewDocument?.ref }
					: {}),
				...(plan.title ? { title: plan.title } : {}),
				...(plan.body ? { body: truncatePlanBody(plan.body) } : {}),
			};
		}
		if (goal !== undefined) {
			snapshot.goal = {
				status: goalStatus(goal.status),
				objective: goal.objective ?? "",
				tokenBudget: goal.tokenBudget,
				tokensUsed: goal.tokensUsed ?? 0,
			};
		}
		if (vibe !== undefined) snapshot.vibe = { enabled: vibe.enabled, workerAgentIds: vibe.workerAgentIds };
		const fastSupported = this.#runtime.session.isFastModeSupported?.();
		const fastEnabled = this.#runtime.session.isFastModeEnabled?.() === true;
		const fastActive = this.#runtime.session.isFastModeActive?.() === true;
		if (fastSupported !== undefined || fastEnabled || fastActive) {
			snapshot.fast = { enabled: fastEnabled, active: fastActive, supported: fastSupported };
		}
		const prewalk = this.#runtime.session.getPrewalkState?.();
		if (prewalk?.target) {
			snapshot.prewalk = {
				status: "armed",
				target: `${prewalk.target.provider}/${prewalk.target.id}`,
			};
		}
		return cloneSnapshot(snapshot);
	}

	response(requestId: string): StudioSnapshotResponse {
		return {
			type: "studio.snapshot",
			requestId,
			snapshot: this.snapshot(),
			commandManifestHash: this.#runtime.services.commands.manifestHash(),
			capabilityHash: stableImplementedManifestHash("capabilities"),
			lastEventSeq: this.lastEventSeq,
			messagesCursor: this.#transcript().headCursor(),
			terminalReceipts: structuredClone(this.#terminalReceipts),
		};
	}

	onEvent(listener: (event: StudioEventEnvelope) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	recordTerminalReceipt(receipt: StudioReceipt): void {
		if (receipt.status !== "completed" && receipt.status !== "failed" && receipt.status !== "rejected") return;
		// Resync only reconciles command state. The dispatcher owns exact replay, including editor attachments.
		const { result: _result, ...terminal } = receipt;
		this.#terminalReceipts.push(structuredClone(terminal));
		if (this.#terminalReceipts.length > 128) this.#terminalReceipts.shift();
	}

	setPendingInteraction(pending: StudioPendingInteraction | undefined): void {
		this.#pendingInteraction = pending === undefined ? undefined : structuredClone(pending);
		this.commitStateChange();
	}

	emitInteractionRequired(eventBody: StudioInteractionRequiredEvent): void {
		this.#emitEvent(eventBody);
	}

	emitInteractionResolved(eventBody: StudioInteractionResolvedEvent): void {
		this.#emitEvent(eventBody);
	}

	emitBtwChanged(snapshot: StudioBtwSnapshot): void {
		this.#emitEvent({ kind: "btw.changed", snapshot });
	}

	emitRuntimeQuiescing(): void {
		this.#emitEvent({ kind: "runtime.quiescing" });
	}

	emitRuntimeShutdownComplete(): void {
		this.#emitEvent({ kind: "runtime.shutdownComplete" });
	}

	#transcript(): StudioSessionTranscriptService {
		if (this.#runtime.services.transcript !== undefined) return this.#runtime.services.transcript;
		if (this.#ownedTranscript === undefined) {
			this.#ownedTranscript = new StudioSessionTranscriptService(() => ({
				runtimeEpoch: this.#runtime.runtimeEpoch,
				sessionId: this.#runtime.sessionId,
				sessionManager: this.#runtime.sessionManager,
			}));
		}
		return this.#ownedTranscript;
	}

	/**
	 * How the last turn on the active branch ended, read from the tail assistant
	 * message's `stopReason`. Live events cannot answer this: after a restart the
	 * only trace of an interrupted turn is the terminal record load recovery
	 * appended, and a restored conversation must still offer the operator a way
	 * to go on.
	 */
	#lastTurnTail(): { outcome: "completed" | "interrupted"; error: boolean } | undefined {
		const sessionManager = this.#runtime.sessionManager as
			| { getBranch?: () => SessionEntry[]; getEntries?: () => SessionEntry[] }
			| undefined;
		const entries = sessionManager?.getBranch?.() ?? sessionManager?.getEntries?.() ?? [];
		for (let index = entries.length - 1; index >= 0; index -= 1) {
			const entry = entries[index];
			if (entry?.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "assistant") return undefined;
			if (message.stopReason === "error") return { outcome: "interrupted", error: true };
			if (message.stopReason === "aborted") return { outcome: "interrupted", error: false };
			return { outcome: "completed", error: false };
		}
		return undefined;
	}

	#lastTurnOutcome(): "completed" | "interrupted" | undefined {
		return this.#lastTurnTail()?.outcome;
	}

	/** Current tail reading, for commands that must decide whether a turn is resumable. */
	get lastTurnOutcome(): "completed" | "interrupted" | undefined {
		return this.#lastTurnOutcome();
	}

	/**
	 * Builds that wrote this session plus the running one. The file's stamps are
	 * read once per session: entries this process appends carry the current
	 * identity, which is appended here already.
	 */
	#runtimeIdentity(): StudioRuntimeIdentitySnapshot | undefined {
		const sessionId = this.#runtime.sessionId;
		try {
			if (this.#identity?.sessionId !== sessionId) {
				const sessionManager = this.#runtime.sessionManager as { getEntries?: () => SessionEntry[] } | undefined;
				this.#identity = { sessionId, history: runtimeIdentityHistory(sessionManager?.getEntries?.() ?? []) };
			}
			// `current` is re-read: a source checkout's diff hash resolves after start.
			const current = currentRuntimeIdentity();
			const history = [...this.#identity.history];
			const last = history.at(-1);
			if (last === undefined || !sameRuntimeIdentity(last, current)) history.push(current);
			// Keep the newest builds; a session revived across many builds stays bounded.
			return { current: { ...current }, history: history.slice(-32).map(item => (item ? { ...item } : null)) };
		} catch (error) {
			logger.debug("Studio runtime identity unavailable", { error: String(error) });
			return undefined;
		}
	}

	/** Effective tool approval mode: runtime override layer first, then the persisted default. */
	#approvalMode(): "always-ask" | "always-ask-cached" | "write" | "yolo" {
		const settings = this.#runtime.session.settings;
		if (settings === undefined) return "yolo";
		const value = cfgToolsApprovalMode.get(settings);
		return value === "always-ask" || value === "always-ask-cached" || value === "write" || value === "yolo"
			? value
			: "yolo";
	}

	#emitConversation(event: ConversationRuntimeEvent): void {
		const isMain = event.sessionId === this.#runtime.sessionId;
		// Untagged user turns publish their reserved id before the journal write resolves.
		if (isMain && event.kind === "conversation.message.completed" && event.item.role === "user") {
			this.#activePromptId = event.messageId;
		} else if (
			isMain &&
			(event.kind === "conversation.turn.completed" || event.kind === "conversation.turn.aborted")
		) {
			this.#activePromptId = undefined;
		}
		const advances = isMain && conversationAdvancesStateVersion(event.kind);
		if (advances) {
			this.#stateVersion += 1;
			this.#committedSnapshot = this.snapshot();
			this.#committedKey = undefined;
		}
		this.#emitEvent(event);
		if (!isMain) return;
		if (event.kind === "conversation.compaction.completed") this.#scheduleTelemetry(true);
		else if (
			event.kind !== "conversation.message.completed" &&
			event.kind !== "conversation.turn.completed" &&
			event.kind !== "conversation.turn.aborted" &&
			event.kind !== "conversation.message.delta"
		)
			this.#scheduleTelemetry(false);
		// Native terminal events account usage and finish the trace before publishing.
		// Raw session deltas (including tool arguments) drive the lightweight 500ms
		// speed publication. Never rebuild context or walk history on the text hot path.
		if (advances && this.#committedSnapshot !== undefined) {
			// No clone here: `#emitEvent` copies the body into the envelope and
			// `#notify` copies again per listener, so neither a listener nor the
			// envelope can reach `#committedSnapshot`.
			this.#emitEvent({ kind: "state.changed", snapshot: this.#committedSnapshot });
		}
	}

	#collectGenerationSpeed(event: StudioAgentSessionEvent): void {
		if (this.#speedSession !== this.#runtime.session || this.#speedSessionId !== this.#runtime.sessionId) {
			this.#telemetrySnapshot = this.#telemetry();
		}
		const speed = this.#speedCollector();
		if (
			this.#speedBranch &&
			(event.type === "agent_end" || (event.type === "message_start" && event.message.role === "user"))
		) {
			// Persistence may follow message_end listeners; adopt durable ids before saving the trace.
			speed.reconcileEntryIds(this.#speedBranch);
		}
		const changed = speed.accept(event);
		if (event.type === "message_update") {
			const now = Date.now();
			if (now - this.#lastRateAt < 500) return;
			this.#lastRateAt = now;
			const rate = this.#runtime.session.tokenRate?.rate();
			if (!changed && rate == null) return;
			this.#telemetrySnapshot = {
				...this.#telemetrySnapshot,
				capturedAt: new Date(now).toISOString(),
				generationSpeed: speed.snapshot(),
				...(typeof rate === "number" && Number.isFinite(rate) && rate >= 0 ? { generationTps: rate } : {}),
			};
			if (this.#committedSnapshot) {
				this.#committedSnapshot = { ...this.#committedSnapshot, telemetry: this.#telemetrySnapshot };
				this.#committedKey = undefined;
			}
			this.#emitEvent({
				kind: "session.telemetry.changed",
				sessionId: this.#runtime.sessionId,
				telemetry: this.#telemetrySnapshot,
			});
		} else if (event.type === "message_end" || event.type === "agent_end") this.#scheduleTelemetry(true);
		else if (changed) this.#scheduleTelemetry(false);
	}

	#speedCollector(): StudioGenerationSpeedCollector {
		const sessionId = this.#runtime.sessionId;
		const session = this.#runtime.session;
		const branch = session.sessionManager?.getBranchView?.();
		if (!this.#generationSpeed || this.#speedSession !== session || this.#speedSessionId !== sessionId) {
			this.#speedSession = session;
			this.#speedSessionId = sessionId;
			this.#speedTokenizer = undefined;
			this.#generationSpeed = new StudioGenerationSpeedCollector(
				buildGenerationSpeedTelemetry(sessionId, session.messages, branch),
				text => {
					const model = session.model;
					if (!this.#speedTokenizer || this.#speedTokenizer.model !== model) {
						this.#speedTokenizer = { model, tokenizer: new Tokenizer(model) };
					}
					return this.#speedTokenizer.tokenizer.countTokens(text);
				},
				// Worker revival replaces the manager behind the same session slot and id.
				trace => session.sessionManager?.appendCustomEntry?.(GENERATION_SPEED_ENTRY, { sessionId, trace }),
			);
		} else if (branch !== this.#speedBranch) {
			// Normal appends grow the same read-only view; navigation/rebuild replaces it.
			this.#generationSpeed.reconcile(buildGenerationSpeedTelemetry(sessionId, session.messages, branch));
		}
		this.#speedBranch = branch;
		return this.#generationSpeed;
	}

	#telemetry(): StudioSessionTelemetry {
		try {
			return buildStudioSessionTelemetry({
				sessionId: this.#runtime.sessionId,
				session: this.#runtime.session,
				capturedAt: new Date().toISOString(),
				generationSpeed: this.#speedCollector().snapshot(),
			});
		} catch (error) {
			logger.debug("Studio telemetry unavailable while Worker is not live", { error: String(error) });
			return (
				this.#telemetrySnapshot ?? {
					sessionId: this.#runtime.sessionId,
					capturedAt: new Date().toISOString(),
					tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
					context: null,
					unavailableReason: "model_context_unknown",
				}
			);
		}
	}

	#scheduleTelemetry(immediate: boolean): void {
		if (immediate) {
			if (this.#telemetryTimer !== undefined) clearTimeout(this.#telemetryTimer);
			this.#telemetryTimer = undefined;
			void this.#emitTelemetry();
			return;
		}
		if (this.#telemetryTimer !== undefined) return;
		this.#telemetryTimer = setTimeout(() => {
			this.#telemetryTimer = undefined;
			void this.#emitTelemetry();
		}, 250);
	}

	/**
	 * Recompute telemetry now and push `session.telemetry.changed`. Context
	 * mutations that finish without a following conversation turn (manual
	 * /compact, /clear, handoff) emit no AgentSessionEvent on the vendor side,
	 * so the cached snapshot would keep serving pre-mutation numbers until the
	 * next turn's conversation event recomputes it.
	 */
	refreshTelemetry(): void {
		this.#scheduleTelemetry(true);
	}

	async #emitTelemetry(): Promise<void> {
		if (this.#telemetryInFlight) {
			this.#telemetryQueued = true;
			return;
		}
		this.#telemetryInFlight = true;
		try {
			const telemetry = this.#telemetry();
			const storedTelemetry = structuredClone(telemetry);
			this.#telemetrySnapshot = storedTelemetry;
			if (this.#committedSnapshot !== undefined) {
				this.#committedSnapshot = { ...this.#committedSnapshot, telemetry: storedTelemetry };
				this.#committedKey = undefined;
			}
			this.#emitEvent({ kind: "session.telemetry.changed", sessionId: this.#runtime.sessionId, telemetry });
		} finally {
			this.#telemetryInFlight = false;
			if (this.#telemetryQueued) {
				this.#telemetryQueued = false;
				this.#scheduleTelemetry(false);
			}
		}
	}

	#scheduleStateCommit(): void {
		if (this.#disposed || this.#stateCommitQueued || this.#stateCommitTimer !== undefined) return;
		const elapsed = Date.now() - this.#lastCoalescedCommitAt;
		if (elapsed >= 16) {
			this.#stateCommitQueued = true;
			queueMicrotask(() => {
				this.#stateCommitQueued = false;
				if (this.#disposed) return;
				this.commitStateChange();
			});
			return;
		}
		this.#stateCommitTimer = setTimeout(
			() => {
				this.#stateCommitTimer = undefined;
				if (this.#disposed) return;
				this.commitStateChange();
			},
			Math.max(1, 16 - elapsed),
		);
		this.#stateCommitTimer.unref?.();
	}

	#notify(event: StudioEventEnvelope): void {
		const listeners = [...this.#listeners];
		for (let index = 0; index < listeners.length; index += 1) {
			const listener = listeners[index]!;
			const delivered = index + 1 < listeners.length ? structuredClone(event) : event;
			try {
				listener(delivered);
			} catch (error) {
				logger.warn("Studio state projector listener failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	#emitEvent(eventBody: StudioEventEnvelope["event"]): void {
		this.#eventSeq += 1;
		if (this.#listeners.size === 0) return;
		const event: StudioEventEnvelope = {
			type: "studio.event",
			runtimeEpoch: this.#runtime.runtimeEpoch,
			eventSeq: this.#eventSeq,
			stateVersion: this.#stateVersion,
			occurredAt: new Date().toISOString(),
			event: Object.isFrozen(eventBody) ? eventBody : structuredClone(eventBody),
		};
		this.#notify(event);
	}

	dispose(): void {
		this.#disposed = true;
		if (this.#stateCommitTimer !== undefined) clearTimeout(this.#stateCommitTimer);
		this.#stateCommitTimer = undefined;
		this.#stateCommitQueued = false;
		this.#unsubscribeEvaluations?.();
		this.#unsubscribeTan?.();
		clearInterval(this.#pauseRefresh);
		if (this.#telemetryTimer !== undefined) clearTimeout(this.#telemetryTimer);
		this.#telemetryTimer = undefined;
		this.#unsubscribePause();
		this.#unsubscribeLoop();
		this.#unsubscribeLive();
		this.#unsubscribeModes();
		this.#unsubscribeModel();
		this.#unsubscribeHints();
		this.#unsubscribePeers();
		this.#unsubscribeTaskModel();
		this.#unsubscribeCatalog?.();
		this.#unsubscribeAgents();
		this.#unsubscribeJobs();
		this.#unsubscribeMemoryCredential();
		this.#unsubscribeCapabilities();
		this.#unsubscribeSessionTitle();
		this.#unsubscribeScheduledPrompts();
		this.#unsubscribeRequests();
		this.#unsubscribeSessionChange();
		this.#unsubscribeConversation();
		this.#unsubscribeWorker();
		this.#listeners.clear();
	}

	/**
	 * Bump stateVersion/eventSeq and emit a state.changed event when the
	 * observable snapshot actually differs from the last committed one.
	 * Returns false (and emits nothing) when no observable change occurred.
	 */
	commitStateChange(): boolean {
		if (this.#stateCommitTimer !== undefined) {
			clearTimeout(this.#stateCommitTimer);
			this.#stateCommitTimer = undefined;
		}
		this.#stateCommitQueued = false;
		this.#lastCoalescedCommitAt = Date.now();
		const snapshot = this.snapshot();
		const key = stateComparisonKey(snapshot);
		if (this.#committedSnapshot !== undefined) {
			this.#committedKey ??= stateComparisonKey(this.#committedSnapshot);
			if (key === this.#committedKey) return false;
		}
		this.#stateVersion += 1;
		snapshot.stateVersion = this.#stateVersion;
		this.#committedSnapshot = snapshot;
		this.#committedKey = key;
		// `#emitEvent` bumps eventSeq, stamps the envelope, and copies the body,
		// so the committed snapshot is never aliased into an emitted event.
		this.#emitEvent({ kind: "state.changed", snapshot });
		return true;
	}
}
