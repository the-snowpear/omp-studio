import { useId, useState } from "react";
import type { McpMountConfig } from "@omp-studio/studio-protocol";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";

/** A process-local mount is deliberately separate from the persistent configuration editor. */
export function McpMountForm({ busy, error, demo, onMount, onCancel }: {
  busy: boolean;
  error: string;
  demo: boolean;
  onMount: (name: string, config: McpMountConfig) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState("");
  const [transport, setTransport] = useState("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [url, setUrl] = useState("");
  return <form className="runtime-mcp-mount" role="dialog" aria-labelledby={`${id}-title`} onKeyDown={event => { if (event.key === "Escape" && !busy) { event.stopPropagation(); onCancel(); } }} onSubmit={event => {
    event.preventDefault();
    if (!busy) void onMount(name, transport === "stdio" ? { type: "stdio", command, args: args.split(/\r?\n/u).filter(Boolean) } : { type: "http", url });
  }}>
    <h4 id={`${id}-title`}>{t("mcpRuntime.dynamicMount")}</h4>
    <p className="muted small">{t("mcpRuntime.mountDescription")}</p>
    {demo ? <p className="muted small">{t("mcpRuntime.mountDemo")}</p> : null}
    <label>{t("mcpRuntime.name")}<input autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
    <label>{t("mcpRuntime.transport")}<AppSelect value={transport} disabled={busy} onChange={event => setTransport(event.target.value)}><option value="stdio">stdio</option><option value="http">HTTP</option></AppSelect></label>
    {transport === "stdio" ? <>
      <label>{t("mcpRuntime.executable")}<input value={command} disabled={busy} onChange={event => setCommand(event.target.value)} /></label>
      <label>{t("mcpRuntime.arguments")}<textarea rows={3} value={args} disabled={busy} onChange={event => setArgs(event.target.value)} /></label>
    </> : <label>URL<input value={url} disabled={busy} onChange={event => setUrl(event.target.value)} /></label>}
    {error ? <p role="alert" className="runtime-catalog-notice error">{error}</p> : null}
    <div className="dk-actions"><button type="button" className="btn small outline" disabled={busy} onClick={onCancel}>{t("mcpRuntime.cancel")}</button><button type="submit" className="btn small primary" disabled={busy}>{busy ? (t("mcpRuntime.mounting")) : (t("mcpRuntime.mount"))}</button></div>
  </form>;
}
