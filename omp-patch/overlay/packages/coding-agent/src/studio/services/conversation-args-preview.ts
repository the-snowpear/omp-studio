import type { ToolCall } from "@oh-my-pi/pi-ai";
import { getStreamingPartialJson } from "@oh-my-pi/pi-ai/utils/block-symbols";
import { decodeStreamedToolArgs, streamingStringKeysForTool } from "../../modes/controllers/tool-args-reveal";
import { isReplyWrite } from "../../session/transcript/reply-write";
import { CONVERSATION_LIMITS, type StreamingToolArgsPreview } from "../conversation-protocol";
import { isReplyWriteCall } from "../generated/contracts/transcript-projection";
import { sanitizePublicText, shortenHomePath } from "./conversation-sanitizer";

const PREVIEW_BYTES = 32 * 1024;
const RAW_LIMIT = 256 * 1024;
const PATH_BYTES = 4096;

// A JavaScriptCore substring can pin its entire provider buffer. Detach
// retained slices, preserving even a surrogate split across native deltas.
function detached(text: string): string {
	const encoding = text.isWellFormed() ? "utf8" : "utf16le";
	return Buffer.from(text, encoding).toString(encoding);
}

function inputTail(text: string): string {
	return text.length <= PREVIEW_BYTES + 1 ? text : detached(text.slice(-PREVIEW_BYTES - 1));
}

/** Before a write's path arrives it may need either a reply head or a file
 * tail. An ASCII character may be encoded as six JSON units (\uXXXX). */
export function pendingWriteArgs(raw: string): string {
	const head = 6 * CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES + 8;
	return rollJson(raw, head) ?? detached(raw.slice(0, head));
}

function escapeBoundary(raw: string, at: number): number {
	const escape = /\\u[\da-f]{0,3}$/i.exec(raw.slice(at - 5, at));
	const cut = at - (escape?.[0].length ?? 0);
	let run = cut;
	while (raw[run - 1] === "\\") run--;
	return cut - ((cut - run) % 2);
}

/** Compact only the interior of a long JSON string. Keep the surrounding
 * object intact: a subsequent argument must never become part of the text.
 * Large unrelated structures fall back to the provider's parsed fields. */
function rollJson(raw: string, head = 0): string | undefined {
	const limit = RAW_LIMIT + head;
	if (raw.length <= limit) return raw;
	// Each character consumes at most two units without \uXXXX. Leave an
	// extra escape at the cut so it cannot leak into the displayed tail.
	const tail = (raw.includes("\\u") ? 6 : 2) * PREVIEW_BYTES + 8;
	let start = -1;
	for (let i = 0; i <= raw.length; i++) {
		if (raw[i] === "\\" && i + 1 < raw.length) {
			i++;
			continue;
		}
		if (i < raw.length && raw[i] !== '"') continue;
		if (start < 0) {
			start = i + 1;
			continue;
		}
		if (i - start > head + tail) {
			const from = head ? escapeBoundary(raw, start + head) : start;
			const to = escapeBoundary(raw, i - tail);
			const compact = raw.slice(0, from) + raw.slice(to);
			if (compact.length <= limit) return detached(compact);
		}
		start = -1;
	}
	return undefined;
}

function publicTail(value: string) {
	const text = shortenHomePath(value);
	const bytes = Buffer.from(text.slice(-PREVIEW_BYTES - 1));
	if (bytes.length <= PREVIEW_BYTES) return { text };
	let start = bytes.length - PREVIEW_BYTES;
	while ((bytes[start] & 0xc0) === 0x80) start++;
	return { text: bytes.subarray(start).toString(), truncated: true };
}

/** Only the current private decoding window lives between ticks. Do not
 * retain the provider's entire call, message or raw argument object. */
export class ConversationArgsPreview {
	readonly #keys: readonly string[];
	#rawInput = false;
	#raw: string | undefined = "";
	#length = 0;
	#path?: string;
	#fallback: Record<string, string> = {};
	lastSent = -Infinity;
	timer?: unknown;

	constructor(
		readonly messageId: string,
		readonly turnId: string,
		readonly toolCallId: string,
		readonly name: string,
	) {
		this.#keys = name === "bash" ? ["command"] : streamingStringKeysForTool(name, false)!;
	}

	append(call: ToolCall, delta: string): void {
		this.#rawInput = call.name === "edit" && call.customWireName !== undefined;
		const prefix = getStreamingPartialJson(call);
		if (prefix !== undefined && (prefix.length <= RAW_LIMIT || prefix.length <= this.#length)) {
			this.#raw = "";
			this.#length = 0;
		}
		let addition = prefix?.slice(this.#length) ?? delta;
		if (prefix && this.#length && addition.length <= RAW_LIMIT) addition = detached(addition);
		this.#length += addition.length;
		if (this.#raw !== undefined) {
			const raw = this.#raw + addition;
			this.#raw = this.#rawInput ? inputTail(raw) : rollJson(raw);
		}
		const path = call.arguments.path ?? call.arguments.file_path;
		if (typeof path === "string") this.#path = sanitizePublicText(path, PATH_BYTES).text;
		// Some providers project a dialect-specific value only in arguments.
		// Keep that fallback bounded too.
		this.#fallback = {};
		for (const key of this.#keys) {
			const value = call.arguments[key];
			if (typeof value === "string") this.#fallback[key] = inputTail(shortenHomePath(value));
		}
	}

	read(): StreamingToolArgsPreview | undefined {
		const args = this.#raw
			? decodeStreamedToolArgs(this.#raw, {
					rawInput: this.#rawInput,
					fullArgs: this.#fallback,
					streamingStringKeys: this.#keys,
				})
			: this.#fallback;
		const path = args.path ?? args.file_path ?? this.#path;
		if (isReplyWrite(this.name, { path }) !== false || isReplyWriteCall(this.name, { path })) return;
		for (const key of this.#keys) {
			const value = args[key];
			if (typeof value !== "string" || !value) continue;
			return {
				key,
				...publicTail(value),
				...(typeof path === "string" && path && { targetPath: sanitizePublicText(path, PATH_BYTES).text }),
			};
		}
	}
}
