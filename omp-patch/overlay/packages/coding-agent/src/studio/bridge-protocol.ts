import type { InteractionOption, InteractionSearch } from "./generated/contracts/interactions";
import { SESSION_THINKING_SELECTORS } from "./generated/contracts/state";
import type { EvaluationOperation } from "./evaluation-protocol";
import type {
	SessionForkMode,
	SessionRewindExecuteInput,
	SessionRewindUndoInput,
} from "./generated/contracts/commands";
import { isEvaluationOperationKind, validateEvaluationOperation } from "./evaluation-validation";
import { validateChromeRelayHostOperation } from "./chrome-relay-host-protocol";
import { isArchiveQueryKind, validateArchiveQuery } from "./archive-protocol";
import {
	checkRewindOptions,
	isRuntimeViewKind,
	validateRuntimeViewOperation,
	type RuntimeViewOperation,
} from "./runtime-views-protocol";
import { isSelectiveCommitKind, validateSelectiveCommitOperation } from "./commit-protocol";
import { isModelServicesKind, type ModelServicesOperation } from "./model-services-protocol";
import type { SessionOwnerOperation } from "./session-owner-protocol";
import { isContextViewKind, type ContextViewOperation } from "./context-view-protocol";
import type { ImageContent } from "@oh-my-pi/pi-ai";
import { isWorkbenchOperationKind, validateWorkbenchOperation, type WorkbenchOperation } from "./workbench-protocol";
import { checkRichText, type StudioRichTextPart } from "./secrets-protocol";
import { isUpgradeOperationKind, validateUpgradeOperation, type UpgradeOperation } from "./runtime-upgrade-protocol";
import * as crypto from "node:crypto";
import { isAbsolute } from "node:path";
export * from "./bridge-capabilities";
import type { OperatorStateSnapshot, PlanState } from "./generated/contracts/state";
import type { GenerationSpeedTelemetry } from "./generated/contracts/telemetry";
import {
	CONVERSATION_LIMITS,
	type ConversationRuntimeEvent,
	type SessionTranscriptReadBlockInput,
	type TranscriptContentCursor,
	SESSION_TRANSCRIPT_READ_KIND,
} from "./conversation-protocol";
import type { StudioBtwSnapshot } from "./services/btw-service";
import type { StudioModelState } from "./services/model-control-service";
import {
	isStudioRuntimeSettingKey,
	isStudioRuntimeSettingValue,
	STUDIO_RUNTIME_SETTING_KEYS,
	type StudioRuntimeSettingKey,
	type StudioRuntimeSettingsActivation,
} from "./services/runtime-settings-service";

import { STUDIO_REPLY_LIMITS, type StudioReplyPart } from "./generated/contracts/protocol";
import { runtimeText } from "./locale";
import { StudioDomainError } from "./domain-error";

export * from "./conversation-protocol";

export const STUDIO_PROTOCOL_NAME = "omp-studio" as const;
export const STUDIO_PROTOCOL_VERSION = 1 as const;
export const DEFAULT_MAX_CONTROL_FRAME_BYTES = 1024 * 1024;
const LENGTH_PREFIX_BYTES = 4;

export interface StudioRetryState {
	attempt: number;
	maxAttempts: number;
	nextRetryAt: number;
	reason: "usage-limit" | "retry";
}

export interface StudioHelloRequest {
	type: "studio.hello";
	requestId: string;
	supportedProtocolVersions: number[];
	requiredProfile: "full-parity-v1";
	challenge: string;
}

export interface StudioHelloResponse {
	type: "studio.hello.result";
	requestId: string;
	selectedProtocolVersion: number;
	runtimeVersion: string;
	upstreamVersion: string;
	upstreamCommit: string;
	runtimeInstanceId: string;
	runtimeEpoch: number;
	capabilityManifest: {
		profile: "full-parity-v1" | "limited";
		generatedAt: string;
		hash: string;
		capabilities: Array<{
			id: string;
			grade: "stable" | "experimental" | "limited" | "unavailable";
			version: number;
			evidence: string;
			limitations?: string[];
		}>;
	};
	commandManifestHash: string;
	stateVersion: number;
	challengeProof: string;
}

export type StudioOperation =
	| SessionOwnerOperation
	| ContextViewOperation
	| RuntimeViewOperation
	| ModelServicesOperation
	| WorkbenchOperation
	| UpgradeOperation
	| EvaluationOperation
	| { kind: "runtime.snapshot"; timeTravelCapture?: boolean; replyParts?: true }
	| { kind: "runtime.settings.get"; keys?: StudioRuntimeSettingKey[]; checkHindsight?: boolean }
	| {
			kind: "runtime.settings.set";
			key: StudioRuntimeSettingKey;
			value: unknown;
			persist: boolean;
			providerId?: string;
	  }
	| { kind: "runtime.pause" }
	| { kind: "runtime.resume"; expectedPauseEpoch: number }
	| { kind: "runtime.shutdown"; drain: true }
	| { kind: "live.start"; deviceId?: string }
	| { kind: "live.stop" }
	| { kind: "queue.enqueue"; text: string }
	| {
			kind: "session.execute";
			sessionId: string;
			language: "bash" | "python";
			code: string;
			excludeFromContext: boolean;
	  }
	| { kind: "session.clearContext" }
	| { kind: "session.drop" }
	| { kind: "session.fork"; mode?: SessionForkMode; targetId?: string; studioTargetCwd?: string }
	| ({ kind: "session.rewind.execute" } & SessionRewindExecuteInput)
	| ({ kind: "session.rewind.undo" } & SessionRewindUndoInput)
	| { kind: "session.handoff"; customInstructions?: string }
	| { kind: "session.fast.set"; enabled: boolean }
	| { kind: "session.prewalk.arm"; target?: string }
	| { kind: "session.prewalk.disarm" }
	| { kind: "session.prewalk.restart" }
	| { kind: "session.model.set"; selector: string; thinking?: string }
	| { kind: "session.thinking.set"; level: string }
	| { kind: "session.taskModel.set"; selector: string | null }
	| { kind: "session.tree.get" }
	| ({ kind: "session.transcript.readBlock" } & SessionTranscriptReadBlockInput)
	| {
			kind: "session.transcript.read";
			contentCursor?: TranscriptContentCursor;
			cursor?: string;
			limit?: number;
	  }
	| {
			kind: "session.tree.navigate";
			targetId: string;
			summarize?: boolean;
			customInstructions?: string;
			reanswer?: unknown;
			exactLeaf?: boolean;
			restoreRoot?: boolean;
	  }
	| { kind: "turn.retry" }
	| { kind: "core.continue" }
	| {
			kind: "turn.submit";
			clientSubmissionId?: string;
			literal?: true;
			sessionId: string;
			text: string;
			images?: unknown[];
			richText?: readonly StudioRichTextPart[];
			mode?: "plan" | "goal" | "vibe" | "precise";
			setGoal?: true;
			model?: string;
			thinking?: string;
			manual?: boolean;
	  }
	| { kind: "core.prompt"; clientSubmissionId?: string; text: string; images?: unknown[] }
	| { kind: "core.steer"; clientSubmissionId?: string; text: string; images?: unknown[] }
	| { kind: "core.followUp"; text: string; images?: unknown[] }
	| { kind: "core.abort"; withdraw?: { sessionId: string; promptId: string } }
	| {
			kind: "loop.enable";
			prompt?: string;
			limit?: { turns?: number; minutes?: number; tokens?: number };
			condition?: { command: string; until: boolean };
	  }
	| { kind: "loop.pause" }
	| { kind: "loop.disable" }
	| { kind: "mode.plan.enter"; initialPrompt?: string }
	| { kind: "mode.plan.exit"; discardDraft?: boolean }
	| { kind: "mode.plan.review.open" }
	| { kind: "mode.plan.review.saveAndQuit"; path: string }
	| {
			kind: "mode.plan.review.respond";
			decision: "execute" | "compact" | "keep" | "approve" | "refine" | "dismiss";
			feedback?: string;
	  }
	| { kind: "mode.precise.enter"; initialPrompt?: string }
	| { kind: "mode.vibe.enter"; initialPrompt?: string }
	| { kind: "mode.precise.exit" }
	| { kind: "mode.vibe.exit" }
	| { kind: "goal.create"; objective: string; tokenBudget?: number }
	| { kind: "goal.replace"; objective: string; tokenBudget?: number }
	| { kind: "goal.show" }
	| { kind: "goal.setBudget"; tokenBudget?: number }
	| { kind: "goal.pause" }
	| { kind: "goal.resume" }
	| { kind: "goal.drop" }
	| { kind: "goal.guided.start"; initial?: string }
	| {
			kind: "btw.ask";
			question: string;
			working?: true;
			images?: ImageContent[];
			command?: { name: string; arguments: string };
	  }
	| { kind: "btw.abort"; ephemeralId: string }
	| { kind: "btw.branch"; branchToken: string }
	| { kind: "tan.start"; work: string; name?: string }
	| { kind: "omfg.generate"; complaint: string }
	| { kind: "omfg.amend"; candidateId: string; feedback: string }
	| { kind: "omfg.commit"; candidateId: string; scope: "project" | "user"; overwrite: boolean }
	| { kind: "agent.list"; includeTerminal?: boolean; includePersisted?: boolean }
	| { kind: "agent.get"; agentId: string }
	| {
			kind: "agent.spawn";
			definition: string;
			model?: string[];
			assignment?: string;
			steps?: string[];
			solutionSpace?: string;
			context?: string;
			async?: boolean;
			isolation?: string;
			effort?: string;
	  }
	| {
			kind: "agent.send";
			agentId: string;
			expectedGeneration: number;
			text: string;
			mode: "prompt" | "steer" | "followUp";
			richText?: readonly StudioRichTextPart[];
			images?: unknown[];
	  }
	| { kind: "agent.kill"; agentId: string; expectedGeneration: number }
	| { kind: "agent.revive"; agentId: string; expectedGeneration: number }
	| { kind: "agent.release"; agentId: string; expectedGeneration: number }
	| { kind: "agent.transcript.read"; agentId: string; cursor?: string; limit?: number }
	| {
			kind: "agent.conversation.read";
			agentId: string;
			cursor?: string;
			contentCursor?: TranscriptContentCursor;
			limit?: number;
	  }
	| { kind: "agent.subscribe"; level: "progress" | "events" }
	| { kind: "job.list"; ownerAgentId?: string; includeRecent?: boolean }
	| { kind: "job.get"; jobId: string }
	| { kind: "job.cancel"; jobId: string; expectedGeneration: number }
	| { kind: "job.subscribe" }
	| { kind: "operator.manifest.get" }
	| {
			kind: "operator.invoke";
			commandId: string;
			arguments?: unknown;
			prompt?: {
				sessionId: string;
				richText: readonly StudioRichTextPart[];
				images?: unknown[];
				streamingBehavior: "steer" | "followUp";
			};
	  }
	| { kind: "permissions.mode.set"; mode: "always-ask" | "always-ask-cached" | "write" | "yolo"; persist: boolean }
	| { kind: "tui.transfer"; commandId: string; interactionId?: string }
	| {
			kind: "interaction.respond";
			interactionId: string;
			commandId: string;
			leaseGeneration?: number;
			decision: "submit" | "cancel";
			value?: unknown;
	  };

