import { createChipElement, insertNodesAtCaret, insertPlainText } from "./editorDom";
import { parseChipPayload } from "./ingest";
import { matchesSessionReference, type SessionReference } from "./sessionReference";
import type { ComposerChip, ComposerNode, PromptImage } from "./types";

export function findSessionChip(editor: HTMLElement, reference: SessionReference, except?: HTMLElement): HTMLElement | undefined {
  return Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-session")).find(element => {
    if (element === except) return false;
    const previous = parseChipPayload(element.dataset.chip ?? "")?.sessionReference;
    return previous !== undefined && matchesSessionReference(previous, reference);
  });
}

/** Insert parsed clipboard or history content. Replacing the selection precedes deduplication. */
export function insertComposerDoc(editor: HTMLElement, nodes: readonly ComposerNode[], zh: boolean, images: Map<string, PromptImage>,
  prepare: (chip: ComposerChip) => ComposerChip,
): { chip: ComposerChip; element: HTMLElement }[] {
  if (!nodes.length) return [];
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  if (selection?.rangeCount && !selection.isCollapsed && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    selection.deleteFromDocument();
  }
  const keyed = new Map<string, HTMLElement>();
  for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-github, .cm-chip-git-commit, .cm-chip-browser")) {
    const key = parseChipPayload(element.dataset.chip ?? "")?.reference?.key;
    if (key) keyed.set(key, element);
  }
  const inserted = [];
  for (const node of nodes) {
    if (node.type === "text") { insertPlainText(editor, node.value); continue; }
    const chip = prepare(node.chip);
    if (chip.sessionReference && findSessionChip(editor, chip.sessionReference)) continue;
    const key = chip.reference?.key;
    const previous = key ? keyed.get(key) : undefined;
    const id = previous && parseChipPayload(previous.dataset.chip ?? "")?.id;
    const element = createChipElement(id ? { ...chip, id } : chip, document, zh);
    if (previous) previous.replaceWith(element);
    else insertNodesAtCaret(editor, [element]);
    if (key) keyed.set(key, element);
    if (chip.image) images.set(chip.id, chip.image);
    inserted.push({ chip, element });
  }
  return inserted;
}
