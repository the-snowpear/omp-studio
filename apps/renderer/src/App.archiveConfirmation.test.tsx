import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioClientImpl } from "@omp-studio/client";
import { clearArchiveConfirmationSuppression } from "./settings/archiveConfirmation";
import { App } from "./App";
import { createArchiveConfirmationFixture } from "./test/archiveConfirmationFixture";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { setPreviewArchiveConfirmation } from "./preview/archiveConfirmationPreview";
import { defaultPreviewSelection, findPreviewThread } from "./preview/fixtures";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "./onboarding/onboardingState";

const clients: StudioClientImpl[] = [];
const archiveLabel = /^Archive session$/i;
const dialogLabel = "Confirm Archive";
const checkboxLabel = "Don't ask again for 5 minutes";
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

beforeEach(() => {
  clearArchiveConfirmationSuppression("real");
  clearArchiveConfirmationSuppression("preview");
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", restoreLastSession: false, rememberLayout: false }));
  setPreviewArchiveConfirmation(true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.matches(".app-body") ? 1440 : 640; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return new DOMRect(0, 0, this.matches(".app-body") ? 1440 : 640, 760); });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 640, 760)] as unknown as DOMRectList);
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});

afterEach(async () => {
  for (const button of document.querySelectorAll<HTMLButtonElement>(".toast-action")) fireEvent.click(button);
  await act(async () => {});
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  for (const client of clients.splice(0)) await client.close();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  setPreviewArchiveConfirmation(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects); else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (rangeBounds) Object.defineProperty(Range.prototype, "getBoundingClientRect", rangeBounds); else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

function mount(fixture: ReturnType<typeof createArchiveConfirmationFixture>) {
  const client = fixture.createClient();
  clients.push(client);
  return render(<App client={client} />);
}
const archives = (fixture: ReturnType<typeof createArchiveConfirmationFixture>) => fixture.commands.filter(command => command.commandName === "session.archive");
function sidebarRow(title: string) {
  return Array.from(document.querySelectorAll<HTMLElement>("#sidebar .thread-row"))
    .find(item => item.querySelector(".t-scroll")?.textContent === title);
}
async function archiveButton(title: string) {
  return waitFor(() => {
    const item = sidebarRow(title);
    expect(item).toBeTruthy();
    return within(item!).getByRole("button", { name: archiveLabel, hidden: true });
  });
}
function confirm() {
  fireEvent.click(within(screen.getByRole("dialog", { name: dialogLabel })).getByRole("button", { name: archiveLabel }));
}
async function closed() {
  await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull());
}

describe("App archive confirmations", () => {
  it("defaults to checked, preserves the choice across languages, and does not suppress on cancellation or an unchecked confirmation", async () => {
    const fixture = createArchiveConfirmationFixture({ running: true });
    mount(fixture);
    fireEvent.click(await archiveButton("Archive Alpha"));
    expect(screen.getByText("The current turn is streaming. Archiving will abort execution first.")).toBeTruthy();
    const checkbox = screen.getByRole("checkbox", { name: checkboxLabel });
    expect(checkbox).toHaveProperty("checked", true);
    expect(archives(fixture)).toHaveLength(0);
    fireEvent.click(checkbox);
    act(() => updateAppSettings({ language: "zh" }));
    expect(screen.getByRole("checkbox", { name: "5 分钟内不再提示归档确认" })).toBe(checkbox);
    act(() => updateAppSettings({ language: "en" }));
    expect(checkbox).toHaveProperty("checked", false);
    fireEvent.keyDown(window, { key: "Escape" });
    await closed();
    fireEvent.click(await archiveButton("Archive Alpha"));
    expect(screen.getByRole("checkbox", { name: checkboxLabel })).toHaveProperty("checked", true);
    fireEvent.click(within(screen.getByRole("dialog", { name: dialogLabel })).getByRole("button", { name: "Cancel" }));
    expect(archives(fixture)).toHaveLength(0);
    fireEvent.click(await archiveButton("Archive Beta"));
    fireEvent.click(screen.getByRole("checkbox", { name: checkboxLabel }));
    confirm();
    await closed();
    await waitFor(() => expect(archives(fixture)).toHaveLength(1));
    fireEvent.click(await archiveButton("Archive Gamma"));
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
  });

  it("shares a fixed five-minute deadline with a new shell without extending it on silent archives", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fixture = createArchiveConfirmationFixture();
    const first = mount(fixture);
    fireEvent.click(await archiveButton("Archive Beta"));
    confirm();
    await closed();
    now += 120_000;
    fireEvent.click(await archiveButton("Archive Gamma"));
    await waitFor(() => expect(archives(fixture)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Archive Gamma/ })).toBeNull());
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    first.unmount();
    mount(fixture);
    now += 179_999;
    fireEvent.click(await archiveButton("Archive Delta"));
    await waitFor(() => expect(archives(fixture)).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Archive Delta/ })).toBeNull());
    now++;
    fireEvent.click(await archiveButton("Archive Alpha"));
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: checkboxLabel })).toHaveProperty("checked", true);
    expect(archives(fixture)).toHaveLength(3);
  });

  it("closes immediately, blocks resume and lets independent archives finish and undo out of the queue", async () => {
    const fixture = createArchiveConfirmationFixture();
    fixture.hold();
    mount(fixture);
    const button = await archiveButton("Archive Beta");
    fireEvent.click(button);
    confirm();
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    const row = sidebarRow("Archive Beta")!;
    expect(row.classList.contains("is-archiving")).toBe(true);
    expect(row.dataset.trailingHover).toBe("keep");
    const disabled = row.querySelector("button")!;
    expect(disabled.disabled).toBe(true);
    expect(disabled.hasAttribute("data-window-drag")).toBe(false);
    expect(row.querySelector(".t-actions")).toBeNull();
    fireEvent.click(disabled);
    fireEvent.contextMenu(row);
    expect(document.querySelector(".thread-row-popover")).toBeNull();
    expect(fixture.commands.some(command => command.commandName === "session.resume")).toBe(false);
    fireEvent.click(await archiveButton("Archive Gamma"));
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    await waitFor(() => expect(archives(fixture)).toHaveLength(2));
    expect(document.querySelectorAll(".is-archiving .spinner")).toHaveLength(2);
    act(() => updateAppSettings({ language: "zh" }));
    expect(within(row).getByRole("status", { name: "正在归档" })).toBeTruthy();
    act(() => fixture.releaseNext());
    const message = await screen.findByText("已归档「Archive Beta」");
    const notices = within(message.closest<HTMLElement>(".toast-wrap.is-top")!);
    expect(sidebarRow("Archive Beta")).toBeUndefined();
    act(() => updateAppSettings({ language: "en" }));
    expect(notices.getByText('Archived "Archive Beta"')).toBeTruthy();
    expect(notices.getByRole("button", { name: "Undo" })).toBeTruthy();
    act(() => updateAppSettings({ language: "zh" }));
    fireEvent.click(notices.getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(sidebarRow("Archive Beta")?.querySelector("button")?.disabled).toBe(false));
    expect(fixture.commands.filter(command => command.commandName === "session.unarchive")).toHaveLength(1);
    expect(sidebarRow("Archive Gamma")?.classList.contains("is-archiving")).toBe(true);
    act(() => fixture.release());
    await waitFor(() => expect(sidebarRow("Archive Gamma")).toBeUndefined());
  });

  it.each([false, true])("keeps an archiving session out of recents and history even if refresh fails (contexts=%s)", async contexts => {
    const fixture = createArchiveConfirmationFixture({ contexts, running: true, failArchiveRefresh: true });
    fixture.hold();
    mount(fixture);
    await archiveButton("Archive Alpha");
    fireEvent.click(sidebarRow("Archive Alpha")!.querySelector(".thread")!);
    await waitFor(() => expect(sidebarRow("Archive Alpha")?.querySelector(".thread.active")).toBeTruthy());
    fireEvent.click(await archiveButton("Archive Alpha"));
    confirm();
    await waitFor(() => expect(archives(fixture)).toHaveLength(1));
    const recents = () => document.querySelector(".ce-rows")?.textContent;
    await waitFor(() => expect(recents()).toContain("Archive Beta"));
    expect(recents()).not.toContain("Archive Alpha");
    fireEvent.click(document.querySelector('.app-rail-btn[data-route="history"]')!);
    const historyTitles = () => Array.from(document.querySelectorAll(".hist-row .h-title"), row => row.textContent).join();
    await waitFor(() => expect(historyTitles()).toContain("Archive Beta"), { timeout: 3000 });
    expect(historyTitles()).not.toContain("Archive Alpha");
    act(() => fixture.release());
    await screen.findByText('Archived "Archive Alpha"');
    expect(sidebarRow("Archive Alpha")).toBeUndefined();
    fireEvent.click(document.querySelector('.app-rail-btn[data-route="workbench"]')!);
    await waitFor(() => expect(recents()).toContain("Archive Beta"));
    expect(recents()).not.toContain("Archive Alpha");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(recents()).toContain("Archive Alpha"));
  }, 12_000);

  it.each([false, true])("leaves the open session before a failed receipt and allows retry (contexts=%s)", async contexts => {
    const fixture = createArchiveConfirmationFixture({ contexts });
    fixture.failNext("Archive acceptance failure");
    fixture.hold();
    mount(fixture);
    await archiveButton("Archive Beta");
    fireEvent.click(sidebarRow("Archive Beta")!.querySelector(".thread")!);
    await waitFor(() => expect(sidebarRow("Archive Beta")?.querySelector(".thread.active")).toBeTruthy());
    fireEvent.click(await archiveButton("Archive Beta"));
    confirm();
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    await waitFor(() => expect(archives(fixture)).toHaveLength(1));
    expect(sidebarRow("Archive Beta")?.querySelector("button")?.disabled).toBe(true);
    expect(document.querySelector("#sidebar .thread.active")).toBeNull();
    act(() => fixture.release());
    await screen.findByText("Could not archive. Archive acceptance failure");
    expect(sidebarRow("Archive Beta")?.querySelector("button")?.disabled).toBe(false);
    expect(document.querySelector("#sidebar .thread.active")).toBeNull();
    fireEvent.click(await archiveButton("Archive Beta"));
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    await screen.findByText('Archived "Archive Beta"');
    expect(archives(fixture)).toHaveLength(2);
    expect(sidebarRow("Archive Beta")).toBeUndefined();
  });

  it.each([true, false])("archives locally and offers preview undo only with marks (marks=%s)", async marks => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    window.history.replaceState(null, "", marks ? "?preview=1" : "?preview=1&marks=off");
    const fixture = createArchiveConfirmationFixture({ contexts: true });
    mount(fixture);
    await waitFor(() => expect(document.querySelector("#sidebar .thread.active")).toBeTruthy());
    const selected = document.querySelector<HTMLElement>("#sidebar .thread.active")!.closest<HTMLElement>(".thread-row")!;
    const title = selected.querySelector(".t-scroll")!.textContent!;
    fireEvent.click(within(selected).getByRole("button", { name: archiveLabel, hidden: true }));
    expect(Boolean(screen.queryByText("Demo: Only hidden from the sidebar, host is not modified."))).toBe(marks);
    confirm();
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    expect(sidebarRow(title)?.querySelector(".spinner")).toBeTruthy();
    await waitFor(() => expect(sidebarRow(title)).toBeUndefined());
    expect(document.querySelector("#sidebar .thread.active")).toBeNull();
    if (marks) {
      const notices = within(document.querySelector<HTMLElement>(".toast-wrap.is-top")!);
      expect(notices.getByText(`Demo · Archived "${title}"`)).toBeTruthy();
      act(() => updateAppSettings({ language: "zh" }));
      const translated = findPreviewThread(defaultPreviewSelection().threadId, true)!.thread.title;
      expect(notices.getByText(`演示 · 已归档「${translated}」`)).toBeTruthy();
      expect(notices.getByRole("button", { name: "撤销" })).toBeTruthy();
      act(() => updateAppSettings({ language: "en" }));
      expect(notices.getByText(`Demo · Archived "${title}"`)).toBeTruthy();
      expect(notices.getByRole("button", { name: "Undo" })).toBeTruthy();
      act(() => updateAppSettings({ language: "zh" }));
      expect(notices.getByText(`演示 · 已归档「${translated}」`)).toBeTruthy();
      fireEvent.click(notices.getByRole("button", { name: "撤销" }));
      act(() => updateAppSettings({ language: "en" }));
      await waitFor(() => expect(sidebarRow(title)).toBeTruthy());
    } else {
      expect(document.querySelector(".toast-action")).toBeNull();
      expect(screen.queryByText(/Demo · Archived/)).toBeNull();
    }
    expect(archives(fixture)).toHaveLength(0);
    expect(fixture.commands.some(command => command.commandName === "session.unarchive")).toBe(false);
  });
});
