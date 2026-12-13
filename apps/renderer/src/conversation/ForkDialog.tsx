import { useId, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { hostErrorMessage } from "../hostError";
import { Callout } from "../workspaces/StatusBits";
import { ConversationActionDialog } from "./ConversationActionDialog";

export type ForkSource = "user-before" | "assistant-after" | "session-head" | "path";
export type ForkOpenMode = "new-window" | "current";
export type ForkSupport = "modern" | "legacy";
export type ForkAvailability = { status: ForkSupport | "checking" } | { status: "unavailable"; error?: unknown };
const preferenceKey = (preview: boolean) => `omp.fork.open.${preview ? "preview" : "real"}`;
function readPreference(preview: boolean): ForkOpenMode {
  try { return localStorage.getItem(preferenceKey(preview)) === "current" ? "current" : "new-window"; } catch { return "new-window"; }
}
export function ForkDialog({ source, text, mdi, streaming, capability, preview = false, marks = true, onConfirm, onCancel }: {
  source: ForkSource; text?: string | undefined; mdi: boolean; streaming: boolean; capability: ForkAvailability;
  preview?: boolean; marks?: boolean; onConfirm: (mode: ForkOpenMode) => Promise<false | void>; onCancel: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [mode, setMode] = useState<ForkOpenMode>(() => readPreference(preview));
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState<unknown>();
  const suffix = source === "path" ? "Path" : source === "user-before" ? "User" : source === "assistant-after" ? "Assistant" : "Head";
  const modern = capability.status === "modern";
  const legacy = capability.status === "legacy";
  const canConfirm = modern || (legacy && source !== "assistant-after" && source !== "path");
  const chooseDestination = mdi && modern;
  const destination = chooseDestination ? mode : "current";
  const destinations: readonly ForkOpenMode[] = chooseDestination ? ["new-window", "current"] : ["current"];
  const confirm = async () => {
    if (submitting.current || !canConfirm) return;
    submitting.current = true;
    setBusy(true); setError(undefined);
    try {
      if (await onConfirm(destination) === false) { submitting.current = false; return; }
      if (chooseDestination) { try { localStorage.setItem(preferenceKey(preview), destination); } catch { /* Optional local preference. */ } }
    } catch (cause) { submitting.current = false; setError(cause); } finally { setBusy(false); }
  };
  return <ConversationActionDialog kind="fork" title={t(`conversationTree.fork${suffix}`)} summary={t(`conversationTree.fork${suffix}Summary`)} busy={busy} submitting={submitting} onCancel={onCancel}
    footer={<button type="button" className="btn primary" disabled={busy || !canConfirm} onClick={() => void confirm()} data-action="confirm-fork">{t(busy ? "conversationTree.working" : "conversationTree.confirmFork")}</button>}>
    {text ? <div className="fork-target"><span>{t(source === "user-before" ? "conversationTree.draftPreview" : "conversationTree.contextPreview")}</span><p>{text}</p></div> : null}
    {mdi && canConfirm ? <fieldset className="project-removal-options" disabled={busy}><legend>{t("conversationTree.openDestination")}</legend>
      {destinations.map(value => <label className="project-removal-option" key={value}>
        <input type="radio" name={id} checked={destination === value} onChange={() => setMode(value)} />
        <span className="project-removal-option-icon"><Icon name={value === "new-window" ? "external" : "message"} /></span>
        <span><strong>{t(value === "new-window" ? "conversationTree.newWindow" : "conversationTree.currentWindow")}</strong><small>{t(value === "new-window" ? "conversationTree.newWindowDetail" : "conversationTree.currentWindowDetail")}</small></span>
      </label>)}
    </fieldset> : null}
    {capability.status === "checking" ? <div className="conversation-action-loading" role="status"><span className="spinner" aria-hidden="true" />{t("conversationTree.forkChecking")}</div> : null}
    {modern ? <Callout tone={streaming ? "success" : "info"}>{t(streaming ? "conversationTree.forkStreaming" : "conversationTree.forkSafe")}</Callout> : null}
    {legacy ? <Callout tone="warn">{t(canConfirm ? "conversationTree.legacyFork" : "conversationTree.legacyAssistant")}</Callout> : null}
    {capability.status === "unavailable" ? <Callout tone="error" role="alert">{t("conversationTree.forkCheckFailed")}{capability.error !== undefined ? <div>{hostErrorMessage(capability.error, "")}</div> : null}</Callout> : null}
    {error !== undefined ? <Callout tone="error" role="alert">{hostErrorMessage(error, t("conversationTree.failed"))}</Callout> : null}
    {preview && marks ? <p className="muted small">{t("conversationTree.demo")}</p> : null}
  </ConversationActionDialog>;
}
