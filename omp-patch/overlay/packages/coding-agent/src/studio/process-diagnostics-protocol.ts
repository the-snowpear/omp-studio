import { PROCESS_DIAGNOSTICS_KINDS, type ProcessDiagnosticsOperation } from "./generated/contracts/process-diagnostics";
import { runtimeText } from "./locale";

export const STUDIO_PROFILE_MAX_SECONDS = 20;

export function isProcessDiagnosticsKind(value: unknown): value is ProcessDiagnosticsOperation["kind"] {
	return typeof value === "string" && (PROCESS_DIAGNOSTICS_KINDS as readonly string[]).includes(value);
}

export function validateProcessDiagnosticsOperation(value: unknown): asserts value is ProcessDiagnosticsOperation {
	const invalid = () =>
		new Error(
			runtimeText(
				"只能采集当前 Runtime。CPU 采样时长须为 1 到 20 秒。",
				"Capture targets the current Runtime. CPU sampling must last 1 to 20 seconds.",
			),
		);
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	const operation = value as Partial<ProcessDiagnosticsOperation>;
	if (!isProcessDiagnosticsKind(operation.kind) || !operation.sessionId || typeof operation.sessionId !== "string")
		throw invalid();
	if (operation.kind === "diagnostics.perf.read" || operation.kind === "diagnostics.perf.export") {
		if (
			operation.days !== undefined &&
			(!Number.isSafeInteger(operation.days) || operation.days < 1 || operation.days > 30)
		)
			throw Error(runtimeText("性能报告支持 1 至 30 天。", "Performance reports cover 1 to 30 days."));
		if (operation.kind === "diagnostics.perf.export" && operation.anonymize !== true)
			throw Error(runtimeText("性能报告仅支持脱敏导出。", "Performance exports require anonymization."));
		return;
	}
	if (
		operation.kind === "diagnostics.request.abortAndRetry" &&
		operation.agentId !== undefined &&
		(typeof operation.agentId !== "string" || !operation.agentId)
	)
		throw Error(runtimeText("请选择有效的代理。", "Select a valid agent."));
	if (operation.kind !== "diagnostics.debug.capture") return;
	const capture = operation.capture;
	if (
		!capture ||
		typeof capture !== "object" ||
		Array.isArray(capture) ||
		!["profile", "report", "memory"].includes(capture.kind)
	)
		throw invalid();
	if (
		capture.seconds !== undefined &&
		(capture.kind !== "profile" ||
			!Number.isSafeInteger(capture.seconds) ||
			capture.seconds < 1 ||
			capture.seconds > STUDIO_PROFILE_MAX_SECONDS)
	)
		throw invalid();
}
