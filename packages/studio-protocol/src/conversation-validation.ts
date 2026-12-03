import { ContractValidationError } from "./contract-error.js";
import {
  CONVERSATION_LIMITS,
  type ConversationTranscriptPage,
} from "./contracts/conversation.js";
import type { OpaqueCursor } from "./contracts/ids.js";
import { utf8ByteLength } from "./conversation-text.js";

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ContractValidationError("expected an object", path);
  }
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ContractValidationError("expected a non-empty string", path);
  }
  return value;
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new ContractValidationError("expected a positive safe integer", path);
  }
  return value as number;
}

export function parseOpaqueConversationCursor(value: unknown, path: string): OpaqueCursor {
  const cursor = nonEmptyString(value, path);
  if (cursor.length > CONVERSATION_LIMITS.CURSOR_MAX_CHARS) {
    throw new ContractValidationError(
      `cursor must be at most ${CONVERSATION_LIMITS.CURSOR_MAX_CHARS} characters`,
      path,
    );
  }
  return cursor as OpaqueCursor;
}

/** Preserve page identity, cursor and budget boundaries without re-projecting Runtime items. */
export function parseConversationTranscriptPage(value: unknown, path = "$page"): ConversationTranscriptPage {
  const input = record(value, path);
  positiveInteger(input.runtimeEpoch, `${path}.runtimeEpoch`);
  nonEmptyString(input.sessionId, `${path}.sessionId`);
  if (!Array.isArray(input.items)) {
    throw new ContractValidationError("expected an array", `${path}.items`);
  }
  if (input.items.length > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX) {
    throw new ContractValidationError(
      `items must contain at most ${CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX} entries`,
      `${path}.items`,
    );
  }
  parseOpaqueConversationCursor(input.headCursor, `${path}.headCursor`);
  if (input.olderCursor !== undefined) parseOpaqueConversationCursor(input.olderCursor, `${path}.olderCursor`);
  if (utf8ByteLength(JSON.stringify(input)) > CONVERSATION_LIMITS.PAGE_MAX_BYTES) {
    throw new ContractValidationError(
      `transcript page exceeds ${CONVERSATION_LIMITS.PAGE_MAX_BYTES} UTF-8 bytes`,
      path,
    );
  }
  return input as unknown as ConversationTranscriptPage;
}

export function parseSessionTranscriptReadLimit(value: unknown, path: string): number {
  const limit = positiveInteger(value, path);
  if (limit < CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MIN || limit > CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX) {
    throw new ContractValidationError(
      `limit must be between ${CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MIN} and ${CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX}`,
      path,
    );
  }
  return limit;
}
