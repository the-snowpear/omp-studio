/**
 * Shared Studio session-telemetry builder.
 *
 * One algorithm serves both producers:
 * - the live `StudioStateProjector` (telemetry for the running session), and
 * - the offline `--studio-session-telemetry-probe` (recomputed telemetry for
 *   an archived session transcript copy).
 *
 * Both call {@link buildStudioSessionTelemetry} with a {@link StudioTelemetrySessionPort}.
 * Duplicating the clamp/derivation logic in a second place is forbidden: the
 * live and recomputed numbers must stay byte-identical for identical inputs.
 */

import { isJudgmentApi } from "@oh-my-pi/pi-ai";
import { addCallAiu, callAiu, NANO_AIU_PER_CREDIT, type AiuTotals } from "../session/aiu-billing";
import type { SessionEntry } from "../session/session-entries";
import { cfgSessionWarnCost, cfgSessionMaxCost } from "../session/settings";
import type { Settings } from "../config/settings";
import type { StudioSessionTelemetry } from "./bridge-protocol";
import type { GenerationSpeedTelemetry, ReportedCredits, SessionCopilotCredits } from "./generated/contracts/telemetry";
import { buildGenerationSpeedTelemetry } from "./generation-speed";

/**
 * Minimal read-only session surface consumed by the telemetry builder. The
 * live projector satisfies it with its `AgentSession`; the offline probe
 * satisfies it with a read-only stats session reconstructed from a validated
 * transcript copy. Every numeric input is clamped defensively so a partially
 * available port degrades to zeros instead of throwing.
 */
export interface StudioTelemetrySessionPort {
	sessionManager?: {
		getEntriesView(): readonly SessionEntry[];
		getBranchView?(): readonly SessionEntry[];
		getUsageStatistics?(): { aiuNano: number; aiuUnknownCalls: number };
	};
	readonly settings?: Settings;
	readonly costGate?: { spent: number; check(): unknown };
	getAdvisorCost?(): number;
	readonly tokenRate?: { rate(): number | null };
	getSessionStats(): {
		tokens: {
			input: number;
			output: number;
			reasoning: number;
			cacheRead: number;
			cacheWrite: number;
			total: number;
		};
		cost: number;
		aiu?: AiuTotals;
		editRejections?: Record<string, number>;
	};
	readonly model?: { readonly toolSchemasInContext?: boolean } | undefined;
	getServerManagedOccupancy?(): { tokens: number; anchorMessage: { usage: { contextTokens?: number } } } | undefined;
	getContextBreakdown():
		| {
				contextWindow: number;
				instructionFilesTokens?: number;
				anchored: boolean;
				usedTokens: number;
				systemPromptTokens: number;
				systemContextTokens: number;
				systemToolsTokens: number;
				skillsTokens: number;
				messagesTokens: number;
		  }
		| undefined;
	readonly messages: readonly unknown[];
}

export interface BuildStudioSessionTelemetryInput {
	readonly sessionId: string;
	readonly session: StudioTelemetrySessionPort;
	readonly capturedAt: string;
	/** Live collectors supply their snapshot; archive readers reconstruct from the branch. */
	readonly generationSpeed?: GenerationSpeedTelemetry;
}

interface TelemetryUsageShape {
	model?: string;
	upstreamModel?: string;
	role?: string;
	stopReason?: string;
	timestamp?: number | string;
	/** Provider request wall time in milliseconds, measured by the client. */
	duration?: number;
	completedAt?: number;
	usage?: {
		input?: number;
		output?: number;
		reasoningTokens?: number;
		cacheRead?: number;
		cacheWrite?: number;
		contextTokens?: number;
		contextTokensSource?: "server" | "estimate";
		server?: { webSearch?: number; webFetch?: number };
		totalTokens?: number;
		cost?: { total?: number };
	};
}

function finiteNonNegative(value: number): number {
	return Number.isFinite(value) && value > 0 ? value : 0;
}

