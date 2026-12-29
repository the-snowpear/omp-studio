import { SESSION_PORTABILITY_KINDS, type SessionPortabilityOperation } from "./generated/contracts/session-portability";

export * from "./generated/contracts/session-portability";

export function isSessionPortabilityKind(kind: string): kind is SessionPortabilityOperation["kind"] {
	return (SESSION_PORTABILITY_KINDS as readonly string[]).includes(kind);
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid session transfer data");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 1024): void {
	if (typeof value !== "string" || !value || value.length > max || value.includes("\0"))
		throw Error("Invalid session transfer text");
}
function identity(value: unknown): void {
	text(value, 128);
	if (!/^[a-zA-Z0-9_-]+$/u.test(value as string)) throw Error("Invalid session identity");
}
function uuid(value: unknown): void {
	text(value, 36);
	if (!/^[a-f0-9-]{36}$/u.test(value as string)) throw Error("Invalid transfer identity");
}
export function validateSessionPortabilityOperation(value: unknown): void {
	const row = object(value);
	if (typeof row.kind !== "string" || !isSessionPortabilityKind(row.kind))
		throw Error("Unknown session transfer operation");
	identity(row.sessionId);
	if (row.kind === "session.move") {
		text(row.targetPath, 4096);
	} else if (row.kind === "session.handoff.local.prepare") {
		if (row.customInstructions !== undefined) text(row.customInstructions, 65536);
	} else if (row.kind === "session.handoff.local.commit") {
		text(row.brief, 1048576);
		if (!(row.brief as string).trim()) throw Error("Empty local handoff brief");
	} else if (row.kind === "session.portability.prepare") {
		uuid(row.artifactId);
		if (row.targetWorkspaceId !== undefined) text(row.targetWorkspaceId, 512);
		if (row.targetCwd !== undefined) text(row.targetCwd, 4096);
		if (row.inputTransfers !== undefined) {
			if (!Array.isArray(row.inputTransfers) || row.inputTransfers.length !== 1)
				throw Error("One archive transfer is required");
			const grant = object(row.inputTransfers[0]);
			uuid(grant.artifactId);
			uuid(grant.transferId);
			if (grant.artifactId !== row.artifactId) throw Error("Archive transfer mismatch");
		}
	} else if (row.kind === "session.portability.status" || row.kind === "session.handoff.local.save") {
		// No fields beyond the session identity.
	} else if (row.kind === "session.portability.import" || row.kind === "session.portability.cancel") {
		uuid(row.token);
	} else {
		identity(row.targetSessionId);
		if (row.kind === "session.portability.moved") text(row.label, 256);
	}
}
