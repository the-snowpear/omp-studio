import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { __resetComposerDraftBooksForTests } from "./composer/draftStore";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { closeConversationTestClients, host, mount } from "./test/conversationHost";

vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));
vi.setConfig({ testTimeout: 25_000 });

afterEach(async () => {
  cleanup();
  await closeConversationTestClients();
  __resetComposerDraftBooksForTests();
  localStorage.clear();
  sessionStorage.clear();
  __resetAppSettingsForTests(null);
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const currentEditor = () => document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;

it.each([false, true])("keeps a bilingual Chat draft while switching its workspace (preview=%s)", async preview => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, activeWorkspaceId: h.workspaceId,
    workspaces: [{ workspaceId: h.workspaceId, name: "Notebook", active: true, lastOpenedAt: "2026-12-01" }] });
  await mount(h.client, { preview, marks: false, language: "zh" });
  const list = within(document.querySelector<HTMLElement>("#projectList")!);
  await list.findByRole("button", { name: "开始纯对话" });
  const chatSection = list.getByRole("region", { name: "纯对话" });
  const projects = list.getByRole("region", { name: "项目与对话" });
  expect(chatSection.nextElementSibling).toBe(projects);
  expect(within(projects).queryByRole("button", { name: "开始纯对话" })).toBeNull();
  fireEvent.click(list.getByRole("button", { name: "开始纯对话" }));
  await waitFor(() => expect(document.querySelector(".dock-left-cards")).toBeNull());
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  const editor = currentEditor();
  editor.focus();
  editor.textContent = "Keep this idea";
  fireEvent.input(editor);
  for (const language of ["en", "zh"] as const) {
    act(() => updateAppSettings({ language }));
    await list.findByRole("button", { name: language === "en" ? "Start a chat" : "开始纯对话" });
    expect(currentEditor().textContent).toContain("Keep this idea");
  }
  fireEvent.click(await screen.findByRole("tab", { name: /Agent/i }));
  await waitFor(() => expect(document.querySelector(".dock-left-cards")).not.toBeNull());
  expect(currentEditor().textContent).toContain("Keep this idea");
  fireEvent.click(await screen.findByRole("tab", { name: /Chat/i }));
  await waitFor(() => expect(document.querySelector(".dock-left-cards")).toBeNull());
  expect(currentEditor().textContent).toContain("Keep this idea");
  expect(h.calls.some(call => call.name === "session.create" || call.name === "workspace.open")).toBe(false);
});

it("creates a Chat on first send with no code projects", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  await mount(h.client);
  const list = within(document.querySelector<HTMLElement>("#projectList")!);
  fireEvent.click(await list.findByRole("button", { name: "Start a chat" }));
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  const editor = currentEditor();
  editor.focus(); editor.textContent = "What is a sonnet?"; fireEvent.input(editor);
  fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "session.create")?.input).toMatchObject({ sessionKind: "chat" }));
  await waitFor(() => expect(h.calls.find(call => call.name === "core.prompt")?.input).toMatchObject({ text: "What is a sonnet?" }));
  expect(h.calls.some(call => call.name === "permissions.mode.set" || call.name === "workspace.open")).toBe(false);
});

it("continues a preview Chat in a selected project without touching the Host", async () => {
  const show = vi.fn(function(this: HTMLDialogElement) { this.open = true; });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: show },
    close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
  });
  const h = host();
  await mount(h.client, { preview: true, marks: false });
  const list = within(document.querySelector<HTMLElement>("#projectList")!);
  fireEvent.click(await list.findByRole("button", { name: "Start a chat" }));
  const topic = await list.findByRole("button", { name: /An invitation to the book club/ });
  fireEvent.contextMenu(topic);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Continue in a project…" }));
  const dialog = await screen.findByRole("dialog", { name: "Continue in a project…" });
  expect(show).toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("radio", { name: /pi-web \(upstream\)/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: /Fork/ }));
  await waitFor(() => expect(document.querySelector(".crumb-project-label")?.textContent).toContain("pi-web (upstream)"));
  expect(h.calls.some(call => call.name === "session.fork" || call.name === "workspace.open")).toBe(false);
});
