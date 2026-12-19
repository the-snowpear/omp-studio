import type { ChatSystemPromptConfig, RichText, RichTextAtom, RichTextPart, SessionKind } from "@omp-studio/studio-protocol";
import type { ConversationSubmission, PromptTextInput } from "@omp-studio/client-contract";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import { flattenRichText, localizedAtomChipLabel } from "./richTextAdapter";
import { sessionReferenceLabel } from "./sessionReference";
import { defaultImageChipLabel, normalizeDoc, serializeDoc, snapshotFromDoc, snapshotIsEmpty } from "./serialize";
import type { ComposerChip, ComposerDoc, ComposerNode, ComposerSnapshot, ImageMimeType, PromptImage } from "./types";

export type DraftKind = "session" | "new-chat" | "pending-prompt";
/** Source and frozen options travel with the recovery copy. The common
 * case reconstructs the prompt from the sanitized composer document. */
export type SavedSubmission = Omit<ConversationSubmission, "id" | "prompt" | "retry"> & {
  readonly needsSecret?: true;
  readonly outbound?: Omit<PromptTextInput, "images">;
};

function containsTemporarySecret(rich: RichText): boolean {
  return flattenRichText(rich).some(part => typeof part !== "string" &&
    (part.type === "secret" ? part.ephemeral : part.type === "paste" && containsTemporarySecret(part.content)));
}

export function saveSubmission(input: ConversationSubmission, snapshot: ComposerSnapshot): SavedSubmission {
  const { id: _id, retry: _retry, prompt, ...source } = input;
  if (snapshot.doc.nodes.some(node => node.type === "chip" && (node.chip.secretAtom?.ephemeral ||
      (node.chip.atom && containsTemporarySecret(node.chip.atom)))) ||
      (prompt.richText && containsTemporarySecret(prompt.richText))) return { ...source, needsSecret: true };
  // Slash prefixes and magic keywords can change the outbound text. Keep
  // those projections without transient Runtime references or image bytes.
  if (prompt.text !== (input.literal ? snapshot.text : snapshot.text.trim()))
    return { ...source, outbound: { text: prompt.text, ...(prompt.richText && { richText: cleanRichText(prompt.richText) }) } };
  return source;
}

export type ComposerDraftRecord = {
  readonly key: string;
  readonly kind: DraftKind;
  readonly targetId: string | null;
  readonly workspaceId?: string | undefined;
  readonly boundSessionId?: string | undefined;
  /** Empty forks stay out of the history catalog until their first message. */
  readonly forkedFromSessionId?: string | undefined;
  readonly promptSessionId?: string | undefined;
  readonly submission?: SavedSubmission | undefined;
  readonly promptDraftId?: string | undefined;
  readonly snapshot: ComposerSnapshot;
  readonly pendingBlobIds?: readonly string[] | undefined;
  readonly titlePreview?: string | undefined;
  readonly preset?: DraftSessionPreset | undefined;
  readonly noContextFiles?: boolean | undefined;
  readonly sessionKind?: SessionKind | undefined;
  readonly chatSystemPrompt?: ChatSystemPromptConfig | undefined;
  readonly updatedAt: number;
};

export type SerializedComposerChip = Omit<ComposerChip, "image"> & {
  readonly imageBlobId?: string;
  readonly imageMimeType?: ImageMimeType;
};
export type SerializedComposerDoc = {
  readonly literal?: true;
  readonly nodes: readonly ({ readonly type: "text"; readonly value: string } | { readonly type: "chip"; readonly chip: SerializedComposerChip })[];
};
export type PersistedDraftRecord = Omit<ComposerDraftRecord, "snapshot" | "pendingBlobIds"> & {
  readonly storageKey: string;
  readonly version: 1;
  readonly doc: SerializedComposerDoc;
  readonly text: string;
  readonly blobIds: readonly string[];
};
export type PersistedDraftBlob = {
  readonly blobId: string;
  readonly mimeType: ImageMimeType;
  readonly data: string;
  readonly bytes: number;
};
export type DraftBlobMetadata = Pick<PersistedDraftBlob, "blobId" | "bytes">;
export type DraftRescueEntry =
  | { readonly op: "put"; readonly record: PersistedDraftRecord }
  | { readonly op: "delete"; readonly storageKey: string; readonly updatedAt: number };

