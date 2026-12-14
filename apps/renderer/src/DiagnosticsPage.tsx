import { SessionCompressionPane } from "./diagnostics/SessionCompressionPane";
import { WorkspaceRecoveryPane } from "./diagnostics/WorkspaceRecoveryPane";
import { NativeMaintenancePane } from "./diagnostics/NativeMaintenancePane";
import { ProcessDiagnosticsPane } from "./diagnostics/ProcessDiagnosticsPane";
import { PerfDiagnosticsPane } from "./diagnostics/PerfDiagnosticsPane";
import { WorkspacePanel } from "./workspaces/Workspace";
import { PageTabBar } from "./PageTabBar";
import type { NativePreferencesContext } from "./settings/NativePreferencesPane";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./styles/diagnostics.css";
import type {
  ClientBootstrap,
  DiagnosticReadModel,
  EnvironmentReadModel,
  RuntimeConnection,
  RuntimeChannel,
  RuntimeInstallState,
  StudioClient,
  WorkspaceRecord,
} from "@omp-studio/client-contract";
import type { SessionBuildIdentity, SessionBuildProvenance } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "./icons";
import { ProcessMemoryPanel } from "./ProcessMemoryPanel";
import { ToastHost } from "./ToastHost";
import { usePreviewMode } from "./preview/PreviewContext";
import { getPreviewDiagnostics, type PreviewDiagScenario } from "./preview/fixtures";
import { waitForCommandReceipt } from "./sessionLifecycle";
import {
  deriveDiagnosticsView,
  formatCheckedAt,
  formatDiagnosticEntryMessage,
  formatRuntimeConnectionFacts,
  formatRuntimeConnectionLine,
  runtimeCanReconnect,
  runtimeCanRestart,
  type DiagnosticsCheck,
  type DiagnosticsHero,
  type I18nT,
} from "./diagnosticsModel";
import { ActionProgressBar } from "./ActionProgressBar";
import { useI18n } from "./i18n";
import { fileManagerName } from "./platformCopy";
import { PLATFORM } from "./platform";
import { ensureRuntimeConnection } from "./runtimeEnsure";
import { isUpdateCheckTimeout, queryWithTimeout } from "./updateCheck";
import { displayUpdateMessage, getAppUpdateState, prepareRuntimeUpdate } from "./settings/appUpdate";
import { checkForUpdates, downloadUpdateToReady, fetchUpdatePrefs, useUpdates } from "./settings/updates";
import { hostErrorMessage } from "./hostError";

type DiagAction = {
  readonly kind: "reconnect" | "restart" | "install" | "update" | "reinstall" | "recheck" | "check-update" | "import" | "rollback" | "prune";
  readonly label: string;
  readonly step: number;
  readonly steps: number;
};

type CapManifest = ClientBootstrap["capabilityManifest"];

import { takeDiagnosticsIntent } from "./pageIntents";
export { DIAGNOSTICS_INTENT_KEY, setDiagnosticsIntent, type DiagnosticsIntent } from "./pageIntents";

async function applyRuntimeArtifact(client: StudioClient, channel: RuntimeChannel | undefined, incompleteMessage: string, zh: boolean): Promise<void> {
  if (channel === undefined) throw new Error(zh ? "无法确认 Runtime 工件通道，请重新检查更新" : "Unable to determine the Runtime artifact channel. Please check for updates again.");
  const handle = await client.command("runtime.install", { channel });
  const receipt = await waitForCommandReceipt(client, handle.requestId);
  if (receipt.status === "failed") throw new Error(receipt.error.message);
  if (receipt.status !== "completed") throw new Error(incompleteMessage);
  const result = receipt.result as RuntimeInstallState | undefined;
  if (result?.status !== "installed") {
    throw new Error(result?.message ?? incompleteMessage);
  }
}

const GRADE_TONE: Record<string, string> = {
  stable: "green",
  experimental: "blue",
  limited: "amber",
  unavailable: "gray",
};

const PREVIEW_CYCLE: ReadonlyArray<{ id: PreviewDiagScenario; labelKey: string }> = [
  { id: "update", labelKey: "diagnostics.previewUpdateAvailable" },
  { id: "ok", labelKey: "diagnostics.previewEnvironmentOk" },
  { id: "fail", labelKey: "diagnostics.previewCheckFailed" },
  { id: "blocked", labelKey: "diagnostics.previewUpdateBlocked" },
];

type NoticeText = string | { key: string };
function useNotice(): [notice: { text: NoticeText; icon: IconName } | null, show: (text: NoticeText, icon?: IconName) => void, dismiss: () => void] {
  const [notice, setNotice] = useState<{ text: NoticeText; icon: IconName } | null>(null);
  const show = useCallback((text: NoticeText, icon: IconName = "info") => setNotice({ text, icon }), []);
  const dismiss = useCallback(() => setNotice(null), []);
  return [notice, show, dismiss];
}

function fmtTime(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  return new Date(then).toLocaleTimeString();
}

function fmtDateTime(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  return new Date(then).toLocaleString();
}

function previewAuthority(): EnvironmentReadModel["authority"] {
  return { authorityId: "preview-authority" as EnvironmentReadModel["authority"]["authorityId"], authorityEpoch: 1 as EnvironmentReadModel["authority"]["authorityEpoch"] };
}

const PREVIEW_GENERATED_AT = new Date().toISOString();
function previewGeneratedAt(): string {
  return PREVIEW_GENERATED_AT;
}

function previewEnvironment(scenario: PreviewDiagScenario, installer: RuntimeInstallState, zh: boolean): EnvironmentReadModel {
  return {
    platform: PLATFORM === "darwin" ? "darwin" : "win32",
    arch: PLATFORM === "darwin" ? "arm64" : "x64",
    authority: previewAuthority(),
    runtime: previewRuntime(scenario, zh),
    installer,
  };
}

function previewRuntime(scenario: PreviewDiagScenario, zh: boolean): RuntimeConnection {
  const mock = getPreviewDiagnostics(zh);
  if (scenario === "fail") {
    return {
      status: "unavailable",
      classification: "unavailable",
      runtimeVersion: mock.version,
      unavailableCode: "launch-failed",
      unavailableReason: "Studio Bridge handshake timed out",
    };
  }
  return {
    status: "connected",
    classification: "managed",
    runtimeVersion: mock.version,
    upstreamVersion: mock.upstreamVersion,
    upstreamCommit: mock.upstreamCommit,
  };
}

function previewInstaller(scenario: PreviewDiagScenario, t: (key: string) => string, zh: boolean): RuntimeInstallState {
  const mock = getPreviewDiagnostics(zh);
  if (scenario === "fail") {
    return { status: "failed", version: mock.version, signature: "unknown", message: t("diagnostics.previewActivationFailed") };
  }
  if (scenario === "ok") {
    return { status: "installed", version: mock.version, signature: "verified" };
  }
  return {
    status: "update-available",
    version: mock.version,
    availableVersion: mock.availableVersion,
    signature: "verified",
  };
}