function safeNonNegativeInteger(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 0;
	const truncated = Math.trunc(value);
	return Number.isSafeInteger(truncated) ? truncated : Number.MAX_SAFE_INTEGER;
}

/** Clamp an assistant usage number: NaN/Infinity/negative all become 0. */
function usageValue(value: number | undefined): number {
	return finiteNonNegative(typeof value === "number" ? value : 0);
}

type UsageBreakdown = Pick<StudioSessionTelemetry, "offTranscript" | "decisionModels"> & { retryAiu?: AiuTotals };

function reportedCredits(totals: AiuTotals): ReportedCredits {
	return { reported: totals.nano / NANO_AIU_PER_CREDIT, unreportedCalls: totals.unknownCalls };
}

function copilotCredits(
	total: AiuTotals | undefined,
	own: { aiuNano: number; aiuUnknownCalls: number } | undefined,
	retry: AiuTotals | undefined,
): SessionCopilotCredits | undefined {
	if (!total) return undefined;
	const subagents = own && { nano: total.nano - own.aiuNano, unknownCalls: total.unknownCalls - own.aiuUnknownCalls };
	return {
		unit: "credits",
		...reportedCredits(total),
		...(subagents && (subagents.nano > 0 || subagents.unknownCalls > 0)
			? { subagents: reportedCredits(subagents) }
			: {}),
		...(retry && (retry.nano > 0 || retry.unknownCalls > 0) ? { retries: reportedCredits(retry) } : {}),
	};
}
const auxiliaryKind = (purpose: string): "title" | "jobCaption" | "judge" | "cacheWarming" | undefined => {
	switch (purpose.split(":")[0]) {
		case "title":
		case "title-fork":
		case "title-drift":
			return "title";
		case "job-caption":
		case "job-widget":
		case "task-completion-probe":
			return "jobCaption";
		case "judge":
		case "judge_batch":
			return "judge";
		case "cache-warm":
			return "cacheWarming";
	}
};
const usageBreakdowns = new WeakMap<
	readonly SessionEntry[],
	{
		count: number;
		lastId?: string;
		auxiliary: Map<string, NonNullable<UsageBreakdown["offTranscript"]>[number]>;
		decisions: Map<string, NonNullable<UsageBreakdown["decisionModels"]>[number]>;
		retryAiu: AiuTotals;
	}
>();

function usageBreakdown(entries: readonly SessionEntry[] | undefined): UsageBreakdown {
	if (!entries) return {};
	let cursor = usageBreakdowns.get(entries);
	if (!cursor || entries.length < cursor.count || entries[cursor.count - 1]?.id !== cursor.lastId) {
		cursor = { count: 0, auxiliary: new Map(), decisions: new Map(), retryAiu: { nano: 0, unknownCalls: 0 } };
		usageBreakdowns.set(entries, cursor);
	}
	for (let index = cursor.count; index < entries.length; index++) {
		const entry = entries[index];
		if (entry?.type !== "model_usage") continue;
		if (entry.purpose === "discarded-turn") {
			addCallAiu(cursor.retryAiu, callAiu(entry));
			continue;
		}
		const tokens = entry.usage.totalTokens;
		const kind = auxiliaryKind(entry.purpose);
		if (kind !== undefined) {
			const row = cursor.auxiliary.get(kind);
			cursor.auxiliary.set(kind, { kind, requests: (row?.requests ?? 0) + 1, tokens: (row?.tokens ?? 0) + tokens });
		}
		if (isJudgmentApi(entry.api)) {
			const { purpose, provider, model } = entry;
			const id = JSON.stringify([purpose, provider, model]);
			const row = cursor.decisions.get(id);
			cursor.decisions.set(id, {
				purpose,
				provider,
				model,
				requests: (row?.requests ?? 0) + 1,
				tokens: (row?.tokens ?? 0) + tokens,
			});
		}
	}
	cursor.count = entries.length;
	cursor.lastId = entries.at(-1)?.id;
	return {
		offTranscript: [...cursor.auxiliary.values()],
		decisionModels: [...cursor.decisions.values()].sort((left, right) => right.tokens - left.tokens).slice(0, 32),
		retryAiu: cursor.retryAiu,
	};
}

