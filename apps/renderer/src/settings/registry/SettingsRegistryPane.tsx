import { useSecondaryOwner } from "../../conversationWorkspace/secondaryOwner";
import { useOwnerState } from "../../conversationWorkspace/SessionSurface";
import { secondaryRead } from "../../conversationWorkspace/projectReads";
import { readWorkbench, supportsWorkbenchReads } from "../../workbenchRead";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CommandInput, StudioClient } from "@omp-studio/client-contract";
import type { SettingsRegistryItem, SettingsRegistryResultMap, SettingsRegistryScope, SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { hostErrorMessage, waitReceipt } from "../../hostError";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import type { ActiveSettingsGroup } from "../catalog";
import type { NativePreferencesContext } from "../NativePreferencesPane";
import { SettingRow, Switch, settingSourceBadge } from "../SettingRow";
import { useHasSettingsScope, useSettingsScope } from "../SettingsScope";
import { settingsRegistryGroup, registryCustomSettingIds } from "./domainMapping";
import { localizeRegistryItem } from "./localeOverrides";
import { registryOptionLabel } from "./optionLabels";
import { lazyPanel } from "../../DeferredPanel";
const RegistryRuleControl = lazyPanel(() => import("./customControls").then(module => ({ default: module.RegistryRuleControl })));
import type * as RegistryPreview from "./settingsRegistryPreview";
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
  refresh(): Promise<void>;
}
const RegistryContext = createContext<RegistryState | null>(null);

