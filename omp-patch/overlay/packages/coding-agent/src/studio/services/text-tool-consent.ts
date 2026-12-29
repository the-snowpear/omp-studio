import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import type { TextToolCallTrigger } from "../../session/text-tool-call-consent";
import { singleLine, truncateToWidth } from "../../utils/text-width";
import { runtimeText } from "../locale";
import type { StudioInteractionGateway } from "./interaction-port";

/** Keep model output inert, separate from Studio's question and consent buttons. */
function refusalDetails(trigger: TextToolCallTrigger) {
	const row = (value: string) => truncateToWidth(singleLine(sanitizeText(value)).trim(), 360);
	switch (trigger.kind) {
		case "calls":
			return {
				trigger: trigger.kind,
				count: trigger.calls.length,
				preview: trigger.calls
					.slice(0, 8)
					.map(call => row(`${call.tool}: ${call.written}`))
					.join("\n"),
				lacksIntent: trigger.calls.some(call => call.lacksIntent),
			};
		case "edit":
			return { trigger: trigger.kind, preview: trigger.written.split("\n", 8).map(row).join("\n") };
		case "dialect":
			return { trigger: trigger.kind };
	}
}

/** Native consent owns eligibility, the once-per-model gate, expiry and persistence. */
export function bindTextToolConsent(session: AgentSession, interaction: StudioInteractionGateway): () => void {
	const consent = session.textToolCallConsent;
	let active: string | undefined;
	consent?.setPromptHandler(async (trigger, model, signal) => {
		if (signal.aborted) return undefined;
		const commandId = `text-tool-calls:${crypto.randomUUID()}`;
		active = commandId;
		const cancel = () =>
			interaction.cancelCommand(
				commandId,
				"Text tool consent closed",
				signal.reason?.name === "TimeoutError" ? "expired" : "aborted",
			);
		signal.addEventListener("abort", cancel, { once: true });
		try {
			const { key } = consent.state(model);
			return await interaction.approveTextTools({
				commandId,
				title: runtimeText(
					`为 ${key} 持久允许高风险文本工具调用？`,
					`Allow risky text tool calls for ${key} in all sessions?`,
				),
				details: { model: key, risk: "high", ...refusalDetails(trigger) },
			});
		} catch (error) {
			if (!signal.aborted) throw error;
			return undefined;
		} finally {
			signal.removeEventListener("abort", cancel);
			if (active === commandId) active = undefined;
		}
	});
	return () => {
		consent?.setPromptHandler(undefined);
		if (active) interaction.cancelCommand(active);
	};
}
