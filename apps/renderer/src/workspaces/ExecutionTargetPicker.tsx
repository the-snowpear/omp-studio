import "./ssh.css";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PLATFORM } from "../platform";
import { PREVIEW_WSL_DIRECTORY, PREVIEW_WSL_DISTROS, PREVIEW_SSH_TARGETS } from "../preview/fixtures";
import { registerRemoteWorkspaceDirectory, useExecutionTarget, useTargetMemory } from "./ExecutionTargets";
import { SshPasswordDialog } from "./SshPasswordDialog";
import { SshPreparationDialog } from "./SshPreparationDialog";
import { SshConnectionForm, type SshConnectionDraftInput } from "./SshConnectionForm";
import { RemoteDirectoryPickerDialog } from "./RemoteDirectoryPickerDialog";
import { RemoteTargetIcon } from "./RemoteHostLabel";
import { buildRemoteHostBadge, resolveRemoteHostIcon } from "./remoteHostBadge";
import { executionTargetLabel, remoteConnectionPending, remoteStatusLabel } from "./remoteStatus";
import { GatewayNetworkFacts, useGatewayMenu } from "./ModelGateway";
import { previewGatewayProfile } from "../preview/modelGatewayPreview";
import { SshDialogHead } from "./sshParts";
import type { RemoteConnectionProfile, RemoteConnectionStatus } from "../../../desktop/src/remote/shared";

/** Preview only: the steps an approved demo preparation walks through, one per tick. */
const DEMO_TOTAL = 48_550_000;
const DEMO_RUN: Pick<RemoteConnectionStatus, "stage" | "receivedBytes" | "totalBytes">[] = [
  ...[0, 0.16, 0.38, 0.61, 0.84, 1].map((share) => ({ stage: "download" as const, receivedBytes: Math.round(DEMO_TOTAL * share), totalBytes: DEMO_TOTAL })),
  ...[0.35, 0.8, 1].map((share) => ({ stage: "upload" as const, receivedBytes: Math.round(DEMO_TOTAL * share), totalBytes: DEMO_TOTAL })),
  { stage: "install" }, { stage: "install" }, { stage: "verify" }, { stage: "configure" }, { stage: "connect" },
];
const DEMO_TICK_MS = 480;

