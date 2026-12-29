import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { CHAT_WORKSPACE_ID, type StudioClient } from "@omp-studio/client-contract";
import { Runtime195Provider } from "../client/Runtime195Context";
import { resolveRuntimeCapabilities } from "../client/runtimeCapabilities";
import { filePanelDrop } from "../files/fileCapsule";
import { inputMode } from "./inputMode";
import { snapshotFromEditorFill } from "../conversation/userMessageRestore";
import { PreviewModeProvider } from "../preview/PreviewContext";

import { ChipComposer, type ChipComposerHandle } from "./ChipComposer";
import { PasteChipPreview } from "./PasteChipPreview";
import { CHIP_SCROLL_FADE_PX, CHIP_SCROLL_PX_PER_SEC, chipScrollMotion, insertPlainText } from "./editorDom";
import { DICTATION_HOLD_DELAY_MS } from "./dictationKeyboard";
import type { ComposerDictationBinding } from "./dictationTypes";
import type { GitHubReferenceSnapshot } from "./githubReference";
import type { GitCommitReferenceSnapshot } from "./gitCommitReference";
import { splitChipLabel, type PromptImage } from "./types";
import { I18nProvider } from "../i18n";
import * as ingest from "./ingest";
import { dragComposerCapsule } from "./capsuleDrag";
import { SpatialHitIndex } from "../dock/interaction/SpatialHitIndex";
import { PreviewFileTree } from "../preview/surfaces";
import { DEFAULT_INPUT_PREFERENCES, InputPreferencesContext } from "./InputPreferences";

it.each(["!example", "$ example", "? question", "/clear"])("keeps restored prose %s literal until the control prefix is removed", text => {
  const ref = createRef<ChipComposerHandle>();
  render(<ChipComposer ref={ref} />);
  act(() => ref.current!.setSnapshot(snapshotFromEditorFill({ text }, "session", false)));
  expect(ref.current!.getSnapshot().doc.literal).toBe(true);
  const editor = editorOf();
  editor.textContent = "plain text";
  fireEvent.input(editor);
  expect(ref.current!.getSnapshot().doc.literal).toBeUndefined();
});

it.each(["wrapped", "inline", "editable", "file"])("large paste supports %s after secret detection", async choice => {
  const ref = createRef<ChipComposerHandle>();
  const importAttachment = vi.fn(async () => ({ uri: "local://notes.md", path: "notes.md" }));
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={{ ...DEFAULT_INPUT_PREFERENCES, "paste.largeMenuThreshold": 3 }}>
    <ChipComposer ref={ref} secrets={passthroughSecrets()} importAttachment={importAttachment} />
  </InputPreferencesContext.Provider></I18nProvider>);
  const editor = editorOf(); editor.focus(); stubNativeEditing(editor);
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? "line one\nline two\nline three\nline four" : "" } });
  // The menu cannot open until the cold-draft detector has loaded.
  await act(async () => { await import("@omp-vendor/secrets-detect"); });
  const names = { wrapped: /Attach as wrapped block/, inline: /Attach as inline text/, editable: /Insert editable text/, file: /Save as session file/ };
  fireEvent.click(await screen.findByRole("button", { name: names[choice as keyof typeof names] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain(choice === "file" ? "local://notes.md" : "line one"));
  if (choice === "wrapped" || choice === "inline") {
    expect(ref.current!.getSnapshot().richText).toContainEqual(expect.objectContaining({ type: "paste", wrapped: choice === "wrapped" }));
    fireEvent.click(screen.getByRole("button", { name: "Paste1" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Expand/ }));
    await waitFor(() => expect(ref.current!.getSnapshot().doc.nodes.some(n => n.type === "chip" && n.chip.kind === "paste")).toBe(false));
  }
});

it("secret-bearing large pastes never offer a plain file and preview does not reveal the value", async () => {
  const ref = createRef<ChipComposerHandle>();
  const query = vi.fn(async () => ({ detected: true, richText: ["safe\n", { type: "secret", id: "protected", ephemeral: true, ref: "hidden" }], atoms: [] }));
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={{ ...DEFAULT_INPUT_PREFERENCES, "paste.largeMenuThreshold": 2 }}>
    <ChipComposer ref={ref} secrets={{ sessionId: "s", client: { query: query as unknown as StudioClient["query"] } }} importAttachment={vi.fn()} />
  </InputPreferencesContext.Provider></I18nProvider>);
  const editor = editorOf(); editor.focus();
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? "safe\nprivate-value\nend" : "" } });
  const choice = await screen.findByRole("button", { name: /Attach as inline text/ });
  expect(screen.queryByRole("button", { name: /Save as session file/ })).toBeNull();
  fireEvent.click(choice);
  fireEvent.click(await screen.findByRole("button", { name: "Paste1" }));
  expect((await screen.findByRole("dialog")).textContent).not.toContain("private-value");
  expect(screen.getByRole("dialog").textContent).toContain("Protected secret");
});

it("imports audio once and keeps the attachment identity through mounted language changes", async () => {
  const ref = createRef<ChipComposerHandle>();
  const uri = "local://attachment-1d183062-a93e-433a-8977-bafef43ccdd1.wav";
  const importAudio = vi.fn(async () => ({ uri, path: "/local/voice.wav" }));
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <ChipComposer ref={ref} secrets={false} importAudio={importAudio} />
  </I18nProvider>;
  const view = render(page("zh"));
  const editor = editorOf();
  editor.focus();
  fireEvent.paste(editor, { clipboardData: { files: [new File(["voice"], "voice.wav", { type: "audio/wav" })], getData: () => "" } });
  await waitFor(() => expect(editor.textContent).toContain("音频1"));
  const snapshot = ref.current!.getSnapshot();
  expect(snapshot.text).toContain("$$AUD1$$");
  expect(snapshot.richText).toContainEqual({ type: "audio", n: 1, link: uri });
  expect(snapshot.images).toEqual([]);
  view.rerender(page("en"));
  expect(editor.textContent).toContain("Audio1");
  view.rerender(page("zh"));
  expect(editor.textContent).toContain("音频1");
  expect(ref.current!.getSnapshot().text).toEqual(snapshot.text);
  expect(importAudio).toHaveBeenCalledOnce();
});

