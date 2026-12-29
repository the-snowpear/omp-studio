import type { AgentMcpAccess, AgentCacheRetention } from "./read-models.js";
import type { WorkbenchView, WorkbenchViewResults, RuntimeViewOperation, RuntimeViewResultMap, FormSubmitValue, ModelServicesCommandInputMap, ModelServicesCommandResultMap } from "@omp-studio/studio-protocol";
import type { TimeTravelSettings, TimeTravelTimeline, TimeTravelRestorePreview, TimeTravelRestoreInput, TimeTravelRestoreResult } from "./time-travel.js";
type ClientRuntimeView = Exclude<RuntimeViewOperation, { kind: "runtime.views.workbenchRead" }> | WorkbenchView;
type RuntimeViewQueryMap = {
  [K in ClientRuntimeView["kind"]]: Omit<Extract<ClientRuntimeView, { kind: K }>, "kind">;
};
import type { EvaluationRecord, EvaluationSpec, EvaluationPlan, EvaluationContext, EvaluationListInput, EvaluationResultPage, EvaluationStartInput, EvaluationControlInput, EvaluationExportInput, EvaluationExportResult } from "@omp-studio/studio-protocol";
import type { ClientInteraction } from "./lifecycle.js";
import type { ForgeAuthReadModel, ForgeTarget, ForgeRepositories, ForgeListInput, ForgeItemPage, ForgeItemInput, ForgeItemDetail, ForgeDiscussion, ForgeFilesPage, ForgeFileDiff, GitLabQueryInputMap, GitLabQueryResultMap } from "./forge.js";
import type { ContextViewOperation, ContextViewResultMap, ComputerWorkspaceQuery, ComputerWorkspaceResultMap } from "@omp-studio/studio-protocol";
import type { ModelAdaptationInput, ModelAdaptationResult, ModelCatalogRefreshResult } from "./model-adaptation.js";
import type { SecretsOperation, WorkbenchOperation, WorkbenchResultMap, WorkbenchQueryKind } from "@omp-studio/studio-protocol";
import type { UpgradeOperation, UpgradeResultMap } from "@omp-studio/studio-protocol";
import type { EvaluationOperation } from "@omp-studio/studio-protocol";
import type { SkillSelector } from "./skills.js";
/**
 * Semantic request/response maps and envelopes for the product client.
 *
 * Query and command names are type-mapped: `QueryInput`/`QueryResult` and
 * `CommandInput`/`CommandResult` resolve each name to its exact shape, so
 * the Renderer never deals with untyped blobs. Protocol domain types
 * (`CapabilityManifest`, `OperatorCommandManifest`, `OperatorStateSnapshot`)
 * are reused via type-only imports because they are safe public contracts.
 */

import type {
  AgentId,
  AgentTranscriptPage,
  ApprovalMode,
  CanvasDocument,
  CanvasProject,
  CanvasRunBinding,
  ChatSystemPromptConfig,
  MediaRequest,
  TanSessionView,
  JobId,
  CapabilityManifest,
  ConversationTranscriptPage,
  TranscriptContentCursor,
  SessionTranscriptReadBlockInput,
  SessionTranscriptReadBlockResult,
  ConversationOpenResult,
  ConversationTarget,
  OpaqueCursor,
  OperatorCommandManifest,
  OperatorStateSnapshot,
  SessionTelemetryReadResult,
  SessionCompactionRead,
  SessionThinkingSelector,
  SessionEditorImage,
  SessionEditorRestore,
  SessionForkMode,
  SessionForkResult,
  SessionKind,
  SessionRewindExecuteInput,
  SessionRewindUndoInput,
  SessionRewindResult,
  RichTextPart,
  StudioAgentSnapshot,
  StudioPlanSaveAndQuitResult,
  StudioRuntimeSettingKey,
  StudioRuntimeSettingSetInput,
  StudioRuntimeSettingsGetResult,
  StudioRuntimeSettingsSetResult,
} from "@omp-studio/studio-protocol";

import type { ConversationTranscriptReadPage } from "./conversation.js";
import type {
  GitBranchListReadModel,
  GitCommitChangesReadModel,
  GitCommitDiffReadModel,
  GitDiffReadModel,
  GitDiffTarget,
  GitExecuteInput,
  GitLogListReadModel,
  GitHubChecksReadModel,
  GitHubExecuteInput,
  GitHubOperationResult,
  GitHubPullRequestDetailReadModel,
  GitHubPullRequestListReadModel,
  GitOperationResult,
  GitRemoteListReadModel,
  GitRepositoryReadModel,
  GitToolchainReadModel,
  GitWorktreeListReadModel,
} from "./git.js";
import type { CommandRequestId, IdempotencyKey, InteractionId, SessionId, ThreadId, WorkspaceId } from "./ids.js";
import type {
  DiagnosticReadModel,
  EnvironmentReadModel,
  ConfigWriteResult,
  ExtensibilityReadModel,
  McpLogsReadModel,
  McpReadModel,
  McpTestResult,
  AgentDefinitionsReadModel,
  AgentThinkingLevel,
  HomeReadModel,
  ModelApiKind,
  ModelAuthType,
  ModelConfigReadModel,
  ModelDiscoveryResult,
  ModelOverridePatch,
  ModelProviderTestResult,
  ModelWebSearchSetInput,
  ModelWebSearchCredentialSetInput,
  ModelWebSearchCredentialRemoveInput,
  RuntimeConnection,
  RuntimeInstallState,
  ResidentsReadModel,
  SessionDirectoryDetailsInput,
  SessionDirectoryDetailsResult,
  SessionDirectoryIndexInput,
  SessionDirectoryIndexResult,
  SessionHistoryMatch,
  SessionHistoryReadModel,
  SessionHistoryStatus,
  TokenUsageReadModel,
  StatsDashboardReadModel,
  WorkspaceListReadModel,
  WorkspaceFileTreeReadModel,
  WorkspaceFileMutationResult,
} from "./read-models.js";

/** Empty input shape for queries that take no arguments. */
export type EmptyInput = Readonly<Record<string, never>>;

