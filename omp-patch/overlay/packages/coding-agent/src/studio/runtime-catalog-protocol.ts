import type { McpAuthChallengeState } from "./mcp-auth-protocol";
export interface PromptTemplateRow {
	id: string;
	name: string;
	description: string;
	source: string;
	version: string;
}
export interface McpUpstreamRuntimeExit {
	code?: number;
	signal?: number;
	stderr: string;
}
export interface McpServerRuntimeStatus {
	era: "legacy" | "modern";
	state: "idle" | "starting" | "running" | "failed";
	pid?: number;
	links: number;
	exit?: McpUpstreamRuntimeExit;
}
export type McpServerAvailability =
	| "connected"
	| "connecting"
	| "inactive"
	| "disallowed"
	| "platform_skipped"
	| "error";
export type McpMountConfig =
	| { type: "stdio"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
	| { type: "http"; url: string; headers?: Record<string, string> };
export interface McpServerSummary {
	name: string;
	scope: "dynamic" | "configured";
	transport: "stdio" | "http" | "sse";
	status: "connected" | "connecting" | "disconnected";
	tools: string[];
	error?: string;
}
export interface McpServerDetail extends McpServerSummary {
	resources: number;
	resourceTemplates: number;
	prompts: number;
}
export interface McpRuntimeStatus {
	available: boolean;
	startupTimeoutMs: number;
	ready: boolean;
	settled: boolean;
	shared?: boolean;
	idleStopMinutes?: number;
	servers: Array<{
		name: string;
		scope?: "dynamic" | "configured";
		availability?: McpServerAvailability;
		replacedByBuiltin?: string;
		evalNamespaceUri?: string;
		state: "ready" | "pending" | "failed" | "disconnected";
		tools: number;
		transport?: "stdio" | "http" | "sse";
		source?: { providerName: string; level: "user" | "project" | "native" };
		error?: string;
		runtime?: McpServerRuntimeStatus;
		authChallenge?: McpAuthChallengeState;
		toolInfo?: Array<{
			name: string;
			mcpServerName: string;
			mcpToolName: string;
			description?: string;
			readOnlyHint?: boolean;
		}>;
	}>;
	total: number;
}
export type RuntimeCatalogOperation =
	| { kind: "templates.list"; sessionId: string; cursor?: string; limit?: number }
	| { kind: "templates.get"; sessionId: string; id: string; version: string }
	| { kind: "templates.prepare"; sessionId: string; id: string; version: string; arguments: string }
	| { kind: "mcp.runtime.status"; sessionId: string }
	| { kind: "mcp.runtime.list"; sessionId: string }
	| { kind: "mcp.runtime.describe"; sessionId: string; name: string }
	| { kind: "mcp.runtime.mount"; sessionId: string; name: string; config?: McpMountConfig }
	| { kind: "mcp.runtime.unmount"; sessionId: string; name: string }
	| { kind: "mcp.runtime.restart"; sessionId: string; name: string };
export interface RuntimeCatalogResultMap {
	"templates.list": { templates: PromptTemplateRow[]; nextCursor?: string };
	"templates.get": { template: PromptTemplateRow; content: string };
	"templates.prepare": { text: string };
	"mcp.runtime.status": McpRuntimeStatus;
	"mcp.runtime.list": { servers: McpServerSummary[] };
	"mcp.runtime.describe": { server?: McpServerDetail };
	"mcp.runtime.mount": { server: McpServerSummary };
	"mcp.runtime.unmount": { name: string; unmounted: true };
	"mcp.runtime.restart": { server: McpServerSummary };
}
export const RUNTIME_CATALOG_OPERATION_KINDS = [
	"templates.list",
	"templates.get",
	"templates.prepare",
	"mcp.runtime.status",
	"mcp.runtime.list",
	"mcp.runtime.describe",
	"mcp.runtime.mount",
	"mcp.runtime.unmount",
	"mcp.runtime.restart",
] as const;
export function isRuntimeCatalogOperationKind(kind: string): kind is RuntimeCatalogOperation["kind"] {
	return (RUNTIME_CATALOG_OPERATION_KINDS as readonly string[]).includes(kind);
}
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Expected a Runtime catalog object");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 512, empty = false): void {
	if (typeof value !== "string" || (!empty && !value.trim()) || value.includes("\0") || value.length > max)
		throw new Error("Invalid catalog text");
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): void {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
		throw new Error("Invalid catalog number");
}
function version(value: unknown): void {
	if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) throw new Error("Invalid template version");
}
export function validateRuntimeCatalogOperation(value: unknown): asserts value is RuntimeCatalogOperation {
	const input = record(value);
	if (typeof input.kind !== "string" || !isRuntimeCatalogOperationKind(input.kind))
		throw new Error("Unknown Runtime catalog operation");
	text(input.sessionId);
	if (input.kind.startsWith("mcp.runtime.")) {
		if (input.kind !== "mcp.runtime.status" && input.kind !== "mcp.runtime.list") text(input.name);
		if (input.kind === "mcp.runtime.mount" && input.config !== undefined) {
			const config = record(input.config);
			if (config.type === "stdio") {
				text(config.command, 4096);
				if (config.args !== undefined) {
					if (!Array.isArray(config.args)) throw new Error("Invalid MCP arguments");
					for (const arg of config.args) text(arg, 8192, true);
				}
				if (config.cwd !== undefined) text(config.cwd, 4096);
			} else if (config.type === "http") text(config.url, 8192);
			else throw new Error("Unsupported MCP mount transport");
			for (const field of ["env", "headers"])
				if (config[field] !== undefined) {
					for (const [key, entry] of Object.entries(record(config[field]))) {
						text(key);
						text(entry, 8192, true);
					}
				}
		}
		return;
	}
	if (input.kind === "templates.get" || input.kind === "templates.prepare") {
		text(input.id);
		version(input.version);
	}
	if (input.kind === "templates.prepare") text(input.arguments, 32000, true);
	if (input.cursor !== undefined) text(input.cursor);
	if (input.limit !== undefined) integer(input.limit, 1, 50);
}
