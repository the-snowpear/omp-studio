import { MODEL_COMPAT_BOOLEAN_KEYS, MODEL_COMPAT_TEXT_KEYS, type ModelRequestOptions } from "./model-request-options.js";
import { modelInputModalities, modelParameterValues } from "./model-adaptation.js";
import type { ModelProviderModelInput, ModelProviderUpsertInput } from "./operations.js";
/**
 * Provider editor draft → `models.yml` node mapping.
 *
 * This is the single source of truth for "what node does this form produce".
 * The renderer and Host both call `providerUpsertYamlNode`; the parity test
 * `provider-yaml-draft-parity.test.ts` checks the editor-to-save translation.
 *
 * Two deliberate properties:
 * - Unknown keys already present on the node survive. The mapping only takes
 *   over the fields the form owns; anything a newer OMP wrote stays untouched.
 * - A secret the form does not carry is never invented. The generated document
 *   redacts a stored key to `"********"`, and
 *   the editor leaves its field empty in that case, so the placeholder — and
 *   after the Host's `restoreRedactedApiKeys`, the real credential — survives.
 */

import { modelThinkingYamlNode } from "./model-thinking.js";
import type {
  ModelAuthType,
  ModelCatalogEntry,
  ModelCostMeta,
  ModelOverridePatch,
  ModelProviderRemoteCompaction,
} from "./read-models.js";
import { isModelEnvConfigName } from "./read-models.js";

/** OMP's wire names for the same provider API. Mirrors the Host alias table. */
const API_ALIASES: Record<string, string> = {
  "openai-codex": "openai-codex-responses",
  "azure-responses": "azure-openai-responses",
  "bedrock-converse": "bedrock-converse-stream",
  "google-generative": "google-generative-ai",
  "gemini-cli": "google-gemini-cli",
};

export type YamlNode = { [key: string]: unknown };

/** OMP catalog endpoint-type identifiers, independent of discovery protocols. */
export const PROVIDER_ENGINE_TYPES = [
  "vllm", "sglang", "tensorrt-llm", "dynamo", "lmdeploy", "mlx-lm", "mistral.rs", "tabbyapi",
  "koboldcpp", "localai", "xinference", "llama.cpp", "lm-studio", "ollama", "litellm", "openrouter",
] as const;

/** Update one top-level provider icon while preserving every other entry. */
export function providerIconYamlMap(previous: YamlNode | undefined, id: string, icon: string | null): YamlNode {
  const next = { ...previous };
  const value = icon?.trim();
  if (!value) {
    delete next[id];
    return next;
  }
  return { ...next, [id]: value };
}

/** The subset of the provider editor draft the YAML node is derived from. */
export interface ProviderYamlDraft {
  id: string;
  name: string;
  website: string;
  note: string;
  api: string;
  type?: string;
  icon?: string;
  endpointUrl: string;
  local: boolean;
  authType: string;
  apiKey: string;
  envName: string;
  command: string;
  discoveryType: string;
  advertisedReasoning?: boolean;
  discoveryTimeoutMs?: number | undefined;
  headersText: string;
  disableStrictTools: boolean;
  transport: "" | "pi-native";
  remoteCompactionEnabled: boolean;
  remoteCompactionEndpoint: string;
  remoteCompactionModel: string;
  models: ReadonlyArray<ModelCatalogEntry>;
  modelOverrides: Readonly<Record<string, ModelOverridePatch>>;
}

export function mapApiAlias(api: string | undefined): string {
  if (!api) return "openai-completions";
  return API_ALIASES[api] ?? api;
}

/** An explicit engine defaults the provider to chat completions in OMP. */
export function providerDraftApi(draft: Pick<ProviderYamlDraft, "api" | "type">): string {
  return draft.api || (draft.type ? "openai-completions" : "");
}

/** The provider's node already in `models.yml`, or `undefined` for a new one. */
export function nestedProviderYamlNode(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined;
}

export function envNameForProviderId(id: string): string {
  return `${id.replace(/-/g, "_").toUpperCase()}_API_KEY`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nestedNode(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined;
}

function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx < 1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key && value) out[key] = value;
  }
  return out;
}

