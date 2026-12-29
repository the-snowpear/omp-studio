import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contractFixtures } from "@omp-studio/testkit";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { ConversationWorkspaceStore } from "./conversationWorkspace/store";
import { insertPlainText } from "./composer/editorDom";
import { __resetComposerDraftBooksForTests } from "./composer/draftStore";
import { createPreviewModelConfig } from "./preview/modelConfigFixtures";
import { createPreviewAgentDefinitions } from "./preview/subagentsPreview";

import { host, mount, selector, closeConversationTestClients } from "./test/conversationHost";
vi.setConfig({ testTimeout: 15_000 });

afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  await closeConversationTestClients();
  __resetComposerDraftBooksForTests();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["/collab", "Collaboration (not implemented yet)", "协作（暂未实现）"],
  ["/copy", "Copy from conversation", "从对话复制"],
] as const)("updates %s when the workbench language changes and preserves the draft", async (slash, english, chinese) => {
  const h = host();
  window.history.replaceState(null, "", "/?preview=1");
  await mount(h.client);
  const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
  editor.textContent = slash;
  fireEvent.input(editor);
  await within(await screen.findByRole("option", { selected: true, name: new RegExp(slash) })).findByText(english);
  act(() => updateAppSettings({ language: "zh" }));
  await within(await screen.findByRole("option", { selected: true, name: new RegExp(slash) })).findByText(chinese);
  expect(editor.textContent).toBe(slash);
  act(() => updateAppSettings({ language: "en" }));
  await within(await screen.findByRole("option", { selected: true, name: new RegExp(slash) })).findByText(english);
  expect(editor.textContent).toBe(slash);
});

async function chooseModel() {
  fireEvent.click(screen.getByRole("button", { name: "Select Model" }));
  const more = await screen.findByRole("button", { name: "More Models" });
  // A real pointer enters the hover zone before clicking the same trigger.
  // Clicking must keep the already-open model list available for selection.
  fireEvent.mouseEnter(more);
  fireEvent.click(more);
  const choice = await screen.findByRole("option", { name: /Chosen model/ });
  expect(choice.hasAttribute("disabled")).toBe(false);
  fireEvent.click(choice);
  await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).getAttribute("aria-description")).toBe("Chosen model"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Select Model" }).hasAttribute("disabled")).toBe(false));
}

async function openColdComposer(h: ReturnType<typeof host>) {
  const workspace = new ConversationWorkspaceStore(localStorage);
  workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "previous" as never, threadId: "thread:previous" as never });
  workspace.flush();
  await mount(h.client);
  fireEvent.click(document.querySelector(".new-convo-btn")!);
  return waitFor(() => {
    const editor = document.querySelector<HTMLElement>('.cw-main-conversation:not([hidden]) #appRoot[aria-busy="false"] [contenteditable="true"]');
    expect(editor).not.toBeNull();
    return editor!;
  });
}

