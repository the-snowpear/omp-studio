import { useSecondaryOwner } from "../../conversationWorkspace/secondaryOwner";
import { useOwnerState } from "../../conversationWorkspace/SessionSurface";
import { secondaryRead } from "../../conversationWorkspace/projectReads";
import { readWorkbench, supportsWorkbenchReads } from "../../workbenchRead";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CHAT_WORKSPACE_ID, type CommandInput, type StudioClient } from "@omp-studio/client-contract";
import { invokeTextTools } from "../../composer/textTools";
import { DefaultChangeChooser, TextToolConfirmBanner, TextToolPermission } from "./SettingsReviewControls";
import type { TextToolModelAction, SettingsDefaultReview, SettingsRegistryItem, SettingsRegistryResultMap, SettingsRegistryScope, SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { hostErrorMessage, waitReceipt } from "../../hostError";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import type { ActiveSettingsGroup } from "../catalog";
import type { NativePreferencesContext } from "../nativeContext";
import { SettingRow, Switch, settingSourceBadge } from "../SettingRow";
import { useHasSettingsScope, useSettingsScope } from "../SettingsScope";
import { settingsRegistryGroup, registryCustomSettingIds } from "./domainMapping";
import { localizeRegistryItem } from "./localeOverrides";
import { registryOptionLabel } from "./optionLabels";
import { lazyPanel } from "../../DeferredPanel";
const RegistryRuleControl = lazyPanel(() => import("./customControls").then(module => ({ default: module.RegistryRuleControl })));
import type * as RegistryPreview from "./settingsRegistryPreview";
import { FoldEditor, FoldToggle, InlineApplyInput, KeyChip, RowNote, useFoldEditor, valueSummary } from "./rowParts";
import { groupRegistryRows, registryGroupLabel } from "./registryGroups";
import { Icon } from "../../icons";
import "../featureSettings.css";

interface RegistryState {
  items: SettingsRegistryItem[];
  modern: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  notice: boolean;
  supports(kind: string): boolean;
  save(id: string, value: SettingsRegistryValue, scope: SettingsRegistryScope): Promise<boolean>;
  clear(id: string, scope: SettingsRegistryScope): Promise<boolean>;
  textToolBlock: string | undefined;
  textTools(action: TextToolModelAction): Promise<boolean>;
  review(id: string, change: SettingsDefaultReview, keep: boolean): Promise<boolean>;
  refresh(): Promise<void>;
}
const RegistryContext = createContext<RegistryState | null>(null);

export function SettingsRegistryProvider({ workspaceId, client, context, children }: { workspaceId?: string | undefined; client?: StudioClient | undefined; context?: NativePreferencesContext | undefined; children: ReactNode }) {
  const { preview } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const sessionId = context?.sessionId;
  const supports = (kind: string) => preview || !!(client && context?.available && sessionId && context.capabilities?.capabilities.some(row => row.id === kind && row.grade !== "unavailable"));
  const modern = supports("settings.registry.read");
  const chat = workspaceId === CHAT_WORKSPACE_ID || (!preview && context?.sessionKind === "chat");
  const zh = resolvedLanguage === "zh";
  const textToolBlock = chat
    ? zh ? "纯对话不支持按模型更改文本工具权限。请切换到代理会话。" : "Per-model text tool permissions are unavailable in Chat. Switch to an Agent session."
    : !supports("operator.invoke")
      ? zh ? "当前连接不允许更改模型权限。" : "This connection cannot change model permissions."
      : undefined;
  const locale = !preview && modern && supportsWorkbenchReads(context?.capabilities) ? resolvedLanguage : undefined;
  const source = useMemo(() => client && sessionId && locale
    ? secondaryRead(client, "settings.registry.read", { workspaceId, sessionId, locale }, { sessionId })
    : undefined, [client, workspaceId, sessionId, locale]);
  const owner = useSecondaryOwner(client, workspaceId, sessionId, preview);
  const registry = useMemo(() => ({ owner, modern }), [owner, modern]);
  const [items, setItems] = useOwnerState<SettingsRegistryItem[]>(registry, () => source?.peek()?.items ?? []);
  const [loading, setLoading] = useOwnerState(registry, () => modern && !source?.peek());
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(false);
  const [failure, setFailure] = useState<{ cause: unknown; kind: "read" | "write" } | null>(null);
  const error = failure ? hostErrorMessage(failure.cause, t(failure.kind === "read" ? "settings.registry.readError" : "settings.registry.writeError")) : "";
  const base = useRef<readonly SettingsRegistryItem[]>([]), previewModule = useRef<typeof RegistryPreview | null>(null);
  const epoch = useRef(0), readEpoch = useRef(0), locked = useRef(false);
  const invoke = useCallback(async <K extends keyof SettingsRegistryResultMap>(kind: K, input: CommandInput<K>): Promise<SettingsRegistryResultMap[K]> => {
    const handle = await client!.command(kind, input);
    return (await waitReceipt<{ result: SettingsRegistryResultMap[K] }>(client!, handle.requestId)).result;
  }, [client]);
  useEffect(() => {
    const stamp = ++epoch.current;
    locked.current = false; setBusy(false); setNotice(false); setFailure(null);
    base.current = []; previewModule.current = null;
    if (preview) {
      void import("./settingsRegistryPreview").then(module => {
        if (stamp !== epoch.current) return;
        previewModule.current = module;
        base.current = structuredClone(module.SETTINGS_REGISTRY_PREVIEW_BASE);
        setItems(module.createSettingsRegistryPreview(client ?? previewModule));
      }).catch(cause => { if (stamp === epoch.current) setFailure({ cause, kind: "read" }); })
        .finally(() => { if (stamp === epoch.current) setLoading(false); });
    }
    return () => { epoch.current++; };
  }, [registry, preview]);

  const refresh = useCallback(async () => {
    if (preview || !modern || !sessionId) return;
    const stamp = ++readEpoch.current;
    try {
      const result = await (source?.refresh() ?? readWorkbench(client!, "settings.registry.read", { sessionId }, context?.capabilities));
      if (stamp !== readEpoch.current) return;
      setItems(result.items);
      setFailure(previous => previous?.kind === "read" ? null : previous);
    } catch (cause) {
      if (stamp === readEpoch.current) setFailure({ cause, kind: "read" });
    } finally {
      if (stamp === readEpoch.current) setLoading(false);
    }
  }, [registry, source, preview, modern, client, sessionId]);
  useEffect(() => {
    void refresh();
    return () => { readEpoch.current++; };
  }, [refresh]);

  const mutate = async (id: string, scope: SettingsRegistryScope, value?: SettingsRegistryValue, options?: { review?: SettingsDefaultReview; model?: TextToolModelAction }): Promise<boolean> => {
    const model = options?.model;
    const kind = value === undefined ? "settings.override.clear" : "settings.value.set";
    if (locked.current || loading || (model ? !!textToolBlock : !supports(kind))) return false;
    const stamp = epoch.current;
    locked.current = true; setBusy(true); setFailure(null); setNotice(false);
    try {
      if (preview) {
        if (!previewModule.current) return false;
        if (id === "tools.textToolCalls") {
          const row = items.find(item => item.id === id)!;
          const result = previewModule.current.previewTextToolItem(row, client ?? previewModule, model
            ? { override: model.action === "reset" ? null : model.action === "on" }
            : { global: value as boolean | undefined });
          setItems(items.map(item => item.id === id ? result : item));
        } else {
          const changed = previewModule.current.changeSettingsRegistryPreview(items, base.current, id, scope, value);
          base.current = changed.base; setItems(changed.items);
        }
      } else if (model) {
        const textToolModel = await invokeTextTools(client!, model);
        if (stamp !== epoch.current) return false;
        readEpoch.current++;
        setItems(current => current.map(item => item.id === id ? { ...item, textToolModel } : item));
      } else {
        const target = { sessionId: sessionId!, id, scope, ...(options?.review && { review: options.review }) };
        const result = value === undefined
          ? await invoke("settings.override.clear", target)
          : await invoke("settings.value.set", { ...target, value });
        if (stamp !== epoch.current) return false;
        readEpoch.current++; // A slower background read cannot overwrite the saved value.
        setItems(current => current.map(item => item.id === id ? result : item));
      }
      if (stamp === epoch.current) {
        setNotice(true);
        if (!preview) window.dispatchEvent(new Event("omp-input-preferences-changed"));
      }
      return true;
    } catch (cause) {
      if (stamp === epoch.current) setFailure({ cause, kind: "write" });
      return false;
    } finally { if (stamp === epoch.current) { locked.current = false; setBusy(false); } }
  };
  return <RegistryContext.Provider value={{ items, modern, loading, busy, error, notice, supports, save: (id, value, scope) => mutate(id, scope, value), clear: (id, scope) => mutate(id, scope),
    textToolBlock, textTools: model => mutate("tools.textToolCalls", "global", undefined, { model }),
    review: (id, { current, next }, keep) => mutate(id, "global", keep ? current : undefined, { review: { current, next } }), refresh }}>{children}</RegistryContext.Provider>;
}
export function useSettingsRegistry(): RegistryState {
  const state = useContext(RegistryContext);
  if (!state) throw new Error("SettingsRegistryProvider is required.");
  return state;
}

/** A missing capability keeps existing older-Runtime entrypoints rather than probing unknown operations. */
export function SettingsRegistryPane({ group, inspectBackend, fallback, exclude = registryCustomSettingIds }: { group: ActiveSettingsGroup; inspectBackend?: "hindsight" | "mnemopi" | undefined; fallback?: ReactNode; exclude?: ReadonlySet<string> }) {
  const state = useSettingsRegistry();
  const { t, resolvedLanguage } = useI18n(), { preview, marks } = usePreviewMode();
  const zh = resolvedLanguage === "zh";
  const [scope, setScope] = useSettingsScope();
  const sharedScope = useHasSettingsScope();
  if (!state.modern) return <>{fallback}</>;
  const backend = state.items.find(item => item.id === "memory.backend")?.configuredValue;
  const usageEnabled = state.items.find(item => item.id === "display.usage.enabled")?.effectiveValue;
  const spotlightOff = state.items.find(item => item.id === "spotlight.experiment.enabled")?.effectiveValue === false;
  const rows = state.items.filter(item => {
    if (settingsRegistryGroup(item) !== group || exclude.has(item.id)) return false;
    if (spotlightOff && (item.id === "spotlight.model" || item.id === "compaction.spotlightTargetTokens")) return false;
    if (item.id === "display.usage.items" && usageEnabled === false) return false;
    if (backend === undefined) return true;
    const domain = item.id.split(".", 1)[0];
    return (domain !== "hindsight" && domain !== "mnemopi") || domain === backend || domain === inspectBackend;
  });
  const groups = groupRegistryRows(rows);
  return <section className="feature-settings rs-pane" aria-label={t("settings.registry.title")}>
    {!sharedScope || (preview && marks) ? <div className="rs-pane-head">
      {!sharedScope ? <label className="small muted">{t("settings.registry.scope")}<AppSelect className="select" aria-label={t("settings.registry.scope")} value={scope} onChange={event => setScope(event.target.value as SettingsRegistryScope)}><option value="global">{t("settings.registry.global")}</option><option value="session">{t("settings.registry.session")}</option></AppSelect></label> : null}
      {preview && marks ? <span className="feature-eyebrow">{t("common.demo")}</span> : null}
    </div> : null}
    {state.loading ? <RegistryLoading label={t("settings.registry.loading")} /> : null}
    {groups.map(({ group, rows: list }, index) => <div className="rs-group" key={group || "other"} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
      {groups.length > 1 ? <h4 className="rs-group-head"><span>{registryGroupLabel(group, zh)}</span><span className="rs-group-count">{list.length}</span></h4> : null}
      <div className="rs-list">{list.map(item => <RegistryRow key={item.id} item={item} scope={scope} state={state}
        hiddenMethod={spotlightOff ? item.options?.find(option => option.condition === "spotlightEnabled")?.value : undefined} />)}</div>
    </div>)}
    {state.error ? <p className="feature-error" role="alert">{state.error}</p> : null}
    {state.notice && (!preview || marks) ? <p className="rs-saved" role="status"><Icon name="check" />{t(preview ? "settings.registry.demoSaved" : "settings.registry.saved")}</p> : null}
  </section>;
}
function RegistryLoading({ label }: { label: string }) {
  return <div className="rs-loading" role="status" aria-label={label}>
    <span className="rs-loading-label"><span className="rs-spinner" aria-hidden="true" />{label}</span>
    {[0, 1, 2].map(index => <span key={index} className="rs-skeleton" aria-hidden="true" style={{ "--i": index } as CSSProperties}><i /><i /><i /></span>)}
  </div>;
}
function RegistryRow({ item, scope, state, hiddenMethod }: { item: SettingsRegistryItem; scope: SettingsRegistryScope; state: RegistryState; hiddenMethod?: string | undefined }) {
  const { t, resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const copy = localizeRegistryItem(item, resolvedLanguage);
  const layered = item.id === "bash.patterns" || item.id === "toolInterceptor.rules" || item.id === "bashInterceptor.patterns";
  const value = item.editableLayers?.[scope] ?? (layered ? scope === "global" ? [] : null : item.configuredValue);
  const format = (next: SettingsRegistryValue) => {
    const visible = hiddenMethod && Array.isArray(next) ? next.filter(method => method !== hiddenMethod) : next;
    return visible === null ? "" : typeof visible === "object" ? JSON.stringify(visible, null, 2) : String(visible);
  };
  const serialized = format(value);
  const [draft, setDraft] = useState(item.secret ? "" : serialized), [jsonError, setJsonError] = useState(false);
  const [pendingGlobalConfirm, setPendingGlobalConfirm] = useState(false);
  useLayoutEffect(() => { setDraft(item.secret ? "" : serialized); setJsonError(false); setPendingGlobalConfirm(false); }, [item.secret, serialized, scope]);
  const textTools = item.id === "tools.textToolCalls";
  const readOnly = item.scopePolicy === "read_only" || (textTools && item.source === "project");
  const wrongScope = (textTools || item.scopePolicy === "global_only") && scope === "session";
  const disabled = readOnly || wrongScope || state.busy || state.loading || !state.supports("settings.value.set");
  const commitSave = async (next: SettingsRegistryValue) => {
    if (await state.save(item.id, next, scope) && item.secret) setDraft("");
  };
  const save = async (next: SettingsRegistryValue) => {
    if (textTools && next === true) {
      setPendingGlobalConfirm(true);
      return;
    }
    setPendingGlobalConfirm(false);
    await commitSave(next);
  };
  const structured = ["array", "record", "json"].includes(item.type);
  const apply = () => {
    let next: SettingsRegistryValue = draft;
    try {
      if (item.type === "number") next = draft === "" ? null : Number(draft);
      else if (structured) next = JSON.parse(draft) as SettingsRegistryValue;
    } catch { setJsonError(true); return; }
    // Match the native ordered editor: a hidden method keeps its authored position.
    if (hiddenMethod && Array.isArray(next)) {
      const index = Array.isArray(value) ? value.indexOf(hiddenMethod) : -1;
      next = next.filter(method => method !== hiddenMethod);
      if (index >= 0) next.splice(index, 0, hiddenMethod);
    }
    setJsonError(false); void save(next);
  };
  const revert = () => { setDraft(item.secret ? "" : serialized); setJsonError(false); };
  const dirty = item.secret ? draft !== "" : draft !== serialized;
  const fold = useFoldEditor(structured && !layered && dirty, structured && jsonError);
  const choices = item.values ?? item.options?.map(option => option.value) ?? [];
  const sessionOverride = item.source === "runtime" || item.editableLayers?.session != null;
  const globalOverride = item.editableLayers?.global != null || item.secret && item.source === "global";
  const canClear = !readOnly && !state.busy && !state.loading && state.supports("settings.override.clear");
  const showEffective = !item.secret && JSON.stringify(item.effectiveValue) !== JSON.stringify(value);
  const effective = format(item.effectiveValue);
  const notes = showEffective || readOnly || wrongScope || item.warning || item.restartRequired || item.secret ? <>
    {item.secret ? <RowNote tone={item.configured ? "accent" : "neutral"} icon={item.configured ? "lock" : "unlock"}>{t(item.configured ? "settings.registry.configured" : "settings.registry.notConfigured")}</RowNote> : null}
    {showEffective ? <RowNote tone="info" icon="zap">{t("settings.registry.effective")}: <code>{effective.length > 80 ? `${effective.slice(0, 80)}…` : effective || "—"}</code></RowNote> : null}
    {readOnly ? <RowNote icon="lock">{textTools ? zh ? "项目不能授权，请先移除项目中的同名设置。" : "Projects cannot grant access. Remove the project setting first." : t("settings.registry.readOnly")}</RowNote> : null}
    {wrongScope ? <RowNote tone="warn" icon="info">{t("settings.registry.globalOnly")}</RowNote> : null}
    {item.restartRequired ? <RowNote tone="warn" icon="refresh">{t("settings.registry.restart")}</RowNote> : null}
    {item.warning ? <RowNote tone="warn" icon="alert" role="note">{t("settings.registry.warning")} {item.warning}</RowNote> : null}
  </> : null;
  const meta = <>
    <KeyChip id={item.id} zh={zh} />
    {sessionOverride && item.scopePolicy === "session_or_global" ? <button type="button" className="rs-meta-action" disabled={!canClear} onClick={() => void state.clear(item.id, "session")}><Icon name="undo" />{t("settings.registry.clearSession")}</button> : null}
    {scope === "global" && globalOverride ? <button type="button" className="rs-meta-action" disabled={!canClear} onClick={() => void state.clear(item.id, "global")}><Icon name="undo" />{t("settings.registry.clearGlobal")}</button> : null}
  </>;
  const jsonMessage = jsonError ? t("settings.registry.jsonError") : undefined;
  const extraParts: ReactNode[] = [];
  if (textTools && pendingGlobalConfirm && !disabled) {
    extraParts.push(
      <TextToolConfirmBanner
        key="global-confirm"
        action="on"
        disabled={disabled}
        onCancel={() => setPendingGlobalConfirm(false)}
        onConfirm={() => { setPendingGlobalConfirm(false); void commitSave(true); }}
      />,
    );
  }
  if (textTools) {
    extraParts.push(
      <TextToolPermission key="text-tools" item={item} disabled={readOnly || wrongScope || state.busy || state.loading}
        blockedReason={state.textToolBlock} change={action => void state.textTools(action)} />,
    );
  }
  if (item.defaultChange && scope === "global") {
    extraParts.push(
      <DefaultChangeChooser key="default-change" item={item} disabled={disabled} canClear={canClear}
        choose={keep => void state.review(item.id, item.defaultChange!, keep)} />,
    );
  }
  if (structured && !layered) {
    extraParts.push(
      <FoldEditor key="fold-editor" fold={fold} label={copy.label} value={draft} zh={zh} kind="json" disabled={disabled} dirty={dirty} canApply={dirty}
        hint={hiddenMethod ? (zh ? "Spotlight 已关闭，编辑顺序时会保留其原有位置。" : "Spotlight is off. Editing the order preserves its position.") : undefined}
        onChange={next => { setDraft(next); setJsonError(false); }} onApply={apply} onRevert={revert} applyLabel={t("settings.registry.apply")} error={jsonMessage} />,
    );
  }
  const extra = extraParts.length > 0 ? <>{extraParts}</> : undefined;
  return <div data-setting-id={item.id}><SettingRow className="rs-row" label={copy.label} desc={copy.description} source={settingSourceBadge(item.source)} wide={layered} meta={meta} notes={notes}
    extra={extra}>
    <div className="feature-control runtime-setting-control">
      {item.secret ? <InlineApplyInput secret label={copy.label} value={draft} onChange={setDraft} dirty={dirty} canApply={!!draft} disabled={disabled}
        onApply={apply} onRevert={revert} applyLabel={t("settings.registry.apply")} placeholder={item.configured ? "••••••••" : undefined} />
        : layered ? <RegistryRuleControl item={item} scope={scope} disabled={disabled || !item.editableLayers} zh={zh} label={copy.label} save={next => void save(next)} />
        : item.type === "boolean" ? <Switch label={copy.label} checked={value === true} disabled={disabled} onChange={next => void save(next)} />
        : item.type === "enum" ? <AppSelect className="select" aria-label={copy.label} disabled={disabled} value={String(value ?? "")} onChange={event => void save(event.target.value)}>{choices.map(option => <option key={option} value={option}>{copy.options?.[option]?.[zh ? 0 : 1] ?? registryOptionLabel(option, resolvedLanguage, option, item.id)}</option>)}</AppSelect>
        : structured ? <FoldToggle fold={fold} summary={valueSummary(draft, "json", zh)} zh={zh} disabled={disabled} />
        : <InlineApplyInput label={copy.label} type={item.type === "number" ? "number" : "text"} value={draft} onChange={setDraft} dirty={dirty} canApply={dirty} disabled={disabled}
          onApply={apply} onRevert={revert} applyLabel={t("settings.registry.apply")} />}
    </div>
  </SettingRow></div>;
}
