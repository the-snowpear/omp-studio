import { useEffect, useState } from "react";
import type { SettingsRegistryItem, SettingsRegistryScope, SettingsRegistryValue, FeatureSettingKey, FeatureSettingRow, FeatureSettingValue } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../../i18n";
import type { RuntimeSettingsCtl } from "../tabs";
import { useSettingsScope } from "../SettingsScope";
import type { NativePreferencesContext } from "../nativeContext";
import type { ActiveSettingsGroup } from "../catalog";
import { BashRulesEditor } from "../BashRulesEditor";
import { TaskDelegationSettings } from "../TaskDelegationSettings";
import { ComputerSettings } from "../../computer/ComputerSettings";
import { MemoryCredentialPane } from "../MemoryCredentialPane";
import { TodoBackendSettings } from "../TodoBackendSettings";
import { DictationSettingsPane } from "../DictationSettingsPane";
import { ToolInterceptorRulesEditor } from "../ToolInterceptorRulesEditor";

/** Keep specialized lifecycle/credential flows, not parallel generic writes to the same setting. */
export function RegistryCustomControls({ group, items, client, context, visible, disabled, loading, canWrite, canClear, runtime, memoryTargetId, onSaved, save, clear, onDictationModels }: {
  group: ActiveSettingsGroup; items: readonly SettingsRegistryItem[]; client?: StudioClient | undefined; context?: NativePreferencesContext | undefined; disabled: boolean;
  loading?: boolean | undefined; canWrite?: boolean | undefined; canClear?: boolean | undefined;
  visible: boolean; runtime: RuntimeSettingsCtl; memoryTargetId: string | null; onSaved(): void;
  save(id: string, value: SettingsRegistryValue, scope: SettingsRegistryScope): Promise<boolean>;
  clear(id: string, scope: SettingsRegistryScope): Promise<boolean>;
  onDictationModels?: (() => void) | undefined;
}) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const [scope] = useSettingsScope();
  const props = { client, context, visible };
  const rows: FeatureSettingRow[] = items.filter(item => item.id === "task.steps" || item.id === "task.autoParallel").map(item => ({ key: item.id as FeatureSettingKey, value: (item.editableLayers?.[scope] ?? item.configuredValue) as FeatureSettingValue, source: item.source }));
  switch (group) {
    case "tasks": return <><TaskDelegationSettings rows={rows} disabled={disabled} zh={zh} save={(id, value) => void save(id, value as SettingsRegistryValue, scope)} clear={id => void clear(id, "session")} /><ComputerSettings {...props} onSaved={onSaved} /></>;
    case "voice": {
      const dictation: FeatureSettingRow[] = items.filter(item => item.id === "stt.enabled" || item.id === "stt.language" || item.id === "stt.submitTrigger").map(item => ({ key: item.id as FeatureSettingKey, value: (item.editableLayers?.[scope] ?? item.configuredValue) as FeatureSettingValue, source: item.source }));
      return <DictationSettingsPane {...props} external={{ rows: dictation, disabled, loading, canWrite, canClear, save: (key, value) => save(key, value as SettingsRegistryValue, scope), clear: key => clear(key, "session") }} {...(onDictationModels ? { onModels: onDictationModels } : {})} />;
    }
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
