import type { SecretAtom } from "./generated/contracts/secrets";
export * from "./generated/contracts/secrets";
export type {
	RichText as StudioRichText,
	RichTextAtom as StudioRichTextAtom,
	RichTextPart as StudioRichTextPart,
} from "./generated/contracts/conversation";

/* Detach sensitive material at admission, before the generic dispatcher computes
 * replay signatures. The weak key is the exact admitted operation; nothing can
 * serialize this private slot into receipts, snapshots, logs, or a ledger.
 * Consumption is one-shot; unexecuted requests are collected with their key. */
const sensitiveInputs = new WeakMap<object, { text?: string; value?: string; name?: string }>();
export function takeSensitiveInput(operation: object): { text?: string; value?: string; name?: string } {
	const input = sensitiveInputs.get(operation) ?? {};
	sensitiveInputs.delete(operation);
	return input;
}

export function checkRichText(input: unknown, depth = 0): void {
	if (depth > 16) throw new Error("Rich text nesting is too deep");
	if (typeof input === "string") return;
	if (Array.isArray(input)) {
		if (input.length > 4096) throw new Error("Too many rich text parts");
		for (const part of input) checkRichText(part, depth + 1);
		return;
	}
	if (!input || typeof input !== "object") throw new Error("Invalid rich text part");
	const atom = input as Record<string, unknown>;
	switch (atom.type) {
		case "secret":
			if (
				typeof atom.id !== "string" ||
				!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(atom.id) ||
				Object.keys(atom).some(key => !["type", "id", "n", "ephemeral", "ref"].includes(key))
			)
				throw new Error("Invalid secret reference");
			return;
		case "paste":
			checkRichText(atom.content, depth + 1);
			return;
		case "image":
		case "video":
		case "audio":
			if (!Number.isSafeInteger(atom.n) || Number(atom.n) < 1) throw new Error("Invalid media reference");
			return;
		case "md":
			if (typeof atom.data === "string") return;
			break;
		case "model":
			if (typeof atom.selector === "string" && typeof atom.name === "string") return;
			break;
		case "skill":
			if (typeof atom.name === "string") return;
			break;
		case "mention":
			if (typeof atom.url === "string" && typeof atom.category === "string" && typeof atom.label === "string")
				return;
			break;
	}
	throw new Error("Invalid rich text atom");
}

export function validateSecretsOperation(input: unknown): void {
	if (!input || typeof input !== "object") throw new Error("Invalid secret operation");
	const operation = input as Record<string, unknown>;
	// Capture before any validation can fail. Invalid sensitive fields are never
	// retained by generic rejection/replay bookkeeping either.
	if (operation.kind === "secrets.detectPaste" || operation.kind === "secrets.register") {
		if (!sensitiveInputs.has(operation)) {
			const { text, value, name } = operation;
			delete operation.text;
			delete operation.value;
			delete operation.name;
			sensitiveInputs.set(operation, {
				...(typeof text === "string" ? { text } : {}),
				...(typeof value === "string" ? { value } : {}),
				...(typeof name === "string" ? { name } : {}),
			});
		}
		const sensitive = sensitiveInputs.get(operation)!;
		if (
			operation.kind === "secrets.detectPaste" &&
			(sensitive.text === undefined || sensitive.text.length > 128 * 1024)
		)
			throw new Error("Invalid paste input");
		if (sensitive.value !== undefined && (sensitive.value.length === 0 || sensitive.value.length > 128 * 1024))
			throw new Error("Invalid secret input");
	}
	if (typeof operation.sessionId !== "string" || !operation.sessionId) throw new Error("A session is required");
	if (
		(operation.kind === "secrets.remove" || operation.kind === "secrets.activate") &&
		(typeof operation.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(operation.id))
	)
		throw new Error("Invalid secret reference");
	if (operation.kind === "secrets.session.remove") {
		const number =
			typeof operation.ref === "string" && /^#[1-9]\d*$/.test(operation.ref)
				? Number(operation.ref.slice(1))
				: operation.ref;
		if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1)
			throw Error("Invalid session secret reference");
	}
	if (operation.kind === "secrets.register" && operation.atom !== undefined) {
		const atom = operation.atom as SecretAtom;
		const { kind: _, ...reference } = atom;
		checkRichText({ ...reference, type: "secret" });
	}
	if (operation.kind === "secrets.listMeta" && operation.optIn !== undefined && typeof operation.optIn !== "boolean")
		throw new Error("Invalid vault opt-in");
	if (operation.kind === "richText.submit") {
		if (
			(operation.literal !== undefined && (operation.literal !== true || operation.mode !== "prompt")) ||
			(operation.mode === "followUp" && operation.clientSubmissionId !== undefined) ||
			!["prompt", "steer", "followUp"].includes(String(operation.mode)) ||
			typeof operation.text !== "string" ||
			!Array.isArray(operation.richText)
		)
			throw new Error("Invalid rich text submission");
		checkRichText(operation.richText);
	}
}
