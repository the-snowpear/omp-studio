import type { StudioMcpAuthService } from "./mcp-auth-service";
import { loadAllMCPConfigs } from "../../mcp/config";
import type { MCPManager, MCPServerSummary } from "../../mcp/manager";
import { normalizeMCPTransportError } from "../../mcp/errors";
import {
	cfgMcpAllowedServers,
	cfgMcpEnableProjectConfig,
	cfgMcpIdleStopMinutes,
	cfgMcpShared,
	cfgMcpStartupTimeoutMs,
} from "../../mcp/settings";
import { createHash } from "node:crypto";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { expandPromptTemplate, type PromptTemplate } from "../../config/prompt-templates";
import { resolveMCPStartupTimeoutMs } from "../../mcp/timeout";
import type { AgentSession } from "../../session/agent-session";
import {
	type McpRuntimeStatus,
	type McpServerSummary,
	type McpServerAvailability,
	type McpServerRuntimeStatus,
	type PromptTemplateRow,
	type RuntimeCatalogOperation,
} from "../runtime-catalog-protocol";
import { SessionControlError } from "./session-control-service";

const clean = (value: string, max = 512) => sanitizeText(value).replaceAll("\0", "").slice(0, max);
const sanitizeStderr = (value: string) =>
	clean(value, 2000)
		.replace(/(Bearer\s+)\S+/giu, "$1[redacted]")
		.replace(/([?&](?:token|key|secret|password|auth|code)=)[^&\s]+/giu, "$1[redacted]")
		.replace(/((?:token|secret|password)\s*[:=]\s*)\S+/giu, "$1[redacted]");
