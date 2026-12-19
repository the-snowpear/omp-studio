import { StudioDomainError } from "./domain-error";
import { runtimeText } from "./locale";

export type SamplingParameter = "temperature" | "topP" | "topK";
export interface SamplingParameterState {
	/** Session-authored override; null means inherit. */
	authored: number | null;
	/** Value on the live agent; null means provider default. */
	effective: number | null;
	/** Native settings value used when the session override is reset. */
	inherited: number | null;
}
export interface SamplingReadModel {
	sessionId: string;
	temperature: SamplingParameterState;
	topP: SamplingParameterState;
	topK: SamplingParameterState;
}
export type SamplingOperation =
	| { kind: "session.sampling.get"; sessionId: string }
	| { kind: "session.sampling.set"; sessionId: string; parameter: SamplingParameter; value: number | null };
export const SAMPLING_KINDS = ["session.sampling.get", "session.sampling.set"] as const;
export type SamplingResultMap = { [K in SamplingOperation["kind"]]: SamplingReadModel };
export function isSamplingKind(kind: string): kind is SamplingOperation["kind"] {
	return (SAMPLING_KINDS as readonly string[]).includes(kind);
}

/** Native /sampling ranges; null resets just this key to its inherited value. */
export function validateSamplingOperation(value: unknown): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error(runtimeText("采样操作无效", "Invalid sampling operation"));
	const input = value as Record<string, unknown>;
	if (typeof input.kind !== "string" || !isSamplingKind(input.kind))
		throw new Error(runtimeText("未知采样操作", "Unknown sampling operation"));
	if (typeof input.sessionId !== "string" || !input.sessionId || input.sessionId.length > 512)
		throw new Error(runtimeText("需要会话标识", "Session identity required"));
	if (input.kind !== "session.sampling.set") return;
	if (!["temperature", "topP", "topK"].includes(String(input.parameter)))
		throw new Error(runtimeText("未知采样参数", "Unknown sampling parameter"));
	if (input.value === null) return;
	if (
		typeof input.value !== "number" ||
		!Number.isFinite(input.value) ||
		input.value < 0 ||
		(input.parameter === "topP" && input.value > 1) ||
		(input.parameter === "topK" && !Number.isSafeInteger(input.value))
	)
		throw new StudioDomainError(
			"INVALID_ARGUMENT",
			runtimeText(
				"temperature 必须非负，topP 介于 0 和 1，topK 为非负整数",
				"Use a non-negative temperature, topP between 0 and 1, or a non-negative whole topK",
			),
		);
}
