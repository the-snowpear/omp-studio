/** Coordinates resident Runtime sessions, writer leases and workspace selection. */
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { RuntimeInstaller, writeJsonAtomic } from "@omp-studio/runtime-installer";
import { join, resolve } from "node:path";
import { redactText, type HostRuntimeDisconnect, type HostRuntimeUnavailable } from "@omp-studio/host-client-api";
import { FileSessionLeaseStore, relativeWorkspacePath, sweepStaleSockets, type SessionLease, type SessionLeaseStore } from "@omp-studio/studio-host";
import { observeForgeUpdates } from "./forge-updates.js";
import { IsolatedForwarder } from "./interaction-host.js";
import type { ApprovalMode, CommandLedgerEntry, OperatorStateSnapshot, RequestId, WorkspaceId } from "@omp-studio/studio-protocol";
import type { ResidentSessionPhase, ResidentSessionRow, ResidentWaitKind, ResidentsReadModel } from "@omp-studio/client-contract";
import type { DesktopResidentsChange, DesktopRuntimeSession, DesktopRuntimeSessionContext, DesktopRuntimeSessionPort } from "./host-composition.js";
import { UpdateRestartBlockedError, updateRestartBlockerForSnapshot } from "./update-restart.js";
import { desktopText } from "./desktop-language-shared.js";
import type { RuntimeSessionLaunchOptions, SingleRuntimeWorkerPort, DesktopRuntimeSessionPortOptions } from "./runtime-session-types.js";
import { checkRuntimeSessionLaunchOptions, runtimeSocketDirectory, errorDetail, unavailableFacts, classifyLaunchFailure } from "./runtime-session-shared.js";
import { createSingleDesktopRuntimeSessionPort } from "./single-runtime-worker.js";

