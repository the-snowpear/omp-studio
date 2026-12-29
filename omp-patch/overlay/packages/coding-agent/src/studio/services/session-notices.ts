import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { isUserRequestEntry } from "../../session/transcript/transcript-entry";
import { isHarnessInjectedUserMessage } from "../generated/contracts/transcript-projection";
import { hasSessionModelPresetEdits, type SessionModelPreset } from "../../config/model-settings";
import type { AgentSession } from "../../session/agent-session";
import type { ModelPresetEdits } from "../generated/contracts/session-options";
import type { PendingCompaction } from "../generated/contracts/state";

export function unsavedPresetEdits(current: SessionModelPreset | undefined): ModelPresetEdits | undefined {
	if (current?.preset === undefined || !hasSessionModelPresetEdits(current)) return undefined;
	return {
		name: current.preset,
		roles: Object.keys(current.roles ?? {}),
		...(current.defaultThinkingLevel !== undefined && { thinking: current.defaultThinkingLevel }),
	};
}

export function pendingCompaction(session: AgentSession): PendingCompaction | undefined {
	if (session.isStreaming || session.isCompacting) return undefined;
	const pending = session.getPendingColdCompaction?.();
	if (!pending) return undefined;
	const { method, reason, targetTokens, contextTokens, thresholdTokens } = pending;
	const model = session.model;
	const scope = [
		session.sessionId,
		session.sessionManager.getLeafId(),
		model?.provider,
		model?.id,
		method,
		reason,
		targetTokens,
	];
	return {
		id: `pending-${Bun.hash(JSON.stringify(scope)).toString(36)}`,
		method,
		reason,
		contextTokens,
		thresholdTokens,
		...(targetTokens !== undefined && { targetTokens }),
	};
}

function hasAssistantOutput(message: AgentMessage | null): boolean {
	if (message?.role === "toolResult") return true;
	return (
		message?.role === "assistant" &&
		message.content.some(block => {
			switch (block.type) {
				case "text":
					return !!block.text.trim();
				case "thinking":
					return !!block.thinking.trim();
				case "fallback":
					return false;
				default:
					return true;
			}
		})
	);
}

/** Check live output as well as the durable branch: an abort may append an empty assistant after a tool result. */
export function unansweredPromptId(session: AgentSession): string | undefined {
	if (session.isCompacting || hasAssistantOutput(session.state?.streamMessage)) return undefined;
	const branch = session.sessionManager?.getBranchView?.();
	if (!branch) return undefined;
	for (let i = branch.length - 1; i >= 0; --i) {
		const entry = branch[i]!;
		if (entry.type === "message" && hasAssistantOutput(entry.message)) return undefined;
		if (!isUserRequestEntry(entry)) continue;
		if (entry.type !== "message" || entry.message.role !== "user" || isHarnessInjectedUserMessage(entry.message))
			return undefined;
		return entry.id;
	}
}
