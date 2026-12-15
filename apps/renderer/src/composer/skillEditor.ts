import { allowsSkillTokens, skillDraftText, skillTokens } from "../skills/skillUsage";
import { createChipElement, placeCaretAfter, readDoc, removeSkillChipsByName } from "./editorDom";
import { newChipId, type ComposerNode } from "./types";

// Map the same text the drawer scans back to DOM ranges. A single reference
// can span text nodes after pasting, undoing or moving a capsule.
export function editableText(editor: HTMLElement) {
  const sources = new Map<ComposerNode, Text>();
  const doc = readDoc(editor, new Map(), sources);
  const text = skillDraftText(doc);
  const spans: { node: Text; offset: number }[] = [];
  let offset = 0;
  for (const part of doc.nodes) {
    const node = sources.get(part);
    if (node?.length) spans.push({ node, offset });
    offset += part.type === "text" ? part.value.length : part.chip.kind === "mode" ? 0 : 1;
  }
  function rangeOf(start: number, end: number) {
    const first = spans.find(span => span.offset + span.node.length > start)!;
    const last = spans.find(span => span.offset + span.node.length >= end)!;
    const range = editor.ownerDocument.createRange();
    range.setStart(first.node, start - first.offset);
    range.setEnd(last.node, end - last.offset);
    return range;
  }
  return { text, spans, rangeOf };
}

export function skillAtCaret(editor: HTMLElement) {
  const selection = editor.ownerDocument.getSelection();
  const anchor = selection?.anchorNode;
  if (!selection?.isCollapsed || !anchor || !editor.contains(anchor)) return;
  const { text, spans, rangeOf } = editableText(editor);
  if (!allowsSkillTokens(text)) return;
  const inText = anchor.nodeType === Node.TEXT_NODE;
  const node = inText ? anchor : anchor.childNodes[selection.anchorOffset - 1];
  const span = spans.find(item => item.node === node);
  if (!span) return;
  const end = span.offset + (inText ? selection.anchorOffset : span.node.length);
  if (end < text.length && !/\s/u.test(text[end]!)) return;
  const match = /(?<!\S)\/skill:([^\s/\uFFFC]*(?:\/[^\s/\uFFFC]*)?)$/u.exec(text.slice(0, end));
  if (match) return { query: match[1]!, range: rangeOf(match.index, end) };
}

function insertSkill(range: Range, name: string, zh: boolean, space: boolean): Node {
  const doc = range.startContainer.ownerDocument!;
  const chip = createChipElement({ kind: "skill", id: newChipId(), name, label: name }, doc, zh);
  range.deleteContents();
  range.insertNode(chip);
  if (!space) return chip;
  const spacer = doc.createTextNode(" ");
  chip.after(spacer);
  return spacer;
}

export function replaceSkillQuery(editor: HTMLElement, range: Range, name: string | undefined, zh: boolean) {
  if (name) return placeCaretAfter(insertSkill(range, name, zh, true));
  range.deleteContents();
  const selection = editor.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function removeDraftSkill(editor: HTMLElement, name: string): boolean {
  const { text, rangeOf } = editableText(editor);
  let removed = false;
  if (allowsSkillTokens(text)) {
    for (const token of [...skillTokens(text)].reverse()) {
      if (token.name !== name) continue;
      const trimSpace = text[token.end] === " " || text[token.end] === "\u00a0";
      rangeOf(token.start, token.end + Number(trimSpace)).deleteContents();
      removed = true;
    }
  }
  return removeSkillChipsByName(editor, name) || removed;
}

export function convertDraftSkills(editor: HTMLElement, known: ReadonlySet<string>, zh: boolean, typing: boolean) {
  const { text, rangeOf } = editableText(editor);
  if (!allowsSkillTokens(text)) return false;
  const selection = editor.ownerDocument.getSelection();
  const caret = selection?.isCollapsed && selection.anchorNode && editor.contains(selection.anchorNode)
    ? selection.getRangeAt(0) : undefined;
  let changed = false;
  for (const { name, start, end } of [...skillTokens(text)].reverse()) {
    if (!known.has(name)) continue;
    const range = rangeOf(start, end);
    const inside = caret && range.isPointInRange(caret.startContainer, caret.startOffset);
    if (typing && (inside || end === text.length && !caret)) continue;
    // Like panel insertion, a terminal chip needs an editable gap before the next word.
    const after = insertSkill(range, name, zh, end === text.length);
    if (inside && editor.ownerDocument.activeElement === editor) placeCaretAfter(after);
    changed = true;
  }
  return changed;
}
