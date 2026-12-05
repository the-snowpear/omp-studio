import { createHash } from "node:crypto";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientError,
  ClientErrorCode,
  CommandName,
  CommandReceipt,
  CommandRequestId,
  CommandResult,
  IdempotencyKey,
  ResidentsReadModel,
  ThreadId,
  Unsubscribe,
} from "@omp-studio/client-contract";
import type { CommandLedgerEntry } from "@omp-studio/studio-protocol";
import { canonicalJson } from "@omp-studio/studio-protocol";
import type { HostEventBus } from "../events.js";
import type { StudioHostClientFacadeOptions } from "../facade.js";
import type { RuntimeFacade } from "./runtime.js";

export interface RegistryEntry {
  readonly key: IdempotencyKey;
  readonly requestId: CommandRequestId;
  readonly commandName: CommandName;
  /**
   * sha256 of the canonical input JSON, never the JSON itself: the value is
   * only ever compared for equality, and `core.prompt` inputs carry base64
   * images (up to 64MiB per prompt), so retaining them for the whole
   * `DEFAULT_REGISTRY_CAPACITY` window would pin hundreds of MB in Main.
   */
  readonly inputHash: string;
  readonly acceptedAt: string;
  terminal: CommandReceipt | undefined;
}

/** Same digest shape as the Host confirmation registry (`host-confirmation.ts`). */
function inputFingerprint(input: unknown): string {
  return createHash("sha256").update(canonicalJson(input)).digest("hex");
}

/**
 * Bounded requestId+idempotencyKey registry enforcing semantic equality:
 * same key + same command + same canonical input replays; key reuse with
 * different input (or requestId reuse under a different key) fails.
 */
export class CommandRegistry {
  readonly #byKey = new Map<IdempotencyKey, RegistryEntry>();
  readonly #byRequestId = new Map<CommandRequestId, RegistryEntry>();

  constructor(private readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError("registry capacity must be a positive integer");
    }
  }

  /**
   * Returns the existing entry when the envelope repeats an idempotency
   * key with identical semantic input; throws INVALID_ARGUMENT on key
   * reuse with different input or requestId reuse under another key;
   * registers and returns undefined otherwise.
   */
  accept(
    request: {
      readonly commandName: CommandName;
      readonly input: unknown;
      readonly idempotencyKey: IdempotencyKey;
      readonly requestId: CommandRequestId;
    },
    acceptedAt: string,
  ): RegistryEntry | undefined {
    const inputHash = inputFingerprint(request.input);
    const existing = this.#byKey.get(request.idempotencyKey);
    if (existing !== undefined) {
      if (existing.commandName !== request.commandName || existing.inputHash !== inputHash) {
        throw clientError("INVALID_ARGUMENT", "idempotency key reused with different semantic input");
      }
      return existing;
    }
    const tracked = this.#byRequestId.get(request.requestId);
    if (tracked !== undefined) {
      throw clientError("INVALID_ARGUMENT", "request id reused with a different idempotency key");
    }
    const entry: RegistryEntry = {
      key: request.idempotencyKey,
      requestId: request.requestId,
      commandName: request.commandName,
      inputHash,
      acceptedAt,
      terminal: undefined,
    };
    this.#byKey.set(entry.key, entry);
    this.#byRequestId.set(entry.requestId, entry);
    this.#evictOldest();
    return undefined;
  }

  getByRequestId(requestId: CommandRequestId): RegistryEntry | undefined {
    return this.#byRequestId.get(requestId);
  }

  hasPending(): boolean {
    return [...this.#byKey.values()].some((entry) => entry.terminal === undefined);
  }

  recordTerminal(requestId: CommandRequestId, receipt: CommandReceipt): void {
    const entry = this.#byRequestId.get(requestId);
    if (entry !== undefined) {
      entry.terminal = receipt;
    }
  }

  #evictOldest(): void {
    while (this.#byKey.size > this.capacity) {
      const oldestKey = this.#byKey.keys().next().value as IdempotencyKey | undefined;
      if (oldestKey === undefined) break;
      const entry = this.#byKey.get(oldestKey);
      this.#byKey.delete(oldestKey);
      if (entry !== undefined) {
        this.#byRequestId.delete(entry.requestId);
      }
    }
  }
}

export function clientError(code: ClientErrorCode, message: string): ClientError {
  return { code, message };
}

export function unavailableError(message: string): ClientError {
  return { code: "UNAVAILABLE", message };
}

export function validateEnvelope(request: {
  readonly requestId: CommandRequestId;
  readonly idempotencyKey: IdempotencyKey;
}): void {
  if (request.requestId.length === 0) {
    throw clientError("INVALID_ARGUMENT", "requestId must not be empty");
  }
  if (request.idempotencyKey.length === 0) {
    throw clientError("INVALID_ARGUMENT", "idempotencyKey must not be empty");
  }
}

export function isThreadCommandInput(value: unknown): value is { readonly threadId: ThreadId; readonly model?: string } {
  if (value === null || typeof value !== "object" || !("threadId" in value)) return false;
  return typeof value.threadId === "string" && value.threadId.length > 0;
}

