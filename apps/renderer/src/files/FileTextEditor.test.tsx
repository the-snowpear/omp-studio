import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { undo, redo } from "@codemirror/commands";
import type { StudioClient, WorkspaceFileInfo } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { languageById } from "../languages/catalog";
import * as syntaxProvider from "../languages/editorSyntax";
import { FileDocument } from "./fileDocuments";
import FileTextEditor from "./FileTextEditor";
import FilePane from "./FilePane";
import { PreviewSurface } from "../preview/PreviewContext";
import { diskLines } from "./selectionContext";
import type { ContextInsert, FileViewerActions } from "./fileActions";

const file: WorkspaceFileInfo = { id: "example", workspaceId: "w" as WorkspaceFileInfo["workspaceId"], name: "example.lua", path: "example.lua", size: 4, writable: true, version: "one", mime: "text/plain" };
const sessions: FileDocument[] = [];
const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const bounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});
afterEach(() => {
  cleanup();
  sessions.splice(0).forEach(session => session.dispose());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (rects) Object.defineProperty(Range.prototype, "getClientRects", rects); else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (bounds) Object.defineProperty(Range.prototype, "getBoundingClientRect", bounds); else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

async function createDocument(text = "beta") {
  const query = vi.fn(async () => ({ file, text, encoding: "utf8", lineEnding: "lf", bom: false }));
  const client = { query } as unknown as StudioClient;
  const session = new FileDocument(file, async () => client);
  sessions.push(session); await session.load();
  return { session, query };
}
function mount(session: FileDocument, viewId: string) {
  const view = render(<FileTextEditor session={session} viewId={viewId} descriptor={file} syntax={null} />);
  return { editor: EditorView.findFromDOM(view.container.querySelector<HTMLElement>(".cm-content")!)!, unmount: view.unmount };
}

async function openSelectionPane() {
  const { session, query } = await createDocument("zero\n  aa\n  bb\ntail");
  let disk = file;
  query.mockImplementation(async (name?: string) => (name === "workspace.file.inspect" ? disk : { isRepository: false }) as never);
  let destination = "a";
  const addContext = vi.fn(async (_request: ContextInsert) => "inserted" as const);
  const actions: FileViewerActions = {
    openers: [], runShell: vi.fn(), addContext,
    destination: () => ({ owner: destination, title: "Conversation A", targetId: null, workspaceId: file.workspaceId }),
  };
  const descriptor = { path: file.path, title: file.name, targetId: null, scope: "conversation" as const, fileId: file.id, workspaceId: file.workspaceId };
  const view = render(<I18nProvider forcedLanguage="en"><PreviewSurface preview={false}>
    <FilePane id="a" descriptor={descriptor} visible session={session} onSettings={() => {}} actions={actions} onViewState={() => {}} />
  </PreviewSurface></I18nProvider>);
  const editor = await waitFor(() => {
    const root = view.container.querySelector<HTMLElement>(".cm-content");
    if (!root) throw new Error("Editor has not mounted");
    return EditorView.findFromDOM(root)!;
  });
  act(() => editor.dispatch({ changes: { from: 0, insert: "x\ny\n" }, selection: { anchor: 11, head: 19 } }));
  const shortcut = () => fireEvent.keyDown(editor.contentDOM, { key: "L", code: "KeyL", ctrlKey: true, shiftKey: true, keyCode: 76 });
  return { session, editor, shortcut, addContext, changeOwner: () => { destination = "b"; }, changeDisk: () => { disk = { ...file, version: "two" }; } };
}

it("maps only unchanged contiguous excerpts, including follow-up edits made during a save", async () => {
  const { session } = await createDocument("alpha\nbeta\ngamma");
  const mapped = (start: number, end: number) => diskLines(session.getSnapshot(), { start, end, text: "", multiple: false, from: 1, to: 1 });
  const editor = mount(session, "one").editor;
  editor.dispatch({ changes: { from: 0, insert: "new\n" } });
  expect(mapped(0, 4)).toBeUndefined();
  expect(mapped(4, 10)).toEqual([1, 1]);
  editor.dispatch({ changes: { from: 7, to: 8, insert: "replacement" } });
  expect(mapped(4, 22)).toBeUndefined();
  editor.dispatch({ changes: { from: 5, to: 7 } });
  expect(mapped(4, 7)).toBeUndefined();
});

it("offers both choices once, maps a shifted range, and cancels without losing the editor selection", async () => {
  const { editor, shortcut, addContext, session } = await openSelectionPane();
  const selection = editor.state.selection;
  shortcut(); shortcut();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(screen.getByText("Conversation A")).toBeTruthy();
  fireEvent.keyDown(cancel, { key: "Escape" });
  expect(addContext).not.toHaveBeenCalled();
  expect(editor.state.selection.eq(selection)).toBe(true);
  shortcut();
  fireEvent.click(screen.getByRole("button", { name: /Reference disk location · L2–L3/ }));
  await waitFor(() => expect(addContext).toHaveBeenCalledTimes(1));
  expect(addContext.mock.calls[0]![0]).toMatchObject({ kind: "location", path: file.path, lines: [2, 3] });
  expect(session.getSnapshot().dirty).toBe(true);
  expect(session.getSnapshot().base.toString()).toBe("zero\n  aa\n  bb\ntail");
});

it("attaches only the exact characters with their draft lines through the selection toolbar", async () => {
  const { editor, addContext, session } = await openSelectionPane();
  const excerpt = editor.state.sliceDoc(11, 19);
  const button = await screen.findByRole("button", { name: /@ Add to conversation/ });
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("button", { name: /Attach current selection/ }));
  await waitFor(() => expect(addContext).toHaveBeenCalledTimes(1));
  expect(addContext.mock.calls[0]![0]).toMatchObject({ kind: "selection", text: excerpt, lines: [4, 5], source: "draft" });
  expect(session.getSnapshot().dirty).toBe(true);
});

it("keeps new lines ineligible for location and never delivers to a switched destination", async () => {
  const { editor, shortcut, addContext, changeOwner } = await openSelectionPane();
  act(() => editor.dispatch({ selection: { anchor: 0, head: 2 } }));
  shortcut();
  expect((screen.getByRole("button", { name: /Reference disk location/ }) as HTMLButtonElement).disabled).toBe(true);
  changeOwner();
  fireEvent.click(screen.getByRole("button", { name: /Attach current selection/ }));
  await screen.findByText(/Selection or destination changed/);
  expect(addContext).not.toHaveBeenCalled();
});

it("rejects a version that changed after the location dialog opened", async () => {
  const { shortcut, changeDisk, addContext } = await openSelectionPane();
  shortcut(); changeDisk();
  fireEvent.click(screen.getByRole("button", { name: /Reference disk location/ }));
  await screen.findByText(/Original disk version unverified/);
  expect(addContext).not.toHaveBeenCalled();
});

it("maps a second view's multiple selections and keeps independent undo stacks without flattening the draft", async () => {
  const { session, query } = await createDocument();
  const a = mount(session, "a").editor, b = mount(session, "b").editor;
  b.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]) });
  const flatten = vi.spyOn(session.getSnapshot().draft, "toString");
  a.dispatch({ changes: { from: 0, insert: "A" } });
  expect(flatten).not.toHaveBeenCalled();
  expect(b.state.selection.ranges.map(range => range.head)).toEqual([2, 4]);
  b.dispatch({ changes: { from: 5, insert: "B" } });
  expect(undo(a)).toBe(true);
  expect([a.state.doc.toString(), b.state.doc.toString()]).toEqual(["betaB", "betaB"]);
  expect(redo(a)).toBe(true);
  expect(undo(b)).toBe(true);
  expect(session.getSnapshot().text).toBe("Abeta");
  expect(session.getSnapshot().revision).toBe(6);
  expect(query).toHaveBeenCalledTimes(1);
});

