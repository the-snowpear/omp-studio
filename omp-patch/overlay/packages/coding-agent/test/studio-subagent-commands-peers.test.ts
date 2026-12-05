import { afterEach, describe, expect, test, mock } from "bun:test";
import { Settings } from "../src/config/settings";
import { cfgTaskCrossInstance, cfgTaskMaxEffortByModel, cfgTaskPeerMessaging } from "../src/task/settings";
import type { AgentRef } from "../src/registry/agent-registry";
import type { AgentSession } from "../src/session/agent-session";
import type { MeshPeer } from "../src/irc/mesh-protocol";
import { StudioAgentHubService } from "../src/studio/services/agent-hub-service";
import { SUBAGENT_SLASH_COMMAND_KINDS } from "../src/studio/generated/contracts/agents-jobs";
import { SUBAGENT_COMMANDS } from "../src/slash-commands/subagent-commands";

const services: StudioAgentHubService[] = [];
afterEach(() => {
	for (const service of services.splice(0)) service.dispose();
});

function session(id: string, settings = Settings.isolated(), memory?: boolean) {
	const prompt = mock(async () => true);
	const retry = mock(async () => true);
	const emit = mock(async (_event: unknown) => {});
	const sendCustomMessage = mock(async () => {});
	const value = {
		sessionId: id,
		settings,
		isStreaming: false,
		prompt,
		retry,
		sendCustomMessage,
		model: { provider: "test", id: "reasoner-pro" },
		extensionRunner: { emit },
		sessionManager: {
			getSessionId: () => id,
			getCwd: () => "C:\\Users\\secret\\projects\\console",
			getBranch: () => [{ type: "session_init", memory, agent: "worker", systemPrompt: "" }],
		},
	} as unknown as AgentSession;
	return { value, prompt, retry, emit, sendCustomMessage };
}

function fixture(peers: readonly MeshPeer[] = []) {
	const main = session("root");
	const child = session("child", Settings.isolated(), false);
	const sibling = session("sibling");
	const makeRef = (id: string, value: AgentSession, parentId?: string): AgentRef => ({
		id,
		generation: 1,
		kind: parentId ? "sub" : "main",
		displayName: id,
		...(parentId ? { parentId } : {}),
		status: "idle",
		session: value,
		sessionFile: `C:\\Users\\secret\\sessions\\${id}.jsonl`,
		createdAt: 1,
		lastActivity: 1,
	});
	const refs = new Map([
		["Main", makeRef("Main", main.value)],
		["Child", makeRef("Child", child.value, "Main")],
		["Sibling", makeRef("Sibling", sibling.value, "Main")],
	]);
	const hub = new StudioAgentHubService(
		{
			get: id => refs.get(id),
			list: () => [...refs.values()],
			onChange: () => () => {},
		},
		{ ensureLive: async () => {}, release: async () => true, has: () => true },
		{ unreadCount: () => 0 },
		{ spawn: async () => ({ agentId: "unused" }) },
		{ read: async () => ({ messages: [], eof: true }) },
		{ session: main.value, peers: () => peers },
	);
	services.push(hub);
	return { hub, main, child, sibling, refs };
}

const invoke = { agentId: "Child", expectedGeneration: 1, callerAgentId: "Main" };

