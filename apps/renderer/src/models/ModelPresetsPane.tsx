import { readWorkbench } from "../workbenchRead";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CommandInput } from "@omp-studio/client-contract";
import type { ModelPresetResult, ModelPresetRow, SessionOptionsResultMap, StudioSettingScope } from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { WorkspaceEmpty } from "../workspaces/Workspace";
import { parseRoleSelector, type SelectorModel } from "./modelSelector";
import { describePresetEdits, thinkingLabel } from "./presetEdits";
import { PREVIEW_MODEL_PRESETS, PREVIEW_PRESET_EDITS, PREVIEW_PRESET_OVERRIDES } from "../preview/sessionOptionsPreview";
import { formatRoleDesc } from "./config/presentation";
import type { SessionOptionsProps } from "./SessionOptionsPane";
import "./modelPresets.css";

type PresetAction =
  | { kind: "models.presets.save" | "models.presets.apply" | "models.presets.delete"; name: string }
  | { kind: "models.presets.clear"; name?: never };
type Tone = "success" | "warn" | "error";

/** Upstream preset names: a letter, then letters, digits, `-` or `_`. */
const NAME_PATTERN = /^[a-zA-Z][\w-]*$/u;
/** Upstream `THINKING_EFFORTS`, least to most intensive; drawn as a bar meter. */
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

const SOURCE_LABEL: Record<StudioSettingScope, [zh: string, en: string]> = {
  global: ["全局配置", "Global config"],
  project: ["项目配置", "Project config"],
  overlay: ["--config 覆盖", "--config overlay"],
  runtime: ["命令行", "Command line"],
  env: ["环境变量", "Environment"],
  default: ["默认", "Default"],
};
const sourceLabel = (source: StudioSettingScope, zh: boolean) => (SOURCE_LABEL[source] ?? [source, source])[zh ? 0 : 1];

/** `provider/model:level` → parts. Bare ids and role aliases keep an empty provider. */
function splitSelector(selector: string, models: readonly SelectorModel[]) {
  const { primary: base, thinking: level } = parseRoleSelector(selector, models);
  const slash = base.indexOf("/");
  return slash > 0 ? { provider: base.slice(0, slash), model: base.slice(slash + 1), level } : { provider: "", model: base, level };
}

/** `default` leads: applying a preset switches the live session to that role's model. */
const orderedRoles = (roles: ModelPresetRow["roles"]) =>
  Object.entries(roles).sort(([a], [b]) => (a === "default" ? -1 : b === "default" ? 1 : 0));

function ThinkingMeter({ level }: { level: string }) {
  const index = level === "off" ? -1 : EFFORTS.indexOf(level as (typeof EFFORTS)[number]);
  if (index < 0 && level !== "off") return null;
  return <span className="mp-meter" aria-hidden="true">{EFFORTS.map((effort, i) => <i key={effort} data-on={i <= index ? "" : undefined} />)}</span>;
}

function resultTone(result: ModelPresetResult): Tone {
  if (result.outcome === "missing" || result.outcome === "invalid" || result.outcome === "unavailable") return "error";
  if (result.outcome === "project" || result.outcome === "failed" || result.shadowOwner) return "warn";
  if (result.outcome === "switched" && (result.shadowed?.length || result.shadowedThinking)) return "warn";
  return "success";
}
const TONE_ICON: Record<Tone, IconName> = { success: "check", warn: "alert", error: "alert-c" };