it.each([false, true])("keeps the role search open across language changes (preview %s)", async preview => {
  const h = host(undefined, true, undefined, { agentDefinitions: createPreviewAgentDefinitions() });
  await mount(h.client, { language: "zh", preview });
  const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
  editor.focus();
  editor.textContent = "@agent:";
  window.getSelection()!.collapse(editor.firstChild, editor.textContent.length);
  fireEvent.input(editor);
  for (const language of ["zh", "en", "zh"] as const) {
    act(() => updateAppSettings({ language }));
    const tab = await screen.findByRole("tab", { name: language === "zh" ? "子代理" : "Subagents" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("option", { name: preview ? /code-reviewer/ : /notes/ })).toBeTruthy();
    expect(editor.textContent).toBe("@agent:");
  }
});

it("mentions a configured subagent and another model before sending the first manual-model turn", async () => {
  const base = createPreviewModelConfig(false);
  const provider = base.providers[0]!;
  const chat = { ...provider.models[0]!, kind: "chat" as const };
  const h = host(undefined, true, undefined, {
    agentDefinitions: createPreviewAgentDefinitions(),
    models: { ...base, availableModels: [], availability: { status: "unverified", source: "none" },
      providers: [{ ...provider, id: "test", enabled: true, models: [
        { ...chat, id: "chosen", name: "Chosen model", selector },
        { ...chat, id: "other", name: "Other model", selector: "test/other" },
      ] }] },
  });
  const editor = await openColdComposer(h);
  await chooseModel();
  const type = (text: string) => {
    act(() => insertPlainText(editor, text));
    fireEvent.input(editor, { inputType: "insertText", data: text });
  };
  type("@");
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Subagents" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /notes/ }));
  type("review with @other");
  await screen.findByRole("option", { name: /Other model/ });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Models" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Other model/ }));
  expect(h.calls.some(call => ["session.create", "session.models.mentions"].includes(call.name))).toBe(false);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input).toMatchObject({
    preferences: { model: selector, manual: true },
    prompt: { text: expect.stringContaining("@notes review with ^test/other"),
      richText: expect.arrayContaining([expect.objectContaining({ type: "model", selector: "test/other" })]) },
  }));
});

it("keeps the manual model ahead of an explicit Plan role and restores automatic selection", async () => {
  const h = host(undefined, true, undefined, { planModel: "test/planner" });
  const editor = await openColdComposer(h);
  await chooseModel();
  fireEvent.click(screen.getByRole("button", { name: "Session Mode" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Plan\b/ }));
  const picker = screen.getByRole("button", { name: "Select Model" });
  expect(picker.textContent).toBe("Chosen model");
  expect(picker.getAttribute("aria-description")).toBe("Chosen model");
  expect(document.activeElement).toBe(editor);
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /Restore automatic selection/ }));
  await waitFor(() => expect(picker.textContent).toBe("planner"));
  expect(h.calls.some(call => ["session.model.set", "mode.plan.enter", "session.create"].includes(call.name))).toBe(false);
  editor.textContent = "inspect"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input.preferences)
    .toEqual({ mode: "plan", manual: false }));
});

it("does not freeze a YAML Plan model or its effort while a saved session is offline", async () => {
  const models = createPreviewModelConfig(false);
  const plan = { ...models.roles[0]!, id: "plan", alias: "@plan", primary: "test/shared", thinking: "low" };
  const h = host(undefined, true, undefined, { models: { ...models, roles: [plan] } });
  const workspace = new ConversationWorkspaceStore(localStorage);
  workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session", threadId: "thread:saved-session" });
  workspace.flush();
  await mount(h.client);
  fireEvent.click(screen.getByRole("button", { name: "Session Mode" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Plan\b/ }));
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;
  editor.textContent = "inspect";
  fireEvent.input(editor);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input.preferences)
    .toEqual({ mode: "plan", manual: false }));
});

it("keeps drafts editable on older Hosts and never uses a fallback send", async () => {
  const h = host(undefined, true, undefined, { legacy: true });
  const editor = await openColdComposer(h);
  editor.textContent = "keep this draft"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(document.querySelector(".composer-error")?.textContent).toContain("Upgrade the Host"));
  expect(editor.textContent).toBe("keep this draft");
  expect(h.calls.some(call => ["session.create", "conversation.submit", "core.prompt"].includes(call.name))).toBe(false);
});

it("keeps a blocked first mode and its text in the draft without starting a session", async () => {
  const response = contractFixtures.queryResponses["commands.getManifest"];
  if (!response.ok) throw new Error("missing manifest fixture");
  const h = host(undefined, true, { ...response.result, commands: [{ ...response.result.commands[0]!, name: "vibe", id: "builtin.vibe", availability: "blocked" }] });
  const editor = await openColdComposer(h);
  editor.textContent = "/vibe";
  fireEvent.input(editor);
  await waitFor(() => expect(screen.getByRole("option", { name: /^\/vibe/i }).getAttribute("aria-disabled")).toBe("true"));
  editor.textContent = "/vibe keep this draft";
  fireEvent.input(editor);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(document.querySelector(".composer-error")?.textContent).toBeTruthy());
  expect(editor.textContent).toBe("/vibe keep this draft");
  expect(h.calls.some(call => ["session.create", "mode.vibe.enter", "core.prompt"].includes(call.name))).toBe(false);
});

