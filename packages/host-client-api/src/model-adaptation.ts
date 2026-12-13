import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MODEL_PARAMETER_FIELDS, mergeModelParameters, parseModelThinkingConfig, sameModelParameter,
  type ModelAdaptationInput, type ModelAdaptationResult, type ModelCatalogDocument,
  type ModelAdaptationCandidate,
  type ModelCatalogStatus, type ModelCatalogRefreshResult, type ModelParameterValues,
  type ModelParameterSources, type ModelParameterOrigin,
} from "@omp-studio/client-contract";
import { BUILTIN_MODEL_CATALOG } from "./model-catalog.generated.js";
import {
  DEFAULT_CATALOG_SOURCE_CHAIN,
  STUDIO_CATALOG_GITHUB_URL,
  fetchCatalogFromChain,
  type CatalogSourceDescriptor,
} from "./model-catalog-sources.js";
import { hostText } from "./locale.js";

export const MODEL_CATALOG_URL = STUDIO_CATALOG_GITHUB_URL;
export { DEFAULT_CATALOG_SOURCE_CHAIN, type CatalogSourceDescriptor };

export const DEFAULT_CATALOG_STARTUP_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function normalizeModelName(name: string): string {
  return name.normalize("NFKC").toLowerCase().trim().replace(/[\s._]+/g, "-").replace(/-+/g, "-");
}

function bareModelId(id: string): string | undefined {
  const slash = id.indexOf("/");
  if (slash <= 0 || slash >= id.length - 1) return undefined;
  return id.slice(slash + 1);
}

interface ModelCatalogIndex {
  exact: Map<string, ModelAdaptationCandidate[]>;
  ids: Map<string, ModelAdaptationCandidate[]>;
  names: Map<string, ModelAdaptationCandidate[]>;
  apis: Map<string, Array<{ row: ModelAdaptationCandidate; name: string }>>;
}
const catalogIndexes = new WeakMap<ModelCatalogDocument, ModelCatalogIndex>();
function buildCatalogIndex(catalog: ModelCatalogDocument): ModelCatalogIndex {
  const exact = new Map<string, ModelAdaptationCandidate[]>();
  const ids = new Map<string, ModelAdaptationCandidate[]>();
  const names = new Map<string, ModelAdaptationCandidate[]>();
  const apis = new Map<string, Array<{ row: ModelAdaptationCandidate; name: string }>>();
  const add = (map: Map<string, ModelAdaptationCandidate[]>, key: string, row: ModelAdaptationCandidate) => { const list = map.get(key) ?? []; list.push(row); map.set(key, list); };
  for (const row of catalog.entries) {
    add(exact, JSON.stringify([row.api, row.provider, row.id]), row);
    add(ids, JSON.stringify([row.api, row.id]), row);
    const bare = bareModelId(row.id);
    const nameKeys = new Set([row.id, row.name, ...(bare ? [bare] : []), ...(row.aliases ?? [])].map(normalizeModelName));
    for (const name of nameKeys) add(names, JSON.stringify([row.api, name]), row);
    const list = apis.get(row.api) ?? []; list.push({ row, name: normalizeModelName(bare ?? row.name) }); apis.set(row.api, list);
  }
  return { exact, ids, names, apis };
}

export function resolveModelAdaptation(catalog: ModelCatalogDocument, input: ModelAdaptationInput): ModelAdaptationResult {
  let index = catalogIndexes.get(catalog);
  if (!index) { index = buildCatalogIndex(catalog); catalogIndexes.set(catalog, index); }
  const exact = index.exact.get(JSON.stringify([input.api, input.providerId, input.modelId])) ?? [];
  const sameId = index.ids.get(JSON.stringify([input.api, input.modelId])) ?? [];
  const bare = bareModelId(input.modelId);
  const names = new Set([input.modelId, bare ?? "", input.name ?? ""].filter(Boolean).map(normalizeModelName));
  const named = [...new Set([...names].flatMap(name => index!.names.get(JSON.stringify([input.api, name])) ?? []))];
  const definite = exact.length ? exact : sameId.length ? sameId : named;
  let grouped = definite.filter((row, i) => definite.findIndex(other => sameModelParameter(other.values, row.values) && other.limitation === row.limitation) === i);
  if (!exact.length && grouped.length > 1) {
    const unlimited = grouped.filter(row => !row.limitation);
    if (unlimited.length > 0) grouped = unlimited;
  }
  const nearby = definite.length ? [] : (index.apis.get(input.api) ?? []).filter(({ name: normalized }) => [...names].some(name => name.length >= 5 && (normalized.startsWith(`${name}-`) || name.startsWith(`${normalized}-`)))).slice(0, 12).map(item => item.row);
  const candidates = grouped.length ? grouped : nearby;
  const status = grouped.length === 1 ? "matched" : candidates.length ? "ambiguous" : "none";
  const recommended = status === "matched" ? candidates[0]!.values : {};
  const values = mergeModelParameters(recommended, input.endpoint ?? {});
  const sources: Record<string, ModelParameterOrigin> = {};
  for (const field of MODEL_PARAMETER_FIELDS) {
    if (values[field] === undefined) continue;
    sources[field] = input.endpoint?.[field] !== undefined
      ? { source: "endpoint" }
      : { source: "catalog", catalogVersion: catalog.version, catalogModel: candidates[0]?.key ?? "" };
  }
  return { catalogVersion: catalog.version, status, candidates, values, sources };
}