export const DRAFT_RECORD_LIMIT = 200;
export const DRAFT_IMAGE_BUDGET_BYTES = 128 * 1024 * 1024;

export function draftStorageKey(targetId: string | null, kind: DraftKind, key: string): string {
  return JSON.stringify([targetId, kind, key]);
}

/** Flatten arrays at every paste boundary, without retaining private Runtime references. */
function cleanRichText(rich: RichText): readonly RichTextPart[] {
  let paste = 0, image = 0, video = 0, audio = 0;
  return flattenRichText(rich).flatMap<RichTextPart>(part => {
    if (typeof part === "string" || part.type === "md") return [part];
    const atom = cleanAtom(part);
    if (!atom) return [];
    if (atom.type === "paste") return [{ ...atom, n: ++paste }];
    if (atom.type === "image") return [{ ...atom, n: ++image }];
    if (atom.type === "audio") return [{ ...atom, n: ++audio }];
    if (atom.type === "video") return [{ ...atom, n: ++video }];
    return [atom];
  });
}

function richHasContent(parts: readonly RichTextPart[]): boolean {
  return parts.some(part => typeof part === "string" ? part.trim().length > 0 : part.type === "md" ? part.data.trim().length > 0 : true);
}

function cleanAtom(atom: RichTextAtom): RichTextAtom | undefined {
  switch (atom.type) {
    case "secret":
      return atom.ephemeral ? undefined : { type: "secret", id: atom.id, ...(atom.n === undefined ? {} : { n: atom.n }) };
    case "paste": {
      const content = cleanRichText(atom.content);
      return richHasContent(content) ? { type: "paste", n: atom.n, content, ...(atom.wrapped === undefined ? {} : { wrapped: atom.wrapped }) } : undefined;
    }
    case "audio":
      return atom.link?.startsWith("local://") ? { type: "audio", n: atom.n, link: atom.link, ...(atom.duration !== undefined && { duration: atom.duration }) } : undefined;
    case "image": case "video":
      // blob/ref (and inline data from an older Runtime) belong to its process.
      return { type: atom.type, n: atom.n, ...(atom.dims ? { dims: atom.dims } : {}), ...(atom.link && !atom.link.startsWith("data:") ? { link: atom.link } : {}) };
    default: return atom;
  }
}

function cleanChip(chip: ComposerChip): ComposerChip | undefined {
  if (chip.kind === "mode" || chip.secretAtom?.ephemeral || (chip.atom?.type === "secret" && chip.atom.ephemeral)) return undefined;
  const { sessionRef: _sessionRef, secretAtom, atom, ...rest } = chip;
  const cleanedAtom = atom && cleanAtom(atom);
  if (chip.kind === "audio" && !cleanedAtom) return undefined;
  if (chip.kind === "paste" && (!cleanedAtom || cleanedAtom.type !== "paste")) return undefined;
  return { ...rest, ...(secretAtom ? { secretAtom: { kind: "secret", id: secretAtom.id, ...(secretAtom.n === undefined ? {} : { n: secretAtom.n }) } } : {}), ...(cleanedAtom ? { atom: cleanedAtom } : {}) };
}

