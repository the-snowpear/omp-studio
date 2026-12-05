import type { AgentSession } from "../../session/agent-session";
import { parseScheduleCommand, resolveScheduleWhen } from "../../session/scheduled-prompts";
import type { ScheduledPromptWhen, ScheduledPromptsReadModel } from "../scheduled-prompts-protocol";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

/** The native scheduler owns persistence, delivery, busy retries and reset grace. */
export class StudioScheduledPromptsService {
	constructor(readonly session: AgentSession) {}

	list(sessionId: string): ScheduledPromptsReadModel {
		this.#requireSession(sessionId);
		return { sessionId, prompts: this.session.scheduledPrompts.prompts.map(prompt => ({ ...prompt })) };
	}

	async add(sessionId: string, when: ScheduledPromptWhen, text: string): Promise<ScheduledPromptsReadModel> {
		this.#requireSession(sessionId);
		const expression = typeof when === "string" ? when : when.kind === "reset" ? "reset" : when.value;
		const parsed = parseScheduleCommand(`${expression.trim()} ${text}`);
		if (parsed.kind !== "add")
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("请填写时间和纯文本提示词", "Provide a time followed by a plain-text prompt"),
			);
		const resolved = await resolveScheduleWhen(parsed.when, Date.now(), () =>
			this.session.resolveRateLimitResetAt(AbortSignal.timeout(10_000)),
		);
		this.#requireSession(sessionId);
		if ("message" in resolved)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText(
					resolved.kind === "unknown-reset"
						? "当前服务商的额度恢复时间未知，请使用时长（2h30m）或本地时间（14:05）。"
						: "时间无效，请使用正时长（2h30m）、有效本地时间（14:05）或 reset。",
					resolved.message,
				),
			);
		this.session.scheduledPrompts.add(parsed.text, resolved.dueAt);
		return this.list(sessionId);
	}

	cancel(sessionId: string, id: number): ScheduledPromptsReadModel {
		this.#requireSession(sessionId);
		this.session.scheduledPrompts.cancel(id);
		return this.list(sessionId);
	}

	cancelAll(sessionId: string): ScheduledPromptsReadModel {
		this.#requireSession(sessionId);
		this.session.scheduledPrompts.cancelAll();
		return this.list(sessionId);
	}

	subscribe(listener: () => void): () => void {
		return this.session.scheduledPrompts.subscribe(listener);
	}

	#requireSession(sessionId: string): void {
		if (sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("定时提示词所属会话已改变", "The scheduled-prompt session changed"),
			);
	}
}