export function ExecutionTargetPicker({ onOpen, otherMenuOpen = false }: { onOpen?(): void; otherMenuOpen?: boolean }) {
  const { resolvedLanguage, t } = useI18n();
  const gateway = useGatewayMenu();
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const { preview, marks } = usePreviewMode();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(false);
  const [editingProfile, setEditingProfile] = useState<RemoteConnectionProfile>();
  const [demoPreparation, setDemoPreparation] = useState<RemoteConnectionProfile>();
  const [demoRun, setDemoRun] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [connectingId, setConnectingId] = useState<string>();
  const [error, setError] = useState("");
  const [directoryTarget, setDirectoryTarget] = useState<string>();
  const [demo, setDemo] = useTargetMemory<{ kind: "ssh" | "wsl"; name: string } | null>("preview-execution-target", () => null);
  const [demoDirectory, setDemoDirectory] = useState(false);
  const [demoPath, setDemoPath] = useState(PREVIEW_WSL_DIRECTORY);
  const [demoPasswordProfile, setDemoPasswordProfile] = useState<RemoteConnectionProfile>();
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  const status = target.inventory.statuses.find((value) => value.id === target.id);
  const localLabel = zh ? "此计算机" : "This computer";
  const isWsl = preview ? demo?.kind === "wsl" : target.kind === "wsl";
  const label = preview ? (demo ? executionTargetLabel(demo.kind, demo.name) : localLabel) : (target.id ? executionTargetLabel(target.kind, target.name) : localLabel);
  const unavailable = !preview && !target.api;
  const installing = status?.operation === "installing-runtime";
  const directoryModalOpen = directoryTarget !== undefined || (preview && demoDirectory);

  // showModal() focuses the first focusable (the close button); hand focus to the field instead.
  useEffect(() => {
    if (form) {
      dialog.current?.showModal();
      dialog.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else {
      dialog.current?.close();
    }
  }, [form]);
  useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(); }, [open]);
  useEffect(() => { if (otherMenuOpen) setOpen(false); }, [otherMenuOpen]);
  useEffect(() => {
    if (demoRun === undefined || !demoPreparation) return;
    const timer = window.setTimeout(() => {
      if (demoRun + 1 < DEMO_RUN.length) { setDemoRun(demoRun + 1); return; }
      setDemo({ kind: "ssh", name: demoPreparation.name });
      gateway.open(demoPreparation, true);
      setDemoPreparation(undefined);
      setDemoRun(undefined);
    }, DEMO_TICK_MS);
    return () => window.clearTimeout(timer);
  }, [demoRun, demoPreparation, setDemo, gateway]);

  const closeMenu = () => { setOpen(false); button.current?.focus(); };
  const closeFormModal = () => {
    if (busy) return;
    setForm(false);
    setEditingProfile(undefined);
    setError("");
    button.current?.focus();
  };
  const closeDirectoryModal = () => {
    if (busy) return;
    setDemoDirectory(false);
    setDirectoryTarget(undefined);
    setError("");
    button.current?.focus();
  };
  const showError = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); } catch (cause) { showError(cause); }
    finally { setBusy(false); }
  };
  const openDirectory = (id: string) => {
    setOpen(false);
    setDirectoryTarget(id);
  };
  const choose = (requested: string | null, kind: "ssh" | "wsl" = "ssh") => {
    closeMenu();
    if (preview) {
      setDemo(requested ? { kind, name: requested } : null);
      if (requested) gateway.open(previewGatewayProfile(requested, requested, kind), true);
      return;
    }
    if (!target.api) return;
    cancelled.current = false;
    void run(async () => {
      const id = kind === "wsl" && requested ? (await target.api!.ensureWsl!(requested)).id : requested;
      if (id === null) { await target.select(null); return; }
      if (target.inventory.statuses.find((value) => value.id === id)?.state !== "connected") {
        setConnectingId(id);
        try { await target.connect(id); } finally { setConnectingId(undefined); }
      }
      if (cancelled.current) return;
      await target.refresh();
      const bootstrap = await target.api!.bootstrap(id);
      if (bootstrap.selected.workspaceId) await target.select(id);
      else setDirectoryTarget(id);
    });
  };
  const requested = useRef(target.directoryRequest);
  useEffect(() => {
    if (target.directoryRequest === requested.current || !target.id || preview) return;
    requested.current = target.directoryRequest;
    openDirectory(target.id);
  }, [target.directoryRequest, target.id, preview]);

  const edit = (profile?: RemoteConnectionProfile) => {
    closeMenu();
    setEditingProfile(profile);
    setError("");
    setForm(true);
  };
  const save = (input: SshConnectionDraftInput) => void run(async () => {
    if (preview) {
      setForm(false);
      setEditingProfile(undefined);
      const profile = { ...input, id: "demo-ssh", platform: "linux" as const };
      if (input.authMode === "password") setDemoPasswordProfile(profile);
      else setDemoPreparation(profile);
      return;
    }
    const saved = await target.api!.save(input);
    await target.refresh();
    setForm(false);
    setEditingProfile(undefined);
    button.current?.focus();
    setConnectingId(saved.id);
    try {
      await target.connect(saved.id);
      await target.refresh();
      const bootstrap = await target.api!.bootstrap(saved.id);
      if (bootstrap.selected.workspaceId) await target.select(saved.id);
      else setDirectoryTarget(saved.id);
    } finally { setConnectingId(undefined); }
  });

  const profiles = preview ? PREVIEW_SSH_TARGETS : target.inventory.profiles.filter((profile) => profile.kind !== "wsl");
  const wsl = preview ? { available: true, distributions: PREVIEW_WSL_DISTROS } : target.wsl;
  const looking = !preview && PLATFORM === "win32" && !!target.api?.wslDistributions && !wsl;
  const missing = preview || !wsl?.available ? [] : target.inventory.profiles.filter((profile) => profile.kind === "wsl" && !wsl.distributions.some((item) => item.name === profile.distro));
  const wslHelp = zh ? "默认使用 WSL 网络，失败时经本机联网。模型配置从本机同步；文件、Git 和终端在 WSL 中运行。断开后发行版可能因空闲而停止，未完成的任务会中断。" : "Uses the WSL network first and falls back through this computer. Model config syncs from this computer; files, Git, and terminals run in WSL. After disconnecting, the distribution may stop when idle and interrupt unfinished tasks.";
  const directoryProfile = target.inventory.profiles.find((item) => item.id === directoryTarget);
  const wslDirectory = (preview && demoDirectory) || directoryProfile?.kind === "wsl";
  const directoryName = (preview && demoDirectory ? demo?.name : directoryProfile?.name) ?? (wslDirectory ? "WSL" : "SSH");
  const directoryBadge = directoryModalOpen
    ? buildRemoteHostBadge(
        directoryProfile ?? {
          id: directoryTarget ?? (wslDirectory ? `wsl:${directoryName}` : "demo-ssh"),
          kind: wslDirectory ? "wsl" : "ssh",
          ...(wslDirectory ? { distro: directoryName } : {}),
          name: directoryName,
          host: directoryName,
          platform: "linux",
        },
        preview
          ? { id: directoryTarget ?? "demo", state: "connected", platform: "linux" }
          : target.inventory.statuses.find((item) => item.id === directoryTarget),
        zh,
        { isPreview: preview },
      )
    : undefined;
  const activeProfile: Pick<RemoteConnectionProfile, "platform" | "distro"> | undefined = !preview && target.id
    ? target.inventory.profiles.find((item) => item.id === target.id)
    : preview && demo?.kind === "ssh"
      ? PREVIEW_SSH_TARGETS.find((item) => item.name === demo.name)
      : undefined;
  const triggerRemoteIcon = preview
    ? (demo
        ? resolveRemoteHostIcon({
            kind: demo.kind,
            platform: demo.kind === "wsl" ? "linux" : activeProfile?.platform,
            distro: demo.kind === "wsl" ? demo.name : undefined,
          })
        : null)
    : target.id
      ? resolveRemoteHostIcon({
          kind: target.kind === "wsl" ? "wsl" : "ssh",
          platform: status?.platform ?? activeProfile?.platform,
          distro: activeProfile?.distro ?? (target.kind === "wsl" ? target.name : undefined),
        })
      : null;
  const displayError = error || target.inventoryError;
  const selectedProfile = preview ? demo && previewGatewayProfile(demo.name, demo.name, demo.kind)
    : target.inventory.profiles.find(item => item.id === target.id);
  const gatewayButton = (profile: RemoteConnectionProfile) => {
    const label = t("modelGateway.manageNamed", {name:profile.name});
    return <button type="button" className="icon-btn" aria-label={label} title={label}
      onClick={() => { closeMenu(); gateway.open(profile); }}><Icon name="server" extra="sm" /></button>;
  };

  return <span className="execution-picker">
    <button ref={button} type="button" className="ctx-item ctx-project-switch" aria-label={`${zh ? "工作位置：" : "Execution target: "}${label}${preview && marks ? (zh ? "（演示）" : " (Preview)") : ""}`} aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => { onOpen?.(); if (!open) target.refreshWsl(); setOpen((value) => !value); setError(""); }}>
      {busy ? <span className="spinner" /> : triggerRemoteIcon ? <RemoteTargetIcon icon={triggerRemoteIcon} size="sm" /> : <Icon name="terminal" extra="sm" />}
      <span>{label}</span>
      {!preview && target.id && status?.state !== "connected" ? <span className={remoteConnectionPending(status) ? "remote-pending" : "remote-offline"}>{remoteStatusLabel(status, zh)}</span> : null}
      {preview && marks ? <span className="chip xs">{zh ? "演示" : "Preview"}</span> : null}
      <Icon name="chevron-d" extra="sm" />
    </button>
    {connectingId ? <button className="btn small" onClick={() => { cancelled.current = true; void target.cancelConnection(connectingId).catch(showError); }}>{zh ? "取消连接" : "Cancel connection"}</button> : null}
    {open ? <>
      <button className="ctx-project-backdrop" aria-label={zh ? "关闭执行位置菜单" : "Close execution target menu"} onClick={closeMenu} />
      <div ref={menu} className="menu ctx-project-menu execution-menu" role="menu" aria-label={zh ? "工作位置" : "Execution target"} onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); closeMenu(); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled), .execution-profile .icon-btn:not(:disabled)')];
          const current = items.indexOf(document.activeElement as HTMLElement);
          items[(current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }
      }}>
        <div className="menu-label">{zh ? "工作位置" : "Execution target"}</div>
        <button className="execution-menu-row" role="menuitem" onClick={() => choose(null)}><Icon name="folder-open" extra="sm" /><span>{zh ? "此计算机" : "This computer"}</span>{(!preview && !target.id) || (preview && !demo) ? <Icon name="check" extra="sm" /> : null}</button>
        {wsl?.available || looking ? <>
          <div className="menu-label">WSL</div>
          {looking ? <p className="execution-menu-help">{zh ? "正在查找 WSL 发行版…" : "Looking for WSL distributions…"}</p> : null}
          {wsl?.available && !wsl.distributions.length ? <p className="execution-menu-help">{zh ? "未找到 Linux 发行版。可在终端运行 wsl --install 安装。" : "No Linux distributions found. Run wsl --install in a terminal to add one."}</p> : null}
          {wsl?.distributions.map((distro) => {
            const profile = preview ? previewGatewayProfile(distro.name, distro.name, "wsl")
              : target.inventory.profiles.find((item) => item.kind === "wsl" && item.distro === distro.name);
            const state = !preview && profile ? target.inventory.statuses.find((item) => item.id === profile.id) : undefined;
            const selected = preview ? isWsl && demo?.name === distro.name : profile?.id === target.id;
            const detail = distro.version === 1 ? (zh ? "需要 WSL 2" : "Requires WSL 2")
              : state && state.state !== "disconnected" ? remoteStatusLabel(state, zh)
              : preview && selected ? (zh ? "已连接" : "Connected") : distro.running ? (zh ? "运行中" : "Running") : (zh ? "已停止" : "Stopped");
            return <div className="execution-profile" key={distro.name}><button role="menuitem" className="execution-menu-row" disabled={distro.version === 1 || (!preview && !target.api?.ensureWsl)} onClick={() => choose(distro.name, "wsl")}>
              <RemoteTargetIcon icon={resolveRemoteHostIcon({ kind: "wsl", distro: distro.name })} size="sm" /><span>{distro.name}<small>WSL {distro.version} · {detail}</small></span>{selected ? <Icon name="check" extra="sm" /> : null}
            </button>
              {profile && distro.version === 2 && !remoteConnectionPending(state) && gatewayButton(profile)}
            </div>;
          })}
          {missing.map((profile) => <div className="execution-profile" key={profile.id}>
            <button className="execution-menu-row" disabled role="menuitem"><RemoteTargetIcon icon={resolveRemoteHostIcon({ kind: "wsl", distro: profile.distro ?? profile.name })} size="sm" /><span>{profile.name}<small>{zh ? "已从 WSL 移除" : "Removed from WSL"}</small></span></button>
            <button className="icon-btn" aria-label={zh ? `移除 ${profile.name}` : `Remove ${profile.name}`} onClick={() => void run(async () => { if (target.id === profile.id) await target.select(null); await target.api!.disconnect(profile.id); await target.api!.remove(profile.id); await target.refresh(); })}><Icon name="x" extra="sm" /></button>
          </div>)}
        </> : null}
        {profiles.length ? <div className="menu-label">SSH</div> : null}
        {profiles.map((profile) => {
          const state = preview ? undefined : target.inventory.statuses.find((value) => value.id === profile.id);
          const platform = state?.platform ?? profile.platform;
          const locked = remoteConnectionPending(state) || Boolean(state?.operation);
          const realProfile = !preview ? target.inventory.profiles.find((value) => value.id === profile.id) : undefined;
          return <div className="execution-profile" key={profile.id}>
            <button className="execution-menu-row" role="menuitem" disabled={locked} onClick={() => choose(preview ? profile.name : profile.id)}>
              <RemoteTargetIcon icon={resolveRemoteHostIcon({ kind: "ssh", platform })} size="sm" /><span>{profile.name}<small>{platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : (zh ? "系统自动识别" : "Auto-detected")}{!preview ? ` · ${remoteStatusLabel(state, zh)}` : ""}</small></span>
              {!preview && target.id === profile.id ? <Icon name="check" extra="sm" /> : null}
            </button>
            {!locked && gatewayButton(profile)}
            {realProfile && target.id !== profile.id && !locked && state?.state !== "connected" ? <button className="icon-btn" aria-label={zh ? `编辑 ${profile.name}` : `Edit ${profile.name}`} onClick={() => edit(realProfile)}><Icon name="settings" extra="sm" /></button> : null}
            {realProfile && target.id !== profile.id && !locked ? <button className="icon-btn" aria-label={zh ? `移除 ${profile.name}` : `Remove ${profile.name}`} onClick={() => void run(async () => { await target.api!.disconnect(profile.id); await target.api!.remove(profile.id); await target.refresh(); })}><Icon name="x" extra="sm" /></button> : null}
          </div>;
        })}
        <div className="menu-sep" />
        <button className="execution-menu-row" role="menuitem" disabled={unavailable} onClick={() => edit()}><Icon name="plus" extra="sm" /><span>{zh ? "添加 SSH 连接" : "Add SSH connection"}</span></button>
        {selectedProfile && <>
          <dl className="gateway-menu-facts"><GatewayNetworkFacts profile={selectedProfile} status={status} /></dl>
          <button className="execution-menu-row" role="menuitem" onClick={() => { closeMenu(); gateway.open(selectedProfile); }}>
            <Icon name="server" extra="sm" /><span>{t("modelGateway.title")}</span>
          </button>
        </>}
        {(preview ? isWsl : target.id) ? <>
          <button className="execution-menu-row" role="menuitem" disabled={!preview && (status?.state !== "connected" || installing)} onClick={() => { if (preview) { closeMenu(); setDemoDirectory(true); } else openDirectory(target.id!); }}><Icon name="folder-open" extra="sm" /><span>{isWsl ? (zh ? "选择 WSL 目录" : "Select WSL directory") : zh ? "选择远端目录" : "Select remote directory"}</span></button>
          <button className="execution-menu-row" role="menuitem" disabled={installing} onClick={() => { closeMenu(); if (preview) { setDemo(null); return; } void run(async () => { await target.api!.disconnect(target.id!); await target.refresh(); }); }}><Icon name="x" extra="sm" /><span>{isWsl ? (zh ? "断开 WSL" : "Disconnect WSL") : zh ? "断开 SSH（不停止任务）" : "Disconnect SSH (keep tasks running)"}</span></button>
          <button className="execution-menu-row" role="menuitem" disabled={preview || status?.state !== "connected" || installing} onClick={() => { closeMenu(); void run(async () => { const result = await target.api!.installRuntime(target.id!); if (result.installed) { await target.refresh(); await target.select(target.id); } }); }}><Icon name="arrow-d" extra="sm" /><span>{zh ? "导入签名 Runtime" : "Import signed Runtime"}</span></button>
          <button className="execution-menu-row" role="menuitem" disabled={!preview && status?.state !== "connected"} onClick={() => { closeMenu(); if (preview) return; void run(() => target.api!.retryNetwork(target.id!)); }}><Icon name="refresh" extra="sm" /><span>{isWsl ? (zh ? "重新检查 WSL 网络" : "Recheck WSL network") : zh ? "重新检查远端网络" : "Recheck remote network"}</span></button>
          {isWsl ? <p className="execution-menu-help">{wslHelp}</p> : null}
        </> : null}
        {unavailable ? <p className="execution-menu-help">{zh ? "SSH 连接需要桌面客户端。" : "SSH connections require the desktop app."}</p> : null}
      </div>
    </> : null}
    {displayError && !form && !directoryModalOpen ? <span className="execution-error" role="alert">{displayError}</span> : null}
    {form ? createPortal(<dialog role="dialog" ref={dialog} className="ssh-dialog" aria-labelledby="ssh-dialog-title" onCancel={(event) => { event.preventDefault(); closeFormModal(); }}>
      <SshDialogHead
        icon={<RemoteTargetIcon icon={resolveRemoteHostIcon({ kind: "ssh", platform: editingProfile?.platform })} size="lg" />}
        titleId="ssh-dialog-title"
        title={editingProfile ? (zh ? "编辑 SSH 连接" : "Edit SSH connection") : (zh ? "添加 SSH 连接" : "Add SSH connection")}
        sub={zh ? "连接后自动识别 Windows、Linux 或 macOS 并准备运行环境" : "Detects the OS and prepares the runtime after connecting"}
        closeLabel={zh ? "关闭" : "Close"}
        closeDisabled={busy}
        onClose={closeFormModal}
      />
      <SshConnectionForm
        key={editingProfile?.id ?? "new"}
        initial={editingProfile}
        busy={busy}
        error={error}
        previewNote={preview && marks}
        submitLabel={`${zh ? "连接并检查" : "Connect & inspect"}${preview && marks ? (zh ? "（演示）" : " (Preview)") : ""}`}
        onSubmit={save}
        onCancel={closeFormModal}
      />
    </dialog>, document.body) : null}
    {directoryModalOpen && directoryBadge ? (
      <RemoteDirectoryPickerDialog
        open={directoryModalOpen}
        targetId={directoryTarget ?? directoryBadge.targetId}
        kind={wslDirectory ? "wsl" : "ssh"}
        hostName={directoryName}
        badge={directoryBadge}
        initialPath={preview ? demoPath : directoryProfile?.lastDirectory}
        confirmLabel={zh ? "在此目录工作" : "Work in this directory"}
        busy={busy}
        onConfirm={async (picked) => {
          if (preview) { setDemoPath(picked); closeDirectoryModal(); return; }
          if (!directoryTarget) return;
          setBusy(true);
          try {
            await registerRemoteWorkspaceDirectory(target, directoryTarget, picked);
            setDirectoryTarget(undefined);
          } finally { setBusy(false); }
        }}
        onClose={closeDirectoryModal}
      />
    ) : null}
    {preview && demoPasswordProfile ? <SshPasswordDialog demo profile={demoPasswordProfile} onCancel={() => setDemoPasswordProfile(undefined)} onSubmit={() => { setDemoPreparation(demoPasswordProfile); setDemoPasswordProfile(undefined); }} /> : null}
    {preview && demoPreparation ? <SshPreparationDialog demo profile={demoPreparation}
      status={{ id: demoPreparation.id, state: demoRun === undefined ? "awaiting-approval" : "connecting", stage: "confirmation", platform: "linux", arch: "x64", installRoot: demoPreparation.installRoot ?? "~/.local/share/omp-studio/remote", ...(demoRun === undefined ? {} : DEMO_RUN[demoRun]) }}
      onCancel={() => { setDemoPreparation(undefined); setDemoRun(undefined); }} onApprove={() => setDemoRun(0)} /> : null}
  </span>;
}
