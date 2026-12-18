import type { ReactNode } from "react";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";

export function CalloutBlockView({ kind, label, children, ...location }: { kind: string; label?: string; children: ReactNode }) {
  const { t } = useI18n();
  return <aside className="md-callout" data-kind={kind} {...location}>
    <div className="md-callout-title"><Icon name={kind === "tip" ? "check" : kind === "note" ? "info" : "alert"} extra="sm" />
      {label || t("content.alert." + kind)}
    </div>
    {children}
  </aside>;
}