/** This same document projection defines presence, storage and the rescue slot. */
const sanitizedSnapshots = new WeakMap<ComposerSnapshot, ComposerSnapshot>();
export function sanitizeDraftSnapshot(snapshot: ComposerSnapshot): ComposerSnapshot {
  const cached = sanitizedSnapshots.get(snapshot);
  if (cached) return cached;
  let paste = 0, video = 0, audio = 0;
  const nodes = snapshot.doc.nodes.flatMap((node): ComposerNode[] => {
    if (node.type === "text") return [node];
    let chip = cleanChip(node.chip);
    if (!chip) return [];
    if (chip.atom?.type === "paste") chip = { ...chip, atom: { ...chip.atom, n: ++paste } };
    if (chip.atom?.type === "audio") chip = { ...chip, atom: { ...chip.atom, n: ++audio } };
    if (chip.atom?.type === "video") chip = { ...chip, atom: { ...chip.atom, n: ++video } };
    return [{ type: "chip", chip }];
  });
  const sanitized = snapshotFromDoc(normalizeDoc({ ...snapshot.doc, nodes }));
  sanitizedSnapshots.set(snapshot, sanitized);
  return sanitized;
}

export function hasPersistableDraft(snapshot: ComposerSnapshot | undefined): boolean {
  return snapshot !== undefined && !snapshotIsEmpty(sanitizeDraftSnapshot(snapshot));
}

/** A draft can carry an explicit launch choice or Chat prompt before the first keystroke. */
export function hasDraftChatSettings(record: Pick<ComposerDraftRecord, "kind" | "chatSystemPrompt" | "preset">): boolean {
  return record.kind === "new-chat" && (record.preset?.worktree !== undefined
    || (record.chatSystemPrompt !== undefined && record.chatSystemPrompt.mode !== "default"));
}

/** Only actual attachment nodes get display names. Typed marker-like text is user content. */
function draftDisplayText({ text, doc }: ComposerSnapshot): string {
  if (!doc.nodes.some(node => node.type === "chip" && (node.chip.kind === "audio" || node.chip.kind === "video"))) return text;
  const nodes = doc.nodes.map((node): ComposerNode => {
    if (node.type !== "chip" || (node.chip.kind !== "audio" && node.chip.kind !== "video")) return node;
    return { type: "text", value: node.chip.name || (node.chip.kind === "audio" ? "♫" : "▶") };
  });
  return serializeDoc({ nodes }).text;
}

export function draftTitlePreview(input: string | ComposerSnapshot): string | undefined {
  const text = typeof input === "string" ? input : draftDisplayText(input);
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  // Stop at 20 code points instead of allocating an array for a large paste.
  let title = "", count = 0;
  for (const point of normalized) { title += point; if (++count === 20) break; }
  return title;
}

export function sanitizeForPersistence(
  record: ComposerDraftRecord,
  blobIdForImage: (image: PromptImage) => string | undefined = cachedImageBlobId,
): PersistedDraftRecord | undefined {
  const snapshot = sanitizeDraftSnapshot(record.snapshot);
  if (snapshotIsEmpty(snapshot) && !record.submission && !hasDraftChatSettings(record)) return undefined;
  const blobIds = new Set<string>();
  const nodes: SerializedComposerDoc["nodes"][number][] = [];
  for (const node of snapshot.doc.nodes) {
    if (node.type === "text") { nodes.push(node); continue; }
    const { image, ...chip } = node.chip;
    const blobId = image && blobIdForImage(image);
    if (image && !blobId && !chip.path) continue;
    if (blobId) blobIds.add(blobId);
    nodes.push({ type: "chip", chip: { ...chip, ...(blobId ? { imageBlobId: blobId, imageMimeType: image!.mimeType } : {}) } });
  }
  const { snapshot: _snapshot, pendingBlobIds: _pendingBlobIds, ...metadata } = record;
  const persisted: PersistedDraftRecord = {
    ...metadata, storageKey: draftStorageKey(record.targetId, record.kind, record.key), version: 1,
    doc: { ...snapshot.doc, nodes }, text: snapshot.text, blobIds: [...blobIds],
  };
  // Unknown images may have been removed, so text is rebuilt from the remaining doc.
  return rebuildPersistedRecord(persisted);
}

