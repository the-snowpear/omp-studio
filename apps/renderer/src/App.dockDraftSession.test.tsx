import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientContextScope, ClientEvent, ClientTransport, SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { App } from "./App";
import { DockStore } from "./dock/store";
import { locatePanel } from "./dock/model";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "./onboarding/onboardingState";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

const clients: StudioClientImpl[] = [];
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  for (const client of clients.splice(0)) await client.close();
  localStorage.clear();
  sessionStorage.clear();
  __resetAppSettingsForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects); else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (rangeBounds) Object.defineProperty(Range.prototype, "getBoundingClientRect", rangeBounds); else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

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
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
}

describe("AppShell draft adoption and formal session switching", () => {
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
    await waitFor(() => expect(screen.getByText("Formal B")).toBeTruthy());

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
    await waitFor(() => expect(screen.getByText("Existing thread")).toBeTruthy());

    // Type an unsent draft in the initial draft document.
    const editor = document.querySelector<HTMLElement>("#composerInput")!;
    editor.focus();
    editor.textContent = "Unsent draft note";
    fireEvent.input(editor);

    // Wait for the provisional row to appear in the sidebar.
    const findSidebarProvisionalRow = () => Array.from(document.querySelectorAll<HTMLElement>("#sidebar .thread-row")).find(row => row.textContent?.includes("Unsent draft note"));
    await waitFor(() => expect(findSidebarProvisionalRow()).toBeTruthy());

    // Switch away to the existing formal thread.
    fireEvent.click(screen.getByText("Existing thread"));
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
