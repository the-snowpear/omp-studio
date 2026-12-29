import { dragConversation } from "../conversationWorkspace/drag";
import { useWindowTabs, useConversationWorkspace, useConversationView, useConversationDom } from "../conversationWorkspace/Context";
import { isCanvasView } from "../conversationWorkspace/model";
import { ConversationFloatingHeader, type ConversationHeaderStatus } from "../conversationWorkspace/Header";
import { TimeTravelEntry } from "../history/TimeTravelActivation";
import { revealMainWindow } from "../dock/SurfaceContext";
import { useDockEngine } from "../dock/DockContext";
import { DockRailToggle } from "../dock/DockRegions";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { RemoteHostPill } from "../workspaces/RemoteHostPill";
import { buildRemoteHostBadge } from "../workspaces/remoteHostBadge";
import { useSessionTitles } from "../history/useSessionTitles";
import { SessionTitleMark } from "../history/SessionTitleMark";
import { previewSessionTitle } from "../preview/sessionTitlePreview";
import { AnnotationButton } from "../annotations/Annotations";
import { useBrowserReveal } from "../browser/browserRevealContext";
import { SessionCapabilitiesBar } from "./SessionCapabilitiesBar";
import { previewSessionCapabilities } from "../preview/runtime195Preview";
import { TokenUsagePanel } from "../usage/TokenUsagePanel";
import { setCapIntent, setSettingsIntent } from "../pageIntents";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConversationWidthMenu } from "../settings/ConversationWidthSettings";
import { useCompactTopbar } from "../layout/useCompactTopbar";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import type { SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { MenuItem } from "../menus";
import { CopySessionMenuItem } from "../composer/SessionReferences";
import { useI18n } from "../i18n";
import { useViewedSessionTelemetry, type ViewedSessionTelemetryState } from "../telemetry/useViewedSessionTelemetry";
import { useHeldThroughGap } from "../telemetry/useHeldThroughGap";
import { RollingText } from "../RollingText";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewProjects, findPreviewProject, findPreviewThread } from "../preview/fixtures";
import { previewChatInspector } from "../preview/chatModePreview";
import { PreviewTokenTrigger } from "../preview/surfaces";
import { PREVIEW_CONTEXT_CARD, PREVIEW_SERVER_TOOLS } from "../preview/contextCardPreview";
import { contextSourceLabel, contextUsageBreakdown, serverToolLabel } from "../contextViewer/contextViewMath";
import { usableCapabilityManifest } from "../deck/interactionGate";
import { sidebarProjectOrder } from "../sidebar/projectOrder";
import { useGitSummary } from "../git/useGitSummary";
import { type Route, type ShellChrome, type ViewState } from "./types";
import { snapshotFrom } from "./shellState";
import { setSlashUiIntent } from "./slashUiIntent";
import { AnchoredPop, CrumbMenu, ThreadActionMenuItems } from "./menus";

function formatTelemetryTokens(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return Math.round(value).toLocaleString("en-US");
}

/** Keep only the displayed numbers through a gap, without retaining the generation trace. */
function topbarReadings(telemetry: SessionTelemetrySnapshot | null) {
  if (!telemetry) return null;
  const { input, output, cacheRead, cacheWrite } = telemetry.tokens;
  return { input, output, cache: cacheRead + cacheWrite, percent: telemetry.context?.percent };
}

/** A token count that rolls to its next value; "—" while there is none. */
function TokenReadout({ value }: { value: number | undefined }) {
  return <RollingText text={value === undefined ? "—" : formatTelemetryTokens(value)} order={value} />;
}

function RealTokenTrigger({ tokens }: { tokens: ReturnType<typeof topbarReadings> }) {
  const tip = tokens
    ? `Token ↑${formatTelemetryTokens(tokens.input)} ↓${formatTelemetryTokens(tokens.output)} · ${formatTelemetryTokens(tokens.cache)} cache`
    : "Token";
  return <>
    <span className="t-tok-icon" data-tip={tip}><Icon name="chart" /></span>
    <span className="t-item"><Icon name="arrow-u" extra="sm" /><b><TokenReadout value={tokens?.input} /></b></span>
    <span className="t-item"><Icon name="arrow-d" extra="sm" /><b><TokenReadout value={tokens?.output} /></b></span>
    <span className="t-sep" aria-hidden="true" />
    <span className="t-item"><b><TokenReadout value={tokens?.cache} /></b>&nbsp;cache</span>
  </>;
}

function formatTelemetryExact(value: number): string {
  return Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "—";
}

function RealContextTrigger({ percent }: { percent: number | undefined }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const tip = zh ? "上下文" : "Context";
  return <>
    <span className="ctx-ring" style={{ ["--ctx-p" as string]: percent ?? 0 }} aria-hidden="true" data-tip={percent === undefined ? tip : `${tip} ${Math.round(percent)}%`} />
    <span className="t-item"><b><RollingText text={percent === undefined ? "—" : `${Math.round(percent)}%`} order={percent} /></b></span>
  </>;
}