it("cancelling a pending video chip aborts the upload and never inserts its late result", async () => {
  const ref = createRef<ChipComposerHandle>();
  const pending = Promise.withResolvers<{ uri: string; path: string }>();
  let signal: AbortSignal | undefined;
  const importAttachment = vi.fn((_name: string, _data: string, options?: { signal?: AbortSignal }) => { signal = options?.signal; return pending.promise; });
  render(<I18nProvider forcedLanguage="en"><ChipComposer ref={ref} secrets={false} importAttachment={importAttachment} /></I18nProvider>);
  const editor = editorOf(); editor.focus();
  fireEvent.paste(editor, { clipboardData: { files: [new File(["video"], "clip.mp4", { type: "video/mp4" })], getData: () => "" } });
  await waitFor(() => expect(importAttachment).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Cancel clip.mp4" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve({ uri: "local://clip.mp4", path: "clip.mp4" }));
  expect(ref.current!.getSnapshot().doc.nodes.some(n => n.type === "chip")).toBe(false);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(globalThis, "ompStudioChrome");
  window.history.replaceState({}, "", "/");
});

it("switches draft image labels without changing text, image bytes, or sending", () => {
  const ref = createRef<ChipComposerHandle>();
  const submit = vi.fn();
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ChipComposer ref={ref} onSubmit={submit} /></I18nProvider>;
  const { container, rerender } = render(view("zh"));
  const image: PromptImage = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" };
  act(() => ref.current!.setSnapshot({ text: "[图1]", images: [image], doc: { nodes: [{ type: "chip", chip: { id: "image-1", kind: "image", label: "图1", image } }] } }));
  const before = ref.current!.getSnapshot();
  rerender(view("en"));
  expect(container.textContent).toContain("Img1");
  expect(ref.current!.getSnapshot().text).toBe(before.text);
  expect(ref.current!.getSnapshot().images).toEqual(before.images);
  expect(submit).not.toHaveBeenCalled();
});

it("restores a background draft without moving focus or the current selection", () => {
  const ref = createRef<ChipComposerHandle>();
  render(<><button type="button">Current control</button><ChipComposer ref={ref} /></>);
  const button = screen.getByRole("button", { name: "Current control" });
  button.focus();
  const range = document.createRange();
  range.selectNodeContents(button);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const anchor = window.getSelection()!.anchorNode;
  act(() => ref.current!.setSnapshot({ text: "saved draft", images: [], doc: { nodes: [{ type: "text", value: "saved draft" }] } }, { preserveFocus: true }));
  expect(document.activeElement).toBe(button);
  expect(window.getSelection()!.anchorNode).toBe(anchor);
  expect(ref.current!.getSnapshot().text).toBe("saved draft");
});

it("adds a GitHub reference at the saved caret without sending, and updates only the same repository reference", () => {
  const ref = createRef<ChipComposerHandle>();
  const send = vi.fn();
  render(<ChipComposer ref={ref} onSubmit={send} />);
  act(() => ref.current!.setSnapshot({ text: "before after", images: [], doc: { nodes: [{ type: "text", value: "before after" }] } }));
  const editor = screen.getByRole("textbox");
  const range = document.createRange(); range.setStart(editor.firstChild!, 7); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  const reference: GitHubReferenceSnapshot = { key: "github.com/a/repo/issue/1", kind: "issue", number: 1, title: "Bug", url: "https://github.com/a/repo/issues/1", updatedAt: "2026-11-01", text: "original body" };
  act(() => ref.current!.insertChip({ kind: "github", label: "Issue #1 Bug", reference }));
  let snapshot = ref.current!.getSnapshot();
  expect(snapshot.doc.nodes[0]).toEqual({ type: "text", value: "before " });
  expect(snapshot.doc.nodes[1]).toMatchObject({ type: "chip", chip: { reference } });
  expect(snapshot.text).toContain("after");
  act(() => ref.current!.insertChip({ kind: "github", label: "Issue #1 Bug", reference: { ...reference, text: "updated body" } }));
  expect(ref.current!.getSnapshot().doc.nodes.filter(node => node.type === "chip")).toHaveLength(1);
  expect(ref.current!.getSnapshot().text).toContain("updated body");
  act(() => ref.current!.insertChip({ kind: "github", label: "Issue #1 Other", reference: { ...reference, key: "github.com/b/repo/issue/1" } }));
  snapshot = ref.current!.getSnapshot();
  expect(snapshot.doc.nodes.filter(node => node.type === "chip")).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
  act(() => ref.current!.setSnapshot(snapshot));
  expect(ref.current!.getSnapshot().text).toBe(snapshot.text);
});

it("adds and updates a commit reference without losing existing text or sending", () => {
  const ref = createRef<ChipComposerHandle>();
  const send = vi.fn();
  render(<ChipComposer ref={ref} onSubmit={send} />);
  act(() => ref.current!.setSnapshot({ text: "before after", images: [], doc: { nodes: [{ type: "text", value: "before after" }] } }));
  const editor = screen.getByRole("textbox");
  const range = document.createRange(); range.setStart(editor.firstChild!, 7); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  const reference: GitCommitReferenceSnapshot = { kind: "commit", key: "repo/abc123", oid: "abc1234", title: "Fix theme", text: "Files: src/app.ts" };
  act(() => ref.current!.insertChip({ kind: "git-commit", label: "Commit abc1234 Fix theme", reference }));
  let snapshot = ref.current!.getSnapshot();
  expect(snapshot.doc.nodes[0]).toEqual({ type: "text", value: "before " });
  expect(snapshot.doc.nodes[1]).toMatchObject({ type: "chip", chip: { kind: "git-commit", reference } });
  expect(snapshot.text).toContain("after");
  act(() => ref.current!.insertChip({ kind: "git-commit", label: "Commit abc1234 Fix theme", reference: { ...reference, text: "Updated files" } }));
  snapshot = ref.current!.getSnapshot();
  expect(snapshot.doc.nodes.filter(node => node.type === "chip")).toHaveLength(1);
  expect(snapshot.text).toContain("Updated files");
  expect(send).not.toHaveBeenCalled();
  act(() => ref.current!.setSnapshot(snapshot));
  expect(ref.current!.getSnapshot().text).toBe(snapshot.text);
});

it("keeps rich paste at its original caret when clipboard image decoding finishes after the caret moves", async () => {
  const ref = createRef<ChipComposerHandle>();
  const send = vi.fn();
  const pending = Promise.withResolvers<PromptImage>();
  const image = png("aW1hZ2U=");
  const readImage = vi.spyOn(ingest, "fileToPromptImage").mockReturnValue(pending.promise);
  try {
    render(<ChipComposer ref={ref} onSubmit={send} secrets={passthroughSecrets()} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "left right");
    selectText(editor.firstChild!, 5);
    const html = '<p><strong>PASTE</strong></p><img src="file:///clipboard.png" alt="picture"><p>TAIL</p>';
    const values = new Map([["text/html", html], ["text/plain", "PASTE TAIL"]]);
    const files = [new File(["bytes"], "clipboard.png", { type: "image/png" })];
    fireEvent.paste(editor, { clipboardData: { files, getData: (type: string) => values.get(type) ?? "" } });
    // Chromium releases clipboard contents as soon as the synchronous event exits.
    values.clear();
    files.splice(0);
    await waitFor(() => expect(readImage).toHaveBeenCalledOnce());
    selectText(editor.firstChild!, 10);
    await act(async () => { pending.resolve(image); });
    await waitFor(() => expect(ref.current!.getSnapshot().images).toEqual([image]));
    const snapshot = ref.current!.getSnapshot();
    const imageIndex = snapshot.doc.nodes.findIndex(node => node.type === "chip" && node.chip.kind === "image");
    const textOf = (nodes: typeof snapshot.doc.nodes) => nodes.map(node => node.type === "text" ? node.value : "").join("");
    const before = textOf(snapshot.doc.nodes.slice(0, imageIndex));
    const after = textOf(snapshot.doc.nodes.slice(imageIndex + 1));
    expect(before, JSON.stringify(snapshot.doc.nodes)).toContain("left **PASTE**");
    expect(before).not.toContain("right");
    expect(after).toContain("TAILright");
    expect(snapshot.images).toEqual([image]);
    expect(send).not.toHaveBeenCalled();
  } finally {
    pending.resolve(image);
    readImage.mockRestore();
  }
});

function png(data: string): PromptImage {
  return { type: "image", mimeType: "image/png", data };
}

function editorOf(): HTMLElement {
  const editor = document.querySelector<HTMLElement>(".chip-composer-editor");
  if (!editor) throw new Error("editor missing");
  return editor;
}

function selectText(node: Node, start: number, end = start): void {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

function stubNativeEditing(editor: HTMLElement): void {
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn((_command: string, _ui: boolean, text: string) => {
    insertPlainText(editor, text);
    fireEvent.input(editor, { inputType: "insertText", data: text });
    return true;
  }) });
}

function binding(): ComposerDictationBinding {
  return { enabled: true, active: false, toggleShortcut: "", onStart: vi.fn(), onStop: vi.fn(), onCancel: vi.fn(), onInterrupt: vi.fn() };
}

// Keyboard/menu/dictation tests seed actual typed input. Clipboard tests below
// explicitly connect the Runtime detection channel and await its result.
function typeText(editor: HTMLElement, text: string): void {
  act(() => insertPlainText(editor, text));
  fireEvent.input(editor, { inputType: "insertText", data: text });
}

function passthroughSecrets() {
  return {
    sessionId: "session-test",
    client: {
      query: vi.fn(async (_name: string, input: { text?: string }) => ({
        detected: false,
        richText: input?.text ? [input.text] : [],
        atoms: [],
      })) as unknown as import("@omp-studio/client-contract").StudioClient["query"],
    },
  };
}

it.each([
  { label: "plain text", plain: "ordinary clipboard text", html: "", expected: "ordinary clipboard text" },
  { label: "HTML", plain: "heading", html: "<h1>heading</h1>", expected: "# heading" },
])("inserts $label after clipboard contents expire during secret detection", async ({ plain, html, expected }) => {
  const ref = createRef<ChipComposerHandle>();
  const pending = Promise.withResolvers<{ detected: boolean; richText: string[]; atoms: [] }>();
  const detect = vi.fn(() => pending.promise);
  const secrets = { sessionId: "session-test", client: { query: detect as unknown as StudioClient["query"] } };
  render(<ChipComposer ref={ref} secrets={secrets} />);
  const editor = editorOf();
  editor.focus();
  const values = new Map([["text/plain", plain], ["text/html", html]]);
  const files: File[] = [];
  fireEvent.paste(editor, { clipboardData: { files, getData: (type: string) => values.get(type) ?? "" } });
  values.clear();
  files.splice(0);
  await waitFor(() => expect(detect).toHaveBeenCalled());
  expect(ref.current!.getSnapshot().text).toBe("");
  await act(async () => { pending.resolve({ detected: false, richText: [plain], atoms: [] }); });
  await waitFor(() => expect(ref.current!.getSnapshot().text).toBe(expected));
});

it("captures plain-only once and leaves the next HTML paste rich while detection is pending", async () => {
  const ref = createRef<ChipComposerHandle>();
  const pending = Promise.withResolvers<{ detected: boolean; richText: string[]; atoms: [] }>();
  const secrets = { sessionId: "session-test", client: { query: vi.fn(() => pending.promise) as unknown as StudioClient["query"] } };
  render(<ChipComposer ref={ref} secrets={secrets} />);
  const editor = editorOf();
  editor.focus();
  fireEvent.keyDown(editor, { key: "v", ctrlKey: true, shiftKey: true });
  const first = new Map([["text/plain", "first"], ["text/html", "<h1>first</h1>"]]);
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => first.get(type) ?? "" } });
  first.clear();
  const second = new Map([["text/plain", "second"], ["text/html", "<h1>second</h1>"]]);
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => second.get(type) ?? "" } });
  second.clear();
  await act(async () => { pending.resolve({ detected: false, richText: [], atoms: [] }); });
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain("# second"));
  expect(ref.current!.getSnapshot().text).toContain("first");
  expect(ref.current!.getSnapshot().text).not.toContain("# first");
});

it.each([false, true])("allows ordinary HTML paste in intentional no-secret/preview mode, preview=%s", async preview => {
  if (preview) window.history.replaceState({}, "", "/?preview=1&marks=off");
  const ref = createRef<ChipComposerHandle>();
  const onError = vi.fn();
  render(<PreviewModeProvider><ChipComposer ref={ref} {...(preview ? {} : { secrets: false as const })} onError={onError} /></PreviewModeProvider>);
  const editor = editorOf();
  editor.focus();
  const values = new Map([["text/plain", "ordinary heading"], ["text/html", "<h1>ordinary heading</h1>"]]);
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => values.get(type) ?? "" } });
  values.clear();
  await waitFor(() => expect(ref.current!.getSnapshot().text).toBe("# ordinary heading"));
  expect(onError).not.toHaveBeenCalled();
  expect(screen.queryByText(/paste not inserted|粘贴未插入/u)).toBeNull();
});

