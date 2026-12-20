/**
 * @omp-studio/client-contract
 *
 * Authoritative P0 product client contract (FRONTEND_INTEGRATION.md §§8, 11,
 * 13 P0). Transport-neutral: the same `StudioClient` surface is implemented
 * by Desktop IPC and local Web adapters, and by in-process semantic adapters
 * during P0.
 *
 * The contract carries only public facts — opaque identities, epochs,
 * versions and pre-redacted text. It never contains Bridge tokens, private
 * endpoints, PIDs, process handles or session/workspace paths.
 */

import type {
  CapabilityManifest,
  OperatorStateSnapshot,
} from "@omp-studio/studio-protocol";

import type { OpaqueCursor } from "./conversation.js";
import type {
  CommandRequestId,
  EnvironmentId,
  EventCursor,
  IdempotencyKey,
  SessionId,
  StateVersion,
  ThreadId,
  WorkspaceId,
} from "./ids.js";
import type {
  PublicAuthorityIdentity,
  ResidentsReadModel,
  RuntimeConnection,
  SurfaceCapabilities,
} from "./read-models.js";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandInput,
  CommandName,
  QueryInput,
  QueryName,
  QueryResult,
} from "./operations.js";
import type {
  ClientEvent,
  ClientInteraction,
  CommandHandle,
  SubscriptionScope,
  Unsubscribe,
} from "./lifecycle.js";

/** Version of this client contract; bumped on incompatible contract changes. */
export const CLIENT_CONTRACT_VERSION = 2 as const;
export type { WorkspaceFileTarget, WorkspaceFileInfo, WorkspaceFileText, WorkspaceFileChunkInput, WorkspaceFileChunk, WorkspaceFileWrite, WorkspaceFileSaveResult, WorkspacePathResolveInput, WorkspacePathKind, WorkspacePathResolution, WorkspacePathResolveResult, FileEncoding } from "./files.js";
export { isSystemFilePath } from "./files.js";
export { skillFileId, type SkillSelector } from "./skills.js";
export type { SystemFileTarget, SystemFileInfo, SystemFileText, SystemFileChunkInput, SystemFileWrite, SystemFileSaveResult, SystemQuickKind, SystemPlaces, SystemEntry, SystemListInput, SystemDirectory, SystemFileMutationResult } from "./system-files.js";
export type { ArtifactKind, ArtifactRecord, ArtifactListInput, ArtifactPage, ArtifactStorageState, StudioTaskStepState, JobActionsView, JobActionsRun, JobActionsJob, JobActionsStep, JobActionsFailedLog } from "@omp-studio/studio-protocol";
export type { InteractionForm, InteractionFormField, InteractionFormSection, InteractionFormBlock, FormSpan, FormTextField, FormChoiceField, FormAnswerValue, FormAnswerData, FormOptionNote, FormSubmitValue } from "@omp-studio/studio-protocol";

export { MODEL_KINDS, BUILTIN_MODEL_ROLES, parseModelKind, modelAcceptsRole, type ModelKind } from "./model-kinds.js";

/** Opaque selections carried by the bootstrap; never resolved to paths. */
export interface ClientSelection {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly sessionId?: SessionId;
  readonly workspaceId?: WorkspaceId;
}

/**
 * Bootstrap output (FRONTEND_INTEGRATION.md §8.1): public authority/runtime
 * identity, connection classification, manifests, opaque selections, the
 * initial read model snapshot and the resume cursor. Excludes all secrets.
 */
