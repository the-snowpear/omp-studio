import { afterEach, expect, test, vi } from "bun:test";
import * as fs from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Context, FetchImpl, Model, ModelSpec } from "@oh-my-pi/pi-ai";
import { streamAnthropic } from "@oh-my-pi/pi-ai/providers/anthropic";
import { streamBedrock } from "@oh-my-pi/pi-ai/providers/amazon-bedrock";
import { stream } from "@oh-my-pi/pi-ai/stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { parseArgs } from "../src/cli/args";
import { Settings } from "../src/config/settings";
import { createSessionManager } from "../src/main";
import { DEFAULT_CHAT_SYSTEM_PROMPT, type StudioChatSystemPromptConfig } from "../src/session/session-entries";
import { SessionManager } from "../src/session/session-manager";
import { StudioStateProjector } from "../src/studio/state-projector";
import { StudioComposerMentions } from "../src/studio/services/composer-mentions-service";
import { StudioCommandManifestService } from "../src/studio/services/command-manifest-service";
import { StudioForkService } from "../src/studio/services/fork-service";
import { createStudioSessionRecreator, runStudioHostMode } from "../src/studio/studio-host-mode";
import { captureFetchBodies, LeanSessionKit } from "./helpers/sdk-lean-session";
import { withEnv } from "./helpers/Ucodingagen4";

afterEach(() => vi.restoreAllMocks());

const modelSpec = {
	id: "chat-verification",
	name: "Chat verification",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "https://chat-verification.invalid/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 4096,
} satisfies ModelSpec<"openai-completions">;
const model = buildModel(modelSpec);

const wireModes: readonly [StudioChatSystemPromptConfig, readonly string[]][] = [
	[{ mode: "default" }, [DEFAULT_CHAT_SYSTEM_PROMPT]],
	[{ mode: "custom", text: "Respond in numbered steps.\n准确回答。" }, ["Respond in numbered steps.\n准确回答。"]],
	[{ mode: "none" }, []],
];

test.each(wireModes)("isolates the Chat provider prompt with %o", async (chat, expectedSystem) => {
	await using kit = new LeanSessionKit("studio-chat-prompt-", { keys: ["openai"] });
	const cwd = resolve(kit.dir.join("managed"));
	await mkdir(cwd);
	await writeFile(resolve(cwd, "AGENTS.md"), "PROJECT_INSTRUCTIONS_SHOULD_STAY_LOCAL");
	await writeFile(kit.dir.join("attachment.txt"), "The attachment says lavender.\n".repeat(3100));
	const session = await kit.start({
		cwd,
		model,
		sessionManager: SessionManager.inMemory(cwd, undefined, { studioChatSystemPrompt: chat }),
		settings: Settings.isolated({ "plan.defaultOnStartup": true }),
		customSystemPrompt: "CODING_SYSTEM_OVERRIDE",
		appendSystemPrompt: "CODING_SYSTEM_APPEND",
		skills: undefined,
		rules: undefined,
		contextFiles: undefined,
		disableExtensionDiscovery: false,
		enableMCP: true,
		enableLsp: true,
	});
	expect(session.agent.state.systemPrompt).toEqual([...expectedSystem]);
	expect(session.getEnabledToolNames()).toEqual([]);
	expect(session.skills).toEqual([]);

	const bodies = captureFetchBodies(undefined, { url: model.baseUrl });
	await session.prompt('What does @"' + resolve(kit.dir.join("attachment.txt")).replaceAll("\\", "/") + '" say?');
	const body = JSON.parse(bodies[0]!);
	expect(Object.hasOwn(body, "tools")).toBe(false);
	expect(
		body.messages
			.filter((message: { role: string }) => message.role === "system")
			.map((message: { content: string }) => message.content),
	).toEqual([...expectedSystem]);
	const wire = JSON.stringify(body);
	expect(wire).toContain("The attachment says lavender.");
	expect(wire).toContain("The attachment was truncated.");
	expect(wire).not.toContain("Use :3001-");
	expect(wire).not.toMatch(/\b\d+:[a-z0-9]{2}\|/i);
	expect(wire).not.toContain("<current_date>");
	expect(wire).not.toContain("CODING_SYSTEM_");
	expect(wire).not.toContain("PROJECT_INSTRUCTIONS_SHOULD_STAY_LOCAL");
	expect(wire.replaceAll("\\\\", "/")).not.toContain(cwd.replaceAll("\\", "/"));

	const side = await session.runEphemeralTurn({ promptText: "A short related question." });
	expect(side.replyText).toBe("ok");
	expect(bodies.at(-1)).toContain("This is a side question about the conversation.");
	expect(bodies.at(-1)).not.toContain("Tool catalog attached");
});

