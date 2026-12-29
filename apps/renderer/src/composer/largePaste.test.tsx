// @vitest-environment-options {"url":"https://studio.example:7443/"}
import { createRef } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { StudioRuntimeSettingsSnapshot } from "@omp-studio/studio-protocol";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { DEFAULT_INPUT_PREFERENCES, InputPreferencesContext, useWorkspaceInputPreferences } from "./InputPreferences";
import { importComposerAttachment } from "./importAttachment";
import { largePastePlan, remotePasteTarget } from "./largePaste";
import { RICH_TEXT_CLIPBOARD_TYPE } from "./richText";

const preferences = { ...DEFAULT_INPUT_PREFERENCES, "paste.autoFileThreshold": 2, "paste.largeMenuThreshold": 0 };
const text = "one\r\ntwo\rthree";
const saved = { uri: "local://attachment-note.md", path: "/workspace/private/path.md" };
const clean = () => Promise.resolve({ detected: false, richText: [], atoms: [] });
const channel = (query: unknown, sessionId = "active") => ({ sessionId, client: { query: query as StudioClient["query"] } });

function paste(plain = text, html = "") {
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" } });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("uses strict automatic and inclusive menu cutoffs independently, without diverting references", () => {
  const lines = (n: number) => "x\n".repeat(n - 1) + "x";
  expect(largePastePlan(lines(99), DEFAULT_INPUT_PREFERENCES)).toBeUndefined();
  expect(largePastePlan(lines(100), DEFAULT_INPUT_PREFERENCES)).toMatchObject({ offerMenu: true, autoFile: false });
  expect(largePastePlan(lines(2000), DEFAULT_INPUT_PREFERENCES)?.autoFile).toBe(false);
  expect(largePastePlan(lines(2001), DEFAULT_INPUT_PREFERENCES)?.autoFile).toBe(true);
  expect(largePastePlan(text, preferences)).toEqual({ text: "one\ntwo\nthree", lines: 3, autoFile: true, offerMenu: false });
  expect(largePastePlan(text, { ...preferences, "paste.autoFileThreshold": 0 })).toBeUndefined();
  expect(largePastePlan("\n\nsession://abc", preferences)).toBeUndefined();
  expect(largePastePlan(text + "\n<github-reference id=\"abc\">", preferences)).toBeUndefined();
});

it("uses the viewed Runtime setting only while bound and discards late preferences from the preceding draft", async () => {
  const previous = Promise.withResolvers<typeof preferences>();
  const query = vi.fn().mockReturnValueOnce(previous.promise).mockResolvedValue(preferences);
  const client = { query } as unknown as StudioClient;
  const live = { "paste.autoFileThreshold": 0 } as StudioRuntimeSettingsSnapshot;
  const { result, rerender } = renderHook(({ scope, bound }) => useWorkspaceInputPreferences(client, bound ? live : undefined, true, false, scope), {
    initialProps: { scope: "previous", bound: true },
  });
  expect(query).toHaveBeenCalledWith("composer.preferences.get", { configuredOnly: true });
  rerender({ scope: "cold", bound: false });
  await waitFor(() => expect(result.current["paste.autoFileThreshold"]).toBe(2));
  await act(async () => previous.resolve({ ...preferences, "paste.autoFileThreshold": 500 }));
  expect(result.current["paste.autoFileThreshold"]).toBe(2);
  rerender({ scope: "cold", bound: true });
  expect(result.current["paste.autoFileThreshold"]).toBe(0);
});

