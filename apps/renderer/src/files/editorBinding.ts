import { Annotation, Compartment, EditorState, StateEffect, Transaction } from "@codemirror/state";
import { history, isolateHistory } from "@codemirror/commands";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { DocumentChange, FileDocument } from "./fileDocuments";

export const externalText = Annotation.define<boolean>();
const mirrored = [externalText.of(true), Transaction.addToHistory.of(false), isolateHistory.of("full")];
const parked = new WeakMap<FileDocument, Map<string, { state: EditorState; navigation: string | undefined; release: () => void }>>();
let nextBinding = 0;

/** Keep the undo field and selection while a view is in a different mode. No DOM extensions are retained. */
export function restoreEditor(session: FileDocument, id: string) {
  const saved = parked.get(session)?.get(id);
  saved?.release();
  return saved;
}
function park(session: FileDocument, id: string, editor: EditorView, navigation: string | undefined) {
  const cache = parked.get(session) ?? new Map();
  parked.set(session, cache);
  cache.get(id)?.release();
  const keep = [history(), EditorState.allowMultipleSelections.of(true)];
  const saved = {
    navigation, state: editor.state.update({ effects: StateEffect.reconfigure.of(keep) }).state,
    release() { off(); detach(); cache.delete(id); },
  };
  const off = session.onChange(change => {
    if (change.changes) saved.state = saved.state.update({ changes: change.changes, annotations: mirrored }).state;
    else saved.release();
  });
  const detach = session.onCloseView(view => { if (view === id) saved.release(); });
  cache.set(id, saved);
}

/** A single renderer serializes edits synchronously. Other views map their selections and history. */
export function editorBinding(session: FileDocument, id: string) {
  const origin = "view:" + ++nextBinding;
  const undo = new Compartment();
  let revision = session.getSnapshot().revision;
  return {
    history: undo,
    changed(update: ViewUpdate) {
      if (session.apply(origin, revision, update.changes)) return;
      // A stale view is never allowed to replace the document with its entire buffer.
      session.retainInput(update.state.doc);
    },
    attach(editor: EditorView) {
      const receive = ({ changes, revision: next, origin: from }: DocumentChange) => {
        revision = next;
        if (from === origin) return;
        if (changes) {
          editor.dispatch({ changes, annotations: mirrored });
        } else {
          const { draft } = session.getSnapshot();
          editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: draft },
            annotations: mirrored, effects: undo.reconfigure([]) });
          editor.dispatch({ effects: undo.reconfigure(history()) });
        }
      };
      const stop = session.onChange(receive);
      return (navigation: string | undefined) => {
        stop();
        if (!session.isViewClosed(id)) park(session, id, editor, navigation);
      };
    },
  };
}