describe("ChipComposer dictation", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "execCommand");
    vi.useRealTimers();
  });

  it("keeps streamed text out of draft notifications and publishes the final doc synchronously once", () => {
    const ref = createRef<ChipComposerHandle>();
    const onChange = vi.fn();
    render(<ChipComposer ref={ref} onChange={onChange} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"before after");
    selectText(editor.firstChild!, 7);
    stubNativeEditing(editor);
    onChange.mockClear();
    act(() => {
      expect(ref.current!.beginDictation("a")).toBe(true);
      ref.current!.updateDictation("a", "你好", " API");
    });
    expect(ref.current!.getSnapshot().text).toBe("before after");
    expect(onChange).not.toHaveBeenCalled();
    expect(editor.querySelector("[data-composer-dictation]")?.textContent).toBe("你好 API");
    act(() => {
      expect(ref.current!.commitDictation("a", "你好 API ")).toEqual({ applied: true, unchanged: true });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.lastCall![0].text).toBe("before 你好 API after");
    });
    expect(ref.current!.getSnapshot()).toEqual(onChange.mock.lastCall![0]);
  });

  it("does not make a partial-only composer nonempty or invoke a persistent change", () => {
    const ref = createRef<ChipComposerHandle>();
    const onChange = vi.fn();
    render(<ChipComposer ref={ref} onChange={onChange} />);
    const editor = editorOf();
    editor.focus();
    selectText(editor, 0);
    act(() => {
      expect(ref.current!.beginDictation("a")).toBe(true);
      ref.current!.updateDictation("a", "", "partial");
    });
    expect(ref.current!.isEmpty()).toBe(true);
    expect(ref.current!.getSnapshot().text).toBe("");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("preserves simultaneous typing at the captured caret and closes automatic-send gate", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"left right");
    selectText(editor.firstChild!, 5);
    stubNativeEditing(editor);
    act(() => ref.current!.beginDictation("a"));
    typeText(editor,"typed ");
    act(() => {
      ref.current!.updateDictation("a", "voice ", "partial");
      expect(ref.current!.commitDictation("a", "voice ")).toEqual({ applied: true, unchanged: false });
    });
    expect(ref.current!.getSnapshot().text).toBe("left voice typed right");
  });

  it("preserves human typing inside the reserved selection by invalidating its async result", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"left selected right");
    selectText(editor.firstChild!, 5, 13);
    stubNativeEditing(editor);
    act(() => ref.current!.beginDictation("a"));
    const selected = [...editor.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === "selected")!;
    selectText(selected, 3);
    act(() => {
      editor.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "typed", bubbles: true, cancelable: true }));
      insertPlainText(editor, "typed");
      fireEvent.input(editor, { inputType: "insertText", data: "typed" });
      expect(ref.current!.commitDictation("a", "voice")).toEqual({ applied: false, unchanged: false });
    });
    expect(ref.current!.getSnapshot().text).toBe("left seltypedected right");
  });

  it.each(["clear", "setSnapshot"] as const)("invalidates late results after external %s without guessing end", (action) => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"original");
    selectText(editor.firstChild!, 2);
    stubNativeEditing(editor);
    act(() => {
      ref.current!.beginDictation("a");
      if (action === "clear") ref.current!.clear();
      else ref.current!.setSnapshot({ text: "new target", images: [], doc: { nodes: [{ type: "text", value: "new target" }] } });
      ref.current!.updateDictation("a", "late", "result");
      expect(ref.current!.commitDictation("a", "late result")).toEqual({ applied: false, unchanged: false });
    });
    expect(ref.current!.getSnapshot().text).toBe(action === "clear" ? "" : "new target");
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("keeps normal short Space and native hold/keyup through an imperative binding", () => {
    vi.useFakeTimers();
    const ref = createRef<ChipComposerHandle>();
    const dictation = binding();
    render(<ChipComposer ref={ref} />);
    const editor = editorOf();
    editor.focus();
    selectText(editor, 0);
    stubNativeEditing(editor);
    act(() => ref.current!.setDictationBinding(dictation));
    fireEvent.keyDown(editor, { key: " ", code: "Space" });
    act(() => vi.advanceTimersByTime(100));
    fireEvent.keyUp(document, { key: " ", code: "Space" });
    expect(ref.current!.getSnapshot().text).toBe(" ");
    expect(dictation.onStart).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: " ", code: "Space" });
    act(() => vi.advanceTimersByTime(DICTATION_HOLD_DELAY_MS));
    fireEvent.keyDown(editor, { key: " ", code: "Space", repeat: true });
    fireEvent.keyUp(document, { key: " ", code: "Space" });
    expect(dictation.onStart).toHaveBeenCalledExactlyOnceWith("hold");
    expect(dictation.onStop).toHaveBeenCalledTimes(1);
    expect(ref.current!.getSnapshot().text).toBe(" ");
  });

  it("active dictation stops on Enter/Ctrl+Enter rather than sending or accepting unfinished commands", () => {
    const dictation = { ...binding(), active: true };
    const onSubmit = vi.fn(), onFollowUp = vi.fn(), onRunCommand = vi.fn();
    render(<ChipComposer dictation={dictation} onSubmit={onSubmit} onFollowUp={onFollowUp} onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/model");
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(editor, { key: "Enter", repeat: true });
    expect(dictation.onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onFollowUp).not.toHaveBeenCalled();
    expect(onRunCommand).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(dictation.onCancel).toHaveBeenCalledTimes(1);
  });

  it("leaves slash menu and IME candidate Space priority unchanged", () => {
    vi.useFakeTimers();
    const dictation = binding();
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} dictation={dictation} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/model");
    fireEvent.keyDown(editor, { key: " ", code: "Space" });
    act(() => vi.advanceTimersByTime(1000));
    expect(dictation.onStart).not.toHaveBeenCalled();
    act(() => ref.current!.clear());
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: " ", code: "Space", keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: " ", code: "Space" });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.keyUp(document, { key: " ", code: "Space" });
    expect(dictation.onStart).not.toHaveBeenCalled();
    expect(ref.current!.getSnapshot().text).toBe("");
  });
});

describe("chipScrollMotion", () => {
  it("does not move a name that already fits", () => {
    expect(chipScrollMotion(80, 90)).toEqual({ distance: 0, durationSec: 0 });
  });

  it("scales duration with overflow so a longer name still reaches the end", () => {
    const short = chipScrollMotion(120, 80);
    const long = chipScrollMotion(200, 80);
    expect(short.distance).toBe(40 + CHIP_SCROLL_FADE_PX);
    expect(long.distance).toBe(120 + CHIP_SCROLL_FADE_PX);
    expect(short.durationSec).toBe(short.distance / CHIP_SCROLL_PX_PER_SEC);
    expect(long.durationSec).toBeCloseTo(short.durationSec * (long.distance / short.distance));
    expect(long.durationSec).toBeGreaterThan(short.durationSec);
  });
});

describe("splitChipLabel", () => {
  it("pins the last real extension and leaves dotfiles whole", () => {
    expect(splitChipLabel("conversationViewModel.ts")).toEqual({ stem: "conversationViewModel", ext: ".ts" });
    expect(splitChipLabel("foo.d.ts")).toEqual({ stem: "foo.d", ext: ".ts" });
    expect(splitChipLabel(".gitignore")).toEqual({ stem: ".gitignore", ext: "" });
    expect(splitChipLabel("src")).toEqual({ stem: "src", ext: "" });
    expect(splitChipLabel("图1")).toEqual({ stem: "图1", ext: "" });
  });
});

