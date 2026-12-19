import type { BtwStatus, BtwErrorCode } from "./generated/contracts/btw";
export * from "./generated/contracts/btw";

export const BTW_STATUSES = ["running", "completed", "failed", "aborted"] as const satisfies readonly BtwStatus[];

export const BTW_ERROR_CODES = ["INTERNAL_ERROR", "OUTPUT_LIMIT"] as const satisfies readonly BtwErrorCode[];

/**
 * Legacy size hint retained for API consumers. Native BTW answers are no longer
 * capped by this value; the enclosing transport frame supplies its own limit.
 */
export const BTW_TEXT_MAX_CHARS = 1024 * 1024;

/** Bound on the opaque ephemeral id so a malformed frame cannot grow the state. */
export const BTW_ID_MAX_CHARS = 128;

export const BTW_ERROR_MESSAGE_MAX_CHARS = 512;