function localizeRestoredDoc(doc: ComposerDoc, zh: boolean): ComposerDoc {
  let image = 0, paste = 0, video = 0, audio = 0;
  return normalizeDoc({ ...doc, nodes: doc.nodes.map(node => {
    if (node.type === "text") return node;
    let chip = node.chip;
    if (chip.kind === "image" && !chip.path) {
      const n = ++image;
      chip = { ...chip, label: defaultImageChipLabel(n, zh), ...(chip.atom?.type === "image" ? { atom: { ...chip.atom, n } } : {}) };
    }
    if (chip.atom?.type === "paste") chip = { ...chip, atom: { ...chip.atom, n: ++paste } };
    if (chip.atom?.type === "audio") chip = { ...chip, atom: { ...chip.atom, n: ++audio } };
    if (chip.atom?.type === "video") chip = { ...chip, atom: { ...chip.atom, n: ++video } };
    const label = chip.sessionReference ? sessionReferenceLabel(chip.sessionReference, zh) : localizedAtomChipLabel(chip, zh);
    if (label !== chip.label) chip = { ...chip, label };
    return { type: "chip", chip };
  }) });
}

export function localizeDraftSnapshot(snapshot: ComposerSnapshot, zh: boolean): ComposerSnapshot {
  return snapshotFromDoc(localizeRestoredDoc(snapshot.doc, zh));
}

/** retainUnloaded is only used for metadata hydration; a confirmed missing blob is dropped. */
export function restorePersistedSnapshot(
  record: PersistedDraftRecord,
  blobs: ReadonlyMap<string, PersistedDraftBlob>,
  zh: boolean,
  retainUnloaded = false,
): ComposerSnapshot {
  const nodes = record.doc.nodes.flatMap((node): ComposerNode[] => {
    if (node.type === "text") return [node];
    const { imageBlobId, imageMimeType, ...chip } = node.chip;
    const blob = imageBlobId && blobs.get(imageBlobId);
    if (imageBlobId && !blob && !retainUnloaded && !chip.path) return [];
    const image: PromptImage | undefined = blob ? { type: "image", mimeType: blob.mimeType, data: blob.data }
      : imageBlobId && retainUnloaded ? { type: "image", mimeType: imageMimeType ?? "image/png", data: "" } : undefined;
    return [{ type: "chip", chip: { ...chip, ...(image ? { image } : {}) } }];
  });
  return snapshotFromDoc(localizeRestoredDoc({ ...record.doc, nodes }, zh));
}

function rebuildPersistedRecord(record: PersistedDraftRecord): PersistedDraftRecord | undefined {
  const snapshot = restorePersistedSnapshot(record, new Map(), true, true);
  if (snapshotIsEmpty(snapshot) && !record.submission && !hasDraftChatSettings(record)) return undefined;
  const byId = new Map(record.doc.nodes.flatMap(node => node.type === "chip" ? [[node.chip.id, node.chip] as const] : []));
  const nodes: SerializedComposerDoc["nodes"] = snapshot.doc.nodes.map(node => {
    if (node.type === "text") return node;
    const { image: _image, ...chip } = node.chip;
    const original = byId.get(chip.id);
    return { type: "chip", chip: { ...chip, ...(original?.imageBlobId ? { imageBlobId: original.imageBlobId, imageMimeType: original.imageMimeType ?? "image/png" } : {}) } };
  });
  return { ...record, doc: { ...record.doc, nodes }, text: snapshot.text, blobIds: [...new Set(nodes.flatMap(node => node.type === "chip" && node.chip.imageBlobId ? [node.chip.imageBlobId] : []))], ...(record.kind === "new-chat" ? { titlePreview: draftTitlePreview(snapshot) } : {}) };
}

export type DraftEviction = {
  readonly records: readonly PersistedDraftRecord[];
  readonly removedStorageKeys: readonly string[];
  readonly changedRecords: readonly PersistedDraftRecord[];
  readonly removedBlobIds: readonly string[];
};