describe("draft skill references", () => {
  const loadSkills = async () => ["review-pr", "review", "plugin/review~2"].map(name =>
    ({ kind: "skill" as const, id: "skill:" + name, label: name, name }));

  it("keeps typing editable until confirmation, then sends the same token as a drawer chip", async () => {
    const ref = createRef<ChipComposerHandle>();
    const submit = vi.fn(() => ref.current!.getSnapshot().text);
    const onDraftSkillsChange = vi.fn();
    render(<ChipComposer ref={ref} loadSkills={loadSkills} onSubmit={submit} onDraftSkillsChange={onDraftSkillsChange} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/");
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/skill:/ }));
    await screen.findByRole("option", { name: "review" });
    typeText(editor, "review");
    expect(editor.querySelector(".cm-chip")).toBeNull();
    expect(onDraftSkillsChange).toHaveBeenLastCalledWith(new Set());
    typeText(editor, "-pr");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    expect(onDraftSkillsChange).toHaveBeenLastCalledWith(new Set(["review-pr"]));
    expect(ref.current!.getSnapshot().richText).toContainEqual({ type: "skill", name: "review-pr" });
    typeText(editor, "check");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(submit).toHaveReturnedWith("/skill:review-pr check");
  });

  it("converts a delimited name, preserves the caret and removes the existing reference via keyboard", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} loadSkills={loadSkills} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "use /skill:review");
    await screen.findByRole("option", { name: "review" });
    typeText(editor, " ");
    expect(editor.querySelector(".cm-chip-skill")).toBeTruthy();
    typeText(editor, "here /skill:rev");
    const remove = await screen.findByRole("button", { name: "从当前草稿移除 review" });
    expect(remove).toBeTruthy();
    fireEvent.keyDown(editor, { key: "Delete", shiftKey: true });
    typeText(editor, "end");
    expect(ref.current!.getSnapshot().text).toBe("use here end");
  });

  it("separates drawer skills from the preceding word and supports removing them in the picker", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} loadSkills={loadSkills} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "body");
    act(() => ref.current!.insertChip({ kind: "skill", label: "review", name: "review" }));
    expect(ref.current!.getSnapshot().text).toBe("body /skill:review ");
    typeText(editor, "/skill:");
    fireEvent.click(await screen.findByRole("button", { name: "从当前草稿移除 review" }));
    expect(ref.current!.getSnapshot().text.trim()).toBe("body");
  });

  it("pastes namespaced skills, leaves unknown names alone and removes both raw and chip forms", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} loadSkills={loadSkills} secrets={false} />);
    const editor = editorOf();
    editor.focus();
    const text = "check /skill:missing and /skill:plugin/review~2";
    fireEvent.paste(editor, { clipboardData: { files: [], getData: (key: string) => key === "text/plain" ? text : "" } });
    await waitFor(() => expect(editor.querySelectorAll(".cm-chip-skill")).toHaveLength(1));
    expect(ref.current!.getSnapshot().text).toBe(text + " ");
    typeText(editor, "/skill:plugin/");
    typeText(editor, "review~2");
    act(() => ref.current!.removeSkillChip("plugin/review~2"));
    expect(ref.current!.getSnapshot().text.trim()).toBe("check /skill:missing and");
    expect(ref.current!.getSnapshot().richText).toBeUndefined();
  });

  it("removes an @ selection from the same draft after switching languages", async () => {
    const ref = createRef<ChipComposerHandle>();
    const view = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
      <ChipComposer ref={ref} loadSkills={loadSkills} loadMentions={loadSkills} />
    </I18nProvider>;
    const { rerender } = render(view("zh"));
    const editor = editorOf();
    editor.focus();
    typeText(editor, "@rev");
    fireEvent.mouseDown(await screen.findByRole("option", { name: "review" }));
    typeText(editor, "@rev");
    await screen.findByRole("button", { name: "从当前草稿移除 review" });
    rerender(view("en"));
    expect(await screen.findByRole("button", { name: "Remove review from current draft" })).toBeTruthy();
    rerender(view("zh"));
    fireEvent.click(await screen.findByRole("button", { name: "从当前草稿移除 review" }));
    expect(ref.current!.getSnapshot().text.trim()).toBe("");
  });

  it("does not convert a restored draft using the previous session's late results", async () => {
    const ref = createRef<ChipComposerHandle>();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof loadSkills>>>();
    const text = "check /skill:review and /skill:review-pr";
    const view = (ownerKey: string, loader: typeof loadSkills) => <ChipComposer ref={ref}
      ownerKey={ownerKey} ownerDraft={{ text, images: [], doc: { nodes: [{ type: "text", value: text }] } }}
      loadSkills={loader} />;
    const { rerender } = render(view("old", () => pending.promise));
    rerender(view("current", async () => []));
    await act(async () => pending.resolve(await loadSkills()));
    expect(editorOf().querySelector(".cm-chip")).toBeNull();
    act(() => ref.current!.removeSkillChip("review"));
    expect(ref.current!.getSnapshot().text).toBe("check and /skill:review-pr");
    rerender(view("restored", loadSkills));
    await waitFor(() => expect(editorOf().querySelectorAll(".cm-chip-skill")).toHaveLength(2));
    expect(ref.current!.getSnapshot().text.trimEnd()).toBe(text);
    typeText(editorOf(), "now");
    expect(ref.current!.getSnapshot().text).toBe(text + " now");
  });

  it("converts on blur after IME composition and ignores unrelated commands and local input", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} loadSkills={loadSkills} />);
    const editor = editorOf();
    editor.focus();
    fireEvent.compositionStart(editor);
    typeText(editor, "/skill:review");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.compositionEnd(editor);
    await screen.findByRole("option", { name: "review" });
    fireEvent.blur(editor);
    expect(editor.querySelector(".cm-chip-skill")).toBeTruthy();
    for (const prefix of ["!echo", "$ print", "/compact", "https://example.org"]) {
      const text = prefix + " /skill:review";
      const raw = prefix.startsWith("https") ? text.replace(" /", "/") : text;
      act(() => ref.current!.setSnapshot({ text: raw, doc: { nodes: [{ type: "text", value: raw }] }, images: [] }));
      act(() => ref.current!.removeSkillChip("review"));
      expect(ref.current!.getSnapshot().text).toBe(raw);
    }
  });
});

