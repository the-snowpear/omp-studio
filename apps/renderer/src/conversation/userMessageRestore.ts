import type { RichTextPart } from "@omp-studio/studio-protocol";
import { needsChipSpacer } from "../composer/editorDom";
import { hasCommandPrefix } from "../composer/inputMode";
import { snapshotFromRichText } from "../composer/richTextAdapter";
import { defaultImageChipLabel, displayDocFromSerializedText, snapshotFromDoc, snapshotIsEmpty } from "../composer/serialize";
import { newChipId, type ComposerNode, type ComposerSnapshot } from "../composer/types";

export function snapshotFromEditorFill(fill: UserMessageEditorFill, sessionId: string | undefined, zh: boolean): ComposerSnapshot {
  const doc = fill.richText?.length
    ? snapshotFromRichText(fill.richText, { ...(sessionId ? { sessionId } : {}), ...(fill.images ? { images: fill.images } : {}), zh }).doc
    : displayDocFromSerializedText(fill.text ?? "", fill.images, zh);
  // Studio references are serialized strings inside native RichText. Parse those
  // text nodes without replacing native atom/secret/image identities.
  const nodes = doc.nodes.flatMap(node => node.type === "text" ? displayDocFromSerializedText(node.value, undefined, zh).nodes : [node]);
  // Older runtimes may return image bytes without an image marker in editorText.
  for (const [index, image] of (fill.images ?? []).entries()) {
    if (!nodes.some(node => node.type === "chip" && node.chip.image === image)) nodes.push({ type: "chip", chip: { id: newChipId(), kind: "image", label: defaultImageChipLabel(index + 1, zh), image } });
  }
  const editable = nodes.flatMap<ComposerNode>((node, index) =>
    needsChipSpacer(node, nodes[index + 1]) ? [node, { type: "text", value: " " }] : [node]);
  const first = editable[0];
  const literal = first?.type === "text" && hasCommandPrefix(first.value);
  return snapshotFromDoc({ nodes: editable, ...(literal && { literal: true }) });
}

/** Put the original turn before text typed since Enter. Re-serialize so the two sets of images keep distinct slots. */
export function mergeWithdrawnPrompt(restored: ComposerSnapshot, later: ComposerSnapshot): ComposerSnapshot {
  if (snapshotIsEmpty(restored)) return later;
  const literal = restored.doc.literal || later.doc.literal;
  return snapshotFromDoc({
    ...(literal && { literal: true }),
    nodes: snapshotIsEmpty(later) ? restored.doc.nodes :
      [...restored.doc.nodes, { type: "text", value: "\n" }, ...later.doc.nodes],
  });
}

type UserMessageRestoreDisableInput = {
  readonly preview: boolean;
  readonly running: boolean;
  readonly compacting: boolean;
  readonly resyncRequired: boolean;
  readonly sessionCreating: boolean;
  readonly gated: boolean;
  readonly canNavigateTree: boolean;
};

export type UserMessageEditorFill = {
  readonly text?: string;
  readonly richText?: readonly RichTextPart[];
  readonly images?: ReadonlyArray<{
    readonly type: "image";
    readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";
    readonly data: string;
  }>;
};

export function userMessageRestoreDisabledReason(input: UserMessageRestoreDisableInput, zh: boolean): string | undefined {
  if (input.sessionCreating) return zh ? "创建中" : "Creating";
  if (input.resyncRequired) return zh ? "同步中" : "Syncing";
  if (input.running) return zh ? "进行中" : "In progress";
  if (input.compacting) return zh ? "压缩中" : "Compacting";
  if (input.preview) return undefined;
  if (input.gated) return zh ? "无法操作" : "Unavailable";
  if (!input.canNavigateTree) return zh ? "当前 Runtime 不支持会话树操作" : "Current Runtime does not support session tree actions";
  return undefined;
}
