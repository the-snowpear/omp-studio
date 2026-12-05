import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { BrowserObservationEvent, BrowserPageInspection, ManagedBrowserState } from "@omp-studio/studio-protocol";
import { I18nProvider, useI18n } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { previewBrowserDescriptor, previewBrowserInspection } from "../preview/browserPreview";
import { BrowserInspectionContent } from "./BrowserInspection";
import { ManagedBrowserPane } from "./ManagedBrowserPane";
import { BrowserViews } from "./BrowserViews";
import { BrowserSession } from "./browserSessions";

const originalUrl = window.location.href;
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); window.history.replaceState(null, "", originalUrl); });

function Inspection({ inspection, activityOnly = false }: { inspection: BrowserPageInspection; activityOnly?: boolean }) {
  const zh = useI18n().resolvedLanguage === "zh";
  return <BrowserInspectionContent inspection={inspection} activityOnly={activityOnly} copy={(cn, en) => zh ? cn : en} />;
}

it("keeps JS, DOM and native popup states distinct and all popup button labels read-only on zh-en-zh", () => {
  const inspection = previewBrowserInspection("console", false);
  inspection.dialogs!.jsDialogs.rows = ["alert", "confirm", "prompt", "beforeunload"].map(type => ({ type, message: `Native ${type}` }));
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Inspection inspection={inspection} activityOnly /></I18nProvider>;
  const mounted = render(surface("zh"));
  expect(screen.getByText("仅 macOS 辅助功能支持").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getAllByRole("region")).toHaveLength(4);
  expect(screen.getByText("#export-dialog")).toBeTruthy();
  expect(screen.getByText(/96\.0%/u)).toBeTruthy();
  expect(screen.getByText(/The report has downloaded/u)).toBeTruthy();
  expect(mounted.container.querySelector("button")).toBeNull();
  mounted.rerender(surface("en"));
  expect(screen.getByText("Supported on macOS Accessibility only")).toBeTruthy();
  expect(screen.getByText(/Matched action/)).toBeTruthy();
  expect(screen.getByText(/No actions or judge requests are started/)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "JavaScript dialogs" })).getByText("Native prompt")).toBeTruthy();
  mounted.rerender(surface("zh"));
  expect(screen.getByText("仅 macOS 辅助功能支持")).toBeTruthy();
  expect(screen.getByText("Native prompt")).toBeTruthy();
});