describe("ChipComposer", () => {
  it("keeps the editor editable while submission is gated", () => {
    const onSubmit = vi.fn();
    render(<ChipComposer placeholder="msg" submitDisabled onSubmit={onSubmit} />);
    const editor = editorOf();
    expect(editor.getAttribute("contenteditable")).toBe("true");
    editor.focus();
    editor.textContent = "typed";
    fireEvent.input(editor, { inputType: "insertText", data: "typed" });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.textContent).toBe("typed");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("opens the command menu from a leading slash and does not insert a skill chip", async () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    act(() => {
      ref.current?.openCommandMenu();
    });
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    const modelOption = screen.getByRole("option", { name: /\/model\b/ });
    expect(modelOption.textContent?.startsWith("/model")).toBe(true);
    expect(modelOption.textContent?.startsWith("//")).toBe(false);
    fireEvent.mouseDown(modelOption);
    expect(onRunCommand).toHaveBeenCalledWith(expect.objectContaining({ name: "model" }), "");
    expect(ref.current?.getSnapshot().text).toBe("");
  });

  it("keeps an existing draft when /model runs from the overlay menu", () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "keep this draft");
    act(() => {
      ref.current?.openCommandMenu();
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/model\b/ }));
    expect(onRunCommand).toHaveBeenCalledWith(expect.objectContaining({ name: "model" }), "");
    expect(ref.current?.getSnapshot().text).toBe("keep this draft");
  });

  it("inserts a mode capsule from the overlay menu and keeps the draft", () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "keep this draft");
    act(() => {
      ref.current?.openCommandMenu();
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/fast/ }));
    expect(onRunCommand).not.toHaveBeenCalled();
    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).toBe("keep this draft");
    expect(snapshot?.doc.nodes.some((node) => node.type === "chip" && node.chip.kind === "mode" && node.chip.name === "fast")).toBe(true);
    expect(editorOf().querySelector(".cm-chip-mode .cm-chip-clip")?.textContent).toBe("fast");
    expect(editorOf().querySelector(".cm-chip-mode > .icon")).toBeNull();
  });

  it("shows a rejected mode chip without offering to send its arguments as a plain prompt", () => {
    const ref = createRef<ChipComposerHandle>();
    const editor = (issue?: string) => <I18nProvider forcedLanguage="en">
      <ChipComposer ref={ref} slashIssue={issue} onSubmitAsText={vi.fn()} />
    </I18nProvider>;
    const view = render(editor());
    act(() => {
      ref.current!.insertChip({ kind: "mode", label: "fast", name: "fast" });
      ref.current!.insertText("ultra");
    });
    view.rerender(editor("Remove other modes or attachments first."));
    expect(screen.getByRole("alert").textContent).toContain("Remove other modes");
    expect(screen.queryByRole("button", { name: "Send as text" })).toBeNull();
    expect(ref.current!.getSnapshot().text.trim()).toBe("ultra");
  });

  it("replaces a conflicting plan capsule with vibe", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "mode", label: "plan", name: "plan" });
      ref.current?.insertChip({ kind: "mode", label: "vibe", name: "vibe" });
    });
    const modes = (ref.current?.getSnapshot().doc.nodes ?? [])
      .filter((node) => node.type === "chip" && node.chip.kind === "mode")
      .map((node) => (node.type === "chip" ? node.chip.name : undefined));
    expect(modes).toEqual(["vibe"]);
  });

  it("opens /compact arguments independently and restores the draft on Escape", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "keep this draft");
    act(() => {
      ref.current?.openCommandMenu();
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/compact/ }));
    const args = screen.getByRole("textbox", { name: "指令参数" });
    fireEvent.change(args, { target: { value: "retain the decisions" } });
    expect(ref.current?.getSnapshot().text).toBe("keep this draft");
    fireEvent.keyDown(args, { key: "Escape" });
    expect(document.activeElement).toBe(editor);
    expect(ref.current?.getSnapshot().text).toBe("keep this draft");
  });

  it("keeps the instruction after a typed /fast when the menu inserts a capsule", () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/fast");
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/fast/ }));
    typeText(editor,"帮我加速");
    expect(onRunCommand).not.toHaveBeenCalled();
    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).toBe("帮我加速");
    expect(snapshot?.doc.nodes.some((node) => node.type === "chip" && node.chip.kind === "mode" && node.chip.name === "fast")).toBe(true);
  });

  it("runs /fresh from the overlay menu and keeps the draft", () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "keep this draft");
    act(() => {
      ref.current?.openCommandMenu();
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/fresh/ }));
    expect(onRunCommand).toHaveBeenCalledWith(expect.objectContaining({ name: "fresh" }), "");
    expect(ref.current?.getSnapshot().text).toBe("keep this draft");
  });

  it("only completes a leading prefix and never runs an inline mention on ordinary Enter", () => {
    const ref = createRef<ChipComposerHandle>(), onRunCommand = vi.fn(), onSubmit = vi.fn();
    render(<ChipComposer ref={ref} onRunCommand={onRunCommand} onSubmit={onSubmit} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/clea");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(ref.current!.getSnapshot().text).toBe("/clear");
    expect(onRunCommand).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    act(() => ref.current!.clear());
    typeText(editor, "请解释 /clear");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onRunCommand).not.toHaveBeenCalled();
    expect(ref.current!.getSnapshot().text).toBe("请解释 /clear");
  });

  it("preserves a cancelled command and edits made while an earlier command was running", async () => {
    const ref = createRef<ChipComposerHandle>();
    let settle!: (ok: boolean) => void;
    const run = () => new Promise<boolean>(resolve => { settle = resolve; });
    render(<ChipComposer ref={ref} onRunCommand={run} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/clear");
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/clear/ }));
    await act(async () => settle(false));
    expect(ref.current!.getSnapshot().text).toBe("/clear");
    act(() => ref.current!.openCommandMenu());
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/clear/ }));
    typeText(editor, " keep");
    await act(async () => settle(true));
    expect(ref.current!.getSnapshot().text).toBe("/clear keep");
  });

  it("leaves attached files in the draft and retains arguments while a rejected command is corrected", async () => {
    const ref = createRef<ChipComposerHandle>();
    const run = vi.fn(async (_item: unknown, args: string) => args === "second");
    render(<ChipComposer ref={ref} onRunCommand={run} />);
    act(() => ref.current!.insertChip({ kind: "file", path: "notes.md", label: "notes.md" }));
    const initial = ref.current!.getSnapshot();
    act(() => ref.current!.openCommandMenu());
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/compact/ }));
    const args = screen.getByRole("textbox", { name: "指令参数" }) as HTMLTextAreaElement;
    fireEvent.change(args, { target: { value: "first" } });
    await act(async () => { fireEvent.keyDown(args, { key: "Enter" }); });
    expect(args.value).toBe("first");
    expect(ref.current!.getSnapshot()).toEqual(initial);
    fireEvent.change(args, { target: { value: "second" } });
    await act(async () => { fireEvent.keyDown(args, { key: "Enter" }); });
    expect(screen.queryByRole("textbox", { name: "指令参数" })).toBeNull();
    expect(ref.current!.getSnapshot()).toEqual(initial);
  });

  it.each(["! echo /clear", "$ print /clear", "? explain /clear", "/usr/local/bin"])(
    "does not hijack slash text in another input mode or path: %s", text => {
      const run = vi.fn();
      render(<ChipComposer onRunCommand={run} />);
      const editor = editorOf();
      editor.focus();
      typeText(editor, text);
      expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
      fireEvent.keyDown(editor, { key: "Enter" });
      expect(run).not.toHaveBeenCalled();
    });

  it("reopens completion when replacing an earlier completed command", () => {
    render(<ChipComposer />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/guid");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.textContent).toBe("/guided-goal ");
    editor.textContent = "";
    typeText(editor, "/compac");
    fireEvent.keyDown(editor, { key: "Tab" });
    expect(editor.textContent).toBe("/compact ");
  });

  it("still consumes a typed /model line after it runs", () => {
    const ref = createRef<ChipComposerHandle>();
    const onRunCommand = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onRunCommand={onRunCommand} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/model");
    fireEvent.mouseDown(screen.getByRole("option", { name: /\/model\b/ }));
    expect(onRunCommand).toHaveBeenCalledWith(expect.objectContaining({ name: "model" }), "");
    expect(ref.current?.getSnapshot().text).toBe("");
  });

  it("keeps a mid-sentence slash as text instead of a command menu", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "see src/app");
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    expect(ref.current?.getSnapshot().text).toBe("see src/app");
  });

  it("does not open the command menu when slash is not the first character", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "a/model");
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    act(() => {
      ref.current?.openCommandMenu();
    });
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    expect(ref.current?.getSnapshot().text).toBe("a/model");
  });

  it("closes the command menu when clicking outside the editor and popup", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/model");
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    expect(ref.current?.getSnapshot().text).toBe("/model");
    act(() => {
      ref.current?.openCommandMenu();
    });
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
  });

  it.each(["Escape", "outside"])("keeps a dismissed slash closed through typing and refocus (%s)", (close) => {
    const ref = createRef<ChipComposerHandle>();
    render(<><button type="button">Outside</button><ChipComposer ref={ref} /></>);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/mod");
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    if (close === "Escape") fireEvent.keyDown(editor, { key: "Escape" });
    else fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    typeText(editor,"el");
    expect(ref.current!.getSnapshot().text).toBe("/model");
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    screen.getByRole("button", { name: "Outside" }).focus();
    editor.focus();
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    act(() => ref.current!.openCommandMenu());
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    act(() => ref.current!.clear());
    typeText(editor,"/");
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
  });

  it.each([" ", "\n"])("closes completion at a separator and preserves arguments for submission (%j)", (separator) => {
    const ref = createRef<ChipComposerHandle>(), onSubmit = vi.fn();
    render(<ChipComposer ref={ref} onSubmit={onSubmit} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/compact");
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    typeText(editor,separator);
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    typeText(editor,"keep the decisions");
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    if (separator === " ") {
      fireEvent.keyDown(editor, { key: "Enter" });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(ref.current!.getSnapshot().text).toBe("/compact keep the decisions");
    }
  });

  it.each(["click", "Tab"])("closes after argument completion and keeps the subsequent prompt (%s)", (accept) => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/compac");
    if (accept === "Tab") fireEvent.keyDown(editor, { key: "Tab" });
    else fireEvent.mouseDown(screen.getByRole("option", { name: /\/compact/ }));
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    typeText(editor,"keep this context\nthen continue");
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    expect(ref.current!.getSnapshot().text).toBe("/compact keep this context\nthen continue");
  });

  it("closes completion when the caret leaves the command token", () => {
    render(<ChipComposer />);
    const editor = editorOf();
    editor.focus();
    typeText(editor,"/mod");
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    act(() => {
      selectText(editor.firstChild!, 0);
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
  });

  it("serializes file, folder and skill capsules as Runtime tokens", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    ref.current?.insertChip({ kind: "file", label: "App.tsx", path: "apps/renderer/src/App.tsx" });
    ref.current?.insertChip({ kind: "dir", label: "src", path: "apps/renderer/src" });
    ref.current?.insertChip({ kind: "skill", label: "commit-msg", name: "commit-msg" });
    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).toContain("@apps/renderer/src/App.tsx");
    expect(snapshot?.text).toContain("@apps/renderer/src/");
    expect(snapshot?.text).toContain("/skill:commit-msg");
  });

  it("does not open the command menu when a skill capsule is inserted", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "skill", label: "commit-msg", name: "commit-msg" });
    });
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
    expect(ref.current?.getSnapshot().text).toContain("/skill:commit-msg");
    fireEvent.focus(editorOf());
    expect(screen.queryByRole("listbox", { name: "指令" })).toBeNull();
  });

  it("opens a detached command menu over a skill capsule without inserting another slash", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "skill", label: "commit-msg", name: "commit-msg" });
      ref.current?.openCommandMenu();
    });
    expect(screen.getByRole("listbox", { name: "指令" })).toBeDefined();
    expect(ref.current?.getSnapshot().text.trim()).toBe("/skill:commit-msg");
  });

  it("numbers clipboard images as 图N and keeps bytes on the snapshot", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    ref.current?.insertChip({
      kind: "image",
      label: "图1",
      image: { type: "image", mimeType: "image/png", data: "aaa" },
    });
    ref.current?.insertChip({
      kind: "image",
      label: "图2",
      image: { type: "image", mimeType: "image/jpeg", data: "bbb" },
    });
    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).toContain("[图1]");
    expect(snapshot?.text).toContain("[图2]");
    expect(snapshot?.images).toEqual([
      { type: "image", mimeType: "image/png", data: "aaa" },
      { type: "image", mimeType: "image/jpeg", data: "bbb" },
    ]);
  });

  it("adds a clipboard image larger than 8MB as a capsule", async () => {
    const bytes = Uint8Array.of(1, 2, 3, 4);
    const file = new File([bytes], "clip.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: 8 * 1024 * 1024 + 1 });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => Uint8Array.from(bytes).buffer,
    });
    const onError = vi.fn();
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" onError={onError} />);
    fireEvent.paste(editorOf(), {
      clipboardData: {
        files: [file],
        getData: () => "",
      },
    });
    await waitFor(() => {
      expect(ref.current?.getSnapshot().images).toEqual([
        { type: "image", mimeType: "image/png", data: btoa(String.fromCharCode(1, 2, 3, 4)) },
      ]);
    });
    expect(ref.current?.getSnapshot().text).toContain("[图1]");
    expect(onError).not.toHaveBeenCalled();
  });

  it("adds a disk image as a path capsule when preview bytes cannot be read", async () => {
    const file = new File(["x"], "shot.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      value: () => Promise.reject(new Error("unreadable")),
    });
    Object.assign(globalThis, {
      ompStudioChrome: {
        getPathForFile: () => "C:/shots/shot.png",
        resolveDroppedPaths: async () => [
          { ok: true, kind: "image" as const, scope: "absolute" as const, path: "C:/shots/shot.png", name: "shot.png" },
        ],
      },
    });
    const onError = vi.fn();
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" workspaceId="ws-1" onError={onError} />);
    fireEvent.paste(editorOf(), {
      clipboardData: {
        files: [file],
        getData: () => "",
      },
    });
    await waitFor(() => {
      expect(ref.current?.getSnapshot().text).toContain("@C:/shots/shot.png");
    });
    expect(ref.current?.getSnapshot().images).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("serializes a workspace image as @path and does not put preview bytes on the wire", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    ref.current?.insertChip({
      kind: "image",
      label: "logo.png",
      path: "assets/logo.png",
      image: png("aaa"),
    });
    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).toContain("@assets/logo.png");
    expect(snapshot?.text).not.toContain("[图");
    expect(snapshot?.images).toEqual([]);
  });

  it("renumbers image capsules and drops the bytes when one is removed", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
      ref.current?.insertChip({ kind: "image", label: "图", image: png("bbb") });
      ref.current?.insertChip({ kind: "image", label: "图", image: png("ccc") });
    });
    expect(screen.getByLabelText("移除图2")).toBeDefined();
    expect(document.querySelectorAll(".cm-thumbs img")).toHaveLength(3);
    expect(document.querySelector(".cm-thumbs")?.textContent).not.toMatch(/图\d/);

    fireEvent.click(screen.getByLabelText("移除图1"));

    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.images).toEqual([png("bbb"), png("ccc")]);
    expect(snapshot?.text).toContain("[图1]");
    expect(snapshot?.text).toContain("[图2]");
    expect(snapshot?.text).not.toContain("[图3]");
    const labels = [...editorOf().querySelectorAll(".cm-chip-image .cm-chip-clip")].map((el) => el.textContent);
    expect(labels).toEqual(["图1", "图2"]);
    expect(document.querySelectorAll(".cm-thumbs img")).toHaveLength(2);
    expect(document.querySelector(".cm-thumbs")?.textContent).not.toMatch(/图\d/);
  });

  it("keeps the file extension outside the faded stem", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({
        kind: "file",
        label: "conversationViewModel.ts",
        path: "src/conversation/conversationViewModel.ts",
      });
    });
    const chip = editorOf().querySelector(".cm-chip-file");
    expect(chip?.querySelector(".cm-chip-clip .cm-chip-stem")?.textContent).toBe("conversationViewModel");
    expect(chip?.querySelector(".cm-chip-clip .cm-chip-ext")?.textContent).toBe(".ts");
  });

  it("drops a capsule from its inline × and leaves the surrounding text alone", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "file", label: "a.ts", path: "src/a.ts" });
      ref.current?.insertChip({ kind: "file", label: "b.ts", path: "src/b.ts" });
    });

    fireEvent.click(screen.getByLabelText("移除胶囊 a.ts"));

    const snapshot = ref.current?.getSnapshot();
    expect(snapshot?.text).not.toContain("@src/a.ts");
    expect(snapshot?.text).toContain("@src/b.ts");
    expect(editorOf().querySelectorAll(".cm-chip")).toHaveLength(1);
  });

  it("removes every skill capsule with the given name", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "skill", label: "alpha", name: "alpha" });
      ref.current?.insertChip({ kind: "skill", label: "beta", name: "beta" });
      ref.current?.insertChip({ kind: "skill", label: "alpha", name: "alpha" });
    });
    act(() => {
      ref.current?.removeSkillChip("alpha");
    });
    expect(ref.current?.getSnapshot().text).not.toContain("/skill:alpha");
    expect(ref.current?.getSnapshot().text).toContain("/skill:beta");
  });

  it("pastes a path as plain text instead of a capsule", async () => {
    const ref = createRef<ChipComposerHandle>();
    const onChange = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onChange={onChange} secrets={passthroughSecrets()} />);
    const editor = editorOf();
    editor.focus();

    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === "text/plain" ? "apps/renderer/src/App.tsx" : ""),
      },
    });

    await waitFor(() => expect(ref.current?.getSnapshot().text).toBe("apps/renderer/src/App.tsx"));
    expect(editor.querySelector(".cm-chip")).toBeNull();
  });

  it("strips markup from a rich-text paste", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" secrets={passthroughSecrets()} />);
    const editor = editorOf();
    editor.focus();

    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === "text/plain" ? "hello" : "<b onclick=\"x\">hello</b>"),
      },
    });

    await waitFor(() => expect(ref.current?.getSnapshot().text).toBe("hello"));
    expect(editor.querySelector("b")).toBeNull();
  });

  it("folds the toolbar @ into an agent capsule and does not show @", async () => {
    const ref = createRef<ChipComposerHandle>();
    render(
      <ChipComposer
        ref={ref}
        placeholder="msg"
        loadMentions={async () => [
          { kind: "agent", id: "agent:explore", label: "explore", name: "explore", detail: "通用子代理" },
        ]}
      />,
    );

    await act(async () => {
      ref.current?.openMention("@");
    });
    fireEvent.mouseDown(await screen.findByRole("option", { name: /explore/ }));

    const editor = editorOf();
    expect(editor.querySelector(".cm-chip-agent .cm-chip-clip")?.textContent).toBe("explore");
    expect(ref.current?.getSnapshot().text.trim()).toBe("@explore");
    const leftoverAt = [...editor.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").includes("@"),
    );
    expect(leftoverAt).toBe(false);
  });

  it("keeps a scrolled mention list during refresh and only follows keyboard navigation", async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      kind: "model" as const, id: `provider/${index}`, label: `Model ${index}`,
    }));
    const ref = createRef<ChipComposerHandle>();
    const view = render(<ChipComposer ref={ref} loadMentions={async () => rows} />);
    act(() => ref.current!.openMention("@"));
    const first = await screen.findByRole("option", { name: "Model 0" });
    const list = screen.getByRole("listbox");
    list.scrollTop = 160;
    const pending = Promise.withResolvers<typeof rows>();
    view.rerender(<ChipComposer ref={ref} loadMentions={() => pending.promise} />);
    expect(list.contains(first)).toBe(true);
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -160, 200, 32));
    await act(async () => pending.resolve([...rows]));
    expect(list.scrollTop).toBe(160);
    const hovered = screen.getByRole("option", { name: "Model 5" });
    vi.spyOn(hovered, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -8, 200, 32));
    fireEvent.mouseMove(hovered);
    expect(hovered.getAttribute("aria-selected")).toBe("true");
    expect(list.scrollTop).toBe(160);
    const next = screen.getByRole("option", { name: "Model 6" });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 24, 200, 32));
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 48));
    fireEvent.keyDown(editorOf(), { key: "ArrowDown" });
    expect(next.getAttribute("aria-selected")).toBe("true");
    expect(list.scrollTop).toBe(168);
  });

  it("uses mention-read capability for scoped empty hints independently of RichText submission", async () => {
    const ref = createRef<ChipComposerHandle>();
    const loadMentions = vi.fn(async () => []);
    render(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled={false}>
      <ChipComposer ref={ref} secrets={false} nativeMentionsAvailable mentionCatalogAvailable={false} loadMentions={loadMentions} />
    </PreviewModeProvider></I18nProvider>);
    act(() => ref.current!.openMention("@"));
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Git" }));
    expect(await screen.findByText("This Runtime does not support this mention category.")).toBeTruthy();
    expect(loadMentions).toHaveBeenCalled();
  });

  it("opens a preview from a thumbnail and closes it without deleting the chip", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
    });
    fireEvent.click(screen.getByLabelText("预览图1"));
    expect(screen.getByRole("dialog", { name: "预览图1" })).toBeDefined();

    fireEvent.click(screen.getByLabelText("关闭预览"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("预览图1")).toBeDefined();
  });

  it("does not open the preview when the thumbnail remove control is clicked", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
    });
    fireEvent.click(screen.getByLabelText("移除图1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText("预览图1")).toBeNull();
  });

  it("closes the preview on Escape and on the dimmed backdrop", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
    });
    fireEvent.click(screen.getByLabelText("预览图1"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByLabelText("预览图1"));
    const backdrop = document.querySelector(".img-preview-backdrop");
    if (!(backdrop instanceof HTMLElement)) throw new Error("backdrop missing");
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("copies and saves from the preview context menu through desktop chrome", async () => {
    const copyImage = vi.fn(async (_input: { mime: string; bytes: Uint8Array }) => ({ ok: true as const }));
    const saveImage = vi.fn(async (_input: { mime: string; bytes: Uint8Array; suggestedName: string }) => ({ ok: true as const }));
    globalThis.ompStudioChrome = { copyImage, saveImage } as unknown as NonNullable<typeof globalThis.ompStudioChrome>;

    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
    });
    fireEvent.click(screen.getByLabelText("预览图1"));
    fireEvent.contextMenu(screen.getByRole("img", { name: "图1" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    await waitFor(() => {
      expect(copyImage).toHaveBeenCalledTimes(1);
    });
    expect(copyImage.mock.calls[0]?.[0]?.mime).toBe("image/png");
    expect(copyImage.mock.calls[0]?.[0]?.bytes).toBeInstanceOf(Uint8Array);

    fireEvent.contextMenu(screen.getByRole("img", { name: "图1" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "保存" }));
    await waitFor(() => {
      expect(saveImage).toHaveBeenCalledTimes(1);
    });
    expect(saveImage.mock.calls[0]?.[0]?.mime).toBe("image/png");
    expect(saveImage.mock.calls[0]?.[0]?.suggestedName).toBe("图1");
  });

  it("Ctrl+Enter follow-up does not submit or queue, and keeps image bytes on the snapshot", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn();
    const onFollowUp = vi.fn();
    const ref = createRef<ChipComposerHandle>();
    render(
      <ChipComposer
        ref={ref}
        placeholder="msg"
        running
        onSubmit={onSubmit}
        onQueue={onQueue}
        onFollowUp={onFollowUp}
      />,
    );
    act(() => {
      ref.current?.insertChip({ kind: "image", label: "图", image: png("aaa") });
    });
    fireEvent.keyDown(editorOf(), { key: "Enter", ctrlKey: true });
    expect(onFollowUp).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    expect(ref.current?.getSnapshot().images).toEqual([png("aaa")]);
  });

  it("plain Enter while running queues instead of follow-up", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn();
    const onFollowUp = vi.fn();
    render(
      <ChipComposer
        placeholder="msg"
        running
        onSubmit={onSubmit}
        onQueue={onQueue}
        onFollowUp={onFollowUp}
      />,
    );
    const editor = editorOf();
    editor.focus();
    typeText(editor, "later");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onQueue).toHaveBeenCalledTimes(1);
    expect(onFollowUp).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits /btw while running instead of parking it in the queue", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn();
    render(
      <ChipComposer
        placeholder="msg"
        running
        onSubmit={onSubmit}
        onQueue={onQueue}
      />,
    );
    const editor = editorOf();
    editor.focus();
    typeText(editor, "/btw why the rename?");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onQueue).not.toHaveBeenCalled();
  });
  it("restores a normalized image draft with one change publication", () => {
    const ref = createRef<ChipComposerHandle>();
    const onChange = vi.fn();
    render(<ChipComposer ref={ref} placeholder="msg" onChange={onChange} />);
    act(() => ref.current?.setSnapshot({
      text: "stale serialized text",
      images: [],
      doc: { nodes: [
        { type: "text", value: "restored " },
        { type: "chip", chip: { id: "image-a", kind: "image", label: "图99", image: png("YQ==") } },
        { type: "chip", chip: { id: "image-b", kind: "image", label: "图99", image: png("Yg==") } },
      ] },
    }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const restored = onChange.mock.lastCall![0];
    expect(restored.text).toBe("restored [图1] [图2] ");
    expect(restored.images).toEqual([png("YQ=="), png("Yg==")]);
    expect(ref.current?.getSnapshot()).toEqual(restored);
  });

  it("coalesces capsule and width changes into one settled measurement and cancels it on unmount", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    let resize!: ResizeObserverCallback;
    const request = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(callback => {
      const id = ++sequence;
      frames.set(id, callback);
      return id;
    });
    const cancel = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() {} disconnect() {}
    });
    const ref = createRef<ChipComposerHandle>();
    const { unmount } = render(<ChipComposer ref={ref} placeholder="msg" />);
    try {
      act(() => {
        ref.current?.insertChip({ kind: "file", label: "first-long-file.ts", path: "first-long-file.ts" });
        ref.current?.insertChip({ kind: "file", label: "second-long-file.ts", path: "second-long-file.ts" });
        resize([{ contentRect: { width: 320 } }] as ResizeObserverEntry[], {} as ResizeObserver);
      });
      expect(frames.size).toBe(1);
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(0);
      });
      expect(editorOf().querySelectorAll(".cm-chip")).toHaveLength(2);
      expect(frames.size).toBe(0);
      act(() => ref.current?.insertChip({ kind: "image", label: "图", image: png("YQ==") }));
      expect(editorOf().querySelector(".cm-chip-image .cm-chip-clip")?.textContent).toBe("图1");
      expect(frames.size).toBe(1);
      unmount();
      expect(frames.size).toBe(0);
    } finally {
      unmount();
      request.mockRestore();
      cancel.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("does not re-measure capsules for every typed character", () => {
    const ref = createRef<ChipComposerHandle>();
    render(<ChipComposer ref={ref} placeholder="msg" />);
    act(() => { ref.current?.insertChip({ kind: "mode", label: "plan", name: "plan" }); });
    const editor = editorOf();
    // Truncation measurement reads scrollWidth/clientWidth, which forces layout.
    const layoutReads = { box: 0 };
    const descriptors = ["clientWidth", "scrollWidth"].map((name) => [name, Object.getOwnPropertyDescriptor(Element.prototype, name)!] as const);
    for (const [name, original] of descriptors) {
      Object.defineProperty(Element.prototype, name, {
        configurable: true,
        get(this: Element) {
          layoutReads.box += 1;
          return original.get!.call(this);
        },
      });
    }
    try {
      editor.innerHTML = `${editor.innerHTML}a`;
      fireEvent.input(editor);
      layoutReads.box = 0;
      editor.innerHTML = `${editor.innerHTML}b`;
      fireEvent.input(editor);
      expect(layoutReads.box).toBe(0);
    } finally {
      for (const [name, original] of descriptors) Object.defineProperty(Element.prototype, name, original);
    }
  });
});

