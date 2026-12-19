import {
	FEATURE_SETTING_KEYS,
	isFeatureSettingsKind,
	type FeatureSettingsOperation,
	type FeatureSettingValue,
} from "./generated/contracts/feature-settings";
export * from "./generated/contracts/feature-settings";

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid feature settings payload");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 1024, empty = false): void {
	if (typeof value !== "string" || (!empty && !value.trim()) || value.length > max || /[\u0000-\u001f]/u.test(value))
		throw Error("Invalid feature settings text");
}
export function validateFeatureSettingValue(value: unknown, depth = 0): asserts value is FeatureSettingValue {
	// Authored path groups can nest rule lists with their per-rule env arrays.
	if (depth > 8) throw Error("Setting nesting exceeds limit");
	if (value === null || typeof value === "boolean") return;
	if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 100_000_000) return;
	if (typeof value === "string") {
		text(value, 4096, true);
		return;
	}
	if (Array.isArray(value)) {
		if (value.length > 256) throw Error("Too many setting entries");
		value.forEach(item => validateFeatureSettingValue(item, depth + 1));
		return;
	}
	if (value && typeof value === "object") {
		const entries = Object.entries(value);
		if (entries.length > 256) throw Error("Too many setting entries");
		for (const [key, item] of entries) {
			text(key);
			if (["__proto__", "constructor", "prototype"].includes(key)) throw Error("Invalid setting key");
			validateFeatureSettingValue(item, depth + 1);
		}
		return;
	}
	throw Error("Invalid setting value");
}
export function validateFeatureSettingsOperation(value: unknown): void {
	if (
		(value as FeatureSettingsOperation)?.kind === "accounts.pool.get" ||
		(value as FeatureSettingsOperation)?.kind === "accounts.pool.set"
	)
		return;
	if (
		(value as FeatureSettingsOperation)?.kind === "session.compaction.get" ||
		(value as FeatureSettingsOperation)?.kind === "session.compaction.set"
	)
		return;
	const row = record(value);
	if (typeof row.kind !== "string" || !isFeatureSettingsKind(row.kind))
		throw Error("Unknown feature settings operation");
	text(row.sessionId, 128);
	if (row.kind === "models.compaction.set") {
		text(row.selector);
		text(row.input, 64, true);
		if (row.confirmed !== undefined && typeof row.confirmed !== "boolean") throw Error("Invalid confirmation");
		return;
	}
	if (row.kind === "models.compaction.preview") {
		text(row.selector);
		text(row.input, 64, true);
		return;
	}
	if (row.kind === "preferences.features.get" || row.kind === "accounts.pool.options") {
		return;
	}
	if (!(FEATURE_SETTING_KEYS as readonly unknown[]).includes(row.key)) throw Error("Unknown feature setting");
	if (row.kind === "preferences.features.clearOverride") {
		return;
	}
	if (row.scope !== "session" && row.scope !== "global") throw Error("Invalid settings scope");
	validateFeatureSettingValue(row.value);
	if (JSON.stringify(row.value).length > 32768) throw Error("Setting exceeds limit");
}
