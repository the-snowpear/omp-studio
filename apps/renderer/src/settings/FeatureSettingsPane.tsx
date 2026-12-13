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
import { FoldEditor, FoldToggle, InlineApplyInput, KeyChip, useFoldEditor, valueSummary } from "./registry/rowParts";
import { Icon } from "../icons";

const TITLES: Record<Group, [string, string]> = { files: ["分析引擎路径", "Analysis engine paths"], models: ["模型连接与回退", "Model connections and fallbacks"], experimental: ["实验功能", "Experimental features"], permissions: ["目录与扩展权限", "Folder and extension permissions"], interaction: ["消息建议", "Message suggestions"], context: ["上下文与回退", "Context and fallback"], tasks: ["任务与工作区策略", "Task and workspace policy"], voice: ["本地语音速度", "Local speech speed"], dictation: ["语音输入", "Voice input"], maintenance: ["会话存储策略", "Session storage policy"], auxiliary: ["辅助模型请求", "Auxiliary model requests"], shell: ["Shell 与 Bash 审批", "Shell and Bash approval"] };

/**
 * Rows another owner already reads and writes (the settings registry on a
 * modern Runtime). The pane then only presents them: no feature-settings read
 * starts, and saves go to the owner's own callbacks.
 */
export interface ExternalFeatureRows {
  rows: FeatureSettingRow[];
  disabled: boolean;
  loading?: boolean | undefined;
  canWrite?: boolean | undefined;
  canClear?: boolean | undefined;
  save(key: FeatureSettingKey, value: FeatureSettingValue): boolean | void | Promise<boolean | void>;
  clear(key: FeatureSettingKey): boolean | void | Promise<boolean | void>;
}

