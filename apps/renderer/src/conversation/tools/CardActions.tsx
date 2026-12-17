import { createContext, type ReactNode } from "react";
import { CopyControl } from "../../content/blocks/CopyControl";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";

export const OpenCardDocument = createContext<(() => void) | null>(null);

export function ToolButton({ label, icon, onClick, pressed, children }: {
  label: string; icon: IconName; onClick: () => void; pressed?: boolean; children?: ReactNode;
}) {
  return <button className={children ? "tc-action" : "icon-btn"} type="button" aria-pressed={pressed}
    aria-label={label} data-tip={label} onClick={onClick}>
    <Icon name={icon} extra="sm" />{children}
  </button>;
}

export function CardActions({ value, raised, setRaised, open, children }: {
  value: string | (() => string); raised: boolean; setRaised: (raised: boolean) => void; open: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  return <div className="tc-actions">
    {children}
    <CopyControl value={value} label={t("toolCard.copy")} />
    <ToolButton icon={raised ? "restore" : "maximize"} pressed={raised}
      label={t(raised ? "toolCard.shorter" : "toolCard.taller")} onClick={() => setRaised(!raised)} />
    <ToolButton icon="external" label={t("content.openDocument")} onClick={open} />
  </div>;
}
