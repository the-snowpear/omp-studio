
import { Icon } from "../icons";
import { useI18n } from "../i18n";

/** Folder-column slot on a sidebar thread row. Occupies the same 14px
 *  gutter as the project folder icon so titles stay left-aligned. */
export function ThreadSpin({ running, errored = false }: { running: boolean; errored?: boolean }) {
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
      ) : null}
    </span>
  );
}
