import { useSecondaryOwner } from "./conversationWorkspace/secondaryOwner";
import { useOwnerState } from "./conversationWorkspace/SessionSurface";
import { secondaryRead } from "./conversationWorkspace/projectReads";
import { WorkspaceTabs, WorkspacePanel } from "./workspaces/Workspace";
import { DisassemblerPane } from "./capabilities/DisassemblerPane";
import { SkillsharePane } from "./skillshare/SkillsharePane";
import { loadLearnedSkills, loadRuntimeSkills, mergeRuntimeSkills, useRuntimeSkillsRefresh } from "./skills/runtimeSkills";
import { ForgetSkillDialog } from "./skills/ForgetSkillDialog";
import { ManagedSkillProvenance } from "./skills/ManagedSkillProvenance";
import { lazyPanel } from "./DeferredPanel";
const ResourcesPane = lazyPanel(() => import("./capabilities/ResourcesPane").then(module => ({ default: module.ResourcesPane })));
import { McpRuntimePane, PromptTemplatesPane } from "./capabilities/RuntimeCatalogPanes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  ClientBootstrap,
  ConfigWriteResult,
  ExtensibilityReadModel,
  McpServerRecord,
  McpTestResult,
  SkillSelector,
  StudioClient,
} from "@omp-studio/client-contract";
import type { OperatorCommandManifest, RuntimeSkillIdentity } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "./icons";
import { ToastHost } from "./ToastHost";
import { tabPaneClass, tabPaneRole, useOverlappingTabs } from "./pageTransition";
import { SlidingTabs } from "./SlidingTabs";
import { useI18n, type TranslationParams } from "./i18n";
import { fileManagerName } from "./platformCopy";
import {
  createPreviewMcp,
  createPreviewSlashCommands,
  type PreviewMcp,
  type PreviewSlash,
} from "./capabilitiesPreview";
import {
  mergeSlashCatalogWithManifest,
  lookupSlashCommand,
  slashNeedsArgs,
  type StudioSlashCommand,
} from "./composer/commands";
import { pluginToPreview } from "./extensibilityMap";
import { hostErrorMessage, waitReceipt } from "./hostError";
import {
  createPreviewDrawerItems,
  withUniqueDrawerKeys,
  type PluginPreview,
  type SkillPreview,
} from "./skillsPreview";
import { usePreviewMode } from "./preview/PreviewContext";
import { ExtensionLayersPane } from "./capabilities/ExtensionLayersPane";

import { takeCapIntent as takeIntent, type CapTab } from "./pageIntents";
export { CAP_INTENT_KEY, setCapIntent, type CapTab } from "./pageIntents";

/** Translation function signature shared by module-scope display builders. */
type TFunc = (key: string, params?: TranslationParams) => string;
type LocalizedMessage = string | { key: string; params?: TranslationParams };

const MCP_STATUS_KEYS: Record<PreviewMcp["status"], string> = {
  connected: "capabilities.statusConnected",
  reconnecting: "capabilities.statusReconnecting",
  disabled: "capabilities.statusDisabled",
  error: "capabilities.statusFailed",
};

const TABS: ReadonlyArray<readonly [CapTab, IconName]> = [
  ["skills", "book"],
  ["plugins", "package"],
  ["mcp", "plug"],
  ["extensions", "puzzle"],
  ["slash", "slash"],
  ["disassembler", "code"],
  ["resources", "file"],
];

const TAB_LABELS: Record<CapTab, string> = {
  skills: "capabilities.skillsTab",
  plugins: "capabilities.pluginsTab",
  mcp: "capabilities.mcpTab",
  extensions: "r195.ext.tab",
  slash: "capabilities.slashTab",
  disassembler: "capabilities.disassemblerTab",
  resources: "capabilities.resourcesTab",
};

type McpLogView = {
  readonly name: string;
  readonly lines: readonly string[];
  readonly emptyReason?: string;
};

function slashToPreview(t: TFunc, command: StudioSlashCommand): PreviewSlash {
  return {
    name: `/${command.name}`,
    desc: command.description,
    src: command.source === undefined || command.source === "builtin" ? t("capabilities.scopeBuiltin") : command.source,
    args: command.hint ?? "",
    ok: command.availability === "available",
  };
}

function slashBareName(name: string): string {
  return name.startsWith("/") ? name.slice(1) : name;
}

function previewSkills(zh: boolean): SkillPreview[] {
  return createPreviewDrawerItems(zh).filter((item): item is SkillPreview => item.kind === "skill");
}

function previewPlugins(zh: boolean): PluginPreview[] {
  return createPreviewDrawerItems(zh).filter((item): item is PluginPreview => item.kind === "plugin");
}

function scopeOf(t: TFunc, skill: SkillPreview): { cls: "global" | "builtin" | "project"; label: string } {
  if (skill.learned || skill.scope === "learned") return { cls: "global", label: t("skills.scopeLearned") };
  if (skill.scope === "global") return { cls: "global", label: t("capabilities.scopeGlobal") };
  if (skill.scope === "builtin") return { cls: "builtin", label: t("capabilities.scopeBuiltin") };
  if (skill.scope === "runtime") return { cls: "builtin", label: t("skills.scopeRuntime") };
  return { cls: "project", label: t("capabilities.scopeProject") };
}

function skillSourceLabel(t: TFunc, skill: SkillPreview): string {
  if (skill.providerId === "omp-plugins") return t("capabilities.sourcePlugin");
  if (skill.providerId === "claude-plugins") return t("capabilities.sourceClaudePlugin");
  if (skill.providerId === "omp-managed") return t("capabilities.sourceManaged");
  return skill.src;
}

function skillSelectorOf(skill: SkillPreview): SkillSelector | undefined {
  if (skill.scope === "builtin") return undefined;
  if (skill.fileId) return { fileId: skill.fileId };
  if (!skill.hostInventory) return undefined;
  return {
    name: skill.name,
    ...(skill.scope === "workspace" ? { scope: "project" } : skill.scope === "global" ? { scope: "user" } : {}),
  };
}

function skillBusyKey(skill: SkillPreview): string {
  return skill.fileId ?? `${skill.scope}:${skill.name}`;
}

