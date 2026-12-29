import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientContextScope, ClientEvent, ClientTransport, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { App } from "./App";
import "./HistoryPage";
import { DockStore } from "./dock/store";
import { locatePanel } from "./dock/model";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "./onboarding/onboardingState";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { ConversationWorkspaceStore, WORKSPACE_STORAGE_KEY } from "./conversationWorkspace/store";
import { __resetComposerDraftBooksForTests, sessionComposerDraftBook } from "./composer/draftStore";
import { DRAFT_RESCUE_KEY, getDefaultDraftPersistence } from "./composer/draftPersistence";
import { sanitizeForPersistence, type PersistedDraftBlob, type PersistedDraftRecord } from "./composer/draftSanitize";
import { snapshotFromDoc, snapshotFromText } from "./composer/serialize";
import { host, closeConversationTestClients, selector } from "./test/conversationHost";
import { updateAppSettings } from "./settings/appSettings";

const renderProbe = vi.hoisted(() => ({ shell: 0, canvas: 0 }));
vi.mock("./RuntimeLossBanner", () => ({ RuntimeLossBanner: () => { renderProbe.shell++; return null; } }));
vi.mock("./composer/DictationControl", () => ({ DictationControl: () => { renderProbe.canvas++; return null; } }));
vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));

const clients: StudioClientImpl[] = [];

afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  await closeConversationTestClients();
  for (const client of clients.splice(0)) await client.close();
  __resetComposerDraftBooksForTests();
  localStorage.clear();
  sessionStorage.clear();
  __resetAppSettingsForTests(null);
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function freshDraftHost(createReady?: Promise<void>) {
  const h = host(createReady);
  h.setWorkspaces({ activeWorkspaceId: h.workspaceId, workspaces: [{ workspaceId: h.workspaceId, name: "Draft project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] });
  return h;
}
const activeEditor = () => document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;
async function mountDraft(h: { client: StudioClientImpl }) {
  render(<App client={h.client} />);
  await waitFor(() => expect(activeEditor()).not.toBeNull());
  await waitFor(() => expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).toBeNull());
  return activeEditor();
}
function typeDraft(editor: HTMLElement, text: string) {
  editor.focus(); editor.textContent = text; fireEvent.input(editor);
}
async function chooseDraftModel() {
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  const more = await screen.findByRole("button", { name: "More Models" });
  fireEvent.mouseEnter(more); fireEvent.click(more);
  fireEvent.click(await screen.findByRole("option", { name: /Chosen model/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("Chosen model"));
}
async function restartDrafts() {
  act(() => window.dispatchEvent(new Event("pagehide")));
  cleanup();
  await closeConversationTestClients();
  __resetComposerDraftBooksForTests({ preservePersistence: true });
}
function seedDraftWindow(workspaceId: WorkspaceId, draftId: string, title: string, noContextFiles = false) {
  const windows = new ConversationWorkspaceStore(localStorage, false, true, () => true);
  windows.open({ targetId: null, workspaceId, draftId, ...(noContextFiles ? { noContextFiles: true } : {}) }, "current", undefined, title);
  windows.flush();
}

function lifecycleHost(archived = false, capabilities: typeof contractFixtures.bootstrap.capabilityManifest.capabilities = [], promptReply?: Promise<void> | "streaming") {
  const base = structuredClone(contractFixtures.bootstrap);
  const { snapshot: _snapshot, ...coldBootstrap } = base;
  const manifest = { ...base.capabilityManifest, capabilities: [...base.capabilityManifest.capabilities, ...capabilities] };
  const history = contractFixtures.queryResponses["history.list"];
  if (!history.ok) throw new Error("Missing history fixture");
  const workspaceId = "lifecycle-workspace" as WorkspaceId;
  const entries = ["A", "B"].map(name => ({ ...history.result.entries[0]!, sessionId: `lifecycle-${name}` as SessionId,
    historyId: `history-lifecycle-${name}`, threadId: `thread-lifecycle-${name}`, title: `Lifecycle ${name}`, status: "active" as const }));
  const archivedThreads = new Set(archived ? entries.map(entry => entry.threadId) : []);
  const deletedThreads = new Set<string>();
  const commands: { name: string; input: any }[] = [];
  let removed = false, cursor = 0;
  const projects = () => ({ activeWorkspaceId: removed ? null : workspaceId,
    workspaces: removed ? [] : [{ workspaceId, name: "Lifecycle project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] });
  const snapshot = (sessionId = entries[0]!.sessionId) => ({ ...base.snapshot!, sessionId,
    sessionTitle: entries.find(entry => entry.sessionId === sessionId)?.title ?? "Lifecycle conversation", isStreaming: false, isCompacting: false, pendingMessages: 0 });
  const residents = { generatedAt: "2026-12-01T00:00:00.000Z", residents: [] };
  const contexts = new Map<ClientContextScope, Set<(event: ClientEvent) => void>>();
  const rootListeners = new Set<(event: ClientEvent) => void>();
  function transport(scope?: ClientContextScope): ClientTransport {
    const listeners = scope ? new Set<(event: ClientEvent) => void>() : rootListeners;
    if (scope) contexts.set(scope, listeners);
    return {
      openContext: async next => transport(next),
      bootstrap: async () => ({ ...coldBootstrap, conversationSubmit: true, conversationReconcile: true, capabilityManifest: manifest, cursor: String(cursor) as never,
        ...(!scope || scope.sessionId ? { snapshot: snapshot(scope?.sessionId) } : {}),
        selected: { workspaceId: scope?.workspaceId ?? workspaceId, ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}) }, residents }),
      query: async request => {
        const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
        if (request.queryName === "capabilities.get") response.result = manifest;
        if (request.queryName === "projects.list") response.result = projects();
        if (request.queryName === "residents.list") response.result = residents;
        if (request.queryName === "session.state") response.result = snapshot(scope?.sessionId);
        if (request.queryName === "session.tree.graph") return {
          ok: true, result: { sessionId: scope?.sessionId, activeLeafId: null, emptyBranchesFiltered: 0, supportsFineGrainedRewind: true,
            nodes: [{ id: "fork-message", messageId: "fork-message", kind: "user", parentId: null, label: "User", preview: "Fork question",
              createdAt: residents.generatedAt, lane: 1, branchCount: 1, onActivePath: false, ownerSessionId: entries[1]!.sessionId }] },
        } as typeof response;
        if (request.queryName === "history.locate") {
          const { sessionId } = request.input as { sessionId: string };
          response.result = entries.filter(entry => entry.sessionId === sessionId).map(entry => ({ workspaceId, workspaceName: "Lifecycle project", entry }));
        }
        if (request.queryName === "history.list") {
          const status = (request.input as { status?: string }).status ?? "active";
          const visible = entries.filter(entry => !deletedThreads.has(entry.threadId) && archivedThreads.has(entry.threadId) === (status === "archived"))
            .map(entry => ({ ...entry, status: archivedThreads.has(entry.threadId) ? "archived" : "active" }));
          response.result = { entries: visible, total: visible.length };
        }
        if (request.queryName === "session.transcript.readPage") response.result = { ...response.result, sessionId: scope?.sessionId, items: [] };
        if (request.queryName === "conversation.open") response.result = { ...response.result,
          target: { kind: "session", sessionId: scope?.sessionId, conversationSessionId: scope?.sessionId },
          page: { ...response.result.page, sessionId: scope?.sessionId, items: [] }, live: { status: "complete", watermark: 0, events: [] } };
        return response;
      },
      command: async request => {
        commands.push({ name: request.commandName, input: request.input });
        if (request.commandName === "conversation.submit" && promptReply === "streaming") {
          const { id, sessionId, prompt } = request.input as import("@omp-studio/client-contract").ConversationSubmission;
          const createdAt = new Date().toISOString();
          const entry = { id, sessionId, workspaceId, phase: "submitted", itemId: "sent" };
          const emit = (recipients: Set<(event: ClientEvent) => void>, event: object) => {
            // Each Host projection sequences its events independently.
            const value = { ...event, authorityEpoch: base.authority.authorityEpoch, cursor: String(recipients === listeners ? ++cursor : cursor + 1), occurredAt: createdAt } as ClientEvent;
            for (const listener of recipients) listener(value);
          };
          for (const [view, readers] of contexts) if (view.sessionId === sessionId) {
            emit(readers, { kind: "conversation.changed", sessionId, eventSeq: 1, streamSeq: 1, update: {
              kind: "conversation.message.completed", sessionId, turnId: "turn", messageId: "sent",
              item: { kind: "message", role: "user", itemId: "sent", clientSubmissionId: id, parentId: null, createdAt, content: [{ type: "text", text: prompt.text }] },
            } });
          }
          emit(listeners, { kind: "conversation.outbox.changed", entry });
          emit(listeners, { kind: "command.receipt", receipt: { commandName: request.commandName, requestId: request.requestId, status: "completed", observedAt: createdAt, result: entry } });
          return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: createdAt };
        }
        if (request.commandName === "conversation.submit" && promptReply) await promptReply;
        const threadId = (request.input as { threadId?: string }).threadId;
        if (request.commandName === "session.archive") archivedThreads.add(threadId!);
        if (request.commandName === "session.unarchive") archivedThreads.delete(threadId!);
        if (request.commandName === "session.delete" || request.commandName === "session.deleteArchived") deletedThreads.add(threadId!);
        if (request.commandName === "workspace.remove") removed = true;
        const result = request.commandName === "workspace.open" || request.commandName === "workspace.remove" ? projects() : snapshot(scope?.sessionId);
        queueMicrotask(() => {
          const event = { kind: "command.receipt", authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString(),
            receipt: { requestId: request.requestId, commandName: request.commandName, observedAt: new Date().toISOString(), status: "completed", result } } as unknown as ClientEvent;
          for (const listener of listeners) listener(event);
        });
        return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
      subscribe: (_scope, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      close: async () => { listeners.clear(); if (scope) contexts.delete(scope); },
    };
  }
  const client = new StudioClientImpl(transport());
  clients.push(client);
  const publishResident = (sessionId: SessionId, destination: WorkspaceId, phase: "running" | "idle" = "idle") => {
    const event: ClientEvent = {
      kind: "residents.changed", authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor) as ClientEvent["cursor"],
      stateVersion: base.snapshot!.stateVersion, occurredAt: residents.generatedAt,
      residents: { ...residents, residents: [{ sessionId, workspaceId: destination, phase, pendingMessages: 0, lastActivityAt: residents.generatedAt,
        ...(phase === "idle" && { lastTurnOutcome: "completed" as const }) }] },
    };
    for (const listener of rootListeners) listener(event);
    for (const listeners of contexts.values()) for (const listener of listeners) listener(event);
  };
  return { client, workspaceId, entries, commands, contexts, publishResident };
}
async function openHistoryPage(archived = false) {
  fireEvent.click(document.querySelector<HTMLButtonElement>('.app-rail-btn[data-route="history"]')!);
  const archiveTab = await screen.findByRole("button", { name: "Archived" }, { timeout: 3000 });
  if (archived) fireEvent.click(archiveTab);
}
async function sidebarRow(title: string) {
  return await waitFor(() => {
    const row = [...document.querySelectorAll<HTMLElement>("#sidebar .thread-row")].find(row => row.querySelector(".t-scroll")?.textContent === title);
    expect(row).toBeTruthy(); return row!;
  }, { timeout: 3000 });
}

function setupDomEnv() {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", restoreLastSession: false, rememberLayout: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.matches(".app-body") ? 1440 : 640; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return new DOMRect(0, 0, this.matches(".app-body") ? 1440 : 640, 760); });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 640, 760)] as unknown as DOMRectList);
}

describe("AppShell draft adoption and formal session switching", () => {
  it("keeps the selected session unread until its foreground transcript loads", async () => {
    setupDomEnv();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const h = lifecycleHost();
    const { sessionId, title } = h.entries[1]!;
    await mountDraft(h);
    const row = await sidebarRow(title);
    act(() => h.publishResident(sessionId, h.workspaceId, "running"));
    act(() => h.publishResident(sessionId, h.workspaceId, "idle"));
    expect(row.querySelector(".t-unread")).toBeTruthy();

    const pending = Promise.withResolvers<void>();
    const open = h.client.openContext.bind(h.client);
    vi.spyOn(h.client, "openContext").mockImplementation(async scope => {
      if (scope.sessionId === sessionId) await pending.promise;
      return open(scope);
    });
    fireEvent.click(row.querySelector(".thread")!);
    await waitFor(() => expect(row.querySelector(".thread.active")).toBeTruthy());
    expect(row.querySelector(".t-unread")).toBeTruthy();
    await act(async () => pending.resolve());
    await waitFor(() => expect(row.querySelector(".t-unread")).toBeNull());
    expect(row.querySelector(".thread.active")).toBeTruthy();
  });
  it("preserves session B's saved Dock layout and session A's undo/pins when switching formal A -> formal B", async () => {
    setupDomEnv();
    const workspaceId = "ws-formal" as WorkspaceId;
    const sessionA = "sess-formal-a" as SessionId;
    const sessionB = "sess-formal-b" as SessionId;

    // Seed distinct persisted Dock layouts for A and B before mounting App.
    const seed = new DockStore(localStorage);
    seed.switchScope({ target: "local", project: workspaceId, session: sessionA }, false);
    seed.dispatch({ type: "open", panel: "git" });
    seed.switchScope({ target: "local", project: workspaceId, session: sessionB }, false);
    seed.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    seed.flush();
    seed.dispose();

    const base = structuredClone(contractFixtures.bootstrap);
    const historyFixture = contractFixtures.queryResponses["history.list"];
    if (!historyFixture.ok) throw new Error("Missing history fixture");
    const entryA = { ...historyFixture.result.entries[0]!, historyId: "hist-a", threadId: "thread-a", sessionId: sessionA, title: "Formal A" };
    const entryB = { ...historyFixture.result.entries[0]!, historyId: "hist-b", threadId: "thread-b", sessionId: sessionB, title: "Formal B" };
    const listeners = new Set<(event: ClientEvent) => void>();
    let cursor = 0;

    const transport: ClientTransport = {
      bootstrap: async () => ({
        ...base,
        cursor: "0" as never,
        snapshot: { ...base.snapshot!, sessionId: sessionA, sessionTitle: "Formal A" },
        selected: { ...base.selected, workspaceId, sessionId: sessionA },
        residents: { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: sessionA, residents: [] },
      }),
      query: async request => {
        const result = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
        if (request.queryName === "projects.list") result.result = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Formal Project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] };
        if (request.queryName === "history.list") result.result = { entries: [entryA, entryB], total: 2 };
        if (request.queryName === "residents.list") result.result = { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: sessionA, residents: [] };
        return result;
      },
      command: async request => {
        const receipt = {
          requestId: request.requestId,
          commandName: request.commandName,
          observedAt: new Date().toISOString(),
          status: "completed",
          result: request.commandName === "workspace.open"
            ? { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Formal Project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] }
            : { ...base.snapshot!, sessionId: sessionB, sessionTitle: "Formal B" },
        };
        const event = { kind: "command.receipt", authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString(), receipt } as unknown as ClientEvent;
        queueMicrotask(() => { for (const listener of listeners) listener(event); });
        return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
      subscribe: (_scope, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      close: async () => { listeners.clear(); },
    };

    const client = new StudioClientImpl(transport);
    clients.push(client);
    render(<App client={client} />);
    await waitFor(() => expect(screen.getByText("Formal B")).toBeTruthy(), { timeout: 3000 });

    // Switch formal A -> formal B via the sidebar row.
    fireEvent.click(screen.getByText("Formal B"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    window.dispatchEvent(new Event("pagehide"));

    // Verify persisted Dock state still keeps both A and B's distinct layouts intact.
    const verify = new DockStore(localStorage);
    verify.switchScope({ target: "local", project: workspaceId, session: sessionB }, false);
    expect(locatePanel(verify.getSnapshot().layout, "terminal")?.region).toBe("left");
    verify.switchScope({ target: "local", project: workspaceId, session: sessionA }, false);
    expect(locatePanel(verify.getSnapshot().layout, "git")?.region).toBe("right");
    verify.dispose();
  });

  it("does not prematurely persist an idle unstarted cold-start draft session", async () => {
    setupDomEnv();
    const workspaceId = "ws-idle" as WorkspaceId;
    const idleSessionId = "sess-idle-cold" as SessionId;
    const base = structuredClone(contractFixtures.bootstrap);
    const { lastTurnOutcome: _o, sessionTitle: _t, resumedFromSessionId: _r, continuationOf: _c, ...idleSnapshot } = base.snapshot!;

    const transport: ClientTransport = {
      bootstrap: async () => ({
        ...base,
        cursor: "0" as never,
        snapshot: { ...idleSnapshot, sessionId: idleSessionId, isStreaming: false, isCompacting: false, pendingMessages: 0 },
        selected: { ...base.selected, workspaceId, sessionId: idleSessionId },
        residents: { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: idleSessionId, residents: [] },
      }),
      query: async request => {
        const result = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
        if (request.queryName === "projects.list") result.result = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Idle Project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] };
        if (request.queryName === "history.list") result.result = { entries: [], total: 0 };
        if (request.queryName === "residents.list") result.result = { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: idleSessionId, residents: [] };
        return result;
      },
      command: async request => ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }),
      subscribe: () => () => {},
      close: async () => {},
    };

    const client = new StudioClientImpl(transport);
    clients.push(client);
    render(<App client={client} />);
    await waitFor(() => expect(document.querySelector("#composerInput")).not.toBeNull());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    window.dispatchEvent(new Event("pagehide"));

    const raw = localStorage.getItem("omp.dock.v1");
    const savedSessions = raw ? Object.keys((JSON.parse(raw) as { sessions?: Record<string, unknown> }).sessions ?? {}) : [];
    expect(savedSessions.some(key => key.includes(idleSessionId))).toBe(false);
  });

  it("restores an unsent typed MDI draft when switching away and clicking its provisional sidebar row", async () => {
    setupDomEnv();
    const workspaceId = "ws-mdi-draft" as WorkspaceId;
    const draftSessionId = "sess-unsent-draft" as SessionId;
    const otherSessionId = "sess-existing-other" as SessionId;
    const historyFixture = contractFixtures.queryResponses["history.list"];
    if (!historyFixture.ok) throw new Error("Missing history fixture");
    const otherEntry = { ...historyFixture.result.entries[0]!, historyId: "hist-other", threadId: "thread-other", sessionId: otherSessionId, title: "Existing thread" };

    function makeTransport(scope?: ClientContextScope): ClientTransport {
      const base = structuredClone(contractFixtures.bootstrap);
      const { lastTurnOutcome: _o, sessionTitle: _t, resumedFromSessionId: _r, continuationOf: _c, ...idleSnapshot } = base.snapshot!;
      const sessionId = (scope?.sessionId ?? draftSessionId) as SessionId;
      const isOther = sessionId === otherSessionId;
      return {
        openContext: async next => makeTransport(next),
        bootstrap: async () => ({
          ...base,
          cursor: "0" as never,
          snapshot: isOther
            ? { ...base.snapshot!, sessionId: otherSessionId, sessionTitle: "Existing thread" }
            : { ...idleSnapshot, sessionId: draftSessionId, isStreaming: false, isCompacting: false, pendingMessages: 0 },
          selected: { ...base.selected, workspaceId, sessionId },
          residents: { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: sessionId, residents: [] },
        }),
        query: async request => {
          const result = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
          if (request.queryName === "projects.list") result.result = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "MDI Draft Project", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] };
          if (request.queryName === "history.list") result.result = { entries: [otherEntry], total: 1 };
          if (request.queryName === "residents.list") result.result = { generatedAt: "2026-12-01T00:00:00.000Z", activeSessionId: sessionId, residents: [] };
          if (request.queryName === "session.transcript.readPage") result.result.sessionId = sessionId;
          if (request.queryName === "session.agents.list") result.result = { sessionId, agents: [] };
          return result;
        },
        command: async request => ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }),
        subscribe: () => () => {},
        close: async () => {},
      };
    }

    const client = new StudioClientImpl(makeTransport());
    clients.push(client);
    render(<App client={client} />);
    await waitFor(() => expect(document.querySelector("#composerInput")).not.toBeNull());
    await sidebarRow("Existing thread");

    // Type an unsent draft in the initial draft document.
    const editor = document.querySelector<HTMLElement>("#composerInput")!;
    editor.focus();
    editor.textContent = "Unsent draft note";
    fireEvent.input(editor);

    // Wait for the provisional row to appear in the sidebar.
    const findSidebarProvisionalRow = () => Array.from(document.querySelectorAll<HTMLElement>("#sidebar .thread-row")).find(row => row.textContent?.includes("Unsent draft note"));
    await waitFor(() => expect(findSidebarProvisionalRow()).toBeTruthy());

    // Switch away to the existing formal thread.
    fireEvent.click((await sidebarRow("Existing thread")).querySelector(".thread")!);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

    // Click the provisional draft row button in the sidebar to return to the original MDI document.
    const provisionalRow = await waitFor(() => {
      const row = findSidebarProvisionalRow();
      expect(row).toBeTruthy();
      return row!;
    });
    fireEvent.click(provisionalRow.querySelector("button")!);
    await waitFor(() => {
      const inputs = Array.from(document.querySelectorAll<HTMLElement>("#composerInput"));
      expect(inputs.some(node => node.textContent === "Unsent draft note")).toBe(true);
    });
  });
});