it.each(["/vibe", "plus"])("selects %s locally, then submits the mode and prompt together", async action => {
  const h = host();
  const editor = await openColdComposer(h);
  if (action === "plus") {
    fireEvent.click(screen.getByRole("button", { name: "Session Mode" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Plan\b/ }));
  } else {
    editor.textContent = action;
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
  }
  const mode = action === "plus" ? "plan" : "vibe";
  await waitFor(() => expect(document.querySelector(".mode-chip")?.textContent?.toLowerCase()).toContain(mode));
  expect(document.querySelector(".send-btn.abort")).toBeNull();
  expect(h.calls.some(call => ["session.create", "runtime.ensure", "mode.plan.enter", "mode.vibe.enter", "conversation.submit"].includes(call.name))).toBe(false);
  editor.textContent = "first task";
  fireEvent.input(editor);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input)
    .toMatchObject({ preferences: { mode }, prompt: { text: "first task" } }));
});

it("recovers a rejected mode's text and image without overwriting newer typing", async () => {
  const receipt = Promise.withResolvers<void>(), h = host(receipt.promise);
  h.failNextCommand("conversation.submit");
  const editor = await openColdComposer(h);
  editor.textContent = "/vibe inspect this";
  fireEvent.input(editor);
  const image = new File([Uint8Array.of(1, 2, 3)], "draft.png", { type: "image/png" });
  Object.defineProperty(image, "arrayBuffer", { value: async () => Uint8Array.of(1, 2, 3).buffer });
  const end = document.createRange(); end.selectNodeContents(editor); end.collapse(false);
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(end);
  fireEvent.paste(editor, { clipboardData: { files: [image], getData: () => "" } });
  await waitFor(() => expect(editor.querySelector(".cm-chip-image")).not.toBeNull());
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.some(call => call.name === "conversation.submit")).toBe(true));
  editor.textContent = "next draft"; fireEvent.input(editor);
  await act(async () => { receipt.resolve(); });
  await screen.findAllByText(/Could not apply preference/);
  expect(editor.textContent).toBe("next draft");
  const submitted = h.calls.find(call => call.name === "conversation.submit")!.input;
  expect(submitted.preferences.mode).toBe("vibe");
  expect(submitted.prompt.images[0].data).toBe("AQID");
  expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
});

it("submits the Goal objective once with the first prompt", async () => {
  const h = host(); const editor = await openColdComposer(h);
  editor.textContent = "/goal fix checkout"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input)
    .toMatchObject({ preferences: { mode: "goal" }, prompt: { text: "fix checkout" } }));
  expect(h.calls.some(call => call.name === "goal.create")).toBe(false);
});

