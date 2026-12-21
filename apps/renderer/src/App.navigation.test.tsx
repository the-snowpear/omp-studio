import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import { CHAT_WORKSPACE_ID, type ClientContextScope, type ClientEvent, type ClientTransport } from "@omp-studio/client-contract";
import { App } from "./App";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { setModelConfigDirty } from "./models/modelConfigState";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { SurfaceProvider } from "./dock/SurfaceContext";

vi.mock("./MediaPage", () => ({ MediaPage: ({ onInsert }: { onInsert: (text: string) => void }) => <button onClick={() => onInsert("prepared result")}>Insert prepared result</button> }));
vi.mock("./ModelConfigPage", () => ({ ModelConfigPage: () => <><h2>Model editor</h2><input aria-label="Model draft" defaultValue="unsaved provider" /><button onClick={() => setModelConfigDirty(true)}>Mark model dirty</button></> }));
vi.mock("./HomePage", async () => { const original = await vi.importActual<typeof import("./HomePage")>("./HomePage"); return { ...original, HomePage: () => <h2>Home content</h2> }; });
vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));

const clients: StudioClientImpl[] = [];
afterEach(async () => { cleanup(); for (const client of clients.splice(0)) await client.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setModelConfigDirty(false); localStorage.clear(); __resetAppSettingsForTests(null); });

async function mount(surface: Document = document, groupedHistory = false) {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", rememberLayout: false, restoreLastSession: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const initial = structuredClone(contractFixtures.bootstrap);
  const listeners = new Set<(event: ClientEvent) => void>();
  let cursor = 0;
  let snapshot = initial.snapshot!;
  const project = initial.residents!.residents[0]!.workspaceId;
  const query = vi.fn(async (request: { queryName: string; input?: { workspaceId?: string } }, _context?: ClientContextScope) => {
    const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]);
    if (!groupedHistory) return response;
    if (request.queryName === "projects.list") return { ok: true, result: {
      activeWorkspaceId: project, chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [
        { workspaceId: project, name: "Current project", active: true },
        { workspaceId: "other", name: "Other project", active: false },
      ],
    } };
    if (request.queryName === "timeTravel.settings.get") return { ok: true, result: { enabled: true } };
    if (request.queryName === "history.list") {
      const history = contractFixtures.queryResponses["history.list"];
      if (!history.ok) throw new Error("Expected session history");
      const entry = history.result.entries[0]!;
      const row = request.input?.workspaceId === "other"
        ? { ...entry, title: "Other thread", sessionId: "other-session", historyId: "other-history", threadId: "other-thread" }
        : { ...entry, title: snapshot.sessionTitle ?? entry.title };
      return { ok: true, result: { entries: [row], total: 1 } };
    }
    return response;
  });
  const transport = {
    ...(groupedHistory ? { openContext: async (context: ClientContextScope) => ({
      ...transport, query: (request: Parameters<typeof query>[0]) => query(request, context),
    }) } : {}),
    bootstrap: async () => ({ ...initial, ...(groupedHistory ? { selected: { ...initial.selected, workspaceId: project } } : {}), cursor: "0", residents: { ...initial.residents, activeSessionId: snapshot.sessionId, residents: [] } }),
    query,
    command: async (request: { commandName: string; requestId: string }) => ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }),
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    close: async () => {},
  } as unknown as ClientTransport;
  const client = new StudioClientImpl(transport);
  clients.push(client);
  render(<SurfaceProvider document={surface}><App client={client} /></SurfaceProvider>, surface === document ? undefined : { container: surface.body });
  await waitFor(() => expect(surface.querySelector("#workbench")).not.toBeNull());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  return {
    query,
    title() { snapshot = { ...snapshot, stateVersion: (Number(snapshot.stateVersion) + 1) as never, sessionTitle: "Named session", sessionTitleSource: "user" }; for (const listener of listeners) listener({ kind: "snapshot", authorityEpoch: initial.authority.authorityEpoch, runtimeEpoch: snapshot.runtimeEpoch, stateVersion: snapshot.stateVersion, cursor: String(++cursor), occurredAt: new Date().toISOString(), snapshot } as ClientEvent); },
  };
}
async function open(route: string) {
  const menu = screen.getByRole("navigation", { name: "App Menu" });
  fireEvent.click(within(menu).getByRole("button", { name: "File" }));
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(button => button.textContent?.trim() === route);
  expect(button).toBeTruthy();
  fireEvent.click(button!);
  await act(async () => { await vi.dynamicImportSettled(); });
}

