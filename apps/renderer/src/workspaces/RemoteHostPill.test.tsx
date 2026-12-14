import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { SurfaceProvider } from "../dock/SurfaceContext";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { ExecutionTargets, ExecutionTargetScope } from "./ExecutionTargets";
import { RemoteHostPill } from "./RemoteHostPill";
import { buildRemoteHostBadge, formatSafeSshTarget, resolveRemoteBadgeTone, resolveRemoteHostIcon } from "./remoteHostBadge";
import type { RemoteConnectionProfile, RemoteConnectionStatus } from "../../../desktop/src/remote/shared";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const localClient = {
  query: async () => ({ workspaces: [] }),
  subscribe: () => () => {},
  close: async () => {},
} as unknown as StudioClient;

describe("remoteHostBadge", () => {
  it("formats SSH targets safely and never leaks embedded credentials", () => {
    expect(formatSafeSshTarget({ name: "prod", host: "10.0.0.8", user: "ops", port: 2222 })).toBe("ops@10.0.0.8:2222");
    expect(formatSafeSshTarget({ name: "prod", host: "ops:supersecret@10.0.0.8", port: 22 })).toBe("ops@10.0.0.8");
    expect(formatSafeSshTarget({ name: "Ubuntu", kind: "wsl", distro: "Ubuntu-24.04", host: "Ubuntu-24.04" })).toBe("WSL · Ubuntu-24.04");
  });

  it("maps connection states to connected, pulsing, degraded, and offline tones", () => {
    expect(resolveRemoteBadgeTone({ id: "a", state: "connected" })).toBe("connected");
    expect(resolveRemoteBadgeTone({ id: "a", state: "connecting" })).toBe("pulsing");
    expect(resolveRemoteBadgeTone({ id: "a", state: "recovering" })).toBe("pulsing");
    expect(resolveRemoteBadgeTone({ id: "a", state: "synchronizing" })).toBe("pulsing");
    expect(resolveRemoteBadgeTone({ id: "a", state: "awaiting-approval" })).toBe("pulsing");
    expect(resolveRemoteBadgeTone({ id: "a", state: "connected", operation: "installing-runtime" })).toBe("pulsing");
    expect(resolveRemoteBadgeTone({ id: "a", state: "degraded" })).toBe("degraded");
    expect(resolveRemoteBadgeTone({ id: "a", state: "disconnected" })).toBe("offline");
    expect(resolveRemoteBadgeTone({ id: "a", state: "failed" })).toBe("offline");
    expect(resolveRemoteBadgeTone(undefined)).toBe("offline");
  });

  it("builds localized tooltip without exposing sensitive fields", () => {
    const profile: RemoteConnectionProfile = {
      id: "ssh-1",
      name: "gpu-node",
      host: "alice:leak-me@gpu.example.com",
      port: 2200,
      platform: "linux",
      arch: "x64",
    };
    const status: RemoteConnectionStatus = {
      id: "ssh-1",
      state: "recovering",
      attempt: 2,
      maxAttempts: 5,
      message: "SSH connection dropped",
    };
    const badge = buildRemoteHostBadge(profile, status, true);
    expect(badge.tone).toBe("pulsing");
    expect(badge.targetLabel).toBe("alice@gpu.example.com:2200");
    expect(badge.tooltip).toContain("gpu-node");
    expect(badge.tooltip).toContain("alice@gpu.example.com:2200");
    expect(badge.tooltip).toContain("恢复中");
    expect(badge.tooltip).not.toContain("leak-me");
    expect(badge.icon).toBe("os-linux");
  });

  it("resolves distinct OS and WSL distro icons once detected and falls back before detection", () => {
    expect(resolveRemoteHostIcon({ kind: "ssh" })).toBe("server");
    expect(resolveRemoteHostIcon({ kind: "ssh", platform: "linux" })).toBe("os-linux");
    expect(resolveRemoteHostIcon({ kind: "ssh", platform: "win32" })).toBe("os-windows");
    expect(resolveRemoteHostIcon({ kind: "ssh", platform: "darwin" })).toBe("os-macos");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "Ubuntu-24.04" })).toBe("os-ubuntu");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "Debian" })).toBe("os-debian");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "ArchLinux" })).toBe("os-arch");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "Fedora-41" })).toBe("os-fedora");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "FedoraLinux-42" })).toBe("os-fedora");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "Alpine" })).toBe("os-alpine");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "openSUSE-Tumbleweed" })).toBe("os-opensuse");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "openSUSE-Leap-15.6" })).toBe("os-opensuse");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "kali-linux" })).toBe("os-kali");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "NixOS" })).toBe("os-nixos");
    expect(resolveRemoteHostIcon({ kind: "wsl", distro: "custom-distro" })).toBe("os-linux");
    expect(resolveRemoteHostIcon({ kind: "wsl" })).toBe("layers");

    const liveWin = buildRemoteHostBadge(
      { id: "ssh-win", name: "ci", host: "ci.internal" },
      { id: "ssh-win", state: "connected", platform: "win32" },
      false,
    );
    expect(liveWin.icon).toBe("os-windows");
  });

  it("uses the Linux icon for custom WSL registration names", () => {
    for (const distro of ["Research", "Ubuntu-backup", "my-debian"]) {
      expect(resolveRemoteHostIcon({ kind: "wsl", distro })).toBe("os-linux");
    }
  });
});

