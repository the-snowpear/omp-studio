import type { ConversationItem, HistoryEntryId, ThreadId, WorkspaceId } from "@omp-studio/client-contract";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { referenceCodec } from "./referenceCodec";
import { newChipId, type ComposerChip } from "./types";

export type SessionReferenceSource = {
  readonly targetId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly workspaceName?: string | undefined;
  readonly title?: string | undefined;
  readonly historyId?: HistoryEntryId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly previewThreadId?: string | undefined;
};

export type SessionReferenceMessage = {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly truncated?: boolean;
};

export type SessionReference = {
  readonly sessionId: string;
  readonly title?: string | undefined;
  readonly source?: SessionReferenceSource | undefined;
  readonly matches?: readonly SessionReferenceSource[] | undefined;
  readonly messages: readonly SessionReferenceMessage[];
};

const SESSION_REFERENCE_TAG = "session-reference";
export const SESSION_REFERENCE_START = "<" + SESSION_REFERENCE_TAG + " ";
export const SESSION_REFERENCE_MESSAGE_LIMIT = 6;
const MESSAGE_CHAR_LIMIT = 1_000;

export function isSessionIdCandidate(text: string): boolean {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(text);
}

export type SessionMentionAtom = Extract<RichTextAtom, { type: "mention" }>;

const SESSION_URI_RE = /session:\/\/[^\s<>)\]}"'`，。；：！？、）】」』》”’…]+/gu;
const TRAILING_URI_PUNCTUATION = /[.,;:!?]+$/u;

function isSessionUriAutoId(sessionId: string): boolean {
  return isSessionIdCandidate(sessionId)
    || /^preview-session-[a-z0-9_-]+$/iu.test(sessionId)
    || /^[0-9a-f]{8,}$/iu.test(sessionId)
    || /^[0-9][0-9a-z]{25}$/iu.test(sessionId);
}

