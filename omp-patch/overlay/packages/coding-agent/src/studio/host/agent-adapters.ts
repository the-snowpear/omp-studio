import { cfgTaskIsolationMerge, cfgTaskBatch, cfgTaskSteps } from "../../task/settings";
import { isAgentViewSession, type AgentSessionHandle } from "../../session/agent-session-handle";
import type { AgentRegistryApi } from "../../registry/agent-registry";
import * as crypto from "node:crypto";
import { IrcBus } from "../../irc/bus";
import { AgentLifecycleManager } from "../../registry/agent-lifecycle";
import { runtimeText } from "../locale";
import { nativeJobTaskRecord } from "../services/job-actions";
import type { AgentSession } from "../../session/agent-session";
import type { SessionEntry } from "../../session/session-entries";
import { loadEntriesFromFile } from "../../session/session-loader";
import { TaskTool } from "../../task";
import type { TaskEffort } from "../../thinking/levels";
import type { ToolSession } from "../../tools";
import { reconstructSessionBranch } from "../services/agent-conversation-service";
import {
	StudioAgentHubService,
	type StudioAgentTelemetryPort,
	type StudioAgentUsage,
} from "../services/agent-hub-service";
import type { StudioInteractionGateway } from "../services/interaction-port";
import { StudioJobService, type StudioJobsPort, taskJobProgress } from "../services/job-service";

function transcriptText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		if (!item || typeof item !== "object") continue;
		const block = item as Record<string, unknown>;
		if (typeof block.text === "string") parts.push(block.text);
		else if (typeof block.thinking === "string") parts.push(block.thinking);
		else if (block.type === "toolCall" && typeof block.name === "string") {
			parts.push(`${block.name} ${JSON.stringify(block.arguments ?? {})}`);
		}
	}
	return parts.join("\n");
}

function studioTranscriptMessage(entry: SessionEntry): Array<{
	id: string;
	role: "user" | "assistant" | "custom" | "system";
	ts: number;
	text: string;
}> {
	if (entry.type === "message") {
		if (!("content" in entry.message)) return [];
		const role = entry.message.role === "user" ? "user" : entry.message.role === "assistant" ? "assistant" : "system";
		const text = transcriptText(entry.message.content).trim();
		return text.length === 0 ? [] : [{ id: entry.id, role, ts: Date.parse(entry.timestamp) || 0, text }];
	}
	if (entry.type === "custom_message" && entry.display) {
		const text = transcriptText(entry.content).trim();
		return text.length === 0 ? [] : [{ id: entry.id, role: "custom", ts: Date.parse(entry.timestamp) || 0, text }];
	}
	return [];
}

interface StudioAgentTelemetryCache {
	usage?: StudioAgentUsage;
	model?: string;
	summary?: string;
}

/**
 * Live per-agent telemetry port over AgentSession. Results are cached per
 * agent and invalidated by that agent's own session events, so roster
 * projections never rescan long transcripts on every state push.
 *
 * Parking disposes the AgentSession, so the live stats source disappears while
 * the registry ref survives. The last measured usage is therefore retained per
 * agent (keyed by `createdAt`, so a re-registered id cannot inherit another
 * run's numbers) and served frozen — `lastActivity - createdAt` as a `span` —
 * once the session is gone. Without it a parked agent reports no usage at all
 * and the Hub can only show `usage —`.
 */
