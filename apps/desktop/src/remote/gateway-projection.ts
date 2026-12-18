import { parse, stringify } from "yaml";
import { desktopText } from "../desktop-language-shared.js";
import { digest, type GatewaySlot, type ModelDefinition, type ModelSource } from "./gateway-catalog.js";
import type { GatewayPlan } from "./gateway-decisions.js";

export interface GatewayUpstream {
  providerId: string;
  url: URL;
  api: string;
  headers(signal: AbortSignal): Promise<Record<string, string>>;
}
export interface ProjectedModels {
  modelsYml: string;
  configDigest: string;
  settings: Record<string, unknown>;
  owner: string;
  direct: Record<string, string[]>;
  blocked: Set<string>;
  hosts: Map<string, GatewayUpstream>;
}

export interface ModelCredentials {
  value(raw: string, signal?: AbortSignal): Promise<string>;
  nativeKeys(signal?: AbortSignal): Promise<Map<string, string>>;
}

async function materialize(row: ModelDefinition, credentials: ModelCredentials, signal?: AbortSignal) {
  if (row.auth === "none") delete row.apiKey;
  else if (row.apiKey) row.apiKey = await credentials.value(row.apiKey, signal);
  if (row.headers) {
    for (const [name, raw] of Object.entries(row.headers)) row.headers[name] = await credentials.value(raw, signal);
  }
}

function upstream(providerId: string, slot: GatewaySlot, credentials: ModelCredentials): GatewayUpstream {
  return {
    providerId,
    api: slot.api,
    url: slot.url,
    async headers(signal) {
      const auth = structuredClone(slot.auth);
      await materialize(auth, credentials, signal);
      const headers = auth.headers ?? {};
      if (auth.auth !== "none" && (!headers.authorization || auth.authHeader)) {
        const key =
          auth.apiKey ?? (headers["x-api-key"] ? undefined : (await credentials.nativeKeys(signal)).get(providerId));
        if (key) headers.authorization = "Bearer " + key;
      }
      return headers;
    },
  };
}

/** Resolve secrets only after authorization. The returned hosts never cross the wire. */
export async function projectModels(
  source: ModelSource,
  plan: GatewayPlan,
  credentials: ModelCredentials,
  signal?: AbortSignal,
): Promise<ProjectedModels> {
  const { models, settings } = structuredClone(source);
  const providers = models.providers;
  const disabled = new Set([...((settings.disabledProviders as string[] | undefined) ?? []), ...plan.retired]);
  const blocked = new Set(disabled);
  for (const id of disabled) delete providers[id];
  const direct: Record<string, string[]> = Object.create(null);
  const hosts = new Map<string, GatewayUpstream>();
  for (const candidate of plan.review.candidates) {
    const { providerId, choice } = candidate;
    const provider = plan.providers.find(item => item.providerId === providerId)!;
    if (choice === "on-target") {
      direct[providerId] = [...new Set(provider.slots.map(slot => slot.url.href.replace(/\/$/u, "")))];
      continue;
    }
    blocked.add(providerId);
    if (choice === "disabled") {
      delete providers[providerId];
      disabled.add(providerId);
      continue;
    }
    const projected = provider.project(plan.owner);
    providers[providerId] = projected.definition;
    for (const [host, slot] of projected.hosts) hosts.set(host, upstream(providerId, slot, credentials));
  }
  if (disabled.size) settings.disabledProviders = [...disabled].sort();
  for (const [id, provider] of Object.entries(providers)) {
    if (blocked.has(id)) continue;
    for (const row of [provider, ...(provider.models ?? []), ...Object.values(provider.modelOverrides ?? {})])
      await materialize(row, credentials, signal);
  }
  for (const [id, key] of await credentials.nativeKeys(signal)) {
    if (blocked.has(id) || id.startsWith("mcp:")) continue;
    const provider = (providers[id] ??= {});
    if (provider.auth !== "none") provider.apiKey ??= key;
  }
  const modelsYml = stringify(models, { lineWidth: 0 });
  return { modelsYml, settings, configDigest: digest([models, settings]), owner: plan.owner, direct, blocked, hosts };
}

/** A broker outage must not leave an old direct grant in a running worker.
 * Withdraw from the last issued profile without resolving anything or adding a grant. */
export function withdrawManaged(previous: ProjectedModels, ids: Iterable<string>): ProjectedModels {
  const models = parse(previous.modelsYml) as ModelSource["models"];
  const blocked = new Set([...previous.blocked, ...ids]);
  for (const id of blocked) delete models.providers[id];
  const settings = { ...previous.settings, disabledProviders: [...blocked].sort() };
  return {
    owner: previous.owner,
    modelsYml: stringify(models, { lineWidth: 0 }),
    configDigest: digest([models, settings]),
    settings,
    blocked,
    hosts: new Map(),
    direct: {},
  };
}

export function credentialError(): Error {
  return new Error(
    desktopText(
      "无法在本机读取模型凭据，请检查认证配置",
      "Cannot read the model credential on this computer. Check the authentication settings.",
    ),
  );
}
