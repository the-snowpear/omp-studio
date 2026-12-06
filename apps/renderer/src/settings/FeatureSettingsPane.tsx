import { FEATURE_SETTINGS_DEFINITIONS, type Definition, type FeatureGroup as Group } from "./registry/featureDefinitions";
import { BashRulesEditor } from "./BashRulesEditor";
import { AppSelect } from "../AppSelect";
import { useEffect, useState } from "react";
import type { FeatureSettingKey, FeatureSettingRow, FeatureSettingValue } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useHasSettingsScope, useSettingsScope } from "./SettingsScope";
import { SettingRow, Switch, settingSourceBadge } from "./SettingRow";
import { useFeatureSettings, type FeatureSettingsProps } from "./useFeatureSettings";
import "./featureSettings.css";
import { ComputerSettings } from "../computer/ComputerSettings";
import { TaskDelegationSettings } from "./TaskDelegationSettings";

const TITLES: Record<Group, [string, string]> = { files: ["分析引擎路径", "Analysis engine paths"], models: ["模型连接与回退", "Model connections and fallbacks"], experimental: ["实验功能", "Experimental features"], permissions: ["目录与扩展权限", "Folder and extension permissions"], interaction: ["消息建议", "Message suggestions"], context: ["上下文与回退", "Context and fallback"], tasks: ["任务与工作区策略", "Task and workspace policy"], voice: ["本地语音速度", "Local speech speed"], dictation: ["语音输入", "Voice input"], maintenance: ["会话存储策略", "Session storage policy"], auxiliary: ["辅助模型请求", "Auxiliary model requests"], shell: ["Shell 与 Bash 审批", "Shell and Bash approval"] };