describe("dragging capsules", () => {
  const under = (elements: () => Element[]) => Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: vi.fn(elements) });
  const caretAt = (pick: (x: number) => Range) => Object.defineProperty(document, "caretRangeFromPoint", { configurable: true, value: vi.fn(pick) });
  afterEach(() => { Reflect.deleteProperty(document, "elementsFromPoint"); Reflect.deleteProperty(document, "caretRangeFromPoint"); vi.unstubAllGlobals(); });
  const mountComposer = () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const ref = createRef<ChipComposerHandle>();
    const change = vi.fn();
    render(<div className="composer"><ChipComposer ref={ref} onChange={change} dropTarget={{ documentId: "doc-a", sessionId: "session-a", fileScope: { targetId: null, workspaceId: "preview-workspace" } }} onCapsuleDrag={(event, chip, target) => dragComposerCapsule(event, chip, target, { store: null, zh: true })} /></div>);
    const editor = screen.getByRole("textbox");
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 220, 45));
    return { ref, change, editor };
  };
  const order = (ref: { current: ChipComposerHandle | null }) => ref.current!.getSnapshot().doc.nodes.map(node => node.type === "chip" ? `[${node.chip.label}]` : node.value).join("");

  it("copies an open image window to the matching input only", () => {
    const { editor, ref } = mountComposer();
    under(() => [editor]);
    const file = { fileId: "photo", targetId: null, scope: "workspace" as const, title: "photo.png", path: "dir/photo.png", workspaceId: "preview-workspace" };
    const point = { x: 10, y: 20 };
    for (const workspaceId of ["elsewhere", file.workspaceId]) {
      const drag = filePanelDrop(document, { ...file, workspaceId }, true)!;
      act(() => { drag.hover(point); drag.drop(point); });
      expect(editor.querySelectorAll(".cm-chip-image")).toHaveLength(workspaceId === file.workspaceId ? 1 : 0);
    }
    expect(ref.current!.getSnapshot().doc.nodes).toContainEqual(expect.objectContaining({ type: "chip", chip: expect.objectContaining({ path: file.path }) }));
    expect(editor.closest("[data-capsule-over]")).toBeNull();
  });

  it("moves a capsule to where it is dropped in the text and keeps the draft in sync", async () => {
    const { ref, change, editor } = mountComposer();
    act(() => ref.current!.setSnapshot({ text: "", images: [], doc: { nodes: [{ type: "chip", chip: { id: "skill-1", kind: "skill", label: "review", name: "review" } }, { type: "text", value: " check this file" }] } }));
    const text = [...editor.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.includes("check")) as Text;
    caretAt(() => { const range = document.createRange(); range.setStart(text, text.data.indexOf(" file")); range.collapse(true); return range; });
    under(() => [editor]);
    const chip = editor.querySelector<HTMLElement>(".cm-chip")!;
    change.mockClear();
    fireEvent.pointerDown(chip, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 80, clientY: 12 });
    expect(chip.classList.contains("is-drag-origin")).toBe(true);
    await waitFor(() => expect(document.querySelector("[data-capsule-over]")).not.toBeNull());
    fireEvent.pointerUp(window, { clientX: 80, clientY: 12 });
    expect(order(ref)).toBe("check this [review] file");
    expect(chip.classList.contains("is-drag-origin")).toBe(false);
    expect(change).toHaveBeenCalled();
  });

  it("tracks the insertion caret across the editor and accepts a quick capsule reorder", () => {
    const { ref, editor } = mountComposer();
    act(() => ref.current!.setSnapshot({ text: "", images: [], doc: { nodes: [
      { type: "chip", chip: { id: "skill-1", kind: "skill", label: "review", name: "review" } },
      { type: "text", value: " check this file" },
    ] } }));
    const text = [...editor.childNodes].find(node => node.textContent?.includes("check")) as Text;
    caretAt(x => {
      const range = document.createRange();
      range.setStart(text, text.data.indexOf(x < 100 ? " this" : " file"));
      range.collapse(true);
      return Object.assign(range, { getClientRects: () => [new DOMRect(x, 8, 0, 20)] });
    });
    const caret = document.querySelector<HTMLElement>(".cm-drop-caret")!;
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(editor.querySelector(".cm-chip")!, { button: 0, clientX: 10, clientY: 10 });
      for (const x of [70, 140]) {
        fireEvent.pointerMove(window, { clientX: x, clientY: 12 });
        act(() => vi.advanceTimersToNextFrame());
        expect(caret.style.transform).toBe(`translate(${x - 1}px, 8px)`);
      }
      fireEvent.pointerUp(window, { clientX: 140, clientY: 12 });
      expect(order(ref)).toBe("check this [review] file");
      expect(caret.classList.contains("is-visible")).toBe(false);
    } finally {
      fireEvent.keyDown(window, { key: "Escape" });
      vi.useRealTimers();
    }
  });

  it("puts the capsule back when the drag is cancelled", () => {
    const { ref, editor } = mountComposer();
    act(() => ref.current!.setSnapshot({ text: "", images: [], doc: { nodes: [{ type: "chip", chip: { id: "skill-1", kind: "skill", label: "review", name: "review" } }, { type: "text", value: " check" }] } }));
    under(() => [editor]);
    const before = order(ref);
    fireEvent.pointerDown(editor.querySelector(".cm-chip")!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 80, clientY: 12 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(order(ref)).toBe(before);
    expect(document.querySelector(".capsule-ghost")).toBeNull();
  });

  it("does not add the same conversation twice and never targets the box's own conversation", () => {
    const { ref, editor } = mountComposer();
    under(() => [editor]);
    const targetFor = (sessionId: string) => {
      const index = new SpatialHitIndex({ surface: document, composer: { sessionId } }, () => {});
      index.hit({ x: 1, y: 1 }, false, 0);
      const result = index.hit({ x: 1, y: 1 }, false, 120);
      index.dispose();
      return result?.composer;
    };
    expect(targetFor("session-a")).toBeUndefined();
    const target = targetFor("session-b")!;
    const chip = { kind: "session" as const, label: "Other", sessionReference: { sessionId: "session-b", source: { targetId: null, workspaceId: "ws" as never, title: "Other" }, messages: [] } };
    act(() => { target.insertAt(chip, { x: 1, y: 1 }); target.insertAt(chip, { x: 1, y: 1 }); });
    expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(1);
    expect(document.activeElement).toBe(editor);

    const withExcerpt = { ...chip, sessionReference: { ...chip.sessionReference, messages: [{ role: "user" as const, text: "Keep this excerpt" }] } };
    act(() => { target.insertAt(withExcerpt, { x: 1, y: 1 }); target.insertAt(withExcerpt, { x: 1, y: 1 }); });
    expect(ref.current!.getSnapshot().text).toContain("Keep this excerpt");
    expect(editor.querySelectorAll(".cm-chip-session")).toHaveLength(2);
  });

  it("keeps files in their source workspace when dragging into a composer", () => {
    const { editor } = mountComposer();
    render(<PreviewFileTree label="Another project" workspaceId="other-workspace" />);
    const row = document.querySelector<HTMLElement>(".tree-row[data-file]")!;
    under(() => [editor]);
    fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 300 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 20 });
    fireEvent.pointerUp(window, { clientX: 60, clientY: 20 });
    expect(editor.querySelector(".cm-chip")).toBeNull();
  });

  it("turns an Explorer file into a capsule in the input box", async () => {
    const { editor } = mountComposer();
    render(<PreviewFileTree label="Project" />);
    const row = document.querySelector<HTMLElement>(".tree-row[data-file]")!;
    under(() => [editor]);
    fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 300 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 20 });
    await waitFor(() => expect(document.querySelector("[data-capsule-over]")).not.toBeNull());
    expect(document.querySelector(".capsule-ghost")?.textContent).toContain(row.querySelector(".fname")!.textContent!);
    fireEvent.pointerUp(window, { clientX: 60, clientY: 20 });
    expect(editor.querySelector(".cm-chip")?.getAttribute("title")).toBe(row.dataset.file);
  });
});