/** The theme glyph turns in when the theme changes (motion.css `.turn-in`), not when the bar first paints. */
function ThemeGlyph({ theme }: { theme: string }) {
  const initial = useRef(theme);
  const turned = useRef(false);
  const changed = theme !== initial.current;
  useLayoutEffect(() => { if (changed) turned.current = true; }, [changed]);
  return <Icon key={theme} name={theme === "dark" ? "moon" : "light"} {...(changed || turned.current ? { extra: "turn-in" } : {})} />;
}

function RealContextPanel({ telemetry, view, demo }: {
  telemetry: Pick<SessionTelemetrySnapshot, "context" | "lastCompletedTurn" | "unavailableReason"> | null;
  view: ViewedSessionTelemetryState;
  demo: boolean;
}) {
  const { t: tr, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const zh = resolvedLanguage === "zh";
  const context = demo ? PREVIEW_CONTEXT_CARD : telemetry?.context;
  const server = serverToolLabel(demo ? PREVIEW_SERVER_TOOLS : telemetry?.lastCompletedTurn?.server, zh);
  if (context === null || context === undefined) {
    const reason = telemetry?.unavailableReason === "probe_dynamic_context_disabled"
      ? tr("common.unavailable")
      : view?.status === "loading"
        ? tr("common.loading")
        : tr("common.unavailable");
    return <><div className="tp-head"><Icon name="layers" extra="sm" />{tr("shell.contextComposition")}<span className="spacer" /><span className="chip gray xs">{tr("common.unavailable")}</span></div><div className="tp-ctx"><div className="tiny muted">{reason}</div></div></>;
  }
  const ctxWindow = Math.max(1, context.contextWindow);
  const pct = Math.round(context.percent);
  const tone = pct > 80 ? "red" : pct > 60 ? "amber" : "green";
  const { rows, freeTokens } = contextUsageBreakdown(context, zh);
  const source = contextSourceLabel(context, zh, view?.source);
  return <>
    <div className="tp-head"><Icon name="layers" extra="sm" />{tr("shell.contextComposition")}<span className="spacer" />
      {preview && marks ? <span className="chip gray xs">{tr("common.demo")}</span> : null}
      <span className={`chip ${tone} xs`}>{pct}%</span>
    </div>
    <div className="tp-ctx" style={{ paddingTop: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <span>{tr("shell.used")}</span><b className="mono" style={{ fontSize: 13 }}>{formatTelemetryExact(context.usedTokens)} / {formatTelemetryExact(context.contextWindow)} ({context.percent.toFixed(1)}%)</b>
      </div>
      <div className="ctxbar">
        {rows.map(part => <i key={part.id} style={{ width: `${Math.min(100, part.tokens / ctxWindow * 100)}%`, background: part.color }} data-tip={part.label} />)}
        {freeTokens > 0 ? <i className="cb-rest" data-tip={tr("shell.unused")} /> : null}
      </div>
      <div className="ctx-legend">
        {rows.map(part => <div key={part.id} className="cl-row"><span className="cl-dot" style={{ background: part.color }} /><span>{part.label}</span><span className="cl-v">{formatTelemetryTokens(part.tokens)}</span></div>)}
        {freeTokens > 0 ? <div className="cl-row"><span className="cl-dot" style={{ background: "var(--surface-3)" }} /><span>{tr("shell.unused")}</span><span className="cl-v">{formatTelemetryTokens(freeTokens)}</span></div> : null}
      </div>
      <div className="tiny muted" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>{source}</div>
      {server ? <div className="tiny muted">{server}</div> : null}
    </div>
  </>;
}

export function AppTopbar({ state, client, chrome, onRoute, threadTitle, sideOpen, onToggleSide, onOpenChanges, onOpenGit, onOpenTerminal, viewedSessionId, telemetryRefreshToken }: {
  state: ViewState;
  client: StudioClient;
  chrome: ShellChrome;
  onRoute: (route: Route) => void;
  threadTitle: string;
  sideOpen: boolean;
  onToggleSide: () => void;
  onOpenChanges: () => void;
  /** 打开右侧面板的 Git 页签（分支菜单的 Git 操作入口）。 */
  onOpenGit: () => void;
  onOpenTerminal: () => void;
  /** Session being viewed when a history thread is open; undefined = live thread. */
  viewedSessionId: SessionId | undefined;
  /** Bump after compact so Context 构成 re-reads the current session. */
  telemetryRefreshToken?: number;
}) {
  const conversation = useConversationView();
  const conversationWorkspace = useConversationWorkspace();
  const { document, window } = useConversationDom();
  const { t, resolvedLanguage } = useI18n();
  const dock = useDockEngine();
  const browserReveal = useBrowserReveal();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [floatingDetails, setFloatingDetails] = useState<"tokens" | "context" | null>(null);
  const executionTarget = useExecutionTarget();
  const { preview, marks } = usePreviewMode();
  /** 对话动作可用性：写表面始终走真实 API（预览只覆盖读表面），
      因此只看真实 Runtime 快照；无活动会话时诚实禁用并说明原因。 */
  const liveSnapshot = snapshotFrom(state);
  const sessionLive = liveSnapshot !== undefined;
  const sessionBusy = liveSnapshot?.isStreaming === true || liveSnapshot?.isCompacting === true;
  // The confirmation dialog distinguishes modern non-interrupting forks from legacy forks.
  const archiveDisabled = preview
    ? chrome.hiddenPreviewThreads.has(chrome.previewThreadId) || chrome.archivingIds.has(chrome.previewThreadId)
    : chrome.archiveTarget === undefined;
  const forkLive = preview || sessionLive;
  const forkBusy = !preview && liveSnapshot?.isCompacting === true;
  const sessionActionReason = !sessionLive ? t("common.unavailable") : t("common.loading");
  const zh = resolvedLanguage === "zh";
  const previewProject = findPreviewProject(chrome.previewProjectId, zh);
  const previewHit = findPreviewThread(chrome.previewThreadId, zh);
  const realActiveWorkspace = state.model.workspaces?.workspaces.find(workspace => workspace.workspaceId === conversation?.document.ref.workspaceId)
    ?? state.model.workspaces?.workspaces.find(workspace => workspace.active);
  const remoteBadge = useMemo(() => {
    if (preview) {
      const remote = previewProject?.remote;
      if (!remote) return undefined;
      return buildRemoteHostBadge(
        {
          id: remote.targetId,
          kind: remote.kind,
          distro: remote.distro,
          name: remote.name,
          host: remote.host,
          user: remote.user,
          port: remote.port,
          platform: remote.platform,
          arch: remote.arch,
        },
        { id: remote.targetId, state: remote.state, platform: remote.platform, arch: remote.arch, message: remote.message },
        zh,
        { isPreview: true },
      );
    }
    if (executionTarget.id === null) return undefined;
    const profile = executionTarget.inventory.profiles.find((item) => item.id === executionTarget.id);
    const status = executionTarget.inventory.statuses.find((item) => item.id === executionTarget.id);
    if (!profile) {
      return buildRemoteHostBadge(
        { id: executionTarget.id, kind: executionTarget.kind === "wsl" ? "wsl" : "ssh", name: executionTarget.name, host: executionTarget.name },
        status,
        zh,
        { ...(executionTarget.syncError ? { syncError: executionTarget.syncError } : {}) },
      );
    }
    return buildRemoteHostBadge(profile, status, zh, { ...(executionTarget.syncError ? { syncError: executionTarget.syncError } : {}) });
  }, [preview, previewProject?.remote, executionTarget.id, executionTarget.kind, executionTarget.name, executionTarget.inventory, executionTarget.syncError, zh]);
  // 与侧栏项目树同一顺序，避免「切换项目」菜单在每次切换后重排。
  const switchProjectOptions = useMemo(
    () => sidebarProjectOrder(state.model.workspaces),
    [state.model.workspaces],
  );
  const realGit = useGitSummary(client, preview || chrome.pureChat ? undefined : realActiveWorkspace?.workspaceId);
  const crumbProject = preview
    ? (previewProject?.name ?? "omp-web")
    : (realActiveWorkspace?.name ?? t("conversation.noProjectSelected"));
  const crumbBranch = preview ? (previewProject?.branch ?? "main") : (realGit.repository?.branch ?? (realGit.repository?.detached ? "detached HEAD" : "—"));
  const crumbThread = preview ? (previewHit?.thread.title ?? threadTitle) : threadTitle;
  const titleTarget = viewedSessionId ?? liveSnapshot?.sessionId;
  const titleMetadata = useSessionTitles(client,{sessionId:liveSnapshot?.sessionId,available:(state.clientState?.connection.runtime ?? state.bootstrap?.runtime)?.status === "connected",capabilities:usableCapabilityManifest(state.model.capabilities,state.clientState?.connection.capabilityManifest,state.bootstrap?.capabilityManifest)},titleTarget?[{id:titleTarget,title:crumbThread}]:[],state.route === "workbench");
  const titleRow = preview ? previewSessionTitle(chrome.previewThreadId,crumbThread) : titleMetadata.rows.get(titleTarget ?? "");
  const viewedTelemetry = useViewedSessionTelemetry({
    client: preview ? null : client,
    preview,
    enabled: floatingDetails !== null || openMenu === "tokens" || openMenu === "context" || openMenu === "overflow-tokens" || openMenu === "overflow-context",
    viewedSessionId,
    liveSessionId: preview ? undefined : snapshotFrom(state)?.sessionId,
    liveTelemetry: preview ? undefined : (state.clientState?.entities.telemetry ?? undefined),
    ...(telemetryRefreshToken === undefined ? {} : { refreshToken: telemetryRefreshToken }),
  });
  const telemetry = preview ? null : (viewedTelemetry.telemetry ?? null);
  useEffect(() => { if (conversation && !conversation.active) setOpenMenu(null); }, [conversation?.active]);

  useEffect(() => {
    if (openMenu === null) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".crumb-popover, .crumb-menu, .tb-overflow-menu, .telemetry-pop, .tb-overflow")) return;
      setOpenMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  const run = (action?: () => void) => {
    setOpenMenu(null);
    action?.();
  };

  const openTokenCounter = () => run(() => { onRoute("workbench"); dock.store.dispatch({ type: "open", panel: "token-counter" }); });
  const chatPreview = useMemo(() => preview && chrome.pureChat
    ? previewChatInspector(chrome.previewThreadId, conversation?.document.ref.chatSystemPrompt, zh).telemetry : undefined,
  [preview, chrome.pureChat, chrome.previewThreadId, conversation?.document.ref.chatSystemPrompt, zh]);
  const contextTelemetry = chatPreview ?? telemetry;
  const readings = useMemo(() => topbarReadings(contextTelemetry), [contextTelemetry]);
  const readouts = useHeldThroughGap(readings);
  const compactPending = chrome.compactPending === true || liveSnapshot?.isCompacting === true;
  const contextPanel = <>
    <RealContextPanel telemetry={contextTelemetry} view={viewedTelemetry} demo={preview && !chrome.pureChat} />
    {preview || viewedSessionId === undefined || viewedSessionId === liveSnapshot?.sessionId ? <footer className="telemetry-footer"><button type="button" onClick={() => run(() => { setSlashUiIntent("context-viewer", window); onRoute("workbench"); })}><Icon name="layers" extra="sm" /><span>{t("palette.openContext")}</span><Icon name="arrow-r" extra="sm" /></button></footer> : null}
  </>;
  const topbarRef = useCompactTopbar(conversationWorkspace?.titleRow);
  const windowed = useWindowTabs();
  const canvasTab = windowed && conversation?.view && isCanvasView(conversation.view) ? conversation.view : undefined;
  const text = (zh: string, en: string) => resolvedLanguage === "zh" ? zh : en;
  const waiting = preview ? previewHit?.thread.wait : state.clientState?.interaction.pending;
  const runtimeConnected = (state.clientState?.connection.runtime ?? state.bootstrap?.runtime)?.status === "connected";
  const floatingStatus: ConversationHeaderStatus | undefined = !preview && !runtimeConnected ? { tone: "error", label: text("未连接", "Disconnected") }
    : liveSnapshot?.isCompacting && !preview ? { tone: "running", label: text("正在压缩", "Compacting") }
    : waiting ? { tone: "waiting", label: text("等待处理", "Waiting for input") }
    : (preview ? previewHit?.thread.status === "running" : liveSnapshot?.isStreaming) ? { tone: "running", label: text("运行中", "Running") } : undefined;
  /** From a window title row, actions that land in the main window (its panels and pages) bring it forward first. */
  const inMainWindow = (action: () => void, workbench = true) => () => { revealMainWindow(); if (workbench && state.route !== "workbench") onRoute("workbench"); action(); };
  /** Project and branch menus, shared by the top bar breadcrumb and (in window mode) each window's title row. */
  const continueMenu = (close: () => void) => chrome.pureChat && chrome.sessionCopyIdentity ? <MenuItem icon="fork" onClick={() => {
    close(); chrome.onContinueInProject?.(preview ? chrome.previewThreadId : chrome.sessionCopyIdentity!.sessionId, crumbThread);
  }}>{t("pureChat.continue")}</MenuItem> : null;
  const projectMenu = (finish: (action: () => void) => void, fromWindow = false) => <>
    <div className="menu-label">{t("shell.switchProject")}</div>
    {preview ? getPreviewProjects(zh).map((project) => (
      <MenuItem
        key={project.id}
        icon={project.remote ? (project.remote.kind === "wsl" ? "layers" : "server") : "folder-open"}
        current={project.id === chrome.previewProjectId}
        hint={project.id === chrome.previewProjectId ? t("shell.current") : project.branch}
        onClick={() => finish(() => chrome.onSelectPreviewProject(project.id))}
      >
        <span>{project.name}</span>
        {project.remote ? (
          <RemoteHostPill
            size="compact"
            className="menu-item-remote-pill"
            badge={buildRemoteHostBadge(
              {
                id: project.remote.targetId,
                kind: project.remote.kind,
                distro: project.remote.distro,
                name: project.remote.name,
                host: project.remote.host,
                user: project.remote.user,
                port: project.remote.port,
                platform: project.remote.platform,
                arch: project.remote.arch,
              },
              { id: project.remote.targetId, state: project.remote.state, platform: project.remote.platform, arch: project.remote.arch, message: project.remote.message },
              zh,
              { isPreview: true },
            )}
          />
        ) : null}
      </MenuItem>
    )) : (
      <>
        {chrome.unifiedProjects && chrome.onOpenUnifiedProject ? chrome.unifiedProjects.map((item) => (
          <MenuItem
            key={item.key}
            icon={item.targetKind === "ssh" ? "server" : item.targetKind === "wsl" ? "layers" : "folder-open"}
            current={item.active}
            {...(item.active ? { hint: t("shell.current") } : {})}
            onClick={() => finish(() => chrome.onOpenUnifiedProject!(item))}
          >
            <span>{item.name}</span>
            {item.badge ? <RemoteHostPill badge={item.badge} size="compact" className="menu-item-remote-pill" /> : null}
          </MenuItem>
        )) : switchProjectOptions.map((workspace) => (
          <MenuItem
            key={workspace.workspaceId}
            icon="folder-open"
            current={workspace.active}
            {...(workspace.active ? { hint: t("shell.current") } : {})}
            onClick={() => finish(() => chrome.onSelectProject({ id: workspace.workspaceId, name: workspace.name }))}
          >
            {workspace.name}
          </MenuItem>
        ))}
        {!(chrome.unifiedProjects ? chrome.unifiedProjects.length : switchProjectOptions.length) ? (
          <MenuItem icon="folder-open" disabled title={t("shell.noProjects")}>{t("shell.noProjects")}</MenuItem>
        ) : null}
      </>
    )}
    <div className="menu-sep" />
    <MenuItem icon="plus" onClick={() => finish(chrome.onCreateProject)}>{t("shell.newProject")}</MenuItem>
    <div className="menu-sep" />
    <MenuItem
      icon="external"
      disabled={chrome.projectShellUnavailable !== undefined || chrome.projectShellAction !== null}
      {...(chrome.projectShellUnavailable !== undefined
        ? { title: chrome.projectShellUnavailable }
        : chrome.projectShellAction === "editor"
          ? { title: t("common.loading") }
          : {})}
      onClick={() => finish(chrome.onOpenProjectInEditor)}
    >{t("shell.openInExternalEditor")}</MenuItem>
    <MenuItem icon="terminal" onClick={() => finish(fromWindow ? inMainWindow(onOpenTerminal) : onOpenTerminal)}>{t("shell.openInTerminal")}</MenuItem>
    <MenuItem
      icon="folder-open"
      disabled={chrome.projectShellUnavailable !== undefined || chrome.projectShellAction !== null}
      {...(chrome.projectShellUnavailable !== undefined
        ? { title: chrome.projectShellUnavailable }
        : chrome.projectShellAction === "directory"
          ? { title: t("common.loading") }
          : {})}
      onClick={() => finish(chrome.onOpenProjectDirectory)}
    >{t("shell.openProjectDirectory")}</MenuItem>
    <div className="menu-sep" />
    <MenuItem icon="home" onClick={() => finish(fromWindow ? inMainWindow(() => onRoute("home"), false) : () => onRoute("home"))}>{t("menu.projectHome")}</MenuItem>
  </>;
  const branchMenu = (finish: (action: () => void) => void, fromWindow = false) => {
    const git = fromWindow ? inMainWindow(onOpenGit) : onOpenGit, changes = fromWindow ? inMainWindow(onOpenChanges) : onOpenChanges;
    return <>
      <div className="branch-menu-head">
        <div className="bmh-title"><Icon name="branch" extra="sm" /><b>{crumbBranch}</b></div>
        <div className="bmh-meta">{preview ? `${previewProject?.dirty ?? 0} ${t("shell.uncommitted")}${marks ? ` · ${t("common.demo")}` : ""}` : realGit.repository?.isRepository ? `${realGit.repository.changedFiles} ${t("shell.uncommitted")} · ↑${realGit.repository.ahead} ↓${realGit.repository.behind}` : (realGit.error ?? t("common.unavailable"))}</div>
      </div>
      <MenuItem icon="commit" onClick={() => finish(git)}>{t("shell.uncommittedChanges")}</MenuItem>
      <div className="menu-sep" />
      <MenuItem icon="columns" onClick={() => finish(changes)}>{t("shell.viewChanges")}</MenuItem>
      <MenuItem icon="commit" onClick={() => finish(git)}>{t("shell.createCommit")}</MenuItem>
      <MenuItem icon="branch" onClick={() => finish(git)}>{t("shell.switchBranch")}</MenuItem>
      <MenuItem icon="worktree" onClick={() => finish(git)}>{t("shell.newWorktree")}</MenuItem>
    </>;
  };
  return (
    <>
    <header ref={topbarRef} className="topbar" onPointerDown={event => {
      if (!conversationWorkspace) return;
      const front = conversationWorkspace.store.frontCanvasView();
      if (front) dragConversation(event, conversationWorkspace.store, { viewId: front.id }, zh);
    }}>
      {(!windowed || canvasTab) && <div className={canvasTab ? "tb-left cw-tab-menus" : "tb-left"}>
        <nav className="tb-crumb" aria-label={t("shell.currentLocation")}>
          {chrome.pureChat ? <span className="chip blue"><Icon name="message" extra="sm" />{t("pureChat.group")}</span> : <>
            {remoteBadge ? <RemoteHostPill badge={remoteBadge} interactive onOpenPopover={() => setOpenMenu(null)} /> : null}
            <CrumbMenu
              id="project"
              openId={openMenu}
              onToggle={setOpenMenu}
              label={crumbProject}
              tip={t("shell.project")}
              menu={projectMenu(run)}
            >
              <Icon name="folder-open" extra="sm" />
              <span className="crumb-label crumb-project-label" data-tip={crumbProject}>{crumbProject}</span>
              <Icon name="chevron-d" extra="sm crumb-chevron crumb-project-chevron" />
            </CrumbMenu>
            <span className="crumb-sep" aria-hidden="true">›</span>
            <CrumbMenu
              id="branch"
              openId={openMenu}
              onToggle={setOpenMenu}
              label={crumbBranch}
              tip={t("shell.branch")}
              menu={branchMenu(run)}
            >
              <Icon name="branch" extra="sm" />
              <span className="crumb-label crumb-branch-label" data-tip={crumbBranch}>{crumbBranch}</span>
            </CrumbMenu>
          </>}
          <span className="crumb-sep" aria-hidden="true">›</span>
          <CrumbMenu
            id="thread"
            {...(canvasTab ? { label: crumbThread } : {})}
            openId={openMenu}
            onToggle={setOpenMenu}
            tip={t("shell.chat")}
            current
            menu={
              <>
                <ThreadActionMenuItems
                  live={sessionLive}
                  busy={sessionBusy}
                  forkBusy={forkBusy} forkLive={forkLive}
                  compacting={liveSnapshot?.isCompacting === true}
                  compactPending={chrome.compactPending}
                  reason={sessionActionReason}
                  onRename={() => run(chrome.onRenameThread)}
                  onFork={() => run(chrome.onForkThread)}
                  onHandoff={chrome.pureChat ? undefined : () => run(chrome.onHandoffThread)}
                  onCompact={() => run(chrome.onCompactThread)}
                  onExport={() => run(chrome.onExportThread)}
                  onHistory={() => run(() => onRoute("history"))}
                />
                {continueMenu(() => setOpenMenu(null))}
                {canvasTab?.maximized && <MenuItem icon="restore" onClick={() => run(() => conversation?.store.dock(canvasTab.id))}>
                  {text("收回对话区", "Return to conversation area")}
                </MenuItem>}
                <CopySessionMenuItem identity={chrome.sessionCopyIdentity} onClose={() => setOpenMenu(null)} />
                <MenuItem
                  icon="archive"
                  disabled={archiveDisabled}
                  {...(preview
                    ? chrome.hiddenPreviewThreads.has(chrome.previewThreadId)
                    ? { title: t("history.archiveSession") }
                      : {}
                    : chrome.archiveTarget === undefined
                      ? { title: chrome.archiveTargetReason ?? sessionActionReason }
                      : {})}
                  onClick={() => {
                    if (preview) {
                      run(() => chrome.onArchivePreviewThread(chrome.previewThreadId));
                      return;
                    }
                    const target = chrome.archiveTarget;
                    if (target !== undefined) run(() => chrome.onArchiveThread(target));
                  }}
                >{t("history.archiveSession")}</MenuItem>
                <div className="menu-sep" />
                <ConversationWidthMenu onSelect={() => setOpenMenu(null)} onOpenSettings={() => { setOpenMenu(null); setSettingsIntent("appearance", "conversation.width"); onRoute("settings"); }} />
              </>
            }
          >
            {canvasTab ? <Icon name="message" extra="sm" /> : <>
              <SessionTitleMark row={titleRow} title={crumbThread} /><span className="ellipsis" data-tip={crumbThread}>{crumbThread}</span>
              <Icon name="chevron-d" extra="sm crumb-chevron" />
            </>}
          </CrumbMenu>
        </nav>
        <button
          className="icon-btn"
          data-tip={forkLive && !forkBusy ? t("shell.tipForkThread") : sessionActionReason}
          aria-label={t("shell.forkThread")}
          disabled={!forkLive || forkBusy}
          onClick={() => run(chrome.onForkThread)}
        ><Icon name="fork" /></button>
        {!chrome.pureChat && <button
          className="icon-btn"
          data-tip={sessionLive && !liveSnapshot?.isCompacting ? t("shell.tipHandoffThread") : sessionActionReason}
          aria-label={t("shell.handoffThread")}
          disabled={!sessionLive || liveSnapshot?.isCompacting}
          onClick={() => run(chrome.onHandoffThread)}
        ><Icon name="handoff" /></button>}
      </div>}
      {!chrome.pureChat && <button className="icon-btn lg tb-secondary-action" data-tip={t("nav.agentHub")} aria-label="Agent Hub" onClick={() => onRoute("agent-hub")}><Icon name="bot" extra="lg" /></button>}
      <button className="icon-btn tb-secondary-action" data-tip={t("nav.history")} aria-label={t("nav.history")} onClick={() => onRoute("history")}><Icon name="history" /></button>
      <div className="tb-right">
        <div className="tb-overflow" onMouseDown={event => event.stopPropagation()}>
          <button type="button" className="icon-btn" aria-label={t("common.more")} data-tip={t("common.more")} aria-haspopup="menu" aria-expanded={openMenu === "overflow" || openMenu === "overflow-tokens" || openMenu === "overflow-context"} onClick={() => setOpenMenu(openMenu?.startsWith("overflow") ? null : "overflow")}><Icon name="more" /></button>
          {openMenu?.startsWith("overflow") ? createPortal(
            <div className={`menu title-menu-popover tb-overflow-menu${openMenu === "overflow-tokens" ? " tok-pop" : openMenu === "overflow-context" ? " telemetry-pop ctx-pop" : ""}`} role={openMenu === "overflow" ? "menu" : "dialog"} aria-label={openMenu === "overflow-tokens" ? t("shell.tokenUsageDetails") : openMenu === "overflow-context" ? t("shell.contextCompositionDetails") : t("common.more")} onMouseDown={event => event.stopPropagation()}>
              {openMenu === "overflow-tokens" ? <TokenUsagePanel telemetry={telemetry} previewTelemetry={chatPreview} view={viewedTelemetry} onClose={() => setOpenMenu(null)} onOpenCounter={openTokenCounter} /> : openMenu === "overflow-context" ? contextPanel : <>
                {!chrome.pureChat && <MenuItem icon="bot" onClick={() => run(() => onRoute("agent-hub"))}>{t("nav.agentHub")}</MenuItem>}
                <MenuItem icon="history" onClick={() => run(() => onRoute("history"))}>{t("nav.history")}</MenuItem>
                {!chrome.pureChat && <>
                  <MenuItem icon="terminal" onClick={() => run(onOpenTerminal)}>{t("nav.terminal")}</MenuItem>
                  {browserReveal && browserReveal.pageCount > 0 ? (
                    <MenuItem icon="globe" onClick={() => run(browserReveal.open)}>
                      {zh
                        ? (browserReveal.visible ? "定位实时浏览器" : "重新打开浏览器")
                        : (browserReveal.visible ? "Focus live browser" : "Reopen browser")}
                    </MenuItem>
                  ) : null}
                  <MenuItem icon="diff" onClick={() => run(onOpenChanges)}>Changes</MenuItem>
                  <MenuItem icon="branch" onClick={() => run(onOpenGit)}>Git</MenuItem>
                </>}
                <div className="menu-sep" />
                <MenuItem onClick={() => setOpenMenu("overflow-tokens")}>{t("shell.tokenUsageDetails")}</MenuItem>
                <MenuItem onClick={() => setOpenMenu("overflow-context")}>{t("shell.contextCompositionDetails")}</MenuItem>
                <MenuItem icon="code" onClick={openTokenCounter}>{resolvedLanguage === "zh" ? "离线 Token 计数" : "Offline token counter"}</MenuItem>
                <MenuItem icon="minimize" disabled={!sessionLive || sessionBusy} onClick={() => run(chrome.onCompactThread)}>{t("shell.compactThread")}</MenuItem>
                <MenuItem icon="light" onClick={() => run(chrome.onToggleTheme)}>{t("shell.theme")}</MenuItem>
                <MenuItem icon="home" onClick={() => run(() => onRoute("home"))}>{t("nav.home")}</MenuItem>
              </>}
            </div>, document.body) : null}
        </div>
        <div className="telemetry" data-stale={readouts.stale || undefined}>
          <AnnotationButton iconOnly />
          <AnchoredPop
            id="tokens"
            openId={openMenu}
            onToggle={setOpenMenu}
            tip="Token"
            label={t("shell.tokenUsageDetails")}
            align="end"
            triggerClassName="t-group"
            popoverClassName="telemetry-pop tok-pop"
            panel={<TokenUsagePanel telemetry={telemetry} previewTelemetry={chatPreview} view={viewedTelemetry} onClose={() => setOpenMenu(null)} onOpenCounter={openTokenCounter} />}
          >
            {preview && !chatPreview ? <PreviewTokenTrigger /> : <RealTokenTrigger tokens={readouts.value} />}
          </AnchoredPop>
          <span className="t-sep" aria-hidden="true" />
          <AnchoredPop
            id="context"
            openId={openMenu}
            onToggle={setOpenMenu}
            tip={zh ? "上下文" : "Context"}
            label={t("shell.contextCompositionDetails")}
            align="end"
            triggerClassName="t-group"
            popoverClassName="telemetry-pop ctx-pop"
            panel={contextPanel}
          >
            <RealContextTrigger percent={preview && !chrome.pureChat ? PREVIEW_CONTEXT_CARD.percent : readouts.value?.percent} />
          </AnchoredPop>
          <span className="t-sep" aria-hidden="true" />
          <button
            className={`tb-compact${compactPending ? " is-pending" : ""}`}
            disabled={!sessionLive}
            data-tip={!sessionLive ? sessionActionReason : compactPending ? t("common.cancel") : t("shell.tipCompactThread")}
            aria-label={compactPending ? t("common.cancel") : t("shell.compactThread")}
            onClick={() => run(compactPending ? chrome.onCancelCompact : chrome.onCompactThread)}
          >
            <span className="face-stack">
              <span className="tb-compact-face" data-face={compactPending ? "previous" : undefined} aria-hidden={compactPending || undefined}>
                <Icon name="minimize" extra="sm" />
                <span className="tb-compact-label">Compact</span>
              </span>
              <span className="tb-compact-face" data-face={compactPending ? undefined : "next"} aria-hidden={!compactPending || undefined}>
                <Icon name="x" extra="sm" />
                <span className="tb-compact-label">{t("common.cancel")}</span>
              </span>
            </span>
          </button>
        </div>
        <DockRailToggle />
        <SessionCapabilitiesBar
          capabilities={preview ? previewSessionCapabilities(chrome.previewThreadId) : liveSnapshot?.sessionCapabilities}
          browserFallback={browserReveal ? { pageCount: browserReveal.pageCount, agentActive: browserReveal.agentActive, title: browserReveal.activeTitle } : undefined}
          onFocus={target => {
            if (target.kind === "browser") { if (browserReveal) browserReveal.open(); else dock.store.dispatch({ type: "open", panel: "browser" }); return; }
            if (target.kind === "computer") { dock.store.dispatch({ type: "open", panel: "computer" }); return; }
            setCapIntent("mcp", target.name);
            onRoute("capabilities");
          }}
        />
        <button className={`icon-btn${sideOpen ? " active" : ""}`} data-tip={t("menu.rightPanel")} aria-controls="sidePanel" data-dock-entry="right" aria-expanded={sideOpen} onClick={onToggleSide}><Icon name="panel" /></button>
        <button className="icon-btn" data-tip={t("shell.theme")} onClick={chrome.onToggleTheme} aria-label={t("shell.theme")}>
          <ThemeGlyph theme={chrome.theme} />
        </button>
        <button className="icon-btn" data-tip={t("nav.home")} onClick={() => onRoute("home")}><Icon name="home" /></button>
      </div>
    </header>
    <ConversationFloatingHeader chat={!!chrome.pureChat} title={crumbThread} titleRow={titleRow}
      timeTravel={<TimeTravelEntry client={client ?? undefined} onOpen={() => { revealMainWindow(); onRoute("history"); }} />}
      source={{ project: crumbProject, branch: crumbBranch, path: preview ? previewProject?.path : realActiveWorkspace?.root, connection: preview ? previewProject?.remote?.name : (executionTarget.id === null ? undefined : executionTarget.name) }}
      remoteBadge={remoteBadge}
      status={floatingStatus} onDetailsChange={setFloatingDetails}
      windowed={windowed} projectMenu={close => projectMenu(action => { close(); run(action); }, true)} branchMenu={close => branchMenu(action => { close(); run(action); }, true)}
      threadActions={{ disabled: preview || !sessionLive || !!liveSnapshot?.isCompacting, forkDisabled: !forkLive || forkBusy, reason: preview ? t("common.unavailableInPreview") : sessionActionReason, onFork: () => run(chrome.onForkThread), onHandoff: () => run(chrome.onHandoffThread) }}
      sessionMenu={close => {
        const finish = (action: () => void) => { close(); run(action); };
        return <><ThreadActionMenuItems live={!preview && sessionLive} busy={sessionBusy} forkBusy={forkBusy} forkLive={forkLive} compacting={liveSnapshot?.isCompacting === true} compactPending={chrome.compactPending} reason={preview ? t("common.unavailableInPreview") : sessionActionReason}
          onRename={() => finish(chrome.onRenameThread)} onFork={() => finish(chrome.onForkThread)} onHandoff={chrome.pureChat ? undefined : () => finish(chrome.onHandoffThread)} onCompact={() => finish(chrome.onCompactThread)} onExport={() => finish(chrome.onExportThread)} onHistory={() => finish(() => { revealMainWindow(); onRoute("history"); })} />
          {continueMenu(close)}
          <CopySessionMenuItem identity={chrome.sessionCopyIdentity} onClose={close} />
          {chrome.compactPending || liveSnapshot?.isCompacting ? <MenuItem icon="x" disabled={preview || !sessionLive} onClick={() => finish(chrome.onCancelCompact)}>{t("common.cancel")}</MenuItem> : null}
          <MenuItem icon="archive" disabled={archiveDisabled} onClick={() => { if (preview) finish(() => chrome.onArchivePreviewThread(chrome.previewThreadId)); else if (chrome.archiveTarget) finish(() => chrome.onArchiveThread(chrome.archiveTarget!)); }}>{t("history.archiveSession")}</MenuItem>
          {windowed ? <><div className="menu-sep" /><ConversationWidthMenu onSelect={close} onOpenSettings={() => { close(); revealMainWindow(); setSettingsIntent("appearance", "conversation.width"); onRoute("settings"); }} /></> : null}
        </>;
      }}
      tokenPanel={close => <TokenUsagePanel telemetry={telemetry} previewTelemetry={chatPreview} view={viewedTelemetry} onClose={close} onOpenCounter={() => { close(); openTokenCounter(); }} />}
      contextPanel={contextPanel} onOpenTokenCounter={openTokenCounter} />
    </>
  );
}
