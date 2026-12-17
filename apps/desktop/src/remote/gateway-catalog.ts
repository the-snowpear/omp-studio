import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { GatewayRestriction } from "./shared.js";

/** These objects stay on the work host. Never place source definitions in an IPC response. */
export interface ModelDefinition extends Record<string, unknown> {
  id?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  auth?: string;
  headers?: Record<string, string>;
  authHeader?: boolean;
  remoteCompaction?: { endpoint?: string; v2Endpoint?: string; streamingEndpoint?: string };
  transport?: string;
}
export interface ProviderDefinition extends ModelDefinition {
  models?: ModelDefinition[];
  modelOverrides?: Record<string, ModelDefinition>;
  discovery?: { type?: string };
}
export interface ModelSource {
  models: { providers: Record<string, ProviderDefinition>; [key: string]: unknown };
  settings: Record<string, unknown>;
}
export interface GatewaySlot {
  url: URL;
  api: string;
  auth: Pick<ModelDefinition, "apiKey" | "headers" | "auth" | "authHeader">;
  key: string;
}
type AuthGroup = Map<string, { slot: GatewaySlot; members: Set<string> }>;
export interface GatewayProvider {
  providerId: string;
  endpointDigest: string;
  destinations: string[];
  apis: string[];
  restriction?: GatewayRestriction;
  canUseTarget: boolean;
  slots: GatewaySlot[];
  project(owner: string): { definition: ProviderDefinition; hosts: Map<string, GatewaySlot> };
}

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function loopbackName(host: string): boolean {
  return host === "localhost" || host === "[::1]" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

function destination(raw: string | undefined) {
  if (!raw || !/^https?:\/\//iu.test(raw.trim())) return;
  const url = URL.parse(raw);
  if (!url) return;
  url.hostname = url.hostname.replace(/\.$/u, "");
  url.pathname = url.pathname.replace(/\/+$/u, "");
  const wildcard = url.hostname === "0.0.0.0" || url.hostname === "[::]";
  const local = wildcard || loopbackName(url.hostname);
  const sensitive =
    !!(url.username || url.password || url.search || url.hash) ||
    /[\\]|%(?:2f|5c|2e|25|00)|(?:^|\/)\.\.(?:\/|$)/iu.test(raw);
  return { url, wildcard, local, sensitive };
}

function sourceOf(value?: string): string {
  if (!value) return "absent";
  if (value.startsWith("!")) return "command:" + digest(value);
  if (/^[A-Z_][A-Z_0-9]*$/u.test(value) || Object.hasOwn(process.env, value)) return "env:" + digest(value);
  return "literal";
}

function clean<T extends ModelDefinition>(input: T): T {
  const result = { ...input };
  for (const key of ["baseUrl", "apiKey", "headers", "authHeader", "auth", "transport"]) delete result[key];
  return result;
}

function effectiveHeaders(...layers: ModelDefinition[]) {
  const headers = new Map<string, string>();
  for (const layer of layers)
    for (const [name, value] of Object.entries(layer.headers ?? {})) headers.set(name.toLowerCase(), value);
  return Object.fromEntries([...headers].sort(([a], [b]) => a.localeCompare(b, "en")));
}

const supported = new Set(["openai-completions", "openai-responses"]);
const unsafeHeaders =
  /^(?:host|connection|content-length|transfer-encoding|upgrade|proxy-authorization|proxy-connection)$/iu;

/** Group by effective destination and credential source, never by a remote-provided URL. */
function inspect(providerId: string, provider: ProviderDefinition, disabled: boolean): GatewayProvider | undefined {
  const rows = provider.models ?? [];
  const overrides = provider.modelOverrides ?? {};
  const references = new Map<ModelDefinition, GatewaySlot>();
  // Values are needed only to group equal inline credentials in this read.
  // Persisted identity uses the source and, for collisions, model membership.
  const groups = new Map<string, AuthGroup>();
  const urls = new Set<string>(),
    apis = new Set<string>();
  let local = false,
    external = false,
    wildcard = false,
    unsafe = false,
    ambiguous = false;

  // OMP can substitute an independent compaction URL after resolving the model.
  // Never copy such a URL into an approved gateway or silently send a local one to the target.
  // Mixed providers can only be granted direct access. A change to one of their
  // non-loopback endpoints must invalidate that grant too.
  const extraBoundaries = new Set<string>();
  let customCompaction = false;
  for (const entry of [provider, ...rows, ...Object.values(overrides)]) {
    const policy = entry.remoteCompaction;
    if (!policy) continue;
    for (const raw of [policy.endpoint, policy.v2Endpoint, policy.streamingEndpoint]) {
      if (!raw) continue;
      const endpoint = destination(raw);
      customCompaction = true;
      extraBoundaries.add(digest([endpoint?.url.origin, endpoint?.url.pathname]));
      unsafe ||= !endpoint || endpoint.sensitive;
      if (!endpoint?.local) continue;
      local = true;
      wildcard ||= endpoint.wildcard;
      urls.add(endpoint.sensitive ? endpoint.url.origin : endpoint.url.origin + endpoint.url.pathname);
    }
  }

  function add(row: ModelDefinition, id: string, model?: ModelDefinition, override?: ModelDefinition) {
    const layers = [provider, ...(model ? [model] : []), ...(override ? [override] : [])];
    const config = { ...provider, ...model, ...override };
    const api = config.api ?? "openai-completions";
    const endpoint = destination(config.baseUrl);
    apis.add(api);
    unsafe ||= endpoint?.sensitive === true;
    const headers = effectiveHeaders(...layers);
    ambiguous ||=
      !!config.transport ||
      (!!config.auth && !["apiKey", "none"].includes(config.auth)) ||
      Object.keys(headers).some(name => unsafeHeaders.test(name)) ||
      (!!config.authHeader && !!headers.authorization);
    const boundary = Object.entries(headers).map(([name, value]) => [name, sourceOf(value)]);
    const key = digest([
      endpoint?.url.origin,
      endpoint?.url.pathname,
      api,
      config.auth ?? "apiKey",
      !!config.authHeader,
      sourceOf(config.apiKey),
      boundary,
    ]);
    if (!endpoint?.local) {
      external = true;
      extraBoundaries.add(key);
      return;
    }
    local = true;
    wildcard ||= endpoint.wildcard;
    const { url } = endpoint;
    urls.add(endpoint.sensitive ? url.origin : url.origin + url.pathname);
    const values = digest([config.apiKey, headers]);
    const group: AuthGroup = groups.get(key) ?? new Map();
    groups.set(key, group);
    let identity = group.get(values);
    if (!identity) {
      const { apiKey, auth, authHeader } = config;
      const slot = {
        url,
        api,
        key,
        auth: { headers, ...(apiKey && { apiKey }), ...(auth && { auth }), ...(authHeader && { authHeader }) },
      };
      identity = { slot, members: new Set<string>() };
      group.set(values, identity);
    }
    identity.members.add(id);
    references.set(row, identity.slot);
  }

  if (provider.baseUrl || provider.discovery || !rows.length) add(provider, "");
  const byId = new Map(rows.map(row => [row.id, row]));
  // Examine the declared model too. An override must not hide its original loopback address.
  for (const model of rows) add(model, model.id ?? "", model);
  for (const [id, override] of Object.entries(overrides)) add(override, id, byId.get(id), override);
  if (!local) return;
  const slots: GatewaySlot[] = [];
  for (const [boundary, group] of groups)
    for (const { slot, members } of group.values()) {
      if (group.size > 1) slot.key = digest([boundary, [...members].sort()]);
      slots.push(slot);
    }
  let restriction: GatewayRestriction | undefined;
  if (disabled) restriction = "source-disabled";
  else if (unsafe) restriction = "unsafe-url";
  else if (wildcard) restriction = "wildcard";
  else if (customCompaction) restriction = "custom-compaction";
  else if (external) restriction = "mixed";
  else if (ambiguous) restriction = "credentials";
  else if (
    [...apis].some(api => !supported.has(api)) ||
    (provider.discovery && provider.discovery.type !== "openai-models-list")
  )
    restriction = "protocol";
  const endpointDigest = digest([slots.map(slot => slot.key).sort(), restriction, [...extraBoundaries].sort()]);
  return {
    providerId,
    endpointDigest,
    destinations: [...urls].sort(),
    apis: [...apis].sort(),
    ...(restriction && { restriction }),
    canUseTarget: !unsafe && !disabled && !wildcard,
    slots,
    project(owner) {
      const hosts = new Map<string, GatewaySlot>();
      const slug =
        providerId
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, "-")
          .replace(/^-|-$/gu, "")
          .slice(0, 26) || "model";
      const address = (row: ModelDefinition): string => {
        const slot = references.get(row) ?? slots[0]!;
        const scope = digest([owner, providerId, endpointDigest, slot.key]).slice(0, 32);
        const host = slug + "-" + scope + ".gateway.omp.invalid";
        hosts.set(host, slot);
        return "http://" + host + (slot.url.pathname === "/" ? "" : slot.url.pathname);
      };
      const projectModel = (model: ModelDefinition) => ({
        ...clean(model),
        baseUrl: address(model),
        preferWebsockets: false,
      });
      const definition = { ...clean(provider), baseUrl: address(provider), auth: "none" };
      if (provider.models) definition.models = rows.map(projectModel);
      if (provider.modelOverrides)
        definition.modelOverrides = Object.fromEntries(
          Object.entries(overrides).map(([id, model]) => [id, projectModel(model)]),
        );
      return { definition, hosts };
    },
  };
}

export function gatewayCatalog(source: ModelSource): GatewayProvider[] {
  const disabled = new Set(source.settings.disabledProviders as string[] | undefined);
  return Object.entries(source.models.providers).flatMap(
    ([id, provider]) => inspect(id, provider, disabled.has(id)) ?? [],
  );
}