export type StudioRemoteInteractionRequest =
	| {
			kind: "confirm";
			interactionId: string;
			commandId: string;
			title: string;
			message: string;
			destructive?: boolean;
	  }
	| {
			kind: "select";
			interactionId: string;
			commandId: string;
			title: string;
			options: InteractionOption[];
			search?: InteractionSearch;
			multiple?: boolean;
			initialIndex?: number;
			selectionMarker?: "radio" | "checkbox";
			checkedIndices?: readonly number[];
			markableCount?: number;
	  }
	| {
			kind: "input";
			interactionId: string;
			commandId: string;
			title: string;
			placeholder?: string;
			secret?: boolean;
			riskAcknowledgement?: boolean;
	  }
	| {
			kind: "editor";
			interactionId: string;
			commandId: string;
			title: string;
			content?: string;
			language?: string;
			promptStyle?: boolean;
	  }
	| {
			kind: "approval";
			interactionId: string;
			commandId: string;
			title: string;
			approvalType: string;
			details: unknown;
			/** Label of the "approve for this session" choice, when offered. */
			session?: string;
			/** Remembered-approval choices of an `always-ask-cached` prompt. */
			grants?: ReadonlyArray<{ scope: "folder" | "target"; label: string; alwaysLabel: string }>;
	  }
	| {
			kind: "ask";
			acceptImages?: boolean;
			interactionId: string;
			commandId: string;
			title: string;
			questions: StudioAskQuestion[];
	  }
	| {
			kind: "form";
			declinable?: boolean;
			interactionId: string;
			commandId: string;
			title: string;
			summary: string;
			fieldCount: number;
			sectionCount: number;
			timeoutMs?: number;
	  };

export type StudioAskOption = {
	id: string;
	label: string;
	description?: string;
	preview?: string;
};

export type StudioAskQuestion = {
	id: string;
	question: string;
	header?: string;
	options: StudioAskOption[];
	multiple?: boolean;
	recommended?: number;
};

export interface StudioInteractionRequiredEvent {
	kind: "interaction.required";
	request: StudioRemoteInteractionRequest;
	owner: "gui" | "tui";
	leaseGeneration: number;
}

export interface StudioInteractionResolvedEvent {
	kind: "interaction.resolved";
	interactionId: string;
	commandId: string;
	leaseGeneration: number;
	outcome: "submitted" | "cancelled" | "aborted" | "expired";
	resolutionSource?: "extension";
	toolCallId?: string;
	parentToolCallId?: string;
	toolName?: string;
	approved?: boolean;
}

export interface StudioRequest {
	type: "studio.request";
	requestId: string;
	runtimeEpoch: number;
	expectedStateVersion?: number;
	idempotencyKey?: string;
	operation: StudioOperation;
}

