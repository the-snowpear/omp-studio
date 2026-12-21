import { useState } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { fileFailureMessage } from "./fileFailure";
import { validConfirmation, type Confirmation } from "./documentReducer";
import type { FileDocument, FileDocumentSnapshot } from "./fileDocuments";

type Decision = { action: "overwrite" | "adopt"; confirmation: Confirmation };

export function FileConflict({ session, state, view, showDraft, copy }: {
  session: FileDocument; state: FileDocumentSnapshot; view: string; showDraft: () => void; copy: () => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [choice, setChoice] = useState<Decision>();
  const compared = state.comparisons.get(view);
  const busy = state.loading || state.saving || state.reads.has("comparison:" + view);
  const confirmation = session.confirmation(view);
  const stale = compared && !confirmation;
  const decide = (action: Decision["action"]) => {
    if (confirmation) setChoice({ action, confirmation });
  };
  const apply = () => {
    if (!choice || !validConfirmation(session.getSnapshot(), choice.confirmation)) return;
    setChoice(undefined);
    if (choice.action === "adopt") void session.adopt(choice.confirmation);
    else void session.save(choice.confirmation);
  };

  if (state.blocked || state.verifying) return <div className="file-banner" role="status">
    <Icon name="alert" extra="sm" />
    <span>{state.blocked ? (zh ? "尚未核实原文件来源，已暂停写入。" : "Original file source unverified. Writes are paused.")
      : state.error?.kind === "previewReceiptLost" ? fileFailureMessage(state.error, zh)
      : (zh ? "尚未确认磁盘是否已更新。草稿已保留。" : "Save not confirmed. Your draft is preserved.")}</span>
    <span className="file-banner-actions">
      {state.loaded && <button className="btn small outline" onClick={copy}>{zh ? "复制草稿" : "Copy draft"}</button>}
      <button className="btn small primary" disabled={state.reads.has("verify")} onClick={() => void (state.blocked ? session.reconnect() : session.refresh())}>{zh ? "重新核对" : "Check again"}</button>
    </span>
  </div>;
  if (!state.external && !compared) return null;
  if (choice && validConfirmation(state, choice.confirmation)) {
    const overwrite = choice.action === "overwrite";
    return <div className="file-banner" role="alert" onKeyDown={event => { if (event.key === "Escape") setChoice(undefined); }}>
      <Icon name="alert" extra="sm" />
      <span>{overwrite ? (zh ? "确认用当前草稿覆盖所示磁盘版本？" : "Replace the displayed disk version with your draft?")
        : (zh ? "确认放弃当前草稿，采用所示磁盘版本？" : "Discard your draft and use the displayed disk version?")}</span>
      <span className="file-banner-actions">
        <button autoFocus className="btn small outline" onClick={() => setChoice(undefined)}>{zh ? "取消" : "Cancel"}</button>
        <button className="btn small primary" disabled={busy} onClick={apply}>{overwrite ? (zh ? "确认覆盖" : "Confirm overwrite") : (zh ? "确认采用" : "Confirm discard")}</button>
      </span>
    </div>;
  }
  return <div className="file-banner" role="status">
    <Icon name="alert" extra="sm" />
    <span>{stale ? (zh ? "比较已过期。请更新比较后再选择。" : "Comparison out of date. Refresh before choosing.")
      : compared ? (zh ? "正在比较我的草稿和磁盘快照。" : "Comparing your draft with the disk snapshot.")
      : (zh ? "磁盘上的文件已被修改，你的本地修改已保留。" : "File changed on disk. Your edits are preserved.")}</span>
    <span className="file-banner-actions">
      <button className="btn small outline" disabled={busy} onClick={() => { setChoice(undefined); showDraft(); void session.compare(view); }}>
        {compared ? (zh ? "更新比较" : "Refresh comparison") : (zh ? "比较" : "Compare")}
      </button>
      {compared && !stale && <>
        <button className="btn small outline" disabled={busy} onClick={() => decide("adopt")}>{zh ? "采用磁盘版本" : "Use disk version"}</button>
        <button className="btn small outline" disabled={busy || !state.dirty || !state.file.writable} onClick={() => decide("overwrite")}>{zh ? "用草稿覆盖" : "Overwrite with draft"}</button>
      </>}
    </span>
  </div>;
}