export interface ClientBootstrap {
  /** Opaque, persistent file-service installation. Never grants file access. */
  readonly fileInstallationId?: string;
  readonly historyDirectory?: true;
  readonly conversationSubmit?: true;
  /** Host can atomically arbitrate cancellation by submission id before dispatch. */
  readonly conversationCancel?: true;
  /** Durable per-submission outcomes and explicit reconciliation at this Host. */
  readonly conversationReconcile?: true;
  readonly literalPrompt?: true;
  readonly worktreeLaunch?: true;
  readonly contractVersion: typeof CLIENT_CONTRACT_VERSION;
  readonly authority: PublicAuthorityIdentity;
  readonly runtime: RuntimeConnection;
  readonly surface: SurfaceCapabilities;
  readonly capabilityManifest: CapabilityManifest;
  /** Hash of the operator command manifest; the full manifest comes by query. */
  readonly commandManifestHash: string;
  readonly selected: ClientSelection;
  /** Present when a Runtime snapshot is available; omitted in read-only bootstrap. */
  readonly snapshot?: OperatorStateSnapshot;
  /** Snapshot version; equals `snapshot.stateVersion`. */
  readonly stateVersion?: StateVersion;
  /** Subscription resume point; events after this cursor are in order. */
  readonly cursor?: EventCursor;
  /**
   * Opaque transcript head hint only. Never a page of messages. Renderer
   * and Client must still query `session.transcript.read` for bodies.
   */
  readonly messagesCursor?: OpaqueCursor;
  /**
   * Recoverable pending interaction from the current Runtime snapshot.
   * Present only when the Runtime is waiting on a GUI-owned interaction;
   * TUI-owned interactions are never exposed as submittable cards.
   */
  readonly pendingInteraction?: ClientInteraction;
  /** Authority-level resident Runtime broker overview, when available. */
  readonly residents?: ResidentsReadModel;
}

/** Shared bootstrap fields before an optional Runtime snapshot is attached. */
export type ClientBootstrapBase = Omit<ClientBootstrap, "snapshot" | "stateVersion" | "cursor">;

export interface CommandOptions {
  /** Preallocated by a caller persisting the pending command before dispatch. */
  readonly requestId?: CommandRequestId;
  /** Same key + same command must map to the same semantic input. */
  readonly idempotencyKey?: IdempotencyKey;
}

/** Optional per-subscription capability flags negotiated on one logical link. */
export interface SubscribeOptions {
  readonly acceptHistoryChanged?: boolean;
}

/**
 * Transport adapter boundary. P0 adapters are in-process/in-memory semantic
 * adapters; Desktop IPC and HTTP/WebSocket adapters implement the same
 * interface in P1/P2. Envelopes are the semantic request/response shapes.
 */
export interface ClientTransport {
  /** Suspend unstarted turns when the owning connection goes away. */
  pauseOutbox?(): void;
  onConnectionChange?(listener: (connected: boolean) => void): Unsubscribe;
  /** Fires when an asynchronous event stream (e.g. WebSocket) finishes attaching. */
  onEventsReady?(listener: () => void): Unsubscribe;
  readonly supportsContexts?: boolean;
  /** An independent projection over the same Host and resident Runtime pool. */
  openContext?(scope: ClientContextScope): Promise<ClientTransport>;
  bootstrap(): Promise<ClientBootstrap>;
  query<TName extends QueryName>(
    request: ClientQueryRequest<TName>, signal?: AbortSignal,
  ): Promise<ClientQueryResponse<TName>>;
  command<TName extends CommandName>(
    request: ClientCommandRequest<TName>,
  ): Promise<ClientCommandAccepted<TName>>;
  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void, options?: SubscribeOptions): Unsubscribe;
  close(): Promise<void>;
}

/**
 * The product client surface shared by Desktop and Web (FRONTEND_INTEGRATION.md §8).
 * Queries resolve exact read models; commands return a `local_pending` handle
 * and progress through the accepted/receipt lifecycle as ClientEvents arrive.
 */
export interface StudioClient {
  readonly supportsContexts?: boolean;
  openContext?(scope: ClientContextScope): Promise<StudioClient>;
  bootstrap(): Promise<ClientBootstrap>;
  query<TName extends QueryName>(name: TName, input: QueryInput<TName>, signal?: AbortSignal): Promise<QueryResult<TName>>;
  command<TName extends CommandName>(
    name: TName,
    input: CommandInput<TName>,
    options?: CommandOptions,
  ): Promise<CommandHandle<TName>>;
  subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void): Unsubscribe;
  close(): Promise<void>;
}

