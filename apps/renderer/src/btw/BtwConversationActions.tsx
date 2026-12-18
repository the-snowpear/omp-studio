import { useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import type { BtwSessionApi } from "./useBtwSession";
import "./btwConversation.css";

export function BtwConversationActions({ session }: { session: BtwSessionApi }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [confirm, setConfirm] = useState(false);
  const [copyState, setCopyState] = useState<"copied" | "failed">();
  const { conversation, steer } = session;
  if (!conversation) return null;
  const { text, transfer } = conversation;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch { setCopyState("failed"); }
  };
  const blocked = session.pending || session.running || transfer !== "ready";
  return <div className="btw-topic-actions">
    <button type="button" className="btn small ghost" onClick={() => void copy()}>
      <Icon name={copyState === "copied" ? "check" : "copy"} extra="sm" />
      {copyState === "copied" ? (zh ? "已复制整段" : "Conversation copied") : (zh ? "复制整段" : "Copy conversation")}
    </button>
    {copyState === "failed" && <span role="alert">{zh ? "剪贴板不可用" : "Clipboard unavailable"}</span>}
    {steer && transfer && (confirm && transfer === "ready"
      ? <div className="btw-topic-confirm" role="group" aria-label={zh ? "确认转交" : "Confirm transfer"}>
          <span>{zh ? "将整个话题的问答文本发给主会话并继续处理？" : "Send all answered questions and responses as text to the main chat and continue?"}</span>
          <button type="button" className="btn small ghost" onClick={() => setConfirm(false)}>{zh ? "取消" : "Cancel"}</button>
          <button type="button" className="btn small primary" disabled={blocked} onClick={() => { setConfirm(false); void steer(); }}>
            {zh ? "确认转交" : "Confirm transfer"}
          </button>
        </div>
      : <button type="button" className="btn small outline" disabled={blocked} onClick={() => setConfirm(true)}>
          <Icon name={transfer === "sent" ? "check" : "message"} extra="sm" />
          {transfer === "sent" ? (zh ? "整段已转交" : "Conversation sent") : transfer === "sending"
            ? (zh ? "正在转交…" : "Sending…") : (zh ? "整段转交主会话" : "Send conversation to main")}
        </button>)}
  </div>;
}
