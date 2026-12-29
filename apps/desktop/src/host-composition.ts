import { createTimeTravelPort } from "./time-travel-port.js";
import { ProjectReadServices } from "./project-read-services.js";
import { DeliveryJournal } from "./delivery-journal.js";
import { ConversationCoordinator, type DeliveryConfirmation } from "./conversation-coordinator.js";
import { evaluationsFor, closeEvaluations } from "./evaluation-workspace.js";
import { artifactLibraryForProfile } from "./artifact-library.js";
import { runtimeMediaFilesForLibrary } from "./runtime-media-files.js";
import { timeTravelService } from "./time-travel-service.js";
import { randomUUID } from "node:crypto";
import { CHAT_WORKSPACE_ID, type WorkspaceId, type WorkspaceListReadModel, type SessionId } from "@omp-studio/client-contract";
import type { ThreadId } from "@omp-studio/studio-protocol";
import { desktopText, getDesktopLanguage } from "./desktop-language-shared.js";

/**
 * Desktop Host composition (FRONTEND_INTEGRATION.md §9.2).
 *
 * Testable, Electron-free orchestration that brings the Host up in the
 * exact P1 order:
 *
 *   current-user profile/state directory (injected PlatformPort)
 *     -> Win32AuthorityLock acquisition (before any HostBackend use)
 *     -> current-user-only private endpoint (Win32PrivateEndpoint)
 *     -> HostBackend construction + initialize
 *     -> managed Runtime resolution (injected resolver environment/probe)
 *     -> optional StudioRuntimeSessionController, created ONLY after a
 *        trusted resolution
 *     -> sender-bound StudioHostClientFacade (ClientTransport)
 *
 * Trusted resolution means a live-verified full-parity runtime
 * (`managed` or `compatible-system` per the resolver's probe evidence).
 * Rejected, limited, unavailable or not-ready runtimes never execute: the
 * composition fails closed to a read-only facade whose bootstrap reports
 * `runtime.status: "unavailable"` without snapshot keys and never claims a
 * fake ready state.
 *
 * A second owner fails closed: when the injected authority lock reports an
 * already-live owner, `createDesktopHostComposition` rejects and no second
 * lock, endpoint, backend or runtime is ever created.
 *
 * `reload()` re-binds a fresh client session over the SAME Host, authority
 * lease, endpoint and Runtime session — a renderer reload never stops the
 * Runtime. `shutdown()` orders facade client-session close -> Runtime
 * graceful stop (only when this composition started one) -> endpoint
 * release -> authority lease release; any failure stops the chain (fail
 * closed) and never releases a lease this composition does not own.
 *
 * Secrets policy: only opaque identities and the ClientTransport cross
 * this module's public surface. No Bridge token, endpoint, process
 * handle/PID or executable/session path ever reaches the facade or the
 * renderer contract.
 */

import type {
  ArchId,
  AuthorityEpoch,
  AuthorityId,
  ClientTransport,
  ConversationTranscriptReadPage,
  PublicAuthorityIdentity,
  ResidentsReadModel,
  PlatformId,
} from "@omp-studio/client-contract";
import {
  createDefaultHostDiagnosticsFactory,
  StudioHostClientFacade,
  redactText,
  threadIdFor,
  type HostAgentDefinitionsService,
  type HostDiagnosticsFactory,
  type HostExtensibilityService,
  type HostManagedSkillSources,
  type HostGitHubService,
  type HostGitLabService,
  type HostGitService,
  type HostMcpService,
  type HostManifestProvider,
  type HostModelsService,
  type HostRuntimeAccess,
  type HostRuntimeDisconnect,
  type HostRuntimeHelloView,
  type HostRuntimeUnavailable,
  type HostRuntimeInstallProbe,
  type HostRuntimeInstallService,
  type HostResidentsService,
  type HostSemanticCommandService,
  type HostSessionCatalogProvider,
  type HostSessionArchiveProvider,
  type HostSessionTelemetryProbePort,
  type HostSessionTelemetryStorePort,
  type HostUsageService,
  type HostWorkspaceService,
  type HostWorkspaceFileService,
  type HostSystemFileService,
  type StudioHostClientFacadeOptions,
} from "@omp-studio/host-client-api";
import { createOmpAgentDefinitionsService } from "@omp-studio/host-client-api/agent-definitions";
import { createOmpExtensibilityService } from "@omp-studio/host-client-api/extensibility";
import { createOmpMcpService } from "@omp-studio/host-client-api/mcp";
import { createOmpModelsService } from "@omp-studio/host-client-api/models";
import { createOmpUsageService, defaultLocateOmp } from "@omp-studio/host-client-api/usage";
import type { PlatformPort, PrivateEndpoint } from "@omp-studio/platform";
import type { RuntimeInstaller } from "@omp-studio/runtime-installer";
import {
  HostBackend,
  type HostBackendOptions,
  createNodeSessionTelemetryProbe,
  createNodeSessionPurgeMaintenance,
  createWorkspaceMoveService,
  relativeWorkspacePath,
  supportsSessionPurgeMaintenance,
  type SessionPurgeMaintenancePort,
  type WorkspaceMovePaths,
  type WorkspaceRegistry,
  createPathLocator,
  type RuntimePublication,
  type RuntimeResolution,
  type RuntimeResolverEnvironment,
  type StudioBtwForward,
  type StudioTanForward,
  type StudioComputerForward,
  type StudioConversationForward,
  type StudioTelemetryForward,
  type StudioRuntimeSessionController,
  type SessionArchiveReaderPort,
  StudioSessionArchiveService,
  StudioSessionDeleteService,
  FileSessionLeaseStore,
  defaultOmpAgentDir,
  type SessionPersistedAgentRecord,
} from "@omp-studio/studio-host";
import { mkdir, mkdtemp, rm } from "node:fs/promises";

import { join } from "node:path";
import { runProjectMoveRuntime, supportsProjectMove } from "./project-move-runtime.js";
import type {
  ApprovalMode,
  CapabilityManifest,
  ChatSystemPromptConfig,
  CommandLedgerEntry,
  OperatorCommandManifest,
  RuntimePreference,
  SessionKind,
  StudioAgentSnapshot,
} from "@omp-studio/studio-protocol";

import { DesktopInteractionHost, IsolatedForwarder } from "./interaction-host.js";
import {
  createDesktopRuntimeInstallProbe,
  createDesktopRuntimeInstallService,
  createManagedArtifactLocator,
  defaultRuntimeKeysDirectory,
  loadInstallerTrustedKeys,
  resolveManagedRuntimeInstallDirectory,
  seedManagedRuntimeFromArtifact,
  type DesktopManagedInstallOptions,
} from "./runtime-install.js";
import { createDesktopSemanticCommands, createWorkspaceSessionCatalog } from "./session-commands.js";
import type { DesktopHostComposition, DesktopRuntimeStatus } from "./types.js";
import { UpdateRestartBlockedError, updateRestartBlockerForSnapshot } from "./update-restart.js";
import { DesktopRuntimeStartup } from "./runtime-startup.js";
import type { ReportStartup } from "./startup-progress-shared.js";
import type { DesktopChatWorkspace } from "./runtime-session-types.js";
import { boundSessionSnapshot, SessionWorkspaceConflictError } from "./runtime-session-shared.js";

/** Default Runtime resolution preference for the P1 managed slice. */
const DEFAULT_RUNTIME_PREFERENCE: RuntimePreference = { kind: "managed" };

/** Opaque authority lease; structurally satisfied by Win32AuthorityLock's lease. */
export interface DesktopAuthorityLease {
  readonly authorityId: string;
  readonly epoch: string;
  release(): Promise<void>;
}

/** Injected single-owner lock port; structurally satisfied by Win32AuthorityLock. */
export interface DesktopAuthorityLock {
  acquire(): Promise<DesktopAuthorityLease>;
}

/** Opaque private-endpoint lease; structurally satisfied by Win32PrivateEndpoint's lease. */
export interface DesktopEndpointLease {
  readonly endpoint: PrivateEndpoint;
  release(): Promise<void>;
}

/** Injected current-user-only endpoint port; structurally satisfied by Win32PrivateEndpoint. */
export interface DesktopPrivateEndpoint {
  createCurrentUserOnly(profileDirectory: string): Promise<DesktopEndpointLease>;
}

/** Ready Runtime session bundle produced only after a trusted resolution. */
export interface DesktopRuntimeSession {
  /** Main-only private file channel. Never project this path to a client. */
  mediaDirectory?(): string | undefined;
  readonly controller: StudioRuntimeSessionController;
  /** Safe current hello; `undefined` once the Runtime is lost. */
  hello(): HostRuntimeHelloView | undefined;
  /** Subscribe to publication advances (Bridge projection changes). */
  onPublication(listener: (publication: RuntimePublication) => void): () => void;
  /** Authenticated hello capability manifest; `undefined` when disconnected or fail-closed. */
  capabilityManifest(): CapabilityManifest | undefined;
  /** Hash-verified operator command manifest; `undefined` when disconnected or fail-closed. */
  commandManifest(): OperatorCommandManifest | undefined;
}

/** Internal Main-process change payload for the residents read model. */
export interface DesktopResidentsChange extends ResidentsReadModel {
  /** Background terminal outcomes use a Main-only side channel. Never attach
   * a background snapshot/publication to the current client projection. */
  readonly terminalOutcomes?: ReadonlyArray<CommandLedgerEntry>;
}

/** Context handed to the runtime session port after a trusted resolution. */
export interface DesktopRuntimeSessionContext {
  readonly resolution: RuntimeResolution;
  readonly endpoint: PrivateEndpoint;
  readonly profileDirectory: string;
  /**
   * Managed Runtime tree used to spawn `omp.exe`. Packaged: `$INSTDIR\runtime`.
   * Unpackaged / tests: `%APPDATA%\omp-studio\runtimes` (or the temp profile).
   */
  readonly runtimeInstallDirectory: string;
  /** Share the backend's signed manifest lookup and its verification cache across launches. */
  readonly installerInstance?: Pick<RuntimeInstaller, "currentManifest">;
  /** Trust material for callers that supply their own installation directory. */
  readonly installer?: HostBackendOptions["installer"];
  /** Persisted or newly selected workspace; absent means honest read-only. */
  readonly workspace?: { workspaceId: string; cwd: string };
}

/**
 * Injectable Runtime start/stop port. The production implementation
 * (Main/native composition) spawns the trusted executable, performs the
 * Bridge bootstrap/handshake and wires the session controller; tests
 * substitute fakes so no untrusted file is ever executed.
 */
/** Main-only launch intent. A prepared workspace is registered by the execution service, never a client path. */
export type DesktopSessionSwitchIntent =
  | { kind: "resume"; sessionId: string; model?: string; resumeWorkspace?: { workspaceId: string; cwd: string }; allowRelocation?: boolean }
  | { kind: "fresh"; noContextFiles?: boolean; model?: string; preset?: string; sessionId?: string; sessionKind?: SessionKind; chatSystemPrompt?: ChatSystemPromptConfig };