function Switch({ on, label, onToggle, disabled }: { on: boolean; label: string; onToggle: () => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`switch${on ? " on" : ""}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      data-tip={disabled ? t("common.writing") : undefined}
      onClick={onToggle}
    />
  );
}

function Disabled({ className, tip, children }: { className: string; tip: string; children: ReactNode }) {
  return (
    <button type="button" className={className} disabled data-tip={tip}>
      {children}
    </button>
  );
}

function Stepper({ loaded, session, configuredOnly }: { loaded: boolean; session: boolean; configuredOnly?: boolean }) {
  const { t } = useI18n();
  const seg = (on: boolean, label: string) => (
    <span className={`cap-step ${on ? "on" : "off"}`}>
      <Icon name={on ? "check" : "x"} extra="xs" />
      <span>{label}</span>
    </span>
  );
  return (
    <span className="cap-stepper" role="group" aria-label={t("capabilities.stepperAria")}>
      {seg(true, t("capabilities.configured"))}
      {seg(!configuredOnly && loaded, t(configuredOnly ? "capabilities.loadedUnknown" : loaded ? "capabilities.loaded" : "capabilities.notLoaded"))}
      {seg(!configuredOnly && session, t(configuredOnly ? "capabilities.sessionUnknown" : session ? "capabilities.sessionAvailable" : "capabilities.sessionUnavailable"))}
    </span>
  );
}

function Provide({ icon, label, count, items }: { icon: IconName; label: string; count: number; items: string[] }) {
  const { t } = useI18n();
  return (
    <div className="cap-provide">
      <div className="cap-provide-head">
        <Icon name={icon} extra="xs" />
        <span>{label}</span>
        <span className="cap-provide-count">{count}</span>
      </div>
      {items.length
        ? <div className="cap-provide-items">{items.map((item) => <span key={item} className="cap-provide-item">{item}</span>)}</div>
        : <div className="cap-provide-empty">{t("common.none")}</div>}
    </div>
  );
}

function Summary({
  total,
  stats,
}: {
  total: number;
  stats: Array<{ cls: string; n: number; label: string }>;
}) {
  const { t } = useI18n();
  return (
    <div className="cap-summary">
      <span className="cap-sum-stat">
        <Icon name="layers" extra="xs" />
        <strong>{t("capabilities.items", { count: total })}</strong>
      </span>
      {stats.filter((stat) => stat.n > 0).map((stat) => (
        <span key={stat.label} className="cap-sum-stat">
          <span className={`dot ${stat.cls}`} />
          <strong>{stat.n}</strong>
          <span className="muted">{stat.label}</span>
        </span>
      ))}
    </div>
  );
}


function formatMcpSourceLabel(label: string | undefined, t: (k: string) => string): string {
  if (!label) return "";
  if (label === "用户" || label === "User") return t("subagents.scopeUser");
  if (label === "项目" || label === "Project") return t("subagents.scopeProject");
  if (label === "OMP" || label === "内置") return t("skills.scopeBuiltin");
  return label;
}

export function CapabilitiesPage({
  cachedManifest,
  workspaceId,
  client,
  sessionId,
  runtimeAvailable = false,
  capabilities,
  onInsertPrompt,
  onRunSlash,
}: {
  client: StudioClient;
  sessionId?: string | undefined;
  runtimeAvailable?: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  workspaceId?: string | undefined;
  cachedManifest?: OperatorCommandManifest | undefined;
  onInsertPrompt?: (text: string) => void;
  onRunSlash?: (command: StudioSlashCommand, args: string) => Promise<boolean>;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const zh = resolvedLanguage === "zh";
  const [skillsView, setSkillsView] = useState<"local" | "learned" | "registry">("local");
  const [mcpView,setMcpView] = useState<"config"|"runtime">("config");
  const [commandsView,setCommandsView] = useState<"commands"|"templates">("commands");
  const supports = (id:string) => capabilities?.capabilities.some(row=>row.id===id&&row.grade!=="unavailable") === true;
  const canReadLearned = runtimeAvailable && supports("skills.managed.list");
  const canForget = preview || (runtimeAvailable && !!sessionId && supports("skills.managed.delete"));
  const [tab, setTab] = useState<CapTab>("skills");
  const { skillSource, mcpSource } = useMemo(() => {
    const scope = { workspaceId, sessionId, locale: resolvedLanguage };
    return { skillSource: secondaryRead(client, "skills.get", scope, {}), mcpSource: secondaryRead(client, "mcp.get", scope, {}) };
  }, [client, workspaceId, sessionId, resolvedLanguage]);
  const owner = useSecondaryOwner(client, workspaceId, sessionId, preview);
  const [skillRead, setSkillRead] = useOwnerState<{
    client: StudioClient;
    inventory: ExtensibilityReadModel;
    runtime?: { sessionId: string; identities: readonly RuntimeSkillIdentity[] };
  } | undefined>(owner, () => {
    const inventory = !preview && skillSource.peek();
    return inventory ? { client, inventory } : undefined;
  });
  const read = skillRead?.client === client ? skillRead : undefined;
  const inventory = read?.inventory;
  const runtimeSkills = read?.runtime?.sessionId === sessionId ? read?.runtime?.identities : undefined;
  const [realLearnedSkills, setRealLearnedSkills] = useOwnerState<SkillPreview[]>(owner, []);
  const [previewSkillOverrides, setPreviewSkillOverrides] = useState<Record<string, boolean | null>>({});
  const [forgetting, setForgetting] = useState<string>();
  const demoSkills = useMemo(() => preview ? previewSkills(zh).flatMap(skill => {
    const override = previewSkillOverrides[skill.name];
    return override === null ? [] : [{ ...skill, enabled: override ?? skill.enabled }];
  }) : [], [preview, previewSkillOverrides, zh]);
  const skills = useMemo(() => preview ? demoSkills : inventory ? mergeRuntimeSkills(inventory, runtimeSkills ?? []) : [], [preview, demoSkills, inventory, runtimeSkills]);
  const learnedSkills = preview ? demoSkills.filter(skill => skill.learned) : realLearnedSkills;
  const [previewPluginOverrides, setPreviewPluginOverrides] = useState<Record<string, boolean>>({});
  const plugins = useMemo(() => preview ? previewPlugins(zh).map(plugin => {
    const override = previewPluginOverrides[plugin.name];
    return override === undefined ? plugin : { ...plugin, enabled: override };
  }) : inventory?.plugins.map(pluginToPreview) ?? [], [preview, previewPluginOverrides, inventory, zh]);
  const [previewMcpOverrides, setPreviewMcpOverrides] = useState<Record<string, Partial<Pick<PreviewMcp, "status" | "instructions">>>>({});
  const mcp = useMemo(() => preview ? createPreviewMcp(zh).map(server => ({ ...server, ...previewMcpOverrides[server.name] })) : [], [preview, previewMcpOverrides, zh]);
  const [mcpServers, setMcpServers] = useOwnerState<McpServerRecord[]>(owner, () => preview ? [] : [...(mcpSource.peek()?.servers ?? [])]);
  const [commandManifest, setCommandManifest] = useOwnerState<OperatorCommandManifest>(owner);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const loadErrorText = loadError && (typeof loadError === "string" ? loadError : t(loadError.key, loadError.params));
  const [highlight, setHighlight] = useState<string | null>(null);
  const [flash, setFlash] = useState<LocalizedMessage | null>(null);
  const [pluginBusy, setPluginBusy] = useState<ReadonlySet<string>>(new Set());
  const [skillBusy, setSkillBusy] = useState<ReadonlySet<string>>(new Set());
  const [mcpBusy, setMcpBusy] = useState<ReadonlySet<string>>(new Set());
  const [mcpTesting, setMcpTesting] = useState<ReadonlySet<string>>(new Set());
  const [mcpLogs, setMcpLogs] = useState<McpLogView | null>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const tabIndex = TABS.findIndex(([id]) => id === tab);
  const { incoming, outgoing, dir, live, stageRef } = useOverlappingTabs(tab, tabIndex);

  /** Tooltips / hints for placeholder controls; resolved at render time. */
  const CONTRACT = {
    create: t("capabilities.createNotImplemented"),
    view: t("capabilities.viewNotImplemented"),
    remove: t("capabilities.removeNotImplemented"),
    plugin: t("capabilities.pluginNotImplemented"),
    builtinDir: t("capabilities.builtinNoDir"),
    shadowed: t("capabilities.shadowedTip"),
    slashComposer: t("composer.paramPlaceholder"),
  };

  const slashCatalog = useMemo(
    () => (preview ? [] : mergeSlashCatalogWithManifest(commandManifest, zh)),
    [commandManifest, preview, zh],
  );
  const slash = useMemo(
    () => (preview ? createPreviewSlashCommands(zh) : slashCatalog.map((command) => slashToPreview(t, command))),
    [preview, slashCatalog, t, zh],
  );

  const activeManifest = tab === "slash" ? cachedManifest : undefined;
  const refreshEpoch = useRef(0);
  const refreshCurrent = useRef<() => Promise<void>>(null);
  const refresh = useCallback(async () => {
    const epoch = ++refreshEpoch.current;
    if (preview) {
      setSkillRead(undefined);
      setRealLearnedSkills([]);
      setMcpServers([]);
      setCommandManifest(undefined);
      setLoadError(null);
      return;
    }
    setLoadError(null);
    try {
      if (tab === "mcp") {
        const result = await mcpSource.refresh();
        if (epoch !== refreshEpoch.current) return;
        setMcpServers([...result.servers]);
        setLoadError(result.unavailableReason ?? null);
        return;
      }
      if (tab === "slash") {
        const manifest = activeManifest ?? await client.query("commands.getManifest", {});
        if (epoch === refreshEpoch.current) setCommandManifest(manifest);
        return;
      }
      if (tab !== "skills" && tab !== "plugins") return;
      const inventory = await skillSource.refresh();
      if (epoch !== refreshEpoch.current) return;
      setSkillRead({ client, inventory });
      setLoadError(inventory.unavailableReason ?? null);
      if (tab === "skills" && sessionId) {
        const identities = await loadRuntimeSkills(client, sessionId);
        if (epoch === refreshEpoch.current) setSkillRead({ client, inventory, runtime: { sessionId, identities } });
      }
    } catch (error) {
      if (epoch === refreshEpoch.current) setLoadError(hostErrorMessage(error, "") ||
        { key: tab === "mcp" ? "capabilities.mcpReadFailed" : "skills.readFailed" });
    }
  }, [client, preview, sessionId, tab, activeManifest, owner, skillSource, mcpSource]);

  useEffect(() => {
    if (preview || tab !== "skills" || skillsView !== "learned" || !inventory) return;
    let active = true;
    void loadLearnedSkills(client, inventory, canReadLearned ? sessionId : undefined).then(
      learned => { if (active) setRealLearnedSkills(learned); },
      error => { if (active) setLoadError(hostErrorMessage(error, "") || { key: "skills.learnedReadFailed" }); },
    );
    return () => { active = false; };
  }, [preview, tab, skillsView, client, inventory, canReadLearned, sessionId]);
  useRuntimeSkillsRefresh(client, refresh);

  useEffect(() => {
    refreshCurrent.current = refresh;
    void refresh();
    return () => {
      refreshCurrent.current = null;
      refreshEpoch.current += 1;
    };
  }, [refresh]);

  const counts: Record<CapTab, number> = {
    disassembler: 0,
    resources: 0,
    extensions: 0,
    skills: skills.length,
    plugins: plugins.length,
    mcp: preview ? mcp.length : mcpServers.length,
    slash: slash.length,
  };

  useEffect(() => {
    const intent = takeIntent();
    if (!intent) return;
    if (intent.tab) setTab(intent.tab);
    if (intent.name) setHighlight(intent.name);
  }, []);

  const focusedIntent = useRef<string | null>(null);
  useEffect(() => {
    if (!highlight || incoming !== tab || focusedIntent.current === highlight) return;
    const el = itemRefs.current.get(highlight);
    if (!el) return;
    focusedIntent.current = highlight;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }, [tab, incoming, highlight, skills, learnedSkills, plugins, mcp, mcpServers, slash]);

  const bindItem = (name: string) => (node: HTMLElement | null) => {
    if (node) itemRefs.current.set(name, node);
    else itemRefs.current.delete(name);
  };

  const toast = (text: LocalizedMessage) => {
    setFlash(text);
  };

  const withMcpBusy = async (name: string, run: () => Promise<void>, testing = false) => {
    setMcpBusy((current) => new Set(current).add(name));
    if (testing) setMcpTesting((current) => new Set(current).add(name));
    try {
      await run();
    } finally {
      setMcpBusy((current) => {
        const nextSet = new Set(current);
        nextSet.delete(name);
        return nextSet;
      });
      if (testing) {
        setMcpTesting((current) => {
          const nextSet = new Set(current);
          nextSet.delete(name);
          return nextSet;
        });
      }
    }
  };

  const revealSkill = async (skill: SkillPreview) => {
    if (preview) {
      if (marks) toast(t("capabilities.demoOpenedDir"));
      return;
    }
    const selector = skillSelectorOf(skill);
    if (!selector) return;
    try {
      const handle = await client.command("skills.reveal", selector);
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      toast(receipt.message ?? t("capabilities.openedSkillDir", { name: skill.name, fileManager: fileManagerName(t) }));
    } catch (error) {
      toast(hostErrorMessage(error, t("capabilities.openDirFailed")));
    }
  };

  const revealSkillRoot = async () => {
    if (preview) {
      if (marks) toast(t("capabilities.demoOpenedDir"));
      return;
    }
    try {
      const handle = await client.command("skills.revealRoot", { scope: "user" });
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      toast(receipt.message ?? t("capabilities.openedUserSkillDir"));
    } catch (error) {
      toast(hostErrorMessage(error, t("capabilities.openDirFailed")));
    }
  };

  const refreshMcp = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      if (marks) toast(t("capabilities.demoRefreshed"));
      return;
    }
    if ("status" in item && item.status === "shadowed") return;
    await withMcpBusy(item.name, async () => {
      try {
        const handle = await client.command("mcp.refresh", { name: item.name });
        const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
        toast(receipt.message ?? t("capabilities.refreshedConfig"));
        await refreshCurrent.current?.();
      } catch (error) {
        toast(hostErrorMessage(error, t("capabilities.refreshFailed")));
      }
    });
  };

  const testMcp = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      const tools = "tools" in item && typeof item.tools === "number" ? item.tools : 0;
      if (marks) toast(t("capabilities.demoConnected", { count: tools }));
      return;
    }
    if ("status" in item && item.status === "shadowed") return;
    await withMcpBusy(item.name, async () => {
      try {
        const handle = await client.command("mcp.test", {
          name: item.name,
          ...("scope" in item ? { scope: item.scope } : {}),
        });
        const result = await waitReceipt<McpTestResult>(client, handle.requestId);
        toast(result.ok ? (result.detail || t("capabilities.connectedTools", { count: result.toolCount ?? 0 })) : result.detail);
        await refreshCurrent.current?.();
      } catch (error) {
        toast(hostErrorMessage(error, t("capabilities.testConnectionFailed")));
      }
    }, true);
  };

  const openMcpLogs = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      setMcpLogs({ name: item.name, lines: [] });
      return;
    }
    try {
      const result = await client.query("mcp.logs.get", { name: item.name });
      setMcpLogs({
        name: result.name,
        lines: result.lines,
        ...(result.emptyReason === undefined ? {} : { emptyReason: result.emptyReason }),
      });
    } catch (error) {
      toast(hostErrorMessage(error, t("capabilities.readLogsFailed")));
    }
  };

  const runSlash = async (row: PreviewSlash) => {
    if (preview) {
      if (marks) toast(t("capabilities.demoRanSlash", { name: row.name }));
      return;
    }
    const command = lookupSlashCommand(slashBareName(row.name), slashCatalog, zh);
    if (command === undefined || onRunSlash === undefined) return;
    if (slashNeedsArgs(command, "")) return;
    try {
      await onRunSlash(command, "");
    } catch (error) {
      toast(hostErrorMessage(error, t("capabilities.runSlashFailed", { name: row.name })));
    }
  };

  /**
   * Whole-skill toggle (`skills.setEnabled`): preview mode only mutates
   * local state; real mode rewrites the SKILL.md frontmatter through the
   * Host and re-reads `skills.get` after the receipt.
   */
  const toggleSkill = async (skill: SkillPreview) => {
    if (preview) {
      setPreviewSkillOverrides(current => ({ ...current, [skill.name]: !skill.enabled }));
      return;
    }
    const selector = skillSelectorOf(skill);
    if (!selector) return;
    const busyKey = skillBusyKey(skill);
    const next = !skill.enabled;
    setSkillBusy((current) => new Set(current).add(busyKey));
    try {
      const handle = await client.command("skills.setEnabled", { ...selector, enabled: next });
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      toast(receipt.message ?? (next ? t("common.enabled") : t("common.disabled")));
      await refreshCurrent.current?.();
    } catch (error) {
      toast(hostErrorMessage(error, t("capabilities.skillToggleFailed")));
    } finally {
      setSkillBusy((current) => {
        const nextSet = new Set(current);
        nextSet.delete(busyKey);
        return nextSet;
      });
    }
  };

  /**
   * Whole-package plugin toggle (`plugins.setEnabled`): preview mode only
   * mutates local state; real mode writes the OMP-native files through the
   * Host and re-reads `skills.get` after the receipt so the list reflects
   * the disk immediately.
   */
  const togglePlugin = async (plugin: PluginPreview) => {
    if (preview) {
      setPreviewPluginOverrides(current => ({ ...current, [plugin.name]: !(plugin.enabled ?? plugin.status === "loaded") }));
      return;
    }
    const next = !(plugin.enabled ?? plugin.status === "loaded");
    setPluginBusy((current) => new Set(current).add(plugin.name));
    try {
      const handle = await client.command("plugins.setEnabled", { name: plugin.name, enabled: next });
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      toast(receipt.message ?? (next ? t("common.enabled") : t("common.disabled")));
      await refreshCurrent.current?.();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("capabilities.pluginToggleFailed"));
    } finally {
      setPluginBusy((current) => {
        const nextSet = new Set(current);
        nextSet.delete(plugin.name);
        return nextSet;
      });
    }
  };

  const toggleMcpServer = async (server: McpServerRecord) => {
    if (preview) return;
    const next = !server.enabled;
    setMcpBusy((current) => new Set(current).add(server.name));
    try {
      const handle = await client.command("mcp.setEnabled", {
        name: server.name,
        enabled: next,
        scope: server.scope,
      });
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      toast(receipt.message ?? (next ? t("common.enabled") : t("common.disabled")));
      await refreshCurrent.current?.();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("capabilities.mcpToggleFailed"));
    } finally {
      setMcpBusy((current) => {
        const nextSet = new Set(current);
        nextSet.delete(server.name);
        return nextSet;
      });
    }
  };

  const toggleMcpInstructions = async (server: McpServerRecord) => {
    if (preview || !server.instructionsWritable) return;
    await withMcpBusy(server.name, async () => {
      try {
        const handle = await client.command("mcp.setInstructions", {name:server.name,scope:server.scope,enabled:server.instructions === false});
        const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
        toast(receipt.message ?? { key: "capabilities.mcpInstructionsUpdated" });
        await refreshCurrent.current?.();
      } catch (error) { toast(hostErrorMessage(error, "") || { key: "capabilities.mcpInstructionsFailed" }); }
    });
  };

  const renderSkills = (learnedOnly = false) => {
    const rows = learnedOnly ? learnedSkills : skills;
    const fail = skills.filter((skill) => Boolean(skill.error)).length;
    const disabled = skills.filter((skill) => skill.enabled === false).length;
    const ok = skills.filter(skill => preview ? skill.session : skill.enabled && !skill.error).length;
    return (
      <>

        {!learnedOnly ? <Summary
          total={skills.length}
          stats={[
            { cls: "green", n: ok, label: preview ? t("capabilities.available") : t("capabilities.configured") },
            { cls: "gray", n: disabled, label: t("common.disabled") },
            { cls: "red", n: fail, label: t("common.failed") },
          ]}
        /> : null}
        {learnedOnly && rows.length === 0 ? <p className="empty" role="status">{t("skills.learnedEmpty")}</p> : null}
        {withUniqueDrawerKeys(rows).map(({ item: skill, key }) => {
          const scope = scopeOf(t, skill);
          const tone = skill.error ? "amber" : preview ? (skill.session ? "purple" : "gray") : "purple";
          const source = skillSourceLabel(t, skill);
          const sourcePath = skill.path && skill.path !== skill.src ? skill.path : "";
          const selector = skillSelectorOf(skill);
          const fileUnavailable = skill.scope === "builtin" || (!preview && !selector);
          const busyKey = skillBusyKey(skill);
          return (
            <div
              key={key}
              className={`cap-item cap-skills${skill.error ? " has-error" : ""}`}
              data-name={skill.name}
              tabIndex={highlight === skill.name ? 0 : -1}
              ref={bindItem(skill.name)}
            >
              <div className="cap-item-summary">
                <span className={`a-ic ${tone}`}><Icon name={learnedOnly ? "sparkles" : "book"} extra="lg" /></span>
                <div className="cap-item-main">
                  <div className="cap-item-name-row">
                    <span className="cap-item-name">{skill.name}</span>
                    {learnedOnly ? <span className="chip xs cap-learned-chip"><Icon name="sparkles" extra="xs" />{t("skills.learned")}</span>
                      : <span className={`cap-scope ${scope.cls}`}>{scope.label}</span>}
                    {source ? <span className="chip outline xs">{source}</span> : null}
                  </div>
                  {!learnedOnly ? <Stepper loaded={skill.loaded} session={skill.session} configuredOnly={!preview && runtimeSkills === undefined} /> : null}
                </div>
                <div className="cap-item-actions">
                  {learnedOnly ? <button type="button" className="btn small outline danger" disabled={!canForget}
                    aria-label={t("skills.forgetAria", { name: skill.name })}
                    data-tip={!canForget ? t("skills.forgetUnavailable") : undefined}
                    onClick={() => setForgetting(skill.name)}>
                    <Icon name="trash" extra="sm" />{t("skills.forget")}
                  </button> : <>{!preview && fileUnavailable ? (
                    <Disabled className="switch" tip={skill.scope === "builtin" ? t("capabilities.scopeBuiltin") : t("capabilities.skillFileUnavailable")}>
                      <span className="sr-only">{t("capabilities.toggleSkillAria", { name: skill.name })}</span>
                    </Disabled>
                  ) : (
                    <Switch
                      on={skill.enabled}
                      label={t("capabilities.toggleSkillAria", { name: skill.name })}
                      disabled={!preview && skillBusy.has(busyKey)}
                      onToggle={() => void toggleSkill(skill)}
                    />
                  )}
                  <Disabled className="btn small outline" tip={CONTRACT.view}>{t("capabilities.viewDetails")}</Disabled>
                  {fileUnavailable ? (
                    <Disabled className="icon-btn small" tip={skill.scope === "builtin" ? CONTRACT.builtinDir : t("capabilities.skillFileUnavailable")}>
                      <Icon name="folder-open" extra="sm" />
                      <span className="sr-only">{t("capabilities.openSourceDirAria", { name: skill.name })}</span>
                    </Disabled>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn small"
                      data-tip={t("capabilities.openSourceDir")}
                      aria-label={t("capabilities.openSourceDirAria", { name: skill.name })}
                      onClick={() => void revealSkill(skill)}
                    >
                      <Icon name="folder-open" extra="sm" />
                    </button>
                  )}
                  <Disabled className="icon-btn small danger" tip={CONTRACT.remove}><Icon name="trash" extra="sm" /></Disabled>
                  </>}
                </div>
              </div>
              <div className="cap-item-body">
                <p className="cap-item-desc">{skill.desc}{skill.conflict ? ` · ${t("skills.nameConflict")}` : ""}</p>
                {sourcePath ? <span className="cap-source" data-tip={sourcePath}>{sourcePath}</span> : null}
                {learnedOnly && skill.provenance ? <ManagedSkillProvenance provenance={skill.provenance} /> : null}
              </div>
              {skill.error ? (
                <div className="cap-error">
                  <Icon name="alert-c" extra="xs" />
                  <span>{skill.error}</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </>
    );
  };

  const renderPlugins = () => {
    const fail = plugins.filter((plugin) => plugin.err || plugin.status === "error").length;
    const off = plugins.filter((plugin) => plugin.enabled === false).length;
    const ok = plugins.length - fail - off;
    return (
      <>
        <Summary
          total={plugins.length}
          stats={[
            { cls: "green", n: ok, label: t("capabilities.statusEnabled") },
            { cls: "gray", n: off, label: t("capabilities.statusDisabled") },
            { cls: "red", n: fail, label: t("capabilities.statusFailed") },
          ]}
        />
        {withUniqueDrawerKeys(plugins).map(({ item: plugin, key }) => {
          const err = Boolean(plugin.err);
          const enabled = plugin.enabled ?? plugin.status === "loaded";
          const chip = err
            ? { text: t("capabilities.statusLoadFailed"), cls: "red" }
            : enabled
              ? { text: t("capabilities.statusLoaded"), cls: "green" }
              : { text: t("capabilities.statusDisabled"), cls: "gray" };
          return (
            <div
              key={key}
              className={`cap-item${err ? " has-error" : ""}`}
              data-name={plugin.name}
              tabIndex={highlight === plugin.name ? 0 : -1}
              ref={bindItem(plugin.name)}
            >
              <div className="cap-item-summary">
                <span className={`a-ic ${err ? "amber" : "blue"}`}><Icon name="package" extra="sm" /></span>
                <div className="cap-item-main">
                  <div className="cap-item-name-row">
                    <span className="cap-item-name">{plugin.name}</span>
                    <span className={`chip ${chip.cls} xs`}>{chip.text}</span>
                    <span className="chip outline xs">{plugin.src}</span>
                  </div>
                </div>
                <div className="cap-item-actions">
                  <Switch
                    on={enabled}
                    label={t("capabilities.togglePluginAria", { name: plugin.name })}
                    disabled={pluginBusy.has(plugin.name)}
                    onToggle={() => void togglePlugin(plugin)}
                  />
                  <Disabled className="btn small outline" tip={CONTRACT.plugin}>{err ? t("capabilities.viewError") : t("capabilities.details")}</Disabled>
                  <Disabled className="icon-btn small" tip={CONTRACT.plugin}><Icon name="more" extra="sm" /></Disabled>
                </div>
              </div>
              <div className="cap-item-provides">
                <Provide icon="terminal" label={t("capabilities.toolsProvided")} count={plugin.tools} items={plugin.toolItems ?? []} />
                <Provide icon="slash" label={t("capabilities.commandsProvided")} count={plugin.commands} items={plugin.commandItems ?? []} />
                <Provide icon="zap" label={t("capabilities.hooksProvided")} count={plugin.hooks} items={plugin.hookItems ?? []} />
                <Provide
                  icon="monitor"
                  label={t("capabilities.uiProvided")}
                  count={plugin.uiItems?.length ?? (plugin.ui ? 1 : 0)}
                  items={plugin.uiItems ?? (plugin.ui ? [t("capabilities.provideUi")] : [])}
                />
              </div>
              {plugin.err ? (
                <div className="cap-error">
                  <Icon name="alert-c" extra="xs" />
                  <span>{plugin.err}</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </>
    );
  };

  const renderMcp = () => {
    if (preview) {
      const ok = mcp.filter((item) => item.status === "connected").length;
      const fail = mcp.filter((item) => item.status === "error").length;
      const off = mcp.length - ok - fail;
      return (
        <>
          <Summary
            total={mcp.length}
            stats={[
              { cls: "green", n: ok, label: t("capabilities.statusConnected") },
              { cls: "red", n: fail, label: t("capabilities.statusFailed") },
              { cls: "gray", n: off, label: t("capabilities.statusDisconnected") },
            ]}
          />
          {mcp.map((item) => {
            const tone = item.status === "connected" ? "green" : item.status === "reconnecting" ? "amber" : "gray";
            const isOn = item.status !== "disabled";
            return (
              <div
                key={item.name}
                className={`cap-item${item.status === "error" ? " has-error" : ""}`}
                data-tone={tone}
                data-name={item.name}
                tabIndex={highlight === item.name ? 0 : -1}
                ref={bindItem(item.name)}
              >
                <div className="cap-item-summary">
                  <span className={`a-ic ${tone}`}><Icon name="plug" extra="sm" /></span>
                  <div className="cap-item-main">
                    <div className="cap-item-name-row">
                      <span className="cap-item-name">{item.name}</span>
                      <span className={`chip ${tone} xs`}>{t(MCP_STATUS_KEYS[item.status])}</span>
                      <span className="chip outline xs">{item.transport}</span>
                    </div>
                  </div>
                  <div className="cap-item-actions">
                    <button type="button" className="btn small outline" aria-label={t("capabilities.testMcpAria", { name: item.name })} onClick={() => void testMcp(item)}>
                      {t("capabilities.testConnectionBtn")}
                    </button>
                    <button type="button" className="btn small outline" aria-label={t("capabilities.mcpLogsAria", { name: item.name })} onClick={() => void openMcpLogs(item)}>
                      {t("capabilities.logsBtn")}
                    </button>
                    <button
                      type="button"
                      className="icon-btn small"
                      data-tip={t("common.refresh")}
                      aria-label={t("capabilities.refreshMcpAria", { name: item.name })}
                      onClick={() => void refreshMcp(item)}
                    >
                      <Icon name="refresh" extra="sm" />
                    </button>
                    <Switch
                      on={isOn}
                      label={t("capabilities.toggleMcpAria", { name: item.name })}
                      onToggle={() => setPreviewMcpOverrides(current => ({ ...current, [item.name]: { ...current[item.name], status: togglePreviewMcp(item).status } }))}
                    />
                  </div>
                </div>
                <div className="cap-item-body">
                  <div className="cap-item-meta">
                    <span>{t("capabilities.toolsProvided")} {item.tools}</span>
                    <span>{t("capabilities.resourcesProvided")} {item.resources}</span>
                    <span>{t("capabilities.promptsProvided")} {item.prompts}</span>
                    <label>{t("capabilities.instructions")} <Switch on={item.instructions !== false} label={t("capabilities.toggleInstructionsAria", { name: item.name })} onToggle={() => setPreviewMcpOverrides(current => ({ ...current, [item.name]: { ...current[item.name], instructions: item.instructions === false } }))} /></label>
                    <span className="mono">{t("capabilities.recentCall", { time: item.last })}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </>
      );
    }

    const on = mcpServers.filter((item) => item.status === "enabled").length;
    const off = mcpServers.filter((item) => item.status === "disabled").length;
    const shadowed = mcpServers.filter((item) => item.status === "shadowed").length;
    return (
      <>
        <Summary
          total={mcpServers.length}
          stats={[
            { cls: "green", n: on, label: t("capabilities.statusEnabled") },
            { cls: "gray", n: off, label: t("capabilities.statusDisabled") },
            { cls: "amber", n: shadowed, label: t("capabilities.statusShadowed") },
          ]}
        />
        {mcpServers.length === 0 ? (
          <p className="muted small">{t("capabilities.noMcpConfigFound")}</p>
        ) : null}
        {mcpServers.map((item) => {
          const tone = item.status === "enabled" ? "green" : item.status === "shadowed" ? "amber" : "gray";
          const chipLabel = t(item.status === "enabled" ? "capabilities.statusEnabled" : item.status === "shadowed" ? "capabilities.statusShadowed" : "capabilities.statusDisabled");
          return (
            <div
              key={`${item.scope}:${item.name}`}
              className="cap-item"
              data-tone={tone}
              data-name={item.name}
              tabIndex={highlight === item.name ? 0 : -1}
              ref={bindItem(item.name)}
            >
              <div className="cap-item-summary">
                <span className={`a-ic ${tone}`}><Icon name="plug" extra="sm" /></span>
                <div className="cap-item-main">
                  <div className="cap-item-name-row">
                    <span className="cap-item-name">{item.name}</span>
                    <span className={`chip ${tone} xs`}>{chipLabel}</span>
                    <span className="chip outline xs">{item.transport}</span>
                    <span className="chip outline xs">{formatMcpSourceLabel(item.sourceLabel, t)}</span>
                  </div>
                </div>
                <div className="cap-item-actions">
                  {item.status === "shadowed" ? (
                    <>
                      <button type="button" className="btn small outline" disabled data-tip={CONTRACT.shadowed} aria-label={t("capabilities.testMcpAria", { name: item.name })}>{t("capabilities.testConnectionBtn")}</button>
                      <button type="button" className="btn small outline" aria-label={t("capabilities.mcpLogsAria", { name: item.name })} onClick={() => void openMcpLogs(item)}>
                        {t("capabilities.logsBtn")}
                      </button>
                      <Disabled className="icon-btn small" tip={CONTRACT.shadowed}><Icon name="refresh" extra="sm" /></Disabled>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn small outline"
                        aria-label={t("capabilities.testMcpAria", { name: item.name })}
                        disabled={mcpBusy.has(item.name)}
                        onClick={() => void testMcp(item)}
                      >
                        {t("capabilities.testConnectionBtn")}
                      </button>
                      <button type="button" className="btn small outline" aria-label={t("capabilities.mcpLogsAria", { name: item.name })} onClick={() => void openMcpLogs(item)}>
                        {t("capabilities.logsBtn")}
                      </button>
                      <button
                        type="button"
                        className="icon-btn small"
                        data-tip={t("common.refresh")}
                        aria-label={t("capabilities.refreshMcpAria", { name: item.name })}
                        disabled={mcpBusy.has(item.name)}
                        onClick={() => void refreshMcp(item)}
                      >
                        <Icon name="refresh" extra="sm" />
                      </button>
                    </>
                  )}
                  <Switch
                    on={item.enabled}
                    label={t("capabilities.toggleMcpAria", { name: item.name })}
                    disabled={mcpBusy.has(item.name) || item.status === "shadowed"}
                    onToggle={() => void toggleMcpServer(item)}
                  />
                </div>
              </div>
              <div className="cap-item-body">
                <div className="cap-item-meta">
                  <span>{t("capabilities.toolsProvided")} {item.lastProbe?.toolCount ?? "—"}</span>
                  <span>{t("capabilities.resourcesProvided")} —</span>
                  <span>{t("capabilities.promptsProvided")} —</span>
                  <label>{t("capabilities.instructions")} <Switch on={item.instructions === true} label={t("capabilities.toggleInstructionsAria", { name: item.name })} disabled={!item.instructionsWritable || mcpBusy.has(item.name)} onToggle={() => void toggleMcpInstructions(item)} /></label>
                  <span className="muted">{t("capabilities.instructionsPolicyNote")}</span>
                  <span className="mono">
                    {item.lastProbe
                      ? (item.lastProbe.ok ? item.lastProbe.detail : t("capabilities.probeFailedDetail", { detail: item.lastProbe.detail }))
                      : t("capabilities.configInventoryNonConnected")}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </>
    );
  };

  const renderSlash = () => {
    const ok = slash.filter((command) => command.ok).length;
    return (
      <>
        <Summary
          total={slash.length}
          stats={[
            { cls: "green", n: ok, label: t("capabilities.statusAvailable") },
            { cls: "gray", n: slash.length - ok, label: t("capabilities.statusUnavailable") },
          ]}
        />
        <div className="cap-slash-list">
          {slash.map((command) => {
            const catalog = preview ? undefined : lookupSlashCommand(slashBareName(command.name), slashCatalog, zh);
            const needsArgs = catalog !== undefined && slashNeedsArgs(catalog, "");
            const canRun = preview
              ? command.ok
              : command.ok && catalog !== undefined && onRunSlash !== undefined && !needsArgs;
            const tip = preview
              ? undefined
              : !command.ok
                ? (catalog?.disabledReason ?? t("capabilities.disabledInSession"))
                : needsArgs
                  ? `${CONTRACT.slashComposer} ${command.name} …`
                  : undefined;
            return (
              <div
                key={command.name}
                className="cap-slash-row"
                data-ok={String(command.ok)}
                data-name={command.name}
                tabIndex={highlight === command.name ? 0 : -1}
                ref={bindItem(command.name)}
              >
                <div className="cap-slash-name">
                  <span className="a-ic purple"><Icon name="slash" extra="sm" /></span>
                  <span className="mono">{command.name}</span>
                  <span className="muted">{command.args}</span>
                </div>
                <div className="cap-slash-desc">{command.desc}<span className="muted"> · {command.src}</span></div>
                <span className={`chip ${command.ok ? "green" : "gray"} sm`}>{command.ok ? t("capabilities.statusAvailable") : t("capabilities.statusUnavailable")}</span>
                {canRun ? (
                  <button className="btn small primary" type="button" onClick={() => void runSlash(command)}>
                    {t("capabilities.runBtn")}
                  </button>
                ) : (
                  <Disabled className="btn small primary" tip={tip ?? t("capabilities.cannotRunTip")}>{t("capabilities.runBtn")}</Disabled>
                )}
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const [mountedTabs, setMountedTabs] = useState<ReadonlySet<CapTab>>(() => new Set([tab]));
  useEffect(() => {
    setMountedTabs((previous) => (previous.has(incoming) ? previous : new Set([...previous, incoming])));
  }, [incoming]);

  const tabBody = (id: CapTab) => {
    if (id === "extensions") return <ExtensionLayersPane client={client} sessionId={sessionId} visible={tab === "extensions"} />;
    if(id==="resources")return <ResourcesPane client={client} sessionId={sessionId} available={runtimeAvailable}/>;
    if (id === "disassembler") return <DisassemblerPane initialPath={highlight || undefined} client={client} sessionId={sessionId} available={runtimeAvailable} capabilities={capabilities} visible={tab === "disassembler"} />;
    if (id === "skills") return <>
      <WorkspaceTabs<"local" | "learned" | "registry"> id="cap-skills-view" label={t("skills.categoriesAria")} value={skillsView} onChange={setSkillsView} items={[
        { id: "local", icon: "book", label: t("skills.discovered") },
        { id: "learned", icon: "brain", label: t("skills.learned") },
        { id: "registry", icon: "package", label: "Skillshare" },
      ]} />
      <WorkspacePanel id="cap-skills-view" name="local" active={skillsView === "local"}>
        {skillsView === "local" ? renderSkills() : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-skills-view" name="learned" active={skillsView === "learned"}>
        {skillsView === "learned" ? renderSkills(true) : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-skills-view" name="registry" active={skillsView === "registry"}>
        <SkillsharePane client={client} sessionId={sessionId} available={runtimeAvailable && supports("skillshare.status")} visible={tab === "skills" && skillsView === "registry"} />
      </WorkspacePanel>
    </>;
    if (id === "plugins") return renderPlugins();
    if (id === "mcp") return <>
      <WorkspaceTabs<"config" | "runtime"> id="cap-mcp-view" label="MCP" value={mcpView} onChange={setMcpView} items={[
        { id: "config", icon: "settings", label: t("capabilities.mcpConfigView") },
        { id: "runtime", icon: "pulse", label: t("capabilities.mcpRuntimeView") },
      ]} />
      <WorkspacePanel id="cap-mcp-view" name="config" active={mcpView === "config"}>{renderMcp()}</WorkspacePanel>
      <WorkspacePanel id="cap-mcp-view" name="runtime" active={mcpView === "runtime"}>
        <McpRuntimePane client={client} sessionId={sessionId} available={runtimeAvailable && supports("mcp.runtime.status")}
          authAvailable={runtimeAvailable && supports("mcp.auth.reauth")} dynamicAvailable={runtimeAvailable && supports("mcp.runtime.mount")}
          restartAvailable={runtimeAvailable && supports("mcp.runtime.restart")} visible={tab === "mcp" && mcpView === "runtime"} />
      </WorkspacePanel>
    </>;
    return <><WorkspaceTabs<"commands"|"templates"> id="cap-command-view" label={zh?"指令与模板":"Commands and templates"} value={commandsView} onChange={setCommandsView} items={[{id:"commands",icon:"slash",label:zh?"指令":"Commands"},{id:"templates",icon:"file",label:zh?"提示词模板":"Prompt templates"}]}/><WorkspacePanel id="cap-command-view" name="commands" active={commandsView==="commands"}>{renderSlash()}</WorkspacePanel><WorkspacePanel id="cap-command-view" name="templates" active={commandsView==="templates"}><PromptTemplatesPane client={client} sessionId={sessionId} available={runtimeAvailable&&supports("templates.list")} visible={tab==="slash"&&commandsView==="templates"} onInsert={onInsertPrompt}/></WorkspacePanel></>;
  };

  return (
    <div className="page-wide cap-page">
      {forgetting ? <ForgetSkillDialog name={forgetting} client={client} sessionId={sessionId}
        onCancel={() => setForgetting(undefined)}
        onForgot={() => {
          if (preview) setPreviewSkillOverrides(current => ({ ...current, [forgetting]: null }));
        }}
      /> : null}
      <div className="cap-page-heading">
        <div>
          <h1>{t("capabilities.pageTitle")}</h1>
          <p className="muted small">{tab === "disassembler" || tab === "resources" ? (zh ? "管理技能、工具、数据库与会话资源。" : "Manage skills, tools, databases and session resources.") : t("capabilities.pageSubtitle")}</p>
          {(preview && marks) || loadError ? (
            <p className="tiny muted">{preview && marks ? t("capabilities.previewSubtitle") : loadErrorText}</p>
          ) : null}
        </div>
        <span className="spacer" />
        {tab === "skills" || tab === "plugins" ? <div className="cap-page-actions"><button type="button" className="btn outline" onClick={() => void revealSkillRoot()}>
          <Icon name="folder" extra="sm" />{t("capabilities.openSourceDir")}
        </button>
        <Disabled className="btn primary" tip={CONTRACT.create}><Icon name="plus" extra="sm" />{t("capabilities.createSkill")}</Disabled></div> : null}
      </div>
      <ToastHost
        message={mcpTesting.size > 0 ? t("capabilities.mcpTesting", { name: [...mcpTesting].join(", ") }) : typeof flash === "string" ? flash : flash ? t(flash.key, flash.params) : null}
        sticky={mcpTesting.size > 0}
        onDismiss={() => setFlash(null)}
      />
      <div className="cap-layout">
        <SlidingTabs
          id="capSide"
          collapseAt={860}
          ariaLabel={t("capabilities.catAria")}
          value={tab}
          onChange={setTab}
          syncKey={TABS.map(([id]) => String(counts[id])).join(",")}
          items={TABS.map(([id, icon]) => ({
            id,
            icon,
            label: t(TAB_LABELS[id]),
            buttonId: `capTab-${id}`,
            panelId: `cap-${id}`,
            badge: id === "disassembler" || id === "resources" || id === "extensions" ? null : <span className="cnt">{counts[id]}<span className="sr-only"> {t("capabilities.catItemCount", { count: counts[id] })}</span></span>,
          }))}
        />
        <div className="cap-main" id="capMain">
          <div className="cap-pane-stage" ref={stageRef}>
            {TABS.map(([id]) => {
              const active = id === incoming; const leaving = id === outgoing && outgoing !== incoming;
              return <div key={id} className={tabPaneClass(tabPaneRole(id, incoming, outgoing, live), dir)}
                data-tab-pane={id} role="tabpanel" id={"cap-" + id} tabIndex={active ? 0 : -1}
                aria-labelledby={"capTab-" + id} aria-hidden={!active} inert={!active}
                style={!active && !leaving ? { display: "none" } : undefined}>
                {active || leaving || mountedTabs.has(id) ? tabBody(id) : null}
              </div>;
            })}
          </div>
        </div>
      </div>
      {mcpLogs ? createPortal(
        <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => setMcpLogs(null)}>
          <section
            className="modal create-project-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="capMcpLogTitle"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="create-project-head">
              <div>
                <span className="create-project-kicker">MCP</span>
                <h2 id="capMcpLogTitle">{t("capabilities.mcpLogTitle", { name: mcpLogs.name })}</h2>
              </div>
              <button type="button" className="icon-btn" aria-label={t("capabilities.closeLog")} onClick={() => setMcpLogs(null)}>
                <Icon name="x" />
              </button>
            </div>
            <div className="create-project-body">
              {mcpLogs.lines.length === 0 ? (
                <p className="muted">{mcpLogs.emptyReason ?? t("capabilities.noLogsYet")}</p>
              ) : (
                <pre className="cap-log-body mono">{mcpLogs.lines.join("\n")}</pre>
              )}
            </div>
            <div className="create-project-foot">
              <button type="button" className="btn outline" onClick={() => setMcpLogs(null)}>{t("capabilities.closeLog")}</button>
            </div>
          </section>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

function togglePreviewMcp(item: PreviewMcp): PreviewMcp {
  if (item.status === "disabled") return { ...item, status: "connected" };
  return { ...item, status: "disabled" };
}
