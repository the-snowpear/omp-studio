import type { ModelRequestOptions } from "./model-request-options.js";
import type { ModelThinkingConfig } from "./model-thinking.js";
import type { ManagedSkillProvenanceView } from "@omp-studio/studio-protocol";
import type { ModelAuthProviderSummary, ProviderEngineDetection, RuntimeModelDiscovery, RuntimeModelPricingStatus, RuntimeModelThinking } from "@omp-studio/studio-protocol";
import type { ModelParameterValues, ModelParameterSources, ModelCatalogStatus } from "./model-adaptation.js";
/**
 * Public read models for the P0 surface: environment, capability, diagnostic,
 * session history and home pages (FRONTEND_INTEGRATION.md §12.1).
 *
 * Every model exposes only safe display facts: opaque identities, epochs,
 * versions and pre-redacted text. Workspace roots are explicit display metadata;
 * system browsing has its own fs.* contracts. Private Runtime paths, process
 * handles, private endpoints, tokens and secrets are never exposed implicitly.
 */

import type {
  OperatorStateSnapshot,
  SessionKind,
  SessionTitleSource,
  StudioRuntimeSettingsSnapshot,
  RuntimeRejectionCode,
} from "@omp-studio/studio-protocol";

/** Runtime settings projection carried by an optional snapshot field. */
export type RuntimeSettingsReadModel = StudioRuntimeSettingsSnapshot;

import type {
  AuthorityEpoch,
  AuthorityId,
  DiagnosticEntryId,
  EnvironmentId,
  HistoryEntryId,
  RuntimeEpoch,
  RuntimeId,
  SessionId,
  ThreadId,
  WorkspaceId,
} from "./ids.js";

/** Platform family, mirroring the public PlatformPort union. Never implies a path. */
export type PlatformId = "win32" | "darwin" | "linux";

/** CPU architecture of the running platform. */
export type ArchId = "x64" | "arm64";

/**
 * Public (non-secret) part of the Host authority identity. The Renderer may
 * display and compare it; it never includes endpoints, tokens or process
 * information.
 */
export interface PublicAuthorityIdentity {
  readonly authorityId: AuthorityId;
  readonly authorityEpoch: AuthorityEpoch;
}

export type RuntimeConnectionStatus = "connecting" | "connected" | "disconnected" | "unavailable";

export type RuntimeClassification =
  | "unavailable"
  | "managed"
  | "compatible-system"
  | "limited-system"
  | "rejected";

export type RuntimeBackend = "studio-host" | "rpc-ui" | "acp";

/**
 * Why a Runtime never connected (`status === "unavailable"`). Closed union
 * so the Renderer can map to copy without parsing Host English sentences.
 * Present only with `unavailableReason`; never a path, PID or endpoint.
 */
export type RuntimeUnavailableCode =
  | "no-workspace"
  | "workspace-unusable"
  | "not-installed"
  | "resolution-rejected"
  | "resolution-limited"
  | "launch-failed"
  | "handshake-timeout"
  | "spawn-failed"
  | "exited-before-ready"
  | "not-wired";

/**
 * Why a previously connected Runtime dropped (`status === "disconnected"`).
 * Closed union so the Renderer can map copy without parsing Host sentences.
 * Present only with `disconnectReason`; never a path, PID or endpoint.
 */
export type RuntimeDisconnectCode =
  | "pipe-closed"
  | "process-exit"
  | "lease-lost"
  | "host-stop";

/**
 * Automatic relaunch after an unexpected drop. Present on a disconnected
 * connection so the Renderer can explain why a manual reconnect is still
 * needed. Never a path or PID.
 */
export type RuntimeAutoRespawnStatus = "scheduled" | "failed" | "exhausted";

/**
 * Runtime connection facts exposed to the Renderer. Carries only public
 * display facts: opaque identity, epochs, backend and versions. Never
 * carries the runtime PID, process handle, private endpoint or session
 * file path.
 */
export interface RuntimeConnection {
  readonly status: RuntimeConnectionStatus;
  readonly classification: RuntimeClassification;
  /** A current handshake and matching session snapshot exist. Older Hosts omit this fact. */
  readonly sessionBound?: boolean;
  /** Opaque runtime identity; present once a runtime has been selected. */
  readonly runtimeId?: RuntimeId;
  /** Monotonic runtime generation; isolates stale runtime state and events. */
  readonly runtimeEpoch?: RuntimeEpoch;
  readonly backend?: RuntimeBackend;
  readonly runtimeVersion?: string;
  readonly upstreamVersion?: string;
  readonly upstreamCommit?: string;
  /** Present only when classification is "rejected". Safe, pre-redacted text. */
  readonly rejectionReason?: string;
  /**
   * Present when `status` is `"unavailable"` and the Host knows why.
   * Closed code for UI mapping; optional next to a pre-redacted sentence.
   */
  readonly unavailableCode?: RuntimeUnavailableCode;
  /** Stable resolver classification when the candidate was rejected. */
  readonly rejectionCode?: RuntimeRejectionCode;
  /** Safe, pre-redacted sentence explaining why the Runtime never connected. */
  readonly unavailableReason?: string;
  /**
   * Present when `status` is `"disconnected"` and the Host knows why.
   * Closed code for UI mapping; optional next to a pre-redacted sentence.
   */
  readonly disconnectCode?: RuntimeDisconnectCode;
  /** Safe, pre-redacted sentence explaining why the Runtime dropped. */
  readonly disconnectReason?: string;
  /** Structured child exit status when the disconnect was caused by a process exit. */
  readonly exitCode?: number | null;
  readonly exitSignal?: string | null;
  /** ISO timestamp of the drop; present with `disconnectCode` when known. */
  readonly disconnectedAt?: string;
  /** Automatic relaunch outcome after an unexpected drop. */
  readonly autoRespawn?: RuntimeAutoRespawnStatus;
}

/**
 * What the current surface (Desktop shell or local WebUI) may expose.
 * `terminalAttach`, `previewInput` and `fileReveal` default to off and are
 * only granted per surface policy (FRONTEND_INTEGRATION.md §10).
 */
export interface SurfaceCapabilities {
  readonly terminalAttach: boolean;
  readonly fileReveal: boolean;
  readonly previewInput: boolean;
  readonly openExternal: boolean;
}

export type RuntimeInstallStatus =
  | "not-installed"
  | "installing"
  | "installed"
  | "update-available"
  | "failed";

export type SignatureStatus = "verified" | "unverified" | "unknown";

