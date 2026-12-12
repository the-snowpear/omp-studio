import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { ExecutionTargets } from "./ExecutionTargets";
import { RemoteDirectoryPickerDialog } from "./RemoteDirectoryPickerDialog";
import { buildRemoteHostBadge } from "./remoteHostBadge";

function makeStubClient(): StudioClient {
  return {
    bootstrap: vi.fn(async () => ({
      protocolVersion: "1",
      runtime: { status: "connected" },
      selected: {},
      capabilities: {},
    })) as unknown as StudioClient["bootstrap"],
    query: vi.fn(async () => ({ workspaces: [] })) as unknown as StudioClient["query"],
    command: vi.fn(async () => ({ requestId: "req-1" })) as unknown as StudioClient["command"],
    subscribe: vi.fn(() => () => {}),
    close: vi.fn(async () => {}),
  };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("RemoteDirectoryPickerDialog", () => {
  it("keeps a typed filter when the remote directory finishes loading after a language switch", async () => {
    const profile = { id: "north", name: "Build host", host: "build.internal" };
    const status = { id: profile.id, state: "connected" as const };
    const listing = Promise.withResolvers<{ path: string; entries: { name: string; path: string; type: string }[] }>();
    const query = vi.fn(async (_id: string, { queryName }: { queryName: string }) => {
      if (queryName === "fs.places") return { ok: true, result: {
        home: "/home/dev", separator: "/", quick: [{ kind: "home", path: "/home/dev", label: "主目录" }], volumes: [],
      } };
      if (queryName === "fs.list") return { ok: true, result: await listing.promise };
      return (contractFixtures.queryResponses as Record<string, unknown>)[queryName];
    });
    vi.stubGlobal("ompStudioRemote", {
      list: async () => ({ profiles: [profile], statuses: [status] }), onChanged: () => () => {},
      bootstrap: async () => contractFixtures.bootstrap, onEvent: () => () => {}, query,
    });
    const client = makeStubClient();
    const tree = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider>
      <ExecutionTargets client={client}>{() => <RemoteDirectoryPickerDialog open targetId={profile.id} kind="ssh"
        badge={buildRemoteHostBadge(profile, status, language === "zh")} hostName={profile.name} initialPath="/srv"
        onClose={() => {}} onConfirm={() => {}} />}</ExecutionTargets>
    </PreviewModeProvider></I18nProvider>;
    const ui = render(tree("zh"));
    await waitFor(() => expect(query).toHaveBeenCalledWith("north", expect.objectContaining({ queryName: "fs.list" }), undefined));
    const filter = screen.getByPlaceholderText("筛选文件夹") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "bill" } });
    ui.rerender(tree("en"));
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    await act(async () => listing.resolve({ path: "/srv", entries: [
      { name: "billing", path: "/srv/billing", type: "dir" }, { name: "logs", path: "/srv/logs", type: "dir" },
    ] }));
    ui.rerender(tree("zh"));
    expect(filter.value).toBe("bill");
    expect(screen.getByRole("button", { name: "主目录" })).toBeTruthy();
    expect(screen.getByRole("option", { name: /billing/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /logs/ })).toBeNull();
  });

  it("supports back, forward, up, breadcrumbs, filtering, hidden folders, and new folder creation in preview", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const badge = buildRemoteHostBadge(
      { id: "wsl:Ubuntu-24.04", kind: "wsl", distro: "Ubuntu-24.04", name: "Ubuntu-24.04", host: "Ubuntu-24.04", platform: "linux" },
      { id: "wsl:Ubuntu-24.04", state: "connected", platform: "linux" },
      true,
      { isPreview: true },
    );

    render(
      <PreviewModeProvider>
        <PreviewSurface preview>
          <I18nProvider forcedLanguage="zh">
            <ExecutionTargets client={makeStubClient()}>
              {() => (
                <RemoteDirectoryPickerDialog
                  open
                  targetId="wsl:Ubuntu-24.04"
                  kind="wsl"
                  hostName="Ubuntu-24.04"
                  badge={badge}
                  initialPath="/home/dev/project"
                  onConfirm={onConfirm}
                  onClose={onClose}
                />
              )}
            </ExecutionTargets>
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    // Initial folder loaded
    await screen.findByDisplayValue("/home/dev/project");
    expect(screen.getByRole("option", { name: /omp-studio/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /services-api/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /\.git/ })).toBeNull();

    // Toggle hidden folders
    fireEvent.click(screen.getByRole("button", { name: "显示或隐藏隐藏文件夹" }));
    await screen.findByRole("option", { name: /\.git/ });

    // Double-click into omp-studio
    fireEvent.doubleClick(screen.getByRole("option", { name: /omp-studio/ }));
    await screen.findByDisplayValue("/home/dev/project/omp-studio");
    expect(screen.getByRole("option", { name: /apps/ })).toBeTruthy();

    // Back returns to /home/dev/project and enables Forward
    fireEvent.click(screen.getByRole("button", { name: "后退" }));
    await screen.findByDisplayValue("/home/dev/project");

    // Forward returns to /home/dev/project/omp-studio
    fireEvent.click(screen.getByRole("button", { name: "前进" }));
    await screen.findByDisplayValue("/home/dev/project/omp-studio");

    // Up navigates to parent /home/dev/project
    fireEvent.click(screen.getByRole("button", { name: "上一级" }));
    await screen.findByDisplayValue("/home/dev/project");

    // Filter narrows visible folders
    const filterInput = screen.getByPlaceholderText("筛选文件夹");
    fireEvent.change(filterInput, { target: { value: "serv" } });
    expect(screen.getByRole("option", { name: /services-api/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /omp-studio/ })).toBeNull();
    fireEvent.change(filterInput, { target: { value: "" } });

    // Create a new folder inline
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
    const newFolderInput = await screen.findByPlaceholderText("输入新文件夹名称");
    fireEvent.change(newFolderInput, { target: { value: "my-new-app" } });
    fireEvent.click(screen.getByRole("button", { name: "确认" }));

    await screen.findByRole("option", { name: /my-new-app/ });

    // Selecting confirm picks the newly created highlighted subfolder
    fireEvent.click(screen.getByRole("button", { name: "选择此文件夹" }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith("/home/dev/project/my-new-app");
    });
  });

  it("supports breadcrumb jump and WSL /mnt/c warning", async () => {
    const badge = buildRemoteHostBadge(
      { id: "wsl:Ubuntu-24.04", kind: "wsl", distro: "Ubuntu-24.04", name: "Ubuntu-24.04", host: "Ubuntu-24.04", platform: "linux" },
      { id: "wsl:Ubuntu-24.04", state: "connected", platform: "linux" },
      true,
      { isPreview: true },
    );

    render(
      <PreviewModeProvider>
        <PreviewSurface preview>
          <I18nProvider forcedLanguage="zh">
            <ExecutionTargets client={makeStubClient()}>
              {() => (
                <RemoteDirectoryPickerDialog
                  open
                  targetId="wsl:Ubuntu-24.04"
                  kind="wsl"
                  hostName="Ubuntu-24.04"
                  badge={badge}
                  initialPath="/home/dev/project"
                  onConfirm={vi.fn()}
                  onClose={vi.fn()}
                />
              )}
            </ExecutionTargets>
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    await screen.findByDisplayValue("/home/dev/project");
    fireEvent.click(screen.getByRole("button", { name: "home" }));
    await screen.findByDisplayValue("/home");

    const pathInput = screen.getByLabelText("Linux 绝对路径");
    fireEvent.change(pathInput, { target: { value: "/mnt/c/Users" } });
    expect(await screen.findByText(/该目录位于 Windows 磁盘/)).toBeTruthy();
  });
});