/** Calculate record LRU, image LRU and orphan collection without reading image data. */
export function evictOverBudget(
  records: readonly PersistedDraftRecord[],
  blobs: readonly DraftBlobMetadata[],
  protectedStorageKeys: ReadonlySet<string> = new Set(),
  options: { maxRecords?: number | undefined; maxImageBytes?: number | undefined; protectedBlobIds?: ReadonlySet<string> } = {},
): DraftEviction {
  const kept = new Map(records.map(record => [record.storageKey, record]));
  const oldest = [...records].sort((a, b) => a.updatedAt - b.updatedAt);
  const removedStorageKeys: string[] = [], changedRecords: PersistedDraftRecord[] = [];
  for (const record of oldest) {
    if (kept.size <= (options.maxRecords ?? DRAFT_RECORD_LIMIT)) break;
    if (record.kind === "pending-prompt" || protectedStorageKeys.has(record.storageKey)) continue;
    kept.delete(record.storageKey);
    removedStorageKeys.push(record.storageKey);
  }
  const referencedIds = (): Set<string> => new Set([...kept.values()].flatMap(record => record.blobIds).concat([...(options.protectedBlobIds ?? [])]));
  const bytes = new Map(blobs.map(blob => [blob.blobId, blob.bytes]));
  const totalBytes = (): number => [...referencedIds()].reduce((sum, id) => sum + (bytes.get(id) ?? 0), 0);
  for (const original of oldest) {
    if (totalBytes() <= (options.maxImageBytes ?? DRAFT_IMAGE_BUDGET_BYTES)) break;
    const record = kept.get(original.storageKey);
    if (!record?.blobIds.length || record.kind === "pending-prompt" || protectedStorageKeys.has(record.storageKey)) continue;
    const nodes = record.doc.nodes.flatMap((node): SerializedComposerDoc["nodes"][number][] => {
      if (node.type === "text" || !node.chip.imageBlobId) return [node];
      if (!node.chip.path) return [];
      const { imageBlobId: _imageBlobId, imageMimeType: _imageMimeType, ...chip } = node.chip;
      return [{ type: "chip", chip }];
    });
    const changed = rebuildPersistedRecord({ ...record, doc: { ...record.doc, nodes } });
    if (changed) { kept.set(record.storageKey, changed); changedRecords.push(changed); }
    else { kept.delete(record.storageKey); removedStorageKeys.push(record.storageKey); }
  }
  const references = referencedIds();
  return { records: [...kept.values()], removedStorageKeys, changedRecords, removedBlobIds: blobs.filter(blob => !references.has(blob.blobId)).map(blob => blob.blobId) };
}

// Immutable PromptImages are hashed once. The deterministic provisional address
// is immediately usable by the synchronous rescue path, then upgraded to SHA-256.
let imageHashes = new WeakMap<PromptImage, string>();
let pendingHashes = new WeakMap<PromptImage, Promise<string>>();

function fallbackImageHash(image: PromptImage): string {
  let first = 0x811c9dc5, second = 0x9e3779b9;
  const consume = (value: string): void => {
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x85ebca6b);
    }
  };
  consume(image.mimeType); consume(":"); consume(image.data);
  return `js-${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}-${image.data.length}`;
}

export function cachedImageBlobId(image: PromptImage): string | undefined { return imageHashes.get(image); }

export function prepareImageBlobId(image: PromptImage): { readonly blobId: string; readonly settled: Promise<string> } {
  const existing = imageHashes.get(image);
  if (existing) return { blobId: existing, settled: pendingHashes.get(image) ?? Promise.resolve(existing) };
  const provisional = fallbackImageHash(image);
  imageHashes.set(image, provisional);
  const hashCache = imageHashes;
  const subtle = globalThis.crypto?.subtle;
  const settled = subtle ? subtle.digest("SHA-256", new TextEncoder().encode(`${image.mimeType}:${image.data}`)).then(buffer => {
    const id = `sha256-${Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("")}`;
    hashCache.set(image, id);
    return id;
  }).catch(() => provisional) : Promise.resolve(provisional);
  pendingHashes.set(image, settled);
  return { blobId: provisional, settled };
}

export function createDraftId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function __resetDraftImageHashesForTests(): void {
  imageHashes = new WeakMap(); pendingHashes = new WeakMap();
}
