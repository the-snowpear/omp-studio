import type { AgentSessionHandle } from "../../session/agent-session-handle";
import { isAgentViewSession, isLocalAgentSession } from "../../session/agent-session-handle";
import { executeSubagentBuiltin } from "../../slash-commands/subagent-commands";
import { runtimeText } from "../locale";

export interface SubagentCommandOutcome {
	ok: boolean;
	command: string;
	output?: string;
	message?: string;
	agentInvoked?: boolean;
}

export async function executeSubagentCommand(
	target: AgentSessionHandle,
	name: string,
	args: string,
): Promise<SubagentCommandOutcome> {
	const command = name.replace(/^\//u, "");
	const outcome = isLocalAgentSession(target)
		? await executeSubagentBuiltin(target, command, args)
		: isAgentViewSession(target)
			? await target.invokeSubagentCommand(command, args)
			: { command, status: "unavailable" as const };
	const { status, ...detail } = outcome;
	if (status === "unavailable") {
		return {
			...detail,
			ok: false,
			message: runtimeText(
				"此命令或参数不适用于子代理；请使用子代理可用命令。",
				"This command or argument form is unavailable in the subagent session.",
			),
		};
	}
	if (status === "interactive") {
		return {
			...detail,
			ok: false,
			message: runtimeText(
				"此命令需要交互界面；请使用此子代理的 BTW 面板或对话中的复制按钮。",
				"This command needs an interactive UI. Use this subagent's BTW pane or conversation copy buttons.",
			),
		};
	}
	return { ...detail, ok: status === "ran" };
}