function describe(template: PromptTemplate): PromptTemplateRow {
	const version = createHash("sha256").update(JSON.stringify(template)).digest("hex");
	return {
		id: "template-" + version,
		name: clean(template.name),
		description: clean(template.description, 2000),
		source: clean(template.source),
		version,
	};
}
function serverSummary(server: MCPServerSummary): McpServerSummary {
	return {
		name: clean(server.name),
		scope: server.origin === "mounted" ? "dynamic" : "configured",
		transport: server.transport,
		status: server.status,
		tools: server.tools.map(name => clean(name)),
		...(server.error ? { error: sanitizeStderr(server.error) } : {}),
	};
}
/** Loaded Runtime templates and MCP facts, never Host discovery/probe guesses. */
export class StudioRuntimeCatalogService {
	constructor(
		readonly session: AgentSession,
		readonly manager?: MCPManager,
		readonly auth?: StudioMcpAuthService,
	) {}
	async execute(operation: RuntimeCatalogOperation): Promise<unknown> {
		const cwd = this.session.sessionManager.getCwd();
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The active session changed; reload the Runtime catalog");
		const result = await this.#execute(operation);
		if (operation.sessionId !== this.session.sessionId || cwd !== this.session.sessionManager.getCwd())
			throw new SessionControlError("COMMAND_BLOCKED", "The active session changed; reload the Runtime catalog");
		return result;
	}
	async #execute(operation: RuntimeCatalogOperation): Promise<unknown> {
		if (operation.kind === "mcp.runtime.list")
			return { servers: (this.manager?.listServers() ?? []).map(serverSummary) };
		if (operation.kind === "mcp.runtime.describe") {
			const server = this.manager?.describeServer(operation.name);
			return {
				...(server
					? {
							server: {
								...serverSummary(server),
								resources: server.resources,
								resourceTemplates: server.resourceTemplates,
								prompts: server.prompts,
							},
						}
					: {}),
			};
		}
		if (
			operation.kind === "mcp.runtime.mount" ||
			operation.kind === "mcp.runtime.unmount" ||
			operation.kind === "mcp.runtime.restart"
		) {
			const manager = this.manager;
			if (!manager) throw new SessionControlError("COMMAND_BLOCKED", "MCP is not initialized in this session");
			if (operation.kind === "mcp.runtime.mount")
				return { server: serverSummary(await manager.mountServer(operation.name, operation.config)) };
			if (operation.kind === "mcp.runtime.restart")
				return { server: serverSummary(await manager.restartServer(operation.name)) };
			await manager.unmountServer(operation.name);
			return { name: operation.name, unmounted: true };
		}
		if (operation.kind === "mcp.runtime.status") {
			const manager = this.manager;
			const startupTimeoutMs = resolveMCPStartupTimeoutMs(cfgMcpStartupTimeoutMs.get(this.session.settings));
			const shared = cfgMcpShared.get(this.session.settings);
			const rawIdleStop = cfgMcpIdleStopMinutes.get(this.session.settings);
			const idleStopMinutes = Number.isFinite(rawIdleStop) && rawIdleStop >= 0 ? rawIdleStop : 5;
			if (!manager)
				return {
					available: false,
					startupTimeoutMs,
					shared,
					idleStopMinutes,
					ready: false,
					settled: false,
					servers: [],
					total: 0,
				};
			// A one-millisecond bounded observation waits for no new discovery and never changes policy.
			const status = await manager.waitForStartup(1);
			const summaries = new Map(manager.listServers().map(server => [server.name, server]));
			const allowed = new Set(cfgMcpAllowedServers.get(this.session.settings));
			// Native discovery omits allow-list exclusions entirely. Enumerate without that filter for display only.
			const configured = allowed.size
				? await loadAllMCPConfigs(this.session.sessionManager.getCwd(), {
						enableProjectConfig: cfgMcpEnableProjectConfig.get(this.session.settings),
						extensionRoots: this.session.effectiveExtensionRoots,
						filterExa: false,
						filterBrowser: false,
					})
				: undefined;
			const excluded = new Set(
				[...Object.keys(configured?.configs ?? {}), ...Object.keys(configured?.dropped ?? {})].filter(
					name => !allowed.has(name) && summaries.get(name)?.origin !== "mounted",
				),
			);
			const pending = new Set(status.pending);
			const drops = manager.getBuiltinDrops?.() ?? new Map();
			const failed = new Map(status.failed.map(server => [server.name, server.error]));
			const names = [
				...new Set([
					...manager.getAllServerNames(),
					...summaries.keys(),
					...excluded,
					...status.connected,
					...status.pending,
					...failed.keys(),
					...drops.keys(),
				]),
			].sort();
			const servers: McpRuntimeStatus["servers"] = names.slice(0, 500).map(name => {
				const connection = manager.getConnection(name);
				const summary = summaries.get(name);
				const config = manager.getServerConfig(name) ?? configured?.configs[name];
				const dropped = drops.get(name);
				const source =
					manager.getSource(name) ??
					dropped?.source ??
					configured?.sources[name] ??
					configured?.dropped?.[name]?.source;
				const namespace = this.session.mcpEvalNamespaceForServer(name);
				const transport = config ? (config.type ?? "stdio") : undefined;
				const failure = summary?.error ?? failed.get(name);
				let availability: McpServerAvailability = "inactive";
				if (excluded.has(name)) availability = "disallowed";
				else if (dropped?.kind === "platform" && summary?.origin !== "mounted") availability = "platform_skipped";
				else if (failure) availability = "error";
				else if (pending.has(name) || summary?.status === "connecting") availability = "connecting";
				else if (summary?.status === "connected" || connection?.tools !== undefined) availability = "connected";
				const upstream = manager.getServerRuntime?.(name);
				const runtime: McpServerRuntimeStatus | undefined = upstream
					? {
							era: upstream.era,
							state: upstream.state,
							...(upstream.pid !== undefined ? { pid: upstream.pid } : {}),
							links: upstream.links,
							...(upstream.exit
								? {
										exit: {
											...(upstream.exit.code !== undefined ? { code: upstream.exit.code } : {}),
											...(upstream.exit.signal !== undefined ? { signal: upstream.exit.signal } : {}),
											stderr: sanitizeStderr(upstream.exit.stderr),
										},
									}
								: {}),
						}
					: undefined;
				return {
					name: clean(name),
					scope: summary?.origin === "mounted" ? "dynamic" : "configured",
					availability,
					replacedByBuiltin: dropped?.kind === "builtin" ? dropped.reason : undefined,
					evalNamespaceUri: namespace ? "help://eval/" + namespace : undefined,
					state:
						availability === "connecting"
							? "pending"
							: availability === "error"
								? "failed"
								: availability === "connected"
									? "ready"
									: "disconnected",
					tools: connection?.tools?.length ?? 0,
					...(transport ? { transport } : {}),
					...(source ? { source: { providerName: clean(source.providerName), level: source.level } } : {}),
					...(failure
						? {
								error: sanitizeStderr(
									normalizeMCPTransportError(failure, {
										transport: transport === "sse" ? "http" : (transport ?? "unknown"),
										stage: "connect",
									}).message,
								),
							}
						: {}),
					...(runtime ? { runtime } : {}),
					...(this.auth?.getChallenge(name) ? { authChallenge: this.auth.getChallenge(name) } : {}),
					toolInfo: this.session
						.getAllToolInfos()
						.filter(tool => tool.mcpServerName === name)
						.slice(0, 100)
						.map(tool => ({
							name: tool.name,
							mcpServerName: tool.mcpServerName!,
							mcpToolName: tool.mcpToolName ?? tool.name,
							...(tool.description ? { description: clean(tool.description, 400) } : {}),
							...(tool.mcpReadOnlyHint === undefined ? {} : { readOnlyHint: tool.mcpReadOnlyHint }),
						})),
				};
			});
			return {
				available: true,
				startupTimeoutMs,
				shared,
				idleStopMinutes,
				ready:
					status.pending.length === 0 &&
					status.failed.length === 0 &&
					names.every(
						name =>
							excluded.has(name) ||
							drops.has(name) ||
							summaries.get(name)?.status === "connected" ||
							manager.getConnection(name)?.tools !== undefined,
					),
				settled:
					status.pending.length === 0 && !names.some(name => manager.getConnectionStatus(name) === "connecting"),
				servers,
				total: names.length,
			};
		}
		const templates = new Map(
			(this.session.promptTemplates ?? []).map(template => {
				const row = describe(template);
				return [row.id, { template, row }] as const;
			}),
		);
		const list = [...templates.values()].sort((a, b) => a.row.id.localeCompare(b.row.id));
		if (operation.kind === "templates.list") {
			const start = operation.cursor ? list.findIndex(value => value.row.id > operation.cursor!) : 0;
			const page = start < 0 ? [] : list.slice(start, start + (operation.limit ?? 50));
			return {
				templates: page.map(value => value.row),
				...(start >= 0 && start + page.length < list.length && page.length
					? { nextCursor: page[page.length - 1]!.row.id }
					: {}),
			};
		}
		const selected = templates.get(operation.id);
		if (!selected || selected.row.version !== operation.version)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				"This template version is no longer loaded; refresh the list",
			);
		if (selected.template.content.length > 400000)
			throw new SessionControlError("INVALID_ARGUMENT", "Template exceeds the Studio text budget");
		if (operation.kind === "templates.get") return { template: selected.row, content: selected.template.content };
		if (selected.template.content.length * Math.max(1, operation.arguments.length) > 8000000)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				"Template expansion exceeds the Studio work budget; shorten its arguments",
			);
		// Pure native template expansion only: no slash dispatcher, AgentSession.prompt or provider call.
		const text = expandPromptTemplate("/" + selected.template.name + " " + operation.arguments, [selected.template]);
		return { text };
	}
}
