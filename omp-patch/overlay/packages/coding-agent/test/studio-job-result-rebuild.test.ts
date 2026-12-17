import { Type } from "@oh-my-pi/omptype/typebox";
import type { SessionId } from "../src/studio/generated/contracts/ids";
import { expect, test } from "bun:test";
import type { AgentEvent } from "@oh-my-pi/pi-agent-core";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { jobResultOf } from "@oh-my-pi/pi-coding-agent/session/transcript/tool-execution";
import { StudioSessionTranscriptService } from "../src/studio/services/session-transcript-service";
import { useSessionHarness, stubTool } from "./helpers/agent-session-9";

const h = useSessionHarness();

function invocation(label: string, toolCallId: string, jobId: string, executionId?: string) {
	const identity = { toolName: "bash", toolCallId, ...(executionId && { executionId }) };
	const frame = (state: string, text: string) => ({
		content: [{ type: "text" as const, text }],
		details: { async: { state, jobId, type: "bash" } },
	});
	const receipt = frame("running", "started " + label);
	const update = (state: string, text: string): AgentEvent => ({
		...identity,
		type: "tool_execution_update",
		args: {},
		partialResult: frame(state, text),
	});
	return {
		label,
		toolCallId,
		jobId,
		executionId,
		receipt: { ...identity, type: "tool_execution_end", result: receipt } satisfies AgentEvent,
		progress: update("running", "progress " + label),
		done: update("completed", "done " + label),
		append(manager: SessionManager) {
			const owner = manager.appendMessage({
				role: "assistant",
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				content: [
					{
						type: "toolCall",
						name: "bash",
						id: toolCallId,
						arguments: { command: "build " + label },
						...(executionId && { executionId }),
					},
				],
				timestamp: Date.now(),
				stopReason: "toolUse",
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			});
			manager.appendMessage({ role: "toolResult", ...identity, ...receipt, isError: false, timestamp: Date.now() });
			return owner;
		},
	};
}

function recorded(manager: SessionManager) {
	return manager.getEntries().flatMap(entry => {
		const data = jobResultOf(entry);
		return data ? [data] : [];
	});
}

for (const scenario of ["distinct", "A first", "B first", "serial", "serial with progress"]) {
	test("records exactly one native terminal frame per owner: " + scenario, () => {
		const { session, agent } = h.create({ settings: {}, agentId: "Main" });
		const a = invocation("A", "call", "job-a");
		const b = invocation("B", scenario === "distinct" ? "different" : "call", "job-b");
		const ownerA = a.append(session.sessionManager);
		const emit = (...events: AgentEvent[]) => events.forEach(event => agent.emitExternalEvent(event));
		emit(a.receipt);
		if (scenario.startsWith("serial")) emit(a.done);
		const ownerB = b.append(session.sessionManager);
		if (scenario === "serial with progress") emit(b.progress);
		emit(b.receipt);
		if (scenario === "B first") emit(b.done, a.done);
		else if (scenario.startsWith("serial")) emit(b.done);
		else emit(a.done, b.done);
		emit(a.done, b.done);
		const rows = recorded(session.sessionManager);
		expect(rows).toHaveLength(2);
		for (const [id, text] of [
			[ownerA, "done A"],
			[ownerB, "done B"],
		]) {
			expect(rows.find(row => row.messageId === id)?.result.content[0]?.text).toBe(text);
		}
	});
}

test("a terminal frame before receipt survives progress and never crosses a session switch", async () => {
	const { session, agent } = h.create({ settings: {}, agentId: "Main" });
	const a = invocation("A", "reuse", "job", "exec-a"),
		b = invocation("B", "reuse", "job", "exec-b");
	agent.emitExternalEvent(a.done);
	agent.emitExternalEvent(a.progress);
	agent.emitExternalEvent(a.receipt);
	agent.emitExternalEvent(a.receipt);
	agent.emitExternalEvent(a.done);
	expect(recorded(session.sessionManager)).toMatchObject([
		{ executionId: "exec-a", result: { content: [{ text: "done A" }] } },
	]);
	agent.emitExternalEvent(b.receipt);
	expect(await session.newSession()).toBe(true);
	agent.emitExternalEvent(b.done);
	expect(recorded(session.sessionManager)).toEqual([]);
});

