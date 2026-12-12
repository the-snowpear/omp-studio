import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contractFixtures } from "@omp-studio/testkit";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { ConversationWorkspaceStore } from "./conversationWorkspace/store";

import { host, mount, selector, closeConversationTestClients } from "./test/conversationHost";
vi.setConfig({ testTimeout: 15_000 });

afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  await closeConversationTestClients();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  __resetAppSettingsForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("updates disabled slash-command copy when the workbench language changes and preserves the draft", async () => {
  const h = host();
  window.history.replaceState(null, "", "/?preview=1");
  await mount(h.client);
  const editor = document.querySelector<HTMLElement>('.chip-composer-editor[contenteditable="true"]')!;
  editor.textContent = "/copy";
  fireEvent.input(editor);
  await screen.findByText("Copy (not implemented yet)");
  act(() => updateAppSettings({ language: "zh" }));
  await screen.findByText("复制（暂未实现）");
  expect(editor.textContent).toBe("/copy");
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
  await waitFor(() => expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).toBeNull());
  return document.querySelector<HTMLElement>('.cw-main-conversation [contenteditable="true"]')!;
}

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

it.each(["/vibe", "/vibe first task", "plus"])("starts the draft's own session for %s without a warm-up prompt", async action => {
  let release!: () => void;
  const h = host(action === "plus" ? new Promise<void>(resolve => { release = resolve; }) : undefined);
  const editor = await openColdComposer(h);
  editor.textContent = "/";
  fireEvent.input(editor);
  await screen.findByRole("option", { name: /^\/vibe\b/i });
  expect(h.calls.some(call => call.name === "session.create")).toBe(false);
  if (action === "plus") {
    fireEvent.keyDown(editor, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Session Mode" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Vibe/ }));
    await waitFor(() => expect(h.calls.some(call => call.name === "session.create")).toBe(true));
    editor.textContent = "keep this draft until Vibe is ready";
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    await act(async () => { release(); });
    expect(editor.textContent).toBe("keep this draft until Vibe is ready");
  } else {
    editor.textContent = action;
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
  }
  const sent = () => h.calls.filter(call => ["session.create", "mode.vibe.enter", "core.prompt"].includes(call.name));
  const withText = action === "/vibe first task";
  await waitFor(() => expect(sent().map(call => call.name)).toEqual(withText
    ? ["session.create", "mode.vibe.enter", "core.prompt"] : ["session.create", "mode.vibe.enter"]));
  expect(sent()[1]?.activeSessionId).toBe("chosen-session-1");
  if (withText) expect(sent()[2]).toMatchObject({ input: { text: "first task" }, activeSessionId: "chosen-session-1" });
});

it("does not send the first prompt to a session rebound during its mode receipt", async () => {
  const h = host();
  h.onBeforeModeReceipt(rebind => rebind("another-session"));
  const editor = await openColdComposer(h);
  editor.textContent = "/plan review this";
  fireEvent.input(editor);
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(document.querySelector(".composer-error")?.textContent).toMatch(/session changed while sending/i));
  expect(h.calls.find(call => call.name === "mode.plan.enter")?.activeSessionId).toBe("chosen-session-1");
  expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
});

it("recovers a rejected mode's text and image without overwriting newer typing", async () => {
  const h = host(), receipt = Promise.withResolvers<void>();
  h.onBeforeModeReceipt(() => receipt.promise);
  h.failNextCommand("mode.vibe.enter");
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
  await waitFor(() => expect(h.calls.some(call => call.name === "mode.vibe.enter")).toBe(true));
  editor.textContent = "next draft"; fireEvent.input(editor);
  await act(async () => { receipt.resolve(); });
  const restore = await screen.findByRole("button", { name: "Restore to composer" });
  expect(editor.textContent).toBe("next draft");
  fireEvent.click(restore);
  expect(editor.textContent).toContain("/vibe inspect this");
  expect(editor.querySelector(".cm-chip-image")).not.toBeNull();
  expect(h.calls.some(call => call.name === "core.prompt")).toBe(false);
});

it("retries only the body after Vibe succeeded but the prompt failed", async () => {
  const h = host(); h.failNextCommand("core.prompt");
  const editor = await openColdComposer(h);
  editor.textContent = "/vibe first task"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.textContent).toBe("first task"));
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt").map(call => call.input.text)).toEqual(["first task", "first task"]));
  expect(h.calls.filter(call => call.name === "mode.vibe.enter")).toHaveLength(1);
});

