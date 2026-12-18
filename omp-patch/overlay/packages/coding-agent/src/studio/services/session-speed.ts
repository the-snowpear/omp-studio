import { isAnthropicFastModeFallbackDisabled } from "@oh-my-pi/pi-ai/providers/anthropic-state";
import {
	realizesPriorityServiceTier,
	serviceTierFamily,
	serviceTierOffersByAccount,
	shouldSendServiceTier,
} from "@oh-my-pi/pi-ai/types";
import type { AgentSession } from "../../session/agent-session";
import type { SessionSpeedState, StudioSpeed } from "../session-options-protocol";

/** The tier the current request would use. A family preference can survive a model switch. */
export function currentSessionSpeed(session: AgentSession): StudioSpeed {
	if (session.isSlowModeEnabled()) return "slow";
	if (!session.model || !session.isFastModeActive()) return "normal";
	return session.effectiveServiceTier(session.model) === "ultrafast" ? "ultrafast" : "fast";
}

export function preferredSessionSpeed(session: AgentSession): "ultrafast" | "fast" | undefined {
	return session.isUltrafastModeEnabled?.() ? "ultrafast" : session.isFastModeEnabled?.() ? "fast" : undefined;
}

export function readSessionSpeed(session: AgentSession): SessionSpeedState {
	const model = session.model;
	const supported: StudioSpeed[] = ["normal"];
	if (model && serviceTierFamily(model) && realizesPriorityServiceTier("priority", model)) supported.push("fast");
	if (model && serviceTierFamily(model) === "openai" && shouldSendServiceTier("ultrafast", model))
		supported.push("ultrafast");
	if (
		session.isSlowModeSupported() &&
		model &&
		(serviceTierFamily(model) === "anthropic" || shouldSendServiceTier("flex", model))
	)
		supported.push("slow");
	const effectiveTier = model ? session.effectiveServiceTier(model) : undefined;
	const preferred = preferredSessionSpeed(session);
	const selected = currentSessionSpeed(session);
	const slowEnabled = session.isSlowModeEnabled();
	const slowScope = session.getSlowModeScope();
	const usageLimit = session.getUsageLimitState();
	const fast = session.isFastModeEnabled();
	const active = session.isFastModeActive();
	const offers = model
		? serviceTierOffersByAccount(model, effectiveTier === "ultrafast" ? "ultrafast" : "priority")
		: undefined;
	const fastStatus =
		!supported.includes("fast") && !supported.includes("ultrafast")
			? "unsupported"
			: !fast
				? "off"
				: active
					? "active"
					: model && isAnthropicFastModeFallbackDisabled(session.providerSessionState, model)
						? "provider-fallback"
						: "credential-unavailable";
	return {
		model: model ? model.provider + "/" + model.id : null,
		selected,
		...(preferred && preferred !== selected ? { preferred } : {}),
		supported,
		fastActive: active,
		fastStatus,
		...(offers
			? {
					fastAccounts: {
						eligible: Object.values(offers).filter(Boolean).length,
						total: Object.keys(offers).length,
					},
				}
			: {}),
		slowEnabled,
		...(effectiveTier ? { effectiveTier } : {}),
		...(slowScope ? { slowScope } : {}),
		...(usageLimit ? { usageLimit: { ...usageLimit } } : {}),
	};
}