type ContextViewQueryMap = { [K in ContextViewOperation["kind"]]: Omit<Extract<ContextViewOperation, { kind: K }>, "kind"> };
type ComputerWorkspaceQueryMap = { [K in ComputerWorkspaceQuery["kind"]]: Omit<Extract<ComputerWorkspaceQuery, { kind: K }>, "kind"> };
type SecretsQueryKind = Exclude<SecretsOperation["kind"], "richText.submit" | "secrets.session.remove">;
type SecretsQueryMap = { [K in SecretsQueryKind]: Omit<Extract<SecretsOperation, { kind: K }>, "kind"> };
type WorkbenchQueryMap = { [K in WorkbenchQueryKind]: Omit<Extract<WorkbenchOperation, { kind: K }>, "kind"> };
export interface QueryInputMap extends WorkbenchQueryMap, SecretsQueryMap, RuntimeViewQueryMap, ContextViewQueryMap, ComputerWorkspaceQueryMap, GitLabQueryInputMap {
  "composer.preferences.get": { readonly configuredOnly?: boolean };
  "canvas.projects.list": EmptyInput;
  "canvas.project.read": { projectId: string };
  "canvas.project.runs": { projectId: string };
  "timeTravel.settings.get": EmptyInput;
  "timeTravel.storage.get": EmptyInput;
  "timeTravel.timeline.read": { readonly sessionId: SessionId; readonly branchLeafId?: string; readonly cursor?: string };
  "timeTravel.restore.preview": { readonly sessionId: SessionId; readonly snapshotId: string };
  "session.compaction.read": { readonly sessionId: SessionId };
 "evaluations.exportChunk": { artifactId: string; offset?: number };
 "evaluations.retrySpec": { id: string };
 "evaluations.patch": { id: string; offset?: number };
 "evaluations.context": { workspaceId: string };
 "evaluations.list": EvaluationListInput;
 "evaluations.read": { id: string };
 "evaluations.rows": { id: string; offset?: number; limit?: number };
  "artifacts.text.read": { readonly artifactId: string };
  "artifacts.list": import("@omp-studio/studio-protocol").ArtifactListInput;
  "artifacts.storage.get": EmptyInput;
  "environment.get": EmptyInput;
  "capabilities.get": EmptyInput;
  "commands.getManifest": EmptyInput;
  "diagnostics.get": EmptyInput;
  /** Locate an exact ID or its case-insensitive prefix in registered projects. */
  "history.locate": { readonly sessionId: string; readonly workspaceId?: WorkspaceId };
  "history.list": {
    readonly limit?: number;
    readonly offset?: number;
    readonly sessionId?: SessionId;
    readonly status?: SessionHistoryStatus;
    readonly workspaceId?: WorkspaceId;
  };
  "history.directoryIndex": SessionDirectoryIndexInput;
  "history.directoryDetails": SessionDirectoryDetailsInput;
  "residents.list": EmptyInput;
  "session.state": EmptyInput;
  "home.get": EmptyInput;
  "models.get": { readonly revalidate?: boolean };
  "models.provider.iconPreview": { readonly value: string };
  "models.adaptation.resolve": ModelAdaptationInput;
  "skills.get": EmptyInput;
  "mcp.get": EmptyInput;
  /** Recent Host-owned probe log for one configured MCP server. */
  "mcp.logs.get": { readonly name: string };
  "agents.definitions.get": EmptyInput;
  "projects.list": EmptyInput;
  /** Lists one directory level. Omit path for the workspace root. */
  "workspace.fileTree": { readonly workspaceId: WorkspaceId; readonly path?: string };
  "workspace.file.inspect": import("./files.js").WorkspaceFileTarget;
  "workspace.file.readText": import("./files.js").WorkspaceFileTarget;
  "workspace.file.readChunk": import("./files.js").WorkspaceFileChunkInput;
  "workspace.paths.resolve": import("./files.js").WorkspacePathResolveInput;
  "fs.places": Record<string, never>;
  "fs.list": import("./system-files.js").SystemListInput;
  "fs.file.inspect": import("./system-files.js").SystemFileTarget;
  "fs.file.readText": import("./system-files.js").SystemFileTarget;
  "fs.file.readChunk": import("./system-files.js").SystemFileChunkInput;
  "usage.get": EmptyInput;
  /** Native dashboard endpoint the statistics page embeds; starts it if needed. */
  /** A frame-load probe must not restart a dead dashboard behind an already failed iframe. */
  "stats.dashboard": { readonly probeOnly?: boolean };
  /** Latest page plus bounded live recovery state for a main or child conversation. */
  "conversation.open": { readonly target: ConversationTarget; readonly limit?: number };
  "session.transcript.read": { readonly contentCursor?: TranscriptContentCursor; readonly cursor?: OpaqueCursor; readonly limit?: number };
  "agent.transcript.read": { readonly agentId: AgentId; readonly cursor?: OpaqueCursor; readonly limit?: number };
  "agent.conversation.read": { readonly agentId: AgentId; readonly contentCursor?: TranscriptContentCursor; readonly cursor?: OpaqueCursor; readonly limit?: number };
  /** One public field, resolved by the current Runtime or archive authority. */
  "session.transcript.readBlock": SessionTranscriptReadBlockInput;
  /** Runtime-independent persisted transcript page for an explicit session. */
  "session.transcript.readPage": {
    readonly contentCursor?: TranscriptContentCursor;
    readonly sessionId: SessionId;
    /** When set, read that persisted child next to the parent session file. */
    readonly agentId?: AgentId;
    readonly cursor?: OpaqueCursor;
    readonly limit?: number;
  };
  /** Parked/aborted child agents persisted next to a parent session. Independent of Runtime residency. */
  "session.agents.list": {
    readonly sessionId: SessionId;
  };
  "session.transcript.prefetch": { readonly sessionId: SessionId };
  /** Read-only telemetry for a session: live snapshot, persisted record, or recomputed archive probe. */
  "session.telemetry.read": {
    readonly sessionId: SessionId;
    readonly refresh?: boolean;
  };
  "git.toolchain.get": EmptyInput;
  "git.repository.get": { readonly workspaceId: WorkspaceId };
  "conversation.outbox.get": EmptyInput;
  "conversation.image.stage": { readonly uploadId: string; readonly offset: number; readonly data: string; readonly final: boolean; readonly abort?: boolean };
  "git.repository.head": { readonly workspaceId: WorkspaceId };
  "git.repository.changesSummary": { readonly workspaceId: WorkspaceId };
  "git.repository.summary": { readonly workspaceId: WorkspaceId };
  "git.diff.get": { readonly workspaceId: WorkspaceId; readonly path: string; readonly target: GitDiffTarget };
  "git.branches.list": { readonly workspaceId: WorkspaceId };
  "git.worktrees.list": { readonly workspaceId: WorkspaceId };
  "git.remotes.list": { readonly workspaceId: WorkspaceId };
  "git.log.list": { readonly workspaceId: WorkspaceId; readonly limit?: number; readonly skip?: number };
  "git.commit.changes": { readonly workspaceId: WorkspaceId; readonly oid: string };
  "git.commit.diff": { readonly workspaceId: WorkspaceId; readonly oid: string; readonly path: string };
  "github.auth.get": { readonly workspaceId?: WorkspaceId; readonly remote?: string };
  "github.repositories.list": ForgeTarget;
  "github.items.list": ForgeListInput;
  "github.items.get": ForgeItemInput;
  "github.discussion.list": ForgeItemInput & { readonly page?: number };
  "github.pr.files": ForgeTarget & { readonly number: number; readonly page?: number; readonly headOid: string };
  "github.pr.diff": ForgeTarget & { readonly number: number; readonly path: string; readonly headOid: string };

  "github.pr.list": Omit<ForgeListInput, "kind">;
  "github.pr.get": ForgeTarget & { readonly number: number };
  "github.pr.checks": ForgeTarget & { readonly number: number };
}