it("uses the first /goal objective for both the persistent goal and its first prompt", async () => {
  const h = host(); const editor = await openColdComposer(h);
  editor.textContent = "/goal fix checkout"; fireEvent.input(editor); fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt").map(call => call.input.text)).toEqual(["fix checkout"]));
  expect(h.calls.filter(call => call.name === "goal.create").map(call => call.input.objective)).toEqual(["fix checkout"]);
});

describe("model selection in a cold conversation", () => {
  it("keeps ordinary paste process-free and prepares the draft with its preset for a secret paste", async () => {
    const h = host();
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session" as never, threadId: "thread:saved-session" as never });
    workspace.flush();
    await mount(h.client);
    fireEvent.click(document.querySelector(".new-convo-btn")!);
    await waitFor(() => expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).toBeNull());
    const editor = document.querySelector<HTMLElement>('.cw-main-conversation [contenteditable="true"]')!;
    const paste = (text: string) => fireEvent.paste(editor, {
      clipboardData: { getData: (type: string) => type === "text/plain" ? text : "", files: [] },
    });
    paste("ordinary draft paste");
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
    await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
    const sent = h.calls.find(call => call.name === "core.prompt")!;
    expect(sent.activeSessionId).toBe("chosen-session-1");
    expect(sent.input.richText).toContainEqual(expect.objectContaining({ type: "secret", id: "e-paste" }));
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
    release();
    await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
    const prompt = h.calls.find(call => call.name === "core.prompt")!;
    expect(prompt.input.text).toBe("first prompt typed before the context is ready");
    expect(prompt.activeSessionId).toMatch(/^chosen-session-/);
    expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(1);
    await waitFor(() => expect(document.querySelector(".cw-main-conversation .send-btn.abort")).toBeNull());
  });

  it("keeps the loading lock while opening a saved conversation", async () => {
    const h = host();
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session" as never, threadId: "thread:saved-session" as never });
    workspace.flush();
    let release!: () => void;
    h.delayBootstrap(new Promise<void>(resolve => { release = resolve; }));
    const mounted = mount(h.client);
    const wrap = document.querySelector<HTMLElement>(".cw-main-conversation .convo-wrap")!;
    expect(wrap.hasAttribute("inert")).toBe(true);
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
    await waitFor(() => expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(1));
    editor.textContent = "second prompt";
    fireEvent.input(editor);
    let streamed = false;
    const stopWatching = h.client.onState(state => {
      if (state.entities.snapshot?.isStreaming) streamed = true;
    });
    releaseCreate();
    expect(h.calls.filter(call => call.name === "session.create").map(call => call.input)).toEqual([{ model: selector }]);
    expect(h.calls.some(call => call.name === "runtime.ensure" || call.name === "core.prompt")).toBe(false);
    await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(1));
    await waitFor(() => expect(h.client.getState()?.entities.snapshot?.isStreaming).toBe(false));
    stopWatching();
    expect(streamed).toBe(true);
    expect(editor.textContent).toBe("second prompt");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(h.calls.filter(call => call.name === "core.prompt")).toHaveLength(2));
    await waitFor(() => expect(document.querySelector(".cw-main-conversation .send-btn.abort")).toBeNull());
    expect(h.calls.filter(call => call.name === "core.prompt").map(call => call.input.text))
      .toEqual(["first prompt with typing during connection", "second prompt"]);
    expect(h.calls.filter(call => call.name === "session.create")).toHaveLength(1);
  });

  it("resumes a saved conversation using the selected model without creating a different session", async () => {
    const h = host();
    const workspace = new ConversationWorkspaceStore(localStorage);
    workspace.open({ targetId: null, workspaceId: h.workspaceId, sessionId: "saved-session" as never, threadId: "thread:saved-session" as never });
    workspace.flush();
    await mount(h.client);
    await screen.findByText("Runtime not started");
    await chooseModel();
    expect(h.calls.filter(call => call.name === "session.resume").map(call => ({ input: call.input, sessionId: call.sessionId })))
      .toEqual([{ input: { threadId: "thread:saved-session", model: selector }, sessionId: "saved-session" }]);
    expect(h.calls.some(call => call.name === "session.create" || call.name === "core.prompt")).toBe(false);
  });
});