/**
 * Runtime installer facts for the environment page. Never carries install
 * or fallback paths.
 */
export interface RuntimeInstallState {
  readonly status: RuntimeInstallStatus;
  /** Currently installed runtime version, when one exists. */
  readonly version?: string;
  /**
   * Newest locally discovered signed artifact version. Present when a
   * probe found an artifact (installable or newer than `version`).
   * Never a path.
   */
  readonly availableVersion?: string;
  readonly signature: SignatureStatus;
  /** Safe, pre-redacted message (e.g. a failure reason). */
  readonly message?: string;
}

/** Environment page read model: platform, authority, runtime and installer. */
export interface EnvironmentReadModel {
  readonly platform: PlatformId;
  readonly arch: ArchId;
  readonly authority: PublicAuthorityIdentity;
  readonly runtime: RuntimeConnection;
  readonly installer: RuntimeInstallState;
}

export type DiagnosticLevel = "info" | "warning" | "error";

export type DiagnosticScope = "host" | "runtime" | "bridge" | "installer";

export interface DiagnosticEntry {
  readonly entryId: DiagnosticEntryId;
  readonly scope: DiagnosticScope;
  readonly level: DiagnosticLevel;
  /** Pre-redacted text, safe to display and copy verbatim. */
  readonly message: string;
  /**
   * Structured detail values, already redacted at the Host boundary.
   * Kept as a value record because diagnostic payloads are heterogeneous;
   * every other shape in this contract is exact.
   */
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
}

/** Diagnostics page read model. `redacted` is a contract guarantee. */
export interface DiagnosticReadModel {
  readonly generatedAt: string;
  readonly authority: PublicAuthorityIdentity;
  readonly entries: ReadonlyArray<DiagnosticEntry>;
  readonly redacted: true;
}

export type SessionHistoryStatus = "active" | "archived" | "closed";

export interface SessionHistoryBranchSummary {
  readonly branchId: string;
  readonly sessionId?: SessionId;
  readonly leafId?: string;
  readonly parentBranchId?: string;
  readonly depth: number;
  readonly firstPrompt: string;
  readonly lastActiveAt: string;
  readonly isActive: boolean;
}

/** One session-history row: opaque ids plus a safe, path-free summary. */
export interface SessionHistoryEntry {
  readonly historyId: HistoryEntryId;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly forkPointId?: string;
  /** Parent path whose unique suffix contains the saved fork point. */
  readonly originLeafId?: string;
  readonly branchCount?: number;
  readonly branches?: readonly SessionHistoryBranchSummary[];
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly sessionId?: SessionId;
  readonly sessionKind?: SessionKind;
  /** Safe persisted title; absent while native OMP still considers the session untitled. */
  readonly title?: string;
  /** Safe summary snippet; never a path. */
  readonly summary?: string;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly messageCount: number;
  readonly status: SessionHistoryStatus;
  /** OMP v18 global session pin state; optional for older Hosts. */
  readonly pinned?: boolean;
  readonly waitingForApproval?: boolean;
  /** True when the active branch's tail assistant message stopped with an API error. */
  readonly lastTurnError?: boolean;
  /** Session this conversation was forked from; the sidebar nests it under that row. */
  readonly forkedFromSessionId?: SessionId;
}

export interface SessionHistoryMatch {
  readonly workspaceId: WorkspaceId;
  readonly workspaceName: string;
  readonly entry: SessionHistoryEntry;
}

/** A known session must resolve to one owner. Prefix matches are for search only. */
export function exactHistoryEntry(matches: readonly SessionHistoryMatch[], sessionId: string, workspaceId?: WorkspaceId) {
  let found: SessionHistoryEntry | undefined;
  for (const match of matches) {
    if (match.entry.sessionId !== sessionId || (workspaceId !== undefined && workspaceId !== match.workspaceId)) continue;
    if (found) return undefined;
    found = match.entry;
  }
  return found;
}

export interface SessionHistoryReadModel {
  readonly entries: ReadonlyArray<SessionHistoryEntry>;
  readonly total: number;
}

export type HistoryCatalogChangeReason =
  | "created"
  | "updated"
  | "title"
  | "archived"
  | "unarchived"
  | "deleted"
  | "pinned"
  | "moved"
  | "branches"
  | "external";

export interface HistoryCatalogChange {
  /** Global fallback revision when `workspaceId` is omitted (e.g. global pin rebuild). */
  readonly globalRevision: number;
  /** Affected workspace; omitted for cross-workspace global changes. */
  readonly workspaceId?: WorkspaceId;
  /** Monotonic per-workspace revision for lightweight directory index changes. */
  readonly workspaceRevision?: number;
  /** Monotonic per-workspace revision for branch/path detail changes. */
  readonly detailsRevision?: number;
  /** Hint of affected sessions (up to 32; omitted when more changed). */
  readonly sessionIds?: readonly SessionId[];
  readonly reason: HistoryCatalogChangeReason;
}

/** Encoded JSON byte budget for one `history.directoryIndex` chunk (256 KiB). */
export const DIRECTORY_INDEX_MAX_ENCODED_BYTES = 256 * 1024;
export const DIRECTORY_INDEX_DEFAULT_LIMIT = 800;

export interface SessionDirectoryIndexInput {
  readonly workspaceId: WorkspaceId;
  readonly status?: "active" | "archived";
  /** Snapshot token issued by chunk 1 when continuing a multi-chunk read. */
  readonly snapshotId?: string;
  readonly cursor?: string;
  /** Soft item cap per chunk (default 800; bounded dynamically by 256 KiB UTF-8 JSON). */
  readonly limit?: number;
  /** Specific sessions to ensure are returned in `extraEntries` on chunk 1 (max 64). */
  readonly includeSessionIds?: readonly SessionId[];
}

/** Fixed-width lightweight directory entry; omits variable-length `branches[]` and `summary`. */
export interface SessionDirectoryIndexEntry {
  readonly historyId: HistoryEntryId;
  readonly threadId: ThreadId;
  readonly sessionId: SessionId;
  readonly sessionKind?: SessionKind;
  readonly title?: string;
  readonly status: SessionHistoryStatus;
  readonly pinned: boolean;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly waitingForApproval?: boolean;
  readonly lastTurnError?: boolean;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly forkedFromSessionId?: SessionId;
  readonly forkPointId?: string;
  readonly originLeafId?: string;
  /** Count of expandable local in-session history branches (0 when linear). */
  readonly localBranchCount: number;
}

