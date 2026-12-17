import { realizesPriorityServiceTier, serviceTierFamily, shouldSendServiceTier } from "@oh-my-pi/pi-ai";
import { MANAGED_SKILLS_PROVIDER_ID } from "../../autolearn/managed-skills";
import { cfgProvidersAnthropicSlowMode } from "../../session/settings";
import type { AgentSession } from "../../session/agent-session";
import type { SessionGuiOperation, SessionTierState } from "../session-gui-protocol";
import { SessionControlError } from "./session-control-service";
import { runtimeText } from "../locale";

/** Live reads and identity-fenced mutations of the current Runtime session. */
export class StudioSessionGuiService {
	constructor(readonly session: AgentSession) {}
	tier(): SessionTierState {
		const model = this.session.model;
		const family = model ? serviceTierFamily(model) : undefined;
		const configured = family ? (this.session.serviceTierByFamily[family] ?? "none") : "none";
		const available = {
			standard: !!model,
			slow: !!model && (model.provider === "anthropic" || (!!family && shouldSendServiceTier("flex", model))),
			priority: !!model && realizesPriorityServiceTier("priority", model),
			ultrafast: !!model && family === "openai" && shouldSendServiceTier("ultrafast", model),
		};
		const effective =
			this.session.isSlowModeEnabled() && available.slow
				? "slow"
				: configured === "ultrafast" && available.ultrafast
					? "ultrafast"
					: configured === "priority" && available.priority && this.session.isFastModeActive()
						? "priority"
						: "standard";
		return {
			selector: model ? model.provider + "/" + model.id : "",
			configured,
			effective,
			choices: (["standard", "slow", "priority", "ultrafast"] as const).map(id => ({
				id,
				available: available[id],
				...(!available[id] ? { reason: runtimeText("当前模型不支持", "Not supported by the current model") } : {}),
			})),
			...(this.session.getAnthropicSlowModeLabel() ? { usageStatus: this.session.getAnthropicSlowModeLabel() } : {}),
		};
	}
	async execute(operation: SessionGuiOperation): Promise<unknown> {
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("INVALID_ARGUMENT", "Session changed; refresh before retrying");
		switch (operation.kind) {
			case "session.tier.get":
				return this.tier();
			case "session.tier.set": {
				const state = this.tier();
				if (
					state.selector !== operation.selector ||
					!state.choices.find(choice => choice.id === operation.tier)?.available
				)
					throw new SessionControlError("COMMAND_BLOCKED", "Model changed or service tier unavailable");
				const model = this.session.model!;
				const family = serviceTierFamily(model);
				// Native Anthropic slow mode writes a config handle: override only the session layer first.
				if (model.provider === "anthropic")
					cfgProvidersAnthropicSlowMode.override(
						this.session.settings,
						operation.tier === "slow" ? "auto" : "off",
					);
				if (family)
					this.session.setServiceTierFamily(
						family,
						operation.tier === "slow" && family !== "anthropic"
							? "flex"
							: operation.tier === "priority"
								? "priority"
								: operation.tier === "ultrafast"
									? "ultrafast"
									: undefined,
					);
				if (model.provider === "anthropic") {
					const lane = this.session.getAnthropicSlowModeLane();
					if (operation.tier === "slow") lane?.accept();
					else lane?.stop("user");
				}
				return this.tier();
			}
			case "session.skills.list":
				return {
					skills: this.session.skills.map(skill => ({
						id: skill.name,
						name: skill.name,
						description: skill.description,
						source: skill.source,
						scope:
							skill._source?.level === "user"
								? "global"
								: skill._source?.level === "project"
									? "workspace"
									: skill._source?.level === "native"
										? "builtin"
										: "runtime",
						...(skill.name.includes("/") ? { namespace: skill.name.split("/")[0] } : {}),
						conflict: /~\d+$/.test(skill.name),
						path: skill.filePath,
						...(skill._source?.provider === MANAGED_SKILLS_PROVIDER_ID ? { learned: true } : {}),
					})),
					warnings: [],
				};
		}
	}
}
