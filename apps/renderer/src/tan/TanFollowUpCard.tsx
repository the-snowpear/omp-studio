import type { TanFollowUpEntry } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { MarkdownText } from "../conversation/markdown";
import { formatElapsed } from "../client/Runtime195Context";

/** One question asked of a finished /tan and its answer; never reaches the main agent. */
export function TanFollowUpCard({ entry, now }: { entry: TanFollowUpEntry; now: number }) {
  const { t } = useI18n();
  const started = Date.parse(entry.startedAt), done = entry.completedAt ? Date.parse(entry.completedAt) : undefined;
  const elapsed = Number.isFinite(started) ? formatElapsed((done ?? now) - started) : undefined;
  return (
    <div className={`tan-fu status-${entry.status}`}>
      <div className="tan-fu-ask"><span className="tan-fu-mark" aria-hidden="true">↳</span><span>{entry.prompt}</span></div>
      <div className="tan-fu-reply">
        {entry.status === "running" ? (
          <span className="tan-fu-wait"><span className="tan-dot" aria-hidden="true" />{t("r195.tan.answering")}{elapsed ? ` · ${elapsed}` : ""}</span>
        ) : entry.status === "failed" ? (
          <span className="tan-fu-error">{entry.error ?? t("r195.tan.followUpFailed")}</span>
        ) : entry.reply ? <MarkdownText preset="subagent" text={entry.reply} /> : <span className="muted">{t("r195.tan.noReply")}</span>}
      </div>
    </div>
  );
}
