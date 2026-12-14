import type { ReactNode } from "react";
import { useI18n } from "../../i18n";

/** Older runtimes provide no recoverable field reference. */
export function TruncatedBlockBar({ truncated, mark }: { truncated?: boolean | undefined; mark?: ReactNode }) {
  const { t } = useI18n();
  if (!truncated) return null;
  return mark ?? <span className="md-truncated">{t("content.incomplete")}</span>;
}
