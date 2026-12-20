import { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { AnnotationButton } from "../annotations/Annotations";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { MenuItem, OpenWithZone, useRowMenuAnchor, type FileMenuAction } from "../menus";
import { fileManagerName } from "../platformCopy";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import type { FileViewerActions } from "./fileActions";

const FILE_LINK_MENU_OPEN_EVENT = "omp:file-link-menu-open";

export interface FileLinkMenuTarget {
  readonly path: string;
  readonly name: string;
  readonly kind: "file" | "directory" | "deferred";
  readonly line?: number;
  readonly endLine?: number;
  readonly system: boolean;
  readonly workspaceId: string | undefined;
  readonly targetId: string | null;
}

export function FileLinkContextMenu({
  point,
  target,
  preview,
  actions,
  onClose,
  onOpenRight,
  onOpenFloat,
  onOpenBrowser,
}: {
  point: { x: number; y: number };
  target: FileLinkMenuTarget;
  preview: boolean;
  actions: FileViewerActions | undefined;
  onClose: () => void;
  onOpenRight: () => void;
  onOpenFloat: () => void;
  onOpenBrowser: () => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const menuId = useId();
  const surface = useSurfaceDocument();
  const win = surfaceWindow(surface);
  const { menuRef, anchor } = useRowMenuAnchor(true, point, win);
  const { inventory } = useExecutionTarget();

  useEffect(() => {
    win.dispatchEvent(new CustomEvent(FILE_LINK_MENU_OPEN_EVENT, { detail: { id: menuId } }));
    const onOtherOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (detail?.id !== menuId) onClose();
    };
    const onPointer = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    win.addEventListener(FILE_LINK_MENU_OPEN_EVENT, onOtherOpen);
    win.addEventListener("mousedown", onPointer, true);
    win.addEventListener("contextmenu", onPointer, true);
    win.addEventListener("keydown", onKey);
    win.addEventListener("blur", onClose);
    return () => {
      win.removeEventListener(FILE_LINK_MENU_OPEN_EVENT, onOtherOpen);
      win.removeEventListener("mousedown", onPointer, true);
      win.removeEventListener("contextmenu", onPointer, true);
      win.removeEventListener("keydown", onKey);
      win.removeEventListener("blur", onClose);
    };
  }, [menuId, menuRef, onClose, win]);

  const isDir = target.kind === "directory";
  const wsl = inventory.profiles.some((profile) => profile.id === target.targetId && profile.kind === "wsl");
  const hasChrome = target.system
    ? globalThis.ompStudioChrome?.systemFileOpen !== undefined
    : globalThis.ompStudioChrome?.openFile !== undefined;
  const desktopReason = preview
    ? (zh ? "预览演示中不可用" : "Unavailable in preview demo")
    : target.targetId && (!wsl || target.system)
      ? (zh ? "远程文件请先下载，再用本机应用打开" : "Download remote files before opening with a local app")
      : !hasChrome || (!target.system && (!actions || !target.workspaceId))
        ? t("shell.fileDesktopOnly")
        : undefined;
  const desktopOnly = desktopReason === undefined ? {} : { disabled: true, title: desktopReason };

  const copyText = (text: string) => {
    void (surface.defaultView?.navigator.clipboard ?? navigator.clipboard)?.writeText(text).catch(() => undefined);
  };

  const runShell = (action: FileMenuAction) => {
    if (desktopReason !== undefined) return;
    if (target.system) {
      const chrome = globalThis.ompStudioChrome;
      if (!chrome) return;
      if (action.type === "openSystem") void chrome.systemFileOpen({ path: target.path }).catch(() => undefined);
      else if (action.type === "openWith") void chrome.systemFileOpenWith({ path: target.path, openerId: action.openerId as "vscode" | "cursor" | "windsurf" | "choose" }).catch(() => undefined);
      else if (action.type === "reveal") void chrome.systemFileReveal({ path: target.path }).catch(() => undefined);
      return;
    }
    if (!actions || !target.workspaceId) return;
    actions.runShell(
      target.workspaceId,
      action,
      { path: target.path, name: target.name, kind: isDir ? "dir" : "file" },
      target.targetId,
    );
  };

  const canRevealInTree = !target.system && Boolean(target.workspaceId) && actions?.revealInExplorer !== undefined;

  return createPortal(
    <div
      ref={menuRef}
      className="menu title-menu-popover explorer-file-popover file-link-context-menu"
      role="menu"
      style={{ top: anchor.top, left: anchor.left }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {isDir ? (
        <MenuItem
          icon="drive"
          onClick={() => {
            onClose();
            onOpenBrowser();
          }}
        >
          {t("shell.fileOpenInBrowser")}
        </MenuItem>
      ) : (
        <>
          <MenuItem
            icon="panel"
            onClick={() => {
              onClose();
              onOpenRight();
            }}
          >
            {t("shell.fileOpenInRightSidebar")}
          </MenuItem>
          <MenuItem
            icon="expand"
            onClick={() => {
              onClose();
              onOpenFloat();
            }}
          >
            {t("shell.fileOpenInFloat")}
          </MenuItem>
          <MenuItem
            icon="external"
            {...desktopOnly}
            onClick={() => {
              onClose();
              runShell({ type: "openSystem" });
            }}
          >
            {t("shell.fileOpenSystem")}
          </MenuItem>
          <OpenWithZone
            openers={actions?.openers ?? []}
            disabled={desktopReason !== undefined}
            reason={desktopReason}
            onPick={(openerId) => {
              onClose();
              runShell({ type: "openWith", openerId });
            }}
          />
        </>
      )}
      <div className="menu-sep" />
      {canRevealInTree ? (
        <MenuItem
          icon="file-tree"
          onClick={() => {
            onClose();
            actions?.revealInExplorer?.(target.workspaceId!, target.path);
          }}
        >
          {t("shell.fileRevealInTree")}
        </MenuItem>
      ) : null}
      <MenuItem
        icon="folder-open"
        {...desktopOnly}
        onClick={() => {
          onClose();
          runShell({ type: "reveal" });
        }}
      >
        {t("shell.fileRevealInExplorer", { fileManager: fileManagerName(t) })}
      </MenuItem>
      {!target.system ? (
        <MenuItem
          icon="copy"
          onClick={() => {
            onClose();
            if (actions && target.workspaceId && !preview) {
              actions.runShell(target.workspaceId, { type: "copyRelative" }, { path: target.path, name: target.name, kind: isDir ? "dir" : "file" }, target.targetId);
            } else {
              copyText(target.path);
            }
          }}
        >
          {t("shell.copyRelativePath")}
        </MenuItem>
      ) : null}
      <MenuItem
        icon="copy"
        {...(target.system ? {} : desktopOnly)}
        onClick={() => {
          onClose();
          if (target.system) copyText(target.path);
          else runShell({ type: "copyAbsolute" });
        }}
      >
        {t("shell.copyAbsolutePath")}
      </MenuItem>
      <div className="menu-sep" />
      <MenuItem
        icon="at"
        disabled={!actions}
        title={actions ? undefined : (zh ? "此窗口没有关联的对话" : "No conversation linked to this window")}
        onClick={() => {
          onClose();
          void actions?.addContext({
            kind: "location", targetId: target.targetId,
            path: target.path,
            label: target.name,
            ...(target.line !== undefined ? { lines: [target.line, target.endLine ?? target.line] as const } : {}),
          });
        }}
      >
        {t("shell.fileAddToConversation")}
      </MenuItem>
      {!isDir && !target.system ? (
        <AnnotationButton menu source={{ kind: "file", path: target.path }} onActivate={onClose} />
      ) : null}
    </div>,
    surface.body,
  );
}
