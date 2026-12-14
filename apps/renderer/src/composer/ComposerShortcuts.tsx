import { useComposerPopover } from "./useComposerPopover";
import { useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { MenuItem } from "../menus";

export type ComposerActions = {
  onAttachFiles: () => void;
  onMention: () => void;
  onCommands: () => void;
};

/** Agent shares its plus menu with the mode picker. Chat only has input actions. */
export function ComposerShortcuts({ actions, chat }: { actions: ComposerActions; chat: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuRef = useComposerPopover(open, { align: "left" });
  const shortcuts = [
    { icon: "attach", label: t("composer.attachFilesAria"), tip: t("composer.attachFiles"), run: actions.onAttachFiles },
    { icon: "at", label: t(chat ? "composer.mention" : "composer.mentionAria"), tip: t("composer.mention"), run: actions.onMention },
    { icon: "slash", label: t("composer.commands"), tip: t("composer.commands"), run: actions.onCommands },
  ] as const;
  return <>
    <div className="cb-group cb-shortcuts">
      {shortcuts.map(({ icon, label, tip, run }) => <button key={icon} type="button" className="icon-btn small"
        data-tip={tip} aria-label={label} onClick={run}><Icon name={icon} extra="sm" /></button>)}
    </div>
    {chat && <span className="approval-pill-wrap cmp-tools-wrap cmp-shortcuts-toggle" onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button ref={trigger} type="button" className="icon-btn small" aria-haspopup="menu" aria-expanded={open}
        aria-label={t("composer.moreTools")} data-tip={t("composer.moreTools")} onClick={() => setOpen(!open)}>
        <Icon name="plus" extra="sm" />
      </button>
      {open && <>
        <div className="approval-menu-backdrop" onClick={() => setOpen(false)} />
        <div ref={menuRef} className="approval-menu cmp-tools-menu" role="menu" aria-label={t("composer.moreTools")}>
          {shortcuts.map(({ icon, label, run }) => <MenuItem key={icon} icon={icon}
            onClick={() => { setOpen(false); run(); }}>{label}</MenuItem>)}
        </div>
      </>}
    </span>}
  </>;
}
