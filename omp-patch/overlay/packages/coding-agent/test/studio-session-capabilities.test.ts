import { expect, test } from "bun:test";
import type { AgentSession } from "../src/session/agent-session";
import { StudioComposerMentions, readSessionCapabilities } from "../src/studio/services/composer-mentions-service";
import { promptCacheStatus } from "../src/session/prompt-cache-status";
import { promptCacheTtlMs } from "../src/session/cache-warmer";
import { buildModel } from "@oh-my-pi/pi-catalog/build";

test("legacy MCP lookup offers native capability mentions scoped to the target session", async () => {
	const manager = {
		getConnectedServers: () => ["workspace", "other"],
		getServerResources: (name: string) => ({ resources: [{ name, uri: `file:///${name}` }], templates: [] }),
		listServers: () => [
			{ name: "workspace", status: "connected" },
			{ name: "other", status: "connected" },
		],
	};
	const session = {
		sessionId: "s",
		sessionManager: { getCwd: () => process.cwd() },
		getEvalPreludes: () => [{ name: "browser" }],
		studioToolSession: { mcpManager: manager, mcpServers: ["workspace"] },
	} as unknown as AgentSession;
	const mentions = new StudioComposerMentions(session);
	try {
		const { items } = await mentions.read("mcp:", "mcp");
		expect(items.find(row => row.insertText === "help://eval/browser")).toMatchObject({
			category: "int",
			deprecatedPrefix: "@mcp:",
			canonicalPrefix: "@int:",
			capabilityActivation: { kind: "browser" },
		});
		expect(items.find(row => row.insertText === "help://eval/computer")?.capabilityActivation).toEqual({
			kind: "computer",
		});
		expect(items.find(row => row.insertText === "mcp://file:///workspace")?.capabilityActivation).toEqual({
			kind: "integration",
			name: "workspace",
		});
		expect(items.some(row => row.insertText.includes("other"))).toBe(false);
		expect(readSessionCapabilities(session)).toEqual({
			browser: { active: true },
			computer: { active: false },
			integrations: [{ name: "workspace", status: "connected" }],
		});
	} finally {
		mentions.dispose();
	}
});

test("an undeclared cache TTL falls back to five minutes and keepalive reflects a current renewal", () => {
	const model = buildModel({
		api: "anthropic-messages",
		provider: "anthropic",
		id: "test",
		name: "Test",
		baseUrl: "https://example.test",
		input: ["text"],
		reasoning: false,
		contextWindow: 8192,
		maxTokens: 1024,
		cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
	});
	const entry = {
		model,
		touchedAt: 1000,
		ttlMs: promptCacheTtlMs(model, "short"),
		tier: "short" as const,
		promptTokens: 123,
		inferred: false,
		refreshMissed: false,
	};
	expect(entry.ttlMs).toBe(300000);
	expect(promptCacheStatus(entry, { nowMs: 301001, nextTokens: 123 }).state).toBe("cold");
	expect(promptCacheStatus({ ...entry, keptAliveUntil: 600000 }, { nowMs: 301001, nextTokens: 123 })).toMatchObject({
		state: "warm",
		keepaliveActive: true,
		expiresAt: 600000,
	});
	expect(
		promptCacheStatus({ ...entry, keptAliveUntil: 90000 }, { nowMs: 91000, nextTokens: 123 }).keepaliveActive,
	).toBeUndefined();
});