it("does not undo another editor's overlapping replacement", async () => {
  const { session } = await createDocument();
  const a = mount(session, "a").editor, b = mount(session, "b").editor;
  a.dispatch({ changes: { from: 0, insert: "A" } });
  b.dispatch({ changes: { from: 0, to: 1, insert: "B" } });
  expect(undo(a)).toBe(false);
  expect(session.getSnapshot().text).toBe("Bbeta");
  expect(undo(b)).toBe(true);
  expect(a.state.doc.toString()).toBe("Abeta");
});

it("maps changes while parked and clears old history on explicit reload", async () => {
  const { session } = await createDocument();
  const a = mount(session, "a"), b = mount(session, "b");
  a.editor.dispatch({ changes: { from: 0, insert: "A" }, selection: { anchor: 3 } });
  a.unmount();
  b.editor.dispatch({ changes: { from: 5, insert: "B" } });
  const restored = mount(session, "a").editor;
  expect(restored.state.selection.main.head).toBe(3);
  expect(undo(restored)).toBe(true);
  expect(session.getSnapshot().text).toBe("betaB");
  await session.load(true);
  expect(b.editor.state.doc.toString()).toBe("beta");
  expect(undo(b.editor)).toBe(false);
  expect(redo(restored)).toBe(false);
});