it("auto-imports a large local paste through bounded UTF-8 chunks without exceeding the detector frame", async () => {
  const ref = createRef<ChipComposerHandle>();
  const detect = vi.fn(clean);
  const blocks: string[] = [];
  const query = vi.fn(async (_name: string, input: { data: string }) => { blocks.push(atob(input.data)); return saved; });
  const client = { query } as unknown as StudioClient;
  const source = "多行文本".repeat(50000) + "\r\nhttps://example.invalid @owner\n" + "a1".repeat(70000) + "\rlast";
  render(<InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} importAttachment={(name, data, options) => importComposerAttachment(client, "active", name, data, options)} />
  </InputPreferencesContext.Provider>);
  paste(source);
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(detect).not.toHaveBeenCalled();
  expect(blocks.length).toBeGreaterThan(1);
  expect(new TextDecoder().decode(Uint8Array.from(blocks.join(""), c => c.charCodeAt(0)))).toBe(source.replace(/\r\n?/g, "\n"));
  expect(ref.current!.getSnapshot().text.trim()).toBe(saved.uri);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not reuse the plain-file path for HTML or a forced plain paste", async () => {
  const ref = createRef<ChipComposerHandle>(), upload = vi.fn();
  render(<InputPreferencesContext.Provider value={preferences}><ChipComposer ref={ref} secrets={false} importAttachment={upload} /></InputPreferencesContext.Provider>);
  paste(text, "<h1>Heading</h1><p>two</p><p>three</p>");
  expect(ref.current!.getSnapshot().text).toContain("# Heading");
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "v", ctrlKey: true, shiftKey: true });
  paste(text);
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(ref.current!.getSnapshot().text).toContain("one\ntwo\nthree");
  expect(upload).not.toHaveBeenCalled();
});

it("distinguishes remote execution, a non-loopback Web origin and the local browser", () => {
  const local = { kind: "local" as const, id: null, name: "This computer" };
  expect(remotePasteTarget(local, new URL("http://127.0.0.1:4000"))).toBeUndefined();
  expect(remotePasteTarget(local, new URL("http://[::1]"))).toBeUndefined();
  expect(remotePasteTarget(local, new URL("https://studio.example:7443"))).toBe("Web · studio.example:7443");
  expect(remotePasteTarget({ id: "ssh1", kind: "ssh", name: "build" })).toBe("SSH · build");
  expect(remotePasteTarget({ id: "wsl1", kind: "wsl", name: "Ubuntu" })).toBe("WSL · Ubuntu");
});

it.each(["cancel", "inline", "upload"])("requires consent before even detecting a remote paste: %s", async choice => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), detect = vi.fn(clean), upload = vi.fn(async () => saved);
  const secrets = channel(detect);
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={secrets} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>;
  const view = render(page("zh"));
  paste();
  expect((await screen.findByRole("dialog")).textContent).toContain("Web · studio.example:7443");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "取消" }));
  view.rerender(page("en"));
  expect(screen.getByRole("button", { name: /Upload and save/ })).toBeTruthy();
  view.rerender(page("zh"));
  expect(detect).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  if (choice === "cancel") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  else fireEvent.click(screen.getByRole("button", { name: choice === "inline" ? /折叠为文本芯片/ : /上传并保存/ }));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(detect).toHaveBeenCalledTimes(choice === "upload" ? 1 : 0);
  expect(upload).toHaveBeenCalledTimes(choice === "upload" ? 1 : 0);
  expect(ref.current!.getSnapshot().text.trim()).toBe(choice === "cancel" ? "" : choice === "inline" ? "one\ntwo\nthree" : saved.uri);
});

it("keeps later edits to an inline remote paste local and discloses where secret protection would run", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), detect = vi.fn(clean), upload = vi.fn();
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>);
  paste();
  fireEvent.click(await screen.findByRole("button", { name: /Attach as inline text/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Paste1" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
  expect(screen.getByRole("dialog").textContent).toContain("studio.example:7443");
  fireEvent.change(screen.getByRole("textbox", { name: "Pasted text" }), { target: { value: "one\ntwo\nthree\nfour" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain("four"));
  expect(detect).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("keeps preview choices local across live language switches", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), detect = vi.fn(clean), upload = vi.fn();
  const secrets = channel(detect);
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewSurface preview>
    <InputPreferencesContext.Provider value={{ ...preferences, "paste.largeMenuThreshold": 2 }}>
      <ChipComposer ref={ref} secrets={secrets} importAttachment={upload} />
    </InputPreferencesContext.Provider>
  </PreviewSurface></I18nProvider>;
  const view = render(page("zh"));
  paste("first\nsecond");
  await screen.findByRole("button", { name: /保存为会话文件/ });
  view.rerender(page("en"));
  expect(screen.getByRole("button", { name: /Save as session file/ })).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: /保存为会话文件/ }));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(ref.current!.getSnapshot().text).toContain("local://paste-1.md");
  expect(detect).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("downgrades an authorized remote file to protected inline text when the Runtime detects a secret", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), upload = vi.fn();
  const detect = vi.fn(async () => ({ detected: true, richText: ["one\n", { type: "secret", id: "e-unit", ephemeral: true }, "\nthree"], atoms: [] }));
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>);
  paste();
  fireEvent.click(await screen.findByRole("button", { name: /Upload and save/ }));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(detect).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  expect(JSON.stringify(ref.current!.getSnapshot())).not.toContain("two");
  expect(ref.current!.getSnapshot().text).toContain("three");
});