test("completes and sends absolute and home file references while keeping relative references as text", async () => {
	await using kit = new LeanSessionKit("studio-chat-mentions-", { keys: ["openai"] });
	const cwd = resolve(kit.dir.join("managed"));
	await mkdir(cwd);
	const file = resolve(kit.dir.join("report.txt"));
	await writeFile(file, "Absolute attachment content");
	const home = resolve(kit.dir.join("test home"));
	await mkdir(home);
	await writeFile(resolve(home, "notes.txt"), "Home attachment content");
	await writeFile(resolve(cwd, "hidden-workspace.txt"), "Workspace content");
	await writeFile(kit.dir.join("private-neighbor.txt"), "Outside the managed work directory.");
	const session = await kit.start({
		cwd,
		model,
		sessionManager: SessionManager.inMemory(cwd, undefined, { studioChatSystemPrompt: { mode: "default" } }),
	});
	const absolutePath = file.replaceAll("\\", "/");
	const bodies = captureFetchBodies(undefined, { url: model.baseUrl });
	await withEnv({ [process.platform === "win32" ? "USERPROFILE" : "HOME"]: home }, async () => {
		const mentions = new StudioComposerMentions(session);
		expect((await mentions.read("hidden", "files")).items).toEqual([]);
		expect((await mentions.read("../", "files")).items).toEqual([]);
		expect((await mentions.read("main", "vcs")).items).toEqual([]);
		expect((await mentions.read(absolutePath, "files")).items).toEqual(
			expect.arrayContaining([expect.objectContaining({ category: "files", label: "report.txt" })]),
		);
		expect((await mentions.read("~/not")).items).toEqual(
			expect.arrayContaining([expect.objectContaining({ category: "files", label: "notes.txt" })]),
		);
		mentions.dispose();
		await session.prompt(
			`Discuss @"${absolutePath}" and @~/notes.txt. Leave @hidden-workspace.txt @./ @../ as text.`,
		);
	});
	const wire = bodies[0]!;
	expect(wire).toContain("Absolute attachment content");
	expect(wire).toContain("Home attachment content");
	expect(wire).toContain("@./ @../");
	expect(wire).not.toContain("Workspace content");
	expect(wire).not.toContain("private-neighbor.txt");
	expect(wire.replaceAll("\\\\", "/")).not.toContain(cwd.replaceAll("\\", "/"));
});

test("keeps file slash commands out of Chat during launch and refresh", async () => {
	await using kit = new LeanSessionKit("studio-chat-slash-", { keys: ["openai"] });
	const session = await kit.start({
		model,
		sessionManager: SessionManager.inMemory(kit.dir.path(), undefined, { studioChatSystemPrompt: { mode: "none" } }),
		slashCommands: undefined,
	});
	expect(session.slashCommands).toEqual([]);
	await session.refreshSkillsAndCommands();
	const manifest = new StudioCommandManifestService(session);
	expect((await manifest.refresh()).commands.some(command => command.source === "file-command")).toBe(false);
	expect(session.slashCommands).toEqual([]);
	await expect(manifest.invoke("file-command.init", "")).rejects.toMatchObject({ code: "COMMAND_UNKNOWN" });
	const bodies = captureFetchBodies(undefined, { url: model.baseUrl });
	await session.prompt("/init");
	expect(JSON.parse(bodies[0]!).messages).toEqual([{ role: "user", content: [{ type: "text", text: "/init" }] }]);
});

