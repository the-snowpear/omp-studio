import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { LiveRequestDiagnostics } from "@omp-studio/studio-protocol";
import { DockPanel } from "../dock/DockContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage } from "../hostError";
import { DemoMark, UpgradeNotice, formatElapsed, useRuntime195 } from "../client/Runtime195Context";
import { previewRequestDiagnostics } from "../preview/runtime195Preview";
import "../client/runtime195.css";
import "./requestDebugPanel.css";

type Mode = "request" | "raw-sse" | "logs";
const MODES: readonly Mode[] = ["request", "raw-sse", "logs"];
const POLL_MS = 1500;
const MAX_LINES = 2000;

/** `/debug request`: the live model request, its raw SSE stream, or the provider log. */
export function RequestDebugPanel({ client, sessionId, agentId, preview, marks, available, visible }: {
  client: StudioClient;
  sessionId: string | undefined;
  agentId?: string | undefined;
  preview: boolean;
  marks: boolean;
  available: boolean;
  visible: boolean;
}) {
  const { t } = useI18n();
  const caps = useRuntime195();
  const [mode, setMode] = useState<Mode>("request");
  const [data, setData] = useState<LiveRequestDiagnostics | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const cursor = useRef<number | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  const supported = preview || caps.has("diagnostics.request.read");

  useEffect(() => { cursor.current = undefined; setLines([]); setData(null); setError(null); }, [mode, sessionId, agentId, preview, supported, available]);
  useEffect(() => {
    if (!visible || !supported) return;
    if (preview) { const sample = previewRequestDiagnostics(Date.now(), mode); setData(sample); setLines([...(mode === "raw-sse" ? sample.rawSseLines ?? [] : mode === "logs" ? sample.logLines ?? [] : [])]); return; }
    if (!available || !sessionId) return;
    let alive = true;
    let timer: number | undefined;
    const read = () => client.query("diagnostics.request.read", { sessionId, mode, ...(agentId ? { agentId } : {}), ...(cursor.current === undefined ? {} : { cursor: cursor.current }) })
      .then(result => {
        if (!alive) return;
        setData(result); setError(null);
        cursor.current = result.nextCursor ?? cursor.current;
        const incoming = mode === "raw-sse" ? result.rawSseLines : mode === "logs" ? result.logLines : undefined;
        if (incoming?.length) setLines(current => [...current, ...incoming].slice(-MAX_LINES));
      }, cause => { if (alive) setError(hostErrorMessage(cause, t("r195.debug.readFailed"))); });
    const poll = async () => {
      await read();
      if (alive) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [client, sessionId, agentId, mode, visible, supported, available, preview, t]);
  useEffect(() => {
    const element = scroller.current;
    if (follow && element) element.scrollTop = element.scrollHeight;
  }, [lines, follow]);

  if (!supported) return <div className="rdp"><UpgradeNotice /></div>;
  const copy = () => {
    const text = mode === "request" ? JSON.stringify(data, null, 2) : lines.join("\n");
    void scroller.current?.ownerDocument.defaultView?.navigator.clipboard?.writeText(text ?? "");
  };
  return (
    <div className="rdp">
      <div className="rdp-bar">
        <div className="seg" role="tablist" aria-label={t("r195.debug.mode")}>
          {MODES.map(item => <button key={item} type="button" role="tab" aria-selected={mode === item} className={mode === item ? "active" : undefined} onClick={() => setMode(item)}>{t(`r195.debug.modes.${item}`)}</button>)}
        </div>
        {preview ? <DemoMark marks={marks} /> : null}
        <span className="rdp-spacer" />
        {mode !== "request" ? (
          <label className="rdp-follow"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} />{t("r195.debug.follow")}</label>
        ) : null}
        <button type="button" className="r195-btn ghost" onClick={copy} disabled={!data && lines.length === 0}><Icon name="copy" extra="sm" />{t("r195.common.copy")}</button>
      </div>
      {error ? <div className="r195-error">{error}</div> : null}
      {!preview && !sessionId ? <div className="r195-empty">{t("r195.debug.noSession")}</div> : null}
      {mode === "request" ? (
        data ? <RequestSummary data={data} /> : <div className="r195-empty">{t("r195.debug.idle")}</div>
      ) : (
        <div className="rdp-lines r195-mono" ref={scroller} role="log" aria-live="off">
          {lines.length ? lines.map((line, index) => <div key={index} className={`rdp-line${line.startsWith("event:") ? " ev" : line.startsWith("data:") ? " data" : ""}`}>{line}</div>) : <div className="r195-empty">{t("r195.debug.noLines")}</div>}
          {data?.truncated ? <div className="rdp-trunc">{t("r195.debug.truncated")}</div> : null}
        </div>
      )}
    </div>
  );
}

function RequestSummary({ data }: { data: LiveRequestDiagnostics }) {
  const { t } = useI18n();
  const facts: [string, string][] = [
    [t("r195.debug.phase"), t(`r195.debug.phases.${data.phase}`)],
    ...(data.provider ? [[t("r195.debug.provider"), data.provider] as [string, string]] : []),
    ...(data.model ? [[t("r195.debug.model"), data.model] as [string, string]] : []),
    ...(data.ttftMs !== undefined ? [[t("r195.debug.ttft"), `${(data.ttftMs / 1000).toFixed(2)}s`] as [string, string]] : []),
    ...(data.elapsedMs !== undefined ? [[t("r195.debug.elapsed"), formatElapsed(data.elapsedMs)] as [string, string]] : []),
    [t("r195.debug.keepalive"), String(data.keepaliveCount)],
    [t("r195.debug.events"), `${data.eventCount}${data.eventsPerSecond !== undefined ? ` · ${data.eventsPerSecond.toFixed(1)}/s` : ""}`],
    ...(data.agentId ? [["Agent", data.agentId] as [string, string]] : []),
    ...(data.requestId ? [["request id", data.requestId] as [string, string]] : []),
  ];
  return (
    <div className="rdp-summary">
      <dl className="rdp-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {data.retries.length ? (
        <section><div className="r195-section-title">{t("r195.debug.retries")}</div>
          <ol className="rdp-list">{data.retries.map(retry => <li key={`${retry.attempt}-${retry.at}`}>
            <span>{retry.maxAttempts === undefined ? t("r195.stall.retryOpen", { attempt: retry.attempt }) : t("r195.stall.retryOf", { attempt: retry.attempt, max: retry.maxAttempts })}</span>
            {retry.status !== undefined ? <span className="r195-pill red">HTTP {retry.status}</span> : null}
            {retry.delayMs !== undefined ? <span className="muted">+{formatElapsed(retry.delayMs)}</span> : null}
            {retry.message ? <span className="rdp-msg">{retry.message}</span> : null}
          </li>)}</ol>
        </section>
      ) : null}
      {data.timeline.length ? (
        <section><div className="r195-section-title">{t("r195.debug.timeline")}</div>
          <ol className="rdp-list">{data.timeline.map((entry, index) => <li key={index}>
            <span className="rdp-at r195-mono">{data.startedAt ? `+${((entry.at - data.startedAt) / 1000).toFixed(2)}s` : new Date(entry.at).toLocaleTimeString()}</span>
            <span>{entry.kind}</span>{entry.detail ? <span className="rdp-msg">{entry.detail}</span> : null}
          </li>)}</ol>
        </section>
      ) : null}
      {data.responseHeaders && Object.keys(data.responseHeaders).length ? (
        <section><div className="r195-section-title">{t("r195.debug.headers")}</div>
          <dl className="rdp-headers r195-mono">{Object.entries(data.responseHeaders).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        </section>
      ) : null}
    </div>
  );
}

/** Mounts the panel into the static `request-debug` Dock slot. */
export function RequestDebugDock(props: Omit<Parameters<typeof RequestDebugPanel>[0], "visible">) {
  return <DockPanel id="request-debug">{visibility => <RequestDebugPanel {...props} visible={visibility.visible} />}</DockPanel>;
}
