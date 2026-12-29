import type { ModelAntigravityReadiness, ModelAuthDeviceCode, ModelAuthProvider, ModelProviderRoster, ModelSystemTemplateInspection, ModelSystemTemplatesList } from "@omp-studio/studio-protocol";
import type { ModelAvailability } from "@omp-studio/client-contract";

export const PREVIEW_MODEL_AUTH: ModelAuthProvider[] = [
  { id: "github-copilot", name: "GitHub Copilot", available: true, authenticated: false, kind: "oauth", credentials: [] },
  { id: "google-ai-ultra", loginVariant: "google-ai-ultra", name: "Google AI Ultra", available: true, authenticated: true, kind: "oauth", deviceBoundDays: 7, authStatus: "quota-exhausted", quotaExhausted: {}, credentials: [] },
  { id: "inception", name: "Inception", available: true, authenticated: false, kind: "api-key", credentials: [],
    deprecation: { status: "sunsetting", sunsetDate: "2026-12-29T00:00:00.000Z" } },
  { id: "anthropic-long-lived", name: "Anthropic (1-year token)", available: true, authenticated: true, kind: "oauth", credentialProvider: "anthropic", loginVariant: "anthropic-year", credentials: [{ id: -1, label: "mira@studio.dev", type: "oauth" }] },
  { id: "openrouter", name: "OpenRouter", available: true, authenticated: true, kind: "oauth", credentials: [{ id: -8, label: "Studio", type: "oauth" }] },
  { id: "kiro", name: "Kiro", available: true, authenticated: true, kind: "oauth", loginBehavior: "add-account", credentials: [{ id: -5, label: "Studio · Builder ID", type: "oauth" }, { id: -6, label: "Team · IAM Identity Center", type: "oauth" }] },
  { id: "anthropic", name: "Anthropic", available: true, authenticated: true, kind: "oauth", credentials: [{ id: -1, label: "mira@studio.dev", type: "oauth" }] },
  { id: "antigravity-cli", name: "Antigravity CLI", available: true, authenticated: true, kind: "oauth", credentials: [{ id: -4, label: "mira@studio.dev", type: "oauth" }] },
  { id: "openai-codex", name: "OpenAI Codex", available: true, authenticated: true, kind: "oauth", credentials: [{ id: -5, label: "mira@studio.dev", type: "oauth" }], paused: true, pauseReason: "Usage limit reached on 2026-11-15 09:12. Requests stay paused until you resume them." },
  { id: "opencode-go", name: "OpenCode Go", available: true, authenticated: false, kind: "api-key", credentials: [] },
  { id: "opencode-zen", name: "OpenCode Zen", available: true, authenticated: false, kind: "api-key", credentials: [] },
  { id: "liquid", name: "Liquid AI", available: true, authenticated: true, kind: "api-key", credentials: [{ id: -2, label: "API key", type: "api_key" }] },
  { id: "subq", name: "SubQ", available: true, authenticated: true, kind: "api-key", credentialSource: "api_key", credentials: [{ id: -9, label: "API key", type: "api_key" }] },
  { id: "sarvam", name: "Sarvam Token Factory", available: true, authenticated: false, kind: "api-key", credentials: [] },
  { id: "neuralwatt", name: "Neuralwatt", available: true, authenticated: false, kind: "api-key", credentials: [] },
  { id: "typesafe", name: "TypeSafe", available: true, authenticated: false, kind: "api-key", credentials: [] },
  { id: "otari", loginVariant: "otari-region", name: "Otari", available: true, authenticated: true, kind: "api-key", credentials: [{ id: -3, label: "Studio workspace key", type: "api_key" }] },
  { id: "google-antigravity", name: "Google Antigravity", available: true, authenticated: false, kind: "oauth", credentials: [], warning: "Google's Antigravity terms do not allow third-party sign-in. Accounts may be suspended. Use a Gemini API key or Vertex AI for an account you depend on." },
];
export const PREVIEW_DEVICE_CODES: Partial<Record<string, ModelAuthDeviceCode>> = {
  "github-copilot": { userCode: "DEMO-1234", url: "" },
  kiro: { userCode: "DEMO-1234", url: "" },
};
/** Demo readiness only; a real `ready` never implies paid inference or quota was checked. */
export const PREVIEW_ANTIGRAVITY_READINESS: ModelAntigravityReadiness = {
  providerId: "antigravity-cli", installed: true, authenticated: true, bridgeReady: true, status: "ready", version: "1.5.9", source: "managed",
};
export function previewModelAvailability(total: number): ModelAvailability {
  return { status: "verified", source: "runtime", sessionId: "preview", version: "demo-gen-7c49c11a", total, truncated: false };
}
export const PREVIEW_SYSTEM_TEMPLATES: ModelSystemTemplatesList = {
  sessionId: "preview", version: "preview-v1", bindings: [
    { pattern: "claude", file: "~/studio-prompts/claude.md", source: "global", editable: true, effective: true },
    { pattern: "openai/gpt", file: "~/studio-prompts/gpt.md", source: "global", editable: true, effective: true },
  ],
};
/** Pre-rendered fixture: preview never runs a second model-pattern matcher or Handlebars engine. */
export function previewSystemTemplateInspection(selector: string): ModelSystemTemplateInspection {
  return {
    selector,
    selection: { source: "model-template", pattern: "claude", path: "~/studio-prompts/claude.md", matchedTemplate: { pattern: "claude", path: "~/studio-prompts/claude.md" } },
    preview: "You are a coding assistant.\n\n- read\n- edit\n- bash\n\nWork in the OMP Studio workspace.",
    truncated: false,
  };
}
const PREVIEW_ROSTER_MODELS: Readonly<Record<string, ModelProviderRoster["models"]>> = {
  subq: [
    { provider: "subq", selector: "subq/subq-savant-1.4", name: "SubQ Savant 1.4", kind: "chat", api: "openai-completions", reasoning: true, image: true, tools: true, contextWindow: 4000000 },
    { provider: "subq", selector: "subq/subq-snap-1.3", name: "SubQ Snap 1.3", kind: "judge", api: "subq-systemone", reasoning: false, image: true, tools: false, contextWindow: 393216 },
  ],
  liquid: [
    { provider: "liquid", selector: "liquid/d1.1", name: "d1.1", kind: "judge", api: "liquid-systemone", reasoning: false, image: true, tools: false, contextWindow: 65536 },
    { provider: "liquid", selector: "liquid/d1-ultra", name: "d1-ultra", kind: "judge", api: "liquid-systemone", reasoning: false, image: true, tools: false, contextWindow: 32768 },
  ],
  openrouter: [
    { provider: "openrouter", selector: "openrouter/openai/gpt-5.1", name: "GPT-5.1", kind: "chat", api: "openai-completions", transport: "pi-native", reasoning: true, image: true, tools: true, contextWindow: 400000 },
  ],
  otari: [
    { provider: "otari", selector: "otari/deepseek/deepseek-v4.1-flash", name: "DeepSeek workspace model", kind: "chat", api: "openai-completions", reasoning: true, image: false, tools: true, contextWindow: 131072 },
  ],
  "opencode-go": [
    { provider: "opencode-go", selector: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", kind: "chat", api: "openai-completions", reasoning: true, image: true, tools: true },
  ],
  "opencode-zen": [
    { provider: "opencode-zen", selector: "opencode-zen/claude-sonnet-4-6", name: "Claude Sonnet 4.6", kind: "chat", api: "anthropic-messages", reasoning: true, image: true, tools: true },
  ],
};

export function previewProviderRoster(providerId: string): ModelProviderRoster {
  return { providerId, authenticated: true, authoritative: true, status: "ready", models: PREVIEW_ROSTER_MODELS[providerId] ?? [] };
}
