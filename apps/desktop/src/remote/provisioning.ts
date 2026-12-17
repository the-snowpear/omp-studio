import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { desktopText } from "../desktop-language-shared.js";
import { RemoteModelAccess } from "./model-access.js";
import type { RemoteNetworkProxy } from "./network-proxy.js";

export interface GatewayBinding {
  providerId: string;
  gatewayHost: string;
  routeId: string;
  api: string;
  basePath: string;
}
export interface RemoteProvisioning {
  modelsYml: string;
  settings: Record<string, unknown>;
  brokerToken: string;
  revision?: number;
  configDigest?: string;
  owner?: string;
  bindings?: GatewayBinding[];
  direct?: Record<string, string[]>;
  managed?: string[];
}
export interface ProvisioningReceipt {
  applied: boolean;
  revision: number;
  brokerUpdated: boolean;
  configWritten: boolean;
  runtimeRefresh: "not-needed" | "applied" | "pending-verification";
}

export const MIRRORED_MODEL_SETTINGS = [
  "model",
  "modelRoles",
  "disabledProviders",
  "thinking",
  "tier",
  "auth",
] as const;

async function save(path: string, contents: string): Promise<void> {
  const temporary = path + ".studio-tmp";
  await writeFile(temporary, contents, { mode: 0o600 });
  await rename(temporary, path);
}

/** Only Studio's private agent profile is managed. Project settings are untouched. */
async function writeConfiguration(
  directory: string,
  brokerUrl: string,
  input: RemoteProvisioning,
  modelsChanged: boolean,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "config.yml");
  const config =
    (parse(
      await readFile(path, "utf8").catch(error => {
        if (error.code === "ENOENT") return "{}";
        throw error;
      }),
      { prettyErrors: false },
    ) as Record<string, unknown>) ?? {};
  if (modelsChanged) {
    const models = parse(input.modelsYml || "providers: {}\n", { prettyErrors: false });
    if (!models || typeof models !== "object" || Array.isArray(models))
      throw new Error(desktopText("模型配置必须为 YAML 对象", "Model configuration must be a YAML object"));
    for (const key of MIRRORED_MODEL_SETTINGS) {
      if (key === "auth") continue;
      if (Object.hasOwn(input.settings, key)) config[key] = input.settings[key];
      else delete config[key];
    }
    await save(join(directory, "models.yml"), stringify(models, { lineWidth: 0 }));
  }
  const auth = config.auth && typeof config.auth === "object" ? config.auth : {};
  config.auth = { ...auth, broker: { url: brokerUrl, token: input.brokerToken } };
  await save(path, stringify(config));
  process.env.OMP_AUTH_BROKER_URL = brokerUrl;
  process.env.OMP_AUTH_BROKER_TOKEN = input.brokerToken;
}

/** Revision numbers are local to the authenticated attachment. The file digest
 * and broker identity survive a transport reconnect, but not a Host restart. */
export class RemoteProvisioner {
  readonly access: RemoteModelAccess;
  #digest = "";
  #broker = "";
  #revision = 0;
  #generation = 0;
  readonly #managed = new Set<string>();
  #activeHosts = new Set<string>();
  #writes: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly state: string,
    private readonly proxy: Pick<RemoteNetworkProxy, "brokerUrl" | "replaceGateways">,
    private readonly refresh: () => Promise<ProvisioningReceipt["runtimeRefresh"]>,
  ) {
    this.access = new RemoteModelAccess(state);
  }

  detach(): void {
    this.#generation++;
    this.#revision = 0;
    this.#activeHosts.clear();
    this.proxy.replaceGateways([], 0);
  }

  apply(input: RemoteProvisioning): Promise<ProvisioningReceipt> {
    const generation = this.#generation;
    const revision = input.revision ?? this.#revision + 1;
    const skipped: ProvisioningReceipt = {
      applied: false,
      revision,
      brokerUpdated: false,
      configWritten: false,
      runtimeRefresh: "not-needed",
    };
    if (!Number.isSafeInteger(revision) || revision <= this.#revision) return Promise.resolve(skipped);
    this.#revision = revision;
    const current = () => this.#generation === generation && revision === this.#revision;
    const bindings = input.bindings ?? [];
    // Retire removed slots immediately. Do not publish a newly granted route until
    // the corresponding model policy and both configuration files are durable.
    const retained = bindings.filter(row => this.#activeHosts.has(row.gatewayHost));
    this.#activeHosts = new Set(retained.map(row => row.gatewayHost));
    this.proxy.replaceGateways(retained, revision);
    const run = this.#writes.then(async (): Promise<ProvisioningReceipt> => {
      if (!current()) return skipped;
      const broker = JSON.stringify([this.proxy.brokerUrl, input.brokerToken]);
      const brokerUpdated = this.#broker !== broker;
      const configWritten =
        !input.configDigest || this.#digest !== input.configDigest || this.access.owner !== (input.owner ?? "");
      let runtimeRefresh: ProvisioningReceipt["runtimeRefresh"] = "not-needed";
      try {
        if (configWritten) {
          this.#digest = "";
          await mkdir(this.state, { recursive: true, mode: 0o700 });
          // Fence held direct model objects while the pair of files is being replaced.
          await save(this.access.path, JSON.stringify({ updating: true }));
        }
        if (brokerUpdated || configWritten) {
          await writeConfiguration(join(this.state, "agent"), this.proxy.brokerUrl, input, configWritten);
          this.#broker = broker;
        }
        if (configWritten) {
          if (!current()) return skipped;
          const owner = input.owner ?? "";
          const managed = new Set(input.managed ?? []);
          for (const id of managed) this.#managed.add(id);
          await save(
            this.access.path,
            JSON.stringify({
              retired: [...this.#managed].filter(id => !managed.has(id)),
              owner,
              hosted: [...new Set(bindings.map(item => item.providerId))],
              direct: input.direct ?? {},
              disabled: input.settings.disabledProviders ?? [],
            }),
          );
          if (!current()) return skipped;
          this.access.owner = owner;
          this.access.managed = managed.size > 0;
          this.#digest = input.configDigest ?? "";
        }
        if (!current()) return skipped;
        this.#activeHosts = new Set(bindings.map(row => row.gatewayHost));
        this.proxy.replaceGateways(bindings, revision);
        if (configWritten) runtimeRefresh = await this.refresh().catch(() => "pending-verification" as const);
        return { applied: current(), revision, brokerUpdated, configWritten, runtimeRefresh };
      } catch {
        if (current()) {
          this.#activeHosts.clear();
          this.proxy.replaceGateways([], revision);
        }
        throw new Error(
          desktopText(
            "远端模型配置写入失败，网关已停用",
            "Remote model configuration could not be saved. Gateway access is disabled.",
          ),
        );
      }
    });
    this.#writes = run.catch(() => {});
    return run;
  }
}