describe("Composer draft persistence through desktop restart", () => {
  it("keeps distinct new chats in the project sidebar and restores their original identities after remount", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const first = await mountDraft(h);
    typeDraft(first, "First isolated draft");
    const book = sessionComposerDraftBook(null, false);
    const firstId = book.getNewChatsSnapshot()[0]!.key;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/u);
    const firstDocumentId = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument;
    fireEvent.click(document.querySelector<HTMLButtonElement>(".new-convo-btn")!);
    await waitFor(() => expect(document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument).not.toBe(firstDocumentId));
    expect(activeEditor()).toBe(first);
    typeDraft(activeEditor(), "Second isolated draft");
    const secondId = book.getNewChatsSnapshot().find(draft => draft.key !== firstId)!.key;
    expect(secondId).not.toBe(firstId);
    await book.flush();
    await restartDrafts();
    await mountDraft(freshDraftHost());
    await waitFor(() => expect(activeEditor().textContent).toBe("Second isolated draft"));
    const firstRow = await screen.findByRole("button", { name: "First isolated draft" });
    fireEvent.click(firstRow);
    await waitFor(() => expect(activeEditor().textContent).toBe("First isolated draft"));
    const restored = sessionComposerDraftBook(null, false);
    expect(restored.getNewChatsSnapshot().map(draft => draft.key).sort()).toEqual([firstId, secondId].sort());
    expect(firstRow.classList.contains("active")).toBe(true);
  });

  it("keeps an empty preset in memory, then persists the preset and noContextFiles with the first real content", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    seedDraftWindow(h.workspaceId, "initial", "New conversation", true);
    const editor = await mountDraft(h);
    const existing = [...document.querySelectorAll("#sidebar .thread-row")];
    await chooseDraftModel();
    const book = sessionComposerDraftBook(null, false);
    await book.flush();
    expect(book.getNewChatsSnapshot()).toEqual([]);
    expect(await getDefaultDraftPersistence().listRecords()).toEqual([]);
    // The root Host has its own running resident. Staging a preset must
    // neither create a blank draft nor replace that background row.
    expect(document.querySelectorAll("#sidebar .thread-row[data-lifecycle=Draft]")).toHaveLength(0);
    expect([...document.querySelectorAll("#sidebar .thread-row")]).toEqual(existing);
    typeDraft(editor, "Persist chosen model");
    const draft = book.getNewChatsSnapshot()[0]!;
    expect(draft).toMatchObject({ workspaceId: h.workspaceId, noContextFiles: true, preset: { model: { selector } } });
    await book.flush();
    await restartDrafts();
    await mountDraft(freshDraftHost());
    await waitFor(() => expect(activeEditor().textContent).toBe("Persist chosen model"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("Chosen model"));
    expect(sessionComposerDraftBook(null, false).getRecord(draft.key)).toMatchObject({ noContextFiles: true, preset: draft.preset });
  });

  it("keeps an audio attachment when an empty draft opens its new worktree", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    h.enableWorktreeStart("ask");
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    const clip = new File([Uint8Array.of(1, 2, 3)], "minutes.wav", { type: "audio/wav" });
    fireEvent.change(editor.parentElement!.querySelector("input[type=file]")!, { target: { files: [clip] } });
    const choice = await screen.findByRole("dialog", { name: "New session workspace" }, { timeout: 3000 });
    fireEvent.click(within(choice).getByRole("button", { name: "Create and open" }));
    await waitFor(() => expect(activeEditor().querySelector(".cm-chip-audio[data-chip]")).not.toBeNull());
    expect(sessionComposerDraftBook(null, false).getNewChatsSnapshot()).toMatchObject([
      { workspaceId: "isolated", boundSessionId: "chosen-session-2", titlePreview: "minutes.wav" },
    ]);
    expect(h.calls.some(call => call.name === "conversation.submit")).toBe(false);
  });

  it.each(["dismiss", "cancel checkout", "create"])("keeps the selected draft until its worktree paste is ready (%s)", async action => {
    setupDomEnv();
    const h = freshDraftHost();
    const checkout = Promise.withResolvers<void>();
    h.enableWorktreeStart("off", checkout.promise);
    const draftId = crypto.randomUUID();
    const text = "before KEEP after";
    const book = sessionComposerDraftBook(null, false);
    const worktree = { mode: "create" as const, base: { kind: "head" as const, expectedOid: "a".repeat(40) }, keepChanges: true };
    book.set(draftId, snapshotFromText(text), { kind: "new-chat", workspaceId: h.workspaceId, preset: { worktree } });
    await book.flush();
    seedDraftWindow(h.workspaceId, draftId, text);
    const editor = await mountDraft(h);
    await waitFor(() => expect(editor.textContent).toBe(text));
    editor.focus();
    const range = document.createRange();
    range.setStart(editor.firstChild!, text.indexOf("KEEP"));
    range.setEnd(editor.firstChild!, text.indexOf(" after"));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    const source = "line\n".repeat(2000) + "end";
    fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? source : "" } });
    await act(async () => { await import("@omp-vendor/secrets-detect"); });
    const dialog = await screen.findByRole("alertdialog", { name: "Prepare the worktree first?" });
    expect(editor.textContent).toBe(text);
    expect(h.calls.some(call => call.name === "session.create")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: action === "dismiss" ? "Cancel" : "Prepare worktree" }));
    if (action !== "dismiss") {
      await waitFor(() => expect(h.calls.some(call => call.name === "worktrees.session.create")).toBe(true));
      expect(editor.textContent).toBe(text);
      if (action === "cancel checkout") fireEvent.click(within(document.querySelector<HTMLElement>(".worktree-launch-card")!).getByRole("button", { name: "Cancel" }));
    }
    await act(async () => checkout.resolve());
    const imports = () => h.calls.filter(call => call.name === "composer.attachment.import");
    if (action === "create") {
      await waitFor(() => expect(editor.textContent).toContain("local://paste.md"));
      expect(imports()).toMatchObject([{ activeSessionId: "chosen-session-2", input: { sessionId: "chosen-session-2", final: true } }]);
      expect(atob(imports()[0]!.input.data)).toBe(source);
      expect(editor.textContent).toBe("before local://paste.md after");
      expect(book.getRecord(draftId)).toMatchObject({ workspaceId: "isolated", boundSessionId: "chosen-session-2", snapshot: { text: editor.textContent } });
    } else {
      await waitFor(() => expect(document.querySelector(".worktree-launch-card")).toBeNull());
      expect(imports()).toEqual([]);
      expect(editor.textContent).toBe(text);
      if (action === "dismiss") expect(document.getSelection()?.toString()).toBe("KEEP");
      expect(book.getRecord(draftId)).toMatchObject({ workspaceId: h.workspaceId, preset: { worktree }, snapshot: { text } });
    }
    expect(editor.querySelector("[data-loading], .cm-chip-paste")).toBeNull();
    expect(h.calls.some(call => call.name === "conversation.submit")).toBe(false);
  });

  it("retains an early secret-prepared empty session as a new draft and saves preset edits made after binding", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    seedDraftWindow(h.workspaceId, "initial", "New conversation", true);
    const editor = await mountDraft(h);
    typeDraft(editor, "Before secret paste");
    const pastedSecret = `ghp_${"aB3x9kQ7".repeat(5)}`;
    fireEvent.paste(editor, { clipboardData: { getData: (type: string) => type === "text/plain" ? pastedSecret : "", files: [] } });
    await waitFor(() => expect(editor.querySelector(".cm-chip-secret")).not.toBeNull());
    const book = sessionComposerDraftBook(null, false);
    const draft = book.getNewChatsSnapshot()[0]!;
    expect(draft.boundSessionId).toBe("chosen-session-1");
    expect(draft.preset).toBeUndefined();
    await chooseDraftModel();
    expect(h.calls.some(call => call.name === "session.model.set")).toBe(false);
    expect(book.getRecord(draft.key)?.preset?.model?.selector).toBe(selector);
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
    await book.flush();
    await restartDrafts();
    await mountDraft(freshDraftHost());
    await waitFor(() => expect(activeEditor().textContent).toContain("Before secret paste"));
    expect(activeEditor().querySelector(".cm-chip-secret")).toBeNull();
    const recovered = sessionComposerDraftBook(null, false).getRecord(draft.key)!;
    expect(recovered).toMatchObject({ kind: "new-chat", boundSessionId: "chosen-session-1", noContextFiles: true, preset: { model: { selector } } });
    expect(JSON.stringify(await getDefaultDraftPersistence().listRecords())).not.toContain(pastedSecret);
    const row = within(document.querySelector<HTMLElement>("#sidebar")!).getByRole("button", { name: "Before secret paste" });
    expect(within(row.closest(".thread-row") as HTMLElement).getByRole("status", { name: "Draft" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("Chosen model"));
  });

  it("rescues the pending message independently on pagehide and never resends on restart", async () => {
    setupDomEnv();
    const pending = Promise.withResolvers<void>();
    const h = freshDraftHost(pending.promise);
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    typeDraft(editor, "Draft waiting for session");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.some(call => call.name === "conversation.submit")).toBe(true));
    const id = h.calls.find(call => call.name === "conversation.submit")!.input.id;
    expect(editor.textContent).toBe("");
    act(() => window.dispatchEvent(new Event("pagehide")));
    await sessionComposerDraftBook(null, false).flush();
    expect(sessionComposerDraftBook(null, false).getRecord(id)?.snapshot.text).toBe("Draft waiting for session");
    await restartDrafts();
    const reopened = freshDraftHost();
    await mountDraft(reopened);
    await waitFor(() => expect(sessionComposerDraftBook(null, false).getRecord(id)?.snapshot.text).toBe("Draft waiting for session"));
    expect(reopened.calls.some(call => call.name === "conversation.submit")).toBe(false);
    pending.resolve();
  });

  it.each(["stay", "open"])("leaves first-turn workspace selection to the Host (%s)", async action => {
    setupDomEnv();
    const h = freshDraftHost();
    h.enableWorktreeStart("ask");
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    typeDraft(editor, "Inspect the selected workspace");
    fireEvent.keyDown(editor, { key: "Enter" });
    await screen.findAllByText("Choose worktree");
    const button = await screen.findByRole("button", { name: /Local drafts 1/ });
    if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: action === "stay" ? "Continue here" : "Create worktree" }));
    await waitFor(() => expect(h.calls.find(call => call.name === "conversation.outbox.control")?.input.action)
      .toBe(action === "stay" ? "continueHere" : "createWorktree"));
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
    expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(0);
  });

  it.each(["open", "cancel", "retry", "fallback", "stale"])("honors a restored worktree choice before first submission (%s)", async action => {
    setupDomEnv();
    const h = freshDraftHost();
    const checkout = Promise.withResolvers<void>();
    h.enableWorktreeStart("off", checkout.promise);
    const draftId = crypto.randomUUID();
    const base = { kind: "head" as const, expectedOid: "a".repeat(40) };
    const text = "Only run in my checkout";
    const book = sessionComposerDraftBook(null, false);
    book.set(draftId, snapshotFromText(text), { kind: "new-chat", workspaceId: h.workspaceId,
      preset: { worktree: { mode: "create", base, keepChanges: true, branch: "wt/example" } } });
    await book.flush();
    seedDraftWindow(h.workspaceId, draftId, text);
    const editor = await mountDraft(h);
    await waitFor(() => expect(editor.textContent).toBe(text));
    expect(h.calls.some(call => call.name === "session.create")).toBe(false);
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input.worktree)
      .toEqual({ mode: "create", base, keepChanges: true, branch: "wt/example" }));
    const submission = h.calls.find(call => call.name === "conversation.submit")!.input;
    expect(submission.prompt.text).toBe(text);
    expect(submission.draftId).toBe(draftId);
    expect(submission.create.worktree).toBeUndefined();
    expect(activeEditor().closest("[inert]")).toBeNull();
    await waitFor(() => expect(document.querySelector(".worktree-launch-card")).not.toBeNull());
    expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
    if (action === "cancel" || action === "fallback") {
      if (action === "fallback") {
        fireEvent.click(await screen.findByRole("button", { name: "Continue without worktree" }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm and continue here" }));
      } else fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(h.calls.find(call => call.name === "conversation.outbox.control")?.input)
        .toMatchObject({ id: submission.id, action: action === "fallback" ? "continueHere" : "cancelWorktree" }));
    }
    if (action === "retry") h.failNextCommand("workspace.open");
    if (action === "stale") h.failNextCommand("worktrees.session.create");
    await act(async () => checkout.resolve());
    if (action === "stale") {
      // A proven pre-dispatch failure returns to an empty editor immediately.
      await waitFor(() => expect(activeEditor().textContent).toBe(text));
      expect(document.querySelector('[data-item-id^="pending:"]')).toBeNull();
      await waitFor(() => expect(document.querySelector(".ctx-git-switch")?.textContent).toContain("New worktree"));
      expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
      return;
    }
    if (action === "cancel") {
      await waitFor(() => expect(activeEditor().textContent).toBe(text));
      expect(h.calls.filter(call => ["core.prompt", "workspace.open"].includes(call.name))).toEqual([]);
      await waitFor(() => expect(document.querySelector(".worktree-launch-card")).toBeNull());
      return;
    }
    if (action === "retry") fireEvent.click(await screen.findByRole("button", { name: /Retry opening/ }));
    if (action === "retry") await waitFor(() => expect(h.calls.find(call => call.name === "conversation.outbox.control")?.input)
      .toMatchObject({ id: submission.id, action: "retryOpening" }));
    await waitFor(() => expect(document.querySelector(".worktree-launch-card")).toBeNull());
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
    expect(h.calls.filter(call => ["core.prompt", "worktrees.session.create", "workspace.open"].includes(call.name))).toEqual([]);
  });

  it.each([false, true])("returns a failed first send, retaining the submission id only for an unchanged retry (edited=%s)", async edited => {
    setupDomEnv();
    const h = freshDraftHost();
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    h.failNextCommand("conversation.submit");
    typeDraft(editor, "Send exactly once");
    fireEvent.keyDown(editor, { key: "Enter" });
    await screen.findAllByText(/Could not apply preference/);
    await waitFor(() => expect(editor.textContent).toBe("Send exactly once"));
    expect(document.querySelector(".submission-progress")).toBeNull();
    if (edited) typeDraft(editor, "Intentionally edited");
    fireEvent.keyDown(editor, { key: "Enter" });
    const sends = () => h.calls.filter(call => call.name === "conversation.submit");
    await waitFor(() => expect(sends()).toHaveLength(2));
    const [before, after] = sends().map(call => call.input);
    expect(after.id === before.id).toBe(!edited);
    expect(after.retry).toBe(edited ? undefined : true);
    if (edited) {
      expect(h.calls.some(row => row.name === "conversation.outbox.control" && row.input.id === before.id && row.input.action === "remove")).toBe(true);
      expect(after.prompt.text).toBe("Intentionally edited");
    } else expect(after.draftId).toBe(before.draftId);
  });

  it("shows the original photo and a cancellable first bubble across live language changes, then returns that exact draft", async () => {
    setupDomEnv();
    const ready = Promise.withResolvers<void>();
    const decision = Promise.withResolvers<void>();
    const h = freshDraftHost(ready.promise);
    h.delayCancellation(decision.promise);
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    typeDraft(editor, "Markdown **sample**\n\n```js\n123\n```");
    const caret = document.createRange(); caret.selectNodeContents(editor); caret.collapse(false);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(caret);
    const file = new File([Uint8Array.of(1, 2, 3)], "draft.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => Uint8Array.of(1, 2, 3).buffer });
    fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => "" } });
    const chip = await waitFor(() => {
      const element = editor.querySelector<HTMLElement>(".cm-chip-image[data-chip]");
      expect(element).not.toBeNull();
      return JSON.parse(element!.dataset.chip!);
    });
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
    expect(editor.textContent).toBe("");
    expect(document.activeElement).toBe(editor);
    const bubble = document.querySelector('.ev-user[data-item-id^="pending:"]');
    expect(bubble?.querySelector(".ev-copy-host .ev-body")?.textContent).toContain("sample");
    expect(bubble?.querySelector(".ev-thumbs img")?.getAttribute("src")).toBe("data:image/png;base64,AQID");
    for (const language of ["zh", "en", "zh"] as const) {
      act(() => updateAppSettings({ language }));
      expect(await screen.findByRole("button", { name: language === "zh" ? "取消发送" : "Cancel send" })).toBeTruthy();
      expect(bubble?.isConnected).toBe(true);
    }
    fireEvent.click(await screen.findByRole("button", { name: "取消发送" }));
    expect(bubble?.querySelector('[role="status"]')?.textContent).toContain("正在取消");
    expect(editor.textContent).toBe("");
    await act(async () => decision.resolve());
    await waitFor(() => expect(editor.textContent).toContain("sample"));
    expect(JSON.parse(editor.querySelector<HTMLElement>(".cm-chip-image")!.dataset.chip!).id).toBe(chip.id);
    expect(document.querySelector(".submission-progress")).toBeNull();
    await act(async () => ready.resolve());
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
    expect(document.activeElement).toBe(editor);
  });

  it("keeps a newer editor draft when an earlier prepared prompt fails", async () => {
    setupDomEnv();
    const pending = Promise.withResolvers<void>();
    const h = freshDraftHost(pending.promise);
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    h.failNextCommand("conversation.submit");
    typeDraft(editor, "First waiting prompt");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.some(call => call.name === "conversation.submit")).toBe(true));
    typeDraft(editor, "Second unsent body");
    const pendingBook = sessionComposerDraftBook(null, false);
    expect(pendingBook.get(pendingBook.getNewChatsSnapshot()[0]!.key)?.text).toBe("Second unsent body");
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toContain("Second unsent body");
    await act(async () => pending.resolve());
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
    await waitFor(() => expect(sessionComposerDraftBook(null, false).get("chosen-session-1")?.text).toBe("Second unsent body"));
    expect(editor.textContent).toBe("Second unsent body");
    expect(sessionComposerDraftBook(null, false).getNewChatsSnapshot()).toHaveLength(1);
    expect(sessionComposerDraftBook(null, false).getNewChatsSnapshot()[0]!.boundSessionId).toBe("chosen-session-1");
    expect(sessionComposerDraftBook(null, false).get("chosen-session-1")?.text).toBe("Second unsent body");
  });

  it("hands a newer message draft to the submitted session without duplicate submission reports deleting it", async () => {
    setupDomEnv();
    const pending = Promise.withResolvers<void>();
    const h = freshDraftHost(pending.promise);
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    typeDraft(editor, "Accepted first prompt");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.some(call => call.name === "conversation.submit")).toBe(true));
    typeDraft(editor, "Next unsent message");
    await act(async () => pending.resolve());
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
    await waitFor(() => expect(sessionComposerDraftBook(null, false).getRecord("chosen-session-1")?.kind).toBe("session"));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    const book = sessionComposerDraftBook(null, false);
    expect(editor.textContent).toBe("Next unsent message");
    expect(book.getNewChatsSnapshot()).toEqual([]);
    expect(book.get("chosen-session-1")?.text).toBe("Next unsent message");
    expect(book.getPresenceSnapshot().has("chosen-session-1")).toBe(true);
  });

  it("loads a restored image on demand and keeps its identity and bytes through language changes", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIWkAAAAASUVORK5CYII=";
    const draft = snapshotFromDoc({ nodes: [{ type: "text", value: "Image draft " }, { type: "chip", chip: {
      id: "stable-image", kind: "image", label: "图1", image: { type: "image", mimeType: "image/png", data },
    } }] });
    const book = sessionComposerDraftBook(null, false);
    book.set("image-draft", draft, { kind: "new-chat", workspaceId: h.workspaceId,
      preset: { model: { selector, roleId: null }, thinking: "high", approvalMode: "always-ask" }, noContextFiles: true });
    seedDraftWindow(h.workspaceId, "image-draft", "Image draft", true);
    await book.flush();
    const persistence = getDefaultDraftPersistence();
    const saved = (await persistence.listRecords())[0]!;
    await restartDrafts();
    const writes = vi.spyOn(persistence, "putRecord");
    await mountDraft(freshDraftHost());
    const recovered = sessionComposerDraftBook(null, false);
    await waitFor(() => expect(recovered.get("image-draft")?.images[0]?.data).toBe(data));
    const imageChip = activeEditor().querySelector<HTMLElement>(".cm-chip-image")!;
    expect(imageChip.querySelector(".cm-chip-clip")?.textContent).toBe("Img1");
    act(() => updateAppSettings({ language: "zh" }));
    await waitFor(() => expect(imageChip.querySelector(".cm-chip-clip")?.textContent).toBe("图1"));
    act(() => updateAppSettings({ language: "en" }));
    await waitFor(() => expect(imageChip.querySelector(".cm-chip-clip")?.textContent).toBe("Img1"));
    const restoredImage = recovered.get("image-draft")!.doc.nodes.find(node => node.type === "chip")!;
    expect(restoredImage.type === "chip" && restoredImage.chip.id).toBe("stable-image");
    expect(recovered.get("image-draft")?.images[0]?.data).toBe(data);
    expect(recovered.getRecord("image-draft")).toMatchObject({ noContextFiles: true, preset: { thinking: "high", approvalMode: "always-ask" } });
    expect(recovered.getRecord("image-draft")?.updatedAt).toBe(saved.updatedAt);
    expect(recovered.getRescueEntries()).toEqual([]);
    await recovered.flush();
    expect(writes).not.toHaveBeenCalled();
    expect(await persistence.readRecord(saved.storageKey)).toEqual(saved);
  });

  it("leaves timestamps, ordering and storage unchanged when mounting and viewing yesterday's draft", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    const persistence = getDefaultDraftPersistence();
    const records = [
      { key: "recent-draft", text: "Recent draft body", updatedAt: Date.parse("2026-12-10T00:00:00Z") },
      { key: "yesterday-draft", text: "Yesterday draft body", updatedAt: Date.parse("2026-12-09T00:00:00Z") },
    ].map(({ key, text, updatedAt }) => sanitizeForPersistence({ key, kind: "new-chat", targetId: null,
      workspaceId: h.workspaceId, snapshot: snapshotFromText(text), updatedAt }, () => "unused")!);
    for (const record of records) await persistence.putRecord(record);
    seedDraftWindow(h.workspaceId, records[0]!.key, records[0]!.titlePreview!);
    const writes = vi.spyOn(persistence, "putRecord");
    await mountDraft(h);
    await waitFor(() => expect(activeEditor().textContent).toBe("Recent draft body"));
    const book = sessionComposerDraftBook(null, false);
    const summaries = records.map(({ key, updatedAt }) => ({ key, updatedAt }));
    const currentSummaries = () => book.getNewChatsSnapshot().map(({ key, updatedAt }) => ({ key, updatedAt }));
    expect(currentSummaries()).toEqual(summaries);
    expect(book.getRescueEntries()).toEqual([]);
    await book.flush();
    expect(writes).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Yesterday draft body" }));
    await waitFor(() => expect(activeEditor().textContent).toBe("Yesterday draft body"));
    expect(currentSummaries()).toEqual(summaries);
    expect(book.getRescueEntries()).toEqual([]);
    await book.flush();
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(localStorage.getItem(DRAFT_RESCUE_KEY)).toBeNull();
    expect(writes).not.toHaveBeenCalled();
    for (const record of records) expect(await persistence.readRecord(record.storageKey)).toEqual(record);
  });

  it("restores session B without deleting its saved body when selected before metadata finishes", async () => {
    setupDomEnv();
    const h = lifecycleHost();
    const persistence = getDefaultDraftPersistence();
    const draft = sanitizeForPersistence({ key: "metadata-pending-draft", kind: "new-chat", targetId: null,
      workspaceId: h.workspaceId, snapshot: snapshotFromText("A restored draft"), updatedAt: 10 }, () => "unused")!;
    const session = sanitizeForPersistence({ key: h.entries[1]!.sessionId, kind: "session", targetId: null,
      workspaceId: h.workspaceId, snapshot: snapshotFromText("B saved unsent body"), updatedAt: 20 }, () => "unused")!;
    await persistence.putRecord(draft);
    await persistence.putRecord(session);
    seedDraftWindow(h.workspaceId, draft.key, draft.titlePreview!);
    const pending = Promise.withResolvers<readonly PersistedDraftRecord[]>();
    vi.spyOn(persistence, "listRecords").mockReturnValueOnce(pending.promise);
    const writes = vi.spyOn(persistence, "putRecord");
    try {
      await mountDraft(h);
      const book = sessionComposerDraftBook(null, false);
      expect(book.hydrated).toBe(false);
      const priorEditor = activeEditor();
      const priorDocumentId = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument;
      const row = await sidebarRow("Lifecycle B");
      fireEvent.click(row.querySelector("button")!);
      await waitFor(() => expect(document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument).not.toBe(priorDocumentId));
      expect(activeEditor()).toBe(priorEditor);
      expect(activeEditor().textContent).toBe("");
      expect(book.getRescueEntries()).toEqual([]);
      await act(async () => pending.resolve([draft, session]));
      await waitFor(() => expect(activeEditor().textContent).toBe("B saved unsent body"));
      expect(book.get(session.key)?.text).toBe("B saved unsent body");
      expect(book.getRecord(session.key)?.updatedAt).toBe(session.updatedAt);
      expect(book.getRescueEntries()).toEqual([]);
      await book.flush();
      expect(writes).not.toHaveBeenCalled();
      expect(await persistence.readRecord(session.storageKey)).toEqual(session);
    } finally {
      await act(async () => pending.resolve([draft, session]));
    }
  });

  it("opens the owner of a branch message in its own conversation context", async () => {
    setupDomEnv();
    vi.stubGlobal("CSS", { ...globalThis.CSS, escape: String });
    const h = lifecycleHost(false, [{ id: "session.tree.graph", grade: "stable", version: 1, evidence: "test" }]);
    const row = h.entries[0]!;
    const windows = new ConversationWorkspaceStore(localStorage, false, true);
    windows.open({ targetId: null, workspaceId: h.workspaceId, sessionId: row.sessionId, threadId: row.threadId, historyId: row.historyId }, "current", undefined, row.title);
    windows.flush();
    await mountDraft(h);
    fireEvent.keyDown(window, { code: "KeyB", altKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Open containing session" }));
    await waitFor(() => expect([...h.contexts.keys()]).toContainEqual({ workspaceId: h.workspaceId, sessionId: h.entries[1]!.sessionId }));
  });

  it("reopens a moved live conversation in its new project and keeps its unsent draft", async () => {
    setupDomEnv();
    const h = lifecycleHost();
    const row = h.entries[0]!;
    const destination = "moved-project" as WorkspaceId;
    const windows = new ConversationWorkspaceStore(localStorage, false, true);
    windows.open({ targetId: null, workspaceId: h.workspaceId, sessionId: row.sessionId, threadId: row.threadId, historyId: row.historyId }, "current", undefined, row.title);
    windows.flush();
    const editor = await mountDraft(h);
    typeDraft(editor, "Keep this draft");
    const book = sessionComposerDraftBook(null, false);
    await waitFor(() => expect(book.getRecord(row.sessionId)?.workspaceId).toBe(h.workspaceId));
    act(() => h.publishResident(row.sessionId, destination));
    await waitFor(() => expect([...h.contexts.keys()]).toContainEqual({ workspaceId: destination, sessionId: row.sessionId }));
    await waitFor(() => expect(activeEditor()?.textContent).toBe("Keep this draft"));
    expect(book.getRecord(row.sessionId)?.workspaceId).toBe(destination);
    act(() => window.dispatchEvent(new Event("pagehide")));
    const saved = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)!);
    expect(saved.documents.find((doc: { ref: ClientContextScope }) => doc.ref.sessionId === row.sessionId)?.ref.workspaceId).toBe(destination);
  });

  it("does not offer a delivered prompt again when reopening during the assistant turn", async () => {
    setupDomEnv();
    const h = lifecycleHost(false, [], "streaming");
    const row = h.entries[0]!;
    const windows = new ConversationWorkspaceStore(localStorage, false, true);
    windows.open({ targetId: null, workspaceId: h.workspaceId, sessionId: row.sessionId, threadId: row.threadId, historyId: row.historyId }, "current", undefined, row.title);
    windows.flush();
    const editor = await mountDraft(h);
    typeDraft(editor, "Delivered message");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(document.querySelector('[data-item-id="sent"]')).not.toBeNull(), { timeout: 5000 });
    typeDraft(editor, "Next draft");
    await restartDrafts();
    const restored = await mountDraft(lifecycleHost());
    await waitFor(() => expect(restored.textContent).toBe("Next draft"));
    expect(screen.queryByText("Previous message unconfirmed")).toBeNull();
  });

  it("keeps an unconfirmed send and the next draft across reopening the conversation", async () => {
    setupDomEnv();
    const pending = Promise.withResolvers<void>();
    const h = lifecycleHost(false, [], pending.promise);
    const row = h.entries[0]!;
    const windows = new ConversationWorkspaceStore(localStorage, false, true);
    windows.open({ targetId: null, workspaceId: h.workspaceId, sessionId: row.sessionId, threadId: row.threadId, historyId: row.historyId }, "current", undefined, row.title);
    windows.flush();
    const editor = await mountDraft(h);
    typeDraft(editor, "First message");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.commands.filter(call => call.name === "conversation.submit")).toHaveLength(1));
    typeDraft(editor, "Second message");
    await act(async () => pending.reject({ code: "OUTCOME_UNKNOWN", message: "Runtime disconnected" }));
    await screen.findAllByText("Runtime disconnected");
    expect(editor.textContent).toBe("Second message");
    await sessionComposerDraftBook(null, false).flush();
    await restartDrafts();
    const reopened = lifecycleHost();
    const restored = await mountDraft(reopened);
    await waitFor(() => expect(restored.textContent).toBe("Second message"));
    fireEvent.click(await screen.findByRole("button", { name: "Message recovery 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Append to draft" }));
    await waitFor(() => expect(restored.textContent).toContain("First message"));
    expect(restored.textContent).toContain("Second message");
    expect(reopened.commands.some(call => call.name === "conversation.submit")).toBe(false);
  });

  it("waits for restored image bytes before sending Ctrl+Enter follow-up", async () => {
    setupDomEnv();
    const h = lifecycleHost(false, [{ id: "core.followUp", grade: "stable", version: 1, evidence: "test" }]);
    const persistence = getDefaultDraftPersistence();
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIWkAAAAASUVORK5CYII=";
    const blob: PersistedDraftBlob = { blobId: "delayed-follow-up-image", mimeType: "image/png", bytes: data.length, data };
    const snapshot = snapshotFromDoc({ nodes: [{ type: "text", value: "Image follow-up " }, { type: "chip", chip: {
      id: "follow-up-image", kind: "image", label: "图1", image: { type: "image", mimeType: blob.mimeType, data: blob.data },
    } }] });
    const record = sanitizeForPersistence({ key: h.entries[0]!.sessionId, kind: "session", targetId: null,
      workspaceId: h.workspaceId, snapshot, updatedAt: 10 }, () => blob.blobId)!;
    await persistence.putBlob(blob);
    await persistence.putRecord(record);
    const windows = new ConversationWorkspaceStore(localStorage, false, true);
    windows.open({ targetId: null, workspaceId: h.workspaceId, sessionId: h.entries[0]!.sessionId,
      threadId: h.entries[0]!.threadId, historyId: h.entries[0]!.historyId }, "current", undefined, "Lifecycle A");
    windows.flush();
    const pending = Promise.withResolvers<PersistedDraftBlob | undefined>();
    const reads = vi.spyOn(persistence, "readBlob").mockReturnValueOnce(pending.promise);
    try {
      const editor = await mountDraft(h);
      await waitFor(() => expect(reads).toHaveBeenCalledWith(blob.blobId));
      await waitFor(() => expect(editor.querySelector(".cm-chip-image")).not.toBeNull());
      const book = sessionComposerDraftBook(null, false);
      expect(book.get(record.key)?.images[0]?.data).toBe("");
      await act(async () => { fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true }); });
      expect(h.commands.some(command => command.name === "core.followUp")).toBe(false);
      expect(editor.querySelector(".cm-chip-image")).not.toBeNull();
      await act(async () => pending.resolve(blob));
      await waitFor(() => expect(h.commands.filter(command => command.name === "core.followUp")).toHaveLength(1));
      const sent = h.commands.find(command => command.name === "core.followUp")!;
      expect(sent.input.images).toEqual([{ type: "image", mimeType: blob.mimeType, data: blob.data }]);
      expect(sent.input.text).toContain("Image follow-up");
    } finally {
      await act(async () => pending.resolve(blob));
      cleanup();
      for (const client of clients.splice(0)) await client.close();
      await sessionComposerDraftBook(null, false).flush();
    }
  });

  it.each(["none", "body", "preset"] as const)("preserves a restored window while metadata is delayed and respects edits to %s", async edit => {
    const userEdited = edit === "body";
    setupDomEnv();
    const h = freshDraftHost();
    const record = sanitizeForPersistence({ key: "delayed-draft", kind: "new-chat", targetId: null, workspaceId: h.workspaceId,
      snapshot: snapshotFromText("Original restored body"), titlePreview: "Restored heading", preset: { thinking: "high", approvalMode: "always-ask" }, noContextFiles: true, updatedAt: 10 }, () => "unused")!;
    const persistence = getDefaultDraftPersistence();
    await persistence.putRecord(record);
    seedDraftWindow(h.workspaceId, record.key, "Restored heading", true);
    const pending = Promise.withResolvers<readonly PersistedDraftRecord[]>();
    vi.spyOn(persistence, "listRecords").mockReturnValueOnce(pending.promise);
    const writes = vi.spyOn(persistence, "putRecord");
    try {
      const editor = await mountDraft(h);
      expect(sessionComposerDraftBook(null, false).hydrated).toBe(false);
      expect(editor.textContent).toBe("");
      act(() => window.dispatchEvent(new Event("pagehide")));
      const saved = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)!) as { documents: { ref: { draftId?: string; noContextFiles?: boolean }; title: string }[] };
      expect(saved.documents.find(doc => doc.ref.draftId === record.key)).toMatchObject({ title: "Restored heading", ref: { noContextFiles: true } });
      if (userEdited) typeDraft(editor, "New body while loading");
      if (edit === "preset") await chooseDraftModel();
      await act(async () => pending.resolve([record]));
      await waitFor(() => expect(editor.textContent).toBe(userEdited ? "New body while loading" : "Original restored body"));
      const book = sessionComposerDraftBook(null, false);
      expect(book.get(record.key)?.text).toBe(userEdited ? "New body while loading" : "Original restored body");
      const preset = { ...record.preset, ...(edit === "preset" ? { model: { selector, roleId: null } } : {}) };
      if (!userEdited) expect(book.getRecord(record.key)?.preset).toEqual(preset);
      await book.flush();
      const stored = await persistence.readRecord(record.storageKey);
      expect(stored?.text).toBe(userEdited ? "New body while loading" : "Original restored body");
      if (!userEdited) expect(stored?.preset).toEqual(preset);
      if (edit === "none") {
        expect(writes).not.toHaveBeenCalled();
        expect(stored).toEqual(record);
        expect(book.getRescueEntries()).toEqual([]);
      } else expect(writes).toHaveBeenCalled();
    } finally {
      await act(async () => pending.resolve([record]));
    }
  });

  it("coalesces MDI document titles and Canvas publication without continuing-key renders or layout reads", async () => {
    setupDomEnv();
    const h = freshDraftHost();
    seedDraftWindow(h.workspaceId, "initial", "New conversation");
    const editor = await mountDraft(h);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
    let rects = 0, styles = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => { rects++; return new DOMRect(0, 0, 640, 760); });
    const readStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => { styles++; return readStyle(element, pseudo); });
    typeDraft(editor, "a");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    for (const text of ["ab", "abc", "abcd"]) {
      renderProbe.shell = renderProbe.canvas = rects = styles = 0;
      typeDraft(editor, text);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(renderProbe.shell).toBe(0); expect(renderProbe.canvas).toBe(0);
      expect(rects).toBe(0); expect(styles).toBe(0);
    }
    renderProbe.canvas = 0;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
    expect(renderProbe.canvas).toBe(1);
    act(() => window.dispatchEvent(new Event("pagehide")));
    const draftId = sessionComposerDraftBook(null, false).getNewChatsSnapshot()[0]!.key;
    const saved = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)!) as { documents: { ref: { draftId?: string }; title: string }[] };
    expect(saved.documents.find(document => document.ref.draftId === draftId)?.title).toBe("abcd");
  });
});

