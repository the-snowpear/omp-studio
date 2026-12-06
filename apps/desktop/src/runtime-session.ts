/**
 * Production Desktop Runtime session port.
 *
 * Spawns the trusted managed executable under the selected workspace cwd
 * (`--cwd <dir>`), performs the Bridge bootstrap/handshake and wires a
 * `StudioRuntimeSessionController`; `rebind` stops the current Runtime and
 * spawns it again under a new workspace cwd. All of this stays in the
 * Main process — the Renderer never sees an executable path, endpoint,
 * token or PID.
 *
 * Startup rules:
 * - Without a selected workspace `start` returns `undefined` (read-only).
 *   `%APPDATA%\omp-studio` is never impersonated as a project directory.
 * - Without a managed installation (`installer.currentManifest()`) the
 *   port returns `undefined` instead of throwing, so a missing runtime
 *   keeps the whole app read-only instead of killing startup.
 * - The executable path comes ONLY from `currentManifest().entrypointPath`
 *   under the Host installer root (packaged: `$INSTDIR\runtime`);
 *   `RuntimeResolution` never carries one.
 * - `stop` / `rebind` fail closed: the controller is disposed, the process
 *   is stopped and the bridge is closed — a dead Runtime is never reported
 *   as connected.
 *
 * Bridge token state lives under `<profile>/bridge/` (never inside the
 * user's project directory).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readFile, rm, mkdir } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { RuntimeInstaller, writeJsonAtomic } from "@omp-studio/runtime-installer";
import type { Socket } from "node:net";
import { join, resolve } from "node:path";
import { terminateProcessTree } from "./platform/process-tree.js";

import { redactText, type HostRuntimeHelloView, type HostRuntimeDisconnect, type HostRuntimeUnavailable } from "@omp-studio/host-client-api";
import {
  CommandLedger,
  FileSessionLeaseStore,
  NodeRuntimeProcessPort,
  POSIX_PROCESS_GROUP_SPAWN_OPTIONS,
  PosixProcessGroupContainment,
  StudioBridgeClient,
  StudioBridgeHandshakeError,
  StudioRuntimeSessionController,
  buildProcessProbeArgs,
  createBridgeBootstrap,
  createWindowsBridgeAclPort,
  ensurePrivateSocketDirectory,
  sweepStaleSockets,
  type BridgeBootstrap,
  type RuntimeContainmentPort,
  type RuntimePublication,
  type SessionLease,
  type SessionLeaseStore,
  type WindowsBridgeAclPort,
} from "@omp-studio/studio-host";
import { timeTravelService } from "./time-travel-service.js";
import { registerPerformanceController } from "./desktop-performance.js";
import { desktopSocketTmpRoot } from "./platform/desktop-paths.js";
import type {
  ApprovalMode,
  CommandLedgerEntry,
  EnvironmentId,
  OperatorCommandManifest,
  OperatorStateSnapshot,
  RequestId,
  RuntimeEpoch,
  RuntimeId,
  SessionBinding,
  StudioHelloResponse,
  ThreadId,
  WorkspaceId,
} from "@omp-studio/studio-protocol";
import type {
  ResidentSessionPhase,
  ResidentSessionRow,
  ResidentWaitKind,
  ResidentsReadModel,
  RuntimeUnavailableCode,
} from "@omp-studio/client-contract";

import type {
  DesktopResidentsChange,
  DesktopRuntimeSession,
  DesktopRuntimeSessionContext,
  DesktopRuntimeSessionPort,
  DesktopSessionSwitchIntent,
} from "./host-composition.js";
import type { HostLog } from "./host-log.js";
import { startMemoryCredentialBroker, type MemoryCredentialProvider } from "./memory-credentials.js";
import { UpdateRestartBlockedError, updateRestartBlockerForSnapshot } from "./update-restart.js";
import { desktopText, getDesktopLanguage, onDesktopLanguageChange } from "./desktop-language-shared.js";

/** Process lifecycle only; workspace/session coordination belongs to the resident pool. */
export type SingleRuntimeWorkerPort = Pick<
  DesktopRuntimeSessionPort,
  "attachSessionSink" | "stop" | "confirmClose" | "lastUnavailable" | "lastDisconnect"
> & {
  start(context: DesktopRuntimeSessionContext, signal: AbortSignal): Promise<DesktopRuntimeSession | undefined>;
};

/** Cancellation of an awaited read or handshake. The owning launch still joins process cleanup. */
async function waitForStartup<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export interface DesktopRuntimeSessionPortOptions {
  readonly onPtyInputWait?: (wait: NonNullable<OperatorStateSnapshot["ptyInputWaits"]>[number]) => void;
  readonly managedBrowser?: boolean;
  readonly memoryCredentials?: MemoryCredentialProvider;
  /** Bridge token state lives under `<profile>/<bridgeDirectoryName>`; defaults to `bridge`. */
  readonly bridgeDirectoryName?: string;
  /** Injectable current-user ACL provider for the bridge directory/token. */
  readonly windowsAcl?: WindowsBridgeAclPort;
  /**
   * POSIX: short private directory for Bridge sockets (macOS caps socket paths
   * at 104 bytes, which `<profile>/bridge` exceeds). Defaults to a
   * profile-scoped directory under the stable per-user temp root.
   */
  readonly socketDirectory?: (profileDirectory: string) => Promise<string>;
  /** Injectable socket connector (tests); defaults to `node:net` createConnection. */
  readonly connectSocket?: (endpoint: string) => Socket;
  /** Injectable process spawner (tests); defaults to `node:child_process` spawn. */
  readonly spawnProcess?: typeof spawn;
  /** Host-owned diagnostic log; omitted in tests that do not care about files. */
  readonly log?: HostLog;
  /** Process containment; defaults to a plain kill-based fallback (no Job Object in P1). */
  readonly containment?: RuntimeContainmentPort;
  /** Studio protocol versions the Host supports; defaults to the protocol default. */
  readonly supportedProtocolVersions?: readonly number[];
  readonly handshakeTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** Consecutive automatic reconnect/relaunch attempts; default 1, zero disables.
   * Reset after 30 seconds connected or an explicit manual activation. */
  readonly autoRespawnLimit?: number;
  /** Delay before an automatic relaunch; default 500ms. */
  readonly autoRespawnDelayMs?: number;
  /** Maximum concurrently resident Runtime Workers. Omitted means no application-level cap. */
  readonly maxResidentSessions?: number;
  /** @deprecated Worker parking is owned by the Runtime; this option is retained for test/API compatibility. */
  readonly idleWorkerTtlMs?: number;
  /** Cross-process Session writer lease store; production defaults under the profile directory. */
  readonly sessionLeaseStore?: SessionLeaseStore;
  /** Session writer lease heartbeat interval; injectable for lifecycle tests. */
  readonly leaseHeartbeatIntervalMs?: number;
  /** Opaque Broker owner identity; production creates one per Host process. */
  readonly ownerId?: string;
  /** Injectable Worker port factory used by desktop multi-session tests. */
  readonly workerPortFactory?: (input: {
    readonly resumeSessionId?: string;
    readonly model?: string;
    readonly allowRelocation?: boolean;
    readonly nextRuntimeEpoch: () => number;
  }) => SingleRuntimeWorkerPort;
}

/** P1 fallback containment: tree-aware force-kill fallback. */
const KILL_BASED_CONTAINMENT: RuntimeContainmentPort = {
  requestStop(child: ChildProcess): void {
    if (process.platform === "win32") {
      child.kill();
      return;
    }
    terminateProcessTree(child, "SIGTERM");
  },
  forceStop(child: ChildProcess): void {
    terminateProcessTree(child, "SIGKILL");
  },
};

function helloView(hello: StudioHelloResponse, classification: SessionBinding["classification"]): HostRuntimeHelloView {
  return {
    runtimeId: hello.runtimeInstanceId,
    runtimeEpoch: Number(hello.runtimeEpoch),
    classification,
    backend: "studio-host",
    runtimeVersion: hello.runtimeVersion,
    upstreamVersion: hello.upstreamVersion,
    upstreamCommit: hello.upstreamCommit,
  };
}