export interface StudioProtocolError {
	code:
		| "CAPABILITY_UNAVAILABLE"
		| "RUNTIME_EPOCH_STALE"
		| "STATE_VERSION_CONFLICT"
		| "REWIND_CONFLICT"
		| "CURSOR_STALE"
		| "COMMAND_UNKNOWN"
		| "COMMAND_BLOCKED"
		| "INTERACTION_REQUIRED"
		| "INTERACTION_STALE"
		| "NOT_OWNER"
		| "INVALID_ARGUMENT"
		| "BUSY_STREAMING"
		| "BUSY_COMPACTING"
		| "MODE_CONFLICT"
		| "AGENT_GENERATION_CONFLICT"
		| "JOB_GENERATION_CONFLICT"
		| "TERMINAL_REQUIRED"
		| "OUTCOME_UNKNOWN"
		| "INTERNAL_ERROR";
	message: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

export interface StudioReceipt<TResult = unknown> {
	type: "studio.receipt";
	requestId: string;
	commandId?: string;
	runtimeEpoch: number;
	stateVersion: number;
	status: "accepted" | "completed" | "rejected" | "failed" | "outcome_unknown";
	result?: TResult;
	error?: StudioProtocolError;
}

export interface StudioEventEnvelope {
	type: "studio.event";
	runtimeEpoch: number;
	eventSeq: number;
	stateVersion: number;
	occurredAt: string;
	event:
		| { kind: "state.changed"; snapshot: StudioOperatorStateSnapshot }
		| { kind: "runtime.quiescing" }
		| { kind: "runtime.shutdownComplete" }
		| StudioInteractionRequiredEvent
		| StudioInteractionResolvedEvent
		| { kind: "tan.changed"; sessionId?: string; tan: import("./generated/contracts/tan").TanSessionView }
		| { kind: "btw.changed"; snapshot: StudioBtwSnapshot }
		| { kind: "evaluation.changed"; id: string; revision: number }
		| { kind: "session.telemetry.changed"; sessionId: string; telemetry: StudioSessionTelemetry }
		| ConversationRuntimeEvent;
}

export interface StudioSessionTelemetry {
	copilotCredits?: import("./generated/contracts/telemetry").SessionCopilotCredits;
	offTranscript?: Array<{ kind: "title" | "jobCaption" | "judge" | "cacheWarming"; requests: number; tokens: number }>;
	decisionModels?: Array<{ purpose: string; provider: string; model: string; requests: number; tokens: number }>;
	treeCost?: number;
	budget?: { warnCost: number | null; maxCost: number | null; limitReached: boolean };
	editRejections?: Record<string, number>;
	advisorCost?: number;
	generationTps?: number;
	generationSpeed?: GenerationSpeedTelemetry;
	requestedModel?: string;
	servedModel?: string;
	sessionId: string;
	capturedAt: string;
	tokens: {
		input: number;
		output: number;
		reasoning: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
		cost: number;
	};
	lastCompletedTurn?: {
		input: number;
		output: number;
		reasoning: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
		cost: number;
		completedAt: string;
		contextTokens?: number;
		contextTokensSource?: "server" | "estimate";
		server?: { webSearch?: number; webFetch?: number };
		/** Provider request wall time in milliseconds; absent when unmeasured. */
		durationMs?: number;
		/** Output tokens per second over `durationMs`; absent when underivable. */
		tps?: number;
	};
	context: {
		contextTokensSource?: "server" | "estimate";
		serverContextTokens?: number;
		toolSchemasInContext?: boolean;
		instructionFilesTokens?: number;
		contextWindow: number;
		usedTokens: number;
		percent: number;
		anchored: boolean;
		systemPromptTokens: number;
		systemContextTokens: number;
		systemToolsTokens: number;
		skillsTokens: number;
		messagesTokens: number;
	} | null;
	unavailableReason?: "runtime_not_ready" | "model_context_unknown" | "probe_dynamic_context_disabled";
}

/** Full recoverable pending interaction carried by the snapshot. */
export interface StudioPendingInteraction {
	request: StudioRemoteInteractionRequest;
	owner: "gui" | "tui";
	leaseGeneration: number;
}

/** Upstream `RuntimeIdentity`: the omp build that wrote session entries. */
export interface StudioRuntimeIdentity {
	version: string;
	commit?: string;
	branch?: string;
	diff?: string;
	label?: string;
}

export interface StudioRuntimeIdentitySnapshot {
	current: StudioRuntimeIdentity;
	/** Builds in file order, consecutive repeats collapsed; `null` = entries written without a stamp. */
	history: Array<StudioRuntimeIdentity | null>;
}

export interface StudioOperatorStateSnapshot extends Pick<
	OperatorStateSnapshot,
	"scheduledPromptsCount" | "nextScheduledAt" | "sessionCapabilities" | "requestStall"
> {
	continuationOf?: string;
	resumedFromSessionId?: string;
	runtimeId: string;
	runtimeEpoch: number;
	stateVersion: number;
	sessionId: string;
	/** Runtime stays connected while the main AgentSession Worker sleeps/revives. */
	workerResidency?: "active" | "sleeping" | "recycling" | "reviving" | "dormant" | "failed";
	workerGeneration?: number;
	/** Optional semantic projection of the native SessionManager title state. */
	sessionTitle?: string;
	sessionTitleSource?: "user" | "auto";
	isStreaming: boolean;
	isCompacting: boolean;
	compactionMode?: "normal" | "handoff";
	hintCompression?: { skills: number; mcp: number };
	activeMode: "normal" | "plan" | "goal" | "vibe" | "precise";
	approvalMode: "always-ask" | "always-ask-cached" | "write" | "yolo";
	plan?: PlanState;
	todoPlan?: import("./services/agent-hub-service").StudioAgentSnapshot["todoPlan"];
	goal?: {
		status: "off" | "active" | "paused" | "complete";
		objective?: string;
		tokenBudget?: number;
		tokensUsed?: number;
	};
	vibe?: { enabled: boolean; workerAgentIds: string[] };
	loop?: {
		status: "waiting" | "running" | "paused";
		prompt?: string;
		iterations?: number;
		condition?: { command: string; until: boolean };
		evaluatingCondition?: boolean;
	};
	fast?: { enabled: boolean; active?: boolean; supported?: boolean };
	prewalk?: { status: "off" | "armed" | "active"; target?: string };
	modelCatalogRevision?: number;
	/** Active session model; absent before the first model resolves. */
	model?: StudioModelState;
	/** Session-scoped Task subagent model override; absent while inheriting. */
	taskModel?: StudioModelState;
	pause?: {
		paused: boolean;
		pauseEpoch?: number;
		pausedAt?: string;
		unsettledTurns?: number;
		unfinishedJobs?: number;
	};
	live?: { status: "off" | "connecting" | "active" | "stopping" | "failed"; deviceId?: string };
	pendingInteraction?: StudioPendingInteraction;
	pendingMessages: number;
	activeCommandIds: string[];
	agentsRevision: number;
	jobsRevision: number;
	agents: unknown[];
	jobs: unknown[];
	/** Lineage of the agents that own `jobs`, for building the job tree. */
	jobAgents?: Array<{ id: string; parentId?: string }>;
	/**
	 * The last run ended non-terminally and only a background-job result can
	 * resume it (upstream `agent_end.awaitingAsyncWork`). Cleared when a run
	 * starts, the run settles terminally, or no job is left running.
	 */
	awaitingAsyncWork?: boolean;
	ptyInputWaits?: Array<{
		/** The observing session, which may own a descendant's job. */
		sessionId: string;
		sourceSessionId?: string;
		ownerAgentId?: string;
		jobId?: string;
		jobGeneration?: number;
		toolCallId: string;
		command: string;
		pid?: number;
		waiting: boolean;
		notify: boolean;
	}>;
	waitingForApproval?: boolean;
	/**
	 * How the last turn on the active branch ended, from the tail assistant
	 * message's `stopReason`: `interrupted` covers an operator abort, a provider
	 * error, and the record load recovery appends after a process exit.
	 */
	lastTurnOutcome?: "completed" | "interrupted";
	/** True when the last turn on the active branch stopped due to an API/provider error. */
	lastTurnError?: boolean;
	/** omp builds that wrote this session, oldest first, ending with the running one. */
	runtimeIdentity?: StudioRuntimeIdentitySnapshot;
	telemetry?: StudioSessionTelemetry;
	runtimeSettings?: Record<StudioRuntimeSettingKey, unknown>;
	runtimeSettingsActivation?: StudioRuntimeSettingsActivation;
	retry?: StudioRetryState;
	compactionSpeculation?: "idle" | "running" | "armed";
}

export interface StudioSnapshotResponse {
	type: "studio.snapshot";
	requestId: string;
	snapshot: StudioOperatorStateSnapshot;
	commandManifestHash: string;
	capabilityHash: string;
	lastEventSeq: number;
	/**
	 * Head-cursor hint for the active-branch transcript at snapshot time.
	 * It does not carry message bodies. Tamper → INVALID_ARGUMENT;
	 * wrong session/branch/epoch → CURSOR_STALE.
	 */
	messagesCursor?: string;
	terminalReceipts: StudioReceipt[];
}

export interface DecodedStudioFrame {
	header: {
		protocol: typeof STUDIO_PROTOCOL_NAME;
		version: typeof STUDIO_PROTOCOL_VERSION;
		frameId: string;
		runtimeEpoch: number;
		bodyLength: number;
	};
	body: unknown;
}

export class StudioFrameError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StudioFrameError";
	}
}

