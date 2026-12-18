import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { useConversationDom } from "../conversationWorkspace/Context";
import { registerRemoteWorkspaceDirectory, useExecutionTarget, useTargetMemory } from "./ExecutionTargets";
import { GatewayNetworkFacts, useGatewayMenu } from "./ModelGateway";
import { previewGatewayProfile } from "../preview/modelGatewayPreview";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SSH_TARGETS, PREVIEW_WSL_DIRECTORY } from "../preview/fixtures";
import { RemoteDirectoryPickerDialog } from "./RemoteDirectoryPickerDialog";
import { RemoteHostLabel, RemoteTargetIcon } from "./RemoteHostLabel";
import { remoteConnectionPending, remoteStatusLabel } from "./remoteStatus";
import { remoteBadgeTooltip, type RemoteHostBadgeInfo } from "./remoteHostBadge";

export interface RemoteHostPillProps {
  readonly badge: RemoteHostBadgeInfo;
  readonly size?: "default" | "compact";
  /** When true, clicking the pill opens the anchored connection control popover. */
  readonly interactive?: boolean;
  /** Optional click hook when interactive popover opens (e.g. to close sibling menus). */
  readonly onOpenPopover?: () => void;
  readonly className?: string;
}

export function RemoteHostPill({ interactive, ...props }: RemoteHostPillProps) {
  return interactive
    ? <RemoteHostControl key={props.badge.targetId} {...props} />
    : <RemoteHostLabel {...props} />;
}

