import type { AgentSession } from "../../session/agent-session";
import { dosePresets, formatDoses, parseDoses } from "../../slash-commands/helpers/dose";
import { runtimeText } from "../locale";
import { type ModelDoseOperation, type ModelDoseState, validateModelDoseOperation } from "../model-services-protocol";
import { SessionControlError } from "./session-control-service";

/** AgentSession restores the sampling change on resume. Never reapply it to a newly selected model. */
function doseState(session: AgentSession): ModelDoseState {
	const { sessionId, model, doses } = session;
	const supportsDoses = model?.supportsDoses === true;
	return {
		sessionId,
		selector: model ? `${model.provider}/${model.id}` : null,
		supportsDoses,
		presets: supportsDoses ? dosePresets(model) : {},
		...(doses && {
			saved: {
				modelId: doses.modelId,
				recipe: formatDoses(doses.neurons),
				active: supportsDoses && doses.modelId === model?.id,
			},
		}),
	};
}

export async function executeModelDoses(session: AgentSession, operation: ModelDoseOperation): Promise<ModelDoseState> {
	validateModelDoseOperation(operation);
	const current = doseState(session);
	if (
		operation.sessionId !== current.sessionId ||
		(operation.kind === "models.doses.set" && operation.selector !== current.selector)
	)
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText("会话或模型已切换，请重新读取剂量。", "Session or model changed. Reload doses."),
		);
	if (operation.kind === "models.doses.get") return current;
	const recipe = operation.recipe?.trim();
	if (recipe == null || recipe.toLowerCase() === "off") {
		// Native /dose off also clears a suspended recipe on a model without steering support.
		await session.setDoses(undefined);
	} else {
		if (!session.model || !current.supportsDoses)
			throw new SessionControlError(
				"CAPABILITY_UNAVAILABLE",
				runtimeText("当前模型不支持神经元剂量。", "This model does not support neuron doses."),
			);
		const parsed = parseDoses(recipe, current.presets);
		if ("error" in parsed) throw new SessionControlError("INVALID_ARGUMENT", parsed.error);
		if (
			!parsed.neurons.length ||
			parsed.neurons.some(
				n => !Number.isSafeInteger(n.layer) || !Number.isSafeInteger(n.neuron) || !Number.isFinite(n.dose),
			)
		)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("请指定有效的神经元和有限剂量。", "Specify valid neurons and finite doses."),
			);
		await session.setDoses({ modelId: session.model.id, neurons: parsed.neurons });
	}
	return doseState(session);
}
