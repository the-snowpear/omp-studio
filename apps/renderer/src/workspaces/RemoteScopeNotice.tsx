import { useState } from "react";
import { useExecutionTarget, useTargetMemory } from "./ExecutionTargets";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { executionTargetLabel, remoteConnectionPending, remoteStatusLabel } from "./remoteStatus";

export function RemoteScopeNotice({ route }: { readonly route?: string } = {}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const { preview } = usePreviewMode();
  const [error, setError] = useState("");
  // Keep acknowledgement in this workspace's UI memory, not in the Host diagnostic status.
  const [acknowledgedGeneration, setAcknowledgedGeneration] = useTargetMemory<number | null>("remote-scope:acknowledged-host-restart", () => null);
  const [busy, setBusy] = useState(false);
  if (!target.id || preview) return null;
  const status = target.inventory.statuses.find(value => value.id === target.id);
  const connected = status?.state === "connected";
  const generation = status?.generation ?? 0;
  const restartNotice = status?.hostRestarted && acknowledgedGeneration !== generation;
  if (connected && !status.operation && !restartNotice) {
    if (route === "workbench") return null;
    return <div className="remote-scope-label" role="status">{executionTargetLabel(target.kind, target.name)}</div>;
  }
  const installing = status?.operation === "installing-runtime";
  const recovering = remoteConnectionPending(status);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <div className={`remote-scope-notice${recovering || connected || installing ? "" : " disconnected"}`} role="status" aria-live="polite">
    <span><strong>{executionTargetLabel(target.kind, target.name)} · {remoteStatusLabel(status, zh)}</strong><br />
      {status?.message ?? (zh ? "连接已断开，未确认的命令不会自动重发。" : "Disconnected. Unconfirmed commands will not be resent automatically.")}
      {status?.attempt ? <small className="remote-retry-count">{zh ? `恢复尝试 ${status.attempt} / ${status.maxAttempts}${status.retryAt ? " · 退避等待中" : ""}` : `Recovery attempt ${status.attempt} / ${status.maxAttempts}${status.retryAt ? " · backing off" : ""}`}</small> : null}
    </span>
    {connected && !status.operation && restartNotice ? <button type="button" className="btn small outline" data-tip={zh ? "仅关闭此提示，不会改变连接或任务状态" : "Dismiss this notice without changing the connection or task state"} onClick={() => setAcknowledgedGeneration(generation)}>{zh ? "我知道了" : "Got it"}</button> : null}
    {!installing && !connected ? <>
      {recovering || busy ? <button className="btn small outline" onClick={() => void target.cancelConnection(target.id!).catch(cause => setError(String(cause)))}>{zh ? (recovering ? "取消恢复" : "取消连接") : (recovering ? "Cancel recovery" : "Cancel connection")}</button> : <button className="btn small outline" onClick={() => void run(async () => { await target.connect(target.id!); await target.refresh(); })}>{target.syncError ? (zh ? "重新同步" : "Resync") : (zh ? "重新连接" : "Reconnect")}</button>}
      <button className="btn small" disabled={busy} onClick={() => void target.select(null).catch(cause => setError(String(cause)))}>{zh ? "此计算机" : "This computer"}</button>
    </> : null}
    {error ? <span role="alert">{error}</span> : null}
  </div>;
}