/** True only for a real, non-symlink directory. Never treats process.cwd() as a fallback. */
export async function isUsableWorkspaceDirectory(cwd: string): Promise<boolean> {
  if (cwd.length === 0) {
    return false;
  }
  try {
    const metadata = await lstat(cwd);
    return metadata.isDirectory() && !metadata.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Fail closed: a command manifest whose hash or upstream commit disagrees with hello is dropped. */
export function selectVerifiedCommandManifest(
  hello: Pick<StudioHelloResponse, "commandManifestHash" | "upstreamCommit">,
  manifest: OperatorCommandManifest,
): OperatorCommandManifest | undefined {
  if (manifest.hash !== hello.commandManifestHash) {
    return undefined;
  }
  if (manifest.upstreamCommit !== hello.upstreamCommit) {
    return undefined;
  }
  return manifest;
}

interface ResidentRuntime {
  sessionId: string;
  /**
   * The workspace this Worker was spawned under. A Runtime process binds its
   * cwd at spawn time (`--cwd`). Re-registering that directory can assign a
   * new registry ID to the same Worker without changing its cwd.
   */
  workspace: { workspaceId: string; cwd: string };
  port: SingleRuntimeWorkerPort;
  session: DesktopRuntimeSession;
  stopping: boolean;
  lease: SessionLease;
  lastSelected: number;
  idleSince: number | undefined;
  lastActivityAt: string;
  lastCommitSeq: number;
  unsubscribePublication: (() => void) | undefined;
  heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

type StartingRuntime = {
  readonly port: SingleRuntimeWorkerPort;
  lease: SessionLease | undefined;
};

class RuntimePoolCoordinator {
  #activeScoped = 0;
  #exclusiveActive = false;
  readonly #exclusiveQueue: Array<{ readonly operation: () => Promise<unknown>; readonly resolve: (value: unknown) => void; readonly reject: (error: unknown) => void }> = [];
  readonly #scopedWaiters: Array<(release: () => void) => void> = [];
  readonly #scopes = new Map<string, Promise<void>>();

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#exclusiveQueue.push({ operation, resolve: value => resolve(value as T), reject });
      this.#pump();
    });
  }

  runScoped<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#scopes.get(key) ?? Promise.resolve();
    const run = previous.then(async () => {
      const release = await this.#acquireScoped();
      try { return await operation(); }
      finally { release(); }
    });
    const tail = run.then(() => undefined, () => undefined);
    this.#scopes.set(key, tail);
    void tail.then(() => { if (this.#scopes.get(key) === tail) this.#scopes.delete(key); });
    return run;
  }

  #acquireScoped(): Promise<() => void> {
    return new Promise(resolve => {
      if (!this.#exclusiveActive && this.#exclusiveQueue.length === 0) this.#grantScoped(resolve);
      else this.#scopedWaiters.push(resolve);
    });
  }

  #grantScoped(resolve: (release: () => void) => void): void {
    this.#activeScoped++;
    resolve(() => { this.#activeScoped--; this.#pump(); });
  }

  #pump(): void {
    if (this.#exclusiveActive || this.#activeScoped > 0) return;
    const exclusive = this.#exclusiveQueue.shift();
    if (exclusive) {
      this.#exclusiveActive = true;
      void Promise.resolve().then(exclusive.operation).then(exclusive.resolve, exclusive.reject).finally(() => {
        this.#exclusiveActive = false;
        this.#pump();
      });
      return;
    }
    for (const resolve of this.#scopedWaiters.splice(0)) this.#grantScoped(resolve);
  }
}

/**
 * POSIX Bridge and live-audio sockets live in a short profile-scoped directory
 * (sun_path limit). Desktop live audio derives the same directory to check the
 * endpoint a Runtime advertises.
 */
export function runtimeSocketDirectory(profileDirectory: string): Promise<string> {
  return ensurePrivateSocketDirectory(`profile:${resolve(profileDirectory)}`, { tmpRoot: desktopSocketTmpRoot() });
}

/**
 * Production multi-session coordinator. Each resident Session owns an
 * independent single-Worker port; selecting a sibling only changes the
 * active facade binding and leaves the previous Worker running.
 */
export function createDesktopRuntimeSessionPort(
  options: DesktopRuntimeSessionPortOptions = {},
): DesktopRuntimeSessionPort {
  const maxResidentSessions = options.maxResidentSessions ?? Number.POSITIVE_INFINITY;
  if (maxResidentSessions !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(maxResidentSessions) || maxResidentSessions < 1)) {
    throw new TypeError("maxResidentSessions must be a positive integer when provided");
  }
  // Runtime 进程不由桌面空闲计时器回收。Runtime 内部的 Worker 由 OMP
  // AgentLifecycleManager 负责停驻/唤醒，避免把 Worker 的内存维护误变成
  // Bridge/Runtime 断开。`idleWorkerTtlMs` 仅保留为兼容字段，不再驱动进程。
  const leaseHeartbeatIntervalMs = options.leaseHeartbeatIntervalMs ?? 10_000;
  if (!Number.isSafeInteger(leaseHeartbeatIntervalMs) || leaseHeartbeatIntervalMs <= 0) {
    throw new TypeError("leaseHeartbeatIntervalMs must be a positive integer");
  }
  const ownerId = options.ownerId ?? `desktop-${process.pid}-${randomUUID()}`;
  const residents = new Map<string, ResidentRuntime>();
  const evaluationSessions = new Set<string>();
  let socketSweep: Promise<void> | undefined;
  const workerOptions: DesktopRuntimeSessionPortOptions = {
    ...options,
    async socketDirectory(profileDirectory) {
      const directory = await (options.socketDirectory ?? runtimeSocketDirectory)(profileDirectory);
      // Leftovers of a crashed Host, swept once; young sockets are skipped so a
      // Runtime that is binding right now is never touched.
      socketSweep ??= sweepStaleSockets(directory, { minAgeMs: 60_000 }).then(() => undefined, () => undefined);
      await socketSweep;
      return directory;
    },
  };
  let context: DesktopRuntimeSessionContext | undefined;
  let fallbackInstaller: RuntimeInstaller | undefined;
  let fallbackOptions: DesktopRuntimeSessionContext["installer"];
  const installerFor = (launchContext: DesktopRuntimeSessionContext): Pick<RuntimeInstaller, "currentManifest"> => {
    if (launchContext.installerInstance) return launchContext.installerInstance;
    if (fallbackInstaller?.rootDirectory !== launchContext.runtimeInstallDirectory || fallbackOptions !== launchContext.installer) {
      fallbackOptions = launchContext.installer;
      fallbackInstaller = new RuntimeInstaller(launchContext.runtimeInstallDirectory, fallbackOptions);
    }
    return fallbackInstaller;
  };
  /**
   * The workspace new Workers are launched under, i.e. the active project.
   * Residents of other workspaces stay alive and keep streaming; switching
   * projects only moves this pointer and the active session binding.
   */
  let workspace: { workspaceId: string; cwd: string } | undefined;
  let activeSessionId: string | undefined;
  let leaseStore: SessionLeaseStore | undefined = options.sessionLeaseStore;
  let runtimeEpoch = 0;
  let selection = 0;
  let lifetime = new AbortController();
  let stoppingPool: Promise<void> | undefined;
  const coordinator = new RuntimePoolCoordinator();
  const starting = new Set<StartingRuntime>();
  const cancelStartup = () => lifetime.abort(new Error("Runtime startup cancelled by stop"));
  let lastUnavailable: HostRuntimeUnavailable | undefined;
  let lastDisconnect: HostRuntimeDisconnect | undefined;
  let sessionSink: ((session: DesktopRuntimeSession | undefined) => void) | undefined;
  const residentSinks = new Set<(change: DesktopResidentsChange) => void>();
  /**
   * Several owners follow the active project (the composition's facade context
   * and the Main-process workspace cwd used by chrome), so this is a set
   * rather than the single-listener shape `attachSessionSink` uses.
   */
  const workspaceSinks = new Set<(workspace: { workspaceId: string; cwd: string }) => void>();

  const residentWaitKind = (snapshot: OperatorStateSnapshot | undefined): ResidentWaitKind | undefined => {
    // The GUI-owned interaction is the strongest waiting signal. A plan
    // review remains visible as waiting even after the Runtime has stopped
    // streaming, and therefore must win over the idle fallback.
    if (snapshot !== undefined && snapshot.pendingInteraction?.owner === "gui") {
      const kind = snapshot.pendingInteraction.request.kind;
      return kind === "approval" || kind === "confirm" ? "approval" : "ask";
    }
    if (snapshot?.plan?.status === "review") return "plan";
    return undefined;
  };

  const residentRow = (resident: ResidentRuntime): ResidentSessionRow => {
    const snapshot = resident.session.controller.publication()?.snapshot;
    const waitKind = residentWaitKind(snapshot);
    const phase: ResidentSessionPhase = waitKind !== undefined
      ? "waiting"
      : snapshot?.isCompacting === true
        ? "compacting"
        : snapshot?.isStreaming === true
          ? "running"
          : "idle";
    const lastTurnError = phase !== "idle"
      ? false
      : snapshot?.retry !== undefined
        ? false
        : snapshot?.lastTurnError !== undefined
          ? snapshot.lastTurnError
          : snapshot?.lastTurnOutcome === "completed"
            ? false
            : undefined;
    return {
      sessionId: (snapshot?.sessionId ?? resident.sessionId) as ResidentSessionRow["sessionId"],
      workspaceId: resident.workspace.workspaceId as ResidentSessionRow["workspaceId"],
      phase,
      pendingMessages: snapshot?.pendingMessages ?? 0,
      ...(waitKind === undefined ? {} : { waitKind }),
      ...(lastTurnError === undefined ? {} : { lastTurnError }),
      // The resident roster is the only live channel for non-selected
      // sessions: surface their in-memory title so sidebar rows refresh
      // without a re-selection.
      ...(snapshot?.sessionTitle === undefined ? {} : { title: snapshot.sessionTitle }),
      ...(snapshot?.sessionTitleSource === undefined ? {} : { titleSource: snapshot.sessionTitleSource }),
      lastActivityAt: resident.lastActivityAt,
    };
  };

  const listResidents = (): ResidentsReadModel => ({
    residents: [...residents.values()].filter(r => !evaluationSessions.has(r.sessionId))
      .sort((left, right) => right.lastSelected - left.lastSelected || left.sessionId.localeCompare(right.sessionId))
      .map(residentRow),
    ...(activeSessionId === undefined
      ? {}
      : { activeSessionId: activeSessionId as NonNullable<ResidentsReadModel["activeSessionId"]> }),
    generatedAt: new Date().toISOString(),
  });

  let lastResidentsFingerprint: string | undefined;
  let residentPublicationDepth = 0;
  let deferredResidentTerminalOutcomes: CommandLedgerEntry[] = [];
  const emitResidents = (terminalOutcomes: readonly CommandLedgerEntry[] = []): void => {
    if (residentPublicationDepth > 0) {
      deferredResidentTerminalOutcomes.push(...terminalOutcomes);
      return;
    }
    const model = listResidents();
    const fingerprint = JSON.stringify({
      residents: model.residents,
      activeSessionId: model.activeSessionId,
    });
    if (terminalOutcomes.length === 0 && fingerprint === lastResidentsFingerprint) return;
    lastResidentsFingerprint = fingerprint;
    const change = {
      ...model,
      ...(terminalOutcomes.length === 0
        ? {}
        : { terminalOutcomes }),
    } as DesktopResidentsChange;
    for (const sink of [...residentSinks]) {
      try {
        sink(change);
      } catch {
        // A read-model consumer must never interfere with Runtime I/O.
      }
    }
  };

  /** Hold intermediate broker states until a planned active-Worker handoff
   * has either committed to its replacement or failed. Runtime loss remains
   * observable on failure; successful handoffs publish only the stable model. */
  const batchResidentPublications = (): (() => void) => {
    residentPublicationDepth += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      residentPublicationDepth -= 1;
      if (residentPublicationDepth > 0) return;
      const terminalOutcomes = deferredResidentTerminalOutcomes;
      deferredResidentTerminalOutcomes = [];
      emitResidents(terminalOutcomes);
    };
  };

  async function rebindResidentIdentity(resident: ResidentRuntime): Promise<void> {
    const sessionId = resident.session.controller.publication()?.snapshot.sessionId;
    if (!sessionId || sessionId === resident.sessionId || resident.stopping) return;
    if (residents.has(sessionId)) throw new Error(desktopText("新会话已由另一个常驻 Worker 占用", "The new session identity already has a resident Worker"));
    const lease = await getLeaseStore().acquire({ sessionId, ownerId });
    if (resident.stopping || resident.session.controller.publication()?.snapshot.sessionId !== sessionId) {
      await lease.release();
      return;
    }
    if (residents.has(sessionId)) {
      await lease.release();
      throw new Error(desktopText("新会话已由另一个常驻 Worker 占用", "The new session identity already has a resident Worker"));
    }
    const previousId = resident.sessionId;
    const previousLease = resident.lease;
    residents.delete(previousId);
    resident.sessionId = sessionId;
    resident.lease = lease;
    residents.set(sessionId, resident);
    if (activeSessionId === previousId) activeSessionId = sessionId;
    if (evaluationSessions.delete(previousId)) evaluationSessions.add(sessionId);
    try { await previousLease.release(); }
    catch (error) { options.log?.write("warn", "runtime.worker.lease-release-failed", errorDetail(error)); }
    emitResidents();
  }

  const trackResidentPublication = (resident: ResidentRuntime, session: DesktopRuntimeSession): void => {
    resident.unsubscribePublication?.();
    resident.unsubscribePublication = undefined;
    resident.session = session;
    const current = session.controller.publication();
    resident.lastCommitSeq = current?.commitSeq ?? resident.lastCommitSeq;
    resident.lastActivityAt = current?.publishedAt ?? new Date().toISOString();
    const waiting = new Set<string>();
    resident.unsubscribePublication = session.onPublication((publication) => {
      if (publication.commitSeq <= resident.lastCommitSeq) return;
      resident.lastCommitSeq = publication.commitSeq;
      const waits = publication.snapshot.ptyInputWaits ?? [];
      const nextWaiting = new Set(waits.filter(wait => wait.waiting).map(wait => wait.toolCallId));
      for (const wait of waits) if (wait.waiting && wait.notify && !waiting.has(wait.toolCallId)) options.onPtyInputWait?.(wait);
      waiting.clear();
      for (const id of nextWaiting) waiting.add(id);
      resident.lastActivityAt = publication.publishedAt;
      if (publication.snapshot.sessionId !== resident.sessionId) {
        void runExclusive(async () => {
          try {
            await rebindResidentIdentity(resident);
            emitResidents(publication.terminalOutcomes);
          } catch (error) {
            if (activeSessionId === resident.sessionId) sessionSink?.(undefined);
            await stopResident(resident);
            throw error;
          }
        }).catch(error => options.log?.write("error", "runtime.worker.rebind-failed", errorDetail(error)));
      } else emitResidents(publication.terminalOutcomes);
      // A publication is Runtime activity even when its resulting snapshot is
      // idle (for example a completed setting command). Start the idle window
      // from this publication rather than an older selection timestamp.
      resident.idleSince = sessionIsIdle(resident.session) ? Date.now() : undefined;
      armIdleTimer(resident);
    });
  };

  /**
   * Move the active-project pointer and tell every follower, so cwd-derived
   * reads (session catalog, archive, models/mcp scope) follow the selected
   * Worker. A no-op when the pointer already names this workspace.
   */
  const adoptWorkspace = (next: { workspaceId: string; cwd: string }): void => {
    if (workspace?.workspaceId === next.workspaceId && workspace.cwd === next.cwd) return;
    workspace = next;
    for (const sink of [...workspaceSinks]) {
      try {
        sink(next);
      } catch {
        // Isolate followers from the selection path.
      }
    }
  };

  const rememberUnavailable = (facts: HostRuntimeUnavailable | undefined): void => {
    lastUnavailable = facts;
  };

  const rememberDisconnect = (facts: HostRuntimeDisconnect | undefined): void => {
    lastDisconnect = facts === undefined ? undefined : {
      code: facts.code,
      reason: redactText(facts.reason),
      occurredAt: facts.occurredAt ?? lastDisconnect?.occurredAt ?? new Date().toISOString(),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    };
  };

  let restartPrepared = false;
  const updateRestartBlocker = (): string | undefined => {
    for (const resident of residents.values()) {
      if (resident.session.hello() === undefined) continue;
      const blocker = updateRestartBlockerForSnapshot(resident.session.controller.publication()?.snapshot);
      if (blocker) return blocker;
    }
    return undefined;
  };
  const runExclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const signal = lifetime.signal;
    return coordinator.runExclusive(() => {
      signal.throwIfAborted();
      if (restartPrepared) throw new Error("Runtime is restarting for an update");
      return operation();
    });
  };
  const runScoped = <T>(key: string, operation: () => Promise<T>): Promise<T> => {
    const signal = lifetime.signal;
    if (restartPrepared) return Promise.reject(new Error("Runtime is restarting for an update"));
    return coordinator.runScoped(key, async () => {
      signal.throwIfAborted();
      if (restartPrepared) throw new Error("Runtime is restarting for an update");
      return operation();
    });
  };

  const nextRuntimeEpoch = (): number => {
    runtimeEpoch += 1;
    return runtimeEpoch;
  };

  const getLeaseStore = (): SessionLeaseStore => {
    if (leaseStore !== undefined) return leaseStore;
    const profileDirectory = context?.profileDirectory;
    if (profileDirectory === undefined) throw new Error("Runtime context is not initialized");
    leaseStore = new FileSessionLeaseStore({ directory: join(profileDirectory, "broker", "session-leases") });
    return leaseStore;
  };

  const workerPort = (resumeSessionId?: string, model?: string, noContextFiles?: boolean, allowRelocation?: boolean): SingleRuntimeWorkerPort => {
    const port =
      options.workerPortFactory?.({
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
        ...(model === undefined ? {} : { model }),
        ...(allowRelocation === undefined ? {} : { allowRelocation }),
        nextRuntimeEpoch,
      }) ?? createSingleDesktopRuntimeSessionPort(workerOptions, installerFor, resumeSessionId, nextRuntimeEpoch, model, noContextFiles, allowRelocation);
    port.attachSessionSink?.((session) => {
      // Ownership comes from the Worker port, never from a returned snapshot.
      // A launch is selected only after admission; late callbacks from retired
      // Workers and early callbacks before the resident is registered are inert.
      const resident = [...residents.values()].find((candidate) => candidate.port === port);
      if (resident === undefined || resident.stopping) return;
      const isActive = activeSessionId === resident.sessionId;
      if (session !== undefined) {
        const snapshot = session.controller.publication()?.snapshot;
        if (snapshot?.sessionId !== resident.sessionId) {
          if (isActive) {
            rememberUnavailable(unavailableFacts("launch-failed", "Runtime Worker authenticated a different Session identity"));
            sessionSink?.(undefined);
          }
          return;
        }
        trackResidentPublication(resident, session);
        if (isActive) {
          rememberDisconnect(undefined);
          rememberUnavailable(undefined);
        }
      } else if (isActive) {
        rememberDisconnect(port.lastDisconnect?.());
        rememberUnavailable(port.lastUnavailable?.());
      }
      if (isActive) sessionSink?.(session);
      emitResidents();
    });
    return port;
  };

  const stopResident = async (resident: ResidentRuntime): Promise<void> => {
    resident.stopping = true;
    try {
      await resident.port.stop();
    } catch (error) {
      resident.stopping = false;
      throw error;
    }
    resident.unsubscribePublication?.();
    resident.unsubscribePublication = undefined;
    if (resident.heartbeatTimer !== undefined) clearInterval(resident.heartbeatTimer);
    resident.heartbeatTimer = undefined;
    if (resident.idleTimer !== undefined) clearTimeout(resident.idleTimer);
    resident.idleTimer = undefined;
    // The Worker is already gone; a leftover lease file only delays a future
    // takeover (stale after 30s) and must not wedge this resident in the map.
    // try/catch (not .catch): release() may throw synchronously.
    try {
      await resident.lease.release();
    } catch (error) {
      options.log?.write("warn", "runtime.worker.lease-release-failed", errorDetail(error));
    }
    residents.delete(resident.sessionId);
    evaluationSessions.delete(resident.sessionId);
    if (activeSessionId === resident.sessionId) activeSessionId = undefined;
    emitResidents();
  };

  const discardStartup = async (worker: StartingRuntime): Promise<void> => {
    await worker.port.stop();
    starting.delete(worker);
    try {
      await worker.lease?.release();
    } catch (error) {
      options.log?.write("warn", "runtime.worker.lease-release-failed", errorDetail(error));
    }
  };

  const stopAll = async (): Promise<void> => {
    for (const worker of starting) await discardStartup(worker);
    const current = [...residents.values()];
    for (const resident of current) await stopResident(resident);
  };

  /** Residents spawned under one workspace, most recently selected first. */
  const residentsOfWorkspace = (workspaceId: string): ResidentRuntime[] =>
    [...residents.values()]
      .filter((resident) => resident.workspace.workspaceId === workspaceId)
      .sort((left, right) => right.lastSelected - left.lastSelected);

  /**
   * Spawn one Worker. `launchWorkspace` overrides the active project for
   * relaunches that must land back in the workspace the previous Worker was
   * bound to (lease loss, evacuation) — a Runtime cwd is fixed at spawn, so
   * reusing the active pointer there would silently migrate a Session.
   */
  const launchWorker = async (
    resumeSessionId?: string,
    launchWorkspace?: { workspaceId: string; cwd: string },
    model?: string,
    noContextFiles?: boolean,
    evaluation = false,
    background = false,
    allowRelocation?: boolean,
  ): Promise<DesktopRuntimeSession | undefined> => {
    const signal = lifetime.signal;
    signal.throwIfAborted();
    const launchContext = context;
    const selected = launchWorkspace ?? workspace;
    if (launchContext === undefined || selected === undefined) {
      options.log?.write(
        "warn",
        "runtime.launch.skip",
        launchContext === undefined ? "no-context" : "no-workspace",
      );
      rememberUnavailable(
        unavailableFacts(
          selected === undefined ? "no-workspace" : "launch-failed",
          selected === undefined ? "no workspace is selected" : "runtime session context is not initialized",
        ),
      );
      return undefined;
    }
    if (residents.size + starting.size >= maxResidentSessions) {
      // Capacity admission must never stop an existing Runtime. A Runtime owns
      // the Bridge and its in-process Worker lifecycle; desktop-side eviction
      // would turn memory maintenance into a visible Runtime disconnect.
      throw new Error("Runtime worker capacity is exhausted; no Runtime Worker may be evicted");
    }
    const port = workerPort(resumeSessionId, model, noContextFiles, allowRelocation);
    const worker: StartingRuntime = { port, lease: undefined };
    starting.add(worker);
    try {
      if (resumeSessionId !== undefined) {
        worker.lease = await getLeaseStore().acquire({ sessionId: resumeSessionId, ownerId });
      }
      signal.throwIfAborted();
      const session = await port.start({ ...launchContext, workspace: selected }, signal);
      signal.throwIfAborted();
      if (session === undefined) {
        rememberUnavailable(port.lastUnavailable?.() ?? unavailableFacts("launch-failed", "Runtime did not become ready"));
        return undefined;
      }
      const snapshot = session.controller.publication()?.snapshot;
      if (snapshot === undefined || session.hello() === undefined) {
        throw new Error("Runtime Worker did not publish a ready Session snapshot");
      }
      if (resumeSessionId !== undefined && snapshot.sessionId !== resumeSessionId) {
        if (snapshot.resumedFromSessionId !== resumeSessionId && snapshot.continuationOf !== resumeSessionId) throw new Error("Runtime Worker authenticated a different Session identity");
        await worker.lease?.release();
        worker.lease = undefined;
      }
      const lease = worker.lease ??= await getLeaseStore().acquire({ sessionId: snapshot.sessionId, ownerId });
      signal.throwIfAborted();
      if (residents.has(snapshot.sessionId)) {
        throw new Error("Runtime Worker returned an already-resident Session identity");
      }
      // New Workers inherit the last pending global mode before becoming visible.
      if (pendingApprovalMode !== undefined) {
        await waitForStartup(invokePermissionMode(session, pendingApprovalMode, !background), signal);
        signal.throwIfAborted();
      }
      const resident: ResidentRuntime = {
        sessionId: snapshot.sessionId,
        workspace: selected,
        port,
        session,
        stopping: false,
        lease,
        lastSelected: 0,
        idleSince: undefined,
        lastActivityAt: new Date().toISOString(),
        lastCommitSeq: 0,
        unsubscribePublication: undefined,
        heartbeatTimer: undefined,
        idleTimer: undefined,
      };
      if (evaluation) evaluationSessions.add(snapshot.sessionId);
      residents.set(snapshot.sessionId, resident);
      starting.delete(worker);
      trackResidentPublication(resident, session);
      emitResidents();
      if (lease.heartbeat !== undefined) {
        resident.heartbeatTimer = setInterval(() => {
          void Promise.resolve(resident.lease.heartbeat?.()).catch((error) => {
            options.log?.write("error", "runtime.worker.lease-lost", errorDetail(error));
            void runExclusive(async () => {
              if (residents.get(resident.sessionId) !== resident) return;
              const sessionId = resident.sessionId;
              const wasActive = activeSessionId === sessionId;
              // Fence the dead writer before process shutdown/relaunch. Otherwise
              // the facade retains a stale Session whose hello/snapshot already
              // vanished, and Composer core.abort races into UNAVAILABLE.
              if (wasActive) {
                rememberDisconnect({ code: "lease-lost", reason: "session writer lease was lost" });
                sessionSink?.(undefined);
                // Wake facade lifecycle observers immediately; process stop can
                // take seconds and must not leave a clickable stale snapshot.
                emitResidents();
              }
              await stopResident(resident);
              if (!wasActive) return;
              const next = await launchWorker(sessionId, resident.workspace);
              sessionSink?.(next);
            }).catch((error) => {
              options.log?.write("error", "runtime.worker.relaunch-failed", errorDetail(error));
            });
          });
        }, leaseHeartbeatIntervalMs);
        resident.heartbeatTimer.unref?.();
      }
      if (!evaluation && !background) setActiveSession(snapshot.sessionId);
      options.log?.write("info", "runtime.worker.resident", `session=${snapshot.sessionId} count=${residents.size}`);
      rememberUnavailable(undefined);
      rememberDisconnect(undefined);
      return session;
    } catch (error) {
      rememberUnavailable(port.lastUnavailable?.() ?? launchFailedFacts(error));
      throw error;
    } finally {
      if (starting.has(worker)) await discardStartup(worker);
    }
  };

  const selectResident = async (
    sessionId: string, model?: string, resumeWorkspace?: { workspaceId: string; cwd: string }, allowRelocation?: boolean,
  ): Promise<DesktopRuntimeSession | undefined> => {
    const existing = residents.get(sessionId);
    if (existing !== undefined) {
      if (existing.session.hello() !== undefined && existing.session.controller.publication()?.snapshot?.sessionId === sessionId) {
        if (resumeWorkspace && resumeWorkspace.workspaceId !== existing.workspace.workspaceId) throw new Error(desktopText("会话已在另一个工作区运行", "Session is already running in another workspace"));
        if (model !== undefined) throw new Error("This session is already active; change its model using the model picker");
        // Resuming a Session of another project follows its Worker: the active
        // workspace moves with the selection so later `fresh` launches and
        // cwd-derived Host reads (catalog, archive) agree with the view.
        adoptWorkspace(existing.workspace);
        setActiveSession(sessionId);
        if (pendingApprovalMode !== undefined) {
          await synchronizeApprovalMode(pendingApprovalMode);
        }
        options.log?.write(
          "info",
          "runtime.worker.select",
          `session=${sessionId} resident=true workspace=${existing.workspace.workspaceId}`,
        );
        return existing.session;
      }
      // A dead resident keeps its workspace unless preparation explicitly chose
      // another usable directory. Neither choice becomes active on launch failure.
      const executionWorkspace = resumeWorkspace ?? existing.workspace;
      await stopResident(existing);
      const session = await launchWorker(sessionId, executionWorkspace, model, undefined, false, true, allowRelocation);
      if (session) {
        adoptWorkspace(executionWorkspace);
        setActiveSession(session.controller.publication()!.snapshot.sessionId);
      }
      return session;
    }
    const session = await launchWorker(sessionId, resumeWorkspace, model, undefined, false, resumeWorkspace !== undefined, allowRelocation);
    if (session && resumeWorkspace) {
      // Commit the active workspace only after the replacement has authenticated.
      // A missing cwd or failed native restore leaves the previous Worker selected.
      adoptWorkspace(resumeWorkspace);
      setActiveSession(session.controller.publication()!.snapshot.sessionId);
    }
    return session;
  };

  function armIdleTimer(resident: ResidentRuntime): void {
    if (resident.idleTimer !== undefined) clearTimeout(resident.idleTimer);
    resident.idleTimer = undefined;
    resident.idleSince = undefined;
  }

  function setActiveSession(sessionId: string): void {
    const previous = activeSessionId === undefined ? undefined : residents.get(activeSessionId);
    activeSessionId = sessionId;
    if (previous !== undefined && previous.sessionId !== sessionId) armIdleTimer(previous);
    const current = residents.get(sessionId);
    if (current !== undefined) {
      current.lastSelected = ++selection;
      current.lastActivityAt = new Date().toISOString();
      armIdleTimer(current);
    }
    emitResidents();
  }

  /**
   * Approval mode last requested but not confirmed on every resident
   * (plan §5.3): when a sibling fails to apply, the mode is re-applied as a
   * non-persistent override the next time a worker launches (activate /
   * rebind). Cleared once every resident confirms.
   */
  let pendingApprovalMode: ApprovalMode | undefined;

  async function invokePermissionMode(
    session: DesktopRuntimeSession,
    mode: ApprovalMode,
    persist: boolean,
  ): Promise<void> {
    const snapshot = session.controller.publication()?.snapshot;
    const hello = session.hello();
    if (snapshot === undefined || hello === undefined) {
      throw new Error("Runtime is not ready for an approval mode change");
    }
    const receipt = await session.controller.invoke({
      type: "studio.request",
      requestId: randomUUID() as RequestId,
      runtimeEpoch: snapshot.runtimeEpoch,
      operation: { kind: "permissions.mode.set", mode, persist },
    });
    if (receipt.status !== "completed" && receipt.status !== "accepted") {
      throw new Error(receipt.error?.message ?? `Runtime rejected the approval mode change (${receipt.status})`);
    }
  }

  async function synchronizeApprovalMode(mode: ApprovalMode, source?: DesktopRuntimeSession): Promise<{
    mode: ApprovalMode;
    syncStatus: "complete" | "partial";
    appliedSessions: number;
    failedSessions: number;
  }> {
    const current = source
      ? [...residents.values()].find(resident => resident.session === source)
      : (activeSessionId === undefined ? undefined : residents.get(activeSessionId)) ?? residents.values().next().value;
    if (current === undefined) {
      throw new Error("No Runtime session is available for an approval mode change");
    }
    let appliedSessions = 0;
    let failedSessions = 0;
    const failedBackground: ResidentRuntime[] = [];
    const apply = async (resident: ResidentRuntime, persist: boolean): Promise<void> => {
      try {
        await invokePermissionMode(resident.session, mode, persist);
        appliedSessions += 1;
      } catch {
        failedSessions += 1;
        if (resident !== current) failedBackground.push(resident);
      }
    };
    // Re-run the complete resident set on every retry. Clearing a single
    // global pending value after only one Worker succeeded could otherwise
    // leave another resident on a stale, more permissive mode indefinitely.
    if (current !== undefined) {
      await apply(current, true);
      if (failedSessions > 0) {
        pendingApprovalMode = mode;
        return { mode, syncStatus: "partial", appliedSessions, failedSessions };
      }
    }
    for (const resident of residents.values()) {
      if (resident === current) continue;
      await apply(resident, false);
    }
    for (const resident of failedBackground) {
      options.log?.write(
        "warn",
        "runtime.approval-mode.stop-stale",
        `session=${resident.sessionId} mode=${mode}`,
      );
      await stopResident(resident);
    }
    pendingApprovalMode = failedSessions > 0 ? mode : undefined;
    options.log?.write(
      "info",
      "runtime.approval-mode",
      `mode=${mode} applied=${appliedSessions} failed=${failedSessions}`,
    );
    return {
      mode,
      syncStatus: failedSessions === 0 ? "complete" : "partial",
      appliedSessions,
      failedSessions,
    };
  }

  return {
    supportsConcurrentSessions: true,
    sessionFor(sessionId, workspaceId) {
      const resident = residents.get(sessionId);
      return workspaceId === undefined || resident?.workspace.workspaceId === workspaceId ? resident?.session : undefined;
    },
    connectedSessionForWorkspace(workspaceId) {
      return residentsOfWorkspace(workspaceId).find(resident =>
        !resident.stopping && resident.session.hello() !== undefined &&
        resident.session.controller.publication()?.snapshot !== undefined)?.session;
    },
    synchronizeSessionIdentity(session) {
      const resident = [...residents.values()].find(row => row.session === session && !row.stopping);
      if (!resident) return Promise.reject(new Error(desktopText("会话 Worker 已不再常驻", "The session Worker is no longer resident")));
      return runExclusive(async () => {
        const resident = [...residents.values()].find(row => row.session === session && !row.stopping);
        if (!resident) throw new Error(desktopText("会话 Worker 已不再常驻", "The session Worker is no longer resident"));
        await rebindResidentIdentity(resident);
      });
    },
    openContextSession(target, intent) {
      const key = intent.kind === "resume" ? `session:${intent.sessionId}` : `fresh:${randomUUID()}`;
      return runScoped(key, async () => {
        const id = intent.kind === "resume" ? intent.sessionId : undefined;
        const execution = intent.kind === "resume" ? intent.resumeWorkspace ?? target : target;
        const resident = id === undefined ? undefined : residents.get(id);
        if (resident && !resident.stopping && resident.session.hello()) {
          if (resident.workspace.workspaceId !== execution.workspaceId) throw new Error("Session belongs to another workspace");
          return resident.session;
        }
        if (resident) await stopResident(resident);
        return launchWorker(id, execution, intent.model,
          intent.kind === "fresh" ? intent.noContextFiles : undefined, false, true,
          intent.kind === "resume" ? intent.allowRelocation : undefined);
      });
    },
    evaluationSession(sessionId) { return residents.get(sessionId)?.session; },
    openEvaluation(target) {
      return runScoped(`eval:${randomUUID()}`, () => launchWorker(undefined, target, undefined, true, true));
    },
    releaseEvaluation(sessionId) {
      return coordinator.runScoped(`session:${sessionId}`, async () => {
        const resident = residents.get(sessionId);
        if (resident && evaluationSessions.has(sessionId)) await stopResident(resident);
      });
    },
    start(launchContext): Promise<DesktopRuntimeSession | undefined> {
      return runExclusive(async () => {
        context = launchContext;
        if (launchContext.workspace !== undefined) workspace = launchContext.workspace;
        if (workspace === undefined) {
          options.log?.write("info", "runtime.start.skip", "no-workspace");
          rememberUnavailable(unavailableFacts("no-workspace", "no workspace is selected"));
          return undefined;
        }
        const active = activeSessionId === undefined ? undefined : residents.get(activeSessionId);
        if (active?.session !== undefined) {
          rememberUnavailable(undefined);
          return active.session;
        }
        const restorePath = join(launchContext.profileDirectory, "update-session-restore.json");
        let restore: { activeSessionId?: string; residents: Array<{ sessionId: string; workspace: { workspaceId: string; cwd: string } }> } | undefined;
        try {
          const value = JSON.parse(await readFile(restorePath, "utf8"));
          if (!value || !Array.isArray(value.residents) || value.residents.length > 128 || value.residents.some((r: { sessionId?: unknown; workspace?: { workspaceId?: unknown; cwd?: unknown } }) => typeof r.sessionId !== "string" || typeof r.workspace?.workspaceId !== "string" || typeof r.workspace?.cwd !== "string")) throw new Error("Invalid update session restore state");
          restore = value;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") options.log?.write("warn", "runtime.update.restore", "Invalid session restore state; kept for diagnostics");
        }
        if (restore?.residents.length) {
          const failed: typeof restore.residents = [];
          try {
            for (const resident of restore.residents) {
              try {
                const restored = await launchWorker(resident.sessionId, resident.workspace);
                if (!restored) throw new Error("Unable to resume session after update");
              } catch (error) {
                failed.push(resident);
                options.log?.write("warn", "runtime.update.restore", errorDetail(error));
              }
            }
            const selected = restore.activeSessionId && residents.has(restore.activeSessionId)
              ? restore.activeSessionId : activeSessionId;
            const session = selected ? await selectResident(selected) : await launchWorker();
            if (!session) throw new Error("Runtime did not become ready after update");
            if (failed.length > 0) {
              await writeJsonAtomic(join(launchContext.profileDirectory, `update-session-restore.failed-${randomUUID()}.json`), {
                activeSessionId: restore.activeSessionId, residents: failed,
              });
            }
            await rm(restorePath, { force: true });
            rememberUnavailable(undefined);
            return session;
          } catch (error) {
            // Retain the restore intent if even a fresh Worker fails, so a
            // Runtime rollback can retry the original sessions.
            await stopAll();
            throw error;
          }
        }
        return await launchWorker();
      });
    },
    async confirmClose(): Promise<boolean> {
      // Keep the lifecycle queue and all renderer transports open while native
      // hooks may ask the operator. Only the later stop() quiesces the workers.
      const current = [...residents.values()].filter(resident => !resident.stopping && resident.session.hello());
      const allowed = await Promise.all(current.map(async resident => {
        const answer = await (resident.port.confirmClose?.() ?? true);
        return residents.get(resident.sessionId) === resident && !resident.stopping ? answer : true;
      }));
      return allowed.every(Boolean);
    },
    cancelStartup,
    stop(): Promise<void> {
      if (stoppingPool) return stoppingPool;
      cancelStartup();
      stoppingPool = coordinator.runExclusive(stopAll).finally(() => {
        lifetime = new AbortController();
        stoppingPool = undefined;
      });
      return stoppingPool;
    },
    updateRestartBlocker,
    prepareRestart(beforeStop?: () => void | Promise<void>): Promise<void> {
      return runExclusive(async () => {
        if (!context) { await beforeStop?.(); return; }
        const blocker = updateRestartBlocker();
        if (blocker) throw new UpdateRestartBlockedError(blocker);
        const current = [...residents.values()];
        const restorePath = join(context.profileDirectory, "update-session-restore.json");
        await writeJsonAtomic(restorePath, {
          activeSessionId, residents: current.map(r => ({ sessionId: r.sessionId, workspace: r.workspace })),
        });
        try {
          const latestBlocker = updateRestartBlocker();
          if (latestBlocker) throw new UpdateRestartBlockedError(latestBlocker);
          await beforeStop?.();
        } catch (error) {
          // A postponement leaves every Worker running, so the user may keep
          // changing sessions. A later normal launch must not restore this view.
          if (error instanceof UpdateRestartBlockedError) await rm(restorePath, { force: true });
          throw error;
        }
        // Latch only after every Worker stopped: a partial failure keeps the
        // desktop running and must not reject later lifecycle calls. The
        // restore file stays either way so already-stopped Sessions still
        // resume on the next start.
        await stopAll();
        restartPrepared = true;
      });
    },
    withRuntimeMaintenance<T>(operation: () => Promise<T>, expectedVersion?: () => string | undefined,
      refreshContext?: () => Promise<DesktopRuntimeSessionContext>,
      recoverPrevious?: () => Promise<string | undefined>): Promise<T> {
      return runExclusive(async () => {
        const previous = [...residents.values()];
        if (previous.some((resident) => resident.session.hello() !== undefined && !sessionCanUpdate(resident.session))) {
          throw new Error("Finish active sessions and pending interactions before updating Runtime");
        }
        const selectedId = activeSessionId;
        let selectedWorkspace = workspace;
        const endBatch = batchResidentPublications();
        sessionSink?.(undefined);
        try {
          let result: T | undefined;
          let operationError: unknown;
          let operationFailed = false;
          let stopped = false;
          try {
            await stopAll();
            stopped = true;
            result = await operation();
          } catch (error) {
            operationFailed = true;
            operationError = error;
          }
          // Activation may have committed even when a post-activation hook
          // failed. Resolve the actual pointer before any recovery launch.
          if (stopped && refreshContext !== undefined) {
            try {
              context = await refreshContext();
              selectedWorkspace ??= context.workspace;
            } catch (error) {
              if (!operationFailed) operationError = error;
              operationFailed = true;
            }
          }
          const targets: Array<{ sessionId: string | undefined; workspace: { workspaceId: string; cwd: string } }> =
            previous.map((resident) => ({ sessionId: resident.sessionId, workspace: resident.workspace }));
          if (targets.length === 0 && selectedWorkspace !== undefined) {
            targets.push({ sessionId: undefined, workspace: selectedWorkspace });
          }
          const restore = async (version?: string): Promise<unknown[]> => {
            const errors: unknown[] = [];
            for (const target of targets) {
              try {
                const existing = target.sessionId === undefined ? undefined : residents.get(target.sessionId);
                if (existing?.session.hello() !== undefined) continue;
                if (existing !== undefined) await stopResident(existing);
                const next = await launchWorker(target.sessionId, target.workspace);
                if (next === undefined) throw new Error("Runtime did not become ready after updating");
                if (version !== undefined && next.hello()?.runtimeVersion !== version) {
                  const resident = residents.get(next.controller.publication()!.snapshot.sessionId);
                  if (resident !== undefined) await stopResident(resident);
                  throw new Error(`Runtime started with an unexpected version; expected ${version}`);
                }
              } catch (error) {
                errors.push(error);
              }
            }
            return errors;
          };
          const restoreErrors = await restore(operationFailed ? undefined : expectedVersion?.());
          if (!operationFailed && restoreErrors.length > 0 && recoverPrevious !== undefined) {
            // Activation succeeded, but real session startup failed. Release
            // candidate workers before switching back and retry restoration.
            try {
              await stopAll();
              const previousVersion = await recoverPrevious();
              if (refreshContext !== undefined) context = await refreshContext();
              const recoveryErrors = await restore(previousVersion);
              operationError = new AggregateError([...restoreErrors, ...recoveryErrors], recoveryErrors.length === 0
                ? "Runtime update failed; previous Runtime and sessions were restored"
                : "Runtime update failed; previous Runtime could not restore all sessions");
            } catch (error) {
              operationError = new AggregateError([...restoreErrors, error], "Runtime update and recovery failed");
            }
            operationFailed = true;
          }
          if (selectedWorkspace !== undefined) adoptWorkspace(selectedWorkspace);
          if (selectedId !== undefined && residents.has(selectedId)) setActiveSession(selectedId);
          else if (previous.length > 0) activeSessionId = undefined;
          sessionSink?.(activeSessionId === undefined ? undefined : residents.get(activeSessionId)?.session);
          if (operationFailed) throw operationError;
          if (restoreErrors.length > 0) throw new AggregateError(restoreErrors, "Runtime update could not restore all sessions");
          return result as T;
        } finally {
          endBatch();
        }
      });
    },
    hasResidentForWorkspace(workspaceId: string): boolean {
      return residentsOfWorkspace(workspaceId).some(
        (resident) => resident.session.hello() !== undefined,
      );
    },
    listResidents(): ResidentsReadModel {
      return structuredClone(listResidents());
    },
    attachResidentsSink(listener) {
      residentSinks.add(listener);
      try {
        listener(listResidents());
      } catch {
        // Isolate the initial projection delivery from the Runtime port.
      }
      return () => {
        residentSinks.delete(listener);
      };
    },
    rebind(next, input): Promise<DesktopRuntimeSession | undefined> {
      return runExclusive(async () => {
        // Opening another project must not disturb the Workers of the project
        // being left: they keep their Bridge, their lease and any running
        // turn. Switching back later re-selects a live Worker instead of
        // paying a cold start.
        if (next === undefined) {
          workspace = undefined;
          activeSessionId = undefined;
          rememberUnavailable(undefined);
          rememberDisconnect(undefined);
          emitResidents();
          return undefined;
        }
        for (const resident of residents.values()) {
          if (resident.workspace.cwd === next.cwd) resident.workspace = next;
        }
        adoptWorkspace(next);
        const resident = residentsOfWorkspace(next.workspaceId).find(
          (candidate) => candidate.session.hello() !== undefined,
        );
        if (resident !== undefined) {
          setActiveSession(resident.sessionId);
          rememberUnavailable(undefined);
          rememberDisconnect(undefined);
          if (pendingApprovalMode !== undefined) {
            await synchronizeApprovalMode(pendingApprovalMode);
          }
          options.log?.write(
            "info",
            "runtime.rebind.resident",
            `workspace=${next.workspaceId} session=${resident.sessionId} residents=${residents.size}`,
          );
          return resident.session;
        }
        // Drop a dead Worker of the target workspace before spawning, so a
        // stale entry cannot block the fresh identity.
        for (const stale of residentsOfWorkspace(next.workspaceId)) {
          await stopResident(stale);
        }
        if (input?.launchIfMissing === false) {
          const previous = activeSessionId === undefined ? undefined : residents.get(activeSessionId);
          activeSessionId = undefined;
          if (previous !== undefined) {
            previous.idleSince = sessionIsIdle(previous.session) ? Date.now() : undefined;
            armIdleTimer(previous);
          }
          rememberUnavailable(undefined);
          rememberDisconnect(undefined);
          emitResidents();
          options.log?.write(
            "info",
            "runtime.rebind.dormant",
            `workspace=${next.workspaceId} residents=${residents.size}`,
          );
          return undefined;
        }
        options.log?.write(
          "info",
          "runtime.rebind.launch",
          `workspace=${next.workspaceId} residents=${residents.size}`,
        );
        return await launchWorker();
      });
    },
    switchSession(intent): Promise<DesktopRuntimeSession | undefined> {
      return runExclusive(async () => {
        if (intent.kind === "resume") return await selectResident(intent.sessionId, intent.model, intent.resumeWorkspace, intent.allowRelocation);
        return await launchWorker(undefined, undefined, intent.model, intent.noContextFiles);
      });
    },
    async applyApprovalMode(mode: ApprovalMode, source?: DesktopRuntimeSession): Promise<{
      mode: ApprovalMode;
      syncStatus: "complete" | "partial";
      appliedSessions: number;
      failedSessions: number;
    }> {
      return await runExclusive(() => synchronizeApprovalMode(mode, source));
    },
    isResident(sessionId: string): boolean {
      return residents.has(sessionId);
    },
    evacuateResident(sessionId, evacuation): Promise<{ found: boolean; active?: DesktopRuntimeSession }> {
      return runExclusive(async () => {
        const resident = residents.get(sessionId);
        if (resident === undefined) return { found: false };
        const snapshot = resident.session.controller.publication()?.snapshot;
        // A crashed Worker keeps its last snapshot; only a live hello makes the
        // abort step meaningful. The stop below is the real fence either way.
        if (resident.session.hello() !== undefined && snapshot?.isStreaming === true) {
          const receipt = await resident.session.controller.invoke({
            type: "studio.request",
            requestId: randomUUID() as RequestId,
            runtimeEpoch: snapshot.runtimeEpoch,
            operation: { kind: "core.abort" },
          }).catch((error: unknown) => {
            options.log?.write("warn", "runtime.evacuate.abort-failed", `session=${sessionId} ${errorDetail(error)}`);
            return undefined;
          });
          if (receipt !== undefined && receipt.status !== "completed" && receipt.status !== "accepted") {
            options.log?.write(
              "warn",
              "runtime.evacuate.abort-rejected",
              `session=${sessionId} status=${receipt.status}`,
            );
          }
        }
        const wasActive = activeSessionId === sessionId;
        const evacuatedWorkspace = resident.workspace;
        if (!wasActive) {
          await stopResident(resident);
          return { found: true };
        }
        const endBatch = batchResidentPublications();
        // Detach the Facade from the retiring controller before its orderly
        // Bridge close publishes runtimeLost. The final resident publication
        // is held until the replacement is already bound, so Clients observe
        // connected(old) -> connected(new), never a false disconnected gap.
        sessionSink?.(undefined);
        try {
          await stopResident(resident);
          if (evacuation?.replaceActive === false) return { found: true };
          adoptWorkspace(evacuatedWorkspace);
          const active = await launchWorker(undefined, evacuatedWorkspace);
          sessionSink?.(active);
          return active === undefined ? { found: true } : { found: true, active };
        } finally {
          endBatch();
        }
      });
    },
    lastUnavailable() {
      return lastUnavailable;
    },
    lastDisconnect() {
      const active = activeSessionId === undefined ? undefined : residents.get(activeSessionId);
      return lastDisconnect ?? active?.port.lastDisconnect?.();
    },
    ensure(input?: { force?: boolean }): Promise<DesktopRuntimeSession | undefined> {
      return runExclusive(async () => {
        const active = activeSessionId === undefined ? undefined : residents.get(activeSessionId);
        const force = input?.force === true;
        if (!force && active?.session.hello() !== undefined) {
          rememberUnavailable(undefined);
          rememberDisconnect(undefined);
          return active.session;
        }
        const resumeId = active?.sessionId;
        const activeWorkspace = active?.workspace;
        if (active !== undefined) await stopResident(active);
        const next = await launchWorker(resumeId, activeWorkspace);
        sessionSink?.(next);
        return next;
      });
    },
    attachSessionSink(listener) {
      sessionSink = listener;
    },
    attachWorkspaceSink(listener) {
      workspaceSinks.add(listener);
      return () => {
        workspaceSinks.delete(listener);
      };
    },
  };
}

function createSingleDesktopRuntimeSessionPort(
  options: DesktopRuntimeSessionPortOptions,
  installerFor: (context: DesktopRuntimeSessionContext) => Pick<RuntimeInstaller, "currentManifest">,
  initialResumeSessionId: string | undefined,
  nextRuntimeEpoch: () => number,
  initialModel?: string,
  initialNoContextFiles?: boolean,
  initialAllowRelocation?: boolean,
): SingleRuntimeWorkerPort {
  // POSIX Runtimes lead their own process group so stopping one also stops
  // the tool processes it started; Windows keeps the kill-based fallback.
  const containment = options.containment ?? (process.platform === "win32" ? KILL_BASED_CONTAINMENT : new PosixProcessGroupContainment());
  const log = options.log;
  /** Workspace captured by `start`, reused for automatic recovery. */
  let workspace: { workspaceId: string; cwd: string } | undefined;
  /** Start context (profile directory) retained for automatic recovery. */
  let context: DesktopRuntimeSessionContext | undefined;
  let processPort: NodeRuntimeProcessPort | undefined;
  let bridgeTokenFile: string | undefined;
  let memoryBroker: Awaited<ReturnType<typeof startMemoryCredentialBroker>> | undefined;
  let bridge: StudioBridgeClient | undefined;
  let bundle: DesktopRuntimeSession | undefined;
  let sessionController: StudioRuntimeSessionController | undefined;
  let unregisterPerformance: (() => void) | undefined;
  let unsubscribeProjection: (() => void) | undefined;
  let unsubscribeLanguage: (() => void) | undefined;
  let alive = false;
  let resumeSessionId: string | undefined = initialResumeSessionId;
  let resumeModel = initialModel;
  let allowResumeRelocation = initialAllowRelocation === true;
  /** Bumped on every launch so a late socket close cannot kill the next session. */
  let generation = 0;
  const workerLifetime = new AbortController();
  /** Start/stop and automatic recovery must not overlap; overlapping kills the live Runtime. */
  let queue: Promise<unknown> = Promise.resolve();
  let lastUnavailable: HostRuntimeUnavailable | undefined;
  let lastDisconnect: HostRuntimeDisconnect | undefined;
  let lastExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let sessionSink: ((session: DesktopRuntimeSession | undefined) => void) | undefined;
  let stopping = false;
  let draining = false;
  let autoRespawns = 0;
  let respawnScheduledFor = 0;
  let lossHandledGeneration = 0;
  let lossFencedGeneration = 0;
  let respawnTimer: ReturnType<typeof setTimeout> | undefined;
  // Measure uninterrupted uptime, not successful handshakes. A Worker that
  // drops just after becoming ready must still consume its recovery budget.
  let readySince: number | undefined;

  const rememberUnavailable = (facts: HostRuntimeUnavailable | undefined): void => {
    lastUnavailable = facts;
  };

  const rememberDisconnect = (facts: HostRuntimeDisconnect | undefined): void => {
    lastDisconnect = facts === undefined ? undefined : {
      code: facts.code,
      reason: redactText(facts.reason),
      occurredAt: facts.occurredAt ?? lastDisconnect?.occurredAt ?? new Date().toISOString(),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    };
  };

  function serialized<T>(op: () => Promise<T>): Promise<T> {
    const run = queue.then(op, op);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function cancelAutoRespawn(): void {
    if (respawnTimer !== undefined) clearTimeout(respawnTimer);
    respawnTimer = undefined;
    respawnScheduledFor = 0;
  }

  function scheduleAutoRespawn(fromGeneration: number): void {
    const limit = options.autoRespawnLimit ?? 1;
    if (stopping || draining || limit <= 0) {
      if (lastDisconnect !== undefined && lastDisconnect.autoRespawn === undefined) {
        rememberDisconnect({ ...lastDisconnect, autoRespawn: "exhausted" });
      }
      return;
    }
    if (respawnScheduledFor === fromGeneration) return;
    if (autoRespawns >= limit) {
      if (lastDisconnect !== undefined) rememberDisconnect({ ...lastDisconnect, autoRespawn: "exhausted" });
      return;
    }
    respawnScheduledFor = fromGeneration;
    autoRespawns += 1;
    if (lastDisconnect !== undefined) rememberDisconnect({ ...lastDisconnect, autoRespawn: "scheduled" });
    const delay = options.autoRespawnDelayMs ?? 500;
    log?.write("warn", "runtime.respawn.schedule", `generation=${fromGeneration} attempt=${autoRespawns}`);
    respawnTimer = setTimeout(() => {
      respawnTimer = undefined;
      void serialized(async () => {
        if (stopping || fromGeneration !== generation || respawnScheduledFor !== fromGeneration) return;
        if (alive && bundle?.hello() !== undefined) return;

        // A backgrounded Windows window can lose the named-pipe connection
        // while the Runtime process is still alive. Reattach the existing
        // Bridge first; restarting the process would tear down its in-process
        // workers and incorrectly turn a transport hiccup into a Runtime
        // restart. Only fall back to a cold launch when the Runtime itself is
        // no longer reachable.
        const currentBridge = bridge;
        const currentBundle = bundle;
        if (currentBridge !== undefined && currentBundle !== undefined && currentBridge.state === "disconnected" && lastExit === undefined) {
          try {
            await waitForStartup(currentBridge.reconnect(), workerLifetime.signal);
            alive = true;
            await waitForStartup(currentBundle.controller.refresh(), workerLifetime.signal);
            if (bridge?.state !== "ready" || lastExit !== undefined) {
              throw new Error("Studio Bridge disconnected or Runtime exited during reconnect");
            }
            rememberUnavailable(undefined);
            rememberDisconnect(undefined);
            readySince = performance.now();
            respawnScheduledFor = 0;
            lossHandledGeneration = 0;
            lossFencedGeneration = 0;
            log?.write("info", "runtime.reconnect.ok", `generation=${generation}`);
            sessionSink?.(currentBundle);
            return;
          } catch (error) {
            alive = false;
            log?.write("warn", "runtime.reconnect.fail", errorDetail(error));
          }
        }

        await stopCurrent("replace");
        workerLifetime.signal.throwIfAborted();
        const next = await launch();
        if (next === undefined && lastDisconnect !== undefined) {
          rememberDisconnect({ ...lastDisconnect, autoRespawn: autoRespawns >= limit ? "exhausted" : "failed" });
        }
        sessionSink?.(next);
      }).catch((error) => {
        if (lastDisconnect !== undefined) rememberDisconnect({ ...lastDisconnect, autoRespawn: autoRespawns >= limit ? "exhausted" : "failed" });
        sessionSink?.(undefined);
        log?.write("error", "runtime.respawn.fail", errorDetail(error));
      }).finally(() => {
        if (respawnScheduledFor === fromGeneration) respawnScheduledFor = 0;
      });
    }, delay);
    respawnTimer.unref?.();
  }

  function noteUnexpectedLoss(fromGeneration: number, preferred: HostRuntimeDisconnect): void {
    if (stopping || draining || fromGeneration !== generation) return;
    const firstLoss = lossHandledGeneration !== fromGeneration;
    if (firstLoss) {
      lossHandledGeneration = fromGeneration;
      // Only a full 30 seconds without a loss replenishes automatic recovery.
      // Check at the next loss instead of keeping a separate stability timer.
      if (readySince !== undefined && performance.now() - readySince >= 30_000) autoRespawns = 0;
      readySince = undefined;
    }
    if (lastExit !== undefined) {
      rememberDisconnect({
        ...lastDisconnect,
        code: "process-exit",
        reason: `Runtime process exited (code=${lastExit.code ?? "null"}, signal=${lastExit.signal ?? "none"})`,
        exitCode: lastExit.code,
        exitSignal: lastExit.signal,
      });
    } else if (lastDisconnect === undefined || lastDisconnect.code === "pipe-closed") {
      rememberDisconnect({ ...lastDisconnect, ...preferred });
    }
    if (firstLoss) {
      scheduleAutoRespawn(fromGeneration);
    }
  }

  function fenceControllerLoss(
    fromGeneration: number,
    current: StudioRuntimeSessionController | undefined,
    emitPublication: () => void,
  ): void {
    if (current === undefined) return;
    if (lossFencedGeneration !== fromGeneration) {
      lossFencedGeneration = fromGeneration;
      try {
        const snapshot = current.publication()?.snapshot;
        if (snapshot !== undefined) {
          current.runtimeLost(snapshot.runtimeId, snapshot.runtimeEpoch);
        }
      } catch {
        // Loss fencing must not throw out of the disconnect/exit path.
      }
    }
    emitPublication();
  }

  async function stopCurrent(reason: "host-stop" | "replace" = "replace"): Promise<void> {
    draining = true;
    cancelAutoRespawn();
    readySince = undefined;
    if (reason === "host-stop") {
      stopping = true;
      rememberDisconnect({ code: "host-stop", reason: "Host stopped the Runtime" });
    }
    log?.write(
      "info",
      "runtime.stop",
      `generation=${generation} hadSession=${bundle !== undefined} alive=${alive} reason=${reason}`,
    );
    alive = false;
    unsubscribeLanguage?.(); unsubscribeLanguage = undefined;
    unsubscribeProjection?.();
    unsubscribeProjection = undefined;
    const current = bundle;
    bundle = undefined;
    const controller = sessionController ?? current?.controller;
    sessionController = undefined;
    unregisterPerformance?.(); unregisterPerformance = undefined;
    controller?.dispose();
    const port = processPort;
    if (port !== undefined) {
      await port.stop();
      processPort = undefined;
    }
    await memoryBroker?.close();
    memoryBroker = undefined;
    bridge?.close();
    bridge = undefined;
    if (bridgeTokenFile !== undefined) {
      await rm(bridgeTokenFile, { force: true });
      bridgeTokenFile = undefined;
    }
    draining = false;
  }

  async function launch(signal = workerLifetime.signal): Promise<DesktopRuntimeSession | undefined> {
    signal.throwIfAborted();
    const selected = workspace;
    const launchContext = context;
    if (selected === undefined || launchContext === undefined) {
      log?.write("info", "runtime.launch.skip", "no-workspace");
      rememberUnavailable(unavailableFacts("no-workspace", "no workspace is selected"));
      return undefined;
    }
    if (launchContext.resolution.classification === "rejected") {
      log?.write("warn", "runtime.launch.skip", "resolution-rejected");
      rememberUnavailable({
        ...unavailableFacts(
          "resolution-rejected",
          launchContext.resolution.rejectionReason ?? "runtime probe rejected the executable",
        ),
        ...(launchContext.resolution.rejectionCode === undefined ? {} : { rejectionCode: launchContext.resolution.rejectionCode }),
      });
      return undefined;
    }
    const launchStarted = performance.now();
    let stageStarted = launchStarted;
    if (!(await waitForStartup(isUsableWorkspaceDirectory(selected.cwd), signal))) {
      log?.write("warn", "runtime.launch.skip", "workspace-unusable");
      rememberUnavailable(unavailableFacts("workspace-unusable", "workspace directory is unusable"));
      return undefined;
    }
    const installed = await waitForStartup(installerFor(launchContext).currentManifest(), signal);
    signal.throwIfAborted();
    if (installed === undefined) {
      log?.write("warn", "runtime.launch.skip", "no-managed-install");
      rememberUnavailable(unavailableFacts("not-installed", "managed runtime is not installed"));
      return undefined;
    }

    const launchGeneration = ++generation;
    const stage = (name: string): void => {
      const now = performance.now();
      log?.write("info", "runtime.launch.stage", `generation=${launchGeneration} stage=${name} elapsedMs=${(now - stageStarted).toFixed(2)} totalMs=${(now - launchStarted).toFixed(2)}`);
      stageStarted = now;
    };
    stage("verify");
    lastExit = undefined;
    let becameReady = false;
    log?.write(
      "info",
      "runtime.launch.begin",
      `generation=${launchGeneration} resume=${resumeSessionId === undefined ? "no" : "yes"} classification=${launchContext.resolution.classification}`,
    );

    const socketDirectory =
      process.platform === "win32"
        ? undefined
        : await (options.socketDirectory ?? runtimeSocketDirectory)(launchContext.profileDirectory);
    const bridgeBootstrap: BridgeBootstrap =
      options.windowsAcl !== undefined || process.platform !== "win32"
        ? await createBridgeBootstrap(
            join(launchContext.profileDirectory, options.bridgeDirectoryName ?? "bridge"),
            process.platform,
            options.windowsAcl,
            socketDirectory === undefined ? {} : { socketDirectory },
          )
        : await createBridgeBootstrap(
            join(launchContext.profileDirectory, options.bridgeDirectoryName ?? "bridge"),
            process.platform,
            createWindowsBridgeAclPort(),
          );
    stage("bootstrap");
    bridgeTokenFile = bridgeBootstrap.tokenFile;

    /** Filled by the readiness hook with the authenticated handshake hello. */
    let hello: StudioHelloResponse | undefined;
    let controller: StudioRuntimeSessionController | undefined;
    const publicationListeners = new Set<(publication: RuntimePublication) => void>();
    const emitPublication = (): void => {
      const current = controller?.publication();
      if (current === undefined) {
        return;
      }
      // An in-process fork changes the recovery target without changing this Worker.
      resumeSessionId = current.snapshot.sessionId;
      for (const listener of [...publicationListeners]) {
        try {
          listener(current);
        } catch {
          // Isolate publication consumers from the Bridge socket.
        }
      }
    };
    const client = new StudioBridgeClient({
      endpoint: bridgeBootstrap.endpoint,
      token: bridgeBootstrap.token,
      locale: getDesktopLanguage,
      onTimeTravelCapture: async (request) => {
        const active = controller?.publication()?.snapshot;
        if (!active || active.sessionId !== request.sessionId) throw new Error("Session changed before the snapshot was saved");
        try {
          await timeTravelService(launchContext.profileDirectory).capture({ workspace: request.cwd, sessionId: request.sessionId, leafId: request.leafId, phase: request.phase });
        } catch (error) {
          log?.write("warn", "time-travel.capture.failed", errorDetail(error));
          throw new Error("Could not save the workspace snapshot; see Host diagnostics");
        }
      },
      ...(options.supportedProtocolVersions === undefined
        ? {}
        : { supportedProtocolVersions: options.supportedProtocolVersions }),
      ...(options.handshakeTimeoutMs === undefined ? {} : { handshakeTimeoutMs: options.handshakeTimeoutMs }),
      ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
      ...(options.connectSocket === undefined ? {} : { connectSocket: options.connectSocket }),
      onInternalError: (error, source) => {
        log?.write("warn", "runtime.bridge.internal-error", `${source}: ${errorDetail(error)}`);
      },
      onDisconnect: () => {
        if (launchGeneration !== generation) {
          log?.write(
            "info",
            "runtime.disconnect.stale",
            `launch=${launchGeneration} current=${generation}`,
          );
          return;
        }
        log?.write("warn", "runtime.disconnect", `generation=${launchGeneration} alive=${alive}`);
        alive = false;
        if (becameReady && !stopping && !draining) {
          noteUnexpectedLoss(launchGeneration, { code: "pipe-closed", reason: "Studio Bridge pipe closed" });
        }
        fenceControllerLoss(launchGeneration, controller, emitPublication);
      },
    });
    bridge = client;
    unsubscribeLanguage = onDesktopLanguageChange(locale => client.setLocale(locale));

    try {
      signal.throwIfAborted();
      if (options.memoryCredentials) memoryBroker = await startMemoryCredentialBroker(options.memoryCredentials, bridgeBootstrap.token);
      const extra = ["--cwd", selected.cwd];
      if (initialNoContextFiles) extra.push("--no-context-files");
      if (resumeModel !== undefined) extra.push("--model", resumeModel);
      if (resumeSessionId !== undefined) {
        extra.push("--resume", resumeSessionId);
      }
      const launchEpoch = nextRuntimeEpoch();
      // The bridge parent has current-user-only ACLs. Children inherit them.
      const mediaDirectory = join(launchContext.profileDirectory, options.bridgeDirectoryName ?? "bridge", "media-v1");
      await mkdir(mediaDirectory, { recursive: true, mode: 0o700 });
      signal.throwIfAborted();

      const binding: SessionBinding = {
        threadId: "thread-gui-main" as ThreadId,
        environmentId: "env-gui-main" as EnvironmentId,
        workspaceId: selected.workspaceId as WorkspaceId,
        runtimeId: "runtime-pending" as RuntimeId,
        runtimeEpoch: launchEpoch as RuntimeEpoch,
        classification: launchContext.resolution.classification,
        backend: "studio-host",
        runtimeVersion: installed.manifest.runtimeVersion,
        upstreamVersion: installed.manifest.upstreamVersion,
        upstreamCommit: installed.manifest.upstreamCommit,
        capabilityHash: installed.manifest.capabilityHash,
        commandManifestHash: installed.manifest.commandManifestHash,
      };

      const port = new NodeRuntimeProcessPort({
        env: {
          ...process.env,
          // The approval names this prepared session only. Never inherit a stale
          // relocation grant into a fresh launch or an unrelated resume.
          OMP_STUDIO_RESUME_RELOCATION: allowResumeRelocation ? resumeSessionId ?? "" : "",
          ...(socketDirectory === undefined || process.env.OMP_AUTH_BROKER_URL ? {} : { OMP_STUDIO_AUTH_BROKER_FILE: join(socketDirectory, "auth-broker.json") }),
          OMP_STUDIO_MEDIA_ROOT: mediaDirectory,
          ...(options.managedBrowser ? { OMP_STUDIO_MANAGED_BROWSER: "1" } : {}),
          ...(socketDirectory === undefined ? {} : { OMP_STUDIO_SOCKET_DIR: socketDirectory }),
          ...(memoryBroker === undefined ? {} : { OMP_STUDIO_MEMORY_CREDENTIAL_BROKER: memoryBroker.url }),
          // The Runtime's parent watchdog is enabled on macOS only for now.
          ...(process.platform === "darwin" ? { OMP_STUDIO_PARENT_PID: String(process.pid) } : {}),
        },
        executable: installed.entrypointPath,
        cwd: selected.cwd,
        args: () => buildProcessProbeArgs(extra, bridgeBootstrap, launchEpoch),
        containment,
        // Catalog/plugin discovery is part of cold startup. Match the 30-second
        // compatibility probe and honor explicit deadlines in both wait layers.
        readyTimeoutMs: options.handshakeTimeoutMs ?? 40_000,
        waitUntilReady: async (child) => {
          attachRuntimeOutput(child, log);
          child.once("exit", (code, signal) => {
            lastExit = { code, signal };
            log?.write(
              becameReady && launchGeneration === generation ? "error" : "info",
              "runtime.process.exit",
              `generation=${launchGeneration} code=${code} signal=${signal ?? "none"} afterReady=${becameReady}`,
            );
            if (becameReady && launchGeneration === generation && !stopping && !draining) {
              alive = false;
              noteUnexpectedLoss(launchGeneration, {
                code: "process-exit",
                reason: `Runtime process exited (code=${code ?? "null"}, signal=${signal ?? "none"})`,
                exitCode: code,
                exitSignal: signal,
              });
              fenceControllerLoss(launchGeneration, controller, emitPublication);
            }
          });
          hello = await waitForStartup(client.connectUntilReady({
            deadline: Date.now() + (options.handshakeTimeoutMs ?? 40_000),
            hasExited: () => child.exitCode !== null || child.signalCode !== null,
          }), signal);
          log?.write(
            "info",
            "runtime.handshake.ok",
            `generation=${launchGeneration} protocol=${hello.selectedProtocolVersion}`,
          );
        },
        requestGracefulShutdown: async () => {
          await client.shutdown();
        },
        // stdout stays ignored: studio-host still starts the interactive TUI,
        // and a piped stdout makes that TUI exit 129 right after handshake.
        spawnOptions: {
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
          ...(process.platform === "win32" ? {} : POSIX_PROCESS_GROUP_SPAWN_OPTIONS),
        },
        ...(options.spawnProcess === undefined ? {} : { spawnProcess: options.spawnProcess }),
      });
      processPort = port;
      await port.start(binding);
      signal.throwIfAborted();
      stage("handshake");

      controller = new StudioRuntimeSessionController(client, new CommandLedger(), undefined, {
        incrementalToolReplay: process.env.OMP_INCREMENTAL_REPLAY !== "0",
        backgroundCoalescing: process.env.OMP_BACKGROUND_COALESCING !== "0",
      });
      unregisterPerformance = registerPerformanceController(controller);
      sessionController = controller;
      await waitForStartup(controller.refresh(), signal);
      stage("snapshot");
      if (hello === undefined) {
        throw new Error("Runtime Bridge handshake completed without a hello response");
      }
      const capability = hello.capabilityManifest;
      let command: OperatorCommandManifest | undefined;
      try {
        command = selectVerifiedCommandManifest(hello, await waitForStartup(client.requestCommandManifest(), signal));
      } catch (error) {
        log?.write("warn", "runtime.command-manifest.unavailable", errorDetail(error));
        command = undefined;
      }
      stage("manifest");
      signal.throwIfAborted();
      // The manifest is optional, but losing its transport is a startup failure.
      // Do not overwrite the disconnect with alive=true and publish a dead Worker.
      if (client.state === "disconnected" || lastExit !== undefined) {
        throw new Error("Studio Bridge disconnected or Runtime exited before startup completed");
      }
      const view = helloView(hello, launchContext.resolution.classification);
      const session: DesktopRuntimeSession = {
        controller,
        mediaDirectory: () => (alive ? mediaDirectory : undefined),
        hello: () => (alive ? view : undefined),
        capabilityManifest: () => (alive ? capability : undefined),
        commandManifest: () => (alive ? command : undefined),
        onPublication: (listener) => {
          publicationListeners.add(listener);
          return () => {
            publicationListeners.delete(listener);
          };
        },
      };
      unsubscribeProjection = controller.onPublication(() => emitPublication());
      bundle = session;
      alive = true;
      becameReady = true;
      // Fresh Workers must reconnect/relaunch the Session they already own,
      // rather than silently creating a different Session on auto-respawn.
      resumeSessionId = controller.publication()?.snapshot.sessionId ?? resumeSessionId;
      resumeModel = undefined;
      allowResumeRelocation = false;
      log?.write("info", "runtime.launch.ready", `generation=${launchGeneration}`);
      rememberUnavailable(undefined);
      rememberDisconnect(undefined);
      lastExit = undefined;
      readySince = performance.now();
      return session;
    } catch (error) {
      log?.write("error", "runtime.launch.fail", `generation=${launchGeneration} ${errorDetail(error)}`);
      rememberUnavailable(classifyLaunchFailure(error));
      await stopCurrent("replace");
      throw error;
    }
  }

  return {
    start(launchContext, parentSignal): Promise<DesktopRuntimeSession | undefined> {
      const signal = AbortSignal.any([parentSignal, workerLifetime.signal]);
      return serialized(async () => {
        signal.throwIfAborted();
        stopping = false;
        autoRespawns = 0;
        cancelAutoRespawn();
        context = launchContext;
        if (launchContext.workspace !== undefined) {
          workspace = launchContext.workspace;
        }
        if (workspace === undefined) {
          log?.write("info", "runtime.start.skip", "no-workspace");
          rememberUnavailable(unavailableFacts("no-workspace", "no workspace is selected"));
          return undefined;
        }
        return await launch(signal);
      });
    },

    async confirmClose(): Promise<boolean> {
      const current = bridge;
      const closeGeneration = generation;
      if (!current || stopping) return true;
      try {
        const allowed = await current.confirmClose();
        return generation === closeGeneration && bridge === current ? allowed : true;
      } catch (error) {
        log?.write("warn", "runtime.close.confirm", errorDetail(error));
        return true;
      }
    },
    stop(): Promise<void> {
      stopping = true;
      cancelAutoRespawn();
      workerLifetime.abort(new Error("Runtime startup cancelled by stop"));
      return serialized(() => stopCurrent("host-stop"));
    },

    lastUnavailable() {
      return lastUnavailable;
    },
    lastDisconnect() {
      return lastDisconnect;
    },
    attachSessionSink(listener) {
      sessionSink = listener;
    },
  };
}

const MAX_RUNTIME_LOG_LINE_CHARS = 16_384;

function attachRuntimeOutput(child: ChildProcess, log: HostLog | undefined): void {
  if (log === undefined) {
    // stderr is spawned as a pipe, so an unread stream buffers inside Node
    // without bound. Nothing to log it into means it still has to be drained.
    child.stdout?.resume();
    child.stderr?.resume();
    return;
  }
  const pipe = (stream: NodeJS.ReadableStream | null | undefined, event: "runtime.stdout" | "runtime.stderr"): void => {
    if (!stream) return;
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    const emitLine = (raw: string): void => {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        log.write("info", event, trimmed);
      }
    };
    const consume = (text: string): void => {
      buffer += text;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        emitLine(line);
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > MAX_RUNTIME_LOG_LINE_CHARS) {
        emitLine(buffer.slice(0, MAX_RUNTIME_LOG_LINE_CHARS));
        buffer = "";
      }
    };
    stream.on("data", (chunk: Buffer | string) => {
      consume(typeof chunk === "string" ? chunk : decoder.write(chunk));
    });
    const flushTail = (): void => {
      const tail = decoder.end();
      if (tail.length > 0) buffer += tail;
      if (buffer.length > 0) {
        emitLine(buffer);
        buffer = "";
      }
    };
    stream.once("end", flushTail);
    stream.once("close", flushTail);
  };
  pipe(child.stdout, "runtime.stdout");
  pipe(child.stderr, "runtime.stderr");
}

