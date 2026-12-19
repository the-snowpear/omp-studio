import type { ModelKind } from "@omp-studio/client-contract";
import type { IconName } from "../../icons";

/**
 * What a model is for, as the provider page presents it. It folds the native
 * `kind` (chat, tiny, judge and search are all "chat" here) and the runner API
 * a model uses: `openai-images` implies an image model, so a model on that API
 * needs no `kind:`.
 *
 * Purpose belongs to models, not providers. OMP's provider-level `api` takes
 * chat protocols only; one provider can carry chat, image and speech models
 * side by side, each naming its own protocol (and, for custom models, its own
 * Base URL).
 */
export type ModelPurpose = "chat" | "image" | "video" | "tts" | "stt" | "embedding";

export const MODEL_PURPOSES: readonly ModelPurpose[] = ["chat", "image", "video", "tts", "stt", "embedding"];

export const PURPOSE_ICON: Record<ModelPurpose, IconName> = {
  chat: "message",
  image: "image",
  video: "play",
  tts: "speaker",
  stt: "mic",
  embedding: "database",
};

/** The `kind:` a purpose writes; chat writes none. */
export const PURPOSE_KIND: Record<ModelPurpose, ModelKind | ""> = {
  chat: "",
  image: "image",
  video: "video",
  tts: "tts",
  stt: "stt",
  embedding: "embedding",
};

/** The built-in role a model of this purpose serves, when there is one. */
export const PURPOSE_ROLE: Partial<Record<ModelPurpose, string>> = {
  image: "image",
  tts: "speech",
  stt: "dictation",
};

export interface ModelApiType {
  readonly id: string;
  readonly label: string;
  readonly purposes: readonly ModelPurpose[];
}

/** Wire APIs a provider or model can use, with the purposes each one serves. */
export const MODEL_API_TYPES: ReadonlyArray<ModelApiType> = [
  { id: "openrouter", label: "OpenRouter", purposes: ["chat"] },
  { id: "openai-completions", label: "OpenAI Completions", purposes: ["chat"] },
  { id: "openai-responses", label: "OpenAI Responses", purposes: ["chat", "image"] },
  { id: "openai-codex-responses", label: "OpenAI Codex Responses", purposes: ["chat", "image"] },
  { id: "azure-openai-responses", label: "Azure OpenAI Responses", purposes: ["chat"] },
  { id: "anthropic-messages", label: "Anthropic Messages", purposes: ["chat"] },
  { id: "bedrock-converse-stream", label: "Bedrock Converse", purposes: ["chat"] },
  { id: "google-generative-ai", label: "Google Generative AI", purposes: ["chat", "image"] },
  { id: "google-gemini-cli", label: "Google Gemini CLI", purposes: ["chat", "image"] },
  { id: "google-vertex", label: "Google Vertex", purposes: ["chat"] },
  { id: "openai-images", label: "OpenAI Images · /v1/images", purposes: ["image"] },
  { id: "openrouter-images", label: "OpenRouter Images", purposes: ["image"] },
  { id: "openrouter-video", label: "OpenRouter Video", purposes: ["video"] },
  { id: "openai-speech", label: "OpenAI Speech · /v1/audio/speech", purposes: ["tts"] },
  { id: "xai-tts", label: "xAI TTS", purposes: ["tts"] },
  { id: "xiaomi-tts", label: "Xiaomi MiMo TTS", purposes: ["tts"] },
  { id: "openai-transcriptions", label: "OpenAI Transcriptions · /v1/audio/transcriptions", purposes: ["stt"] },
  { id: "openai-embeddings", label: "OpenAI Embeddings · /v1/embeddings", purposes: ["embedding"] },
];

/** Single-purpose runner APIs: the API alone decides what the model is. */
const RUNNER_API_PURPOSE: Readonly<Record<string, ModelPurpose>> = {
  "openai-images": "image",
  "openrouter-images": "image",
  "openrouter-video": "video",
  "openai-speech": "tts",
  "xai-tts": "tts",
  "xiaomi-tts": "tts",
  "openai-transcriptions": "stt",
  "openai-embeddings": "embedding",
};

