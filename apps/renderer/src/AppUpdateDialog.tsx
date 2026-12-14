import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Brand } from "./brands";
import { AppIcon, Icon } from "./icons";
import { useI18n } from "./i18n";
import { PLATFORM } from "./platform";
import { usePreviewMode } from "./preview/PreviewContext";
import { applyPreviewUpdate, cancelPreviewUpdateDownload, startPreviewUpdateDownload, usePreviewUpdate } from "./preview/updatePreview";
import { componentMethodLabel, componentPhaseLabel, type AppUpdateComponents } from "./settings/appUpdate";
import "./styles/app-update.css";

/** macOS swaps the app bundle itself: there is no installer to download or launch. */
const UPDATE_COPY = PLATFORM === "darwin"
  ? { packageSize: "appUpdate.packageSizeMac", downloading: "appUpdate.downloadingMac" }
  : { packageSize: "appUpdate.packageSize", downloading: "appUpdate.downloading" };

type UpdateAction = () => void | Promise<unknown>;

export interface AppUpdateDialogProps {
  readonly update: {
    readonly component?: "app" | "runtime";
    readonly currentVersion: string;
    readonly version?: string | undefined;
    readonly name?: string | undefined;
    readonly releaseNotes?: string | undefined;
    readonly publishedAt?: string | undefined;
    readonly htmlUrl?: string | undefined;
    readonly downloadUrl?: string | undefined;
    readonly assetName?: string | undefined;
    readonly assetSize?: number | undefined;
    readonly plan?: "none" | "hot" | "full";
    readonly reason?: string | undefined;
    readonly blockedReason?: string | undefined;
    readonly manualInstallUrl?: string | undefined;
    readonly requiresSystemAuthorization?: boolean | undefined;
  };
  readonly preview?: boolean;
  readonly components?: AppUpdateComponents | null;
  readonly activeComponent?: "app" | "runtime" | null;
  readonly progressRatio?: number | undefined;
  readonly isDownloading?: boolean;
  readonly isApplying?: boolean;
  readonly checkError?: string | null;
  readonly downloadError?: string | null;
  readonly applyError?: string | null;
  readonly applyNotice?: string | null;
  readonly cancelError?: string | null;
  readonly receivedBytes?: number | undefined;
  readonly totalBytes?: number | undefined;
  readonly readyToApply?: boolean;
  readonly allTargetsReady?: boolean;
  readonly onClose: () => void;
  readonly onOpenComponents?: () => void;
  readonly onDownloadAndInstall?: UpdateAction;
  readonly onApply?: UpdateAction;
  readonly onSkip?: () => void | Promise<boolean>;
  readonly onCancel?: UpdateAction;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(isoStr?: string): string | undefined {
  if (!isoStr) return;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const REMARK_PLUGINS = [remarkGfm];

const RELEASE_NOTE_COMPONENTS: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: () => null,
  h1: ({ children }) => <h4>{children}</h4>,
  h2: ({ children }) => <h4>{children}</h4>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h4>{children}</h4>,
  h5: ({ children }) => <h4>{children}</h4>,
  h6: ({ children }) => <h4>{children}</h4>,
};

const ReleaseNotes = memo(function ReleaseNotes({ source }: { source: string }) {
  return (
    <div className="upd-notes-body">
      <ReactMarkdown skipHtml remarkPlugins={REMARK_PLUGINS} components={RELEASE_NOTE_COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
});

const COMPONENT_NAME = { app: "appUpdate.componentApp", runtime: "appUpdate.componentRuntime" } as const;
const FAILURE_LABEL = { check: "appUpdate.checkFailed", prepare: "appUpdate.downloadFailed", apply: "appUpdate.applyFailed", recovery: "appUpdate.applyFailed" } as const;

function ComponentUpdateRow({ part }: { part: AppUpdateComponents["app"] }) {
  const { t } = useI18n();
  const method = componentMethodLabel(part, t);
  const phase = part.phase;
  const busy = phase === "downloading" || phase === "verifying" || phase === "applying";
  const statusIcon = phase === "ready" ? "check" : phase === "failed" ? "alert-c" : busy ? "refresh" : phase === "cancelled" ? "x" : "clock";
  return (
    <li className="upd-component" data-component={part.component} data-phase={phase}>
      <span className="upd-component-icon"><Icon name={part.component === "app" ? "monitor" : "cpu"} extra="lg" /></span>
      <div className="upd-component-label">
        <strong>{t(COMPONENT_NAME[part.component])}</strong>
        <span className="mono">{part.currentVersion ? `v${part.currentVersion}` : "—"} → v{part.version}</span>
      </div>
      {method && <span className="upd-component-method">{method}</span>}
      <span className="upd-component-phase">
        <Icon name={statusIcon} extra={busy ? "sm upd-spin" : "sm"} />{componentPhaseLabel(part, t)}
      </span>
      {part.phase === "failed" && part.message && <p className="upd-component-note" role="alert"><Icon name="alert" extra="sm" /><span>{t(FAILURE_LABEL[part.errorStage ?? "prepare"])}: {part.message}</span></p>}
      {part.blockedReason && <p className="upd-component-note" role="status"><Icon name="lock" extra="sm" />{part.blockedReason}</p>}
      {part.manualInstallUrl && <p className="upd-component-note"><Icon name="info" extra="sm" />{t("appUpdate.linuxManualInstall")}</p>}
    </li>
  );
}

function openExternalUrl(url: string) {
  const openUrl = globalThis.ompStudioChrome?.openUrl;
  if (openUrl) return openUrl({ url });
  window.open(url, "_blank", "noopener,noreferrer");
}

function ReleaseLink({ url, onPreview }: { url: string; onPreview: (() => void) | undefined }) {
  const { t } = useI18n();
  const label = t("appUpdate.viewOnGithub");
  const attrs = { className: "icon-btn upd-gh", "aria-label": label, "data-tip": label };
  const icon = <Brand id="github" />;
  if (onPreview) return <button type="button" {...attrs} onClick={onPreview}>{icon}</button>;
  return <a {...attrs} href={url} target="_blank" rel="noreferrer noopener" onClick={event => { event.preventDefault(); void openExternalUrl(url); }}>{icon}</a>;
}

export function AppUpdateDialog(props: AppUpdateDialogProps): ReactNode {
  return props.preview ? <PreviewUpdateDialog {...props} /> : <UpdateDialogContent {...props} />;
}

function PreviewUpdateDialog(props: AppUpdateDialogProps) {
  const { state, demoAppliedNotice } = usePreviewUpdate();
  const [previewedLink, setPreviewedLink] = useState(false);
  // A manual installer is outside the simulated two-component transfer.
  const transfer = props.update.manualInstallUrl ? {} : {
    components: state.components, activeComponent: state.activeComponent, progressRatio: state.progressRatio,
    isDownloading: state.downloading, isApplying: state.applying, readyToApply: state.readyToApply,
    allTargetsReady: props.readyToApply ?? state.allTargetsReady,
  };
  return <UpdateDialogContent {...transfer} {...props}
    demoNotice={previewedLink ? "appUpdate.demoUpdate" : demoAppliedNotice ? "appUpdate.demoApplied" : null}
    onPreviewLink={() => setPreviewedLink(true)}
    onDownloadAndInstall={() => { setPreviewedLink(false); startPreviewUpdateDownload(); }}
    onApply={() => { setPreviewedLink(false); applyPreviewUpdate(); }}
    onCancel={cancelPreviewUpdateDownload}
    {...(props.onSkip && { onSkip: props.onClose })}
  />;
}

function UpdateDialogContent({
  update,
  preview = false,
  components,
  activeComponent,
  progressRatio,
  isDownloading = false,
  isApplying: applying = false,
  checkError,
  downloadError,
  applyError,
  applyNotice,
  cancelError,
  receivedBytes,
  totalBytes,
  readyToApply = false,
  allTargetsReady: ready = readyToApply,
  onClose,
  onOpenComponents,
  onDownloadAndInstall,
  onApply,
  onSkip,
  onCancel,
  onPreviewLink,
  demoNotice,
}: AppUpdateDialogProps & { onPreviewLink?: () => void; demoNotice?: "appUpdate.demoUpdate" | "appUpdate.demoApplied" | null }): ReactNode {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const dialog = useRef<HTMLElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [skipFailed, setSkipFailed] = useState(false);
  const downloading = isDownloading && !applying;
  const lockClose = applying;
  const actionDisabled = downloading || applying || submitting;
  const manualInstallUrl = update.manualInstallUrl;
  const parts = components ? [components.app, components.runtime].filter(part => part.version) : [];
  const dual = parts.length === 2;
  const readyPart = parts.find(part => part.phase === "ready");
  const singleMethod = !dual && parts[0] ? componentMethodLabel(parts[0], t) : undefined;
  const active = activeComponent ? components?.[activeComponent] : undefined;
  const received = components ? active?.receivedBytes : receivedBytes;
  const total = components ? active?.totalBytes : totalBytes;
  // Only the legacy path computes progress here. Unknown unified progress stays indeterminate.
  const ratio = progressRatio ?? (!components && total && total > 0 && received !== undefined ? Math.min(1, received / total) : undefined);
  const progressPct = ratio === undefined ? undefined : Math.round(ratio * 100);

  useLayoutEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !lockClose) {
        event.preventDefault();
        onClose();
      }
      if (event.key !== "Tab" || !dialog.current) return;
      const controls = dialog.current.querySelectorAll<HTMLElement>("button:enabled, a[href], [tabindex='0']");
      const first = controls[0], last = controls[controls.length - 1];
      const focus = document.activeElement;
      if (focus === dialog.current || !dialog.current.contains(focus) || focus === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, lockClose]);

  const prepareAction = manualInstallUrl ? onPreviewLink ?? (() => openExternalUrl(manualInstallUrl)) : onDownloadAndInstall;
  const primaryAction = update.blockedReason ? undefined : ready ? onApply : prepareAction;
  async function submit(action?: UpdateAction) {
    if (!action || actionDisabled) return;
    setSubmitting(true);
    setSkipFailed(false);
    try {
      const receipt = action(); // Acceptance is not readiness; only the snapshot changes the stage.
      if (receipt) await receipt;
    } finally {
      setSubmitting(false);
    }
  }

  // Each component owns its failure and blocker. Keep unrelated request errors visible.
  const rowFailure = (label: string, message: string) => dual && parts.some(p => p.phase === "failed" && p.message === message && FAILURE_LABEL[p.errorStage ?? "prepare"] === label);
  const rowBlocker = (message?: string | null) => dual && parts.some(p => p.blockedReason === message);
  const errors = ([
    ["appUpdate.checkFailed", checkError],
    ["appUpdate.downloadFailed", downloadError],
    ["appUpdate.applyFailed", applyError],
    ["appUpdate.cancelFailed", cancelError],
  ] as const).filter(([label, message]) => message && !rowFailure(label, message));
  const failed = skipFailed || errors.length > 0 || parts.some(p => p.phase === "failed");
  const stage = applying ? "applying" : downloading ? "downloading" : failed ? "error"
    : update.blockedReason || applyNotice ? "blocked" : ready ? "ready" : "idle";
  const isRuntime = update.component === "runtime";
  const manageLabel = zh ? "管理可选组件" : "Manage optional components";
  const verifying = active?.phase === "verifying";
  const date = formatDate(update.publishedAt);
  const statusLabel = {
    idle: "appUpdate.dialogTitle",
    ready: "appUpdate.readyToRestartShort",
    downloading: verifying ? "appUpdate.phaseVerifying" : "appUpdate.phaseDownloading",
    applying: "appUpdate.restarting",
    blocked: "appUpdate.onHold",
    error: "appUpdate.attention",
  }[stage];
  const retry = downloadError || parts.some(part => part.phase === "failed" && part.errorStage === "prepare");
  const primaryText = t(applying ? (update.requiresSystemAuthorization ? "appUpdate.waitingAuthorization" : "appUpdate.restarting")
    : downloading ? (verifying ? "appUpdate.phaseVerifying" : "updates.downloading")
    : ready ? "updates.applyAndRestart"
    : manualInstallUrl ? "appUpdate.downloadInstaller"
    : retry ? "appUpdate.retryDownload" : "appUpdate.downloadAndInstall");
  const primaryIcon = applying || ready ? "refresh" : manualInstallUrl ? "external" : "download";
  const progressLabel = t(dual ? "appUpdate.overallProgress" : verifying ? "appUpdate.phaseVerifying" : components ? "updates.downloading" : UPDATE_COPY.downloading);
  const notes = update.releaseNotes?.trim();
  const showBytes = received !== undefined && (received > 0 || (total ?? 0) > 0);

  return createPortal(
    <div className="modal-backdrop create-project-backdrop upd-backdrop" role="presentation" onMouseDown={lockClose ? undefined : onClose}>
      <section
        ref={dialog}
        tabIndex={-1}
        className="modal upd-modal"
        data-stage={stage}
        role="dialog"
        aria-modal="true"
        aria-labelledby="appUpdateTitle"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="upd-hero">
          <div className="upd-aurora" aria-hidden="true" />
          <div className="upd-grid" aria-hidden="true" />
          <div className="upd-badge" aria-hidden="true">
            {isRuntime ? <Icon name="cpu" /> : <AppIcon size={64} />}
            {stage === "ready" && <span className="upd-verified"><Icon name="check" /></span>}
          </div>
          <div className="upd-hero-copy">
            <div className="upd-kicker" aria-live="polite">
              {t(statusLabel)}{preview && marks ? ` ${t("appUpdate.demoUpdate")}` : ""}
            </div>
            <h2 id="appUpdateTitle">
              {update.name || (update.version ? `OMP Studio v${update.version}` : "OMP Studio")}
            </h2>
            <div className="upd-meta">
              {!dual && update.currentVersion && <span>{t("appUpdate.currentVersion")} <b className="mono">v{update.currentVersion}</b></span>}
              {date && <span><Icon name="clock" extra="sm" />{t("appUpdate.releaseDate")} {date}</span>}
              {update.assetSize ? <span><Icon name="package" extra="sm" />{t(UPDATE_COPY.packageSize)} {formatBytes(update.assetSize)}</span> : null}
              {singleMethod && <span><Icon name="download" extra="sm" />{singleMethod}</span>}
            </div>
          </div>
          {!lockClose && (
            <button type="button" className="icon-btn upd-close" aria-label={t("common.close")} onClick={onClose}>
              <Icon name="x" />
            </button>
          )}
        </header>

        <div className="upd-body" tabIndex={0}>
          {!dual && manualInstallUrl && !ready ? <p className="upd-callout tone-info"><Icon name="info" extra="sm" /><span>{t("appUpdate.linuxManualInstall")}</span></p> : null}
          {update.plan === "full" && update.reason !== "restart-update" ? <p className="upd-callout tone-info"><Icon name="package" extra="sm" /><span>{t("updates.fullInstallerRequired")}{update.reason ? ` · ${update.reason}` : ""}</span></p> : null}
          {readyToApply && update.requiresSystemAuthorization ? <p className="upd-callout tone-warn"><Icon name="shield" extra="sm" /><span>{t("appUpdate.systemAuthorization")}</span></p> : null}

          {downloading && (
            <div className="upd-progress" data-indeterminate={progressPct === undefined ? "" : undefined}>
              <div className="upd-progress-copy">
                <span>{progressLabel}</span>
                {progressPct !== undefined && <span className="upd-progress-pct mono">{progressPct}%</span>}
              </div>
              <div className="upd-progress-track" role="progressbar" aria-label={progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct}>
                <div className="upd-progress-fill" style={{ width: progressPct === undefined ? "100%" : `${progressPct}%` }}>
                  <i className="upd-progress-sheen" />
                  <i className="upd-progress-head" />
                </div>
              </div>
              {showBytes && <div className="upd-progress-bytes mono">{dual && active && `${t(COMPONENT_NAME[active.component])} · `}{formatBytes(received)}{total ? ` / ${formatBytes(total)}` : ""}</div>}
            </div>
          )}
          {dual && <ul className="upd-components">{parts.map(part => <ComponentUpdateRow key={part.component} part={part} />)}</ul>}
          {readyToApply && readyPart && !ready && !downloading && !applying && onApply && (
            <button type="button" className="btn outline upd-partial-apply" disabled={submitting} onClick={() => void submit(onApply)}>
              <Icon name="refresh" extra="sm" />{t("appUpdate.applyReadyComponent", { component: t(COMPONENT_NAME[readyPart.component]) })}
            </button>
          )}

          {skipFailed && <p className="upd-callout tone-error" role="alert"><Icon name="alert" extra="sm" />{t("appUpdate.skipFailed")}</p>}
          {errors.map(([label, message]) => (
            <div key={label} className="upd-callout tone-error" role="alert">
              <Icon name="alert" extra="sm" />
              <span>{t(label)}: {message}</span>
            </div>
          ))}

          {update.blockedReason && !rowBlocker(update.blockedReason) ? <p className="upd-callout tone-warn" role="status"><Icon name="lock" extra="sm" /><span>{update.blockedReason}</span></p> : null}
          {applyNotice && applyNotice !== update.blockedReason && !rowBlocker(applyNotice) ? <p className="upd-callout tone-info" role="status"><Icon name="info" extra="sm" /><span>{applyNotice}</span></p> : null}
          {applying ? <p className="upd-callout tone-accent is-working" role="status"><Icon name="refresh" extra="sm upd-spin" /><span>{t(update.requiresSystemAuthorization ? "appUpdate.waitingAuthorization" : "appUpdate.restarting")}</span></p> : null}
          {demoNotice && marks && <p className="upd-callout tone-ok"><Icon name="check" extra="sm" /><span>{t(demoNotice)}</span></p>}

          {notes && (
            <section className="upd-notes">
              <h3><Icon name="sparkles" />{t("appUpdate.releaseNotes")}</h3>
              <ReleaseNotes source={notes} />
            </section>
          )}
          {!notes && !dual && !update.htmlUrl && <p className="upd-notes-empty">{t("appUpdate.noReleaseNotes")}</p>}
        </div>

        <footer className="upd-foot">
          <div className="upd-links">
            {update.htmlUrl && <ReleaseLink url={update.htmlUrl} onPreview={onPreviewLink} />}
            {!isRuntime && onOpenComponents && (
              <button type="button" className="btn upd-feature" disabled={lockClose} onClick={onOpenComponents}
                aria-label={manageLabel} data-tip={downloading ? manageLabel : zh ? "按需管理文档预览组件" : "Manage document preview components"}>
                <Icon name="doc" /><span>{manageLabel}</span><Icon name="chevron-r" extra="sm" />
              </button>
            )}
          </div>

          <div className="upd-actions">
            {downloading && onCancel ? <button type="button" className="btn danger" onClick={() => void onCancel()}>{t("common.cancel")}</button> : null}
            {onSkip && !readyToApply && !isRuntime && (
              <button type="button" className="btn" disabled={actionDisabled}
                onClick={() => void submit(async () => setSkipFailed(await onSkip() === false))}>
                {t("updates.skipVersion")}
              </button>
            )}
            <button type="button" className="btn outline" disabled={lockClose} onClick={onClose}>
              {t(downloading ? "appUpdate.downloadInBackground" : "appUpdate.remindLater")}
            </button>
            <button
              type="button"
              className="btn primary upd-primary"
              disabled={actionDisabled || !primaryAction}
              onClick={() => void submit(primaryAction)}
            >
              <Icon name={primaryIcon} extra={applying ? "upd-spin" : ""} />
              <span>{primaryText}</span>
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