export interface QueryResultMap extends Pick<WorkbenchResultMap, WorkbenchQueryKind>, Pick<import("@omp-studio/studio-protocol").SecretsResultMap, SecretsQueryKind>, Omit<RuntimeViewResultMap, "runtime.views.workbenchRead">, WorkbenchViewResults, ContextViewResultMap, Pick<ComputerWorkspaceResultMap, ComputerWorkspaceQuery["kind"]>, GitLabQueryResultMap {
  "composer.preferences.get": import("@omp-studio/studio-protocol").InputPreferences;
  "canvas.projects.list": { projects: CanvasProject[] };
  "canvas.project.read": { project: CanvasProject; document: CanvasDocument };
  "canvas.project.runs": { runs: CanvasRunBinding[] };
  "timeTravel.settings.get": TimeTravelSettings;
  "timeTravel.storage.get": { readonly snapshots: number; readonly bytes: number };
  "timeTravel.timeline.read": TimeTravelTimeline;
  "timeTravel.restore.preview": TimeTravelRestorePreview;
 "evaluations.exportChunk": { data: string; nextOffset: number; total: number; mimeType: string; name: string };
 "evaluations.retrySpec": EvaluationSpec;
 "evaluations.patch": { text: string; nextOffset: number; total: number };
 "evaluations.context": EvaluationContext;
 "evaluations.list": { records: EvaluationRecord[]; total: number };
 "evaluations.read": EvaluationRecord & { clientInteraction?: ClientInteraction };
 "evaluations.rows": EvaluationResultPage;
  "artifacts.text.read": import("@omp-studio/studio-protocol").ArtifactTextResult;
  "artifacts.list": import("@omp-studio/studio-protocol").ArtifactPage;
  "artifacts.storage.get": import("@omp-studio/studio-protocol").ArtifactStorageState;
  "environment.get": EnvironmentReadModel;
  /** Capability read model; the protocol manifest is the safe public shape. */
  "capabilities.get": CapabilityManifest;
  /** Operator command manifest; reused from the protocol as a public shape. */
  "commands.getManifest": OperatorCommandManifest;
  "diagnostics.get": DiagnosticReadModel;
  "history.locate": readonly SessionHistoryMatch[];
  "history.list": SessionHistoryReadModel;
  "history.directoryIndex": SessionDirectoryIndexResult;
  "history.directoryDetails": SessionDirectoryDetailsResult;
  "residents.list": ResidentsReadModel;
  /** Reused from the protocol as a public shape. */
  "session.state": OperatorStateSnapshot;
  "home.get": HomeReadModel;
  "models.get": ModelConfigReadModel;
  "models.provider.iconPreview": { readonly image?: string };
  "models.adaptation.resolve": ModelAdaptationResult;
  /** Configured OMP skills + plugins. Not Runtime CapabilityManifest. */
  "skills.get": ExtensibilityReadModel;
  /** Configured OMP MCP servers. Disk scan, not MCPManager connection state. */
  "mcp.get": McpReadModel;
  /** Last Host probe lines for one MCP server. Never connection secrets. */
  "mcp.logs.get": McpLogsReadModel;
  /** Configured OMP task-agent definitions. Disk scan, not Agent Hub. */
  "agents.definitions.get": AgentDefinitionsReadModel;
  /** Host workspace inventory. Paths never leave the Host registry. */
  "projects.list": WorkspaceListReadModel;
  "workspace.fileTree": WorkspaceFileTreeReadModel;
  "workspace.file.inspect": import("./files.js").WorkspaceFileInfo;
  "workspace.file.readText": import("./files.js").WorkspaceFileText;
  "workspace.file.readChunk": import("./files.js").WorkspaceFileChunk;
  "workspace.paths.resolve": import("./files.js").WorkspacePathResolveResult;
  "fs.places": import("./system-files.js").SystemPlaces;
  "fs.list": import("./system-files.js").SystemDirectory;
  "fs.file.inspect": import("./system-files.js").SystemFileInfo;
  "fs.file.readText": import("./system-files.js").SystemFileText;
  "fs.file.readChunk": import("./files.js").WorkspaceFileChunk;
  /** Homepage token heatmap / curve. Aggregates from omp stats.db only. */
  "usage.get": TokenUsageReadModel;
  /** Loopback URL of the native statistics dashboard, for in-app embedding. */
  "stats.dashboard": StatsDashboardReadModel;
  "conversation.open": ConversationOpenResult;
  /** Active-branch transcript page. Protocol public shape; never `unknown[]`. */
  "session.transcript.read": ConversationTranscriptPage;
  /** Per-agent transcript page from the Runtime Agent Hub. */
  "agent.transcript.read": AgentTranscriptPage;
  "agent.conversation.read": ConversationTranscriptPage;
  /** Persisted transcript page. Available independently of Runtime residency. */
  "session.transcript.readPage": ConversationTranscriptReadPage;
  "session.transcript.readBlock": SessionTranscriptReadBlockResult;
  "session.transcript.prefetch": { readonly status: "ready"; readonly page: ConversationTranscriptReadPage } | { readonly status: "skipped" };
  /** Persisted child-agent roster for an explicit parent session. */
  "session.agents.list": { readonly sessionId: SessionId; readonly agents: readonly StudioAgentSnapshot[] };
  /** Session telemetry with provenance. Available independently of Runtime residency. */
  "session.telemetry.read": SessionTelemetryReadResult;
  "session.compaction.read": SessionCompactionRead;
  "git.toolchain.get": GitToolchainReadModel;
  "git.repository.get": GitRepositoryReadModel;
  "conversation.outbox.get": readonly OutboxEntry[];
  "conversation.image.stage": { readonly staged: boolean };
  "git.repository.head": Pick<GitRepositoryReadModel, "workspaceId" | "isRepository" | "branch" | "detached" | "unavailableReason">;
  "git.repository.changesSummary": { readonly workspaceId: WorkspaceId; readonly insertions: number; readonly deletions: number };
  "git.repository.summary": Pick<GitRepositoryReadModel, "workspaceId" | "isRepository" | "repositoryId" | "workspacePrefix" | "branch" | "headOid" | "detached" | "ahead" | "behind" | "unavailableReason"> & { readonly changedFiles: number; readonly sampledAt: string };
  "git.diff.get": GitDiffReadModel;
  "git.branches.list": GitBranchListReadModel;
  "git.worktrees.list": GitWorktreeListReadModel;
  "git.remotes.list": GitRemoteListReadModel;
  "git.log.list": GitLogListReadModel;
  "git.commit.changes": GitCommitChangesReadModel;
  "git.commit.diff": GitCommitDiffReadModel;
  "github.auth.get": ForgeAuthReadModel;
  "github.repositories.list": ForgeRepositories;
  "github.items.list": ForgeItemPage;
  "github.items.get": ForgeItemDetail;
  "github.discussion.list": ForgeDiscussion;
  "github.pr.files": ForgeFilesPage;
  "github.pr.diff": ForgeFileDiff;

  "github.pr.list": GitHubPullRequestListReadModel;
  "github.pr.get": GitHubPullRequestDetailReadModel;
  "github.pr.checks": GitHubChecksReadModel;
}

export type QueryName = keyof QueryInputMap & keyof QueryResultMap;
export type QueryInput<TName extends QueryName> = QueryInputMap[TName];
export type QueryResult<TName extends QueryName> = QueryResultMap[TName];

export type RuntimeChannel = "stable" | "canary";

/** Write-only auth payload for `models.provider.upsert`. Secrets are never echoed. */
export interface ModelProviderAuthInput {
  readonly type: ModelAuthType;
  readonly apiKey?: string;
  readonly envName?: string;
  readonly command?: string;
  readonly clearSecret?: boolean;
}

export interface ModelProviderModelInput extends ModelOverridePatch {
  readonly id: string;
  readonly api?: string;
  readonly baseUrl?: string;
}

export type ModelProviderOverrideInput = ModelOverridePatch;

export interface ModelProviderUpsertInput {
  readonly id: string;
  readonly name: string;
  readonly website?: string;
  readonly note?: string;
  /** Chat protocol; "" writes none, and each model then names its own `api`. */
  readonly api: ModelApiKind | string;
  /** Null clears the explicit engine or provider mark. Omission keeps the saved value. */
  readonly type?: string | null;
  readonly icon?: string | null;
  readonly endpointUrl?: string;
  readonly local?: boolean;
  readonly enabled?: boolean;
  readonly auth: ModelProviderAuthInput;
  readonly discovery?: { readonly type: string; readonly timeoutMs?: number; readonly advertisedReasoning?: boolean } | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly disableStrictTools?: boolean;
  readonly transport?: "pi-native" | null;
  readonly remoteCompaction?: {
    readonly enabled?: boolean;
    readonly endpoint?: string;
    readonly model?: string;
  } | null;
  readonly models?: ReadonlyArray<ModelProviderModelInput>;
  /** null clears overrides; omit leaves previous YAML untouched. */
  readonly modelOverrides?: Readonly<Record<string, ModelProviderOverrideInput>> | null;
  readonly expectedHash?: string;
}

/** Non-persisting connectivity smoke test for a provider (draft or saved). */
export interface ModelProviderTestInput {
  readonly providerId?: string;
  readonly api?: ModelApiKind | string;
  readonly endpointUrl?: string;
  readonly apiKey?: string;
}

/** Toggle a provider via `config.yml` `disabledProviders` only. */
export interface ModelProviderSetEnabledInput {
  readonly id: string;
  readonly enabled: boolean;
}

/**
 * One-shot model-list probe. Never persists `models.db`.
 *
 * With `discoveryType` this is the Runtime Discovery probe (ollama `/api/tags`,
 * LiteLLM model info, …). Without it the Host picks the model-list URL and auth
 * header from `api` instead, which is what the editor's "auto-fetch models"
 * button uses for ordinary providers that have no `discovery` block.
 */
