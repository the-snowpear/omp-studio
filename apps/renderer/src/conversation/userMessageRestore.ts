import type { RichTextPart } from "@omp-studio/studio-protocol";
import { snapshotFromRichText } from "../composer/richTextAdapter";
import { needsEditingSpacer, defaultImageChipLabel, displayDocFromSerializedText, snapshotFromDoc } from "../composer/serialize";
import { newChipId, type ComposerSnapshot } from "../composer/types";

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
  const last = nodes.at(-1);
  if (last?.type === "chip" && needsEditingSpacer(last.chip)) nodes.push({ type: "text", value: " " });
  return snapshotFromDoc({ nodes });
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
