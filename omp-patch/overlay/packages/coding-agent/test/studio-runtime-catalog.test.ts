import * as path from "node:path";
import "../src/discovery";
import { MCPManager } from "../src/mcp/manager";
import { useMcpConfigFixture } from "./helpers/Ucodingagen29";
import { FakeHost } from "./mcp-host/link-fake-host";
import { beforeEach } from "bun:test";
import { resetSettingsForTest } from "../src/config/settings";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { expect, it } from "bun:test";
import type { AgentSession } from "../src/session/agent-session";
import { StudioRuntimeCatalogService } from "../src/studio/services/runtime-catalog-service";
import type { PromptTemplateRow, McpRuntimeStatus } from "../src/studio/runtime-catalog-protocol";

it("expands the selected loaded template without invoking prompt, and fences changed versions", async () => {
	const templates = [
		{ name: "review", description: "Global", source: "(user)", content: "Global $1" },
		{ name: "review", description: "Project", source: "(project)", content: "Project $1 / $2 / {{arguments}}" },
	];
	const session = {
		sessionId: "s",
		sessionManager: { getCwd: () => "." },
		promptTemplates: templates,
		prompt: () => {
			throw new Error("Must never execute a prompt");
		},
	};
	const service = new StudioRuntimeCatalogService(session as unknown as AgentSession);
	const result = (await service.execute({ kind: "templates.list", sessionId: "s" })) as {
		templates: PromptTemplateRow[];
	};
	const project = result.templates.find(row => row.source === "(project)")!;
	const prepared = (await service.execute({
		kind: "templates.prepare",
		sessionId: "s",
		id: project.id,
		version: project.version,
		arguments: '"two words" third',
	})) as { text: string };
	expect(prepared.text).toBe("Project two words / third / two words third");
	templates[1]!.content = "Updated template";
	const stale = await service
		.execute({ kind: "templates.prepare", sessionId: "s", id: project.id, version: project.version, arguments: "x" })
		.catch(error => error);
	expect(stale).toMatchObject({ code: "COMMAND_BLOCKED" });
	session.sessionId = "new";
	expect(await service.execute({ kind: "templates.list", sessionId: "s" }).catch(error => error)).toMatchObject({
		code: "COMMAND_BLOCKED",
	});
});
it("reports native startup readiness without connecting, probing or exposing credentials", async () => {
	const waits: number[] = [];
	const connections = { ready: { tools: [{ name: "tool" }], config: { token: "must-not-leak" } } };
	const manager = {
		listServers: () => [],
		waitForStartup: async (timeout: number) => {
			waits.push(timeout);
			return { connected: ["ready"], pending: ["slow"], failed: [{ name: "failed", error: "token=must-not-leak" }] };
		},
		getAllServerNames: () => ["ready", "slow", "failed"],
		getConnection: (name: keyof typeof connections) => connections[name],
		getServerConfig: (name: string) =>
			name === "ready"
				? { command: "node", env: { SECRET: "must-not-leak" } }
				: { type: "http", url: "https://example.com?token=must-not-leak" },
		getSource: () => ({ providerName: "OMP", level: "project", path: "/private/config/mcp.json" }),
		getConnectionStatus: (name: string) =>
			name === "slow" ? "connecting" : name === "ready" ? "connected" : "disconnected",
	};
	const session = {
		sessionId: "s",
		sessionManager: { getCwd: () => "." },
		settings: Settings.isolated({ "mcp.startupTimeoutMs": 250 }),
		studioToolSession: { mcpManager: manager },
		mcpEvalNamespaceForServer: (name: string) => (name === "ready" ? name : undefined),
		getAllToolInfos: () => [
			{
				name: "tool",
				description: "Read a workspace file",
				mcpServerName: "ready",
				mcpToolName: "tool",
				mcpReadOnlyHint: true,
			},
		],
	};
	const service = new StudioRuntimeCatalogService(
		session as unknown as AgentSession,
		manager as unknown as MCPManager,
	);
	const result = (await service.execute({ kind: "mcp.runtime.status", sessionId: "s" })) as McpRuntimeStatus;
	expect(waits).toEqual([1]);
	expect(result.ready).toBe(false);
	expect(result.settled).toBe(false);
	expect(result.servers.find(row => row.name === "ready")).toMatchObject({
		name: "ready",
		evalNamespaceUri: "help://eval/ready",
		state: "ready",
		tools: 1,
		transport: "stdio",
		source: { providerName: "OMP", level: "project" },
		toolInfo: [
			{
				name: "tool",
				description: "Read a workspace file",
				mcpServerName: "ready",
				mcpToolName: "tool",
				readOnlyHint: true,
			},
		],
	});
	expect(result.servers.find(row => row.name === "failed")).toMatchObject({
		state: "failed",
		transport: "http",
		error: "token=[redacted]",
	});
	expect(JSON.stringify(result)).not.toContain("must-not-leak");
	expect(JSON.stringify(result)).not.toContain("/private/config");
});