export interface DesktopRuntimeSessionPort {
  withWorkspaceMove?(paths: WorkspaceMovePaths, operation: () => Promise<void>): Promise<void>;
  attachSubmissionSink?(listener: (entry: DeliveryConfirmation) => void): () => void;
  attachForgeSink?(listener: (workspaceId: WorkspaceId) => void): () => void;
  attachSessionMoveSink?(listener: (move: { session: DesktopRuntimeSession; workspace: { workspaceId: string; cwd: string } }) => void): () => void;
  sessionFor?(sessionId: string, workspaceId?: string): DesktopRuntimeSession | undefined;
  /** Synchronous read-only borrow within the requested workspace. */
  connectedSessionForWorkspace?(workspaceId: string): DesktopRuntimeSession | undefined;
  /** Await legacy in-process fork/branch identity adoption and transfer the writer lease. */
  synchronizeSessionIdentity?(session: DesktopRuntimeSession, movedTo?: { workspaceId: string; cwd: string }): Promise<void>;
  /** Main-only, one-shot secret handoff staged before the public fork receipt. */
  stageForkSecretTransfer?(source: DesktopRuntimeSession, newSessionId: string): Promise<void>;
  discardForkSecretTransfer?(sessionId: string): void;
  openContextSession?(workspace: { workspaceId: string; cwd: string }, intent: DesktopSessionSwitchIntent, options?: { readonly force?: boolean; readonly signal?: AbortSignal | undefined; onCreated?(session: DesktopRuntimeSession): void }): Promise<DesktopRuntimeSession | undefined>;
  /** True when switching the active view keeps sibling Runtime Workers resident. */
  readonly supportsConcurrentSessions?: boolean;
  openEvaluation?(workspace: { workspaceId: string; cwd: string }, trusted: DesktopRuntimeSessionContext): Promise<DesktopRuntimeSession | undefined>;
  evaluationSession?(sessionId: string): DesktopRuntimeSession | undefined;
  releasePreparation?(session: DesktopRuntimeSession, unused: () => boolean): Promise<void>;
  releaseEvaluation?(sessionId: string): Promise<void>;
  /**
   * Starts (or connects to) the trusted Runtime and returns a ready
   * session bundle, or `undefined` when the Runtime is not ready. Called
   * at most once per composition.
   */
  start(context: DesktopRuntimeSessionContext): Promise<DesktopRuntimeSession | undefined>;
  /** Signal pending launches before waiting for the composition's startup queue to drain. */
  cancelStartup?(): void;
  /** Consult native close hooks without stopping, draining, or closing client sessions. */
  confirmClose?(): Promise<boolean>;
  /** Gracefully stops the Runtime if this port started one; no-op otherwise. */
  stop(): Promise<void>;
  /** Live snapshot total, informational only; never a busy/restart blocker. */
  scheduledPromptsCount?(): number;
  updateRestartBlocker?(): string | undefined;
  prepareRestart?(beforeStop?: () => void | Promise<void>): Promise<void>;
  /** Stop idle workers for an installation, then restore their sessions using
   * the activated executable. Serialized with all other lifecycle changes. */
  withRuntimeMaintenance?<T>(operation: () => Promise<T>, expectedVersion?: () => string | undefined,
    refreshContext?: () => Promise<DesktopRuntimeSessionContext>,
    recoverPrevious?: () => Promise<string | undefined>): Promise<T>;
  /**
   * Optional workspace rebind: select a Worker for the given workspace and,
   * unless `launchIfMissing` is false, spawn one when absent. Returns its
   * session bundle (`undefined` for a deliberate read-only bind or when the
   * Runtime is unavailable). Workers of other workspaces stay resident. The
   * composition rebuilds the facade's runtime access from the returned bundle.
   * Never changes the `start` contract: startup still happens at most once.
   */
  rebind?(
    workspace: { workspaceId: string; cwd: string } | undefined,
    options?: { readonly launchIfMissing?: boolean },
  ): Promise<DesktopRuntimeSession | undefined>;
  /**
   * True when a live Worker already holds this workspace, i.e. a rebind to it
   * is a binding switch rather than a Runtime restart. Ports without a
   * resident pool omit this and every rebind counts as a restart.
   */
  hasResidentForWorkspace?(workspaceId: string): boolean;
  /** Current authority-level resident projection (safe, path-free facts). */
  listResidents?(): ResidentsReadModel;
  /**
   * Subscribe to resident projection changes. The returned disposer is
   * required so a composition reload/close cannot retain Host listeners.
   */
  attachResidentsSink?(listener: (change: DesktopResidentsChange) => void): () => void;
  /**
   * Stop the current Runtime and launch it against another session file
   * (`resume`) or a fresh process (`fresh`). Increments the Runtime epoch.
   * On launch failure the port restores the previous session when possible.
   */
  switchSession?(intent: DesktopSessionSwitchIntent): Promise<DesktopRuntimeSession | undefined>;
  /**
   * Apply the tool approval mode across resident Runtimes (plan §5.3): the
   * active Runtime persists the mode to the OMP global configuration, every
   * sibling resident Runtime receives a non-persistent override. Returns
   * per-session statistics; failures surface as `syncStatus: "partial"`
   * and are re-applied on the next activate/rebind.
   */
  approvalRevision?(): number;
  applyApprovalMode?(mode: ApprovalMode, source?: DesktopRuntimeSession, expectedRevision?: number): Promise<{
    mode: ApprovalMode;
    syncStatus: "complete" | "partial";
    appliedSessions: number;
    failedSessions: number;
  }>;
  /** True when a Runtime Worker currently holds this session file. */
  isResident?(sessionId: string): boolean;
  /**
   * Abort a streaming turn if needed, stop that Worker, and launch a
   * replacement when it was the active view, unless the workspace is being
   * removed. Background residents leave the active binding alone.
   */
  evacuateResident?(sessionId: string, options?: { readonly replaceActive?: boolean }): Promise<{
    readonly found: boolean;
    readonly active?: DesktopRuntimeSession;
  }>;
  /**
   * Last skip/fail reason when `start`/`rebind` returned `undefined` or
   * threw. Cleared after a ready session. Pre-redacted; never a path.
   */
  lastUnavailable?(): HostRuntimeUnavailable | undefined;
  /**
   * Last observed drop after a ready hello. Cleared after a ready session.
   */
  lastDisconnect?(): HostRuntimeDisconnect | undefined;
  /**
   * Start or restart under the current workspace. No-op when already
   * connected unless `force` is true. Used by diagnostics `runtime.ensure`
   * and session recovery.
   */
  ensure?(input?: { force?: boolean }): Promise<DesktopRuntimeSession | undefined>;
  /**
   * Composition binds here so an automatic relaunch can replace the live
   * session holder without a user command.
   */
  attachSessionSink?(listener: (session: DesktopRuntimeSession | undefined) => void): void;
  /**
   * Composition binds here so selecting a Worker of another project moves the
   * Host's active workspace with it: cwd-derived reads (session catalog,
   * archive, models / MCP scope) must agree with the bound Session.
   */
  attachWorkspaceSink?(listener: (workspace: { workspaceId: string; cwd: string }) => void): () => void;
}

/** Facade seam providers; every optional slot fails closed when absent. */
export interface DesktopFacadeSeams {
  readonly reportStartup?: ReportStartup;
  readonly chatWorkspace?: DesktopChatWorkspace;
  readonly resolveForkWorkspace?: (workspaceId: WorkspaceId) => Promise<string | undefined>;
  readonly canvas?: import("@omp-studio/host-client-api").HostCanvasService;
  readonly capabilityManifest?: HostManifestProvider<CapabilityManifest>;
  readonly commandManifest?: HostManifestProvider<OperatorCommandManifest>;
  readonly catalog?: HostSessionCatalogProvider;
  /** Optional authority-level resident Runtime projection. */
  readonly residents?: HostResidentsService;
  readonly archive?: HostSessionArchiveProvider;
  /** Overrides the persisted "last observed" telemetry store (tests). */
  readonly telemetryStore?: HostSessionTelemetryStorePort;
  /** Overrides the one-shot archived-session telemetry probe (tests). */
  readonly telemetryProbe?: HostSessionTelemetryProbePort;
  /** Optional Host log for coarse probe diagnostics (no paths or session ids). */
  readonly hostLog?: { write(level: "info" | "warn" | "error", event: string, detail?: string): void };
  readonly diagnostics?: HostDiagnosticsFactory;
  readonly install?: HostRuntimeInstallService;
  readonly installProbe?: HostRuntimeInstallProbe;
  readonly commands?: HostSemanticCommandService;
  readonly models?: HostModelsService;
  readonly extensibility?: HostExtensibilityService;
  readonly managedSkillSources?: HostManagedSkillSources;
  readonly mcp?: HostMcpService;
  readonly agentDefinitions?: HostAgentDefinitionsService;
  readonly getWorkspaceCwd?: () => string | undefined;
  /** Main chrome follows only workspace bindings accepted by this composition. */
  readonly onRuntimeWorkspaceChanged?: (workspace: { workspaceId: string; cwd: string }) => void;
  readonly workspaces?: HostWorkspaceService;
  readonly resolveImportWorkspace?: (workspaceId: string) => Promise<string | undefined>;
  readonly registerImportedWorkspace?: (cwd: string) => Promise<string>;

  readonly workspaceFiles?: HostWorkspaceFileService;
  readonly systemFiles?: HostSystemFileService;
  readonly git?: HostGitService;
  readonly github?: HostGitHubService;
  readonly gitlab?: HostGitLabService;
  readonly usage?: HostUsageService;
  readonly openUrl?: (url: string) => Promise<void>;
  /** Main-injected Explorer open for Host-owned skill directories. */
  readonly revealDirectory?: (absDir: string) => Promise<void>;
  /** Active workspace for Runtime start; never falls back to process.cwd(). */
  readonly getActiveWorkspace?: () => { workspaceId: string; cwd: string } | undefined;
  /** Stops Host-owned Git/gh child processes during final app shutdown. */
  readonly disposeHostOperations?: () => void;
}

/** Inputs for {@link createDesktopHostComposition}; every port is explicit. */
export interface DesktopCompositionOptions {
  /** Platform port; `appDataDirectory()` is the profile/state directory. */
  readonly platform: PlatformPort;
  /** Authority lock acquired before HostBackend is created or used. */
  readonly authorityLock: DesktopAuthorityLock;
  /** Current-user-only private endpoint creator. */
  readonly privateEndpoint: DesktopPrivateEndpoint;
  /** Optional Runtime start/stop port; absent means read-only is the only outcome. */
  readonly runtimeSession?: DesktopRuntimeSessionPort;
  /** Resolver environment injected into HostBackend (probe included); the managed lookup stays HostBackend-owned. */
  readonly resolver?: Omit<RuntimeResolverEnvironment, "managedLookup">;
  /** Runtime resolution preference; defaults to `{ kind: "managed" }`. */
  readonly preference?: RuntimePreference;
  /** Production desktop opt-in; other callers still await the same startup task. */
  readonly deferredRuntime?: boolean;
  /** Client-visible arch; defaults from the running process. */
  readonly arch?: ArchId;
  /** Installer trusted keys; required for `runtime.install` signature verification. */
  readonly installer?: HostBackendOptions["installer"];
  /**
   * When set, composition wires a real `runtime.install` service that
   * copies a local signed artifact into the managed Runtime tree
   * (`installDirectory`, or `%APPDATA%\omp-studio\runtimes`).
   * Absent means the command stays fail-closed (`not wired`).
   */
  readonly managedInstall?: DesktopManagedInstallOptions;
  /** Facade seam providers; absent slots fail closed. */
  readonly facade?: DesktopFacadeSeams;
}

/**
 * The authority lease's epoch is an opaque string; the client contract
 * needs a numeric brand that is stable for one authority generation and
 * different across generations. FNV-1a over the opaque epoch gives a
 * deterministic positive integer with both properties.
 */
function authorityEpochFromOpaque(opaque: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < opaque.length; index += 1) {
    hash ^= opaque.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) % 2_147_483_647) + 1;
}

function authorityIdentityFromLease(lease: DesktopAuthorityLease): PublicAuthorityIdentity {
  return {
    authorityId: lease.authorityId as AuthorityId,
    authorityEpoch: authorityEpochFromOpaque(lease.epoch) as AuthorityEpoch,
  };
}

function unavailableFromError(error: unknown): HostRuntimeUnavailable {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const reason = redactText(message);
  if (/handshake timed out/iu.test(message)) return { code: "handshake-timeout", reason };
  if (/exited before ready/iu.test(message)) return { code: "exited-before-ready", reason };
  if (/ENOENT/u.test(message)) return { code: "spawn-failed", reason };
  return { code: "launch-failed", reason };
}

function classificationUnavailable(resolution: RuntimeResolution): HostRuntimeUnavailable {
  if (resolution.classification === "limited-system") {
    return {
      code: "resolution-limited",
      ...(resolution.rejectionCode === undefined ? {} : { rejectionCode: resolution.rejectionCode }),
      reason: redactText(resolution.rejectionReason ?? "limited runtime was not started"),
    };
  }
  return {
    code: "resolution-rejected",
    ...(resolution.rejectionCode === undefined ? {} : { rejectionCode: resolution.rejectionCode }),
    reason: redactText(resolution.rejectionReason ?? "runtime was not accepted"),
  };
}

function rememberUnavailable(
  holder: { current: HostRuntimeUnavailable | undefined },
  session: DesktopRuntimeSession | undefined,
  port: DesktopRuntimeSessionPort | undefined,
  fallback?: HostRuntimeUnavailable,
): void {
  if (session !== undefined) {
    holder.current = undefined;
    return;
  }
  holder.current = port?.lastUnavailable?.() ?? fallback ?? holder.current;
}

function rememberDisconnect(
  holder: { current: HostRuntimeDisconnect | undefined },
  port: DesktopRuntimeSessionPort | undefined,
  fallback?: HostRuntimeDisconnect,
): void {
  holder.current = port?.lastDisconnect?.() ?? fallback ?? holder.current;
}

function clearDisconnect(holder: { current: HostRuntimeDisconnect | undefined }): void {
  holder.current = undefined;
}

function createSessionForwarders() {
  return {
    /** Single publication channel; Facade subscribe and session attach share it. */
    publications: new IsolatedForwarder<RuntimePublication>(),
    conversationEvents: new IsolatedForwarder<StudioConversationForward>(),
    conversationResync: new IsolatedForwarder<string>(),
    telemetryEvents: new IsolatedForwarder<StudioTelemetryForward>(),
    btwEvents: new IsolatedForwarder<StudioBtwForward>(),
    tanEvents: new IsolatedForwarder<StudioTanForward>(),
    computerEvents: new IsolatedForwarder<StudioComputerForward>(),
  };
}

type SessionForwarders = Readonly<ReturnType<typeof createSessionForwarders>>;

