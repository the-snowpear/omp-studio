import { useState } from "react";
import { CopyControl } from "../../content/blocks/CopyControl";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { ToolButton } from "./CardActions";

/** No terminal instance, transport, paste handler or form submission. */
export function TerminalDraft({ initial, onClose }: { initial: string; onClose: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(initial);
  return <section className="tc-draft" aria-label={t("toolCard.draftTitle")}>
    <div className="tc-draft-head">
      <Icon name="terminal" extra="sm" />
      <strong>{t("toolCard.draftTitle")}</strong>
      <span>{t("toolCard.draftHint")}</span>
      <CopyControl value={text} label={t("toolCard.draftCopy")} />
      <ToolButton icon="x" label={t("toolCard.draftClose")} onClick={onClose} />
    </div>
    <textarea autoFocus spellCheck={false} value={text} aria-label={t("toolCard.draftTitle")}
      rows={Math.min(8, Math.max(2, text.split("\n").length))}
      onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") onClose(); }}
      onChange={event => setText(event.currentTarget.value)} />
  </section>;
}
