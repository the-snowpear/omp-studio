import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CommandState } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import type { ComposerDraftBook } from "./draftStore";
import { snapshotFromText } from "./serialize";
import type { ComposerSnapshot } from "./types";

interface RecoveryProps {
  book: ComposerDraftBook;
  owner: string;
  commands: Readonly<Record<string, CommandState>>;
  sending: boolean;
  hasDraft: boolean;
  previewText?: string | undefined;
  demoMark?: boolean;
  onRestore: (value: ComposerSnapshot) => boolean;
}

export function PendingPromptRecovery({ book, owner, commands, sending, hasDraft, previewText, demoMark, onRestore }: RecoveryProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const presence = useSyncExternalStore(book.subscribePresence, book.getPresenceSnapshot);
  const keys = useMemo(() => [...presence].filter(key => book.getRecord(key)?.promptSessionId === owner), [book, presence, owner]);
  const [loading, setLoading] = useState(false);
  const [demoDismissed, setDemoDismissed] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    for (const key of keys) if (commands[key]?.status === "completed") book.deleteDraft(key);
  }, [book, keys, commands]);
  const key = keys.find(id => {
    const status = commands[id]?.status;
    return status === undefined || status === "outcome_unknown" || status === "rejected" || status === "failed";
  });
  const demo = previewText !== undefined;
  const record = key ? book.getRecord(key) : undefined;
  if (sending || (demo ? demoDismissed : !record)) return null;
  const dismiss = () => { if (demo) setDemoDismissed(true); else if (key) book.deleteDraft(key); };
  const restore = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const draft = demo ? snapshotFromText(previewText) : await book.ensureBlobsLoaded(key!, zh);
      if (draft && (demo || book.getRecord(key)) && onRestore(draft)) dismiss();
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return <section className="queue-strip pending-prompt-recovery" aria-label={zh ? "发送恢复" : "Message recovery"}>
    <div className="prompt-recovery-heading">
      <strong role="status">{zh ? "上次发送未确认" : "Previous message unconfirmed"}</strong>
      {demoMark && <small>{zh ? "演示" : "Demo"}</small>}
    </div>
    <div className="qs-text">{previewText || record?.snapshot.text || (zh ? "带附件的消息" : "Message with attachments")}</div>
    <small>{failed
      ? (zh ? "读取草稿失败，请重试。" : "Could not load the draft. Try again.")
      : (zh ? "请核对会话记录，再决定是否重新发送。" : "Check the conversation before sending again.")}</small>
    <div className="prompt-recovery-actions">
      <button type="button" className="btn small outline" disabled={loading} onClick={() => void restore()}>
        {hasDraft ? (zh ? "追加到草稿" : "Append to draft") : (zh ? "恢复草稿" : "Restore draft")}
      </button>
      <button type="button" className="btn small ghost" disabled={loading} onClick={dismiss}>
        {zh ? "移除副本" : "Dismiss copy"}
      </button>
    </div>
  </section>;
}
