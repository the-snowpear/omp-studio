import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { findBun, toolingEnvironment } from "./omp-tooling.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const thinkingFields = ["mode", "efforts", "defaultLevel", "effortMap", "supportsDisplay", "requiresEffort", "dialectUnverified"];
const runtimeThinkingFields = ["effortRouting", "effortBudgets", "suppressWhenOff", "prefixBinding", "unverified"];

function normalizeCost(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out = {};
  for (const field of ["input", "output", "cacheRead", "cacheWrite"]) {
    const val = raw[field];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) out[field] = val;
  }
  return Object.keys(out).length ? out : undefined;
}

export function buildModelCatalog(models, upstreamCommit, aliases = {}, nativeProviders = [], roleDefaults = {}, overrides = []) {
  const byKey = new Map();
  for (const [provider, providerModels] of Object.entries(models)) {
    for (const model of Object.values(providerModels)) {
      if (typeof model.api !== "string") continue;
      const values = {};
      for (const field of ["contextWindow", "maxContextWindow", "maxTokens"]) {
        if (Number.isSafeInteger(model[field]) && model[field] > 0) values[field] = model[field];
      }
      // Some baked Codex records carry a prompt-only extended cap below the
      // normal catalog window. That pair is not legal in models.yml.
      const nativeContext = values.maxContextWindow !== undefined && values.contextWindow !== undefined && values.maxContextWindow < values.contextWindow;
      if (nativeContext) delete values.maxContextWindow;
      if (typeof model.reasoning === "boolean" && !model.thinking?.unverified) values.reasoning = model.reasoning;
      if (Array.isArray(model.input) && model.input.length > 0) {
        if (model.input.includes("audio")) values.audio = true;
        values.image = model.input.includes("image") && model.compat?.stripImageInput !== true;
      }
      if (typeof model.supportsTools === "boolean") values.tools = model.supportsTools;
      const cost = normalizeCost(model.cost);
      if (cost) values.cost = cost;
      const hasRate = cost && Object.values(cost).some(rate => rate > 0);
      const pricingStatus = model.pricingStatus === "included" ? "included" : hasRate ? "known" : model.pricingStatus ?? "unknown";
      const pricing = model.cost?.longContext || model.cost?.timeBased ? {
        ...(model.cost.longContext ? { longContext: model.cost.longContext } : {}),
        ...(model.cost.timeBased ? { timeBased: model.cost.timeBased } : {}),
      } : undefined;
      const nativeOnly = model.thinking && (runtimeThinkingFields.some(field => model.thinking[field]) || (model.requestModelId && model.requestModelId !== model.id));
      if (model.thinking && (!nativeOnly || model.thinking.unverified === true)) {
        values.thinkingConfig = Object.fromEntries(thinkingFields.filter(field => model.thinking[field] !== undefined).map(field => [field, model.thinking[field]]));
        if (model.thinking.unverified === true) values.thinkingConfig.unverified = true;
      }
      if (typeof model.snapcompactShape?.variant === "string") {
        values.snapcompactShape = { variant: model.snapcompactShape.variant,
          ...(model.snapcompactShape.frameSize === undefined ? {} : { frameSize: model.snapcompactShape.frameSize }) };
      }
      const key = `${provider}/${model.api}/${model.id}`;
      byKey.set(key, {
        key, provider, id: model.id, name: model.name || model.id, api: model.api,
        ...(Number.isFinite(model.int) ? { intelligenceScore: model.int } : {}),
        pricingStatus, ...(pricing ? { pricing } : {}),
        ...(model.kind ? { kind: model.kind } : {}),
        ...(model.providerType ? { providerType: model.providerType } : {}),
        ...(model.webSearch ? { webSearch: model.webSearch } : {}),
        ...(aliases[key] ? { aliases: aliases[key] } : {}), values,
        ...(nativeOnly || nativeContext ? { limitation: [nativeOnly ? "native-thinking" : "", nativeContext ? "native-context" : ""].filter(Boolean).join(",") } : {}),
      });
    }
  }
  for (const override of overrides) {
    if (!override || typeof override.provider !== "string" || typeof override.api !== "string" || typeof override.id !== "string") continue;
    const key = override.key || `${override.provider}/${override.api}/${override.id}`;
    const existing = byKey.get(key);
    const mergedAliases = [...new Set([...(existing?.aliases ?? []), ...(aliases[key] ?? []), ...(override.aliases ?? [])])];
    byKey.set(key, {
      ...(existing ?? {}),
      ...override,
      key,
      name: override.name || existing?.name || override.id,
      ...(mergedAliases.length ? { aliases: mergedAliases } : {}),
      values: { ...(existing?.values ?? {}), ...(override.values ?? {}) },
    });
  }
  const entries = [...byKey.values()];
  entries.sort((a, b) => a.key.localeCompare(b.key, "en"));
  const version = createHash("sha256").update(JSON.stringify({ upstreamCommit, entries, nativeProviders, roleDefaults })).digest("hex").slice(0, 16);
  return { schemaVersion: 1, version, upstreamCommit, entries, ...(nativeProviders.length ? { nativeProviders } : {}), ...(Object.keys(roleDefaults).length ? { roleDefaults } : {}) };
}

