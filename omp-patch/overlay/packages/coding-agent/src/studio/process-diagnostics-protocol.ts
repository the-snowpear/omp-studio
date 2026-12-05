import type { ProcessDiagnosticsOperation } from "./generated/contracts/process-diagnostics";
import { runtimeText } from "./locale";

export const STUDIO_PROFILE_MAX_SECONDS = 20;

export function validateProcessDiagnosticsOperation(value: unknown): asserts value is ProcessDiagnosticsOperation {
	const operation = value as Partial<ProcessDiagnosticsOperation>;
	const invalid = () =>
		new Error(
			runtimeText(
				"只能采集当前 Runtime。CPU 采样时长须为 1 到 20 秒。",
				"Capture targets the current Runtime. CPU sampling must last 1 to 20 seconds.",
			),
		);
	const keys =
		operation.kind === "diagnostics.debug.capture" ? ["kind", "sessionId", "capture"] : ["kind", "sessionId"];
	if (
		!operation.sessionId ||
		typeof operation.sessionId !== "string" ||
		Object.keys(operation).some(key => !keys.includes(key))
	)
		throw invalid();
	if (operation.kind !== "diagnostics.debug.capture") return;
	const capture = operation.capture;
	if (
		!capture ||
		!["profile", "report", "memory"].includes(capture.kind) ||
		Object.keys(capture).some(key => key !== "kind" && key !== "seconds")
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