/** The only validation boundary for downloaded catalog data. */
export function decodeModelCatalog(value: unknown): ModelCatalogDocument {
  const doc = value as ModelCatalogDocument;
  if (!doc || doc.schemaVersion !== 1 || typeof doc.version !== "string" || typeof doc.upstreamCommit !== "string" || !Array.isArray(doc.entries)) throw new Error("Unsupported model catalog format");
  if (doc.sourceProvider !== undefined && typeof doc.sourceProvider !== "string") throw new Error("Invalid catalog sourceProvider");
  if (doc.fetchedAt !== undefined && typeof doc.fetchedAt !== "string") throw new Error("Invalid catalog fetchedAt");
  for (const row of doc.entries) {
    if (![row.key, row.provider, row.id, row.name, row.api].every(v => typeof v === "string") || !row.values || (row.aliases !== undefined && (!Array.isArray(row.aliases) || !row.aliases.every((alias: unknown) => typeof alias === "string")))) throw new Error("Invalid model catalog entry");
    const values = row.values;
    for (const field of ["contextWindow", "maxContextWindow", "maxTokens"] as const) {
      if (values[field] !== undefined && (!Number.isSafeInteger(values[field]) || values[field]! <= 0)) throw new Error(`Invalid catalog ${field}`);
    }
    if (values.contextWindow !== undefined && values.maxContextWindow !== undefined && values.maxContextWindow < values.contextWindow) throw new Error("Invalid catalog extended context window");
    if (values.reasoning !== undefined && typeof values.reasoning !== "boolean") throw new Error("Invalid catalog reasoning");
    if (values.image !== undefined && typeof values.image !== "boolean") throw new Error("Invalid catalog image");
    if (values.tools !== undefined && typeof values.tools !== "boolean") throw new Error("Invalid catalog tools");
    if (values.cost !== undefined) {
      if (!values.cost || typeof values.cost !== "object" || Array.isArray(values.cost)) throw new Error("Invalid catalog cost");
      for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
        const num = values.cost[key];
        if (num !== undefined && (typeof num !== "number" || !Number.isFinite(num) || num < 0)) throw new Error(`Invalid catalog cost.${key}`);
      }
    }
    if (values.thinkingConfig !== undefined && (!values.thinkingConfig || !sameModelParameter(parseModelThinkingConfig(values.thinkingConfig), values.thinkingConfig))) throw new Error("Unsupported catalog thinking configuration");
  }
  return doc;
}