function costNode(cost: ModelCostMeta | undefined, complete: boolean): Record<string, unknown> | undefined {
  if (!cost) return undefined;
  if (cost.input === undefined && cost.output === undefined && cost.cacheRead === undefined && cost.cacheWrite === undefined) {
    return undefined;
  }
  if (complete) {
    return {
      input: cost.input ?? 0,
      output: cost.output ?? 0,
      cacheRead: cost.cacheRead ?? 0,
      cacheWrite: cost.cacheWrite ?? 0,
    };
  }
  return {
    ...(cost.input === undefined ? {} : { input: cost.input }),
    ...(cost.output === undefined ? {} : { output: cost.output }),
    ...(cost.cacheRead === undefined ? {} : { cacheRead: cost.cacheRead }),
    ...(cost.cacheWrite === undefined ? {} : { cacheWrite: cost.cacheWrite }),
  };
}

function remoteCompactionNode(rc: ModelProviderRemoteCompaction | undefined): Record<string, unknown> | undefined {
  if (!rc) return undefined;
  const row: Record<string, unknown> = {};
  if (rc.enabled !== undefined) row.enabled = rc.enabled;
  if (rc.endpoint) row.endpoint = rc.endpoint;
  if (rc.model) row.model = rc.model;
  return Object.keys(row).length > 0 ? row : undefined;
}

/** One `models:` row. Only `custom` rows are written, matching the save path. */
function modelCompatNode(model: ModelRequestOptions, previous: unknown): Record<string, unknown> {
  const compat = { ...nestedNode(previous) };
  for (const key of [...MODEL_COMPAT_BOOLEAN_KEYS, ...MODEL_COMPAT_TEXT_KEYS]) {
    if (model[key] === undefined) delete compat[key];
    else compat[key] = model[key];
  }
  if (model.extraBody !== undefined) {
    if (model.extraBody && typeof model.extraBody === "object" && !Array.isArray(model.extraBody) && Object.keys(model.extraBody).length === 0) delete compat.extraBody;
    else compat.extraBody = model.extraBody;
  }
  return compat;
}

export function providerModelYamlNode(model: ModelCatalogEntry | ModelProviderModelInput, previous: Record<string, unknown> | undefined): Record<string, unknown> {
  const row: Record<string, unknown> = { ...previous, id: model.id };
  for (const key of ["name", "kind", "webSearch", "api", "baseUrl", "contextWindow", "maxContextWindow", "maxTokens", "reasoning", "input", "supportsTools", "cost", "omitMaxOutputTokens", "preferWebsockets", "premiumMultiplier", "imageCountBudget", "headers", "contextPromotionTarget", "compactionModel", "remoteCompaction", "snapcompactShape", "thinking"]) delete row[key];
  const parameters = modelParameterValues(model);
  const compat = modelCompatNode(model, previous?.compat);
  if (Object.keys(compat).length) row.compat = compat; else delete row.compat;
  delete row.voice;
  delete row.speechFormats;
  if (model.sideTurnCache !== undefined) row.sideTurnCache = model.sideTurnCache;
  else delete row.sideTurnCache;
  if (model.voice !== undefined) row.voice = model.voice;
  if (model.speechFormats !== undefined) row.speechFormats = [...model.speechFormats];
  if (model.preferWebsockets !== undefined) row.preferWebsockets = model.preferWebsockets;
  if (model.name) row.name = model.name;
  if (model.kind) row.kind = model.kind;
  if (model.webSearch) row.webSearch = model.webSearch;
  if (model.api) row.api = mapApiAlias(model.api);
  if (model.baseUrl) row.baseUrl = model.baseUrl;
  if (parameters.contextWindow !== undefined) row.contextWindow = parameters.contextWindow;
  if (parameters.maxContextWindow !== undefined) row.maxContextWindow = parameters.maxContextWindow;
  if (parameters.maxTokens !== undefined) row.maxTokens = parameters.maxTokens;
  if (parameters.reasoning !== undefined) row.reasoning = parameters.reasoning;
  const image = model.image ?? parameters.image ?? false;
  const audio = model.audio ?? parameters.audio ?? false;
  if (image || audio || Array.isArray(previous?.input)) row.input = modelInputModalities({ image, audio });
  const effectiveTools = model.tools !== undefined ? model.tools : parameters.tools;
  if (effectiveTools === false) row.supportsTools = false;
  const cost = costNode(model.cost ?? parameters.cost, true);
  if (cost) row.cost = cost;
  if (model.omitMaxOutputTokens) row.omitMaxOutputTokens = true;
  if (model.premiumMultiplier !== undefined) row.premiumMultiplier = model.premiumMultiplier;
  if (model.imageCountBudget !== undefined) row.imageCountBudget = model.imageCountBudget;
  if (model.headers && Object.keys(model.headers).length > 0) row.headers = { ...model.headers };
  if (model.contextPromotionTarget) row.contextPromotionTarget = model.contextPromotionTarget;
  if (model.snapcompactShape) row.snapcompactShape = { ...model.snapcompactShape };
  if (model.compactionModel) row.compactionModel = model.compactionModel;
  const rc = remoteCompactionNode(model.remoteCompaction);
  if (rc) row.remoteCompaction = rc;
  const thinking = modelThinkingYamlNode(parameters.thinkingConfig, model.thinking, nestedNode(previous?.thinking));
  if (thinking) row.thinking = thinking;
  return row;
}

