import { authProviders } from "@oh-my-pi/pi-catalog/compat/auth";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

export const providerPlanLimits: Record<string, number> = Object.fromEntries(
	authProviders().flatMap(({ id, maxInFlight }) => (maxInFlight === undefined ? [] : [[id, maxInFlight]])),
);

/** Only configured providers belong in the settings record. Plan-only caps travel separately. */
export function effectiveProviderLimits(configured: Record<string, number>): Record<string, number> {
	const limits = { ...configured };
	for (const [id, cap] of Object.entries(providerPlanLimits)) {
		if (Object.hasOwn(limits, id)) limits[id] = Math.min(limits[id]!, cap);
	}
	return limits;
}

export function checkProviderLimits(limits: Record<string, number>, providerId?: string): void {
	for (const [id, cap] of Object.entries(providerPlanLimits)) {
		const value = limits[id];
		if ((providerId === undefined || id === providerId) && value !== undefined && value > cap)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText(
					`${id} 的套餐最多允许 ${cap} 个并发请求。`,
					`The ${id} plan allows at most ${cap} concurrent requests.`,
				),
			);
	}
}
