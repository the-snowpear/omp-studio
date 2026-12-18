import type { ModelAuthType } from "@omp-studio/client-contract";

export function getModelAuthTypes(zh: boolean): ReadonlyArray<{ id: ModelAuthType; label: string; hint: string }> {
  return [
    { id: "oauth", label: "OMP Login / OAuth", hint: zh ? "用 omp login 写入本机凭据" : "Write local credentials with omp login" },
    { id: "api-key", label: "API Key", hint: zh ? "密钥写入 models.yml" : "Write secret to models.yml" },
    { id: "env", label: "Environment Variable", hint: zh ? "从环境变量读取，不写密钥" : "Read from environment variable without saving secrets" },
    { id: "command", label: "External Command", hint: zh ? "用命令取密，Secret 不落盘" : "Fetch secret via command without writing to disk" },
    { id: "none", label: zh ? "无需认证" : "No authentication", hint: zh ? "适用于 Ollama 等本地服务" : "For local services such as Ollama" },
  ];
}

export const MODEL_THINKING = [
  { id: "off", label: "Off" },
  { id: "minimal", label: "Minimal" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
  { id: "max", label: "Max" },
  { id: "persistent", label: "Persistent" },
] as const;
