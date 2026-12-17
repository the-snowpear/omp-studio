import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
	closeSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	READ_BLOCK_MAX_ENCODED_BYTES,
	type ContentLocation,
	type ConversationMessageItem,
	type DeferredContentRef,
	type SessionTranscriptReadBlockInput,
} from "../generated/contracts/conversation";
import {
	fieldEvidence,
	fieldLocation,
	projectionAuthority,
	publicField,
	readBlockOffset,
	readBlockSlice,
} from "../generated/contracts/transcript-budget";
import { StudioDomainError } from "../domain-error";

export interface ProjectionScope {
	sessionId: string;
	runtimeEpoch: number;
	agentId?: string;
	parentSessionId?: string;
}

export type ProjectionTicket = {
	itemId: string;
	location?: ContentLocation;
	ref?: DeferredContentRef & { argumentsVerbatim?: true };
	jobId?: string;
	jobState?: string;
};
export type DurableProjection = (ticket: ProjectionTicket) => boolean;

type Slot = ProjectionTicket & {
	scope: string;
	anchor: string | null;
	shadow?: boolean;
	state: "pending" | "persisted" | "unavailable";
	memory?: Buffer;
	file?: string;
};

function identity(scope: ProjectionScope) {
	return [scope.runtimeEpoch, scope.parentSessionId ?? scope.sessionId, scope.agentId ?? "", scope.sessionId];
}

export function runtimeAuthority(scope: ProjectionScope, key: Buffer) {
	return projectionAuthority(
		"runtime",
		identity(scope),
		value => createHash("sha256").update(value).digest("base64url"),
		value => createHmac("sha256", key).update(value).digest("base64url"),
		(a, b) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
	);
}

function slotKey(scope: ProjectionScope, at: ContentLocation | string): string {
	return JSON.stringify([
		...identity(scope),
		...(typeof at === "string" ? [at] : [at.itemId, at.toolCallId ?? at.blockIndex, at.part]),
	]);
}

export function blockUnavailable(): StudioDomainError {
	return new StudioDomainError("CURSOR_STALE", "Public content is unavailable", false, {
		reason: "block_unavailable",
	});
}
export function staleBlock(reason: "ref_version_mismatch" | "branch_changed" | "source_switched"): StudioDomainError {
	return new StudioDomainError("CURSOR_STALE", "Deferred content changed", false, { reason });
}

/** Shared by all projectors in one Runtime. Only a confirmed durable copy may
 * be evicted. The temp directory contains public projections, never raw entries. */
export class DeferredProjectionStore {
	readonly #slots = new Map<string, Slot>();
	readonly #secret = randomBytes(32);
	#directory?: string;
	#bytes = 0;

	constructor(readonly maxBytes = 32 * 1024 * 1024) {}

