import { useLayoutEffect, useRef, type RefObject } from "react";

type Caret = { path: number[]; offset: number };
function bookmark(editor: HTMLElement): Caret | undefined {
  const selection = editor.ownerDocument.getSelection();
  if (!selection?.isCollapsed || !selection.focusNode || !editor.contains(selection.focusNode)) return;
  const path: number[] = [];
  for (let node = selection.focusNode; node !== editor; node = node.parentNode!) {
    path.unshift(Array.prototype.indexOf.call(node.parentNode!.childNodes, node));
  }
  return { path, offset: selection.focusOffset };
}

/** Save positions, never live ranges into a different document's editor. */
export function useEditorFocus(ref: RefObject<HTMLElement | null>, owner?: string, destination?: "draft" | "history") {
  const positions = useRef(new Map<string, Caret>());
  const last = useRef<string | undefined>(undefined);
  const typing = useRef(false);
  useLayoutEffect(() => {
    const editor = ref.current;
    if (!editor || !owner || !destination) return;
    const doc = editor.ownerDocument;
    if (last.current !== owner) {
      last.current = owner;
      if (destination === "draft" || typing.current || doc.activeElement === editor) {
        if (doc.activeElement !== editor) editor.focus({ preventScroll: true });
        // A focused empty editable already has a valid insertion point.
        // Recreating its selection here forces a synchronous layout of the
        // whole workbench during every draft switch.
        if (editor.hasChildNodes()) {
          const saved = positions.current.get(owner);
          const range = doc.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          if (saved) {
            let node: Node | undefined = editor;
            for (const index of saved.path) node = node?.childNodes[index];
            if (node && (node.nodeType === Node.TEXT_NODE || node === editor)) {
              range.setStart(node, Math.min(saved.offset, node.nodeType === Node.TEXT_NODE ? node.textContent!.length : node.childNodes.length));
              range.collapse(true);
            }
          }
          const selection = doc.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      }
      typing.current = false;
    }
    const save = () => {
      const caret = bookmark(editor);
      if (!caret) return;
      if (positions.current.size >= 100) positions.current.delete(positions.current.keys().next().value!);
      positions.current.set(owner, caret);
    };
    const pointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      typing.current = doc.activeElement === editor && !!target?.closest?.(".thread, .thread-row, .cw-tab, .ce-row");
      if (typing.current) save();
    };
    doc.addEventListener("pointerdown", pointer, true);
    doc.addEventListener("selectionchange", save);
    return () => {
      doc.removeEventListener("pointerdown", pointer, true);
      doc.removeEventListener("selectionchange", save);
    };
  }, [ref, owner, destination]);
}
