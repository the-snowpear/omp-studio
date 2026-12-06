import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ProcessCaptureKind, ProcessCaptureResult, ProcessDiagnosticsStatus } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_PROCESS_DIAGNOSTICS, previewDebugCapture } from "../preview/diagnosticsPreview";
import type { NativePreferencesContext } from "../settings/NativePreferencesPane";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";

const CAPTURES: readonly ProcessCaptureKind[] = ["profile", "report", "memory"];
const PLATFORM_NAMES: Readonly<Record<string, string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

export function ProcessDiagnosticsPane({ client, context, active }: {
  client: StudioClient;
  context?: NativePreferencesContext | undefined;
  active: boolean;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const target = useExecutionTarget();
  const [status, setStatus] = useState<ProcessDiagnosticsStatus>();
  const [capture, setCapture] = useState<ProcessCaptureResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ operation: "status" | "capture" | "save"; cause: unknown }>();
  const epoch = useRef(0);
  const captureLock = useRef(false);
  const sessionId = context?.sessionId;
  const available = !!(sessionId && context?.available && context.capabilities?.capabilities.some(
    capability => capability.id === "diagnostics.debug.status" && capability.grade !== "unavailable",
  ));
  const canCapture = context?.capabilities?.capabilities.some(
    capability => capability.id === "diagnostics.debug.capture" && capability.grade !== "unavailable",
  );
  useEffect(() => {
    const current = ++epoch.current;
    setStatus(undefined);
    setCapture(undefined);
    captureLock.current = false;
    setBusy(false);
    setError(undefined);
    if (!active || preview || !available) return;
    void client.command("diagnostics.debug.status", { sessionId: sessionId! })
      .then(handle => waitReceipt<{ result: ProcessDiagnosticsStatus }>(client, handle.requestId))
      .then(value => { if (epoch.current === current) setStatus(value.result); })
      .catch(cause => { if (epoch.current === current) setError({ operation: "status", cause }); });
    return () => { epoch.current++; };
  }, [active, available, client, preview, sessionId]);
  const view = preview ? PREVIEW_PROCESS_DIAGNOSTICS : status;
  const auth = view?.authEncryption;
  const predictions = view?.predictions;
  const percent = new Intl.NumberFormat(resolvedLanguage, { style: "percent", maximumFractionDigits: 1 });
  const labels: Record<ProcessCaptureKind, string> = {
    profile: zh ? "CPU 采样（10 秒）" : "CPU profile (10 s)",
    report: zh ? "进程概况" : "Process report",
    memory: zh ? "内存统计" : "Memory counters",
  };
  async function run(kind: ProcessCaptureKind) {
    if (preview) {
      setCapture(previewDebugCapture(kind));
      return;
    }
    if (captureLock.current) return;
    captureLock.current = true;
    const current = epoch.current;
    setBusy(true);
    setError(undefined);
    try {
      const handle = await client.command("diagnostics.debug.capture", { sessionId: sessionId!, capture: { kind } });
      const result = await waitReceipt<{ result: ProcessCaptureResult }>(client, handle.requestId, 60_000);
      if (epoch.current === current) setCapture(result.result);
    } catch (cause) {
      if (epoch.current === current) setError({ operation: "capture", cause });
    } finally {
      if (epoch.current === current) {
        captureLock.current = false;
        setBusy(false);
      }
    }
  }
  async function save(artifactId: string) {
    const current = epoch.current;
    try {
      const result = await globalThis.ompStudioChrome?.exportArtifact?.({ artifactId });
      if (result?.ok === false && epoch.current === current) setError({ operation: "save", cause: result });
    } catch (cause) {
      if (epoch.current === current) setError({ operation: "save", cause });
    }
  }
  return (
    <section className="dx-process-capture" aria-label={zh ? "Runtime 进程诊断" : "Runtime process diagnostics"}>
      <header className="dx-process-heading">
        <Icon name="pulse" />
        <h3>{zh ? "Runtime 进程诊断" : "Runtime process diagnostics"}</h3>
        {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span>
          : view ? <span className="chip gray xs">{PLATFORM_NAMES[view.platform] ?? view.platform}{target.kind === "ssh" ? " · SSH" : ""}</span> : null}
      </header>
      <dl className="dx-process-facts">
        <div>
          <dt><code>auth.encrypt</code></dt>
          <dd>{auth ? (auth.mode === "auto" ? (zh ? "自动" : "Automatic")
            : auth.mode === "on" ? (zh ? "强制开启" : "Forced on") : (zh ? "强制关闭" : "Forced off")) : "—"}</dd>
          {auth ? <dd className="muted">{auth.source === "environment" ? "OMP_AUTH_ENCRYPT"
            : auth.source === "global" ? "config.yml" : (zh ? "默认策略" : "Default policy")}</dd> : null}
          {auth?.sealingNewWrites !== undefined ? <dd className="muted">{auth.sealingNewWrites
            ? (zh ? "本机新写入凭据已加密" : "New local credential writes are encrypted")
            : (zh ? "本机新写入凭据采用明文存储" : "New local credential writes are stored in plaintext")}</dd> : null}
        </div>
        <div>
          <dt>{zh ? "系统密钥库" : "OS keychain"}</dt>
          <dd>{auth ? (auth.keychainAvailable ? (zh ? "可用" : "Available")
            : (zh ? "当前 Runtime 无法无交互访问" : "Unavailable without interaction")) : "—"}</dd>
          <dd className="muted">{zh ? "使用 omp auth --help 查看 CLI 管理方式" : "See omp auth --help for CLI management"}</dd>
        </div>
        <div>
          <dt>{zh ? "预测建议接受率" : "Prediction acceptance"}</dt>
          <dd>{predictions?.source === "native-history" && predictions.offered > 0
            ? `${percent.format(predictions.accepted / predictions.offered)} · ${predictions.accepted}/${predictions.offered}`
            : "—"}</dd>
          <dd className="muted"><code>omp stats --predictions</code></dd>
        </div>
      </dl>
      <div className="dx-process-actions">
        {CAPTURES.map(kind => (
          <button key={kind} type="button" className="btn small outline"
            title={view && !view.captures.includes(kind) ? (zh ? "当前 Runtime 不支持此采集方式" : "This Runtime does not support this capture") : undefined}
            disabled={busy || !(preview || canCapture) || !view?.captures.includes(kind)} onClick={() => void run(kind)}>
            {labels[kind]}
          </button>
        ))}
      </div>
      {busy ? <p className="muted" role="status">{zh ? "正在采集诊断…" : "Capturing diagnostics…"}</p> : null}
      {!view || !view.captures.length ? <p className="muted">
        {available && !view && !error ? (zh ? "正在读取 Runtime 状态…" : "Reading Runtime status…")
          : view?.unavailableReason === "artifact-channel" ? (zh ? "此连接无法保存诊断产物。" : "Artifact storage is unavailable on this connection.")
          : (zh ? "此连接无法读取 Runtime 诊断。" : "Runtime diagnostics are unavailable on this connection.")}
      </p> : null}
      {capture ? <div className="dx-process-result" role="status">
        <Icon name="check" extra="sm" />
        <span>{preview ? (zh ? "采集完成" : "Capture complete") : (zh ? "已保存到产物库" : "Saved to Artifact library")} · <code>{capture.asset.name}</code></span>
        {!preview && !target.id && globalThis.ompStudioChrome?.exportArtifact ? (
          <button type="button" className="btn small outline" onClick={() => void save(capture.asset.artifactId)}>
            {zh ? "另存为" : "Save as"}
          </button>
        ) : null}
      </div> : null}
      {error ? <p role="alert" className="muted">
        {hostErrorMessage(error.cause, error.operation === "capture"
          ? (zh ? "采集失败，请重试。" : "Capture failed. Try again.")
          : error.operation === "save" ? (zh ? "另存失败。" : "Save failed.")
          : (zh ? "读取 Runtime 状态失败。" : "Could not read Runtime status."))}
      </p> : null}
    </section>
  );
}
