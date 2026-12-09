import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioClientImpl } from "@omp-studio/client";
import { App } from "./App";
import { createArchiveConfirmationFixture } from "./test/archiveConfirmationFixture";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { setPreviewArchiveConfirmation } from "./preview/archiveConfirmationPreview";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "./onboarding/onboardingState";

const clients: StudioClientImpl[] = [];
const archiveLabel = /^Archive session$/i;
const dialogLabel = "Confirm Archive";
const checkboxLabel = "Don't ask again for 5 minutes";
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

beforeEach(() => {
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
async function archiveButton(title: string) {
  const row = await waitFor(() => {
    const item = screen.getAllByRole("button", { name: new RegExp(title) }).find(button => button.closest(".thread-row"));
    expect(item).toBeTruthy();
    return item!.closest(".thread-row") as HTMLElement;
  });
  return within(row).getByRole("button", { name: archiveLabel, hidden: true });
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
    expect(archives(fixture)).toHaveLength(1);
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

  it("shows silent failures, prevents duplicate dispatch, and allows retry without confirmation", async () => {
    updateAppSettings({ confirmBeforeArchive: false });
    const fixture = createArchiveConfirmationFixture();
    fixture.failNext("Archive acceptance failure");
    fixture.hold();
    mount(fixture);
    const button = await archiveButton("Archive Beta");
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(archives(fixture)).toHaveLength(1));
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    act(() => fixture.release());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Archive acceptance failure"));
    fireEvent.click(button);
    await waitFor(() => expect(archives(fixture)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Archive Beta/ })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => updateAppSettings({ confirmBeforeArchive: true }));
    fireEvent.click(await archiveButton("Archive Gamma"));
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
  });

  it("keeps a failed confirmation open, disables its choice while busy, and does not renew suppression on retry", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fixture = createArchiveConfirmationFixture();
    fixture.failNext("Archive confirmation failure");
    fixture.hold();
    mount(fixture);
    fireEvent.click(await archiveButton("Archive Beta"));
    confirm();
    expect(screen.getByRole("checkbox", { name: checkboxLabel })).toHaveProperty("disabled", true);
    await waitFor(() => expect(archives(fixture)).toHaveLength(1));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
    act(() => fixture.release());
    const dialog = screen.getByRole("dialog", { name: dialogLabel });
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Archive confirmation failure"));
    expect(screen.getByRole("checkbox", { name: checkboxLabel })).toHaveProperty("disabled", false);
    now += 120_000;
    confirm();
    await closed();
    expect(archives(fixture)).toHaveLength(2);
    now += 180_000;
    fireEvent.click(await archiveButton("Archive Gamma"));
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
  });

  it("archives preview rows locally and hides demo copy when marks are off", async () => {
    window.history.replaceState(null, "", "?preview=1&marks=off");
    const fixture = createArchiveConfirmationFixture();
    mount(fixture);
    const buttons = await screen.findAllByRole("button", { name: archiveLabel });
    fireEvent.click(buttons[0]!);
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
    expect(screen.queryByText("Demo: Only hidden from the sidebar, host is not modified.")).toBeNull();
    confirm();
    await closed();
    fireEvent.click(screen.getAllByRole("button", { name: archiveLabel })[0]!);
    expect(screen.queryByRole("dialog", { name: dialogLabel })).toBeNull();
    expect(archives(fixture)).toHaveLength(0);
    act(() => setPreviewArchiveConfirmation(false));
    act(() => setPreviewArchiveConfirmation(true));
    fireEvent.click(screen.getAllByRole("button", { name: archiveLabel })[0]!);
    expect(screen.getByRole("dialog", { name: dialogLabel })).toBeTruthy();
  });
});