export function parseSessionUri(url: string): string | undefined {
  if (!url.startsWith("session://")) return undefined;
  const raw = url.slice("session://".length).split(/[/?#]/u, 1)[0]?.trim();
  if (!raw) return undefined;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return raw;
  }
}

export function nextSessionUri(
  text: string,
  from: number,
  isBoundary: (index: number) => boolean,
): { readonly start: number; readonly end: number; readonly url: string; readonly sessionId: string } | null {
  if (!text.includes("session://")) return null;
  SESSION_URI_RE.lastIndex = from;
  for (let match = SESSION_URI_RE.exec(text); match; match = SESSION_URI_RE.exec(text)) {
    if (!isBoundary(match.index)) continue;
    const url = match[0].replace(TRAILING_URI_PUNCTUATION, "");
    const sessionId = parseSessionUri(url);
    if (sessionId && isSessionUriAutoId(sessionId)) {
      return { start: match.index, end: match.index + url.length, url, sessionId };
    }
  }
  return null;
}

export function sessionMentionAtom(
  reference: SessionReference,
  label: string,
  url = `session://${reference.sessionId}`,
): SessionMentionAtom {
  return {
    type: "mention",
    url,
    category: "chat",
    label,
  };
}

export function canUseNativeSessionReference(
  reference: SessionReference,
  options: { readonly nativeAvailable?: boolean; readonly crossEnvironment?: boolean } = {},
): boolean {
  if (!options.nativeAvailable || reference.messages.length > 0 || options.crossEnvironment) return false;
  if (!reference.source && reference.matches !== undefined) return false;
  return true;
}

export function sessionChipFromMention(atom: SessionMentionAtom, zh: boolean): ComposerChip | null {
  const sessionId = parseSessionUri(atom.url);
  if (!sessionId) return null;
  const title = atom.label && atom.label !== atom.url ? atom.label : undefined;
  const reference: SessionReference = { sessionId, ...(title ? { title } : {}), messages: [] };
  return {
    id: newChipId(),
    kind: "session",
    label: sessionReferenceLabel(reference, zh),
    sessionReference: reference,
    atom,
  };
}

export function sessionChipWire(
  chip: ComposerChip,
): { readonly kind: "native"; readonly atom: SessionMentionAtom } | { readonly kind: "inline"; readonly text: string } | null {
  if (chip.kind !== "session" || !chip.sessionReference) return null;
  if (chip.sessionReference.messages.length === 0 && chip.atom?.type === "mention") {
    return { kind: "native", atom: chip.atom };
  }
  return { kind: "inline", text: serializeSessionReference(chip.sessionReference) };
}

export function matchesSessionReference(
  existing: SessionReference,
  incoming: SessionReference,
  isCrossEnvironment?: (source: SessionReferenceSource) => boolean,
): boolean {
  if (existing.sessionId !== incoming.sessionId) return false;
  if (existing.source && incoming.source) return sameSessionSource(existing.source, incoming.source);
  const cross = (source?: SessionReferenceSource) => !!source && isCrossEnvironment?.(source) === true;
  return !cross(existing.source) && !cross(incoming.source);
}

export function mergeLocatedSessionReference(
  reference: SessionReference,
  matches: readonly SessionReferenceSource[],
  options: {
    readonly workspaceId?: string | undefined;
    readonly isCrossEnvironment?: ((source: SessionReferenceSource) => boolean) | undefined;
    readonly allowCrossEnvironmentFallback?: boolean | undefined;
  } = {},
): SessionReference | null {
  if (reference.source) return null;
  const sameEnv = matches.filter(match => options.isCrossEnvironment?.(match) !== true);
  const picked = sameEnv.length === 1
    ? sameEnv[0]
    : sameEnv.find(match => match.workspaceId === options.workspaceId)
      ?? (options.allowCrossEnvironmentFallback !== false && matches.length === 1 ? matches[0] : undefined);
  if (picked) return { ...reference, source: picked, ...(matches.length > 1 ? { matches } : {}) };
  if (matches.length > 1) return { ...reference, matches };
  return null;
}

export function sessionSourceKey(source: SessionReferenceSource): string {
  return JSON.stringify([source.targetId, source.workspaceId, source.previewThreadId]);
}

export function sameSessionSource(left?: SessionReferenceSource, right?: SessionReferenceSource): boolean {
  return left === undefined || right === undefined ? left === right : sessionSourceKey(left) === sessionSourceKey(right);
}

/** Preserve quoted text while keeping native prompt directives inert. */
function quoteJson(value: unknown): string {
  return JSON.stringify(value).replace(/[@^+<]|\/(?=skill:)/gu, character =>
    "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

const codec = referenceCodec<{ sessionId: string; text: string }>(
  SESSION_REFERENCE_TAG,
  value => typeof value?.sessionId === "string" && value.sessionId.length > 0,
  quoteJson,
);

export function serializeSessionReference(reference: SessionReference): string {
  return codec.serialize({
    sessionId: reference.sessionId,
    text: reference.messages.length > 0 ? quoteJson(reference.messages) : "",
  });
}

export function nextSessionReference(text: string, from: number) {
  let cursor = from;
  for (let frame = codec.next(text, cursor); frame; frame = codec.next(text, cursor)) {
    cursor = frame.end;
    const { sessionId, text: body } = frame.reference;
    if (body.length === 0) return { start: frame.start, end: frame.end, reference: { sessionId, messages: [] } };
    try {
      const messages = JSON.parse(body) as SessionReferenceMessage[];
      if (Array.isArray(messages) && messages.length <= SESSION_REFERENCE_MESSAGE_LIMIT && messages.every(message =>
        (message?.role === "user" || message?.role === "assistant") && typeof message.text === "string",
      )) return {
        start: frame.start,
        end: frame.end,
        reference: { sessionId, messages: messages.map(({ role, text, truncated }) => ({
          role, text, ...(truncated === true && { truncated }),
        })) },
      };
    } catch {
      // A broken reference remains ordinary pasted text.
    }
  }
  return null;
}

export function sessionReferenceChip(
  reference: SessionReference,
  zh: boolean,
  options?: { readonly native?: boolean; readonly url?: string },
): ComposerChip {
  const label = sessionReferenceLabel(reference, zh);
  const native = options?.native === true && reference.messages.length === 0;
  return {
    id: newChipId(),
    kind: "session",
    label,
    sessionReference: reference,
    ...(native ? { atom: sessionMentionAtom(reference, label, options?.url) } : {}),
  };
}

export function sessionReferenceLabel(reference: SessionReference, zh: boolean): string {
  return reference.source?.title || reference.title || (zh ? "会话 " : "Session ") + reference.sessionId.slice(0, 8);
}

export function recentSessionMessages(items: readonly ConversationItem[]): SessionReferenceMessage[] {
  const messages: SessionReferenceMessage[] = [];
  for (let index = items.length - 1; index >= 0 && messages.length < SESSION_REFERENCE_MESSAGE_LIMIT; index--) {
    const item = items[index]!;
    if (item.kind === "resetBoundary") break;
    if (item.kind !== "message" || item.excludeFromContext || (item.role !== "user" && item.role !== "assistant")) continue;
    const textBlocks = item.content.filter(block => block.type === "text");
    const text = textBlocks.map(block => block.text).join("\n");
    if (!text.trim()) continue;
    const characters = Array.from(text);
    const truncated = characters.length > MESSAGE_CHAR_LIMIT || textBlocks.some(block => block.truncated);
    messages.push({
      role: item.role,
      text: characters.slice(0, MESSAGE_CHAR_LIMIT).join(""),
      ...(truncated && { truncated }),
    });
  }
  return messages.reverse();
}