it("a named session refreshes history once instead of looping after the result commits", async () => {
  const f = await mount();
  const before = f.query.mock.calls.filter(([request]) => request.queryName === "history.list").length;
  act(() => f.title());
  await waitFor(() => expect(f.query.mock.calls.filter(([request]) => request.queryName === "history.list").length).toBeGreaterThan(before));
  const after = f.query.mock.calls.filter(([request]) => request.queryName === "history.list").length;
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
  expect(f.query.mock.calls.filter(([request]) => request.queryName === "history.list")).toHaveLength(after);
  expect(after - before).toBeLessThanOrEqual(3);
});

it("keeps recent sessions with the current document and reads Time Travel in the browsed workspace", async () => {
  const f = await mount(document, true);
  await open("Session History");
  fireEvent.click(await screen.findByRole("combobox", { name: "History workspace" }));
  fireEvent.click(await screen.findByRole("option", { name: "Other project" }));
  await screen.findByRole("link", { name: /Other thread/ });
  await waitFor(() => expect(f.query).toHaveBeenCalledWith(expect.objectContaining({
    queryName: "timeTravel.timeline.read", input: { sessionId: "other-session" },
  }), { workspaceId: "other", sessionId: "other-session" }));
  await act(async () => f.title());
  fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  expect(await screen.findByRole("option", { name: /Named session.*Current project/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Other thread/ })).toBeNull();
});

it("blocks secondary navigation and forward when model configuration is dirty", async () => {
  await mount();
  await open("Project Home");
  expect(document.querySelector('nav.page-nav [data-nav="home"]')).not.toBeNull();
  expect(screen.getByRole("navigation", { name: "Primary" })).toBeTruthy();
  await open("Model Configuration");
  await screen.findByRole("heading", { name: "Model editor" });
  fireEvent.click(screen.getByRole("button", { name: "Mark model dirty" }));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Settings" }));
  expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe("model-config");
  expect((screen.getByLabelText("Model draft") as HTMLInputElement).value).toBe("unsaved provider");
  expect(confirm).toHaveBeenCalledOnce();
  await open("Settings");
  expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe("model-config");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await screen.findByRole("heading", { name: "Home content" });
  setModelConfigDirty(true);
  confirm.mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Forward" }));
  expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe("home");
});

it("inserts prepared text after returning from media without losing the current draft", async () => {
  await mount();
  const editor = document.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]')!;
  editor.textContent = "existing draft";
  fireEvent.input(editor);
  await open("Media");
  await screen.findByRole("button", { name: "Insert prepared result" });
  expect(document.querySelector("#workbench")?.closest(".adaptive-workbench")?.hasAttribute("hidden")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Insert prepared result" }));
  await waitFor(() => expect(document.querySelector('[role="textbox"]')?.textContent).toContain("prepared result"));
  expect(document.querySelector('[role="textbox"]')?.textContent).toContain("existing draft");
});

it("keeps the application appearance authoritative when the active shell is in another document", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const child = frame.contentDocument!;
  const root = document.documentElement;
  root.setAttribute("data-theme", "light");
  try {
    await mount(child);
    fireEvent.click(within(child.body).getByRole("button", { name: /theme/i }));
    await waitFor(() => expect(root.getAttribute("data-theme")).toBe("dark"));
  } finally {
    cleanup();
    frame.remove();
  }
});

it.each([false, true])("theme changes use a window dissolve unless reduced motion is active (%s)", async reduced => {
  await mount();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const root = document.documentElement;
  const previousTier = root.getAttribute("data-perf-tier");
  const previousTransition = Object.getOwnPropertyDescriptor(document, "startViewTransition");
  if (reduced) root.setAttribute("data-perf-tier", "L1");
  else root.removeAttribute("data-perf-tier");
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const start = vi.fn((update: () => void) => {
    update();
    return { ready: Promise.resolve(), finished, skipTransition: vi.fn() };
  });
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
  try {
    const before = root.getAttribute("data-theme");
    fireEvent.click(screen.getByRole("button", { name: /theme/i }));
    await waitFor(() => expect(root.getAttribute("data-theme")).toBe(before === "dark" ? "light" : "dark"));
    expect(start).toHaveBeenCalledTimes(reduced ? 0 : 1);
    expect(root.hasAttribute("data-theme-transition")).toBe(!reduced);
    await act(async () => finish());
    expect(root.hasAttribute("data-theme-transition")).toBe(false);
  } finally {
    await act(async () => finish());
    if (previousTransition) Object.defineProperty(document, "startViewTransition", previousTransition);
    else Reflect.deleteProperty(document, "startViewTransition");
    if (previousTier === null) root.removeAttribute("data-perf-tier");
    else root.setAttribute("data-perf-tier", previousTier);
  }
});
