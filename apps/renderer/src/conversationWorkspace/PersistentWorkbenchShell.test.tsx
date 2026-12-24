import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { contractFixtures } from "@omp-studio/testkit";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { __resetBackgroundSettingsForTests, DEFAULT_BACKGROUND_SETTINGS } from "../background/backgroundSettings";
import { closeConversationTestClients, host, mount, selector } from "../test/conversationHost";
import { ConversationWorkspaceStore } from "./store";
import { useConversationView } from "./Context";
import { useTerminalStore, type TerminalSessions } from "../terminalSessions";
import { collectRendererResources } from "../rendererResources";
import * as usagePolling from "../usage/usagePolling";

let terminalOwner: { store: TerminalSessions; documentId: string } | undefined;

vi.mock("../HomePage", () => ({ HomePage: () => null }));
vi.mock("../SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));
vi.mock("../preview/mode", async original => ({
  ...await original<typeof import("../preview/mode")>(),
  PREVIEW_MODE_SWITCH_ENABLED: true,
}));
vi.mock("../WorkbenchHealth", async original => {
  const { WorkbenchHealth } = await original<typeof import("../WorkbenchHealth")>();
  return { WorkbenchHealth: () => {
    const store = useTerminalStore();
    const view = useConversationView();
    if (view?.active) terminalOwner = { store, documentId: view.document.id };
    return <WorkbenchHealth />;
  } };
});
vi.setConfig({ testTimeout: 15_000 });

afterEach(async () => {
  cleanup();
  await closeConversationTestClients();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  __resetBackgroundSettingsForTests(null);
  terminalOwner = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const shellSelectors = ["#sidebar", "#projectList", "#sbResizer", ".app-rail", ".app-titlebar", ".cw-shared-background", ".identity-ghost"];
const coldCommands = new Set(["session.create", "session.model.set", "session.thinking.set", "permissions.mode.set", "runtime.ensure"]);
function shellNodes() {
  return shellSelectors.map(selector => {
    const node = document.querySelector(selector);
    expect(node, selector).not.toBeNull();
    return node!;
  });
}
function expectSameShell(before: Element[]) {
  shellNodes().forEach((node, index) => expect(node, shellSelectors[index]).toBe(before[index]));
  for (const selector of shellSelectors) expect(document.querySelectorAll(selector), selector).toHaveLength(1);
}
const mainDocument = () => document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")!;
const editorOf = () => mainDocument().querySelector<HTMLElement>('[contenteditable="true"]')!;
function typeDraft(text: string) {
  const editor = editorOf();
  editor.focus();
  editor.textContent = text;
  fireEvent.input(editor);
  const caret = document.createRange();
  caret.selectNodeContents(editor); caret.collapse(false);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(caret);
  return editor;
}

it.each([false, true])("keeps an unavailable explicit recipient instead of sending to the main conversation (follow-up=%s)", async ctrlKey => {
  const h = host();
  await mount(h.client);
  const text = "agent://removed-reviewer Review this private draft";
  const editor = typeDraft(text);
  fireEvent.keyDown(editor, { key: "Enter", ctrlKey });
  await screen.findByText("The recipient is unavailable. Refresh or remove the recipient.");
  expect(editor.textContent).toBe(text);
  expect(h.calls.some(call => ["core.prompt", "core.followUp", "core.steer", "agent.send"].includes(call.name))).toBe(false);
  expect(screen.getByText("Recipient unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove recipient · Esc" }));
  await waitFor(() => expect(editor.textContent).toBe("Review this private draft"));
});
function seedHistory(h: ReturnType<typeof host>) {
  const fixture = contractFixtures.queryResponses["history.list"];
  if (!fixture.ok) throw new Error("history fixture");
  const entry = { ...fixture.result.entries[0]!, sessionId: "history-session" as never, threadId: "history-thread" as never, historyId: "history-entry" as never, title: "Persistent history" };
  h.setHistory({ entries: [entry], total: 1 });
  h.setWorkspaces({ activeWorkspaceId: h.workspaceId, workspaces: [{ workspaceId: h.workspaceId, name: "Persistent project", lastOpenedAt: new Date().toISOString(), active: true }] });
  return entry;
}
async function choosePreset() {
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  const more = await screen.findByRole("button", { name: "More Models" });
  fireEvent.mouseEnter(more); fireEvent.click(more);
  fireEvent.click(await screen.findByRole("option", { name: /Chosen model/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Reasoning Effort" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Reasoning Effort" }));
  const slider = await screen.findByRole("slider", { name: "Reasoning Effort" });
  fireEvent.click(screen.getByRole("button", { name: "High" }));
  await waitFor(() => expect(slider.getAttribute("aria-valuetext")).toBe("High"));
  fireEvent.keyDown(slider, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: /Permission Mode/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Review/ }));
}

