import type { BrowserActivitySummary, BrowserDialogState, BrowserEngine, BrowserInspectionView, BrowserObservationEvent, BrowserPageCapabilities, BrowserPageDescriptor, BrowserPageInspection, StudioBrowserTab } from "@omp-studio/studio-protocol";
import { isZh } from "../i18n";

export function previewBrowserDescriptor(engine: BrowserEngine, embedded = false, zh = isZh()): BrowserPageDescriptor {
  const capabilities: BrowserPageCapabilities = { observe: true, control: true, nativeViewer: engine === "webkit", history: true, console: true, network: true, downloads: true,
    webmcp: engine === "chromium", pdf: engine === "chromium", cdp: engine === "chromium", tracing: engine === "chromium", zoom: embedded, find: embedded, pick: embedded, devtools: embedded, settings: embedded, reasons: {} };
  if (engine === "webkit") {
    capabilities.reasons.webmcp = zh ? "WebMCP 需要实际 Chromium 引擎；WebKit 不提供此能力。" : "WebMCP requires a Chromium engine; WebKit does not support it.";
    capabilities.reasons.pdf = capabilities.reasons.cdp = capabilities.reasons.tracing = zh ? "WebKit 不提供 PDF、完整 CDP、响应体或 tracing。" : "WebKit does not provide PDF, full CDP, response bodies, or tracing.";
    capabilities.reasons.network = zh ? "WebKit 只提供原生请求元数据，没有响应体。" : "WebKit only provides native request metadata without response bodies.";
  }
  for (const key of ["zoom", "find", "pick", "devtools", "settings"] as const) if (!capabilities[key]) capabilities.reasons[key] = zh ? "此操作属于明确选择的 Studio embedded adapter。" : "This action belongs to the explicit Studio embedded adapter.";
  return { targetId: `preview-${engine}-target`, ownerSessionId: "preview-native-owner", sessionId: "preview-session", generation: engine === "webkit" ? "22222222-2222-4222-8222-222222222222" : "11111111-1111-4111-8111-111111111111",
    engine, ownership: "owned", transport: embedded ? "embedded" : "frames", capabilities };
}
export function getPreviewBrowserTab(zh = isZh()): StudioBrowserTab {
  return { ...previewBrowserDescriptor("chromium", false, zh), id: "11111111-1111-4111-8111-111111111111", name: "workspace", title: "Studio component preview", url: "http://localhost:5173", kind: "headless", busy: false, frozen: false, observable: true };
}
export const PREVIEW_BROWSER_TAB: StudioBrowserTab = getPreviewBrowserTab();
export function previewBrowserFrame(tabId: string, generation: string): Extract<BrowserObservationEvent, { kind: "frame" }> {
  return { kind: "frame", observationId: "preview-observation", tabId, generation, documentEpoch: 0, sequence: 1, data: "", width: 960, height: 600, cssWidth: 960, cssHeight: 600, timestamp: 0 };
}
export function previewBrowserDialogs(zh: boolean, macAccessibility = false): BrowserDialogState {
  return {
    jsDialogs: { available: true, rows: [{ type: "confirm", message: zh ? "离开前保存更改？" : "Save changes before leaving?" }] },
    pageDialogs: { available: true, rows: [{ selector: "#export-dialog", text: zh ? "导出浏览器检查报告" : "Export the browser inspection report", buttons: zh ? ["导出", "取消"] : ["Export", "Cancel"] }] },
    chromeDialogs: macAccessibility ? { available: true, rows: [{ id: "permission-popup", tab: "workspace", kind: "permission", title: "localhost:4173", text: zh ? "允许此网站使用摄像头？" : "Allow this site to use your camera?", buttons: zh ? ["允许", "不允许"] : ["Allow", "Don't allow"], size: "360x180" }] }
      : { available: false, unavailableReason: "macos-accessibility-only", rows: [] },
  };
}

export function previewBrowserActivity(zh: boolean): BrowserActivitySummary[] {
  return [
    { id: "activity-act", method: "act", intent: zh ? "打开导出报告弹窗" : "Open the export report dialog", status: "completed", matchedAction: { ref: "e12", role: "button", label: zh ? "导出报告" : "Export report", action: "click" }, confidence: 0.96 },
    { id: "activity-expect", method: "expect", intent: zh ? "报告已下载" : "The report has downloaded", status: "rejected", pass: false, rejection: zh ? "原生检查未满足条件：下载仍等待安全确认。" : "The native check did not meet the condition: the download is awaiting safety review." },
    { id: "activity-form", method: "form", intent: "#export-form", status: "completed", fields: 3, summary: zh ? "已读取表单结构；没有提交表单。" : "Read the form structure without submitting it." },
  ];
}

export function previewBrowserInspection(view: BrowserInspectionView, zh = isZh()): BrowserPageInspection {
  if (view === "console") return { view, rows: [{ level: "info", text: "Browser view ready", location: "app.js:12" }, { level: "warn", text: "Native WebKit: response bodies and WebMCP are unavailable" }], dialogs: previewBrowserDialogs(zh), activity: previewBrowserActivity(zh) };
  if (view === "network") return { view, rows: [{ id: "request-1", method: "GET", url: "http://localhost:4173/docs/browser", status: 200, resourceType: "Document" }], reason: zh ? "WebKit 只提供原生请求元数据，没有响应体。" : "WebKit only provides native request metadata without response bodies." };
  return { view, rows: [
    { name: "browser-guide.pdf", url: "http://localhost:4173/docs/browser/guide.pdf", path: "browser-guide.pdf", bytes: 3145728, state: "completed", danger: "safe", tabId: "workspace" },
    { name: "inspection-report.zip", url: "http://localhost:4173/report.zip", bytes: 524288, state: "dangerous", danger: "uncommon", tabId: "workspace" },
    { name: "trace.json", url: "http://localhost:4173/trace.json", bytes: 4096, state: "interrupted", interruptReason: "NETWORK_FAILED", tabId: "workspace" },
    { name: "shared-report.csv", url: "http://localhost:4173/shared-report.csv", state: "unattributed", ambiguous: true, attributionReason: zh ? "下载同时匹配多个标签，Runtime 未分配归属。" : "The download matches multiple tabs; the Runtime assigned it to none." },
  ] };
}
export const PREVIEW_BROWSER_IMAGE = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600"><rect width="960" height="600" fill="#f7f7f9"/><rect x="28" y="28" width="904" height="60" rx="12" fill="white"/><text x="52" y="67" font-family="sans-serif" font-size="22" fill="#26242e">OMP Studio · Component preview</text><rect x="28" y="116" width="210" height="456" rx="12" fill="white"/><rect x="50" y="140" width="168" height="36" rx="8" fill="#eee9fa"/><text x="65" y="165" font-family="sans-serif" font-size="16" fill="#7457bc">Workspace</text><rect x="264" y="116" width="668" height="456" rx="12" fill="white"/><text x="292" y="167" font-family="sans-serif" font-size="24" fill="#26242e">Local preview</text><text x="292" y="206" font-family="sans-serif" font-size="16" fill="#75727c">A sample page shown in observation mode.</text><rect x="292" y="242" width="150" height="40" rx="8" fill="#7457bc"/><text x="310" y="268" font-family="sans-serif" font-size="16" fill="white">Preview button</text></svg>');
