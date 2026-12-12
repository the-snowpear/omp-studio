import type { RichTextPart } from "@omp-studio/studio-protocol";
import { UserMessageBody } from "./conversation/UserMessageBody";
import type { ReactNode } from "react";
import { TraySection } from "./composer/ComposerTray";
import { Icon } from "./icons";
import { usePreviewMode } from "./preview/PreviewContext";
import { useI18n } from "./i18n";
import type { ComposerDoc } from "./composer/types";
import type { PromptImage } from "./composer/types";

/** 流式期间按 Enter 入队的本地消息；run 结束后按序经 core.prompt 发送。
 *  条目上「插入纠偏」由调用方走 core.steer，打断当前回合。 */
export interface QueuedMessage {
  id: number;
  text: string;
  images?: ReadonlyArray<PromptImage>;
  doc?: ComposerDoc;
  richText?: readonly RichTextPart[];
  /** Session that owned the draft. Flush must not send this into another thread. */
  sessionId?: string;
}

export function MessageQueueBar({ messages, running, sendEnabled, demo, editingId, headerSlot, onEdit, onSendNow, onRemove }: {
  messages: readonly QueuedMessage[];
  running: boolean;
  sendEnabled: boolean;
  /** 预览模式：数据来自 fixture，操作只改本地 UI，不调 Host。 */
  demo?: boolean;
  /** Row currently loaded into Composer; stays in the list with an 编辑中 mark. */
  editingId?: number;
  /** 头行右侧的动作位（宿主放「回到最新」等悬浮按钮，避免压在栏身上）。 */
  headerSlot?: ReactNode;
  onEdit: (entry: QueuedMessage) => void;
  onSendNow: (entry: QueuedMessage) => void;
  onRemove: (entry: QueuedMessage) => void;
}) {
  const { marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const note = running ? (zh ? "本轮结束后自动按序发送" : "Sent in order after this turn") : (zh ? "空闲后自动发送" : "Sent automatically when idle");
  const first = messages[0];
  const firstText = first ? plainText(first.text) || (zh ? "带附件的消息" : "Message with attachments") : "";
  return (
    <TraySection
      source="drafts"
      headerSlot={headerSlot}
      label={zh ? "排队消息" : "Queued messages"}
      report={{
        present: messages.length > 0,
        count: messages.length,
        note,
        demo: demo === true && marks,
        headline: { text: firstText },
      }}
    >
      <div className="ctray-rows" role="list" aria-label={zh ? "本地草稿" : "Local drafts"}>
        {messages.map((entry, index) => {
          const editing = editingId === entry.id;
          return (
            <div className="ctray-row" role="listitem" key={entry.id} data-editing={editing || undefined}>
              <span className="ctray-row-mark" aria-hidden="true">{index + 1}</span>
              <span className="ctray-row-text">{entry.richText || entry.doc ? <UserMessageBody text={entry.text} {...(entry.doc ? { doc: entry.doc } : {})} {...(entry.richText ? { richText: entry.richText } : {})} {...(entry.sessionId ? { sessionId: entry.sessionId } : {})} /> : entry.text}</span>
              {editing ? <span className="ctray-row-tag">{zh ? "编辑中" : "Editing"}</span> : null}
              <span className="ctray-row-actions">
                <button
                  type="button"
                  className="icon-btn small"
                  data-tip={zh ? "编辑" : "Edit"}
                  aria-label={zh ? `编辑第 ${index + 1} 条排队消息` : `Edit queued message ${index + 1}`}
                  onClick={() => onEdit(entry)}
                >
                  <Icon name="pencil" extra="sm" />
                </button>
                <button
                  type="button"
                  className="icon-btn small"
                  disabled={!sendEnabled}
                  data-send-icon="arrow-u"
                  data-tip={running ? (zh ? "纠偏" : "Steer") : (zh ? "发送" : "Send")}
                  aria-label={running ? (zh ? `插入纠偏第 ${index + 1} 条排队消息` : `Steer queued message ${index + 1}`) : (zh ? `立刻发送第 ${index + 1} 条排队消息` : `Send queued message ${index + 1} now`)}
                  onClick={() => onSendNow(entry)}
                >
                  <Icon name="arrow-u" extra="sm" />
                </button>
                <button
                  type="button"
                  className="icon-btn small ctray-danger"
                  data-tip={zh ? "删除" : "Delete"}
                  aria-label={zh ? `删除第 ${index + 1} 条排队消息` : `Delete queued message ${index + 1}`}
                  onClick={() => onRemove(entry)}
                >
                  <Icon name="trash" extra="sm" />
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </TraySection>
  );
}

/** 标题区只放一行纯文字：去掉换行和多余空白。 */
function plainText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}
