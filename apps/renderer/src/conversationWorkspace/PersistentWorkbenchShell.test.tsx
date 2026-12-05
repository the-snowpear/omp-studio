import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { contractFixtures } from "@omp-studio/testkit";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { closeConversationTestClients, host, mount, selector } from "../test/conversationHost";
import { ConversationWorkspaceStore } from "./store";

vi.mock("../HomePage", () => ({ HomePage: () => null }));
vi.mock("../SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("../TerminalPane", () => ({ TerminalPane: () => null }));
vi.setConfig({ testTimeout: 15_000 });

afterEach(async () => {
  cleanup();
  await closeConversationTestClients();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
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
  const before = shellNodes(), previous = mainDocument();
  fireEvent.click(document.querySelector(".new-convo-btn")!);
  expect(mainDocument()).not.toBe(previous);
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

it.each([true, false])("stages every preset without starting a process, preserves language and image identity, then sends once (atomic Host=%s)", async atomic => {
  const h = host(undefined, atomic);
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
    const chip = editor.querySelector<HTMLElement>(".cm-chip-image");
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
  await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
  const creates = h.calls.filter(call => call.name === "session.create");
  expect(creates.map(call => call.input)).toEqual([{ model: selector, thinking: "high", approvalMode: "always-ask" }]);
  const writes = h.calls.filter(call => coldCommands.has(call.name) || call.name === "core.prompt");
  expect(writes.map(call => call.name)).toEqual(atomic
    ? ["session.create", "core.prompt"]
    : ["session.create", "session.thinking.set", "permissions.mode.set", "core.prompt"]);
  const prompt = writes.at(-1)!;
  expect(prompt.input.text).toContain("draft text with image");
  expect(prompt.input.images).toEqual([{ type: "image", mimeType: "image/png", data }]);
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
  expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).not.toBe("—");
  if (!marks) expect(document.querySelectorAll(".demo-mark, .preview-mark")).toHaveLength(0);
  expect(h.calls).toEqual([]);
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
  await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
  expect(h.calls.filter(call => call.name === "session.create").map(call => call.input)).toEqual([
    { approvalMode: "yolo" },
  ]);
});

it("adopts the created session without sending when legacy fallback preference fails, avoiding duplicate session.create on retry", async () => {
  const h = host(undefined, false);
  seedHistory(h);
  await mount(h.client);
  const editor = typeDraft("keep my draft on fallback error");
  await choosePreset();
  h.failNextCommand("session.thinking.set");

  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "session.thinking.set")).toHaveLength(1));
  await waitFor(() => expect(editor.textContent).toContain("keep my draft on fallback error"));
  expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(0);
  expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(1);

  // Retry sends directly to the already-adopted session without creating a second session.
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
  expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(1);
});