export interface SessionDirectoryIndexResult {
  readonly workspaceId: WorkspaceId;
  readonly authorityId: AuthorityId;
  readonly authorityEpoch: AuthorityEpoch;
  /** Present only when `nextCursor` is set (bounded immutable snapshot, max 16 / TTL 30s). */
  readonly snapshotId?: string;
  /** Per-workspace monotonic revision (Project A writes never bump Project B). */
  readonly workspaceRevision: number;
  /** Per-workspace branch-details revision (detects path changes even at constant branch count). */
  readonly detailsRevision: number;
  readonly entries: readonly SessionDirectoryIndexEntry[];
  /** Extra entries matching `includeSessionIds` (plus required ancestors) outside `entries`. */
  readonly extraEntries: readonly SessionDirectoryIndexEntry[];
  /** Total physical sessions in this workspace matching `status`. */
  readonly totalSessions: number;
  readonly nextCursor?: string;
}

/** Encoded JSON byte budget for one `history.directoryDetails` response (256 KiB). */
export const DIRECTORY_DETAILS_MAX_ENCODED_BYTES = 256 * 1024;

export interface SessionDirectoryDetailsInput {
  readonly workspaceId: WorkspaceId;
  /** Sessions whose local branch paths should be loaded (max 16). */
  readonly sessionIds: readonly SessionId[];
  readonly branchCursor?: string;
  readonly maxEncodedBytes?: number;
}

export interface SessionDirectoryDetailRow {
  readonly sessionId: SessionId;
  readonly branches: readonly SessionHistoryBranchSummary[];
  readonly nextBranchCursor?: string;
  readonly truncatedBranches?: boolean;
}

export interface SessionDirectoryDetailsResult {
  readonly workspaceId: WorkspaceId;
  readonly detailsRevision: number;
  readonly rows: readonly SessionDirectoryDetailRow[];
}

/** Why a resident session is waiting for the operator, when it is waiting. */
export type ResidentWaitKind = "approval" | "ask" | "plan";

/** Lifecycle phase of a Runtime session resident in the Host broker. */
export type ResidentSessionPhase = "idle" | "running" | "compacting" | "waiting";

/** Stable across publications of the same wait or terminal turn. */
export interface ResidentAttention {
  readonly terminal?: { readonly id: string; readonly kind: "completed" | "error" };
  readonly wait?: { readonly id: string; readonly kind: ResidentWaitKind | "pty"; readonly itemKey?: string };
  readonly ptyWaiting?: boolean;
}

/** Public broker row for one resident Runtime session. */
export interface ResidentSessionRow {
  readonly sessionId: SessionId;
  readonly sessionKind?: SessionKind;
  readonly workspaceId: WorkspaceId;
  readonly phase: ResidentSessionPhase;
  readonly pendingMessages: number;
  readonly waitKind?: ResidentWaitKind;
  readonly attention?: ResidentAttention;
  /** Present when the resident Worker knows whether the last turn stopped due to an API error. */
  readonly lastTurnError?: boolean;
  /** How the last turn on the active branch ended; absent before any turn or on older Runtimes. */
  readonly lastTurnOutcome?: "completed" | "interrupted";
  /** Latest in-memory session title observed from the resident Worker. */
  readonly title?: string;
  readonly titleSource?: SessionTitleSource;
  readonly lastActivityAt: string;
}

/** Authority-level overview of Runtime sessions resident in the Host broker. */
export interface ResidentsReadModel {
  readonly residents: ReadonlyArray<ResidentSessionRow>;
  readonly activeSessionId?: SessionId;
  readonly generatedAt: string;
}

/** Fields used by directory rows. Attention cycles and activity timestamps
 * have separate owners and do not participate in directory sorting here. */
export function sameResidentState(a: ResidentSessionRow, b: ResidentSessionRow): boolean {
  return a === b || (a.sessionId === b.sessionId && a.workspaceId === b.workspaceId &&
    a.sessionKind === b.sessionKind && a.phase === b.phase && a.pendingMessages === b.pendingMessages &&
    a.waitKind === b.waitKind && a.lastTurnError === b.lastTurnError && a.lastTurnOutcome === b.lastTurnOutcome &&
    a.title === b.title && a.titleSource === b.titleSource);
}

/** Broker and facade publish the same transitions. A timestamp alone is not
 * an event, but two consecutive waits of the same kind can be distinct. */
export function residentsEqual(left: ResidentsReadModel | undefined, right: ResidentsReadModel): boolean {
  if (!left || left.activeSessionId !== right.activeSessionId || left.residents.length !== right.residents.length) return false;
  return left.residents.every((row, index) => {
    const next = right.residents[index]!;
    if (!sameResidentState(row, next)) return false;
    const a = row.attention, b = next.attention;
    return a === b || (!!a && !!b && a.terminal?.id === b.terminal?.id && a.terminal?.kind === b.terminal?.kind &&
      a.wait?.id === b.wait?.id && a.wait?.kind === b.wait?.kind && a.wait?.itemKey === b.wait?.itemKey &&
      a.ptyWaiting === b.ptyWaiting);
  });
}

/** Recent thread row for the home page: opaque id plus a safe title. */
export interface RecentThread {
  readonly threadId: ThreadId;
  /** Absent until native OMP persists a session title. */
  readonly title?: string;
  readonly lastActiveAt: string;
}

/**
 * One workspace row for the workbench/home surfaces. Carries the opaque
 * workspace id, a basename display name, the last-open timestamp and the
 * canonical root for display.
 *
 * `root` is the folder the operator picked in the system dialog, shown back
 * to them as an address. Workspace file/tree operations still resolve against
 * the Host registry and enforce containment. The separate fs.* service accepts
 * user-selected absolute paths and owns its own access checks.
 */
export interface WorkspaceRecord {
  readonly workspaceId: WorkspaceId;
  /** Basename only; the display name. */
  readonly name: string;
  /** Canonical workspace root for display. Absent on older Hosts. */
  readonly root?: string;
  readonly lastOpenedAt: string;
  readonly active: boolean;
  /** The registered directory is currently missing, inaccessible or unusable. */
  readonly unavailable?: true;
}

/** Workspace inventory read model; the active workspace is optional. */
export interface WorkspaceListReadModel {
  readonly workspaces: ReadonlyArray<WorkspaceRecord>;
  readonly activeWorkspaceId?: WorkspaceId;
  /** Local Chat capability and identity. Its managed directory is kept private. */
  readonly chatWorkspaceId?: WorkspaceId;
}

