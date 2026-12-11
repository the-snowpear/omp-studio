import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { CHAT_SYSTEM_PROMPT_MAX_BYTES, DEFAULT_CHAT_SYSTEM_PROMPT, type ChatSystemPromptConfig } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./chatSystemPrompt.css";

const DEFAULT_PROMPT: ChatSystemPromptConfig = { mode: "default" };
const modeLabels = {
  default: "chatComposer.promptDefault",
  custom: "chatComposer.promptCustom",
  none: "chatComposer.promptNone",
} as const;
const modes = ["default", "custom", "none"] as const;
const encoder = new TextEncoder();

/** "1.2 KiB" style sizes for the byte counter under the custom prompt. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  const kib = bytes / 1024;
  return (kib < 10 ? kib.toFixed(1) : Math.round(kib).toString()) + " KiB";
}

type Props = {
  config?: ChatSystemPromptConfig | undefined;
  locked: boolean;
  disabled?: boolean | undefined;
  onChange?: ((config: ChatSystemPromptConfig) => void) | undefined;
  onNewChat?: ((config: ChatSystemPromptConfig) => void) | undefined;
};

export function ChatSystemPromptControl({ config = DEFAULT_PROMPT, locked, disabled, onChange, onNewChat }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const title = t(locked ? "chatComposer.promptLocked" : "chatComposer.prompt");
  const selectedMode = t(modeLabels[config.mode]);
  const preview = config.mode === "custom" ? config.text?.trim().split(/\r?\n/u, 2).join(" · ").slice(0, 160) : undefined;
  const tooltip = preview ? title + " · " + selectedMode + " · " + preview : title + " · " + selectedMode;
  // Sits in the slot Agent mode gives its permission pill, and wears the same
  // borderless pill so the two composers read as one design.
  return <span className="approval-pill-wrap chat-prompt-wrap">
    <button type="button" className="pill-btn cmp-responsive-pill chat-prompt-chip" aria-label={title}
      aria-haspopup="dialog" aria-expanded={open} data-tip={tooltip} data-mode={config.mode} data-locked={locked || undefined}
      disabled={disabled} onClick={() => setOpen(true)}>
      <Icon name={locked ? "lock" : "sliders"} extra="sm" />
      <span className="cmp-pill-label">{t("chatComposer.prompt")} · {selectedMode}</span>
    </button>
    {open ? <ChatSystemPromptDialog config={config} locked={locked} onChange={onChange} onNewChat={onNewChat}
      onClose={() => setOpen(false)} /> : null}
  </span>;
}

function ChatSystemPromptDialog({ config, locked, onChange, onNewChat, onClose }: Props & {
  config: ChatSystemPromptConfig;
  onClose: () => void;
}) {
  const document = useSurfaceDocument();
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picked = useRef(false);
  const [mode, setMode] = useState(config.mode);
  const [customText, setCustomText] = useState(config.text ?? "");
  const [copy, setCopy] = useState<"copied" | "failed">();
  const activeMode = locked ? config.mode : mode;
  const text = activeMode === "default" ? DEFAULT_CHAT_SYSTEM_PROMPT
    : activeMode === "custom" ? locked ? config.text ?? "" : customText : "";

  const normalizedCustom = customText.trim();
  const usedBytes = activeMode === "custom" && !locked ? encoder.encode(normalizedCustom).length : 0;
  const tooLong = usedBytes > CHAT_SYSTEM_PROMPT_MAX_BYTES;
  const saveDisabled = activeMode === "custom" && (!normalizedCustom || tooLong);
  const save = () => {
    if (locked || saveDisabled) return;
    onChange?.(mode === "custom" ? { mode, text: normalizedCustom } : { mode });
    onClose();
  };

  // Picking "custom" means the next thing to do is type, so put the caret there.
  useEffect(() => {
    if (!picked.current || mode !== "custom") return;
    const node = field.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [mode]);

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.showModal?.();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, [document]);

  const copyPrompt = async () => {
    try {
      await document.defaultView!.navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  return createPortal(<dialog role="dialog" ref={dialog} className="chat-prompt-dialog"
    aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}
    data-mode={activeMode}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      save();
    }}>
    <header className="chat-prompt-head">
      <span className="chat-prompt-glyph"><Icon name={locked ? "lock" : "sliders"} /></span>
      <div>
        <h2 id={`${id}-title`}>{t(locked ? "chatComposer.promptLocked" : "chatComposer.prompt")}</h2>
        <p id={`${id}-hint`}>{t(locked ? "chatComposer.promptLockedHint" : "chatComposer.promptDraftHint")}</p>
      </div>
      <button type="button" className="icon-btn" aria-label={t("common.close")} onClick={onClose}><Icon name="x" /></button>
    </header>
    <div className="chat-prompt-body">
      {locked ? <span className="chat-prompt-mode"><Icon name="lock" extra="sm" />{t(modeLabels[activeMode])}</span>
        : <fieldset className="chat-prompt-choices" style={{ "--seg-index": modes.indexOf(mode) } as CSSProperties}>
          <legend className="sr-only">{t("chatComposer.promptMode")}</legend>
          {modes.map(value => <label key={value}>
            <input type="radio" name={id} value={value} checked={mode === value}
              onChange={() => { picked.current = true; setMode(value); }} />
            <span>{t(modeLabels[value])}</span>
          </label>)}
        </fieldset>}
      {activeMode === "none" ? <p className="chat-prompt-empty"><Icon name="info" extra="sm" />{t("chatComposer.promptEmptyHint")}</p>
        : <div className="chat-prompt-field" data-readonly={locked || activeMode !== "custom" || undefined} data-invalid={tooLong || undefined}>
          <textarea ref={field} aria-label={t("chatComposer.prompt")} readOnly={locked || activeMode !== "custom"}
            value={text} aria-invalid={tooLong || undefined} aria-describedby={tooLong ? id + "-error" : undefined} placeholder={t("chatComposer.promptPlaceholder")} onChange={event => setCustomText(event.target.value)} />
          <div className="chat-prompt-meta">
            {locked || activeMode !== "custom"
              ? <span><Icon name="lock" extra="sm" />{t(locked ? "chatComposer.promptLockedNote" : "chatComposer.promptDefaultNote")}</span>
              : <span className="chat-prompt-shortcut">{t("chatComposer.promptSaveShortcut")}</span>}
            {!locked && activeMode === "custom"
              ? <span className="chat-prompt-count" aria-hidden="true">{formatBytes(usedBytes)} / {formatBytes(CHAT_SYSTEM_PROMPT_MAX_BYTES)}</span>
              : null}
          </div>
        </div>}
      {tooLong ? <p className="chat-prompt-error" id={id + "-error"} role="alert">{t("chatComposer.promptTooLong")}</p> : null}
    </div>
    <footer className="chat-prompt-foot">
      {copy ? <span key={copy} className="chat-prompt-copy-status" data-state={copy} role="status">
        <Icon name={copy === "copied" ? "check" : "alert-c"} extra="sm" />{t(copy === "copied" ? "chatComposer.promptCopied" : "chatComposer.promptCopyFailed")}
      </span> : null}
      {locked ? <>
        <button type="button" className="btn outline" disabled={!text} onClick={() => void copyPrompt()}><Icon name="copy" extra="sm" />{t("chatComposer.promptCopy")}</button>
        {onNewChat ? <button type="button" className="btn primary" onClick={() => { onClose(); onNewChat(config); }}>{t("chatComposer.promptNewChat")}</button> : null}
      </> : <>
        <button type="button" className="btn outline" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" className="btn primary" disabled={saveDisabled} onClick={save}>{t("chatComposer.promptSave")}</button>
      </>}
    </footer>
  </dialog>, document.body);
}
