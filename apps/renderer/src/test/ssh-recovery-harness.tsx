// Isolated QA entry, excluded from the packaged Vite inputs. Never connects to SSH or WSL.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { StudioClientImpl } from "@omp-studio/client";
import type { ClientTransport } from "@omp-studio/client-contract";
import { createContractFixtureApi } from "@omp-studio/testkit";
import type { RemoteApi, RemoteConnectionStatus, RemoteInventory } from "../../../desktop/src/remote/shared";
import { ExecutionTargets, useExecutionTarget } from "../workspaces/ExecutionTargets";
import { ExecutionTargetPicker } from "../workspaces/ExecutionTargetPicker";
import { RemoteScopeNotice } from "../workspaces/RemoteScopeNotice";
import { PreviewModeProvider, usePreviewMode } from "../preview/PreviewContext";
import { I18nProvider, useI18n } from "../i18n";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../App.css";
import "../workspaces/ssh.css";

const fixture = createContractFixtureApi() as unknown as ClientTransport;
const local = new StudioClientImpl(fixture);
const listeners = new Set<() => void>();
let generation = 1;
let language: "zh" | "en" = "zh";
let failSync = false;
const calls = { connect: 0, disconnect: 0, command: 0 };
let inventory: RemoteInventory = { activeId: "qa", profiles: [{ id: "qa", name: "Ubuntu QA", host: "example.invalid", platform: "linux" }], statuses: [{ id: "qa", state: "connected", generation }] };
function broadcast() { for (const listener of listeners) listener(); }
function localizeStatus(status: RemoteConnectionStatus, locale: "zh" | "en"): RemoteConnectionStatus {
  const zh = locale === "zh";
  const message = status.state === "recovering"
    ? (zh ? "网络连接中断，正在等待重新附加原 Host；命令不会自动重发" : "Connection lost; waiting to reattach to the original Host. Commands will not be resent automatically.")
    : status.state === "degraded"
      ? (zh ? "远端响应迟缓，暂停新的写操作并检查通道；不重启 Host" : "The remote Host is responding slowly; pausing new writes and checking the channel without restarting the Host.")
      : status.hostRestarted
        ? (zh ? "远端 Host 已更换实例；已重新读取状态，不能保证原任务仍在运行" : "Remote Host restarted with a new instance; state was reloaded, and prior tasks cannot be guaranteed to still be running")
        : undefined;
  return { ...status, ...(message ? { message } : {}) };
}
function setStatus(state: RemoteConnectionStatus["state"], locale: "zh" | "en", hostRestarted = false) {
  if (state === "connected") generation++;
  inventory = { ...inventory, statuses: [localizeStatus({ id: "qa", state, generation, hostRestarted, ...(state === "recovering" ? { attempt: 2, maxAttempts: 5, retryAt: Date.now() + 4_000 } : {}) }, locale)] };
  broadcast();
}
const unavailable = async () => { throw new Error(language === "zh" ? "隔离演示不执行实际操作" : "The isolated demo does not execute real operations"); };
globalThis.ompStudioRemote = {
  list: async () => inventory,
  onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  onEvent: () => () => {},
  bootstrap: async () => { if (failSync) throw new Error(language === "zh" ? "演示：快照暂不可用" : "Demo: snapshot temporarily unavailable"); return fixture.bootstrap(); },
  query: (_id, request) => fixture.query(request),
  command: async () => { calls.command++; return unavailable(); },
  save: unavailable, remove: unavailable, register: unavailable, directories: unavailable, installRuntime: unavailable, approveDeployment: unavailable, retryNetwork: unavailable,
  connect: async () => { calls.connect++; failSync = false; setStatus("connected", language); },
  disconnect: async () => { calls.disconnect++; setStatus("disconnected", language); },
  select: async id => { inventory = { ...inventory, activeId: id }; },
} satisfies RemoteApi;
localStorage.setItem("omp.previewMode", "0");
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
function Surface({ onLanguage }: { onLanguage(next: "zh" | "en"): void }) {
  const [draft, setDraft] = useState("");
  const target = useExecutionTarget();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, setPreview } = usePreviewMode();
  const raw = inventory.statuses[0];
  return <main style={{ padding: 24, maxWidth: 840, margin: "auto" }}>
    <h1>{zh ? "远端连接恢复 · 隔离演示" : "Remote connection recovery · isolated demo"}</h1>
    <p>{zh ? "仅模拟主进程状态。不连接服务器、不接收真实密码、不发送命令。" : "Simulated main-process state only. No server connections, real passwords or commands."}</p>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, margin: "24px 0" }}>
      <button className="btn outline" onClick={() => onLanguage("zh")}>中文</button>
      <button className="btn outline" onClick={() => onLanguage("en")}>English</button>
      <button className="btn outline" onClick={() => setPreview(!preview)}>{zh ? (preview ? "切换真实显示路径" : "切换预览显示路径") : (preview ? "Use real display path" : "Use preview display path")}</button>
    </div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, margin: "24px 0" }}>
      <button className="btn outline" onClick={() => setStatus("degraded", resolvedLanguage)}>{zh ? "响应迟缓" : "Degraded"}</button>
      <button className="btn outline" onClick={() => setStatus("recovering", resolvedLanguage)}>{zh ? "模拟断线" : "Simulate disconnect"}</button>
      <button className="btn outline" onClick={() => { failSync = false; setStatus("connected", resolvedLanguage); }}>{zh ? "恢复通道" : "Recover channel"}</button>
      <button className="btn outline" onClick={() => { failSync = false; setStatus("connected", resolvedLanguage, true); }}>{zh ? "模拟 Host 实例变化" : "Simulate Host instance change"}</button>
      <button className="btn outline" onClick={broadcast}>{zh ? "刷新同一代次状态" : "Refresh same-generation state"}</button>
      <button className="btn outline" onClick={() => { failSync = true; setStatus("connected", resolvedLanguage); }}>{zh ? "同步失败" : "Fail synchronization"}</button>
      <button className="btn outline" onClick={() => { failSync = false; }}>{zh ? "解除同步故障" : "Clear synchronization fault"}</button>
    </div>
    <ExecutionTargetPicker />
    <label style={{ display: "grid", gap: 8, marginTop: 24 }}>{zh ? "未保存的编辑" : "Unsaved edit"}<textarea aria-label={zh ? "未保存的编辑" : "Unsaved edit"} value={draft} onChange={event => setDraft(event.target.value)} style={{ minHeight: 120, width: "100%", background: "var(--surface)", color: "var(--text)", padding: 12, border: "1px solid var(--border)" }} /></label>
    <p>{zh ? "当前" : "Current"}：{target.inventory.statuses[0]?.state} · {zh ? "同步版本" : "Sync revision"} {target.syncRevision}</p>
    <p data-testid="remote-diagnostics">{zh ? "原始诊断" : "Raw diagnostics"}：hostRestarted={String(raw?.hostRestarted ?? false)} · generation={raw?.generation}</p>
    <p data-testid="remote-api-calls">{zh ? "API 调用次数" : "API call counts"}：connect={calls.connect} · disconnect={calls.disconnect} · command={calls.command}</p>
    <RemoteScopeNotice />
  </main>;
}
function Harness() {
  const [locale, setLocale] = useState(language);
  const changeLanguage = (next: "zh" | "en") => {
    language = next;
    setLocale(next);
    inventory = { ...inventory, statuses: inventory.statuses.map(status => localizeStatus(status, next)) };
    broadcast();
  };
  return <I18nProvider forcedLanguage={locale}><PreviewModeProvider switchEnabled><ExecutionTargets client={local}>{(_client, key) => <Surface key={key} onLanguage={changeLanguage} />}</ExecutionTargets></PreviewModeProvider></I18nProvider>;
}
const mounted = createRoot(document.getElementById("root")!);
mounted.render(<Harness />);
import.meta.hot?.dispose(() => { mounted.unmount(); listeners.clear(); globalThis.ompStudioRemote = undefined; void local.close(); });
