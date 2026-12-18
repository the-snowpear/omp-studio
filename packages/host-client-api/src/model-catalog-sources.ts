import { createHash } from "node:crypto";
import {
  MODEL_CONFIG_THINKING_EFFORTS,
  MODEL_PARAMETER_FIELDS,
  parseModelThinkingConfig,
  type ModelAdaptationCandidate,
  type ModelCatalogDocument,
  type ModelConfigThinkingEffort,
  type ModelCostMeta,
  type ModelParameterValues,
  type ModelThinkingConfig,
} from "@omp-studio/client-contract";

/** Models.dev, OpenRouter and compatible probes share the same input representations. */
export function reportedModelInputs(...candidates: unknown[]): Pick<ModelParameterValues, "image" | "audio"> {
  for (const value of candidates) {
    const input = Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string").join("+")
      : typeof value === "string" ? value.split("->")[0] : undefined;
    if (input) {
      const types = input.toLowerCase();
      return { image: types.includes("image"), audio: types.includes("audio") };
    }
  }
  return {};
}

export const STUDIO_CATALOG_GITHUB_URL = "https://raw.githubusercontent.com/the-snowpear/omp-studio/main/catalog/model-catalog-v1.json";
export const STUDIO_CATALOG_CDN_URL = "https://cdn.jsdelivr.net/gh/the-snowpear/omp-studio@main/catalog/model-catalog-v1.json";
export const MODELS_DEV_CATALOG_URL = "https://models.dev/api.json";
export const OPENROUTER_CATALOG_URL = "https://openrouter.ai/api/v1/models";

export type CatalogSourceKind = "models-dev" | "openrouter" | "studio";

export interface CatalogSourceDescriptor {
  readonly id: string;
  readonly kind: CatalogSourceKind;
  readonly url: string;
}

/**
 * Ordered remote fallback chain: fast live registries first, then CDN mirror
 * and raw GitHub copy of Studio's prebuilt catalog. If one source fails or
 * times out, the next source in the chain is tried automatically.
 */
export const DEFAULT_CATALOG_SOURCE_CHAIN: readonly CatalogSourceDescriptor[] = [
  { id: "models-dev", kind: "models-dev", url: MODELS_DEV_CATALOG_URL },
  { id: "openrouter", kind: "openrouter", url: OPENROUTER_CATALOG_URL },
  { id: "studio-cdn", kind: "studio", url: STUDIO_CATALOG_CDN_URL },
  { id: "studio-github", kind: "studio", url: STUDIO_CATALOG_GITHUB_URL },
];

export interface CatalogSourceAttempt {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

const VALID_EFFORTS = new Set<string>(MODEL_CONFIG_THINKING_EFFORTS);
const OPENROUTER_VARIANT_SUFFIX = /:(batch|tee|free|exacto|extended|nitro|floor|online|thinking)$/i;

const MODELS_DEV_PROVIDER_APIS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["anthropic-messages"],
  openai: ["openai-responses", "openai-completions"],
  azure: ["azure-openai-responses", "openai-completions"],
  google: ["google-generative-ai"],
  "google-vertex": ["google-generative-ai"],
  "google-vertex-anthropic": ["anthropic-messages"],
  "amazon-bedrock": ["bedrock-converse-stream"],
  openrouter: ["openrouter"],
  deepseek: ["openai-completions"],
  xai: ["openai-completions"],
  zhipuai: ["openai-completions"],
  "zhipuai-coding-plan": ["openai-completions"],
  zai: ["openai-completions"],
  "zai-coding-plan": ["openai-completions"],
  moonshotai: ["openai-completions"],
  "moonshotai-cn": ["openai-completions"],
  alibaba: ["openai-completions"],
  "alibaba-cn": ["openai-completions"],
  minimax: ["openai-completions"],
  "minimax-cn": ["openai-completions"],
  groq: ["openai-completions"],
  togetherai: ["openai-completions"],
  "fireworks-ai": ["openai-completions"],
  cerebras: ["openai-completions"],
  deepinfra: ["openai-completions"],
  nvidia: ["openai-completions"],
  perplexity: ["openai-completions"],
  mistral: ["openai-completions"],
  siliconflow: ["openai-completions"],
  "siliconflow-cn": ["openai-completions"],
  "novita-ai": ["openai-completions"],
  zenmux: ["openai-completions"],
  huggingface: ["openai-completions"],
  "github-copilot": ["openai-completions"],
  vercel: ["openai-completions"],
};