test("blocks transports requiring native tools before a Chat provider request", async () => {
	await using kit = new LeanSessionKit("studio-chat-native-tools-", { keys: ["cursor"] });
	const toolModel = buildModel({ ...modelSpec, api: "cursor-agent", provider: "cursor" });
	const session = await kit.start({
		model: toolModel,
		sessionManager: SessionManager.inMemory(kit.dir.path(), undefined, { studioChatSystemPrompt: { mode: "none" } }),
	});
	const bodies = captureFetchBodies();
	await session.prompt("Hello");
	expect(bodies).toEqual([]);
	expect(session.messages.findLast(message => message.role === "assistant")).toMatchObject({
		stopReason: "error",
		errorMessage: expect.stringContaining("This model requires tools."),
	});
});

test("removes the handoff file after an unreadable or invalid Chat prompt", async () => {
	await using kit = new LeanSessionKit("studio-chat-prompt-cleanup-");
	const cwd = kit.dir.path();
	const file = kit.dir.join("chat-prompt.txt");
	const flags = ["--mode", "studio-host", "--studio-chat", "--studio-chat-system-prompt-file", file];
	await writeFile(file, "Prompt in a disposable file.");
	await expect(
		createSessionManager(parseArgs([...flags, "--studio-chat-system-prompt-mode", "none"]), cwd),
	).rejects.toThrow(/Invalid Chat system prompt|纯对话系统提示词配置无效/);
	expect(await Bun.file(file).exists()).toBe(false);

	await writeFile(file, "Prompt that cannot be read.");
	vi.spyOn(fs.promises, "readFile").mockRejectedValueOnce(new Error("Temporary read failure"));
	await expect(
		createSessionManager(parseArgs([...flags, "--studio-chat-system-prompt-mode", "custom"]), cwd),
	).rejects.toThrow(/Chat system prompt could not be read|无法读取纯对话系统提示词/);
	expect(await Bun.file(file).exists()).toBe(false);
});

test("starts Chat after a transient failure to delete a read prompt file", async () => {
	await using kit = new LeanSessionKit("studio-chat-prompt-unlink-");
	const file = kit.dir.join("chat-prompt.txt");
	const text = "Prompt that can be read.";
	await writeFile(file, text);
	vi.spyOn(fs.promises, "unlink").mockRejectedValueOnce(new Error("Temporary sharing violation"));
	const manager = await createSessionManager(
		parseArgs([
			"--mode",
			"studio-host",
			"--studio-chat",
			"--no-session",
			"--studio-chat-system-prompt-mode",
			"custom",
			"--studio-chat-system-prompt-file",
			file,
		]),
		kit.dir.path(),
	);
	expect(manager?.getHeader()?.studioChatSystemPrompt).toEqual({ mode: "custom", text });
	await manager?.close();
});

