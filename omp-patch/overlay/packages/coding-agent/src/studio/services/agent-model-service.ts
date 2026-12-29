import { errorMessage } from "@oh-my-pi/pi-utils/type-guards";
import { formatModelStringWithRouting } from "../../config/model-resolver";
import { isAgentViewSession } from "../../session/agent-session-handle";
import type { AgentSession } from "../../session/agent-session";
import { parseCliThinkingLevel } from "../../thinking/levels";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { SessionManager, extractSessionInit } from "../../session/session-manager";
import type { PersistedSessionInit } from "../../session/session-entries";
import type { AgentModelInspection, AgentModelOperation } from "../agent-model-protocol";
import { runtimeText } from "../locale";
import { StudioAgentHubError, type StudioAgentHubService } from "./agent-hub-service";
import { ownedStudioAgent } from "./owned-sessions";
import { SessionControlError } from "./session-control-service";
function candidates(
	init: PersistedSessionInit | null,
): Pick<AgentModelInspection, "candidates" | "candidatesTruncated"> {
	if (!init?.retryFallback) return {};
	const chain = [init.retryFallback.primary, ...init.retryFallback.chain];
	return { candidates: chain.slice(0, 16), candidatesTruncated: chain.length > 16 };
}
export class StudioAgentModelService {
	constructor(readonly session: AgentSession) {}
	async execute(
		operation: AgentModelOperation,
		hub?: Pick<StudioAgentHubService, "get">,
	): Promise<AgentModelInspection> {
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "Agent model request belongs to another session");
		if (operation.kind === "agent.model.set" && operation.expectedGeneration !== undefined) {
			const agent = hub?.get(operation.agentId);
			if (agent?.generation !== operation.expectedGeneration)
				throw new StudioAgentHubError(
					"AGENT_GENERATION_CONFLICT",
					runtimeText("代理已变更，请刷新。", "Agent changed. Refresh first."),
				);
			if (!agent.canSwitchModel)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("此代理当前无法切换模型。", "This agent cannot switch models now."),
				);
		}
		const ref = ownedStudioAgent(this.session, operation.agentId);
		if (!ref)
			throw new SessionControlError("COMMAND_BLOCKED", "The agent is not available in this session's registry");
		if (operation.kind !== "agent.model.inspect") {
			if (!ref.session || ref.kind === "advisor")
				throw new SessionControlError("COMMAND_BLOCKED", "This agent has no live model controls");
			if (operation.kind === "agent.model.set") {
				try {
					await ref.session.applyAgentModelChange({ kind: "studio", patterns: [operation.model] });
				} catch (error) {
					const reason = errorMessage(error);
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						runtimeText(`无法切换代理模型：${reason}`, `Could not switch the agent model: ${reason}`),
					);
				}
			} else {
				const effort = parseCliThinkingLevel(operation.effort);
				if (!effort) throw new SessionControlError("INVALID_ARGUMENT", "Unknown thinking level");
				await ref.session.applyAgentModelChange({ effort });
			}
		}
		if (ref.session && isAgentViewSession(ref.session)) {
			const session = ref.session;
			const model = session.model;
			const serving = session.servingModel;
			const configured = session.configuredThinkingLevel(),
				effective = session.thinkingLevel;
			return {
				agentId: ref.id,
				source: "live",
				controllable: ref.kind !== "advisor",
				models: session.modelRegistry
					.getAvailable()
					.map(model => ({ selector: formatModelStringWithRouting(model), name: model.name })),
				thinkingLevels: model?.reasoning ? ["off", "auto", ...getSupportedEfforts(model)] : [],
				...(model ? { selectedModel: formatModelStringWithRouting(model) } : {}),
				...(serving
					? { servingModel: serving.modelIdentity ?? serving.selector, usingFallback: serving.isFallback }
					: {}),
				...(configured ? { configuredThinking: configured } : {}),
				...(effective ? { effectiveThinking: effective } : {}),
				...candidates(extractSessionInit(session.sessionManager.getBranch())),
			};
		}
		// Worker-homed sessions expose controls on the handle, but their view-only
		// APIs stay on the owning thread. Read the authoritative handle fields.
		if (ref.session) {
			const model = ref.session.model;
			return {
				agentId: ref.id,
				source: "live",
				controllable: ref.kind !== "advisor",
				...(model ? { selectedModel: formatModelStringWithRouting(model) } : {}),
				...(ref.session.thinkingLevel ? { effectiveThinking: ref.session.thinkingLevel } : {}),
				models: this.session
					.getAvailableModels()
					.map(model => ({ selector: formatModelStringWithRouting(model), name: model.name })),
				thinkingLevels: model?.reasoning ? ["off", "auto", ...getSupportedEfforts(model)] : [],
			};
		}
		if (ref.sessionFile) {
			const file = ref.sessionFile;
			const sourceSession = ref.session;
			const saved = await SessionManager.peekRestoreModels(file);
			const init = await SessionManager.peekSessionInit(file);
			if (
				ownedStudioAgent(this.session, operation.agentId) !== ref ||
				ref.sessionFile !== file ||
				ref.session !== sourceSession
			)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					"The agent changed while its saved model configuration was being read",
				);
			return {
				agentId: ref.id,
				source: "saved",
				...(saved.selectors[0] ? { selectedModel: saved.selectors[0] } : {}),
				...(saved.thinking ? { configuredThinking: saved.thinking } : {}),
				...candidates(init?.init ?? null),
			};
		}
		return { agentId: ref.id, source: "starting" };
	}
}
