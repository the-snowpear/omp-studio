import { localHandoff, saveLocalHandoff } from "../../session/compaction/local-handoff";
import { runtimeText } from "../locale";
import { StudioDomainError } from "../domain-error";
import type { AgentSession } from "../../session/agent-session";

export class StudioHandoffError extends StudioDomainError {
	constructor(
		readonly code: "BUSY_STREAMING" | "BUSY_COMPACTING" | "MODE_CONFLICT" | "COMMAND_BLOCKED" | "INTERNAL_ERROR",
		message: string,
	) {
		super(code, message);
		this.name = "StudioHandoffError";
	}
}

export interface StudioHandoffResult {
	handedOff: boolean;
	sessionId: string;
	document: string;
	savedPath?: string;
}

export class StudioHandoffService {
	static readonly #running = new WeakSet<AgentSession>();

	static running(session: AgentSession): boolean {
		return this.#running.has(session);
	}

	constructor(private readonly session: AgentSession) {}

	prepareLocal(customInstructions?: string) {
		const manager = this.session.sessionManager;
		const brief = localHandoff(manager.getBranchView(), manager.getCwd());
		if (!brief)
			throw new StudioHandoffError(
				"COMMAND_BLOCKED",
				runtimeText("没有可交接的任务。", "No recorded task to hand off."),
			);
		return {
			sessionId: this.session.sessionId,
			source: "local" as const,
			brief: [brief, customInstructions?.trim()].filter(Boolean).join("\n\n"),
		};
	}

	/** Native save-only handoff snapshots the branch, not the editable new-session draft. */
	async saveLocal(): Promise<{ savedPath: string }> {
		const manager = this.session.sessionManager;
		const savedPath = await saveLocalHandoff(manager.getBranchView(), manager.getCwd(), manager);
		if (!savedPath)
			throw new StudioHandoffError(
				"COMMAND_BLOCKED",
				runtimeText("没有可交接的任务。", "No recorded task to hand off."),
			);
		return { savedPath };
	}

	async commitLocal(brief: string) {
		const sessionId = this.session.sessionId;
		if (this.session.isStreaming)
			throw new StudioHandoffError(
				"BUSY_STREAMING",
				runtimeText("请等当前回合结束。", "Wait for the current turn to finish."),
			);
		if (
			this.session.isCompacting ||
			this.session.isBackgroundCompacting ||
			StudioHandoffService.running(this.session)
		) {
			throw new StudioHandoffError("BUSY_COMPACTING", runtimeText("会话正在压缩。", "The session is compacting."));
		}
		if (!(await this.session.newSession({ parentSession: this.session.sessionFile }))) {
			throw new StudioHandoffError(
				"COMMAND_BLOCKED",
				runtimeText("已取消本地交接。", "Local handoff was cancelled."),
			);
		}
		await this.session.sendCustomMessage({
			customType: "local-handoff",
			content: brief,
			display: true,
			attribution: "user",
		});
		await this.session.sessionManager.ensureOnDisk();
		return { handedOff: true, sessionId, newSessionId: this.session.sessionId };
	}

	/**
	 * Compact the active session with the native background handoff method.
	 * Native compaction owns the winning branch and summary insertion.
	 */
	async handoff(customInstructions?: string): Promise<StudioHandoffResult> {
		if (
			this.session.isCompacting ||
			this.session.isBackgroundCompacting ||
			StudioHandoffService.running(this.session)
		)
			throw new StudioHandoffError("BUSY_COMPACTING", "Runtime is compacting");
		if (this.session.getVibeModeState()?.enabled) {
			throw new StudioHandoffError("MODE_CONFLICT", "Exit vibe mode before handing off the session");
		}
		const messageCount = this.session.sessionManager.getBranch().filter(entry => entry.type === "message").length;
		if (messageCount < 2) {
			throw new StudioHandoffError("COMMAND_BLOCKED", "Nothing to hand off (no messages yet)");
		}
		StudioHandoffService.#running.add(this.session);
		try {
			const result = await this.session.compact(customInstructions, { mode: "handoff" });
			return { handedOff: true, sessionId: this.session.sessionId, document: result.summary };
		} catch (error) {
			throw new StudioHandoffError(
				"INTERNAL_ERROR",
				error instanceof Error ? error.message : "Handoff generation failed",
			);
		} finally {
			StudioHandoffService.#running.delete(this.session);
		}
	}
}
