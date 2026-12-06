import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandInput,
  CommandName,
  QueryInput,
  QueryName,
  SessionId,
} from "@omp-studio/client-contract";
import { mapRemoteInteractionToClient } from "../interaction-map.js";
import { clientError, type FacadeContext } from "./shared.js";

const QUERY_NAMES: ReadonlySet<QueryName> = new Set([
  "evaluations.exportChunk", "evaluations.patch", "evaluations.retrySpec",
  "evaluations.context", "evaluations.list", "evaluations.read", "evaluations.rows",
]);

const COMMAND_NAMES: ReadonlySet<CommandName> = new Set([
  "evaluations.openWorkspace", "evaluations.prepare", "evaluations.start",
  "evaluations.control", "evaluations.export", "evaluations.respond",
]);

/** Host-owned evaluations outlive the selected conversation and its Runtime. */
export class EvaluationsFacade {
  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    return COMMAND_NAMES.has(name);
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    const service = this.#service();
    let result: unknown;
    switch (request.queryName) {
      case "evaluations.exportChunk":
        result = await service.exportChunk(request.input as QueryInput<"evaluations.exportChunk">);
        break;
      case "evaluations.patch":
        result = await service.patch(request.input as QueryInput<"evaluations.patch">);
        break;
      case "evaluations.retrySpec":
        result = await service.retrySpec((request.input as QueryInput<"evaluations.retrySpec">).id);
        break;
      case "evaluations.context":
        result = await service.context((request.input as QueryInput<"evaluations.context">).workspaceId);
        break;
      case "evaluations.list":
        result = await service.list(request.input as QueryInput<"evaluations.list">);
        break;
      case "evaluations.rows":
        result = await service.rows(request.input as QueryInput<"evaluations.rows">);
        break;
      case "evaluations.read": {
        const record = await service.read((request.input as QueryInput<"evaluations.read">).id);
        const pending = record.interaction;
        const clientInteraction = pending && record.sessionId
          ? mapRemoteInteractionToClient(pending.request, record.sessionId as SessionId, pending.leaseGeneration)
          : undefined;
        result = { ...record, ...(clientInteraction ? { clientInteraction } : {}) };
        break;
      }
      default:
        return undefined;
    }
    return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted | undefined> {
    const service = this.#service();
    switch (request.commandName) {
      case "evaluations.openWorkspace":
        return this.#context.commandLocalTask(request, async () => {
          await service.openWorkspace((request.input as CommandInput<"evaluations.openWorkspace">).id);
          return { opened: true };
        });
      case "evaluations.prepare":
        return this.#context.commandLocalTask(request, () => service.prepare(request.input as CommandInput<"evaluations.prepare">));
      case "evaluations.start":
        return this.#context.commandLocalTask(request, () => service.start(request.input as CommandInput<"evaluations.start">));
      case "evaluations.control":
        return this.#context.commandLocalTask(request, () => service.control(request.input as CommandInput<"evaluations.control">));
      case "evaluations.export":
        return this.#context.commandLocalTask(request, () => service.export(request.input as CommandInput<"evaluations.export">));
      case "evaluations.respond":
        return this.#context.commandLocalTask(request, async () => {
          await service.respond(request.input as CommandInput<"evaluations.respond">);
          return { responded: true };
        });
    }
  }

  bindEvents(): void {
    this.#context.subscriptions.evaluations = this.#context.options.evaluations?.subscribe(() => {
      this.#context.bus.emit({ kind: "evaluations.changed", runtimeEpoch: null, stateVersion: null });
    });
  }

  #service() {
    const service = this.#context.options.evaluations;
    if (!service) throw clientError("CAPABILITY_UNAVAILABLE", "Evaluation workspace is unavailable on this Host");
    return service;
  }
}