it("keeps a remote cold draft local until explicit secret protection and never imports its plaintext", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>();
  const sensitive = "ghp_" + "aB3x9kQ7".repeat(5);
  const detect = vi.fn(async () => ({ detected: true, richText: ["one\n", { type: "secret", id: "e-unit", ephemeral: true }, "\nthree"], atoms: [] }));
  const prepare = vi.fn(async () => channel(detect)), upload = vi.fn();
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={null} prepareSecrets={prepare} importPaste={upload} />
  </InputPreferencesContext.Provider></I18nProvider>);
  paste(`one\n${sensitive}\nthree`);
  const confirm = await screen.findByRole("button", { name: /Send for secret protection/ });
  expect(screen.queryByRole("button", { name: /save as session file/i })).toBeNull();
  expect(document.body.textContent).not.toContain(sensitive);
  expect(prepare).not.toHaveBeenCalled();
  expect(detect).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(detect).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  expect(JSON.stringify(ref.current!.getSnapshot())).not.toContain(sensitive);
  expect(ref.current!.getSnapshot().text).toContain("three");
});

it("cancels remote consent on session change and aborts uploads when a draft is cleared", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), detect = vi.fn(clean);
  const pending = Promise.withResolvers<typeof saved>();
  const upload = vi.fn((_name: string, _data: string, options?: { signal?: AbortSignal }) => pending.promise);
  const page = (id: string) => <I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect, id)} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>;
  const view = render(page("a"));
  paste();
  await screen.findByRole("dialog");
  view.rerender(page("b"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(detect).not.toHaveBeenCalled();
  paste();
  fireEvent.click(await screen.findByRole("button", { name: /Upload and save/ }));
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  act(() => ref.current!.clear());
  expect(upload.mock.calls[0]![2]?.signal?.aborted).toBe(true);
  await act(async () => pending.resolve(saved));
  expect(ref.current!.getSnapshot().text).toBe("");
});

it("does not overwrite edits made to the selection while paste detection is pending", async () => {
  const ref = createRef<ChipComposerHandle>();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof clean>>>();
  const detect = vi.fn(() => pending.promise), upload = vi.fn(async () => saved);
  render(<InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} importAttachment={upload} />
  </InputPreferencesContext.Provider>);
  const editor = screen.getByRole("textbox");
  editor.focus();
  editor.textContent = "original";
  fireEvent.input(editor);
  document.getSelection()!.selectAllChildren(editor);
  paste();
  await waitFor(() => expect(detect).toHaveBeenCalledOnce());
  editor.firstChild!.textContent = "new draft";
  fireEvent.input(editor);
  await act(async () => {
    pending.resolve(await clean());
    await ref.current!.waitForAttachments?.();
  });
  expect(ref.current!.getSnapshot().text).toBe("new draft");
  expect(upload).not.toHaveBeenCalled();
});

