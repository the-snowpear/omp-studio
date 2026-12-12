import { acceptsFileScope, composerDropAt, type ComposerDropTarget, type DroppedChip, type DropPoint } from "../composer/composerDrop";
import { capsuleCaptions, hideCapsuleGhost, landCapsuleGhost, showCapsuleGhost } from "../composer/capsuleGhost";
import { fileLabel } from "../composer/types";
import type { FilePanelDescriptor } from "../dock/types";

const IMAGE = /\.(png|jpe?g|gif|webp)$/iu;

/** The capsule an Explorer row becomes in an input box (same kinds as its「添加上下文」). */
export function explorerChip(path: string, kind: "file" | "dir"): DroppedChip {
  return { kind: kind === "dir" ? "dir" : IMAGE.test(path) ? "image" : "file", label: fileLabel(path), path };
}

/** Copy a saved workspace file from an open panel without relocating or closing it. */
export function filePanelDrop(surface: Document, file: FilePanelDescriptor, zh: boolean) {
  if (file.source === "system") return undefined;
  const chip = explorerChip(file.path, "file");
  let target: ComposerDropTarget | null = null;
  let over = false;
  const clear = () => {
    target?.hideCaret();
    target = null;
    if (over) hideCapsuleGhost(surface);
    over = false;
  };
  const hover = (point: DropPoint) => {
    const hit = composerDropAt(surface, point);
    if (!hit) { clear(); return null; }
    const next = acceptsFileScope(hit, file) ? hit : null;
    if (target !== next) target?.hideCaret();
    target = next;
    over = true;
    target?.showCaret(point);
    const caption = target ? capsuleCaptions(zh).insert : zh ? "松手取消：工作区不同" : "Release to cancel: different workspace";
    const rect = showCapsuleGhost(surface, { kind: chip.kind, label: chip.label, caption, muted: !target }, point);
    return { rect, caption };
  };
  const drop = (point: DropPoint) => {
    if (!over) return false;
    const into = target;
    target = null;
    over = false;
    into?.hideCaret();
    if (into?.accepts()) landCapsuleGhost(surface, into.insertAt(chip, point));
    else hideCapsuleGhost(surface);
    return true;
  };
  return { hover, drop, clear };
}