function previewDiagnostics(scenario: PreviewDiagScenario, zh: boolean): DiagnosticReadModel {
  const mock = getPreviewDiagnostics(zh);
  const now = previewGeneratedAt();
  if (scenario === "ok") {
    return {
      generatedAt: now,
      authority: previewAuthority(),
      redacted: true,
      entries: [{ entryId: "prev-ok" as DiagnosticReadModel["entries"][number]["entryId"], scope: "runtime" as const, level: "info" as const, message: "Runtime is connected", occurredAt: now }],
    };
  }
  const handshake: DiagnosticReadModel["entries"][number] = {
    entryId: "prev-runtime-down" as DiagnosticReadModel["entries"][number]["entryId"],
    scope: "host",
    level: "warning",
    message: "Runtime failed to start: Studio Bridge handshake timed out",
    detail: { code: "launch-failed", reason: "Studio Bridge handshake timed out" },
    occurredAt: now,
  };
  const extras = mock.errors.map((error, index) => ({
    entryId: `prev-err-${index}` as DiagnosticReadModel["entries"][number]["entryId"],
    scope: "runtime" as const,
    level: "error" as const,
    message: error.msg,
    occurredAt: now,
  }));
  return { generatedAt: now, authority: previewAuthority(), redacted: true, entries: scenario === "fail" ? [handshake, ...extras] : extras };
}

function previewCapabilities(zh: boolean): CapManifest {
  return {
    profile: "full-parity-v1",
    generatedAt: previewGeneratedAt(),
    hash: "preview-capabilities",
    capabilities: getPreviewDiagnostics(zh).capabilities.map((id) => ({
      id,
      grade: "stable",
      version: 1,
      evidence: "preview",
    })),
  };
}

function heroIcon(kind: DiagnosticsHero["kind"]): IconName {
  if (kind === "ok") return "check";
  if (kind === "update" || kind === "installing" || kind === "connecting") return "update";
  if (kind === "missing") return "package";
  return "alert-c";
}

function heroClass(kind: DiagnosticsHero["kind"]): string {
  if (kind === "ok") return "ok";
  if (kind === "update" || kind === "installing" || kind === "connecting") return "warn";
  return "fail";
}

function primaryLabel(action: DiagnosticsHero["primary"], busy: DiagAction | null, t: (key: string) => string): string {
  if (action === "install") return busy?.kind === "install" ? t("diagnostics.installProgress") : t("diagnostics.installRuntime");
  if (action === "update") return busy?.kind === "update" ? t("diagnostics.updateProgress") : t("diagnostics.updateRuntime");
  if (action === "reconnect") return busy?.kind === "reconnect" || busy?.kind === "restart" ? t("diagnostics.connectProgress") : t("diagnostics.reconnect");
  return busy?.kind === "recheck" ? t("diagnostics.recheckProgress") : t("diagnostics.recheck");
}

function heroWord(kind: DiagnosticsHero["kind"], zh: boolean): string {
  const tone = heroClass(kind);
  if (tone === "ok") return zh ? "运行正常" : "Healthy";
  if (tone === "warn") return zh ? "需要关注" : "Needs attention";
  return zh ? "需要处理" : "Action needed";
}

function primaryIcon(action: DiagnosticsHero["primary"]): IconName {
  if (action === "update") return "update";
  if (action === "install") return "package";
  if (action === "reconnect") return "refresh";
  return "pulse";
}

const PREVIEW_BUILD_PROVENANCE: SessionBuildProvenance = {
  current: { version: "18.12.6", commit: "a1b2c3d4e5f6", branch: "main", label: "studio" },
  history: [
    null,
    { version: "18.11.2" },
    { version: "18.12.6", commit: "a1b2c3d4e5f6", branch: "main", label: "studio" },
  ],
};

/** Upstream `formatRuntimeIdentity`: `18.10.4 will/topic@a1b2c3d4e5 +diff 3f2a9c01 "variant-a"`. */
export function formatBuildIdentity(identity: SessionBuildIdentity | null, zh: boolean): string {
  if (!identity) return zh ? "未记录版本（较早的条目）" : "unknown (entries written before builds were recorded)";
  let text = identity.version;
  if (identity.commit) text += ` ${identity.branch ? `${identity.branch}@` : ""}${identity.commit.slice(0, 10)}`;
  if (identity.diff) text += ` +diff ${identity.diff.slice(0, 8)}`;
  if (identity.label) text += ` "${identity.label}"`;
  return text;
}

