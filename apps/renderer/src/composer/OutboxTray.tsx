import { useEffect, useState } from "react";
import type { OutboxControl } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { TraySection } from "./ComposerTray";
import type { Delivery } from "./outbox";

export function deliveryIssue(item: Delivery, zh: boolean) {
  switch (item.problem) {
    case "storage": return zh ? "保存副本失败，未发送。原稿仍在内存中，请勿关闭窗口。" : "Could not save the copy. Nothing was sent. Keep this window open to retain your draft.";
    case "attachment": return zh ? "原图暂时无法读取，副本已保留。" : "A photo is unavailable. Your recovery copy is still here.";
    case "secret": return zh ? "临时秘密未保存。请重新添加后作为新消息发送。" : "Session secrets were not saved. Add them again before sending a new message.";
    case "legacy": return zh ? "旧版服务无法确认送达。请核对会话，消息不会自动重发。" : "This version cannot verify delivery. Check the conversation. Nothing will be resent automatically.";
    case "missing": return zh ? "未找到投递凭证，请人工核对。不会自动重发。" : "No receipt found. Check the conversation. Nothing will be resent automatically.";
  }
  if (item.entry.error) return item.entry.error;
  if (item.entry.steering === "admitted") return zh ? "引导已交给当前任务，等待写入对话。" : "Steer accepted. Waiting for it to appear in the conversation.";
  if (item.entry.phase === "unknown") return zh ? "发送结果未知，请核对会话。不会自动重发。" : "Delivery is uncertain. Check the conversation. Nothing will be resent automatically.";
  return undefined;
}

export function OutboxTray({ items, onControl, onEdit, onRetry, onReload, hasDraft, canSteer, canCancel, canReconcile }: {
  items: readonly Delivery[];
  canSteer: boolean;
  canCancel: boolean;
  canReconcile: boolean;
  onControl(id: string, action: OutboxControl["action"]): Promise<boolean>;
  onEdit(item: Delivery): void;
  onRetry(item: Delivery): void;
  onReload(id: string): void;
  hasDraft: boolean;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState<string>();
  const zh = useI18n().resolvedLanguage === "zh";
  const [delayed, setDelayed] = useState<string>();
  const nextTurn = items.find(item => !item.entry.steering);
  const direct = items.find(item => item.entry.steering === "direct");
  const head = nextTurn ?? direct ?? items[0];
  const first = head?.entry;
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => setDelayed(first.id), 400);
    return () => clearTimeout(timer);
  }, [first?.id]);
  if (!first || !head || first.launch && items.length === 1) return null;
  const preparing = ["preparing", "queued", "dispatching", "launch"].includes(first.phase);
  if (preparing && items.length === 1 && delayed !== first.id) return null;
  const label = first.phase === "worktree" ? (zh ? "选择工作树" : "Choose worktree")
    : first.phase === "approval" ? (zh ? "等待确认" : "Awaiting approval")
    : first.phase === "cancelled" ? (zh ? "已取消，原稿可恢复" : "Cancelled · draft saved")
    : first.phase === "failed" ? (zh ? "消息未送达" : "Not delivered")
    : first.steering === "admitted" ? (zh ? "已提交引导" : "Steer accepted")
    : first.phase === "unknown" ? (zh ? "请核对发送结果" : "Check delivery")
    : !preparing ? (zh ? "发送已暂停" : "Sending paused")
    : items.length > 1 ? (zh ? "待发消息" : "Queued messages") : (zh ? "正在准备会话" : "Preparing conversation");
  return <TraySection label={label} source="outbox" report={{ present: true, count: items.length, note: label,
    headline: { text: deliveryIssue(head, zh) || label, tone: preparing ? "plain" : "warn" } }}>
    <div className="prompt-recovery">
      {items.map(item => {
        const { entry, snapshot, transfer, problem } = item;
        const issue = deliveryIssue(item, zh);
        const uncertain = entry.phase === "unknown";
        const laneHead = item === nextTurn || item === direct;
        const removable = !item.cancelling && (uncertain || ["failed", "paused", "cancelled"].includes(entry.phase)
          || (entry.phase === "queued" && transfer === "host"));
        const retry = entry.phase === "failed" || (entry.phase === "paused" && transfer === "local");
        return <div key={entry.id} className="prompt-recovery-row">
          <div className="prompt-recovery-text">
            {issue && <div className="delivery-issue" role="status">{issue}</div>}
            {snapshot?.text || (!issue && label)}
          </div>
          <div className="prompt-recovery-actions">
            {laneHead && entry.phase === "worktree" && <>
              <button type="button" className="btn small outline" onClick={() => void onControl(entry.id, "continueHere")}>{zh ? "在此继续" : "Continue here"}</button>
              <button type="button" className="btn small primary" onClick={() => void onControl(entry.id, "createWorktree")}>{zh ? "新建工作树" : "Create worktree"}</button>
            </>}
            {problem === "attachment" && <button type="button" className="btn small outline" onClick={() => onReload(entry.id)}>
              {zh ? "重新读取原图" : "Reload photos"}</button>}
            {laneHead && retry && item.input && (transfer === "local" || canReconcile) &&
              <button type="button" className="btn small primary" onClick={() => onRetry(item)}>
                {entry.phase === "paused" ? (zh ? "继续发送" : "Resume") : (zh ? "原样重试" : "Retry unchanged")}</button>}
            {laneHead && transfer === "host" && ["approval", "paused"].includes(entry.phase) &&
              <button type="button" className="btn small primary" onClick={() => void onControl(entry.id, "resume")}>{zh ? "继续发送" : "Resume"}</button>}
            {transfer === "host" && canSteer && item === nextTurn && !item.input?.literal && entry.phase === "queued" &&
              <button type="button" className="btn small outline" onClick={() => void onControl(entry.id, "steer")}>{zh ? "插入纠偏" : "Steer now"}</button>}
            {uncertain && canReconcile && !snapshot && <button type="button" className="btn small outline" onClick={() => void onControl(entry.id, "reconcile")}>
              {zh ? "核对" : "Check delivery"}</button>}
            {removable && snapshot && !hasDraft && !uncertain && !item.returned && problem !== "attachment" &&
              (canCancel || transfer === "local" || entry.phase === "failed" || entry.phase === "cancelled") &&
              <button type="button" className="btn small outline" onClick={() => onEdit(item)}>{zh ? "移回输入框" : "Move to composer"}</button>}
            {removable && <button type="button" className="btn small ghost" onClick={() => {
              if (uncertain && confirmDiscard !== entry.id) { setConfirmDiscard(entry.id); return; }
              setConfirmDiscard(undefined);
              void onControl(entry.id, "remove");
            }}>{uncertain ? confirmDiscard === entry.id ? (zh ? "确认移除副本" : "Confirm dismissal") : (zh ? "移除副本" : "Dismiss copy")
              : (zh ? "移除" : "Remove")}</button>}
          </div>
        </div>;
      })}
    </div>
  </TraySection>;
}
