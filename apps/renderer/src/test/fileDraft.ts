import { ChangeSet } from "@codemirror/state";
import type { FileDocument } from "../files/fileDocuments";

/** Simulate replacing a draft in tests that do not mount a CodeMirror view. */
export function replaceDraft(session: FileDocument, text: string) {
  const { draft, revision } = session.getSnapshot();
  session.apply("test", revision, ChangeSet.of({ from: 0, to: draft.length, insert: text }, draft.length));
}
