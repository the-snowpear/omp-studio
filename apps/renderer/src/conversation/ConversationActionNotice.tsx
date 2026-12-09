import { useEffect, useSyncExternalStore } from "react";
import { ToastHost } from "../ToastHost";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage } from "../hostError";

type Notice = { key: "rewound" | "undone" | "forked" | "switched" | "failed" | "noUser"; preview: boolean; count?: number; error?: unknown; action?: { key: "undo" | "returnSource"; run: () => void | Promise<void> } };
let notice: Notice | null = null;
const listeners = new Set<() => void>();
const publish = () => { for (const listener of listeners) listener(); };
export function showConversationActionNotice(value: Notice) { notice = value; publish(); }
const dismiss = () => { notice = null; publish(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** App-level host survives changing MDI documents; actions retain the exact source. */
export function ConversationActionNoticeHost() {
  const value = useSyncExternalStore(subscribe, () => notice);
  useEffect(() => () => { dismiss(); }, []);
  const { preview } = usePreviewMode();
  const { t } = useI18n();
  const visible = value?.preview === preview ? value : null;
  return <ToastHost message={visible ? visible.error ? hostErrorMessage(visible.error, t("conversationTree.failed")) : t(`conversationTree.${visible.key}`, { count: visible.count ?? 0 }) : null}
    icon={visible?.key === "failed" ? "alert" : "check"} onDismiss={dismiss}
    action={visible?.action ? { label: t(`conversationTree.${visible.action.key}`), onClick: () => {
      const action = visible.action!; dismiss();
      void Promise.resolve().then(action.run).catch(error => showConversationActionNotice({ key: "failed", preview, error }));
    } } : undefined} />;
}
