import { describe, expect, test, spyOn } from "bun:test";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { useSessionHarness } from "./helpers/agent-session-8";
import type { StudioAgentSnapshot } from "../src/studio/services/agent-hub-service";
import { AgentRegistry, type AgentRef } from "../src/registry/agent-registry";
import type { AgentSession } from "../src/session/agent-session";
import { SessionManager } from "../src/session/session-manager";
import { StudioAgentModelService } from "../src/studio/services/agent-model-service";
import { ownedStudioSessions } from "../src/studio/services/owned-sessions";

describe("Agent Hub model selectors on a live child session", () => {
	const harness = useSessionHarness();
	const opus = getBundledModel("anthropic", "claude-opus-4-5")!;
	const selector = `anthropic/${opus.id}`;
	function fixture() {
		const { session: parent } = harness.create();
		const { session: child } = harness.create({ settings: { modelRoles: { smol: selector } } });
		const registry = new AgentRegistry();
		registry.register({ id: "Main", displayName: "Main", kind: "main", session: parent });
		registry.register({ id: "Child", displayName: "Child", kind: "sub", parentId: "Main", session: child });
		spyOn(AgentRegistry, "global").mockReturnValue(registry);
		const hub = { get: () => ({ generation: 5, canSwitchModel: true }) as StudioAgentSnapshot };
		const service = new StudioAgentModelService(parent);
		const select = (model: string) =>
			service.execute(
				{ kind: "agent.model.set", agentId: "Child", expectedGeneration: 5, sessionId: parent.sessionId, model },
				hub,
			);
		return { child, parent, select };
	}

	test("applies effort and speed to the selected agent only, including role aliases", async () => {
		const { child, parent, select } = fixture();
		spyOn(child.modelRegistry, "getAvailable").mockReturnValue([opus]);
		expect(await select(`${selector}:high:fast`)).toMatchObject({
			selectedModel: selector,
			effectiveThinking: "high",
		});
		expect(child.serviceTierByFamily).toEqual({ anthropic: "priority" });
		expect(parent.serviceTierByFamily).toEqual({});
		expect(await select("@smol:std:low")).toMatchObject({ selectedModel: selector, effectiveThinking: "low" });
		expect(child.serviceTierByFamily).toEqual({});
	});

	test("literal speed-shaped ids win, and unsupported or invalid suffixes never silently switch models", async () => {
		const { child, select } = fixture();
		const literal = { ...opus, id: `${opus.id}:fast` };
		spyOn(child.modelRegistry, "getAvailable").mockReturnValue([opus, literal]);
		expect(await select(`${selector}:fast`)).toMatchObject({ selectedModel: `${selector}:fast` });
		expect(child.serviceTierByFamily).toEqual({});
		await expect(select(`${selector}:high:ultrafast`)).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
			message: expect.stringContaining("ultrafast"),
		});
		await expect(select(`${selector}:invalid:fast`)).rejects.toThrow("invalid");
		expect(child.model?.id).toBe(literal.id);
		expect(child.serviceTierByFamily).toEqual({});
	});

	test("preserves upstream pins in the change receipt and live model", async () => {
		const { child, select } = fixture();
		const route = "openrouter/z-ai/glm-4.7@cerebras";
		const model = getBundledModel("openrouter", "z-ai/glm-4.7")!;
		harness.authStorage.keys.setRuntime("openrouter", "test-key");
		spyOn(child.modelRegistry, "getAvailable").mockReturnValue([model]);
		expect(await select(`${route}:high`)).toMatchObject({ selectedModel: route });
	});
});