it.each(["abort", "cancel", "workspace", "document", "target"])("retains selected text and drops the pending upload on %s", async action => {
  const ref = createRef<ChipComposerHandle>(), onError = vi.fn();
  const pending = Promise.withResolvers<typeof saved>();
  const upload = vi.fn((_name: string, _data: string, options?: { signal?: AbortSignal; onProgress?: (value: number) => void }) => pending.promise);
  const page = (change?: string) => <I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={null} importPaste={upload} onError={onError} dropTarget={{
      documentId: change === "document" ? "new" : "old", sessionId: change === "workspace" ? "unrelated-session" : undefined,
      fileScope: { workspaceId: change === "workspace" ? "new" : "old", targetId: change === "target" ? "remote" : null },
    }} />
  </InputPreferencesContext.Provider></I18nProvider>;
  const view = render(page());
  const editor = screen.getByRole("textbox");
  editor.focus();
  editor.textContent = "KEEP";
  fireEvent.input(editor);
  const range = document.createRange();
  range.selectNodeContents(editor);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  paste();
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  const options = upload.mock.calls[0]![2]!;
  act(() => options.onProgress?.(41));
  expect(screen.getByText("41%")).toBeTruthy();
  expect(ref.current!.getSnapshot().text).toBe("KEEP");
  if (action === "cancel") fireEvent.click(screen.getByRole("button", { name: /Cancel Saving session file/ }));
  else if (action !== "abort") view.rerender(page(action));
  if (action !== "abort") expect(options.signal?.aborted).toBe(true);
  await act(async () => {
    if (action === "abort") pending.reject(new DOMException("Cancelled", "AbortError"));
    else pending.resolve(saved);
    await ref.current!.waitForAttachments?.();
  });
  expect(editor.textContent).toBe("KEEP");
  expect(editor.querySelector("[data-loading], .cm-chip-paste")).toBeNull();
  expect(ref.current!.getSnapshot().text).toBe("KEEP");
  if (action === "abort" || action === "cancel") expect(document.getSelection()?.toString()).toBe("KEEP");
  expect(onError).not.toHaveBeenCalled();
});

it.each(["legacy", "failure", "preview", "detection failure"])("uses a safe fallback for %s", async mode => {
  const ref = createRef<ChipComposerHandle>();
  const detect = vi.fn(mode === "detection failure" ? async () => { throw new Error("sensitive error"); } : clean);
  const upload = vi.fn(async () => { throw new Error("upload failed"); });
  const onError = vi.fn();
  render(<I18nProvider forcedLanguage="en"><PreviewSurface preview={mode === "preview"}><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} onError={onError} {...(mode === "legacy" ? {} : { importAttachment: upload })} />
  </InputPreferencesContext.Provider></PreviewSurface></I18nProvider>);
  paste();
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  const snapshot = ref.current!.getSnapshot();
  expect(upload).toHaveBeenCalledTimes(mode === "failure" ? 1 : 0);
  if (mode === "preview") {
    expect(detect).not.toHaveBeenCalled();
    expect(snapshot.text).toContain("local://paste-1.md");
  } else if (mode === "detection failure") {
    expect(snapshot.text).toBe("");
    expect(screen.getByRole("status").textContent).toContain("Secret detection unavailable");
  } else {
    expect(snapshot.richText).toContainEqual(expect.objectContaining({ type: "paste", content: ["one\ntwo\nthree"] }));
    if (mode === "failure") expect(onError).toHaveBeenCalledWith(expect.stringContaining("attached as inline chip"));
  }
});

it.each([
  [99, 100, 2000, "text"], [100, 100, 2000, "menu"], [2000, 100, 2000, "menu"], [2001, 100, 2000, "file"],
  [2001, 100, 0, "menu"], [2001, 0, 2000, "file"], [101, 0, 0, "text"],
] as const)("pastes %i lines with menu=%i and auto=%i as %s", async (count, menu, auto, action) => {
  const ref = createRef<ChipComposerHandle>(), upload = vi.fn(async () => saved);
  const values = { ...DEFAULT_INPUT_PREFERENCES, "paste.autoFileThreshold": auto, "paste.largeMenuThreshold": menu };
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={values}>
    <ChipComposer ref={ref} secrets={channel(clean)} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>);
  const source = "x\n".repeat(count - 1) + "x";
  paste(source);
  if (action === "menu") fireEvent.click(await screen.findByRole("button", { name: /Attach as inline text/ }));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(upload).toHaveBeenCalledTimes(action === "file" ? 1 : 0);
  expect(ref.current!.getSnapshot().text.trim()).toBe(action === "file" ? saved.uri : source);
  expect(!!screen.queryByRole("button", { name: "Paste1" })).toBe(action === "menu");
});

