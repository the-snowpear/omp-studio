import { randomBytes } from "node:crypto";
import * as path from "node:path";
import { flattenRichText, type RichText } from "@oh-my-pi/pi-wire";
import { SECRET_ID_RE } from "../../secrets/id";
import type { AgentSession } from "../../session/agent-session";
import { readSkillPromptDetails, SKILL_PROMPT_MESSAGE_TYPE } from "../../session/messages";
import { readMessageRichText } from "../../session/queued-messages";
import type { SessionEntry } from "../../session/session-entries";
import { readSessionHeaderPrefix } from "../../session/session-header-id";
import { isTranscriptEntry } from "../../session/session-context";
import { transcriptEntryMessage } from "../../session/transcript/transcript-entry";
import type {
	StudioForkGrant,
	StudioForkGrantBinding,
	StudioForkGrantOperation,
	StudioForkGrantPackage,
	StudioForkGrantResultMap,
} from "../generated/contracts/protocol";
import { runtimeText } from "../locale";
import { captureStudioSessionInput, SessionControlError } from "./session-control-service";

const TTL_MS = 60_000;
const MAX_PENDING = 32;
const MAX_GRANTS = 128;
const MAX_PACKAGE_BYTES = 256 * 1024;
const TOKEN = /^[a-f0-9]{64}$/;

/** Never include the payload or a native error in the private response or diagnostics. */
export function forkGrantFailure(): SessionControlError {
	return new SessionControlError(
		"COMMAND_BLOCKED",
		runtimeText(
			"分叉秘密授权无法安全转移；请重新授权。",
			"Fork secret authorization could not be safely transferred; authorize it again.",
		),
	);
}

interface Offer {
	package: StudioForkGrantPackage | null;
	sourceSessionId: string;
	expiresAt: number;
	checkOwner: () => void;
}

export interface StudioForkGrantCapture {
	bind(newSessionId: string): void;
	dispose(): void;
}

interface Capture {
	expiresAt: number;
	grants?: readonly StudioForkGrant[];
}

interface Challenge {
	expiresAt: number;
	pending?: { binding: StudioForkGrantBinding; importToken: string; checkOwner: () => void };
}

function identifier(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
}

function sameBinding(left: StudioForkGrantBinding, right: StudioForkGrantBinding): boolean {
	return (
		left.transferId === right.transferId &&
		left.sourceRuntimeInstanceId === right.sourceRuntimeInstanceId &&
		left.sourceRuntimeEpoch === right.sourceRuntimeEpoch &&
		left.sourceSessionId === right.sourceSessionId &&
		left.newSessionId === right.newSessionId &&
		left.expiresAt === right.expiresAt
	);
}

/** Receipt-free, process-local authorization. No vault reads, persistence or public projections. */
export class StudioForkGrantsService {
	readonly #offers = new Map<string, Offer>();
	readonly #captures = new Set<Capture>();
	readonly #challenges = new Map<string, Challenge>();
	#timer: NodeJS.Timeout | undefined;
	#disposed = false;
	#connectionGeneration = 0;

	constructor(
		private readonly session: AgentSession,
		private readonly runtimeInstanceId: string,
		private readonly runtimeEpoch: number,
		private readonly generation: () => number = () => 0,
		private readonly now: () => number = Date.now,
	) {}

