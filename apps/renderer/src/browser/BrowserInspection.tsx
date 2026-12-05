import type { BrowserDownloadWarnings, BrowserPageInspection } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import type { Copy } from "./BrowserToolbar";
import "./browserInspection.css";

export const browserDownloadDangerous = (danger: string | undefined): boolean => !!danger && !["safe", "accepted", "allowlistedByPolicy"].includes(danger);
export const browserDownloadSize = (bytes: number): string => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function browserDownloadState(state: string, copy: Copy): string {
  const labels: Record<string, [string, string]> = {
    progressing: ["下载中", "Downloading"], completed: ["已完成", "Completed"], cancelled: ["已取消", "Cancelled"],
    interrupted: ["下载中断", "Interrupted"], blocked: ["已阻止", "Blocked"], dangerous: ["等待安全确认", "Awaiting safety review"], unattributed: ["未归属", "Unattributed"],
  };
  return labels[state] ? copy(...labels[state]) : state;
}

export function BrowserDownloadWarnings({ download }: { download: BrowserDownloadWarnings }) {
  const zh = useI18n().resolvedLanguage === "zh";
  return <div className="browser-download-warnings">
    {browserDownloadDangerous(download.danger) ? <span className="chip amber xs">{zh ? "危险下载" : "Dangerous download"} · {download.danger}</span> : null}
    {download.interruptReason ? <span>{zh ? "中断原因" : "Interrupt reason"}: <code>{download.interruptReason}</code></span> : null}
    {download.ambiguous ? <span className="chip amber xs">{zh ? "归属不明确 · 未分配给任何标签" : "Ambiguous attribution · Not assigned to a tab"}</span> : null}
    {download.attributionReason ? <span>{download.attributionReason}</span> : null}
    {!download.ambiguous && download.tabId ? <span>{zh ? "来源标签" : "Source tab"}: <code>{download.tabId}</code></span> : null}
  </div>;
}

function availabilityReason(reason: string | undefined, copy: Copy): string {
  if (reason === "macos-accessibility-only") return copy("仅 macOS 辅助功能支持", "Supported on macOS Accessibility only");
  if (reason === "js-dialog-blocks-page") return copy("JavaScript 弹窗阻塞了页面；处理后刷新 DOM 弹窗。", "A JavaScript dialog blocks the page. Handle it, then refresh DOM dialogs.");
  if (reason === "page-frozen") return copy("页面已暂停；只读检查不会唤醒页面。", "The page is frozen; read-only inspection does not wake it.");
  return reason ?? copy("Runtime 尚未提供此类弹窗状态。", "The Runtime has not supplied this dialog class.");
}

/** Labels from sites/native popups are text, never pretend action buttons. */
function DialogButtons({ buttons, copy }: { buttons: string[]; copy: Copy }) {
  return buttons.length ? <div className="browser-dialog-buttons" aria-label={copy("弹窗中的按钮（只读）", "Dialog buttons (read-only)")}>{buttons.map((label, index) => <span className="chip gray xs" key={index}>{label}</span>)}</div> : null;
}