it("keeps Chat mention scopes and the long-paste actions compatible with a tool-free session", async () => {
  const ref = createRef<ChipComposerHandle>();
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={{ ...DEFAULT_INPUT_PREFERENCES, "paste.largeMenuThreshold": 2 }}>
    <ChipComposer ref={ref} sessionKind="chat" secrets={false} importAttachment={vi.fn()} />
  </InputPreferencesContext.Provider></I18nProvider>);
  act(() => ref.current!.openMention("@"));
  expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Files", "Models", "Chat", "Secrets"]);
  act(() => ref.current!.clear());
  const editor = editorOf();
  editor.focus();
  fireEvent.paste(editor, { clipboardData: { files: [], getData: (type: string) => type === "text/plain" ? "one\ntwo\nthree" : "" } });
  const inline = await screen.findByRole("button", { name: /Attach as inline text/ });
  expect(screen.queryByRole("button", { name: /Save as session file/ })).toBeNull();
  fireEvent.click(inline);
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain("one"));
});

it("attaches a local Chat PDF and video as absolute file mentions", async () => {
  const files = [new File(["document"], "a report.pdf"), new File(["video"], "clip.mp4", { type: "video/mp4" })];
  const resolveDroppedPaths = vi.fn(async (_workspace: string, paths: readonly string[]) => paths.map((path, index) => ({
    ok: true, kind: "file", scope: "absolute", path, name: files[index]!.name,
  })));
  Object.assign(globalThis, { ompStudioChrome: {
    getPathForFile: (file: File) => "D:/Notes/" + file.name,
    resolveDroppedPaths,
  } });
  const ref = createRef<ChipComposerHandle>();
  render(<ChipComposer ref={ref} sessionKind="chat" secrets={false} workspaceId={CHAT_WORKSPACE_ID} />);
  fireEvent.paste(editorOf(), { clipboardData: { files, getData: () => "" } });
  await waitFor(() => expect(ref.current!.getSnapshot().text).toContain("@D:/Notes/clip.mp4"));
  expect(ref.current!.getSnapshot().text).toContain('@"D:/Notes/a report.pdf"');
  expect(resolveDroppedPaths).toHaveBeenCalledWith(CHAT_WORKSPACE_ID, ["D:/Notes/a report.pdf", "D:/Notes/clip.mp4"]);
});

