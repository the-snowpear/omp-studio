import { AppSelect } from "../../AppSelect";
import { Fragment, useEffect, useState } from "react";
import { GUI_SETTING_DEFINITIONS, GUI_SETTING_KEYS, type GuiSettingKey } from "@omp-studio/studio-protocol";
import type { StudioRuntimeSettingValue } from "@omp-studio/client-contract";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import type { RuntimeSettingsCtl } from "../tabs";
import { SettingRow, SettingSection, Switch } from "../SettingRow";
import { useHasSettingsScope, useSettingsScope } from "../SettingsScope";
import type { SettingsRegistryItem, SettingsRegistryScope, SettingsRegistryValue, FeatureSettingKey, FeatureSettingRow, FeatureSettingValue } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import type { NativePreferencesContext } from "../NativePreferencesPane";
import type { ActiveSettingsGroup } from "../catalog";
import { BashRulesEditor } from "../BashRulesEditor";
import { TaskDelegationSettings } from "../TaskDelegationSettings";
import { ComputerSettings } from "../../computer/ComputerSettings";
import { MemoryCredentialPane } from "../MemoryCredentialPane";
import { TodoBackendSettings } from "../TodoBackendSettings";
import { DictationSettingsPane } from "../DictationSettingsPane";
import { ToolInterceptorRulesEditor } from "../ToolInterceptorRulesEditor";