export function BrowserDialogActivity({ inspection, copy }: { inspection?: BrowserPageInspection | undefined; copy: Copy }) {
  const dialogs = inspection?.dialogs;
  const activity = inspection?.activity ?? [];
  return <div className="browser-inspection-details">
    <p className="browser-inspection-note">{copy("只读查看原生状态与已有工具活动，不执行动作，也不发起 Judge 请求。", "Read-only native state and existing tool activity. No actions or judge requests are started.")}</p>
    <section aria-label={copy("JavaScript 弹窗", "JavaScript dialogs")}>
      <h3>{copy("JavaScript 弹窗", "JavaScript dialogs")} <code>tab.dialog()</code></h3>
      <p className="browser-inspection-note">alert / confirm / prompt / beforeunload</p>
      {!dialogs?.jsDialogs.available ? <p aria-disabled="true">{availabilityReason(dialogs?.jsDialogs.unavailableReason, copy)}</p>
        : !dialogs.jsDialogs.rows.length ? <p>{copy("没有待处理的 JavaScript 弹窗。", "No pending JavaScript dialogs.")}</p>
        : dialogs.jsDialogs.rows.map((row, index) => <article key={index}><span className="chip amber xs">{row.type}</span><pre>{row.message}</pre>{row.defaultValue !== undefined ? <p>{copy("默认输入", "Default input")}: <code>{row.defaultValue}</code></p> : null}</article>)}
    </section>
    <section aria-label={copy("DOM 页面弹窗", "DOM page dialogs")}>
      <h3>{copy("DOM 页面弹窗", "DOM page dialogs")} <code>tab.pageDialogs()</code></h3>
      {!dialogs?.pageDialogs.available ? <p aria-disabled="true">{availabilityReason(dialogs?.pageDialogs.unavailableReason, copy)}</p>
        : !dialogs.pageDialogs.rows.length ? <p>{copy("没有可见的 DOM 弹窗。", "No visible DOM dialogs.")}</p>
        : dialogs.pageDialogs.rows.map((row, index) => <article key={index}><code>{row.selector}</code><pre>{row.text}</pre>{row.frame ? <code>{row.frame}</code> : null}<DialogButtons buttons={row.buttons} copy={copy} /></article>)}
    </section>
    <section aria-label={copy("Chrome 原生权限弹窗", "Chrome native permission dialogs")}>
      <h3>{copy("Chrome 原生权限弹窗", "Chrome native permission dialogs")} <code>browser.chromeDialogs()</code></h3>
      {!dialogs?.chromeDialogs.available ? <p aria-disabled="true">{availabilityReason(dialogs?.chromeDialogs.unavailableReason, copy)}</p>
        : !dialogs.chromeDialogs.rows.length ? <p>{copy("没有原生弹窗；当前 Runtime 已获 macOS 辅助功能访问。", "No native popups. This Runtime has macOS Accessibility access.")}</p>
        : dialogs.chromeDialogs.rows.map(row => <article key={row.id}><strong>{row.title || row.kind}</strong><span className="chip gray xs">{row.kind}</span><pre>{row.text}</pre><DialogButtons buttons={row.buttons} copy={copy} /></article>)}
    </section>
    <section aria-label={copy("浏览器工具活动", "Browser tool activity")}>
      <h3>{copy("浏览器工具活动", "Browser tool activity")}</h3>
      {!activity.length ? <p>{copy("没有已记录的 tab.act / tab.expect / tab.form 活动。", "No recorded tab.act / tab.expect / tab.form activity.")}</p> : activity.map(row => <article key={row.id}>
        <header><code>tab.{row.method}</code><span className={`chip xs ${row.status === "rejected" ? "amber" : "gray"}`}>{row.status === "rejected" ? copy("已拒绝", "Rejected") : row.status === "running" ? copy("执行中", "Running") : copy("已完成", "Completed")}</span></header>
        {row.intent !== undefined ? <p>{copy("意图 / 目标", "Intent / target")}: {row.intent}</p> : null}
        {row.matchedAction ? <p>{copy("命中动作", "Matched action")}: <code>{row.matchedAction.ref}</code> · {row.matchedAction.role} · {row.matchedAction.label} · {row.matchedAction.action ?? copy("未执行（仅匹配）", "Not acted (match only)")}</p> : null}
        {row.confidence !== undefined ? <p>{copy("置信度", "Confidence")}: {(row.confidence * 100).toFixed(1)}%</p> : null}
        {row.pass !== undefined ? <p>{copy("条件", "Condition")}: {row.pass ? copy("满足", "Passed") : copy("未满足", "Not met")}</p> : null}
        {row.fields !== undefined ? <p>{copy("表单字段", "Form fields")}: {row.fields}</p> : null}
        {row.rejection || row.summary ? <pre>{row.rejection ?? row.summary}</pre> : null}
      </article>)}
    </section>
  </div>;
}

export function BrowserInspectionContent({ inspection, busy = false, error = "", reason, activityOnly = false, copy }: {
  inspection?: BrowserPageInspection | undefined; busy?: boolean; error?: string; reason?: string | undefined; activityOnly?: boolean; copy: Copy;
}) {
  return <>{error ? <p role="alert" className="mb-view-empty">{error}</p> : null}{reason || inspection?.reason ? <p className="mb-view-empty" role="status">{inspection?.reason ?? reason}</p> : null}
    {busy ? <p className="mb-view-empty" role="status">{copy("正在读取原生页面…", "Reading the native page…")}</p> : null}
    {activityOnly ? <BrowserDialogActivity inspection={inspection} copy={copy} /> : <>
      {inspection && !inspection.rows.length ? <p className="mb-view-empty">{copy("此页面当前没有相关记录。", "This page has no matching records yet.")}</p> : null}
      {inspection?.view === "console" ? <ul className="mb-list mb-inspection">{inspection.rows.map((row, index) => <li key={index}><span className="chip gray xs">{row.level}</span><pre>{row.text}</pre>{row.location ? <code>{row.location}</code> : null}</li>)}</ul>
        : inspection?.view === "network" ? <ul className="mb-list mb-inspection">{inspection.rows.map(row => <li key={row.id}><span className="chip gray xs">{row.method} · {row.status ?? "—"}</span><code>{row.url}</code>{row.failure ? <p role="status">{row.failure}</p> : null}</li>)}</ul>
        : inspection?.view === "downloads" ? <ul className="mb-list mb-inspection">{inspection.rows.map((row, index) => <li key={index}><strong>{row.name}</strong><span>{browserDownloadState(row.state, copy)}{row.bytes === undefined ? "" : ` · ${browserDownloadSize(row.bytes)}`}</span><code>{row.path || row.url}</code><BrowserDownloadWarnings download={row} /></li>)}</ul> : null}
    </>}
  </>;
}