export interface ModelProviderProbeInput {
  readonly transport?: "pi-native" | "direct";
  readonly advertisedReasoning?: boolean;
  readonly providerId: string;
  readonly endpointUrl?: string;
  readonly apiKey?: string;
  readonly discoveryType?: string;
  readonly timeoutMs?: number;
  /** Wire API used to pick the model-list URL and auth header when `discoveryType` is absent. */
  readonly api?: ModelApiKind | string;
  /** Draft custom headers (gateways that require `X-Org-Id` and friends). */
  readonly headers?: Readonly<Record<string, string>>;
}

/** Replace the whole `modelRoles` map so deleted keys leave disk. */
export interface ModelRolesWriteInput {
  readonly roles: Readonly<Record<string, string>>;
}

/** Create a custom role (`modelTags` + optional `modelRoles` assignment). */
export interface ModelRoleCreateInput {
  readonly id: string;
  readonly name: string;
  readonly desc?: string;
  readonly color?: string;
  readonly selector?: string;
}

export interface ModelFallbackSetInput {
  readonly chains: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly revertPolicy?: "cooldown-expiry" | "never";
}

/** Create or replace a user/project task-agent Markdown definition. */
export interface AgentDefinitionUpsertInput {
  readonly name: string;
  readonly description: string;
  readonly systemPrompt: string;
  readonly scope: "user" | "project";
  /** Omit or null = inherit parent tools. Non-empty lists get `yield` added by Host. */
  readonly tools?: ReadonlyArray<string> | null;
  /** Omit or null = inherit; `[]` = none; `"*"` = any. */
  readonly spawns?: ReadonlyArray<string> | "*" | null;
  readonly model?: ReadonlyArray<string> | null;
  readonly thinkingLevel?: AgentThinkingLevel | null;
  readonly output?: unknown;
  readonly blocking?: boolean | null;
  readonly structured?: boolean | null;
  readonly autoloadSkills?: ReadonlyArray<string> | null;
  /** Omit to preserve a current declaration. Null restores inheritance. */
  readonly mcpServers?: AgentMcpAccess | null;
  readonly skillsAllowlist?: readonly string[] | null;
  readonly readSummarize?: boolean | null;
  readonly prewalk?: boolean | string | null;
  readonly advisor?: boolean | string | null;
  readonly expectedHash?: string;
}

export interface AgentDefinitionDeleteInput {
  readonly name: string;
  readonly scope: "user" | "project";
  readonly expectedHash?: string;
}

/** Persist `task.disabledAgents` / `task.agentModelOverrides` / `task.agentPrewalk` / `task.agentAdvisor`. */
export interface AgentDefinitionConfigureInput {
  readonly mcpOverride?: AgentMcpAccess | null;
  readonly cacheRetention?: AgentCacheRetention | null;
  /** Task-wide settings, independent of the selected agent. Null restores the native default. */
  readonly maxIdleAgents?: number | null;
  readonly pendingJobs?: "handoff" | "block" | null;
  readonly name: string;
  readonly disabled?: boolean;
  readonly overrideModel?: string | null;
  readonly prewalkOverride?: string | null;
  readonly advisorOverride?: string | null;
}

/**
 * Image attachment on prompt / steer / follow-up. Matches the Runtime
 * `ImageContent` wire shape (`type` + base64 `data` + `mimeType`). SVG bytes
 * are accepted and rasterized to PNG by the Runtime before the model call.
 */
export type PromptImageInput = SessionEditorImage;
type SubmittedImage = PromptImageInput | import("@omp-studio/studio-protocol").StagedPromptImage;

export type PromptTextInput = {
  readonly text: string;
  readonly richText?: readonly import("@omp-studio/studio-protocol").RichTextPart[];
  readonly images?: ReadonlyArray<PromptImageInput>;
};
type SubmittedPrompt = Omit<PromptTextInput, "images"> & { readonly images?: readonly SubmittedImage[] };

/** Public semantic command inputs exposed by the Runtime control surface. */
export type EvaluationCommandInputMap = { [K in EvaluationOperation["kind"]]: Omit<Extract<EvaluationOperation, {kind:K}>, "kind"> };
type UpgradeInputMap = { [K in UpgradeOperation["kind"]]: Omit<Extract<UpgradeOperation, { kind: K }>, "kind" | "fallbackCwd"> };
type WorkbenchInputMap = {
  [K in Exclude<WorkbenchOperation["kind"], "agent.command.invoke" | "agent.view.focus" | SecretsQueryKind | WorkbenchQueryKind>]:
    Omit<Extract<WorkbenchOperation, { kind: K }>, "kind" | "inputTransfers" | "targetCwd" | "executionCwd">;
};
export interface RuntimeCommandInputMap extends EvaluationCommandInputMap, UpgradeInputMap, WorkbenchInputMap, ModelServicesCommandInputMap {
  "turn.submit": SubmittedPrompt & TurnPreferences & { readonly clientSubmissionId?: string; readonly sessionId: string; readonly literal?: true };
  "core.prompt": SubmittedPrompt & { readonly clientSubmissionId?: string };
  "core.steer": SubmittedPrompt & { readonly clientSubmissionId?: string };
  "core.followUp": SubmittedPrompt;
  "core.abort": { readonly withdraw?: { sessionId: string; promptId: string } };
  "queue.enqueue": { readonly text: string };
  "runtime.pause": EmptyInput;
  "runtime.resume": { readonly expectedPauseEpoch: number };
  "runtime.settings.get": { readonly keys?: ReadonlyArray<StudioRuntimeSettingKey>; readonly checkHindsight?: boolean };
  "runtime.settings.set": StudioRuntimeSettingSetInput;
  "turn.retry": EmptyInput;
  "core.continue": EmptyInput;
  "session.execute": Omit<Extract<import("@omp-studio/studio-protocol").StudioOperation, { kind: "session.execute" }>, "kind">;
  "mode.plan.enter": { readonly initialPrompt?: string };
  "mode.plan.exit": { readonly discardDraft?: boolean };
  "mode.plan.review.open": EmptyInput;
  "mode.plan.review.respond": {
    readonly decision: "execute" | "compact" | "keep" | "approve" | "refine" | "dismiss";
    readonly feedback?: string;
  };
  "mode.plan.review.saveAndQuit": { readonly path: string };
  "mode.precise.enter": { readonly initialPrompt?: string };
  "mode.vibe.enter": { readonly initialPrompt?: string };
  "mode.precise.exit": EmptyInput;
  "mode.vibe.exit": EmptyInput;
  "goal.create": { readonly objective: string; readonly tokenBudget?: number };
  "goal.replace": { readonly objective: string; readonly tokenBudget?: number };
  "goal.show": EmptyInput;
  "goal.setBudget": { readonly tokenBudget?: number };
  "goal.pause": EmptyInput;
  "goal.resume": EmptyInput;
  "goal.drop": EmptyInput;
  "goal.guided.start": { readonly initial?: string };
  "loop.enable": { readonly prompt?: string; readonly limit?: { readonly turns?: number; readonly minutes?: number; readonly tokens?: number }; readonly condition?: { readonly command: string; readonly until: boolean } };
  "loop.pause": EmptyInput;
  "loop.disable": EmptyInput;
  "session.fast.set": { readonly enabled: boolean };
  "session.prewalk.arm": { readonly target?: string };
  "session.prewalk.disarm": EmptyInput;
  "session.prewalk.restart": EmptyInput;
  /**
   * Switch the model of the live Runtime session. Same semantics as `/model`:
   * the session changes, `modelRoles` on disk does not. Rejected while the
   * Runtime is streaming or compacting.
   */
  "session.model.set": { readonly selector: string; readonly thinking?: SessionThinkingSelector };
  /** Set the session thinking level without changing the active model. */
  "session.thinking.set": { readonly level: SessionThinkingSelector };
  /**
   * Pin the session-scoped Task subagent model (runtime-only override, same as
   * the TUI picker's alt+p Task mode; never persisted). `null` clears the
   * override so the subagent inherits the session model again.
   */
  "session.taskModel.set": { readonly selector: string | null };
  /**
   * In-place conversation reset. Keeps the same session identity and history
   * tree; not a new session (`session.create` / `/new`).
   */
  "session.clearContext": EmptyInput;
  "session.fork": {
    readonly mode?: SessionForkMode;
    readonly targetId?: string;
    readonly targetWorkspaceId?: WorkspaceId;
    readonly targetSessionKind?: SessionKind;
  };
  "session.rewind.execute": SessionRewindExecuteInput;
  "session.rewind.undo": SessionRewindUndoInput;
  /**
   * Generate a handoff summary in the background and compact the current
   * session seeded with it. The Runtime switches to the new session, so the
   * post-command snapshot carries the new sessionId.
   */
  "session.handoff": { readonly customInstructions?: string };
  "session.tree.get": EmptyInput;
  "session.tree.navigate": { readonly targetId: string; readonly summarize?: boolean; readonly customInstructions?: string; readonly reanswer?: unknown; readonly exactLeaf?: boolean; readonly restoreRoot?: boolean };
  "operator.invoke": {
    readonly commandId: string;
    readonly arguments?: unknown;
    readonly prompt?: {
      readonly sessionId: string;
      readonly richText: readonly RichTextPart[];
      readonly images?: readonly SubmittedImage[];
      readonly streamingBehavior: "steer" | "followUp";
    };
  };
  /** Side-channel question that does not enter the main transcript. */
  "btw.ask": { readonly question: string; readonly working?: true; readonly images?: readonly SubmittedImage[]; readonly command?: { name: string; arguments: string } };
  /** Cancel the in-flight BTW answer. The id fences a stale abort against a newer ask. */
  "btw.abort": { readonly ephemeralId: string };
  /**
   * Promote a completed BTW answer into a real session branch. The token is
   * minted per ask and only travels on the `btw.ask` receipt, so a client that
   * merely observed `btw.changed` cannot branch someone else's answer.
   */
  "btw.branch": { readonly branchToken: string };
  /** Start a background side-agent. */
  "tan.start": { readonly work: string; readonly name?: string };
  /** Generate a TTSR rule candidate from a complaint. */
  "omfg.generate": { readonly complaint: string };
  /** Spawn a subagent via the native structured-subagent path. */
  "agent.spawn": {
    readonly model?: string[];
    readonly definition: string;
    readonly assignment?: string;
    readonly steps?: string[];
    readonly solutionSpace?: string;
    readonly context?: string;
    readonly async?: boolean;
    readonly isolation?: string;
    readonly effort?: string;
  };
  /** Deliver a message to a live/parked subagent (generation-fenced). */
  "agent.send": {
    readonly agentId: string;
    readonly expectedGeneration: number;
    readonly text: string;
    readonly mode: "prompt" | "steer" | "followUp";
    readonly richText?: readonly import("@omp-studio/studio-protocol").RichTextPart[];
    readonly images?: ReadonlyArray<SubmittedImage>;
  };
  /** Run a supported command against the chosen child session. */
  "agent.command.invoke": { readonly agentId: string; readonly expectedGeneration: number; readonly command: string; readonly args?: string };
  "agent.view.focus": { readonly agentId: string | null };
  /** Stop a subagent. Confirmed in the Agent Hub dialog; Runtime does not issue a second gate. */
  "agent.kill": { readonly agentId: string; readonly expectedGeneration: number };
  /** Reattach a live session to a parked subagent. */
  "agent.revive": { readonly agentId: string; readonly expectedGeneration: number };
  /** Erase a terminal subagent record. Destructive: the Runtime issues a confirmation gate. */
  "agent.release": { readonly agentId: string; readonly expectedGeneration: number };
  /** Cancel a background job owned by the caller's subtree. */
  "job.cancel": { readonly jobId: string; readonly expectedGeneration: number };
}

