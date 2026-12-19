import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { CopySessionMenuItem } from "../../composer/SessionReferences";
import { useI18n } from "../../i18n";
import type { IconName } from "../../icons";
import { MenuItem } from "../../menus";
import { fileManagerName } from "../../platformCopy";
import type { ForkTreeMemory } from "../forkTree";
import type { ActionRow, DirectoryActions, DirectoryEvents, MenuAnchor, RowAction } from "./view";

interface Props {
  anchor: MenuAnchor;
  anchorStart: number;
  row: ActionRow;
  memory: ForkTreeMemory;
  events: DirectoryEvents;
  actions: DirectoryActions;
  marks: boolean;
  close(): void;
}

/** Mounted once for the open menu. Only the trigger lives in the virtual row. */
export function DirectoryRowMenu({ anchor, anchorStart, row, memory, events, actions, marks, close }: Props) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const { trigger, point } = anchor;
  const owner = trigger.ownerDocument;
  const window = owner.defaultView!;
  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const place = () => {
      const bounds = trigger.getBoundingClientRect();
      const width = menu.offsetWidth, height = menu.offsetHeight;
      const pad = 8;
      const left = point?.x ?? bounds.right - width;
      const top = point?.y ?? (bounds.bottom + 4 + height > window.innerHeight - pad
        ? bounds.top - height - 4 : bounds.bottom + 4);
      menu.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - width - pad))}px`;
      menu.style.top = `${Math.max(pad, Math.min(top, window.innerHeight - height - pad))}px`;
    };
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !trigger.contains(target)) close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
      (trigger.matches("button") ? trigger : trigger.querySelector<HTMLElement>(".thread, .t-path, .project-head"))?.focus({ preventScroll: true });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [trigger, point, window, close, row, anchorStart, t]);
  useLayoutEffect(() => {
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:enabled')?.focus({ preventScroll: true });
  }, [anchor]);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Tab") { close(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...menuRef.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:enabled')];
    const at = items.indexOf(owner.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const preview = row.capabilities.source === "preview";
  const offline = row.capabilities.connection !== "connected";
  const offlineReason = offline ? t("sidebar.requiresConnection") : undefined;
  const previewReason = preview ? t(marks ? "common.unavailableInPreview" : "common.unavailable") : undefined;
  const unsupported = t("sidebar.unsupported");
  const reason = (id: string) => {
    const capability = row.capabilities.manifest?.capabilities.find(cap => cap.id === id);
    return offlineReason ?? previewReason ?? (capability?.grade === "unavailable" ? unsupported : undefined);
  };
  const run = (action: RowAction) => { close(); events.invoke(action, row); };
  const item = (action: RowAction, icon: IconName, label: string, disabled?: string, danger = false) =>
    <MenuItem icon={icon} disabled={!!disabled} title={disabled} danger={danger} onClick={() => run(action)}>{label}</MenuItem>;
  const sep = <div className="menu-sep" />;
  function content() {
    if (row.kind === "project-head") {
      const remote = row.targetId !== null;
      const ssh = remote && row.project.targetKind !== "wsl";
      const blocked = previewReason ?? offlineReason ?? (row.project.unavailable ? t("sidebar.projectUnavailable") : undefined);
      const files = blocked ?? (ssh ? t("sidebar.remoteFilesUnavailable") : actions.desktopReason
        ?? (!row.capabilities.localFiles ? unsupported : undefined));
      return <>
        <div className="menu-label">{row.workspaceName}</div>
        {!preview && (!row.current || offline) && item("open", "folder-open", t(offline ? "shell.connectAndOpenProject" : "shell.openRemoteProject"))}
        {item("newChat", "plus", t("shell.newChatInProject"), offlineReason ?? (row.project.unavailable ? t("sidebar.projectUnavailable") : undefined))}
        {sep}
        {item("openEditor", "external", t("shell.openInEditor"), files)}
        {item("terminal", "terminal", t("shell.openInTerminal"), blocked ?? (row.capabilities.surface?.terminalAttach === false ? unsupported : undefined))}
        {item("reveal", "folder-open", t("shell.openInExplorer", { fileManager: fileManagerName(t) }), files)}
        {sep}
        <MenuItem icon={row.expanded ? "chevron-u" : "chevron-d"} onClick={() => { close(); events.toggle(row); }}>
          {t(row.expanded ? "common.collapse" : "common.expand")}
        </MenuItem>
        {!remote && item("move", "folder", t("sidebar.moveProject"), blocked)}
        {remote ? item("forget", "trash", t("shell.removeRemoteBookmark"), previewReason, true)
          : item("remove", "trash", t("shell.removeProject"), previewReason ?? offlineReason, true)}
      </>;
    }
    if (row.kind === "path") {
      const blocked = row.running && !row.branch.isActive ? t("conversationTree.busy") : undefined;
      return <>
        {item("switch", "history", t(row.branch.isActive ? "sidebar.openPath" : "sidebar.switchPath"), offlineReason ?? blocked)}
        {item("compare", "columns", t("r195.branch.compare"), offlineReason)}
        {item("rewind", "rewind", t("r195.branch.rewindHere"), offlineReason ?? (row.branch.isActive ? t("r195.branch.isLeaf") : undefined))}
        {item("fork", "fork", t("sidebar.forkPath"), offlineReason)}
      </>;
    }
    const { source, foldKey, forks, folded, title, sessionId, workspaceId, workspaceName, threadId, targetId } = row;
    const sourceTitle = Array.from(source?.title ?? "");
    const sourceName = sourceTitle.length > 16 ? `${sourceTitle.slice(0, 15).join("").trimEnd()}…` : sourceTitle.join("");
    const tree = foldKey && (source || forks > 0) ? <>
      {!row.pathsExpanded && !folded && row.localBranchCount > 0 && <MenuItem icon="history" onClick={() => {
        close();
        memory.toggleFolded(foldKey, true);
      }}>{t("sidebar.showPaths", { count: row.localBranchCount })}</MenuItem>}
      {forks > 0 && <MenuItem icon={folded ? "chevron-d" : "chevron-u"} onClick={() => { close(); events.fold(row); }}>
        {folded ? t("sidebar.showForks", { count: forks }) : t("sidebar.hideForks")}
      </MenuItem>}
      {source && <MenuItem icon={source.attached ? "arrow-l" : "arrow-r"} onClick={() => {
        close();
        if (source.attached) memory.detach(foldKey);
        else memory.reattach(foldKey, source.path);
      }}>{t(source.attached ? "sidebar.moveOutOfFork" : "sidebar.moveBackToFork", { title: sourceName })}</MenuItem>}
      {sep}
    </> : null;
    if (row.lifecycle === "Draft") return <>{tree}{item("discard", "trash", t("sidebar.discardDraft"), offlineReason, true)}</>;
    const busy = row.compacting ? t("common.loading") : undefined;
    const unavailable = !sessionId ? t("common.unavailable") : undefined;
    const chat = workspaceId === CHAT_WORKSPACE_ID;
    return <>
      {item("rename", "pencil", t("conversation.renameThread"), preview && chat ? undefined : unavailable ?? reason("session.history.rename"))}
      {!preview && item("pin", "pin", t(row.pinned ? "sidebar.unpin" : "sidebar.pin"), unavailable ?? reason("session.history.pin"))}
      {chat ? item("continue", "fork", t("pureChat.continue"), unavailable ?? offlineReason) : <>
        {item("fork", "fork", t("shell.forkThread"), preview && row.active ? undefined : unavailable ?? busy ?? reason("session.fork"))}
        {item("handoff", "handoff", t("shell.handoffThread"), unavailable ?? busy ?? reason("session.handoff"))}
        {sep}
        {item("compact", "compact", t("shell.compactThread"), unavailable ?? busy
          ?? (row.active && actions.compactPending ? t("common.loading") : reason("operator.invoke")))}
        {item("export", "export", t("shell.exportThread"), unavailable ?? reason("operator.invoke") ?? (row.running ? t("common.loading") : undefined))}
        {sep}
        {item("history", "history", t("nav.history"), offlineReason)}
      </>}
      <CopySessionMenuItem identity={sessionId ? { sessionId, source: { targetId, workspaceId, workspaceName, title,
        ...(preview ? { previewThreadId: threadId } : { historyId: row.historyId, threadId, archived: row.archived }) } } : undefined}
        onClose={close} />
      {sep}{tree}
      {item("archive", "archive", t("history.archiveSession"), offlineReason ?? (!threadId ? unavailable : undefined))}
      {item("delete", "trash", t("history.deleteSession"), offlineReason ?? (!threadId ? unavailable : undefined), true)}
    </>;
  }
  return createPortal(<div ref={menuRef} className="menu title-menu-popover thread-row-popover" role="menu"
    onKeyDown={onKey} onContextMenu={event => event.preventDefault()}>{content()}</div>, owner.body);
}