test("restores the persisted Chat prompt after launch and idle recreation", async () => {
	await using kit = new LeanSessionKit("studio-chat-resume-", { keys: ["openai"] });
	const cwd = resolve(kit.dir.path());
	vi.spyOn(kit.modelRegistry, "refreshInBackground").mockImplementation(() => {});
	const sessionsDir = SessionManager.getDefaultSessionDir(cwd, cwd);
	const text = "Use concise answers.\n可以用中文回答。";
	const file = kit.dir.join("chat-prompt.txt");
	await writeFile(file, text);
	const args = ["--mode", "studio-host", "--studio-chat", "--session-dir", sessionsDir];
	const manager = (await createSessionManager(
		parseArgs([...args, "--studio-chat-system-prompt-mode", "custom", "--studio-chat-system-prompt-file", file]),
		cwd,
	))!;
	expect(await Bun.file(file).exists()).toBe(false);
	const original = await kit.create({ sessionManager: manager, model });
	const id = manager.getSessionId();
	const saved = manager.getSessionFile()!;
	await manager.ensureOnDisk();
	await original.session.dispose();

	const resumed = (await createSessionManager(parseArgs([...args, "--session-id", id]), cwd))!;
	expect(resumed.getHeader()?.studioChatSystemPrompt).toEqual({ mode: "custom", text });
	await resumed.close();
	const { recreateSession } = createStudioSessionRecreator({
		createSession: options => kit.create(options),
		prepareModels: async () => {},
		onModelDiscovery: () => {},
		sessionOptions: { model, settings: Settings.isolated({ "plan.defaultOnStartup": true }) },
		setToolUIContext: original.setToolUIContext,
	});
	const revived = await recreateSession(saved);
	expect(revived.sessionId).toBe(id);
	expect(revived.agent.state.systemPrompt).toEqual([text]);
	expect(revived.getEnabledToolNames()).toEqual([]);

	await runStudioHostMode(
		revived,
		{ runtimeEpoch: 1 },
		async runtime => {
			const projector = new StudioStateProjector(runtime);
			try {
				expect(projector.snapshot()).toMatchObject({
					sessionKind: "chat",
					chatSystemPrompt: { mode: "custom", text },
				});
				expect(runtime.services.modes.state().plan).toBeUndefined();
				await expect(runtime.services.modes.enterPlan()).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
				await expect(runtime.services.modes.createGoal("check")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
				await expect(runtime.services.modes.enterVibe()).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			} finally {
				projector.dispose();
			}
		},
		{ freshSession: true, createBridge: () => ({ start: async () => {}, stop: async () => {} }) },
	);
});

test("forks a Chat branch into a project while keeping the source and same-kind fork intact", async () => {
	await using kit = new LeanSessionKit("studio-chat-fork-", { keys: ["openai"] });
	const chatCwd = kit.dir.join("managed");
	const projectCwd = kit.dir.join("project");
	await mkdir(chatCwd);
	await mkdir(projectCwd);
	const dir = SessionManager.getDefaultSessionDir(chatCwd, kit.dir.path());
	const projectDir = SessionManager.getDefaultSessionDir(projectCwd, kit.dir.path());
	const chat = { mode: "custom", text: "Speak clearly." } as const;
	const manager = SessionManager.create(chatCwd, dir, undefined, { studioChatSystemPrompt: chat });
	const source = await kit.start({ cwd: chatCwd, sessionManager: manager, model });
	const requests = captureFetchBodies(undefined, { url: model.baseUrl });
	await source.prompt("Keep this answer when moving into my project.");
	expect(requests.length).toBeGreaterThan(0);
	await manager.flush();
	const thumbnail = "thumbnail.png";
	await mkdir(manager.getArtifactsDir()!, { recursive: true });
	await writeFile(manager.getArtifactsDir() + "/" + thumbnail, "test attachment bytes");
	const service = new StudioForkService(source);
	const sameKind = await service.fork();
	const newAgent = await service.fork({ studioTargetCwd: projectCwd });

	async function openFork(folder: string, id: string) {
		const name = (await readdir(folder)).find(file => file.endsWith(id + ".jsonl"))!;
		return await SessionManager.open(folder + "/" + name, undefined, undefined, { suppressBreadcrumb: true });
	}

	const chatClone = await openFork(dir, sameKind.newSessionId);
	try {
		expect(chatClone.getHeader()?.studioSessionKind).toBe("chat");
		expect(chatClone.getHeader()?.studioChatSystemPrompt).toEqual(chat);
	} finally {
		await chatClone.close();
	}

	const destination = await openFork(projectDir, newAgent.newSessionId);
	const agent = await kit.start({ cwd: projectCwd, sessionManager: destination, model, toolNames: ["read"] });
	expect(destination.getCwd()).toBe(projectCwd);
	expect(destination.getHeader()?.studioChatSystemPrompt).toBeUndefined();
	expect(destination.getHeader()?.providerPromptCacheKey).toBeUndefined();
	expect(destination.getHeader()?.studioSessionKind).toBeUndefined();
	expect(destination.getBranch()).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ type: "message", message: expect.objectContaining({ role: "user" }) }),
			expect.objectContaining({ type: "message", message: expect.objectContaining({ role: "assistant" }) }),
		]),
	);
	expect(await Bun.file(destination.getArtifactsDir() + "/" + thumbnail).text()).toBe("test attachment bytes");
	expect(agent.getEnabledToolNames()).toContain("read");
	expect(source.sessionId).toBe(newAgent.sourceSessionId);
	expect(source.agent.state.systemPrompt).toEqual([chat.text]);
	expect(source.getEnabledToolNames()).toEqual([]);
});

