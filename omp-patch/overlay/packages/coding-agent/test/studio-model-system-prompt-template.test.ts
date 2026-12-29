import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Model } from "@oh-my-pi/pi-catalog";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createAgentSession } from "@oh-my-pi/pi-coding-agent/sdk";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { cfgSystemPromptTemplates } from "@oh-my-pi/pi-coding-agent/session/settings";
import { StudioModelSystemTemplatesService } from "../src/studio/services/model-system-templates-service";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { CONFIG_DIR_NAME, getAgentDir, setAgentDir, TempDir } from "@oh-my-pi/pi-utils";

function bundledOpenAi(id: string): Model {
	const model = getBundledModel("openai", id);
	if (!model) throw new Error(`Expected bundled openai/${id} to exist`);
	return model;
}

/** `prepare` writes the template files and returns the settings overrides the session starts with. */
async function withTemplateSession<T>(
	prepare: (tempDir: TempDir) => Promise<Record<string, unknown>>,
	fn: (session: AgentSession, tempDir: TempDir) => Promise<T>,
): Promise<T> {
	using tempDir = TempDir.createSync("@omp-studio-model-template-");
	const cwd = tempDir.join("project");
	const authStorage = await AuthStorage.create(":memory:");
	authStorage.keys.setRuntime("openai", "test-key");
	const modelRegistry = new ModelRegistry(authStorage, tempDir.join("models.yml"));
	let session: AgentSession | undefined;
	try {
		const result = await createAgentSession({
			cwd,
			agentDir: tempDir.join("agent"),
			authStorage,
			modelRegistry,
			settings: Settings.isolated(await prepare(tempDir)),
			sessionManager: SessionManager.inMemory(cwd),
			model: bundledOpenAi("gpt-4o-mini"),
			disableExtensionDiscovery: true,
			skills: [],
			contextFiles: [],
			promptTemplates: [],
			slashCommands: [],
			enableMCP: false,
			enableLsp: false,
			skipPythonPreflight: true,
		});
		session = result.session;
		return await fn(session, tempDir);
	} finally {
		try {
			await session?.dispose();
		} finally {
			authStorage.close();
		}
	}
}

describe("Studio per-model system prompt templates", () => {
	// User-level SYSTEM.md / SYSTEM_TEMPLATE.md come from the global agent dir and would outrank the
	// model template, so a developer's real ~/.omp/agent must not leak in.
	let originalAgentDir: string;
	let agentDir: TempDir;
	beforeEach(() => {
		originalAgentDir = getAgentDir();
		agentDir = TempDir.createSync("@omp-studio-model-template-agent-");
		setAgentDir(agentDir.path());
	});
	afterEach(() => {
		setAgentDir(originalAgentDir);
		agentDir.removeSync();
	});

	it("previews another model through the native builder without changing the active prompt or provider pruning", async () => {
		await withTemplateSession(
			async tempDir => {
				const mini = tempDir.join("mini.md"),
					full = tempDir.join("full.md");
				await Bun.write(mini, "MINI {{model}}");
				await Bun.write(full, "FULL {{model}}");
				return { includeModelInPrompt: true, systemPromptTemplates: { "gpt-4o": full, "gpt-4o-mini": mini } };
			},
			async session => {
				const prompt = [...session.systemPrompt],
					pruning = session.agent.pruneToolDescriptions;
				const preview = await session.previewSystemPrompt(bundledOpenAi("gpt-4o"));
				expect(preview.systemPrompt[0]).toBe("FULL openai/gpt-4o");
				expect(preview.selection).toMatchObject({ source: "model-template", pattern: "gpt-4o" });
				expect(session.model?.id).toBe("gpt-4o-mini");
				expect(session.systemPrompt).toEqual(prompt);
				expect(session.agent.pruneToolDescriptions).toBe(pruning);
			},
		);
	});

	it("selects the inspected model's instructions independently of an active retry fallback", async () => {
		await withTemplateSession(
			async tempDir => {
				for (const [id, note] of [
					["gpt-4o-mini", "PRIMARY NOTE"],
					["gpt-4.1", "PREVIEW NOTE"],
				] as const) {
					await Bun.write(
						tempDir.join("project", CONFIG_DIR_NAME, "model-instructions", `${id}.md`),
						`---\nmodels: "openai/${id}"\nat: general\n---\n${note}\n`,
					);
				}
				return { "retry.baseDelayMs": 5, "retry.fallbackChains": { default: ["openai/gpt-4o"] } };
			},
			async session => {
				session.settings.setModelRole("default", "openai/gpt-4o-mini");
				const mock = createMockModel();
				mock.push({ throw: "overloaded_error: provider returned error 503" });
				mock.push({ content: ["Recovered"] });
				session.agent.streamFn = mock.stream;
				await session.prompt("Use a fallback");
				await session.waitForIdle();
				expect(session.model?.id).toBe("gpt-4o");
				expect(session.retryFallbackPrimary()?.id).toBe("gpt-4o-mini");
				const preview = await session.previewSystemPrompt(bundledOpenAi("gpt-4.1"));
				expect(preview.systemPrompt.join("\n")).toContain("PREVIEW NOTE");
				expect(preview.systemPrompt.join("\n")).not.toContain("PRIMARY NOTE");
				expect(session.systemPrompt.join("\n")).toContain("PRIMARY NOTE");
			},
		);
	});

	it("edits only a global association and its versioned file, then rebuilds the actual native prompt", async () => {
		await withTemplateSession(
			async () => ({ includeModelInPrompt: true }),
			async (session, tempDir) => {
				const selected = tempDir.join("selected.md"),
					sibling = tempDir.join("sibling.md");
				await Bun.write(selected, "ORIGINAL {{model}}");
				await Bun.write(sibling, "OTHER");
				cfgSystemPromptTemplates.setEntry(session.settings, "gpt-4o-mini", selected);
				cfgSystemPromptTemplates.setEntry(session.settings, "other-model", sibling);
				await session.forceHeadFold();
				const modelsFile = tempDir.join("models.yml"),
					modelsText = "providers: {}\nunknownStudioField: preserve\n";
				await Bun.write(modelsFile, modelsText);
				const service = new StudioModelSystemTemplatesService(session);
				const file = await service.file(session.sessionId, "gpt-4o-mini");
				const saved = await service.execute({
					kind: "models.systemTemplates.file.write",
					sessionId: session.sessionId,
					pattern: file.pattern,
					version: file.version,
					content: "EDITED {{model}}",
				});
				expect(saved).toMatchObject({ saved: true, pattern: "gpt-4o-mini" });
				expect("content" in saved).toBe(false);
				expect(session.systemPrompt[0]).toBe("EDITED openai/gpt-4o-mini");
				await expect(
					service.execute({
						kind: "models.systemTemplates.file.write",
						sessionId: session.sessionId,
						pattern: file.pattern,
						version: file.version,
						content: "STALE",
					}),
				).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
				expect(await Bun.file(selected).text()).toBe("EDITED {{model}}");
				expect(await Bun.file(modelsFile).text()).toBe(modelsText);
				expect(cfgSystemPromptTemplates.get(session.settings)["other-model"]).toBe(sibling);
				const inspection = await service.inspect(session.sessionId, "openai/gpt-4o-mini");
				expect(inspection.live?.content).toContain("EDITED openai/gpt-4o-mini");
				expect(inspection.selection).toMatchObject({
					source: "model-template",
					matchedTemplate: { pattern: "gpt-4o-mini", path: selected },
				});
			},
		);
	});
});
