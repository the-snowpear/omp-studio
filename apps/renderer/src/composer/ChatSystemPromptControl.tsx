import { useId, useLayoutEffect, useRef, useState } from "react";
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
  return <>
    <button type="button" className="pill-btn chat-prompt-chip" aria-label={title}
      aria-haspopup="dialog" aria-expanded={open} data-tip={tooltip}
      disabled={disabled} onClick={() => setOpen(true)}>
      <Icon name={locked ? "lock" : "sliders"} extra="sm" />
      <span className="chat-prompt-chip-title">{t("chatComposer.prompt")}</span>
      <span className="chat-prompt-chip-value">{selectedMode}</span>
    </button>
    {open ? <ChatSystemPromptDialog config={config} locked={locked} onChange={onChange} onNewChat={onNewChat}
      onClose={() => setOpen(false)} /> : null}
  </>;
}

function ChatSystemPromptDialog({ config, locked, onChange, onNewChat, onClose }: Props & {
  config: ChatSystemPromptConfig;
  onClose: () => void;
}) {
  const document = useSurfaceDocument();
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState(config.mode);
  const [customText, setCustomText] = useState(config.text ?? "");
  const [copy, setCopy] = useState<"copied" | "failed">();
  const activeMode = locked ? config.mode : mode;
  const text = activeMode === "default" ? DEFAULT_CHAT_SYSTEM_PROMPT
    : activeMode === "custom" ? locked ? config.text ?? "" : customText : "";

  const normalizedCustom = customText.trim();
  const tooLong = !locked && activeMode === "custom" && new TextEncoder().encode(normalizedCustom).length > CHAT_SYSTEM_PROMPT_MAX_BYTES;
  const saveDisabled = activeMode === "custom" && (!normalizedCustom || tooLong);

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
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="chat-prompt-head">
      <span className="chat-prompt-glyph"><Icon name={locked ? "lock" : "sliders"} /></span>
      <div>
        <h2 id={`${id}-title`}>{t(locked ? "chatComposer.promptLocked" : "chatComposer.prompt")}</h2>
        <p id={`${id}-hint`}>{t(locked ? "chatComposer.promptLockedHint" : "chatComposer.promptDraftHint")}</p>
      </div>
      <button type="button" className="icon-btn" aria-label={t("common.close")} onClick={onClose}><Icon name="x" /></button>
    </header>
    <div className="chat-prompt-body">
      {locked ? <span className="chat-prompt-mode"><Icon name="lock" extra="xs" />{t(modeLabels[activeMode])}</span>
        : <fieldset className="chat-prompt-choices">
          <legend className="sr-only">{t("chatComposer.promptMode")}</legend>
          {modes.map(value => <label key={value}>
            <input type="radio" name={id} value={value} checked={mode === value} onChange={() => setMode(value)} />
            <span>{t(modeLabels[value])}</span>
          </label>)}
        </fieldset>}
      {activeMode === "none" ? <p className="chat-prompt-empty">{t("chatComposer.promptEmptyHint")}</p>
        : <textarea aria-label={t("chatComposer.prompt")} readOnly={locked || activeMode !== "custom"}
          value={text} aria-invalid={tooLong || undefined} aria-describedby={tooLong ? id + "-error" : undefined} placeholder={t("chatComposer.promptPlaceholder")} onChange={event => setCustomText(event.target.value)} />}
      {tooLong ? <p className="chat-prompt-error" id={id + "-error"} role="alert">{t("chatComposer.promptTooLong")}</p> : null}
    </div>
    <footer className="chat-prompt-foot">
      {copy ? <span className="chat-prompt-copy-status" role="status">{t(copy === "copied" ? "chatComposer.promptCopied" : "chatComposer.promptCopyFailed")}</span> : null}
      {locked ? <>
        <button type="button" className="btn outline" disabled={!text} onClick={() => void copyPrompt()}>{t("chatComposer.promptCopy")}</button>
        {onNewChat ? <button type="button" className="btn primary" onClick={() => { onClose(); onNewChat(config); }}>{t("chatComposer.promptNewChat")}</button> : null}
      </> : <>
        <button type="button" className="btn outline" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" className="btn primary" disabled={saveDisabled} onClick={() => {
          onChange?.(mode === "custom" ? { mode, text: normalizedCustom } : { mode });
          onClose();
        }}>{t("chatComposer.promptSave")}</button>
      </>}
    </footer>
  </dialog>, document.body);
}