/**
 * Value accepted by `interaction.respond`. Heterogeneous by nature
 * (select picks, editor text, approval payloads), hence the union.
 */
export type InteractionResponseValue =
  | string
  | boolean
  | ReadonlyArray<string>
  | Readonly<Record<string, unknown>>
  | FormSubmitValue;

export interface TurnPreferences {
  readonly mode?: "plan" | "goal" | "vibe" | "precise";
  /** Explicit /goal set starts a new objective even if Goal mode is already active (turn.submit v4). */
  readonly setGoal?: true;
  readonly model?: string;
  readonly thinking?: string;
  readonly manual?: boolean;
}
export type DraftWorktreeIntent =
  | { mode: "current" }
  | { mode: "create"; base: import("@omp-studio/studio-protocol").WorktreeBase; keepChanges: boolean; branch?: string };
export interface WorktreeLaunchState {
  phase: import("@omp-studio/studio-protocol").WorktreeCreateStatus["phase"] | "registering" | "opening-session" | "ready" | "cancelling" | "warning";
  startedAt: number;
  phases: readonly WorktreeLaunchState["phase"][];
  base?: import("@omp-studio/studio-protocol").WorktreeBase;
  sourceBranch?: string;
  project?: string;
  branch?: string;
  directory?: string;
  keepChanges?: boolean;
  completed?: number;
  total?: number;
  hook?: import("@omp-studio/studio-protocol").WorktreeCreateStatus["hook"];
  error?: string;
}
export type WorktreeLaunchAction = "cancelWorktree" | "continueHere" | "retryOpening" | "proceed";
export interface OutboxWorktreeLaunch {
  readonly state: WorktreeLaunchState;
  readonly actions: readonly WorktreeLaunchAction[];
}