it("does not send image-looking clipboard text to a remote resolver without consent", async () => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), resolve = vi.fn(async (_value: string) => undefined);
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={false} resolveImagePaste={resolve} importAttachment={vi.fn()} />
  </InputPreferencesContext.Provider></I18nProvider>);
  paste(text + ".png");
  await screen.findByRole("button", { name: /Attach as inline text/ });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  paste("photo.png");
  const confirm = await screen.findByRole("button", { name: /Send and resolve image paths/ });
  expect(screen.getByRole("dialog").textContent).toContain("studio.example:7443");
  expect(ref.current!.getSnapshot().text).toBe("");
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith("photo.png");
});

it("uses the current language for the fallback capsule after upload failure", async () => {
  const ref = createRef<ChipComposerHandle>(), failed = Promise.withResolvers<typeof saved>(), onError = vi.fn();
  const secrets = channel(clean), upload = vi.fn(() => failed.promise);
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={secrets} onError={onError} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>;
  const view = render(page("zh"));
  paste();
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  view.rerender(page("en"));
  await act(async () => { failed.reject(new Error("failed")); await ref.current!.waitForAttachments?.(); });
  expect(onError).toHaveBeenCalledWith(expect.stringContaining("attached as inline chip"));
  expect(screen.getByRole("button", { name: "Paste1" })).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByRole("button", { name: "粘贴1" })).toBeTruthy();
  expect(ref.current!.getSnapshot().text.trim()).toBe("one\ntwo\nthree");
});

const token = "ghp_" + "aB3x9kQ7".repeat(5);
it.each(["plain", "html", "custom", "partially protected"])("rejects an unprotected sensitive %s run after remote consent", async format => {
  vi.stubGlobal("OMP_STUDIO_WEB_ENTRY", true);
  const ref = createRef<ChipComposerHandle>(), onChange = vi.fn();
  const partial = format === "partially protected";
  const detect = vi.fn(async (_name: string, input: { text: string }) => partial && input.text === "first"
    ? { detected: true, richText: [{ type: "secret", id: "e-unit", ephemeral: true }], atoms: [] }
    : clean());
  render(<I18nProvider forcedLanguage="en"><ChipComposer ref={ref} secrets={channel(detect)} onChange={onChange} /></I18nProvider>);
  const editor = screen.getByRole("textbox");
  editor.focus();
  editor.textContent = "KEEP";
  fireEvent.input(editor);
  const data: Record<string, string> = { "text/plain": format === "custom" || partial ? "copied text" : token };
  if (format === "html") data["text/html"] = `<p>before</p><img src="file:///image.png"><b>${token}</b>`;
  if (format === "custom" || partial) data[RICH_TEXT_CLIPBOARD_TYPE] = JSON.stringify({
    version: 1, richText: ["first", { type: "paste", n: 1, content: [{ type: "md", data: token }] }],
  });
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => data[type] ?? "" } });
  const consent = await screen.findByRole("button", { name: /Send for secret protection/ });
  expect(detect).not.toHaveBeenCalled();
  fireEvent.click(consent);
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(detect).toHaveBeenCalledWith("secrets.detectPaste", expect.objectContaining({ text: expect.stringContaining(token) }));
  expect(editor.textContent).toBe("KEEP");
  expect(JSON.stringify(onChange.mock.calls)).not.toContain(token);
  expect(ref.current!.getSnapshot().text).toBe("KEEP");
  expect(screen.getByRole("status").textContent).toContain("Secret detection unavailable");
});
it.each([
  ["token", "disabled", token],
  ["token", "over limit", token],
  ["URL password", "over limit", "1.https://user:example-only-password@example.invalid"],
] as const)("does not write a locally detected %s when protection is %s", async (_kind, mode, sensitive) => {
  const ref = createRef<ChipComposerHandle>(), detect = vi.fn(clean), upload = vi.fn();
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={preferences}>
    <ChipComposer ref={ref} secrets={channel(detect)} importAttachment={upload} />
  </InputPreferencesContext.Provider></I18nProvider>);
  paste(`first\n${sensitive}\n` + "row text\n".repeat(mode === "disabled" ? 1 : 18000));
  await act(async () => { await ref.current!.waitForAttachments?.(); });
  expect(screen.getByRole("status").textContent).toContain("Secret detection unavailable");
  expect(ref.current!.getSnapshot().text).toBe("");
  expect(upload).not.toHaveBeenCalled();
  expect(detect).toHaveBeenCalledTimes(mode === "disabled" ? 1 : 0);
});
