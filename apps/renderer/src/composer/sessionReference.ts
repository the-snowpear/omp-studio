import { CHAT_WORKSPACE_ID, type ConversationItem, type HistoryEntryId, type ThreadId, type WorkspaceId } from "@omp-studio/client-contract";
import type { RichTextAtom, SessionKind } from "@omp-studio/studio-protocol";
import { referenceCodec } from "./referenceCodec";
import { parseSessionUri } from "./sessionUri";
import { newChipId, type ComposerChip } from "./types";

export { isSessionIdCandidate, nextSessionUri, parseSessionUri } from "./sessionUri";

export type SessionReferenceSource = {
  readonly targetId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly sessionId?: string | undefined;
  readonly archived?: boolean | undefined;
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
  /** Original resource, including its selectors. An inline-only reference has no URL. */
  readonly nativeUrl?: string | undefined;
  readonly title?: string | undefined;
  readonly source?: SessionReferenceSource | undefined;
  readonly matches?: readonly SessionReferenceSource[] | undefined;
  readonly messages: readonly SessionReferenceMessage[];
};

const SESSION_REFERENCE_TAG = "session-reference";
export const SESSION_REFERENCE_START = "<" + SESSION_REFERENCE_TAG + " ";
export const SESSION_REFERENCE_MESSAGE_LIMIT = 6;
const MESSAGE_CHAR_LIMIT = 1_000;
type SessionMentionAtom = Extract<RichTextAtom, { type: "mention" }>;

export function canUseNativeSessionReference(reference: SessionReference, options: {
  nativeAvailable?: boolean | undefined;
  crossEnvironment?: boolean | undefined;
  workspaceId?: string | undefined;
  targetId?: string | null | undefined;
  sessionKind?: SessionKind | undefined;
}): boolean {
  if (options.sessionKind === "chat" || !options.nativeAvailable || !reference.nativeUrl || reference.messages.length || options.crossEnvironment) return false;
  const { source, matches } = reference;
  if (!source) return matches === undefined; // An original native atom, not a completed lookup.
  if (source.archived || matches?.length === 0) return false;
  if (source.workspaceId === CHAT_WORKSPACE_ID && source.targetId === null && options.targetId === null) {
    return matches?.some(match => match.targetId === null && match.workspaceId === CHAT_WORKSPACE_ID && match.sessionId === source.sessionId) === true
      && !matches.some(match => match.targetId === null && match.workspaceId !== CHAT_WORKSPACE_ID);
  }
  // Runtime resolves the current cwd first. A bare ID cannot select another project's copy.
  if (options.workspaceId !== undefined) return source.workspaceId === options.workspaceId;
  return !matches?.some(other => other.targetId === source.targetId && other.workspaceId !== source.workspaceId);
}

export function sessionChipFromMention(atom: SessionMentionAtom, zh: boolean): ComposerChip | null {
  const sessionId = parseSessionUri(atom.url);
  if (!sessionId) return null;
  const title = atom.label && atom.label !== atom.url ? atom.label : undefined;
  return sessionReferenceChip({ sessionId, nativeUrl: atom.url, title, messages: [] }, zh, { native: true });
}

export function sessionChipWire(chip: ComposerChip):
  { kind: "native"; atom: SessionMentionAtom } | { kind: "inline"; text: string } | null {
  if (chip.kind !== "session" || !chip.sessionReference) return null;
  if (!chip.sessionReference.messages.length && chip.atom?.type === "mention") return { kind: "native", atom: chip.atom };
  return { kind: "inline", text: serializeSessionReference(chip.sessionReference) };
}

export function sameSessionMessage(left: SessionReferenceMessage, right: SessionReferenceMessage): boolean {
  return left.role === right.role && left.text === right.text && !!left.truncated === !!right.truncated;
}

/** Bind a resolved prefix to its full ID without dropping the original range/query. */
function sessionResourceUrl(reference: SessionReference): string | undefined {
  const url = reference.nativeUrl;
  return url && reference.source?.sessionId && parseSessionUri(url) !== reference.sessionId
    ? url.replace(/^session:\/\/[^:?#/]+/u, () => `session://${reference.sessionId}`) : url;
}

export function matchesSessionReference(left: SessionReference, right: SessionReference): boolean {
  return left.sessionId === right.sessionId && sessionResourceUrl(left) === sessionResourceUrl(right) && sameSessionSource(left.source, right.source)
    && left.messages.length === right.messages.length && left.messages.every((message, i) => sameSessionMessage(message, right.messages[i]!));
}

export function mergeLocatedSessionReference(reference: SessionReference, matches: readonly SessionReferenceSource[]): SessionReference {
  const known = reference.source;
  const candidates = known ? matches.filter(match => sameSessionSource(match, known)) : matches;
  const exact = known && candidates.find(match => match.sessionId === (known.sessionId ?? reference.sessionId));
  const source = exact ?? (candidates.length === 1 ? candidates[0] : !matches.length ? known : undefined);
  return { ...reference, sessionId: source?.sessionId ?? reference.sessionId, source, matches };
}

export function sessionSourceKey(source: SessionReferenceSource): string {
  return JSON.stringify([source.targetId, source.workspaceId, source.sessionId, source.previewThreadId]);
}

function sameSessionSource(left?: SessionReferenceSource, right?: SessionReferenceSource): boolean {
  return left === right || (!!left && !!right && left.targetId === right.targetId && left.workspaceId === right.workspaceId);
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

export function sessionReferenceChip(reference: SessionReference, zh: boolean, options: {
  id?: string | undefined; native?: boolean; url?: string | undefined;
} = {}): ComposerChip {
  const nativeUrl = reference.nativeUrl ?? options.url ?? (options.native ? `session://${reference.sessionId}` : undefined);
  const resource = nativeUrl === reference.nativeUrl ? reference : { ...reference, nativeUrl };
  const title = reference.source?.title || reference.title;
  const url = sessionResourceUrl(resource);
  return {
    id: options.id ?? newChipId(), kind: "session", label: sessionReferenceLabel(resource, zh), sessionReference: resource,
    ...(url && options.native && !reference.messages.length ? { atom: { type: "mention", category: "chat", url, label: title || url } as const } : {}),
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
    messages.push({ role: item.role, text: characters.slice(0, MESSAGE_CHAR_LIMIT).join(""), ...(truncated && { truncated }) });
  }
  return messages.reverse();
}
