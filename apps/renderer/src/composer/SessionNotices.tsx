import { useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { PendingCompaction, SessionEnabledCapabilities } from "@omp-studio/studio-protocol";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { describePresetEdits } from "../models/presetEdits";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_PENDING_COMPACTION, PREVIEW_PRESET_EDITS } from "../preview/sessionOptionsPreview";
import { TraySection } from "./ComposerTray";

function compactionReason(reason: PendingCompaction["reason"], zh: boolean): string {
  switch (reason) {
    case "model-switch": return zh ? "已切换模型" : "Model switched";
    case "idle-timeout": return zh ? "会话空闲超时" : "Session idle timeout";
    case "expired": return zh ? "上下文缓存已过期" : "Context cache expired";
    case "refresh-missed": return zh ? "缓存未及时刷新" : "Cache refresh missed";
  }
}

interface Props {
  client: StudioClient;
  sessionId: string | undefined;
  state: SessionEnabledCapabilities | undefined;
  canCancel: boolean;
  showDemo: boolean;
  onPresets: () => void;
}

export function SessionNotices({ client, sessionId, state, canCancel, showDemo, onPresets }: Props) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const pending = preview ? (showDemo && !dismissed ? PREVIEW_PENDING_COMPACTION : undefined) : state?.pendingCompaction;
  const edits = preview ? (showDemo ? PREVIEW_PRESET_EDITS : undefined) : state?.unsavedPreset;
  if (!pending && !edits) return null;

  const cancel = async () => {
    if (!pending || busy) return;
    if (preview) { setDismissed(true); return; }
    if (!sessionId || !canCancel) return;
    setBusy(true);
    setError(undefined);
    try {
      const handle = await client.command("session.compaction.cancel", { sessionId, id: pending.id });
      await waitReceipt(client, handle.requestId);
    } catch (cause) { setError(cause); }
    finally { setBusy(false); }
  };

  const tokens = (value: number) => value.toLocaleString(zh ? "zh-CN" : "en-US");
  const target = pending?.targetTokens === undefined ? "" :
    zh ? ` · 目标 ${tokens(pending.targetTokens)} tokens` : ` · target ${tokens(pending.targetTokens)} tokens`;
  const title = pending && (zh ? `下次发送前将使用 ${pending.method} 压缩${target}` : `${pending.method} compaction before next send${target}`);
  const presetTitle = edits && (zh ? `预设「${edits.name}」有未保存的修改` : `Unsaved changes to preset “${edits.name}”`);
  const failure = error ? hostErrorMessage(error, zh ? "无法取消待压缩任务" : "Could not cancel pending compaction") : undefined;
  return <TraySection source="session" label={zh ? "会话提示" : "Session notices"} report={{
    present: true, count: Number(!!pending) + Number(!!edits), demo: preview && marks,
    headline: { text: [failure || title, presetTitle].filter(Boolean).join(" · "), tone: failure ? "error" : "warn" },
  }}>
    {pending && <div className="ctray-row" role="status">
      <span className="ctray-row-mark"><Icon name="handoff" extra="sm" /></span>
      <span className="ctray-row-copy">
        <span className="ctray-row-title">{title}</span>
        <span className="ctray-row-sub">{compactionReason(pending.reason, zh)} · {zh ? "当前" : "Current"} {tokens(pending.contextTokens)} · {zh ? "阈值" : "Threshold"} {tokens(pending.thresholdTokens)} tokens</span>
        {failure && <span role="alert">{failure}</span>}
      </span>
      <span className="ctray-row-actions">
        <button type="button" className="btn small ghost" disabled={busy || (!preview && !canCancel)} onClick={() => void cancel()}>
          {zh ? "跳过本次压缩" : "Skip this compaction"}
        </button>
      </span>
    </div>}
    {edits && <div className="ctray-row" role="status">
      <span className="ctray-row-mark"><Icon name="layers" extra="sm" /></span>
      <span className="ctray-row-copy">
        <span className="ctray-row-title">{presetTitle}</span>
        <span className="ctray-row-sub">{zh ? "仅本会话" : "This session only"} · {describePresetEdits(edits, zh)}</span>
      </span>
      <span className="ctray-row-actions"><button type="button" className="btn small ghost" onClick={onPresets}>
        {zh ? "管理预设" : "Manage presets"}
      </button></span>
    </div>}
  </TraySection>;
}
