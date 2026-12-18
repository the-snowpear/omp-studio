import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MODEL_THINKING_MODES, modelParameterValues, thinkingForRoleModel, clampRoleThinking, type ModelCatalogDocument, type ModelThinkingConfig } from "@omp-studio/client-contract";
import { createModelCatalogService, resolveModelAdaptation, decodeModelCatalog, MODEL_CATALOG_URL } from "../src/model-adaptation.js";
import {
  MODELS_DEV_CATALOG_URL,
  OPENROUTER_CATALOG_URL,
  STUDIO_CATALOG_CDN_URL,
  convertModelsDevPayload,
  convertOpenRouterPayload,
  isOpenRouterPlaceholderMaxTokens,
} from "../src/model-catalog-sources.js";
import { BUILTIN_MODEL_CATALOG } from "../src/model-catalog.generated.js";
import { createOmpModelsService, toYamlProvider } from "../src/omp-models-adapter.js";
import { parseModelsYml } from "../src/models-yml.js";

const thinking: ModelThinkingConfig = { mode: "anthropic-adaptive", efforts: ["low", "high", "max"], defaultLevel: "high", effortMap: { max: "maximum" }, supportsDisplay: true, requiresEffort: true };
const catalog: ModelCatalogDocument = { schemaVersion: 1, version: "v1", upstreamCommit: "test", entries: [
  { key: "official/a", provider: "official", id: "model-a-2026", name: "Model A 2026", api: "anthropic-messages", aliases: ["model-a-stable"], values: { contextWindow: 200000, maxTokens: 64000, reasoning: true, thinkingConfig: thinking } },
] };

test("the published directory can be loaded through the same boundary as a remote update", () => {
  assert.equal(decodeModelCatalog(BUILTIN_MODEL_CATALOG).version, BUILTIN_MODEL_CATALOG.version);
});

test("matches names and aliases, respects the API, and lets endpoint values win", () => {
  const result = resolveModelAdaptation(catalog, { providerId: "gateway", api: "anthropic-messages", modelId: "Model_A_2026", endpoint: { contextWindow: 100000 } });
  assert.equal(result.status, "matched");
  assert.equal(result.values.contextWindow, 100000);
  assert.equal(result.sources.contextWindow?.source, "endpoint");
  assert.deepEqual(result.values.thinkingConfig, thinking);
  assert.equal(result.sources.thinkingConfig?.catalogModel, "official/a");
  assert.equal(resolveModelAdaptation(catalog, { providerId: "gateway", api: "anthropic-messages", modelId: "model-a-stable" }).status, "matched");
  assert.equal(resolveModelAdaptation(catalog, { providerId: "gateway", api: "openai-completions", modelId: "model-a-2026" }).status, "none");
});

test("different provider configurations remain ambiguous; exact providers take priority", () => {
  const conflicting: ModelCatalogDocument = { ...catalog, entries: [...catalog.entries, { ...catalog.entries[0]!, key: "other/a", provider: "other", values: { contextWindow: 64000 } }] };
  const input = { providerId: "gateway", api: "anthropic-messages", modelId: "model-a-2026" };
  const result = resolveModelAdaptation(conflicting, input);
  assert.equal(result.status, "ambiguous");
  assert.deepEqual(result.values, {});
  assert.equal(resolveModelAdaptation(conflicting, { ...input, providerId: "official" }).values.contextWindow, 200000);
  const identical = { ...catalog, entries: [...catalog.entries, { ...catalog.entries[0]!, provider: "other", key: "other/a" }] };
  assert.equal(resolveModelAdaptation(identical, input).status, "matched");
});