function createStudioAgentTelemetry(registry: AgentRegistryApi): StudioAgentTelemetryPort {
	const cache = new Map<string, StudioAgentTelemetryCache>();
	const retained = new Map<string, { createdAt: number; usage: StudioAgentUsage }>();
	const listeners = new Map<string, Set<() => void>>();
	const attachedSessions = new Map<string, { session: AgentSessionHandle; unsubscribe: () => void }>();

	const notify = (agentId: string): void => {
		cache.delete(agentId);
		for (const listener of listeners.get(agentId) ?? []) {
			try {
				listener();
			} catch {
				// telemetry listeners must not break the session event path
			}
		}
	};

	const attach = (agentId: string): void => {
		const session = registry.get(agentId)?.session ?? null;
		const attached = attachedSessions.get(agentId);
		if (attached && attached.session === session) return;
		attached?.unsubscribe();
		attachedSessions.delete(agentId);
		// The session identity changed (first attach, park, revive): whatever was
		// cached was computed against the previous one.
		if (attached !== undefined || session !== null) cache.delete(agentId);
		if (!session) return;
		const unsubscribe = session.subscribe(() => notify(agentId));
		attachedSessions.set(agentId, { session, unsubscribe });
	};

	const telemetryFor = (agentId: string): StudioAgentTelemetryCache => {
		const cached = cache.get(agentId);
		if (cached) return cached;
		const result: StudioAgentTelemetryCache = {};
		const ref = registry.get(agentId);
		const session = ref?.session ?? null;
		if (!ref) retained.delete(agentId);
		if (ref && session) {
			try {
				const stats = session.getSessionStats();
				result.usage = {
					tokens: stats.tokens.total,
					requests: stats.assistantMessages,
					tools: stats.toolCalls,
					cost: stats.cost,
					durationMs: Math.max(0, ref.lastActivity - ref.createdAt),
					durationKind: "active",
					...(stats.contextUsage
						? { contextTokens: stats.contextUsage.tokens, contextWindow: stats.contextUsage.contextWindow }
						: {}),
				};
				retained.set(agentId, { createdAt: ref.createdAt, usage: result.usage });
			} catch {
				// live usage stays unavailable
			}
			const model = session.model?.id;
			if (model !== undefined && model.length > 0) result.model = model;
			try {
				const entries = isAgentViewSession(session) ? session.sessionManager.getEntries() : [];
				for (let index = entries.length - 1; index >= 0; index -= 1) {
					const last = studioTranscriptMessage(entries[index]!).find(message => message.role === "assistant");
					if (last && last.text.length > 0) {
						result.summary = last.text.slice(0, 200);
						break;
					}
				}
			} catch {
				// latest assistant gist stays unavailable
			}
		} else if (ref) {
			const last = retained.get(agentId);
			if (last && last.createdAt === ref.createdAt) {
				result.usage = {
					...last.usage,
					durationMs: Math.max(0, ref.lastActivity - ref.createdAt),
					durationKind: "span",
				};
			}
		}
		cache.set(agentId, result);
		return result;
	};

	return {
		liveUsage: agentId => telemetryFor(agentId).usage,
		liveModel: agentId => telemetryFor(agentId).model,
		liveSummary: agentId => telemetryFor(agentId).summary,
		refresh: agentId => {
			attach(agentId);
		},
		onChange: (agentId, listener) => {
			attach(agentId);
			let set = listeners.get(agentId);
			if (!set) {
				set = new Set();
				listeners.set(agentId, set);
			}
			set.add(listener);
			const currentSet = set;
			return () => {
				currentSet.delete(listener);
				if (currentSet.size === 0) {
					listeners.delete(agentId);
					attachedSessions.get(agentId)?.unsubscribe();
					attachedSessions.delete(agentId);
					cache.delete(agentId);
				}
			};
		},
	};
}