it("keeps shell DOM in place when an existing conversation becomes an immediately usable draft", async () => {
  const h = host();
  const entry = seedHistory(h);
  const workspace = new ConversationWorkspaceStore(localStorage);
  workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: entry.sessionId, threadId: entry.threadId, historyId: entry.historyId });
  workspace.flush();
  await mount(h.client);
  await waitFor(() => expect(document.querySelector(".ce-row-title")?.textContent).toBe(entry.title));
  const before = shellNodes(), previous = mainDocument(), previousEditor = editorOf();
  const previousDocumentId = previous.dataset.conversationDocument;
  fireEvent.click(document.querySelector(".new-convo-btn")!);
  expect(mainDocument()).toBe(previous);
  expect(editorOf()).toBe(previousEditor);
  await waitFor(() => expect(mainDocument().dataset.conversationDocument).not.toBe(previousDocumentId));
  expectSameShell(before);
  expect(document.querySelector(".ce-row-title")?.textContent).toBe(entry.title);
  const model = screen.getByRole("button", { name: "Select Model" });
  expect(model.hasAttribute("disabled")).toBe(false);
  const editor = editorOf(); editor.focus();
  expect(document.activeElement).toBe(editor);
  expect(editor.closest("[inert]")).toBeNull();
  for (const region of ["title", "navigation", "sidebar", "background"]) {
    expect(document.querySelector<HTMLElement>(`.cw-shared-${region}`)?.dataset.conversationOwner).toBe(mainDocument().dataset.conversationDocument);
  }
  await waitFor(() => expect(model.getAttribute("aria-description")).not.toBe("—"));
  expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);
});

it("stages every preset without starting a process, preserves language and image identity, then sends once", async () => {
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const before = shellNodes(), body = mainDocument();
  const editor = typeDraft("draft text with image ");
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN0cAAAAASUVORK5CYII=";
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  const image = new File([bytes], "draft.png", { type: "image/png" });
  Object.defineProperty(image, "arrayBuffer", { value: async () => bytes.buffer });
  fireEvent.paste(editor, { clipboardData: { files: [image], getData: () => "" } });
  const chip = await waitFor(() => {
    const chip = editor.querySelector<HTMLElement>(".cm-chip-image[data-chip]");
    expect(chip).not.toBeNull();
    return chip!;
  });
  const imageId = JSON.parse(chip.dataset.chip!).id;
  expect(imageId).toBeTruthy();
  await choosePreset();
  expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);
  for (const language of ["zh", "en", "zh"] as const) {
    act(() => updateAppSettings({ language }));
    expect(mainDocument()).toBe(body);
    expect(editorOf()).toBe(editor);
    expect(editor.textContent).toContain("draft text with image");
    expect(JSON.parse(chip.dataset.chip!).id).toBe(imageId);
    expect(editor.querySelector(".cm-chip-image")).toBe(chip);
    expect(JSON.parse(chip.dataset.chip!).label).toBe(language === "zh" ? "图1" : "Img1");
    expect(chip.querySelector(".cm-chip-label")?.textContent).toContain(language === "zh" ? "图1" : "Img1");
    expect(screen.getByRole("button", { name: language === "zh" ? "选择模型" : "Select Model" }).getAttribute("aria-description")).toBe("Chosen model");
    expect(screen.getByRole("button", { name: language === "zh" ? "思考强度" : "Reasoning Effort" }).getAttribute("aria-description")).toBe("High");
    expect(screen.getByRole("button", { name: language === "zh" ? "权限模式：Review" : "Permission Mode: Review" })).toBeTruthy();
    expectSameShell(before);
    expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);
  }
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
  const { create, preferences, prompt } = h.calls.find(call => call.name === "conversation.submit")!.input;
  expect(create.approvalMode).toBe("always-ask");
  expect(preferences).toMatchObject({ model: selector, thinking: "high", manual: true });
  expect(prompt.text).toContain("draft text with image");
  expect(prompt.images).toEqual([{ type: "image", mimeType: "image/png", data }]);
  expectSameShell(before);
  await waitFor(() => expect(document.querySelector(".send-btn.abort")).toBeNull());
});