/** A workspace-relative Explorer node. Absolute browsing belongs to the separate fs.* contracts. */
export interface WorkspaceFileNode {
  readonly type: "file" | "dir";
  readonly name: string;
  /** Normalized workspace-relative path (forward slashes). */
  readonly path: string;
  readonly children?: ReadonlyArray<WorkspaceFileNode>;
}

/** Current file tree for a registered workspace. */
export interface WorkspaceFileTreeReadModel {
  readonly workspaceId: WorkspaceId;
  readonly nodes: ReadonlyArray<WorkspaceFileNode>;
}

/** Terminal result for a workspace file mutation. */
export interface WorkspaceFileMutationResult {
  readonly applied: boolean;
  readonly kind: "file" | "directory";
  readonly path: string;
}

/** Home page read model: runtime status plus the current read snapshot. */
export interface HomeReadModel {
  readonly authority: PublicAuthorityIdentity;
  readonly runtime: RuntimeConnection;
  readonly snapshot: OperatorStateSnapshot;
  readonly recentThreads: ReadonlyArray<RecentThread>;
  /** Most-recently-opened workspaces; the full list comes from `projects.list`. */
  readonly recentWorkspaces?: ReadonlyArray<WorkspaceRecord>;
}

/** One local calendar day of aggregated token usage. Date is `YYYY-MM-DD`. */
export interface TokenUsageDayPoint {
  readonly date: string;
  readonly totalTokens: number;
}

/** Safe model id for the homepage usage chart legend. Never a path. */
export interface TokenUsageModelRef {
  readonly id: string;
}

/** Per-model tokens for one local calendar day. */
export interface TokenUsageModelDayPoint {
  readonly date: string;
  readonly model: string;
  readonly tokens: number;
}

/** Per-model tokens for one local hour of today (`0`–`23`). */
export interface TokenUsageHourPoint {
  readonly hour: number;
  readonly model: string;
  readonly tokens: number;
}

/**
 * Homepage Token heatmap / curve read model. Aggregates only: no session
 * files, folders, or other filesystem facts.
 */
export interface TokenUsageReadModel {
  readonly lastSyncedAt?: string;
  readonly offTranscript?: ReadonlyArray<{ kind: "title" | "jobCaption" | "judge" | "cacheWarming"; requests: number; tokens: number }>;
  readonly decisionModels?: ReadonlyArray<{ purpose: string; provider: string; model: string; requests: number; tokens: number }>;
  readonly generatedAt: string;
  readonly days: ReadonlyArray<TokenUsageDayPoint>;
  readonly models: ReadonlyArray<TokenUsageModelRef>;
  readonly byModel: ReadonlyArray<TokenUsageModelDayPoint>;
  readonly hours: ReadonlyArray<TokenUsageHourPoint>;
  readonly unavailableReason?: string;
}

/**
 * Loopback endpoint of the native `omp stats` dashboard, which the statistics
 * page embeds. The Host starts the dashboard on demand and probes it with its
 * own identity header, so `available` reflects a server that answered — not a
 * path that was found on disk. `url` is loopback-only and carries a deep link
 * to the requested section and range.
 */
export interface StatsDashboardReadModel {
  readonly available: boolean;
  /** Loopback dashboard URL with a `#/<section>?range=<range>` deep link. */
  readonly url?: string;
  /** User-facing reason when no dashboard answered. */
  readonly reason?: string;
}

/** Wire API used by a provider or custom model in `models.yml`. */
export type ModelApiKind =
  | "devin"
  | "openai-completions"
  | "openai-responses"
  | "openai-codex-responses"
  | "azure-openai-responses"
  | "anthropic-messages"
  | "bedrock-converse-stream"
  | "google-generative-ai"
  | "google-gemini-cli"
  | "google-vertex"
  | "google-decisions"
  | "nace-systemone"
  | "ollama-systemone"
  | "subq-systemone"
  | "antigravity-acp"
  /* Single-purpose runner APIs: the model kind follows from the API. */
  | "openai-images"
  | "openrouter-images"
  | "openrouter-video"
  | "openai-speech"
  | "xai-tts"
  | "xiaomi-tts"
  | "openai-transcriptions"
  | "openai-embeddings";

export type ModelAuthType = "oauth" | "api-key" | "env" | "command" | "none";

/**
 * OMP treats a models.yml `apiKey` as an environment variable name when it
 * looks like one (`FOO_BAR`, all-caps identifiers). Literal keys (`sk-…`)
 * and `!command` values are not env names.
 */
export function isModelEnvConfigName(value: string): boolean {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return false;
  if (/^sk/i.test(value)) return false;
  return value.includes("_") || (value === value.toUpperCase() && value.length >= 4);
}

export type ModelProviderSource = "builtin" | "custom" | "runtime" | "extension";

export type ModelProviderStatus =
  | "available"
  | "not-authenticated"
  | "disabled"
  | "offline"
  | "auth-expired"
  | "config-error"
  | "connection-failed";

export type ModelEntryStatus = "available" | "disabled" | "unavailable";

export type ModelEntrySource = "catalog" | "discovery" | "custom" | "extension";

/**
 * Credential metadata for a provider.
 * `apiKey` echoes the credential value stored in models.yml (plain key for
 * `api-key`, `!command` string for `command`) so the editor can pre-fill it.
 * `envName` is the environment variable name for `env` auth (not a secret).
 * Deliberate choice: the desktop console is a local trusted surface.
 */
export interface ModelAuthMeta {
  readonly type: ModelAuthType;
  readonly hasSecret: boolean;
  readonly account?: string;
  readonly apiKey?: string;
  readonly envName?: string;
}

export interface ModelDiscoveryMeta {
  readonly advertisedReasoning?: boolean;
  readonly type: string;
  readonly timeoutMs?: number;
}