function record(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		throw new StudioFrameError("Expected object");
	return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
	const allowedSet = new Set(allowed);
	if (Object.keys(value).some(key => !allowedSet.has(key))) throw new StudioFrameError("Unknown field");
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function validAgentId(value: unknown): value is string {
	return nonEmptyString(value) && value.length <= 512;
}

function assertJsonValue(value: unknown, seen = new Set<object>()): void {
	if (value === null || typeof value === "string" || typeof value === "boolean") return;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new StudioFrameError("Invalid JSON number");
		return;
	}
	if (typeof value !== "object") throw new StudioFrameError("Invalid JSON value");
	if (seen.has(value)) throw new StudioFrameError("Cyclic JSON value");
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			for (const item of value) assertJsonValue(item, seen);
			return;
		}
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) throw new StudioFrameError("Invalid JSON object");
		for (const item of Object.values(value as Record<string, unknown>)) assertJsonValue(item, seen);
	} finally {
		seen.delete(value);
	}
}

/**
 * Session-level thinking selectors accepted over the Bridge. `auto` is a
 * session-only mode; `inherit` is excluded because it resolves back to the
 * provider default instead of expressing an operator selection.
 */
const STUDIO_THINKING_LEVELS = new Set<string>(SESSION_THINKING_SELECTORS);

export function parseStudioHelloRequest(value: unknown): StudioHelloRequest {
	const input = record(value);
	exactKeys(input, ["type", "requestId", "supportedProtocolVersions", "requiredProfile", "challenge"]);
	if (
		input.type !== "studio.hello" ||
		!nonEmptyString(input.requestId) ||
		!nonEmptyString(input.challenge) ||
		input.requiredProfile !== "full-parity-v1" ||
		!Array.isArray(input.supportedProtocolVersions) ||
		input.supportedProtocolVersions.length === 0 ||
		input.supportedProtocolVersions.some(version => !Number.isSafeInteger(version) || version <= 0) ||
		new Set(input.supportedProtocolVersions).size !== input.supportedProtocolVersions.length
	) {
		throw new StudioFrameError("Invalid Studio hello request");
	}
	return input as unknown as StudioHelloRequest;
}