export async function generateModelCatalog(check = false) {
  const pin = JSON.parse(await readFile(resolve(root, "omp-patch/upstream.json"), "utf8"));
  const vendor = resolve(root, "omp-patch/vendor/oh-my-pi");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: vendor, encoding: "utf8", windowsHide: true }).trim();
  if (commit !== pin.commit) throw new Error(`OMP model catalog source is ${commit}; expected ${pin.commit}`);
  // Upstream stores a compact, interned catalog. Its registry materializes the
  // provider records and owns the format; Studio only consumes those records.
  const env = toolingEnvironment();
  // A release catalog must not capture a developer's private gateway endpoint.
  for (const key of Object.keys(env)) if (key.endsWith("_BASE_URL")) delete env[key];
  const native = JSON.parse(execFileSync(findBun(), ["--eval", `
    import { getBundledProviders, getBundledModels } from "./packages/catalog/src/models";
    import { providerEntries } from "./packages/catalog/src/compat/providers";
    import { modelKind, RUNNER_API_KINDS } from "./packages/catalog/src/types";
    import { authPolicyFor } from "./packages/catalog/src/compat/auth";
    import { apiRouteFor, roleDefaultModels } from "./packages/catalog/src/compat/behavior";
    import { getDefaultModelDiscoveryBaseUrl, isCredentialScopedModelCacheProvider } from "./packages/catalog/src/provider-models/cache-provider-id";
    const models = Object.fromEntries(getBundledProviders().map(provider =>
      [provider, Object.fromEntries(getBundledModels(provider).map(model => [model.id, model]))]));
    const providers = Object.values(providerEntries()).map(provider => {
      const rows = Object.values(models[provider.id] || {});
      const api = apiRouteFor(provider.id, provider.defaultModel)?.api || rows[0]?.api || provider.seed?.models[0]?.api;
      const endpoint = getDefaultModelDiscoveryBaseUrl(provider.id) || rows[0]?.baseUrl || provider.seed?.models[0]?.baseUrl;
      const policy = authPolicyFor(provider.id);
      return { id: provider.id, name: policy?.name || provider.discovery?.label || provider.id,
        ...(policy?.disabledFrom === undefined ? {} : { disabledFrom: new Date(policy.disabledFrom).toISOString() }),
        credentialScoped: isCredentialScopedModelCacheProvider(provider.id), authoritative: provider.dynamicModelsAuthoritative === true,
        ...(api ? { api } : {}), ...(endpoint ? { endpoint } : {}), kinds: [...new Set(rows.map(model => modelKind(model)))] };
    });
    const judgmentApis = Object.keys(RUNNER_API_KINDS).filter(api => RUNNER_API_KINDS[api] === "judge");
    console.log(JSON.stringify({ models, providers, judgmentApis, roleDefaults: roleDefaultModels() }));
  `], {
    cwd: vendor,
    env, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  }));
  const aliases = JSON.parse(await readFile(resolve(root, "catalog/model-aliases.json"), "utf8"));
  let overrides = [];
  try {
    const parsedOverrides = JSON.parse(await readFile(resolve(root, "catalog/model-overrides.json"), "utf8"));
    if (Array.isArray(parsedOverrides?.entries)) overrides = parsedOverrides.entries;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const catalog = buildModelCatalog(native.models, commit, aliases, native.providers, native.roleDefaults, overrides);
  const outputs = [
    ["catalog/model-catalog-v1.json", `${JSON.stringify(catalog, null, 2)}\n`],
    ["packages/host-client-api/src/judgment-apis.generated.ts", `// Generated by npm run models:catalog:generate. Do not edit.\nexport const JUDGMENT_APIS: ReadonlySet<string> = new Set(${JSON.stringify(native.judgmentApis, null, 2)});\n`],
    ["packages/host-client-api/src/model-catalog.generated.ts", `// Generated by npm run models:catalog:generate. Do not edit.\nimport type { ModelCatalogDocument } from "@omp-studio/client-contract";\nexport const BUILTIN_MODEL_CATALOG = JSON.parse(${JSON.stringify(JSON.stringify(catalog))}) as ModelCatalogDocument;\n`],
  ];
  for (const [path, content] of outputs) {
    const target = resolve(root, path);
    if (check) {
      if ((await readFile(target, "utf8")).replace(/\r\n/g, "\n") !== content) throw new Error(`${path} is stale; run npm run models:catalog:generate`);
    } else {
      await mkdir(resolve(target, ".."), { recursive: true });
      await writeFile(target, content, "utf8");
    }
  }
  return catalog;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = await generateModelCatalog(process.argv.includes("--check"));
  console.log(`Model catalog ${catalog.version}: ${catalog.entries.length} models, OMP ${catalog.upstreamCommit}`);
}
