import type { AgentSession } from "../../session/agent-session";
import { cfgSampling } from "../../session/settings";
import { runtimeText } from "../locale";
import type { SamplingParameter, SamplingParameterState, SamplingReadModel } from "../sampling-protocol";
import { SessionControlError } from "./session-control-service";

/** Session metadata only: never edits models.yml or global sampling settings. */
export class StudioSamplingService {
	constructor(readonly session: AgentSession) {}

	get(sessionId: string): SamplingReadModel {
		this.#requireSession(sessionId);
		const authored = this.session.sessionManager.getSamplingOverrides();
		const inherited = cfgSampling.get(this.session.settings);
		const parameter = (key: SamplingParameter): SamplingParameterState => ({
			authored: authored?.[key] ?? null,
			effective: this.session.agent[key] ?? null,
			inherited: inherited[key] ?? null,
		});
		return { sessionId, temperature: parameter("temperature"), topP: parameter("topP"), topK: parameter("topK") };
	}

	async set(sessionId: string, parameter: SamplingParameter, value: number | null): Promise<SamplingReadModel> {
		this.#requireSession(sessionId);
		await this.session.setSamplingOverride(parameter, value ?? undefined);
		return this.get(sessionId);
	}

	#requireSession(sessionId: string): void {
		if (sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("采样参数所属会话已改变", "The sampling session changed"),
			);
	}
}