export interface ConversationSubmission {
  /** Steer the active session through the delivery journal, independently of next-turn prompts. */
  readonly steer?: true;
  /** Only an explicitly requested, unchanged retry may reuse a failed ID. */
  readonly retry?: true;
  /** Deliver a quoted slash command as authored, without template or command expansion. */
  readonly literal?: true;
  readonly worktree?: DraftWorktreeIntent;
  readonly id: string;
  readonly draftId?: string;
  readonly sessionId?: SessionId;
  readonly threadId?: ThreadId;
  readonly workspaceId: WorkspaceId;
  readonly create?: CoreCommandInputMap["session.create"];
  readonly prompt: SubmittedPrompt;
  readonly preferences: TurnPreferences;
}
export interface OutboxEntry {
  /** Native admission is not a written user row. Keep the recovery copy until the matching row arrives. */
  readonly steering?: "direct" | "admitted";
  readonly revision?: number;
  readonly attempt?: number;
  /** Host-fixed first admission timestamp persisted in DeliveryJournal. */
  readonly submittedAt?: string;
  readonly itemId?: string;
  /** The original project stays stable when a worktree is selected. */
  readonly sourceWorkspaceId?: WorkspaceId;
  readonly launch?: OutboxWorktreeLaunch;
  readonly id: string;
  readonly draftId?: string;
  readonly sessionId?: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly phase: "queued" | "preparing" | "worktree" | "launch" | "cancelled" | "approval" | "paused" | "dispatching" | "submitted" | "failed" | "unknown" | "removed";
  readonly error?: string;
}
export interface OutboxControl {
  readonly id: string;
  readonly action: "cancel" | "reconcile" | "remove" | "resume" | WorktreeLaunchAction | "createWorktree" | "steer";
  /** Identifies a submit still in transit when its cancellation reaches the Host first. */
  readonly target?: Pick<ConversationSubmission, "workspaceId" | "sessionId" | "draftId">;
}
interface CoreCommandInputMap {
  "conversation.submit": ConversationSubmission;
  "conversation.outbox.control": OutboxControl;
  "canvas.project.create": { name: string; seedArtifactIds?: string[] };
  "canvas.project.rename": { projectId: string; name: string };
  "canvas.project.save": { projectId: string; document: CanvasDocument; baseRevision: number };
  "canvas.project.ensureSession": { projectId: string };
  "canvas.project.start": { projectId: string; nodeId: string; baseRevision: number; request: MediaRequest };
  "canvas.project.releaseRun": { projectId: string; jobId: string };
  "canvas.project.delete": { projectId: string; deleteArtifacts: boolean };
  "timeTravel.settings.set": Partial<TimeTravelSettings>;
  "timeTravel.cleanup": { readonly scope: "expired" | "all" };
  "timeTravel.restore": TimeTravelRestoreInput;
 "evaluations.openWorkspace": { id: string };
 "evaluations.prepare": { workspaceId: string; spec: EvaluationSpec };
 "evaluations.start": EvaluationStartInput;
 "evaluations.control": EvaluationControlInput;
 "evaluations.export": EvaluationExportInput;
 "evaluations.respond": { id: string; interactionId: string; leaseGeneration: number; decision: "submit" | "cancel"; value?: unknown };
  "artifacts.saveText": import("@omp-studio/studio-protocol").ArtifactTextInput;
  "artifacts.delete": { readonly artifactId: string };
  /** Install or update the trusted runtime (environment page action). */
  "runtime.install": { readonly channel?: RuntimeChannel };
  /**
   * Start or restart the managed Runtime under the active workspace.
   * Completes with the public connection facts so diagnostics can refresh
   * without a second round-trip. Default is a no-op when already connected;
   * `force: true` stops the live process and launches a new one.
   */
  "runtime.ensure": { readonly force?: boolean };
  /** Start a fresh project Agent session or a local Chat session with staged draft preferences. */
  "session.create": {
    readonly sessionKind?: SessionKind;
    readonly chatSystemPrompt?: ChatSystemPromptConfig;
    readonly noContextFiles?: boolean;
    readonly model?: string;
    readonly preset?: string;
    readonly sessionId?: string;
    readonly thinking?: SessionThinkingSelector;
    readonly approvalMode?: ApprovalMode;
  };
  /** Resume a thread from history or the home page. */
  "session.resume": { readonly threadId: ThreadId; readonly model?: string };
  /** Drop a thread. Destructive: the Host issues a one-time confirmation. */
  "session.drop": { readonly threadId: ThreadId };
  /**
   * Archive a thread: the Host moves the session JSONL (gzip) and its
   * artifacts into the OMP cold-archive tree. Reversible via
   * `session.unarchive`. If the session is the live Runtime session, the
   * Host aborts a streaming turn, switches the Runtime off that file, then
   * moves it.
   */
  "session.archive": { readonly threadId: ThreadId };
  /** Restore an archived thread back into the active sessions tree. */
  "session.unarchive": { readonly threadId: ThreadId };
  /**
   * Permanently delete a thread's session files and every related local
   * artifact (transcript, artifacts dir, telemetry record, thread binding,
   * session lease, pin entry). The Host evacuates a resident Runtime off the
   * file first. Destructive and irreversible; the Renderer confirms first.
   */
  "session.delete": { readonly threadId: ThreadId; readonly deleteManagedArtifacts?: boolean };
  /** Permanently delete a cold-archived thread while retaining its managed artifacts. */
  "session.deleteArchived": { readonly threadId: ThreadId };
  /** Answer an `interaction_required` prompt issued by the Host. */
  "interaction.respond": {
    readonly interactionId: InteractionId;
    /** Lease generation captured by the visible interaction card. */
    readonly leaseGeneration: number;
    readonly decision: "submit" | "cancel";
    readonly value?: InteractionResponseValue;
  };
  /**
   * Set the tool approval mode for every resident Runtime. The active
   * Runtime persists the mode to the OMP global configuration; sibling
   * resident Runtimes receive a non-persistent override.
   */
  "permissions.mode.set": {
    readonly mode: ApprovalMode;
  };
  /** Create or update a custom provider in models.yml. */
  "models.provider.upsert": ModelProviderUpsertInput;
  /** Remove a custom provider from models.yml. */
  "models.provider.delete": { readonly id: string; readonly expectedHash?: string };
  /** Persist a modelRoles assignment. Empty `selector` clears the role. */
  "models.roles.set": { readonly roleId: string; readonly selector: string };
  /** Replace the whole `modelRoles` map (YAML editor deletes included). */
  "models.roles.write": ModelRolesWriteInput;
  /** Create a custom role via `modelTags`. */
  "models.roles.create": ModelRoleCreateInput;
  /** Delete a custom role (`modelTags` + `modelRoles`). Built-in roles are rejected. */
  "models.roles.delete": { readonly roleId: string };
  /** Sets the preference only. Transcript selectors always use session.modelRoles.set. */
  "models.roleStorage.set": { readonly storage: import("./read-models.js").ModelRoleStorage };
  /** Persist `retry.fallbackChains` and optional `retry.fallbackRevertPolicy`. */
  "models.fallback.set": ModelFallbackSetInput;
  /** Persist `modelProviderOrder` (ambiguous model-id provider precedence). */
  "models.providerOrder.set": { readonly order: ReadonlyArray<string> };
  /** Enable/disable a provider via `disabledProviders` only. */
  "models.provider.setEnabled": ModelProviderSetEnabledInput;
  /** Replace models.yml from the source editor. Redacted apiKey values keep the previous secret. */
  "models.yml.write": {
    readonly fallbackImageCountBudget: number | "off" | null;
    readonly expectedHash?: string;
  } | {
    readonly text: string;
    readonly expectedHash?: string;
    /** When the form above is dirty, overlay this provider onto the parsed YAML before write. */
    readonly overlay?: ModelProviderUpsertInput;
  };
  /** Start an OAuth login through a short-lived OMP RPC sidecar. */
  "models.login.start": { readonly providerId: string; readonly loginId?: string };
  /** Soft-delete stored credentials for a provider in local `agent.db`. */
  "models.login.logout": { readonly providerId: string };
  /** Non-persisting connectivity smoke test against a provider endpoint. */
  "models.provider.test": ModelProviderTestInput;
  /** One-shot discovery HTTP probe. Does not write `models.db`. */
  "models.provider.probe": ModelProviderProbeInput;
  /** Refresh the current native registry; without a Runtime, refresh the CLI cache for a later session. */
  "models.discovery.refresh": EmptyInput;
  "models.catalog.refresh": EmptyInput;
  /** Persist the quick model-switch rotation order into config.yml. */
  "models.cycleOrder.set": { readonly order: ReadonlyArray<string> };
  /** Targeted web-search config write (web_search.* / providers.webSearch* / searxng.* / exa.*). */
  "models.webSearch.set": ModelWebSearchSetInput;
  /** Deprecated: use search.credentials.set; disk writes are rejected. */
  "models.webSearch.credential.set": ModelWebSearchCredentialSetInput;
  /** Deprecated: use search.credentials.remove with a credential id. */
  "models.webSearch.credential.remove": ModelWebSearchCredentialRemoveInput;
  /** Activate a known workspace (Host-owned registry; never a path). */
  "workspace.open": { readonly workspaceId: WorkspaceId };
  "workspace.openPath": { readonly path: string };
  /** Open the system directory picker and register the chosen folder. */
  "workspace.pick": { readonly name?: string };
  /** Forget unavailable registry records; project and session files stay intact. */
  "workspace.forgetUnavailable": EmptyInput;
  /** Remove one registry record; project and session files stay intact. */
  "workspace.remove": { readonly workspaceId: WorkspaceId; readonly deleteSessions?: boolean };
  "workspace.move": { readonly workspaceId: WorkspaceId; readonly destination: string };
  /** Create an empty file inside the selected workspace. */
  "workspace.file.create": { readonly workspaceId: WorkspaceId; readonly path: string };
  "workspace.file.writeText": import("./files.js").WorkspaceFileWrite;
  "fs.file.writeText": import("./system-files.js").SystemFileWrite;
  "fs.directory.create": { readonly parent: string; readonly name: string };
  "fs.rename": { readonly path: string; readonly name: string };
  "fs.trash": { readonly paths: readonly string[] };
  /** Create a directory inside the selected workspace. */
  "workspace.directory.create": { readonly workspaceId: WorkspaceId; readonly path: string };
  /**
   * Whole-package plugin enable/disable: whether the plugin enters the
   * Runtime session. Never uninstalls or touches node_modules. Writes the
   * OMP-native files (installed_plugins.json / omp-plugins.lock.json /
   * plugin-overrides.json) so `skills.get` reflects the change immediately.
   */
  "plugins.setEnabled": {
    readonly name: string;
    readonly enabled: boolean;
    /** Which inventory scope to edit; resolved by the Host when omitted. */
    readonly scope?: "user" | "project";
  };
  /**
   * Whole-skill enable/disable: toggles the SKILL.md frontmatter `enabled`
   * field of the winning skill record. `skills.get` reflects the change
   * immediately; builtin skills cannot be toggled.
   */
  "skills.setEnabled": SkillSelector & { readonly enabled: boolean };
  /**
   * Enable/disable a configured MCP server in OMP-native mcp.json
   * (and user-level disabledServers / enabledServers). Reflects in `mcp.get`
   * immediately; Runtime reconnect is `new-session`.
   */
  "mcp.setEnabled": {
    readonly name: string;
    readonly enabled: boolean;
    readonly scope?: "user" | "project";
  };
  "mcp.setInstructions": {
    readonly name: string;
    readonly enabled: boolean;
    readonly scope: "user" | "project";
  };
  /** Open the discovered skill directory without exposing its path. */
  "skills.reveal": SkillSelector;
  /**
   * Open the native OMP skills root (user `~/.omp/agent/skills` or project
   * `.omp/skills`) in the system file manager. Creates the directory if missing.
   */
  "skills.revealRoot": {
    readonly scope?: "user" | "project";
  };
  /**
   * Re-scan configured MCP inventory from disk. Does not reconnect a live
   * Runtime MCPManager (`runtimeEffect: new-session`).
   */
  "mcp.refresh": {
    readonly name?: string;
  };
  /**
   * One-shot Host probe: JSON-RPC `initialize` + `tools/list`. Secrets stay
   * in the adapter; the receipt never includes command, URL, or headers.
   */
  "mcp.test": {
    readonly name: string;
    readonly scope?: "user" | "project";
  };
  /** Create or replace a user/project `.omp/agents/*.md` definition. */
  "agents.definition.upsert": AgentDefinitionUpsertInput;
  /** Remove a user/project task-agent file. Bundled/plugin agents cannot be deleted. */
  "agents.definition.delete": AgentDefinitionDeleteInput;
  /** Persist per-agent overlays in config.yml (disable / model / prewalk / advisor). */
  "agents.definition.configure": AgentDefinitionConfigureInput;
  /** Open the native `omp stats` dashboard in the default browser. */
  "usage.openDashboard": EmptyInput;
  /** Execute one strictly typed Host-owned Git operation. */
  "git.execute": GitExecuteInput;
  /** Execute one strictly typed GitHub CLI operation. */
  "github.execute": GitHubExecuteInput;
  // Runtime control commands share the same accepted/receipt lifecycle. Their
  // terminal state is observed through events, so the result is the current
  // public Runtime snapshot.
}

