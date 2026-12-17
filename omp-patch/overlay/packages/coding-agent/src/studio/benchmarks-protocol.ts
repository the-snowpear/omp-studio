/** The native one-based --account choice, bound to stable credential rows for each provider. */
export interface BenchmarkAccountSelection {
	account: number;
	credentialIds: Record<string, number>;
}
export interface BenchmarkAccountOption {
	account: number;
	credentialId: number;
	label: string;
}
export interface BenchmarkAccounts {
	providerId: string;
	accounts: BenchmarkAccountOption[];
}
export type BenchmarkOperation = { kind: "benchmarks.accounts.read"; sessionId: string; providerId: string };
export interface BenchmarkResultMap {
	"benchmarks.accounts.read": BenchmarkAccounts;
}
export const BENCHMARK_OPERATION_KINDS = ["benchmarks.accounts.read"] as const;
export function isBenchmarkOperationKind(kind: string): kind is BenchmarkOperation["kind"] {
	return (BENCHMARK_OPERATION_KINDS as readonly string[]).includes(kind);
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a benchmark object");
	const row = value as Record<string, unknown>;
	if (Object.keys(row).some(key => !keys.includes(key))) throw new Error("Unknown benchmark field");
	return row;
}
function text(value: unknown, max = 512): void {
	if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > max)
		throw new Error("Invalid benchmark text");
}
function number(value: unknown, min = 0, max = Number.MAX_VALUE, integer = false): void {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < min ||
		value > max ||
		(integer && !Number.isSafeInteger(value))
	)
		throw new Error("Invalid benchmark number");
}
export function validateBenchmarkAccountSelection(value: unknown): asserts value is BenchmarkAccountSelection {
	const selection = record(value, ["account", "credentialIds"]);
	number(selection.account, 1, Number.MAX_SAFE_INTEGER, true);
	if (
		!selection.credentialIds ||
		typeof selection.credentialIds !== "object" ||
		Array.isArray(selection.credentialIds)
	)
		throw new Error("Choose the stored credential for each selected provider");
	const entries = Object.entries(selection.credentialIds);
	if (!entries.length || entries.length > 8) throw new Error("Choose 1–8 provider credentials");
	for (const [provider, id] of entries) {
		text(provider);
		number(id, 1, Number.MAX_SAFE_INTEGER, true);
	}
}
export function validateBenchmarkOperation(value: unknown): asserts value is BenchmarkOperation {
	const kind = (value as { kind?: unknown } | null)?.kind;
	if (typeof kind !== "string" || !isBenchmarkOperationKind(kind)) throw new Error("Unknown benchmark operation");
	const input = record(value, ["kind", "sessionId", "providerId"]);
	text(input.sessionId);
	text(input.providerId);
}