export function LegacyRuntimeRows({ runtime, names = GUI_SETTING_KEYS, title, inspectBackend }: {
  runtime?: RuntimeSettingsCtl | undefined;
  names?: readonly GuiSettingKey[] | undefined;
  title?: string | undefined;
  inspectBackend?: "mnemopi" | "hindsight" | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [scope, setScope] = useSettingsScope();
  const sharedScope = useHasSettingsScope();
  const backend = runtime?.preview ? runtime.previewValues?.["memory.backend"] ?? "off" : runtime?.snapshot?.["memory.backend"];
  const firstInspected = inspectBackend && backend !== inspectBackend ? names.find(key => key.startsWith(`${inspectBackend}.`)) : undefined;
  return <SettingSection title={title ?? (zh ? "运行与模型偏好" : "Runtime and model preferences")}>
    {!sharedScope ? <label className="small muted settings-scope">{zh ? "修改保存到 " : "Save changes to "}
      <AppSelect className="select" aria-label={zh ? "运行设置保存范围" : "Runtime setting scope"} value={scope} onChange={e => setScope(e.target.value as "global" | "session")}>
        <option value="global">{zh ? "用户配置" : "User configuration"}</option>
        <option value="session">{zh ? "仅当前会话" : "Current session only"}</option>
      </AppSelect>
    </label> : null}
    {names.filter(key => !key.startsWith("mnemopi.") && !key.startsWith("hindsight.") || key.startsWith("mnemopi.") && (backend === "mnemopi" || inspectBackend === "mnemopi" || backend === undefined && key === "mnemopi.scoping") || key.startsWith("hindsight.") && (backend === "hindsight" || inspectBackend === "hindsight")).map(key => <Fragment key={key}>
      {key === firstInspected ? <p className="small muted">{zh ? `当前未启用 ${inspectBackend}；以下配置在选择该后端后生效。` : `${inspectBackend} is not active; these settings apply when it is selected.`}</p> : null}
      <RuntimeSetting name={key} runtime={runtime} persist={scope === "global"} />
    </Fragment>)}
    {runtime?.error ? <p role="alert">{runtime.error}</p> : null}
  </SettingSection>;
}

function RuntimeSetting({ name, runtime, persist }: { name: GuiSettingKey; runtime?: RuntimeSettingsCtl | undefined; persist: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const definition = GUI_SETTING_DEFINITIONS[name];
  const preview = runtime?.preview === true;
  const value = preview
    ? (runtime?.previewValues?.[name] ?? definition.default)
    : persist
      ? (runtime?.activation?.configured[name] ?? runtime?.snapshot?.[name])
      : runtime?.snapshot?.[name];
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setDraft(definition.type === "strings" && Array.isArray(value) ? value.join("\n") : typeof value === "object" ? JSON.stringify(value ?? {}, null, 2) : String(value ?? "")); setError(""); }, [value, definition.type]);
  const enabled = preview || value !== undefined;
  const readOnly = enabled && !preview && runtime?.set === undefined;
  const globalOnly = name === "plan.defaultOnStartup";
  const disabled = !enabled || readOnly || runtime?.pendingKey !== undefined || (globalOnly && !persist);
  const source = preview ? "default" : runtime?.activation?.sources?.[name];
  const canOverride = source === "env" || source === "overlay";
  const label = zh ? definition.zh : definition.en;
  const save = (next: unknown) => {
    try {
      setError("");
      runtime?.set?.(name, next as StudioRuntimeSettingValue, persist);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const hint = "note" in definition ? (zh ? definition.note : definition.noteEn) : "";
  const higher = (persist && (source === "project" || source === "overlay" || source === "env" || source === "runtime")) || (!persist && canOverride);
  const restart = runtime?.activation?.restartRequired.includes(name);
  const effectiveNumber = typeof value !== "number" ? undefined : name === "read.defaultLimit" ? Math.max(1, Math.min(3000, value)) : name === "async.maxJobs" ? Math.max(1, Math.floor(Math.min(100, value))) : name === "mnemopi.recallLimit" ? Math.max(1, Math.floor(value)) : name === "mnemopi.injectionTokenLimit" ? Math.max(256, Math.floor(value)) : name === "tools.maxTimeout" && value <= 0 ? 0 : undefined;
  const optionLabel = (option: string) => {
    const translations: Record<string, [string, string]> = {
      "all": ["一次处理全部", "All at once"], "one-at-a-time": ["一次处理一条", "One at a time"],
      "immediate": ["立即", "Immediately"], "wait": ["当前工具完成后", "After the current tool"],
      "default": ["默认", "Default"], "friendly": ["友好", "Friendly"], "pragmatic": ["务实", "Pragmatic"],
      "none": ["不指定", "None"], "low": ["简洁", "Concise"], "medium": ["适中", "Balanced"], "high": ["详细", "Detailed"],
      "auto": ["自动", "Auto"], "off": ["关闭", "Off"],
      "local": ["本地摘要", "Local summaries"], "global": ["全局", "Global"], "per-project": ["按项目", "Per project"], "per-project-tagged": ["按项目并共享召回", "Per project with shared recall"],
      "prompt": ["重复提示", "Repeat prompt"], "compact": ["压缩后重复", "Compact and repeat"], "reset": ["新会话", "New session"], "branch": ["分支合并", "Branch merge"], "patch": ["补丁", "Patch"],
    };
    return translations[option]?.[zh ? 0 : 1] ?? option;
  };
  return <SettingRow label={label} desc={hint} source={!enabled ? "unavailable" : source === "global" ? "user" : source ?? "runtime"}
    reason={zh ? "连接支持此设置的 Runtime 后可配置。" : "Connect a Runtime that supports this setting."}>
    <div className="runtime-setting-control">
      {definition.type === "boolean" ? <Switch label={label} disabled={disabled} checked={value === true} onChange={save} /> :
        definition.type === "enum" ? <AppSelect className="select" aria-label={label} disabled={disabled} value={String(value ?? "")} onChange={e => save(e.target.value)}>
          {!enabled ? <option value="">—</option> : null}
          {definition.values.map(option => <option key={option} value={option} disabled={name === "spelling.autocomplete" && option === "apple" && !/Mac/i.test(navigator.platform)}>{optionLabel(option)}</option>)}
        </AppSelect> : <>
          {definition.type === "thresholds" || definition.type === "strings" ? <textarea className="input" aria-label={label} disabled={disabled} rows={3} value={draft} onChange={e => setDraft(e.target.value)} /> :
            <input className="input" aria-label={label} disabled={disabled} type={definition.type === "number" ? "number" : "text"} min={definition.type === "number" ? ("min" in definition ? definition.min : 0) : undefined} max={definition.type === "number" && "max" in definition ? definition.max : undefined} step={definition.type === "number" && "step" in definition ? definition.step : undefined} value={draft} onChange={e => setDraft(e.target.value)} />}
          <button className="btn small" disabled={disabled || (definition.type !== "string" && definition.type !== "strings" && draft.trim() === "")} onClick={() => { try { save(definition.type === "thresholds" ? JSON.parse(draft) : definition.type === "strings" ? draft.split(/\r?\n/u).map(line => line.trim()).filter(Boolean) : definition.type === "number" ? Number(draft) : draft); } catch (cause) { setError(String(cause)); } }}>{zh ? "应用" : "Apply"}</button>
        </>}
      {preview && marks ? <span className="small muted">{zh ? "演示" : "Demo"}</span> : null}
      {readOnly ? <span className="small muted">{zh ? "当前 Runtime 只提供读取" : "Read-only in this Runtime"}</span> : null}
      {globalOnly && !persist ? <span className="small muted">{zh ? "新会话默认模式只能保存到用户配置。" : "The new-session default can only be saved to user configuration."}</span> : null}
      {higher ? <span className="small muted">{zh ? "当前值被更高层配置覆盖：" : "Higher-priority value: "}{JSON.stringify(runtime?.snapshot?.[name])}</span> : null}
      {effectiveNumber !== undefined && effectiveNumber !== value ? <span className="small muted">{zh ? "Runtime 实际使用：" : "Effective Runtime value: "}{effectiveNumber}</span> : null}
      {name === "edit.mode" && runtime?.activation?.resolvedEditMode && runtime.activation.resolvedEditMode !== value ? <span className="small muted">{zh ? "当前模型实际使用：" : "Effective mode for this model: "}{runtime.activation.resolvedEditMode}</span> : null}
      {restart ? <span className="small muted">{zh ? "已保存，需重启 Runtime" : "Saved; Runtime restart required"}</span> : null}
      {error ? <span role="alert" className="small">{error}</span> : null}
    </div>
  </SettingRow>;
}

export const registryCustomSettingIds: ReadonlySet<string> = new Set([
  "task.steps", "task.autoParallel", "computer.enabled", "computer.display", "computer.maxWidth", "computer.maxHeight", "computer.takeover",
  "stt.enabled", "stt.language", "stt.submitTrigger", "todo.backend", "spelling.autocomplete",
]);

/** Keep specialized lifecycle/credential flows, not parallel generic writes to the same setting. */
export function RegistryCustomControls({ group, items, client, context, visible, runtime, memoryTargetId, onSaved, save, clear, onDictationModels }: {
  group: ActiveSettingsGroup; items: readonly SettingsRegistryItem[]; client?: StudioClient | undefined; context?: NativePreferencesContext | undefined;
  visible: boolean; runtime: RuntimeSettingsCtl; memoryTargetId: string | null; onSaved(): void;
  save(id: string, value: SettingsRegistryValue, scope: SettingsRegistryScope): Promise<boolean>;
  clear(id: string, scope: SettingsRegistryScope): Promise<boolean>;
  onDictationModels?: (() => void) | undefined;
}) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const [scope] = useSettingsScope();
  const props = { client, context, visible };
  const rows: FeatureSettingRow[] = items.filter(item => item.id === "task.steps" || item.id === "task.autoParallel").map(item => ({ key: item.id as FeatureSettingKey, value: item.effectiveValue as FeatureSettingValue, source: item.source }));
  switch (group) {
    case "tasks": return <><TaskDelegationSettings rows={rows} disabled={false} zh={zh} save={(id, value) => void save(id, value as SettingsRegistryValue, scope)} clear={id => void clear(id, "session")} /><ComputerSettings {...props} onSaved={onSaved} /></>;
    case "voice": return <DictationSettingsPane {...props} {...(onDictationModels ? { onModels: onDictationModels } : {})} />;
    case "files": return <TodoBackendSettings {...props} />;
    case "context": return <MemoryCredentialPane runtime={runtime} targetId={memoryTargetId} client={client} inspect />;
    default: return null;
  }
}
export function RegistryRuleControl({ item, scope, disabled, zh, label, save }: { item: SettingsRegistryItem; scope: SettingsRegistryScope; disabled: boolean; zh: boolean; label: string; save(value: SettingsRegistryValue): void }) {
  const { t } = useI18n();
  const value = item.editableLayers?.[scope] ?? [];
  return <div className="feature-control is-wide"><p className="feature-status">{t(item.editableLayers ? "settings.registry.inheritedRules" : "settings.registry.layersUnavailable")}</p>
    {item.id === "bash.patterns" ? <BashRulesEditor key={scope} value={value as FeatureSettingValue} disabled={disabled} zh={zh} label={label} save={next => save(next as SettingsRegistryValue)} />
      : item.id === "toolInterceptor.rules" ? <ToolInterceptorRulesEditor key={scope} value={value} disabled={disabled} label={label} save={save} />
      : <StructuredRulesEditor value={value} disabled={disabled} label={label} save={save} />}
  </div>;
}
function StructuredRulesEditor({ value, disabled, label, save }: { value: SettingsRegistryValue; disabled: boolean; label: string; save(value: SettingsRegistryValue): void }) {
  const { t } = useI18n();
  const serialized = JSON.stringify(value, null, 2);
  const [draft, setDraft] = useState(serialized), [error, setError] = useState(false);
  useEffect(() => { setDraft(serialized); setError(false); }, [serialized]);
  return <><textarea className="input mono" rows={5} aria-label={label} value={draft} disabled={disabled} onChange={event => { setDraft(event.target.value); setError(false); }} /><button className="btn small outline" disabled={disabled} onClick={() => { let parsed: SettingsRegistryValue; try { parsed = JSON.parse(draft) as SettingsRegistryValue; } catch { setError(true); return; } save(parsed); }}>{t("settings.registry.apply")}</button>{error ? <p role="alert">{t("settings.registry.jsonError")}</p> : null}</>;
}