export interface ModelCostMeta {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export interface ModelLongContextPrice extends ModelCostMeta {
  readonly inputThreshold: number;
  readonly inputThresholdInclusive?: boolean;
}

export interface ModelPricingMeta {
  readonly longContext?: ModelLongContextPrice;
  readonly timeBased?: {
    readonly offPeakMultiplier: number;
    readonly peakWindows: ReadonlyArray<{ readonly weekdays: readonly number[]; readonly startMinute: number; readonly endMinute: number }>;
    readonly effectiveRates?: ReadonlyArray<ModelCostMeta & { readonly effectiveFrom: number; readonly longContext?: ModelLongContextPrice }>;
  };
}

/** Safe subset of OMP `remoteCompaction` exposed for display/edit. */
export interface ModelProviderRemoteCompaction {
  readonly enabled?: boolean;
  readonly endpoint?: string;
  readonly model?: string;
}

/** Partial `models.yml` modelOverrides / extra custom-model fields. */
export interface ModelOverridePatch extends ModelRequestOptions {
  /** Provider-specific fields stored at compat.extraBody in models.yml. */
  readonly extraBody?: Readonly<Record<string, unknown>>;
  readonly snapcompactShape?: import("./model-adaptation.js").SnapcompactShape;
  readonly maxContextWindow?: number;
  readonly thinkingConfig?: ModelThinkingConfig | null;
  readonly parameterSources?: ModelParameterSources;
  readonly preferWebsockets?: boolean;
  readonly kind?: import("./model-kinds.js").ModelKind;
  /** Per-model wire API; a runner API (`openai-images`, …) implies its kind. */
  readonly api?: string;
  readonly webSearch?: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly reasoning?: boolean;
  readonly audio?: boolean;
  readonly image?: boolean;
  readonly tools?: boolean;
  readonly cost?: ModelCostMeta;
  readonly omitMaxOutputTokens?: boolean;
  readonly premiumMultiplier?: number;
  readonly imageCountBudget?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly contextPromotionTarget?: string;
  readonly compactionModel?: string;
  readonly remoteCompaction?: ModelProviderRemoteCompaction;
  /** Allowed thinking strengths written as `thinking.efforts` in models.yml. */
  readonly thinking?: ReadonlyArray<string>;
}

/** One model row under a provider. Safe display facts only. */
export interface ModelExecutionMetadata {
  readonly input?: readonly ("text" | "image" | "audio")[];
  readonly intelligenceScore?: number;
  readonly extraBodySupported?: boolean;
  readonly snapcompactShape?: import("./model-adaptation.js").SnapcompactShape;
  readonly serviceTiers?: ReadonlyArray<string>;
  readonly promptCache?: { readonly short?: number; readonly long?: number };
  readonly promptCacheConfig?: { readonly short?: number; readonly long?: number };
  readonly compatibility?: { readonly supportsMessageThreads?: boolean; readonly toolNamePrefix?: string; readonly statefulResponses?: boolean; readonly preferWebsockets?: boolean; readonly useResponsesLite?: boolean; readonly toolMode?: "code_mode_only" };
}
export interface ModelCatalogEntry extends ModelExecutionMetadata, ModelRequestOptions {
  readonly extraBody?: Readonly<Record<string, unknown>>;
  readonly pricingStatus?: RuntimeModelPricingStatus;
  readonly thinkingConfig?: ModelThinkingConfig | null;
  readonly parameters?: ModelParameterValues;
  readonly parameterSources?: ModelParameterSources;
  readonly preferWebsockets?: boolean;
  readonly kind?: import("./model-kinds.js").ModelKind;
  readonly webSearch?: string;
  readonly id: string;
  readonly name: string;
  readonly selector: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly image: boolean;
  readonly audio?: boolean;
  readonly reasoning: boolean;
  readonly tools: boolean;
  readonly cost?: ModelCostMeta;
  readonly pricing?: ModelPricingMeta;
  readonly maxContextWindow?: number;
  readonly status: ModelEntryStatus;
  readonly source: ModelEntrySource;
  readonly api?: string;
  readonly baseUrl?: string;
  readonly omitMaxOutputTokens?: boolean;
  readonly premiumMultiplier?: number;
  readonly imageCountBudget?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly contextPromotionTarget?: string;
  readonly compactionModel?: string;
  readonly remoteCompaction?: ModelProviderRemoteCompaction;
  /** Allowed thinking strengths (`off` / `low` / `medium` / `high` / `xhigh` / `max`). */
  readonly thinking?: ReadonlyArray<string>;
}

/** One configured or discovered provider on the model-config page. */
export interface ModelProviderRecord {
  readonly deprecation?: ModelAuthProviderSummary["deprecation"];
  readonly id: string;
  readonly name: string;
  readonly source: ModelProviderSource;
  readonly status: ModelProviderStatus;
  readonly statusDetail: string;
  /** Chat protocol at provider level; "" when the provider has none and each model names its own. */
  readonly api: ModelApiKind | string;
  /** Explicit models.yml serving engine, independent of model discovery. */
  readonly type?: string;
  /** No api was authored in models.yml. OMP derives Chat Completions from type. */
  readonly engineDefaultsApi?: boolean;
  readonly engine?: ProviderEngineDetection;
  readonly icon?: string;
  /** Managed native transports cannot be saved as ordinary HTTP providers. */
  readonly configurationMode?: "http" | "managed";
  readonly endpointUrl?: string;
  readonly local: boolean;
  readonly enabled: boolean;
  readonly website?: string;
  readonly note?: string;
  readonly auth: ModelAuthMeta;
  readonly discovery?: ModelDiscoveryMeta;
  readonly headers?: Record<string, string>;
  readonly disableStrictTools?: boolean;
  readonly transport?: "pi-native";
  readonly remoteCompaction?: ModelProviderRemoteCompaction;
  readonly models: ReadonlyArray<ModelCatalogEntry>;
  /** Safe subset of `models.yml` modelOverrides (no secrets). */
  readonly modelOverrides?: Readonly<Record<string, ModelOverridePatch>>;
}

export type ModelPresetAuth = ModelAuthType;

export interface ModelPresetItem {
  readonly configurationMode?: "http" | "managed";
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly api: ModelApiKind | string;
  readonly auth: ReadonlyArray<ModelPresetAuth>;
  readonly endpoint?: string;
  readonly local?: boolean;
  readonly discovery?: string;
  readonly popular?: boolean;
  readonly oauth?: boolean;
}

export interface ModelPresetGroup {
  readonly group: string;
  readonly items: ReadonlyArray<ModelPresetItem>;
}

export type ModelRoleIssueKind =
  | "model-missing"
  | "provider-unauth"
  | "provider-disabled"
  | "provider-down"
  | "model-disabled"
  | "model-unavailable";

export interface ModelRoleIssue {
  readonly kind: ModelRoleIssueKind;
  readonly detail: string;
}

export type ModelRoleStorage = import("@omp-studio/studio-protocol").SessionModelRoleState["storage"];
export type ModelFallbackRevertPolicy = "cooldown-expiry" | "never";

/** Role assignment owner. Session assignments are projected only in the owning view, never in models.get. */
export interface ModelRoleRecord {
  readonly id: string;
  readonly alias: string;
  readonly name: string;
  readonly desc: string;
  readonly builtin: boolean;
  readonly primary: string;
  readonly thinking?: string;
  readonly scope: ModelRoleStorage;
  readonly issue?: ModelRoleIssue;
}

export interface AvailableModelRecord extends ModelExecutionMetadata {
  readonly thinkingConfig?: RuntimeModelThinking | null;
  readonly source?: "registry";
  readonly providerType?: string;
  readonly supportsComputerUse?: boolean;
  readonly supportsDoses?: boolean;
  readonly hostedImage?: boolean;
  readonly imageCountBudget?: number;
  readonly pricingStatus?: RuntimeModelPricingStatus;
  readonly serviceTierCost?: Readonly<Partial<Record<"flex" | "priority" | "ultrafast", number>>>;
  readonly discovery?: RuntimeModelDiscovery;
  readonly description?: string;
  readonly isNew?: boolean;
  readonly isBeta?: boolean;
  readonly isProviderDefault?: boolean;
  readonly isRecommended?: boolean;
  readonly kind?: import("./model-kinds.js").ModelKind;
  readonly webSearch?: string;
  readonly provider: string;
  readonly id: string;
  readonly selector: string;
  readonly name: string;
  readonly reasoning: boolean;
  readonly image?: boolean;
  readonly tools?: boolean;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly thinking?: ReadonlyArray<string>;
  readonly cost?: ModelCostMeta;
  readonly pricing?: ModelPricingMeta;
  readonly maxContextWindow?: number;
  readonly api?: string;
}

export interface ModelLoginProviderRecord {
  readonly flows?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
  readonly authenticated: boolean;
}

/**
 * One web_search provider surfaced to the model-config page. `description`
 * carries the upstream credential-requirement note; `hasCredential` is a
 * Host-side approximation (env var or stored auth), never a secret value.
 */
export interface WebSearchProviderRecord {
  /** A native vertical/site route; never an automatic general-web fallback or account. */
  readonly siteRoute?: string;
  readonly id: string;
  readonly name: string;
  /** Upstream `SEARCH_PROVIDER_OPTIONS` description: which credential this provider needs. */
  readonly description: string;
  /** True when the provider works with no credential at all (scraper engines, public). */
  readonly credentialFree: boolean;
  /** True when the Host detects an env var or stored/OAuth credential. */
  readonly hasCredential: boolean;
  /** Env vars the runtime accepts for this provider's credential (empty for keyless engines). */
  readonly envKeys?: ReadonlyArray<string>;
  /** `omp login` provider id when an in-app OAuth login exists; absent otherwise. */
  readonly loginId?: string;
  /** agent.db provider id the engine reads an api_key from; absent when there is no direct key path. */
  readonly apiKeyId?: string;
  /** Native credential identities accepted by this engine. */
  readonly credentialProviders?: ReadonlyArray<string>;
  /** Host fallback metadata; the search UI reads effective credential state from Runtime. */
  readonly credentialKind?: "api-key" | "oauth" | "env";
}

/** Per-provider web search options edited in the advanced section. */
export interface WebSearchAdvancedConfig {
  readonly searxng?: {
    readonly endpoint?: string;
    /** True when a token is configured; the value itself never leaves the Host. */
    readonly tokenSet?: boolean;
    readonly basicUsername?: string;
    /** True when a basic-auth password is configured; the value never leaves the Host. */
    readonly passwordSet?: boolean;
    /** Comma-separated SearXNG category filter (`searxng.categories`). */
    readonly categories?: string;
    /** Comma-separated engine names or shortcuts (`searxng.engines`). */
    readonly engines?: string;
    /** Language code such as `en` / `zh-CN` (`searxng.language`). */
    readonly language?: string;
    /** SearXNG safe-search level 0/1/2 (`searxng.safesearch`). */
    readonly safesearch?: number;
  };
  readonly exa?: {
    readonly enabled?: boolean;
    readonly searchMode?: "lite" | "full";
    readonly searchDelayMs?: number;
  };
}

/** Web-search configuration section of the model-config read model. */
export interface WebSearchRouting {
  readonly primary: string;
  /** null follows native priority defaults; [] explicitly disables fallback. */
  readonly fallbacks: ReadonlyArray<string> | null;
  readonly defaultCandidates: ReadonlyArray<string>;
  readonly migratedLegacy: boolean;
}
export interface WebSearchConfigReadModel {
  /** providers.webSearchProviderChoice allows explicit per-search routing. */
  readonly providerChoice?: boolean;
  readonly routing?: WebSearchRouting;
  /** `web_search.enabled` — global tool switch. */
  readonly enabled: boolean;
  /** `providers.webSearchOrder` — explicit priority list; empty = built-in order. */
  readonly order: ReadonlyArray<string>;
  /** `providers.webSearchExclude` — providers never used, even as fallbacks. */
  readonly exclude: ReadonlyArray<string>;
  /** `providers.webSearchTimeoutSeconds` — per-provider transport hard timeout. */
  readonly timeoutSeconds: number;
  /** `providers.webSearchGeminiModel` — Gemini grounding model; empty = runtime default. */
  readonly geminiModel: string;
  /** Native search engines/groundings and explicit site routes; a site route is not an automatic fallback. */
  readonly providers: ReadonlyArray<WebSearchProviderRecord>;
  readonly advanced: WebSearchAdvancedConfig;
}

/**
 * Targeted web-search config write: only the fields explicitly provided are
 * written to `config.yml`; everything else is left untouched. Empty strings
 * clear scalar values except `searxng.token` / `searxng.basicPassword`, where
 * an empty string keeps the existing secret (values are never read back).
 * `searxng.safesearch` uses `null` to delete the key; omitting it keeps it.
 */
export interface ModelWebSearchSetInput {
  readonly providerChoice?: boolean;
  readonly routing?: Pick<WebSearchRouting, "primary" | "fallbacks">;
  readonly enabled?: boolean;
  readonly order?: ReadonlyArray<string>;
  readonly exclude?: ReadonlyArray<string>;
  readonly timeoutSeconds?: number;
  readonly geminiModel?: string;
  readonly searxng?: {
    readonly endpoint?: string;
    readonly token?: string;
    readonly basicUsername?: string;
    readonly basicPassword?: string;
    readonly categories?: string;
    readonly engines?: string;
    readonly language?: string;
    /** 0/1/2, or null to delete the key back to the instance default. */
    readonly safesearch?: number | null;
  };
  readonly exa?: {
    readonly enabled?: boolean;
    readonly searchMode?: "lite" | "full";
    readonly searchDelayMs?: number;
  };
}

/**
 * Deprecated disk-write request. Use search.credentials.set with the connected Runtime.
 */
export interface ModelWebSearchCredentialSetInput {
  /** Search engine id (catalog id, e.g. `tavily`). */
  readonly providerId: string;
  /** Non-empty API key; the value never leaves the Host after the write. */
  readonly apiKey: string;
}

/** Deprecated bulk removal. Use search.credentials.remove with a credential id. */
export interface ModelWebSearchCredentialRemoveInput {
  readonly providerId: string;
}

/**
 * Model-config page read model. Paths, API keys and auth-store secrets
 * never appear. `generated*Yml` is Host-built and already redacted.
 */
export interface ModelAvailability {
  readonly status: "verified" | "unverified";
  readonly source: "runtime" | "none";
  readonly sessionId?: string;
  readonly version?: string;
  readonly total?: number;
  readonly truncated?: boolean;
  readonly reason?: string;
}
export interface ModelConfigReadModel {
  /** Static recommendations and configured credentials never establish model availability. */
  readonly availability?: ModelAvailability;
  readonly catalog?: ModelCatalogStatus;
  readonly providers: ReadonlyArray<ModelProviderRecord>;
  readonly providerIcons?: Readonly<Record<string, string>>;
  /** Root models.yml fallback when neither a model nor a catalog rule supplies an image limit. */
  readonly fallbackImageCountBudget?: number | "off";
  readonly presets: ReadonlyArray<ModelPresetGroup>;
  readonly roles: ReadonlyArray<ModelRoleRecord>;
  readonly cycleOrder: ReadonlyArray<string>;
  readonly availableModels: ReadonlyArray<AvailableModelRecord>;
  readonly loginProviders: ReadonlyArray<ModelLoginProviderRecord>;
  readonly generatedModelsYml: string;
  readonly generatedConfigYml: string;
  /** Absolute path of the models.yml this read came from; other tools editing it (CC Switch) share it. */
  readonly modelsPath?: string;
  readonly runtimeEffectHint: string;
  readonly contentHash?: string;
  readonly loginAvailable: boolean;
  readonly ompAvailable: boolean;
  readonly unavailableReason?: string;
  readonly modelRoleStorage: ModelRoleStorage;
  readonly projectScopeAvailable: boolean;
  readonly modelProviderOrder: ReadonlyArray<string>;
  readonly fallbackChains: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly fallbackRevertPolicy: ModelFallbackRevertPolicy;
  readonly webSearch: WebSearchConfigReadModel;
}

/** Skill origin as OMP discovery would classify it. Never a filesystem path. */
export type SkillScope = "workspace" | "global" | "builtin";

/** Which configured source produced the winning skill of a given name. */
export type SkillSourceKind = "native" | "plugin" | "managed";

/**
 * One configured skill. Paths, SKILL.md body and Host-internal directories
 * never appear. `loaded` / session availability are unknown without Runtime
 * introspection and are therefore omitted.
 */
export interface SkillRecord {
  readonly provenance?: ManagedSkillProvenanceView;
  /** Opaque file identity; absent on older Hosts. The name is display-only. */
  readonly fileId?: string;
  readonly name: string;
  readonly desc: string;
  readonly scope: SkillScope;
  readonly sourceKind: SkillSourceKind;
  /** Locale-independent discovery provider. */
  readonly providerId?: string;
  /** Safe display label: OMP / Codex / Claude / OpenCode / GitHub / Agents / 插件 / 托管. */
  readonly sourceLabel: string;
  /** Frontmatter `enabled` is not `false`. */
  readonly enabled: boolean;
  readonly hide: boolean;
  /** Pre-redacted validation problem (e.g. missing description). */
  readonly error?: string;
}

export type PluginSourceKind = "npm" | "marketplace" | "link" | "git";

export type PluginConfigStatus = "configured" | "error";

/**
 * One configured plugin from ~/.omp/plugins (and project overrides).
 * Contribution lists are declared entry names from the package manifest,
 * not Runtime-registered tools.
 */
export interface PluginRecord {
  readonly name: string;
  readonly version: string;
  readonly sourceKind: PluginSourceKind;
  /** Safe display label: npm / 市场 / 链接 / git. */
  readonly srcLabel: string;
  readonly enabled: boolean;
  readonly status: PluginConfigStatus;
  readonly tools: number;
  readonly commands: number;
  readonly hooks: number;
  readonly ui: boolean;
  readonly toolItems: ReadonlyArray<string>;
  readonly commandItems: ReadonlyArray<string>;
  readonly hookItems: ReadonlyArray<string>;
  readonly uiItems: ReadonlyArray<string>;
  readonly err?: string;
}

/**
 * Configured skills + plugins inventory. This is a disk scan of OMP-native
 * locations, not the Runtime effective/loaded set.
 */
export interface ExtensibilityReadModel {
  readonly skills: ReadonlyArray<SkillRecord>;
  /** All learned skills, including names shadowed by another provider. */
  readonly managedSkills?: ReadonlyArray<SkillRecord>;
  readonly plugins: ReadonlyArray<PluginRecord>;
  /** Pre-redacted collision / parse notes. Never paths. */
  readonly warnings: ReadonlyArray<string>;
  readonly generatedAt: string;
  readonly unavailableReason?: string;
}

/** MCP transport kinds surfaced in the public inventory (no connection details). */
export type McpTransport = "stdio" | "http" | "sse";

/**
 * Configured-only MCP status. Not Runtime connection state
 * (`connected` / reconnecting / error).
 */
export type McpConfigStatus = "enabled" | "disabled" | "shadowed";

/**
 * Last Host-owned one-shot probe for an MCP server. Never includes command,
 * URL, headers, or secrets.
 */
export interface McpLastProbe {
  readonly ok: boolean;
  readonly at: string;
  readonly detail: string;
  readonly toolCount?: number;
}

/**
 * One configured MCP server from OMP-native mcp.json discovery.
 * Never includes command, args, env, url, headers, or OAuth secrets.
 */
export interface McpServerRecord {
  /** Native per-server instructions policy; absent on older Hosts. */
  readonly instructions?: boolean;
  readonly instructionsWritable?: boolean;
  readonly name: string;
  readonly transport: McpTransport;
  /** Effective enabled after denylist / allowlist / per-entry flags. */
  readonly enabled: boolean;
  readonly status: McpConfigStatus;
  /** Safe display label: 用户 / 项目. */
  readonly sourceLabel: string;
  readonly scope: "user" | "project";
  /** Host-process memory from the last `mcp.test`; omitted until probed. */
  readonly lastProbe?: McpLastProbe;
}

/**
 * Configured MCP server inventory. Disk scan of OMP-native mcp.json paths,
 * not live MCPManager connection state.
 */
export interface McpReadModel {
  readonly servers: ReadonlyArray<McpServerRecord>;
  /** Pre-redacted parse / collision notes. Never paths. */
  readonly warnings: ReadonlyArray<string>;
  readonly generatedAt: string;
  readonly unavailableReason?: string;
}

/** Terminal result of a Host-owned MCP one-shot connect (`initialize` + `tools/list`). */
export interface McpTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly detail: string;
  readonly toolCount?: number;
}

