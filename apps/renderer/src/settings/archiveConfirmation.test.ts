import { afterEach, describe, expect, it, vi } from "vitest";
import { clearArchiveConfirmationSuppression, shouldConfirmArchive, suppressArchiveConfirmation } from "./archiveConfirmation";
import { __resetAppSettingsForTests, getAppSettings, resetAppSettings, updateAppSettings } from "./appSettings";
import { getPreviewSidebarSettings, updatePreviewSidebarSettings } from "../preview/sidebarSettingsPreview";

afterEach(() => {
  __resetAppSettingsForTests(null);
  updatePreviewSidebarSettings({ confirmBeforeArchive: true });
  vi.restoreAllMocks();
});

describe("archive confirmation preference and shared deadline", () => {
  it("uses a fixed five-minute window shared across callers, isolated from preview", () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    expect(shouldConfirmArchive(true, "real")).toBe(true);
    suppressArchiveConfirmation("real");
    expect(shouldConfirmArchive(true, "real")).toBe(false);
    expect(shouldConfirmArchive(true, "preview")).toBe(true);
    now += 299_999;
    expect(shouldConfirmArchive(true, "real")).toBe(false);
    now++;
    expect(shouldConfirmArchive(true, "real")).toBe(true);
    expect(shouldConfirmArchive(false, "real")).toBe(false);
  });

  it("keeps suppression for unrelated settings but restores confirmation on re-enable or reset", () => {
    suppressArchiveConfirmation("real");
    updateAppSettings({ theme: "dark" });
    expect(shouldConfirmArchive(getAppSettings().confirmBeforeArchive, "real")).toBe(false);
    updateAppSettings({ confirmBeforeArchive: false });
    updateAppSettings({ confirmBeforeArchive: true });
    expect(shouldConfirmArchive(getAppSettings().confirmBeforeArchive, "real")).toBe(true);
    suppressArchiveConfirmation("real");
    resetAppSettings(["confirmBeforeArchive"]);
    expect(shouldConfirmArchive(getAppSettings().confirmBeforeArchive, "real")).toBe(true);
  });

  it("persists the preference, not the deadline, and leaves old settings enabled", () => {
    __resetAppSettingsForTests('{"theme":"dark"}');
    expect(getAppSettings().confirmBeforeArchive).toBe(true);
    updateAppSettings({ confirmBeforeArchive: false });
    const stored = localStorage.getItem("omp.appSettings");
    __resetAppSettingsForTests(stored);
    expect(getAppSettings().confirmBeforeArchive).toBe(false);
    expect(getAppSettings().theme).toBe("dark");
  });

  it("keeps preview preference changes and deadlines out of real settings", () => {
    suppressArchiveConfirmation("real");
    suppressArchiveConfirmation("preview");
    updatePreviewSidebarSettings({ confirmBeforeArchive: false });
    updatePreviewSidebarSettings({ confirmBeforeArchive: true });
    expect(getAppSettings().confirmBeforeArchive).toBe(true);
    expect(localStorage.getItem("omp.appSettings")).toBeNull();
    expect(shouldConfirmArchive(getPreviewSidebarSettings().confirmBeforeArchive, "preview")).toBe(true);
    expect(shouldConfirmArchive(true, "real")).toBe(false);
    clearArchiveConfirmationSuppression("real");
  });
});