export function FeatureSettingsPane(props: FeatureSettingsProps & { group: Group; keys?: readonly FeatureSettingKey[]; excludeKeys?: readonly FeatureSettingKey[]; onSaved?(): void; external?: ExternalFeatureRows | undefined }) {
  const owned = useFeatureSettings(props.external ? { ...props, visible: false } : props), { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const external = props.external;
  const state = external ? {
    ...owned,
    rows: external.rows,
    enabled: true,
    loading: external.loading === true,
    busy: external.disabled,
    error: "",
    notice: "",
    supports: (capability: string) =>
      capability === "preferences.features.set"
        ? external.canWrite !== false
        : capability === "settings.override.clear"
          ? external.canClear !== false
          : true,
  } : owned;
  const { marks } = usePreviewMode();
  const [scope, setScope] = useSettingsScope();
  const sharedScope = useHasSettingsScope();
  const save = async (key: FeatureSettingKey, value: FeatureSettingValue) => {
    if (external) {
      const ok = await external.save(key, value);
      if (ok !== false) props.onSaved?.();
    } else {
      await state.save(key, value, scope);
      props.onSaved?.();
    }
  };
  const clear = async (key: FeatureSettingKey) => {
    if (external) {
      const ok = await external.clear(key);
      if (ok !== false) props.onSaved?.();
    } else {
      await state.clear(key);
      props.onSaved?.();
    }
  };
  const canClearOverride = external ? external.canClear !== false : true;
  return <section className="feature-settings rs-pane" aria-label={TITLES[props.group][zh ? 0 : 1]}>
    <header className="feature-settings-head"><div><span className="feature-eyebrow">{zh ? "运行偏好" : "RUNTIME PREFERENCES"}{state.preview && marks ? zh ? " · 演示" : " · DEMO" : ""}</span><h3>{TITLES[props.group][zh ? 0 : 1]}</h3></div>
      {!sharedScope ? <label className="small muted">{zh ? "保存到" : "Save to"}<AppSelect className="select" aria-label={zh ? "新功能设置保存范围" : "Feature settings scope"} value={scope} disabled={state.busy} onChange={event => setScope(event.target.value as typeof scope)}><option value="global">{zh ? "用户配置" : "User settings"}</option><option value="session">{zh ? "当前会话" : "This session"}</option></AppSelect></label> : null}
    </header>
    {!state.enabled ? <p className="feature-status rs-banner" data-tone="muted"><Icon name="plug" />{zh ? "连接支持此功能的 Runtime 后可配置。" : "Connect a compatible Runtime to configure these features."}</p> : state.loading ? <p className="feature-status rs-banner" role="status"><span className="rs-spinner" aria-hidden="true" />{zh ? "正在读取生效配置…" : "Reading effective settings…"}</p> : null}
    {state.enabled && !state.supports("preferences.features.set") ? <p className="feature-status rs-banner" data-tone="muted"><Icon name="lock" />{zh ? "当前 Runtime 只提供读取。" : "This Runtime provides read-only settings."}</p> : null}
    {props.group === "tasks" && (!props.keys || props.keys.some(key => key === "task.steps" || key === "task.autoParallel")) && !(props.excludeKeys?.includes("task.steps") && props.excludeKeys.includes("task.autoParallel")) ? <TaskDelegationSettings rows={state.rows} disabled={!state.enabled || !state.supports("preferences.features.set") || state.busy || state.loading} zh={zh} save={(key, value) => void save(key, value)} clear={key => void clear(key)} {...(props.keys ? { keys: props.keys } : {})} {...(props.excludeKeys ? { excludeKeys: props.excludeKeys } : {})} /> : null}
    <div className="rs-list">{FEATURE_SETTINGS_DEFINITIONS.filter(item => !item.key.startsWith("computer.") && item.key !== "task.steps" && item.key !== "task.autoParallel" && item.group === props.group && (!props.keys || props.keys.includes(item.key)) && !props.excludeKeys?.includes(item.key)).map(definition => <FeatureRow key={definition.key} definition={definition} scope={scope} row={state.rows.find(row => row.key === definition.key)} disabled={!state.enabled || !state.supports("preferences.features.set") || state.busy || state.loading} canClear={canClearOverride} zh={zh} save={value => void save(definition.key, value)} clear={() => void clear(definition.key)} />)}</div>
    {props.group === "tasks" && (!props.keys || props.keys.some(key => key.startsWith("computer."))) ? <ComputerSettings client={props.client} context={props.context} visible={props.visible} {...(props.onSaved ? { onSaved: props.onSaved } : {})} /> : null}
    {state.error ? <p role="alert" className="feature-error">{state.error}</p> : null}
    {state.notice && (marks || !state.preview) ? <p role="status" className="feature-status rs-saved"><Icon name="check" />{state.preview ? zh ? "演示设置已更新。" : "Demo settings updated." : zh ? "已保存。界面显示当前生效值；项目或会话覆盖仍优先。" : "Saved. Effective values are shown; project and session overrides still take precedence."}</p> : null}
  </section>;
}
function FeatureRow({ definition: d, scope, row, disabled, canClear, zh, save, clear }: { definition: Definition; scope: "global" | "session"; row?: FeatureSettingRow | undefined; disabled: boolean; canClear: boolean; zh: boolean; save(value: FeatureSettingValue): void; clear(): void }) {
  const saved = d.key === "task.agentPrewalkAuto" ? JSON.stringify(row?.value ?? {}, null, 2) : Array.isArray(row?.value) ? row.value.join("\n") : String(row?.value ?? "");
  const [draftState, setDraftState] = useState(() => ({ base: saved, text: saved }));
  const [jsonError, setJsonError] = useState(false);
  const draft = draftState.base === saved ? draftState.text : saved;
  const setDraft = (text: string) => setDraftState({ base: saved, text });
  useEffect(() => { setJsonError(false); }, [saved]);
  const label = zh ? d.zh : d.en;
  const prewalk = d.key === "task.agentPrewalkAuto";
  const list = !prewalk && !d.rules && (d.key === "contextFiles.extra" || !!d.list);
  const folding = prewalk || list;
  const dirty = draft !== saved;
  const off = disabled || !row;
  const fold = useFoldEditor(folding && dirty, prewalk && jsonError);
  const revert = () => { setDraft(saved); setJsonError(false); };
  const applyPrewalk = () => { try { save(JSON.parse(draft)); } catch { setJsonError(true); } };
  const applyList = () => save(draft.split(/\r?\n/u).map(line => line.trim()).filter(Boolean));
  const meta = <>
    <KeyChip id={d.key} zh={zh} />
    {row?.source === "runtime" && canClear ? <button type="button" className="rs-meta-action" disabled={disabled} onClick={clear}><Icon name="undo" />{zh ? "清除会话覆盖" : "Clear session override"}</button> : null}
  </>;
  const extra = prewalk ? <FoldEditor fold={fold} label={label} value={draft} zh={zh} kind="json" disabled={off} dirty={dirty}
      onChange={next => { setDraft(next); setJsonError(false); }} onApply={applyPrewalk} onRevert={revert} applyLabel={zh ? "保存规则" : "Save rules"}
      error={jsonError ? (zh ? "请检查 JSON 语法。" : "Check the JSON syntax.") : undefined} />
    : list ? <FoldEditor fold={fold} label={label} value={draft} zh={zh} kind="lines" disabled={off} dirty={dirty} placeholder="AGENTS.local.md"
      onChange={setDraft} onApply={applyList} onRevert={revert} applyLabel={zh ? d.list ? "保存列表" : "保存文件名" : d.list ? "Save list" : "Save filenames"} />
    : undefined;
  return <SettingRow className="rs-row" wide={d.rules === true} label={label} desc={zh ? d.hint : d.hintEn} source={settingSourceBadge(row?.source)} meta={meta} extra={extra}>
    <div className={d.rules ? "feature-control is-wide" : "feature-control"}>
      {folding ? <FoldToggle fold={fold} summary={valueSummary(draft, prewalk ? "json" : "lines", zh)} zh={zh} disabled={off} />
      : d.rules ? <>
        <p className="feature-status">{scope === "global"
          ? zh ? "只编辑用户配置中原始的规则；项目规则不会被复制进来，路径分组保留原结构。" : "Edit only rules authored in user settings. Project rules are not copied in; path groups keep their structure."
          : zh ? "只编辑当前会话的规则覆盖；保存会替代继承规则，清除会话覆盖可恢复继承。" : "Edit this session's rule override. Saving replaces inherited rules; clear the session override to inherit again."}</p>
        {!row?.editableValues ? <p className="feature-status">
          {zh ? "此 Runtime 未提供分层规则，暂时只读。请升级 Runtime 后编辑。" : "This Runtime does not expose authored rule layers. Read-only until the Runtime is upgraded."}
        </p> : null}
        <BashRulesEditor key={scope} value={row?.editableValues ? row.editableValues[scope] : row?.value}
          disabled={disabled || !row?.editableValues} zh={zh} label={label} save={save} />
      </> : d.text ? <InlineApplyInput label={label} disabled={off} value={draft} onChange={setDraft}
          dirty={dirty} canApply={!!row && draft.trim() !== (row.value ?? "")} onApply={() => save(draft.trim())} onRevert={revert} applyLabel={zh ? "应用" : "Apply"} />
      : d.options ? <AppSelect className="select" aria-label={label} disabled={off}
        value={String(row?.value ?? "")} onChange={event => save(event.target.value)}>
        {!row ? <option value="">—</option> : null}
        {d.options.map(([value, cn, en]) => <option key={value} value={value}>{zh ? cn : en}</option>)}
      </AppSelect> : d.min !== undefined ? <InlineApplyInput label={label} type="number" min={d.min} max={d.max} step={d.step} disabled={off}
          value={draft} onChange={setDraft} dirty={dirty} canApply={!!draft} onApply={() => save(Number(draft))} onRevert={revert} applyLabel={zh ? "应用" : "Apply"} />
      : <Switch label={label} disabled={off} checked={row?.value === true} onChange={save} />}
    </div>
  </SettingRow>;
}
