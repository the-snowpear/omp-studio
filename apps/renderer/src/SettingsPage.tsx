import { lazyPanel } from "./DeferredPanel";
import { TimeTravelSettings } from "./settings/TimeTravelSettings";
import { FeatureSettingsProvider } from "./settings/useFeatureSettings";
import { motionReduced } from "./motion";
import "./composer/prediction.css";
import type { NativePreferencesContext } from "./settings/NativePreferencesPane";
/**
 * 设置页：按用途分类、搜索和定位具体设置。
 *
 * 职责原则：设置页只负责「改变全局行为」，不管理对象——模型 / Provider /
 * 角色 / Fallback 在模型配置页，能力启停在能力中心，子代理定义在模型配置
 * · 子代理，会话管理在历史页，Runtime / Bridge / 日志在诊断页。
 *
 * 数据面：真实模式读取本机偏好与 Host / Runtime 设置；预览控件只改演示状态。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { tabPaneClass, tabPaneRole, useOverlappingTabs } from "./pageTransition";
import { useI18n } from "./i18n";
import { usePreviewMode } from "./preview/PreviewContext";
import { isEmbedMode } from "./embed/websiteEmbed";
import { type AppSettings, useAppSettings } from "./settings/appSettings";
import { ConversationWidthProvider, useConversationWidth } from "./settings/ConversationWidthContext";
import { SlidingTabs } from "./SlidingTabs";
import type { IconName } from "./icons";
import type {
  ApprovalModeId,
  RuntimeDemoApi,
  RuntimeSettingsCtl,
  SettingsCtl,
} from "./settings/tabs";
import type {
  RuntimeSettingsReadModel,
  StudioCompactionSpeculation,
  StudioRuntimeSettingKey,
  StudioRuntimeSettingValue,
  StudioRuntimeSettingsActivation,
} from "@omp-studio/client-contract";
import { LocalSettings } from "./settings/LocalSettings";
import { SettingsRegistryProvider, SettingsRegistryPane, useSettingsRegistry } from "./settings/registry/SettingsRegistryPane";
import { AppSelect } from "./AppSelect";
import { SettingsScopeProvider, useSettingsScope } from "./settings/SettingsScope";
import { GUI_GROUPS, SETTINGS_CATALOG, buildSettingsCatalog, SETTINGS_GROUPS, resolveSettingsGroup, type ActiveSettingsGroup } from "./settings/catalog";
import { GUI_SETTING_DEFINITIONS } from "@omp-studio/studio-protocol";

import { takeSettingsIntent } from "./pageIntents";
export { SETTINGS_INTENT_KEY, setSettingsIntent, type SettingsGroupId } from "./pageIntents";

type GroupId = ActiveSettingsGroup;

const FEATURE_SETTINGS_GROUPS: ReadonlySet<GroupId> = new Set([
  "interaction",
  "voice",
  "context",
  "files",
  "tasks",
  "models",
  "permissions",
  "maintenance",
]);

/** Optional Runtime settings seam; App decides whether/how to persist writes. */
export interface RuntimeSettingsApi {
  readonly snapshot?: RuntimeSettingsReadModel;
  readonly activation?: StudioRuntimeSettingsActivation;
  readonly compactionSpeculation?: StudioCompactionSpeculation;
  readonly pendingKey?: StudioRuntimeSettingKey;
  readonly error?: string;
  readonly onSet?: (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue, persist?: boolean) => void | Promise<void>;
}

const EMBED_LIVE_APP_KEYS = ["theme", "density", "light", "fileTypePalette"] as const;

function extractEmbedLivePatch(patch: Partial<AppSettings>): Partial<AppSettings> {
  const livePatch: Partial<AppSettings> = {};
  for (const key of EMBED_LIVE_APP_KEYS) {
    if (patch[key] !== undefined) {
      (livePatch as Record<string, unknown>)[key] = patch[key];
    }
  }
  return livePatch;
}

