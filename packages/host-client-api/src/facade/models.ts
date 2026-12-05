import { hostText, isHostLocaleZh } from "../locale.js";
import { RuntimeModelSnapshotReads } from "../runtime-model-snapshot.js";
import { withRuntimeModels } from "../omp-models-adapter.js";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  ModelConfigReadModel,
  QueryName,
} from "@omp-studio/client-contract";
import { toClientError } from "../services.js";
import { clientError, unavailableError, type FacadeContext } from "./shared.js";

/** Model-config write/test commands dispatched through the models adapter. */
type ModelsCommandName =
  | "models.provider.upsert"
  | "models.provider.delete"
  | "models.provider.setEnabled"
  | "models.roles.set"
  | "models.roles.write"
  | "models.roles.create"
  | "models.roles.delete"
  | "models.roleStorage.set"
  | "models.fallback.set"
  | "models.providerOrder.set"
  | "models.yml.write"
  | "models.login.start"
  | "models.login.logout"
  | "models.provider.test"
  | "models.provider.probe"
  | "models.catalog.refresh"
  | "models.discovery.refresh"
  | "models.cycleOrder.set"
  | "models.webSearch.set"
  | "models.webSearch.credential.set"
  | "models.webSearch.credential.remove";

const QUERY_NAMES = new Set<QueryName>([
  "models.available.read", "models.available.release", "models.antigravity.readiness",
  "models.systemTemplates.list", "models.systemTemplates.inspect", "models.systemTemplates.file.read",
  "models.auth.providers.read", "models.adaptation.resolve", "models.get", "models.provider.iconPreview",
]);

/** Model configuration, availability, authentication and provider policy. */
export class ModelsFacade {

  readonly #modelReads = new RuntimeModelSnapshotReads();

