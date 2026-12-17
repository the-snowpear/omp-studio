import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientEvent, ClientTransport } from "@omp-studio/client-contract";
import { App } from "./App";
import { __resetComposerDraftBooksForTests } from "./composer/draftStore";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { setModelConfigDirty } from "./models/modelConfigState";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

/**
 * P0-5 keystroke budget.
 *
 * One character used to cost two re-renders of AppShell (~7k lines, 58 states)
 * and two of WorkbenchCanvas, plus a forced layout read: `ChipComposer.emit()`
 * published a brand-new draft snapshot into `setDraft` (WorkbenchCanvas) and
 * `setComposerDraftsBySession` (AppShell), whose comparison could never report
 * "unchanged" because the snapshot object is new every keystroke.
 *
 * The two counters below are render probes: AppShell renders `RuntimeLossBanner`
 * unconditionally, WorkbenchCanvas renders `DictationControl` unconditionally, and
 * neither is memoized — so a counter tick == a shell/canvas render. Revealing
 * the provisional sidebar row on the first non-empty draft is a state boundary;
 * continuing characters must remain out of both surfaces.
 */
const probe = vi.hoisted(() => ({ shell: 0, canvas: 0, rect: 0, style: 0 }));

vi.mock("./RuntimeLossBanner", () => ({
  RuntimeLossBanner: () => {
    probe.shell += 1;
    return null;
  },
}));
vi.mock("./composer/DictationControl", () => ({
  DictationControl: () => {
    probe.canvas += 1;
    return null;
  },
}));

const clients: StudioClientImpl[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) await client.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setModelConfigDirty(false);
  localStorage.clear();
  __resetComposerDraftBooksForTests();
  __resetAppSettingsForTests(null);
});
beforeEach(() => {
  probe.shell = 0;
  probe.canvas = 0;
  probe.rect = 0;
  probe.style = 0;
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    probe.rect += 1;
    return rect.call(this);
  });
  const measure = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element, pseudo?: string | null) => {
    probe.style += 1;
    return measure(element, pseudo ?? undefined);
  });
});

async function mount(onSubmit?: (input: unknown) => void) {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", rememberLayout: false, restoreLastSession: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const initial = structuredClone(contractFixtures.bootstrap);
  const workspaceId = initial.residents!.residents[0]!.workspaceId;
  const listeners = new Set<(event: ClientEvent) => void>();
  let cursor = 0;
  const snapshot = initial.snapshot!;
  const transport = {
    bootstrap: async () => ({ ...initial, ...(onSubmit && { conversationSubmit: true, selected: { ...initial.selected, workspaceId } }), cursor: "0", residents: { ...initial.residents, activeSessionId: snapshot.sessionId, residents: [] } }),
    query: async (request: { queryName: string }) => structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]),
    command: async (request: { commandName: string; requestId: string; input: unknown }) => {
      if (request.commandName === "conversation.submit") onSubmit?.(request.input);
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
    },
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    close: async () => {},
  } as unknown as ClientTransport;
  const client = new StudioClientImpl(transport);
  clients.push(client);
  render(<App client={client} />);
  await waitFor(() => expect(document.querySelector("#workbench")).not.toBeNull());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  return document.querySelector<HTMLElement>("#composerInput")!;
}

/** One character: DOM text changes, then React's input event. */
async function type(editor: HTMLElement, text: string) {
  editor.textContent = text;
  probe.shell = 0;
  probe.canvas = 0;
  probe.rect = 0;
  probe.style = 0;
  await act(async () => { fireEvent.input(editor); });
  return { ...probe };
}

/** Let the frame that follows a keystroke run (dock layers measure on it). */
async function nextFrame() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

it("keeps continuing keystrokes out of AppShell and out of the layout engine", async () => {
  const editor = await mount();
  // A first draft also reveals its provisional sidebar row: one shell render
  // is the intended empty → content boundary, not per-character hot-path work.
  // The send button flips in the same boundary publication.
  await type(editor, "a");
  await nextFrame();
  expect(probe.shell, "AppShell renders on the first draft boundary").toBe(1);
  expect(probe.canvas, "WorkbenchCanvas renders on the first character").toBe(1);

  for (const [index, text] of ["ab", "abc", "abcd"].entries()) {
    await type(editor, text);
    await nextFrame();
    expect(probe.shell, `AppShell renders on keystroke ${index + 2}`).toBe(0);
    expect(probe.canvas, `WorkbenchCanvas renders on keystroke ${index + 2}`).toBe(0);
    // No forced layout: neither the collision collapse nor a capsule re-measure
    // may run because a character landed.
    expect(probe.rect, `getBoundingClientRect calls on keystroke ${index + 2}`).toBe(0);
    expect(probe.style, `getComputedStyle calls on keystroke ${index + 2}`).toBe(0);
  }
});

it("publishes the deferred draft once the typing pauses", async () => {
  const editor = await mount();
  await type(editor, "a");
  const keystroke = await type(editor, "ab");
  expect(keystroke.canvas).toBe(0);
  // The render-visible draft (title preview, slash state, skills) still has to
  // catch up: it is coalesced, not dropped.
  probe.canvas = 0;
  probe.shell = 0;
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
  expect(probe.canvas).toBe(1);
});

it("keeps draft books across execution-target remounts", async () => {
  const initial = structuredClone(contractFixtures.bootstrap);
  vi.stubGlobal("ompStudioRemote", {
    list: async () => ({ profiles: [{ id: "remote", name: "Test", host: "test" }], statuses: [{ id: "remote", state: "connected" }] }),
    onChanged: () => () => {}, onEvent: () => () => {}, select: async () => {},
    bootstrap: async () => ({ ...initial, snapshot: null, selected: { ...initial.selected, workspaceId: "ws-default", sessionId: null }, residents: { ...initial.residents, activeSessionId: null, residents: [] } }),
    query: async (_id: string, request: { queryName: string }) => structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]),
  });
  let editor = await mount();
  const startDraft = async () => {
    fireEvent.click(document.querySelector<HTMLButtonElement>(".new-convo-btn")!);
    await waitFor(() => expect(document.querySelector(".execution-picker > button")).not.toBeNull());
    editor = document.querySelector<HTMLElement>("#composerInput")!;
  };
  await startDraft();
  await type(editor, "local draft");
  const choose = async (name: string) => {
    fireEvent.click(document.querySelector<HTMLButtonElement>(".execution-picker > button")!);
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>(".execution-menu-row")).find(button => button.textContent?.startsWith(name));
    expect(item).toBeTruthy();
    fireEvent.click(item!);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    editor = document.querySelector<HTMLElement>("#composerInput")!;
  };
  await choose("Test");
  await startDraft();
  await type(editor, "remote draft");
  await choose("This computer");
  expect(editor.textContent).toBe("local draft");
});

it("keeps the sent text intact while the draft publish is still pending", async () => {
  const submit = vi.fn();
  const editor = await mount(submit);
  await type(editor, "a");
  await type(editor, "hello");
  // Enter reads the live editor snapshot, never the debounced view.
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.objectContaining({ text: "hello" }) })));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(editor.textContent).toBe("");
});