test("agent model details use native routing and only inspect descendants of the current session", async () => {
	const manager = SessionManager.inMemory();
	manager.appendSessionInit({
		systemPrompt: [],
		task: "fixture",
		tools: [],
		retryFallback: { primary: "primary/model:high", chain: ["backup/model:medium"] },
	});
	const main = {
		sessionId: "parent",
		sessionManager: { getSessionId: () => "parent" },
		activeToolExecutionUpdates: () => [],
	} as unknown as AgentSession;
	const child = {
		sessionId: "child",
		activeToolExecutionUpdates: () => [],
		sessionManager: manager,
		model: getBundledModel("anthropic", "claude-sonnet-4-5")!,
		modelRegistry: { getAvailable: () => [getBundledModel("anthropic", "claude-sonnet-4-5")!] },
		servingModel: { selector: "backup/model:medium", modelIdentity: "backup/model", isFallback: true },
		configuredThinkingLevel: () => "auto",
		thinkingLevel: "medium",
	} as unknown as AgentSession;
	const refs = [
		{ id: "Main", session: main },
		{ id: "Child", parentId: "Main", session: child },
		{ id: "Other", session: { sessionId: "other", sessionManager: { getSessionId: () => "other" } } },
		{ id: "Foreign", parentId: "Other", session: child },
	] as unknown as AgentRef[];
	const registry = AgentRegistry.global();
	const list = spyOn(registry, "list").mockReturnValue(refs);
	const get = spyOn(registry, "get").mockImplementation(id => refs.find(ref => ref.id === id));
	try {
		const service = new StudioAgentModelService(main);
		const request = {
			kind: "agent.model.set",
			agentId: "Child",
			sessionId: "parent",
			expectedGeneration: 4,
			model: "primary/model:high",
		} as const;
		const changes: unknown[] = [];
		child.applyAgentModelChange = async change => {
			changes.push(change);
			return { model: "primary/model", effort: undefined };
		};
		const hub = {
			get: () =>
				({
					generation: 5,
					canSwitchModel: true,
				}) as StudioAgentSnapshot,
		};
		await expect(service.execute(request, hub)).rejects.toMatchObject({ code: "AGENT_GENERATION_CONFLICT" });
		expect(changes).toEqual([]);
		await service.execute({ ...request, expectedGeneration: 5 }, hub);
		expect(changes).toEqual([{ kind: "studio", patterns: [request.model] }]);
		const result = await service.execute({ kind: "agent.model.inspect", sessionId: "parent", agentId: "Child" });
		expect(result).toMatchObject({
			source: "live",
			configuredThinking: "auto",
			effectiveThinking: "medium",
			servingModel: "backup/model",
			usingFallback: true,
			candidates: ["primary/model:high", "backup/model:medium"],
		});
		expect(ownedStudioSessions(main).map(session => session.sessionId)).toEqual(["parent", "child"]);
		await expect(
			service.execute({ kind: "agent.model.inspect", sessionId: "parent", agentId: "Foreign" }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		await expect(
			service.execute({ kind: "agent.model.inspect", sessionId: "other", agentId: "Child" }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	} finally {
		get.mockRestore();
		list.mockRestore();
		await manager.close();
	}
});

test("parked agents expose saved configuration and reject results after registry ownership changes", async () => {
	const main = {
		sessionId: "parent",
		sessionManager: { getSessionId: () => "parent" },
		activeToolExecutionUpdates: () => [],
	} as unknown as AgentSession;
	const parked = { id: "Parked", parentId: "Main", sessionFile: "/saved.jsonl" } as AgentRef;
	const refs = [{ id: "Main", session: main } as unknown as AgentRef, parked];
	const registry = AgentRegistry.global();
	const list = spyOn(registry, "list").mockReturnValue(refs);
	const get = spyOn(registry, "get").mockImplementation(id => refs.find(ref => ref.id === id));
	const peek = spyOn(SessionManager, "peekRestoreModels").mockResolvedValue({
		sessionId: "saved",
		selectors: ["saved/model"],
		thinking: "high",
	});
	const init = spyOn(SessionManager, "peekSessionInit").mockResolvedValue(null);
	try {
		const service = new StudioAgentModelService(main);
		expect(await service.execute({ kind: "agent.model.inspect", sessionId: "parent", agentId: "Parked" })).toEqual({
			agentId: "Parked",
			source: "saved",
			selectedModel: "saved/model",
			configuredThinking: "high",
		});
		const pending = Promise.withResolvers<{ sessionId: string; selectors: string[]; thinking?: string }>();
		peek.mockImplementationOnce(() => pending.promise);
		const reading = service.execute({ kind: "agent.model.inspect", sessionId: "parent", agentId: "Parked" });
		parked.parentId = "Unrelated";
		pending.resolve({ sessionId: "saved", selectors: ["foreign/model"] });
		await expect(reading).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		parked.parentId = "Parked";
		await expect(
			service.execute({ kind: "agent.model.inspect", sessionId: "parent", agentId: "Parked" }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	} finally {
		init.mockRestore();
		peek.mockRestore();
		get.mockRestore();
		list.mockRestore();
	}
});