  #modelReadEpoch = 0;

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    return name.startsWith("models.") || name.startsWith("accounts.") ||
      ["session.model.set", "session.thinking.set", "session.taskModel.set", "session.models.mentions", "agent.model.inspect"].includes(name);
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    switch (request.queryName) {
      case "models.available.read":
      case "models.available.release":
      case "models.antigravity.readiness":
      case "models.systemTemplates.list":
      case "models.systemTemplates.inspect":
      case "models.systemTemplates.file.read":
      case "models.auth.providers.read": {
        return this.#context.runtime.readRuntimeView(request);
      }
      case "models.adaptation.resolve": {
        const service = this.#context.options.models;
        if (!service?.resolveAdaptation) throw clientError("CAPABILITY_UNAVAILABLE", "Model adaptation is unavailable");
        const result = await service.resolveAdaptation(request.input as import("@omp-studio/client-contract").ModelAdaptationInput);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "models.get": {
        const result = await this.#queryModels();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "models.provider.iconPreview": {
        const service = this.#context.options.models;
        const { value } = request.input as { value: string };
        const result = await service?.previewProviderIcon?.(value) ?? {};
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
    }
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    switch (request.commandName) {
      case "models.provider.upsert":
      case "models.provider.delete":
      case "models.provider.setEnabled":
      case "models.roles.set":
      case "models.roles.write":
      case "models.roles.create":
      case "models.roles.delete":
      case "models.roleStorage.set":
      case "models.fallback.set":
      case "models.providerOrder.set":
      case "models.yml.write":
      case "models.login.start":
      case "models.login.logout":
      case "models.provider.test":
      case "models.provider.probe":
      case "models.catalog.refresh":
      case "models.discovery.refresh":
      case "models.cycleOrder.set":
      case "models.webSearch.set":
      case "models.webSearch.credential.set":
      case "models.webSearch.credential.remove": {
        return this.#commandModels(request as ClientCommandRequest<ModelsCommandName>);
      }
      default:
        return this.#context.runtime.dispatchRuntimeCommand(request);
    }
  }

  invalidateReads(): void {
    this.#modelReadEpoch++;
  }

  async #ensureModelRuntime(): Promise<void> {
    if (this.#context.runtime.runtimeSession() && this.#context.runtime.currentSnapshotRef()) return;
    const runtime = this.#context.options.runtime;
    if (!runtime?.ensure || !this.#context.options.workspaceCwd?.()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        runtime.ensure(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(unavailableError(hostText(
            "连接模型目录 Runtime 超时，请重试", "Timed out connecting the model catalog Runtime; retry",
          ))), 30_000);
        }),
      ]);
      this.#context.readLifetime.signal.throwIfAborted();
    } finally {
      clearTimeout(timer);
    }
  }

  async #queryModels(attempt = 0): Promise<ModelConfigReadModel> {
    const service = this.#context.options.models;
    if (service === undefined) {
      return {
        providers: [],
        presets: [],
        roles: [],
        cycleOrder: [],
        availableModels: [],
        loginProviders: [],
        generatedModelsYml: "providers: {}\n",
        generatedConfigYml: "modelRoles: {}\n",
        availability: { status: "unverified", source: "none", reason: hostText("Host 未接入模型配置适配器。", "Host model configuration adapter is not wired up.") },
        runtimeEffectHint: hostText("Host 未接入模型配置适配器。", "Host model configuration adapter is not wired up."),
        loginAvailable: false,
        ompAvailable: false,
        unavailableReason: hostText("Host 未接入模型配置适配器。", "Host model configuration adapter is not wired up."),
        modelRoleStorage: "global",
        projectScopeAvailable: false,
        modelProviderOrder: [],
        fallbackChains: {},
        fallbackRevertPolicy: "cooldown-expiry",
        webSearch: {
          enabled: true,
          order: [],
          exclude: [],
          timeoutSeconds: 60,
          geminiModel: "",
          providers: [],
          advanced: { searxng: { endpoint: "", tokenSet: false, basicUsername: "", passwordSet: false }, exa: { enabled: true, searchDelayMs: 1000 } },
        },
      };
    }
    try {
      await this.#ensureModelRuntime();
    } catch (error) {
      this.#context.readLifetime.signal.throwIfAborted();
      return withRuntimeModels(await service.get(), undefined, toClientError(error).message);
    }
    const session = this.#context.runtime.runtimeSession();
    const snapshot = this.#context.runtime.currentSnapshotRef();
    if (!session || !snapshot) return withRuntimeModels(await service.get());
    const cwd = this.#context.options.workspaceCwd?.();
    const locale = isHostLocaleZh();
    const epoch = this.#modelReadEpoch;
    const isCurrent = () => {
      const current = this.#context.runtime.currentSnapshotRef();
      return !this.#context.closed && this.#context.runtime.runtimeSession() === session && current?.runtimeId === snapshot.runtimeId &&
        current.runtimeEpoch === snapshot.runtimeEpoch && current.sessionId === snapshot.sessionId &&
        this.#context.options.workspaceCwd?.() === cwd && isHostLocaleZh() === locale && this.#modelReadEpoch === epoch;
    };
    try {
      return await this.#modelReads.read({
        owner: session,
        key: JSON.stringify([snapshot.runtimeId, snapshot.runtimeEpoch, snapshot.sessionId, cwd, locale, epoch]),
        sessionId: snapshot.sessionId,
        isCurrent,
        read: operation => session.readRuntimeView(operation),
      }, service.get.bind(service), this.#context.readLifetime.signal);
    } catch {
      this.#context.readLifetime.signal.throwIfAborted();
      if (!isCurrent() && attempt === 0) return this.#queryModels(1);
      // Missing/old/disconnected Runtime is not a reason to hide the configuration editor
      // or to consult a model_cache row belonging to a different credential namespace.
      return withRuntimeModels(await service.get(), undefined, hostText(
        "当前 Runtime 无法验证模型可用性；配置与推荐目录仍可使用",
        "The current Runtime could not verify model availability; configuration and recommendations remain available",
      ));
    }
  }

  async #commandModels(
    request: ClientCommandRequest<ModelsCommandName>,
  ): Promise<ClientCommandAccepted> {
    const service = this.#context.options.models;
    if (service === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available: no models adapter is wired`);
    }
    return this.#context.commandLocalTask(request, async () => {
      switch (request.commandName) {
        case "models.provider.upsert":
          return service.upsertProvider(request.input as never);
        case "models.provider.delete":
          return service.deleteProvider(request.input as { readonly id: string; readonly expectedHash?: string });
        case "models.provider.setEnabled":
          return service.setProviderEnabled(request.input as never);
        case "models.roles.set":
          return service.setRole(request.input as { readonly roleId: string; readonly selector: string });
        case "models.roles.write":
          return service.writeRoles(request.input as never);
        case "models.roles.create":
          return service.createRole(request.input as never);
        case "models.roles.delete":
          return service.deleteRole(request.input as { readonly roleId: string });
        case "models.roleStorage.set":
          return service.setRoleStorage(request.input as { readonly storage: "global" | "project" });
        case "models.fallback.set":
          return service.setFallback(request.input as never);
        case "models.providerOrder.set":
          return service.setProviderOrder(request.input as { readonly order: ReadonlyArray<string> });
        case "models.yml.write":
          return service.writeModelsYml(request.input as never);
        case "models.login.start":
          return service.startLogin(request.input as { readonly providerId: string; readonly loginId?: string });
        case "models.login.logout":
          return service.logout(request.input as { readonly providerId: string });
        case "models.provider.test":
          return service.testProvider(request.input as { readonly providerId?: string; readonly api?: string; readonly endpointUrl?: string; readonly apiKey?: string });
        case "models.provider.probe":
          return service.probeProvider(request.input as never);
        case "models.catalog.refresh":
          if (!service.refreshCatalog) throw clientError("CAPABILITY_UNAVAILABLE", "Model catalog updates are unavailable");
          return service.refreshCatalog();
        case "models.discovery.refresh": {
          await this.#ensureModelRuntime();
          const runtime = this.#context.runtime.runtimeSession();
          const snapshot = this.#context.runtime.currentSnapshotRef();
          if (runtime || snapshot) {
            const commands = this.#context.options.commands;
            if (!snapshot || !commands?.invoke) throw clientError("CAPABILITY_UNAVAILABLE", hostText(
              "当前 Runtime 无法刷新模型目录。", "The current Runtime cannot refresh the model catalog.",
            ));
            // Refresh the same registry that serves models.get, never a detached CLI/cache namespace.
            // A stale or older Runtime must surface its failure rather than silently falling back.
            await commands.invoke({ kind: "models.available.refresh", sessionId: snapshot.sessionId }, request.requestId);
            return { applied: true, runtimeEffect: "immediate", message: hostText("已刷新当前 Runtime 模型目录", "Refreshed the current Runtime model catalog") };
          }
          return service.refreshDiscovery();
        }
        case "models.cycleOrder.set":
          return service.setCycleOrder(request.input as { readonly order: ReadonlyArray<string> });
        case "models.webSearch.set":
          return service.setWebSearch(request.input as never);
        case "models.webSearch.credential.set":
          return service.setWebSearchApiKey(request.input as never);
        case "models.webSearch.credential.remove":
          return service.removeWebSearchApiKey(request.input as never);
      }
    }, { onAccepted: () => { this.#modelReadEpoch++; } });
  }
}
