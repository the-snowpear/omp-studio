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
export function isBenchmarkOperationKind(kind: string): kind is BenchmarkOperation["kind"] { return (BENCHMARK_OPERATION_KINDS as readonly string[]).includes(kind); }
