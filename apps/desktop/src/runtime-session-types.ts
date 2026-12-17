/** Shared options for resident coordination and single Runtime workers. */
import type { spawn } from "node:child_process";
import type { Socket } from "node:net";
import type { CatalogMutationHint, RuntimeContainmentPort, SessionLeaseStore, WindowsBridgeAclPort, WorkspaceRegistry } from "@omp-studio/studio-host";
import type { ChatSystemPromptConfig, OperatorStateSnapshot, SessionKind } from "@omp-studio/studio-protocol";
import type { DesktopRuntimeSession, DesktopRuntimeSessionContext, DesktopRuntimeSessionPort } from "./host-composition.js";
import type { HostLog } from "./host-log.js";
import type { MemoryCredentialProvider } from "./memory-credentials.js";

export interface RuntimeSessionLaunchOptions {
  readonly preset?: string;
  readonly sessionId?: string;
  readonly sessionKind?: SessionKind;
  readonly chatSystemPrompt?: ChatSystemPromptConfig;
}

export interface DesktopChatWorkspace {
  /** Registered canonical cwd, or the private directory path before registration. */
  readonly cwd: string;
  /** Create and register the directory only when starting a Chat Worker. */
  ensure(): Promise<string>;
}

/** Process lifecycle only; workspace/session coordination belongs to the resident pool. */
export type SingleRuntimeWorkerPort = Pick<
  DesktopRuntimeSessionPort,
  "attachSessionSink" | "stop" | "confirmClose" | "lastUnavailable" | "lastDisconnect"
> & {
  start(context: DesktopRuntimeSessionContext, signal: AbortSignal): Promise<DesktopRuntimeSession | undefined>;
};

export interface DesktopRuntimeSessionPortOptions {
  readonly chatWorkspace?: DesktopChatWorkspace;
  readonly onPtyInputWait?: (wait: NonNullable<OperatorStateSnapshot["ptyInputWaits"]>[number]) => void;
  readonly managedBrowser?: boolean;
  readonly memoryCredentials?: MemoryCredentialProvider;
  /** Current registry truth for saved restore identities and diagnostic project names. */
  readonly workspaces?: Pick<WorkspaceRegistry, "get" | "list">;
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
  /** Injectable process spawner (tests); production uses the managed launch queue. */
  readonly spawnProcess?: typeof spawn;
  /** Host-owned diagnostic log; omitted in tests that do not care about files. */
  readonly log?: HostLog;
  /** Optional catalog mutation sink notified when titles, identities or turns update. */
  readonly onCatalogMutated?: (hint: CatalogMutationHint) => void;
  /** Process containment; defaults to a Windows Job or POSIX process group. */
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
  readonly workerPortFactory?: (input: RuntimeSessionLaunchOptions & {
    readonly resumeSessionId?: string;
    readonly model?: string;
    readonly allowRelocation?: boolean;
    readonly nextRuntimeEpoch: () => number;
  }) => SingleRuntimeWorkerPort;
}
