// Development-only acceptance surface. All Runtime traffic terminates in this local port.
import { useMemo, useRef, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { EvaluationSpec, SettingsRegistryScope, SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { ProviderEngineFields } from "../models/config/ProviderEngineFields";
import { EvaluationConfig } from "../evaluation/EvaluationConfig";
import { emptyEvaluation } from "../evaluation/model";
import { EVALUATION_PREVIEW_CONTEXT } from "../preview/evaluationPreview";
import { previewBenchmarkAccounts } from "../preview/benchmarksPreview";
import { ProcessDiagnosticsPane } from "../diagnostics/ProcessDiagnosticsPane";
import { PREVIEW_PROCESS_DIAGNOSTICS, previewDebugCapture } from "../preview/diagnosticsPreview";
import { LiveAudioPane } from "../media/LiveAudioPane";
import { getPreviewLiveAudio } from "../preview/liveAudioPreview";
import { getPreviewDictationConfiguration } from "../preview/dictationPreview";
import { PREVIEW_FEATURE_SETTINGS } from "../preview/featureSettingsPreview";
import { DictationSettingsPane } from "../settings/DictationSettingsPane";
import { SettingsRegistryPane, SettingsRegistryProvider } from "../settings/registry/SettingsRegistryPane";
import { changeSettingsRegistryPreview, createSettingsRegistryPreview } from "../settings/registry/settingsRegistryPreview";
import { ToolInterceptorRulesEditor } from "../settings/ToolInterceptorRulesEditor";
import { ToolBody } from "../conversation/ToolBody";
import type { ToolView } from "../conversation/conversationViewModel";
import { InternalResourceRouter } from "../content/resourceRoutes";
import { ContentView } from "../content";
import { ResourceReader } from "../capabilities/ResourcesPane";
import { readPreviewResource } from "../preview/resourcesPreview";
import { AccountStatusPane } from "../models/AccountStatusPane";
import { getPreviewAccountStatus } from "../preview/accountsPreview";
import "../evaluation/evaluation.css";
import "../styles/diagnostics.css";
import "../styles/models-roles.css";
import "../media/mediaWorkbench.css";

const sessionId = "m6-controlled";
const ids = ["settings.registry.read", "settings.value.set", "settings.override.clear", "preferences.features.get",
  "preferences.features.set", "dictation.inspect", "diagnostics.debug.status", "diagnostics.debug.capture",
  "accounts.status", "resource.read"];
const capabilities = { capabilities: ids.map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
const context = { sessionId, available: true, capabilities };
const voiceSettingsExcluded = new Set(createSettingsRegistryPreview()
  .filter(item => item.id !== "speech.cloud" && item.id !== "live.sleepPrevention").map(item => item.id));

function createControlledClient(language: { current: boolean }): StudioClient {
  let registry = createSettingsRegistryPreview();
  let base = structuredClone(registry);
  let features = structuredClone(PREVIEW_FEATURE_SETTINGS);
  const commands: Record<string, unknown> = {};
  return {
    query: async (name: string) => {
      if (name === "capabilities.get") return capabilities;
      if (name === "live.webrtc.status") return getPreviewLiveAudio(language.current);
      if (name === "models.provider.iconPreview") {
        const image = readPreviewResource("attachment://1", 0, undefined, language.current).image!;
        return { image: `data:${image.mimeType};base64,${image.data}` };
      }
      throw new Error(`Unsupported acceptance query: ${name}`);
    },
    command: async (name: string, input: Record<string, any>) => {
      let result: unknown;
      if (name === "settings.registry.read") result = { items: registry };
      else if (name === "settings.value.set" || name === "settings.override.clear") {
        const next = changeSettingsRegistryPreview(registry, base, input.id, input.scope as SettingsRegistryScope,
          name === "settings.value.set" ? input.value : undefined);
        registry = next.items; base = next.base;
        result = registry.find(item => item.id === input.id);
      } else if (name === "preferences.features.get") result = { settings: features };
      else if (name === "preferences.features.set") {
        features = features.map(row => row.key === input.key ? { ...row, value: input.value, source: input.scope } : row);
        result = { settings: features };
      } else if (name === "dictation.inspect") result = getPreviewDictationConfiguration(language.current);
      else if (name === "diagnostics.debug.status") result = PREVIEW_PROCESS_DIAGNOSTICS;
      else if (name === "diagnostics.debug.capture") result = previewDebugCapture(input.capture.kind);
      else if (name === "accounts.status") result = getPreviewAccountStatus(language.current);
      else if (name === "benchmarks.accounts.read") result = previewBenchmarkAccounts(input.providerId);
      else if (name === "resource.read") result = readPreviewResource(input.uri, 0, undefined, language.current);
      else if (name === "live.audio.status") result = getPreviewLiveAudio(language.current);
      else throw new Error(`Unsupported acceptance operation: ${name}`);
      const requestId = String(Object.keys(commands).length);
      commands[requestId] = { status: "completed", result: { result } };
      return { requestId };
    },
    getState: () => ({ commands }),
    subscribe: () => () => {},
  } as unknown as StudioClient;
}

const tool = (id: string, toolName: string, output: string, op?: string): ToolView => ({
  toolCallId: id, toolName, status: "failed", ...(op ? { arguments: { op }, status: "succeeded" } : {}),
  result: { type: "toolResult", toolCallId: id, toolName, isError: !op, output },
});

export function M6MigrationHarness() {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const language = useRef(zh); language.current = zh;
  const client = useMemo(() => createControlledClient(language), []);
  const [engine, setEngine] = useState("vllm"), [icon, setIcon] = useState("provider:openai");
  const [wm, setWm] = useState<EvaluationSpec>(() => emptyEvaluation("wm-bench"));
  const [size, setSize] = useState<EvaluationSpec>(() => emptyEvaluation("size-bench"));
  const [rules, setRules] = useState<SettingsRegistryValue>([{ tools: ["eval"], suggestedTool: "bash", whenPolicy: "prompt", message: "Use bash for direct shell commands." }]);
  const [uri, setUri] = useState("");
  const t = (cn: string, en: string) => zh ? cn : en;
  return <main style={{ maxWidth: 1080, margin: "24px auto", padding: 24, display: "grid", gap: 28 }}>
    <header><p className="feature-eyebrow">OMP 19.4.3 · M6</p><h1>{t("产品能力验收", "Product capability checks")}</h1>
      <p className="small muted">{preview ? (marks ? t("演示数据", "Demo data") : "") : t("受控真实路径 · 本地隔离端口", "Controlled Real · isolated local port")}</p>
      <nav aria-label={t("验收数据模式", "Acceptance data mode")} style={{ display: "flex", gap: 16 }}>
        <a href="?surface=m6">{t("受控真实路径", "Controlled Real")}</a><a href="?surface=m6&preview=1&marks=on">{t("预览 · 显示标记", "Preview · marks on")}</a><a href="?surface=m6&preview=1&marks=off">{t("预览 · 隐藏标记", "Preview · marks off")}</a>
      </nav>
    </header>
    <section aria-label={t("供应商引擎与图标", "Provider engine and icons")}><h2>{t("供应商引擎与图标", "Provider engine and icons")}</h2>
      <ProviderEngineFields client={client} preview={preview} id="openai" type={engine} icon={icon} onType={setEngine} onIcon={setIcon} />
    </section>
    <details><summary>WM / Size Bench</summary>{[wm, size].map((spec, index) => <section key={spec.kind}><h2>{spec.kind}</h2>
      <EvaluationConfig spec={spec} onChange={index ? setSize : setWm} context={EVALUATION_PREVIEW_CONTEXT} client={client} workspaceId={undefined} currentSessionId={sessionId} preview={preview} t={t} />
    </section>)}</details>
    <ProcessDiagnosticsPane client={client} context={context} active />
    <section><h2>{t("语音与云端朗读", "Voice and cloud vocalization")}</h2>
      <SettingsRegistryProvider client={client} context={context}><SettingsRegistryPane group="voice" exclude={voiceSettingsExcluded} /></SettingsRegistryProvider>
      <LiveAudioPane client={client} sessionId={sessionId} available />
      <DictationSettingsPane client={client} context={context} visible />
    </section>
    <AccountStatusPane client={client} sessionId={sessionId} capabilities={capabilities} standalone />
    <section><h2>{t("工具拦截规则", "Tool interceptor rules")}</h2>
      <ToolInterceptorRulesEditor label={t("工具拦截规则", "Tool interceptor rules")} value={rules} disabled={false} save={setRules} />
    </section>
    <InternalResourceRouter.Provider value={{ preview, read: setUri }}>
      <section><h2>{t("工具结果与内部资源", "Tool results and internal resources")}</h2>
        <ToolBody tool={tool("m6-policy", "eval", 'Tool "eval" is blocked by tool policy.\nReason: Use a direct shell invocation.\n(Suggested tool: `bash`)')} />
        <ToolBody tool={tool("m6-refusal", "bash", "Denied by user")} />
        <ToolBody tool={tool("m6-gitlab", "gitlab", "# Merge requests\n\n- !41 Fix rendering\n\n[Inspect diff](mr://gitlab.example.com/group/project/41/diff/all)", "search_mrs")} />
        <ContentView preset="main-conversation" text="[Git](git://status) · [Session](session://) · [GitLab MR](mr://gitlab.example.com/group/project/41)" />
        {uri ? <ResourceReader key={uri} client={client} sessionId={sessionId} available initialUri={uri} /> : null}
      </section>
    </InternalResourceRouter.Provider>
  </main>;
}