function bindSessionStreams(
  session: DesktopRuntimeSession,
  targetForwarders: SessionForwarders,
  onPublication?: (publication: RuntimePublication) => void,
  onBind?: (session: DesktopRuntimeSession) => void,
): () => void {
  const { controller } = session;
  onBind?.(session);
  const subscriptions = [
    session.onPublication(publication => {
      onPublication?.(publication);
      targetForwarders.publications.publish(publication);
    }),
    controller.onConversationEvent?.(event => targetForwarders.conversationEvents.publish(event)),
    controller.onConversationResync?.(reason => targetForwarders.conversationResync.publish(reason)),
    controller.onTelemetryEvent?.(event => targetForwarders.telemetryEvents.publish(event)),
    controller.onTanEvent?.(event => targetForwarders.tanEvents.publish(event)),
    controller.onBtwEvent?.(event => targetForwarders.btwEvents.publish(event)),
    controller.onComputerEvent?.(event => targetForwarders.computerEvents.publish(event)),
  ];
  return () => {
    for (const off of subscriptions.splice(0)) {
      try {
        off?.();
      } catch {
        // Isolate disposer failures so remaining streams still unsubscribe.
      }
    }
  };
}

function cacheSessionReadManifests(context: FacadeContext, session: DesktopRuntimeSession): void {
  const hello = session.hello();
  if (!hello) return;
  const reads = context.projectReads.runtimeReads;
  const scope = { cwd: context.workspaceCwd.current, locale: getDesktopLanguage() };
  reads.setRuntimeIdentity(hello.runtimeVersion, hello.upstreamCommit);
  const commandManifest = session.commandManifest();
  if (commandManifest) reads.setCommandManifest(scope, commandManifest);
  const capabilities = session.capabilityManifest();
  if (capabilities) reads.setCapabilityManifest(scope, capabilities);
}

interface FacadeContext extends SessionForwarders {
  readonly projectReads: ProjectReadServices;
  /** All conversation facades share the Host-owned durable evaluation service. */
  readonly conversations: ConversationCoordinator;
  readonly sessionViews: WeakMap<DesktopRuntimeSession, number>;
  readonly evaluationOwner: object;
  /** Private, profile-bound maintenance shared by every conversation facade. */
  readonly sessionPurge: SessionPurgeMaintenancePort;
  readonly sessionFileOperations: Map<ThreadId, Promise<unknown>>;
  readonly projectMoving: { current: boolean };
  /** One usage adapter per Host: it caches the resolved dashboard endpoint. */
  usage?: HostUsageService;
  readonly authority: PublicAuthorityIdentity;
  readonly platform: PlatformId;
  readonly arch: ArchId;
  readonly backend: HostBackend;
  readonly seams: DesktopFacadeSeams;
  /** Live session-bundle holder; the facade's runtime access reads it. */
  readonly sessionRef: { current: DesktopRuntimeSession | undefined };
  readonly deferRuntimeForModelRead?: () => boolean;
  readonly startup: DesktopRuntimeStartup;
  readonly runtimeTouched: { current: boolean };
  readonly connectionChanges: IsolatedForwarder<void>;
  readonly selectedWorkspace: { current: { workspaceId: string; cwd: string } | undefined };
  /** Last skip/fail reason while no Runtime hello exists. */
  readonly lastUnavailable: { current: HostRuntimeUnavailable | undefined };
  /** Last drop reason after a Runtime hello was observed. */
  readonly lastDisconnect: { current: HostRuntimeDisconnect | undefined };
  /** Authority-level resident projection and change fan-out. */
  readonly residents: IsolatedForwarder<DesktopResidentsChange>;
  /** Background terminal ledger outcomes; never publishes snapshots. */
  readonly residentTerminalOutcomes: IsolatedForwarder<ReadonlyArray<CommandLedgerEntry>>;
  readonly interaction: DesktopInteractionHost;
  readonly bindSession: { current: (session: DesktopRuntimeSession | undefined) => void };
  readonly runtimeSession: DesktopRuntimeSessionPort | undefined;
  /** Active workspace cwd for project-scoped disk adapters. */
  readonly workspaceCwd: { current: string | undefined };
  readonly profileDirectory: string;
  readonly runtimeInstallDirectory: string;
  readonly endpoint: PrivateEndpoint;
  readonly managedInstall?: DesktopManagedInstallOptions;
  readonly hasTrustedKey: boolean;
  /** Trust material retained for session ports that consume the installer options. */
  readonly installerOptions?: HostBackendOptions["installer"];
}

async function ensureInstalledRuntime(
  context: FacadeContext,
  input?: { force?: boolean },
): Promise<DesktopRuntimeSession | undefined> {
  return context.startup.ensure(
    () => ensureInstalledRuntimeNow(context, input),
    () => context.sessionRef.current?.hello() === undefined ? undefined : context.sessionRef.current,
    input?.force,
  );
}

async function ensureInstalledRuntimeNow(
  context: FacadeContext,
  input?: { force?: boolean },
): Promise<DesktopRuntimeSession | undefined> {
  const port = context.runtimeSession;
  if (port?.ensure !== undefined) {
    context.runtimeTouched.current = true;
    try {
      const next = await port.ensure(input);
      if (!context.startup.canPublish) return undefined;
      rememberUnavailable(
        context.lastUnavailable,
        next,
        port,
        unavailableFromError(new Error("Runtime did not become ready")),
      );
      if (next !== undefined) {
        clearDisconnect(context.lastDisconnect);
        context.bindSession.current(next);
        return next;
      }
      rememberDisconnect(context.lastDisconnect, port);
      if (context.sessionRef.current !== undefined || port.lastUnavailable?.()?.code === "no-workspace") {
        return undefined;
      }
    } catch (error) {
      if (!(error instanceof SessionWorkspaceConflictError)) {
        rememberUnavailable(context.lastUnavailable, undefined, port, unavailableFromError(error));
        rememberDisconnect(context.lastDisconnect, port);
      }
      throw error;
    }
  }
  return startInstalledRuntime(context);
}

async function installedRuntimeContext(context: FacadeContext): Promise<DesktopRuntimeSessionContext> {
  const resolution: RuntimeResolution = await context.backend.resolve({ kind: "managed" });
  context.seams.hostLog?.write(
    resolution.classification === "managed" ? "info" : "warn",
    "runtime.resolve",
    `classification=${resolution.classification} acceptance=${resolution.reusedAcceptance ? "reused" : "live"}${resolution.rejectionReason === undefined ? "" : ` reason=${resolution.rejectionReason}`}`,
  );
  if (resolution.classification !== "managed") {
    rememberUnavailable(context.lastUnavailable, undefined, undefined, classificationUnavailable(resolution));
    throw new Error(resolution.rejectionReason ?? "Installed Runtime was not accepted as managed");
  }
  const workspace = context.selectedWorkspace.current ?? context.seams.getActiveWorkspace?.();
  return {
    resolution,
    endpoint: context.endpoint,
    profileDirectory: context.profileDirectory,
    runtimeInstallDirectory: context.runtimeInstallDirectory,
    installerInstance: context.backend.installer,
    ...(context.installerOptions === undefined ? {} : { installer: context.installerOptions }),
    ...(workspace === undefined ? {} : { workspace }),
  };
}

async function startInstalledRuntime(context: FacadeContext): Promise<DesktopRuntimeSession | undefined> {
  const launchContext = await installedRuntimeContext(context);
  if (!context.startup.canPublish) return undefined;
  const port = context.runtimeSession;
  if (port === undefined) {
    rememberUnavailable(context.lastUnavailable, undefined, undefined, {
      code: "not-wired",
      reason: "runtime session port is not wired",
    });
    return undefined;
  }
  const workspace = context.selectedWorkspace.current ?? context.seams.getActiveWorkspace?.();
  if (context.sessionRef.current !== undefined && port.rebind !== undefined && workspace !== undefined) {
    const rebound = await port.rebind(workspace);
    if (!context.startup.canPublish) return undefined;
    rememberUnavailable(
      context.lastUnavailable,
      rebound,
      port,
      unavailableFromError(new Error("Runtime did not become ready")),
    );
    if (rebound !== undefined) {
      context.bindSession.current(rebound);
      return rebound;
    }
  }
  context.runtimeTouched.current = true;
  const next = await port.start(launchContext);
  if (!context.startup.canPublish) return undefined;
  rememberUnavailable(
    context.lastUnavailable,
    next,
    port,
    workspace === undefined
      ? { code: "no-workspace", reason: "no workspace is selected" }
      : unavailableFromError(new Error("Runtime did not become ready")),
  );
  if (next !== undefined) {
    context.bindSession.current(next);
  }
  return next;
}

function toPersistedStudioAgent(record: SessionPersistedAgentRecord): StudioAgentSnapshot {
  return {
    agentId: record.agentId as StudioAgentSnapshot["agentId"],
    generation: 1 as StudioAgentSnapshot["generation"],
    ...(record.parentAgentId === undefined
      ? {}
      : { parentAgentId: record.parentAgentId as StudioAgentSnapshot["parentAgentId"] }),
    kind: "sub",
    displayName: record.displayName,
    status: record.status,
    ...(record.assignment === undefined ? {} : { assignment: record.assignment }),
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    updatedAt: record.updatedAt,
    hasLiveSession: false,
    hasTranscript: record.hasTranscript,
    unreadCount: 0,
    activeJobIds: [],
    ...(record.usage === undefined ? {} : { usage: { ...record.usage } }),
    ...(record.modelRole === undefined ? {} : { modelRole: record.modelRole }),
    ...(record.resolvedModel === undefined ? {} : { resolvedModel: record.resolvedModel }),
    ...(record.isolated === undefined ? {} : { isolated: record.isolated }),
    ...(record.canRevive === undefined ? {} : { canRevive: record.canRevive }),
  };
}

function managedRuntimeInstallService(context: FacadeContext): HostRuntimeInstallService {
  if (context.managedInstall === undefined) {
    return async () => { throw new Error("no runtime install service is wired; runtime.install is not available"); };
  }
  const managed = context.managedInstall;
  const maintenance = context.runtimeSession?.withRuntimeMaintenance;
  const install = createDesktopRuntimeInstallService({
    backend: context.backend,
    platform: `${context.platform}-${context.arch}`,
    hasTrustedKey: context.hasTrustedKey,
    ...(managed.pendingArtifact === undefined ? {} : { pendingArtifact: managed.pendingArtifact }),
    locateArtifact: createManagedArtifactLocator(managed),
    ...(managed.activateOptions === undefined ? {} : { activateOptions: managed.activateOptions }),
    ...(maintenance === undefined ? {} : { installOptions: { allowReferencedRepair: true } }),
    afterActivate: managed.afterActivate ?? (maintenance === undefined
      ? async () => {
          const next = await startInstalledRuntime(context);
          if (next === undefined && context.seams.getActiveWorkspace?.() !== undefined) {
            throw new Error("Runtime did not become ready after installation");
          }
        }
      : async () => undefined),
  });
  if (maintenance === undefined) return install;
  return async (channel) => {
    let version: string | undefined;
    let previousVersion: string | undefined;
    const result = await maintenance(async () => {
      previousVersion = (await context.backend.installer.current())?.runtimeVersion;
      const result = await install(channel);
      if (result.status === "failed") throw new Error(result.message ?? "Runtime installation failed");
      version = result.version;
      return result;
    }, () => version, () => installedRuntimeContext(context), async () => {
      if (previousVersion === undefined || previousVersion === version) throw new Error("No distinct previous Runtime is available for recovery");
      await context.backend.activate(previousVersion, managed.activateOptions);
      return previousVersion;
    });
    // A first installation may start from a port that never received its
    // launch context because no managed executable existed at bootstrap.
    if (context.sessionRef.current?.hello() === undefined && context.seams.getActiveWorkspace?.() !== undefined) {
      const next = await startInstalledRuntime(context);
      if (next?.hello()?.runtimeVersion !== version) throw new Error("Installed Runtime did not become ready with the expected version");
    }
    return result;
  };
}

/** Keep the shared adapters' closure chain outside buildFacade: retaining its
 * lexical scope would also retain a closed view's sessionRef and event owners. */
function projectAdapterFactories(backend: HostBackend, { openUrl, revealDirectory, managedSkillSources }: DesktopFacadeSeams) {
  return {
    models: (cwd: string | undefined) => createOmpModelsService({
      locateOmp: async () => (await backend.installer.currentManifest())?.entrypointPath ?? (await defaultLocateOmp()),
      getCwd: () => cwd, ...(openUrl ? { openUrl } : {}),
    }),
    skills: (cwd: string | undefined) => createOmpExtensibilityService({
      getCwd: () => cwd,
      ...(revealDirectory ? { revealDirectory } : {}),
      ...(managedSkillSources ? { getManagedSkillSources: managedSkillSources } : {}),
    }),
    mcp: (cwd: string | undefined) => createOmpMcpService({ getCwd: () => cwd }),
    agents: (cwd: string | undefined) => createOmpAgentDefinitionsService({ getCwd: () => cwd }),
  };
}

