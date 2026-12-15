import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ProcessCaptureKind, ProcessCaptureResult, ProcessDiagnosticsStatus } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_PROCESS_DIAGNOSTICS, previewDebugCapture } from "../preview/diagnosticsPreview";
import type { NativePreferencesContext } from "../settings/NativePreferencesPane";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";

const CAPTURES: readonly ProcessCaptureKind[] = ["profile", "report", "memory"];
const CAPTURE_ICONS: Readonly<Record<ProcessCaptureKind | "perf", IconName>> = { profile: "cpu", report: "doc", memory: "database", perf: "pulse" };
const PLATFORM_NAMES: Readonly<Record<string, string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

function formatBytes(bytes: number, language: string): string {
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: unit ? 1 : 0 }).format(value)} ${units[unit]}`;
}

export function ProcessDiagnosticsPane({ client, context, active }: {
  client: StudioClient;
  context?: NativePreferencesContext | undefined;
  active: boolean;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const target = useExecutionTarget();
  const idBase = useId();
  const [status, setStatus] = useState<ProcessDiagnosticsStatus>();
  const [capture, setCapture] = useState<ProcessCaptureResult>();
  const [busy, setBusy] = useState<ProcessCaptureKind>();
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
    setBusy(undefined);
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
  const ratio = predictions?.source === "native-history" && predictions.offered > 0 ? predictions.accepted / predictions.offered : undefined;
  const percent = new Intl.NumberFormat(resolvedLanguage, { style: "percent", maximumFractionDigits: 1 });
  const labels: Record<ProcessCaptureKind, string> = {
    profile: zh ? "CPU 采样（10 秒）" : "CPU profile (10 s)",
    report: zh ? "进程概况" : "Process report",
    memory: zh ? "内存统计" : "Memory counters",
  };
  const descriptions: Record<ProcessCaptureKind, string> = {
    profile: zh ? "连续采样 10 秒 CPU 调用栈，生成可在 DevTools 中打开的 .cpuprofile。" : "Samples CPU call stacks for 10 seconds into a .cpuprofile you can open in DevTools.",
    report: zh ? "系统、架构、CPU、版本、运行时长与内存汇总；不读取配置、日志或会话内容。" : "OS, architecture, CPU, versions, uptime and memory totals. No configuration, logs or session content.",
    memory: zh ? "当前 Runtime 进程的内存计数快照（JSON），适合前后对比。" : "A snapshot of the Runtime process memory counters (JSON) for before-and-after comparison.",
  };
  async function run(kind: ProcessCaptureKind) {
    if (preview) {
      setCapture(previewDebugCapture(kind));
      return;
    }
    if (captureLock.current) return;
    captureLock.current = true;
    const current = epoch.current;
    setBusy(kind);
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
        setBusy(undefined);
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
  const authTone = !auth ? "idle" : auth.sealingNewWrites === false || auth.mode === "off" ? "warn" : "ok";
  const keychainTone = !auth ? "idle" : auth.keychainAvailable ? "ok" : "warn";
  const supported = view?.captures.length ?? 0;
  const capturedAt = capture && Number.isFinite(capture.capturedAt)
    ? new Date(capture.capturedAt).toLocaleTimeString(resolvedLanguage, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : undefined;
  return (
    <section className="dx-panel dx-proc" aria-label={zh ? "Runtime 进程诊断" : "Runtime process diagnostics"} aria-busy={busy !== undefined}>
      <header className="dx-panel-head">
        <span className="dx-panel-icon"><Icon name="pulse" /></span>
        <h3>
          {zh ? "Runtime 进程诊断" : "Runtime process diagnostics"}
          {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
        </h3>
        {view ? <span className="dx-proc-platform">
          <Icon name={target.kind === "ssh" ? "server" : "monitor"} extra="sm" />
          {PLATFORM_NAMES[view.platform] ?? view.platform}{target.kind === "ssh" ? " · SSH" : ""}
        </span> : null}
      </header>

      <dl className="dx-proc-facts">
        <div className="dx-proc-fact" data-tone={authTone} style={{ "--i": 0 } as CSSProperties}>
          <dt><span className="dx-proc-fact-icon"><Icon name="lock" /></span><code>auth.encrypt</code></dt>
          <dd className="dx-proc-fact-value">{auth ? (auth.mode === "auto" ? (zh ? "自动" : "Automatic")
            : auth.mode === "on" ? (zh ? "强制开启" : "Forced on") : (zh ? "强制关闭" : "Forced off")) : "—"}</dd>
          {auth ? <dd className="dx-proc-fact-meta">
            <span className="dx-proc-tag">{auth.source === "environment" ? "OMP_AUTH_ENCRYPT"
              : auth.source === "global" ? "config.yml" : (zh ? "默认策略" : "Default policy")}</span>
          </dd> : null}
          {auth?.sealingNewWrites !== undefined ? <dd className="dx-proc-fact-note" data-tone={auth.sealingNewWrites ? "ok" : "warn"}>{auth.sealingNewWrites
            ? (zh ? "本机新写入凭据已加密" : "New local credential writes are encrypted")
            : (zh ? "本机新写入凭据采用明文存储" : "New local credential writes are stored in plaintext")}</dd> : null}
        </div>
        <div className="dx-proc-fact" data-tone={keychainTone} style={{ "--i": 1 } as CSSProperties}>
          <dt><span className="dx-proc-fact-icon"><Icon name="shield-key" /></span><span>{zh ? "系统密钥库" : "OS keychain"}</span></dt>
          <dd className="dx-proc-fact-value">{auth ? (auth.keychainAvailable ? (zh ? "可用" : "Available")
            : (zh ? "当前 Runtime 无法无交互访问" : "Unavailable without interaction")) : "—"}</dd>
          <dd className="dx-proc-fact-hint">{zh ? <>使用 <code>omp auth --help</code> 查看 CLI 管理方式</> : <>See <code>omp auth --help</code> for CLI management</>}</dd>
        </div>
        <div className="dx-proc-fact" data-tone={ratio === undefined ? "idle" : "accent"} style={{ "--i": 2 } as CSSProperties}>
          <dt><span className="dx-proc-fact-icon"><Icon name="sparkles" /></span><span>{zh ? "预测建议接受率" : "Prediction acceptance"}</span></dt>
          <dd className="dx-proc-fact-value">{ratio !== undefined && predictions
            ? `${percent.format(ratio)} · ${predictions.accepted}/${predictions.offered}`
            : "—"}</dd>
          <dd className="dx-proc-fact-hint"><code>omp stats --predictions</code></dd>
          {ratio !== undefined ? <dd className="dx-proc-gauge" aria-hidden="true">
            <svg viewBox="0 0 36 36"><circle className="dx-proc-gauge-track" cx="18" cy="18" r="15" pathLength={100} />
              <circle className="dx-proc-gauge-arc" cx="18" cy="18" r="15" pathLength={100} style={{ "--p": Math.round(ratio * 1000) / 10 } as CSSProperties} /></svg>
          </dd> : null}
        </div>
      </dl>

      <div className="dx-group-label">
        {zh ? "采集快照" : "Capture a snapshot"}
        {view ? <span className="dx-proc-count">{zh ? `${supported}/${CAPTURES.length} 项可用` : `${supported} of ${CAPTURES.length} available`}</span> : null}
      </div>
      <div className="dx-proc-captures">
        {CAPTURES.map((kind, index) => {
          const supportedKind = !!view?.captures.includes(kind);
          const running = busy === kind;
          return (
            <button key={kind} type="button" className="dx-proc-capture" data-kind={kind} data-running={running || undefined}
              style={{ "--i": index } as CSSProperties}
              aria-label={labels[kind]} aria-describedby={`${idBase}-${kind}`}
              title={view && !supportedKind ? (zh ? "当前 Runtime 不支持此采集方式" : "This Runtime does not support this capture") : undefined}
              disabled={busy !== undefined || !(preview || canCapture) || !supportedKind} onClick={() => void run(kind)}>
              <span className="dx-proc-capture-icon"><Icon name={CAPTURE_ICONS[kind]} /></span>
              <span className="dx-proc-capture-copy">
                <span className="dx-proc-capture-label">{labels[kind]}</span>
                <span className="dx-proc-capture-desc" id={`${idBase}-${kind}`}>{descriptions[kind]}</span>
              </span>
              <span className="dx-proc-capture-go" aria-hidden="true">
                {running ? <span className="spinner" /> : <Icon name={supportedKind ? "arrow-r" : "lock"} extra="sm" />}
              </span>
            </button>
          );
        })}
      </div>

      {busy !== undefined ? <p className="dx-proc-progress" role="status">{zh ? "正在采集诊断…" : "Capturing diagnostics…"}</p> : null}
      {!view || !view.captures.length ? <p className="dx-proc-empty">
        <Icon name="info" extra="sm" />
        <span>{available && !view && !error ? (zh ? "正在读取 Runtime 状态…" : "Reading Runtime status…")
          : view?.unavailableReason === "artifact-channel" ? (zh ? "此连接无法保存诊断产物。" : "Artifact storage is unavailable on this connection.")
          : (zh ? "此连接无法读取 Runtime 诊断。" : "Runtime diagnostics are unavailable on this connection.")}</span>
      </p> : null}
      {capture ? <div className="dx-proc-result" role="status" key={`${capture.id}:${capture.kind}:${capture.asset.name}`}>
        <span className="dx-proc-result-icon"><Icon name={CAPTURE_ICONS[capture.kind] ?? "file"} /><i><Icon name="check" extra="sm" /></i></span>
        <span className="dx-proc-result-copy">
          <span className="dx-proc-result-title">{preview ? (zh ? "采集完成" : "Capture complete") : (zh ? "已保存到产物库" : "Saved to Artifact library")}</span>
          <code>{capture.asset.name}</code>
          {Number.isFinite(capture.asset.bytes) || capturedAt ? <span className="dx-proc-result-meta">
            {Number.isFinite(capture.asset.bytes) ? <span>{formatBytes(capture.asset.bytes, resolvedLanguage)}</span> : null}
            {capturedAt ? <time dateTime={new Date(capture.capturedAt).toISOString()}>{capturedAt}</time> : null}
          </span> : null}
        </span>
        {!preview && !target.id && globalThis.ompStudioChrome?.exportArtifact ? (
          <button type="button" className="btn small outline" onClick={() => void save(capture.asset.artifactId)}>
            <Icon name="download" extra="sm" />{zh ? "另存为" : "Save as"}
          </button>
        ) : null}
      </div> : null}
      {error ? <p role="alert" className="dx-proc-error">
        <Icon name="alert-c" extra="sm" />
        <span>{hostErrorMessage(error.cause, error.operation === "capture"
          ? (zh ? "采集失败，请重试。" : "Capture failed. Try again.")
          : error.operation === "save" ? (zh ? "另存失败。" : "Save failed.")
          : (zh ? "读取 Runtime 状态失败。" : "Could not read Runtime status."))}</span>
      </p> : null}
    </section>
  );
}
