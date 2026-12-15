import { useId, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { LuxRise } from "../lux/LuxRise";
import "./secrets.css";

/** The chip is already session-only before this UI opens. Dismissal never
 * restores the original paste; this form only upgrades an existing grant. */
export function SecretNamePopover({ onSave, onClose, onNotSecret }: { onSave(name: string): Promise<void>; onClose(): void; onNotSecret?: () => Promise<void> }) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const name = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return <form className="cm-mention cm-secret-name" role="dialog" aria-label={zh ? "命名秘密" : "Name secret"}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}
    onSubmit={event => {
      event.preventDefault();
      const value = name.current?.value.trim() ?? "";
      if (!value) { onClose(); return; }
      setBusy(true); setFailed(false);
      void onSave(value).then(onClose, () => { setFailed(true); }).finally(() => setBusy(false));
    }}>
    <LuxRise tone="secrets" />
    <Icon name="lock" extra="sm" />
    <label className="sr-only" htmlFor={inputId}>{zh ? "秘密名称" : "Secret name"}</label>
    <input ref={name} id={inputId} className="input" autoFocus autoComplete="off" spellCheck={false} maxLength={64}
      placeholder={zh ? "名称（可选）" : "Name (optional)"} disabled={busy} />
    <button type="submit" className="btn small" disabled={busy}>{zh ? "保存到保险库" : "Save to vault"}</button>
    {onNotSecret ? <button type="button" className="btn small ghost" disabled={busy}
      data-tip={t("r195.secrets.notSecretTip")}
      onClick={() => { setBusy(true); setFailed(false); void onNotSecret().then(onClose, () => { setFailed(true); }).finally(() => setBusy(false)); }}>
      {t("r195.secrets.notSecret")}</button> : null}
    <button type="button" className="icon-btn small" onClick={onClose} aria-label={zh ? "仅本会话" : "Session only"}><Icon name="x" extra="sm" /></button>
    <small role="status">{failed ? (zh ? "无法保存，仍为临时锁芯片" : "Not saved; still a session-only chip") : (zh ? "Esc / 留空：仅本会话" : "Esc / leave blank: session only")}</small>
  </form>;
}