/** Reuse the global provider; standalone settings surfaces keep a local demo boundary. */
type SettingsDemo = typeof import("./preview/settingsPreview");
type DemoState = {
  app: ReturnType<SettingsDemo["usePreviewAppSettings"]>;
  runtime: RuntimeDemoApi;
  defaults: AppSettings;
  approval: ApprovalModeId;
};
type SettingsProps = Parameters<typeof SettingsPageContent>[0];
const PreviewSettings = lazyPanel(async () => {
  const demo = await import("./preview/settingsPreview");
  return { default: function Preview(props: SettingsProps) {
    const app = demo.usePreviewAppSettings();
    const runtime = demo.useRuntimeDemo();
    return <SettingsPageContent {...props} demo={{ app, runtime, defaults: demo.PREVIEW_APP_SETTINGS, approval: demo.PREVIEW_APPROVAL_MODE }} />;
  } };
});

export function SettingsPage(props: SettingsProps) {
  const { preview } = usePreviewMode();
  return <SettingsScopeProvider><ConversationWidthProvider><SettingsRegistryProvider workspaceId={props.workspaceId} client={props.client} context={props.nativeContext}>{preview ? <PreviewSettings {...props} /> : <SettingsPageContent {...props} />}</SettingsRegistryProvider></ConversationWidthProvider></SettingsScopeProvider>;
}