/**
 * Recent Host-owned MCP probe log lines for one server. Pre-redacted;
 * never paths, URLs, or secrets.
 */
export interface McpLogsReadModel {
  readonly name: string;
  readonly lines: ReadonlyArray<string>;
  readonly generatedAt: string;
  readonly emptyReason?: string;
}

/**
 * Configured OMP task-agent definition (Markdown + YAML frontmatter).
 * Disk inventory, not a live Agent Hub instance. Paths never appear.
 */
export type AgentDefinitionSource = "project" | "user" | "bundled" | "plugin";

/** Thinking selectors OMP accepts on agent frontmatter (`thinking-level` / `thinking`). */
export type AgentThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "auto";

export type AgentMcpAccess = readonly string[] | "none" | "*";
export type AgentCacheRetention = "auto" | "short" | "long" | "none";

export interface AgentDefinitionRecord {
  readonly name: string;
  readonly description: string;
  /** Prompt body below the frontmatter. Empty when the bundled prompt is packed in the runtime. */
  readonly systemPrompt: string;
  readonly tools?: ReadonlyArray<string>;
  readonly spawns?: ReadonlyArray<string> | "*";
  readonly model?: ReadonlyArray<string>;
  readonly thinkingLevel?: AgentThinkingLevel;
  readonly output?: unknown;
  readonly blocking?: boolean;
  readonly structured?: boolean;
  readonly autoloadSkills?: ReadonlyArray<string>;
  readonly mcpServers?: AgentMcpAccess;
  readonly skillsAllowlist?: readonly string[];
  readonly mcpOverride?: AgentMcpAccess;
  readonly cacheRetention?: AgentCacheRetention;
  readonly readSummarize?: boolean;
  /** `true` = default prewalk target; string = custom model pattern. */
  readonly prewalk?: boolean | string;
  /** `true` = default advisor-role model; string = custom advisor model pattern. */
  readonly advisor?: boolean | string;
  readonly source: AgentDefinitionSource;
  /** Safe display label: 项目 / 用户 / 内置 / 插件. */
  readonly sourceLabel: string;
  readonly editable: boolean;
  readonly canDelete: boolean;
  readonly canFork: boolean;
  /** `task.disabledAgents` overlay. */
  readonly disabled: boolean;
  readonly overrideModel?: string;
  /** `task.agentPrewalk` overlay: `on` / `off` / pattern. */
  readonly prewalkOverride?: string;
  /** `task.agentAdvisor` overlay: `on` / `off` / pattern. */
  readonly advisorOverride?: string;
  readonly contentHash?: string;
  readonly error?: string;
  /** Bundled agents whose system prompt lives in the runtime binary. */
  readonly promptPacked?: boolean;
}

