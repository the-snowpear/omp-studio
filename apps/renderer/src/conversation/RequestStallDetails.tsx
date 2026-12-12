import { useEffect, useRef, useState } from "react";
import type { RequestStallState } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { DemoMark, formatElapsed } from "../client/Runtime195Context";
import "../client/runtime195.css";
import "./requestStallDetails.css";

export function stallDiagnosticsText(stall: RequestStallState, now: number): string {
  return JSON.stringify({ ...stall, capturedAt: new Date(now).toISOString() }, null, 2);
}

/**
 * The model request has gone quiet. Says how long and why we think so, then
 * offers the three things worth doing: look at the live request, copy the
 * diagnostics, or abort and retry (F5 / Alt+R).
 */
export function RequestStallDetails({ stall, now, demo = false, marks = true, canRetry, retryReason, onOpenDebug, onAbortAndRetry }: {
  stall: RequestStallState;
  now: number;
  demo?: boolean;
  marks?: boolean;
  canRetry: boolean;
  retryReason?: string | undefined;
  onOpenDebug: () => void;
  onAbortAndRetry: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const retryRef = useRef<() => void>(() => undefined);
  const retry = () => {
    if (!canRetry || busy) return;
    setBusy(true); setError(null);
    onAbortAndRetry().catch(cause => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy(false));
  };
  retryRef.current = retry;
  useEffect(() => {
    const view = root.current?.ownerDocument.defaultView;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "F5" || (event.altKey && (event.key === "r" || event.key === "R"))) { event.preventDefault(); retryRef.current(); }
    };
    view?.addEventListener("keydown", onKey);
    return () => view?.removeEventListener("keydown", onKey);
  }, []);
  const silent = Math.max(stall.silentMs, now - stall.stalledSince);
  const nextRetry = stall.retry ? Math.max(0, stall.retry.nextRetryAt - now) : undefined;
  return (
    <div className={`rsd phase-${stall.phase}`} ref={root} role="status" aria-live="polite">
      <div className="rsd-head">
        <span className="rsd-icon" aria-hidden="true"><Icon name="clock" extra="sm" /></span>
        <span className="rsd-title">{t(`r195.stall.phase.${stall.phase}`)}</span>
        <span className="rsd-silent">{t("r195.stall.silentFor", { time: formatElapsed(silent) })}</span>
        {demo ? <DemoMark marks={marks} /> : null}
        <button type="button" className="r195-btn ghost rsd-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {open ? t("r195.stall.hide") : t("r195.common.details")}<Icon name={open ? "chevron-u" : "chevron-d"} extra="xs" />
        </button>
      </div>
      <div className="rsd-metrics">
        <span>{t("r195.stall.keepalive", { count: stall.keepaliveCount })}</span>
        <span>{t("r195.stall.events", { count: stall.eventCount })}</span>
        {stall.eventsPerSecond !== undefined ? <span>{t("r195.stall.rate", { rate: stall.eventsPerSecond.toFixed(1) })}</span> : null}
        {stall.retry ? (
          <span className="rsd-retry">
            {stall.retry.maxAttempts === undefined
              ? t("r195.stall.retryOpen", { attempt: stall.retry.attempt })
              : t("r195.stall.retryOf", { attempt: stall.retry.attempt, max: stall.retry.maxAttempts })}
            {nextRetry !== undefined ? ` · ${t("r195.stall.nextIn", { time: formatElapsed(nextRetry) })}` : ""}
            {stall.retry.status !== undefined ? ` · HTTP ${stall.retry.status}` : ""}
          </span>
        ) : null}
      </div>
      {open ? (
        <div className="rsd-body">
          {stall.retry?.message ? <div className="rsd-message r195-mono">{stall.retry.message}</div> : null}
          {stall.timeline && stall.timeline.length > 0 ? (
            <ol className="rsd-timeline">
              {stall.timeline.slice(-8).map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <span className="rsd-at">{t("r195.stall.ago", { time: formatElapsed(now - entry.at) })}</span>
                  <span className="rsd-kind">{entry.kind}</span>
                  {entry.detail ? <span className="rsd-detail">{entry.detail}</span> : null}
                </li>
              ))}
            </ol>
          ) : <div className="r195-empty">{t("r195.stall.noTimeline")}</div>}
          {stall.requestId ? <div className="rsd-id r195-mono">request {stall.requestId}</div> : null}
        </div>
      ) : null}
      <div className="rsd-actions">
        <button type="button" className="r195-btn" onClick={onOpenDebug}><Icon name="console" extra="sm" />{t("r195.stall.openDebug")}</button>
        <button type="button" className="r195-btn" onClick={() => {
          void root.current?.ownerDocument.defaultView?.navigator.clipboard?.writeText(stallDiagnosticsText(stall, now)).then(() => {
            setCopied(true); root.current?.ownerDocument.defaultView?.setTimeout(() => setCopied(false), 1600);
          });
        }}><Icon name={copied ? "check" : "copy"} extra="sm" />{copied ? t("r195.common.copied") : t("r195.stall.copy")}</button>
        <button type="button" className="r195-btn primary" disabled={!canRetry || busy} data-tip={canRetry ? "F5 · Alt+R" : retryReason} onClick={retry}>
          <Icon name="refresh" extra="sm" />{busy ? t("r195.stall.retrying") : t("r195.stall.abortRetry")}
          <kbd className="rsd-kbd" aria-hidden="true">F5</kbd>
        </button>
      </div>
      {error ? <div className="r195-error">{error}</div> : null}
    </div>
  );
}