const MODELS_DEV_SDK_APIS: Readonly<Record<string, readonly string[]>> = {
  "@ai-sdk/anthropic": ["anthropic-messages"],
  "@ai-sdk/openai": ["openai-responses", "openai-completions"],
  "@ai-sdk/azure": ["azure-openai-responses", "openai-completions"],
  "@ai-sdk/google": ["google-generative-ai"],
  "@ai-sdk/google-vertex": ["google-generative-ai"],
  "@ai-sdk/amazon-bedrock": ["bedrock-converse-stream"],
  "@openrouter/ai-sdk-provider": ["openrouter"],
  "@ai-sdk/openai-compatible": ["openai-completions"],
  "@ai-sdk/deepseek": ["openai-completions"],
  "@ai-sdk/xai": ["openai-completions"],
  "@ai-sdk/groq": ["openai-completions"],
  "@ai-sdk/mistral": ["openai-completions"],
  "@ai-sdk/perplexity": ["openai-completions"],
  "@ai-sdk/togetherai": ["openai-completions"],
  "@ai-sdk/fireworks": ["openai-completions"],
  "@ai-sdk/cerebras": ["openai-completions"],
  "@ai-sdk/deepinfra": ["openai-completions"],
  "@ai-sdk/alibaba": ["openai-completions"],
  "@ai-sdk/baseten": ["openai-completions"],
};

const OPENROUTER_VENDOR_APIS: Readonly<Record<string, { readonly provider: string; readonly apis: readonly string[] }>> = {
  anthropic: { provider: "anthropic", apis: ["anthropic-messages"] },
  openai: { provider: "openai", apis: ["openai-responses", "openai-completions"] },
  google: { provider: "google", apis: ["google-generative-ai"] },
  deepseek: { provider: "deepseek", apis: ["openai-completions"] },
  qwen: { provider: "alibaba", apis: ["openai-completions"] },
  "z-ai": { provider: "zhipuai", apis: ["openai-completions"] },
  moonshotai: { provider: "moonshotai", apis: ["openai-completions"] },
  minimax: { provider: "minimax", apis: ["openai-completions"] },
  "x-ai": { provider: "xai", apis: ["openai-completions"] },
  mistralai: { provider: "mistral", apis: ["openai-completions"] },
  "meta-llama": { provider: "meta", apis: ["openai-completions"] },
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function nonNegativeCost(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num * 1_000_000) / 1_000_000;
}

function perTokenToPerMillion(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num * 1_000_000 * 1_000_000) / 1_000_000;
}

function orderedEfforts(raw: readonly unknown[]): ModelConfigThinkingEffort[] {
  const allowed = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string") {
      const normalized = item.trim().toLowerCase();
      if (VALID_EFFORTS.has(normalized)) allowed.add(normalized);
    }
  }
  return MODEL_CONFIG_THINKING_EFFORTS.filter(level => allowed.has(level));
}

/**
 * OpenRouter fills `top_provider.max_completion_tokens` with `floor(context * 0.9)`
 * when an upstream provider does not declare a real output cap (e.g. 943718 for 1M,
 * 450000 for 500k, 235929 for 256k). Writing that synthetic cap into a direct API
 * provider can trigger 400 errors, so we ignore it.
 */
export function isOpenRouterPlaceholderMaxTokens(maxTokens: number, contextWindow: number | undefined): boolean {
  if (!contextWindow || contextWindow < 200_000) return false;
  const ninetyPercent = contextWindow * 0.9;
  return Math.abs(maxTokens - ninetyPercent) <= 2;
}

/** Parse OpenRouter per-token pricing strings into $/M tokens. */
export function parseOpenRouterPricing(value: unknown): ModelCostMeta | undefined {
  const pricing = asRecord(value);
  if (!pricing) return undefined;
  const input = perTokenToPerMillion(pricing.prompt);
  const output = perTokenToPerMillion(pricing.completion);
  const cacheRead = perTokenToPerMillion(pricing.input_cache_read);
  const cacheWrite = perTokenToPerMillion(pricing.input_cache_write);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  return {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  };
}

function thinkingModeForApi(api: string, options: { hasEfforts: boolean; hasBudget: boolean; efforts: readonly ModelConfigThinkingEffort[] }): ModelThinkingConfig["mode"] {
  if (api === "anthropic-messages") {
    if (options.hasEfforts && options.hasBudget) return "anthropic-budget-effort";
    if (options.hasEfforts) return "anthropic-adaptive";
    if (options.hasBudget) return "budget";
    return "anthropic-adaptive";
  }
  if (api === "google-generative-ai" || api === "google-vertex") {
    if (options.hasEfforts) return "google-level";
    if (options.hasBudget) return "budget";
    return "google-level";
  }
  if (!options.hasEfforts && options.hasBudget) return "budget";
  return "effort";
}