export type CommandInputMap = CoreCommandInputMap & RuntimeCommandInputMap;

interface CoreCommandResultMap {
  "conversation.submit": OutboxEntry;
  "conversation.outbox.control": OutboxEntry;
  "canvas.project.create": { project: CanvasProject };
  "canvas.project.rename": { project: CanvasProject };
  "canvas.project.save": { project: CanvasProject; revision: number };
  "canvas.project.ensureSession": { project: CanvasProject; sessionId: string };
  "canvas.project.start": { binding: CanvasRunBinding };
  "canvas.project.releaseRun": { released: true };
  "canvas.project.delete": { projectId: string; deleted: true };
  "timeTravel.settings.set": TimeTravelSettings;
  "timeTravel.cleanup": { readonly removed: number };
  "timeTravel.restore": TimeTravelRestoreResult;
 "evaluations.openWorkspace": { opened: true };
 "evaluations.prepare": EvaluationPlan;
 "evaluations.start": EvaluationRecord;
 "evaluations.control": EvaluationRecord;
 "evaluations.export": EvaluationExportResult;
 "evaluations.respond": { responded: true };
  "artifacts.saveText": import("@omp-studio/studio-protocol").ArtifactRecord;
  "artifacts.delete": { readonly deleted: true; readonly artifactId: string };
  "runtime.install": RuntimeInstallState;
  "runtime.ensure": RuntimeConnection;
  "session.create": OperatorStateSnapshot;
  "session.resume": OperatorStateSnapshot;
  "session.drop": OperatorStateSnapshot;
  "session.archive": ConfigWriteResult;
  "session.unarchive": ConfigWriteResult;
  /** `cleanup: "partial"` means some native history/stats or artifact residue may remain; `message` says which. */
  "session.delete": ConfigWriteResult & { readonly cleanup?: "complete" | "partial" };
  "session.deleteArchived": ConfigWriteResult & { readonly cleanup?: "complete" | "partial" };
  "interaction.respond": OperatorStateSnapshot;
  "permissions.mode.set": {
    readonly mode: ApprovalMode;
    readonly syncStatus: "complete" | "partial";
    readonly appliedSessions: number;
    readonly failedSessions: number;
  };
  "models.provider.upsert": ConfigWriteResult;
  "models.provider.delete": ConfigWriteResult;
  "models.provider.setEnabled": ConfigWriteResult;
  "models.roles.set": ConfigWriteResult;
  "models.roles.write": ConfigWriteResult;
  "models.roles.create": ConfigWriteResult;
  "models.roles.delete": ConfigWriteResult;
  "models.roleStorage.set": ConfigWriteResult;
  "models.fallback.set": ConfigWriteResult;
  "models.providerOrder.set": ConfigWriteResult;
  "models.yml.write": ConfigWriteResult;
  "models.login.start": ConfigWriteResult;
  "models.login.logout": ConfigWriteResult;
  "models.provider.test": ModelProviderTestResult;
  "models.provider.probe": ModelDiscoveryResult;
  "models.discovery.refresh": ConfigWriteResult;
  "models.catalog.refresh": ModelCatalogRefreshResult;
  "models.cycleOrder.set": ConfigWriteResult;
  "models.webSearch.set": ConfigWriteResult;
  "models.webSearch.credential.set": ConfigWriteResult;
  "models.webSearch.credential.remove": ConfigWriteResult;
  "workspace.open": WorkspaceListReadModel;
  "workspace.openPath": WorkspaceListReadModel;
  "workspace.pick": WorkspaceListReadModel;
  "workspace.forgetUnavailable": WorkspaceListReadModel;
  "workspace.remove": WorkspaceListReadModel;
  "workspace.move": WorkspaceListReadModel;
  "workspace.file.create": WorkspaceFileMutationResult;
  "workspace.file.writeText": import("./files.js").WorkspaceFileSaveResult;
  "fs.file.writeText": import("./system-files.js").SystemFileSaveResult;
  "fs.directory.create": import("./system-files.js").SystemFileMutationResult;
  "fs.rename": import("./system-files.js").SystemFileMutationResult;
  "fs.trash": { readonly paths: readonly string[] };
  "workspace.directory.create": WorkspaceFileMutationResult;
  "plugins.setEnabled": ConfigWriteResult;
  "skills.setEnabled": ConfigWriteResult;
  "skills.reveal": ConfigWriteResult;
  "skills.revealRoot": ConfigWriteResult;
  "mcp.setEnabled": ConfigWriteResult;
  "mcp.setInstructions": ConfigWriteResult;
  "mcp.refresh": ConfigWriteResult;
  "mcp.test": McpTestResult;
  "agents.definition.upsert": ConfigWriteResult;
  "agents.definition.delete": ConfigWriteResult;
  "agents.definition.configure": ConfigWriteResult;
  "usage.openDashboard": ConfigWriteResult;
  "git.execute": GitOperationResult;
  "github.execute": GitHubOperationResult;
}