describe("Composer drafts follow session and project lifecycle", () => {
  it("preserves a session draft through archive and restores the icon after unarchive", async () => {
    setupDomEnv();
    act(() => updateAppSettings({ confirmBeforeArchive: false }));
    const h = lifecycleHost();
    const book = sessionComposerDraftBook(null, false);
    book.set(h.entries[0]!.sessionId, snapshotFromText("Archived draft survives"), { workspaceId: h.workspaceId });
    await mountDraft(h);
    const row = await sidebarRow("Lifecycle A");
    expect(book.get(h.entries[0]!.sessionId)?.text).toBe("Archived draft survives");
    expect(within(row).getByRole("img", { name: "Unsent draft" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: /^Archive session$/i }));
    await waitFor(() => expect(h.commands.some(command => command.name === "session.archive")).toBe(true));
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(book.get(h.entries[0]!.sessionId)?.text).toBe("Archived draft survives");
    await openHistoryPage(true);
    fireEvent.click(await screen.findByRole("button", { name: "Unarchive Session" }));
    await waitFor(() => expect(h.commands.some(command => command.name === "session.unarchive")).toBe(true));
    fireEvent.click(document.querySelector<HTMLButtonElement>('.app-rail-btn[data-route="workbench"]')!);
    const restored = await sidebarRow("Lifecycle A");
    expect(within(restored).getByRole("img", { name: "Unsent draft" })).toBeTruthy();
    expect(book.get(h.entries[0]!.sessionId)?.text).toBe("Archived draft survives");
  }, 15_000);

  it.each(["sidebar", "history"] as const)("deletes a session draft from the %s action while preserving other sessions", async source => {
    setupDomEnv();
    const h = lifecycleHost(), book = sessionComposerDraftBook(null, false);
    book.set(h.entries[0]!.sessionId, snapshotFromText("Remove this draft"), { workspaceId: h.workspaceId });
    book.set(h.entries[1]!.sessionId, snapshotFromText("Keep this draft"), { workspaceId: h.workspaceId });
    await mountDraft(h);
    if (source === "sidebar") fireEvent.contextMenu(await sidebarRow("Lifecycle A"));
    else {
      await openHistoryPage();
      const row = await waitFor(() => {
        const row = [...document.querySelectorAll<HTMLElement>(".hist-row")].find(row => row.querySelector(".h-title")?.textContent?.includes("Lifecycle A"));
        expect(row).toBeTruthy(); return row!;
      });
      fireEvent.click(within(row).getByRole("button", { name: /More actions/i }));
    }
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete Session" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Session Confirmation" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Session" }));
    await waitFor(() => expect(book.get(h.entries[0]!.sessionId)).toBeUndefined());
    expect(book.get(h.entries[1]!.sessionId)?.text).toBe("Keep this draft");
    await book.flush();
    expect((await getDefaultDraftPersistence().listRecords()).some(record => record.key === h.entries[0]!.sessionId)).toBe(false);
  });

  it("clears all selected archived-session drafts through the shared deletion hook", async () => {
    setupDomEnv();
    const h = lifecycleHost(true), book = sessionComposerDraftBook(null, false);
    for (const entry of h.entries) book.set(entry.sessionId, snapshotFromText(`Draft for ${entry.title}`), { workspaceId: h.workspaceId });
    book.set("outside-session", snapshotFromText("Outside draft"), { workspaceId: "outside-project" });
    await mountDraft(h);
    await openHistoryPage(true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all shown" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete selected" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete archived sessions" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete selected" }));
    await waitFor(() => expect(h.commands.filter(command => command.name === "session.deleteArchived")).toHaveLength(2));
    await waitFor(() => expect(h.entries.every(entry => book.get(entry.sessionId) === undefined)).toBe(true));
    expect(book.get("outside-session")?.text).toBe("Outside draft");
  });

  it.each([false, true])("removes project new drafts and only cascades session drafts when deleteSessions=%s", async deleteSessions => {
    setupDomEnv();
    const h = lifecycleHost(), book = sessionComposerDraftBook(null, false);
    book.set("project-new", snapshotFromText("Unsent project draft"), { kind: "new-chat", workspaceId: h.workspaceId });
    book.set(h.entries[0]!.sessionId, snapshotFromText("Saved session draft"), { workspaceId: h.workspaceId });
    book.set("outside-new", snapshotFromText("Outside project draft"), { kind: "new-chat", workspaceId: "outside-project" });
    await mountDraft(h);
    const project = await within(document.querySelector<HTMLElement>("#sidebar")!).findByRole("button", { name: "Lifecycle project" });
    fireEvent.contextMenu(project.closest(".project-head-row")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove project" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove project" });
    if (deleteSessions) fireEvent.click(within(dialog).getByRole("radio", { name: "Permanently delete sessions" }));
    fireEvent.click(within(dialog).getByRole("button", { name: deleteSessions ? "Remove project and delete sessions" : "Remove project" }));
    await waitFor(() => expect(book.get("project-new")).toBeUndefined());
    expect(book.get(h.entries[0]!.sessionId)?.text).toBe(deleteSessions ? undefined : "Saved session draft");
    expect(book.get("outside-new")?.text).toBe("Outside project draft");
    expect(h.commands.find(command => command.name === "workspace.remove")?.input).toEqual({ workspaceId: h.workspaceId, ...(deleteSessions ? { deleteSessions: true } : {}) });
  });
});
