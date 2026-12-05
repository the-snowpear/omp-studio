import type { McpAuthChallengeState } from "./mcp-auth.js";
export interface PromptTemplateRow { id: string; name: string; description: string; source: string; version: string }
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
export type McpServerAvailability = "connected" | "connecting" | "inactive" | "disallowed" | "platform_skipped" | "error";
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
  available: boolean; startupTimeoutMs: number; ready: boolean; settled: boolean;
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
    toolInfo?: Array<{ name: string; mcpServerName: string; mcpToolName: string; description?: string; readOnlyHint?: boolean }>;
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
export const RUNTIME_CATALOG_OPERATION_KINDS = ["templates.list", "templates.get", "templates.prepare", "mcp.runtime.status", "mcp.runtime.list", "mcp.runtime.describe", "mcp.runtime.mount", "mcp.runtime.unmount", "mcp.runtime.restart"] as const;
export function isRuntimeCatalogOperationKind(kind: string): kind is RuntimeCatalogOperation["kind"] { return (RUNTIME_CATALOG_OPERATION_KINDS as readonly string[]).includes(kind); }
