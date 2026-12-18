import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { type } from "@oh-my-pi/omptype";
import { conversationStorePath } from "@oh-my-pi/pi-ai/providers/antigravity-cli/conversation-store";
import { AgyHost, type AgyTransport, type AgyTransportOptions } from "@oh-my-pi/pi-ai/providers/antigravity-cli/host";
import { StepWriter } from "@oh-my-pi/pi-ai/providers/antigravity-cli/step-writer";
import type { Message, Tool } from "@oh-my-pi/pi-ai/types";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { TempDir } from "@oh-my-pi/pi-utils";
import type { McpServer, SessionConfigOption } from "@oh-my-pi/pi-utils/acp";

const model = buildModel({
	api: "antigravity-acp",
	provider: "antigravity-cli",
	id: "gemini-3.8-flash",
	name: "Test",
	baseUrl: "",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	maxTokens: 8192,
	contextWindow: 200000,
	reasoning: false,
});
const tools: Tool[] = [{ name: "read", description: "Read a file", parameters: type({ path: "string" }) }];
const user = (content: string): Message => ({ role: "user", content, timestamp: 0 });
const configOptions: SessionConfigOption[] = [
	{
		id: "model",
		name: "Model",
		type: "select",
		currentValue: model.id,
		options: [{ value: model.id, name: model.name }],
	},
];

function captureBindings(options: AgyTransportOptions, beforeResponse: () => void) {
	const mcpServers: McpServer[] = [
		{
			type: "stdio",
			name: "ide-tools",
			command: "/managed/omp",
			args: ["__omp_worker_antigravity_mcp", crypto.randomUUID()],
			env: [],
		},
	];
	const bindings: Array<{ kind: "new" | "load"; sessionId: string; mcpServers: McpServer[] }> = [];
	const abort = new AbortController();
	const exited = Promise.withResolvers<number>();
	const transport: AgyTransport = {
		mcpServers,
		exited: exited.promise,
		close() {
			abort.abort();
			exited.resolve(0);
		},
		connection: {
			signal: abort.signal,
			initialize: async () => ({ protocolVersion: 1 }),
			newSession: async input => {
				const sessionId = crypto.randomUUID();
				bindings.push({ kind: "new", sessionId, mcpServers: input.mcpServers });
				return { sessionId, configOptions };
			},
			loadSession: async input => {
				bindings.push({ kind: "load", sessionId: input.sessionId, mcpServers: input.mcpServers });
				return { configOptions };
			},
			closeSession: async () => ({}),
			setSessionConfigOption: async () => ({ configOptions }),
			prompt: async ({ sessionId }) => {
				beforeResponse();
				options.onUpdate({
					sessionId,
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
				});
				return { stopReason: "end_turn" };
			},
			cancel: async () => {},
		},
	};
	return { transport, mcpServers, bindings };
}

async function step(host: AgyHost, geminiDir: string, messages: Message[], activeTools = tools) {
	const writer = new StepWriter(model, new AssistantMessageEventStream());
	await host.step(model, { messages, tools: activeTools }, { geminiDir }, writer);
	return writer.output;
}

it("passes each Antigravity transport's own MCP binding when creating and reloading a session", async () => {
	using dir = TempDir.createSync("studio-agy-reload-");
	const processes: ReturnType<typeof captureBindings>[] = [];
	const host = new AgyHost({
		startTransport: async input => {
			const process = captureBindings(input, () => {});
			processes.push(process);
			return process.transport;
		},
	});
	try {
		const first = user("First message");
		const response = await step(host, dir.path(), [first]);
		const sessionId = host.conversationId!;
		await step(host, dir.path(), [first, response, user("Continue")], []);
		const [previous, current] = processes;
		expect(previous.bindings).toEqual([{ kind: "new", sessionId, mcpServers: previous.mcpServers }]);
		expect(current.bindings).toEqual([{ kind: "load", sessionId, mcpServers: current.mcpServers }]);
		expect(current.mcpServers).not.toEqual(previous.mcpServers);
	} finally {
		await host.dispose();
	}
});

it("uses the live MCP binding when loading a fork of a completed Antigravity checkpoint", async () => {
	using dir = TempDir.createSync("studio-agy-fork-");
	const tables = ["steps", "gen_metadata", "executor_metadata", "parent_references"];
	let active: ReturnType<typeof captureBindings> | undefined;
	let db: Database | undefined;
	let beforeResponse: () => void = () => {};
	const host = new AgyHost({
		startTransport: async input => {
			active = captureBindings(input, () => beforeResponse());
			return active.transport;
		},
	});
	try {
		const input = user("Remember 41");
		// The native host hashes its persisted checkpoint as the response settles.
		beforeResponse = () => {
			const id = host.conversationId!;
			db = new Database(conversationStorePath(dir.path(), id), { create: true });
			for (const table of tables) {
				db.run(`CREATE TABLE ${table} (idx INTEGER PRIMARY KEY, body TEXT)`);
				db.run(`INSERT INTO ${table} VALUES (0, '41')`);
			}
			db.run("CREATE TABLE trajectory_meta (cascade_id TEXT, trajectory_id TEXT)");
			db.run("INSERT INTO trajectory_meta VALUES (?, ?)", [id, crypto.randomUUID()]);
		};
		await mkdir(dirname(conversationStorePath(dir.path(), crypto.randomUUID())), { recursive: true });
		const response = await step(host, dir.path(), [input]);
		const originalId = host.conversationId;
		const original = active!;
		beforeResponse = () => {
			for (const table of tables) db!.run(`INSERT INTO ${table} VALUES (1, '77')`);
		};
		await step(host, dir.path(), [input, response, user("Overwrite with 77")]);
		beforeResponse = () => {};
		await step(host, dir.path(), [input, response, user("What was the first number?")]);
		const forkId = host.conversationId!;
		expect(forkId).not.toBe(originalId);
		expect(active).toBe(original);
		expect(original.bindings.at(-1)).toEqual({ kind: "load", sessionId: forkId, mcpServers: original.mcpServers });
		using fork = new Database(conversationStorePath(dir.path(), forkId), { readonly: true });
		expect(fork.query("SELECT body FROM steps ORDER BY idx").all()).toEqual([{ body: "41" }]);
	} finally {
		db?.close();
		await host.dispose();
	}
});
