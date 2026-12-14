import { useRef, useState, type KeyboardEvent } from "react";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { MarkdownText } from "../conversation/markdown";
import { DemoMark, formatElapsed } from "../client/Runtime195Context";
import { TanFollowUpCard } from "./TanFollowUpCard";
import "../client/runtime195.css";
import "./tan.css";

export interface TanActions {
  /** Ask a finished /tan a follow-up; runs inside the tan, the main agent stays asleep. */
  followUp(tan: TanSessionView, text: string): Promise<void>;
  abort(tan: TanSessionView): Promise<void>;
  /** Pop the tan out to its own Dock window. */
  popOut?(tan: TanSessionView): void;
}

const STATUS_TONE: Record<TanSessionView["status"], string> = {
  running: "blue", completed: "green", parked: "amber", aborted: "", failed: "red",
};

/**
 * A `/tan` side task, inline in the conversation or inside its Dock window.
 * Running: the live activity line. Finished: the report, then follow-ups.
 */
export function TanCard({ tan, now, actions, variant = "inline", demo = false, marks = true, disabledReason }: {
  tan: TanSessionView;
  now: number;
  actions: TanActions;
  variant?: "inline" | "panel";
  demo?: boolean;
  marks?: boolean;
  /** Set when the Runtime cannot act on tans (older Runtime, offline). */
  disabledReason?: string | undefined;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(variant === "panel" || tan.status !== "completed");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"ask" | "abort" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const started = Date.parse(tan.startedAt);
  const elapsed = tan.durationMs ?? (Number.isFinite(started) ? (tan.completedAt ? Date.parse(tan.completedAt) : now) - started : undefined);
  const running = tan.status === "running";
  const followRunning = tan.followUps.some(entry => entry.status === "running");
  const run = (kind: "ask" | "abort", job: () => Promise<void>) => {
    setBusy(kind); setError(null);
    job().catch(cause => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy(null));
  };
  const send = () => {
    const text = draft.trim();
    if (!text || disabledReason || !tan.canFollowUp || followRunning) return;
    run("ask", () => actions.followUp(tan, text).then(() => setDraft("")));
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
  };
  return (
    <section className={`tan-card variant-${variant} status-${tan.status}`} aria-label={t("r195.tan.aria", { name: tan.name })}>
      <header className="tan-head">
        <button type="button" className="tan-head-main" aria-expanded={expanded} onClick={() => setExpanded(value => !value)} disabled={variant === "panel"}>
          <span className="tan-badge" aria-hidden="true"><Icon name="sparkles" extra="sm" /></span>
          <span className="tan-name">/tan · {tan.name}</span>
          <span className={`r195-pill ${STATUS_TONE[tan.status]}`}>
            {running ? <span className="tan-dot" aria-hidden="true" /> : null}
            {t(`r195.tan.status.${tan.status}`)}
          </span>
          {elapsed !== undefined ? <span className="tan-meta">{formatElapsed(elapsed)}</span> : null}
          {tan.usage ? <span className="tan-meta">{t("r195.tan.tokens", { count: tan.usage.tokens.toLocaleString() })}</span> : null}
          {demo ? <DemoMark marks={marks} /> : null}
          {variant === "inline" ? <Icon name={expanded ? "chevron-u" : "chevron-d"} extra="xs" /> : null}
        </button>
        <div className="tan-tools">
          {variant === "inline" && actions.popOut ? (
            <button type="button" className="r195-btn ghost icon-only" data-tip={t("r195.tan.popOut")} aria-label={t("r195.tan.popOut")} onClick={() => actions.popOut?.(tan)}>
              <Icon name="new-tab" extra="sm" />
            </button>
          ) : null}
          {running ? (
            <button type="button" className="r195-btn ghost danger" disabled={busy !== null || !!disabledReason} data-tip={disabledReason}
              onClick={() => run("abort", () => actions.abort(tan))}>
              <Icon name="stop" extra="sm" />{t("r195.tan.abort")}
            </button>
          ) : null}
        </div>
      </header>
      {expanded ? (
        <div className="tan-body">
          <div className="tan-work"><span className="tan-label">{t("r195.tan.work")}</span><span>{tan.work}</span></div>
          {running ? (
            <div className="tan-activity" role="status" aria-live="polite">
              <span className="tan-dot" aria-hidden="true" />
              <span className="tan-activity-text">{tan.activity ?? t("r195.tan.working")}</span>
            </div>
          ) : null}
          {tan.error ? <div className="r195-error">{tan.error}</div> : null}
          {tan.report ? <div className="tan-report"><MarkdownText preset="subagent" text={tan.report} /></div> : null}
          {tan.followUps.length > 0 ? (
            <div className="tan-fus">{tan.followUps.map(entry => <TanFollowUpCard key={entry.id} entry={entry} now={now} />)}</div>
          ) : null}
          {!running && tan.status !== "aborted" ? (
            <div className={`tan-ask${tan.canFollowUp && !disabledReason ? "" : " disabled"}`}>
              <textarea ref={input} rows={1} value={draft} placeholder={disabledReason ?? (tan.canFollowUp ? t("r195.tan.askPlaceholder") : t("r195.tan.cannotFollowUp"))}
                aria-label={t("r195.tan.askPlaceholder")} disabled={!tan.canFollowUp || !!disabledReason}
                onChange={event => setDraft(event.target.value)} onKeyDown={onKey} />
              <button type="button" className="r195-btn primary" aria-label={t("r195.tan.ask")}
                disabled={!draft.trim() || busy !== null || followRunning || !tan.canFollowUp || !!disabledReason} onClick={send}>
                <Icon name="send" extra="sm" />{t("r195.tan.ask")}
              </button>
            </div>
          ) : null}
          {!running && tan.canFollowUp ? <div className="tan-hint">{t("r195.tan.followUpHint")}</div> : null}
          {error ? <div className="r195-error">{error}</div> : null}
        </div>
      ) : tan.report ? (
        <button type="button" className="tan-summary" onClick={() => setExpanded(true)}>{firstLine(tan.report)}</button>
      ) : null}
    </section>
  );
}

function firstLine(text: string): string {
  const line = text.split("\n").map(part => part.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}