export function ModelPresetsPane({ client, sessionId, available, visible = true, capabilities, models = [], sessionStorage, storageBlocked, unnamedEdits, onChanged }: SessionOptionsProps & {
  models?: readonly SelectorModel[];
  sessionStorage?: boolean;
  storageBlocked?: string | undefined;
  unnamedEdits?: boolean;
  onChanged?: (row?: ModelPresetRow) => void;
}) {
  const { preview, marks } = usePreviewMode(); const { resolvedLanguage, t } = useI18n(); const zh = resolvedLanguage === "zh";
  const [list, setList] = useState<SessionOptionsResultMap["models.presets.list"]>();
  const { presets: rows, canClear, unsavedPreset } = list ?? { presets: [] };
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState<{ read: boolean; cause: unknown }>();
  const [result, setResult] = useState<ModelPresetResult>();
  const [busy, setBusy] = useState(false); const [confirm, setConfirm] = useState<PresetAction>();
  const epoch = useRef(0); const lock = useRef(false); const inputId = useId(); const hintId = useId();
  const supports = (id: string) => preview || capabilities?.capabilities.some(item => item.id === id && item.grade !== "unavailable") === true;
  const enabled = preview || (available && !!sessionId && supports("models.presets.list"));
  // A legacy preset switch can write the startup preset even when the Host reports session-only storage.
  const switchBlocked = storageBlocked ?? (sessionStorage && !supports("session.modelRoles.get")
    ? zh ? "当前 Runtime 不支持仅在会话中切换预设。" : "This Runtime cannot switch presets for this session only."
    : undefined);
  const canRun = (kind: PresetAction["kind"]) => supports(kind) &&
    (kind !== "models.presets.apply" && kind !== "models.presets.clear" || !switchBlocked);
  const invoke = useCallback(async <K extends keyof SessionOptionsResultMap>(kind: K, input: CommandInput<K>): Promise<SessionOptionsResultMap[K]> => {
    const handle = await client.command(kind, input); return (await waitReceipt<{ result: SessionOptionsResultMap[K] }>(client, handle.requestId)).result;
  }, [client]);
  useEffect(() => {
    lock.current = false;
    setBusy(false);
    setError(undefined);
    setResult(undefined);
    setConfirm(undefined);
    setSelected(undefined);
    setName("");
    setList(preview ? {
      presets: PREVIEW_MODEL_PRESETS.map(row => ({ ...row, active: false })),
      canClear: true, unsavedPreset: PREVIEW_PRESET_EDITS,
    } : undefined);
    return () => { epoch.current++; };
  }, [client, sessionId, preview, enabled]);

  useEffect(() => {
    if (preview || !visible || !enabled || !sessionId || lock.current) return;
    const generation = epoch.current;
    let active = true;
    void readWorkbench(client, "models.presets.list", { sessionId }, capabilities).then(value => {
      if (!active || generation !== epoch.current) return;
      setBusy(false);
      setList(value);
      setError(previous => previous?.read ? undefined : previous);
    }, cause => {
      if (!active || generation !== epoch.current) return;
      setBusy(false);
      setList(undefined);
      setConfirm(undefined);
      setError({ read: true, cause });
    });
    return () => { active = false; };
  }, [client, preview, visible, enabled, sessionId, reload]);

  useEffect(() => {
    setConfirm(current => current?.kind === "models.presets.clear" || current?.kind === "models.presets.apply" ? undefined : current);
  }, [sessionStorage, !!switchBlocked]);

  const apply = async () => {
    if (!confirm || lock.current || !enabled || !canRun(confirm.kind) || !list) return;
    const deletingActive = confirm.kind === "models.presets.delete" && rows.some(row => row.name === confirm.name && row.active);
    // Invalidate any list request started before the user confirmed this change.
    const generation = ++epoch.current;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      if (preview) {
        if (confirm.kind === "models.presets.delete") {
          const presets = rows.filter(row => row.name !== confirm.name);
          setList({ ...list, presets, canClear: !!unsavedPreset || presets.some(row => row.active) });
          if (deletingActive) onChanged?.();
          setResult({ outcome: "deleted" });
        } else if (confirm.kind === "models.presets.clear") {
          onChanged?.();
          setList({ presets: rows.map(row => ({ ...row, active: false })), canClear: false });
          setResult({ outcome: "switched" });
        } else if (confirm.kind === "models.presets.save") {
          const base = rows.find(row => row.active || row.name === unsavedPreset?.name) ?? PREVIEW_MODEL_PRESETS[0]!;
          const presets = rows.filter(row => row.name !== confirm.name).map(row => ({ ...row, active: false }));
          presets.push({ ...base, ...(unsavedPreset && { thinking: PREVIEW_PRESET_OVERRIDES.thinking, roles: { ...base.roles, ...PREVIEW_PRESET_OVERRIDES.roles } }), name: confirm.name, source: "global", active: true });
          onChanged?.(presets.at(-1));
          setList({ presets: presets.sort((a, b) => a.name.localeCompare(b.name)), canClear: true });
          setResult({ outcome: "saved" });
          setName("");
        } else {
          const target = rows.find(row => row.name === confirm.name);
          onChanged?.(target);
          const lead = parseRoleSelector(target?.roles.default ?? "", models).primary;
          setList({ presets: rows.map(row => ({ ...row, active: row === target })), canClear: !!target });
          setResult({ outcome: "switched", ...(lead && { model: lead }), ...(target?.thinking && { thinking: target.thinking }) });
        }
      } else {
        const outcome = confirm.kind === "models.presets.clear"
          ? await invoke(confirm.kind, { sessionId: sessionId! })
          : await invoke(confirm.kind, { sessionId: sessionId!, name: confirm.name });
        if (generation !== epoch.current) return;
        setResult(outcome);
        if (outcome.outcome === "deleted" ? deletingActive : ["switched", "failed", "saved"].includes(outcome.outcome)) onChanged?.();
        if (outcome.outcome === "saved") setName("");
        // Keep the last list visible but disabled until the refresh completes. Retry only the read.
        setReload(value => value + 1);
      }
      if (generation === epoch.current) { setSelected(confirm.kind === "models.presets.delete" ? undefined : confirm.name); setConfirm(undefined); }
    } catch (cause) {
      if (generation !== epoch.current) return;
      setError({ read: false, cause });
      setBusy(false);
    } finally {
      if (generation === epoch.current) {
        lock.current = false;
        if (preview) setBusy(false);
      }
    }
  };

  const picked = rows.find(row => row.name === selected) ?? rows.find(row => row.active) ?? rows[0];
  const activeRow = rows.find(row => row.active);
  const trimmed = name.trim();
  const nameValid = NAME_PATTERN.test(trimmed);
  const existing = nameValid ? rows.find(row => row.name === trimmed) : undefined;
  const canSave = enabled && !!list && !busy && supports("models.presets.save") && nameValid;
  const saveHint: { tone?: "warn" | "error"; text: string } = trimmed && !nameValid
    ? { tone: "error", text: zh ? "名称需以字母开头，只能包含字母、数字、- 与 _。" : "Start with a letter; use letters, digits, - or _ only." }
    : existing && existing.source !== "global"
      ? { tone: "warn", text: zh ? `${sourceLabel(existing.source, zh)}已定义同名预设，保存到全局后仍由它优先生效。` : `The ${sourceLabel(existing.source, zh).toLowerCase()} defines this name; it keeps precedence over the global copy.` }
      : existing
        ? { tone: "warn", text: zh ? "将覆盖已有的同名预设。" : "This overwrites the existing preset with the same name." }
        : { text: zh ? "保存当前全部角色分配与默认推理档位，写入全局配置。" : "Saves every current role assignment and the default thinking level to the global config." };
  const submitSave = (event: FormEvent) => { event.preventDefault(); if (canSave) setConfirm({ kind: "models.presets.save", name: trimmed }); };

  const outcomeLabel = (value: ModelPresetResult) => {
    if (value.outcome === "switched" && resultTone(value) === "warn") return zh ? "预设已切换，部分设置仍由其他层级决定" : "Preset applied; some settings are still decided elsewhere";
    if (value.outcome === "saved" && value.shadowOwner) return zh ? "已保存到全局配置，但同名预设被遮盖" : "Saved to the global config, but shadowed";
    return ({ saved: zh ? "预设已保存" : "Preset saved", deleted: zh ? "预设已删除" : "Preset deleted", switched: zh ? "模型配置已切换" : "Model configuration updated", missing: zh ? "预设不存在" : "Preset missing", project: zh ? "此预设仍由项目或覆盖配置定义，请在对应配置中删除。" : "This preset remains defined in a project or overlay. Remove it in that configuration.", invalid: zh ? "预设配置无效" : "Invalid preset", unavailable: zh ? "预设模型不可用，当前会话保持不变。" : "Preset model unavailable. Current session preserved.", failed: zh ? "角色已写入，但当前会话未能切换模型。" : "Roles were saved, but the session model was not switched." })[value.outcome];
  };
  const unset = zh ? "未设置" : "unset";

  const confirmPanel = (placement: "save" | "detail") => {
    if (!confirm) return null;
    const clear = confirm.kind === "models.presets.clear";
    if ((placement === "save") !== (clear || confirm.kind === "models.presets.save")) return null;
    const target = rows.find(row => row.name === confirm.name);
    const danger = confirm.kind === "models.presets.delete";
    const title = clear ? (zh ? "恢复配置中的角色" : "Use configured roles") : danger ? zh ? "删除预设" : "Delete preset" : confirm.kind === "models.presets.save" ? zh ? "保存完整配置" : "Save complete setup" : zh ? "切换角色与模型" : "Apply roles and model";
    const body = clear && sessionStorage
      ? zh ? "当前会话将恢复配置中的角色和默认模型。新会话的启动预设保持不变，已保存的预设仍可使用。" : "Restore the configured roles and default model for this session only. The startup preset is unchanged. Saved presets remain available."
      : clear
      ? zh ? "当前会话将恢复配置中的角色和默认模型，新会话将不再自动套用预设。已保存的预设仍可使用。" : "Use the configured roles and default model in this session. New sessions will start without a preset. Saved presets remain available."
      : confirm.kind === "models.presets.apply" && sessionStorage
      ? zh ? "预设将替换本会话的角色更改，不影响新会话的启动预设。请先保存需要保留的更改。" : "This replaces role edits in this session without changing the startup preset. Save any changes you want to keep first."
      : confirm.kind === "models.presets.apply"
      ? zh ? "当前会话的角色修改会被预设替换，新会话也将使用该预设。请先保存需要保留的修改。" : "This replaces unsaved role changes in this session and selects the preset for new sessions. Save any changes you want to keep first."
      : confirm.kind === "models.presets.save"
        ? zh ? `将当前角色链与默认推理档位写入原生全局配置${target ? "，覆盖同名预设" : ""}。项目或覆盖配置中的同名预设仍会优先生效。` : `Writes the current role chain and default thinking level to the native global config${target ? ", overwriting the preset with this name" : ""}. A same-name preset in a project or overlay still takes precedence.`
        : target && target.source !== "global"
          ? zh ? `此预设由${sourceLabel(target.source, zh)}定义。删除只会移除全局配置中的同名项，原定义需在对应配置中删除。` : `This preset comes from the ${sourceLabel(target.source, zh).toLowerCase()}. Deleting only removes a global copy; remove the original in that configuration.`
          : zh ? "从原生全局配置中移除此预设，当前角色分配不受影响。" : "Removes this preset from the native global config. Current role assignments are unaffected.";
    return <div className="mp-confirm" data-tone={danger ? "danger" : "accent"} role="dialog" aria-label={zh ? "确认预设操作" : "Confirm preset action"}>
      <span className="mp-confirm-glyph"><Icon name={danger ? "trash" : confirm.kind === "models.presets.save" ? "save" : "layers"} /></span>
      <div className="mp-confirm-body"><strong>{title}{confirm.name && <> · <span className="mono">{confirm.name}</span></>}</strong><p>{body}</p></div>
      <div className="mp-confirm-actions">
        <button type="button" className="btn outline" disabled={busy} onClick={() => setConfirm(undefined)}>{zh ? "取消" : "Cancel"}</button>
        <button type="button" className={danger ? "btn danger solid" : "btn primary"} disabled={busy || !canRun(confirm.kind)} onClick={() => void apply()}>{zh ? "确认" : "Confirm"}</button>
      </div>
    </div>;
  };

  const resultCallout = result ? (() => {
    const tone = resultTone(result);
    const shadows = [...(result.shadowed ?? []).map(row => ({ key: row.role, label: row.role, expected: row.expected, actual: row.actual, source: row.source }))];
    if (result.shadowedThinking) shadows.push({ key: "~thinking", label: zh ? "推理档位" : "thinking", expected: result.shadowedThinking.expected, actual: result.shadowedThinking.actual, source: result.shadowedThinking.source });
    return <div className="mp-callout" data-tone={tone} role="status">
      <span className="mp-callout-glyph"><Icon name={TONE_ICON[tone]} /></span>
      <div className="mp-callout-body">
        <strong>{outcomeLabel(result)}</strong>
        {result.model ? <p>{zh ? "当前会话模型" : "Session model"} <code className="mono">{result.model}</code>{result.thinking ? <> · {thinkingLabel(result.thinking, zh)}</> : null}</p> : null}
        {result.reason ? <p className="mono">{result.reason}</p> : null}
        {result.shadowOwner ? <p>{zh ? `${sourceLabel(result.shadowOwner, zh)}中的同名预设优先生效。` : `A same-name preset in the ${sourceLabel(result.shadowOwner, zh).toLowerCase()} takes precedence.`}</p> : null}
        {shadows.length ? <>
          <p>{zh ? "以下设置仍由更高的配置层级决定：" : "These settings are still decided by a higher configuration layer:"}</p>
          <ul className="mp-shadow">{shadows.map(row => <li key={row.key}>
            <span className="mp-shadow-role mono">{row.label}</span>
            <span className="mono" title={zh ? "预设值" : "Preset value"}>{row.expected ?? unset}</span>
            <Icon name="arrow-r" extra="sm" />
            <span className="mono mp-shadow-actual" title={zh ? "实际生效" : "Effective"}>{row.actual ?? unset}</span>
            <span className="chip gray xs">{sourceLabel(row.source, zh)}</span>
          </li>)}</ul>
        </> : null}
      </div>
      <button type="button" className="mp-callout-close" aria-label={zh ? "关闭提示" : "Dismiss"} onClick={() => setResult(undefined)}><Icon name="x" extra="sm" /></button>
    </div>;
  })() : null;

  return <div className="mp-pane">
    <header className="mp-head">
      <div className="mp-intro">
        <span className="mp-intro-glyph"><Icon name="layers" /></span>
        <div>
          <h2>{zh ? "模型预设" : "Model presets"}{preview && marks ? <span className="chip purple xs">{zh ? "演示" : "Demo"}</span> : null}</h2>
          <p>{zh ? "把整条角色链和默认推理档位存成快照，在不同任务之间一键切换。生效值由原生配置层级决定，冲突会在切换后列出。" : "Snapshot the whole role chain and default thinking level, then switch between tasks in one step. Native configuration scopes decide effective values; conflicts are listed after switching."}</p>
          {activeRow ? <p className="mp-intro-active"><span className="mp-live-dot" aria-hidden="true" />{zh ? "当前配置匹配" : "Current setup matches"} <b className="mono">{activeRow.name}</b></p> : rows.length && !unsavedPreset ? <p className="mp-intro-active is-idle">{zh ? "当前配置未匹配任何预设" : "Current setup matches no preset"}</p> : null}
          {canClear && supports("models.presets.clear") && <button type="button" className="btn small outline"
            disabled={!enabled || busy || !!switchBlocked} onClick={() => setConfirm({ kind: "models.presets.clear" })}>
            {unnamedEdits ? (zh ? "恢复已配置的角色" : "Restore configured roles") : (zh ? "停用预设" : "Stop using preset")}
          </button>}
        </div>
      </div>
      <form className="mp-save" onSubmit={submitSave}>
        <label htmlFor={inputId}>{zh ? "保存当前配置为" : "Save current setup as"}</label>
        <div className="mp-save-field" data-invalid={trimmed && !nameValid ? "" : undefined}>
          <Icon name="save" extra="sm" />
          <input id={inputId} className="mp-save-input" value={name} maxLength={128} spellCheck={false} autoComplete="off" aria-describedby={hintId} aria-invalid={trimmed && !nameValid ? true : undefined} disabled={!enabled || busy} onChange={event => {
              setName(event.target.value);
              if (confirm?.kind === "models.presets.save") setConfirm(undefined);
            }} placeholder={zh ? "名称：以字母开头" : "Name: start with a letter"} />
          <button type="submit" className="btn primary" disabled={!canSave}>{zh ? "保存预设" : "Save preset"}</button>
        </div>
        <p id={hintId} className="mp-save-hint" data-tone={saveHint.tone}>{saveHint.text}</p>
      </form>
    </header>

    {enabled && switchBlocked && <p className="mp-callout" data-tone="neutral" role="status">{switchBlocked}</p>}
    {enabled && unsavedPreset && <div className="mp-callout" data-tone="warn" role="status">
      <span className="mp-callout-glyph"><Icon name="layers" /></span>
      <div className="mp-callout-body">
        <strong>{zh ? `预设「${unsavedPreset.name}」有未保存的修改` : `Unsaved changes to preset “${unsavedPreset.name}”`}</strong>
        <p>{describePresetEdits(unsavedPreset, zh)}</p>
        <p>{zh ? "这些修改只对当前会话生效。切换或停用预设前，请先保存要保留的修改。" : "These edits apply only to this session. Save them before switching or clearing the preset to keep them."}</p>
      </div>
    </div>}
    {!enabled ? <div className="mp-callout" data-tone="neutral" role="status"><span className="mp-callout-glyph"><Icon name="plug" /></span><div className="mp-callout-body"><strong>{zh ? "连接支持模型预设的 Runtime 后可管理预设。" : "Connect a Runtime with model preset support to manage presets."}</strong></div></div> : null}
    {error && <div className="mp-callout" data-tone="error" role="alert">
      <span className="mp-callout-glyph"><Icon name="alert-c" /></span>
      <div className="mp-callout-body"><strong>{hostErrorMessage(error.cause, error.read
        ? zh ? "预设读取失败" : "Cannot read presets"
        : zh ? "预设操作失败" : "Preset operation failed")}</strong></div>
      {error.read
        ? <button type="button" className="btn small outline" onClick={() => { setError(undefined); setReload(value => value + 1); }}>{t("common.retry")}</button>
        : <button type="button" className="mp-callout-close" aria-label={zh ? "关闭提示" : "Dismiss"} onClick={() => setError(undefined)}><Icon name="x" extra="sm" /></button>}
    </div>}
    {confirmPanel("save")}
    {resultCallout}

    {picked ? <div className="mp-layout">
      <div className="mp-list-wrap">
        <div className="mp-list-head"><span>{zh ? "已保存" : "Saved"}</span><span className="chip gray xs">{rows.length}</span></div>
        <ul className="mp-list" aria-label={zh ? "模型预设" : "Model presets"}>{rows.map(row => {
          const lead = row.roles.default ?? Object.values(row.roles)[0];
          const roleCount = Object.keys(row.roles).length;
          return <li key={row.name}>
            <button type="button" className="mp-card" aria-pressed={row.name === picked.name} data-active={row.active ? "" : undefined} data-invalid={row.error ? "" : undefined} aria-label={row.active ? `${row.name} ${zh ? "生效中" : "Active"}` : row.name} disabled={busy} onClick={() => {
              setSelected(row.name);
              if (confirm?.kind === "models.presets.apply" || confirm?.kind === "models.presets.delete") setConfirm(undefined);
            }}>
              <span className="mp-card-top">
                <b className="mp-card-name">{row.name}</b>
                {row.active ? <span className="mp-live"><span className="mp-live-dot" />{zh ? "生效中" : "Active"}</span> : null}
                {row.error ? <span className="mp-card-flag"><Icon name="alert" extra="sm" /></span> : null}
              </span>
              <span className="mp-card-model mono">{row.error ? (zh ? "配置无效" : "Invalid configuration") : lead ? splitSelector(lead, models).model : (zh ? "自动选择" : "Automatic")}</span>
              <span className="mp-card-meta">
                <span>{sourceLabel(row.source, zh)}</span>
                <span>{zh ? `${roleCount} 个角色` : `${roleCount} ${roleCount === 1 ? "role" : "roles"}`}</span>
                {row.thinking ? <span className="mp-card-thinking"><ThinkingMeter level={row.thinking} />{thinkingLabel(row.thinking, zh)}</span> : null}
              </span>
            </button>
          </li>;
        })}</ul>
      </div>

      <section className="mp-detail" key={picked.name} aria-label={picked.name}>
        <header className="mp-detail-head">
          <div className="mp-detail-title">
            <h3 className="mono">{picked.name}</h3>
            {picked.active ? <span className="mp-live"><span className="mp-live-dot" />{zh ? "生效中" : "Active"}</span> : null}
          </div>
          <div className="mp-detail-actions">
            <button type="button" className="btn danger" disabled={!enabled || busy || !supports("models.presets.delete")} onClick={() => setConfirm({ kind: "models.presets.delete", name: picked.name })}><Icon name="trash" extra="sm" />{zh ? "删除" : "Delete"}</button>
            <button type="button" className="btn primary" disabled={!enabled || busy || !!picked.error || !canRun("models.presets.apply")} onClick={() => setConfirm({ kind: "models.presets.apply", name: picked.name })}>{zh ? "应用预设" : "Apply preset"}</button>
          </div>
        </header>
        <dl className="mp-facts">
          <div><dt><Icon name="database" extra="sm" />{zh ? "来源" : "Source"}</dt><dd>{sourceLabel(picked.source, zh)}</dd></div>
          <div><dt><Icon name="brain" extra="sm" />{zh ? "推理档位" : "Thinking"}</dt><dd>{picked.thinking ? <><ThinkingMeter level={picked.thinking} /><span title={picked.thinking}>{thinkingLabel(picked.thinking, zh)}</span></> : <span className="mp-muted">{zh ? "不改变" : "Unchanged"}</span>}</dd></div>
          <div><dt><Icon name="steering" extra="sm" />{zh ? "角色" : "Roles"}</dt><dd>{Object.keys(picked.roles).length}</dd></div>
        </dl>
        {picked.error ? <div className="mp-callout" data-tone="error" role="alert"><span className="mp-callout-glyph"><Icon name="alert-c" /></span><div className="mp-callout-body"><strong>{zh ? "预设配置无效，无法应用" : "This preset is malformed and cannot be applied"}</strong><p className="mono">{picked.error}</p></div></div> : null}
        {confirmPanel("detail")}
        {Object.keys(picked.roles).length ? <ol className="mp-chain" aria-label={zh ? "角色链" : "Role chain"}>{orderedRoles(picked.roles).map(([role, selector]) => {
          const parts = splitSelector(selector ?? "", models); const desc = formatRoleDesc({ id: role, desc: "", builtin: true }, t);
          return <li key={role} className="mp-role" data-primary={role === "default" ? "" : undefined}>
            <span className="mp-role-node" aria-hidden="true" />
            <div className="mp-role-id">
              <span className="mp-role-name mono">{role}{role === "default" ? <span className="chip purple xs">{zh ? "会话模型" : "Session model"}</span> : null}</span>
              {desc ? <span className="mp-role-desc">{desc}</span> : null}
            </div>
            <div className="mp-role-model" title={selector ?? undefined}>
              {parts.provider ? <span className="mp-provider">{parts.provider}</span> : null}
              <span className="mp-model mono">{selector === null ? (zh ? "已清除分配" : "Assignment cleared") : parts.model}</span>
              {parts.level ? <span className="chip gray xs">{thinkingLabel(parts.level, zh)}</span> : null}
            </div>
          </li>;
        })}</ol> : !picked.error ? <p className="mp-muted mp-chain-empty">{zh ? "此预设没有记录角色分配；应用后会话将自动选择可用模型。" : "This preset records no role assignments; applying it picks an available model automatically."}</p> : null}
        <p className="mp-detail-foot"><Icon name="info" extra="sm" />{sessionStorage
          ? zh ? "应用只会切换当前会话的角色和默认模型，不会更改启动预设。" : "Applying changes roles and the default model for this session only. The startup preset is unchanged."
          : picked.source === "global"
          ? zh ? "应用后，当前会话切换到预设的默认模型，新会话也会沿用该预设。" : "Applying switches this session to the preset’s default model and makes the preset the default for new sessions."
          : zh ? `此预设来自${sourceLabel(picked.source, zh)}，可以应用，但只能在该配置中修改或删除。` : `This preset comes from the ${sourceLabel(picked.source, zh).toLowerCase()}; it can be applied but only edited or removed there.`}</p>
      </section>
    </div> : !list ? null : <WorkspaceEmpty icon="layers" title={zh ? "还没有模型预设" : "No model presets"}>{zh ? "配置好角色后保存，以便在不同任务之间切换。" : "Save configured roles to switch between tasks."}</WorkspaceEmpty>}
  </div>;
}