export function SettingsRegistryProvider({ workspaceId, client, context, children }: { workspaceId?: string | undefined; client?: StudioClient | undefined; context?: NativePreferencesContext | undefined; children: ReactNode }) {
  const { preview } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const sessionId = context?.sessionId;
  const supports = (kind: string) => preview || !!(client && context?.available && sessionId && context.capabilities?.capabilities.some(row => row.id === kind && row.grade !== "unavailable"));
  const modern = supports("settings.registry.read");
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
        setItems(module.createSettingsRegistryPreview());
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

  const mutate = async (id: string, scope: SettingsRegistryScope, value?: SettingsRegistryValue): Promise<boolean> => {
    const kind = value === undefined ? "settings.override.clear" : "settings.value.set";
    if (locked.current || loading || !supports(kind)) return false;
    const stamp = epoch.current;
    locked.current = true; setBusy(true); setFailure(null); setNotice(false);
    try {
      if (preview) {
        if (!previewModule.current) return false;
        const changed = previewModule.current.changeSettingsRegistryPreview(items, base.current, id, scope, value);
        base.current = changed.base; setItems(changed.items);
      } else {
        const result = value === undefined
          ? await invoke("settings.override.clear", { sessionId: sessionId!, id, scope })
          : await invoke("settings.value.set", { sessionId: sessionId!, id, value, scope });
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
  return <RegistryContext.Provider value={{ items, modern, loading, busy, error, notice, supports, save: (id, value, scope) => mutate(id, scope, value), clear: (id, scope) => mutate(id, scope), refresh }}>{children}</RegistryContext.Provider>;
}
export function useSettingsRegistry(): RegistryState {
  const state = useContext(RegistryContext);
  if (!state) throw new Error("SettingsRegistryProvider is required.");
  return state;
}

/** A missing capability keeps existing older-Runtime entrypoints rather than probing unknown operations. */
export function SettingsRegistryPane({ group, inspectBackend, fallback, exclude = registryCustomSettingIds }: { group: ActiveSettingsGroup; inspectBackend?: "hindsight" | "mnemopi" | undefined; fallback?: ReactNode; exclude?: ReadonlySet<string> }) {
  const state = useSettingsRegistry();
  const { t } = useI18n(), { preview, marks } = usePreviewMode();
  const [scope, setScope] = useSettingsScope();
  const sharedScope = useHasSettingsScope();
  if (!state.modern) return <>{fallback}</>;
  const backend = state.items.find(item => item.id === "memory.backend")?.configuredValue;
  const rows = state.items.filter(item => {
    if (settingsRegistryGroup(item) !== group || exclude.has(item.id)) return false;
    if (backend === undefined) return true;
    const domain = item.id.split(".", 1)[0];
    return (domain !== "hindsight" && domain !== "mnemopi") || domain === backend || domain === inspectBackend;
  });
  return <section className="feature-settings" aria-label={t("settings.registry.title")}>
    {!sharedScope ? <label className="small muted">{t("settings.registry.scope")}<AppSelect className="select" aria-label={t("settings.registry.scope")} value={scope} onChange={event => setScope(event.target.value as SettingsRegistryScope)}><option value="global">{t("settings.registry.global")}</option><option value="session">{t("settings.registry.session")}</option></AppSelect></label> : null}
    {preview && marks ? <span className="feature-eyebrow">{t("common.demo")}</span> : null}
    {state.loading ? <p role="status">{t("settings.registry.loading")}</p> : null}
    {rows.map(item => <RegistryRow key={item.id} item={item} scope={scope} state={state} />)}
    {state.error ? <p className="feature-error" role="alert">{state.error}</p> : null}
    {state.notice && (!preview || marks) ? <p role="status">{t(preview ? "settings.registry.demoSaved" : "settings.registry.saved")}</p> : null}
  </section>;
}
function RegistryRow({ item, scope, state }: { item: SettingsRegistryItem; scope: SettingsRegistryScope; state: RegistryState }) {
  const { t, resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const copy = localizeRegistryItem(item, resolvedLanguage);
  const layered = item.id === "bash.patterns" || item.id === "toolInterceptor.rules" || item.id === "bashInterceptor.patterns";
  const value = item.editableLayers?.[scope] ?? (layered ? scope === "global" ? [] : null : item.configuredValue);
  const format = (next: SettingsRegistryValue) => next === null ? "" : typeof next === "object" ? JSON.stringify(next, null, 2) : String(next);
  const serialized = format(value);
  const [draft, setDraft] = useState(item.secret ? "" : serialized), [jsonError, setJsonError] = useState(false);
  useLayoutEffect(() => { setDraft(item.secret ? "" : serialized); setJsonError(false); }, [item.secret, serialized, scope]);
  const readOnly = item.scopePolicy === "read_only";
  const wrongScope = item.scopePolicy === "global_only" && scope === "session";
  const disabled = readOnly || wrongScope || state.busy || state.loading || !state.supports("settings.value.set");
  const save = async (next: SettingsRegistryValue) => { if (await state.save(item.id, next, scope) && item.secret) setDraft(""); };
  const apply = () => {
    let next: SettingsRegistryValue = draft;
    try {
      if (item.type === "number") next = draft === "" ? null : Number(draft);
      else if (["array", "record", "json"].includes(item.type)) next = JSON.parse(draft) as SettingsRegistryValue;
    } catch { setJsonError(true); return; }
    setJsonError(false); void save(next);
  };
  const choices = item.values ?? item.options?.map(option => option.value) ?? [];
  const sessionOverride = item.source === "runtime" || item.editableLayers?.session != null;
  const globalOverride = item.editableLayers?.global != null || item.secret && item.source === "global";
  const canClear = !readOnly && !state.busy && !state.loading && state.supports("settings.override.clear");
  return <div data-setting-id={item.id}><SettingRow label={copy.label} desc={copy.description} source={settingSourceBadge(item.source)} wide={layered || ["array", "record", "json"].includes(item.type)}>
    <div className="feature-control runtime-setting-control">
      <code className="small muted">{item.id}</code>
      {item.secret ? <><span className="small muted">{t(item.configured ? "settings.registry.configured" : "settings.registry.notConfigured")}</span><input className="input" type="password" autoComplete="new-password" aria-label={copy.label} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} /><button className="btn small outline" disabled={disabled || !draft} onClick={apply}>{t("settings.registry.apply")}</button></>
        : layered ? <RegistryRuleControl item={item} scope={scope} disabled={disabled || !item.editableLayers} zh={zh} label={copy.label} save={next => void save(next)} />
        : item.type === "boolean" ? <Switch label={copy.label} checked={value === true} disabled={disabled} onChange={next => void save(next)} />
        : item.type === "enum" ? <AppSelect className="select" aria-label={copy.label} disabled={disabled} value={String(value ?? "")} onChange={event => void save(event.target.value)}>{choices.map(option => <option key={option} value={option}>{copy.options?.[option]?.[zh ? 0 : 1] ?? registryOptionLabel(option, resolvedLanguage, option, item.id)}</option>)}</AppSelect>
        : <>{["array", "record", "json"].includes(item.type) ? <textarea className="input mono" rows={4} aria-label={copy.label} value={draft} disabled={disabled} onChange={event => { setDraft(event.target.value); setJsonError(false); }} /> : <input className="input" type={item.type === "number" ? "number" : "text"} aria-label={copy.label} disabled={disabled} value={draft} onChange={event => setDraft(event.target.value)} />}<button className="btn small outline" disabled={disabled} onClick={apply}>{t("settings.registry.apply")}</button></>}
      {sessionOverride && item.scopePolicy === "session_or_global" ? <button className="btn small ghost" disabled={!canClear} onClick={() => void state.clear(item.id, "session")}>{t("settings.registry.clearSession")}</button> : null}
      {scope === "global" && globalOverride ? <button className="btn small ghost" disabled={!canClear} onClick={() => void state.clear(item.id, "global")}>{t("settings.registry.clearGlobal")}</button> : null}
      {!item.secret && JSON.stringify(item.effectiveValue) !== JSON.stringify(value) ? <span className="small muted">{t("settings.registry.effective")}: {format(item.effectiveValue)}</span> : null}
      {readOnly ? <span className="small muted">{t("settings.registry.readOnly")}</span> : null}
      {wrongScope ? <span className="small muted">{t("settings.registry.globalOnly")}</span> : null}
      {item.warning ? <p role="note" className="small">{t("settings.registry.warning")} {item.warning}</p> : null}
      {item.restartRequired ? <span className="small muted">{t("settings.registry.restart")}</span> : null}
      {jsonError ? <span role="alert">{t("settings.registry.jsonError")}</span> : null}
    </div>
  </SettingRow></div>;
}