function buildFacade(context: FacadeContext): { readonly facade: StudioHostClientFacade; readonly commands: HostSemanticCommandService } {
  const seams = context.seams;
  const projectAdapters = projectAdapterFactories(context.backend, seams);
  const sessionRef = context.sessionRef;
  const workspaceCatalog = seams.catalog ?? createWorkspaceSessionCatalog(() => context.workspaceCwd.current);
  const chatWorkspace = seams.chatWorkspace;
  const isChatContext = () => chatWorkspace !== undefined && (
    context.selectedWorkspace.current?.workspaceId === CHAT_WORKSPACE_ID ||
    sessionRef.current?.controller.publication()?.snapshot.sessionKind === "chat"
  );
  const workspaceId = () => isChatContext() ? CHAT_WORKSPACE_ID : context.selectedWorkspace.current?.workspaceId;
  const projectCwd = () => isChatContext() ? undefined : context.workspaceCwd.current;
  const chatCatalog = chatWorkspace === undefined ? undefined : createWorkspaceSessionCatalog(() => chatWorkspace.cwd);
  const catalog: HostSessionCatalogProvider = chatCatalog === undefined ? workspaceCatalog : {
    ...workspaceCatalog,
    async list(input) {
      if (input?.workspaceId !== undefined || !isChatContext()) return await workspaceCatalog.list(input);
      return (await chatCatalog.list()).map(entry => ({ ...entry, sessionKind: "chat" as const }));
    },
    async resolveThread(threadId) {
      if (!isChatContext()) return await workspaceCatalog.resolveThread?.(threadId);
      const match = await chatCatalog.resolveThread!(threadId);
      return match && { ...match, sessionKind: "chat" };
    },
  };
  const residents: HostResidentsService = seams.residents ?? {
    list: () =>
      context.runtimeSession?.listResidents?.() ?? {
        residents: [],
        generatedAt: new Date().toISOString(),
      },
    onChanged: (listener) => context.residents.subscribe(listener),
    onTerminalOutcomes: (listener) => context.residentTerminalOutcomes.subscribe(listener),
  };
  const currentArchiveReader = (): SessionArchiveReaderPort => {
    const cwd = context.workspaceCwd.current;
    if (cwd === undefined) throw new Error("Persistent transcript requires an active workspace");
    return context.projectReads.archive(cwd);
  };
  let archiveServiceCwd: string | undefined;
  let archiveService: StudioSessionArchiveService | undefined;
  const currentArchiveService = (): StudioSessionArchiveService => {
    const cwd = context.workspaceCwd.current;
    if (cwd === undefined) throw new Error("Session archive requires an active workspace");
    if (archiveService === undefined || archiveServiceCwd !== cwd) {
      archiveServiceCwd = cwd;
      // The default crash-writer grace stays on: a dormant session written
      // moments ago may come from a crashed writer whose tail must not be
      // frozen into the cold archive. Sessions the desktop itself just
      // evacuated skip it explicitly via skipWriteGrace.
      archiveService = new StudioSessionArchiveService({
        allowedCwd: cwd,
        isResident: (sessionId) =>
          context.runtimeSession?.isResident?.(sessionId) === true
          || sessionRef.current?.controller.publication()?.snapshot?.sessionId === sessionId,
      });
    }
    return archiveService;
  };
  const makeDeleteService = (cwd: string): StudioSessionDeleteService => {
    return new StudioSessionDeleteService({
      allowedCwd: cwd,
      purgeRows: input => context.sessionPurge.run(input),
      timeTravel: timeTravelService(context.profileDirectory),
      isResident: (sessionId) =>
        context.runtimeSession?.isResident?.(sessionId) === true
        || sessionRef.current?.controller.publication()?.snapshot?.sessionId === sessionId,
    });
  };
  let deleteServiceCwd: string | undefined;
  let deleteService: StudioSessionDeleteService | undefined;
  const currentDeleteService = (): StudioSessionDeleteService => {
    const cwd = context.workspaceCwd.current;
    if (cwd === undefined) throw new Error("Session deletion requires an active workspace");
    if (deleteService === undefined || deleteServiceCwd !== cwd) {
      deleteServiceCwd = cwd;
      deleteService = makeDeleteService(cwd);
    }
    return deleteService;
  };
  // Durable single-writer lease store mirrors the one created in runtime-session.ts.
  const sessionLeaseCleanup = new FileSessionLeaseStore({
    directory: join(context.profileDirectory, "broker", "session-leases"),
  });
  const archive = seams.archive ?? {
    prefetch: async (sessionId: string) => {
      if (context.runtimeSession?.isResident?.(sessionId)) return undefined;
      return await currentArchiveReader().prefetch(sessionId) as ConversationTranscriptReadPage | undefined;
    },
    readBlock: (input, signal) => currentArchiveReader().readBlock(input, signal),
    readPage: (input, signal) => currentArchiveReader().readPage(input, signal),
    listPersistedAgents: async (sessionId: string) =>
      (await currentArchiveReader().listPersistedAgents(sessionId)).map(toPersistedStudioAgent),
    readRevision: async (sessionId: string) => await currentArchiveReader().readRevision(sessionId),
    readCompaction: async (sessionId: string) => await currentArchiveReader().readCompaction(sessionId),
    createProbeCopy: async (sessionId: string, destinationDirectory: string) =>
      await currentArchiveReader().createProbeCopy(sessionId, destinationDirectory),
  } satisfies HostSessionArchiveProvider;
  // Archived-session telemetry: persisted "last observed" records plus the
  // one-shot OMP probe. The probe scratch dir lives under the Host profile.
  const telemetryStore = seams.telemetryStore ?? {
    record: (id, telemetry) => { const cwd = context.workspaceCwd.current; if (cwd) context.projectReads.store(cwd, context.profileDirectory).record(id, telemetry); },
    read: async (id, revision) => { const cwd = context.workspaceCwd.current; return cwd ? context.projectReads.store(cwd, context.profileDirectory).read(id, revision) : undefined; },
    flush: async () => { const cwd = context.workspaceCwd.current; if (cwd) await context.projectReads.store(cwd, context.profileDirectory).flush(); },
    remove: async id => { const cwd = context.workspaceCwd.current; if (cwd) await context.projectReads.store(cwd, context.profileDirectory).remove(id); },
    dispose: () => {},
  } satisfies HostSessionTelemetryStorePort;
  const probeExecutable = async (): Promise<string | undefined> => {
    const installed = await context.backend.installer.currentManifest().catch(() => undefined);
    if (installed !== undefined && installed.entrypointPath.length > 0) return installed.entrypointPath;
    return await createPathLocator().locate(context.platform, context.arch);
  };
  const telemetryProbe =
    seams.telemetryProbe ??
    createNodeSessionTelemetryProbe({
      executablePath: probeExecutable,
      ...(seams.hostLog === undefined
        ? {}
        : {
            onDiagnostic: (info) => {
              seams.hostLog?.write(
                info.result === "ok" ? "info" : "warn",
                "telemetry.probe",
                JSON.stringify(info),
              );
            },
          }),
    });
  const telemetryProbeWorkspace = {
    create: async (): Promise<string> => {
      await mkdir(join(context.profileDirectory, "tmp"), { recursive: true });
      return await mkdtemp(join(context.profileDirectory, "tmp", "telemetry-probe-"));
    },
    remove: async (path: string): Promise<void> => {
      await rm(path, { recursive: true, force: true }).catch(() => {});
    },
  };
  const runtimeCommandService =
    seams.commands ??
    createDesktopSemanticCommands({
      mediaFiles: runtimeMediaFilesForLibrary(artifactLibraryForProfile(context.profileDirectory)),
      workspaceId,
      confirmQueueRemoval: target => context.conversations.confirmRemoval(target),
      ...(chatWorkspace === undefined ? {} : { chatWorkspace: {
        get cwd() { return chatWorkspace.cwd; },
        resolveThreadId: async threadId => {
          if (isChatContext()) return undefined;
          const resident = context.runtimeSession?.listResidents?.().residents.find(row =>
            row.workspaceId === CHAT_WORKSPACE_ID && threadIdFor(row.sessionId) === threadId);
          return resident?.sessionId ?? (await chatCatalog!.resolveThread!(threadId))?.sessionId;
        },
      } }),
      ...(seams.resolveForkWorkspace ? { resolveForkWorkspace: seams.resolveForkWorkspace } : {}),
      ...(seams.resolveImportWorkspace ? { resolveImportWorkspace: seams.resolveImportWorkspace } : {}),
      ...(seams.registerImportedWorkspace ? { registerImportedWorkspace: seams.registerImportedWorkspace } : {}),
      sessionRef,
      catalog,
      resolveResidentSession: (threadId) => {
        const id = workspaceId();
        return context.runtimeSession?.listResidents?.().residents.find(row =>
          row.workspaceId === id && threadIdFor(row.sessionId) === threadId,
        );
      },
      archive: currentArchiveService,
      deleteService: currentDeleteService,
      makeDeleteService,
      sessionFileOperations: context.sessionFileOperations,
      isMovingProject: () => context.projectMoving.current,
      finishManagedArtifacts: async (sessionId, cascade, workspaceId) => {
        const library = artifactLibraryForProfile(context.profileDirectory);
        try { await runtimeMediaFilesForLibrary(library).finishSession(join(context.profileDirectory, "bridge", "media-v1"), sessionId, cascade, workspaceId); }
        finally { await library.finishSession(sessionId, cascade); }
      },
      telemetryStore: () => telemetryStore,
      bindings: context.backend.bindings,
      leaseStore: sessionLeaseCleanup,
      agentDir: () => defaultOmpAgentDir(),
      ...(context.runtimeSession?.stageForkSecretTransfer === undefined ? {} : {
        stageForkSecretTransfer: (source, newSessionId) => context.runtimeSession!.stageForkSecretTransfer!(source, newSessionId),
      }),
      ...(context.runtimeSession?.discardForkSecretTransfer === undefined ? {} : {
        discardForkSecretTransfer: sessionId => context.runtimeSession!.discardForkSecretTransfer!(sessionId),
      }),
      ...(context.runtimeSession?.synchronizeSessionIdentity === undefined ? {} : {
        synchronizeSessionIdentity: (session, movedTo) => context.runtimeSession!.synchronizeSessionIdentity!(session, movedTo),
      }),
      ...(context.runtimeSession?.switchSession === undefined
        ? {}
        : { switchSession: (intent) => {
            // A switch can spawn a Runtime before any session is bound; mark it
            // so shutdown still stops a Runtime that never reaches bindSession.
            context.runtimeTouched.current = true;
            const generation = context.startup.generation;
            return context.startup.run(async () => {
              if (generation !== context.startup.generation) throw new Error("Workspace changed before session switch");
              const session = await context.runtimeSession!.switchSession!(intent);
              if (generation !== context.startup.generation || !context.startup.canPublish) throw new Error("Workspace changed during session switch");
              return session;
            });
          } }),
      ...(context.runtimeSession?.applyApprovalMode === undefined
        ? {}
        : { applyApprovalMode: (mode, source, expected) => context.runtimeSession!.applyApprovalMode!(mode, source ?? sessionRef.current, expected),
            ...(context.runtimeSession.approvalRevision && { approvalRevision: context.runtimeSession.approvalRevision }) }),
      ...(context.runtimeSession?.evacuateResident === undefined
        ? {}
        : { evacuateResident: (sessionId, options) => {
            // Evacuation talks to a live resident; it can be the only runtime
            // touch in a workspace that is about to be replaced.
            context.runtimeTouched.current = true;
            return context.runtimeSession!.evacuateResident!(sessionId, options);
          } }),
      supportsConcurrentSessions: context.runtimeSession?.supportsConcurrentSessions === true,
      bindSession: (session) => context.bindSession.current(session),
      interaction: context.interaction,
      ensureRuntime: () => ensureInstalledRuntime(context),
      runtimeMissing: () => {
        const unavailable = context.lastUnavailable.current;
        const disconnect = context.lastDisconnect.current ?? context.runtimeSession?.lastDisconnect?.();
        return {
          ...(unavailable === undefined ? {} : { unavailable }),
          ...(disconnect === undefined ? {} : { disconnect }),
        };
      },
    });
  const installRuntime = seams.install ?? managedRuntimeInstallService(context);
  const timeTravelPort = createTimeTravelPort({
    service: timeTravelService(context.profileDirectory),
    workspace: () => {
      const cwd = context.workspaceCwd.current;
      if (!cwd) throw new Error("Time Travel requires a workspace");
      return cwd;
    },
    reader: currentArchiveReader,
    assertIdle: () => {
      const activeWorkspaceId = workspaceId();
      const snapshot = sessionRef.current?.controller.publication()?.snapshot;
      if (snapshot?.isStreaming || snapshot?.isCompacting || snapshot?.jobs.some(job => job.status === "running" || job.status === "queued") || snapshot?.agents.some(agent => ["starting", "running", "reviving"].includes(agent.status)) || context.runtimeSession?.listResidents?.().residents.some(row => row.workspaceId === activeWorkspaceId && row.phase !== "idle")) throw new Error("Wait for the workspace's running sessions and jobs to finish before restoring");
    },
    prepareSession: async sessionId => {
      if (sessionRef.current?.controller.publication()?.snapshot?.sessionId !== sessionId) await runtimeCommandService.resume({ threadId: threadIdFor(sessionId) });
      const snapshot = sessionRef.current?.controller.publication()?.snapshot;
      if (!snapshot || snapshot.sessionId !== sessionId || snapshot.isStreaming || snapshot.isCompacting) throw new Error("The selected session is not ready to restore");
      if (!runtimeCommandService.invoke) throw new Error("Session tree restoration is unavailable");
      const tree = await sessionRef.current!.controller.invoke({ type: "studio.request", requestId: randomUUID() as import("@omp-studio/studio-protocol").RequestId, runtimeEpoch: snapshot.runtimeEpoch, operation: { kind: "session.tree.get" } });
      if (tree.status !== "completed") throw new Error("Unable to read the current session branch");
      return tree.result as { leafId: string | null; supportsExactRestore?: boolean };
    },
    navigate: async leafId => await runtimeCommandService.invoke!({ kind: "session.tree.navigate", targetId: leafId ?? "root", exactLeaf: true, restoreRoot: leafId === null }, randomUUID() as import("@omp-studio/client-contract").CommandRequestId) as { cancelled?: boolean },
  });
  const options: StudioHostClientFacadeOptions = {
    authority: context.authority,
    platform: context.platform,
    arch: context.arch,
    backend: context.backend,
    capabilityManifest: seams.capabilityManifest ?? (() => sessionRef.current?.capabilityManifest()),
    commandManifest: seams.commandManifest ?? (() => sessionRef.current?.commandManifest()),
    catalog,
    residents,
    archive,
    timeTravel: timeTravelPort,
    ...(context.seams.canvas ? { canvas: context.seams.canvas } : {}),
    telemetryStore,
    telemetryProbe,
    telemetryProbeWorkspace,
    projectReads: context.projectReads.metadata,
    sharedRuntimeReads: context.projectReads.runtimeReads,
    archiveTelemetry: context.projectReads.telemetry,
    workspaceCwd: () => context.workspaceCwd.current,
    diagnostics: seams.diagnostics ?? createDefaultHostDiagnosticsFactory(),
    install: (channel) => context.startup.run(async () => {
      context.runtimeTouched.current = true;
      const result = await installRuntime(channel);
      if (result.status === "installed") seams.reportStartup?.("settled");
      return result;
    }),
    ...(seams.installProbe !== undefined
      ? { installProbe: seams.installProbe }
      : context.managedInstall === undefined
        ? {}
        : {
            installProbe: createDesktopRuntimeInstallProbe({
              backend: context.backend,
              platform: `${context.platform}-${context.arch}`,
              locateArtifact: createManagedArtifactLocator(context.managedInstall),
            }),
          }),
    commands: runtimeCommandService,
    artifacts: artifactLibraryForProfile(context.profileDirectory),
    conversations: context.conversations,
    evaluations: evaluationsFor(context.evaluationOwner, {
      revealDirectory: seams.revealDirectory,
      profileDirectory: context.profileDirectory,
      runtimes: context.runtimeSession,
      artifacts: artifactLibraryForProfile(context.profileDirectory),
      prepareLaunch: () => context.startup.run(async () => {
        const trusted = await installedRuntimeContext(context);
        context.startup.assertOpen();
        context.runtimeTouched.current = true;
        return trusted;
      }),
      candidates: async cwd => {
        const { providers } = await (seams.models ?? projectAdapters.models(cwd)).get();
        return providers.filter(provider => provider.enabled).flatMap(provider =>
          provider.models.map(({ selector, name, kind, image }) =>
            ({ selector, name, provider: provider.id, kind: kind ?? "chat", image })));
      },
      workspace: async id => {
        const resolved = await seams.resolveImportWorkspace?.(id);
        if (resolved) return resolved;
        const active = seams.getActiveWorkspace?.();
        return id !== CHAT_WORKSPACE_ID && active?.workspaceId === id ? active.cwd : undefined;
      },
    }),
    models:
      seams.models ??
      context.projectReads.scoped("models", () => context.workspaceCwd.current, projectAdapters.models),
    extensibility:
      seams.extensibility ??
      context.projectReads.scoped("skills", projectCwd, projectAdapters.skills),
    mcp:
      seams.mcp ??
      context.projectReads.scoped("mcp", projectCwd, projectAdapters.mcp),
    agentDefinitions:
      seams.agentDefinitions ??
      context.projectReads.scoped("agents", projectCwd, projectAdapters.agents),
    ...(seams.workspaces === undefined ? {} : { workspaces: seams.workspaces }),
    ...(seams.workspaceFiles === undefined ? {} : { workspaceFiles: seams.workspaceFiles }),
    ...(seams.systemFiles === undefined ? {} : { systemFiles: seams.systemFiles }),
    ...(seams.git === undefined ? {} : { git: seams.git }),
    ...(seams.github === undefined ? {} : { github: seams.github }),
    ...(seams.gitlab === undefined ? {} : { gitlab: seams.gitlab }),
    ...(context.runtimeSession?.attachForgeSink ? { onForgeChanged: context.runtimeSession.attachForgeSink } : {}),
    usage: seams.usage ?? (context.usage ??= createOmpUsageService({
      ...(seams.openUrl === undefined ? {} : { openUrl: seams.openUrl }),
      // The managed Runtime ships its own `omp`; a machine without OMP on PATH
      // can still start the statistics dashboard. PATH lookup stays the fallback.
      locateOmp: async () => {
        const manifest = await context.backend.installer.currentManifest();
        return manifest?.entrypointPath ?? (await defaultLocateOmp());
      },
    })),
    // Live accessors follow workspace/runtime rebind. Conversation and
    // interaction events are not buffered; reload never replays old deltas.
    runtime: {
      currentSession: () => sessionRef.current?.controller,
      readModelSession: () => {
        const id = workspaceId();
        if (id === undefined) return undefined;
        const candidate = context.runtimeSession?.connectedSessionForWorkspace?.(id);
        const hello = candidate?.hello();
        const snapshot = candidate?.controller.publication()?.snapshot;
        if (!candidate || !hello || !snapshot) return undefined;
        return {
          controller: candidate.controller,
          snapshot,
          ...(hello.runtimeVersion === undefined ? {} : { runtimeVersion: hello.runtimeVersion }),
          ...(hello.upstreamCommit === undefined ? {} : { upstreamCommit: hello.upstreamCommit }),
          isCurrent: () => {
            const current = candidate.controller.publication()?.snapshot;
            return candidate.hello() !== undefined && current?.sessionId === snapshot.sessionId && current?.runtimeEpoch === snapshot.runtimeEpoch;
          },
        };
      },
      ...(context.deferRuntimeForModelRead ? { deferRuntimeForModelRead: context.deferRuntimeForModelRead } : {}),
      hello: () => sessionRef.current?.hello(),
      startupState: () => context.startup.pending ? "connecting" : undefined,
      onConnectionChanged: (listener) => context.connectionChanges.subscribe(listener),
      unavailable: () => context.lastUnavailable.current,
      disconnect: () => context.lastDisconnect.current ?? context.runtimeSession?.lastDisconnect?.(),
      ensure: async (input) => {
        await ensureInstalledRuntime(context, input);
      },
      snapshot: () => boundSessionSnapshot(sessionRef.current),
      messagesCursor: () => sessionRef.current?.controller.messagesCursor?.(),
      onPublication: (listener) => context.publications.subscribe(listener),
      onConversationEvent: (listener) => context.conversationEvents.subscribe(listener),
      onConversationResync: (listener) => context.conversationResync.subscribe(listener),
      onTelemetryEvent: (listener) => context.telemetryEvents.subscribe(listener),
      onTanEvent: listener => context.tanEvents.subscribe(listener),
      onBtwEvent: (listener) => context.btwEvents.subscribe(listener),
      onComputerEvent: (listener) => context.computerEvents.subscribe(listener),
      onInteractionEvent: (listener) => context.interaction.subscribe(listener),
    } satisfies HostRuntimeAccess,
  };
  return { facade: new StudioHostClientFacade(options), commands: runtimeCommandService };
}