export function parseStudioRequest(value: unknown): StudioRequest {
	const input = record(value);
	exactKeys(input, ["type", "requestId", "runtimeEpoch", "expectedStateVersion", "idempotencyKey", "operation"]);
	let operation = record(input.operation);
	if (
		input.type !== "studio.request" ||
		!nonEmptyString(input.requestId) ||
		!Number.isSafeInteger(input.runtimeEpoch) ||
		(input.runtimeEpoch as number) <= 0 ||
		(input.expectedStateVersion !== undefined &&
			(!Number.isSafeInteger(input.expectedStateVersion) || (input.expectedStateVersion as number) < 0)) ||
		(input.idempotencyKey !== undefined && !nonEmptyString(input.idempotencyKey)) ||
		!nonEmptyString(operation.kind)
	) {
		throw new StudioFrameError("Invalid Studio request");
	}
	if (operation.kind === "session.owner.update") return input as unknown as StudioRequest;
	if (isSelectiveCommitKind(operation.kind)) {
		try {
			validateSelectiveCommitOperation(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid selective commit operation");
		}
		return input as unknown as StudioRequest;
	}
	if (isArchiveQueryKind(operation.kind)) {
		try {
			validateArchiveQuery(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid Archive query");
		}
		return input as unknown as StudioRequest;
	}
	if (operation.kind === "browser.relayHost.status") {
		try {
			validateChromeRelayHostOperation(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid Chrome relay host operation");
		}
	}
	if (isRuntimeViewKind(operation.kind)) {
		try {
			validateRuntimeViewOperation(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid Runtime view operation");
		}
		if (operation.kind !== "runtime.views.workbenchRead") return input as unknown as StudioRequest;
		// Reuse exactly the same input checks as legacy commands, without dispatching a command.
		operation = record(operation.read);
		if (!nonEmptyString(operation.kind)) throw new StudioFrameError("Missing workbench read kind");
	}
	if (isModelServicesKind(operation.kind)) return input as unknown as StudioRequest;
	if (isContextViewKind(operation.kind)) return input as unknown as StudioRequest;
	if (isEvaluationOperationKind(operation.kind)) {
		try {
			validateEvaluationOperation(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid evaluation operation");
		}
		return input as unknown as StudioRequest;
	}
	if (
		"clientSubmissionId" in operation &&
		operation.clientSubmissionId !== undefined &&
		(typeof operation.clientSubmissionId !== "string" ||
			!/^[a-zA-Z0-9:_-]{1,128}$/.test(operation.clientSubmissionId))
	)
		throw new StudioFrameError("Invalid client submission identity");
	if (typeof operation.kind === "string" && isWorkbenchOperationKind(operation.kind)) {
		try {
			validateWorkbenchOperation(operation);
		} catch (error) {
			if (error instanceof StudioDomainError) throw error;
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid Runtime operation");
		}
		return input as unknown as StudioRequest;
	}
	if (typeof operation.kind === "string" && isUpgradeOperationKind(operation.kind)) {
		try {
			validateUpgradeOperation(operation);
		} catch (error) {
			throw new StudioFrameError(error instanceof Error ? error.message : "Invalid Runtime operation");
		}
		return input as unknown as StudioRequest;
	}
	switch (operation.kind) {
		case "runtime.snapshot":
			exactKeys(operation, ["kind", "timeTravelCapture", "replyParts"]);
			if (operation.replyParts !== undefined && operation.replyParts !== true)
				throw new StudioFrameError("Invalid reply mode");
			break;
		case "runtime.pause":
			exactKeys(operation, ["kind"]);
			break;
		case "runtime.settings.get":
			exactKeys(operation, ["kind", "keys", "checkHindsight"]);
			if (operation.checkHindsight !== undefined && typeof operation.checkHindsight !== "boolean")
				throw new StudioFrameError("Invalid Hindsight check flag");
			if (operation.keys !== undefined) {
				if (
					!Array.isArray(operation.keys) ||
					operation.keys.length === 0 ||
					operation.keys.length > STUDIO_RUNTIME_SETTING_KEYS.length ||
					operation.keys.some(key => !isStudioRuntimeSettingKey(key)) ||
					new Set(operation.keys).size !== operation.keys.length
				) {
					throw new StudioFrameError("Invalid Runtime settings selection");
				}
			}
			break;
		case "runtime.settings.set":
			exactKeys(operation, ["kind", "key", "value", "persist", "providerId"]);
			if (
				operation.providerId !== undefined &&
				(operation.key !== "providers.maxInFlightRequests" ||
					typeof operation.providerId !== "string" ||
					!operation.providerId.trim() ||
					Object.keys(record(operation.value)).some(key => key !== operation.providerId))
			) {
				throw new StudioFrameError("Invalid provider limit selection");
			}
			if (
				!isStudioRuntimeSettingKey(operation.key) ||
				!isStudioRuntimeSettingValue(operation.key, operation.value) ||
				typeof operation.persist !== "boolean"
			) {
				throw new StudioFrameError("Invalid Runtime setting");
			}
			break;
		case "runtime.resume":
			exactKeys(operation, ["kind", "expectedPauseEpoch"]);
			if (!Number.isSafeInteger(operation.expectedPauseEpoch) || (operation.expectedPauseEpoch as number) < 0) {
				throw new StudioFrameError("Invalid pause epoch");
			}
			break;
		case "runtime.shutdown":
			exactKeys(operation, ["kind", "drain"]);
			if (operation.drain !== true) throw new StudioFrameError("Runtime shutdown must drain");
			break;
		case "live.start":
			exactKeys(operation, ["kind", "deviceId"]);
			if (operation.deviceId !== undefined && !nonEmptyString(operation.deviceId)) {
				throw new StudioFrameError("Invalid Live device id");
			}
			break;
		case "live.stop":
			exactKeys(operation, ["kind"]);
			break;
		case "queue.enqueue":
			exactKeys(operation, ["kind", "text"]);
			if (!nonEmptyString(operation.text)) throw new StudioFrameError("Invalid queue text");
			break;
		case "core.abort": {
			exactKeys(operation, ["kind", "withdraw"]);
			if (operation.withdraw !== undefined) {
				const withdraw = record(operation.withdraw);
				if (!nonEmptyString(withdraw.sessionId) || !nonEmptyString(withdraw.promptId))
					throw new StudioFrameError("Invalid prompt withdrawal target");
			}
			break;
		}
		case "session.clearContext":
		case "session.drop":
		case "session.tree.get":
		case "turn.retry":
		case "core.continue":
		case "loop.pause":
		case "loop.disable":
		case "mode.plan.review.open":
		case "mode.precise.exit":
		case "mode.vibe.exit":
		case "goal.show":
		case "goal.pause":
		case "goal.resume":
		case "goal.drop":
		case "operator.manifest.get":
			exactKeys(operation, ["kind"]);
			break;
		case "mode.plan.review.saveAndQuit":
			exactKeys(operation, ["kind", "path"]);
			if (
				!nonEmptyString(operation.path) ||
				operation.path !== operation.path.trim() ||
				operation.path.length > 1024 ||
				operation.path.includes("\0") ||
				(operation.path.startsWith('"') && operation.path.endsWith('"')) ||
				(operation.path.startsWith("'") && operation.path.endsWith("'")) ||
				operation.path.replaceAll("\\", "/").startsWith("/") ||
				operation.path.replaceAll("\\", "/").startsWith("~") ||
				/^[A-Za-z]:/.test(operation.path) ||
				operation.path.replaceAll("\\", "/").endsWith("/") ||
				operation.path
					.replaceAll("\\", "/")
					.split("/")
					.some(segment => segment === ".." || segment.includes(":")) ||
				operation.path
					.replaceAll("\\", "/")
					.split("/")
					.every(segment => segment.length === 0 || segment === ".")
			) {
				throw new StudioFrameError("Invalid Plan save path");
			}
			break;
		case "session.handoff":
			exactKeys(operation, ["kind", "customInstructions"]);
			if (operation.customInstructions !== undefined && !nonEmptyString(operation.customInstructions)) {
				throw new StudioFrameError("Invalid handoff instructions");
			}
			break;
		case "session.fast.set":
			exactKeys(operation, ["kind", "enabled"]);
			if (typeof operation.enabled !== "boolean") throw new StudioFrameError("Invalid fast mode flag");
			break;
		case "session.prewalk.arm":
			exactKeys(operation, ["kind", "target"]);
			if (operation.target !== undefined && !nonEmptyString(operation.target)) {
				throw new StudioFrameError("Invalid prewalk target");
			}
			break;
		case "session.prewalk.disarm":
		case "session.prewalk.restart":
			exactKeys(operation, ["kind"]);
			break;
		case "session.model.set":
			exactKeys(operation, ["kind", "selector", "thinking"]);
			if (!nonEmptyString(operation.selector)) throw new StudioFrameError("Invalid model selector");
			if (operation.thinking !== undefined && !STUDIO_THINKING_LEVELS.has(operation.thinking as string)) {
				throw new StudioFrameError("Invalid thinking level");
			}
			break;
		case "session.thinking.set":
			exactKeys(operation, ["kind", "level"]);
			if (!STUDIO_THINKING_LEVELS.has(operation.level as string)) {
				throw new StudioFrameError("Invalid thinking level");
			}
			break;
		case "session.taskModel.set":
			exactKeys(operation, ["kind", "selector"]);
			if (operation.selector !== null && !nonEmptyString(operation.selector)) {
				throw new StudioFrameError("Invalid task model selector");
			}
			break;
		case "mode.plan.enter":
		case "mode.precise.enter":
		case "mode.vibe.enter":
			exactKeys(operation, ["kind", "initialPrompt"]);
			if (operation.initialPrompt !== undefined && !nonEmptyString(operation.initialPrompt)) {
				throw new StudioFrameError("Invalid mode prompt");
			}
			break;
		case "mode.plan.exit":
			exactKeys(operation, ["kind", "discardDraft"]);
			if (operation.discardDraft !== undefined && typeof operation.discardDraft !== "boolean") {
				throw new StudioFrameError("Invalid plan exit option");
			}
			break;
		case "mode.plan.review.respond":
			exactKeys(operation, ["kind", "decision", "feedback"]);
			if (
				!new Set(["execute", "compact", "keep", "approve", "refine", "dismiss"]).has(operation.decision as string)
			) {
				throw new StudioFrameError("Invalid plan review decision");
			}
			if (operation.feedback !== undefined && !nonEmptyString(operation.feedback)) {
				throw new StudioFrameError("Invalid plan review feedback");
			}
			break;
		case "goal.create":
		case "goal.replace":
			exactKeys(operation, ["kind", "objective", "tokenBudget"]);
			if (!nonEmptyString(operation.objective)) throw new StudioFrameError("Invalid goal objective");
			if (
				operation.tokenBudget !== undefined &&
				(!Number.isSafeInteger(operation.tokenBudget) || (operation.tokenBudget as number) <= 0)
			) {
				throw new StudioFrameError("Invalid goal token budget");
			}
			break;
		case "goal.setBudget":
			exactKeys(operation, ["kind", "tokenBudget"]);
			if (
				operation.tokenBudget !== undefined &&
				(!Number.isSafeInteger(operation.tokenBudget) || (operation.tokenBudget as number) <= 0)
			) {
				throw new StudioFrameError("Invalid goal token budget");
			}
			break;
		case "goal.guided.start":
			exactKeys(operation, ["kind", "initial"]);
			if (operation.initial !== undefined && !nonEmptyString(operation.initial)) {
				throw new StudioFrameError("Invalid guided goal input");
			}
			break;
		case "btw.ask":
			exactKeys(operation, ["kind", "question", "images", "command", "working"]);
			if (operation.working !== undefined && (operation.working !== true || operation.command !== undefined))
				throw new StudioFrameError("Invalid Aside question");
			if (!nonEmptyString(operation.question)) throw new StudioFrameError("Invalid BTW question");
			break;
		case "btw.abort":
			exactKeys(operation, ["kind", "ephemeralId"]);
			if (!nonEmptyString(operation.ephemeralId)) throw new StudioFrameError("Invalid BTW interaction id");
			break;
		case "btw.branch":
			exactKeys(operation, ["kind", "branchToken"]);
			if (!nonEmptyString(operation.branchToken)) throw new StudioFrameError("Invalid BTW branch token");
			break;
		case "session.execute":
			if (
				!nonEmptyString(operation.sessionId) ||
				(operation.language !== "bash" && operation.language !== "python") ||
				!nonEmptyString(operation.code) ||
				typeof operation.excludeFromContext !== "boolean"
			)
				throw new StudioFrameError("Invalid session execution");
			break;
		case "tan.start":
			exactKeys(operation, ["kind", "work", "name"]);
			if (!nonEmptyString(operation.work)) throw new StudioFrameError("Invalid TAN work request");
			if (operation.name !== undefined && (!nonEmptyString(operation.name) || operation.name.length > 256))
				throw new StudioFrameError("Invalid TAN name");
			break;
		case "omfg.generate":
			exactKeys(operation, ["kind", "complaint"]);
			if (!nonEmptyString(operation.complaint)) throw new StudioFrameError("Invalid OMFG complaint");
			break;
		case "omfg.amend":
			exactKeys(operation, ["kind", "candidateId", "feedback"]);
			if (!nonEmptyString(operation.candidateId) || !nonEmptyString(operation.feedback)) {
				throw new StudioFrameError("Invalid OMFG amendment");
			}
			break;
		case "omfg.commit":
			exactKeys(operation, ["kind", "candidateId", "scope", "overwrite"]);
			if (
				!nonEmptyString(operation.candidateId) ||
				(operation.scope !== "project" && operation.scope !== "user") ||
				typeof operation.overwrite !== "boolean"
			) {
				throw new StudioFrameError("Invalid OMFG commit");
			}
			break;
		case "agent.list":
			exactKeys(operation, ["kind", "includeTerminal", "includePersisted"]);
			if (operation.includeTerminal !== undefined && typeof operation.includeTerminal !== "boolean") {
				throw new StudioFrameError("Invalid agent list option");
			}
			if (operation.includePersisted !== undefined && typeof operation.includePersisted !== "boolean") {
				throw new StudioFrameError("Invalid agent list option");
			}
			break;
		case "agent.get":
			exactKeys(operation, ["kind", "agentId"]);
			if (!validAgentId(operation.agentId)) throw new StudioFrameError("Invalid agent id");
			break;
		case "agent.spawn":
			exactKeys(operation, [
				"kind",
				"definition",
				"assignment",
				"steps",
				"context",
				"async",
				"isolation",
				"effort",
				"model",
				"solutionSpace",
			]);
			if (
				operation.model !== undefined &&
				(!Array.isArray(operation.model) ||
					operation.model.length !== 1 ||
					operation.model.some(
						value =>
							typeof value !== "string" ||
							!value.trim() ||
							value.length > 1024 ||
							/[\u0000-\u001f]/u.test(value),
					))
			)
				throw new StudioFrameError("Invalid per-spawn model chain");
			if (
				operation.solutionSpace !== undefined &&
				(!nonEmptyString(operation.solutionSpace) ||
					!operation.solutionSpace.trim() ||
					operation.solutionSpace.length > 65536)
			)
				throw new StudioFrameError("Invalid solution space");
			if (
				!nonEmptyString(operation.definition) ||
				!operation.definition.trim() ||
				operation.definition.trim().length > 256 ||
				(operation.assignment !== undefined &&
					(!nonEmptyString(operation.assignment) || operation.assignment.length > 65536))
			) {
				throw new StudioFrameError("Invalid agent spawn request");
			}
			if (
				!!(typeof operation.assignment === "string" && operation.assignment.trim()) ===
				(operation.steps !== undefined)
			)
				throw new StudioFrameError("Provide inline instructions or ordered steps");
			if (
				operation.steps !== undefined &&
				(!Array.isArray(operation.steps) ||
					operation.steps.length === 0 ||
					operation.steps.some(step => typeof step !== "string" || !step.trim()) ||
					operation.steps.reduce((size, step) => size + step.length, 0) > 65536)
			) {
				throw new StudioFrameError("Task steps must contain non-empty instructions within 64 KiB");
			}
			if (
				operation.context !== undefined &&
				(!nonEmptyString(operation.context) || !operation.context.trim() || operation.context.length > 65536)
			) {
				throw new StudioFrameError("Invalid agent context");
			}
			if (operation.async !== undefined && typeof operation.async !== "boolean") {
				throw new StudioFrameError("Invalid agent async option");
			}
			if (operation.isolation !== undefined && operation.isolation !== "patch" && operation.isolation !== "branch") {
				throw new StudioFrameError("Invalid agent isolation");
			}
			if (
				operation.effort !== undefined &&
				operation.effort !== "lo" &&
				operation.effort !== "med" &&
				operation.effort !== "hi"
			) {
				throw new StudioFrameError("Invalid agent effort");
			}
			break;
		case "agent.send": {
			exactKeys(operation, ["kind", "agentId", "expectedGeneration", "text", "mode", "richText", "images"]);
			const hasRichText = Array.isArray(operation.richText) && operation.richText.length > 0;
			if (
				!validAgentId(operation.agentId) ||
				!Number.isSafeInteger(operation.expectedGeneration) ||
				(operation.expectedGeneration as number) < 1 ||
				typeof operation.text !== "string" ||
				(!hasRichText && !operation.text.trim()) ||
				operation.text.trim().length > 65536 ||
				!new Set(["prompt", "steer", "followUp"]).has(operation.mode as string)
			) {
				throw new StudioFrameError("Invalid agent message");
			}
			if (operation.richText !== undefined) {
				if (!Array.isArray(operation.richText)) throw new StudioFrameError("Invalid agent rich text");
				try {
					checkRichText(operation.richText);
				} catch {
					throw new StudioFrameError("Invalid agent rich text");
				}
			}
			if (operation.images !== undefined) {
				if (
					!Array.isArray(operation.images) ||
					operation.images.some(image => image === null || typeof image !== "object" || Array.isArray(image))
				) {
					throw new StudioFrameError("Invalid image attachments");
				}
			}
			break;
		}
		case "agent.kill":
		case "agent.revive":
		case "agent.release":
			exactKeys(operation, ["kind", "agentId", "expectedGeneration"]);
			if (
				!validAgentId(operation.agentId) ||
				!Number.isSafeInteger(operation.expectedGeneration) ||
				(operation.expectedGeneration as number) < 1
			) {
				throw new StudioFrameError("Invalid agent lifecycle request");
			}
			break;
		case "agent.transcript.read":
			exactKeys(operation, ["kind", "agentId", "cursor", "limit"]);
			if (!validAgentId(operation.agentId)) throw new StudioFrameError("Invalid agent id");
			if (operation.cursor !== undefined && !nonEmptyString(operation.cursor)) {
				throw new StudioFrameError("Invalid transcript cursor");
			}
			if (
				operation.limit !== undefined &&
				(!Number.isSafeInteger(operation.limit) || (operation.limit as number) < 1)
			) {
				throw new StudioFrameError("Invalid transcript limit");
			}
			break;
		case "agent.conversation.read":
			exactKeys(operation, ["kind", "agentId", "cursor", "contentCursor", "limit"]);
			if (!validAgentId(operation.agentId)) throw new StudioFrameError("Invalid agent id");
			if (
				operation.cursor !== undefined &&
				(!nonEmptyString(operation.cursor) ||
					(operation.cursor as string).length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS)
			) {
				throw new StudioFrameError("Invalid transcript cursor");
			}
			if (
				operation.limit !== undefined &&
				(!Number.isSafeInteger(operation.limit) ||
					(operation.limit as number) < 1 ||
					(operation.limit as number) > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX)
			) {
				throw new StudioFrameError("Invalid transcript limit");
			}
			break;
		case "session.transcript.readBlock":
			// The conversation dispatcher validates the operation before resolving any target.
			break;
		case SESSION_TRANSCRIPT_READ_KIND:
			exactKeys(operation, ["kind", "cursor", "contentCursor", "limit"]);
			if (
				operation.cursor !== undefined &&
				(!nonEmptyString(operation.cursor) ||
					(operation.cursor as string).length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS)
			) {
				throw new StudioFrameError("Invalid transcript cursor");
			}
			if (
				operation.limit !== undefined &&
				(!Number.isSafeInteger(operation.limit) ||
					(operation.limit as number) < CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MIN ||
					(operation.limit as number) > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX)
			) {
				throw new StudioFrameError("Invalid transcript limit");
			}
			break;
		case "agent.subscribe":
			exactKeys(operation, ["kind", "level"]);
			if (operation.level !== "progress" && operation.level !== "events") {
				throw new StudioFrameError("Invalid agent subscription");
			}
			break;
		case "job.list":
			exactKeys(operation, ["kind", "ownerAgentId", "includeRecent"]);
			if (operation.ownerAgentId !== undefined && !nonEmptyString(operation.ownerAgentId)) {
				throw new StudioFrameError("Invalid job owner");
			}
			if (operation.includeRecent !== undefined && typeof operation.includeRecent !== "boolean") {
				throw new StudioFrameError("Invalid recent jobs option");
			}
			break;
		case "job.get":
			exactKeys(operation, ["kind", "jobId"]);
			if (!nonEmptyString(operation.jobId)) throw new StudioFrameError("Invalid job id");
			break;
		case "job.cancel":
			exactKeys(operation, ["kind", "jobId", "expectedGeneration"]);
			if (
				!nonEmptyString(operation.jobId) ||
				!Number.isSafeInteger(operation.expectedGeneration) ||
				(operation.expectedGeneration as number) < 1
			) {
				throw new StudioFrameError("Invalid job cancellation");
			}
			break;
		case "job.subscribe":
			exactKeys(operation, ["kind"]);
			break;
		case "session.fork":
			exactKeys(operation, ["kind", "mode", "targetId", "studioTargetCwd"]);
			if (
				operation.studioTargetCwd !== undefined &&
				(!nonEmptyString(operation.studioTargetCwd) ||
					!isAbsolute(operation.studioTargetCwd) ||
					operation.studioTargetCwd.includes("\0"))
			) {
				throw new StudioFrameError("Invalid fork workspace path");
			}
			if (operation.mode !== undefined && !["head", "before-user", "after-entry"].includes(String(operation.mode)))
				throw new StudioFrameError("Invalid fork mode");
			if (operation.targetId !== undefined && !nonEmptyString(operation.targetId))
				throw new StudioFrameError("Invalid fork target");
			if (operation.mode !== undefined && operation.mode !== "head" && !nonEmptyString(operation.targetId))
				throw new StudioFrameError("Fork target is required");
			break;
		case "session.rewind.execute":
			checkRewindOptions(operation);
			exactKeys(operation, [
				"kind",
				"targetId",
				"restoreFiles",
				"selectedPaths",
				"previewToken",
				"allowStaleOverwrite",
				"granularity",
				"blockIndex",
				"toolCallId",
				"stopInFlight",
				"summarizeBranch",
				"summaryInstructions",
				"reopenAsk",
			]);
			if (!nonEmptyString(operation.targetId) || typeof operation.restoreFiles !== "boolean")
				throw new StudioFrameError("Invalid rewind request");
			if (
				operation.selectedPaths !== undefined &&
				(!Array.isArray(operation.selectedPaths) || !operation.selectedPaths.every(nonEmptyString))
			)
				throw new StudioFrameError("Invalid rewind paths");
			if (operation.previewToken !== undefined && !nonEmptyString(operation.previewToken))
				throw new StudioFrameError("Invalid rewind preview token");
			if (operation.allowStaleOverwrite !== undefined && typeof operation.allowStaleOverwrite !== "boolean")
				throw new StudioFrameError("Invalid rewind overwrite option");
			break;
		case "session.rewind.undo":
			exactKeys(operation, ["kind", "rewindId", "restoreFiles"]);
			if (
				!nonEmptyString(operation.rewindId) ||
				(operation.restoreFiles !== undefined && typeof operation.restoreFiles !== "boolean")
			)
				throw new StudioFrameError("Invalid rewind undo request");
			break;
		case "session.tree.navigate":
			exactKeys(operation, [
				"kind",
				"targetId",
				"summarize",
				"customInstructions",
				"reanswer",
				"exactLeaf",
				"restoreRoot",
			]);
			if (!nonEmptyString(operation.targetId)) throw new StudioFrameError("Invalid tree target");
			if (operation.summarize !== undefined && typeof operation.summarize !== "boolean") {
				throw new StudioFrameError("Invalid tree summarize option");
			}
			if (operation.customInstructions !== undefined && !nonEmptyString(operation.customInstructions)) {
				throw new StudioFrameError("Invalid tree instructions");
			}
			if (operation.exactLeaf !== undefined && typeof operation.exactLeaf !== "boolean")
				throw new StudioFrameError("Invalid exact leaf option");
			if (operation.restoreRoot !== undefined && typeof operation.restoreRoot !== "boolean")
				throw new StudioFrameError("Invalid root option");
			break;
		case "operator.invoke":
			exactKeys(operation, ["kind", "commandId", "arguments", "prompt"]);
			if (!nonEmptyString(operation.commandId)) throw new StudioFrameError("Invalid operator command id");
			if ("arguments" in operation) assertJsonValue(operation.arguments);
			if (operation.prompt !== undefined) {
				const prompt = record(operation.prompt);
				if (
					!nonEmptyString(prompt.sessionId) ||
					!Array.isArray(prompt.richText) ||
					(prompt.images !== undefined && !Array.isArray(prompt.images)) ||
					(prompt.streamingBehavior !== "steer" && prompt.streamingBehavior !== "followUp")
				)
					throw new StudioFrameError("Invalid command prompt");
				checkRichText(prompt.richText);
			}
			break;
		case "interaction.respond":
			exactKeys(operation, ["kind", "interactionId", "commandId", "leaseGeneration", "decision", "value"]);
			if (!nonEmptyString(operation.interactionId) || !nonEmptyString(operation.commandId)) {
				throw new StudioFrameError("Invalid interaction identity");
			}
			if (operation.decision !== "submit" && operation.decision !== "cancel") {
				throw new StudioFrameError("Invalid interaction decision");
			}
			if ("value" in operation) assertJsonValue(operation.value);
			break;
		case "permissions.mode.set":
			exactKeys(operation, ["kind", "mode", "persist"]);
			if (
				(operation.mode !== "always-ask" &&
					operation.mode !== "always-ask-cached" &&
					operation.mode !== "write" &&
					operation.mode !== "yolo") ||
				typeof operation.persist !== "boolean"
			) {
				throw new StudioFrameError("Invalid approval mode operation");
			}
			break;
		case "tui.transfer":
			exactKeys(operation, ["kind", "commandId", "interactionId"]);
			if (!nonEmptyString(operation.commandId)) throw new StudioFrameError("Invalid transfer command id");
			if (operation.interactionId !== undefined && !nonEmptyString(operation.interactionId)) {
				throw new StudioFrameError("Invalid transfer interaction id");
			}
			break;
		case "loop.enable": {
			exactKeys(operation, ["kind", "prompt", "limit", "condition"]);
			if (operation.condition !== undefined) {
				const condition = record(operation.condition);
				exactKeys(condition, ["command", "until"]);
				if (!nonEmptyString(condition.command) || typeof condition.until !== "boolean") {
					throw new StudioFrameError("Invalid loop condition");
				}
			}
			if (operation.prompt !== undefined && !nonEmptyString(operation.prompt)) {
				throw new StudioFrameError("Invalid loop prompt");
			}
			if (operation.limit !== undefined) {
				const limit = record(operation.limit);
				exactKeys(limit, ["turns", "minutes", "tokens"]);
				for (const value of Object.values(limit)) {
					if (!Number.isSafeInteger(value) || (value as number) <= 0) {
						throw new StudioFrameError("Invalid loop limit");
					}
				}
			}
			break;
		}
		case "turn.submit":
			exactKeys(operation, [
				"clientSubmissionId",
				"kind",
				"literal",
				"sessionId",
				"text",
				"images",
				"richText",
				"mode",
				"setGoal",
				"model",
				"thinking",
				"manual",
			]);
			if (operation.literal !== undefined && operation.literal !== true)
				throw new StudioFrameError("Invalid literal prompt flag");
			if (!nonEmptyString(operation.sessionId) || !nonEmptyString(operation.text))
				throw new StudioFrameError("Invalid turn target or prompt");
			if (operation.mode !== undefined && !["plan", "goal", "vibe", "precise"].includes(String(operation.mode)))
				throw new StudioFrameError("Invalid turn mode");
			if (operation.setGoal !== undefined && (operation.setGoal !== true || operation.mode !== "goal"))
				throw new StudioFrameError("Invalid goal change");
			if (
				(operation.model !== undefined && !nonEmptyString(operation.model)) ||
				(operation.thinking !== undefined && !nonEmptyString(operation.thinking)) ||
				(operation.manual !== undefined && typeof operation.manual !== "boolean")
			)
				throw new StudioFrameError("Invalid turn model");
			if (operation.richText !== undefined) {
				if (!Array.isArray(operation.richText)) throw new StudioFrameError("Invalid rich text");
				checkRichText(operation.richText);
			}
			if (operation.images !== undefined && !Array.isArray(operation.images))
				throw new StudioFrameError("Invalid turn images");
			break;
		case "core.prompt":
		case "core.steer":
		case "core.followUp":
			exactKeys(
				operation,
				operation.kind === "core.followUp"
					? ["kind", "text", "images"]
					: ["kind", "text", "images", "clientSubmissionId"],
			);
			if (!nonEmptyString(operation.text)) throw new StudioFrameError("Invalid prompt text");
			if (operation.images !== undefined) {
				if (
					!Array.isArray(operation.images) ||
					operation.images.some(image => image === null || typeof image !== "object" || Array.isArray(image))
				) {
					throw new StudioFrameError("Invalid image attachments");
				}
			}
			break;
		default:
			exactKeys(operation, ["kind"]);
	}
	return input as unknown as StudioRequest;
}

export function createChallengeProof(token: string, challenge: string, runtimeInstanceId: string): string {
	return crypto
		.createHmac("sha256", token)
		.update(challenge)
		.update("\0")
		.update(runtimeInstanceId)
		.digest("base64url");
}

export function stableEmptyManifestHash(kind: "capabilities" | "commands"): string {
	return `sha256:${crypto.createHash("sha256").update(`${kind}:[]`).digest("hex")}`;
}

export function encodeStudioFrame(frameId: string, runtimeEpoch: number, body: unknown): Buffer {
	const frame = tryPackFrame(frameId, runtimeEpoch, Buffer.from(JSON.stringify(body), "utf8"));
	if (!frame) throw new StudioFrameError("Frame exceeds limit");
	return frame;
}

/** Emit a reply contiguously on the authenticated socket. Ordinary replies use the original wire format. */
export function writeStudioReply(
	frameId: string,
	epoch: number,
	body: StudioReceipt | StudioSnapshotResponse | StudioEventEnvelope,
	replyParts: boolean,
	write: (frame: Buffer, final: boolean) => boolean | void,
) {
	const bytes = Buffer.from(JSON.stringify(body), "utf8");
	const single = tryPackFrame(frameId, epoch, bytes);
	if (single) return write(single, true);
	const { maxBytes, partBytes } = STUDIO_REPLY_LIMITS;
	if (!replyParts || bytes.length > maxBytes) {
		if (body.type !== "studio.receipt") throw new StudioFrameError("Reply exceeds limit");
		// A successful command may already have changed the session. Never imply it is safe to resubmit.
		const { result: _result, ...identity } = body;
		const receipt: StudioReceipt = {
			...identity,
			status: body.status === "completed" ? "outcome_unknown" : body.status,
			error: {
				code: "OUTCOME_UNKNOWN",
				message: runtimeText(
					"返回内容超出连接上限。请先核对会话状态，再决定是否重试。",
					"The reply exceeds the connection limit. Check the session before retrying.",
				),
				retryable: false,
			},
		};
		return write(encodeStudioFrame(frameId, epoch, receipt), true);
	}
	for (let offset = 0; offset < bytes.length; offset += partBytes) {
		const end = Math.min(offset + partBytes, bytes.length);
		const part: StudioReplyPart = {
			type: "studio.reply.part",
			offset,
			data: bytes.toString("base64", offset, end),
			final: end === bytes.length,
		};
		if (write(encodeStudioFrame(frameId, epoch, part), part.final) === false) return;
	}
}

function tryPackFrame(frameId: string, runtimeEpoch: number, bodyBytes: Buffer): Buffer | undefined {
	const header = {
		protocol: STUDIO_PROTOCOL_NAME,
		version: STUDIO_PROTOCOL_VERSION,
		frameId,
		runtimeEpoch,
		bodyLength: bodyBytes.byteLength,
	};
	const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
	const payloadLength = LENGTH_PREFIX_BYTES + headerBytes.byteLength + bodyBytes.byteLength;
	if (payloadLength > DEFAULT_MAX_CONTROL_FRAME_BYTES) return;
	const frame = Buffer.allocUnsafe(LENGTH_PREFIX_BYTES + payloadLength);
	frame.writeUInt32BE(payloadLength, 0);
	frame.writeUInt32BE(headerBytes.byteLength, LENGTH_PREFIX_BYTES);
	headerBytes.copy(frame, LENGTH_PREFIX_BYTES * 2);
	bodyBytes.copy(frame, LENGTH_PREFIX_BYTES * 2 + headerBytes.byteLength);
	return frame;
}

const EMPTY_FRAME_BUFFER = Buffer.alloc(0);

export class StudioFrameDecoder {
	#buffer: Buffer = EMPTY_FRAME_BUFFER;
	#used = 0;
	#failed = false;

	push(chunk: Uint8Array): DecodedStudioFrame[] {
		if (this.#failed) throw new StudioFrameError("Decoder closed after protocol error");
		const frames: DecodedStudioFrame[] = [];
		const view = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		let offset = 0;
		while (offset < view.length) {
			const available = view.length - offset;
			if (this.#used === 0 && available >= LENGTH_PREFIX_BYTES) {
				const length = this.#frameLength(view.readUInt32BE(offset));
				if (available < length) {
					this.#append(view.subarray(offset), length);
					break;
				}
				frames.push(this.#decodePayload(view.subarray(offset + LENGTH_PREFIX_BYTES, offset + length)));
				offset += length;
				continue;
			}

			if (this.#used < LENGTH_PREFIX_BYTES) {
				const count = Math.min(LENGTH_PREFIX_BYTES - this.#used, available);
				this.#append(view.subarray(offset, offset + count), LENGTH_PREFIX_BYTES);
				offset += count;
				if (this.#used < LENGTH_PREFIX_BYTES) break;
			}
			const length = this.#frameLength(this.#buffer.readUInt32BE(0));
			const count = Math.min(length - this.#used, view.length - offset);
			this.#append(view.subarray(offset, offset + count), length);
			offset += count;
			if (this.#used < length) break;
			frames.push(this.#decodePayload(this.#buffer.subarray(LENGTH_PREFIX_BYTES, length)));
			this.#buffer = EMPTY_FRAME_BUFFER;
			this.#used = 0;
		}
		return frames;
	}

	#frameLength(payloadLength: number): number {
		if (payloadLength > DEFAULT_MAX_CONTROL_FRAME_BYTES || payloadLength < LENGTH_PREFIX_BYTES) {
			this.#fail("Invalid frame length");
		}
		return LENGTH_PREFIX_BYTES + payloadLength;
	}

	// Partial frames own only the bytes received so far. Growing geometrically
	// avoids copying the entire prefix on every pipe or socket read.
	#append(fragment: Buffer, limit: number): void {
		const needed = this.#used + fragment.length;
		if (needed > this.#buffer.length) {
			const capacity = Math.min(limit, Math.max(needed, this.#buffer.length * 2));
			const next = Buffer.allocUnsafe(capacity);
			this.#buffer.copy(next, 0, 0, this.#used);
			this.#buffer = next;
		}
		fragment.copy(this.#buffer, this.#used);
		this.#used = needed;
	}

	#decodePayload(payload: Buffer): DecodedStudioFrame {
		try {
			const headerLength = payload.readUInt32BE(0);
			if (headerLength <= 0 || headerLength > payload.length - LENGTH_PREFIX_BYTES) {
				throw new StudioFrameError("Invalid frame header length");
			}
			const header = record(
				JSON.parse(payload.subarray(LENGTH_PREFIX_BYTES, LENGTH_PREFIX_BYTES + headerLength).toString("utf8")),
			);
			exactKeys(header, ["protocol", "version", "frameId", "runtimeEpoch", "bodyLength"]);
			if (
				header.protocol !== STUDIO_PROTOCOL_NAME ||
				header.version !== STUDIO_PROTOCOL_VERSION ||
				!nonEmptyString(header.frameId) ||
				!Number.isSafeInteger(header.runtimeEpoch) ||
				(header.runtimeEpoch as number) < 0 ||
				!Number.isSafeInteger(header.bodyLength) ||
				(header.bodyLength as number) < 0
			) {
				throw new StudioFrameError("Invalid frame header");
			}
			const bodyBytes = payload.subarray(LENGTH_PREFIX_BYTES + headerLength);
			if (bodyBytes.byteLength !== header.bodyLength) throw new StudioFrameError("Frame body length mismatch");
			return {
				header: header as unknown as DecodedStudioFrame["header"],
				body: JSON.parse(bodyBytes.toString("utf8")) as unknown,
			};
		} catch (error) {
			this.#failed = true;
			this.#buffer = EMPTY_FRAME_BUFFER;
			if (error instanceof StudioFrameError) throw error;
			throw new StudioFrameError("Malformed frame");
		}
	}

	#fail(message: string): never {
		this.#failed = true;
		this.#buffer = EMPTY_FRAME_BUFFER;
		throw new StudioFrameError(message);
	}
}