	authority(scope: ProjectionScope) {
		return runtimeAuthority(scope, this.#secret);
	}

	get diagnostics() {
		let pending = 0,
			persisted = 0,
			unavailable = 0,
			spilled = 0;
		for (const slot of this.#slots.values()) {
			if (slot.state === "pending") pending++;
			else if (slot.state === "persisted") persisted++;
			else unavailable++;
			if (slot.file) spilled++;
		}
		return { pending, persisted, unavailable, spilled, bytes: this.#bytes };
	}

	/** Reserve after fitting, before publication. Trial frames never allocate slots. */
	retain(
		scope: ProjectionScope,
		original: ConversationMessageItem,
		shown: ConversationMessageItem,
		anchor: string | null,
	) {
		const owner = JSON.stringify(identity(scope));
		if (shown.contentCursor && !original.contentCursor) {
			this.#put(
				slotKey(scope, original.itemId),
				{ scope: owner, itemId: original.itemId, state: "pending", anchor },
				JSON.stringify(original),
			);
		}
		let retained = !!shown.contentCursor && !original.contentCursor;
		for (const [index, block] of shown.content.entries()) {
			const full = original.content[index]!;
			const job =
				full.type === "toolResult"
					? (full.data as { async?: { jobId?: string; state?: string } } | undefined)
					: undefined;
			const parts =
				full.type === "toolResult"
					? (["output", "data"] as const)
					: full.type === "toolCall"
						? (["arguments"] as const)
						: ([full.type] as const);
			for (const part of parts) {
				const location = fieldLocation(original.itemId, full, index, part);
				const key = slotKey(scope, location);
				const omission = block.omissions?.[part];
				const deferred = omission?.state === "deferred";
				// Revoke even when the replacement is inline, empty or inaccessible.
				// Until its own append completes it must mask the older durable receipt.
				if (!deferred && (full.type !== "toolResult" || !this.#slots.has(key))) continue;
				const prior = this.#slots.get(key);
				if (prior) this.#remove(key, prior);
				const text = publicField(full, part);
				const slot: Slot = {
					scope: owner,
					location,
					itemId: location.itemId,
					anchor,
					state: "pending",
					jobId: job?.async?.jobId,
					jobState: job?.async?.state,
					shadow: !deferred,
				};
				if (text === undefined) this.#slots.set(key, slot);
				else {
					const ref = deferred ? omission.ref : this.authority(scope).reference(location, text);
					slot.ref = { ...ref, ...fieldEvidence(full, part) };
					this.#put(key, slot, text);
					if (slot.state === "unavailable" && deferred)
						block.omissions![part] = { state: "unavailable", reason: "evicted" };
				}
				retained = true;
			}
		}
		return retained;
	}

	#put(key: string, slot: Slot, text: string) {
		const prior = this.#slots.get(key);
		if (prior) this.#remove(key, prior);
		const size = Buffer.byteLength(text);
		if (this.#bytes + size > this.maxBytes) {
			for (const [id, candidate] of this.#slots) {
				if (this.#bytes + size <= this.maxBytes) break;
				if (candidate.state === "persisted") this.#remove(id, candidate);
			}
		}
		if (size + this.#bytes <= this.maxBytes) {
			slot.memory = Buffer.from(text);
			this.#bytes += slot.memory.byteLength;
		} else {
			try {
				this.#directory ??= mkdtempSync(join(tmpdir(), "omp-studio-public-"));
				slot.file = join(this.#directory, randomUUID());
				writeFileSync(slot.file, text, { flag: "wx", mode: 0o600 });
			} catch {
				this.#release(slot);
				slot.state = "unavailable";
			}
		}
		this.#slots.set(key, slot);
	}

	/** A completion callback owns only the instances pending when it was scheduled. */
	capture(scope: ProjectionScope) {
		const owner = JSON.stringify(identity(scope));
		const pending = [...this.#slots].filter(([, slot]) => slot.scope === owner && slot.state === "pending");
		if (!pending.length) return;
		return (durable: DurableProjection) => {
			for (const [key, slot] of pending) {
				if (this.#slots.get(key) !== slot || slot.state !== "pending" || !durable(slot)) continue;
				slot.state = "persisted";
				if (slot.file || !slot.location || slot.shadow) this.#remove(key, slot);
			}
		};
	}

	/** Tool execution may start after the assistant message has been published. */
	proveArguments(scope: ProjectionScope, itemId: string, toolCallId: string, text: string) {
		const location = { itemId, toolCallId, part: "arguments" as const };
		const key = slotKey(scope, location);
		const slot = this.#slots.get(key);
		if (!slot?.ref || this.authority(scope).reference(location, text).version !== slot.ref.version) return;
		this.#slots.set(key, { ...slot, state: "pending", ref: { ...slot.ref, argumentsVerbatim: true } });
	}

	#lookup(scope: ProjectionScope, at: ContentLocation | string, onBranch: (id: string) => boolean) {
		const key = slotKey(scope, at);
		const slot = this.#slots.get(key);
		if (!slot) return;
		if (slot.state === "unavailable") throw blockUnavailable();
		if (!onBranch(slot.itemId) && (slot.state === "persisted" || (slot.anchor && !onBranch(slot.anchor)))) {
			this.#remove(key, slot);
			throw staleBlock("branch_changed");
		}
		this.#slots.delete(key);
		this.#slots.set(key, slot);
		return slot;
	}

	pendingItem(
		scope: ProjectionScope,
		itemId: string,
		onBranch: (id: string) => boolean,
	): ConversationMessageItem | undefined {
		const slot = this.#lookup(scope, itemId, onBranch);
		if (!slot) return;
		try {
			return JSON.parse(slot.memory?.toString() ?? readFileSync(slot.file!, "utf8"));
		} catch {
			this.#release(slot);
			slot.state = "unavailable";
			throw blockUnavailable();
		}
	}

	read(
		scope: ProjectionScope,
		at: ContentLocation,
		input: SessionTranscriptReadBlockInput,
		onBranch: (id: string) => boolean,
		durableVersion?: string,
	) {
		const slot = this.#lookup(scope, at, onBranch);
		if (!slot) return;
		if (!slot.ref) throw blockUnavailable();
		if (slot.state === "persisted" && slot.ref.version !== durableVersion) {
			this.#remove(slotKey(scope, at), slot);
			return;
		}
		if (input.version && input.version !== slot.ref.version) throw staleBlock("ref_version_mismatch");
		let bytes = slot.memory;
		let start = 0;
		if (!bytes) {
			start = readBlockOffset(input, slot.ref.version);
			const length = Math.min(READ_BLOCK_MAX_ENCODED_BYTES + 4, slot.ref.totalBytes - start);
			if (length < 0) throw new StudioDomainError("INVALID_ARGUMENT", "Invalid block offset");
			try {
				const fd = openSync(slot.file!, "r");
				try {
					const data = Buffer.allocUnsafe(length);
					bytes = data.subarray(0, readSync(fd, data, 0, length, start));
				} finally {
					closeSync(fd);
				}
			} catch {
				this.#release(slot);
				slot.state = "unavailable";
				throw blockUnavailable();
			}
		}
		const result = readBlockSlice(slot.ref, bytes, input, start);
		if (!result) throw new StudioDomainError("INVALID_ARGUMENT", "Invalid block offset");
		return result;
	}

	#release(slot: Slot) {
		if (slot.memory) {
			this.#bytes -= slot.memory.byteLength;
			delete slot.memory;
		}
		if (slot.file) {
			try {
				unlinkSync(slot.file);
			} catch (cause) {
				if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
			}
			delete slot.file;
		}
	}

	#remove(key: string, slot: Slot) {
		this.#release(slot);
		this.#slots.delete(key);
	}

	clear(scope?: ProjectionScope) {
		const owner = scope && JSON.stringify(identity(scope));
		for (const [key, slot] of this.#slots) if (!owner || slot.scope === owner) this.#remove(key, slot);
		if (!this.#slots.size && this.#directory) {
			rmdirSync(this.#directory);
			this.#directory = undefined;
		}
	}
}
