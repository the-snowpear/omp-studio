/**
 * Owns one Runtime process, authenticated Bridge connection, recovery and shutdown.
 * Launches only the managed executable under the selected workspace; no workspace
 * or installation leaves the port read-only. Bridge tokens stay under the Host
 * profile, and stopping retires the controller, process and connection together.
 */
import type { ChildProcess } from "node:child_process";
import { windowsJobs } from "./platform/windows-process.js";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import type { RuntimeInstaller } from "@omp-studio/runtime-installer";
import { join } from "node:path";
import { terminateProcessTree } from "./platform/process-tree.js";
import { redactText, type HostRuntimeDisconnect, type HostRuntimeUnavailable } from "@omp-studio/host-client-api";
import {
  CommandLedger,
  NodeRuntimeProcessPort,
  POSIX_PROCESS_GROUP_SPAWN_OPTIONS,
  PosixProcessGroupContainment,
  StudioBridgeClient,
  StudioHostError,
  StudioRuntimeSessionController,
  buildProcessProbeArgs,
  createBridgeBootstrap,
  createWindowsBridgeAclPort,
  type BridgeBootstrap,
  type RuntimeContainmentPort,
  type RuntimePublication,
} from "@omp-studio/studio-host";
import { compareRuntimeVersions } from "./runtime-install.js";
import { timeTravelService } from "./time-travel-service.js";
import { registerPerformanceController } from "./desktop-performance.js";
import { STUDIO_RUNTIME_READY_TIMEOUT_MS } from "@omp-studio/studio-protocol";
import type { EnvironmentId, OperatorCommandManifest, RuntimeEpoch, RuntimeId, SessionBinding, StudioHelloResponse, ThreadId, WorkspaceId } from "@omp-studio/studio-protocol";
import type { DesktopRuntimeSession, DesktopRuntimeSessionContext } from "./host-composition.js";
import type { HostLog } from "./host-log.js";
import { startMemoryCredentialBroker } from "./memory-credentials.js";
import { desktopText, getDesktopLanguage, onDesktopLanguageChange } from "./desktop-language-shared.js";
import type { RuntimeSessionLaunchOptions, SingleRuntimeWorkerPort, DesktopRuntimeSessionPortOptions } from "./runtime-session-types.js";
import { helloView, isUsableWorkspaceDirectory, selectVerifiedCommandManifest, runtimeSocketDirectory, waitForStartup, errorDetail, unavailableFacts, classifyLaunchFailure } from "./runtime-session-shared.js";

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

interface SingleRuntimeWorkerOptions {
  readonly options: DesktopRuntimeSessionPortOptions;
  readonly installerFor: (context: DesktopRuntimeSessionContext) => Pick<RuntimeInstaller, "currentManifest">;
  readonly initialResumeSessionId: string | undefined;
  readonly nextRuntimeEpoch: () => number;
  readonly initialModel?: string | undefined;
  readonly initialNoContextFiles?: boolean | undefined;
  readonly initialAllowRelocation?: boolean | undefined;
  readonly startup?: RuntimeSessionLaunchOptions;
}