describe("RemoteHostPill", () => {
  it("browses and remembers a preview folder on the chosen host without registering it", async () => {
    window.history.replaceState({}, "", "/?preview=1&marks=off");
    const register = vi.fn();
    const directories = vi.fn();
    vi.stubGlobal("ompStudioRemote", {
      list: async () => ({ profiles: [], statuses: [] }),
      onChanged: () => () => {},
      register,
      directories,
    });
    const badge = buildRemoteHostBadge({ id: "demo-linux", name: "dev-linux", host: "prod-01.internal" }, { id: "demo-linux", state: "connected" }, false);

    render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
      <ExecutionTargets client={localClient}>{() => <RemoteHostPill badge={badge} interactive />}</ExecutionTargets>
    </PreviewModeProvider></I18nProvider>);
    const openDirectory = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /dev-linux.*Connected/ }));
      fireEvent.click(screen.getByRole("button", { name: "Select remote directory" }));
      return within(await screen.findByRole("dialog", { name: "Choose Remote Folder" }));
    };

    const picker = await openDirectory();
    expect(picker.queryByText("Demo")).toBeNull();
    fireEvent.click(await picker.findByRole("option", { name: /^deploy/ }));
    fireEvent.click(picker.getByRole("button", { name: "Work in this directory" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await (await openDirectory()).findByDisplayValue("/srv/prod-api/deploy")).toBeTruthy();
    expect(directories).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("registers the clicked badge's folder in its own window and displays a registration failure there", async () => {
    const profiles = [
      { id: "north", name: "North Host", host: "north.internal", lastDirectory: "/srv/north" },
      { id: "south", name: "South Host", host: "south.internal", lastDirectory: "/srv/south" },
    ];
    const statuses = profiles.map(profile => ({ id: profile.id, state: "connected" as const }));
    const workspaceId = "registered-folder" as WorkspaceId;
    const register = vi.fn(async (): Promise<WorkspaceListReadModel> => ({ activeWorkspaceId: workspaceId, workspaces: [] }))
      .mockRejectedValueOnce(new Error("Folder access denied"));
    const directories = vi.fn(async (_id: string, path: string) => ({ path, parent: "/srv", directories: [{ name: "project", path: `${path}/project` }] }));
    vi.stubGlobal("ompStudioRemote", {
      list: async () => ({ profiles, statuses }),
      onChanged: () => () => {},
      onEvent: () => () => {},
      bootstrap: async () => contractFixtures.bootstrap,
      query: async (_id: string, request: { queryName: string }) => structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]),
      register,
      directories,
    });
    const openFromNativeWindow = vi.fn(async () => {});
    const openFromMainWindow = vi.fn(async () => {});
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const nativeDocument = frame.contentDocument!;
    try {
      render(<I18nProvider forcedLanguage="en"><PreviewModeProvider>
        <ExecutionTargets client={localClient}>{() => <>
          <ExecutionTargetScope id="south" memoryKey="main" onSelect={openFromMainWindow}>
            <RemoteHostPill badge={buildRemoteHostBadge(profiles[1]!, statuses[1]!, false)} interactive />
          </ExecutionTargetScope>
          <ExecutionTargetScope id="south" memoryKey="native" onSelect={openFromNativeWindow}>
            {createPortal(<SurfaceProvider document={nativeDocument}>
              <RemoteHostPill badge={buildRemoteHostBadge(profiles[0]!, statuses[0]!, false)} interactive />
            </SurfaceProvider>, nativeDocument.body)}
          </ExecutionTargetScope>
        </>}</ExecutionTargets>
      </PreviewModeProvider></I18nProvider>);
      const windowUI = within(nativeDocument.body);
      fireEvent.click(await windowUI.findByRole("button", { name: /North Host/ }));
      fireEvent.click(windowUI.getByRole("button", { name: "Select remote directory" }));
      const picker = within(await windowUI.findByRole("dialog", { name: "Choose Remote Folder" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(windowUI.getByRole("dialog", { name: "Choose Remote Folder" })).toBeTruthy();
      fireEvent.click(await picker.findByRole("option", { name: /^project/ }));
      expect(directories).toHaveBeenCalledExactlyOnceWith("north", "/srv/north");
      fireEvent.click(picker.getByRole("button", { name: "Work in this directory" }));
      expect((await picker.findByRole("alert")).textContent).toContain("Folder access denied");
      expect(openFromNativeWindow).not.toHaveBeenCalled();
      expect(openFromMainWindow).not.toHaveBeenCalled();

      fireEvent.click(picker.getByRole("button", { name: "Work in this directory" }));
      await waitFor(() => expect(openFromNativeWindow).toHaveBeenCalledExactlyOnceWith("north", workspaceId));
      expect(register.mock.calls).toEqual([["north", "/srv/north/project"], ["north", "/srv/north/project"]]);
      expect(openFromMainWindow).not.toHaveBeenCalled();
      expect(windowUI.queryByRole("dialog")).toBeNull();
    } finally {
      cleanup();
      frame.remove();
    }
  });

  it("updates the accessible connection state without demo text when preview marks are hidden", () => {
    window.history.replaceState({}, "", "/?preview=1&marks=off");
    try {
      const badge = buildRemoteHostBadge({ id: "ssh", name: "build", host: "build.internal" }, { id: "ssh", state: "connected" }, false);
      render(<PreviewModeProvider><I18nProvider forcedLanguage="en"><RemoteHostPill badge={badge} interactive /></I18nProvider></PreviewModeProvider>);
      fireEvent.click(screen.getByRole("button", { name: /build.*Connected/ }));
      fireEvent.click(screen.getByRole("button", { name: /Disconnect SSH/ }));
      fireEvent.click(screen.getByRole("button", { name: /build.*Disconnected/ }));
      expect(screen.getByRole("dialog").textContent).not.toMatch(/demo/i);
      fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
      expect(screen.getByRole("button", { name: /build.*Connected/ })).toBeTruthy();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("renders SSH purple and WSL slate-indigo pills with live state classes and popover", async () => {
    const profile: RemoteConnectionProfile = {
      id: "ssh-1",
      name: "dev-linux",
      host: "prod-01.internal",
      user: "dev",
      platform: "linux",
      arch: "x64",
    };
    const badge = buildRemoteHostBadge(profile, { id: "ssh-1", state: "connected", platform: "linux", arch: "x64" }, true, { isPreview: true });

    const { rerender } = render(
      <PreviewModeProvider>
        <PreviewSurface preview>
          <I18nProvider forcedLanguage="zh">
            <RemoteHostPill badge={badge} interactive />
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    const button = screen.getByRole("button", { name: /dev-linux/ });
    expect(button.className).toContain("is-ssh");
    expect(button.className).toContain("is-connected");
    expect(button.getAttribute("data-tip")).toContain("dev@prod-01.internal");

    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: /dev-linux 连接状态/ })).toBeTruthy();
    expect(screen.getByText("dev@prod-01.internal")).toBeTruthy();

    // Hot-switch language zh -> en -> zh without unmounting
    const enBadge = buildRemoteHostBadge(profile, { id: "ssh-1", state: "recovering", platform: "linux", arch: "x64" }, false, { isPreview: true });
    rerender(
      <PreviewModeProvider>
        <PreviewSurface preview>
          <I18nProvider forcedLanguage="en">
            <RemoteHostPill badge={enBadge} interactive />
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Recovering/ }).className).toContain("is-pulsing");
    });

    const wslBadge = buildRemoteHostBadge(
      { id: "wsl-1", kind: "wsl", distro: "Ubuntu-24.04", name: "Ubuntu-24.04", host: "Ubuntu-24.04", platform: "linux" },
      { id: "wsl-1", state: "disconnected" },
      true,
    );
    rerender(
      <PreviewModeProvider>
        <PreviewSurface preview={false}>
          <I18nProvider forcedLanguage="zh">
            <RemoteHostPill badge={wslBadge} size="compact" />
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );
    const pill = screen.getByLabelText(/WSL · Ubuntu-24\.04/);
    expect(pill.className).toContain("is-wsl");
    expect(pill.className).toContain("is-offline");
    expect(pill.className).toContain("is-compact");
  });
});
