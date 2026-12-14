import { useEffect, useState } from "react";
import type { OutboxControl, OutboxEntry } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { TraySection } from "./ComposerTray";
import type { ComposerSnapshot } from "./types";

type Item = { entry: OutboxEntry; snapshot?: ComposerSnapshot; local?: boolean };
export function OutboxTray({ items, onControl, onEdit, hasDraft, canSteer }: {
  items: readonly Item[];
  canSteer: boolean;
  onControl(id: string, action: OutboxControl["action"]): Promise<boolean>;
  onEdit(snapshot: ComposerSnapshot): void;
  hasDraft: boolean;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [delayed, setDelayed] = useState<string>();
  const first = items[0]?.entry;
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => setDelayed(first.id), 400);
    return () => clearTimeout(timer);
  }, [first?.id]);
  if (!first || first.launch && items.length === 1) return null;
  const preparing = ["preparing", "queued", "dispatching", "launch"].includes(first.phase);
  if (preparing && items.length === 1 && delayed !== first.id) return null;
  const label = first.phase === "worktree" ? (zh ? "选择工作树" : "Choose worktree")
    : first.phase === "approval" ? (zh ? "等待确认" : "Awaiting approval")
    : first.phase === "unknown" ? (zh ? "请核对发送结果" : "Check delivery")
    : !preparing ? (zh ? "发送已暂停" : "Sending paused")
    : items.length > 1 ? (zh ? "待发消息" : "Queued messages") : (zh ? "正在准备会话" : "Preparing conversation");
  return <TraySection label={label} source="outbox" report={{ present: true, count: items.length, note: label,
    headline: { text: first.error || label, tone: preparing ? "plain" : "warn" } }}>
    <div className="prompt-recovery">
      {items.map(({ entry, snapshot, local }, index) => {
        const removable = !["preparing", "dispatching", "launch", "worktree"].includes(entry.phase) && (!local || entry.phase === "failed");
        return <div key={entry.id} className="prompt-recovery-row">
          <div className="prompt-recovery-text">{entry.error || snapshot?.text || label}</div>
          <div className="prompt-recovery-actions">
            {index === 0 && entry.phase === "worktree" && <>
              <button type="button" className="btn small outline" onClick={() => void onControl(entry.id, "continueHere")}>{zh ? "在此继续" : "Continue here"}</button>
              <button type="button" className="btn small primary" onClick={() => void onControl(entry.id, "createWorktree")}>{zh ? "新建工作树" : "Create worktree"}</button>
            </>}
            {index === 0 && !local && ["approval", "failed", "paused"].includes(entry.phase) &&
              <button type="button" className="btn small primary" onClick={() => void onControl(entry.id, "resume")}>{zh ? "继续发送" : "Resume"}</button>}
            {!local && canSteer && index === 0 && entry.phase === "queued" &&
              <button type="button" className="btn small outline" onClick={() => void onControl(entry.id, "steer")}>{zh ? "插入纠偏" : "Steer now"}</button>}
            {removable && snapshot && !hasDraft &&
              <button type="button" className="btn small outline" onClick={async () => { if (await onControl(entry.id, "remove")) onEdit(snapshot); }}>{zh ? "移回输入框" : "Move to composer"}</button>}
            {removable && <button type="button" className="btn small ghost" onClick={() => void onControl(entry.id, "remove")}>{zh ? "移除" : "Remove"}</button>}
          </div>
        </div>;
      })}
    </div>
  </TraySection>;
}