const DEFAULT_API: Record<ModelPurpose, string> = {
  chat: "openai-completions",
  image: "openai-images",
  video: "openrouter-video",
  tts: "openai-speech",
  stt: "openai-transcriptions",
  embedding: "openai-embeddings",
};

export function kindPurpose(kind: ModelKind | "" | undefined): ModelPurpose | undefined {
  switch (kind) {
    case "image": return "image";
    case "video": return "video";
    case "tts": return "tts";
    case "stt": return "stt";
    case "embedding": case "rerank": return "embedding";
    case "chat": case "tiny": case "judge": case "search": return "chat";
    default: return undefined;
  }
}

export function apiPurpose(api: string | undefined): ModelPurpose | undefined {
  return api ? RUNNER_API_PURPOSE[api] : undefined;
}

/** A model's purpose: its declared kind, else what its (or its provider's) runner API implies. */
export function modelPurpose(model: { readonly kind?: ModelKind | undefined; readonly api?: string | undefined }, providerApi?: string): ModelPurpose {
  return kindPurpose(model.kind) ?? apiPurpose(model.api) ?? apiPurpose(providerApi) ?? "chat";
}

export function providerPurpose(api: string | undefined): ModelPurpose {
  return apiPurpose(api) ?? "chat";
}

export function apiTypesFor(purpose: ModelPurpose, keep?: string): ModelApiType[] {
  const rows = MODEL_API_TYPES.filter(item => item.purposes.includes(purpose));
  if (keep && keep !== "inherit" && !rows.some(item => item.id === keep)) {
    const known = MODEL_API_TYPES.find(item => item.id === keep);
    rows.push(known ?? { id: keep, label: keep, purposes: [purpose] });
  }
  return rows;
}

export function apiServesPurpose(api: string | undefined, purpose: ModelPurpose): boolean {
  if (!api) return purpose === "chat";
  const known = MODEL_API_TYPES.find(item => item.id === api);
  return known ? known.purposes.includes(purpose) : purpose === "chat";
}

export function defaultApiFor(purpose: ModelPurpose): string {
  return DEFAULT_API[purpose];
}

/**
 * The URLs the Runtime calls for an OpenAI-style API. It appends the path to
 * the Base URL as written, so a gateway Base URL has to carry its `/v1`.
 * Empty for APIs whose path is not a plain suffix.
 */
export function requestUrlPreview(baseUrl: string, api: string): string[] {
  const base = baseUrl.trim().replace(/\/+$/u, "");
  if (!base) return [];
  switch (api) {
    case "xiaomi-tts":
    case "openai-completions": return [`${base}/chat/completions`];
    case "openai-responses": return [`${base}/responses`];
    case "openai-images": return [`${base}/images/generations`, `${base}/images/edits`];
    case "openai-speech": return [`${base}/audio/speech`];
    case "openai-transcriptions": return [`${base}/audio/transcriptions`];
    case "openai-embeddings": return [`${base}/embeddings`];
    default: return [];
  }
}

/** OpenAI-style runner APIs take a Base URL that already ends in a version segment such as `/v1`. */
export function baseUrlLacksVersion(baseUrl: string, api: string): boolean {
  if (!apiPurpose(api) || api.startsWith("openrouter") || api === "xai-tts") return false;
  const base = baseUrl.trim().replace(/\/+$/u, "");
  return base.length > 0 && /^https?:\/\/[^/]+(\/.*)?$/u.test(base) && !/\/v\d+[a-z]*(\/|$)/u.test(base) && !/\/(openai|compatible-mode|api)(\/|$)/u.test(base);
}

/** Single-purpose runner API (`openai-images`, …). OMP accepts these only on models, never on a provider. */
export function isRunnerApi(api: string | undefined): boolean {
  return apiPurpose(api) !== undefined;
}

