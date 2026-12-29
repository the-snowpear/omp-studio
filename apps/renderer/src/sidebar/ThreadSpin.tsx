import { Icon } from "../icons";
import { useI18n } from "../i18n";
import type { ThreadTrailingState } from "./threadTrailing";

/** Share the 14px folder column with fork nodes. The trailing chip already
 * announces completion, so the green dot is a visual cue only. */
export function ThreadSpin({ status, errored, branch }: {
  status: ThreadTrailingState["kind"];
  errored: boolean;
  branch?: "open" | "folded" | undefined;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const errorLabel = t("sidebar.apiErrorStopped");
  return (
    <span className="t-gutter">
      {status === "running" ? (
        <span className="t-spin" role="img" aria-label={zh ? "运行中" : "Running"} />
      ) : errored ? (
        <span className="t-err" role="img" aria-label={errorLabel} data-tip={errorLabel}>
          <Icon name="alert-c" extra="sm" />
        </span>
      ) : status === "completed" ? (
        <span className="t-unread" aria-hidden="true" data-tip={t("sidebar.completionUnread")} />
      ) : branch ? (
        <span className="t-node" data-folded={branch === "folded" ? "" : undefined} aria-hidden="true" />
      ) : null}
    </span>
  );
}