it("opens preview activity and download v2 through the real toolbar with marks off, switching language without Host calls", async () => {
  window.history.replaceState(null, "", "?preview=1&marks=off");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><ManagedBrowserPane nativeClient={client} sessionId="m44-preview" pageId="m44-preview:page-2" visible /></PreviewModeProvider></I18nProvider>;
  const mounted = render(surface("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "更多浏览器选项" }));
  expect(screen.queryByRole("menuitem", { name: /Judge/u })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "弹窗与活动" }));
  expect(await screen.findByText(/打开导出报告弹窗/u)).toBeTruthy();
  mounted.rerender(surface("en"));
  expect(await screen.findByText(/Open the export report dialog/u)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Dialogs and activity" })).toBeTruthy();
  mounted.rerender(surface("zh"));
  expect(await screen.findByText(/打开导出报告弹窗/u)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "返回网页" }));
  fireEvent.click(screen.getByRole("button", { name: "更多浏览器选项" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "下载" }));
  expect(await screen.findByText(/危险下载/u)).toBeTruthy();
  expect(screen.getByText("NETWORK_FAILED")).toBeTruthy();
  expect(screen.getByText("归属不明确 · 未分配给任何标签")).toBeTruthy();
  mounted.rerender(surface("en"));
  expect(await screen.findByText(/Dangerous download/u)).toBeTruthy();
  expect(screen.getByText("Ambiguous attribution · Not assigned to a tab")).toBeTruthy();
  mounted.rerender(surface("zh"));
  expect(await screen.findByText("归属不明确 · 未分配给任何标签")).toBeTruthy();
  expect(screen.queryByText(/Demo|演示/u)).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("shows real inspection through the private observation channel without taking control or starting a judge", async () => {
  const tab = { ...previewBrowserDescriptor("chromium"), id: "real-m44-page", name: "main", title: "Native page", url: "https://native.test", kind: "headless", busy: false, frozen: false, observable: true };
  const commands: Record<string, unknown> = {};
  const command = vi.fn(async (kind: string) => {
    const requestId = kind;
    commands[requestId] = { status: "completed", result: { result: kind === "browser.tabs.get" ? { tabs: [tab] } : { observationId: "real-m44-observation", sessionId: "real-m44", tabId: tab.id, generation: tab.generation, expiresAt: Date.now() + 15000 } } };
    return { requestId };
  });
  const client = { command, getState: () => ({ commands }), subscribe: () => () => {} } as unknown as StudioClient;
  let notify: ((event: BrowserObservationEvent) => void) | undefined;
  const control = vi.fn(async ({ input }: { input: { kind: string } }) => {
    if (input.kind === "inspect") notify?.({ kind: "inspection", observationId: "real-m44-observation", tabId: tab.id, generation: tab.generation, inspection: previewBrowserInspection("console", false) });
    return { ok: true };
  });
  vi.stubGlobal("ompStudioChrome", {
    attachBrowserObservation: vi.fn(async () => ({ ok: true })), controlBrowserObservation: control,
    detachBrowserObservation: vi.fn(async () => ({ ok: true })), onBrowserObservation: (listener: typeof notify) => { notify = listener; return () => { notify = undefined; }; },
  });
  render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled><ManagedBrowserPane nativeClient={client} sessionId="real-m44" pageId={tab.id} visible /></PreviewModeProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "More browser options" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Dialogs and activity" }));
  expect(await screen.findByText(/Open the export report dialog/u)).toBeTruthy();
  expect(screen.getByText("Supported on macOS Accessibility only")).toBeTruthy();
  expect(command.mock.calls.every(([kind]) => kind === "browser.tabs.get" || kind === "browser.observe.prepare")).toBe(true);
  expect(control.mock.calls.some(([{ input }]) => input.kind === "take")).toBe(false);
  expect(screen.queryByRole("button", { name: /Allow|Judge/u })).toBeNull();
});

it("merges real download warnings without offering open actions or claiming an ambiguous download for the active page", () => {
  const state: ManagedBrowserState = {
    sessionId: "downloads-v2", activePageId: null, pages: [], spaces: [], control: "agent", connection: "connected", permissions: [],
    settings: { maxTabs: 8, downloadDirectory: "", askDownloadLocation: false },
    downloads: [{ id: "dangerous", pageId: "page-1", url: "https://download.test/report.zip", name: "report.zip", path: "/downloads/report.zip", state: "completed", totalBytes: 100, receivedBytes: 100 }],
  };
  const execute = vi.fn(async () => state);
  const session = new BrowserSession(state.sessionId, { read: async () => state, execute, subscribe: () => () => {} });
  session.receive({ kind: "state", state });
  const inspection: BrowserPageInspection = { view: "downloads", rows: [
    { name: "report.zip", url: "https://download.test/report.zip", path: "/downloads/report.zip", state: "completed", danger: "uncommon" },
    { name: "unassigned.csv", url: "https://download.test/shared.csv", state: "unattributed", ambiguous: true },
    { name: "trace.json", url: "https://download.test/trace.json", state: "interrupted", interruptReason: "NETWORK_FAILED" },
  ] };
  const page = { id: "page-1", sessionId: state.sessionId, spaceId: "shared", url: "https://download.test", title: "Downloads", status: "ready" as const, canGoBack: false, canGoForward: false, zoom: 1, devtools: false };
  render(<I18nProvider forcedLanguage="en"><BrowserViews view="downloads" session={session} snap={session.getSnapshot()} page={page} inspection={inspection} copy={(_zh, en) => en} onBack={vi.fn()} /></I18nProvider>);
  expect(screen.getByText(/Dangerous download/u)).toBeTruthy();
  expect(screen.getByText("Ambiguous attribution · Not assigned to a tab")).toBeTruthy();
  expect(screen.getByText("NETWORK_FAILED")).toBeTruthy();
  expect(screen.queryByText(/Source tab/u)).toBeNull();
  expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show in folder" })).toBeNull();
  expect(execute).not.toHaveBeenCalled();
});
