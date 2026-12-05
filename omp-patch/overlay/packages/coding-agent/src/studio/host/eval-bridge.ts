import * as crypto from "node:crypto";
import { StudioEvaluationService } from "../services/evaluation-service";
import { invokeEvalPrelude } from "../../eval/preludes";
import { callSessionTool } from "../../eval/js/tool-bridge";
import { runEvalAgent } from "../../eval/agent-bridge";
import { runEvalCompletion, getCompletionHandle } from "../../eval/completion-bridge";
import { runEvalStatus, runEvalWait, runEvalCancel } from "../../eval/handle-bridge";
import { runEvalWorkpool } from "../../eval/workpool-bridge";
import { MAIN_AGENT_ID } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
import type { ToolSession } from "../../tools";
import { StudioJobService } from "../services/job-service";

export function createStudioEvalBridge(
	session: AgentSession,
	toolSession: ToolSession,
	jobs: StudioJobService,
): StudioEvaluationService {
	return new StudioEvaluationService({
		owner: () => session.getAgentId() ?? MAIN_AGENT_ID,
		jobs,
		prelude: (name, parameters, signal) =>
			invokeEvalPrelude(name, parameters, {
				session: toolSession,
				toolCallId: crypto.randomUUID(),
				signal,
				context: toolSession.getToolContext?.(),
			}),
		read: async (path, signal) => {
			const result = await callSessionTool("read", { path }, { session: toolSession, signal });
			if (typeof result !== "object" || result === null || !("text" in result)) return result;
			return {
				content: [
					{ type: "text", text: result.text },
					...("images" in result && Array.isArray(result.images) ? result.images : []).map(image => ({
						type: "image",
						...image,
					})),
				],
				...("details" in result ? { details: result.details } : {}),
			};
		},
		agent: (args, signal) => runEvalAgent(args, { session: toolSession, signal }),
		completion: (args, signal) => runEvalCompletion(args, { session: toolSession, signal }),
		completionIdentity: id => {
			const handle = getCompletionHandle(id);
			return handle?.ownerId === (session.getAgentId() ?? MAIN_AGENT_ID) ? handle : undefined;
		},
		status: async (kind, id, signal) => runEvalStatus({ item: { kind, id } }, { session: toolSession, signal }),
		wait: (kind, id, timeoutMs, signal) =>
			runEvalWait({ items: [{ kind, id }], timeoutMs }, { session: toolSession, signal }),
		cancelCompletion: async (id, signal) =>
			runEvalCancel({ item: { kind: "completion", id } }, { session: toolSession, signal }),
		pool: (name, signal) => runEvalWorkpool({ op: "status", name }, { session: toolSession, signal }),
	});
}