it("keeps the editor and selection while loading a real grammar and switching locales", async () => {
  const { session } = await createDocument("local n = 42\nlocal m = 0\nreturn n + m");
  const pane = (id: string, locale: "zh" | "en") => <I18nProvider forcedLanguage={locale}>
    <FileTextEditor session={session} descriptor={{ path: file.path, line: 2, endLine: 3 }} syntax={languageById(id)} />
  </I18nProvider>;
  const view = render(pane("lua", "zh"));
  const root = view.container.querySelector<HTMLElement>(".cm-content")!;
  const editor = EditorView.findFromDOM(root)!;
  await waitFor(() => expect(root.querySelectorAll(".cm-line span").length).toBeGreaterThan(0));
  expect(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)).toBe("local m = 0\nreturn n + m");
  act(() => editor.dispatch({ changes: { from: 0, insert: "-- 中文\n" } }));
  const selection = editor.state.selection;
  view.rerender(pane("plaintext", "en"));
  expect(root.querySelectorAll(".cm-line span").length).toBe(0);
  view.rerender(pane("lua", "zh"));
  expect(view.container.querySelector(".cm-content")).toBe(root);
  expect(editor.state.selection.eq(selection)).toBe(true);
  expect(undo(editor)).toBe(true);
  expect(session.getSnapshot().dirty).toBe(false);
});

it("suspends syntax when an edit crosses the size limit and restores it on undo", async () => {
  const text = "local x = 42\n";
  vi.spyOn(syntaxProvider, "SYNTAX_MAX_UNITS", "get").mockReturnValue(text.length);
  const { session } = await createDocument(text);
  const onSyntax = vi.fn();
  const view = render(<FileTextEditor session={session} descriptor={file} syntax={languageById("lua")} commands={{ onSyntax }} />);
  const editor = EditorView.findFromDOM(view.container.querySelector<HTMLElement>(".cm-content")!)!;
  await waitFor(() => expect(onSyntax).toHaveBeenLastCalledWith("active"));
  act(() => editor.dispatch({ changes: { from: text.length, insert: "x" } }));
  expect(onSyntax).toHaveBeenLastCalledWith("overBudget");
  expect(session.getSnapshot().dirty).toBe(true);
  act(() => { expect(undo(editor)).toBe(true); });
  await waitFor(() => expect(onSyntax).toHaveBeenLastCalledWith("active"));
  expect(session.getSnapshot().dirty).toBe(false);
});

it("ignores a late grammar and leaves failed syntax editable until the user retries", async () => {
  const { session } = await createDocument("local x = 42");
  const syntax = languageById("lua")!, grammar = syntaxProvider.editorSyntax(syntax)!;
  const extension = await grammar.load();
  let deliver!: (value: typeof extension) => void;
  const load = vi.spyOn(grammar, "load").mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(extension);
  const onSyntax = vi.fn();
  const pane = (enabled: boolean, retrySyntax = 0) => <FileTextEditor session={session} descriptor={file}
    syntax={enabled ? syntax : null} retrySyntax={retrySyntax} commands={{ onSyntax }} />;
  const view = render(pane(true));
  view.rerender(pane(false));
  await act(async () => deliver(extension));
  expect(onSyntax).toHaveBeenLastCalledWith("none");
  view.rerender(pane(true));
  await waitFor(() => expect(onSyntax).toHaveBeenLastCalledWith("failed"));
  expect(load).toHaveBeenCalledTimes(2);
  const editor = EditorView.findFromDOM(view.container.querySelector<HTMLElement>(".cm-content")!)!;
  editor.dispatch({ changes: { from: 0, insert: "-- note\n" } });
  view.rerender(pane(true, 1));
  await waitFor(() => expect(onSyntax).toHaveBeenLastCalledWith("active"));
  expect(session.getSnapshot().text).toBe("-- note\nlocal x = 42");
});
