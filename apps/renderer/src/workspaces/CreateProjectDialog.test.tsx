import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import type { RemoteApi, RemoteConnectionProfile } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { ExecutionTargets } from "./ExecutionTargets";
import { CreateProjectDialog } from "./CreateProjectDialog";

vi.mock("../platform", async importOriginal => ({ ...await importOriginal<typeof import("../platform")>(), PLATFORM: "win32" }));

const sshProfile = {
  id: "ssh-prod",
  name: "prod-box",
  host: "prod.example.com",
  user: "deploy",
  platform: "linux",
  lastDirectory: "/srv/api",
} satisfies RemoteConnectionProfile;

function makeStubClient(): StudioClient {
  return {
    bootstrap: vi.fn(async () => ({
      protocolVersion: "1",
      runtime: { status: "connected" },
      selected: {},
      capabilities: {},
    })) as unknown as StudioClient["bootstrap"],
    query: vi.fn(async (name: string) => {
      if (name === "projects.list") return { workspaces: [] };
      return {};
    }) as unknown as StudioClient["query"],
    command: vi.fn(async () => ({ requestId: "req-1" })) as unknown as StudioClient["command"],
    subscribe: vi.fn(() => () => {}),
    close: vi.fn(async () => {}),
  };
}

function makeRemoteApi(overrides?: Partial<RemoteApi>): RemoteApi {
  let connected = false;
  const listeners = new Set<() => void>();
  const api: RemoteApi = {
    list: vi.fn(async () => ({
      profiles: [sshProfile],
      statuses: [{ id: sshProfile.id, state: connected ? "connected" as const : "disconnected" as const, platform: "linux" as const }],
      activeId: null,
    })),
    save: vi.fn(async (input) => ({ ...input, id: input.id ?? "ssh-new" })),
    remove: vi.fn(async () => {}),
    connect: vi.fn(async () => {
      connected = true;
      for (const listener of listeners) listener();
    }),
    approveDeployment: vi.fn(async () => {}),
    retryNetwork: vi.fn(async () => {}),
    installRuntime: vi.fn(async () => ({ installed: true })),
    disconnect: vi.fn(async () => { connected = false; }),
    select: vi.fn(async () => {}),
    bootstrap: vi.fn(async () => ({
      protocolVersion: "1",
      runtime: { status: "connected" },
      selected: {},
      capabilities: {},
    })) as unknown as RemoteApi["bootstrap"],
    query: vi.fn(async () => ({ workspaces: [] })) as unknown as RemoteApi["query"],
    command: vi.fn(async () => ({ requestId: "req-remote" })) as unknown as RemoteApi["command"],
    directories: vi.fn(async (_id, path) => ({
      path: path ?? "/srv/api",
      parent: "/srv",
      directories: [{ name: "backend", path: "/srv/api/backend" }],
    })),
    register: vi.fn(async (_id, path, name?: string): Promise<WorkspaceListReadModel> => ({
      activeWorkspaceId: "ws-remote-1" as WorkspaceId,
      workspaces: [{
        workspaceId: "ws-remote-1" as WorkspaceId,
        name: name || "api",
        root: path,
        lastOpenedAt: "2026-12-11T00:00:00Z",
        active: true,
      }],
    })),
    onEvent: vi.fn(() => () => {}),
    onChanged: vi.fn((listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    ...overrides,
  };
  return api;
}

afterEach(() => {
  cleanup();
  delete (globalThis as { ompStudioRemote?: RemoteApi }).ompStudioRemote;
  window.history.replaceState({}, "", "/");
});

describe("CreateProjectDialog", () => {
  it("opens an SSH project end-to-end and passes custom project name", async () => {
    const remoteApi = makeRemoteApi();
    (globalThis as { ompStudioRemote?: RemoteApi }).ompStudioRemote = remoteApi;
    const onCreateLocal = vi.fn();
    const onCreatedRemote = vi.fn();
    const onClose = vi.fn();

    render(
      <PreviewModeProvider>
        <PreviewSurface preview={false}>
          <I18nProvider forcedLanguage="zh">
            <ExecutionTargets client={makeStubClient()}>
              {() => (
                <CreateProjectDialog
                  open
                  onClose={onClose}
                  onCreateLocal={onCreateLocal}
                  onCreatedRemote={onCreatedRemote}
                />
              )}
            </ExecutionTargets>
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    const nameInput = await screen.findByPlaceholderText("项目名称");
    fireEvent.change(nameInput, { target: { value: "Billing API" } });

    fireEvent.click(screen.getByRole("radio", { name: "SSH 远程" }));
    const hostCard = await screen.findByRole("listitem");
    fireEvent.click(hostCard);

    await screen.findByRole("dialog", { name: /选择远端文件夹/ });
    await screen.findByDisplayValue("/srv/api");
    const confirm = screen.getByRole("button", { name: "选择此文件夹" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /选择远端文件夹/ })).toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "创建远程项目" }));

    await waitFor(() => {
      expect(remoteApi.register).toHaveBeenCalledWith("ssh-prod", "/srv/api", "Billing API");
      expect(onCreatedRemote).toHaveBeenCalledWith(expect.objectContaining({
        targetId: "ssh-prod",
        targetKind: "ssh",
        workspaceId: "ws-remote-1",
        name: "Billing API",
        root: "/srv/api",
      }));
    });
    expect(onCreateLocal).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it.each(["ssh", "wsl"] as const)("keeps the %s host and chosen directory across source switches", async (kind) => {
    const wslProfile = {
      id: "wsl-development",
      kind: "wsl",
      distro: "Ubuntu-24.04",
      name: "Ubuntu-24.04",
      host: "Ubuntu-24.04",
      platform: "linux",
      lastDirectory: "/home/dev/work",
    } satisfies RemoteConnectionProfile;
    const profiles = [sshProfile, wslProfile];
    const query = vi.fn(async (_id: string, { queryName, input }: { queryName: string; input: { path?: string } }) => {
      if (queryName === "fs.places") return { ok: true, result: { separator: "/", home: "/home/dev", quick: [], volumes: [] } };
      if (queryName === "fs.list") return { ok: true, result: { path: input.path, entries: [] } };
      return (contractFixtures.queryResponses as Record<string, unknown>)[queryName];
    });
    const remoteApi = makeRemoteApi({
      list: vi.fn(async () => ({
        profiles,
        statuses: profiles.map(({ id }) => ({ id, state: "connected" as const })),
      })),
      wslDistributions: vi.fn(async () => ({
        available: true,
        distributions: [{ name: wslProfile.distro, version: 2 as const, running: true, isDefault: true }],
      })),
      ensureWsl: vi.fn(async () => wslProfile),
      bootstrap: vi.fn(async () => contractFixtures.bootstrap),
      query: query as unknown as RemoteApi["query"],
    });
    globalThis.ompStudioRemote = remoteApi;
    const onCreatedRemote = vi.fn();
    const sources = {
      ssh: { profile: sshProfile, tab: "SSH 远程", path: "/srv/api/backend", submit: "创建远程项目" },
      wsl: { profile: wslProfile, tab: "WSL", path: "/home/dev/work/tools", submit: "创建 WSL 项目" },
    };
    const source = sources[kind];
    const other = sources[kind === "ssh" ? "wsl" : "ssh"];

    render(
      <PreviewModeProvider>
        <PreviewSurface preview={false}>
          <I18nProvider forcedLanguage="zh">
            <ExecutionTargets client={makeStubClient()}>
              {() => <CreateProjectDialog open onClose={vi.fn()} onCreateLocal={vi.fn()} onCreatedRemote={onCreatedRemote} />}
            </ExecutionTargets>
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    for (const { profile, tab, path } of [source, other]) {
      fireEvent.click(await screen.findByRole("radio", { name: tab }));
      fireEvent.click(await screen.findByRole("listitem"));
      const address = await screen.findByDisplayValue(profile.lastDirectory);
      const confirm = screen.getByRole("button", { name: "选择此文件夹" });
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.change(address, { target: { value: path } });
      fireEvent.click(confirm);
    }

    fireEvent.click(await screen.findByRole("radio", { name: source.tab }));
    const chosenFolder = screen.getByRole("button", { name: /已选目录/ });
    expect(chosenFolder.textContent).toContain(source.path);
    fireEvent.click(chosenFolder);
    await screen.findByDisplayValue(source.path);
    await waitFor(() => expect(query).toHaveBeenCalledWith(source.profile.id, expect.objectContaining({
      queryName: "fs.list",
      input: { path: source.path, showHidden: false },
    }), undefined));
    fireEvent.keyDown(window, { key: "Escape" });

    fireEvent.click(await screen.findByRole("button", { name: source.submit }));
    await waitFor(() => {
      expect(remoteApi.register).toHaveBeenCalledExactlyOnceWith(source.profile.id, source.path, undefined);
      expect(onCreatedRemote).toHaveBeenCalledWith(expect.objectContaining({
        targetId: source.profile.id,
        targetKind: kind,
        root: source.path,
      }));
    });
  });

  it("shows error on SSH connection failure and never falls back to local project creation", async () => {
    const remoteApi = makeRemoteApi({
      connect: vi.fn(async () => { throw new Error("SSH authentication rejected"); }),
    });
    (globalThis as { ompStudioRemote?: RemoteApi }).ompStudioRemote = remoteApi;
    const onCreateLocal = vi.fn();
    const onCreatedRemote = vi.fn();

    render(
      <PreviewModeProvider>
        <PreviewSurface preview={false}>
          <I18nProvider forcedLanguage="zh">
            <ExecutionTargets client={makeStubClient()}>
              {() => (
                <CreateProjectDialog
                  open
                  onClose={vi.fn()}
                  onCreateLocal={onCreateLocal}
                  onCreatedRemote={onCreatedRemote}
                />
              )}
            </ExecutionTargets>
          </I18nProvider>
        </PreviewSurface>
      </PreviewModeProvider>,
    );

    fireEvent.click(await screen.findByRole("radio", { name: "SSH 远程" }));
    fireEvent.click(await screen.findByRole("listitem"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("SSH authentication rejected");
    });
    expect(onCreateLocal).not.toHaveBeenCalled();
    expect(onCreatedRemote).not.toHaveBeenCalled();
  });

  it("preserves user input when switching language zh -> en -> zh and respects marks=false in preview", async () => {
    window.history.replaceState({}, "", "/?preview=1&marks=off");
    const client = makeStubClient();
    const renderTree = (lang: "zh" | "en") => (
      <PreviewModeProvider switchEnabled>
        <I18nProvider forcedLanguage={lang}>
          <ExecutionTargets client={client}>
            {() => (
              <CreateProjectDialog
                open
                onClose={vi.fn()}
                onCreateLocal={vi.fn()}
                onCreatedRemote={vi.fn()}
              />
            )}
          </ExecutionTargets>
        </I18nProvider>
      </PreviewModeProvider>
    );

    const { rerender } = render(renderTree("zh"));
    const input = await screen.findByPlaceholderText("项目名称");
    fireEvent.change(input, { target: { value: "keep-draft-name" } });
    expect(screen.queryByText("演示")).toBeNull();

    rerender(renderTree("en"));
    expect((screen.getByPlaceholderText("Project name") as HTMLInputElement).value).toBe("keep-draft-name");

    rerender(renderTree("zh"));
    expect((screen.getByPlaceholderText("项目名称") as HTMLInputElement).value).toBe("keep-draft-name");
  });
});
