import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import type { ClientCommandRequest, ClientEvent, ClientTransport, EventCursor, WorkspaceId, WorkspaceListReadModel } from "@omp-studio/client-contract";
import { contractFixtures } from "@omp-studio/testkit";
import type { RemoteApi, RemoteConnectionProfile, RemoteInventory } from "../../desktop/src/remote/shared";
import { App } from "./App";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";

vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));

const localWorkspace = contractFixtures.bootstrap.residents!.residents[0]!.workspaceId;
const remoteWorkspace = "ws-shared" as WorkspaceId;
const lastOpenedAt = "2026-11-04T00:00:00.000Z";
const profiles: RemoteConnectionProfile[] = [
  { id: "ssh-north", name: "North Lab", host: "dev:sentinel-password@north.internal", workspaces: [{ workspaceId: remoteWorkspace, name: "Shared Project", root: "/srv/project", lastOpenedAt }] },
  { id: "wsl:Ubuntu-24.04", kind: "wsl", name: "Ubuntu-24.04", host: "Ubuntu-24.04", distro: "Ubuntu-24.04", workspaces: [{ workspaceId: remoteWorkspace, name: "Shared Project", root: "/home/dev/project", lastOpenedAt }] },
];

const clients: StudioClientImpl[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) await client.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
});

function bootstrap(workspaceId: WorkspaceId) {
  const value = structuredClone(contractFixtures.bootstrap);
  return { ...value, cursor: "0" as EventCursor, selected: { workspaceId }, residents: { generatedAt: lastOpenedAt, residents: [] } };
}

function projects(profile: RemoteConnectionProfile): WorkspaceListReadModel {
  return {
    activeWorkspaceId: remoteWorkspace,
    workspaces: profile.workspaces!.map(workspace => ({ ...workspace, workspaceId: remoteWorkspace, active: true, lastOpenedAt })),
  };
}

function query(name: string, model: WorkspaceListReadModel) {
  return name === "projects.list" ? { ok: true, queryName: name, result: model }
    : structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[name]);
}

