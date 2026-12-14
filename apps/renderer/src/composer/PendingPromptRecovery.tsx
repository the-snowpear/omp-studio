import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CommandState } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { TraySection } from "./ComposerTray";
import type { ComposerDraftBook } from "./draftStore";
import { snapshotFromText } from "./serialize";
import type { ComposerSnapshot } from "./types";

interface RecoveryProps {
  book: ComposerDraftBook;
  owner: string;
  active?: ReadonlySet<string>;
  onDismiss?: (id: string) => void;
  commands: Readonly<Record<string, CommandState>>;
  sending: boolean;
  hasDraft: boolean;
  previewText?: string | undefined;
  demoMark?: boolean;
  onRestore: (value: ComposerSnapshot) => boolean;
}

export function PendingPromptRecovery({ book, owner, commands, active, sending, hasDraft, previewText, demoMark, onRestore, onDismiss }: RecoveryProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const presence = useSyncExternalStore(book.subscribePresence, book.getPresenceSnapshot);
  const keys = useMemo(() => [...presence].filter(key => book.getRecord(key)?.promptSessionId === owner), [book, presence, owner]);
  const [demoDismissed, setDemoDismissed] = useState(false);
  useEffect(() => {
    for (const key of keys) if (commands[key]?.status === "completed") book.deleteDraft(key);
  }, [book, keys, commands]);
  const pending = keys.filter(id => {
    if (active?.has(id)) return false;
    const status = commands[id]?.status;
    return status === undefined || status === "outcome_unknown" || status === "rejected" || status === "failed";
  });
  const demo = previewText !== undefined;
  const visible = demo ? (demoDismissed ? [] : ["preview"]) : pending;
  if (sending || !visible.length) return null;
  const title = zh ? "上次发送未确认" : "Previous message unconfirmed";
  return <TraySection source="recovery" label={zh ? "发送恢复" : "Message recovery"} report={{
    present: true,
    count: visible.length,
    headline: { text: title, tone: "warn" },
    note: title,
    demo: demoMark === true,
  }}>
    <div className="prompt-recovery">
      <p className="prompt-recovery-note">
        <Icon name="alert-c" extra="sm" />
        {zh ? "请核对会话记录，再决定是否重新发送。" : "Check the conversation before sending again."}
      </p>
      {visible.map(id => <RecoveryRow key={id}
        text={previewText ?? book.getRecord(id)?.snapshot.text ?? ""}
        hasDraft={hasDraft}
        load={async () => {
          if (demo) return snapshotFromText(previewText);
          const draft = await book.ensureBlobsLoaded(id, zh);
          return book.getRecord(id) ? draft : undefined;
        }}
        onRestore={onRestore}
        dismiss={() => demo ? setDemoDismissed(true) : onDismiss ? onDismiss(id) : book.deleteDraft(id)}
      />)}
    </div>
  </TraySection>;
}

function RecoveryRow({ text, hasDraft, load, onRestore, dismiss }: {
  text: string;
  hasDraft: boolean;
  load: () => Promise<ComposerSnapshot | undefined>;
  onRestore: RecoveryProps["onRestore"];
  dismiss: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const restore = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const draft = await load();
      if (draft && onRestore(draft)) dismiss();
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return <div className="prompt-recovery-row">
    <div className="prompt-recovery-text">{text || (zh ? "带附件的消息" : "Message with attachments")}</div>
    {failed && <div role="alert">{zh ? "读取草稿失败，请重试。" : "Could not load the draft. Try again."}</div>}
    <div className="prompt-recovery-actions">
      <button type="button" className="btn small ghost" disabled={loading} onClick={dismiss}>
        {zh ? "移除副本" : "Dismiss copy"}
      </button>
      <button type="button" className="btn small outline" disabled={loading} onClick={() => void restore()}>
        <Icon name="undo" extra="sm" />
        {hasDraft ? (zh ? "追加到草稿" : "Append to draft") : (zh ? "恢复草稿" : "Restore draft")}
      </button>
    </div>
  </div>;
}