function RemoteHostControl({ badge, size, onOpenPopover, className }: Omit<RemoteHostPillProps, "interactive">) {
  const { document, window } = useConversationDom();
  const { resolvedLanguage, t } = useI18n();
  const gateway = useGatewayMenu();
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const { preview, marks } = usePreviewMode();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [demoConnection, setDemoConnection] = useState<{ id: string; connected: boolean }>();
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [previewDirectory, setPreviewDirectory] = useTargetMemory<string | undefined>(`preview-remote-directory:${badge.targetId}`, () => undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  let effectiveBadge = badge;
  if (preview && demoConnection?.id === badge.targetId) {
    const statusText = remoteStatusLabel({ id: badge.targetId, state: demoConnection.connected ? "connected" : "disconnected" }, zh);
    const { detailMessage, networkMessage, ...host } = badge;
    effectiveBadge = { ...host, statusText, tone: demoConnection.connected ? "connected" : "offline", tooltip: remoteBadgeTooltip({ ...host, statusText }) };
  }
  const status = !preview ? target.inventory.statuses.find((item) => item.id === badge.targetId) : undefined;
  const installing = status?.operation === "installing-runtime";
  const pending = preview ? effectiveBadge.tone === "pulsing" : remoteConnectionPending(status);
  const connected = preview ? effectiveBadge.tone === "connected" : status?.state === "connected" && (target.id !== badge.targetId || !target.syncError);
  const isWsl = badge.kind === "wsl";
  const gatewayProfile = preview ? previewGatewayProfile(badge.targetId, badge.name, badge.kind)
    : target.inventory.profiles.find(item => item.id === badge.targetId);
  const directoryPath = preview
    ? previewDirectory ?? (isWsl ? PREVIEW_WSL_DIRECTORY : PREVIEW_SSH_TARGETS.find(item => item.id === badge.targetId)?.lastDirectory)
    : target.inventory.profiles.find(item => item.id === badge.targetId)?.lastDirectory;
  const closeDirectory = () => {
    setDirectoryOpen(false);
    triggerRef.current?.focus();
  };

  const placePopover = useCallback(() => {
    const anchor = triggerRef.current;
    const popover = popoverRef.current;
    if (!anchor || !popover) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 12;
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - popover.offsetWidth - margin));
    const below = rect.bottom + 6;
    const top = below + popover.offsetHeight <= window.innerHeight - margin
      ? below : Math.max(margin, rect.top - popover.offsetHeight - 6);
    setPos({ top, left });
  }, [window]);

  useLayoutEffect(() => {
    if (!open) return;
    placePopover();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(placePopover);
    observer.observe(popoverRef.current!);
    return () => observer.disconnect();
  }, [open, placePopover]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const node = event.target as Node | null;
      if (triggerRef.current?.contains(node) || popoverRef.current?.contains(node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => placePopover();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open, placePopover, window]);

  const runAction = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <RemoteHostLabel
        badge={effectiveBadge}
        size={size}
        className={className}
        buttonRef={triggerRef}
        expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setActionError("");
          if (!open) onOpenPopover?.();
          setOpen((value) => !value);
        }}
      />
      {open ? createPortal(
        <div
          ref={popoverRef}
          className="rhp-popover"
          role="dialog"
          aria-label={zh ? `${effectiveBadge.name} 连接状态` : `${effectiveBadge.name} connection status`}
          style={{ top: pos.top, left: pos.left }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="rhp-pop-head">
            <span className={`rhp-pop-icon ${isWsl ? "is-wsl" : "is-ssh"}`} aria-hidden="true">
              <RemoteTargetIcon icon={effectiveBadge.icon} size="md" />
            </span>
            <div className="rhp-pop-title">
              <strong>{effectiveBadge.name}</strong>
              <code>{effectiveBadge.targetLabel}</code>
            </div>
            <span className={`rhp-pop-status is-${effectiveBadge.tone}`}>
              <span className="rhp-dot" aria-hidden="true" />
              {effectiveBadge.statusText}
            </span>
          </div>

          <dl className="rhp-pop-meta">
            <dt>{zh ? "类型" : "Type"}</dt>
            <dd>{isWsl ? "WSL" : "SSH"}{preview && marks ? (zh ? " · 演示" : " · Demo") : ""}</dd>
            {effectiveBadge.platformLabel ? (
              <>
                <dt>{zh ? "环境" : "System"}</dt>
                <dd>{effectiveBadge.platformLabel}</dd>
              </>
            ) : null}
            {gatewayProfile && <GatewayNetworkFacts profile={gatewayProfile} status={status} />}
          </dl>

          {effectiveBadge.detailMessage && effectiveBadge.tone !== "connected" ? (
            <p className={`rhp-pop-note${effectiveBadge.tone === "offline" ? " is-error" : ""}`}>
              {effectiveBadge.detailMessage}
            </p>
          ) : null}

          {actionError ? (
            <p className="rhp-pop-note is-error" role="alert">{actionError}</p>
          ) : null}

          <div className="rhp-pop-actions">
            {gatewayProfile && !pending && <button className="rhp-pop-menu-item" type="button" disabled={busy || installing}
              onClick={() => { setOpen(false); gateway.open(gatewayProfile); }}>
              <Icon name="server" extra="sm" /><span>{t("modelGateway.title")}</span>
            </button>}
            {!connected && !pending && !installing ? (
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() => {
                  if (preview) { setDemoConnection({ id: badge.targetId, connected: true }); setOpen(false); return; }
                  void runAction(async () => {
                    await target.connect(badge.targetId);
                    await target.refresh();
                  });
                }}
              >
                {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" extra="sm" />}
                <span>{target.syncError ? (zh ? "重新同步" : "Resync") : (zh ? "重新连接" : "Reconnect")}</span>
              </button>
            ) : null}

            {pending && !installing ? (
              <button
                type="button"
                className="btn small outline"
                disabled={busy}
                onClick={() => {
                  if (preview) { setDemoConnection({ id: badge.targetId, connected: false }); return; }
                  void runAction(() => target.cancelConnection(badge.targetId));
                }}
              >
                <Icon name="x" extra="sm" />
                <span>{zh ? "取消连接" : "Cancel connection"}</span>
              </button>
            ) : null}

            {connected ? (
              <>
                <button
                  type="button"
                  className="rhp-pop-menu-item"
                  disabled={busy || installing || (!preview && !target.api)}
                  onClick={() => {
                    setOpen(false);
                    setDirectoryOpen(true);
                  }}
                >
                  <Icon name="folder-open" extra="sm" />
                  <span>{isWsl ? (zh ? "选择 WSL 目录" : "Select WSL directory") : (zh ? "选择远端目录" : "Select remote directory")}</span>
                </button>
                <button
                  type="button"
                  className="rhp-pop-menu-item"
                  disabled={busy || installing}
                  onClick={() => {
                    if (preview) { setOpen(false); return; }
                    void runAction(async () => {
                      await target.api?.retryNetwork(badge.targetId);
                      setOpen(false);
                    });
                  }}
                >
                  <Icon name="refresh" extra="sm" />
                  <span>{isWsl ? (zh ? "重新检查 WSL 网络" : "Recheck WSL network") : (zh ? "重新检查远端网络" : "Recheck remote network")}</span>
                </button>
                {!isWsl ? (
                  <button
                    type="button"
                    className="rhp-pop-menu-item"
                    disabled={busy || installing || preview}
                    onClick={() => {
                      if (preview) return;
                      void runAction(async () => {
                        const result = await target.api?.installRuntime(badge.targetId);
                        if (result?.installed) {
                          await target.refresh();
                        }
                        setOpen(false);
                      });
                    }}
                  >
                    <Icon name="arrow-d" extra="sm" />
                    <span>{zh ? "导入签名 Runtime" : "Import signed Runtime"}</span>
                  </button>
                ) : null}
                <div className="menu-sep" />
                <button
                  type="button"
                  className="rhp-pop-menu-item is-danger"
                  disabled={busy || installing}
                  onClick={() => {
                    if (preview) { setDemoConnection({ id: badge.targetId, connected: false }); setOpen(false); return; }
                    void runAction(async () => {
                      await target.api?.disconnect(badge.targetId);
                      await target.refresh();
                      setOpen(false);
                    });
                  }}
                >
                  <Icon name="x" extra="sm" />
                  <span>{isWsl ? (zh ? "断开 WSL" : "Disconnect WSL") : (zh ? "断开 SSH（不停止任务）" : "Disconnect SSH (keep tasks running)")}</span>
                </button>
              </>
            ) : null}
          </div>
        </div>,
        document.body,
      ) : null}
      {directoryOpen ? <RemoteDirectoryPickerDialog
        open
        targetId={effectiveBadge.targetId}
        kind={effectiveBadge.kind}
        hostName={effectiveBadge.name}
        badge={effectiveBadge}
        initialPath={directoryPath}
        confirmLabel={zh ? "在此目录工作" : "Work in this directory"}
        busy={busy}
        onConfirm={async path => {
          if (preview) {
            setPreviewDirectory(path);
            closeDirectory();
            return;
          }
          setBusy(true);
          try {
            await registerRemoteWorkspaceDirectory(target, badge.targetId, path);
            closeDirectory();
          } finally {
            setBusy(false);
          }
        }}
        onClose={closeDirectory}
      /> : null}
    </>
  );
}