/** A view owns a projection and workspace, never the shared worker pool. */
async function openSessionContext(root: FacadeContext, scope?: import("@omp-studio/client-contract").ClientContextScope, signal?: AbortSignal): Promise<ClientTransport & { readonly hasPendingCommands: boolean }> {
  root.startup.assertOpen();
  const pool = root.runtimeSession;
  if (!pool?.openContextSession || !pool.sessionFor) throw new Error("This Host needs an update to open concurrent conversations.");
  const resolveWorkspace = async (workspaceId: string) => {
    if (workspaceId === CHAT_WORKSPACE_ID && root.seams.chatWorkspace) return { workspaceId, cwd: root.seams.chatWorkspace.cwd };
    const cwd = await root.seams.resolveImportWorkspace?.(workspaceId)
      ?? (root.selectedWorkspace.current?.workspaceId === workspaceId ? root.selectedWorkspace.current.cwd : undefined);
    if (!cwd) throw new Error("Unknown workspace id");
    return { workspaceId, cwd };
  };
  const workspace: FacadeContext["selectedWorkspace"] = { current: scope ? await resolveWorkspace(scope.workspaceId) : root.selectedWorkspace.current };
  const sessionRef: FacadeContext["sessionRef"] = { current: undefined };
  const connectionChanges = new IsolatedForwarder<void>();
  const startup = new DesktopRuntimeStartup(() => connectionChanges.publish(undefined), root.startup);
  const interaction = new DesktopInteractionHost(sessionRef);
  let wanted = scope?.sessionId as string | undefined;
  const created = new Set<DesktopRuntimeSession>();
  function countView(session: DesktopRuntimeSession | undefined, delta: number) {
    if (session) root.sessionViews.set(session, (root.sessionViews.get(session) ?? 0) + delta);
  }
  let detachSessionStreams: (() => void) | undefined;
  const bind = (session: DesktopRuntimeSession | undefined) => {
    if (startup.closing) return;
    if (session === sessionRef.current) return;
    detachSessionStreams?.();
    detachSessionStreams = undefined;
    countView(sessionRef.current, -1);
    countView(session, 1);
    sessionRef.current = session;
    if (session) wanted = session.controller.publication()?.snapshot.sessionId ?? wanted;
    interaction.attach(session?.controller);
    if (session) {
      const controller = session.controller;
      detachSessionStreams = bindSessionStreams(session, context, publication => {
        // Fork/branch reuses this Worker. Recovery must follow its new identity,
        // not the session the view originally opened.
        wanted = publication.snapshot.sessionId;
      }, candidate => cacheSessionReadManifests(context, candidate));
      const publication = controller.publication();
      if (publication) context.publications.publish(publication);
    }
    connectionChanges.publish(undefined);
  };
  const open = async (intent: DesktopSessionSwitchIntent, input?: { readonly force?: boolean }) => {
    startup.assertOpen();
    let workspaceId = workspace.current?.workspaceId;
    if (intent.kind === "fresh") {
      if (intent.sessionKind === "chat") workspaceId = CHAT_WORKSPACE_ID;
      else if (workspaceId === CHAT_WORKSPACE_ID) workspaceId = root.selectedWorkspace.current?.workspaceId;
    } else if (intent.resumeWorkspace) {
      workspaceId = intent.resumeWorkspace.workspaceId;
    }
    if (!workspaceId) throw new Error(desktopText("请先选择项目", "Choose a project first"));
    const generation = startup.generation;
    // A context may outlive removal of its managed workspace. Never recover a
    // Worker from the stale cwd captured when that context was opened.
    const target = await resolveWorkspace(workspaceId);
    if (startup.closing) throw new Error("desktop host composition is closed");
    if (generation !== startup.generation) throw new Error(desktopText("会话启动期间切换了项目", "Project changed while opening the session"));
    root.runtimeTouched.current = true;
    try {
      const resolvedIntent = intent.kind === "resume" && intent.resumeWorkspace ? { ...intent, resumeWorkspace: target } : intent;
      signal?.throwIfAborted();
      const session = await pool.openContextSession!(target, resolvedIntent, {
        ...input, signal, ...(signal && { onCreated: (value: DesktopRuntimeSession) => created.add(value) }),
      });
      signal?.throwIfAborted();
      if (startup.closing) throw new Error("desktop host composition is closed");
      if (generation !== startup.generation) throw new Error(desktopText("会话启动期间切换了项目", "Project changed while opening the session"));
      if (!session) throw new Error(pool.lastUnavailable?.()?.reason ?? "Runtime did not become ready");
      workspace.current = target.workspaceId === CHAT_WORKSPACE_ID && root.seams.chatWorkspace
        ? { ...target, cwd: root.seams.chatWorkspace.cwd }
        : target;
      context.workspaceCwd.current = workspace.current.cwd;
      context.lastUnavailable.current = undefined;
      clearDisconnect(context.lastDisconnect);
      bind(session);
      return session;
    } catch (error) {
      if (!startup.closing) {
        if (!(error instanceof SessionWorkspaceConflictError)) {
          context.lastUnavailable.current = pool.lastUnavailable?.() ?? unavailableFromError(error);
        }
        connectionChanges.publish(undefined);
      }
      throw error;
    }
  };
  const projectModel = (model: WorkspaceListReadModel): WorkspaceListReadModel => {
    const id = workspace.current?.workspaceId as WorkspaceId | undefined;
    if (id === undefined || !model.workspaces.some(row => row.workspaceId === id)) return model;
    return { ...model, activeWorkspaceId: id,
      workspaces: model.workspaces.map(row => ({ ...row, active: row.workspaceId === id })) };
  };
  const list = async () => projectModel(await root.seams.workspaces!.list());
  const selectWorkspace = async (id: WorkspaceId | undefined) => {
    startup.assertOpen();
    const next = id === undefined ? undefined : await resolveWorkspace(id);
    startup.changeWorkspace();
    workspace.current = next;
    context.workspaceCwd.current = workspace.current?.cwd;
    wanted = undefined;
    bind(undefined);
  };
  const context: FacadeContext = {
    ...root, sessionRef, startup, connectionChanges, interaction,
    deferRuntimeForModelRead: () => wanted === undefined && sessionRef.current === undefined,
    selectedWorkspace: workspace, workspaceCwd: { current: workspace.current?.cwd },
    lastUnavailable: { current: undefined }, lastDisconnect: { current: undefined },
    ...createSessionForwarders(),
    bindSession: { current: bind },
    runtimeSession: { ...pool,
      switchSession: open,
      ensure: input => open(wanted ? { kind: "resume", sessionId: wanted } : {
        kind: "fresh",
        ...(workspace.current?.workspaceId === CHAT_WORKSPACE_ID ? { sessionKind: "chat" } : {}),
      }, input),
    },
    seams: { ...root.seams,
      getActiveWorkspace: () => workspace.current,
      getWorkspaceCwd: () => workspace.current?.cwd,
      catalog: {
        ...createWorkspaceSessionCatalog(() => workspace.current?.cwd, async id => (await resolveWorkspace(id)).cwd),
        ...(root.seams.catalog?.locate ? { locate: root.seams.catalog.locate.bind(root.seams.catalog) } : {}),
        ...(root.seams.catalog?.directoryIndex ? { directoryIndex: root.seams.catalog.directoryIndex.bind(root.seams.catalog) } : {}),
        ...(root.seams.catalog?.directoryDetails ? { directoryDetails: root.seams.catalog.directoryDetails.bind(root.seams.catalog) } : {}),
        ...(root.seams.catalog?.onChanged ? { onChanged: root.seams.catalog.onChanged.bind(root.seams.catalog) } : {}),
        ...(root.seams.catalog?.notifyMutated ? { notifyMutated: root.seams.catalog.notifyMutated.bind(root.seams.catalog) } : {}),
      },
      ...(root.seams.workspaces ? { workspaces: {
        list,
        ...(root.seams.workspaces.forgetUnavailable ? { forgetUnavailable: () => root.seams.workspaces!.forgetUnavailable!() } : {}),
        ...(root.seams.workspaces.remove ? { remove: async (input: Parameters<NonNullable<HostWorkspaceService["remove"]>>[0]) => {
          const model = await root.seams.workspaces!.remove!(input);
          if (input.workspaceId === workspace.current?.workspaceId) await selectWorkspace(model.activeWorkspaceId);
          return projectModel(model);
        } } : {}),
        ...(root.seams.workspaces.move ? { move: async (input: Parameters<NonNullable<HostWorkspaceService["move"]>>[0]) =>
          projectModel(await root.seams.workspaces!.move!(input)) } : {}),
        open: async ({ workspaceId }) => {
          const model = await root.seams.workspaces!.list();
          if (!model.workspaces.some(row => row.workspaceId === workspaceId)) throw new Error(desktopText("项目记录已不存在", "Project record no longer exists"));
          if (workspaceId !== workspace.current?.workspaceId) await selectWorkspace(workspaceId);
          return projectModel(model);
        },
        pick: async input => {
          const model = await root.seams.workspaces!.pick(input);
          await selectWorkspace(model.activeWorkspaceId);
          return projectModel(model);
        },
        ...(root.seams.workspaces.openPath ? { openPath: async (input: { readonly path: string }) => {
          const model = await root.seams.workspaces!.openPath!(input);
          await selectWorkspace(model.activeWorkspaceId);
          return projectModel(model);
        } } : {}),
      } } : {}),
    },
  };
  const { facade } = buildFacade(context);
  const bindResident = () => {
    if (wanted && workspace.current && !startup.closing) bind(pool.sessionFor!(wanted, workspace.current.workspaceId));
  };
  bindResident();
  const offResidents = pool.attachResidentsSink?.(bindResident);
  const offSessionMove = pool.attachSessionMoveSink?.(({ session, workspace: next }) => {
    // Only a view already bound to this Worker follows it. An unbound view
    // with the same session ID in another project must stay in its own scope.
    if (startup.closing || sessionRef.current !== session) return;
    startup.changeWorkspace();
    workspace.current = next;
    context.workspaceCwd.current = next.cwd;
  });
  const offMove = root.projectReads.onMoved(paths => {
    if (!workspace.current) return;
    const suffix = relativeWorkspacePath(paths.source, workspace.current.cwd);
    if (suffix === undefined) return;
    startup.changeWorkspace();
    workspace.current = { ...workspace.current, cwd: join(paths.destination, suffix) };
    context.workspaceCwd.current = workspace.current.cwd;
    bind(undefined);
  });
  return {
    get hasPendingCommands() { return facade.hasPendingCommands; },
    pauseOutbox: () => facade.pauseOutbox(),
    async bootstrap() {
      if (!workspace.current && root.seams.workspaces) await facade.query({ queryName: "projects.list", input: {} });
      const snapshot = await facade.bootstrap();
      return { ...snapshot, selected: { ...snapshot.selected, ...(workspace.current ? { workspaceId: workspace.current.workspaceId as WorkspaceId } : {}),
        ...(wanted ? { sessionId: wanted as SessionId, threadId: threadIdFor(wanted) } : {}) } };
    },
    query: (request, signal) => facade.query(request, signal), command: request => facade.command(request),
    subscribe: (scope, listener, options) => facade.subscribe(scope, listener, options),
    async close() {
      await startup.close();
      offResidents?.();
      offSessionMove?.();
      offMove();
      detachSessionStreams?.();
      detachSessionStreams = undefined;
      countView(sessionRef.current, -1);
      sessionRef.current = undefined;
      interaction.attach(undefined);
      await facade.close();
      if (signal?.aborted) for (const session of created)
        await pool.releasePreparation?.(session, () => !root.sessionViews.get(session));
    },
  };
}