/** Opaque workspace/session identities; execution targets belong to the transport. */
export interface ClientContextScope {
  readonly workspaceId: WorkspaceId;
  readonly sessionId?: SessionId;
}

// Session thinking selectors are protocol facts; re-exported so transport
// adapters can validate them without depending on studio-protocol directly.
export { SESSION_THINKING_LEVELS, SESSION_THINKING_SELECTORS } from "@omp-studio/studio-protocol";
export type {
  SessionModelState,
  SessionThinkingLevel,
  SessionThinkingSelector,
} from "@omp-studio/studio-protocol";

// Runtime settings are a closed public whitelist; re-export the protocol
// facts so transports and Host adapters cannot fall back to arbitrary keys.
export {
  STUDIO_RUNTIME_CODE_MODES,
  STUDIO_RUNTIME_COMPACTION_METHODS,
  STUDIO_RUNTIME_SETTING_KEYS,
  STUDIO_RUNTIME_UNEXPECTED_STOP_MODELS,
  STUDIO_RUNTIME_UNEXPECTED_STOP_MODES,
} from "@omp-studio/studio-protocol";
export type {
  StudioCompactionSpeculation,
  StudioPlanSaveAndQuitResult,
  StudioRuntimeCodeMode,
  StudioRuntimeCompactionMethod,
  StudioRuntimeSettingKey,
  StudioRuntimeSettingSetInput,
  StudioRuntimeSettingSetOperation,
  StudioRuntimeSettingValue,
  StudioRuntimeSettingsGetResult,
  StudioRuntimeSettingsSetResult,
  StudioRuntimeSettingsSnapshot,
  StudioRuntimeSettingsActivation,
  StudioRuntimeUnexpectedStopMode,
  StudioRuntimeUnexpectedStopModel,
} from "@omp-studio/studio-protocol";

// BTW snapshot facts are protocol-owned; re-exported so surfaces and transport
// adapters can type the side-channel without depending on studio-protocol.
export type { TanSessionView, TanFollowUpEntry, TanStatus, SessionBranchGraph, SessionBranchComparison, SessionRewindTargetOptions } from "@omp-studio/studio-protocol";
export type { BtwError, BtwErrorCode, BtwSnapshot, BtwStatus } from "@omp-studio/studio-protocol";

export * from "./ids.js";
export {
  CHAT_SYSTEM_PROMPT_MAX_BYTES,
  CHAT_WORKSPACE_ID,
  DEFAULT_CHAT_SYSTEM_PROMPT,
  type ChatSystemPromptConfig,
  type ChatSystemPromptMode,
  type SessionKind,
} from "@omp-studio/studio-protocol";
export * from "./read-models.js";
export * from "./operations.js";
export * from "./lifecycle.js";
export { eventMatchesScope } from "./scope.js";
export * from "./model-thinking.js";
export * from "./model-pricing.js";
export * from "./provider-yaml-draft.js";
export * from "./model-request-options.js";
export * from "./conversation.js";
export * from "./git.js";

export type { ContextViewIndex, ContextViewResultMap, ContextViewOperation, ContextCategoryId, ContextEntrySummary } from "@omp-studio/studio-protocol";
export type { ComputerTarget, ComputerFrame, ComputerAction, ComputerControlState, ComputerWorkspaceSnapshot, ComputerActivityPage, ComputerObservationLease, ComputerStructureNode, ComputerStructureSnapshot, ComputerWorkspaceQuery, ComputerWorkspaceCommand, ComputerWorkspaceOperation, ComputerWorkspaceResultMap, ComputerWorkspaceChange } from "@omp-studio/studio-protocol";
export type { UpgradeOperation, UpgradeResultMap, BtwTopicSummary, BtwHistoryTurn, ForeignSessionSummary, ForeignSource, RuntimeAuthProvider, ModelMentionInfo } from "@omp-studio/studio-protocol";
export * from "./model-adaptation.js";

export * from "./github.js";
export * from "./forge.js";
export * from "./time-travel.js";
