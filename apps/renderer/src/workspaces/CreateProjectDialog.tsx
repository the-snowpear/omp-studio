import "./ssh.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceListReadModel } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { MOTION_EASE, MOTION_MS, motionReduced } from "../motion";
import { PLATFORM } from "../platform";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SSH_TARGETS, PREVIEW_WSL_DIRECTORY, PREVIEW_WSL_DISTROS } from "../preview/fixtures";
import { useExecutionTarget } from "./ExecutionTargets";
import { SshSegmented } from "./sshParts";
import { SshConnectionForm, type SshConnectionDraftInput } from "./SshConnectionForm";
import { RemoteDirectoryPickerView } from "./RemoteDirectoryPickerDialog";
import { RemoteTargetIcon } from "./RemoteHostLabel";
import { RemoteHostPill } from "./RemoteHostPill";
import { buildRemoteHostBadge, formatSafeSshTarget, resolveRemoteHostIcon, type RemoteHostIconId } from "./remoteHostBadge";
import { remoteConnectionPending, remoteStatusLabel } from "./remoteStatus";
import type { RemoteConnectionProfile, RemoteConnectionStatus } from "../../../desktop/src/remote/shared";

const MODE_ORDER: readonly CreateProjectSourceMode[] = ["local", "ssh", "wsl"];

export type CreateProjectSourceMode = "local" | "ssh" | "wsl";

export interface CreatedRemoteProjectResult {
  readonly targetId: string;
  readonly targetKind: "ssh" | "wsl";
  readonly workspaceId: string;
  readonly name: string;
  readonly root: string;
  readonly model?: WorkspaceListReadModel;
}

export interface CreateProjectDialogProps {
  readonly open: boolean;
  readonly localBusy?: boolean;
  readonly localError?: string | undefined;
  readonly onClose: () => void;
  readonly onCreateLocal: (projectName: string) => Promise<void> | void;
  readonly onCreatedRemote: (created: CreatedRemoteProjectResult) => Promise<void> | void;
}

function defaultModeForTarget(kind: "local" | "ssh" | "wsl", showWsl: boolean): CreateProjectSourceMode {
  if (kind === "ssh") return "ssh";
  if (kind === "wsl" && showWsl) return "wsl";
  return "local";
}

function basenameOfPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

interface RemoteProjectSelection {
  readonly targetId: string;
  readonly path: string;
}