/** One `modelOverrides:` row, sparse like the Host writer. */
export function providerOverrideYamlNode(override: ModelOverridePatch, previous: Record<string, unknown> | undefined): Record<string, unknown> {
  const row: Record<string, unknown> = { ...previous };
  for (const key of ["name", "kind", "api", "contextWindow", "maxContextWindow", "maxTokens", "reasoning", "thinking", "supportsTools", "input", "cost", "omitMaxOutputTokens", "preferWebsockets", "premiumMultiplier", "imageCountBudget", "headers", "contextPromotionTarget", "compactionModel", "remoteCompaction", "snapcompactShape"]) delete row[key];
  const compat = modelCompatNode(override, previous?.compat);
  if (Object.keys(compat).length) row.compat = compat; else delete row.compat;
  delete row.voice;
  delete row.speechFormats;
  if (override.sideTurnCache !== undefined) row.sideTurnCache = override.sideTurnCache;
  else delete row.sideTurnCache;
  if (override.voice !== undefined) row.voice = override.voice;
  if (override.speechFormats !== undefined) row.speechFormats = [...override.speechFormats];
  if (override.preferWebsockets !== undefined) row.preferWebsockets = override.preferWebsockets;
  if (override.name !== undefined) row.name = override.name;
  // Purpose and wire API: a gateway's discovered image model is chat until an
  // override says `kind: image` or moves it onto a runner API.
  if (override.kind) row.kind = override.kind;
  if (override.api) row.api = mapApiAlias(override.api);
  if (override.contextWindow !== undefined) row.contextWindow = override.contextWindow;
  if (override.maxContextWindow !== undefined) row.maxContextWindow = override.maxContextWindow;
  if (override.maxTokens !== undefined) row.maxTokens = override.maxTokens;
  if (override.reasoning !== undefined) row.reasoning = override.reasoning;
  if (override.tools !== undefined) row.supportsTools = override.tools;
  if (override.image !== undefined || override.audio !== undefined) row.input = modelInputModalities(override);
  const cost = costNode(override.cost, false);
  if (cost) row.cost = cost;
  if (override.omitMaxOutputTokens !== undefined) row.omitMaxOutputTokens = override.omitMaxOutputTokens;
  if (override.premiumMultiplier !== undefined) row.premiumMultiplier = override.premiumMultiplier;
  if (override.imageCountBudget !== undefined) row.imageCountBudget = override.imageCountBudget;
  if (override.headers && Object.keys(override.headers).length > 0) row.headers = { ...override.headers };
  if (override.contextPromotionTarget) row.contextPromotionTarget = override.contextPromotionTarget;
  if (override.snapcompactShape) row.snapcompactShape = { ...override.snapcompactShape };
  if (override.compactionModel) row.compactionModel = override.compactionModel;
  const rc = remoteCompactionNode(override.remoteCompaction);
  if (rc) row.remoteCompaction = rc;
  const thinking = modelThinkingYamlNode(override.thinkingConfig, override.thinking, nestedNode(previous?.thinking));
  if (thinking) row.thinking = thinking;
  return row;
}

