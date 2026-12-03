import { useCallback, useState } from "react";
import type { RuntimeConnection, StudioClient } from "@omp-studio/client-contract";
import { ActionProgressBar, type ActionProgress } from "./ActionProgressBar";
import {
  formatRuntimeAutoRespawnCopy,
  formatRuntimeDisconnectCopy,
  formatRuntimeUnavailableCopy,
  runtimeCanReconnect,
} from "./diagnosticsModel";
import { ensureRuntimeConnection } from "./runtimeEnsure";
import { useI18n } from "./i18n";
import { usePreviewMode } from "./preview/PreviewContext";
import { StatusNotice } from "./StatusNotice";

/**
 * Runtime connection notice. Where it sits decides its layer:
 * - `header`: a status capsule in the secondary page header (AppShell);
 * - `float`: the same capsule floating over the conversation (workbench);
 * - `inline`: an in-flow card for a surface that explains the state in its
 *   own context (Agent Hub roster).
 * A Runtime that simply has not started yet stays a quiet capsule; a real
 * failure opens its card with the reason and the way back.
 */
export function RuntimeLossBanner({
  runtime,
  preview = false,
  client,
  placement = "header",
  autoOpen,
  onOpenDiagnostics,
}: {
  runtime?: RuntimeConnection;
  preview?: boolean;
  client?: StudioClient;
  placement?: "header" | "float" | "inline";
  /** Whether a failure opens its card unasked (default: yes). */
  autoOpen?: boolean;
  onOpenDiagnostics?: () => void;
}) {
  const { marks } = usePreviewMode();
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ActionProgress | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reconnect = useCallback(async () => {
    if (preview) {
      setMessage(
        marks
          ? (zh ? "已重新连接 Runtime（演示）" : "Reconnected to Runtime (Demo)")
          : (zh ? "Runtime 已重新连接" : "Runtime reconnected"),
      );
      return;
    }
    if (client === undefined) {
      setMessage(zh ? "当前环境无法重新连接 Runtime" : "Cannot reconnect Runtime in this environment");
      return;
    }
    setBusy(true);
    setMessage(null);
    setProgress({ label: zh ? "正在请求连接" : "Requesting connection", step: 1, steps: 2 });
    const result = await ensureRuntimeConnection(client, {}, setProgress);
    setMessage(result.ok ? (zh ? "Runtime 已重新连接" : "Runtime reconnected") : result.message);
    setBusy(false);
    setProgress(null);
  }, [client, marks, preview, zh]);

  const status = runtime?.status ?? "unavailable";
  if (status === "connecting") {
    return (
      <StatusNotice
        tone="busy"
        noticeKey="connecting"
        placement={placement}
        zh={zh}
        title={zh ? "Runtime 正在准备" : "Runtime is preparing"}
        detail={zh ? "工作台已可用；连接完成后即可发送消息。" : "The workbench is ready; you can send messages once connected."}
      />
    );
  }
  if (status !== "disconnected" && status !== "unavailable") {
    return null;
  }

  // Every real failure records an unavailableCode. Unavailable with no facts is
  // a conversation that has not attached a Runtime yet (an opened history or
  // dormant project): it starts on the first send, so it is not a loss.
  const dormant = status === "unavailable" && runtime?.unavailableCode === undefined && runtime?.unavailableReason === undefined;
  const copy = dormant
    ? {
        title: zh ? "Runtime 未启动" : "Runtime not started",
        detail: zh ? "发送消息时会自动连接，也可以现在连接。" : "It connects automatically when sending a message, or you can connect now.",
      }
    : status === "disconnected"
      ? formatRuntimeDisconnectCopy(runtime?.disconnectCode, runtime?.disconnectReason, t, runtime)
      : formatRuntimeUnavailableCopy(runtime?.unavailableCode, runtime?.unavailableReason, t, runtime?.rejectionCode);
  const actionMessage = message !== null && !copy.detail.includes(message) ? message : null;
  const auto = runtime?.autoRespawn === undefined ? undefined : formatRuntimeAutoRespawnCopy(runtime.autoRespawn, t);
  const canReconnect = runtimeCanReconnect(runtime);
  const connectLabel = busy ? (zh ? "正在连接…" : "Connecting…") : dormant ? (zh ? "立即连接" : "Connect now") : (zh ? "重新连接" : "Reconnect");
  const label = dormant
    ? copy.title
    : status === "disconnected"
      ? (zh ? "Runtime 已断开" : "Runtime disconnected")
      : (zh ? "Runtime 不可用" : "Runtime unavailable");

  return (
    <StatusNotice
      tone={dormant ? "info" : "danger"}
      noticeKey={dormant ? "dormant" : `${status}:${runtime?.unavailableCode ?? runtime?.disconnectCode ?? ""}`}
      placement={placement}
      {...(autoOpen === undefined ? {} : { autoOpen })}
      expand={progress !== null || actionMessage !== null}
      onFold={() => setMessage(null)}
      busy={busy}
      zh={zh}
      label={label}
      title={copy.title}
      detail={auto === undefined ? copy.detail : `${copy.detail} ${auto}${zh ? "。" : "."}`}
      quickAction={dormant && canReconnect ? (
        <button type="button" className="np-act" disabled={busy} onClick={() => void reconnect()}>{connectLabel}</button>
      ) : undefined}
      actions={canReconnect || onOpenDiagnostics ? (
        <>
          {canReconnect ? (
            <button type="button" className={`btn small ${dormant ? "outline" : "primary"}`} disabled={busy} onClick={() => void reconnect()}>
              {connectLabel}
            </button>
          ) : null}
          {onOpenDiagnostics ? (
            <button type="button" className="btn small" onClick={onOpenDiagnostics}>
              {zh ? "诊断中心" : "Diagnostics"}
            </button>
          ) : null}
        </>
      ) : undefined}
      footer={progress !== null || actionMessage !== null ? (
        <>
          {actionMessage === null ? null : <div className="nc-note">{actionMessage}</div>}
          {progress === null ? null : <ActionProgressBar compact label={progress.label} step={progress.step} steps={progress.steps} />}
        </>
      ) : undefined}
    />
  );
}