const providers = [
	{ api: "openai-completions", provider: "openai", baseUrl: "https://api.openai.com/v1" },
	{ api: "openai-responses", provider: "openai", baseUrl: "https://api.openai.com/v1" },
	{ api: "anthropic-messages", provider: "anthropic", baseUrl: "https://api.anthropic.com" },
	{ api: "google-generative-ai", provider: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
	{
		api: "bedrock-converse-stream",
		provider: "amazon-bedrock",
		baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
	},
] as const;

test.each(providers)("omits zero-tool schemas from HTTP requests for $api", async variant => {
	const requestModel = buildModel({ ...modelSpec, ...variant });
	const context: Context = {
		messages: [{ role: "user", content: "Hello", timestamp: 0 }],
		systemPrompt: [DEFAULT_CHAT_SYSTEM_PROMPT],
		tools: [],
	};
	const bodies: Record<string, unknown>[] = [];
	const fetch: FetchImpl = async (input, init) => {
		const body = init?.body ?? (input instanceof Request ? input.body : null);
		bodies.push(JSON.parse(await new Response(body).text()));
		return new Response("test server stopped after capturing request", { status: 400 });
	};

	const options = { fetch, apiKey: "test-key", maxTokens: 32 };
	if (requestModel.api === "bedrock-converse-stream") {
		await streamBedrock(requestModel as Model<"bedrock-converse-stream">, context, {
			...options,
			bearerToken: "test-token",
		}).result();
	} else {
		await stream(requestModel, context, options).result();
	}

	expect(bodies.length).toBeGreaterThan(0);
	for (const body of bodies) {
		expect(body).not.toHaveProperty("tools");
		expect(body).not.toHaveProperty("toolConfig");
		expect(body).not.toHaveProperty("tool_choice");
		expect(JSON.stringify(body)).toContain(DEFAULT_CHAT_SYSTEM_PROMPT);
	}
});

test.each([
	{ name: "API key", apiKey: "sk-ant-api-test", oauth: false },
	{ name: "OAuth", apiKey: "sk-ant-oat-test", oauth: true },
])("encodes a zero-tool Anthropic request with toolChoice none using $name auth", async ({ apiKey, oauth }) => {
	const requestModel = buildModel({
		...modelSpec,
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
	});
	const context: Context = { messages: [{ role: "user", content: "Hello", timestamp: 0 }], tools: [] };
	const bodies: Record<string, unknown>[] = [];
	const fetch: FetchImpl = async (input, init) => {
		const body = init?.body ?? (input instanceof Request ? input.body : null);
		bodies.push(JSON.parse(await new Response(body).text()));
		return new Response("test server stopped after capturing request", { status: 400 });
	};
	await streamAnthropic(requestModel, context, { fetch, apiKey, toolChoice: "none" }).result();
	expect(bodies.length).toBeGreaterThan(0);
	for (const body of bodies) {
		expect(body).not.toHaveProperty("tool_choice");
		if (oauth) expect(body.tools).toEqual([]);
		else expect(body).not.toHaveProperty("tools");
	}
});
