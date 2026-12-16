import { beginPointerDrag } from "../dock/pointerDrag";
import { useConversationDom } from "../conversationWorkspace/Context";
import { PanelInstances } from "../dock/PanelRegistration";
import { DockToolbar, useOptionalDock } from "../dock/DockContext";
import { SidebarDockCards } from "./SidebarDockCards";
import { type PanelId } from "../dock/types";
import { setDiagnosticsIntent } from "../pageIntents";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { beforeConversationLayoutChange } from "../conversation/conversationReflow";
import { panelSize, SIDEBAR_LIMITS } from "../layout/workbenchLayout";
import type { FormEvent as ReactFormEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { ClientBootstrap, StudioClient, WorkspaceId, WorkspaceFileNode } from "@omp-studio/client-contract";
import { AppIcon, Icon } from "../icons";
import { MenuItem } from "../menus";
import { useI18n } from "../i18n";
import { fileLabel } from "../composer/types";
import { formatRuntimeClassification, formatRuntimeStatusLabel, runtimeCanReconnect, runtimeCanRestart } from "../diagnosticsModel";
import { SkillsDrawer } from "../SkillsDrawer";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { EMPTY_EXPLORER_FILE_ACTIVITY } from "../conversation/explorerFileActivity";
import { usePreviewMode } from "../preview/PreviewContext";
import { SidebarFooter } from "../SidebarFooter";
import { MOTION_MS, transitionDelayMs, transitionMs } from "../motion";
import { useRegionPresence } from "../pageTransition";
import { NavUpdateMark, useNavUpdateLabel } from "../NavRail";
import type { UpdateBadgeInfo } from "../settings/appUpdate";
import { avatarInitial, useOperatorProfile } from "../settings/operatorProfile";
import { findPreviewProject } from "../preview/fixtures";
import { getPreviewUpdate } from "../preview/updatePreview";
import { PreviewFileTree } from "../preview/surfaces";
import { useGitRepository } from "../git/useGitRepository";
import { buildGitStatusLookup } from "../git/treeStatus";
import { type Route, type ShellChrome } from "../workbench/types";
import { RealFileTree, type WorkspaceCreationKind } from "./WorkspaceTree";
import { useShellProps } from "../conversationWorkspace/shellBridge";
import { AppMenu } from "../workbench/menus";
import { ConversationDirectory } from "./directory/ConversationDirectory";
import type { DirectoryActions } from "./directory/view";
import type { SidebarDirectory } from "../conversationWorkspace/useDirectory";

/** 左栏底部用户区（rail 收起时的回退位置）用的 Runtime 状态文案与语气。 */
function runtimeStatusLabel(runtime: ClientBootstrap["runtime"] | undefined, t: (k: string) => string): { text: string; tone: "ok" | "warn" | "err" } {
  const status = runtime?.status ?? "unavailable";
  if (status === "connected") return { text: t("runtime.ready"), tone: "ok" };
  if (status === "connecting") return { text: t("common.connecting"), tone: "warn" };
  if (status === "disconnected") return { text: t("diagnostics.statusDisconnected"), tone: "err" };
  return { text: formatRuntimeStatusLabel(status, t), tone: "err" };
}

export function AppSidebar({ route, runtime, runtimeSessionId, managedSkillsAvailable, hostError, chrome, client,
  directory, directoryActions, skillRequest, onRoute, updateBadge = null, onOpenAppUpdateDialog, ompMenuAnchorRef,
  railCollapsed = false, avatarRef, footerBoxRef, renderFilesPanels = true }: {
  renderFilesPanels?: boolean;
  route: Route;
  runtime?: ClientBootstrap["runtime"] | undefined;
  runtimeSessionId?: string | undefined;
  managedSkillsAvailable?: boolean;
  hostError?: string | undefined;
  chrome: ShellChrome;
  client: StudioClient;
  directory?: SidebarDirectory | undefined;
  directoryActions: DirectoryActions;
  skillRequest?: { name: string } | undefined;
  onRoute: (route: Route) => void;
  updateBadge?: UpdateBadgeInfo | null;
  onOpenAppUpdateDialog: () => void;
  ompMenuAnchorRef?: RefObject<HTMLButtonElement | null>;
  /** 左栏（rail）收起时，用户/环境入口回到侧栏底部。 */
  railCollapsed?: boolean;
  /** 底栏里的头像圆本身：壳要量它，才能在收起/展开时把头像交接到位。 */
  avatarRef?: RefObject<HTMLElement | null>;
  /** 底栏盒子本身：壳要用它的底边换算头像落点，这里用它盯实时高度。 */
  footerBoxRef?: RefObject<HTMLElement | null>;
}) {
  const { document, window } = useConversationDom();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const updateLabel = useNavUpdateLabel(updateBadge);
  const dock = useOptionalDock();
  const hasDockCards = !chrome.pureChat && (!dock || dock.layout.left.panels.length > 0);
  const leftCardsExpanded = dock ? dock.layout.left.panels.some(id => !dock.layout.cards[id]!.collapsed) : chrome.explorerOpen;
  const sidebarRef = useRef<HTMLElement>(null);
  const skillsDrawerRef = useRef<HTMLElement>(null);
  const fallbackFooterRef = useRef<HTMLElement>(null);
  const footerRef = footerBoxRef ?? fallbackFooterRef;
  const pinDrawer = useCallback(() => {
    const sidebar = sidebarRef.current;
    const drawer = skillsDrawerRef.current;
    if (sidebar === null || drawer === null) return;
    const presented = !sidebar.closest("[hidden], [inert]") && sidebar.getClientRects().length > 0;
    if (drawer.dataset.presented !== String(presented)) drawer.dataset.presented = String(presented);
    if (!presented) return;
    const topBar = sidebar.querySelector(".sb-top");
    if (!(topBar instanceof HTMLElement)) return;
    const box = sidebar.getBoundingClientRect();
    const top = topBar.getBoundingClientRect();
    const foot = sidebar.querySelector(".sb-footer");
    const footHeight = foot instanceof HTMLElement ? foot.getBoundingClientRect().height : 0;
    const write = (name: string, value: string) => {
      if (drawer.style.getPropertyValue(name) !== value) drawer.style.setProperty(name, value);
    };
    write("--drawer-left", `${box.left}px`);
    write("--drawer-width", `${Math.max(0, box.width - 4)}px`);
    write("--drawer-top", `${Math.max(0, top.bottom)}px`);
    write("--drawer-bottom", `${Math.max(0, window.innerHeight - box.bottom + footHeight)}px`);
  }, []);
  // 底栏动画期间，抽屉的下边界跟随底栏实时高度。
  const previousRailCollapsed = useRef(railCollapsed);
  useEffect(() => {
    if (previousRailCollapsed.current === railCollapsed) return;
    previousRailCollapsed.current = railCollapsed;
    const footer = footerRef.current;
    const duration = footer === null ? MOTION_MS.slow : transitionMs(footer) + transitionDelayMs(footer);
    if (duration <= 1) return;
    const end = performance.now() + duration + 120;
    let frame = requestAnimationFrame(function step() {
      pinDrawer();
      if (performance.now() < end) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [railCollapsed, pinDrawer, footerRef]);
  const fallbackOmpBtnRef = useRef<HTMLButtonElement>(null);
  const ompBtnRef = ompMenuAnchorRef ?? fallbackOmpBtnRef;
  const ompMenuRef = useRef<HTMLDivElement>(null);
  const [ompMenuPos, setOmpMenuPos] = useState<{ left: number; bottom?: number; top?: number }>({ left: 0, bottom: 0 });
  // Different documents publish different closures. Keep one event surface
  // for the persistent directory even while their chrome is handed off.
  const actions = useShellProps(directoryActions);
  const ompConnected = runtime?.status === "connected";
  const ompVersion = (preview ? getPreviewUpdate().state.components?.runtime.currentVersion : runtime?.runtimeVersion) ?? "—";
  const ompMeta = preview ? (marks ? `${t("runtime.ready")} · ${t("common.demo")}` : t("runtime.ready")) : (runtime ? formatRuntimeClassification(runtime.classification, (k) => t(k)) : t("common.unavailable"));
  const ompStatus = runtimeStatusLabel(runtime, t);
  const { profile } = useOperatorProfile();
  useLayoutEffect(() => {
    if (!chrome.ompMenuOpen || !ompBtnRef.current) return;
    const place = () => {
      const rect = ompBtnRef.current?.getBoundingClientRect();
      const menu = ompMenuRef.current;
      if (!rect) return;
      const pad = 8;
      const next: { left: number; bottom?: number; top?: number } = {
        left: rect.left,
        bottom: window.innerHeight - rect.top + 6,
      };
      if (menu) {
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        if (next.left + width > window.innerWidth - pad) {
          next.left = Math.max(pad, window.innerWidth - width - pad);
        }
        if (next.left < pad) next.left = pad;
        const top = window.innerHeight - (next.bottom ?? 0) - height;
        if (top < pad) {
          next.top = pad;
          delete next.bottom;
        }
      }
      setOmpMenuPos(next);
    };
    place();
    const frame = window.requestAnimationFrame(place);
    window.addEventListener("resize", place);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
    };
  }, [chrome.ompMenuOpen]);
  useEffect(() => {
    if (!chrome.ompMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ompBtnRef.current?.contains(target) || ompMenuRef.current?.contains(target)) return;
      chrome.onToggleOmpMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") chrome.onToggleOmpMenu();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [chrome.ompMenuOpen, chrome.onToggleOmpMenu]);
  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    pinDrawer();
    // A closed portal needs no live geometry. Revealing its hidden tabs inside
    // the sidebar observer would resize them during the same notification.
    if (!chrome.skillsOpen) return;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(pinDrawer);
    observer?.observe(sidebar);
    /* 底栏的高度是动画出来的：盯住它，抽屉下边界才能逐帧跟着收放。 */
    if (footerRef.current !== null) observer?.observe(footerRef.current);
    window.addEventListener("resize", pinDrawer);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", pinDrawer);
    };
  }, [pinDrawer, chrome.skillsOpen, chrome.collapsed, chrome.sidebarWidth, railCollapsed, route, footerRef]);
  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dock?.preferences.locked) return;
    if (chrome.collapsed) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const handle = event.currentTarget;
    const sidebar = handle.closest(".sidebar");
    const startX = event.clientX;
    const startWidth = sidebar instanceof HTMLElement ? sidebar.getBoundingClientRect().width : chrome.sidebarWidth;
    const root = handle.closest<HTMLElement>(".conversation-workspace, .adaptive-workbench") ?? document.documentElement;
    const maxWidth = root.dataset.layoutOverlay === "sidebar" ? Math.min(400, root.clientWidth - 24) : Math.min(400, Math.max(200, root.clientWidth - 560));
    beforeConversationLayoutChange();
    document.body.classList.add("is-resizing");
    document.body.style.cursor = "col-resize";
    let latest = startWidth;
    const apply = (width: number) => {
      latest = width;
      root.style.setProperty("--sidebar-w", `${width}px`);
      handle.setAttribute("aria-valuenow", String(Math.round(width)));
    };
    const finish = () => {
      document.body.classList.remove("is-resizing");
      document.body.style.cursor = "";
    };
    beginPointerDrag(event, {
      resize: true,
      onMove: point => { apply(Math.min(maxWidth, Math.max(Math.min(200, maxWidth), startWidth + point.x - startX))); },
      onDrop: () => { finish(); chrome.onResizeSidebar(latest); },
      onCancel: () => { apply(startWidth); finish(); },
    });
  };
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = event.currentTarget.closest(".sidebar")?.getBoundingClientRect().width ?? chrome.sidebarWidth;
    const step = event.shiftKey ? 32 : 16;
    const value = event.key === "ArrowRight" ? current + step : event.key === "ArrowLeft" ? current - step : event.key === "Home" ? 200 : event.key === "End" ? 400 : undefined;
    if (value === undefined) return;
    event.preventDefault();
    beforeConversationLayoutChange();
    chrome.onResizeSidebar(panelSize(value, SIDEBAR_LIMITS));
  };
  const onSplitPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dock?.preferences.locked) return;
    if (!hasDockCards || !leftCardsExpanded) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const handle = event.currentTarget;
    const sidebar = handle.closest(".sidebar");
    if (!(sidebar instanceof HTMLElement)) return;
    const projects = sidebar.querySelector("#sbProjects");
    const files = sidebar.querySelector(".dock-left-cards");
    if (!(projects instanceof HTMLElement) || !(files instanceof HTMLElement)) return;
    const top = projects.getBoundingClientRect().top;
    const span = files.getBoundingClientRect().bottom - top;
    if (span <= 0) return;
    handle.classList.add("dragging");
    sidebar.classList.add("sb-splitting");
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.classList.add("is-resizing");
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    let latest = chrome.splitRatio;
    const apply = (ratio: number) => {
      latest = ratio;
      projects.style.flex = `1 1 ${(ratio * 100).toFixed(3)}%`;
      files.style.flex = `1 1 ${((1 - ratio) * 100).toFixed(3)}%`;
      handle.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    };
    const finish = () => {
      handle.classList.remove("dragging");
      sidebar.classList.remove("sb-splitting");
      document.body.classList.remove("is-resizing");
      projects.style.flex = "";
      files.style.flex = "";
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
    beginPointerDrag(event, {
      resize: true,
      onMove: point => { apply(Math.min(0.85, Math.max(0.15, (point.y - top) / span))); },
      onDrop: () => { finish(); chrome.onResizeSplit(latest); },
      onCancel: () => { apply(chrome.splitRatio); finish(); },
    });
  };
  const projectShare = chrome.splitRatio * 100;
  const fileShare = 100 - projectShare;
  /** An empty fork is a draft bound to its new session, so it nests like any other fork. */
  return (
    <aside ref={sidebarRef} className={`sidebar${chrome.collapsed ? " collapsed" : ""}${leftCardsExpanded ? "" : " explorer-collapsed"}`} id="sidebar" inert={chrome.collapsed} aria-label={zh ? "工作台侧栏" : "Workbench sidebar"}>
      <div className="sidebar-resizer" id="sbResizer" role="separator" aria-orientation="vertical" aria-label={t("shell.adjustPanelWidth")} aria-valuemin={200} aria-valuemax={400} aria-valuenow={chrome.sidebarWidth} tabIndex={0} onPointerDown={onResizePointerDown} onKeyDown={onResizeKeyDown} onDoubleClick={() => chrome.onResizeSidebar(272)} />
      <div className="sb-top">
        <AppMenu
          chrome={chrome}
          onRoute={onRoute}
        />
        <button className="sb-brand" data-tip={t("nav.home")} onClick={() => onRoute("home")}>
          <AppIcon className="logo" size={22} />
          <span className="name">OMP Studio</span>
        </button>
        <button
          className="icon-btn"
          data-tip={t("nav.search")}
          data-cmdk-anchor=""
          aria-label={t("nav.search")}
          aria-haspopup="dialog"
          aria-expanded={chrome.paletteOpen}
          {...(chrome.paletteOpen ? { "aria-controls": "cmdkList" } : {})}
          onClick={chrome.onOpenPalette}
        >
          <Icon name="search" />
        </button>
      </div>
      <div className="sb-actions">
        <button className="action-row new-convo-btn" aria-label={t("nav.newChat")} onClick={() => chrome.onStartNewChat()}>
          <Icon name="plus" variant="bold" />
          <span className="lbl">{t("nav.newChat")}</span>
        </button>
        <button className="action-row skills-btn" aria-label={t("skills.sidebarAction")} aria-expanded={chrome.skillsOpen} aria-controls="skillsDrawer" onClick={chrome.onToggleSkills}>
          <Icon name="layers" />
          <span className="lbl">{t("skills.sidebarAction")}</span>
          <span className="meta"><span className="count">{chrome.skillsEnabledCount}</span><Icon name="chevron-r" extra="sm chev" /></span>
        </button>
      </div>
      <div className="sb-section" id="sbProjects" style={{ ["--sb-proj-basis" as string]: hasDockCards && leftCardsExpanded ? `${projectShare.toFixed(3)}%` : "100%" }}>
        {directory && <ConversationDirectory key={preview ? "preview" : "real"} directory={directory} actions={actions} />}
      </div>
      <div
        className="sb-divider"
        hidden={!hasDockCards || !leftCardsExpanded}
        id="sbDivider"
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={t("shell.adjustBottomPanelHeight")}
        aria-valuemin={15}
        aria-valuemax={85}
        aria-valuenow={Math.round(projectShare)}
        onPointerDown={onSplitPointerDown}
        onDoubleClick={() => chrome.onResizeSplit(0.5)}
        onKeyDown={(event) => {
          if (!hasDockCards || !leftCardsExpanded) return;
          const step = event.shiftKey ? 0.15 : 0.05;
          if (event.key === "ArrowUp") { event.preventDefault(); chrome.onResizeSplit(Math.max(0.15, chrome.splitRatio - step)); }
          else if (event.key === "ArrowDown") { event.preventDefault(); chrome.onResizeSplit(Math.min(0.85, chrome.splitRatio + step)); }
          else if (event.key === "Home") { event.preventDefault(); chrome.onResizeSplit(0.15); }
          else if (event.key === "End") { event.preventDefault(); chrome.onResizeSplit(0.85); }
        }}
      />
      {dock && <SidebarDockCards shown={hasDockCards} expanded={leftCardsExpanded} share={fileShare} visible={!chrome.collapsed} hosts={dock.hosts} />}
      {renderFilesPanels ? <SidebarFilesPanels chrome={chrome} client={client} active={!chrome.pureChat} /> : null}
      <SkillsDrawer
        open={chrome.skillsOpen && !chrome.collapsed && route === "workbench"}
        drawerRef={skillsDrawerRef}
        skillRequest={skillRequest}
        client={client}
        runtimeSessionId={runtimeSessionId ?? null}
        useConfiguredSkills={!chrome.pureChat && (!chrome.draftSkillSessionId || chrome.draftSkillSessionId !== runtimeSessionId)}
        managedSkillsAvailable={!!managedSkillsAvailable}
        onClose={chrome.onToggleSkills}
        onEnabledCountChange={chrome.onSkillsEnabledCount}
        onOpenHub={(intent) => chrome.onOpenCapabilities(intent?.tab, intent?.name)}
        {...(!chrome.pureChat && { onInsertSkill: chrome.onInsertSkill, onRemoveSkill: chrome.onRemoveComposerSkill })}
        draftSkills={chrome.draftSkills}
        usedSkills={chrome.usedSkills}
      />
      {/* 左栏收起后，环境/用户入口回到侧栏底部（与 rail 里的头像同一个按钮）。 */}
      {/* 左栏收起后，环境/用户入口回到侧栏底部（与 rail 里的头像同一个按钮）。
          这块不自带位移：头像由壳里的幽灵搬运，它只负责把标签从头像右侧展开。
          收起这一帧就得挂上（壳要在同一帧量到落点），展开时多留一拍做折返。 */}
      <SidebarFooter
        railCollapsed={railCollapsed}
        profile={profile}
        update={updateBadge}
        status={ompStatus}
        menuOpen={chrome.ompMenuOpen}
        onToggleMenu={(anchor) => {
          if (ompMenuAnchorRef) ompMenuAnchorRef.current = anchor;
          chrome.onToggleOmpMenu();
        }}
        avatarRef={avatarRef}
        footerRef={footerRef}
      />
      {chrome.ompMenuOpen
        ? createPortal(
            <div
              ref={ompMenuRef}
              className="menu title-menu-popover omp-menu"
              role="menu"
              aria-label={zh ? "OMP 状态与环境" : "OMP status & environment"}
              style={{
                position: "fixed",
                left: ompMenuPos.left,
                ...(ompMenuPos.top !== undefined ? { top: ompMenuPos.top } : { bottom: ompMenuPos.bottom }),
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <button
                type="button"
                className="omp-menu-head omp-menu-profile"
                role="menuitem"
                onClick={() => { chrome.onToggleOmpMenu(); onRoute("home"); }}
              >
                {profile.avatarSrc
                  ? <img className="avatar" src={profile.avatarSrc} alt="" draggable={false} />
                  : <span className="avatar" aria-hidden="true">{avatarInitial(profile.displayName)}</span>}
                <span>
                  <span className="u-name">{profile.displayName}</span>
                  <span className="v">
                    <span style={{ color: ompConnected ? "var(--green)" : "var(--red)" }}>
                      {ompConnected ? t("shell.ready") : formatRuntimeStatusLabel(runtime?.status ?? "unavailable", (k) => t(k))}
                    </span>
                    {` · ${ompVersion} · ${ompMeta}`}
                  </span>
                </span>
              </button>
              {updateBadge && (
                <button type="button" role="menuitem" className="omp-menu-update"
                  data-state={updateBadge.state ?? "available"} data-tip={updateLabel} aria-label={updateLabel}
                  onClick={() => { chrome.onToggleOmpMenu(); onOpenAppUpdateDialog(); }}
                >
                  <span className="omp-menu-update-mark"><Icon name="update" /><NavUpdateMark badge={updateBadge} /></span>
                  <span className="omp-menu-update-label">{updateLabel}</span>
                  <Icon name="chevron-r" extra="sm" />
                </button>
              )}
              {!ompConnected ? (
                <div className="omp-menu-err">
                  <Icon name="alert" extra="sm" />
                  <span>{hostError ?? (zh ? "Runtime 未连接。" : "Runtime disconnected.")}</span>
                </div>
              ) : null}
              <div className="menu-sep" />
              {runtimeCanReconnect(runtime) ? (
                <MenuItem icon="refresh" onClick={() => { setDiagnosticsIntent("reconnect"); chrome.onToggleOmpMenu(); onRoute("diagnostics"); }}>{t("shell.reconnectRuntime")}</MenuItem>
              ) : null}
              {runtimeCanRestart(runtime) ? (
                <MenuItem icon="refresh" onClick={() => { setDiagnosticsIntent("restart"); chrome.onToggleOmpMenu(); onRoute("diagnostics"); }}>{t("shell.restartRuntime")}</MenuItem>
              ) : null}
              <MenuItem icon="pulse" onClick={() => { chrome.onToggleOmpMenu(); onRoute("diagnostics"); }}>{t("shell.openDiagnostics")}</MenuItem>
              <MenuItem
                icon="update"
                onClick={() => {
                  chrome.onToggleOmpMenu();
                  if (updateBadge) {
                    onOpenAppUpdateDialog();
                  } else {
                    setDiagnosticsIntent("check-update");
                    onRoute("diagnostics");
                  }
                }}
                title={updateLabel}
                {...(updateBadge?.version ? { hint: `v${updateBadge.version}` } : {})}
              >
                {t("shell.checkUpdate")}
              </MenuItem>
              <MenuItem icon="server" onClick={() => { chrome.onToggleOmpMenu(); onRoute("model-config"); }}>{t("shell.openModelConfig")}</MenuItem>
              <MenuItem icon="settings" onClick={() => { chrome.onToggleOmpMenu(); onRoute("settings"); }}>{t("shell.openSettings")}</MenuItem>
              <MenuItem icon="package" onClick={() => { chrome.onToggleOmpMenu(); onRoute("capabilities"); }}>{t("shell.openCapabilities")}</MenuItem>
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}

/** File bodies belong to their document Dock, even when the shared sidebar changes owner. */
export function SidebarFilesPanels({ chrome, client, active = true }: { chrome: ShellChrome; client: StudioClient; active?: boolean }) {
  // When the conversation turns into a chat the Explorer folds away. Keep the
  // panels showing the project they had for the length of that fold, so the
  // sidebar can still copy what was on screen when its own chrome catches up.
  const held = useRef(chrome);
  if (active) held.current = chrome;
  const phase = useRegionPresence(active, MOTION_MS.fast);
  if (!active && phase !== "leave") return null;
  return (
    <PanelInstances base="files">{(id, visibility) => (
      <SidebarFilesPanelBody id={id} visible={visibility.visible} chrome={held.current} client={client} />
    )}</PanelInstances>
  );
}

/** Mounted lazily inside DockPanel so inactive or unopened conversations skip git polling and focus listeners. */
function SidebarFilesPanelBody({ id, visible, chrome, client }: { id: PanelId; visible: boolean; chrome: ShellChrome; client: StudioClient }) {
  const { window } = useConversationDom();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const [fileSearch, setFileSearch] = useState("");
  const [fileRefreshToken, setFileRefreshToken] = useState(0);
  const [previewFileMessage, setPreviewFileMessage] = useState<string | undefined>(undefined);
  const [newEntryKind, setNewEntryKind] = useState<WorkspaceCreationKind | null>(null);
  const [newEntryPath, setNewEntryPath] = useState("");
  const [selectedDirectoryPath, setSelectedDirectoryPath] = useState<string | undefined>(undefined);
  const [newEntryParentPath, setNewEntryParentPath] = useState<string | undefined>(undefined);
  const [newEntryBusy, setNewEntryBusy] = useState(false);
  const [newEntryError, setNewEntryError] = useState<string | undefined>(undefined);
  const newEntryInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setSelectedDirectoryPath(undefined);
    setNewEntryParentPath(undefined);
    setNewEntryKind(null);
    setNewEntryPath("");
    setNewEntryError(undefined);
  }, [chrome.selectedProject?.id]);
  const beginWorkspaceEntry = (kind: WorkspaceCreationKind) => {
    if (!chrome.selectedProject || newEntryBusy) return;
    setNewEntryKind(kind);
    setNewEntryPath("");
    setNewEntryParentPath(selectedDirectoryPath);
    setFileSearch("");
    setNewEntryError(undefined);
  };
  const cancelWorkspaceEntry = () => {
    if (newEntryBusy) return;
    setNewEntryKind(null);
    setNewEntryPath("");
    setNewEntryParentPath(undefined);
    setNewEntryError(undefined);
  };
  const handleFileTreeSelection = useCallback((node: WorkspaceFileNode | undefined) => {
    setSelectedDirectoryPath(node?.type === "dir" ? node.path : undefined);
  }, []);
  const createWorkspaceEntry = async (event: ReactFormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!chrome.selectedProject || newEntryKind === null || newEntryBusy) return;
    const name = newEntryPath.trim();
    if (!name) {
      setNewEntryError(t("shell.enterName"));
      newEntryInputRef.current?.focus();
      return;
    }
    if (name === "." || name === ".." || /[\\/]/.test(name)) {
      setNewEntryError(t("shell.singleFileError"));
      newEntryInputRef.current?.focus();
      return;
    }
    const kind = newEntryKind;
    const commandName = kind === "file" ? "workspace.file.create" : "workspace.directory.create";
    const path = newEntryParentPath ? `${newEntryParentPath}/${name}` : name;
    setNewEntryBusy(true);
    setNewEntryError(undefined);
    if (preview) {
      if (marks) setPreviewFileMessage(`${t("common.demo")}: ${kind === "file" ? t("shell.newFile") : t("shell.newFolder")} ${path}`);
      setNewEntryBusy(false);
      setNewEntryKind(null);
      setNewEntryPath("");
      setNewEntryParentPath(undefined);
      return;
    }
    try {
      const handle = await client.command(commandName, { workspaceId: chrome.selectedProject.id as WorkspaceId, path });
      await waitReceipt(client, handle.requestId);
      setFileRefreshToken((value) => value + 1);
      setNewEntryKind(null);
      setNewEntryPath("");
      setNewEntryParentPath(undefined);
    } catch (error) {
      setNewEntryError(hostErrorMessage(error, `${t("common.create")} ${kind === "file" ? t("shell.newFile") : t("shell.newFolder")} ${t("common.failed")}`));
    } finally {
      setNewEntryBusy(false);
    }
  };
  // Explorer git 徽章：真实模式读取选中项目的仓库状态；预览模式的徽章来自 fixtures，不查 Host。
  const gitWorkspaceId = preview || !chrome.selectedProject ? undefined : (chrome.selectedProject.id as WorkspaceId);
  const { repository: gitRepository, refresh: refreshGitRepository } = useGitRepository(client, gitWorkspaceId);
  const gitStatusLookup = useMemo(() => buildGitStatusLookup(gitRepository?.changes ?? [], gitRepository?.workspacePrefix), [gitRepository]);
  // Conversation-owned tool activity is published by the target-scoped store.
  // Until the workbench target is mounted, the explorer has no live activity.
  const fileActivity = EMPTY_EXPLORER_FILE_ACTIVITY;
  const gitTokenFirstRun = useRef(false);
  useEffect(() => {
    if (!gitTokenFirstRun.current) { gitTokenFirstRun.current = true; return; }
    if (gitWorkspaceId === undefined) return;
    void refreshGitRepository();
  }, [fileRefreshToken, gitWorkspaceId, refreshGitRepository]);
  useEffect(() => {
    if (gitWorkspaceId === undefined || !visible) return;
    // 外部（终端/OMP Runtime）改文件不会推事件；窗口重新聚焦时兜底刷新，至少间隔 5s。
    let last = Date.now();
    const onFocus = () => {
      if (Date.now() - last < 5000) return;
      last = Date.now();
      void refreshGitRepository();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [gitWorkspaceId, visible, refreshGitRepository]);
  const suffix = id === "files" ? "" : `-${id.slice(id.indexOf("@") + 1)}`;
  return (
    <section className="dock-files-content" id={`sbFiles${suffix}`} aria-labelledby={`sbFilesTitle${suffix}`}>
      <div className="sb-section-head">
        <h2 id={`sbFilesTitle${suffix}`} className="dock-files-title">{t("shell.workspace")}</h2>
        <DockToolbar id={id}><div className="sb-head-actions">
          <button className={`icon-btn${newEntryKind === "file" ? " active" : ""}`} data-tip={t("shell.newFile")} aria-label={t("shell.newFile")} aria-pressed={newEntryKind === "file"} disabled={!chrome.selectedProject || newEntryBusy} onClick={() => beginWorkspaceEntry("file")}><Icon name="plus" extra="sm" /></button>
          <button className={`icon-btn${newEntryKind === "directory" ? " active" : ""}`} data-tip={t("shell.newFolder")} aria-label={t("shell.newFolder")} aria-pressed={newEntryKind === "directory"} disabled={!chrome.selectedProject || newEntryBusy} onClick={() => beginWorkspaceEntry("directory")}><Icon name="folder" extra="sm" /></button>
          <button className={`icon-btn${fileSearch ? " active" : ""}`} data-tip={t("common.filter")} aria-label={t("shell.filterLoadedFiles")} onClick={() => setFileSearch((value) => value ? "" : " ")}><Icon name="search" extra="sm" /></button>
          <button className="icon-btn" data-tip={t("common.refresh")} aria-label={t("shell.refreshFileTree")} disabled={!chrome.selectedProject} onClick={() => {
            if (!preview) { setFileRefreshToken((value) => value + 1); return; }
            if (marks) setPreviewFileMessage(`${t("common.demo")}: ${t("shell.refreshFileTree")}`);
          }}><Icon name="refresh" extra="sm" /></button>
        </div></DockToolbar>
      </div>
      {fileSearch ? <div style={{ padding: "4px 10px" }}><input autoFocus={id === "files"} className="input" value={fileSearch.trim()} onChange={(event) => setFileSearch(event.target.value || " ")} placeholder={`${t("shell.filterLoadedFiles")}…`} aria-label={t("shell.filterLoadedFiles")} /></div> : null}
      {preview && previewFileMessage ? <div className="muted tiny" role="status" style={{ padding: "2px 12px 6px" }}>{previewFileMessage}</div> : null}
      <div className="sb-scroll">
        {preview ? (
          <PreviewFileTree
            workspaceId={chrome.previewProjectId ?? "preview-workspace"}
            label={findPreviewProject(chrome.previewProjectId, zh)?.name ?? t("shell.project")}
            search={fileSearch.trim()}
            onContext={(path, kind) => chrome.onAddComposerContext({ kind, path, label: fileLabel(path) })}
            onFileAction={(action, target) => {
              if (action.type !== "copyRelative") return;
              void navigator.clipboard
                .writeText(target.path)
                .then(() => setPreviewFileMessage(zh ? "已复制相对路径" : "Copied relative path"))
                .catch(() => setPreviewFileMessage(zh ? "复制相对路径失败" : "Failed to copy relative path"));
            }}
          />
        ) : chrome.selectedProject ? (
          <RealFileTree
            key={chrome.selectedProject.id}
            client={client}
            workspaceId={chrome.selectedProject.id as WorkspaceId}
            label={chrome.selectedProject.name}
            refreshToken={fileRefreshToken}
            search={fileSearch.trim()}
            gitStatus={gitStatusLookup}
            fileActivity={fileActivity}
            createKind={newEntryKind}
            createParentPath={newEntryParentPath}
            createName={newEntryPath}
            createBusy={newEntryBusy}
            createError={newEntryError}
            createInputRef={newEntryInputRef}
            onCreateNameChange={(value) => { setNewEntryPath(value); setNewEntryError(undefined); }}
            onCreateSubmit={(event) => void createWorkspaceEntry(event)}
            onCreateCancel={cancelWorkspaceEntry}
            onSelectionChange={handleFileTreeSelection}
            onAddContext={(path, kind) => chrome.onAddComposerContext({ kind, path, label: fileLabel(path) })}
            fileOpeners={chrome.fileOpeners}
            fileShellUnavailable={chrome.fileShellUnavailable}
            onFileAction={(action, target) => {
              const projectWorkspaceId = chrome.selectedProject?.id;
              if (projectWorkspaceId === undefined) return;
              chrome.onFileShellAction(String(projectWorkspaceId), action, target);
            }}
          />
        ) : (
          <div className="empty">{t("conversation.noProjectSelected")}</div>
        )}
      </div>
    </section>
  );
}
