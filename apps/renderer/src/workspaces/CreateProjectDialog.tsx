import "./ssh.css";
import { useEffect, useRef, useState } from "react";
import type { WorkspaceListReadModel } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { PLATFORM } from "../platform";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SSH_TARGETS, PREVIEW_WSL_DIRECTORY, PREVIEW_WSL_DISTROS } from "../preview/fixtures";
import { useExecutionTarget } from "./ExecutionTargets";
import { SshSegmented } from "./sshParts";
import { SshConnectionForm, type SshConnectionDraftInput } from "./SshConnectionForm";
import { RemoteDirectoryPickerView } from "./RemoteDirectoryPickerDialog";
import { RemoteHostPill } from "./RemoteHostPill";
import { buildRemoteHostBadge, formatSafeSshTarget } from "./remoteHostBadge";
import { remoteConnectionPending, remoteStatusLabel } from "./remoteStatus";
import type { RemoteConnectionProfile, RemoteConnectionStatus } from "../../../desktop/src/remote/shared";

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
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [selectedWslDistro, setSelectedWslDistro] = useState<string | null>(null);
  const [remotePath, setRemotePath] = useState("");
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

  // Reset modal flow only on false -> true transition (language switches keep user input!).
  useEffect(() => {
    if (open && !wasOpen.current) {
      const initialMode = defaultModeForTarget(target.kind, showWsl);
      setMode(initialMode);
      setProjectName("");
      setSshStep("pick");
      setWslStep("pick");
      setSelectedHostId(target.id);
      setSelectedWslDistro(null);
      setRemotePath("");
      setFolderPickerOpen(false);
      setBusy(false);
      setConnectingId(null);
      setError(undefined);
      if (showWsl) target.refreshWsl();
    }
    wasOpen.current = open;
  }, [open, target.kind, target.id, showWsl, target.refreshWsl]);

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
  const sshProfiles: readonly RemoteConnectionProfile[] = preview
    ? previewProfiles
    : target.inventory.profiles.filter((profile) => profile.kind !== "wsl");
  const wslInventory = preview ? { available: true, distributions: PREVIEW_WSL_DISTROS } : target.wsl;
  const lookingWsl = !preview && PLATFORM === "win32" && Boolean(target.api?.wslDistributions) && !wslInventory;

  const activeHostProfile = sshProfiles.find((profile) => profile.id === selectedHostId)
    ?? target.inventory.profiles.find((profile) => profile.id === selectedHostId);

  const enterSshHost = async (profile: RemoteConnectionProfile) => {
    if (isBusy) return;
    setError(undefined);
    setSelectedHostId(profile.id);
    if (preview) {
      setRemotePath(profile.lastDirectory ?? "/srv/prod-api");
      setSshStep("ready");
      setFolderPickerOpen(true);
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
      setRemotePath(profile.lastDirectory ?? "");
      setSshStep("ready");
      setFolderPickerOpen(true);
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
      setSelectedHostId(created.id);
      setRemotePath(created.lastDirectory ?? "/srv/prod-api");
      setSshStep("ready");
      setFolderPickerOpen(true);
      return;
    }
    if (!target.api) return;
    cancelledRef.current = false;
    setBusy(true);
    try {
      const saved = await target.api.save(input);
      await target.refresh();
      setSelectedHostId(saved.id);
      setConnectingId(saved.id);
      try {
        await target.connect(saved.id);
      } finally {
        setConnectingId(null);
      }
      if (cancelledRef.current) return;
      await target.refresh();
      setRemotePath(saved.lastDirectory ?? "");
      setSshStep("ready");
      setFolderPickerOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const enterWslDistro = async (distroName: string) => {
    if (isBusy) return;
    setError(undefined);
    setSelectedWslDistro(distroName);
    if (preview) {
      setSelectedHostId(`wsl:${distroName}`);
      setRemotePath(PREVIEW_WSL_DIRECTORY);
      setWslStep("ready");
      setFolderPickerOpen(true);
      return;
    }
    if (!target.api?.ensureWsl) return;
    cancelledRef.current = false;
    setBusy(true);
    try {
      const profile = await target.api.ensureWsl(distroName);
      setSelectedHostId(profile.id);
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
      setRemotePath(profile.lastDirectory ?? "");
      setWslStep("ready");
      setFolderPickerOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitRemoteProject = async (kind: "ssh" | "wsl", explicitPath?: string) => {
    const trimmedPath = (explicitPath ?? remotePath).trim();
    if (isBusy || !selectedHostId || !trimmedPath) return;
    setError(undefined);
    const customName = projectName.trim();
    if (preview) {
      const resolvedName = customName || basenameOfPath(trimmedPath);
      await onCreatedRemote({
        targetId: selectedHostId,
        targetKind: kind,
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
      const model = await target.api.register(selectedHostId, trimmedPath, customName || undefined);
      const active = model.workspaces.find((workspace) => workspace.active)
        ?? model.workspaces.find((workspace) => workspace.root === trimmedPath);
      if (!active) {
        throw new Error(zh ? "远端目录未能注册为项目，请检查目录路径与权限" : "The remote directory could not be registered as a project. Check the path and permissions.");
      }
      await onCreatedRemote({
        targetId: selectedHostId,
        targetKind: kind,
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

  const pickerBadge = mode === "ssh" && activeHostProfile
    ? buildRemoteHostBadge(
        activeHostProfile,
        preview
          ? ({ id: activeHostProfile.id, state: "connected", ...(activeHostProfile.platform ? { platform: activeHostProfile.platform } : {}) } satisfies RemoteConnectionStatus)
          : target.inventory.statuses.find((item) => item.id === activeHostProfile.id),
        zh,
        { isPreview: preview },
      )
    : mode === "wsl" && selectedWslDistro
      ? buildRemoteHostBadge(
          { id: selectedHostId ?? `wsl:${selectedWslDistro}`, kind: "wsl", distro: selectedWslDistro, name: selectedWslDistro, host: selectedWslDistro, platform: "linux" },
          preview
            ? { id: selectedHostId ?? `wsl:${selectedWslDistro}`, state: "connected", platform: "linux" }
            : target.inventory.statuses.find((item) => item.id === selectedHostId),
          zh,
          { isPreview: preview },
        )
      : undefined;

  const isBrowsingDir = Boolean(folderPickerOpen && selectedHostId && pickerBadge);
  const inferredName = remotePath.trim() ? basenameOfPath(remotePath.trim()) : "";
  const namePlaceholder = inferredName && mode !== "local"
    ? (zh ? `${t("shell.projectNamePlaceholder")}（默认：${inferredName}）` : `${t("shell.projectNamePlaceholder")} (default: ${inferredName})`)
    : t("shell.projectNamePlaceholder");

  return (
    <div
      className={`modal-backdrop create-project-backdrop${isBrowsingDir ? " is-browsing-dir" : ""}`}
      role="presentation"
      onMouseDown={() => { if (!isBusy) onClose(); }}
    >
      <section
        className={`modal create-project-modal is-upgraded${isBrowsingDir ? " is-browsing-dir" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={isBrowsingDir ? "rdpTitle" : "createProjectTitle"}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {isBrowsingDir && selectedHostId && pickerBadge ? (
          <RemoteDirectoryPickerView
            active
            targetId={selectedHostId}
            kind={mode === "wsl" ? "wsl" : "ssh"}
            hostName={mode === "wsl" ? (selectedWslDistro ?? "WSL") : (activeHostProfile?.name ?? "SSH")}
            badge={pickerBadge}
            initialPath={remotePath || undefined}
            confirmLabel={t("shell.rdpSelectFolder")}
            backLabel={t("common.back")}
            onBack={() => setFolderPickerOpen(false)}
            onConfirm={(picked) => {
              setRemotePath(picked);
              if (mode === "ssh") setSshStep("ready");
              if (mode === "wsl") setWslStep("ready");
              setFolderPickerOpen(false);
            }}
            onClose={onClose}
          />
        ) : (
          <div className="create-project-layer">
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
                  onChange={(next) => {
                    setError(undefined);
                    setFolderPickerOpen(false);
                    setMode(next);
                    if (next === "wsl") target.refreshWsl();
                  }}
                />
              </div>

              {!(mode === "ssh" && sshStep === "new") ? (
                <label className="create-project-name">
                  <span className="sr-only">{t("shell.projectNamePlaceholder")}</span>
                  <Icon name={mode === "ssh" ? "server" : mode === "wsl" ? "layers" : "folder-open"} />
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
                  onCancel={() => { setError(undefined); setSshStep("pick"); }}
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
                      onClick={() => { setError(undefined); setSshStep("pick"); }}
                    >
                      {t("shell.switchRemoteHost")}
                    </button>
                  </div>
                  <div className="create-project-label">{t("shell.sourceFolder")}</div>
                  <button
                    type="button"
                    className={`create-project-folder${remotePath.trim() ? " selected" : ""}`}
                    disabled={isBusy}
                    onClick={() => setFolderPickerOpen(true)}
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
                            className={`create-project-host-card${selectedHostId === profile.id ? " is-selected" : ""}`}
                            disabled={busy || locked}
                            onClick={() => void enterSshHost(profile)}
                          >
                            <span className="create-folder-icon">
                              {isConnectingThis ? <span className="spinner" aria-hidden="true" /> : <Icon name="server" />}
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
                    onClick={() => { setError(undefined); setSshStep("new"); }}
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
              ) : wslStep === "ready" && selectedWslDistro && pickerBadge ? (
                <div className="create-project-hosts">
                  <div className="create-project-host-banner">
                    <div className="create-project-host-banner-info">
                      <RemoteHostPill size="compact" badge={pickerBadge} />
                      <code>WSL · {selectedWslDistro}</code>
                    </div>
                    <button
                      type="button"
                      className="btn small outline"
                      disabled={busy}
                      onClick={() => { setError(undefined); setWslStep("pick"); }}
                    >
                      {t("shell.switchWslDistro")}
                    </button>
                  </div>
                  <div className="create-project-label">{t("shell.sourceFolder")}</div>
                  <button
                    type="button"
                    className={`create-project-folder${remotePath.trim() ? " selected" : ""}`}
                    disabled={isBusy}
                    onClick={() => setFolderPickerOpen(true)}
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
                            className={`create-project-host-card${selectedWslDistro === distro.name ? " is-selected" : ""}`}
                            disabled={busy || distro.version === 1 || (!preview && !target.api?.ensureWsl)}
                            onClick={() => void enterWslDistro(distro.name)}
                          >
                            <span className="create-folder-icon">
                              {isConnectingThis ? <span className="spinner" aria-hidden="true" /> : <Icon name="layers" />}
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
                      type="button"
                      className="btn primary"
                      disabled={isBusy}
                      onClick={() => void onCreateLocal(projectName.trim())}
                    >
                      {localBusy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.selectFolderAndCreate")}
                    </button>
                  ) : mode === "ssh" && sshStep === "ready" ? (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={isBusy || !remotePath.trim()}
                      onClick={() => void submitRemoteProject("ssh")}
                    >
                      {busy ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.createRemoteProject")}
                    </button>
                  ) : mode === "wsl" && wslStep === "ready" ? (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={isBusy || !remotePath.trim()}
                      onClick={() => void submitRemoteProject("wsl")}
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