export function createStudioAgentServices(
	session: AgentSession,
	registry: AgentRegistryApi,
	interaction: StudioInteractionGateway,
	toolSession: ToolSession,
): { agents: StudioAgentHubService; jobs: StudioJobService } {
	const lifecycle = AgentLifecycleManager.global();
	const irc = IrcBus.global();
	// The main Worker can be disposed and recreated while Runtime services stay
	// resident. Resolve the manager through the SessionSlot on every call so
	// jobs created after revival do not remain attached to the terminal manager
	// owned by the previous AgentSession.
	const jobsPort: StudioJobsPort = {
		getJob: id => session.asyncJobManager?.getJob(id),
		getRunningJobs: filter => session.asyncJobManager?.getRunningJobs(filter) ?? [],
		getRecentJobs: (limit, filter) => session.asyncJobManager?.getRecentJobs(limit, filter) ?? [],
		getAllJobs: filter => session.asyncJobManager?.getAllJobs(filter) ?? [],
		cancel: (id, filter) => session.asyncJobManager?.cancel(id, filter) ?? false,
		widgetView: job => session.asyncJobManager?.widgets?.peek?.(job),
		widgetCaption: job => session.asyncJobManager?.widgets?.caption(job),
	};
	const jobs = new StudioJobService(jobsPort, registry, {
		confirmationGate: action => {
			const job = jobsPort.getJob(action.jobId);
			const extensionAgent = job?.extension && job.agentId;
			return interaction.confirm({
				commandId: `job.cancel:${action.jobId}`,
				title: runtimeText("取消后台作业？", "Cancel background job?"),
				message: extensionAgent
					? runtimeText(
							`取消作业 ${action.jobId}？这可能永久终止扩展代理 ${extensionAgent}。`,
							`Cancel job ${action.jobId}? This may permanently terminate extension agent ${extensionAgent}.`,
						)
					: runtimeText(`取消作业 ${action.jobId}？`, `Cancel job ${action.jobId}?`),
				destructive: true,
			});
		},
	});
	const agents = new StudioAgentHubService(
		registry,
		lifecycle,
		irc,
		{
			spawn: async request => {
				const settings = session.settings.overlay();
				// This GUI action is one native task; the schema override is local to
				// this invocation, never a change to the model's advertised task policy.
				cfgTaskBatch.override(settings, false);
				cfgTaskSteps.override(settings, request.steps !== undefined);
				if (request.isolation !== undefined)
					cfgTaskIsolationMerge.override(settings, request.isolation as "patch" | "branch");
				const spawningSession = new Proxy(toolSession, {
					get(target, property) {
						return property === "settings" ? settings : Reflect.get(target, property, target);
					},
				});
				const task = await TaskTool.create(spawningSession);
				const parameters = {
					agent: request.definition,
					...(request.steps ? { steps: request.steps } : { task: request.assignment }),
					solutionSpace: request.solutionSpace ?? request.assignment ?? request.steps?.join("\n"),
					...(request.model ? { model: request.model[0] } : {}),
					...(request.context === undefined ? {} : { context: request.context }),
					...(request.effort === undefined ? {} : { effort: request.effort as TaskEffort }),
					...(request.isolation === undefined ? {} : { isolated: true }),
				};
				const toolCallId = crypto.randomUUID();
				const result = await task.execute(toolCallId, parameters);
				const first = result.details?.progress?.[0] ?? result.details?.results?.[0];
				if (!first?.id)
					throw new Error(
						result.content
							.filter(item => item.type === "text")
							.map(item => item.text)
							.join("\n") || "Task spawn did not return an agent identity",
					);
				return {
					agentId: first.id,
					...(result.details?.async?.jobId === undefined ? {} : { jobId: result.details.async.jobId }),
				};
			},
		},
		{
			read: async ({ agentId, offset, limit }) => {
				const ref = registry.get(agentId);
				if (!ref) throw new Error("Unknown agent");
				const entries =
					ref.session && isAgentViewSession(ref.session)
						? [...ref.session.sessionManager.getBranch()]
						: ref.sessionFile
							? (reconstructSessionBranch(await loadEntriesFromFile(ref.sessionFile))?.branch ?? [])
							: [];
				const messages = entries.flatMap(entry => studioTranscriptMessage(entry));
				return { messages: messages.slice(offset, offset + limit), eof: offset + limit >= messages.length };
			},
		},
		{
			session,
			confirmationGate: async action =>
				await interaction.confirm({
					commandId: `agent.${action.kind}:${action.agentId}`,
					title: "Release agent?",
					message: `Release agent ${action.agentId}?`,
					destructive: true,
				}),
			activeJobIdsFor: agentId =>
				jobsPort
					.getAllJobs()
					.filter(job => job.agentId === agentId && job.status === "running")
					.map(job => job.id),
			taskProgressFor: agentId => {
				const job = jobsPort
					.getAllJobs()
					.filter(candidate => candidate.type === "task" && candidate.agentId === agentId)
					.sort((a, b) => b.startTime - a.startTime)[0];
				if (!job) return undefined;
				const record = nativeJobTaskRecord(job);
				const task = record?.description ?? record?.assignment ?? record?.task;
				return {
					...taskJobProgress(job),
					...(typeof task === "string" && task.trim() ? { taskSummary: task } : {}),
					...(job.status === "running" && (job.queued || record?.status === "pending") ? { queued: true } : {}),
				};
			},
			telemetry: createStudioAgentTelemetry(registry),
		},
	);
	return { agents, jobs };
}