/**
 * Parse OpenRouter's structured `reasoning` object (and `supported_parameters`)
 * into Studio's `reasoning` flag + `thinkingConfig`. Reused by both live
 * provider probing and external catalog sync.
 */
export function parseOpenRouterReasoning(
  row: Record<string, unknown>,
  api = "openrouter",
): { reasoning?: boolean; thinkingConfig?: ModelThinkingConfig } {
  const reasoningObj = asRecord(row.reasoning);
  const supportedParams = Array.isArray(row.supported_parameters)
    ? row.supported_parameters.filter((item): item is string => typeof item === "string").map(s => s.toLowerCase())
    : undefined;
  const paramSupportsReasoning = supportedParams
    ? supportedParams.includes("reasoning") || supportedParams.includes("include_reasoning") || supportedParams.includes("reasoning_effort")
    : undefined;

  if (!reasoningObj) {
    if (typeof row.reasoning === "boolean") return { reasoning: row.reasoning };
    return paramSupportsReasoning === undefined ? {} : { reasoning: paramSupportsReasoning };
  }

  const rawEfforts = Array.isArray(reasoningObj.supported_efforts) ? reasoningObj.supported_efforts : [];
  const efforts = orderedEfforts(rawEfforts);
  const includesNone = rawEfforts.some(item => typeof item === "string" && item.trim().toLowerCase() === "none");
  const supportsBudget = reasoningObj.supports_max_tokens === true;
  const mandatory = typeof reasoningObj.mandatory === "boolean" ? reasoningObj.mandatory : undefined;
  const rawDefault = typeof reasoningObj.default_effort === "string" ? reasoningObj.default_effort.trim().toLowerCase() : undefined;
  const defaultLevel = rawDefault && efforts.includes(rawDefault as ModelConfigThinkingEffort)
    ? (rawDefault as ModelConfigThinkingEffort)
    : undefined;

  if (efforts.length === 0 && !supportsBudget) {
    if (rawEfforts.length > 0 && includesNone) return { reasoning: false };
    const enabled = mandatory === true || reasoningObj.default_enabled === true || paramSupportsReasoning === true;
    return enabled ? { reasoning: true } : paramSupportsReasoning === false ? { reasoning: false } : {};
  }

  const mode = thinkingModeForApi(api, { hasEfforts: efforts.length > 0, hasBudget: supportsBudget, efforts });
  const finalEfforts = efforts.length > 0 ? efforts : (["low", "medium", "high"] as const);
  const requiresEffort = mandatory === true && !includesNone ? true : mandatory === false || includesNone ? false : undefined;
  const thinkingConfig = parseModelThinkingConfig({
    mode,
    efforts: finalEfforts,
    ...(defaultLevel ? { defaultLevel } : {}),
    ...(requiresEffort === undefined ? {} : { requiresEffort }),
  });

  return {
    reasoning: true,
    ...(thinkingConfig ? { thinkingConfig } : {}),
  };
}

function parseModelsDevCost(value: unknown): ModelCostMeta | undefined {
  const cost = asRecord(value);
  if (!cost) return undefined;
  const input = nonNegativeCost(cost.input);
  const output = nonNegativeCost(cost.output);
  const cacheRead = nonNegativeCost(cost.cache_read ?? cost.cacheRead);
  const cacheWrite = nonNegativeCost(cost.cache_write ?? cost.cacheWrite);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  return {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  };
}

function parseModelsDevThinking(row: Record<string, unknown>, api: string): ModelThinkingConfig | undefined {
  const options = Array.isArray(row.reasoning_options) ? row.reasoning_options.map(asRecord).filter((item): item is Record<string, unknown> => !!item) : [];
  if (options.length === 0) return undefined;
  const effortOpt = options.find(item => item.type === "effort");
  const budgetOpt = options.find(item => item.type === "budget_tokens");
  const efforts = effortOpt && Array.isArray(effortOpt.values) ? orderedEfforts(effortOpt.values) : [];
  const hasEfforts = efforts.length > 0;
  const hasBudget = Boolean(budgetOpt);
  if (!hasEfforts && !hasBudget) return undefined;
  const mode = thinkingModeForApi(api, { hasEfforts, hasBudget, efforts });
  const finalEfforts = hasEfforts ? efforts : (["low", "medium", "high"] as const);
  return parseModelThinkingConfig({ mode, efforts: finalEfforts });
}