function SettingsPageContent({
  demo,
  client,
  approvalMode,
  onSetApprovalMode,
  onForgetApprovals,
  runtimeSettings,
  nativeContext,
  onOpenWorktree,
  predictionSessionId,
  predictionAvailable = false,
  onDictationModels,
  onOpenModels,
  memoryTargetId = null,
}: {
  workspaceId?: string | undefined;
  demo?: DemoState;
  client?: import("@omp-studio/client-contract").StudioClient;
  /** 当前 Runtime 审批模式；undefined = 无 Runtime 快照。 */
  approvalMode?: ApprovalModeId;
  onSetApprovalMode: (mode: ApprovalModeId) => void;
  /** Clears remembered approvals in the active Runtime; omitted without a session. */
  onForgetApprovals?: () => Promise<void>;
  /** Optional Runtime settings read/write surface; omitted on older Runtime versions. */
  runtimeSettings?: RuntimeSettingsApi;
  nativeContext?: NativePreferencesContext | undefined;
  onOpenWorktree?: ((workspaceId: string) => Promise<void>) | undefined;
  predictionSessionId?: string | undefined;
  predictionAvailable?: boolean;
  onDictationModels?: (() => void) | undefined;
  onOpenModels?: ((tab: "providers" | "roles") => void) | undefined;
  memoryTargetId?: string | null | undefined;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const groups: ReadonlyArray<readonly [GroupId, IconName, string]> = SETTINGS_GROUPS.map(([id, icon, cn, en]) => [id, icon, zh ? cn : en]);

  const [initialIntent] = useState(() => takeSettingsIntent());
  const [group, setGroup] = useState<GroupId>(() => initialIntent ? resolveSettingsGroup(initialIntent.group) : "general");
  const [visited, setVisited] = useState<ReadonlySet<GroupId>>(() => new Set([initialIntent ? resolveSettingsGroup(initialIntent.group) : "general"]));
  const [target, setTarget] = useState<string | undefined>(initialIntent?.setting ?? (initialIntent?.group === "background" ? "background" : undefined));
  const [query, setQuery] = useState("");
  const [inspectBackend, setInspectBackend] = useState<"mnemopi" | "hindsight" | undefined>();
  const [scope, setScope] = useSettingsScope();
  const [previewValues, setPreviewValues] = useState<Partial<RuntimeSettingsReadModel>>({});
  useEffect(() => { setInspectBackend(undefined); }, [previewValues["memory.backend"], runtimeSettings?.snapshot?.["memory.backend"]]);
  useEffect(() => { setVisited(current => current.has(group) ? current : new Set([...current, group])); }, [group]);
  const groupIndex = groups.findIndex(([id]) => id === group);
  const { incoming, outgoing, dir, live, stageRef } = useOverlappingTabs(group, groupIndex >= 0 ? groupIndex : 0);
  const { preview, marks } = usePreviewMode();
  const embed = isEmbedMode();

  const real = useAppSettings();
  const conversationWidth = useConversationWidth();

  const [flash, setFlash] = useState<string | null>(null);
  const [runtimePendingKey, setRuntimePendingKey] = useState<StudioRuntimeSettingKey | undefined>(undefined);
  const [runtimeWriteError, setRuntimeWriteError] = useState<string | undefined>(undefined);
  const [runtimeNotice, setRuntimeNotice] = useState<string | undefined>(undefined);
  const runtimeEpoch = useRef(0);

  useEffect(() => {
    runtimeEpoch.current++;
    setRuntimePendingKey(undefined);
    setRuntimeWriteError(undefined);
    setRuntimeNotice(undefined);
    return () => { runtimeEpoch.current++; };
  }, [nativeContext?.sessionId]);

  useEffect(() => {
    if (!runtimeNotice) return;
    const timer = window.setTimeout(() => setRuntimeNotice(undefined), 3000);
    return () => window.clearTimeout(timer);
  }, [runtimeNotice]);

  useEffect(() => {
    if (flash === null) return;
    const timer = window.setTimeout(() => setFlash(null), 2400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const flashDemo = () => { if (marks) setFlash(t("settings.general.demoFlash")); };

  const demoRuntime: RuntimeDemoApi | undefined = preview
    ? {
      value: demo!.runtime.value,
      setValue: (key, value) => {
        demo!.runtime.setValue(key, value);
        flashDemo();
      },
      flag: demo!.runtime.flag,
      toggle: (key) => {
        demo!.runtime.toggle(key);
        flashDemo();
      },
    }
    : undefined;

  const setDemoRuntimeSetting = (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue): void => {
    if (!demoRuntime) return;
    if (key in GUI_SETTING_DEFINITIONS) setPreviewValues(current => ({ ...current, [key]: value }));
    if (typeof value === "boolean") {
      if (demoRuntime.flag(key) !== value) demoRuntime.toggle(key);
      else flashDemo();
      return;
    }
    demoRuntime.setValue(key, Array.isArray(value) ? value.join(",") : typeof value === "object" ? JSON.stringify(value) : String(value));
  };

  const setRealRuntimeSetting = async (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue, persist?: boolean): Promise<void> => {
    const onSet = runtimeSettings?.onSet;
    if (!onSet) return;
    const epoch = runtimeEpoch.current;
    setRuntimeWriteError(undefined);
    setRuntimeNotice(undefined);
    setRuntimePendingKey(key);
    try {
      if (persist === undefined) await onSet(key, value);
      else await onSet(key, value, persist);
      if (runtimeEpoch.current === epoch) setRuntimeNotice(zh ? "设置已保存。" : "Setting saved.");
    } catch (error) {
      if (runtimeEpoch.current === epoch) setRuntimeWriteError(error instanceof Error && error.message.length > 0 ? error.message : t("settings.runtime.writeError"));
    } finally {
      if (runtimeEpoch.current === epoch) setRuntimePendingKey((current) => current === key ? undefined : current);
    }
  };

  const ctl: SettingsCtl = preview
    ? {
      preview: true,
      app: {
        ...demo!.app.app,
        ...(embed ? {
          theme: real.settings.theme,
          density: real.settings.density,
          light: real.settings.light,
          fileTypePalette: real.settings.fileTypePalette,
        } : {}),
        conversationWidthMode: conversationWidth.mode,
        conversationCustomWidth: conversationWidth.customWidth,
      },
      updateApp: (patch) => {
        demo!.app.patch(patch);
        conversationWidth.update(patch);
        if (embed) {
          const livePatch = extractEmbedLivePatch(patch);
          if (Object.keys(livePatch).length > 0) real.update(livePatch);
        }
        flashDemo();
      },
      resetApp: (keys) => {
        const patch: Partial<AppSettings> = {};
        for (const key of keys) {
          (patch as Record<string, unknown>)[key] = demo!.defaults[key];
        }
        demo!.app.patch(patch);
        conversationWidth.update(patch);
        if (embed) {
          const livePatch = extractEmbedLivePatch(patch);
          if (Object.keys(livePatch).length > 0) real.update(livePatch);
        }
        flashDemo();
      },
      approvalMode: demo!.approval,
      setApprovalMode: () => flashDemo(),
      forgetApprovals: async () => flashDemo(),
    }
    : {
      preview: false,
      app: real.settings,
      updateApp: real.update,
      resetApp: real.reset,
      approvalMode,
      setApprovalMode: onSetApprovalMode,
      ...(onForgetApprovals === undefined ? {} : { forgetApprovals: onForgetApprovals }),
    };

  let runtime: RuntimeSettingsCtl = { preview: false };
  if (preview) {
    runtime = {
      preview: true,
      compactionSpeculation: "armed",
      previewValues,
      set: (key, value) => setDemoRuntimeSetting(key, value),
    };
  } else {
    if (runtimeSettings?.snapshot !== undefined) runtime = { ...runtime, snapshot: runtimeSettings.snapshot };
    if (runtimeSettings?.activation !== undefined) runtime = { ...runtime, activation: runtimeSettings.activation };
    if (runtimeSettings?.compactionSpeculation !== undefined) runtime = { ...runtime, compactionSpeculation: runtimeSettings.compactionSpeculation };
    const pendingKey = runtimeSettings?.pendingKey ?? runtimePendingKey;
    if (pendingKey !== undefined) runtime = { ...runtime, pendingKey };
    const error = runtimeSettings?.error ?? runtimeWriteError;
    if (error !== undefined) runtime = { ...runtime, error };
    if (runtimeSettings?.onSet !== undefined) {
      runtime = { ...runtime, set: (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue, persist?: boolean) => { void setRealRuntimeSetting(key, value, persist ?? (scope === "global")); } };
    }
  }

  const registry = useSettingsRegistry();
  const catalog = useMemo(() => registry.modern && registry.items.length ? buildSettingsCatalog(registry.items) : SETTINGS_CATALOG, [registry.modern, registry.items]);
  const registryRuntime = useMemo<RuntimeSettingsCtl>(() => {
    const registrySnapshot = Object.fromEntries(registry.items.map(item => [item.id, item.effectiveValue])) as unknown as RuntimeSettingsReadModel;
    const registryCredential = registry.items.find(item => item.id === "hindsight.apiToken");
    return { preview, snapshot: registrySnapshot, previewValues: registrySnapshot, activation: { configured: {}, restartRequired: [], ...(registryCredential ? { hindsightCredential: { configured: registryCredential.configured === true, source: registryCredential.source } } : {}) } };
  }, [registry.items, preview]);
  const searchText = query.trim().toLocaleLowerCase();
  const results = searchText ? catalog.filter(entry => [entry.zh, entry.en, entry.id, entry.keywords].some(value => value?.toLocaleLowerCase().includes(searchText)))
    .filter((entry, index, items) => items.findIndex(other => other.group === entry.group && other.zh === entry.zh && other.en === entry.en) === index) : [];

  useEffect(() => {
    if (!target || query.trim()) return;
    const entry = catalog.find(item => item.id === target);
    if (!entry || entry.group !== group) return;
    let frame = 0;
    let attempts = 0;
    let element: HTMLElement | undefined;
    const find = () => {
      const panel = document.getElementById(`set-${group}`);
      const label = zh ? entry.targetZh : entry.targetEn;
      const lower = label.toLocaleLowerCase();
      element = Array.from(panel?.querySelectorAll<HTMLElement>("[data-setting-label], h3, h4, summary") ?? [])
        .find(candidate => candidate.dataset.settingLabel === label
          || candidate.dataset.settingLabel?.toLocaleLowerCase() === lower
          || candidate.textContent?.trim().startsWith(label)
          || candidate.textContent?.trim().toLocaleLowerCase().startsWith(lower));
      if (!element && panel && !panel.querySelector(".spinner, .rs-spinner") && attempts >= 12) {
        element = panel.querySelector<HTMLElement>("h3") ?? undefined;
      }
      if (element) {
        element.scrollIntoView?.({ block: "center", behavior: motionReduced() ? "instant" : "smooth" });
        element.classList.add("settings-search-highlight");
        const control = element.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex='0']");
        if (control) control.focus({ preventScroll: true });
        else { element.tabIndex = -1; element.focus({ preventScroll: true }); }
      } else if (++attempts < 240) {
        frame = requestAnimationFrame(find);
      }
    };
    frame = requestAnimationFrame(find);
    const timer = window.setTimeout(() => { element?.classList.remove("settings-search-highlight"); setTarget(undefined); }, 4500);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); element?.classList.remove("settings-search-highlight"); };
  }, [target, group, query, zh, incoming, catalog]);

  const featureSettingsActive = FEATURE_SETTINGS_GROUPS.has(group)
    || Array.from(visited).some(id => FEATURE_SETTINGS_GROUPS.has(id));

  const legacyGroupContent = (id: GroupId) => {
    const visible = group === id;
    switch (id) {
      case "general": return <><LocalSettings ctl={ctl} section="general" /><TimeTravelSettings client={client} visible={visible} /></>;
      case "appearance": return <><LocalSettings ctl={ctl} section="appearance" /><BackgroundSettingsPane ctl={ctl} visible={visible} onDemoAction={flashDemo} /></>;
      case "interaction": return <>
        <LocalSettings ctl={ctl} section="interaction" />
        <InteractionTab ctl={ctl} prediction={undefined} />
        <LegacyRuntimeRows runtime={runtime} names={GUI_GROUPS.interaction} title={zh ? "消息与回答" : "Messages and responses"} />
        {preview || nativeContext?.capabilities?.capabilities.some(item => item.id === "prediction.status" && item.grade !== "unavailable")
          ? <PredictionSettingsPane client={client} context={nativeContext} visible={visible} />
          : <><LegacyRuntimeRows runtime={runtime} names={["spelling.autocomplete"]} title={zh ? "预测输入" : "Predictive input"} />{predictionAvailable ? <PredictionSettings client={client} sessionId={predictionSessionId} available={predictionAvailable} /> : null}</>}
        <FeatureSettingsPane group="interaction" client={client} context={nativeContext} visible={visible} />
        <NativePreferencesPane client={client} context={nativeContext} visible={visible} groups={["titles"]} />
      </>;
      case "voice": return <><DictationSettingsPane client={client} context={nativeContext} visible={visible} {...(onDictationModels ? { onModels: onDictationModels } : {})} /><FeatureSettingsPane group="voice" client={client} context={nativeContext} visible={visible} /></>;
      case "context": return <><ContextTab demo={demoRuntime} runtime={runtime} /><LegacyRuntimeRows runtime={runtime} names={GUI_GROUPS.context} inspectBackend={inspectBackend} title={zh ? "压缩与记忆" : "Compaction and memory"} /><MemoryCredentialPane runtime={runtime} targetId={memoryTargetId} client={client} inspect={inspectBackend === "hindsight"} /><p className="settings-link-row"><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("roles")}>{zh ? "管理模型专属压缩阈值" : "Manage per-model compaction thresholds"}</button></p><FeatureSettingsPane group="context" excludeKeys={["retry.fallbackOn"]} client={client} context={nativeContext} visible={visible} /></>;
      case "files": return <><TerminalSettings ctl={ctl} /><FileViewerSettings /><FilesTab demo={demoRuntime} runtime={runtime} /><LegacyRuntimeRows runtime={runtime} names={GUI_GROUPS.files} title={zh ? "编辑、诊断与 Shell" : "Editing, diagnostics and shell"} /><NativePreferencesPane client={client} context={nativeContext} visible={visible} groups={["tools"]} /><TodoBackendSettings client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="files" client={client} context={nativeContext} visible={visible} /></>;
      case "tasks": return <><TasksTab demo={demoRuntime} runtime={runtime} /><LegacyRuntimeRows runtime={runtime} names={GUI_GROUPS.tasks} title={zh ? "子任务与代理" : "Subagents and tasks"} /><SessionBudgetPane client={client} sessionId={nativeContext?.sessionId} available={nativeContext?.available === true} visible={visible} capabilities={nativeContext?.capabilities} /><FeatureSettingsPane group="tasks" excludeKeys={["bash.gitGuard"]} client={client} context={nativeContext} visible={visible} /><SessionWorktreesPane client={client} context={nativeContext} visible={visible} onOpenWorkspace={onOpenWorktree} /><NativePreferencesPane client={client} context={nativeContext} visible={visible} groups={["advisor"]} /><AdvisorConfigPane client={client} context={nativeContext} visible={visible} /></>;
      case "models": return <><div className="settings-link-row"><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("providers")}>{zh ? "管理 Provider" : "Manage providers"}</button><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("roles")}>{zh ? "管理模型角色" : "Manage model roles"}</button></div><LegacyRuntimeRows runtime={runtime} names={GUI_GROUPS.models} title={zh ? "模型服务与重试" : "Model services and retries"} /><Runtime1830Rows runtime={runtime} demo={demoRuntime} /><RuntimeUpgradeRows runtime={runtime} demo={demoRuntime} /><FeatureSettingsPane group="models" client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="auxiliary" client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="context" keys={["retry.fallbackOn"]} client={client} context={nativeContext} visible={visible} /></>;
      case "permissions": return <><PermissionsTab ctl={ctl} demo={demoRuntime} runtime={runtime} /><FeatureSettingsPane group="permissions" client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="tasks" keys={["bash.gitGuard"]} client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="shell" client={client} context={nativeContext} visible={visible} /></>;
      case "maintenance": return <><OfficeComponentSettings /><LocalSettings ctl={ctl} section="maintenance" /><AdvancedTab demo={demoRuntime} runtime={runtime} /><FeatureSettingsPane group="experimental" client={client} context={nativeContext} visible={visible} /><FeatureSettingsPane group="maintenance" client={client} context={nativeContext} visible={visible} /><ArtifactStorageSettings client={client} /><NativePreferencesPane client={client} context={nativeContext} visible={visible} groups={["diagnostics"]} /></>;
      case "unsupported": return <UnsupportedSettings />;
      case "repoPool": return <RepoPoolSettingsPane visible={visible} />; // [fork-seam] 仓库池设置组
    }
  };

  const groupContent = (id: GroupId) => {
    if (!registry.modern || id === "unsupported") return legacyGroupContent(id);
    const visible = group === id;
    const settings = <SettingsRegistryPane group={id} inspectBackend={inspectBackend} />;
    const custom = <RegistryCustomControls group={id} items={registry.items} client={client} context={nativeContext} visible={visible} disabled={registry.busy || registry.loading || !registry.supports("settings.value.set")} loading={registry.loading} canWrite={registry.supports("settings.value.set")} canClear={registry.supports("settings.override.clear")} runtime={registryRuntime} memoryTargetId={memoryTargetId} onSaved={() => { void registry.refresh(); }} save={registry.save} clear={registry.clear} onDictationModels={onDictationModels} />;
    switch (id) {
      case "general": return <><LocalSettings ctl={ctl} section="general" /><TimeTravelSettings client={client} visible={visible} />{settings}</>;
      case "appearance": return <><LocalSettings ctl={ctl} section="appearance" /><BackgroundSettingsPane ctl={ctl} visible={visible} onDemoAction={flashDemo} />{settings}</>;
      case "interaction": return <><LocalSettings ctl={ctl} section="interaction" /><InteractionTab ctl={ctl} prediction={undefined} /><PredictionSettingsPane client={client} context={nativeContext} visible={visible} />{settings}</>;
      case "voice": return <>{custom}{settings}</>;
      case "context": return <>{settings}{custom}<p className="settings-link-row"><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("roles")}>{zh ? "管理模型专属压缩阈值" : "Manage per-model compaction thresholds"}</button></p></>;
      case "files": return <><TerminalSettings ctl={ctl} /><FileViewerSettings />{settings}{custom}</>;
      case "tasks": return <><SessionBudgetPane client={client} sessionId={nativeContext?.sessionId} available={nativeContext?.available === true} visible={visible} capabilities={nativeContext?.capabilities} />{settings}{custom}<SessionWorktreesPane client={client} context={nativeContext} visible={visible} onOpenWorkspace={onOpenWorktree} /><AdvisorConfigPane client={client} context={nativeContext} visible={visible} /></>;
      case "models": return <><div className="settings-link-row"><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("providers")}>{zh ? "管理 Provider" : "Manage providers"}</button><button className="btn small outline" disabled={!onOpenModels} onClick={() => onOpenModels?.("roles")}>{zh ? "管理模型角色" : "Manage model roles"}</button></div>{settings}</>;
      case "permissions": return <><PermissionsTab ctl={ctl} demo={demoRuntime} runtime={runtime} registry />{settings}</>;
      case "maintenance": return <><OfficeComponentSettings /><LocalSettings ctl={ctl} section="maintenance" /><AdvancedTab demo={demoRuntime} runtime={runtime} />{settings}<ArtifactStorageSettings client={client} /></>;
      case "repoPool": return <RepoPoolSettingsPane visible={visible} />; // [fork-seam] 仓库池设置组
    }
  };

  return (
    <FeatureSettingsProvider client={client} context={nativeContext} active={!registry.modern && featureSettingsActive}>
    <div className="page-wide set-layout">
      <aside className="settings-sidebar">
        <label className="settings-search-label" htmlFor="settings-search">{zh ? "搜索设置" : "Search settings"}</label>
        <input id="settings-search" className="input settings-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={zh ? "名称或配置键" : "Name or key"} />
        <SlidingTabs id="setSide" collapseAt={860} ariaLabel={t("settings.title")} value={group} onChange={next => { setGroup(next); setQuery(""); setTarget(undefined); setInspectBackend(undefined); }}
          items={groups.map(([id, icon, label]) => ({ id, icon, label, buttonId: `setTab-${id}`, panelId: `set-${id}` }))} />
      </aside>
      <div className="cap-main" id="setMain">
        {flash ? <div className="set-flash" role="status">{flash}</div> : null}
        {runtimeNotice ? <div className="set-flash" role="status">{runtimeNotice}</div> : null}
        {searchText ? <div className="settings-search-results" role="region" aria-label={zh ? "搜索结果" : "Search results"}>
          <h3>{zh ? "搜索结果" : "Search results"}</h3>
          <p className="desc" role="status">{results.length ? (zh ? `找到 ${results.length} 项` : `${results.length} results`) : (zh ? "没有找到匹配的设置。" : "No matching settings.")}</p>
          {results.map(entry => <button type="button" className="settings-search-result" key={entry.id} onClick={() => { setInspectBackend(entry.id.startsWith("hindsight.") ? "hindsight" : entry.id.startsWith("mnemopi.") ? "mnemopi" : undefined); setGroup(entry.group); setQuery(""); setTarget(entry.id); }}>
            <span>{zh ? entry.zh : entry.en}</span><small>{groups.find(([id]) => id === entry.group)?.[2]}</small>
          </button>)}
        </div> : null}
        <div className="cap-pane-stage" ref={stageRef} hidden={!!searchText}>
          {groups.filter(([id]) => visited.has(id) || id === incoming || id === outgoing).map(([id,, label]) =>
            <div className={`set-group ${tabPaneClass(tabPaneRole(id, incoming, outgoing, live), dir)}`} data-tab-pane={id}
              hidden={id !== incoming && id !== outgoing} inert={id === outgoing ? true : undefined}
              id={`set-${id}`} key={id} role="tabpanel" aria-labelledby={`setTab-${id}`} tabIndex={0}>
              {id !== "unsupported" ? <><h3>{label}{preview && marks ? <span className="chip amber xs demo-chip">{t("common.demo")}</span> : null}</h3>
                <p className="desc">{zh ? "本机外观和应用偏好保存在此设备；运行设置可选择用户配置或当前会话。" : "Appearance and app preferences are stored on this device; Runtime settings can target user configuration or the current session."}</p></> : null}
              {id !== "unsupported" && id !== "repoPool" && (registry.modern || id !== "general" && id !== "appearance") ? <label className="settings-scope small muted">{zh ? "运行设置保存到" : "Save Runtime settings to"}<AppSelect className="select" aria-label={zh ? "运行设置保存范围" : "Runtime setting scope"} value={scope} onChange={event => setScope(event.target.value as "global" | "session")}><option value="global">{zh ? "用户配置" : "User configuration"}</option><option value="session">{zh ? "仅当前会话" : "Current session only"}</option></AppSelect></label> : null}{/* [fork-seam] 仓库池组是本机数据，不显示运行设置范围 */}
              {groupContent(id)}
            </div>)}
        </div>
      </div>
    </div>
    </FeatureSettingsProvider>
  );
}

