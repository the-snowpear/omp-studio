import { isRuntimeQueueKind } from "./generated/contracts/runtime-queue";
export * from "./generated/contracts/runtime-queue";

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native queue object");
	return value as Record<string, unknown>;
}
function text(value: unknown, max: number, empty = false): void {
	if (typeof value !== "string" || value.length > max || (!empty && !value.trim()) || value.includes("\0"))
		throw new Error("Invalid native queue text");
}
export function validateRuntimeQueueOperation(value: unknown): void {
	const row = record(value);
	if (typeof row.kind !== "string" || !isRuntimeQueueKind(row.kind)) throw new Error("Unknown native queue operation");
	text(row.sessionId, 512);
	if (row.kind === "session.compaction.cancel" && row.id !== undefined) text(row.id, 128);
	if (String(row.kind).startsWith("session.compaction.")) return;
	if (row.kind === "session.queue.get") {
		return;
	}
	text(row.id, 128);
	if (!["steering", "followUp"].includes(row.queue as string)) throw new Error("Invalid native queue selection");
	if (row.kind === "session.queue.edit") {
		text(row.expectedText, 32768, true);
		text(row.text, 32768);
	}
}