test("catalog refresh tries sources in fallback order, preserves pinned drafts, and retains cache after total failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-catalog-"));
  const next: ModelCatalogDocument = { ...catalog, version: "v2", entries: [{ ...catalog.entries[0]!, values: { contextWindow: 999999 } }] };
  const visited: string[] = [];
  let offlineAll = false;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const href = String(url);
    visited.push(href);
    assert.equal(init?.headers, undefined);
    if (offlineAll) throw new Error("offline");
    if (href === MODELS_DEV_CATALOG_URL) throw new Error("models.dev blocked");
    if (href === OPENROUTER_CATALOG_URL) return new Response("bad gateway", { status: 502 });
    if (href === STUDIO_CATALOG_CDN_URL) throw new Error("cdn timeout");
    if (href === MODEL_CATALOG_URL) return Response.json(next);
    throw new Error(`unexpected url ${href}`);
  };
  const cachePath = join(directory, "cache.json");
  const service = createModelCatalogService({ cachePath, fetch, builtin: catalog });
  assert.equal((await service.status()).version, "v1"); assert.equal(visited.length, 0);
  const refreshed = await service.refresh();
  assert.equal(refreshed.catalog.version, "v2");
  assert.equal(refreshed.sourceProvider, "studio-github");
  assert.deepEqual(visited, [MODELS_DEV_CATALOG_URL, OPENROUTER_CATALOG_URL, STUDIO_CATALOG_CDN_URL, MODEL_CATALOG_URL]);
  const input = { providerId: "official", api: "anthropic-messages", modelId: "model-a-2026" };
  assert.equal((await service.resolve({ ...input, catalogVersion: "v1" })).values.contextWindow, 200000);
  assert.equal((await service.resolve(input)).values.contextWindow, 999999);
  offlineAll = true;
  await assert.rejects(service.refresh(), /All model catalog sources failed/);
  assert.equal((await service.status()).version, "v2");
  assert.equal((await createModelCatalogService({ cachePath, fetch, builtin: catalog }).status()).version, "v2");
});

test("models.dev and OpenRouter converters map multimodal, pricing, and API-appropriate thinking while filtering 0.9x placeholders", () => {
  assert.equal(isOpenRouterPlaceholderMaxTokens(943718, 1048576), true);
  assert.equal(isOpenRouterPlaceholderMaxTokens(450000, 500000), true);
  assert.equal(isOpenRouterPlaceholderMaxTokens(128000, 1048576), false);

  const mdEntries = convertModelsDevPayload({
    anthropic: {
      id: "anthropic",
      models: {
        "claude-test-5": {
          id: "claude-test-5",
          name: "Claude Test 5",
          reasoning: true,
          tool_call: true,
          modalities: { input: ["text", "image", "pdf"], output: ["text"] },
          limit: { context: 1000000, output: 128000 },
          cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 },
          reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "max"] }, { type: "budget_tokens", min: 1024 }],
        },
      },
    },
  });
  assert.equal(mdEntries.length, 1);
  assert.deepEqual(mdEntries[0]!.values, {
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    thinkingConfig: { mode: "anthropic-budget-effort", efforts: ["low", "medium", "high", "max"] },
    image: true,
    audio: false,
    tools: true,
    cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  });

  const orEntries = convertOpenRouterPayload({
    data: [
      {
        id: "anthropic/claude-fable-test",
        name: "Claude Fable Test",
        context_length: 1000000,
        top_provider: { context_length: 1000000, max_completion_tokens: 128000 },
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        supported_parameters: ["tools", "reasoning", "reasoning_effort"],
        pricing: { prompt: "0.000015", completion: "0.000075", input_cache_read: "0.0000015" },
        reasoning: { mandatory: true, supported_efforts: ["max", "xhigh", "high", "medium", "low"], default_effort: "high" },
      },
      {
        id: "z-ai/glm-5.4",
        name: "GLM 5.4",
        context_length: 1048576,
        top_provider: { context_length: 1048576, max_completion_tokens: 943718 },
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        supported_parameters: ["tools", "reasoning"],
        reasoning: { mandatory: false, supported_efforts: ["max", "high", "low", "none"], default_effort: "max" },
      },
      { id: "z-ai/glm-5.4:batch", name: "GLM 5.4 Batch", context_length: 1048576 },
    ],
  });
  assert.equal(orEntries.some(e => e.id.includes(":batch")), false);
  const orAnthropic = orEntries.find(e => e.api === "anthropic-messages" && e.id === "claude-fable-test")!;
  assert.equal(orAnthropic.values.thinkingConfig?.mode, "anthropic-adaptive");
  assert.equal(orAnthropic.values.thinkingConfig?.requiresEffort, true);
  assert.equal(orAnthropic.values.thinkingConfig?.defaultLevel, "high");
  assert.deepEqual(orAnthropic.values.cost, { input: 15, output: 75, cacheRead: 1.5 });
  const orGlm = orEntries.find(e => e.api === "openrouter" && e.id === "z-ai/glm-5.4")!;
  assert.equal(orGlm.values.maxTokens, undefined);
  assert.deepEqual(orGlm.values.thinkingConfig, { mode: "effort", efforts: ["low", "high", "max"], defaultLevel: "max", requiresEffort: false });
});