const TodoBackendSettings = lazyPanel(() => import("./settings/TodoBackendSettings").then(module => ({ default: module.TodoBackendSettings })));

const FileViewerSettings = lazyPanel(() => import("./files/FileViewerSettings").then(module => ({ default: module.FileViewerSettings })));
const OfficeComponentSettings = lazyPanel(() => import("./files/FileViewerSettings").then(module => ({ default: module.OfficeComponentSettings })));

const TerminalSettings = lazyPanel(() => import("./settings/TerminalSettings").then(module => ({ default: module.TerminalSettings })));

const SessionWorktreesPane = lazyPanel(() => import("./workspaces/SessionWorktreesPane").then(module => ({ default: module.SessionWorktreesPane })));

const BackgroundSettingsPane = lazyPanel(() => import("./settings/BackgroundSettingsPane").then(module => ({ default: module.BackgroundSettingsPane })));

const FeatureSettingsPane = lazyPanel(() => import("./settings/FeatureSettingsPane").then(module => ({ default: module.FeatureSettingsPane })));

const DictationSettingsPane = lazyPanel(() => import("./settings/DictationSettingsPane").then(module => ({ default: module.DictationSettingsPane })));

const PredictionSettingsPane = lazyPanel(() => import("./settings/PredictionSettingsPane").then(module => ({ default: module.PredictionSettingsPane })));

