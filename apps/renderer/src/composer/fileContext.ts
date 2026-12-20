import type { RichTextPart } from "@omp-studio/studio-protocol";
import type { ContextInsert, InsertOutcome } from "../files/fileActions";
import { selectionText, SELECTION_LIMIT } from "../files/selectionContext";
import { pasteNeedsSecrets, protectPasteText } from "./secretPaste";
import type { SecretsChannel } from "./useSecretsChannel";

type Prepared = { content: readonly RichTextPart[]; channel: SecretsChannel | undefined };

/** Always protect the exact payload including its attribution. No file or plain-paste fallback. */
export async function protectSelection(
  input: Extract<ContextInsert, { kind: "selection" }>, zh: boolean, current: () => boolean,
  channel: SecretsChannel | undefined, prepare: (() => Promise<SecretsChannel>) | undefined,
): Promise<Prepared | Exclude<InsertOutcome, "inserted">> {
  const text = selectionText(input, zh);
  if (!input.text || text.length > SELECTION_LIMIT) return "blocked";
  try {
    if (!channel && await pasteNeedsSecrets(text, null)) {
      if (!current()) return "cancelled";
      channel = await prepare?.();
      if (!channel) return "blocked";
    }
    if (!current()) return "cancelled";
    if (!channel) return { content: [text], channel };
    const { client, sessionId } = channel;
    const content = await protectPasteText([text], value => client.query("secrets.detectPaste", { sessionId, text: value }));
    return current() ? { content, channel } : "cancelled";
  } catch {
    // Do not echo detector errors: the rejected input may itself contain a secret.
    return current() ? "failed" : "cancelled";
  }
}

/** Freeze the insertion point. The draft and its last caret may change while the detector is running. */
export function captureInsertion(editor: HTMLElement, saved: Range | null) {
  const range = saved && editor.contains(saved.commonAncestorContainer) ? saved.cloneRange() : editor.ownerDocument.createRange();
  if (!saved || !editor.contains(saved.commonAncestorContainer)) range.selectNodeContents(editor);
  range.collapse(false);
  const container = range.startContainer, offset = range.startOffset;
  return {
    range,
    current(latest: Range | null) {
      return editor.contains(container) && range.startContainer === container && range.startOffset === offset &&
        (saved === latest || !!latest && latest.endContainer === container && latest.endOffset === offset);
    },
  };
}