test("startup sync falls back across sources, respects staleness cooldown, and safely backfills only missing custom model fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-startup-backfill-"));
  const modelsPath = join(directory, "models.yml");
  const initialYaml = [
    "# Keep my comment",
    "providers:",
    "  relay:",
    "    api: anthropic-messages",
    "    baseUrl: https://relay.example.com",
    "    models:",
    "      - id: claude-fresh-1",
    "        contextWindow: 150000",
    "      - id: claude-manual-1",
    "        contextWindow: 180000",
    "        input:",
    "          - text",
    "        cost:",
    "          input: 1",
    "          output: 2",
    "          cacheRead: 0",
    "          cacheWrite: 0",
    "    modelOverrides:",
    "      claude-fresh-1:",
    "        contextWindow: 120000",
    "  local-vllm:",
    "    api: anthropic-messages",
    "    local: true",
    "    models:",
    "      - id: claude-fresh-1",
    "",
  ].join("\n");
  await writeFile(modelsPath, initialYaml, "utf8");

  let fetches = 0;
  let currentTime = new Date("2026-12-03T10:00:00Z");
  const fetch: typeof globalThis.fetch = async (url) => {
    fetches += 1;
    if (String(url) === MODELS_DEV_CATALOG_URL) throw new Error("models.dev down");
    if (String(url) === OPENROUTER_CATALOG_URL) {
      return Response.json({
        data: [
          {
            id: "anthropic/claude-fresh-1",
            name: "Claude Fresh 1",
            context_length: 1000000,
            top_provider: { max_completion_tokens: 64000 },
            architecture: { input_modalities: ["text", "image", "audio"], output_modalities: ["text"] },
            supported_parameters: ["tools", "reasoning"],
            pricing: { prompt: "0.000003", completion: "0.000015" },
            reasoning: { mandatory: true, supported_efforts: ["low", "medium", "high"], default_effort: "medium" },
          },
          {
            id: "anthropic/claude-manual-1",
            name: "Claude Manual 1",
            context_length: 1000000,
            top_provider: { max_completion_tokens: 64000 },
            architecture: { input_modalities: ["text", "image", "audio"], output_modalities: ["text"] },
            supported_parameters: ["tools"],
            pricing: { prompt: "0.00001", completion: "0.00005" },
          },
        ],
      });
    }
    throw new Error(`unexpected ${String(url)}`);
  };

  const service = createOmpModelsService({
    agentDir: directory,
    locateOmp: async () => undefined,
    fetch,
    catalogBuiltin: catalog,
    now: () => currentTime,
  });

  const first = await service.syncCatalogOnStartup!();
  assert.equal(first?.updated, true);
  assert.equal(first?.sourceProvider, "openrouter");
  assert.equal(first?.backfilledModels, 3);

  const afterText = await readFile(modelsPath, "utf8");
  assert.match(afterText, /# Keep my comment/);
  const parsed = parseModelsYml(afterText);
  const providers = parsed.providers as Record<string, Record<string, unknown>>;
  const relayModels = providers.relay!.models as Array<Record<string, unknown>>;
  // Existing contextWindow preserved; missing maxTokens, reasoning, thinking, input, cost filled!
  assert.equal(relayModels[0]!.contextWindow, 150000);
  assert.equal(relayModels[0]!.maxTokens, 64000);
  assert.equal(relayModels[0]!.reasoning, true);
  assert.deepEqual(relayModels[0]!.input, ["text", "image", "audio"]);
  assert.deepEqual(relayModels[0]!.cost, { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(relayModels[0]!.thinking, { mode: "anthropic-adaptive", efforts: ["low", "medium", "high"], defaultLevel: "medium", requiresEffort: true });

  // Already-configured explicit input: ["text"] and cost stay untouched!
  assert.deepEqual(relayModels[1]!.input, ["text"]);
  assert.deepEqual(relayModels[1]!.cost, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
  assert.equal(relayModels[1]!.maxTokens, 64000);

  // modelOverrides never touched by backfill!
  const relayOverrides = providers.relay!.modelOverrides as Record<string, Record<string, unknown>>;
  assert.deepEqual(relayOverrides["claude-fresh-1"], { contextWindow: 120000 });

  // Local provider skips pricing backfill!
  const localModels = providers["local-vllm"]!.models as Array<Record<string, unknown>>;
  assert.equal(localModels[0]!.contextWindow, 1000000);
  assert.equal(Object.hasOwn(localModels[0]!, "cost"), false);

  // Second startup within cooldown skips network completely and does not rewrite models.yml!
  const prevFetches = fetches;
  const second = await service.syncCatalogOnStartup!();
  assert.equal(second, undefined);
  assert.equal(fetches, prevFetches);

  // Vendor-prefixed lookup matches bare catalog entry in same API!
  const prefixed = await service.resolveAdaptation!({ providerId: "relay", api: "anthropic-messages", modelId: "anthropic/claude-fresh-1" });
  assert.equal(prefixed.status, "matched");
  assert.equal(prefixed.values.contextWindow, 1000000);
});

test("OpenRouter live provider probe extracts structured reasoning efforts, pricing, tools, and drops 0.9x placeholder maxTokens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-or-probe-"));
  const fetch: typeof globalThis.fetch = async () => Response.json({
    data: [{
      id: "z-ai/glm-5.4",
      name: "GLM 5.4",
      context_length: 1048576,
      top_provider: { context_length: 1048576, max_completion_tokens: 943718 },
      architecture: { input_modalities: ["text", "image"] },
      supported_parameters: ["tools", "reasoning", "reasoning_effort"],
      pricing: { prompt: "0.000001", completion: "0.000004" },
      reasoning: { mandatory: true, supported_efforts: ["max", "high", "low"], default_effort: "max" },
    }],
  });
  const service = createOmpModelsService({ agentDir: directory, locateOmp: async () => undefined, fetch, catalogBuiltin: catalog });
  const probed = await service.probeProvider!({ providerId: "openrouter", endpointUrl: "https://openrouter.ai/api/v1", api: "openrouter" });
  assert.equal(probed.ok, true);
  assert.equal(probed.models.length, 1);
  assert.equal(probed.models[0]!.contextWindow, 1048576);
  assert.equal(probed.models[0]!.maxTokens, undefined);
  assert.equal(probed.models[0]!.image, true);
  assert.equal(probed.models[0]!.tools, true);
  assert.deepEqual(probed.models[0]!.cost, { input: 1, output: 4 });
  assert.deepEqual(probed.models[0]!.thinkingConfig, { mode: "effort", efforts: ["low", "high", "max"], defaultLevel: "max", requiresEffort: true });
});