	#owner(): () => void {
		const checkInput = captureStudioSessionInput(this.session);
		const generation = this.generation();
		const connectionGeneration = this.#connectionGeneration;
		const manager = this.session.sessionManager;
		return () => {
			if (
				this.#disposed ||
				connectionGeneration !== this.#connectionGeneration ||
				generation !== this.generation() ||
				manager !== this.session.sessionManager
			)
				throw forkGrantFailure();
			checkInput();
		};
	}

	#expire(): void {
		const now = this.now();
		for (const captured of this.#captures) if (captured.expiresAt <= now) this.#releaseCapture(captured);
		for (const [id, offer] of this.#offers) if (offer.expiresAt <= now) this.#offers.delete(id);
		for (const [id, challenge] of this.#challenges) if (challenge.expiresAt <= now) this.#challenges.delete(id);
	}

	#scheduleExpiry(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const expiries = [...this.#captures, ...this.#offers.values(), ...this.#challenges.values()].map(
			entry => entry.expiresAt,
		);
		if (!expiries.length) return;
		this.#timer = setTimeout(
			() => {
				this.#expire();
				this.#scheduleExpiry();
			},
			Math.max(1, Math.min(...expiries) - this.now()),
		);
		this.#timer.unref();
	}

	/** Capture before cloneBranch's first await, not at export time. No caller supplies IDs. */
	capture(branch: readonly SessionEntry[], editor?: RichText): StudioForkGrantCapture {
		this.#expire();
		if (this.#disposed || this.#offers.size + this.#captures.size >= MAX_PENDING) throw forkGrantFailure();
		const checkOwner = this.#owner();
		const ids = new Set<string>();
		const collect = (rich: RichText) => {
			for (const part of flattenRichText(rich)) {
				if (typeof part === "string") continue;
				if (part.type === "paste") collect(part.content);
				else if (part.type === "secret") ids.add(part.id);
			}
		};
		for (const entry of branch) {
			if (!isTranscriptEntry(entry)) continue;
			const message = transcriptEntryMessage(entry);
			if (!message) continue;
			const rich = readMessageRichText(message);
			if (rich) collect(rich);
			if (
				message.role === "custom" &&
				message.customType === SKILL_PROMPT_MESSAGE_TYPE &&
				message.attribution === "user"
			) {
				const args = readSkillPromptDetails(message.details)?.argsRichText;
				if (args) collect(args);
			}
		}
		if (editor) collect(editor);
		const grants: StudioForkGrant[] = (this.session.obfuscator?.getNamedSecrets() ?? [])
			.filter(grant => ids.has(grant.id))
			.map(({ id, value, ephemeral, n }) => ({ id, value, ephemeral, ...(n === undefined ? {} : { n }) }));
		if (grants.length > MAX_GRANTS || Buffer.byteLength(JSON.stringify(grants)) > MAX_PACKAGE_BYTES)
			throw forkGrantFailure();
		const captured: Capture = { grants, expiresAt: this.now() + TTL_MS };
		this.#captures.add(captured);
		this.#scheduleExpiry();
		// The returned handle closes over only the erasable slot, never the plaintext array.
		return this.#captureHandle(captured, this.session.sessionId, checkOwner);
	}

	#releaseCapture(captured: Capture): void {
		delete captured.grants;
		this.#captures.delete(captured);
	}

	#captureHandle(captured: Capture, sourceSessionId: string, checkOwner: () => void): StudioForkGrantCapture {
		return {
			bind: newSessionId => {
				checkOwner();
				this.#expire();
				const grants = captured.grants;
				this.#releaseCapture(captured);
				if (!grants || captured.expiresAt <= this.now()) throw forkGrantFailure();
				const payload: StudioForkGrantPackage = {
					transferId: randomBytes(32).toString("hex"),
					sourceRuntimeInstanceId: this.runtimeInstanceId as StudioForkGrantBinding["sourceRuntimeInstanceId"],
					sourceRuntimeEpoch: this.runtimeEpoch as StudioForkGrantBinding["sourceRuntimeEpoch"],
					sourceSessionId,
					newSessionId,
					expiresAt: captured.expiresAt,
					grants,
				};
				if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PACKAGE_BYTES) throw forkGrantFailure();
				this.#offers.set(newSessionId, {
					package: grants.length ? payload : null,
					sourceSessionId,
					expiresAt: captured.expiresAt,
					checkOwner,
				});
				this.#scheduleExpiry();
			},
			dispose: () => this.#releaseCapture(captured),
		};
	}

	#binding(value: StudioForkGrantBinding): void {
		if (
			!value ||
			typeof value !== "object" ||
			typeof value.transferId !== "string" ||
			!TOKEN.test(value.transferId) ||
			!identifier(value.sourceRuntimeInstanceId) ||
			!identifier(value.sourceSessionId) ||
			!identifier(value.newSessionId) ||
			!Number.isSafeInteger(value.sourceRuntimeEpoch) ||
			value.sourceRuntimeEpoch <= 0 ||
			!Number.isSafeInteger(value.expiresAt) ||
			value.expiresAt <= this.now() ||
			value.expiresAt > this.now() + TTL_MS
		)
			throw forkGrantFailure();
	}

	async execute<T extends StudioForkGrantOperation>(operation: T): Promise<StudioForkGrantResultMap[T["kind"]]> {
		try {
			this.#expire();
			if (this.#disposed || !operation || typeof operation !== "object") throw forkGrantFailure();
			return (await this.#execute(operation)) as StudioForkGrantResultMap[T["kind"]];
		} catch {
			throw forkGrantFailure();
		}
	}

	async #execute(
		operation: StudioForkGrantOperation,
	): Promise<StudioForkGrantResultMap[StudioForkGrantOperation["kind"]]> {
		switch (operation.kind) {
			case "export": {
				if (!identifier(operation.newSessionId) || !identifier(operation.sourceSessionId)) throw forkGrantFailure();
				const offer = this.#offers.get(operation.newSessionId);
				// Consumed even if the reply is lost. A reconnect must not retry this authority.
				this.#offers.delete(operation.newSessionId);
				if (!offer || offer.sourceSessionId !== operation.sourceSessionId) throw forkGrantFailure();
				offer.checkOwner();
				return { package: offer.package };
			}
			case "prepare": {
				this.#binding(operation.binding);
				const {
					transferId,
					sourceRuntimeInstanceId,
					sourceRuntimeEpoch,
					sourceSessionId,
					newSessionId,
					expiresAt,
				} = operation.binding;
				const binding: StudioForkGrantBinding = {
					transferId,
					sourceRuntimeInstanceId,
					sourceRuntimeEpoch,
					sourceSessionId,
					newSessionId,
					expiresAt,
				};
				if (
					binding.newSessionId !== this.session.sessionId ||
					this.#challenges.has(binding.transferId) ||
					this.#challenges.size >= MAX_PENDING
				)
					throw forkGrantFailure();
				const checkOwner = this.#owner();
				const parent = this.session.sessionManager.getHeader()?.parentSession;
				const importToken = randomBytes(32).toString("hex");
				// Reserve before the provenance read so concurrent prepares cannot reuse a transfer.
				const challenge: Challenge = { expiresAt: binding.expiresAt };
				this.#challenges.set(binding.transferId, challenge);
				this.#scheduleExpiry();
				if (
					parent !== binding.sourceSessionId &&
					(!parent ||
						!path.isAbsolute(parent) ||
						(await readSessionHeaderPrefix(parent))?.header.id !== binding.sourceSessionId)
				)
					throw forkGrantFailure();
				checkOwner();
				if (this.now() >= binding.expiresAt || this.#challenges.get(binding.transferId) !== challenge)
					throw forkGrantFailure();
				challenge.pending = { binding, importToken, checkOwner };
				return { importToken };
			}
			case "import": {
				if (typeof operation.importToken !== "string" || !TOKEN.test(operation.importToken))
					throw forkGrantFailure();
				const challenge = [...this.#challenges.values()].find(
					entry => entry.pending?.importToken === operation.importToken,
				);
				const pending = challenge?.pending;
				if (!challenge || !pending) throw forkGrantFailure();
				// Erase authority before validation/registration, retaining only a value-free replay fence until expiry.
				delete challenge.pending;
				const payload = operation.package;
				this.#binding(payload);
				pending.checkOwner();
				if (
					!sameBinding(pending.binding, payload) ||
					payload.newSessionId !== this.session.sessionId ||
					!Array.isArray(payload.grants) ||
					payload.grants.length > MAX_GRANTS ||
					Buffer.byteLength(JSON.stringify(payload)) > MAX_PACKAGE_BYTES
				)
					throw forkGrantFailure();
				const ids = new Set<string>();
				const numbers = new Map(
					(this.session.obfuscator?.getNamedSecrets() ?? [])
						.filter(grant => grant.n !== undefined)
						.map(grant => [grant.n!, grant.id]),
				);
				for (const grant of payload.grants) {
					if (
						!grant ||
						!identifier(grant.id) ||
						!SECRET_ID_RE.test(grant.id) ||
						ids.has(grant.id) ||
						typeof grant.value !== "string" ||
						!grant.value ||
						typeof grant.ephemeral !== "boolean" ||
						(grant.n !== undefined && (!grant.ephemeral || !Number.isSafeInteger(grant.n) || grant.n <= 0)) ||
						(grant.n !== undefined && numbers.has(grant.n) && numbers.get(grant.n) !== grant.id)
					)
						throw forkGrantFailure();
					ids.add(grant.id);
					if (grant.n !== undefined) numbers.set(grant.n, grant.id);
				}
				for (const grant of payload.grants) {
					pending.checkOwner();
					if (this.now() >= payload.expiresAt) throw forkGrantFailure();
					await this.session.registerNamedSecret(grant.id, grant.value, {
						ephemeral: grant.ephemeral,
						n: grant.n,
						checkOwner: () => {
							pending.checkOwner();
							if (this.now() >= payload.expiresAt) throw forkGrantFailure();
						},
					});
				}
				pending.checkOwner();
				return { imported: true };
			}
			default:
				throw forkGrantFailure();
		}
	}

	disconnect(): void {
		this.#connectionGeneration++;
		for (const captured of this.#captures) this.#releaseCapture(captured);
		this.#offers.clear();
		for (const challenge of this.#challenges.values()) delete challenge.pending;
		this.#scheduleExpiry();
	}

	dispose(): void {
		this.#disposed = true;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		for (const captured of this.#captures) this.#releaseCapture(captured);
		this.#offers.clear();
		this.#challenges.clear();
	}
}