/** Share one native occupancy sample between live telemetry and the inspector. Never infer occupancy from billing. */
export function readStudioContext(
	session: Pick<StudioTelemetrySessionPort, "model" | "getContextBreakdown" | "getServerManagedOccupancy">,
) {
	const local = session.getContextBreakdown?.();
	if (!local || !Number.isFinite(local.contextWindow) || local.contextWindow <= 0) return null;
	const occupancy = session.getServerManagedOccupancy?.();
	const contextWindow = Math.max(1, safeNonNegativeInteger(local.contextWindow));
	const usedTokens = safeNonNegativeInteger(occupancy?.tokens ?? local.usedTokens);
	return {
		contextWindow,
		usedTokens,
		percent: (usedTokens / contextWindow) * 100,
		anchored: !!occupancy || local.anchored === true,
		contextTokensSource: occupancy ? ("server" as const) : ("estimate" as const),
		...(occupancy ? { serverContextTokens: occupancy.anchorMessage.usage.contextTokens } : {}),
		...(session.model?.toolSchemasInContext === false ? { toolSchemasInContext: false } : {}),
		// The server reports only the total. Categories remain local attribution weights.
		systemPromptTokens: safeNonNegativeInteger(local.systemPromptTokens),
		systemContextTokens: safeNonNegativeInteger(local.systemContextTokens),
		instructionFilesTokens: safeNonNegativeInteger(local.instructionFilesTokens ?? 0),
		systemToolsTokens: safeNonNegativeInteger(local.systemToolsTokens),
		skillsTokens: safeNonNegativeInteger(local.skillsTokens),
		messagesTokens: safeNonNegativeInteger(local.messagesTokens),
	};
}

export function latestCompletedAssistant(messages: readonly unknown[]): TelemetryUsageShape | undefined {
	// No array copy or transcript-wide aggregation on the hot path.
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as TelemetryUsageShape | undefined;
		if (
			message?.role === "assistant" &&
			message.stopReason !== "aborted" &&
			message.stopReason !== "error" &&
			message.usage?.cost?.total !== undefined
		)
			return message;
	}
}

export function serverToolUsage(usage: TelemetryUsageShape["usage"]) {
	const server = usage?.server;
	if (server?.webSearch === undefined && server?.webFetch === undefined) return undefined;
	return {
		...(server.webSearch === undefined ? {} : { webSearch: safeNonNegativeInteger(server.webSearch) }),
		...(server.webFetch === undefined ? {} : { webFetch: safeNonNegativeInteger(server.webFetch) }),
	};
}