describe("model selection in a cold conversation", () => {
  it("keeps ordinary paste process-free and prepares the draft with its preset for a secret paste", async () => {
    const h = host();
    const editor = await openColdComposer(h);
    const paste = (text: string) => fireEvent.paste(editor, {
      clipboardData: { getData: (type: string) => type === "text/plain" ? text : "", files: [] },
    });
    // Cold paste imports the same secret scanner as production before inserting text.
    await act(async () => {
      paste("ordinary draft paste");
      await vi.dynamicImportSettled();
    });
    await waitFor(() => expect(editor.textContent).toContain("ordinary draft paste"));
    expect(h.calls.some(call => call.name === "session.create" || call.name === "runtime.ensure")).toBe(false);
    await chooseModel();
    const secret = `ghp_${"aB3x9kQ7".repeat(5)}`;
    paste(secret);
    await waitFor(() => expect(editor.querySelector(".cm-chip-secret")).not.toBeNull());
    expect(h.calls.filter(call => call.name === "session.create").map(call => call.input)).toEqual([{ model: selector }]);
    expect(h.secretPasteSessions).toEqual(["chosen-session-1"]);
    expect(editor.textContent).toContain("ordinary draft paste");
    expect(editor.textContent).not.toContain(secret);
    expect(JSON.stringify(localStorage)).not.toContain(secret);
    for (const node of Array.from(editor.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    }
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
    const sent = h.calls.find(call => call.name === "conversation.submit")!;
    expect(sent.input.sessionId).toBe("chosen-session-1");
    expect(sent.input.prompt.richText).toContainEqual(expect.objectContaining({ type: "secret", id: "e-paste" }));
    expect(JSON.stringify(sent.input)).not.toContain(secret);
  });

  it("reuses an empty draft and focuses its Composer for repeated new-chat actions", async () => {
    const h = host();
    await mount(h.client);
    const editor = document.querySelector<HTMLElement>('.cw-main-conversation [contenteditable="true"]')!;
    const documentId = document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument;

    fireEvent.click(document.querySelector(".new-convo-btn")!);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    fireEvent.click(document.querySelector(".new-convo-btn")!);

    expect(document.querySelector<HTMLElement>(".cw-main-conversation .cw-document")?.dataset.conversationDocument).toBe(documentId);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(h.calls.some(call => call.name === "session.create")).toBe(false);
  });

  it.each(["context", "bootstrap"] as const)("keeps a new draft interactive with cached recents while %s is pending, then sends to its own session", async pending => {
    const h = host();
    const fixture = contractFixtures.queryResponses["history.list"];
    if (!fixture.ok) throw new Error("history fixture");
    const title = "Cached recent conversation";
    h.setHistory({ entries: [{ ...fixture.result.entries[0]!, title }], total: 1 });
    h.setWorkspaces({ activeWorkspaceId: h.workspaceId, workspaces: [{ workspaceId: h.workspaceId, name: "Cached project", lastOpenedAt: new Date().toISOString(), active: true }] });
    const saved = fixture.result.entries[0]!;
    const savedSessionId = saved.sessionId ?? "saved-session";
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: savedSessionId as never, threadId: (saved.threadId ?? `thread:${savedSessionId}`) as never }, "current", undefined, title);
    workspace.flush();
    await mount(h.client);
    await waitFor(() => expect(document.querySelector(".ce-row-title")?.textContent).toBe(title));

    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    if (pending === "context") h.delayContext(ready);
    else h.delayBootstrap(ready);
    fireEvent.click(document.querySelector(".new-convo-btn")!);

    const wrap = document.querySelector<HTMLElement>(".cw-main-conversation .convo-wrap")!;
    expect(wrap.hasAttribute("inert")).toBe(false);
    expect(wrap.querySelector(".cw-content-loading")).toBeNull();
    expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).not.toBeNull();
    expect(wrap.querySelector(".ce-row-title")?.textContent).toBe(title);
    for (const region of ["conversationTitle", "right", "bottom"]) {
      const surface = document.querySelector<HTMLElement>(`.cw-shared-${region}`)!;
      expect(surface.inert).toBe(false);
      expect(surface.getAttribute("aria-busy")).toBe("false");
    }
    const editor = wrap.querySelector<HTMLElement>('[contenteditable="true"]')!;
    editor.focus();
    expect(document.activeElement).toBe(editor);
    editor.textContent = "first prompt typed before the context is ready";
    fireEvent.input(editor);
    for (const language of ["zh", "en", "zh"] as const) {
      act(() => updateAppSettings({ language }));
      expect(editor.textContent).toBe("first prompt typed before the context is ready");
      expect(wrap.querySelector(".ce-row-title")?.textContent).toBe(title);
      expect(screen.getByRole("button", { name: language === "zh" ? "选择模型" : "Select Model" })).toBeTruthy();
    }
    fireEvent.keyDown(editor, { key: "Enter" });
    await act(async () => {});
    expect(h.calls.filter(call => call.name === "session.create" || call.name === "core.prompt")).toHaveLength(0);
    expect(editor.textContent).toBe("");
    expect(document.activeElement).toBe(editor);
    expect(document.querySelector(".cw-main-conversation .ev-user .ev-body")?.textContent).toContain("first prompt typed");
    await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
    release();
    const prompt = h.calls.find(call => call.name === "conversation.submit")!;
    expect(prompt.input.prompt.text).toBe("first prompt typed before the context is ready");
    expect(prompt.input.draftId).toBeTruthy();
    expect(prompt.input.sessionId).toBeUndefined();
    expect(document.querySelector(".cw-main-conversation .send-btn.abort")).toBeNull();
  });

  it("keeps the editor interactive while opening a saved conversation", async () => {
    const h = host();
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session" as never, threadId: "thread:saved-session" as never });
    workspace.flush();
    let release!: () => void;
    h.delayBootstrap(new Promise<void>(resolve => { release = resolve; }));
    const mounted = mount(h.client);
    const wrap = document.querySelector<HTMLElement>(".cw-main-conversation .convo-wrap")!;
    expect(wrap.hasAttribute("inert")).toBe(false);
    expect(wrap.querySelector(".cw-content-loading")).not.toBeNull();
    expect(document.querySelector<HTMLElement>(".cw-shared-conversationTitle")?.inert).toBe(true);
    release();
    await mounted;
    expect(wrap.hasAttribute("inert")).toBe(false);
    expect(wrap.querySelector(".cw-content-loading")).toBeNull();
  });

  it("stages a model choice until the first prompt and reuses the created session", async () => {
    let releaseCreate!: () => void;
    const h = host(new Promise<void>(resolve => { releaseCreate = resolve; }));
    await mount(h.client);
    fireEvent.click(document.querySelector(".new-convo-btn")!);
    const editor = document.querySelector<HTMLElement>('.cw-main-conversation [contenteditable="true"]')!;
    editor.textContent = "first prompt stays in the draft";
    fireEvent.input(editor);
    const selection = chooseModel();
    await selection;
    expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(0);
    expect(h.calls.some(call => call.name === "session.model.set" || call.name === "runtime.ensure")).toBe(false);
    expect(editor.textContent).toBe("first prompt stays in the draft");
    editor.textContent = "first prompt with typing during connection";
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    const submissions = () => h.calls.filter(call => call.name === "conversation.submit");
    await waitFor(() => expect(submissions()).toHaveLength(1));
    editor.textContent = "second prompt"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(submissions()).toHaveLength(2));
    expect(submissions().map(call => call.input.prompt.text)).toEqual(["first prompt with typing during connection", "second prompt"]);
    expect(submissions()[0]!.input.preferences).toMatchObject({ model: selector, manual: true });
    expect(submissions()[0]!.input.draftId).toBe(submissions()[1]!.input.draftId);
    expect(submissions()[0]!.input.id).not.toBe(submissions()[1]!.input.id);
    expect(editor.textContent).toBe("");
    await act(async () => releaseCreate());
  });

  it("resumes a saved conversation using the selected model without creating a different session", async () => {
    const h = host();
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session" as never, threadId: "thread:saved-session" as never });
    workspace.flush();
    await mount(h.client);
    await chooseModel();
    expect(h.calls.some(call => call.name === "session.resume" || call.name === "session.model.set")).toBe(false);
    const editor = document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;
    editor.textContent = "continue"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input)
      .toMatchObject({ sessionId: "saved-session", preferences: { model: selector, manual: true } }));
  });
});
