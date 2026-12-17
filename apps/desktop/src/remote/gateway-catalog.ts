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
  const sensitive = !!(url.username || url.password || url.search || url.hash) ||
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
  for (const layer of layers) for (const [name, value] of Object.entries(layer.headers ?? {}))
    headers.set(name.toLowerCase(), value);
  return Object.fromEntries([...headers].sort(([a], [b]) => a.localeCompare(b, "en")));
}

const supported = new Set(["openai-completions", "openai-responses"]);
const unsafeHeaders = /^(?:host|connection|content-length|transfer-encoding|upgrade|proxy-authorization|proxy-connection)$/iu;

/** Group by effective destination and credential source, never by a remote-provided URL. */
function inspect(providerId: string, provider: ProviderDefinition, disabled: boolean): GatewayProvider | undefined {
  const rows = provider.models ?? [];
  const overrides = provider.modelOverrides ?? {};
  const references = new Map<ModelDefinition, GatewaySlot>();
  const slots = new Map<string, GatewaySlot>();
  const urls = new Set<string>(), apis = new Set<string>();
  let local = false, external = false, wildcard = false, unsafe = false, ambiguous = false;

  function add(row: ModelDefinition, model?: ModelDefinition, override?: ModelDefinition) {
    const layers = [provider, ...(model ? [model] : []), ...(override ? [override] : [])];
    const config = Object.assign({}, ...layers) as ModelDefinition;
    const api = config.api ?? "openai-completions";
    const endpoint = destination(config.baseUrl);
    apis.add(api);
    if (!endpoint?.local) { external = true; return; }
    local = true;
    wildcard ||= endpoint.wildcard;
    unsafe ||= endpoint.sensitive;
    const { url } = endpoint;
    urls.add(endpoint.sensitive ? url.origin : url.origin + url.pathname);
    const headers = effectiveHeaders(...layers);
    ambiguous ||= !!config.transport || (!!config.auth && !["apiKey", "none"].includes(config.auth))
      || Object.keys(headers).some(name => unsafeHeaders.test(name)) || (!!config.authHeader && !!headers.authorization);
    const boundary = Object.entries(headers).map(([name, value]) => [name, sourceOf(value)]);
    // A literal's value rotates without changing consent. Distinct per-model literals
    // still need separate slots, even if the destination and header names coincide.
    const separate = [model, override].some(layer => layer && (
      (layer.apiKey && sourceOf(layer.apiKey) === "literal" && layer.apiKey !== provider.apiKey) ||
      Object.entries(layer.headers ?? {}).some(([name, value]) =>
        sourceOf(value) === "literal" && value !== effectiveHeaders(provider)[name.toLowerCase()])));
    const key = digest([url.origin, url.pathname, api, config.auth ?? "apiKey", !!config.authHeader,
      sourceOf(config.apiKey), boundary, separate ? model?.id ?? Object.keys(overrides).find(id => overrides[id] === override) : null]);
    let slot = slots.get(key);
    if (!slot) {
      const { apiKey, auth, authHeader } = config;
      slot = { url, api, key, auth: { headers, ...(apiKey && { apiKey }), ...(auth && { auth }), ...(authHeader && { authHeader }) } };
      slots.set(key, slot);
    }
    references.set(row, slot);
  }

  if (provider.baseUrl || provider.discovery || !rows.length) add(provider);
  for (const model of rows) add(model, model, model.id ? overrides[model.id] : undefined);
  for (const [id, override] of Object.entries(overrides)) add(override, rows.find(model => model.id === id), override);
  if (!local) return;
  const restriction = disabled ? "source-disabled" : unsafe ? "unsafe-url" : wildcard ? "wildcard" :
    external ? "mixed" : ambiguous ? "credentials" :
    [...apis].some(api => !supported.has(api)) || (provider.discovery && provider.discovery.type !== "openai-models-list")
      ? "protocol" : undefined;
  const endpointDigest = digest([[...slots.keys()].sort(), restriction]);
  return {
    providerId, endpointDigest, destinations: [...urls].sort(), apis: [...apis].sort(),
    ...(restriction && { restriction }), canUseTarget: !unsafe && !disabled && !wildcard,
    slots: [...slots.values()],
    project(owner) {
      const hosts = new Map<string, GatewaySlot>();
      const slug = providerId.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 26) || "model";
      const address = (row: ModelDefinition): string => {
        const slot = references.get(row) ?? slots.values().next().value!;
        const scope = digest([owner, providerId, endpointDigest, slot.key]).slice(0, 32);
        const host = slug + "-" + scope + ".gateway.omp.invalid";
        hosts.set(host, slot);
        return "http://" + host + (slot.url.pathname === "/" ? "" : slot.url.pathname);
      };
      const projectModel = (model: ModelDefinition) => ({
        ...clean(model), baseUrl: address(model), preferWebsockets: false,
      });
      const definition = { ...clean(provider), baseUrl: address(provider), auth: "none" };
      if (provider.models) definition.models = rows.map(projectModel);
      if (provider.modelOverrides) definition.modelOverrides = Object.fromEntries(
        Object.entries(overrides).map(([id, model]) => [id, projectModel(model)]));
      return { definition, hosts };
    },
  };
}

export function gatewayCatalog(source: ModelSource): GatewayProvider[] {
  const disabled = new Set(source.settings.disabledProviders as string[] | undefined);
  return Object.entries(source.models.providers).flatMap(([id, provider]) => inspect(id, provider, disabled.has(id)) ?? []);
}