const dirs = useMcpConfigFixture();
it("projects allow-list and platform skips and operates dynamic mounts through the native manager", async () => {
	const host = new FakeHost();
	host.answer = (request, tunnel) => {
		if (request.id === undefined) return;
		if (request.method === "subscriptions/listen") tunnel.acknowledge(request);
		else if (request.method === "server/discover") {
			tunnel.push({ id: request.id, result: { resultType: "complete", capabilities: { tools: {} } } });
		} else if (request.method === "tools/list") {
			tunnel.push({ id: request.id, result: { tools: [{ name: "ping", inputSchema: { type: "object" } }] } });
		}
	};
	const config = { type: "http", url: "https://server.example.test/mcp" } as const;
	const file = path.join(dirs.project, ".omp", "mcp.json");
	const saved = JSON.stringify({
		mcpServers: {
			other: config,
			platform: { ...config, platforms: [process.platform === "win32" ? "linux" : "win32"] },
		},
	});
	await Bun.write(file, saved, { createPath: true });
	const manager = new MCPManager(dirs.project, undefined, undefined, host);
	try {
		const allowed = ["platform"];
		await manager.discoverAndConnect({ allowedServers: allowed });
		const sessionId = "mcp-status";
		const service = new StudioRuntimeCatalogService(
			{
				sessionId,
				sessionManager: { getCwd: () => dirs.project },
				settings: Settings.isolated({ "mcp.allowedServers": allowed }),
				getAllToolInfos: () => [],
				mcpEvalNamespaceForServer: () => undefined,
			} as unknown as AgentSession,
			manager,
		);
		const status = async () => (await service.execute({ kind: "mcp.runtime.status", sessionId })) as McpRuntimeStatus;
		expect((await status()).servers).toMatchObject([
			{ name: "other", scope: "configured", availability: "disallowed" },
			{ name: "platform", scope: "configured", availability: "platform_skipped" },
		]);
		const name = "temporary";
		await expect(service.execute({ kind: "mcp.runtime.mount", sessionId, name, config })).resolves.toMatchObject({
			server: { name, scope: "dynamic", status: "connected" },
		});
		expect((await status()).servers.find(row => row.name === name)).toMatchObject({
			scope: "dynamic",
			availability: "connected",
		});
		await expect(service.execute({ kind: "mcp.runtime.describe", sessionId, name })).resolves.toMatchObject({
			server: { name, tools: [expect.any(String)] },
		});
		const beforeRestart = host.tunnel.sent.filter(message => message.method === "tools/list").length;
		await expect(service.execute({ kind: "mcp.runtime.restart", sessionId, name })).resolves.toMatchObject({
			server: { name, status: "connected" },
		});
		expect(host.tunnel.sent.filter(message => message.method === "tools/list")).toHaveLength(beforeRestart + 1);
		await expect(service.execute({ kind: "mcp.runtime.unmount", sessionId, name })).resolves.toEqual({
			name,
			unmounted: true,
		});
		await expect(service.execute({ kind: "mcp.runtime.list", sessionId })).resolves.toMatchObject({ servers: [] });
		expect((await status()).servers.some(row => row.name === name)).toBe(false);
		expect(await Bun.file(file).text()).toBe(saved);
	} finally {
		await manager.disconnectAll();
	}
});

beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
});