it("completes partial mention categories without a catalog", async () => {
  const ref = createRef<ChipComposerHandle>();
  const onSubmit = vi.fn();
  render(<Runtime195Provider value={resolveRuntimeCapabilities({ version: "19.5.0" })}>
    <ChipComposer ref={ref} secrets={false} onSubmit={onSubmit} loadMentions={async () => []} />
  </Runtime195Provider>);
  const editor = screen.getByRole("textbox");
  typeText(editor, "notes @in");
  expect(await screen.findByRole("option", { name: /@int:/i })).toBeTruthy();
  fireEvent.keyDown(editor, { key: "Tab" });
  expect(ref.current!.getSnapshot().text).toBe("notes @int:");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("runs an explicitly selected inline command without sending surrounding text or losing a chip", () => {
  const ref = createRef<ChipComposerHandle>(), run = vi.fn(), submit = vi.fn();
  render(<ChipComposer ref={ref} secrets={false} onSubmit={submit} onRunCommand={run} />);
  const editor = screen.getByRole("textbox");
  act(() => ref.current!.insertChip({ kind: "file", path: "notes.md", label: "notes.md" }));
  typeText(editor, "keep a/b /tree");
  fireEvent(document, new Event("selectionchange"));
  fireEvent.mouseDown(screen.getByRole("option", { name: /\/tree/ }));
  expect(run.mock.calls[0]?.[0].name).toBe("tree");
  expect(ref.current!.getSnapshot().text).toContain("keep a/b");
  expect(ref.current!.getSnapshot().text).not.toContain("/tree");
  expect(editor.querySelector(".cm-chip-file")).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
});

it.each(["? ", "! ", "!! ", "$ ", "$$ "])("removes just the leading mode %s on Backspace", prefix => {
  const ref = createRef<ChipComposerHandle>();
  render(<ChipComposer ref={ref} secrets={false} dropTarget={{ documentId: "doc", sessionId: "s" }} />);
  const editor = screen.getByRole("textbox");
  typeText(editor, prefix + "keep");
  window.getSelection()!.collapse(editor.firstChild, prefix.length);
  fireEvent.keyDown(editor, { key: "Backspace" });
  expect(ref.current!.getSnapshot().text).toBe("keep");
});

it("treats a shell prefix as ordinary draft text in Chat", () => {
  render(<ChipComposer sessionKind="chat" secrets={false} dropTarget={{ documentId: "chat", sessionId: "s" }} />);
  const editor = screen.getByRole("textbox");
  typeText(editor, "!! keep");
  window.getSelection()!.collapse(editor.firstChild, 3);
  expect(fireEvent.keyDown(editor, { key: "Backspace" })).toBe(true);
  expect(editor.textContent).toBe("!! keep");
});

it("distinguishes native cells from shell variables and copied shell prompts", () => {
  expect(inputMode("$HOME")).toBeUndefined();
  expect(inputMode("$ git status")).toBeUndefined();
  expect(inputMode("$ print(42)")).toMatchObject({ kind: "python", body: "print(42)" });
  expect(inputMode("!!echo ok")).toMatchObject({ kind: "bash", prefix: "!!", body: "echo ok" });
});

it("recovers from a rejected PasteChipPreview save so retry and cancel remain usable", async () => {
  const onClose = vi.fn();
  const onSave = vi.fn()
    .mockRejectedValueOnce(new Error("boom"))
    .mockResolvedValueOnce(true);
  render(
    <I18nProvider forcedLanguage="en">
      <PasteChipPreview
        label="Paste1"
        atom={{ type: "paste", n: 1, content: ["original text"], wrapped: false }}
        onSave={onSave}
        onClose={onClose}
      />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Edit text/ }));
  const editor = screen.getByRole("textbox", { name: "Pasted text" });
  fireEvent.change(editor, { target: { value: "updated text" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  expect(await screen.findByRole("alert")).toBeTruthy();
  const saveButton = screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
  const cancelButton = screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" });
  expect(saveButton.disabled).toBe(false);
  expect(cancelButton.disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.click(saveButton);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave).toHaveBeenLastCalledWith("updated text");
});