it("reuses the same empty draft from another route and focuses it without creating a session", async () => {
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const body = mainDocument(), before = shellNodes();
  fireEvent.click(document.querySelector('.app-rail [data-route="home"]')!);
  await waitFor(() => expect(document.querySelector('.app-rail [data-route="home"][aria-current="page"]')).not.toBeNull());
  fireEvent.keyDown(window, { key: "o", code: "KeyO", ctrlKey: true, shiftKey: true });
  await waitFor(() => expect(document.activeElement).toBe(editorOf()));
  for (let count = 0; count < 3; count++) {
    fireEvent.click(document.querySelector(".new-convo-btn")!);
    expect(mainDocument()).toBe(body);
    expectSameShell(before);
    await waitFor(() => expect(document.activeElement).toBe(editorOf()));
  }
  expect(document.querySelector('.app-rail [data-route="workbench"]')?.getAttribute("aria-current")).toBe("page");
  expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);
});

it.each([true, false])("keeps the preview shell persistent and fixture reads isolated (marks=%s)", async marks => {
  const h = host();
  seedHistory(h);
  await mount(h.client, { preview: true, marks });
  const before = shellNodes();
  expect(document.querySelector("#projectList")?.textContent).not.toContain("Persistent project");
  expect(document.querySelectorAll("#projectList .thread").length).toBeGreaterThan(0);
  fireEvent.click(document.querySelector(".new-convo-btn")!);
  expectSameShell(before);
  await waitFor(() => expect(document.querySelectorAll(".ce-row").length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).not.toBe("—"));
  if (!marks) expect(document.querySelectorAll(".demo-mark, .preview-mark")).toHaveLength(0);
  expect(h.calls).toEqual([]);
});

it("releases each directory clock when parking a workspace and the final clock on unmount", async () => {
  const h = host();
  seedHistory(h);
  // The independent usage card polls at the same interval in preview.
  vi.spyOn(usagePolling, "startUsagePolling").mockImplementation(() => () => {});
  const timers = vi.spyOn(globalThis, "setInterval");
  const cleared = vi.spyOn(globalThis, "clearInterval");
  const activeClocks = () => timers.mock.results.filter((result, index) => timers.mock.calls[index]?.[1] === 30_000
    && result.type === "return" && !cleared.mock.calls.some(([handle]) => handle === result.value));
  await mount(h.client);
  expect(activeClocks()).toHaveLength(1);
  for (const preview of [true, false, true, false]) {
    fireEvent.click(document.querySelector(".preview-switch")!);
    await waitFor(() => expect(document.documentElement.dataset.preview).toBe(preview ? "on" : "off"));
    await waitFor(() => expect(document.querySelector("#projectList")?.textContent).toContain(preview ? "omp-web" : "Persistent history"));
    expect(collectRendererResources()["stores.directoryProjects"]).toBe(preview ? 7 : 1);
    expect(activeClocks()).toHaveLength(1);
  }
  cleanup();
  expect(collectRendererResources()["stores.directoryProjects"]).toBeUndefined();
  expect(activeClocks()).toHaveLength(0);
});

it("allows explicitly staging Full Access (yolo) on a cold draft before first prompt", async () => {
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const editor = typeDraft("run in full access");
  fireEvent.click(screen.getByRole("button", { name: /Permission Mode/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Full Access/ }));
  expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);

  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input.create).toMatchObject({ approvalMode: "yolo" }));
});

it("pauses after a failed preset without applying settings to another session", async () => {
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const editor = typeDraft("keep my draft on error");
  await choosePreset();
  h.failNextCommand("conversation.submit");
  fireEvent.keyDown(editor, { key: "Enter" });
  await screen.findAllByText(/Could not apply preference/);
  expect(h.calls.filter(call => coldCommands.has(call.name))).toEqual([]);
  expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
});