const NativePreferencesPane = lazyPanel(() => import("./settings/NativePreferencesPane").then(module => ({ default: module.NativePreferencesPane })));

const ArtifactStorageSettings = lazyPanel(() => import("./media/ArtifactLibraryPane").then(module => ({ default: module.ArtifactStorageSettings })));

const PredictionSettings = lazyPanel(() => import("./settings/PredictionSettings").then(module => ({ default: module.PredictionSettings })));

const AdvisorConfigPane = lazyPanel(() => import("./settings/AdvisorConfigPane").then(module => ({ default: module.AdvisorConfigPane })));

const SessionBudgetPane = lazyPanel(() => import("./models/SessionBudgetPane").then(module => ({ default: module.SessionBudgetPane })));

const ContextTab = lazyPanel(() => import("./settings/SettingsPanels").then(module => ({ default: module.ContextTab })));
const FilesTab = lazyPanel(() => import("./settings/SettingsPanels").then(module => ({ default: module.FilesTab })));
const InteractionTab = lazyPanel(() => import("./settings/SettingsPanels").then(module => ({ default: module.InteractionTab })));
const PermissionsTab = lazyPanel(() => import("./settings/SettingsPanels").then(module => ({ default: module.PermissionsTab })));
const TasksTab = lazyPanel(() => import("./settings/SettingsPanels").then(module => ({ default: module.TasksTab })));

const AdvancedTab = lazyPanel(() => import("./settings/UpdateSettings").then(module => ({ default: module.AdvancedTab })));

const Runtime1830Rows = lazyPanel(() => import("./settings/ModelServicesSettings").then(module => ({ default: module.Runtime1830Rows })));
const RuntimeUpgradeRows = lazyPanel(() => import("./settings/ModelServicesSettings").then(module => ({ default: module.RuntimeUpgradeRows })));

const LegacyRuntimeRows = lazyPanel(() => import("./settings/registry/customControls").then(module => ({ default: module.LegacyRuntimeRows })));
const RegistryCustomControls = lazyPanel(() => import("./settings/registry/customControls").then(module => ({ default: module.RegistryCustomControls })));

const UnsupportedSettings = lazyPanel(() => import("./settings/UnsupportedSettings").then(module => ({ default: module.UnsupportedSettings })));

const MemoryCredentialPane = lazyPanel(() => import("./settings/MemoryCredentialPane").then(module => ({ default: module.MemoryCredentialPane })));
const RepoPoolSettingsPane = lazyPanel(() => import("./settings/RepoPoolSettingsPane").then(module => ({ default: module.RepoPoolSettingsPane }))); // [fork-seam] 仓库池设置组