/** Shared provider mutation used by the editor preview and the Host save path. */
export function providerUpsertYamlNode(
  input: ModelProviderUpsertInput,
  previous: Record<string, unknown> | undefined,
  options: { storedAuth?: ModelAuthType | string | undefined; isEnvConfigName?: (value: string) => boolean } = {},
): YamlNode {
  const { storedAuth, isEnvConfigName = isModelEnvConfigName } = options;
  const next: Record<string, unknown> = { ...(previous ?? {}) };
  if (input.name) next.name = input.name;
  if (input.website !== undefined) {
    if (input.website) next.website = input.website;
    else delete next.website;
  }
  if (input.note !== undefined) {
    if (input.note) next.note = input.note;
    else delete next.note;
  }
  if (input.endpointUrl !== undefined) {
    if (input.endpointUrl) next.baseUrl = input.endpointUrl;
    else delete next.baseUrl;
  }
  // OMP's provider-level `api` is chat-only; image, speech and other runner
  // APIs live on each model. An empty value writes no provider protocol.
  if (input.api) next.api = mapApiAlias(input.api);
  else delete next.api;
  if (input.type !== undefined) {
    const type = input.type?.trim();
    if (type) next.type = type;
    else delete next.type;
  }
  delete next.enabled;
  if (typeof input.local === "boolean") {
    if (input.local) next.local = true;
    else delete next.local;
  }
  if (input.discovery) {
    next.discovery = {
      ...(nestedNode(next.discovery) ?? {}),
      type: input.discovery.type,
      ...(input.discovery.advertisedReasoning === undefined ? {} : { advertisedReasoning: input.discovery.advertisedReasoning }),
      ...(input.discovery.timeoutMs === undefined ? {} : { timeoutMs: input.discovery.timeoutMs }),
    };
  } else if (input.discovery === null) {
    delete next.discovery;
  }
  // A `!command` credential is only valid while the provider's auth type is
  // `command`. When the type switches away without carrying a new credential,
  // drop the stale command so authFromYaml doesn't re-read it as a `command`
  // credential under another auth mode.
  const prevApiKey = typeof next.apiKey === "string" ? next.apiKey : undefined;
  const redacted = prevApiKey !== undefined && /^\*{6,}$/.test(prevApiKey);
  const prevWasCommand = prevApiKey !== undefined && (prevApiKey.startsWith("!") || (redacted && storedAuth === "command"));
  const prevWasEnv = prevApiKey !== undefined && !prevWasCommand && (isEnvConfigName(prevApiKey) || (redacted && storedAuth === "env"));
  if (input.auth.type === "none") {
    next.auth = "none";
    delete next.apiKey;
  } else if (input.auth.type === "oauth") {
    next.auth = "oauth";
    // A leftover bearer/env-name would win over OAuth in OMP resolution.
    delete next.apiKey;
  } else if (input.auth.type === "command") {
    if (input.auth.command) {
      next.apiKey = input.auth.command.startsWith("!") ? input.auth.command : `!${input.auth.command}`;
    } else if (!prevWasCommand) {
      delete next.apiKey;
    }
    delete next.auth;
  } else if (input.auth.type === "api-key") {
    if (input.auth.clearSecret) delete next.apiKey;
    else if (input.auth.apiKey) next.apiKey = input.auth.apiKey;
    else if (prevWasCommand || prevWasEnv) delete next.apiKey;
    delete next.auth;
  } else if (input.auth.type === "env") {
    const name = input.auth.envName?.trim();
    next.apiKey = name && isEnvConfigName(name) ? name : envNameForProviderId(input.id);
    delete next.auth;
  }
  if (input.headers !== undefined) {
    if (Object.keys(input.headers).length > 0) next.headers = { ...input.headers };
    else delete next.headers;
  }
  if (input.disableStrictTools !== undefined) {
    if (input.disableStrictTools) next.disableStrictTools = true;
    else delete next.disableStrictTools;
  }
  if (input.transport !== undefined) {
    if (input.transport === "pi-native") next.transport = "pi-native";
    else delete next.transport;
  }
  if (input.remoteCompaction !== undefined) {
    if (input.remoteCompaction === null) {
      delete next.remoteCompaction;
    } else {
      const rc: Record<string, unknown> = {};
      if (input.remoteCompaction.enabled !== undefined) rc.enabled = input.remoteCompaction.enabled;
      if (input.remoteCompaction.endpoint) rc.endpoint = input.remoteCompaction.endpoint;
      if (input.remoteCompaction.model) rc.model = input.remoteCompaction.model;
      if (Object.keys(rc).length > 0) next.remoteCompaction = rc;
      else delete next.remoteCompaction;
    }
  }
  if (input.models) {
    const prevModelsList = Array.isArray(previous?.models) ? previous.models : undefined;
    next.models = input.models.map((model) => {
      const prevModel = prevModelsList?.find((item): item is Record<string, unknown> => nestedNode(item)?.id === model.id);
      return providerModelYamlNode(model, prevModel);
    });
  }
  if (input.modelOverrides !== undefined) {
    if (input.modelOverrides === null || Object.keys(input.modelOverrides).length === 0) {
      delete next.modelOverrides;
    } else {
      const mapped: Record<string, unknown> = {};
      const prevOverrides = nestedNode(previous?.modelOverrides);
      for (const [modelId, override] of Object.entries(input.modelOverrides)) {
        const prevOverride = nestedNode(prevOverrides?.[modelId]);
        const row = providerOverrideYamlNode(override, prevOverride);
        if (Object.keys(row).length) mapped[modelId] = row;
      }
      if (Object.keys(mapped).length > 0) next.modelOverrides = mapped;
      else delete next.modelOverrides;
    }
  }
  return next;
}