async function mount(options: { failOpen?: boolean; preview?: boolean; language?: "zh" | "en" } = {}) {
  if (options.preview) window.history.replaceState(null, "", "?preview=1&marks=off");
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  __resetAppSettingsForTests(JSON.stringify({ language: options.language ?? "en", startupPage: "workbench", rememberLayout: false, restoreLastSession: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });

  const localModel: WorkspaceListReadModel = { activeWorkspaceId: localWorkspace, workspaces: [
    { workspaceId: localWorkspace, name: "Local Project", root: "D:/local", active: true, lastOpenedAt },
  ] };
  const localCommand = vi.fn<(name: string) => void>();
  const localTransport: ClientTransport = {
    openContext: async () => localTransport,
    bootstrap: async () => bootstrap(localWorkspace),
    query: (async request => query(request.queryName, localModel)) as ClientTransport["query"],
    command: async ({ commandName, requestId }) => {
      localCommand(commandName);
      return { commandName, requestId, status: "accepted", acceptedAt: lastOpenedAt };
    },
    subscribe: () => () => {},
    close: async () => {},
  };
  const client = new StudioClientImpl(localTransport);
  clients.push(client);

  const connected = new Set<string>();
  const events = new Set<Parameters<RemoteApi["onEvent"]>[0]>();
  const receipt = Promise.withResolvers<void>();
  const connect = vi.fn(async (id: string) => { connected.add(id); });
  const command = vi.fn(async (id: string, request: ClientCommandRequest<"workspace.open">) => {
    void receipt.promise.then(() => {
      const model = projects(profiles.find(profile => profile.id === id)!);
      const event: ClientEvent = {
        kind: "command.receipt",
        cursor: "1" as EventCursor,
        occurredAt: lastOpenedAt,
        authorityEpoch: contractFixtures.bootstrap.authority.authorityEpoch,
        stateVersion: contractFixtures.events[0]!.stateVersion,
        receipt: {
          requestId: request.requestId,
          commandName: request.commandName,
          observedAt: lastOpenedAt,
          ...(options.failOpen
            ? { status: "failed", error: { code: "UNAVAILABLE", message: "Project directory is unavailable" } }
            : { status: "completed", result: model }),
        },
      };
      for (const listener of events) listener({ id, generation: 1, event });
    });
    return { requestId: request.requestId, commandName: request.commandName, status: "accepted", acceptedAt: lastOpenedAt };
  });
  const openContext = vi.fn(async () => "remote-project-context");
  vi.stubGlobal("ompStudioRemote", {
    list: vi.fn(async (): Promise<RemoteInventory> => ({ profiles, activeId: null, statuses: profiles.map(profile => ({
      id: profile.id, state: connected.has(profile.id) ? "connected" : "disconnected", generation: connected.has(profile.id) ? 1 : 0,
    })) })),
    onChanged: () => () => {},
    onEvent: (listener: Parameters<RemoteApi["onEvent"]>[0]) => { events.add(listener); return () => events.delete(listener); },
    connect,
    command,
    openContext,
    bootstrap: async () => bootstrap(remoteWorkspace),
    query: async (id: string, request: { queryName: string }) => query(request.queryName, projects(profiles.find(profile => profile.id === id)!)),
  });

  render(<App client={client} />);
  fireEvent.click(await screen.findByRole("button", { name: /^(File|文件)$/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Project Home|项目主页/ }));
  await screen.findByRole("heading", { name: /Recent Projects|最近项目/ });
  return { localCommand, command, connect, openContext, completeOpen: () => act(async () => receipt.resolve()) };
}

async function openPalette() {
  fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  return await screen.findByRole("combobox", { name: /Search commands|搜索命令/ }) as HTMLInputElement;
}

it("opens a bookmarked SSH project from Home after the remote receipt", async () => {
  const { connect, command, localCommand, openContext, completeOpen } = await mount();
  const card = screen.getByRole("button", { name: /Shared Project.*North Lab/ });
  expect(card.getAttribute("data-tip")).toContain("dev@north.internal");
  expect(card.outerHTML).not.toContain("sentinel-password");
  fireEvent.click(card);
  await waitFor(() => expect(command).toHaveBeenCalledWith("ssh-north", expect.objectContaining({ commandName: "workspace.open", input: { workspaceId: remoteWorkspace } }), undefined));
  expect(connect).toHaveBeenCalledWith("ssh-north", undefined);
  expect(card.getAttribute("aria-busy")).toBe("true");
  expect(openContext).not.toHaveBeenCalled();
  await completeOpen();
  await waitFor(() => expect(openContext).toHaveBeenCalledWith("ssh-north", { workspaceId: remoteWorkspace }));
  expect(localCommand).not.toHaveBeenCalledWith("workspace.open");
});

it("searches for a project or host and keeps the chosen target across language switches", async () => {
  const { connect, command, openContext, completeOpen } = await mount({ language: "zh" });
  const heading = screen.getByRole("heading", { name: "最近项目" });
  const offlineProject = screen.getByRole("button", { name: /Shared Project.*North Lab/ });
  const input = await openPalette();
  fireEvent.change(input, { target: { value: "north.internal" } });
  expect(screen.getByRole("option", { name: /Shared Project.*North Lab/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Ubuntu-24\.04/ })).toBeNull();
  fireEvent.change(input, { target: { value: "sentinel-password" } });
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.change(input, { target: { value: "Shared Project" } });
  expect(screen.getAllByRole("option", { name: /Shared Project/ })).toHaveLength(2);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const selected = screen.getByRole("option", { name: /Ubuntu-24\.04/, selected: true });

  act(() => updateAppSettings({ language: "en" }));
  expect(heading.textContent).toBe("Recent Projects");
  expect(offlineProject.textContent).toContain("Reconnect to open");
  expect(screen.getByRole("combobox", { name: /Search commands/ })).toBe(input);
  expect(screen.getByRole("group", { name: "Projects" }).contains(selected)).toBe(true);
  expect(input.value).toBe("Shared Project");
  act(() => updateAppSettings({ language: "zh" }));
  expect(heading.textContent).toBe("最近项目");
  expect(offlineProject.textContent).toContain("重新连接后打开");
  expect(screen.getByRole("combobox", { name: /搜索命令/ })).toBe(input);
  expect(screen.getByRole("option", { name: /Ubuntu-24\.04/, selected: true })).toBe(selected);
  expect(input.value).toBe("Shared Project");

  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(command).toHaveBeenCalledWith("wsl:Ubuntu-24.04", expect.objectContaining({ commandName: "workspace.open", input: { workspaceId: remoteWorkspace } }), undefined));
  expect(connect).toHaveBeenCalledWith("wsl:Ubuntu-24.04", undefined);
  await completeOpen();
  await waitFor(() => expect(openContext).toHaveBeenCalledWith("wsl:Ubuntu-24.04", { workspaceId: remoteWorkspace }));
});

it("keeps the current Home window after the command palette's remote open fails", async () => {
  const { command, openContext, localCommand, completeOpen } = await mount({ failOpen: true });
  const heading = screen.getByRole("heading", { name: "Recent Projects" });
  const input = await openPalette();
  fireEvent.change(input, { target: { value: "north lab" } });
  fireEvent.click(screen.getByRole("option", { name: /North Lab/ }));
  await waitFor(() => expect(command).toHaveBeenCalledOnce());
  await completeOpen();
  expect(await screen.findByText("Project directory is unavailable")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Recent Projects" })).toBe(heading);
  expect(openContext).not.toHaveBeenCalled();
  expect(localCommand).not.toHaveBeenCalledWith("workspace.open");
});

it("searches preview hosts with marks off and opens the fixture without calling Desktop", async () => {
  const { connect, command, localCommand } = await mount({ preview: true });
  const input = await openPalette();
  fireEvent.change(input, { target: { value: "prod-01.internal" } });
  const projectsGroup = screen.getByRole("group", { name: "Projects" });
  expect(within(projectsGroup).queryByText("Demo")).toBeNull();
  fireEvent.click(within(projectsGroup).getByRole("option", { name: /prod-api.*dev-linux/ }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Recent Projects" })).toBeNull());
  expect(document.querySelector(".tb-crumb [data-remote-kind=ssh]")?.textContent).toContain("dev-linux");
  expect(connect).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  expect(localCommand).not.toHaveBeenCalledWith("workspace.open");
});