export function FeatureSettingsPane(props: FeatureSettingsProps & { group: Group; keys?: readonly FeatureSettingKey[]; excludeKeys?: readonly FeatureSettingKey[]; onSaved?(): void }) {
  const state = useFeatureSettings(props), { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const [scope, setScope] = useSettingsScope();
  const sharedScope = useHasSettingsScope();
  const save = async (key: FeatureSettingKey, value: FeatureSettingValue) => { await state.save(key, value, scope); props.onSaved?.(); };
  const clear = async (key: FeatureSettingKey) => { await state.clear(key); props.onSaved?.(); };
  return <section className="feature-settings" aria-label={TITLES[props.group][zh ? 0 : 1]}>
    <header className="feature-settings-head"><div><span className="feature-eyebrow">{zh ? "运行偏好" : "RUNTIME PREFERENCES"}{state.preview && marks ? zh ? " · 演示" : " · DEMO" : ""}</span><h3>{TITLES[props.group][zh ? 0 : 1]}</h3></div>
      {!sharedScope ? <label className="small muted">{zh ? "保存到" : "Save to"}<AppSelect className="select" aria-label={zh ? "新功能设置保存范围" : "Feature settings scope"} value={scope} disabled={state.busy} onChange={event => setScope(event.target.value as typeof scope)}><option value="global">{zh ? "用户配置" : "User settings"}</option><option value="session">{zh ? "当前会话" : "This session"}</option></AppSelect></label> : null}
    </header>
    {!state.enabled ? <p className="feature-status">{zh ? "连接支持此功能的 Runtime 后可配置。" : "Connect a compatible Runtime to configure these features."}</p> : state.loading ? <p className="feature-status" role="status">{zh ? "正在读取生效配置…" : "Reading effective settings…"}</p> : null}
    {state.enabled && !state.supports("preferences.features.set") ? <p className="feature-status">{zh ? "当前 Runtime 只提供读取。" : "This Runtime provides read-only settings."}</p> : null}
    {props.group === "tasks" && (!props.keys || props.keys.some(key => key === "task.steps" || key === "task.autoParallel")) && !(props.excludeKeys?.includes("task.steps") && props.excludeKeys.includes("task.autoParallel")) ? <TaskDelegationSettings rows={state.rows} disabled={!state.enabled || !state.supports("preferences.features.set") || state.busy || state.loading} zh={zh} save={(key, value) => void save(key, value)} clear={key => void clear(key)} {...(props.keys ? { keys: props.keys } : {})} {...(props.excludeKeys ? { excludeKeys: props.excludeKeys } : {})} /> : null}
    {FEATURE_SETTINGS_DEFINITIONS.filter(item => !item.key.startsWith("computer.") && item.key !== "task.steps" && item.key !== "task.autoParallel" && item.group === props.group && (!props.keys || props.keys.includes(item.key)) && !props.excludeKeys?.includes(item.key)).map(definition => <FeatureRow key={definition.key} definition={definition} scope={scope} row={state.rows.find(row => row.key === definition.key)} disabled={!state.enabled || !state.supports("preferences.features.set") || state.busy || state.loading} zh={zh} save={value => void save(definition.key, value)} clear={() => void clear(definition.key)} />)}
    {props.group === "tasks" && (!props.keys || props.keys.some(key => key.startsWith("computer."))) ? <ComputerSettings client={props.client} context={props.context} visible={props.visible} {...(props.onSaved ? { onSaved: props.onSaved } : {})} /> : null}
    {state.error ? <p role="alert" className="feature-error">{state.error}</p> : null}
    {state.notice && (marks || !state.preview) ? <p role="status" className="feature-status">{state.preview ? zh ? "演示设置已更新。" : "Demo settings updated." : zh ? "已保存。界面显示当前生效值；项目或会话覆盖仍优先。" : "Saved. Effective values are shown; project and session overrides still take precedence."}</p> : null}
  </section>;
}
function FeatureRow({ definition: d, scope, row, disabled, zh, save, clear }: { definition: Definition; scope: "global" | "session"; row?: FeatureSettingRow | undefined; disabled: boolean; zh: boolean; save(value: FeatureSettingValue): void; clear(): void }) {
  const [draft, setDraft] = useState("");
  const [jsonError, setJsonError] = useState(false);
  useEffect(() => { setDraft(d.key === "task.agentPrewalkAuto" ? JSON.stringify(row?.value ?? {}, null, 2) : Array.isArray(row?.value) ? row.value.join("\n") : String(row?.value ?? "")); }, [row?.value]);
  const label = zh ? d.zh : d.en;
  return <SettingRow wide={d.rules === true} label={label} desc={zh ? d.hint : d.hintEn} source={settingSourceBadge(row?.source)}>
    <div className={d.rules ? "feature-control is-wide" : "feature-control"}>
      {d.key === "task.agentPrewalkAuto" ? <>
        <textarea className="input mono" aria-label={label} rows={4} disabled={disabled || !row} value={draft}
          onChange={event => { setDraft(event.target.value); setJsonError(false); }} />
        <button className="btn small outline" disabled={disabled || !row} onClick={() => {
          try { save(JSON.parse(draft)); }
          catch { setJsonError(true); }
        }}>{zh ? "保存规则" : "Save rules"}</button>
        {jsonError && <p role="alert">{zh ? "请检查 JSON 语法。" : "Check the JSON syntax."}</p>}
      </> : d.rules ? <>
        <p className="feature-status">{scope === "global"
          ? zh ? "只编辑用户配置中原始的规则；项目规则不会被复制进来，路径分组保留原结构。" : "Edit only rules authored in user settings. Project rules are not copied in; path groups keep their structure."
          : zh ? "只编辑当前会话的规则覆盖；保存会替代继承规则，清除会话覆盖可恢复继承。" : "Edit this session's rule override. Saving replaces inherited rules; clear the session override to inherit again."}</p>
        {!row?.editableValues ? <p className="feature-status">
          {zh ? "此 Runtime 未提供分层规则，暂时只读。请升级 Runtime 后编辑。" : "This Runtime does not expose authored rule layers. Read-only until the Runtime is upgraded."}
        </p> : null}
        <BashRulesEditor key={scope} value={row?.editableValues ? row.editableValues[scope] : row?.value}
          disabled={disabled || !row?.editableValues} zh={zh} label={label} save={save} />
      </> : d.key === "contextFiles.extra" || d.list ? <>
        <textarea className="input" rows={3} aria-label={label} value={draft} disabled={disabled || !row}
          placeholder="AGENTS.local.md" onChange={event => setDraft(event.target.value)} />
        <button className="btn small outline" disabled={disabled || !row}
          onClick={() => save(draft.split(/\r?\n/u).map(line => line.trim()).filter(Boolean))}>
          {zh ? d.list ? "保存列表" : "保存文件名" : d.list ? "Save list" : "Save filenames"}
        </button>
      </> : d.text ? <div className="feature-number">
        <input className="input" aria-label={label} disabled={disabled || !row} value={draft}
          onChange={event => setDraft(event.target.value)} />
        <button className="btn small outline" disabled={disabled || !row || draft.trim() === (row.value ?? "")}
          onClick={() => save(draft.trim())}>{zh ? "应用" : "Apply"}</button>
      </div> : d.options ? <AppSelect className="select" aria-label={label} disabled={disabled || !row}
        value={String(row?.value ?? "")} onChange={event => save(event.target.value)}>
        {!row ? <option value="">—</option> : null}
        {d.options.map(([value, cn, en]) => <option key={value} value={value}>{zh ? cn : en}</option>)}
      </AppSelect> : d.min !== undefined ? <div className="feature-number">
        <input className="input" type="number" aria-label={label} min={d.min} max={d.max} step={d.step}
          disabled={disabled || !row} value={draft} onChange={event => setDraft(event.target.value)} />
        <button className="btn small outline" disabled={disabled || !row || !draft}
          onClick={() => save(Number(draft))}>{zh ? "应用" : "Apply"}</button>
      </div> : <Switch label={label} disabled={disabled || !row} checked={row?.value === true} onChange={save} />}
      {row?.source === "runtime" ? <button className="btn small ghost" disabled={disabled} onClick={clear}>{zh ? "清除会话覆盖" : "Clear session override"}</button> : null}
    </div>
  </SettingRow>;
}