/**
 * Effective task-agent roster (first-wins by name) plus picker catalogs.
 * Not the Runtime loaded set.
 */
export interface AgentDefinitionsReadModel {
  /** Task-wide policies shared by all agent definitions. */
  readonly maxIdleAgents?: number;
  readonly pendingJobs?: "handoff" | "block";
  readonly agents: ReadonlyArray<AgentDefinitionRecord>;
  /** Pre-redacted collision / parse notes. Never paths. */
  readonly warnings: ReadonlyArray<string>;
  readonly builtinToolNames: ReadonlyArray<string>;
  readonly roleAliases: ReadonlyArray<string>;
  readonly projectScopeAvailable: boolean;
  readonly generatedAt: string;
  readonly unavailableReason?: string;
}

export type ConfigRuntimeEffect = "immediate" | "new-session" | "restart-process";

/** Terminal result of a provider connection smoke test. Never a Runtime snapshot. */
export interface ModelProviderTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly detail: string;
  /** HTTP status observed on a successful reachability probe (any response counts). */
  readonly httpStatus?: number;
  /** Number of retries performed (only timeout-class failures are retried). */
  readonly retryCount?: number;
}

/**
 * One model returned by a discovery probe. Never a secret.
 *
 * The metadata fields are present only when the endpoint actually reported
 * them (OpenAI-compatible `context_length` / `max_model_len`, Gemini's
 * `inputTokenLimit`, OpenRouter modalities). Absent means "unknown" — OMP's
 * bundled catalog and its own defaults fill the gap at load time, so callers
 * must not substitute values of their own.
 */
export interface ModelDiscoveryModel {
  readonly thinkingConfig?: ModelThinkingConfig;
  readonly api?: string;
  readonly kind?: import("./model-kinds.js").ModelKind;
  readonly webSearch?: string;
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly reasoning?: boolean;
  readonly audio?: boolean;
  readonly image?: boolean;
  readonly tools?: boolean;
  readonly cost?: ModelCostMeta;
}

/** Terminal result of a non-persisting discovery probe. */
export interface ModelDiscoveryResult {
  readonly ok: boolean;
  readonly found: number;
  readonly usable: number;
  readonly models: ReadonlyArray<ModelDiscoveryModel>;
  readonly latencyMs: number;
  readonly detail: string;
  readonly httpStatus?: number;
}

/** Terminal result of a model-config mutation. Never a Runtime snapshot. */
export interface ConfigWriteResult {
  readonly applied: boolean;
  readonly runtimeEffect: ConfigRuntimeEffect;
  readonly message?: string;
  readonly contentHash?: string;
}