export function createModelCatalogService(options: {
  cachePath: string;
  fetch: typeof globalThis.fetch;
  builtin?: ModelCatalogDocument;
  sources?: readonly CatalogSourceDescriptor[];
  timeoutMs?: number;
  now?: () => Date;
}) {
  const baseCatalog = options.builtin ?? BUILTIN_MODEL_CATALOG;
  let current = baseCatalog;
  let source: ModelCatalogStatus["source"] = "builtin";
  let loadedMtimeMs: number | undefined;
  const revisions = new Map([[current.version, current]]);
  const now = options.now ?? (() => new Date());

  const status = (): ModelCatalogStatus => ({
    version: current.version,
    upstreamCommit: current.upstreamCommit,
    source,
    ...(current.sourceProvider ? { sourceProvider: current.sourceProvider } : {}),
    ...(current.fetchedAt ? { fetchedAt: current.fetchedAt } : {}),
  });

  async function load() {
    try {
      const info = await stat(options.cachePath);
      if (loadedMtimeMs !== undefined && info.mtimeMs === loadedMtimeMs) return;
      const decoded = decodeModelCatalog(JSON.parse(await readFile(options.cachePath, "utf8")));
      current = decoded;
      source = "updated";
      loadedMtimeMs = info.mtimeMs;
      revisions.set(current.version, current);
    } catch { /* Offline/first launch uses the bundled catalog. */ }
  }

  async function refresh(): Promise<ModelCatalogRefreshResult> {
    await load();
    const { catalog: next, sourceProvider } = await fetchCatalogFromChain({
      fetch: options.fetch,
      base: baseCatalog,
      ...(options.sources ? { sources: options.sources } : {}),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      decodeStudio: decodeModelCatalog,
      now,
    });
    const changed = next.version !== current.version;
    await mkdir(dirname(options.cachePath), { recursive: true });
    await writeFile(`${options.cachePath}.tmp`, JSON.stringify(next), "utf8");
    await rename(`${options.cachePath}.tmp`, options.cachePath);
    try { loadedMtimeMs = (await stat(options.cachePath)).mtimeMs; } catch { loadedMtimeMs = undefined; }
    current = next;
    source = "updated";
    revisions.set(next.version, next);
    if (!changed) {
      return {
        updated: false,
        catalog: status(),
        sourceProvider,
        message: hostText("模型目录已是最新版本", "Model catalog is already up to date"),
      };
    }
    return {
      updated: true,
      catalog: status(),
      sourceProvider,
      message: hostText(
        `模型目录已更新（来源：${sourceProvider}）；已保存的手动配置保持不变`,
        `Model catalog updated (source: ${sourceProvider}); existing manual settings remain unchanged`,
      ),
    };
  }

  return {
    async status() { await load(); return status(); },
    async currentCatalog() { await load(); return current; },
    async resolve(input: ModelAdaptationInput) {
      await load();
      return resolveModelAdaptation(revisions.get(input.catalogVersion ?? current.version) ?? current, input);
    },
    refresh,
    async syncIfStale(maxAgeMs = DEFAULT_CATALOG_STARTUP_MAX_AGE_MS): Promise<ModelCatalogRefreshResult | undefined> {
      await load();
      if (source === "updated" && current.fetchedAt) {
        const fetchedMs = Date.parse(current.fetchedAt);
        if (Number.isFinite(fetchedMs) && now().getTime() - fetchedMs < maxAgeMs) return undefined;
      }
      return refresh();
    },
  };
}

type OriginRecord = { values: ModelParameterValues; sources: ModelParameterSources };
type OriginFile = Record<string, Record<string, OriginRecord>>;

/** YAML owns values; the sidecar only remembers where an unchanged value came from. */
export function createModelOriginStore(agentDir: string) {
  const path = join(agentDir, "studio-model-origins.v1.json");
  let cached: { revision: string; file: OriginFile } | undefined;
  let generation = 0;
  async function read(): Promise<OriginFile> {
    const started = generation;
    try {
      const info = await stat(path).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      const revision = info ? [info.mtimeMs, info.size, info.ctimeMs].join(":") : "missing";
      if (cached?.revision === revision) return cached.file;
      const file: OriginFile = info ? JSON.parse(await readFile(path, "utf8")) : {};
      if (started === generation) cached = { revision, file };
      return file;
    } catch { return {}; }
  }
  async function reader() {
    const file = await read();
    return (provider: string, id: string, values: ModelParameterValues): ModelParameterSources => {
      const record = file[provider]?.[id];
      return Object.fromEntries(MODEL_PARAMETER_FIELDS.filter(field => values[field] !== undefined).map(field => [field,
        record?.sources[field] && sameModelParameter(record.values[field], values[field]) ? record.sources[field] : { source: "manual" },
      ]));
    };
  }
  return {
    reader,
    async sources(provider: string, id: string, values: ModelParameterValues): Promise<ModelParameterSources> {
      return (await reader())(provider, id, values);
    },
    async save(provider: string, records: Record<string, OriginRecord>): Promise<void> {
      const file = { ...await read(), [provider]: records };
      await mkdir(agentDir, { recursive: true });
      await writeFile(path, JSON.stringify(file, null, 2), "utf8");
      generation++;
      cached = undefined;
    },
  };
}