for (const [name, calls] of [
	["same job", [invocation("A", "one", "job"), invocation("B", "two", "job")]],
	["same call", [invocation("A", "same", "one"), invocation("B", "same", "two")]],
	["both reused", [invocation("A", "same", "job", "dispatch-A"), invocation("B", "same", "job", "dispatch-B")]],
	["256 character id", [invocation("A", "x".repeat(256), "job")]],
	["257 character id", [invocation("A", "x".repeat(257), "job")]],
] as const) {
	test("cold reconstruction after real write, close and reopen: " + name, async () => {
		const dir = h.dir.path();
		let manager = SessionManager.create(dir, dir);
		await manager.ensureOnDisk();
		const path = manager.getSessionFile()!;
		const owners: string[] = [];
		for (const call of calls) {
			const { session, agent } = h.create({ sessionManager: manager, settings: {}, agentId: "Main" });
			owners.push(call.append(manager));
			agent.emitExternalEvent(call.receipt);
			agent.emitExternalEvent(call.done);
			await manager.flush();
			await session.dispose();
			manager = await SessionManager.open(path, dir);
		}
		try {
			const rows = recorded(manager);
			expect(rows.map(row => row.result.content[0]?.text)).toEqual(calls.map(call => "done " + call.label));
			const service = new StudioSessionTranscriptService(() => ({
				sessionManager: manager,
				runtimeEpoch: 9,
				sessionId: manager.getSessionId(),
			}));
			const page = service.read();
			for (const [index, call] of calls.entries()) {
				const item = page.items.find(item => item.itemId === owners[index]);
				const blocks = item?.kind === "message" ? item.content : [];
				const result = blocks.find(block => block.type === "toolResult");
				const projected = blocks.find(block => block.type === "toolCall");
				expect(projected?.toolCallId.length).toBeLessThanOrEqual(256);
				expect(result).toMatchObject({
					toolCallId: projected?.toolCallId,
					output: "done " + call.label,
					data: { async: { state: "completed", jobId: call.jobId } },
				});
				expect(
					service.readBlock({
						sessionId: manager.getSessionId() as SessionId,
						relocate: { itemId: owners[index]!, toolCallId: projected!.toolCallId, part: "output" },
					}).text,
				).toBe("done " + call.label);
			}
		} finally {
			await manager.close();
		}
	});
}

for (const mode of ["verbatim", "transform", "prepare", "in place"] as const) {
	test("execution boundary signs only unchanged arguments through native history: " + mode, async () => {
		const commands: string[] = [];
		const events: AgentEvent[] = [];
		const tool = {
			...stubTool("inspect", async (_id, args) => {
				commands.push((args as { command: string }).command);
				return { content: [{ type: "text", text: "ok" }] };
			}),
			parameters: Type.Object({ command: Type.String() }),
		};
		const { agent, session } = h.create({
			tools: [tool],
			mock: {
				responses: [
					{ content: [{ type: "toolCall", id: "t1", name: "inspect", arguments: { command: "public" } }] },
					{ content: ["Done"] },
				],
			},
			agent: {
				transformToolCallArguments: args => (mode === "transform" ? { command: "adjusted" } : args),
				prepareToolExecutionArguments: args => {
					if (mode === "prepare") return { command: "private value" };
					if (mode === "in place") args.command = "private value";
					return args;
				},
			},
		});
		agent.subscribe(event => {
			events.push(event);
		});
		await session.prompt("inspect");
		await session.settleInFlightMessagePersistence();
		const manager = session.sessionManager;
		const start = events.find(event => event.type === "tool_execution_start");
		expect(commands).toEqual([mode === "verbatim" ? "public" : mode === "transform" ? "adjusted" : "private value"]);
		expect(start?.executionId).toBeTruthy();
		expect(start?.argumentsVerbatim).toBe(mode === "verbatim" ? true : undefined);
		expect(JSON.stringify([events, manager.getEntries()])).not.toContain("private value");
		const service = new StudioSessionTranscriptService(() => ({
			sessionManager: manager,
			sessionId: manager.getSessionId(),
			runtimeEpoch: 1,
		}));
		const call = service
			.read()
			.items.flatMap(item => (item.kind === "message" ? item.content : []))
			.find(block => block.type === "toolCall");
		expect(call).toBeDefined();
		expect(call?.argumentsVerbatim).toBe(mode === "verbatim" ? true : undefined);
	});
}

test("ambiguous sibling jobs stay unknown, a late explicitly owned result can cross the branch", async () => {
	const manager = SessionManager.inMemory();
	const root = manager.appendMessage({ role: "user", content: "branch", timestamp: Date.now() });
	const service = new StudioSessionTranscriptService(() => ({
		sessionManager: manager,
		runtimeEpoch: 3,
		sessionId: manager.getSessionId(),
	}));
	const a = invocation("A", "reuse", "job"),
		b = invocation("B", "reuse", "job");
	try {
		const left = a.append(manager);
		const leaf = manager.getLeafId()!;
		manager.branch(root);
		const right = b.append(manager);
		const result = {
			toolCallId: "reuse",
			toolName: "bash",
			result: {
				content: [{ type: "text", text: "only A" }],
				details: { async: { jobId: "job", state: "completed" } },
			},
		};
		const check = (id: string, output: string, state: string) => {
			const items = service.read().items;
			expect(items.map(entry => entry.itemId)).toEqual([root, id]);
			const item = items[1];
			expect(item?.kind === "message" && item.content[1]).toMatchObject({ output, data: { async: { state } } });
		};
		manager.appendCustomEntry("job_result", result);
		check(right, "started B", "unknown");
		manager.appendCustomEntry("job_result", { ...result, messageId: left });
		check(right, "started B", "unknown");
		manager.branch(leaf);
		check(left, "only A", "completed");
	} finally {
		await manager.close();
	}
});