function sessionIsIdle(session: DesktopRuntimeSession): boolean {
  const snapshot = session.controller.publication()?.snapshot;
  return (
    snapshot !== undefined &&
    !snapshot.isStreaming &&
    !snapshot.isCompacting &&
    snapshot.pendingMessages === 0 &&
    snapshot.activeCommandIds.length === 0 &&
    snapshot.pendingInteraction === undefined &&
    snapshot.plan?.status !== "review"
  );
}

function sessionCanUpdate(session: DesktopRuntimeSession): boolean {
  return updateRestartBlockerForSnapshot(session.controller.publication()?.snapshot) === undefined;
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

function unavailableFacts(code: RuntimeUnavailableCode, reason: string): HostRuntimeUnavailable {
  return { code, reason: redactText(reason) };
}

function classifyLaunchFailure(error: unknown): HostRuntimeUnavailable {
  if (error instanceof StudioBridgeHandshakeError && error.code === "HANDSHAKE_TIMEOUT") {
    return unavailableFacts("handshake-timeout", error.message);
  }
  const message = errorDetail(error);
  if (/exited before ready/iu.test(message)) {
    return unavailableFacts("exited-before-ready", message);
  }
  const code =
    error !== null && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  if (code === "ENOENT" || /spawn .*ENOENT/iu.test(message)) {
    return unavailableFacts("spawn-failed", message);
  }
  return unavailableFacts("launch-failed", message);
}

export { classifyLaunchFailure };

function launchFailedFacts(error: unknown): HostRuntimeUnavailable {
  return classifyLaunchFailure(error);
}