describe("focused subagent commands and peer discovery", () => {
	test("retry schedules only the chosen child's native retry; report output stays outside model context", async () => {
		const { hub, main, child, sibling } = fixture();
		const result = await hub.invokeCommand({ ...invoke, command: "/retry" });
		expect(result).toMatchObject({ ok: true, command: "retry", agentInvoked: true, snapshot: { agentId: "Child" } });
		expect(child.retry).toHaveBeenCalledTimes(1);
		expect(child.sendCustomMessage).toHaveBeenCalledWith(
			expect.objectContaining({ display: true, excludeFromContext: true }),
		);
		expect(main.retry).not.toHaveBeenCalled();
		expect(sibling.retry).not.toHaveBeenCalled();
		expect(main.prompt).not.toHaveBeenCalled();
		expect(child.prompt).not.toHaveBeenCalled();
		Object.assign(child.value, { isStreaming: true });
		const busy = await hub.invokeCommand({ ...invoke, command: "retry" });
		expect(busy.ok).toBe(false);
		expect(busy.agentInvoked).toBe(false);
		expect(child.retry).toHaveBeenCalledTimes(1);
	});

	test("worker-homed commands use the chosen child's native command surface and return only its new output", async () => {
		const { hub, main, child, sibling } = fixture();
		const invokeOnWorker = mock(async (command: string, args: string) =>
			command === "session" && args === "info"
				? { command, status: "ran", output: "child info", agentInvoked: false }
				: { command, status: "unavailable" },
		);
		Object.assign(child.value, {
			instanceKey: "-1:child",
			invokeSubagentCommand: invokeOnWorker,
			activeToolExecutionUpdates: () => [],
		});
		const result = await hub.invokeCommand({ ...invoke, command: "session", args: "info" });
		expect(result).toMatchObject({ ok: true, command: "session", output: "child info", agentInvoked: false });
		expect(invokeOnWorker).toHaveBeenCalledWith("session", "info");
		expect(main.prompt).not.toHaveBeenCalled();
		expect(sibling.prompt).not.toHaveBeenCalled();
		expect((await hub.invokeCommand({ ...invoke, command: "usage", args: "reset" })).ok).toBe(false);
		expect(child.prompt).not.toHaveBeenCalled();
	});

	test("main-only commands, mutating argument forms, and UI-only commands never fall through to a model", async () => {
		const { hub, main, child } = fixture();
		for (const [command, args] of [
			["compact", ""],
			["usage", "reset"],
			["jobs", "kill 42"],
			["btw", "question"],
		]) {
			const result = await hub.invokeCommand({ ...invoke, command: command!, args: args! });
			expect(result.ok).toBe(false);
			expect(result.message).toBeDefined();
		}
		expect(child.prompt).not.toHaveBeenCalled();
		expect(main.prompt).not.toHaveBeenCalled();
		await expect(hub.invokeCommand({ ...invoke, expectedGeneration: 99, command: "retry" })).rejects.toMatchObject({
			code: "AGENT_GENERATION_CONFLICT",
		});
		await expect(hub.invokeCommand({ ...invoke, callerAgentId: "Sibling", command: "retry" })).rejects.toMatchObject({
			code: "NOT_OWNER",
		});
		expect(child.retry).not.toHaveBeenCalled();
	});

	test("peers carry basename-only labels and separate the current tree from external projects", () => {
		const peer: MeshPeer = {
			pid: 76543,
			project: "/home/private/projects/editor",
			cwd: "C:\\Users\\secret\\worktrees\\review",
			sessionFile: "/home/private/.omp/sessions/private.jsonl",
			sessionId: "foreign",
			title: "/home/private/secret-title",
			status: "idle",
			agents: [{ id: "Scout", status: "running", sessionFile: "/home/private/Scout.jsonl" }],
		};
		const { hub, main } = fixture([peer]);
		const result = hub.listPeers();
		expect(result.peers.find(row => row.id === "Child")).toMatchObject({ scope: "tree", projectLabel: "console" });
		expect(result.peers.find(row => row.id === "76543")).toMatchObject({
			scope: "external",
			projectLabel: "editor",
			workspaceLabel: "review",
		});
		expect(result.peers.find(row => row.id === "76543/Scout")).toMatchObject({ scope: "external" });
		const wire = JSON.stringify(result);
		for (const sensitive of ["private", "secret", "sessionFile", "cwd", "secret-title"])
			expect(wire).not.toContain(sensitive);
		cfgTaskCrossInstance.set(main.value.settings, false);
		expect(hub.listPeers().peers.map(row => row.scope)).toEqual(["tree", "tree", "tree"]);
	});

	test("definition memory=false and native longest-model effort ceiling remain explicit when peer messaging is off", () => {
		const { hub, child, main } = fixture();
		cfgTaskMaxEffortByModel.set(child.value.settings, { reasoner: "high", "reasoner-pro": "medium" });
		cfgTaskPeerMessaging.set(child.value.settings, false);
		cfgTaskPeerMessaging.set(main.value.settings, false);
		expect(hub.get("Child")).toMatchObject({
			memoryDisabled: true,
			effectiveMaxEffort: "medium",
			peerMessagingEnabled: false,
		});
		expect(hub.listPeers().peerMessagingEnabled).toBe(false);
		const advertised: string[] = [...SUBAGENT_SLASH_COMMAND_KINDS];
		expect(advertised.sort()).toEqual(Object.keys(SUBAGENT_COMMANDS).sort());
	});

	test("focus reports one active child, deduplicates repeated panes, and returns to the root once", async () => {
		const { hub, main, child } = fixture();
		await hub.notifyFocusedAgent(null);
		await hub.notifyFocusedAgent("Child");
		await hub.notifyFocusedAgent("Child");
		await hub.notifyFocusedAgent("Sibling");
		await hub.notifyFocusedAgent(null);
		expect(main.emit.mock.calls.map(args => args[0])).toEqual([
			{ type: "agent_view_changed", agentId: "Child", previousAgentId: undefined, sessionId: "child" },
			{ type: "agent_view_changed", agentId: "Sibling", previousAgentId: "Child", sessionId: "sibling" },
			{ type: "agent_view_changed", agentId: undefined, previousAgentId: "Sibling", sessionId: "root" },
		]);
		expect(child.emit).not.toHaveBeenCalled();
	});
});