export function buildStudioSessionTelemetry(input: BuildStudioSessionTelemetryInput): StudioSessionTelemetry {
	const session = input.session;
	const stats =
		typeof session.getSessionStats === "function"
			? session.getSessionStats()
			: {
					tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					cost: 0,
				};
	const context = readStudioContext(session);
	const tokens = stats.tokens;
	const { retryAiu, ...breakdown } = usageBreakdown(session.sessionManager?.getEntriesView?.());
	const credits = stats.aiu && copilotCredits(stats.aiu, session.sessionManager?.getUsageStatistics?.(), retryAiu);
	const telemetry: StudioSessionTelemetry = {
		sessionId: input.sessionId,
		capturedAt: input.capturedAt,
		...breakdown,
		...(credits ? { copilotCredits: credits } : {}),
		...(session.costGate ? { treeCost: finiteNonNegative(session.costGate.spent) } : {}),
		...(session.settings && session.costGate
			? {
					budget: {
						warnCost: cfgSessionWarnCost.get(session.settings) ?? null,
						maxCost: cfgSessionMaxCost.get(session.settings) ?? null,
						limitReached: session.costGate.check() !== undefined,
					},
				}
			: {}),
		...(stats.editRejections ? { editRejections: { ...stats.editRejections } } : {}),
		tokens: {
			input: finiteNonNegative(tokens.input),
			output: finiteNonNegative(tokens.output),
			reasoning: finiteNonNegative(tokens.reasoning),
			cacheRead: finiteNonNegative(tokens.cacheRead),
			cacheWrite: finiteNonNegative(tokens.cacheWrite),
			total: finiteNonNegative(tokens.total),
			cost: finiteNonNegative(stats.cost),
		},
		context,
		...(context ? {} : { unavailableReason: "model_context_unknown" as const }),
	};
	const rawMessages = session.messages;
	const messages = (Array.isArray(rawMessages) ? rawMessages : []) as TelemetryUsageShape[];
	const assistant = latestCompletedAssistant(messages);
	if (assistant?.usage) {
		const usage = assistant.usage;
		const contextTokens = safeNonNegativeInteger(usage.contextTokens ?? 0);
		const server = serverToolUsage(usage);
		const end =
			assistant.completedAt ??
			(typeof assistant.timestamp === "number" && Number.isFinite(assistant.duration) && assistant.duration! >= 0
				? assistant.timestamp + assistant.duration!
				: undefined);
		const completedAt =
			typeof end === "number" && Number.isFinite(end)
				? new Date(end).toISOString()
				: typeof assistant.timestamp === "number"
					? new Date(assistant.timestamp).toISOString()
					: typeof assistant.timestamp === "string" && assistant.timestamp.length > 0
						? assistant.timestamp
						: telemetry.capturedAt;
		// `assistant.duration` is the provider request wall time measured by
		// the client — the same source the status line's tok/s uses. Mirror
		// utils/token-rate.ts: skip sub-100ms requests so TPS stays sane.
		const durationMs =
			typeof assistant.duration === "number" && Number.isFinite(assistant.duration) && assistant.duration >= 100
				? assistant.duration
				: undefined;
		const outputTokens = usageValue(usage.output);
		const tps =
			durationMs !== undefined && outputTokens > 0
				? Number((outputTokens / (durationMs / 1000)).toFixed(1))
				: undefined;
		telemetry.lastCompletedTurn = {
			...(contextTokens > 0 ? { contextTokens, contextTokensSource: usage.contextTokensSource ?? "server" } : {}),
			...(server ? { server } : {}),
			input: usageValue(usage.input),
			output: usageValue(usage.output),
			reasoning: usageValue(usage.reasoningTokens),
			cacheRead: usageValue(usage.cacheRead),
			cacheWrite: usageValue(usage.cacheWrite),
			total: usageValue(usage.totalTokens),
			cost: usageValue(usage.cost?.total),
			completedAt,
			...(durationMs === undefined ? {} : { durationMs: Math.round(durationMs) }),
			...(tps === undefined || !Number.isFinite(tps) ? {} : { tps }),
		};
	}
	const rate = session.tokenRate?.rate();
	if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0) telemetry.generationTps = rate;
	const advisorCost = session.getAdvisorCost?.();
	if (typeof advisorCost === "number" && Number.isFinite(advisorCost) && advisorCost >= 0)
		telemetry.advisorCost = advisorCost;
	if (typeof assistant?.model === "string") telemetry.requestedModel = assistant.model.slice(0, 256);
	if (typeof assistant?.upstreamModel === "string") telemetry.servedModel = assistant.upstreamModel.slice(0, 256);
	telemetry.generationSpeed =
		input.generationSpeed ??
		buildGenerationSpeedTelemetry(input.sessionId, messages, session.sessionManager?.getBranchView?.());
	return telemetry;
}
