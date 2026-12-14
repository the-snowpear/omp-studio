import type { ModelProviderStatus } from "@omp-studio/client-contract";

type DisplayStatus = ModelProviderStatus | "unverified" | "no-models";
export const STATUS_META: Record<DisplayStatus, { label: string; chip: string; dot: string }> = {
  available: { label: "Available", chip: "green", dot: "green" },
  "not-authenticated": { label: "Not Authenticated", chip: "amber", dot: "amber" },
  disabled: { label: "Disabled", chip: "gray", dot: "" },
  offline: { label: "Offline", chip: "red", dot: "red" },
  unverified: { label: "Unverified", chip: "gray", dot: "gray" },
  "no-models": { label: "No available models", chip: "amber", dot: "amber" },
  "auth-expired": { label: "Authentication Expired", chip: "amber", dot: "amber" },
  "config-error": { label: "Configuration Error", chip: "red", dot: "red" },
  "connection-failed": { label: "Connection Failed", chip: "red", dot: "red" },
};

// 原生 = OMP 内置/运行时解析；第三方 = 用户自定义/扩展。
export const SOURCE_GROUP = (source: string): "native" | "third" =>
  source === "builtin" || source === "runtime" ? "native" : "third";

const BUILTIN_ROLE_DESC_KEYS: Record<string, string> = {
  default: "modelConfig.roleDescDefault",
  smol: "modelConfig.roleDescFast",
  slow: "modelConfig.roleDescThinking",
  vision: "modelConfig.roleDescVision",
  plan: "modelConfig.roleDescArchitect",
  designer: "modelConfig.roleDescDesigner",
  commit: "modelConfig.roleDescCommit",
  tiny: "modelConfig.roleDescTiny",
  task: "modelConfig.roleDescSubtask",
  advisor: "modelConfig.roleDescAdvisor",
  widget: "modelConfig.roleDescWidget",
  memory: "modelConfig.roleDescMemory",
  image: "modelConfig.roleDescImage",
  web: "modelConfig.roleDescWeb",
  speech: "modelConfig.roleDescSpeech",
  dictation: "modelConfig.roleDescDictation",
  judge: "modelConfig.roleDescJudge",
};

const PRESET_GROUP_EN: Record<string, string> = {
  "官方 / 主流": "Official / Popular",
  "Gateway / 聚合": "Gateway / Aggregators",
  "本地": "Local",
  "更多 Provider": "More Providers",
};

const PRESET_NAME_EN: Record<string, string> = {
  zhipu: "Zhipu",
};

const PRESET_DESC_EN: Record<string, string> = {
  mistral: "Mistral Vibe browser login or API key",
  devin: "Import Devin CLI credentials or use Windsurf enterprise account",
  "muse-code": "Muse Spark subscription, account model discovery, and quota",
  anthropic: "Official Claude model API",
  openai: "Official GPT model API",
  "openai-codex": "Codex subscription quota (ChatGPT account)",
  "google-gemini": "Official Gemini model API",
  "gemini-cli": "Gemini Code Assist subscription",
  xai: "Grok model family",
  groq: "High-speed inference (Llama / Mixtral)",
  deepseek: "DeepSeek V / R series",
  moonshot: "Kimi K series models",
  modular: "Modular Cloud models and native reasoning parameters",
  commandcode: "Native OpenAI / Anthropic routing, discovery, and pricing",
  openrouter: "Access multiple providers with one key",
  "github-copilot": "Copilot subscription quota",
  litellm: "Self-hosted unified model proxy",
  ollama: "Local model server; auto-discovers pulled models",
  "lm-studio": "Local OpenAI-compatible server",
  "llama.cpp": "llama-server OpenAI-compatible endpoint",
  qwen: "Official Qwen (Tongyi Qianwen) API",
  zhipu: "GLM series models",
  fireworks: "Fireworks AI hosted inference",
  siliconflow: "SiliconFlow model cloud",
};

export function formatPresetGroup(group: string, zh: boolean): string {
  return zh ? group : (PRESET_GROUP_EN[group] ?? group);
}

export function formatPresetName(id: string, name: string, zh: boolean): string {
  return zh ? name : (PRESET_NAME_EN[id] ?? name);
}

export function formatPresetDesc(id: string, desc: string, zh: boolean): string {
  return zh ? desc : (PRESET_DESC_EN[id] ?? desc);
}

export function formatRoleDesc(role: { id: string; desc: string; builtin?: boolean }, t: (k: string) => string): string {
  const key = BUILTIN_ROLE_DESC_KEYS[role.id];
  if (role.builtin && key) {
    return t(key);
  }
  return role.desc;
}

const PROVIDER_STATUS_DETAIL_KEYS: Record<string, string> = {
  "OMP 已解析到可用模型": "modelConfig.statusOmpResolved",
  "Available models resolved by OMP": "modelConfig.statusOmpResolved",
  "已从 models.yml 读取": "modelConfig.statusReadFromModelsYml",
  "Read from models.yml": "modelConfig.statusReadFromModelsYml",
  "已在 disabledProviders 中禁用": "modelConfig.statusDisabledInConfig",
  "Disabled in disabledProviders": "modelConfig.statusDisabledInConfig",
  "已禁用": "modelConfig.statusDisabled",
  "Disabled": "modelConfig.statusDisabled",
  "尚未登录": "modelConfig.statusNotLoggedIn",
  "Not logged in": "modelConfig.statusNotLoggedIn",
  "尚未配置凭据": "modelConfig.statusNoCredentials",
  "Credentials not configured": "modelConfig.statusNoCredentials",
  "已登录 · 演示账号": "modelConfig.statusDemoAccount",
  "Logged in · Demo Account": "modelConfig.statusDemoAccount",
  "已登录": "modelConfig.statusLoggedIn",
  "Logged in": "modelConfig.statusLoggedIn",
  "演示 · 未写入 Host": "modelConfig.statusDemoNoHost",
  "Demo · Not written to Host": "modelConfig.statusDemoNoHost",
  "API Key 已保存": "modelConfig.statusApiKeySaved",
  "API Key saved": "modelConfig.statusApiKeySaved",
  "本地服务未运行": "modelConfig.statusLocalServiceNotRunning",
  "Local service offline": "modelConfig.statusLocalServiceNotRunning",
};

export function formatProviderStatusDetail(detail: string | undefined, t: (k: string) => string, marks = true, zh = false): string {
  if (!detail) return "";
  const normalized = detail.replace(/^(?:Demo|演示)\s*·\s*/u, "");
  if (!marks) {
    if (detail === "已登录 · 演示账号" || detail === "Logged in · Demo Account") return t("modelConfig.statusLoggedIn");
    if (normalized === "Not written to Host" || normalized === "未写入 Host") return "";
  }
  const key = PROVIDER_STATUS_DETAIL_KEYS[marks ? detail : normalized];
  if (key) return t(key);
  const normalizedKey = PROVIDER_STATUS_DETAIL_KEYS[normalized];
  const text = normalizedKey ? t(normalizedKey) : normalized;
  return marks && normalized !== detail ? `${zh ? "演示" : "Demo"} · ${text}` : text;
}