/** Convert `https://models.dev/api.json` payload into Studio catalog candidates. */
export function convertModelsDevPayload(payload: unknown): ModelAdaptationCandidate[] {
  const root = asRecord(payload);
  if (!root) return [];
  const entries: ModelAdaptationCandidate[] = [];
  for (const [providerId, rawProvider] of Object.entries(root)) {
    const provider = asRecord(rawProvider);
    const models = asRecord(provider?.models);
    if (!provider || !models) continue;
    const npm = typeof provider.npm === "string" ? provider.npm : undefined;
    const apis = MODELS_DEV_PROVIDER_APIS[providerId] ?? (npm ? MODELS_DEV_SDK_APIS[npm] : undefined);
    if (!apis || apis.length === 0) continue;

    for (const [modelId, rawModel] of Object.entries(models)) {
      const model = asRecord(rawModel);
      if (!model) continue;
      const id = typeof model.id === "string" && model.id.trim() ? model.id.trim() : modelId;
      const name = typeof model.name === "string" && model.name.trim() ? model.name.trim() : id;
      const modalities = asRecord(model.modalities);
      const outputModalities = Array.isArray(modalities?.output) ? modalities.output : undefined;
      if (outputModalities && outputModalities.length > 0 && !outputModalities.includes("text")) continue;
      const inputs = reportedModelInputs(modalities?.input);
      const limit = asRecord(model.limit);
      const contextWindow = positiveInt(limit?.context);
      const maxTokens = positiveInt(limit?.output);
      const reasoning = typeof model.reasoning === "boolean" ? model.reasoning : undefined;
      const tools = typeof model.tool_call === "boolean" ? model.tool_call : undefined;
      const cost = parseModelsDevCost(model.cost);

      for (const api of apis) {
        const thinkingConfig = reasoning === false ? undefined : parseModelsDevThinking(model, api);
        const values: ModelParameterValues = {
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(maxTokens === undefined ? {} : { maxTokens }),
          ...(reasoning === undefined ? {} : { reasoning }),
          ...(thinkingConfig ? { thinkingConfig, reasoning: true } : {}),
          ...inputs,
          ...(tools === undefined ? {} : { tools }),
          ...(cost ? { cost } : {}),
        };
        if (Object.keys(values).length === 0) continue;
        entries.push({
          key: `${providerId}/${api}/${id}`,
          provider: providerId,
          id,
          name,
          api,
          values,
        });
      }
    }
  }
  return entries;
}

/** Convert `https://openrouter.ai/api/v1/models` payload into Studio catalog candidates. */
export function convertOpenRouterPayload(payload: unknown): ModelAdaptationCandidate[] {
  const root = asRecord(payload);
  const rows = Array.isArray(root?.data) ? root.data : Array.isArray(payload) ? payload : [];
  const entries: ModelAdaptationCandidate[] = [];

  for (const raw of rows) {
    const row = asRecord(raw);
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    if (!row || !id || OPENROUTER_VARIANT_SUFFIX.test(id)) continue;
    const arch = asRecord(row.architecture);
    const outputModalities = Array.isArray(arch?.output_modalities) ? arch.output_modalities : undefined;
    if (outputModalities && outputModalities.length > 0 && !outputModalities.includes("text")) continue;

    const topProvider = asRecord(row.top_provider);
    const contextWindow = positiveInt(row.context_length) ?? positiveInt(topProvider?.context_length);
    const rawMaxTokens = positiveInt(topProvider?.max_completion_tokens);
    const maxTokens = rawMaxTokens !== undefined && !isOpenRouterPlaceholderMaxTokens(rawMaxTokens, contextWindow)
      ? rawMaxTokens
      : undefined;

    const inputs = reportedModelInputs(arch?.input_modalities, arch?.modality);
    const supportedParams = Array.isArray(row.supported_parameters)
      ? row.supported_parameters.filter((item): item is string => typeof item === "string").map(s => s.toLowerCase())
      : undefined;
    const tools = supportedParams ? supportedParams.includes("tools") : undefined;
    const cost = parseOpenRouterPricing(row.pricing);
    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : id;

    const emit = (provider: string, api: string, modelId: string) => {
      const parsedReasoning = parseOpenRouterReasoning(row, api);
      const values: ModelParameterValues = {
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(maxTokens === undefined ? {} : { maxTokens }),
        ...(parsedReasoning.reasoning === undefined ? {} : { reasoning: parsedReasoning.reasoning }),
        ...(parsedReasoning.thinkingConfig ? { thinkingConfig: parsedReasoning.thinkingConfig, reasoning: true } : {}),
        ...inputs,
        ...(tools === undefined ? {} : { tools }),
        ...(cost ? { cost } : {}),
      };
      if (Object.keys(values).length === 0) return;
      entries.push({
        key: `${provider}/${api}/${modelId}`,
        provider,
        id: modelId,
        name,
        api,
        values,
      });
    };

    emit("openrouter", "openrouter", id);

    const slash = id.indexOf("/");
    if (slash > 0) {
      const vendor = id.slice(0, slash);
      const bareId = id.slice(slash + 1);
      const mapped = OPENROUTER_VENDOR_APIS[vendor];
      if (mapped && bareId) {
        for (const api of mapped.apis) emit(mapped.provider, api, bareId);
      }
    }
  }
  return entries;
}

