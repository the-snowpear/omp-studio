import type { AgentRegistryApi } from "../../registry/agent-registry";
import { cfgTaskEnableLsp } from "../../task/settings";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONFIG_DIR_NAME } from "@oh-my-pi/pi-utils";
import type { CustomTool } from "../../extensibility/custom-tools/types";
import type { ToolDefinition } from "../../extensibility/extensions";
import { MAIN_AGENT_ID } from "../../registry/agent-registry";
import * as sdk from "../../sdk";
import type { AgentSession } from "../../session/agent-session";
import { BACKGROUND_TAN_DISPATCH_MESSAGE_TYPE } from "../../session/messages";
import { SessionManager } from "../../session/session-manager";
import type { ToolSession } from "../../tools";
import type { StudioInteractionGateway } from "../services/interaction-port";
import { StudioOmfgService } from "../services/omfg-service";
import { StudioTanError, StudioTanService } from "../services/tan-service";
import { generateTanName } from "../../modes/controllers/tan-command-controller";
import { generateTaskName } from "../../task/name-generator";

export function studioToolSession(session: AgentSession): ToolSession {
	return new Proxy(session, {
		get(target, property) {
			if (property === "cwd") return target.sessionManager.getCwd();
			if (property === "getSessionFile") return () => target.sessionManager.getSessionFile() ?? null;
			if (property === "getSessionSpawns") return () => "*";
			const source = target.studioToolSession ?? target;
			const value = Reflect.get(source, property, source) as unknown;
			return typeof value === "function" ? value.bind(source) : value;
		},
	}) as unknown as ToolSession;
}

export function createStudioOmfgService(
	session: AgentSession,
	interaction: StudioInteractionGateway,
): StudioOmfgService {
	let pendingRuleWrite: { filePath: string; previous: Uint8Array | undefined; existed: boolean } | undefined;
	const clearPendingRuleWrite = () => {
		pendingRuleWrite = undefined;
	};
	const omfg = new StudioOmfgService(
		{
			runEphemeralTurn: args => session.runEphemeralTurn(args),
			getMessages: () => session.messages,
			getTools: () => session.agent.state.tools,
			getCwd: () => session.sessionManager.getCwd(),
			ruleJudge: () => session.ruleJudge(),
		},
		{
			resolveRulePath: (scope, ruleName) =>
				path.join(
					scope === "user" ? session.settings.getAgentDir() : session.sessionManager.getCwd(),
					...(scope === "user" ? [] : [CONFIG_DIR_NAME]),
					"rules",
					`${ruleName}.md`,
				),
			exists: async filePath => await Bun.file(filePath).exists(),
			write: async (filePath, content) => {
				await Bun.write(filePath, content);
			},
			writeAtomic: async (filePath, content) => {
				await fs.mkdir(path.dirname(filePath), { recursive: true });
				const existing = Bun.file(filePath);
				const existed = await existing.exists();
				const previous = existed ? new Uint8Array(await existing.arrayBuffer()) : undefined;
				const temporary = path.join(
					path.dirname(filePath),
					`.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
				);
				try {
					await Bun.write(temporary, content);
					await fs.rename(temporary, filePath);
					pendingRuleWrite = { filePath, previous, existed };
				} finally {
					await fs.rm(temporary, { force: true }).catch(() => {});
				}
			},
		},
		{
			register: rule => session.ttsrManager?.addRule(rule) ?? false,
		},
		interaction,
		{
			rollback: async filePath => {
				if (pendingRuleWrite?.filePath !== filePath) return;
				if (pendingRuleWrite.existed && pendingRuleWrite.previous !== undefined) {
					await Bun.write(filePath, pendingRuleWrite.previous);
				} else {
					await fs.rm(filePath, { force: true });
				}
				clearPendingRuleWrite();
			},
			finalize: clearPendingRuleWrite,
		},
	);
	return omfg;
}

export function createStudioTanService(
	session: AgentSession,
	registry: AgentRegistryApi,
	tanCustomTools?: (CustomTool | ToolDefinition)[],
): StudioTanService {
	const tan = new StudioTanService({
		nameFor: async work => {
			return (await generateTanName(session, work)) ?? generateTaskName();
		},
		parent: {
			get sessionId() {
				return session.sessionId;
			},
			get promptCacheKey() {
				return session.agent.promptCacheKey ?? session.sessionId;
			},
			get ownerId() {
				return session.getAgentId() ?? MAIN_AGENT_ID;
			},
			get isStreaming() {
				return session.isStreaming;
			},
			get model() {
				return session.model;
			},
			get modelRegistry() {
				return session.modelRegistry;
			},
			get authStorage() {
				return session.modelRegistry.authStorage;
			},
			get systemPrompt() {
				return [...session.systemPrompt];
			},
			get toolNames() {
				return session.getActiveToolNames();
			},
			get thinkingLevel() {
				return session.configuredThinkingLevel() ?? "auto";
			},
			settings: session.settings,
			get enableLsp() {
				return cfgTaskEnableLsp.get(session.settings) !== false;
			},
			customTools: tanCustomTools,
			get parentFile() {
				return session.sessionManager.getSessionFile() ?? undefined;
			},
			get cwd() {
				return session.sessionManager.getCwd();
			},
			get sessionDir() {
				const parentFile = session.sessionManager.getSessionFile();
				return parentFile ? parentFile.slice(0, -6) : session.sessionManager.getCwd();
			},
			get artifactsDir() {
				return session.sessionManager.getArtifactsDir();
			},
			get parentLocalSessionId() {
				return session.sessionManager.getSessionId();
			},
		},
		fork: async input => {
			await session.sessionManager.ensureOnDisk();
			await session.sessionManager.flush();
			return await SessionManager.forkFrom(input.parentFile, input.cwd, input.sessionDir, undefined, {
				suppressBreadcrumb: true,
				sessionFile: input.cloneFile,
			});
		},
		createAgent: async options => {
			const created = await sdk.createAgentSession(options);
			return { session: created.session, sessionFile: created.session.sessionManager.getSessionFile() ?? null };
		},
		adopt: input => {
			const current = registry.get(input.agentId);
			if (current?.session === input.session) return true;
			if (current !== undefined) return false;
			registry.register({
				id: input.agentId,
				displayName: input.displayName,
				kind: "sub",
				parentId: input.parentId,
				session: input.session,
				sessionFile: input.sessionFile,
				status: "running",
			});
			return true;
		},
		jobManager: {
			register: (type, label, run, options) => {
				const manager = session.asyncJobManager;
				if (!manager) throw new StudioTanError("COMMAND_BLOCKED", "Background jobs are disabled");
				return manager.register(type, label, run, options);
			},
		},
		registry,
		deliver: async ({ jobId, work }) => {
			await session.sendCustomMessage({
				customType: BACKGROUND_TAN_DISPATCH_MESSAGE_TYPE,
				content: work,
				display: true,
				excludeFromContext: true,
				attribution: "agent",
				details: { jobId, work },
			});
		},
		cleanup: {
			cancelJob: jobId => {
				session.asyncJobManager?.cancel(jobId, { ownerId: session.getAgentId() ?? MAIN_AGENT_ID });
			},
			unregisterAgent: agentId => {
				registry.unregister(agentId);
			},
			disposeSession: async child => {
				await child.dispose();
			},
			removeCloneFiles: async cloneFile => {
				await Promise.allSettled([
					fs.rm(cloneFile, { force: true }),
					fs.rm(cloneFile.slice(0, -6), { recursive: true, force: true }),
				]);
			},
		},
	});
	return tan;
}