test("complete thinking modes survive save/read, source records survive reopening, and external edits become manual", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-model-origins-"));
  const service = createOmpModelsService({ agentDir: directory, locateOmp: async () => undefined });
  const models = MODEL_THINKING_MODES.map((mode, i) => ({ id: `model-${i}`, contextWindow: 200000, maxContextWindow: 1000000, maxTokens: 64000, reasoning: true, thinkingConfig: { ...thinking, mode }, parameterSources: { contextWindow: { source: "endpoint" as const }, thinkingConfig: { source: "catalog" as const, catalogVersion: "v1", catalogModel: "official/a" } } }));
  await service.upsertProvider({ id: "gateway", name: "Gateway", api: "anthropic-messages", auth: { type: "none" }, models });
  let snapshot = await service.get();
  const rows = snapshot.providers.find(row => row.id === "gateway")!.models;
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row.thinkingConfig, models[i]!.thinkingConfig);
    assert.equal(row.maxContextWindow, 1000000);
    assert.equal(row.parameterSources?.thinkingConfig?.source, "catalog");
  }
  assert.deepEqual(snapshot.availableModels, []);
  assert.equal(snapshot.availability?.status, "unverified");
  const file = join(directory, "models.yml");
  await writeFile(file, (await readFile(file, "utf8")).replace("contextWindow: 200000", "contextWindow: 100000"));
  snapshot = await createOmpModelsService({ agentDir: directory, locateOmp: async () => undefined }).get();
  const edited = snapshot.providers.find(row => row.id === "gateway")!.models[0]!;
  assert.equal(edited.parameterSources?.contextWindow?.source, "manual");
  assert.equal(edited.parameterSources?.thinkingConfig?.source, "catalog");
});

