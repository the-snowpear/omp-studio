import type { AgentSession } from "../../session/agent-session";
import type { StudioInteractionGateway } from "../services/interaction-port";

/** Rebind after extension initialization or session revival to the live interaction gateway. */
export function attachApprovalObserver(session: AgentSession, interaction: StudioInteractionGateway): void {
	session.extensionRunner?.setApprovalResolutionObserver?.(event => {
		if (event.by !== "extension") return;
		interaction.notifyExternalApprovalResolution({
			by: "extension",
			toolCallId: event.toolCallId,
			toolName: event.toolName,
			approved: event.approved,
			...(event.reason === undefined ? {} : { reason: event.reason }),
		});
	});
}