/** The protocol a model actually runs on: its own `api`, else the provider's chat protocol. */
export function effectiveModelApi(model: { readonly api?: string | undefined }, providerApi: string | undefined): string | undefined {
  return model.api && model.api !== "inherit" ? model.api : providerApi || undefined;
}

/**
 * The `kind:` a model needs for `purpose` on `api`. A runner API already implies
 * its purpose and chat is the default, so only a purpose the API does not imply
 * (an image model on OpenAI Responses) is written.
 */
export function kindFor(purpose: ModelPurpose, api: string | undefined): ModelKind | "" {
  if (purpose === "chat" || apiPurpose(api) === purpose) return "";
  return PURPOSE_KIND[purpose];
}

export type ModelProtocolIssue = "missing" | "mismatch";

/** Why OMP would reject this model row: no protocol to run on, or a `kind` its protocol cannot serve. */
export function modelProtocolIssue(model: { readonly kind?: ModelKind | undefined; readonly api?: string | undefined }, providerApi: string | undefined): ModelProtocolIssue | undefined {
  const api = effectiveModelApi(model, providerApi);
  if (!api) return "missing";
  const declared = kindPurpose(model.kind);
  if (declared && !apiServesPurpose(api, declared)) return "mismatch";
  return undefined;
}

/** A way to start a new provider. Presets are the other kind of start. */
export interface ProviderStarter {
  readonly purpose: ModelPurpose;
  /** Provider chat protocol; "" when the endpoint serves no chat. */
  readonly api: string;
  readonly endpoint?: string;
  readonly placeholder: string;
}

export const PROVIDER_STARTERS: readonly ProviderStarter[] = [
  { purpose: "chat", api: "openai-completions", placeholder: "https://api.example.com/v1" },
  { purpose: "image", api: "", placeholder: "https://images.example.com/v1" },
  { purpose: "tts", api: "", placeholder: "https://speech.example.com/v1" },
  { purpose: "stt", api: "", placeholder: "https://speech.example.com/v1" },
  { purpose: "video", api: "", endpoint: "https://openrouter.ai/api/v1", placeholder: "https://openrouter.ai/api/v1" },
];

export interface RequestLine {
  readonly purpose: ModelPurpose;
  readonly api: string;
  readonly url: string;
}

/**
 * Every request a provider makes, one line per protocol and address in use:
 * the provider's chat protocol, then each model protocol (at the model's own
 * address when it has one).
 */
export function providerRequestLines(
  endpoint: string,
  providerApi: string,
  models: ReadonlyArray<{ readonly kind?: ModelKind | undefined; readonly api?: string | undefined; readonly baseUrl?: string | undefined }>,
): RequestLine[] {
  const lines: RequestLine[] = [];
  const seen = new Set<string>();
  const add = (purpose: ModelPurpose, api: string, base: string) => {
    for (const url of requestUrlPreview(base, api)) {
      if (seen.has(url)) continue;
      seen.add(url);
      lines.push({ purpose, api, url });
    }
  };
  if (providerApi) add("chat", providerApi, endpoint);
  for (const model of models) {
    const api = effectiveModelApi(model, providerApi);
    if (api) add(modelPurpose(model, providerApi), api, model.baseUrl?.trim() || endpoint);
  }
  return lines;
}

/** Count models per purpose, in `MODEL_PURPOSES` order, skipping empty ones. */
export function purposeCounts(models: ReadonlyArray<{ readonly kind?: ModelKind | undefined; readonly api?: string | undefined }>, providerApi?: string): Array<[ModelPurpose, number]> {
  const counts = new Map<ModelPurpose, number>();
  for (const model of models) {
    const purpose = modelPurpose(model, providerApi);
    counts.set(purpose, (counts.get(purpose) ?? 0) + 1);
  }
  return MODEL_PURPOSES.flatMap(purpose => counts.has(purpose) ? [[purpose, counts.get(purpose)!] as [ModelPurpose, number]] : []);
}