class DesktopHostCompositionImpl implements DesktopHostComposition {
  readonly #contexts = new Set<ClientTransport & { readonly hasPendingCommands: boolean }>();
  async #registerContext(scope?: import("@omp-studio/client-contract").ClientContextScope): Promise<ClientTransport> {
    if (this.#closed || this.#shutdownStarted) {
      throw new Error("desktop host composition is closed");
    }
    const transport = await openSessionContext(this.#facadeContext, scope);
    if (this.#closed || this.#shutdownStarted) {
      await transport.close();
      throw new Error("desktop host composition is closed");
    }
    this.#contexts.add(transport);
    const close = transport.close.bind(transport);
    transport.close = async () => { this.#contexts.delete(transport); await close(); };
    return transport;
  }
  openView(): Promise<ClientTransport> {
    return this.#registerContext();
  }
  #enableContexts(): void {
    Object.assign(this.#facade, {
      openContext: (scope: import("@omp-studio/client-contract").ClientContextScope) => this.#registerContext(scope),
    });
  }
  #facade: StudioHostClientFacade;
  #status: DesktopRuntimeStatus;
  #facadeContext: FacadeContext;
  readonly #lease: DesktopAuthorityLease;
  readonly #endpointLease: DesktopEndpointLease;
  readonly #runtimeSession: DesktopRuntimeSessionPort | undefined;
  readonly #usageIdle: ReturnType<typeof setInterval>;
  readonly #unsubscribeSubmissions: (() => void) | undefined;
  readonly #unsubscribeResidents: (() => void) | undefined;
  readonly #unsubscribeWorkspace: (() => void) | undefined;
  #sessionStarted: boolean;
  readonly #sessionRef: { current: DesktopRuntimeSession | undefined };
  #detachSessionStreams: (() => void) | undefined;
  #closed = false;
  #shutdownStarted = false;
  #deleteWorkspaceSessions: ((cwd: string, retainForWorkspace?: string) => Promise<{ readonly deleted: number; readonly warnings: number }>) | undefined;

  constructor(options: {
    readonly facade: StudioHostClientFacade;
    readonly status: DesktopRuntimeStatus;
    readonly facadeContext: FacadeContext;
    readonly lease: DesktopAuthorityLease;
    readonly endpointLease: DesktopEndpointLease;
    readonly runtimeSession: DesktopRuntimeSessionPort | undefined;
    readonly sessionStarted: boolean;
    readonly deleteWorkspaceSessions?: ((cwd: string, retainForWorkspace?: string) => Promise<{ readonly deleted: number; readonly warnings: number }>) | undefined;
  }) {
    this.#facade = options.facade;
    this.#status = options.status;
    this.#facadeContext = options.facadeContext;
    this.#deleteWorkspaceSessions = options.deleteWorkspaceSessions;
    this.#enableContexts();
    this.#lease = options.lease;
    this.#endpointLease = options.endpointLease;
    this.#runtimeSession = options.runtimeSession;
    const syncUsage = () => { void this.#facadeContext.usage?.sync?.(); };
    this.#usageIdle = setInterval(() => { if (!this.isBusy()) syncUsage(); }, 5 * 60_000);
    this.#usageIdle.unref();
    let active = new Set<string>();
    this.#unsubscribeSubmissions = this.#runtimeSession?.attachSubmissionSink?.(row => {
      this.#facadeContext.conversations.confirm(row);
      this.#facadeContext.seams.catalog?.notifyMutated?.({ workspaceId: row.workspaceId, sessionId: row.sessionId, reason: "updated" });
    });
    this.#unsubscribeResidents = this.#runtimeSession?.attachResidentsSink?.((change) => {
      const { terminalOutcomes, ...residents } = change;
      if (residents.residents.some(row => row.phase === "idle" && active.has(row.sessionId))) syncUsage();
      active = new Set(residents.residents.filter(row => row.phase !== "idle").map(row => row.sessionId));
      this.#facadeContext.residents.publish(residents);
      if (terminalOutcomes !== undefined && terminalOutcomes.length > 0) {
        this.#facadeContext.residentTerminalOutcomes.publish(terminalOutcomes);
      }
    });
    this.#sessionStarted = options.sessionStarted;
    this.#sessionRef = options.facadeContext.sessionRef;
    this.#facadeContext.bindSession.current = (session) => {
      if (!this.#facadeContext.startup.canPublish || this.#shutdownStarted) return;
      this.#sessionRef.current = session;
      const context = this.#facadeContext;
      if (context.seams.chatWorkspace) {
        context.workspaceCwd.current = session?.controller.publication()?.snapshot.sessionKind === "chat"
          ? context.seams.chatWorkspace.cwd
          : context.selectedWorkspace.current?.cwd ?? context.seams.getWorkspaceCwd?.();
      }
      this.#sessionStarted = this.#sessionStarted || session !== undefined;
      this.#status = session === undefined ? "read-only" : "ready";
      rememberUnavailable(this.#facadeContext.lastUnavailable, session, this.#runtimeSession);
      if (session !== undefined) {
        clearDisconnect(this.#facadeContext.lastDisconnect);
      } else {
        rememberDisconnect(this.#facadeContext.lastDisconnect, this.#runtimeSession);
      }
      this.#attachSession(session, true);
      this.#facadeContext.connectionChanges.publish(undefined);
    };
    this.#runtimeSession?.attachSessionSink?.((session) => {
      this.#facadeContext.bindSession.current(session);
    });
    this.#unsubscribeWorkspace = this.#runtimeSession?.attachWorkspaceSink?.((workspace) => {
      if (!this.#facadeContext.startup.canPublish || this.#shutdownStarted) return;
      this.#facadeContext.workspaceCwd.current = workspace.cwd;
      this.#facadeContext.selectedWorkspace.current = workspace;
      this.#facadeContext.seams.onRuntimeWorkspaceChanged?.(workspace);
    });
    const residents = this.#runtimeSession?.listResidents?.();
    if (residents !== undefined) {
      this.#facadeContext.residents.publish(residents);
    }
    this.#attachSession(this.#sessionRef.current);
  }

  get facade(): StudioHostClientFacade {
    return this.#facade;
  }

  get transport(): ClientTransport {
    return this.#facade;
  }

  get authority() { return this.#facadeContext.authority; }

  get status(): DesktopRuntimeStatus {
    return this.#status;
  }

  whenRuntimeReady(): Promise<void> {
    return this.#facadeContext.startup.ready();
  }

  /** Same owned bootstrap for deferred desktop and synchronous remote/test callers. */
  async initializeRuntime(options: DesktopCompositionOptions): Promise<void> {
    const context = this.#facadeContext;
    const { backend, seams, startup } = context;
    const generation = startup.generation;
    const workspace = context.selectedWorkspace.current;
    const reportStartup: ReportStartup | undefined = seams.reportStartup && ((stage, mode, bytes, total) => {
      if (startup.canPublish) seams.reportStartup?.(stage, mode, bytes, total);
    });
    let settled = false;
    let stageStarted = performance.now();
    try {
      let seedFailure: string | undefined;
      if (options.managedInstall?.seedOnStart === true) {
        reportStartup?.("check");
        try {
          const seeded = await seedManagedRuntimeFromArtifact({
            backend,
            ...(reportStartup === undefined ? {} : { reportStartup }),
            platform: `${context.platform}-${context.arch}`,
            hasTrustedKey: context.hasTrustedKey,
            locateArtifact: createManagedArtifactLocator(options.managedInstall),
            ...(options.managedInstall.activateOptions === undefined ? {} : { activateOptions: options.managedInstall.activateOptions }),
          });
          if (seeded === "seeded") seams.hostLog?.write("info", "runtime.seed", "seeded managed runtime from shipped artifact");
        } catch (error) {
          reportStartup?.("failed");
          seedFailure = error instanceof Error ? error.message : String(error);
          seams.hostLog?.write("warn", "runtime.seed.fail", errorDetailForLog(error));
        }
        startupStage("seed", stageStarted, seams);
      }
      if (startup.closing) return;
      stageStarted = performance.now();
      reportStartup?.("resolve");
      const resolved = await backend.resolve(options.preference ?? DEFAULT_RUNTIME_PREFERENCE);
      const resolution = seedFailure !== undefined && resolved.classification === "rejected"
        ? { ...resolved, rejectionReason: seedFailure }
        : resolved;
      startupStage("resolve", stageStarted, seams);
      seams.hostLog?.write(
        resolution.classification === "managed" || resolution.classification === "compatible-system" ? "info" : "warn",
        "runtime.resolve",
        `classification=${resolution.classification} acceptance=${resolution.reusedAcceptance ? "reused" : "live"}${resolution.rejectionReason === undefined ? "" : ` reason=${resolution.rejectionReason}`}`,
      );
      if (startup.closing) return;
      const port = this.#runtimeSession;
      if (resolution.classification !== "managed" && resolution.classification !== "compatible-system") {
        context.lastUnavailable.current = classificationUnavailable(resolution);
        return;
      }
      if (port === undefined) {
        context.lastUnavailable.current = { code: "not-wired", reason: "runtime session port is not wired" };
        return;
      }
      stageStarted = performance.now();
      context.runtimeTouched.current = true;
      if (workspace !== undefined) reportStartup?.("launch");
      let session = await port.start({
        resolution,
        endpoint: context.endpoint,
        profileDirectory: context.profileDirectory,
        runtimeInstallDirectory: context.runtimeInstallDirectory,
        installerInstance: backend.installer,
        ...(context.installerOptions === undefined ? {} : { installer: context.installerOptions }),
        ...(workspace === undefined ? {} : { workspace }),
      });
      if (startup.closing || generation !== startup.generation) return;
      // Preserve the single retry for cold Defender/Bun startup races.
      if (session === undefined && workspace !== undefined && port.ensure !== undefined &&
        !["no-workspace", "workspace-unusable", "not-installed", "resolution-rejected"].includes(port.lastUnavailable?.()?.code ?? "")) {
        seams.hostLog?.write("warn", "runtime.start.retry", "retrying transient Runtime startup failure");
        reportStartup?.("retry");
        session = await port.ensure();
      }
      if (startup.closing || generation !== startup.generation) return;
      rememberUnavailable(context.lastUnavailable, session, port, workspace === undefined
        ? { code: "no-workspace", reason: "no workspace is selected" }
        : unavailableFromError(new Error("Runtime did not become ready")));
      context.bindSession.current(session);
      startupStage("launch", stageStarted, seams);
      settled = workspace === undefined || session !== undefined;
    } catch (error) {
      seams.hostLog?.write("error", "runtime.start.fail", errorDetailForLog(error));
      if (!startup.closing && context.runtimeTouched.current && this.#runtimeSession !== undefined) {
        await bestEffort(() => this.#runtimeSession!.stop());
      }
      if (startup.canPublish) {
        context.lastUnavailable.current = this.#runtimeSession?.lastUnavailable?.() ?? unavailableFromError(error);
        context.bindSession.current(undefined);
      }
    } finally {
      // A workspace switch retires this attempt; the new binding isn't startup work.
      if (!startup.closing) seams.reportStartup?.(generation !== startup.generation || settled ? "settled" : "failed");
    }
  }

  async confirmClose(): Promise<boolean> {
    if (this.#closed || this.#shutdownStarted) return true;
    return await (this.#runtimeSession?.confirmClose?.() ?? true);
  }

  async inputPreferences(): Promise<import("@omp-studio/studio-protocol").InputPreferences | undefined> {
    const response = await this.#facade.query({ queryName: "composer.preferences.get", input: {} });
    return response.ok ? response.result : undefined;
  }

  /**
   * Residents read model is authoritative when available (same convention
   * as the renderer thread badges); fall back to the current session
   * snapshot when the port has no broker view.
   */
  pausePendingSubmissions() { this.#facadeContext.conversations.pauseForControlLoss(); }

  isBusy(): boolean {
    if (this.#facade.runtimeInstallInProgress) return true;
    const residents = this.#runtimeSession?.listResidents?.().residents;
    if (residents !== undefined) {
      return residents.some((row) => row.phase === "running" || row.phase === "compacting");
    }
    const snapshot = this.#sessionRef.current?.controller.publication()?.snapshot;
    return snapshot?.isStreaming === true || snapshot?.isCompacting === true;
  }

  scheduledPromptsCount(): number {
    return this.#runtimeSession?.scheduledPromptsCount?.()
      ?? this.#sessionRef.current?.controller.publication()?.snapshot.scheduledPromptsCount ?? 0;
  }

  async rollbackRuntime(): Promise<void> {
    await this.#facadeContext.startup.run(async () => {
      if (this.#closed || this.#shutdownStarted || this.isBusy()) throw new Error("Finish active sessions before rolling back Runtime");
      const context = this.#facadeContext;
      const current = await context.backend.installer.current();
      if (current?.previousRuntimeVersion === undefined) throw new Error("No previous Runtime is available for rollback");
      await context.backend.activate(current.previousRuntimeVersion, context.managedInstall?.activateOptions);
    });
  }

  async pruneRuntimes(): Promise<void> {
    await this.#facadeContext.startup.run(async () => {
      if (this.#closed || this.#shutdownStarted || this.isBusy()) throw new Error("Finish active sessions before cleaning Runtime versions");
      await this.#facadeContext.backend.installer.prune({ retainStable: 2 });
    });
  }
  updateRestartBlocker(): string | undefined {
    if (this.#closed || this.#shutdownStarted) return desktopText("应用正在关闭，请稍后重试", "Application is closing; try again shortly");
    if (this.#facadeContext.startup.pending) return desktopText("Runtime 正在准备，请完成后重启更新", "Runtime is starting up; wait until it finishes before restarting to update");
    if (this.#facade.runtimeInstallInProgress) return desktopText("Runtime 更新尚未完成，请完成后重启更新", "Runtime update is still in progress; wait until it finishes before restarting to update");
    if (this.#facade.hasPendingCommands) return desktopText("仍有命令未完成，请完成后重启更新", "Commands are still running; wait until they finish before restarting to update");
    if (this.#facadeContext.conversations.pending || [...this.#contexts].some(context => context.hasPendingCommands)) return desktopText("仍有客户端操作未完成", "Client operations are still running");
    if (this.#runtimeSession?.updateRestartBlocker) return this.#runtimeSession.updateRestartBlocker();
    const residents = this.#runtimeSession?.listResidents?.().residents;
    if (residents?.some(row => row.phase === "running" || row.phase === "compacting")) return desktopText("任务仍在运行，请完成后重启更新", "Tasks are still running; wait until they finish before restarting to update");
    if (residents?.some(row => row.phase === "waiting")) return desktopText("请先处理待完成的交互，再重启更新", "Respond to pending interactions before restarting to update");
    if (residents?.some(row => row.pendingMessages > 0)) return desktopText("仍有排队消息，请处理后重启更新", "Queued messages are still pending; handle them before restarting to update");
    const session = this.#sessionRef.current;
    return session?.hello() ? updateRestartBlockerForSnapshot(session.controller.publication()?.snapshot) : undefined;
  }

  async prepareUpdateRestart(onShutdownStarted?: () => void): Promise<void> {
    const blocker = this.updateRestartBlocker();
    if (blocker) throw new UpdateRestartBlockedError(blocker);
    const beforeStop = async (): Promise<void> => {
      // Saving the restore intent yields: a command may have arrived meanwhile.
      // close() synchronously closes its command gate before its first await.
      const latestBlocker = this.updateRestartBlocker();
      if (latestBlocker) throw new UpdateRestartBlockedError(latestBlocker);
      onShutdownStarted?.();
      await this.#facade.close();
    };
    if (this.#runtimeSession?.prepareRestart) await this.#runtimeSession.prepareRestart(beforeStop);
    else await beforeStop();
  }

  /**
   * Point the single publication channel at the current bundle and replay
   * its latest publication so the facade's runtime-changed sync fires
   * promptly. Old session listeners are cancelled first.
   */
  #attachSession(session: DesktopRuntimeSession | undefined, replayConversation = false): void {
    this.#detachSessionStreams?.();
    this.#detachSessionStreams = undefined;
    this.#facadeContext.interaction.attach(session?.controller);
    if (session === undefined) {
      return;
    }
    const controller = session.controller;
    this.#detachSessionStreams = bindSessionStreams(session, this.#facadeContext, undefined,
      candidate => cacheSessionReadManifests(this.#facadeContext, candidate));
    this.#replayCurrentPublication();
    const selectedSessionId = controller.publication()?.snapshot.sessionId;
    if (replayConversation && selectedSessionId !== undefined) {
      // Do not escalate one session's bounded replay overflow into a connection-wide
      // resync.required; the conversation pane opens and reconciles its own target.
      controller.replayConversationEvents(selectedSessionId, (event) => {
        this.#facadeContext.conversationEvents.publish(event);
      }, { emitResyncOnOverflow: false });
    }
  }

  #replayCurrentPublication(): void {
    const current = this.#sessionRef.current?.controller.publication();
    if (current !== undefined) {
      this.#facadeContext.publications.publish(current);
    }
  }

  /**
   * Re-binds a fresh client session over the same Host, authority lease,
   * endpoint and Runtime session. The previous facade's client session is
   * closed (dropping its bus subscriptions and publication hook); Host and
   * Runtime stay alive and the same composition object is returned.
   */
  async reload(): Promise<DesktopHostComposition> {
    if (this.#closed || this.#shutdownStarted) {
      throw new Error("desktop host composition is closed");
    }
    // Keep the installation gate and its receipt registry alive while the
    // Renderer reboots. Replacing the facade here would reopen write access.
    if (this.#facade.runtimeInstallInProgress) return this;
    await this.#facade.close();
    const { facade: nextFacade, commands } = buildFacade(this.#facadeContext);
    this.#facade = nextFacade;
    this.#deleteWorkspaceSessions = commands.deleteWorkspaceSessions;
    this.#enableContexts();
    this.#replayCurrentPublication();
    return this;
  }

  /**
   * Sweep a workspace's session records (active and archived) by cwd. Main-only
   * helper used by `workspace.remove` when the user also asks to delete the
   * project's conversations. Fails closed when the Host has no session cleanup
   * wired.
   */
  deleteWorkspaceSessions(cwd: string, retainForWorkspace?: string): Promise<{ readonly deleted: number; readonly warnings: number }> {
    if (this.#deleteWorkspaceSessions === undefined) {
      return Promise.reject(new Error("Session cleanup is not available on this Host"));
    }
    return this.#deleteWorkspaceSessions(cwd, retainForWorkspace);
  }

  async moveWorkspace(registry: WorkspaceRegistry, id: string, destination: string): Promise<void> {
    const context = this.#facadeContext;
    context.startup.assertOpen();
    const pool = this.#runtimeSession;
    const installed = await context.backend.installer.currentManifest();
    if (!pool?.withWorkspaceMove || !installed || !supportsProjectMove(installed.manifest)) {
      throw new Error(desktopText("请安装支持项目迁移的 Studio Runtime", "Install a Studio Runtime that supports moving projects"));
    }
    const move = createWorkspaceMoveService({
      registry,
      coordinate: async (paths, publish) => {
        context.projectMoving.current = true;
        try {
          // Archive and delete commands may release a Worker, so drain them before taking the Worker queue.
          await Promise.allSettled(context.sessionFileOperations.values());
          await pool.withWorkspaceMove!(paths, () => context.projectReads.archiveBudget.suspend(async () => {
            await publish(next => runProjectMoveRuntime(installed.entrypointPath, context.profileDirectory, next));
            context.projectReads.projectMoved(paths);
            context.seams.catalog?.notifyMutated?.({ reason: "moved" });
          }));
        } finally {
          context.projectMoving.current = false;
        }
      },
    });
    await move(id, destination);
    const selected = context.selectedWorkspace.current;
    if (selected) {
      const stored = registry.get(selected.workspaceId);
      if (stored && stored.canonicalPath !== selected.cwd) {
        await this.rebindWorkspace({ workspaceId: selected.workspaceId, cwd: stored.canonicalPath }, { launchIfMissing: false });
      }
    }
  }

  /**
   * Bind the view to another workspace: delegates to the port's optional
   * `rebind`, which selects a Worker already resident for that workspace and,
   * when requested, spawns one. It then re-points the facade's runtime access (hello / snapshot /
   * onPublication) at the returned bundle through the live holder — the facade
   * object the renderer transport is bound to stays the same, so in-flight
   * receipts keep flowing. Workers of other workspaces are left running.
   *
   * When the port reports a live resident for the target workspace this is a
   * binding switch, not a Runtime restart: the fallback cold start is skipped
   * so a transient selection failure cannot silently respawn the process.
   * An `undefined` bundle (Runtime unavailable or a deliberate read-only
   * workspace selection) still re-points the holder so the facade never keeps
   * serving a controller from another workspace. Without a
   * rebind-capable port this is a no-op.
   */
  async rebindWorkspace(
    workspace: { workspaceId: string; cwd: string } | undefined,
    options?: { readonly launchIfMissing?: boolean },
  ): Promise<void> {
    if (this.#closed || this.#shutdownStarted) {
      throw new Error("desktop host composition is closed");
    }
    const context = this.#facadeContext;
    const generation = context.startup.changeWorkspace();
    context.selectedWorkspace.current = workspace;
    context.workspaceCwd.current = workspace?.cwd;
    const port = this.#runtimeSession;
    if (port?.rebind === undefined) return;
    // Fence the old controller immediately, even while bootstrap is probing/launching.
    this.#sessionRef.current = undefined;
    this.#status = "read-only";
    this.#attachSession(undefined);
    await context.startup.run(async () => {
      if (generation !== context.startup.generation) return;
      if (workspace === undefined) {
        await port.rebind!(undefined, { launchIfMissing: false });
        if (context.startup.canPublish) context.bindSession.current(undefined);
        return;
      }
      const launchIfMissing = options?.launchIfMissing !== false;
      const hadResident = port.hasResidentForWorkspace?.(workspace.workspaceId) === true;
      context.runtimeTouched.current = true;
      let next = await port.rebind!(workspace, { launchIfMissing });
      if (!context.startup.canPublish) return;
      if (next === undefined && !hadResident && launchIfMissing) next = await startInstalledRuntime(context);
      if (!context.startup.canPublish) return;
      rememberUnavailable(context.lastUnavailable, next, port,
        launchIfMissing ? unavailableFromError(new Error("Runtime did not become ready")) : undefined);
      context.bindSession.current(next);
    });
  }

  /**
   * Graceful close sequence, invoked only on app quit: facade client-session
   * close, Runtime graceful stop (when this composition started one),
   * endpoint release, authority lease release. Any failure stops the chain
   * (fail closed) so no lease is released while its resources may still be
   * in use. Idempotent: subsequent calls are no-ops.
   */
  async shutdown(): Promise<void> {
    if (this.#shutdownStarted) {
      return;
    }
    this.#shutdownStarted = true;
    clearInterval(this.#usageIdle);
    let firstError: unknown;
    const capture = (error: unknown): void => {
      if (firstError === undefined) firstError = error;
    };
    const runCleanup = async (work: () => unknown): Promise<void> => {
      try {
        await work();
      } catch (error) {
        capture(error);
      }
    };
    const startupSettled = this.#facadeContext.startup.close();
    this.#runtimeSession?.cancelStartup?.();
    await runCleanup(() => this.#facadeContext.usage?.dispose?.());
    await runCleanup(() => this.#facadeContext.sessionPurge.dispose());
    for (const outcome of await Promise.allSettled([...this.#contexts].map(context => context.close()))) {
      if (outcome.status === "rejected") capture(outcome.reason);
    }
    await runCleanup(() => this.#facade.close());
    await runCleanup(() => startupSettled);
    await runCleanup(() => this.#unsubscribeSubmissions?.());
    await runCleanup(() => this.#facadeContext.conversations.close());
    await runCleanup(() => closeEvaluations(this.#facadeContext.evaluationOwner));
    await runCleanup(() => this.#facadeContext.projectReads.dispose());
    await runCleanup(() => this.#attachSession(undefined));
    // Unlike reload(), shutdown is terminal: detach the Runtime-facing sinks
    // so the composition cannot retain listeners after its facade is gone.
    await runCleanup(() => this.#unsubscribeResidents?.());
    await runCleanup(() => this.#unsubscribeWorkspace?.());
    await runCleanup(() => this.#facadeContext.seams.catalog?.dispose?.());
    await runCleanup(() => this.#facadeContext.seams.disposeHostOperations?.());
    if ((this.#sessionStarted || this.#facadeContext.runtimeTouched.current) && this.#runtimeSession !== undefined) {
      await this.#runtimeSession.stop();
    }
    await this.#endpointLease.release();
    await this.#lease.release();
    this.#closed = true;
    if (firstError !== undefined) throw firstError;
  }
}

/**
 * Brings the Host composition up in the P1 order (module doc). Rejects
 * without side effects on lock failure (second owner fails closed); returns
 * a read-only composition when the Runtime is unavailable, untrusted or not
 * ready.
 */
export async function createDesktopHostComposition(options: DesktopCompositionOptions): Promise<DesktopHostComposition> {
  const startedAt = performance.now();
  const seams = options.facade ?? {};
  const arch = options.arch ?? (process.arch === "arm64" ? "arm64" : "x64");
  const platform = options.platform;

  // 1. Current-user profile/state directory, via the injected PlatformPort.
  const profileDirectory = await platform.appDataDirectory();

  // 2. Authority lock, acquired BEFORE any HostBackend creation/use.
  const lease = await options.authorityLock.acquire();

  let endpointLease: DesktopEndpointLease | undefined;
  try {
    // 3. Current-user-only private endpoint.
    endpointLease = await options.privateEndpoint.createCurrentUserOnly(profileDirectory);
    try {
      const loadedInstallerOptions =
        options.installer ??
        (options.managedInstall === undefined
          ? undefined
          : await loadInstallerTrustedKeys(
              options.managedInstall.trustedKeysDirectory === undefined
                ? defaultRuntimeKeysDirectory()
                : [options.managedInstall.trustedKeysDirectory, defaultRuntimeKeysDirectory()],
              { environment: options.managedInstall.environmentTrustedKeys !== false },
            ));
      const prepareStaging = options.installer === undefined ? options.managedInstall?.prepareStaging : undefined;
      const installerOptions =
        loadedInstallerOptions === undefined || prepareStaging === undefined
          ? loadedInstallerOptions
          : { ...loadedInstallerOptions, prepareStaging };
      const runtimeInstallDirectory = resolveManagedRuntimeInstallDirectory({
        stateDirectory: profileDirectory,
        ...(options.managedInstall?.installDirectory === undefined
          ? {}
          : { installDirectory: options.managedInstall.installDirectory }),
      });
      // 4. HostBackend initialization.
      const backend = new HostBackend({
        stateDirectory: profileDirectory,
        runtimeInstallDirectory,
        ...(options.resolver === undefined ? {} : { resolver: options.resolver }),
        ...(installerOptions === undefined ? {} : { installer: installerOptions }),
      });
      await backend.initialize();

      const runtimeSession = options.runtimeSession;
      const activeWorkspace = seams.getActiveWorkspace?.();
      const sessionRef: FacadeContext["sessionRef"] = { current: undefined };
      const connectionChanges = new IsolatedForwarder<void>();
      const startup = new DesktopRuntimeStartup(() => connectionChanges.publish(undefined));
      const residents = new IsolatedForwarder<DesktopResidentsChange>();
      const residentTerminalOutcomes = new IsolatedForwarder<ReadonlyArray<CommandLedgerEntry>>();
      const interaction = new DesktopInteractionHost(sessionRef);
      const authority = authorityIdentityFromLease(lease);
      const projectReads = new ProjectReadServices();
      const journal = await DeliveryJournal.open(profileDirectory);
      const facadeContext: FacadeContext = {
        projectReads,
        conversations: new ConversationCoordinator(
          (scope, signal) => openSessionContext(facadeContext, scope, signal),
          journal,
          async ({ workspaceId, sessionId }, id) => {
            const cwd = workspaceId === CHAT_WORKSPACE_ID ? seams.chatWorkspace?.cwd
              : await seams.resolveImportWorkspace?.(workspaceId) ??
                (activeWorkspace?.workspaceId === workspaceId ? activeWorkspace.cwd : undefined);
            if (!cwd) return;
            return projectReads.archive(cwd).findSubmission(sessionId, id);
          },
          runtimeSession?.approvalRevision,
          ({ workspaceId, sessionId }) => {
            seams.catalog?.notifyMutated?.({ workspaceId, sessionId, reason: "updated" });
          },
        ),
        sessionViews: new WeakMap(),
        evaluationOwner: {},
        sessionFileOperations: new Map(),
        projectMoving: { current: false },
        sessionPurge: createNodeSessionPurgeMaintenance({
          workingDirectory: profileDirectory,
          executablePath: async () => {
            const installed = await backend.installer.currentManifest();
            return installed && supportsSessionPurgeMaintenance(installed.manifest) ? installed.entrypointPath : undefined;
          },
          onDiagnostic: info => seams.hostLog?.write(info.status === "complete" ? "info" : "warn", "session.purge", JSON.stringify(info)),
        }),
        authority,
        platform: platform.platform,
        arch,
        backend,
        seams,
        sessionRef,
        startup,
        runtimeTouched: { current: false },
        connectionChanges,
        selectedWorkspace: { current: activeWorkspace },
        lastUnavailable: { current: undefined },
        lastDisconnect: { current: runtimeSession?.lastDisconnect?.() },
        ...createSessionForwarders(),
        residents,
        residentTerminalOutcomes,
        interaction,
        bindSession: { current: (next) => {
          sessionRef.current = next;
        } },
        runtimeSession,
        workspaceCwd: { current: activeWorkspace?.cwd ?? seams.getWorkspaceCwd?.() },
        profileDirectory,
        runtimeInstallDirectory,
        endpoint: endpointLease.endpoint,
        hasTrustedKey: installerOptions?.trustedKeys !== undefined && Object.keys(installerOptions.trustedKeys).length > 0,
        ...(installerOptions === undefined ? {} : { installerOptions }),
        ...(options.managedInstall === undefined ? {} : { managedInstall: options.managedInstall }),
      };
      const { facade, commands } = buildFacade(facadeContext);
      const composition = new DesktopHostCompositionImpl({
        facade,
        status: "read-only",
        facadeContext,
        lease,
        endpointLease,
        runtimeSession,
        sessionStarted: false,
        deleteWorkspaceSessions: commands.deleteWorkspaceSessions,
      });
      startupStage("host", startedAt, seams);
      startup.start(() => composition.initializeRuntime(options));
      if (options.deferredRuntime !== true) await startup.ready();
      return composition;
    } catch (error) {
      // Construction failure happened before Runtime startup ownership began.
      // Release the endpoint reservation without masking the original error.
      const endpoint = endpointLease;
      if (endpoint !== undefined) {
        await bestEffort(() => endpoint.release());
      }
      throw error;
    }
  } catch (error) {
    await bestEffort(() => lease.release());
    throw error;
  }
}

async function bestEffort(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch {
    // Cleanup failures never mask the original failure; the resource stays
    // held and the next owner fails closed instead of racing.
  }
}

function startupStage(stage: string, startedAt: number, seams: DesktopFacadeSeams): void {
  seams.hostLog?.write("info", "desktop.startup", `stage=${stage} elapsedMs=${Math.round((performance.now() - startedAt) * 100) / 100}`);
}

function errorDetailForLog(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}