/** "This session was run by": the builds that wrote the active session, oldest first. */
function SessionBuildList({ provenance, zh, demo }: { provenance: SessionBuildProvenance | undefined; zh: boolean; demo: boolean }) {
  if (!provenance || provenance.history.length === 0) return null;
  return (
    <section className="dx-panel" aria-label={zh ? "会话运行版本" : "Session build provenance"}>
      <header className="dx-panel-head">
        <span className="dx-panel-icon" aria-hidden="true"><Icon name="history" extra="sm" /></span>
        <h3>{zh ? "此会话由以下版本运行" : "This session was run by"}</h3>
        {demo ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      </header>
      <ol className="dx-lineage">
        {provenance.history.map((identity, index) => (
          <li key={index} className={index === provenance.history.length - 1 ? "is-current" : undefined} style={{ "--i": index } as CSSProperties}>
            <span className="dx-lineage-dot" aria-hidden="true" />
            <span className="mono">{formatBuildIdentity(identity, zh)}</span>
            {index === provenance.history.length - 1 ? (
              <span className="chip green xs">{zh ? "当前" : "current"}</span>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function DiagnosticsPage({
 nativeContext,
  client,
  diagnostics,
  capabilities,
  runtime,
  environment,
  buildProvenance,
  recoveryClient,
  onOpenRecoveryWorkspace,
  onChooseRemoteWorkspace,
}: {
  nativeContext?: NativePreferencesContext;
  client: StudioClient;
  diagnostics?: DiagnosticReadModel;
  capabilities?: CapManifest;
  runtime?: RuntimeConnection;
  environment?: EnvironmentReadModel;
  /** omp builds that wrote the active session (`snapshot.runtimeIdentity`). */
  buildProvenance?: SessionBuildProvenance;
  recoveryClient?: StudioClient;
  onOpenRecoveryWorkspace?: (workspace: WorkspaceRecord) => void;
  onChooseRemoteWorkspace?: () => void;
}) {
  const { preview, marks } = usePreviewMode();
 const [workspaceTab,setWorkspaceTab]=useState<"runtime"|"maintenance">("runtime");
  const updates = useUpdates();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const mock = getPreviewDiagnostics(zh);
  const [scenario, setScenario] = useState<PreviewDiagScenario>("update");
  const [diag, setDiag] = useState<DiagnosticReadModel | undefined>(diagnostics);
  const [caps, setCaps] = useState<CapManifest | undefined>(capabilities);
  const [env, setEnv] = useState<EnvironmentReadModel | undefined>(environment);
  const [busy, setBusy] = useState<DiagAction | null>(null);
  const [confirmReinstall, setConfirmReinstall] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [notice, show, dismissNotice] = useNotice();

  useEffect(() => setDiag(diagnostics), [diagnostics]);
  useEffect(() => setCaps(capabilities), [capabilities]);
  useEffect(() => setEnv(environment), [environment]);

  const previewInstallerState = previewInstaller(scenario, t, zh);
  const currentPreviewScenario = PREVIEW_CYCLE.find((item) => item.id === scenario);
  const viewRuntime = preview ? previewRuntime(scenario, zh) : runtime ?? env?.runtime;
  const viewEnv = preview ? previewEnvironment(scenario, previewInstallerState, zh) : env;
  const viewDiag = preview ? previewDiagnostics(scenario, zh) : diag;
  const viewCaps = preview ? previewCapabilities(zh) : caps;
  const runtimeUpdate = preview ? undefined : updates.state.check?.runtime;
  const runtimeUpdateBlocker = preview
    ? scenario === "blocked" ? t(marks ? "diagnostics.runtimeUpdateBlockerDemo" : "diagnostics.runtimeUpdateBlocker", { version: mock.requiredAppVersion }) : undefined
    : runtimeUpdate?.plan === "blocked" ? runtimeUpdate.reason ?? t("diagnostics.runtimeUpdateBlocker") : undefined;
  const blocksLocalUpdate = Boolean(runtimeUpdateBlocker && (preview || !viewEnv?.installer.availableVersion || viewEnv.installer.availableVersion === runtimeUpdate?.runtimeVersion));
  const translate = useCallback<I18nT>((key, params) => (params === undefined ? t(key) : t(key, params)), [t]);
  const view = useMemo(() => {
    const derived = deriveDiagnosticsView({
      ...(viewRuntime === undefined ? {} : { runtime: viewRuntime }),
      ...(viewEnv === undefined ? {} : { environment: viewEnv }),
      ...(viewDiag === undefined ? {} : { diagnostics: viewDiag }),
      ...(viewCaps === undefined ? {} : { capabilities: viewCaps }),
    }, translate);
    if (blocksLocalUpdate && derived.hero.kind === "update") {
      return { ...derived, hero: { ...derived.hero, title: t("diagnostics.runtimeUpdateBlocked"), detail: runtimeUpdateBlocker! } };
    }
    return derived;
  }, [viewRuntime, viewEnv, viewDiag, viewCaps, t, translate, blocksLocalUpdate, runtimeUpdateBlocker]);

  const refreshQueries = useCallback(async (): Promise<boolean> => {
    const [d, c, e] = await Promise.allSettled([
      client.query("diagnostics.get", {}),
      client.query("capabilities.get", {}),
      client.query("environment.get", {}),
    ]);
    if (d.status === "fulfilled") setDiag(d.value);
    if (c.status === "fulfilled") setCaps(c.value);
    if (e.status === "fulfilled") setEnv(e.value);
    return d.status === "fulfilled";
  }, [client]);

  const beginAction = useCallback((action: DiagAction) => {
    setBusy(action);
  }, []);

  const refresh = useCallback(async (mode: "recheck" | "reconnect" = "recheck") => {
    if (preview) {
      if (marks) show(mode === "reconnect" ? t("diagnostics.reconnectedRuntimeDemo") : t("diagnostics.recheckedOmpDemo"), "check");
      return;
    }
    beginAction(
      mode === "reconnect"
        ? { kind: "reconnect", label: t("diagnostics.requestingConnection"), step: 1, steps: 2 }
        : { kind: "recheck", label: t("diagnostics.rechecking"), step: 1, steps: 1 },
    );
    try {
      let reconnected = false;
      if (mode === "reconnect" || runtimeCanReconnect(runtime ?? env?.runtime)) {
        const result = await ensureRuntimeConnection(client, {}, (progress) => {
          beginAction({ kind: "reconnect", ...progress });
        });
        if (result.ok) {
          reconnected = true;
        } else {
          show(result.message, "alert-c");
        }
      }
      if (mode === "recheck") {
        beginAction({ kind: "recheck", label: t("diagnostics.refreshingDiagnostics"), step: 1, steps: 1 });
      }
      const queried = await refreshQueries();
      if (reconnected) {
        show(t("diagnostics.runtimeReconnected"), "check");
      } else if (queried) {
        show(t("diagnostics.ompRechecked"), "check");
      } else {
        show(t("diagnostics.recheckFailed"), "alert-c");
      }
    } catch {
      show(t("diagnostics.recheckFailed"), "alert-c");
    } finally {
      setBusy(null);
    }
  }, [beginAction, client, marks, preview, show, runtime, env, refreshQueries, t]);

  const checkUpdate = useCallback(async (notify: boolean) => {
    if (preview) {
      if (notify && marks) {
        show(
          scenario === "update"
            ? t("diagnostics.updateCheckedDemo", { version: mock.availableVersion })
            : scenario === "blocked"
              ? t("diagnostics.runtimeUpdateBlockerDemo", { version: mock.requiredAppVersion })
              : scenario === "ok"
                ? t("diagnostics.latestArtifactDemo")
                : t("diagnostics.checkUpdateFailedDemo"),
          scenario === "fail" || scenario === "blocked" ? "alert-c" : "check",
        );
      }
      return;
    }
    if (notify) beginAction({ kind: "check-update", label: t("diagnostics.comparingLocalArtifact"), step: 1, steps: 1 });
    try {
      const chrome = globalThis.ompStudioChrome;
      let remoteCheckResult: Awaited<ReturnType<NonNullable<typeof chrome>["checkUpdates"]>> = null;
      if (chrome && typeof chrome.checkUpdates === "function") {
        try {
          if (notify || (await fetchUpdatePrefs())?.autoCheck) {
            remoteCheckResult = await checkForUpdates({ silent: false });
            if (!remoteCheckResult) throw new Error(t("updates.stateUnavailable"));
          }
        } catch (error) {
          if (notify) {
            show(`${t("diagnostics.updateCheckFailed")}: ${hostErrorMessage(error, t("updates.stateUnavailable"))}`, "alert-c");
            return;
          }
        }
      }

      if (notify && remoteCheckResult?.error) {
        show(`${t("diagnostics.updateCheckFailed")}: ${remoteCheckResult.error}`, "alert-c");
        return;
      }

      const next = await queryWithTimeout(() => client.query("environment.get", {}));
      setEnv(next);
      if (!notify) return;
      if (remoteCheckResult?.runtime.plan === "blocked") {
        show(remoteCheckResult.runtime.reason ?? t("diagnostics.runtimeUpdateBlocker"), "alert-c");
      } else if (remoteCheckResult?.runtime.plan === "available") {
        show(
          t("diagnostics.foundLocalUpdateWith", { version: remoteCheckResult.runtime.runtimeVersion ?? "" }),
          "update",
        );
      } else if (next.installer.status === "update-available") {
        show(
          next.installer.availableVersion
            ? t("diagnostics.foundLocalUpdateWith", { version: next.installer.availableVersion })
            : t("diagnostics.foundLocalUpdate"),
          "update",
        );
      } else if (next.installer.status === "not-installed") {
        show(next.installer.availableVersion ? t("diagnostics.notInstalledWithArtifact", { version: next.installer.availableVersion }) : t("diagnostics.noInstallableArtifact"), "package");
      } else if (next.installer.status === "failed") {
        show(next.installer.message ?? t("diagnostics.installStateFailed"), "alert-c");
      } else {
        show(t(remoteCheckResult ? "diagnostics.latestArtifact" : "diagnostics.localArtifactChecked"), "check");
      }
    } catch (error) {
      if (notify) show(isUpdateCheckTimeout(error) ? t("diagnostics.updateCheckTimeout") : t("diagnostics.updateCheckFailed"), "alert-c");
    } finally {
      if (notify) setBusy(null);
    }
  }, [beginAction, client, marks, preview, scenario, mock.availableVersion, mock.requiredAppVersion, show, t]);

  const checkUpdateRef = useRef(checkUpdate);
  checkUpdateRef.current = checkUpdate;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const intent = takeDiagnosticsIntent();
    if (intent === "check-update") {
      void checkUpdateRef.current(true);
      return;
    }
    if (intent === "reconnect") {
      void refreshRef.current("reconnect");
      return;
    }
    if (intent === "restart") {
      setConfirmRestart(true);
      return;
    }
    void checkUpdateRef.current(false);
  }, []);

  const installRuntime = useCallback(async (kind: "install" | "update" | "reinstall" | "import") => {
    setConfirmReinstall(false);
    if (kind === "update" && blocksLocalUpdate) {
      show(runtimeUpdateBlocker!, "alert-c");
      return;
    }
    if (preview) {
      if (kind === "import") {
        if (marks) show(t("updates.importDemo"), "check");
        return;
      }
      const labels = { install: t("diagnostics.installedRuntimeDemo"), update: t("diagnostics.updatedRuntimeDemo"), reinstall: t("diagnostics.reinstalledRuntimeDemo") };
      if (marks) show(labels[kind], "check");
      return;
    }
    if (kind === "import") {
      const chrome = globalThis.ompStudioChrome;
      if (!chrome || typeof chrome.importLocalUpdate !== "function") {
        show(t("diagnostics.cannotRead"), "alert-c");
        return;
      }
      beginAction({
        kind,
        label: t("updates.verifying"),
        step: 1,
        steps: 3,
      });
      try {
        const importRes = await chrome.importLocalUpdate({ kind: "runtime", source: "directory" });
        if (importRes.cancelled) {
          show(t("updates.importCancelled"), "info");
          return;
        }
        if (!importRes.ok) {
          show(importRes.message ?? t("updates.signatureFailed"), "alert-c");
          return;
        }
        beginAction({
          kind,
          label: t("updates.installing"),
          step: 2,
          steps: 3,
        });
        await applyRuntimeArtifact(client, importRes.runtimeChannel, t("diagnostics.installIncomplete"), zh);
        beginAction({
          kind,
          label: t("updates.activating"),
          step: 3,
          steps: 3,
        });
        const [d, e] = await Promise.allSettled([
          client.query("diagnostics.get", {}),
          client.query("environment.get", {}),
        ]);
        if (d.status === "fulfilled") setDiag(d.value);
        if (e.status === "fulfilled") setEnv(e.value);
        show(t("diagnostics.runtimeInstalled"), "check");
      } catch (error) {
        show(error instanceof Error ? error.message : t("diagnostics.installFailed"), "alert-c");
      } finally {
        setBusy(null);
      }
      return;
    }
    if (kind === "update" && updates.state.check?.runtime.plan === "available") {
      const chrome = globalThis.ompStudioChrome;
      if (chrome?.prepareUpdates) {
        beginAction({ kind, label: t("updates.downloading"), step: 1, steps: 2 });
        const accepted = await prepareRuntimeUpdate();
        setBusy(null);
        if (accepted !== null) {
          const { downloadError, checkError, applyError } = getAppUpdateState();
          if (accepted) show({ key: "updates.backgroundDownloadStarted" }, "download");
          else show(downloadError ?? checkError ?? applyError ?? { key: "diagnostics.installFailed" }, "alert-c");
          return;
        }
      }
      if (chrome && typeof chrome.startRuntime === "function") {
        beginAction({
          kind,
          label: t("updates.downloading"),
          step: 1,
          steps: 3,
        });
        try {
          const ready = await downloadUpdateToReady("runtime", (evt) => {
            beginAction({
              kind,
              label: evt.message ?? t("diagnostics.updatingRuntime"),
              step: evt.step,
              steps: evt.steps,
            });
          });

          beginAction({
            kind,
            label: t("updates.installing"),
            step: 2,
            steps: 3,
          });
          await applyRuntimeArtifact(client, ready.runtimeChannel, t("diagnostics.installIncomplete"), zh);
          beginAction({
            kind,
            label: t("updates.activating"),
            step: 3,
            steps: 3,
          });
          const [d, e] = await Promise.allSettled([
            client.query("diagnostics.get", {}),
            client.query("environment.get", {}),
          ]);
          if (d.status === "fulfilled") setDiag(d.value);
          if (e.status === "fulfilled") setEnv(e.value);
          show(t("diagnostics.runtimeUpdated"), "check");
        } catch (error) {
          show(error instanceof Error ? error.message : t("diagnostics.installFailed"), "alert-c");
        } finally {
          setBusy(null);
        }
        return;
      }
    }
    beginAction({
      kind,
      label: kind === "update" ? t("diagnostics.updatingRuntime") : kind === "reinstall" ? t("diagnostics.reinstallingRuntime") : t("diagnostics.installingRuntime"),
      step: 1,
      steps: 2,
    });
    try {
      const prefs = await fetchUpdatePrefs();
      await applyRuntimeArtifact(client, prefs?.runtimeChannel, t("diagnostics.installIncomplete"), zh);
      beginAction({
        kind,
        label: t("diagnostics.refreshingEnv"),
        step: 2,
        steps: 2,
      });
      const [d, e] = await Promise.allSettled([
        client.query("diagnostics.get", {}),
        client.query("environment.get", {}),
      ]);
      if (d.status === "fulfilled") setDiag(d.value);
      if (e.status === "fulfilled") setEnv(e.value);
      show(kind === "update" ? t("diagnostics.runtimeUpdated") : kind === "reinstall" ? t("diagnostics.runtimeReinstalled") : t("diagnostics.runtimeInstalled"), "check");
    } catch (error) {
      show(error instanceof Error ? error.message : t("diagnostics.installFailed"), "alert-c");
    } finally {
      setBusy(null);
    }
  }, [beginAction, client, marks, preview, show, t, zh, updates.state.check?.runtime.plan, blocksLocalUpdate, runtimeUpdateBlocker]);

  const restartRuntime = useCallback(async () => {
    setConfirmRestart(false);
    if (preview) {
      if (marks) show(t("diagnostics.restartedDemo"), "check");
      return;
    }
    beginAction({ kind: "restart", label: t("diagnostics.stoppingManagedProcess"), step: 1, steps: 3 });
    try {
      const result = await ensureRuntimeConnection(client, { force: true }, (progress) => {
        beginAction({ kind: "restart", ...progress });
      });
      beginAction({ kind: "restart", label: t("diagnostics.refreshingDiagnostics"), step: 3, steps: 3 });
      await refreshQueries();
      if (result.ok) show(t("diagnostics.runtimeRestarted"), "check");
      else show(result.message, "alert-c");
    } catch (error) {
      show(error instanceof Error ? error.message : t("diagnostics.restartRuntimeFailed"), "alert-c");
    } finally {
      setBusy(null);
    }
  }, [beginAction, client, marks, preview, show, refreshQueries, t]);

  const maintainRuntime = useCallback(async (kind: "rollback" | "prune") => {
    if (busy !== null) return;
    const label = t(kind === "rollback" ? "updates.rollbackRuntime" : "updates.pruneOld");
    if (preview) {
      if (marks) show(`${label} · ${t("appUpdate.demoUpdate")}`, "check");
      return;
    }
    const chrome = globalThis.ompStudioChrome;
    const action = kind === "rollback" ? chrome?.rollbackRuntimeUpdate : chrome?.pruneRuntimeUpdates;
    if (!action) { show(t("common.unavailable"), "alert-c"); return; }
    beginAction({ kind, label, step: 1, steps: 1 });
    try {
      const result = await action();
      if (!result.ok || result.deferred) show(result.message ?? t("diagnostics.installFailed"), "alert-c");
      else {
        await refreshQueries();
        show(t(kind === "rollback" ? "updates.runtimeRolledBack" : "updates.pruned"), "check");
      }
    } catch (error) {
      show(error instanceof Error ? error.message : t("diagnostics.installFailed"), "alert-c");
    } finally { setBusy(null); }
  }, [busy, marks, preview, t, show, beginAction, refreshQueries]);

  const openLogDir = useCallback(async () => {
    if (preview) {
      if (marks) show(t("diagnostics.openLogsDemoToast"), "folder");
      return;
    }
    const api = window.ompStudioChrome;
    if (api?.openLogDir === undefined) {
      show(t("diagnostics.openLogsUnavailable"), "alert-c");
      return;
    }
    try {
      const result = await api.openLogDir();
      if (result.ok) show(t("diagnostics.openedLogs"), "folder");
      else show(result.message, "alert-c");
    } catch (error) {
      show(error instanceof Error ? error.message : t("diagnostics.openLogsFailed"), "alert-c");
    }
  }, [marks, preview, show, t]);

  const exportLogs = useCallback(async () => {
    if (preview) {
      if (marks) show(t("diagnostics.exportLogsDemoToast"), "export");
      return;
    }
    const api = window.ompStudioChrome;
    if (api?.exportLogs === undefined) {
      show(t("diagnostics.exportLogsUnavailable"), "alert-c");
      return;
    }
    try {
      const result = await api.exportLogs();
      if (result.ok) show(t("diagnostics.exportedLogs"), "export");
      else if ("cancelled" in result && result.cancelled) return;
      else show("message" in result ? result.message : t("diagnostics.exportLogsFailed"), "alert-c");
    } catch (error) {
      show(error instanceof Error ? error.message : t("diagnostics.exportLogsFailed"), "alert-c");
    }
  }, [marks, preview, show, t]);

  const runPrimary = useCallback(() => {
    if (view.hero.primary === "install") void installRuntime("install");
    else if (view.hero.primary === "update") void installRuntime("update");
    else if (view.hero.primary === "reconnect") void refresh("reconnect");
    else void refresh("recheck");
  }, [view.hero.primary, installRuntime, refresh]);

  const runCheckAction = useCallback((action: NonNullable<DiagnosticsCheck["action"]>) => {
    if (action === "problems") {
      document.getElementById("diagProblems")?.scrollIntoView({ block: "start" });
      return;
    }
    void installRuntime(action === "update" ? "update" : "install");
  }, [installRuntime]);

  const copyReport = useCallback(async () => {
    const lines: string[] = [t("diagnostics.reportTitle")];
    if (preview) {
      lines.push(
        `${t("diagnostics.reportOmpVersion")}: ${mock.version}`,
        `${t("diagnostics.reportAvailableArtifact")}: ${mock.availableVersion}`,
        `${t("diagnostics.reportUpstreamVersion")}: ${mock.upstreamVersion} (${mock.upstreamCommit})`,
        `${t("diagnostics.reportPlatform")}: ${mock.platform} · ${mock.arch}`,
        ...(marks ? [`${t("diagnostics.reportDemoScenario")}: ${scenario}`] : []),
        "",
        `Capabilities: ${mock.capabilities.join(", ")}`,
        "",
        `${t("diagnostics.reportRecentErrors")}:`,
        ...mock.errors.map((error) => `  ${error.time} [${error.src}] ${error.msg}`),
      );
    } else {
      const authority = viewDiag?.authority ?? viewEnv?.authority;
      const capList = viewCaps?.capabilities ?? [];
      lines.push(
        `${t("diagnostics.reportOmpVersion")}: ${viewRuntime?.runtimeVersion ?? "—"}`,
        `${t("diagnostics.reportUpstreamVersion")}: ${viewRuntime?.upstreamVersion ?? "—"}${viewRuntime?.upstreamCommit ? ` (${viewRuntime.upstreamCommit.slice(0, 7)})` : ""}`,
        `${t("diagnostics.reportRuntimeStatus")}: ${viewRuntime ? formatRuntimeConnectionLine(viewRuntime, translate) : t("diagnostics.cannotRead")}`,
        `${t("diagnostics.reportManagedInstall")}: ${viewEnv?.installer.status ?? "—"}${viewEnv?.installer.availableVersion ? ` · ${t("diagnostics.updatableTo", { version: viewEnv.installer.availableVersion })}` : ""}`,
        `${t("diagnostics.reportBackend")}: ${viewRuntime?.backend ?? "—"}`,
        `${t("diagnostics.reportPlatform")}: ${viewEnv ? `${viewEnv.platform} · ${viewEnv.arch}` : "—"}`,
        `${t("diagnostics.reportAuthority")}: ${authority ? `${authority.authorityId} · epoch ${authority.authorityEpoch}` : "—"}`,
        `${t("diagnostics.reportGeneratedAt")}: ${viewDiag?.generatedAt ? fmtDateTime(viewDiag.generatedAt) : "—"}`,
        "",
        `Capabilities (${capList.length}): ${capList.map((capability) => `${capability.id}@${capability.grade}`).join(", ") || "—"}`,
        "",
        `${t("diagnostics.reportDiagEntries")} (${viewDiag?.entries.length ?? 0}):`,
        ...(viewDiag?.entries ?? []).map((entry) => `  ${fmtTime(entry.occurredAt)} [${entry.level} · ${entry.scope}] ${formatDiagnosticEntryMessage(entry, translate)}`),
      );
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      show(t("diagnostics.diagReportCopied"), "copy");
    } catch {
      show(t("diagnostics.diagReportCopyFailed"), "alert-c");
    }
  }, [marks, preview, mock, scenario, viewRuntime, viewEnv, viewDiag, viewCaps, show, t, translate]);

  const copyVersion = useCallback(async (version: string) => {
    try {
      await navigator.clipboard.writeText(version);
      show(zh ? `已复制 ${version}` : `Copied ${version}`, "copy");
    } catch {
      show(zh ? "无法写入剪贴板" : "Could not write to the clipboard", "alert-c");
    }
  }, [show, zh]);

  const problems = (viewDiag?.entries ?? []).filter((entry) => entry.level === "error" || entry.level === "warning");
  const capList = viewCaps?.capabilities ?? [];
  const installer = viewEnv?.installer;
  const canReinstall = view.hero.showReinstall;
  const canRestart = runtimeCanRestart(viewRuntime);
  const tone = heroClass(view.hero.kind);
  const okChecks = view.checks.filter((check) => check.tone === "ok").length;
  const warnChecks = view.checks.filter((check) => check.tone === "warn").length;
  const failChecks = view.checks.length - okChecks - warnChecks;
  const healthPct = view.checks.length ? Math.round((okChecks / view.checks.length) * 100) : 0;
  const previewIssues = preview && scenario !== "ok" && scenario !== "fail";
  const issueCount = previewIssues ? mock.errors.length : problems.length;

  const managedSub = blocksLocalUpdate && installer?.status === "update-available" ? runtimeUpdateBlocker : installer?.status === "update-available" && installer.availableVersion
    ? t("diagnostics.updatableTo", { version: installer.availableVersion })
    : installer?.status === "not-installed" && installer.availableVersion
      ? t("diagnostics.localArtifact", { version: installer.availableVersion })
      : installer?.status === "failed"
        ? installer.message ?? t("diagnostics.installFailed")
        : installer?.status === "installed"
          ? t("diagnostics.isCurrentInstall")
          : t("diagnostics.noManagedInstall");
  const tiles: ReadonlyArray<{ key: string; icon: IconName; label: string; value: string; sub: string | undefined; copy: string | undefined; flag?: string }> = [
    { key: "managed", icon: "package", label: t("diagnostics.managedRuntimeTitle"), value: installer?.version ?? t("common.notInstalled"), sub: managedSub, copy: installer?.version, ...(installer?.status === "update-available" ? { flag: "update" } : installer?.status === "failed" ? { flag: "fail" } : {}) },
    { key: "running", icon: "cpu", label: t("diagnostics.runningRuntimeTitle"), value: viewRuntime?.runtimeVersion ?? "—", sub: viewRuntime ? formatRuntimeConnectionLine(viewRuntime, translate) : t("diagnostics.cannotReadConnection"), copy: viewRuntime?.runtimeVersion, ...(viewRuntime?.status === "connected" ? { flag: "live" } : viewRuntime ? { flag: "fail" } : {}) },
    { key: "upstream", icon: "branch", label: t("diagnostics.upstreamOmpTitle"), value: viewRuntime?.upstreamVersion ?? "—", sub: viewRuntime?.upstreamCommit ? viewRuntime.upstreamCommit.slice(0, 7) : t("diagnostics.noCommit"), copy: viewRuntime?.upstreamVersion },
  ];

  return (
    <div className="page-wide diag-page dx-page">
      <PageTabBar<"runtime" | "maintenance">
        id="diagnostics-workspace"
        ariaLabel={t("diagnostics.title")}
        value={workspaceTab}
        onChange={setWorkspaceTab}
        items={[
          { id: "runtime", icon: "pulse", label: resolvedLanguage === "zh" ? "运行环境" : "Runtime" },
          { id: "maintenance", icon: "settings", label: resolvedLanguage === "zh" ? "会话与维护" : "Sessions and maintenance" },
        ]}
      />
<WorkspacePanel id="diagnostics-workspace" name="runtime" active={workspaceTab==="runtime"}>
      <header className="dx-head">
        <div className="dx-head-copy">
          <span className="dx-eyebrow"><Icon name="pulse" extra="sm" />{viewEnv ? `${viewEnv.platform} · ${viewEnv.arch}` : "Runtime"}</span>
          <h1>{t("diagnostics.title")}</h1>
          <p className="muted small">{t("diagnostics.desc")}</p>
          {preview && marks ? <p className="tiny muted">{t("diagnostics.previewNote")}</p> : null}
        </div>
        <div className="dx-head-actions">
          {preview && marks ? (
            <button
              type="button"
              className="btn outline dx-scenario"
              onClick={() => {
                const index = PREVIEW_CYCLE.findIndex((item) => item.id === scenario);
                setScenario(PREVIEW_CYCLE[(index + 1) % PREVIEW_CYCLE.length]!.id);
              }}
            >
              {currentPreviewScenario ? t(currentPreviewScenario.labelKey) : ""}
            </button>
          ) : null}
          <button type="button" className="btn outline dx-check-btn" disabled={busy !== null} onClick={() => void checkUpdate(true)}>
            <Icon name="update" extra={`sm${busy?.kind === "check-update" ? " dx-spin" : ""}`} />{t("diagnostics.checkUpdate")}
          </button>
        </div>
      </header>

      <section
        className={`dx-hero tone-${tone}`}
        data-lit=""
        data-busy={busy !== null ? "" : undefined}
        aria-labelledby="diagHeroTitle"
        aria-busy={busy !== null}
      >
        <div className="dx-hero-light" aria-hidden="true"><i /><i /><i /></div>
        <div className="dx-orb" aria-hidden="true">
          <i className="dx-orb-ring" /><i className="dx-orb-ring" /><i className="dx-orb-ring" />
          <i className="dx-orb-radar" />
          <span className="dx-orb-core"><Icon name={heroIcon(view.hero.kind)} /></span>
        </div>
        <div className="dx-hero-copy">
          <div className="dx-hero-line">
            <span className="dx-hero-kicker">{heroWord(view.hero.kind, zh)}</span>
            <b id="diagHeroTitle">{view.hero.title}</b>
          </div>
          <div className="dx-hero-detail">{view.hero.detail}</div>
        </div>
        <div className="dx-hero-actions">
            <button type="button" className="btn primary dx-primary" disabled={busy !== null || (view.hero.primary === "update" && blocksLocalUpdate)} data-tip={view.hero.primary === "update" && blocksLocalUpdate ? runtimeUpdateBlocker : undefined} onClick={runPrimary}>
              <Icon name={primaryIcon(view.hero.primary)} extra={`sm${busy !== null ? " dx-spin" : ""}`} />
              {primaryLabel(view.hero.primary, busy, t)}
            </button>
            {view.hero.kind === "down" || view.hero.kind === "failed" ? (
              <button type="button" className="btn outline" disabled={busy !== null || !canReinstall} onClick={() => setConfirmReinstall(true)}>
                <Icon name="refresh" extra="sm" />{t("diagnostics.reinstall")}
              </button>
            ) : null}
        </div>
        <div className="dx-health" role="img" aria-label={zh ? `${okChecks}/${view.checks.length} 项检查通过` : `${okChecks} of ${view.checks.length} checks passing`}>
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <circle className="dx-health-track" cx="32" cy="32" r="27" pathLength={100} />
            <circle className="dx-health-arc" cx="32" cy="32" r="27" pathLength={100} style={{ "--p": healthPct } as CSSProperties} />
          </svg>
          <span className="dx-health-num" aria-hidden="true"><b>{okChecks}</b><small>/{view.checks.length}</small></span>
        </div>
      </section>

      {busy !== null ? (
        <ActionProgressBar label={busy.label} step={busy.step} steps={busy.steps} />
      ) : null}

      <div className="dx-tiles">
        {tiles.map((tile, index) => (
          <div className="dx-tile" key={tile.key} data-flag={tile.flag} style={{ "--i": index } as CSSProperties}>
            <span className="dx-tile-icon" aria-hidden="true"><Icon name={tile.icon} /></span>
            <div className="dx-tile-body">
              <div className="dv-k">{tile.label}</div>
              <div className="dv-v">{tile.value}</div>
              <div className="dv-s">{tile.sub}</div>
            </div>
            {tile.copy ? (
              <button type="button" className="icon-btn dx-tile-copy" aria-label={zh ? `复制${tile.label}版本号` : `Copy ${tile.label} version`} data-tip={zh ? "复制版本号" : "Copy version"} onClick={() => void copyVersion(tile.copy!)}>
                <Icon name="copy" extra="sm" />
              </button>
            ) : null}
          </div>
        ))}
      </div>

      <ProcessMemoryPanel enabled={workspaceTab === "runtime"} preview={preview} demo={preview && marks} />
      <ProcessDiagnosticsPane active={workspaceTab === "runtime"} client={client} context={nativeContext} />
      <PerfDiagnosticsPane client={client} sessionId={nativeContext?.sessionId} visible={workspaceTab === "runtime"} />
      <WorkspaceRecoveryPane client={recoveryClient ?? client} {...(onOpenRecoveryWorkspace ? { onOpenWorkspace: onOpenRecoveryWorkspace } : {})} {...(onChooseRemoteWorkspace ? { onChooseRemoteWorkspace } : {})} />

      <SessionBuildList
        provenance={preview ? PREVIEW_BUILD_PROVENANCE : buildProvenance}
        zh={resolvedLanguage === "zh"}
        demo={preview && marks}
      />

      {viewRuntime?.status === "disconnected" || viewRuntime?.status === "unavailable" ? (
        <div className="dx-kv" aria-label={t("diagnostics.disconnectDetailsAria")}>
          {formatRuntimeConnectionFacts(viewRuntime, translate).map((fact) => (
            <div className="dk" key={fact.label}>
              <div className="k">{fact.label}</div>
              <div className="v">{fact.value}</div>
            </div>
          ))}
        </div>
      ) : null}

      <section className="dx-panel">
        <header className="dx-panel-head">
          <span className="dx-panel-icon" aria-hidden="true"><Icon name="shield" extra="sm" /></span>
          <h3>{t("diagnostics.envCheckTitle")}</h3>
          <span className="dx-tally" aria-hidden="true">
            {okChecks ? <span className="tone-ok"><i />{okChecks}</span> : null}
            {warnChecks ? <span className="tone-warn"><i />{warnChecks}</span> : null}
            {failChecks ? <span className="tone-fail"><i />{failChecks}</span> : null}
          </span>
        </header>
        <div className="dx-checks" id="diagChecks">
          {view.checks.map((check, index) => {
            const checkTone = check.tone === "ok" ? "ok" : check.tone === "warn" ? "warn" : "fail";
            return (
              <div className={`dx-check tone-${checkTone}`} key={check.id} style={{ "--i": index } as CSSProperties}>
                <span className="dx-check-mark"><Icon name={checkTone === "ok" ? "check" : checkTone === "warn" ? "alert" : "x"} extra="sm" /></span>
                <span className="ck-name">{check.label}</span>
                <span className="ck-detail">{check.action === "update" && blocksLocalUpdate ? runtimeUpdateBlocker : check.detail}</span>
                <span className="ck-actions">
                  {check.action ? (
                    <button type="button" className="btn small outline" disabled={(busy !== null && check.action !== "problems") || (check.action === "update" && blocksLocalUpdate)} onClick={() => runCheckAction(check.action!)}>
                      {check.action === "install" ? t("common.install") : check.action === "update" ? t("common.update") : t("common.view")}
                    </button>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {confirmReinstall ? (
        <div className="dx-confirm" role="dialog" aria-labelledby="diagReinstallTitle" aria-modal="true">
          <span className="dx-confirm-icon" aria-hidden="true"><Icon name="alert" /></span>
          <div className="dx-confirm-copy">
            <div id="diagReinstallTitle" className="sr-label">{t("diagnostics.reinstallConfirmTitle")}</div>
            <p className="sr-desc">{t("diagnostics.reinstallConfirmDesc")}</p>
          </div>
          <div className="dx-confirm-acts">
            <button type="button" className="btn outline" onClick={() => setConfirmReinstall(false)}>{t("common.cancel")}</button>
            <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void installRuntime("reinstall")}>{t("diagnostics.confirmReinstall")}</button>
          </div>
        </div>
      ) : null}

      <section className="dx-panel">
        <header className="dx-panel-head">
          <span className="dx-panel-icon" aria-hidden="true"><Icon name="wrench" extra="sm" /></span>
          <h3>{t("diagnostics.maintenanceTitle")}</h3>
        </header>
        <div className="dx-group-label">{zh ? "Runtime 版本" : "Runtime versions"}</div>
        <div className="dx-actions">
          <ActionCard icon="update" label={t("diagnostics.checkUpdateLabel")} desc={t("diagnostics.checkUpdateDesc")}>
            <button type="button" className="btn outline" disabled={busy !== null} onClick={() => void checkUpdate(true)}>
              <Icon name="update" extra="sm" />{t("diagnostics.checkUpdateLabel")}
            </button>
          </ActionCard>
          {(runtimeUpdate?.plan === "available" || runtimeUpdate?.plan === "blocked") ? (
            <ActionCard icon="download" tone={runtimeUpdateBlocker ? "warn" : "accent"} label={`${t("diagnostics.updateRuntime")} · ${runtimeUpdate.runtimeVersion}`} desc={runtimeUpdateBlocker} descRole="status">
              <button type="button" className="btn outline" disabled={busy !== null || Boolean(runtimeUpdateBlocker)} onClick={() => void installRuntime("update")}>{t("common.update")}</button>
            </ActionCard>
          ) : null}
          <ActionCard icon="refresh" label={t("diagnostics.reinstallRuntimeLabel")} desc={t("diagnostics.reinstallRuntimeDesc")}>
            <button type="button" className="btn outline" disabled={busy !== null || !canReinstall} onClick={() => setConfirmReinstall(true)}>
              <Icon name="refresh" extra="sm" />{t("common.reinstall")}
            </button>
          </ActionCard>
          <ActionCard icon="folder" label={t("updates.importLocalDir")} desc={t("updates.importLocalHint")}>
            <button type="button" className="btn outline" disabled={busy !== null} onClick={() => void installRuntime("import")}>
              <Icon name="folder" extra="sm" />{t("updates.importLocalFile")}
            </button>
          </ActionCard>
          <ActionCard icon="rewind" label={zh ? "版本回滚" : "Rollback"} desc={zh ? "切回上一个已安装的 Runtime 版本" : "Switch back to the previously installed Runtime"}>
            <button type="button" className="btn outline" disabled={busy !== null || (!preview && !globalThis.ompStudioChrome?.rollbackRuntimeUpdate)} onClick={() => void maintainRuntime("rollback")}>{t("updates.rollbackRuntime")}</button>
          </ActionCard>
          <ActionCard icon="trash" label={zh ? "工件缓存" : "Artifact cache"} desc={zh ? "移除不再使用的旧版 Runtime 工件，释放磁盘空间" : "Remove old Runtime artifacts that are no longer used to free disk space"}>
            <button type="button" className="btn outline" disabled={busy !== null || (!preview && !globalThis.ompStudioChrome?.pruneRuntimeUpdates)} onClick={() => void maintainRuntime("prune")}>{t("updates.pruneOld")}</button>
          </ActionCard>
        </div>
        <div className="dx-group-label">{zh ? "进程与日志" : "Process and logs"}</div>
        <div className="dx-actions">
          <ActionCard icon="rotate" label={t("diagnostics.restartRuntimeLabel")} desc={t("diagnostics.restartRuntimeDesc")}>
            <button type="button" className="btn outline" disabled={busy !== null || !canRestart} onClick={() => setConfirmRestart(true)}>
              <Icon name="refresh" extra="sm" />{t("common.restart")}
            </button>
          </ActionCard>
          <ActionCard icon="copy" label={t("diagnostics.copyReportLabel")} desc={t("diagnostics.copyReportDesc")}>
            <button type="button" className="btn outline" onClick={() => void copyReport()}>
              <Icon name="copy" extra="sm" />{t("common.copy")}
            </button>
          </ActionCard>
          <ActionCard icon="export" label={t("diagnostics.exportLogsLabel")} desc={t("diagnostics.exportLogsDesc")}>
            <button type="button" className="btn outline" onClick={() => void exportLogs()}>
              <Icon name="export" extra="sm" />{t("common.export")}
            </button>
          </ActionCard>
          <ActionCard icon="folder-open" label={t("diagnostics.openLogsLabel")} desc={t("diagnostics.openLogsDesc", { fileManager: fileManagerName(t) })}>
            <button type="button" className="btn outline" onClick={() => void openLogDir()}>
              <Icon name="folder" extra="sm" />{t("common.open")}
            </button>
          </ActionCard>
        </div>
      </section>

      {confirmRestart ? (
        <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => { if (busy === null) setConfirmRestart(false); }}>
          <section
            className="modal create-project-modal create-branch-modal dx-restart-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="diagRestartTitle"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="create-project-head">
              <span className="dx-restart-icon" aria-hidden="true"><Icon name="rotate" /></span>
              <div className="dx-restart-copy">
                <span className="create-project-kicker">RUNTIME</span>
                <h2 id="diagRestartTitle">{t("diagnostics.restartConfirmTitle")}</h2>
                <p className="create-branch-sub">{t("diagnostics.restartConfirmDesc")}</p>
              </div>
              <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={busy !== null} onClick={() => setConfirmRestart(false)}><Icon name="x" /></button>
            </div>
            <div className="create-project-foot">
              <button type="button" className="btn outline" disabled={busy !== null} onClick={() => setConfirmRestart(false)}>{t("common.cancel")}</button>
              <button type="button" className="btn primary" autoFocus disabled={busy !== null} onClick={() => void restartRuntime()}>{t("diagnostics.confirmRestart")}</button>
            </div>
          </section>
        </div>
      ) : null}

      <section className="dx-panel" id="diagProblems">
        <header className="dx-panel-head">
          <span className={`dx-panel-icon${issueCount ? " is-alert" : ""}`} aria-hidden="true"><Icon name="alert-c" extra="sm" /></span>
          <h3>{t("diagnostics.recentIssuesTitle")}</h3>
          {issueCount ? <span className="dx-count" aria-hidden="true">{issueCount}</span> : null}
        </header>
        {issueCount ? (
          <ol className="dx-issues">
            {previewIssues ? mock.errors.map((error, index) => (
              <li className="dx-issue sev-error" key={`${error.time}-${error.src}`} style={{ "--i": index } as CSSProperties}>
                <span className="dx-issue-sev" role="img" aria-label={t("diagnostics.levelError")}><Icon name="alert-c" extra="sm" /></span>
                <span className="dx-issue-time mono">{error.time}</span>
                <span className="chip gray xs">{error.src}</span>
                <span className="dx-issue-msg">{error.msg}</span>
              </li>
            )) : problems.map((entry, index) => (
              <li className={`dx-issue ${entry.level === "error" ? "sev-error" : "sev-warning"}`} key={entry.entryId} style={{ "--i": index } as CSSProperties}>
                <span className="dx-issue-sev" role="img" aria-label={entry.level === "error" ? t("diagnostics.levelError") : t("diagnostics.levelWarning")}>
                  <Icon name={entry.level === "error" ? "alert-c" : "alert"} extra="sm" />
                </span>
                <span className="dx-issue-time mono">{fmtTime(entry.occurredAt)}</span>
                <span className="chip gray xs">{entry.scope}</span>
                <span className="dx-issue-msg">{formatDiagnosticEntryMessage(entry, translate)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="dx-allclear">
            <span className="dx-allclear-mark" aria-hidden="true"><Icon name="check" /></span>
            <span>{t("diagnostics.noRecentErrorsOrWarnings")}</span>
          </div>
        )}
      </section>

      <details className="dx-advanced">
        <summary data-marker="none"><Icon name="chevron-r" extra="sm" /> {t("diagnostics.advancedDetailsSummary")}<span className="dx-advanced-count mono" aria-hidden="true">{capList.length}</span></summary>
        <div className="dx-advanced-body">
          <div className="dx-caps">
            {capList.length ? capList.map((capability) => (
              <span key={capability.id} className={`chip ${GRADE_TONE[capability.grade] ?? "gray"}`} data-tip={`${capability.grade} · v${capability.version}`}>{capability.id}</span>
            )) : <span className="muted small">{t("diagnostics.noCapabilities")}</span>}
          </div>
          <div className="dx-console">
            <div className="dx-console-bar" aria-hidden="true"><i /><i /><i /><span className="mono">diagnostics.log</span></div>
            <div className="dx-console-body term">
              {preview ? mock.logs.map((line, index) => (
                <div key={index} className={line.tone === "err" ? "err" : "muted"}>{line.text}</div>
              )) : (viewDiag?.entries.length ? viewDiag.entries.map((entry) => (
                <div key={entry.entryId} className={entry.level === "error" ? "err" : entry.level === "warning" ? "warn" : "muted"}>
                  {`${fmtTime(entry.occurredAt)} [${entry.level} · ${entry.scope}] ${formatDiagnosticEntryMessage(entry, translate)}`}
                </div>
              )) : <div className="muted">{t("diagnostics.noRawLogEntries")}</div>)}
            </div>
          </div>
        </div>
      </details>

      <p className="dx-foot"><span className="dx-foot-dot" aria-hidden="true" />{t("diagnostics.lastChecked", { time: formatCheckedAt(viewDiag?.generatedAt, translate) })}</p>
      <ToastHost message={displayUpdateMessage(notice?.text ?? null, t)} icon={notice?.icon ?? "info"} onDismiss={dismissNotice} />
</WorkspacePanel>
<WorkspacePanel id="diagnostics-workspace" name="maintenance" active={workspaceTab==="maintenance"}><div className="mx-page"><NativeMaintenancePane client={client} sessionId={nativeContext?.sessionId} available={nativeContext?.available??false} capabilities={nativeContext?.capabilities} active={workspaceTab==="maintenance"}/><SessionCompressionPane client={client} context={nativeContext} visible={workspaceTab==="maintenance"} /></div></WorkspacePanel>
    </div>
  );
}

function ActionCard({ icon, label, desc, descRole, tone, children }: {
  icon: IconName;
  label: string;
  desc?: string | undefined;
  descRole?: "status";
  tone?: "accent" | "warn";
  children: ReactNode;
}) {
  return (
    <div className={`dx-action${tone ? ` tone-${tone}` : ""}`} data-lit="">
      <span className="dx-action-icon" aria-hidden="true"><Icon name={icon} /></span>
      <div className="dx-action-copy">
        <div className="sr-label">{label}</div>
        {desc ? <div className="sr-desc" {...(descRole ? { role: descRole } : {})}>{desc}</div> : null}
      </div>
      <div className="dx-action-ctl">{children}</div>
    </div>
  );
}