it("continues a pending first send without replacing the selected draft after switching conversations", async () => {
  const creating = Promise.withResolvers<void>();
  const h = host(creating.promise);
  const entry = seedHistory(h);
  await mount(h.client);
  const editor = typeDraft("first send waiting for its own session");
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
  fireEvent.click([...document.querySelectorAll<HTMLElement>("#projectList .thread")].find(row => row.textContent?.includes(entry.title))!);
  await waitFor(() => expect(document.querySelector(".ce-row-title")?.textContent).toBe(entry.title));
  expect(editorOf()).toBe(editor);
  const selectedDocument = mainDocument().dataset.conversationDocument;
  typeDraft("draft belonging to the selected conversation");
  await act(async () => { creating.resolve(); });
  expect(mainDocument().dataset.conversationDocument).toBe(selectedDocument);
  expect(editor.textContent).toBe("draft belonging to the selected conversation");
  expect(h.calls.some(call => ["core.prompt", "core.followUp", "core.steer"].includes(call.name))).toBe(false);
  expect(screen.queryByText("Conversation owner released")).toBeNull();
});

it("keeps the real editor and draft mounted through a preview round trip", async () => {
  const create = vi.fn(async () => ({ id: "terminal-original", name: "Shell", cwd: "fixture" }));
  const dispose = vi.fn(async () => {});
  vi.stubGlobal("ompStudioTerminal", { create, dispose, onData: () => () => {}, onExit: () => () => {} });
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const editor = typeDraft("keep the original draft");
  const { store, documentId } = terminalOwner!;
  await act(async () => { await store.create(null, h.workspaceId, undefined, documentId); });

  fireEvent.click(screen.getByRole("button", { name: "Enter preview mode" }));
  await screen.findByRole("button", { name: "Exit preview mode" });
  expect(editorOf()).not.toBe(editor);
  await act(async () => {});
  expect(store.snapshot().sessions.some(session => session.id === "terminal-original")).toBe(true);
  expect(dispose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Exit preview mode" }));
  await screen.findByRole("button", { name: "Enter preview mode" });
  expect(editorOf()).toBe(editor);
  expect(editor.textContent).toContain("keep the original draft");
  expect(dispose).not.toHaveBeenCalled();
});

it("prunes a discarded draft document even when it owns a floating tool window", () => {
  const store = new ConversationWorkspaceStore(null);
  const viewId = store.open({ targetId: null, workspaceId: "ws-draft", draftId: "draft-1" });
  const documentId = store.documentFor(viewId)!.id;
  store.manager.register({
    id: "tools-draft-1",
    content: { kind: "tools", documentId, groupId: "float-1" },
    title: "Explorer",
    placement: "float",
    pin: "none",
    minimum: { width: 240, height: 200 },
    rect: { x: 40, y: 40, width: 320, height: 280 },
    minimized: false,
    maximized: false,
  });
  expect(store.mountedDocuments().some(doc => doc.id === documentId)).toBe(true);
  store.discardDraft(documentId);
  expect(store.mountedDocuments().some(doc => doc.id === documentId)).toBe(false);
  expect(store.getSnapshot().documents.some(doc => doc.id === documentId)).toBe(false);
});

it.each(["app", "workbench"] as const)("keeps the backdrop layer synchronized across persistent shell routes (scope=%s)", async scope => {
  __resetBackgroundSettingsForTests(JSON.stringify({
    ...DEFAULT_BACKGROUND_SETTINGS,
    enabled: true,
    activeId: "preset:aurora",
    scope,
  }));
  const h = host();
  seedHistory(h);
  await mount(h.client);
  const before = shellNodes();
  expect(document.querySelector(".conversation-workspace .app-backdrop")).not.toBeNull();
  expect(document.documentElement.dataset.backdrop).toBe("on");
  expect(document.documentElement.dataset.backdropScope).toBe(scope);

  fireEvent.click(document.querySelector('.app-rail [data-route="home"]')!);
  await waitFor(() => expect(document.querySelector(".cw-page-slot.is-open")).not.toBeNull());
  expectSameShell(before);
  if (scope === "app") {
    expect(document.querySelector(".conversation-workspace .app-backdrop")).not.toBeNull();
    expect(document.documentElement.dataset.backdrop).toBe("on");
    expect(document.documentElement.dataset.backdropScope).toBe("app");
  } else {
    expect(document.querySelector(".conversation-workspace .app-backdrop")).toBeNull();
    expect(document.documentElement.dataset.backdrop).toBeUndefined();
  }

  fireEvent.click(document.querySelector('.app-rail [data-route="workbench"]')!);
  await waitFor(() => expect(document.querySelector(".cw-page-slot.is-open")).toBeNull());
  expectSameShell(before);
  expect(document.querySelector(".conversation-workspace .app-backdrop")).not.toBeNull();
  expect(document.documentElement.dataset.backdrop).toBe("on");
  expect(document.documentElement.dataset.backdropScope).toBe(scope);
});