/**
 * Enriched `operator.invoke` completion: the Runtime's command output lines
 * and raw command result travel beside the post-command state snapshot so
 * surfaces (e.g. conversation export) can surface real operator feedback
 * instead of a bare snapshot.
 */
export interface OperatorInvokeOutcome {
  readonly snapshot: OperatorStateSnapshot;
  readonly output: ReadonlyArray<string>;
  readonly result: unknown;
}

/**
 * `session.tree.navigate` returns the post-command
 * snapshot plus the editor fill-back (text and optional images). Images
 * travel only on this receipt; the public transcript still strips them.
 */
export interface SessionTreeCommandOutcome {
  readonly snapshot: OperatorStateSnapshot;
  readonly cancelled?: boolean;
  readonly sessionId?: string;
  readonly editorText?: string;
  readonly editorRichText?: readonly RichTextPart[];
  readonly editorImages?: ReadonlyArray<PromptImageInput>;
  readonly leafId?: string | null;
  readonly aborted?: boolean;
  readonly askReanswerCommitted?: boolean;
}

/**
 * `btw.ask` completion. The snapshot is the usual post-command Runtime state;
 * `branchToken` is the one-shot authorization for a later `btw.branch` and is
 * deliberately absent from the `btw.changed` event stream.
 */
export interface BtwAskOutcome {
  readonly topicId?: string;
  readonly queued?: boolean;
  readonly snapshot: OperatorStateSnapshot;
  readonly ephemeralId: string;
  readonly branchToken: string;
  readonly status: "running";
}

/**
 * `btw.branch` completion. `branched: false` means the Runtime declined (stale
 * token, answer no longer complete, session moved on); `reason` carries the
 * Runtime's own wording so the surface does not have to guess.
 */
export interface BtwBranchOutcome {
  readonly snapshot: OperatorStateSnapshot;
  readonly branched: boolean;
  readonly newSessionId?: string;
  readonly newLeafId?: string;
  readonly reason?: string;
}

/**
 * `core.continue` completion. `restored` means load recovery had an unfinished
 * turn to go on with; `continue` is the hidden synthetic continue; `none` means
 * there was nothing to resume (or the Runtime refused because the tail is not
 * an interrupted turn), so the surface can say so instead of failing silently.
 */
export interface ContinueTurnOutcome {
  readonly started: boolean;
  readonly mode: "restored" | "continue" | "none";
}

export interface TanStartOutcome extends OperatorStateSnapshot {
  readonly jobId: JobId;
  readonly agentId: AgentId;
  readonly status: "running";
  readonly tan?: TanSessionView;
}

export interface SessionForkOutcome extends SessionForkResult {
  /** Present for a Chat fork into a code project. */
  readonly newWorkspaceId?: WorkspaceId;
  readonly snapshot: OperatorStateSnapshot;
}

export interface SessionRewindOutcome extends SessionRewindResult {
  readonly snapshot: OperatorStateSnapshot;
}

/** A user-row receipt is independent of model completion. Absent on legacy Runtimes. */
export interface SubmissionReceipt {
  readonly clientSubmissionId: string;
  readonly itemId?: string;
  readonly delivery: "written" | "not-written" | "pending";
  readonly duplicate?: boolean;
  readonly error?: string;
}

export type CommandResultMap = CoreCommandResultMap & ModelServicesCommandResultMap & {
  [K in Exclude<
    keyof RuntimeCommandInputMap,
    | EvaluationOperation["kind"]
    | keyof ModelServicesCommandInputMap
    | "operator.invoke"
    | "session.fork"
    | "session.rewind.execute"
    | "session.rewind.undo"
    | "session.tree.navigate"
    | WorkbenchOperation["kind"]
    | UpgradeOperation["kind"]
    | "tan.start"
    | "btw.ask"
    | "btw.branch"
    | "runtime.settings.get"
    | "runtime.settings.set"
    | "mode.plan.review.saveAndQuit"
    | "core.continue" | "core.abort"
    | "turn.submit" | "core.prompt" | "core.steer"
  >]: OperatorStateSnapshot;
} & {
  [K in "turn.submit" | "core.prompt" | "core.steer"]: OperatorStateSnapshot & { readonly submission?: SubmissionReceipt };
} & {
  [K in EvaluationOperation["kind"]]: EvaluationCommandOutcome;
} & {
  [K in Exclude<WorkbenchOperation["kind"], SecretsQueryKind | WorkbenchQueryKind>]: { readonly snapshot: OperatorStateSnapshot; readonly result: WorkbenchResultMap[K] };
} & {
  [K in UpgradeOperation["kind"]]: { readonly snapshot: OperatorStateSnapshot; readonly result: UpgradeResultMap[K] };
} & {
  "core.abort": OperatorStateSnapshot | { readonly snapshot: OperatorStateSnapshot; readonly withdrawn: SessionEditorRestore };
  "operator.invoke": OperatorInvokeOutcome;

  "tan.start": TanStartOutcome;
  "session.fork": SessionForkOutcome;
  "session.rewind.execute": SessionRewindOutcome;
  "session.rewind.undo": SessionRewindOutcome;
  "session.tree.navigate": SessionTreeCommandOutcome;
  "btw.ask": BtwAskOutcome;
  "btw.branch": BtwBranchOutcome;
  "runtime.settings.get": StudioRuntimeSettingsGetResult;
  "runtime.settings.set": StudioRuntimeSettingsSetResult;
  "mode.plan.review.saveAndQuit": StudioPlanSaveAndQuitResult;
  "core.continue": ContinueTurnOutcome;
};

export type EvaluationCommandOutcome = { readonly snapshot: OperatorStateSnapshot; readonly result: unknown };

export type CommandName = keyof CommandInputMap & keyof CommandResultMap;
export type CommandInput<TName extends CommandName> = CommandInputMap[TName];
export type CommandResult<TName extends CommandName> = CommandResultMap[TName];

export type ClientErrorCode =
  | "UNAVAILABLE"
  | "INVALID_ARGUMENT"
  | "COMMAND_UNKNOWN"
  | "STALE_EPOCH"
  | "STATE_VERSION_CONFLICT"
  | "CAPABILITY_UNAVAILABLE"
  | "RESYNC_REQUIRED"
  | "TRANSPORT_ERROR"
  | "OUTCOME_UNKNOWN"
  | "INTERNAL_ERROR"
  | "BUSY_STREAMING"
  | "BUSY_COMPACTING"
  | "REWIND_CONFLICT"
  | "CURSOR_STALE";

export interface ClientError {
  readonly code: ClientErrorCode;
  readonly reason?: "diffTooLarge" | "fileFrameTooLarge";
  readonly message: string;
}

/** Semantic query envelope sent to the transport (FRONTEND_INTEGRATION.md §9.1). */
export interface ClientQueryRequest<TName extends QueryName = QueryName> {
  readonly queryName: TName;
  readonly input: QueryInput<TName>;
}

/** Semantic query response: either the exact result or a typed error. */
export type ClientQueryResponse<TName extends QueryName = QueryName> =
  | { readonly ok: true; readonly queryName: TName; readonly result: QueryResult<TName> }
  | { readonly ok: false; readonly queryName: TName; readonly error: ClientError };

/**
 * Semantic command envelope sent to the transport. `requestId` is the
 * client-generated correlation id: the Host must echo it back unchanged in
 * every acknowledgement/receipt so client-side entries stay keyed to it.
 */
export interface ClientCommandRequest<TName extends CommandName = CommandName> {
  readonly commandName: TName;
  readonly input: CommandInput<TName>;
  readonly idempotencyKey: IdempotencyKey;
  readonly requestId: CommandRequestId;
}

/**
 * Transport acknowledgement for a command. `accepted` means the Host took
 * the request — never that it succeeded. Terminal success arrives only via
 * `CommandReceipt` (`completed`/`failed`/`rejected`/`outcome_unknown`).
 */
export interface ClientCommandAccepted<TName extends CommandName = CommandName> {
  readonly commandName: TName;
  readonly requestId: CommandRequestId;
  readonly status: "accepted";
  readonly acceptedAt: string;
}
