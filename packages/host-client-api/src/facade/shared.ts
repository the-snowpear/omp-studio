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

/** Hooks run only for a newly accepted task; replay never repeats side effects. */
export interface LocalTaskOptions<TName extends CommandName> {
  /** Establish command-specific state before acceptance observers run. */
  readonly onAccepted?: () => void;
  /** Notify dependent reads after the successful terminal receipt. */
  readonly onCompleted?: (result: CommandResult<TName>) => void;
  /** Release command-specific state before either terminal receipt. */
  readonly onSettled?: () => void;
}

/** Internal seams shared by the domain handlers; never exposed through the client transport. */
export interface FacadeContext {
  readonly options: StudioHostClientFacadeOptions;
  readonly bus: HostEventBus;
  readonly readLifetime: AbortController;
  readonly closed: boolean;
  readonly runtime: RuntimeFacade;
  readonly invalidateModelReads: () => void;
  readonly subscriptions: FacadeSubscriptions;
  readonly setLastResidents: (residents: ResidentsReadModel) => void;
  readonly commandLocalTask: <TName extends CommandName>(
    request: ClientCommandRequest<TName>,
    execute: () => CommandResult<TName> | Promise<CommandResult<TName>>,
    options?: LocalTaskOptions<TName>,
  ) => Promise<ClientCommandAccepted<TName>>;
  readonly emitLedgerReceipt: (entry: CommandLedgerEntry) => void;
}

export type FacadeSubscriptions = {
  [TName in
    | "publication" | "connection" | "conversation" | "conversationResync"
    | "telemetry" | "btw" | "tan" | "computer" | "residents" | "residentTerminalOutcomes"
    | "interaction" | "gitProgress" | "outbox" | "evaluations" | "gitExternal" | "githubProgress"
    | "history"
  ]?: Unsubscribe | undefined;
};