export type { RuntimeSessionLaunchOptions, SingleRuntimeWorkerPort, DesktopRuntimeSessionPortOptions } from "./runtime-session-types.js";
export { checkRuntimeSessionLaunchOptions, isUsableWorkspaceDirectory, selectVerifiedCommandManifest, runtimeSocketDirectory, classifyLaunchFailure } from "./runtime-session-shared.js";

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
  lastActivityAt: string;
  lastCommitSeq: number;
  unsubscribePublication: (() => void) | undefined;
  unsubscribeForge: (() => void) | undefined;
  heartbeatTimer: ReturnType<typeof setInterval> | undefined;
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
  let queue: Promise<unknown> = Promise.resolve();
  let lastUnavailable: HostRuntimeUnavailable | undefined;
  let lastDisconnect: HostRuntimeDisconnect | undefined;
  let sessionSink: ((session: DesktopRuntimeSession | undefined) => void) | undefined;
  const residentSinks = new Set<(change: DesktopResidentsChange) => void>();
  const forgeChanges = new IsolatedForwarder<WorkspaceId>();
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
    resident.unsubscribeForge?.();
    const onForgeEvent = observeForgeUpdates(() => forgeChanges.publish(resident.workspace.workspaceId as WorkspaceId));
    resident.unsubscribeForge = session.controller.onConversationEvent?.(forward => onForgeEvent(forward.envelope.event));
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
        void serialized(async () => {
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
  const serialized = <T>(operation: () => Promise<T>, allowDuringRestart = false): Promise<T> => {
    const guarded = () => {
      if (restartPrepared && !allowDuringRestart) throw new Error("Runtime is restarting for an update");
      return operation();
    };
    const run = queue.then(guarded, guarded);
    queue = run.then(() => undefined, () => undefined);
    return run;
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

  const workerPort = (resumeSessionId?: string, model?: string, noContextFiles?: boolean, allowRelocation?: boolean, startup: RuntimeSessionLaunchOptions = {}): SingleRuntimeWorkerPort => {
    const port =
      options.workerPortFactory?.({
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
        ...(model === undefined ? {} : { model }),
        ...startup,
        ...(allowRelocation === undefined ? {} : { allowRelocation }),
        nextRuntimeEpoch,
      }) ?? createSingleDesktopRuntimeSessionPort({
        options: workerOptions,
        installerFor,
        initialResumeSessionId: resumeSessionId,
        nextRuntimeEpoch,
        initialModel: model,
        initialNoContextFiles: noContextFiles,
        initialAllowRelocation: allowRelocation,
        startup,
      });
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
    resident.unsubscribeForge?.();
    resident.unsubscribePublication = undefined;
    if (resident.heartbeatTimer !== undefined) clearInterval(resident.heartbeatTimer);
    resident.heartbeatTimer = undefined;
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

  const stopAll = async (): Promise<void> => {
    const current = [...residents.values()];
    for (const resident of current) await stopResident(resident);
  };

  /** Residents spawned under one workspace, most recently selected first. */
  const residentsOfWorkspace = (workspaceId: string): ResidentRuntime[] =>
    [...residents.values()]
      .filter((resident) => resident.workspace.workspaceId === workspaceId)
      .sort((left, right) => right.lastSelected - left.lastSelected);

  const ensureCapacity = async (): Promise<void> => {
    if (maxResidentSessions === Number.POSITIVE_INFINITY) return;
    if (residents.size < maxResidentSessions) return;
    // Capacity admission must never stop an existing Runtime. A Runtime owns
    // the Bridge and its in-process Worker lifecycle; desktop-side eviction
    // would turn memory maintenance into a visible Runtime disconnect.
    throw new Error("Runtime worker capacity is exhausted; no Runtime Worker may be evicted");
  };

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
    startup: RuntimeSessionLaunchOptions = {},
  ): Promise<DesktopRuntimeSession | undefined> => {
    checkRuntimeSessionLaunchOptions(startup);
    const requestedId = resumeSessionId ?? startup.sessionId;
    if (requestedId !== undefined && residents.has(requestedId)) throw new Error(desktopText("会话已有常驻 Worker，不能重复启动", "This session already has a resident Worker; a second launch is not allowed"));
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
    await ensureCapacity();
    let lease: SessionLease | undefined;
    const port = workerPort(resumeSessionId, model, noContextFiles, allowRelocation, startup);
    try {
      // --session-id may open an existing transcript; acquire its writer lease before spawning too.
      if (requestedId !== undefined) {
        lease = await getLeaseStore().acquire({ sessionId: requestedId, ownerId });
      }
      const session = await port.start({ ...launchContext, workspace: selected });
      if (session === undefined) {
        await port.stop();
        await lease?.release();
        rememberUnavailable(port.lastUnavailable?.() ?? unavailableFacts("launch-failed", "Runtime did not become ready"));
        return undefined;
      }
      const snapshot = session.controller.publication()?.snapshot;
      if (snapshot === undefined || session.hello() === undefined) {
        throw new Error("Runtime Worker did not publish a ready Session snapshot");
      }
      if (requestedId !== undefined && snapshot.sessionId !== requestedId) {
        if (snapshot.resumedFromSessionId !== requestedId && snapshot.continuationOf !== requestedId) throw new Error("Runtime Worker authenticated a different Session identity");
        await lease?.release();
        lease = await getLeaseStore().acquire({ sessionId: snapshot.sessionId, ownerId });
      }
      if (lease === undefined) {
        lease = await getLeaseStore().acquire({ sessionId: snapshot.sessionId, ownerId });
      }
      if (residents.has(snapshot.sessionId)) {
        throw new Error("Runtime Worker returned an already-resident Session identity");
      }
      const resident: ResidentRuntime = {
        sessionId: snapshot.sessionId,
        workspace: selected,
        port,
        session,
        stopping: false,
        lease,
        lastSelected: 0,
        lastActivityAt: new Date().toISOString(),
        lastCommitSeq: 0,
        unsubscribePublication: undefined,
        unsubscribeForge: undefined,
        heartbeatTimer: undefined,
      };
      if (evaluation) evaluationSessions.add(snapshot.sessionId);
      residents.set(snapshot.sessionId, resident);
      trackResidentPublication(resident, session);
      emitResidents();
      if (lease.heartbeat !== undefined) {
        resident.heartbeatTimer = setInterval(() => {
          void Promise.resolve(resident.lease.heartbeat?.()).catch((error) => {
            options.log?.write("error", "runtime.worker.lease-lost", errorDetail(error));
            void serialized(async () => {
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
      // Re-sync a previously failed approval mode on activate/rebind
      // (plan §5.3.6): the fresh worker reads the persisted global mode from
      // disk; a non-persistent override keeps it aligned when persistence
      // failed or the sibling was out of sync.
      if (pendingApprovalMode !== undefined) {
        await synchronizeApprovalMode(pendingApprovalMode);
      }
      return session;
    } catch (error) {
      rememberUnavailable(port.lastUnavailable?.() ?? classifyLaunchFailure(error));
      try {
        await port.stop();
      } catch {
        // Preserve the launch error; containment remains fail-closed.
      }
      try {
        await lease?.release();
      } catch {
        // Preserve the launch error; a held lease blocks unsafe takeover.
      }
      throw error;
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
    const current = (source && [...residents.values()].find(resident => resident.session === source))
      ?? (activeSessionId === undefined ? undefined : residents.get(activeSessionId))
      ?? residents.values().next().value;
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
    attachForgeSink: listener => forgeChanges.subscribe(listener),
    withWorkspaceMove(paths, operation) {
      return serialized(async () => {
        const writers = [...residents.values()].filter(resident =>
          relativeWorkspacePath(paths.source, resident.workspace.cwd) !== undefined);
        if ([...residents.values()].some(resident =>
          relativeWorkspacePath(paths.destination, resident.workspace.cwd) !== undefined)) {
          throw new Error(desktopText("目标位置仍有常驻会话", "A resident session still uses the destination"));
        }
        for (const resident of writers) {
          if (await resident.port.confirmClose?.() === false) {
            throw new Error(desktopText("请关闭该项目的常驻会话后重试", "Close the project's resident sessions and try again"));
          }
        }
        for (const resident of writers) {
          const wasActive = resident.sessionId === activeSessionId;
          await stopResident(resident);
          if (wasActive) sessionSink?.(undefined);
        }
        await operation();
        if (workspace) {
          const suffix = relativeWorkspacePath(paths.source, workspace.cwd);
          if (suffix !== undefined) adoptWorkspace({ ...workspace, cwd: join(paths.destination, suffix) });
        }
      });
    },
    sessionFor(sessionId, workspaceId) {
      const resident = residents.get(sessionId);
      return workspaceId === undefined || resident?.workspace.workspaceId === workspaceId ? resident?.session : undefined;
    },
    synchronizeSessionIdentity(session) {
      return serialized(async () => {
        const resident = [...residents.values()].find(row => row.session === session && !row.stopping);
        if (!resident) throw new Error(desktopText("会话 Worker 已不再常驻", "The session Worker is no longer resident"));
        await rebindResidentIdentity(resident);
      });
    },
    openContextSession(target, intent) {
      return serialized(async () => {
        const id = intent.kind === "resume" ? intent.sessionId : undefined;
        const execution = intent.kind === "resume" ? intent.resumeWorkspace ?? target : target;
        const resident = id === undefined ? undefined : residents.get(id);
        if (resident?.session.hello()) {
          if (resident.workspace.workspaceId !== execution.workspaceId) throw new Error("Session belongs to another workspace");
          return resident.session;
        }
        if (resident) await stopResident(resident);
        return launchWorker(id, execution, intent.model,
          intent.kind === "fresh" ? intent.noContextFiles : undefined, false, true,
          intent.kind === "resume" ? intent.allowRelocation : undefined,
          intent.kind === "fresh" ? { ...(intent.preset === undefined ? {} : { preset: intent.preset }), ...(intent.sessionId === undefined ? {} : { sessionId: intent.sessionId }) } : {});
      });
    },
    evaluationSession(sessionId) { return residents.get(sessionId)?.session; },
    openEvaluation(target) {
      return serialized(() => launchWorker(undefined, target, undefined, true, true));
    },
    releaseEvaluation(sessionId) {
      return serialized(async () => {
        const resident = residents.get(sessionId);
        if (resident && evaluationSessions.has(sessionId)) await stopResident(resident);
      });
    },
    start(launchContext): Promise<DesktopRuntimeSession | undefined> {
      return serialized(async () => {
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
    stop(): Promise<void> {
      return serialized(stopAll, true);
    },
    updateRestartBlocker,
    prepareRestart(beforeStop?: () => void | Promise<void>): Promise<void> {
      return serialized(async () => {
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
      return serialized(async () => {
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
    scheduledPromptsCount(): number {
      return [...residents.values()].reduce((count, resident) => count + (resident.session.controller.publication()?.snapshot.scheduledPromptsCount ?? 0), 0);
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
      return serialized(async () => {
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
      return serialized(async () => {
        if (intent.kind === "resume") return await selectResident(intent.sessionId, intent.model, intent.resumeWorkspace, intent.allowRelocation);
        return await launchWorker(undefined, undefined, intent.model, intent.noContextFiles, false, false, undefined,
          { ...(intent.preset === undefined ? {} : { preset: intent.preset }), ...(intent.sessionId === undefined ? {} : { sessionId: intent.sessionId }) });
      });
    },
    async applyApprovalMode(mode: ApprovalMode, source?: DesktopRuntimeSession): Promise<{
      mode: ApprovalMode;
      syncStatus: "complete" | "partial";
      appliedSessions: number;
      failedSessions: number;
    }> {
      return await serialized(() => synchronizeApprovalMode(mode, source));
    },
    isResident(sessionId: string): boolean {
      return residents.has(sessionId);
    },
    evacuateResident(sessionId, evacuation): Promise<{ found: boolean; active?: DesktopRuntimeSession }> {
      return serialized(async () => {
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
      return serialized(async () => {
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

function sessionCanUpdate(session: DesktopRuntimeSession): boolean {
  return updateRestartBlockerForSnapshot(session.controller.publication()?.snapshot) === undefined;
}