function mergeMissingValues(base: ModelParameterValues, incoming: ModelParameterValues): ModelParameterValues {
  const out: Record<string, unknown> = { ...base };
  for (const field of MODEL_PARAMETER_FIELDS) {
    if (out[field] === undefined && incoming[field] !== undefined) {
      if (field === "thinkingConfig" && out.reasoning === false) continue;
      if (field === "maxContextWindow" && typeof out.contextWindow === "number" && typeof incoming.maxContextWindow === "number" && incoming.maxContextWindow < out.contextWindow) continue;
      out[field] = incoming[field];
    }
  }
  return out as ModelParameterValues;
}

/**
 * Overlay externally fetched entries onto `base` (Studio's builtin or override
 * baseline): existing verified base fields always win, missing fields on base
 * rows (like cost/image/tools) are enriched, and brand-new models are appended.
 */
export function mergeCatalogWithIncoming(
  base: ModelCatalogDocument,
  incoming: readonly ModelAdaptationCandidate[],
  meta: { readonly sourceProvider: string; readonly fetchedAt: string },
): ModelCatalogDocument {
  const byKey = new Map<string, ModelAdaptationCandidate>();
  for (const row of base.entries) byKey.set(row.key, row);

  for (const row of incoming) {
    const existing = byKey.get(row.key);
    if (!existing) {
      byKey.set(row.key, row);
    } else {
      const mergedValues = mergeMissingValues(existing.values, row.values);
      byKey.set(row.key, { ...existing, values: mergedValues });
    }
  }

  const entries = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key, "en"));
  const version = createHash("sha256")
    .update(JSON.stringify({ upstreamCommit: base.upstreamCommit, entries, nativeProviders: base.nativeProviders, roleDefaults: base.roleDefaults }))
    .digest("hex")
    .slice(0, 16);

  return {
    schemaVersion: 1,
    version,
    upstreamCommit: base.upstreamCommit,
    sourceProvider: meta.sourceProvider,
    fetchedAt: meta.fetchedAt,
    entries,
    ...(base.nativeProviders?.length ? { nativeProviders: base.nativeProviders } : {}),
    ...(base.roleDefaults && Object.keys(base.roleDefaults).length ? { roleDefaults: base.roleDefaults } : {}),
  };
}

/**
 * Try each catalog source in order; on network/HTTP/schema failure, move to the
 * next source automatically. Returns the first usable catalog document.
 */
export async function fetchCatalogFromChain(options: {
  readonly fetch: typeof globalThis.fetch;
  readonly base: ModelCatalogDocument;
  readonly sources?: readonly CatalogSourceDescriptor[];
  readonly timeoutMs?: number;
  readonly decodeStudio: (raw: unknown) => ModelCatalogDocument;
  readonly now?: () => Date;
}): Promise<{
  readonly catalog: ModelCatalogDocument;
  readonly sourceProvider: string;
  readonly attempts: readonly CatalogSourceAttempt[];
}> {
  const sources = options.sources ?? DEFAULT_CATALOG_SOURCE_CHAIN;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const attempts: CatalogSourceAttempt[] = [];
  const fetchedAt = (options.now ?? (() => new Date()))().toISOString();

  for (const source of sources) {
    try {
      const response = await options.fetch(source.url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      let catalog: ModelCatalogDocument;
      if (source.kind === "studio") {
        const decoded = options.decodeStudio(payload);
        catalog = { ...decoded, sourceProvider: source.id, fetchedAt };
      } else {
        const incoming = source.kind === "models-dev"
          ? convertModelsDevPayload(payload)
          : convertOpenRouterPayload(payload);
        if (incoming.length === 0) throw new Error("Empty model list");
        catalog = options.decodeStudio(mergeCatalogWithIncoming(options.base, incoming, { sourceProvider: source.id, fetchedAt }));
      }
      attempts.push({ id: source.id, ok: true });
      return { catalog, sourceProvider: source.id, attempts };
    } catch (error) {
      attempts.push({ id: source.id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const summary = attempts.map(a => `${a.id}: ${a.error ?? "failed"}`).join("; ");
  throw new Error(`All model catalog sources failed (${summary})`);
}
