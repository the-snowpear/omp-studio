import { StudioDomainError } from "./domain-error";
import { runtimeText } from "./locale";

/** A native /schedule time expression, resolved in the Runtime's local timezone. */
export type ScheduledPromptWhen =
	| string
	| { kind: "duration" | "clock" | "expression"; value: string }
	| { kind: "reset" };

export interface ScheduledPromptEntry {
	id: number;
	text: string;
	dueAt: number;
	createdAt: number;
}

export interface ScheduledPromptsReadModel {
	sessionId: string;
	prompts: ScheduledPromptEntry[];
}

export type ScheduledPromptsOperation =
	| { kind: "session.schedule.list"; sessionId: string }
	| { kind: "session.schedule.add"; sessionId: string; when: ScheduledPromptWhen; text: string }
	| { kind: "session.schedule.cancel"; sessionId: string; id: number }
	| { kind: "session.schedule.cancelAll"; sessionId: string };

export const SCHEDULED_PROMPTS_KINDS = [
	"session.schedule.list",
	"session.schedule.add",
	"session.schedule.cancel",
	"session.schedule.cancelAll",
] as const;

export type ScheduledPromptsResultMap = {
	[K in ScheduledPromptsOperation["kind"]]: ScheduledPromptsReadModel;
};

export function isScheduledPromptsKind(kind: string): kind is ScheduledPromptsOperation["kind"] {
	return (SCHEDULED_PROMPTS_KINDS as readonly string[]).includes(kind);
}

export function validateScheduledPromptsOperation(value: unknown): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error(runtimeText("定时操作无效", "Invalid schedule operation"));
	const input = value as Record<string, unknown>;
	if (typeof input.kind !== "string" || !isScheduledPromptsKind(input.kind))
		throw new Error(runtimeText("未知定时操作", "Unknown schedule operation"));
	if (typeof input.sessionId !== "string" || !input.sessionId || input.sessionId.length > 512)
		throw new Error(runtimeText("需要会话标识", "Session identity required"));
	if (input.kind === "session.schedule.cancel" && (!Number.isSafeInteger(input.id) || (input.id as number) < 1))
		throw new Error(runtimeText("需要定时提示词标识", "Scheduled prompt identity required"));
	if (input.kind !== "session.schedule.add") return;
	if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 32768 || input.text.includes("\0"))
		throw new StudioDomainError(
			"INVALID_ARGUMENT",
			runtimeText(
				"需要不超过 32768 字符的纯文本提示词",
				"A plain-text prompt of up to 32768 characters is required",
			),
		);
	const when = input.when;
	const expression =
		typeof when === "string"
			? when
			: when && typeof when === "object" && !Array.isArray(when)
				? (when as { kind?: unknown }).kind === "reset"
					? "reset"
					: ["duration", "clock", "expression"].includes(String((when as { kind?: unknown }).kind))
						? (when as { value?: unknown }).value
						: undefined
				: undefined;
	if (typeof expression !== "string" || !expression.trim() || expression.length > 128 || /\s/.test(expression.trim()))
		throw new StudioDomainError(
			"INVALID_ARGUMENT",
			runtimeText(
				"请使用时长（2h30m）、本地时间（14:05）或 reset",
				"Use a duration (2h30m), a clock time (14:05), or reset",
			),
		);
}