export function validateOptions(options: StudioHostClientFacadeOptions): void {
  if (options.authority.authorityId.length === 0) {
    throw new TypeError("facade authority id is required");
  }
  if (!Number.isSafeInteger(options.authority.authorityEpoch) || options.authority.authorityEpoch < 1) {
    throw new TypeError("facade authority epoch must be a positive integer");
  }
  if (options.platform !== "win32" && options.platform !== "darwin" && options.platform !== "linux") {
    throw new TypeError("facade platform must be 'win32', 'darwin' or 'linux'");
  }
  if (options.arch !== "x64" && options.arch !== "arm64") {
    throw new TypeError("facade arch must be 'x64' or 'arm64'");
  }
  if (options.backend === null || typeof options.backend !== "object") {
    throw new TypeError("facade backend is required");
  }
  if (typeof options.capabilityManifest !== "function") {
    throw new TypeError("facade capability manifest provider is required");
  }
  if (typeof options.commandManifest !== "function") {
    throw new TypeError("facade command manifest provider is required");
  }
  if (options.catalog === null || typeof options.catalog.list !== "function") {
    throw new TypeError("facade session catalog provider is required");
  }
  if (options.residents !== undefined && typeof options.residents.list !== "function") {
    throw new TypeError("facade residents service must expose list");
  }
  if (options.residents?.onChanged !== undefined && typeof options.residents.onChanged !== "function") {
    throw new TypeError("facade residents change hook must be a function");
  }
  if (options.residents?.onTerminalOutcomes !== undefined && typeof options.residents.onTerminalOutcomes !== "function") {
    throw new TypeError("facade resident terminal hook must be a function");
  }
  if (options.archive !== undefined && typeof options.archive.readPage !== "function") {
    throw new TypeError("facade session archive provider must expose readPage");
  }
  if (options.telemetryStore !== undefined && typeof options.telemetryStore.record !== "function") {
    throw new TypeError("facade telemetry store must expose record");
  }
  if (options.telemetryProbe !== undefined && typeof options.telemetryProbe.run !== "function") {
    throw new TypeError("facade telemetry probe must expose run");
  }
  if (
    options.telemetryProbeWorkspace !== undefined &&
    (typeof options.telemetryProbeWorkspace.create !== "function" || typeof options.telemetryProbeWorkspace.remove !== "function")
  ) {
    throw new TypeError("facade telemetry probe workspace must expose create and remove");
  }
  if (options.workspaceCwd !== undefined && typeof options.workspaceCwd !== "function") {
    throw new TypeError("facade workspace cwd resolver must be a function");
  }
  if (options.diagnostics === null || typeof options.diagnostics.now !== "function" || typeof options.diagnostics.newEntryId !== "function") {
    throw new TypeError("facade diagnostics factory is required");
  }
  if (typeof options.install !== "function") {
    throw new TypeError("facade runtime install service is required");
  }
  if (options.installProbe !== undefined && typeof options.installProbe !== "function") {
    throw new TypeError("facade runtime install probe must be a function");
  }
  const runtime = options.runtime;
  if (runtime !== undefined && typeof runtime.hello !== "function") {
    throw new TypeError("facade runtime access requires a hello accessor");
  }
  if (runtime?.onPublication !== undefined && typeof runtime.onPublication !== "function") {
    throw new TypeError("facade runtime publication hook must be a function");
  }
  if (runtime?.onConversationEvent !== undefined && typeof runtime.onConversationEvent !== "function") {
    throw new TypeError("facade runtime conversation hook must be a function");
  }
  if (runtime?.onConversationResync !== undefined && typeof runtime.onConversationResync !== "function") {
    throw new TypeError("facade runtime conversation resync hook must be a function");
  }
  if (runtime?.onTelemetryEvent !== undefined && typeof runtime.onTelemetryEvent !== "function") {
    throw new TypeError("facade runtime telemetry hook must be a function");
  }
  if (runtime?.onBtwEvent !== undefined && typeof runtime.onBtwEvent !== "function") {
    throw new TypeError("facade runtime btw hook must be a function");
  }
  if (runtime?.currentSession !== undefined && typeof runtime.currentSession !== "function") {
    throw new TypeError("facade runtime currentSession must be a function");
  }
  if (runtime?.readTranscript !== undefined && typeof runtime.readTranscript !== "function") {
    throw new TypeError("facade runtime readTranscript must be a function");
  }
  if (runtime?.readAgentConversation !== undefined && typeof runtime.readAgentConversation !== "function") {
    throw new TypeError("facade runtime readAgentConversation must be a function");
  }
  if (runtime?.onInteractionEvent !== undefined && typeof runtime.onInteractionEvent !== "function") {
    throw new TypeError("facade runtime interaction hook must be a function");
  }
  if (runtime?.unavailable !== undefined && typeof runtime.unavailable !== "function") {
    throw new TypeError("facade runtime unavailable accessor must be a function");
  }
}

/** Internal seams shared by the domain handlers; never exposed through the client transport. */
export interface FacadeContext {
  readonly options: StudioHostClientFacadeOptions;
  readonly bus: HostEventBus;
  readonly registry: CommandRegistry;
  readonly readLifetime: AbortController;
  readonly closed: boolean;
  readonly runtime: RuntimeFacade;
  readonly subscriptions: FacadeSubscriptions;
  readonly setLastResidents: (residents: ResidentsReadModel) => void;
  readonly commandLocalTask: <TName extends CommandName>(
    request: ClientCommandRequest<TName>,
    execute: () => CommandResult<TName> | Promise<CommandResult<TName>>,
    options?: { readonly onAccepted?: () => void },
  ) => Promise<ClientCommandAccepted<TName>>;
  readonly emitLedgerReceipt: (entry: CommandLedgerEntry) => void;
  readonly emitTerminal: (requestId: CommandRequestId, receipt: CommandReceipt) => void;
  readonly replayTerminal: (entry: RegistryEntry, requestId: CommandRequestId) => void;
}

export type FacadeSubscriptions = {
  [TName in
    | "publication" | "connection" | "conversation" | "conversationResync"
    | "telemetry" | "btw" | "computer" | "residents" | "residentTerminalOutcomes"
    | "interaction" | "gitProgress" | "evaluations" | "gitExternal" | "githubProgress"
  ]?: Unsubscribe | undefined;
};
