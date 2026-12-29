import { runtimeText } from "./locale";
import { isSessionOptionsKind } from "./generated/contracts/session-options";
export * from "./generated/contracts/session-options";

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid session options payload");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 4096): asserts value is string {
	if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
		throw new Error("Invalid session options text");
}
function choice(value: unknown, values: readonly string[]): void {
	if (typeof value !== "string" || !values.includes(value)) throw new Error("Invalid session options choice");
}
function bool(value: unknown): void {
	if (typeof value !== "boolean") throw new Error("Invalid session options boolean");
}
function roleId(value: unknown): void {
	text(value, 128);
	if (!/^[a-zA-Z][\w-]*$/u.test(value)) throw new Error(runtimeText("角色 ID 无效", "Invalid role ID"));
}
const speeds = ["normal", "fast", "ultrafast", "slow"];
export function validateSessionOptionsOperation(value: unknown): void {
	if (value && typeof value === "object" && "kind" in value && String(value.kind).startsWith("session.budget."))
		return;
	const input = record(value);
	text(input.kind);
	if (!isSessionOptionsKind(input.kind)) throw new Error("Unknown session options operation");
	text(input.sessionId, 512);
	if (!input.sessionId) throw new Error("Session identity required");
	if (input.kind === "session.modelRoleStorage.set") choice(input.storage, ["global", "project", "session"]);
	if (input.kind === "session.modelRoles.restore") roleId(input.roleId);
	if (input.kind === "session.modelRoles.set") {
		const edits = Object.entries(record(input.roles));
		if (!edits.length || edits.length > 256) throw new Error(runtimeText("角色数量无效", "Invalid role count"));
		for (const [role, selector] of edits) {
			roleId(role);
			if (selector === null) continue;
			text(selector);
			if (!selector.trim()) throw new Error(runtimeText("请选择模型或清除角色", "Select a model or clear the role"));
		}
	}
	if (input.kind === "session.speed.set") {
		text(input.expectedModel);
		if (!input.expectedModel) throw new Error("Model identity required");
		choice(input.speed, speeds);
	}
	if (input.kind === "session.warming.set") {
		choice(input.mode, ["off", "streaming", "idle"]);
		bool(input.persist);
	}
	if (
		input.kind === "models.presets.save" ||
		input.kind === "models.presets.apply" ||
		input.kind === "models.presets.delete"
	) {
		text(input.name, 128);
		if (!/^[a-zA-Z][\w-]*$/u.test(input.name as string)) throw new Error("Invalid preset name");
	}
}
