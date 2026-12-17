/**
 * Shared conversation sanitizer for live events and (plan 02) transcript mapping.
 *
 * Truncates, redacts secret-shaped keys, drops providerPayload, and rejects
 * cyclic / non-JSON values. Import this module instead of copying
 * conversationRedactKey or a second redaction regex.
 */
import * as os from "node:os";
import {
	shortenHomePath as shorten,
	projectAdvisorContent as advisor,
	projectConversationJson,
} from "../generated/contracts/transcript-projection";
export {
	fnv1aHex,
	publicConversationToolCallId as publicToolCallId,
} from "../generated/contracts/transcript-projection";
import {
	CONVERSATION_LIMITS,
	type FieldSanitizationNote,
	type ConversationContentBlock,
	type ContentOmission,
	type JsonValue,
} from "../conversation-protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8ByteLength(text: string): number {
	return encoder.encode(text).byteLength;
}

export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
	if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
	const bytes = encoder.encode(text);
	if (bytes.byteLength <= maxBytes) return { text, truncated: false };
	let end = maxBytes;
	while (end > 0 && ((bytes[end] ?? 0) & 0b1100_0000) === 0b1000_0000) end -= 1;
	return { text: decoder.decode(bytes.subarray(0, end)), truncated: true };
}

export function shortenHomePath(text: string, homeDir = os.homedir()): string {
	return shorten(text, homeDir);
}

export function sanitizePublicText(
	text: string,
	maxBytes: number,
	homeDir = os.homedir(),
): { text: string; truncated: boolean } {
	return truncateUtf8(shortenHomePath(text, homeDir), maxBytes);
}

export function projectAdvisorContent(details: unknown, content: unknown): ConversationContentBlock[] {
	return advisor(details, content, os.homedir());
}

export function hasAdvisorContent(details: unknown, content: unknown): boolean {
	return projectAdvisorContent(details, content).length > 0;
}

export type SanitizeJsonResult = {
	value: JsonValue | undefined;
	truncated: boolean;
	changed?: boolean;
	sanitization?: FieldSanitizationNote;
	omission?: ContentOmission;
};

export function publicJsonProjection(value: unknown, homeDir = os.homedir(), maxDepth?: number): SanitizeJsonResult {
	const projected = projectConversationJson(value, homeDir, maxDepth);
	return { ...projected, truncated: !!projected.omission };
}

/** Reduce the largest strings together, then retain core arguments even if
 * a very large list still exceeds the live-start budget. */
function shrinkToBudget(value: JsonValue, maxBytes: number): SanitizeJsonResult {
	const size = utf8ByteLength(JSON.stringify(value));
	if (size <= maxBytes) return { value, truncated: false };
	const preview = (input: JsonValue, ratio: number): JsonValue => {
		if (typeof input === "string")
			return truncateUtf8(input, Math.max(32, Math.floor(utf8ByteLength(input) * ratio))).text;
		if (Array.isArray(input)) return input.slice(0, 128).map(item => preview(item, ratio));
		if (input && typeof input === "object") {
			return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, preview(item, ratio)]));
		}
		return input;
	};
	for (let ratio = maxBytes / size; ratio > 0.001; ratio /= 2) {
		const partial = preview(value, ratio);
		if (utf8ByteLength(JSON.stringify(partial)) <= maxBytes) return { value: partial, truncated: true };
	}
	const shell: Record<string, JsonValue> = {};
	if (value && typeof value === "object" && !Array.isArray(value)) {
		for (const key of ["path", "command", "cmd", "name", "action", "pattern", "query", "content"]) {
			const member = (value as Record<string, JsonValue>)[key];
			if (typeof member === "string") shell[key] = truncateUtf8(member, 512).text;
		}
	}
	return { value: utf8ByteLength(JSON.stringify(shell)) <= maxBytes ? shell : undefined, truncated: true };
}

export function sanitizeJsonValue(
	value: unknown,
	options: { maxBytes?: number; maxDepth?: number; homeDir?: string } = {},
): SanitizeJsonResult {
	const maxBytes = options.maxBytes ?? CONVERSATION_LIMITS.JSON_VALUE_MAX_BYTES;
	const maxDepth = options.maxDepth ?? CONVERSATION_LIMITS.JSON_VALUE_MAX_DEPTH;
	const homeDir = options.homeDir ?? os.homedir();
	const walked = publicJsonProjection(value, homeDir, maxDepth);
	if (walked.value === undefined) return walked;
	const shrunk = shrinkToBudget(walked.value, maxBytes);
	return {
		...walked,
		...shrunk,
		changed: walked.changed || shrunk.truncated,
		truncated: walked.truncated || shrunk.truncated,
	};
}

export function sanitizeToolArguments(
	value: unknown,
	options: {
		maxBytes?: number;
		maxDepth?: number;
		homeDir?: string;
		complete?: boolean;
		argumentsVerbatim?: true;
	} = {},
): {
	arguments?: JsonValue;
	truncated: boolean;
	sanitization?: FieldSanitizationNote;
	omission?: ContentOmission;
	argumentsVerbatim?: true;
} {
	if (value === undefined) return { truncated: false };
	const sanitized: ReturnType<typeof publicJsonProjection> = options.complete
		? publicJsonProjection(value, options.homeDir)
		: sanitizeJsonValue(value, options);
	if (sanitized.value === undefined)
		return { truncated: true, omission: sanitized.omission ?? { state: "unavailable", reason: "unsupported" } };
	return {
		arguments: sanitized.value,
		...(options.argumentsVerbatim &&
			!sanitized.changed &&
			!sanitized.truncated && { argumentsVerbatim: true as const }),
		...(sanitized.sanitization && { sanitization: sanitized.sanitization }),
		truncated: sanitized.truncated,
		...(sanitized.omission && { omission: sanitized.omission }),
	};
}