export function createSingleDesktopRuntimeSessionPort({
  options,
  installerFor,
  initialResumeSessionId,
  nextRuntimeEpoch,
  initialModel,
  initialNoContextFiles,
  initialAllowRelocation,
  startup = {},
}: SingleRuntimeWorkerOptions): SingleRuntimeWorkerPort {
  // POSIX Runtimes lead their own process group so stopping one also stops
  // the tool processes it started. Windows uses a nested kill-on-close Job.
  const containment = options.containment ?? (process.platform === "win32" ? windowsJobs ?? KILL_BASED_CONTAINMENT : new PosixProcessGroupContainment());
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

    const chat = startup.sessionKind === "chat";
    if (chat && (compareRuntimeVersions(installed.manifest.runtimeVersion, "19.4.3-studio.8") ?? -1) < 0) {
      throw new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText(
        "请安装支持纯对话的 Studio Runtime。", "Install a Studio Runtime that supports Chat.",
      ));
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
      ...(chat ? {} : { onTimeTravelCapture: async (request) => {
        const active = controller?.publication()?.snapshot;
        if (!active || active.sessionId !== request.sessionId) throw new Error("Session changed before the snapshot was saved");
        try {
          await timeTravelService(launchContext.profileDirectory).capture({ workspace: request.cwd, sessionId: request.sessionId, leafId: request.leafId, phase: request.phase });
        } catch (error) {
          log?.write("warn", "time-travel.capture.failed", errorDetail(error));
          throw new Error("Could not save the workspace snapshot; see Host diagnostics");
        }
      } }),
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
        const expected = stopping || draining;
        log?.write(expected ? "info" : "warn", "runtime.disconnect", `generation=${launchGeneration} alive=${alive}`);
        alive = false;
        if (becameReady && !expected) {
          noteUnexpectedLoss(launchGeneration, { code: "pipe-closed", reason: "Studio Bridge pipe closed" });
        }
        fenceControllerLoss(launchGeneration, controller, emitPublication);
      },
    });
    bridge = client;
    unsubscribeLanguage = onDesktopLanguageChange(locale => client.setLocale(locale));
    let output: ReturnType<typeof attachRuntimeOutput> | undefined;
    let promptFile: string | undefined;

    try {
      signal.throwIfAborted();
      if (!chat && options.memoryCredentials) memoryBroker = await startMemoryCredentialBroker(options.memoryCredentials, bridgeBootstrap.token);
      const extra = ["--cwd", selected.cwd];
      if (chat) {
        extra.push("--studio-chat");
        const prompt = resumeSessionId === undefined ? startup.chatSystemPrompt : undefined;
        if (prompt) {
          extra.push("--studio-chat-system-prompt-mode", prompt.mode);
          if (prompt.mode === "custom") {
            // The Bridge directory already has a current-user-only ACL on Windows.
            promptFile = `${bridgeBootstrap.tokenFile}.chat-prompt`;
            await writeFile(promptFile, prompt.text!, { encoding: "utf8", flag: "wx", mode: 0o600 });
            extra.push("--studio-chat-system-prompt-file", promptFile);
          }
        }
      }
      if (initialNoContextFiles) extra.push("--no-context-files");
      if (resumeModel !== undefined) extra.push("--model", resumeModel);
      if (resumeSessionId !== undefined) {
        extra.push("--resume", resumeSessionId);
      } else {
        if (startup.preset !== undefined) extra.push("--preset", startup.preset);
        if (startup.sessionId !== undefined) extra.push("--session-id", startup.sessionId);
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

      const modelAccess = await options.remoteModels?.launch(resumeSessionId, installed.manifest.runtimeVersion);
      // Catalog and plugin discovery are part of the same startup budget as the handshake.
      const readyTimeoutMs = options.handshakeTimeoutMs ?? STUDIO_RUNTIME_READY_TIMEOUT_MS;
      const port = new NodeRuntimeProcessPort({
        env: {
          ...process.env,
          ...modelAccess,
          // The approval names this prepared session only. Never inherit a stale
          // relocation grant into a fresh launch or an unrelated resume.
          OMP_STUDIO_RESUME_RELOCATION: allowResumeRelocation ? resumeSessionId ?? "" : "",
          ...(socketDirectory === undefined || process.env.OMP_AUTH_BROKER_URL ? {} : { OMP_STUDIO_AUTH_BROKER_FILE: join(socketDirectory, "auth-broker.json") }),
          OMP_STUDIO_MEDIA_ROOT: mediaDirectory,
          ...(options.managedBrowser ? { OMP_STUDIO_MANAGED_BROWSER: "1" } : {}),
          ...(socketDirectory === undefined ? {} : { OMP_STUDIO_SOCKET_DIR: socketDirectory }),
          ...(memoryBroker === undefined ? {} : { OMP_STUDIO_MEMORY_CREDENTIAL_BROKER: memoryBroker.url }),
          OMP_STUDIO_PARENT_PID: String(process.pid),
        },
        executable: installed.entrypointPath,
        cwd: selected.cwd,
        args: () => buildProcessProbeArgs(extra, bridgeBootstrap, launchEpoch),
        containment,
        readyTimeoutMs,
        waitUntilReady: async (child) => {
          child.once("exit", (code, signal) => {
            lastExit = { code, signal };
            const current = becameReady && launchGeneration === generation;
            const expected = stopping || draining;
            log?.write(
              current && (!expected || (code !== null && code !== 0)) ? "error" : "info",
              "runtime.process.exit",
              `generation=${launchGeneration} code=${code} signal=${signal ?? "none"} afterReady=${becameReady}`,
            );
            if (current && !expected) {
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
            deadline: Date.now() + readyTimeoutMs,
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
        ...(options.spawnProcess ? { spawnProcess: options.spawnProcess } : {}),
        onLaunch: ({ kind, queueMs, createMs }) => log?.write("info", "runtime.create",
          `generation=${launchGeneration} kind=${kind} queueMs=${queueMs.toFixed(2)} createMs=${createMs.toFixed(2)}`),
        onChild: child => { output = attachRuntimeOutput(child, log); },
      });
      processPort = port;
      await port.start(binding, signal);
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
      if (modelAccess) {
        const id = controller.publication()?.snapshot.sessionId;
        if (id) await options.remoteModels!.remember(id, modelAccess.OMP_STUDIO_MODEL_OWNER);
      }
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
      const failure = classifyLaunchFailure(error);
      rememberUnavailable(failure);
      await stopCurrent("replace");
      const stderr = await output?.failureTail();
      if (stderr) {
        const reason = `${failure.reason}\n${desktopText("启动错误输出（末尾）：", "Startup stderr (tail):")}\n${stderr}`;
        rememberUnavailable({ ...failure, reason });
        throw new Error(reason, { cause: error });
      }
      throw error;
    } finally {
      output?.discardStartupTail();
      if (promptFile !== undefined) await removeChatPrompt(promptFile, log);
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

async function removeChatPrompt(path: string, log: HostLog | undefined): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt < 2 && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
        await delay(50 * (attempt + 1));
        continue;
      }
      log?.write("warn", "runtime.chat-prompt.cleanup", code ?? "unknown");
      return;
    }
  }
}

const MAX_RUNTIME_LOG_LINE_CHARS = 16_384;

function attachRuntimeOutput(child: ChildProcess, log: HostLog | undefined) {
  let startupTail = "";
  let capturing = true;
  let stderrEnded = !child.stderr;
  let finishStderr!: () => void;
  const stderrDone = new Promise<void>(resolve => { finishStderr = resolve; });
  if (stderrEnded) finishStderr();
  const discardStartupTail = () => { capturing = false; startupTail = ""; };
  const pipe = (stream: NodeJS.ReadableStream | null | undefined, event: "runtime.stdout" | "runtime.stderr"): void => {
    if (!stream) return;
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    const emitLine = (raw: string): void => {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        log?.write("info", event, trimmed);
      }
    };
    const consume = (text: string): void => {
      if (capturing && event === "runtime.stderr") startupTail = (startupTail + text).slice(-MAX_RUNTIME_LOG_LINE_CHARS);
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
      if (!log && (!capturing || event !== "runtime.stderr")) return;
      consume(typeof chunk === "string" ? chunk : decoder.write(chunk));
    });
    let ended = false;
    const flushTail = (): void => {
      if (ended) return;
      ended = true;
      const tail = decoder.end();
      if (tail.length > 0) consume(tail);
      if (buffer.length > 0) {
        emitLine(buffer);
        buffer = "";
      }
      if (event === "runtime.stderr") { stderrEnded = true; finishStderr(); }
    };
    stream.once("end", flushTail);
    stream.once("close", flushTail);
  };
  pipe(child.stdout, "runtime.stdout");
  pipe(child.stderr, "runtime.stderr");
  return {
    discardStartupTail,
    async failureTail(): Promise<string> {
      // exit precedes stdio close; a descendant may keep a pipe open, so do not
      // wait indefinitely to report a startup failure.
      if (!stderrEnded) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([stderrDone, new Promise<void>(resolve => { timer = setTimeout(resolve, 100); })]);
        } finally { if (timer !== undefined) clearTimeout(timer); }
      }
      let redacted = stripVTControlCharacters(startupTail).replace(
        /(\b(?:token|api[_-]?key|secret|password|authorization)["']?\s*[:=]\s*)(?:Bearer\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/giu,
        "$1[redacted]",
      );
      for (let i = 0; i < 1_024; i++) {
        const next = redactText(redacted);
        if (next === redacted) break;
        redacted = next;
      }
      return redacted.slice(-4_096).trim();
    },
  };
}
