import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Brand } from "./brands";
import { AppIcon, Icon } from "./icons";
import { useI18n } from "./i18n";
import { PLATFORM } from "./platform";
import { usePreviewMode } from "./preview/PreviewContext";
import "./styles/app-update.css";

/** macOS swaps the app bundle itself: there is no installer to download or launch. */
const UPDATE_COPY = PLATFORM === "darwin"
  ? { packageSize: "appUpdate.packageSizeMac", downloading: "appUpdate.downloadingMac" }
  : { packageSize: "appUpdate.packageSize", downloading: "appUpdate.downloading" };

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
  readonly onClose: () => void;
  readonly onOpenComponents?: () => void;
  readonly onDownloadAndInstall?: () => Promise<boolean | void>;
  readonly onApply?: () => Promise<boolean>;
  readonly onSkip?: () => Promise<void>;
  readonly onCancel?: () => Promise<void>;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(isoStr?: string): string {
  if (!isoStr) return "—";
  try {
    const d = new Date(isoStr);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  } catch {
    return isoStr;
  }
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

function ReleaseNotes({ source }: { source: string }) {
  return (
    <div className="upd-notes-body">
      <ReactMarkdown skipHtml remarkPlugins={REMARK_PLUGINS} components={RELEASE_NOTE_COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
}

export function AppUpdateDialog({
  update,
  preview = false,
  isDownloading = false,
  isApplying = false,
  checkError = null,
  downloadError = null,
  applyError = null,
  applyNotice = null,
  cancelError = null,
  receivedBytes,
  totalBytes,
  readyToApply = false,
  onClose,
  onOpenComponents,
  onDownloadAndInstall,
  onApply,
  onSkip,
  onCancel,
}: AppUpdateDialogProps): ReactNode {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const [operation, setOperation] = useState<"download" | "apply" | null>(null);
  const downloading = isDownloading || operation === "download";
  const applying = isApplying || operation === "apply";
  const busy = downloading || applying;
  const [simulatedProgress, setSimulatedProgress] = useState(0);
  const [notice, setNotice] = useState<{ key: "appUpdate.demoUpdate" | "appUpdate.demoApplied" | "appUpdate.restarting" | "updates.readyToApply"; demo?: boolean } | null>(null);
  const statusMessage = notice ? t(notice.key) + (notice.demo && marks ? ` ${t("appUpdate.demoUpdate")}` : "") : null;
  const [previewReady, setPreviewReady] = useState(false);
  const ready = preview ? previewReady : readyToApply;
  const manualInstallUrl = update.manualInstallUrl;

  const progressPct = preview
    ? simulatedProgress
    : totalBytes && totalBytes > 0 && receivedBytes !== undefined
      ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
      : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const previewTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    return () => {
      for (const id of previewTimersRef.current) clearTimeout(id);
      previewTimersRef.current = [];
    };
  }, []);

  const handleDownload = useCallback(async () => {
    if (busy || update.blockedReason) return;
    setNotice(null);
    if (manualInstallUrl && !ready) {
      if (preview) { if (marks) setNotice({ key: "appUpdate.demoUpdate" }); return; }
      const openUrl = globalThis.ompStudioChrome?.openUrl;
      if (openUrl) await openUrl({ url: manualInstallUrl });
      else window.open(manualInstallUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (preview) {
      if (previewReady) {
        setOperation("apply");
        previewTimersRef.current.push(setTimeout(() => {
          setOperation(null);
          setPreviewReady(false);
          if (marks) setNotice({ key: "appUpdate.demoApplied" });
        }, 600));
        return;
      }
      setOperation("download");
      setSimulatedProgress(20);
      const timers = previewTimersRef.current;
      timers.length = 0;
      timers.push(setTimeout(() => setSimulatedProgress(60), 600));
      timers.push(setTimeout(() => setSimulatedProgress(100), 1200));
      timers.push(setTimeout(() => {
        setOperation(null);
        setPreviewReady(true);
        setNotice({ key: "updates.readyToApply", demo: true });
      }, 1600));
      return;
    }
    const action = ready ? onApply : onDownloadAndInstall;
    if (action) {
      setOperation(ready ? "apply" : "download");
      try {
        const ok = await action();
        if (ok) {
          setNotice({ key: ready ? "appUpdate.restarting" : "updates.readyToApply" });
        }
      } finally {
        setOperation(null);
      }
    }
  }, [busy, marks, preview, previewReady, ready, onApply, onDownloadAndInstall, update.blockedReason, manualInstallUrl]);

  const openGithub = useCallback((event: ReactMouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const url = update.htmlUrl ?? "https://github.com/the-snowpear/omp-studio/releases";
    const openUrl = globalThis.ompStudioChrome?.openUrl;
    if (openUrl !== undefined) {
      void openUrl({ url });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }, [update.htmlUrl]);

  const errors = ([
    ["appUpdate.checkFailed", checkError],
    ["appUpdate.downloadFailed", downloadError],
    ["appUpdate.applyFailed", applyError],
    ["appUpdate.cancelFailed", cancelError],
  ] as const).filter(([, message]) => Boolean(message));
  const stage = applying ? "applying" : downloading ? "downloading" : ready ? "ready" : errors.length ? "error" : update.blockedReason ? "blocked" : "idle";
  const isRuntime = update.component === "runtime";
  const primaryText = applying
    ? t(update.requiresSystemAuthorization ? "appUpdate.waitingAuthorization" : "appUpdate.restarting")
    : downloading ? t("updates.downloading") : ready ? t("updates.applyAndRestart") : manualInstallUrl ? t("appUpdate.downloadInstaller") : t("appUpdate.downloadAndInstall");
  const primaryIcon = applying ? "refresh" : downloading ? "download" : ready ? "rotate" : manualInstallUrl ? "external" : "download";
  const notes = update.releaseNotes?.trim();
  const showBytes = !preview && downloading && receivedBytes !== undefined && totalBytes !== undefined && totalBytes > 0;

  return createPortal(
    <div className="modal-backdrop create-project-backdrop upd-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
      <section
        className="modal upd-modal"
        data-stage={stage}
        role="dialog"
        aria-modal="true"
        aria-labelledby="appUpdateTitle"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="upd-hero">
          <div className="upd-aurora" aria-hidden="true"><i /><i /><i /></div>
          <div className="upd-grid" aria-hidden="true" />

          <div className="upd-hero-top">
            <span className="upd-kicker">
              <span className="upd-kicker-dot" aria-hidden="true" />
              {`${t("appUpdate.dialogTitle")}${preview && marks ? ` ${t("appUpdate.demoUpdate")}` : ""}`}
            </span>
            {!busy && (
              <button type="button" className="icon-btn upd-close" aria-label={t("common.close")} onClick={onClose}>
                <Icon name="x" />
              </button>
            )}
          </div>

          <div className="upd-hero-main">
            <div className="upd-badge" aria-hidden="true">
              <span className="upd-badge-glow" />
              <span className="upd-badge-orbit" />
              <span className="upd-badge-core" key={ready ? "ready" : "idle"}>
                {ready && !applying ? <Icon name="check" /> : isRuntime ? <Icon name="cpu" /> : <AppIcon className="upd-badge-app" size={44} />}
              </span>
            </div>
            <div className="upd-hero-copy">
              <h2 id="appUpdateTitle">
                {update.name || (update.version ? `OMP Studio v${update.version}` : "OMP Studio")}
              </h2>
              <div className="upd-versions">
                <span className="upd-ver is-from">
                  <small>{t("appUpdate.currentVersion")}</small>
                  <b className="mono">{update.currentVersion ? `v${update.currentVersion}` : "—"}</b>
                </span>
                <span className="upd-ver-arrow" aria-hidden="true"><i /><Icon name="arrow-r" extra="sm" /></span>
                <span className="upd-ver is-to">
                  <small>{t("appUpdate.latestVersion")}</small>
                  <b className="mono">{update.version ? `v${update.version}` : "—"}</b>
                </span>
              </div>
            </div>
          </div>

          <div className="upd-meta">
            <span className="upd-chip"><Icon name="clock" extra="sm" />{t("appUpdate.releaseDate")} · {formatDate(update.publishedAt)}</span>
            {update.assetSize ? <span className="upd-chip"><Icon name="package" extra="sm" />{t(UPDATE_COPY.packageSize)} · {formatBytes(update.assetSize)}</span> : null}
            <span className="upd-chip"><Icon name={isRuntime ? "server" : "monitor"} extra="sm" />{isRuntime ? "Runtime" : zh ? "桌面应用" : "Desktop app"}</span>
            {ready && !applying ? <span className="upd-chip is-ready"><Icon name="check" extra="sm" />{zh ? "已就绪" : "Ready"}</span> : null}
          </div>
        </header>

        <div className="upd-body">
          {manualInstallUrl && !ready ? <p className="upd-callout tone-info"><Icon name="info" extra="sm" /><span>{t("appUpdate.linuxManualInstall")}</span></p> : null}
          {update.plan === "full" && update.reason !== "restart-update" ? <p className="upd-callout tone-info"><Icon name="package" extra="sm" /><span>{t("updates.fullInstallerRequired")}{update.reason ? ` · ${update.reason}` : ""}</span></p> : null}
          {ready && !applying ? <p className="upd-callout tone-ok"><Icon name="check" extra="sm" /><span>{t("updates.readyToApply")}</span></p> : null}
          {ready && update.requiresSystemAuthorization ? <p className="upd-callout tone-warn"><Icon name="shield" extra="sm" /><span>{t("appUpdate.systemAuthorization")}</span></p> : null}

          <div className="upd-notes">
            <div className="upd-notes-head">
              <Icon name="sparkles" extra="sm" />
              <span>{t("appUpdate.releaseNotes")}</span>
            </div>
            <div className="upd-notes-scroll">
              {notes ? <ReleaseNotes source={notes} /> : <p className="upd-notes-empty">{t("appUpdate.noReleaseNotes")}</p>}
            </div>
          </div>

          {!isRuntime && onOpenComponents ? (
            <div className="upd-feature">
              <span className="upd-feature-icon" aria-hidden="true"><Icon name="doc" /></span>
              <p>{zh ? "按需管理文档预览组件。" : "Manage document preview components when needed."}</p>
              <button type="button" className="btn small outline" disabled={busy} onClick={onOpenComponents}>{zh ? "管理可选组件" : "Manage optional components"}</button>
            </div>
          ) : null}

          {errors.map(([label, message]) => (
            <div key={label} className="upd-callout tone-error" role="alert">
              <Icon name="alert" extra="sm" />
              <span>{t(label)}: {message}</span>
            </div>
          ))}

          {update.blockedReason ? <p className="upd-callout tone-warn" role="status"><Icon name="lock" extra="sm" /><span>{update.blockedReason}</span></p> : null}
          {applyNotice && applyNotice !== update.blockedReason ? <p className="upd-callout tone-info" role="status"><Icon name="info" extra="sm" /><span>{applyNotice}</span></p> : null}
          {applying ? <p className="upd-callout tone-accent is-working" role="status"><Icon name="refresh" extra="sm upd-spin" /><span>{t(update.requiresSystemAuthorization ? "appUpdate.waitingAuthorization" : "appUpdate.restarting")}</span></p> : null}

          {statusMessage ? (
            <div className="upd-callout tone-ok">
              <Icon name="check" extra="sm" />
              <span>{statusMessage}</span>
            </div>
          ) : null}

          {downloading ? (
            <div className="upd-progress" data-indeterminate={progressPct === null ? "" : undefined}>
              <div className="upd-progress-copy">
                <span>{t(UPDATE_COPY.downloading)}</span>
                {progressPct !== null ? <span className="upd-progress-pct mono">{progressPct}%</span> : null}
              </div>
              <div className="upd-progress-track">
                <div className="upd-progress-fill" style={{ width: progressPct !== null ? `${Math.max(2, progressPct)}%` : "100%" }}>
                  <i className="upd-progress-sheen" />
                  <i className="upd-progress-head" />
                </div>
              </div>
              {showBytes ? <div className="upd-progress-bytes mono">{formatBytes(receivedBytes)} / {formatBytes(totalBytes)}</div> : null}
            </div>
          ) : null}
        </div>

        <footer className="upd-foot">
          {update.htmlUrl ? (
            <a
              className="icon-btn lg upd-gh"
              href={update.htmlUrl}
              target="_blank"
              rel="noreferrer noopener"
              aria-label={t("appUpdate.viewOnGithub")}
              data-tip={t("appUpdate.viewOnGithub")}
              onClick={openGithub}
            >
              <Brand id="github" />
            </a>
          ) : null}

          <div className="upd-actions">
            {downloading && onCancel ? <button type="button" className="btn upd-ghost" onClick={() => void onCancel()}>{t("common.cancel")}</button> : null}
            {onSkip && !ready && !isRuntime ? <button type="button" className="btn upd-ghost" disabled={busy} onClick={() => void onSkip()}>{t("updates.skipVersion")}</button> : null}
            <button type="button" className="btn outline" disabled={busy} onClick={onClose}>
              {t("appUpdate.remindLater")}
            </button>
            <button
              type="button"
              className="btn primary upd-primary"
              disabled={busy || Boolean(update.blockedReason) || (!preview && !(ready ? onApply : manualInstallUrl || onDownloadAndInstall))}
              autoFocus
              onClick={handleDownload}
            >
              <Icon name={primaryIcon} extra={applying ? "sm upd-spin" : "sm"} />
              <span>{primaryText}</span>
              <i className="upd-primary-sheen" aria-hidden="true" />
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
