
import { Icon } from "../icons";
import { useI18n } from "../i18n";

/** Folder-column slot on a sidebar thread row. Occupies the same 14px
 *  gutter as the project folder icon so titles stay left-aligned. A row that
 *  others were forked from shows a node there: hollow while its forks hang
 *  open below it, filled while they are folded into it. */
export function ThreadSpin({ running, errored = false, branch }: { running: boolean; errored?: boolean; branch?: "open" | "folded" | undefined }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const errorLabel = t("sidebar.apiErrorStopped");
  return (
    <span className="t-gutter">
      {running ? (
        <span className="t-spin" role="img" aria-label={zh ? "运行中" : "Running"} />
      ) : errored ? (
        <span className="t-err" role="img" aria-label={errorLabel} data-tip={errorLabel}>
          <Icon name="alert-c" extra="sm" />
        </span>
      ) : branch ? (
        <span className="t-node" data-folded={branch === "folded" ? "" : undefined} aria-hidden="true" />
      ) : null}
    </span>
  );
}