test("unknown reasoning stays absent and thinking undefined preserves while null clears", () => {
  const input = { id: "gateway", name: "Gateway", api: "openai-completions", auth: { type: "none" as const }, models: [{ id: "unknown" }] };
  const output = toYamlProvider(input, { models: [{ id: "unknown", thinking: { ...thinking, efforts: [...thinking.efforts], effortMap: { max: "maximum" } }, customNativeSetting: "kept" }] });
  const model = (output.models as Array<Record<string, unknown>>)[0]!;
  assert.equal(Object.hasOwn(model, "reasoning"), false);
  assert.deepEqual(model.thinking, thinking);
  assert.equal(model.customNativeSetting, "kept");
  const cleared = toYamlProvider({ ...input, models: [{ id: "unknown", thinkingConfig: null }] }, output);
  assert.equal(Object.hasOwn((cleared.models as Array<Record<string, unknown>>)[0]!, "thinking"), false);
});

test("the provider YAML overlay saves original sources and clears owned fields while retaining native extras", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-overlay-origins-"));
  const service = createOmpModelsService({ agentDir: directory, locateOmp: async () => undefined });
  await service.writeModelsYml({ text: "", overlay: { id: "gateway", name: "Gateway", api: "openai-completions", auth: { type: "none" }, models: [{ id: "example", contextWindow: 200000, thinkingConfig: { ...thinking, mode: "effort" }, parameterSources: { contextWindow: { source: "catalog", catalogVersion: "v1" } } }] } });
  const model = (await service.get()).providers[0]!.models[0]!;
  assert.equal(model.parameterSources?.contextWindow?.source, "catalog");
  const rewritten = toYamlProvider({ id: "gateway", name: "Gateway", api: "openai-completions", auth: { type: "none" }, models: [{ id: "example", omitMaxOutputTokens: false }] }, { models: [{ id: "example", omitMaxOutputTokens: true, contextPromotionTarget: "old/model", nativeExtra: true }] });
  const row = (rewritten.models as Array<Record<string, unknown>>)[0]!;
  assert.equal(row.omitMaxOutputTokens, undefined);
  assert.equal(row.contextPromotionTarget, undefined);
  assert.equal(row.nativeExtra, true);
});

test("role defaults, nearest efforts with higher ties, explicit off and required effort", async () => {
  const model = { reasoning: true, thinkingConfig: { mode: "effort" as const, efforts: ["low", "high"] as const, defaultLevel: "high" as const } };
  assert.equal(thinkingForRoleModel(undefined, model), "high");
  assert.equal(clampRoleThinking("medium", model), "high");
  assert.equal(clampRoleThinking("off", model), "off");
  assert.equal(clampRoleThinking("off", { ...model, thinkingConfig: { ...model.thinkingConfig, requiresEffort: true } }), "low");
  const directory = await mkdtemp(join(tmpdir(), "omp-role-off-"));
  await writeFile(join(directory, "config.yml"), "modelRoles:\n  default: gateway/example:off\n  plan: gateway/example:medium\n  task: gateway/example\n");
  const service = createOmpModelsService({ agentDir: directory, locateOmp: async () => undefined });
  const snapshot = await service.get();
  assert.equal(snapshot.roles.find(role => role.id === "default")?.thinking, "off");
  assert.match(snapshot.generatedConfigYml, /gateway\/example:off/);
  assert.equal(snapshot.roles.find(role => role.id === "task")?.thinking, undefined);
});
