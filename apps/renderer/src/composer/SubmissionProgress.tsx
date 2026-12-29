import { createContext, useContext } from "react";
import { useI18n } from "../i18n";
import type { Delivery } from "./outbox";
import "./submissionProgress.css";

export const SubmissionContext = createContext<{
  items: readonly Delivery[];
  canCancel: boolean;
  canReconcile: boolean;
  canStop: boolean;
  onAction(id: string, action: "cancel" | "reconcile" | "stop"): void;
} | null>(null);

function progressText(item: Delivery | undefined, zh: boolean) {
  if (item?.cancelling) return zh ? "正在取消" : "Cancelling";
  if (item?.transfer === "local") return item.entry.phase === "paused" ? (zh ? "已暂停" : "Paused") : (zh ? "正在准备" : "Preparing");
  if (item?.transfer === "flight" && item.entry.phase !== "unknown") return zh ? "等待受理" : "Awaiting receipt";
  if (item?.entry.steering === "admitted") return zh ? "已提交引导" : "Steer accepted";
  switch (item?.entry.phase) {
    case "launch": return zh ? "正在准备工作树" : "Preparing worktree";
    case "worktree": return zh ? "等待选择工作树" : "Choose a worktree";
    case "approval": return zh ? "等待审批" : "Awaiting approval";
    case "queued": return zh ? "排队中" : "Queued";
    case "paused": return zh ? "已暂停" : "Paused";
    case "preparing": return zh ? "正在准备会话" : "Preparing conversation";
    case "dispatching": return zh ? "正在发送" : "Sending";
    case "unknown": return zh ? "送达待核对" : "Delivery uncertain";
    default: return zh ? "正在同步" : "Syncing";
  }
}

/** Only the status and action subscribe to outbox progress. The shared user
 * message body stays mounted, including thumbnails and rich selections. */
export function SubmissionProgress({ id }: { id: string }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const item = useContext(SubmissionContext)?.items.find(row => row.entry.id === id);
  return <span className="submission-progress" data-phase={item?.cancelling ? "cancelling" : item?.entry.phase}>
    {progressText(item, zh)}
  </span>;
}

export function SubmissionAction({ id }: { id: string }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const context = useContext(SubmissionContext);
  const item = context?.items.find(row => row.entry.id === id);
  if (!item || !context) return null;
  const phase = item.entry.phase;
  const action = phase === "unknown" ? context.canReconcile && "reconcile"
    : phase === "dispatching" ? context.canStop && "stop"
    : !["cancelled", "failed", "removed", "submitted"].includes(phase) &&
      (item.transfer === "local" || context.canCancel) && "cancel";
  if (!action) return null;
  const label = action === "reconcile" ? (zh ? "核对" : "Check delivery") : action === "stop"
    ? (zh ? "停止生成" : "Stop generating") : (zh ? "取消发送" : "Cancel send");
  return <button type="button" className="submission-action" disabled={item.cancelling}
    onMouseDown={event => event.preventDefault()} onClick={() => context.onAction(id, action)}>{label}</button>;
}