export function CreateProjectDialog({
  open,
  localBusy = false,
  localError,
  onClose,
  onCreateLocal,
  onCreatedRemote,
}: CreateProjectDialogProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const { preview, marks } = usePreviewMode();
  const showWsl = preview || PLATFORM === "win32" || target.inventory.profiles.some((profile) => profile.kind === "wsl");

  const [mode, setMode] = useState<CreateProjectSourceMode>(() => defaultModeForTarget(target.kind, showWsl));
  const [projectName, setProjectName] = useState("");
  const [sshStep, setSshStep] = useState<"pick" | "new" | "ready">("pick");
  const [wslStep, setWslStep] = useState<"pick" | "ready">("pick");
  const [sshSelection, setSshSelection] = useState<RemoteProjectSelection>();
  const [wslSelection, setWslSelection] = useState<RemoteProjectSelection & { readonly distro: string }>();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [previewProfiles, setPreviewProfiles] = useState<RemoteConnectionProfile[]>(() =>
    PREVIEW_SSH_TARGETS.map((item) => ({
      id: item.id,
      name: item.name,
      host: item.host,
      ...(item.user ? { user: item.user } : {}),
      ...(item.port ? { port: item.port } : {}),
      platform: item.platform,
      lastDirectory: item.lastDirectory,
    })),
  );

  const cancelledRef = useRef(false);
  const wasOpen = useRef(false);
  const modalRef = useRef<HTMLElement>(null);
  const prevRectRef = useRef<{ width: number; height: number } | null>(null);
  const sizeAnimRef = useRef<Animation | null>(null);
  const prevBrowsingRef = useRef(false);
  const [liveMotion, setLiveMotion] = useState(false);
  const [panelDir, setPanelDir] = useState<"fwd" | "back">("fwd");
  const [layerDir, setLayerDir] = useState<"fwd" | "back">("fwd");

  const sshProfiles: readonly RemoteConnectionProfile[] = preview
    ? previewProfiles
    : target.inventory.profiles.filter((profile) => profile.kind !== "wsl");
  const remoteSelection = mode === "ssh" ? sshSelection : mode === "wsl" ? wslSelection : undefined;
  const remotePath = remoteSelection?.path ?? "";
  const activeHostProfile = sshProfiles.find((profile) => profile.id === sshSelection?.targetId);
  const pickerBadge = mode === "ssh" && activeHostProfile
    ? buildRemoteHostBadge(
        activeHostProfile,
        preview
          ? ({ id: activeHostProfile.id, state: "connected", ...(activeHostProfile.platform ? { platform: activeHostProfile.platform } : {}) } satisfies RemoteConnectionStatus)
          : target.inventory.statuses.find((item) => item.id === activeHostProfile.id),
        zh,
        { isPreview: preview },
      )
    : mode === "wsl" && wslSelection
      ? buildRemoteHostBadge(
          { id: wslSelection.targetId, kind: "wsl", distro: wslSelection.distro, name: wslSelection.distro, host: wslSelection.distro, platform: "linux" },
          preview
            ? { id: wslSelection.targetId, state: "connected", platform: "linux" }
            : target.inventory.statuses.find((item) => item.id === wslSelection.targetId),
          zh,
          { isPreview: preview },
        )
      : undefined;

  const isBrowsingDir = Boolean(folderPickerOpen && remoteSelection && pickerBadge);
  const panelKey = mode === "ssh" ? `ssh:${sshStep}` : mode === "wsl" ? `wsl:${wslStep}` : "local";
  const viewKey = isBrowsingDir ? "browse" : panelKey;

  // Reset each opening before paint so the first interaction uses the new draft.
  useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      const initialMode = defaultModeForTarget(target.kind, showWsl);
      setMode(initialMode);
      setProjectName("");
      setSshStep("pick");
      setWslStep("pick");
      setSshSelection(initialMode === "ssh" && target.id ? { targetId: target.id, path: "" } : undefined);
      setWslSelection(undefined);
      setFolderPickerOpen(false);
      setBusy(false);
      setConnectingId(null);
      setError(undefined);
      setLiveMotion(false);
      setPanelDir("fwd");
      setLayerDir("fwd");
      sizeAnimRef.current?.cancel();
      sizeAnimRef.current = null;
      prevRectRef.current = null;
      prevBrowsingRef.current = false;
      if (showWsl) target.refreshWsl();
    }
    wasOpen.current = open;
  }, [open, target.kind, target.id, showWsl, target.refreshWsl]);

  // Interruptible FLIP size morph across tabs, host steps, and Level 1 <-> Level 2 directory browser.
  useLayoutEffect(() => {
    const modal = modalRef.current;
    if (!open) {
      sizeAnimRef.current?.cancel();
      sizeAnimRef.current = null;
      modal?.classList.remove("is-morphing");
      prevRectRef.current = null;
      prevBrowsingRef.current = false;
      return;
    }
    if (!modal) return;
    const visual = sizeAnimRef.current ? modal.getBoundingClientRect() : prevRectRef.current;
    sizeAnimRef.current?.cancel();
    sizeAnimRef.current = null;
    modal.classList.remove("is-morphing");
    const next = modal.getBoundingClientRect();
    const layerSwap = prevBrowsingRef.current !== isBrowsingDir;
    if (
      visual
      && !motionReduced()
      && typeof modal.animate === "function"
      && (Math.abs(visual.width - next.width) > 2 || Math.abs(visual.height - next.height) > 2)
    ) {
      modal.classList.add("is-morphing");
      const anim = modal.animate(
        [
          { width: `${visual.width}px`, height: `${visual.height}px` },
          { width: `${next.width}px`, height: `${next.height}px` },
        ],
        {
          duration: layerSwap ? MOTION_MS.slower : MOTION_MS.slow,
          easing: MOTION_EASE.nav,
        },
      );
      sizeAnimRef.current = anim;
      const done = () => {
        if (sizeAnimRef.current !== anim) return;
        sizeAnimRef.current = null;
        modal.classList.remove("is-morphing");
      };
      anim.onfinish = done;
      anim.oncancel = done;
    }
    prevRectRef.current = { width: next.width, height: next.height };
    prevBrowsingRef.current = isBrowsingDir;
  }, [open, viewKey, isBrowsingDir]);

  // Keep remembered modal size fresh on idle window resizes so the next transition starts accurately.
  useEffect(() => {
    if (!open || typeof ResizeObserver === "undefined") return;
    const modal = modalRef.current;
    if (!modal) return;
    const observer = new ResizeObserver(() => {
      if (sizeAnimRef.current) return;
      const rect = modal.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        prevRectRef.current = { width: rect.width, height: rect.height };
      }
    });
    observer.observe(modal);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open || folderPickerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !localBusy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, folderPickerOpen, busy, localBusy, onClose]);

  if (!open) return null;

  const isBusy = busy || localBusy;
  const remoteUnavailable = !preview && !target.api;
  const wslInventory = preview ? { available: true, distributions: PREVIEW_WSL_DISTROS } : target.wsl;
  const lookingWsl = !preview && PLATFORM === "win32" && Boolean(target.api?.wslDistributions) && !wslInventory;

  const switchMode = (next: CreateProjectSourceMode) => {
    if (next === mode) return;
    setLiveMotion(true);
    setPanelDir(MODE_ORDER.indexOf(next) >= MODE_ORDER.indexOf(mode) ? "fwd" : "back");
    setError(undefined);
    setFolderPickerOpen(false);
    setMode(next);
    if (next === "wsl") target.refreshWsl();
  };

  const stepSsh = (next: "pick" | "new" | "ready", dir: "fwd" | "back") => {
    setLiveMotion(true);
    setPanelDir(dir);
    setSshStep(next);
  };

  const stepWsl = (next: "pick" | "ready", dir: "fwd" | "back") => {
    setLiveMotion(true);
    setPanelDir(dir);
    setWslStep(next);
  };

  const openBrowserLayer = () => {
    setLiveMotion(true);
    setLayerDir("fwd");
    setFolderPickerOpen(true);
  };

  const closeBrowserLayer = () => {
    setLiveMotion(true);
    setLayerDir("back");
    setFolderPickerOpen(false);
  };

  const enterSshHost = async (profile: RemoteConnectionProfile) => {
    if (isBusy) return;
    setError(undefined);
    if (preview) {
      setSshSelection({ targetId: profile.id, path: profile.lastDirectory ?? "/srv/prod-api" });
      stepSsh("ready", "fwd");
      openBrowserLayer();
      return;
    }
    if (!target.api) return;
    cancelledRef.current = false;
    setBusy(true);
    try {
      const currentStatus = target.inventory.statuses.find((item) => item.id === profile.id);
      if (currentStatus?.state !== "connected") {
        setConnectingId(profile.id);
        try {
          await target.connect(profile.id);
        } finally {
          setConnectingId(null);
        }
      }
      if (cancelledRef.current) return;
      await target.refresh();
      setSshSelection({ targetId: profile.id, path: profile.lastDirectory ?? "" });
      stepSsh("ready", "fwd");
      openBrowserLayer();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNewSsh = async (input: SshConnectionDraftInput) => {
    if (isBusy) return;
    setError(undefined);
    if (preview) {
      const created: RemoteConnectionProfile = {
        ...input,
        id: `demo-ssh-${Date.now()}`,
        platform: "linux",
        lastDirectory: "/srv/prod-api",
      };
      setPreviewProfiles((list) => [...list, created]);
      setSshSelection({ targetId: created.id, path: created.lastDirectory ?? "/srv/prod-api" });
      stepSsh("ready", "fwd");
      openBrowserLayer();
      return;
    }
    if (!target.api) return;
    cancelledRef.current = false;
    setBusy(true);
    try {
      const saved = await target.api.save(input);
      await target.refresh();
      setConnectingId(saved.id);
      try {
        await target.connect(saved.id);
      } finally {
        setConnectingId(null);
      }
      if (cancelledRef.current) return;
      await target.refresh();
      setSshSelection({ targetId: saved.id, path: saved.lastDirectory ?? "" });
      stepSsh("ready", "fwd");
      openBrowserLayer();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const enterWslDistro = async (distroName: string) => {
    if (isBusy) return;
    setError(undefined);
    if (preview) {
      setWslSelection({ targetId: `wsl:${distroName}`, distro: distroName, path: PREVIEW_WSL_DIRECTORY });
      stepWsl("ready", "fwd");
      openBrowserLayer();
      return;
    }
    if (!target.api?.ensureWsl) return;
    cancelledRef.current = false;
    setBusy(true);
    try {
      const profile = await target.api.ensureWsl(distroName);
      const currentStatus = target.inventory.statuses.find((item) => item.id === profile.id);
      if (currentStatus?.state !== "connected") {
        setConnectingId(profile.id);
        try {
          await target.connect(profile.id);
        } finally {
          setConnectingId(null);
        }
      }
      if (cancelledRef.current) return;
      await target.refresh();
      setWslSelection({ targetId: profile.id, distro: distroName, path: profile.lastDirectory ?? "" });
      stepWsl("ready", "fwd");
      openBrowserLayer();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitRemoteProject = async () => {
    const trimmedPath = remotePath.trim();
    if (isBusy || mode === "local" || !remoteSelection || !trimmedPath) return;
    const { targetId } = remoteSelection;
    setError(undefined);
    const customName = projectName.trim();
    if (preview) {
      const resolvedName = customName || basenameOfPath(trimmedPath);
      await onCreatedRemote({
        targetId,
        targetKind: mode,
        workspaceId: `preview-remote-${Date.now()}`,
        name: resolvedName,
        root: trimmedPath,
      });
      onClose();
      return;
    }
    if (!target.api) return;
    setBusy(true);
    try {
      const model = await target.api.register(targetId, trimmedPath, customName || undefined);
      const active = model.workspaces.find((workspace) => workspace.active)
        ?? model.workspaces.find((workspace) => workspace.root === trimmedPath);
      if (!active) {
        throw new Error(zh ? "远端目录未能注册为项目，请检查目录路径与权限" : "The remote directory could not be registered as a project. Check the path and permissions.");
      }
      await onCreatedRemote({
        targetId,
        targetKind: mode,
        workspaceId: String(active.workspaceId),
        name: active.name,
        root: active.root ?? trimmedPath,
        model,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const cancelOngoingConnect = () => {
    if (!connectingId) return;
    cancelledRef.current = true;
    void target.cancelConnection(connectingId).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const sourceOptions: { value: CreateProjectSourceMode; label: string; icon: "folder-open" | "server" | "layers" }[] = [
    { value: "local", label: t("shell.createSourceLocal"), icon: "folder-open" },
    { value: "ssh", label: t("shell.createSourceSsh"), icon: "server" },
    ...(showWsl ? [{ value: "wsl" as const, label: "WSL", icon: "layers" as const }] : []),
  ];

  const activeError = mode === "local" ? (localError || error) : error;
  const showFooter = mode === "local" || (mode === "ssh" && sshStep !== "new") || mode === "wsl";
  const nameRemoteIcon: RemoteHostIconId | null = mode === "local"
    ? null
    : mode === "ssh"
      ? (sshStep === "ready" && pickerBadge ? pickerBadge.icon : "server")
      : (wslStep === "ready" && pickerBadge ? pickerBadge.icon : "layers");
  const nameIconKey = nameRemoteIcon ?? "folder-open";
  const nameIconMotionClass = liveMotion ? "create-project-icon-swap" : "";
  const inferredName = remotePath.trim() ? basenameOfPath(remotePath.trim()) : "";
  const namePlaceholder = inferredName && mode !== "local"
    ? (zh ? `${t("shell.projectNamePlaceholder")}（默认：${inferredName}）` : `${t("shell.projectNamePlaceholder")} (default: ${inferredName})`)
    : t("shell.projectNamePlaceholder");

  return (
    <div
      className={`modal-backdrop create-project-backdrop is-upgraded${isBrowsingDir ? " is-browsing-dir" : ""}`}
      role="presentation"
      onMouseDown={() => { if (!isBusy) onClose(); }}
    >
      <section
        ref={modalRef}
        className={`modal create-project-modal is-upgraded${isBrowsingDir ? " is-browsing-dir" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={isBrowsingDir ? "rdpTitle" : "createProjectTitle"}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {isBrowsingDir && remoteSelection && pickerBadge ? (
          <div key="layer-browser" className="create-project-layer is-browser" data-motion-dir={liveMotion ? layerDir : undefined}>
            <RemoteDirectoryPickerView
              active
              targetId={remoteSelection.targetId}
              kind={pickerBadge.kind}
              hostName={pickerBadge.name}
              badge={pickerBadge}
              initialPath={remotePath || undefined}
              confirmLabel={t("shell.rdpSelectFolder")}
              backLabel={t("common.back")}
              onBack={closeBrowserLayer}
              onConfirm={(picked) => {
                if (mode === "ssh" && sshSelection) setSshSelection({ ...sshSelection, path: picked });
                if (mode === "wsl" && wslSelection) setWslSelection({ ...wslSelection, path: picked });
                closeBrowserLayer();
              }}
              onClose={onClose}
            />
          </div>
        ) : (
          <div key="layer-form" className="create-project-layer" data-motion-dir={liveMotion ? layerDir : undefined}>
            <div className="create-project-head">
              <div>
                <span className="create-project-kicker">WORKSPACE</span>
                <h2 id="createProjectTitle">{t("shell.createProject")}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label={t("common.close")}
                disabled={isBusy}
                onClick={onClose}
              >
                <Icon name="x" />
              </button>
            </div>

            <div className="create-project-body">
              <div className="create-project-source-tabs">
                <SshSegmented<CreateProjectSourceMode>
                  label={t("shell.createSourceLabel")}
                  value={mode}
                  disabled={isBusy}
                  options={sourceOptions}
                  onChange={switchMode}
                />
              </div>

              {!(mode === "ssh" && sshStep === "new") ? (
                <label className="create-project-name">
                  <span className="sr-only">{t("shell.projectNamePlaceholder")}</span>
                  <span className="create-project-name-glyph" aria-hidden="true">
                    {nameRemoteIcon
                      ? <RemoteTargetIcon key={nameIconKey} icon={nameRemoteIcon} size="lg" extra={nameIconMotionClass} />
                      : <Icon key={nameIconKey} name="folder-open" extra={nameIconMotionClass} />}
                  </span>
                  <input
                    autoFocus={mode === "local"}
                    value={projectName}
                    placeholder={namePlaceholder}
                    maxLength={80}
                    disabled={isBusy}
                    onChange={(event) => setProjectName(event.target.value)}
                  />
                </label>
              ) : null}

              <div
                key={panelKey}
                className={`create-project-stage${liveMotion ? " is-animated" : ""}`}
                data-motion-dir={panelDir}
              >
                {mode === "local" ? (
                  <>
                    <div className="create-project-label">{t("shell.sourceFolder")}</div>
                    <button
                      type="button"
                      className="create-project-folder"
                      disabled={isBusy}
                      onClick={() => void onCreateLocal(projectName.trim())}
                    >
                      <span className="create-folder-icon">
                        {localBusy ? <span className="spinner" aria-hidden="true" /> : <Icon name="folder-open" />}
                      </span>
                      <span className="create-folder-copy">
                        <b>{localBusy ? t("shell.openingFolderPicker") : t("shell.selectProjectFolder")}</b>
                        <span>{preview && marks ? t("shell.createProjectDemoTip") : t("shell.createProjectFolderTip")}</span>
                      </span>
                      {preview && marks ? <span className="chip purple xs">{t("common.demo")}</span> : <Icon name="chevron-r" extra="sm" />}
                    </button>
                  </>
                ) : null}

                {mode === "ssh" ? (
                  remoteUnavailable ? (
                    <div className="create-project-empty-box">
                      <Icon name="server" />
                      <span>{t("shell.sshRequiresDesktop")}</span>
                    </div>
                  ) : sshStep === "new" ? (
                    <SshConnectionForm
                      inline
                      busy={busy}
                      error={error}
                      previewNote={preview && marks}
                      submitLabel={t("shell.sshConnectAndBrowse")}
                      busyLabel={t("common.connecting")}
                      cancelLabel={t("common.back")}
                      onSubmit={(input) => void handleSaveNewSsh(input)}
                      onCancel={() => { setError(undefined); stepSsh("pick", "back"); }}
                    />
                  ) : sshStep === "ready" && activeHostProfile && pickerBadge ? (
                    <div className="create-project-hosts">
                      <div className="create-project-host-banner">
                        <div className="create-project-host-banner-info">
                          <RemoteHostPill size="compact" badge={pickerBadge} />
                          <code>{formatSafeSshTarget(activeHostProfile)}</code>
                        </div>
                        <button
                          type="button"
                          className="btn small outline"
                          disabled={busy}
                          onClick={() => { setError(undefined); stepSsh("pick", "back"); }}
                        >
                          {t("shell.switchRemoteHost")}
                        </button>
                      </div>
                      <div className="create-project-label">{t("shell.sourceFolder")}</div>
                      <button
                        type="button"
                        className={`create-project-folder${remotePath.trim() ? " selected" : ""}`}
                        disabled={isBusy}
                        onClick={openBrowserLayer}
                      >
                        <span className="create-folder-icon">
                          <Icon name="folder-open" />
                        </span>
                        <span className="create-folder-copy">
                          <b>{remotePath.trim() ? t("shell.rdpChosenFolder") : t("shell.rdpPickRemoteFolder")}</b>
                          <span className={remotePath.trim() ? "mono" : undefined}>
                            {remotePath.trim() || t("shell.rdpPickRemoteFolderTip")}
                          </span>
                        </span>
                        <Icon name="chevron-r" extra="sm" />
                      </button>
                    </div>
                  ) : (
                    <div className="create-project-hosts">
                      <div className="create-project-label">{t("shell.sshSelectHost")}</div>
                      {sshProfiles.length > 0 ? (
                        <div className="create-project-host-list" role="list" aria-label={t("shell.sshSelectHost")}>
                          {sshProfiles.map((profile) => {
                            const status: RemoteConnectionStatus | undefined = preview
                              ? { id: profile.id, state: "connected", ...(profile.platform ? { platform: profile.platform } : {}) }
                              : target.inventory.statuses.find((item) => item.id === profile.id);
                            const locked = !preview && (remoteConnectionPending(status) || Boolean(status?.operation));
                            const badge = buildRemoteHostBadge(profile, status, zh, { isPreview: preview });
                            const isConnectingThis = connectingId === profile.id;
                            return (
                              <button
                                key={profile.id}
                                type="button"
                                role="listitem"
                                className={`create-project-host-card${sshSelection?.targetId === profile.id ? " is-selected" : ""}`}
                                disabled={busy || locked}
                                onClick={() => void enterSshHost(profile)}
                              >
                                <span className="create-folder-icon">
                                  {isConnectingThis ? <span className="spinner" aria-hidden="true" /> : <RemoteTargetIcon icon={badge.icon} size="tile" />}
                                </span>
                                <span className="create-project-host-copy">
                                  <strong>{profile.name}</strong>
                                  <small>{formatSafeSshTarget(profile)}{profile.lastDirectory ? ` · ${profile.lastDirectory}` : ""}</small>
                                </span>
                                <RemoteHostPill badge={badge} size="compact" />
                                <Icon name="chevron-r" extra="sm" />
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="create-project-empty-box">
                          <Icon name="server" />
                          <span>{t("shell.sshNoSavedHosts")}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        className="create-project-add-host-btn"
                        disabled={busy}
                        onClick={() => { setError(undefined); stepSsh("new", "fwd"); }}
                      >
                        <Icon name="plus" extra="sm" />
                        <span>{t("shell.sshAddNewHost")}</span>
                      </button>
                    </div>
                  )
                ) : null}

                {mode === "wsl" ? (
                  remoteUnavailable ? (
                    <div className="create-project-empty-box">
                      <Icon name="layers" />
                      <span>{t("shell.wslRequiresDesktop")}</span>
                    </div>
                  ) : wslStep === "ready" && wslSelection && pickerBadge ? (
                    <div className="create-project-hosts">
                      <div className="create-project-host-banner">
                        <div className="create-project-host-banner-info">
                          <RemoteHostPill size="compact" badge={pickerBadge} />
                          <code>WSL · {wslSelection.distro}</code>
                        </div>
                        <button
                          type="button"
                          className="btn small outline"
                          disabled={busy}
                          onClick={() => { setError(undefined); stepWsl("pick", "back"); }}
                        >
                          {t("shell.switchWslDistro")}
                        </button>
                      </div>
                      <div className="create-project-label">{t("shell.sourceFolder")}</div>
                      <button
                        type="button"
                        className={`create-project-folder${remotePath.trim() ? " selected" : ""}`}
                        disabled={isBusy}
                        onClick={openBrowserLayer}
                      >
                        <span className="create-folder-icon">
                          <Icon name="folder-open" />
                        </span>
                        <span className="create-folder-copy">
                          <b>{remotePath.trim() ? t("shell.rdpChosenFolder") : t("shell.rdpPickWslFolder")}</b>
                          <span className={remotePath.trim() ? "mono" : undefined}>
                            {remotePath.trim() || t("shell.rdpPickWslFolderTip")}
                          </span>
                        </span>
                        <Icon name="chevron-r" extra="sm" />
                      </button>
                    </div>
                  ) : (
                    <div className="create-project-hosts">
                      <div className="create-project-label">{t("shell.wslSelectDistro")}</div>
                      {lookingWsl ? (
                        <div className="create-project-empty-box" role="status">
                          <span className="spinner" aria-hidden="true" />
                          <span>{zh ? "正在查找 WSL 发行版…" : "Looking for WSL distributions…"}</span>
                        </div>
                      ) : wslInventory?.available && wslInventory.distributions.length > 0 ? (
                        <div className="create-project-host-list" role="list" aria-label={t("shell.wslSelectDistro")}>
                          {wslInventory.distributions.map((distro) => {
                            const profile = target.inventory.profiles.find((item) => item.kind === "wsl" && item.distro === distro.name);
                            const status = !preview && profile
                              ? target.inventory.statuses.find((item) => item.id === profile.id)
                              : undefined;
                            const distroIcon = resolveRemoteHostIcon({ kind: "wsl", distro: distro.name });
                            const detail = distro.version === 1
                              ? (zh ? "需要 WSL 2" : "Requires WSL 2")
                              : status && status.state !== "disconnected"
                                ? remoteStatusLabel(status, zh)
                                : distro.running
                                  ? (zh ? "运行中" : "Running")
                                  : (zh ? "已停止" : "Stopped");
                            const isConnectingThis = Boolean(profile && connectingId === profile.id);
                            return (
                              <button
                                key={distro.name}
                                type="button"
                                role="listitem"
                                className={`create-project-host-card${wslSelection?.distro === distro.name ? " is-selected" : ""}`}
                                disabled={busy || distro.version === 1 || (!preview && !target.api?.ensureWsl)}
                                onClick={() => void enterWslDistro(distro.name)}
                              >
                                <span className="create-folder-icon">
                                  {isConnectingThis ? <span className="spinner" aria-hidden="true" /> : <RemoteTargetIcon icon={distroIcon} size="tile" />}
                                </span>
                                <span className="create-project-host-copy">
                                  <strong>{distro.name}</strong>
                                  <small>WSL {distro.version} · {detail}</small>
                                </span>
                                <Icon name="chevron-r" extra="sm" />
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="create-project-empty-box">
                          <Icon name="layers" />
                          <span>{zh ? "未找到可用的 WSL 2 发行版。可在终端运行 wsl --install 安装。" : "No WSL 2 distributions found. Run wsl --install in a terminal to add one."}</span>
                        </div>
                      )}
                    </div>
                  )
                ) : null}
              </div>

              {activeError && !(mode === "ssh" && sshStep === "new") ? (
                <div className="create-project-error" role="alert">
                  <Icon name="alert" extra="sm" />
                  <span>{activeError}</span>
                </div>
              ) : null}
            </div>

            {showFooter ? (
              <div className="create-project-foot">
                {connectingId ? (
                  <button type="button" className="btn outline" onClick={cancelOngoingConnect}>
                    {zh ? "取消连接" : "Cancel connection"}
                  </button>
                ) : (
                  <button type="button" className="btn outline" disabled={isBusy} onClick={onClose}>
                    {t("common.cancel")}
                  </button>
                )}
                {mode === "local" ? (
                  <button
                    key="cta-local"
                    type="button"
                    className={`btn primary${liveMotion ? " create-project-foot-cta" : ""}`}
                    disabled={isBusy}
                    onClick={() => void onCreateLocal(projectName.trim())}
                  >
                    {localBusy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.selectFolderAndCreate")}
                  </button>
                ) : mode === "ssh" && sshStep === "ready" ? (
                  <button
                    key="cta-ssh"
                    type="button"
                    className={`btn primary${liveMotion ? " create-project-foot-cta" : ""}`}
                    disabled={isBusy || !remotePath.trim()}
                    onClick={() => void submitRemoteProject()}
                  >
                    {busy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.createRemoteProject")}
                  </button>
                ) : mode === "wsl" && wslStep === "ready" ? (
                  <button
                    key="cta-wsl"
                    type="button"
                    className={`btn primary${liveMotion ? " create-project-foot-cta" : ""}`}
                    disabled={isBusy || !remotePath.trim()}
                    onClick={() => void submitRemoteProject()}
                  >
                    {busy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.createWslProject")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