/** Complete editor draft, including explicit clears, translated into the shared save shape. */
export function draftProviderYamlNode(
  draft: ProviderYamlDraft,
  previous: Record<string, unknown> | undefined,
  storedAuth?: ModelAuthType | string,
): YamlNode {
  return providerUpsertYamlNode({
    id: draft.id.trim(),
    name: draft.name.trim(),
    website: draft.website,
    note: draft.note,
    api: draft.api,
    ...(draft.type === undefined ? {} : { type: draft.type }),
    endpointUrl: draft.endpointUrl,
    local: draft.local,
    auth: {
      type: draft.authType as ModelAuthType,
      apiKey: draft.apiKey.trim(),
      envName: draft.envName.trim(),
      command: draft.command.trim(),
    },
    discovery: draft.discoveryType.trim() ? {
      type: draft.discoveryType.trim(),
      ...(draft.discoveryTimeoutMs === undefined ? {} : { timeoutMs: draft.discoveryTimeoutMs }),
      ...(draft.advertisedReasoning === undefined ? {} : { advertisedReasoning: draft.advertisedReasoning }),
    } : null,
    headers: parseHeaderLines(draft.headersText),
    disableStrictTools: draft.disableStrictTools,
    transport: draft.transport || null,
    remoteCompaction: draft.remoteCompactionEnabled || draft.remoteCompactionEndpoint.trim() || draft.remoteCompactionModel.trim()
      ? {
          ...(draft.remoteCompactionEnabled ? { enabled: true } : {}),
          ...(draft.remoteCompactionEndpoint.trim() ? { endpoint: draft.remoteCompactionEndpoint.trim() } : {}),
          ...(draft.remoteCompactionModel.trim() ? { model: draft.remoteCompactionModel.trim() } : {}),
        }
      : null,
    models: draft.models.filter(model => model.source === "custom"),
    modelOverrides: draft.modelOverrides,
  }, previous, { storedAuth });
}
