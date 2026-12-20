import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { undo, redo } from "@codemirror/commands";
import type { StudioClient, WorkspaceFileInfo } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { languageById } from "../languages/catalog";
import { editorSyntax } from "../languages/editorSyntax";
import { FileDocument } from "./fileDocuments";
import FileTextEditor from "./FileTextEditor";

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

it("ignores a late grammar and leaves failed syntax editable until the user retries", async () => {
  const { session } = await createDocument("local x = 42");
  const syntax = languageById("lua")!, grammar = editorSyntax(syntax)!;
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
