import { richTextToLlmText } from "../../atoms/format";
import type { PromptOptions } from "../../session/agent-session-types";
import { StudioDomainError } from "../domain-error";
import { runtimeText } from "../locale";
import * as crypto from "node:crypto";
import { clearPluginRootsAndCaches, resolveActiveProjectRegistryPath } from "../../discovery/helpers";
import { buildSkillPromptMessage, parseSkillInvocation } from "../../extensibility/skills";
import { renderFileSlashCommand, type FileSlashCommand } from "../../extensibility/slash-commands";
import type { AgentSession } from "../../session/agent-session";
import { SKILL_PROMPT_MESSAGE_TYPE } from "../../session/messages";
import { BUILTIN_SLASH_COMMANDS_INTERNAL, lookupBuiltinSlashCommand } from "../../slash-commands/builtin-registry";
import type { SlashCommandRuntime } from "../../slash-commands/types";
import type { StudioCommitService } from "./commit-service";
import { captureStudioSessionInput } from "./session-control-service";

type CommandPrompt = Pick<PromptOptions, "richText" | "images" | "audios" | "streamingBehavior">;

export interface StudioOperatorCommand {
	side?: boolean;
	id: string;
	name: string;
	aliases: string[];
	description: string;
	source: "builtin" | "skill" | "extension" | "prompt-template" | "file-command";
	implementation: "shared-service" | "headless-handle" | "tui-compatibility" | "extension-command";
	interactionKinds: Array<"confirm" | "select" | "input" | "editor" | "approval" | "ask">;
	presentation: "generic-form" | "terminal" | "native";
	availability: "available";
	argumentSchema?: { type: "string"; hint?: string; richText?: boolean; editor?: "annotations" };
	risk: "normal" | "sensitive" | "destructive";
	effect: "read" | "session" | "workspace" | "process" | "external";
	contractTestId: string;
}

export interface StudioOperatorCommandManifest {
	generatedAt: string;
	upstreamCommit: string;
	hash: string;
	commands: StudioOperatorCommand[];
	unclassifiedBuiltins: string[];
}

const UPSTREAM_COMMIT = "b5d5c0788df0edc83b960a1765eae2158de9b53e";
const STUDIO_SESSION_TITLE_ENSURE_ID = "studio.session-title.ensure";
const DESTRUCTIVE = new Set(["delete", "drop", "clear", "fork"]);
const CHAT_BUILTINS = new Set([
	"new",
	"clear",
	"compact",
	"btw",
	"delete",
	"drop",
	"export",
	"model",
	"switch",
	"sampling",
	"dose",
	"fork",
	"branch",
	"rewind",
]);
const READ_ONLY = new Set(["help", "version", "stats", "models", "tree", "branch", "goal"]);

export function sessionAllowsBuiltin(session: AgentSession, name: string): boolean {
	return !session.isChatMode || CHAT_BUILTINS.has(name);
}

export class StudioCommandManifestError extends StudioDomainError {
	constructor(
		readonly code: "COMMAND_UNKNOWN" | "INVALID_ARGUMENT" | "TERMINAL_REQUIRED",
		message: string,
		details?: Record<string, unknown>,
	) {
		super(code, message, false, details);
		this.name = "StudioCommandManifestError";
	}
}

export class StudioCommandManifestService {
	#current: StudioOperatorCommandManifest;
	#commandsById = new Map<string, StudioOperatorCommand>();
	#templates = new Map<string, FileSlashCommand>();

	constructor(
		private readonly session: AgentSession,
		readonly prepareCommit?: StudioCommitService["prepareFromArgs"],
	) {
		this.#current = this.#replace(baselineCommands());
	}

	manifest(): StudioOperatorCommandManifest {
		return structuredClone(this.#current);
	}

	manifestHash(): string {
		return this.#current.hash;
	}

	async refresh(): Promise<StudioOperatorCommandManifest> {
		const { buildAvailableSlashCommands } = await import("../../slash-commands/available-commands");
		const commands = baselineCommands();
		const availableSession = {
			isSpotlightCompactionAvailable: () => this.session.isSpotlightCompactionAvailable?.() ?? false,
			extensionRunner: this.session.extensionRunner,
			customCommands: this.session.customCommands ?? [],
			mcpPromptCommands: this.session.mcpPromptCommands ?? [],
			skills: this.session.skills ?? [],
			skillsSettings: this.session.skillsSettings,
			setSlashCommands: (commands: FileSlashCommand[]) => this.session.setSlashCommands?.(commands),
			sessionManager: this.session.sessionManager,
		};
		const loadFileCommands = this.session.isChatMode ? async () => [] : undefined;
		const available = await buildAvailableSlashCommands(
			{ ...availableSession, effectiveExtensionRoots: this.session.effectiveExtensionRoots },
			{ plan: true, loop: true, goal: true },
			loadFileCommands,
		);
		const names = new Set([...commands, ...available].flatMap(row => [row.name, ...(row.aliases ?? [])]));
		const templates = new Map<string, FileSlashCommand>();
		for (const template of this.session.promptTemplates ?? []) {
			if (names.has(template.name)) continue;
			names.add(template.name);
			templates.set(template.name, template);
			available.push({ name: template.name, description: template.description, source: "custom" });
		}
		for (const command of available) {
			if (command.source === "builtin") continue;
			// A custom command named annotate must not be mistaken for the bundled terminal overlay.
			const annotations =
				command.source === "custom" &&
				command.name === "annotate" &&
				availableSession.customCommands.find(item => item.command.name === command.name)?.source === "bundled";
			commands.push({
				id: `${manifestSource(command.source)}.${command.name}`,
				name: command.name,
				aliases: [...(command.aliases ?? [])],
				description: command.description ?? `/${command.name}`,
				source: manifestSource(command.source),
				...(command.source === "file" && this.session.slashCommands?.find(file => file.name === command.name)?.side
					? { side: true }
					: {}),
				implementation:
					command.source === "extension"
						? "extension-command"
						: command.source === "skill"
							? "shared-service"
							: "headless-handle",
				interactionKinds: [],
				presentation: command.source === "extension" ? "generic-form" : "native",
				availability: "available",
				...(command.source === "custom" || command.source === "mcp_prompt" || command.source === "file"
					? {
							argumentSchema: {
								type: "string",
								hint: command.input?.hint,
								...(annotations ? { editor: "annotations" as const } : { richText: true }),
							},
						}
					: command.input === undefined
						? {}
						: { argumentSchema: { type: "string", hint: command.input.hint } }),
				risk: "normal",
				effect: "session",
				contractTestId: `CMD-${command.source.toUpperCase()}-${command.name.toUpperCase().replaceAll("-", "_")}`,
			});
		}
		this.#templates = templates;
		this.#current = this.#replace(commands);
		return this.manifest();
	}

	sideCommand(name: string, args: string): { question: string; title: string } {
		const command = this.session.slashCommands.find(command => command.name === name);
		if (!command?.side)
			throw new StudioCommandManifestError("COMMAND_UNKNOWN", "Side command is no longer available");
		return { question: renderFileSlashCommand(command, args), title: `/${name}${args ? ` ${args}` : ""}` };
	}

	acceptsPrompt(commandId: string): boolean {
		const entry = this.#commandsById.get(commandId);
		return entry?.argumentSchema?.richText === true && !entry.side;
	}

	async invoke(commandId: string, args: unknown, prompt?: CommandPrompt): Promise<unknown> {
		const descriptor = this.#commandsById.get(commandId);
		const name =
			descriptor?.name ?? (commandId.startsWith("builtin.") ? commandId.slice("builtin.".length) : commandId);
		const command = lookupBuiltinSlashCommand(name);
		if (!command && descriptor === undefined) {
			throw new StudioCommandManifestError("COMMAND_UNKNOWN", `Unknown operator command ${commandId}`);
		}
		if (command && !sessionAllowsBuiltin(this.session, command.name)) {
			throw new StudioCommandManifestError(
				"COMMAND_UNKNOWN",
				runtimeText("纯对话不支持此命令。", "This command is unavailable in Chat."),
			);
		}
		// The settings row is bound to the model it displayed; never grant a newly selected one instead.
		const textModel = command?.name === "text-tools" ? this.session.model : undefined;
		if (command?.name === "text-tools" && !textModel)
			throw new StudioCommandManifestError(
				"INVALID_ARGUMENT",
				runtimeText("请先选择模型。", "Select a model first."),
			);
		const boundAction = textModel && args && typeof args === "object" && "action" in args ? args : undefined;
		const argumentText =
			!textModel && prompt?.richText
				? richTextToLlmText(prompt.richText).trim()
				: normalizeArguments(boundAction ? boundAction.action : args);
		if (
			textModel &&
			argumentText &&
			argumentText.toLowerCase() !== "status" &&
			(!boundAction ||
				!("model" in boundAction) ||
				boundAction.model !== this.session.textToolCallConsent.state(textModel).key)
		) {
			throw new StudioCommandManifestError(
				"INVALID_ARGUMENT",
				runtimeText(
					"请确认当前模型后再修改文本工具权限。",
					"Confirm the current model before changing text tool permissions.",
				),
			);
		}
		if (commandId === STUDIO_SESSION_TITLE_ENSURE_ID) return await this.#ensureSessionTitle(argumentText);
		if (!command && descriptor !== undefined) return await this.#invokeDynamic(descriptor, argumentText, prompt);
		if (!command) throw new StudioCommandManifestError("COMMAND_UNKNOWN", `Unknown operator command ${commandId}`);
		if (!command.handle) {
			throw new StudioCommandManifestError("TERMINAL_REQUIRED", `/${command.name} requires the TUI`, {
				route: "tui.transfer",
				commandId: `builtin.${command.name}`,
			});
		}
		if (argumentText && !command.allowArgs) {
			throw new StudioCommandManifestError("INVALID_ARGUMENT", `/${command.name} does not accept arguments`);
		}
		if (command.name === "commit") {
			if (!this.prepareCommit)
				throw new StudioCommandManifestError("COMMAND_UNKNOWN", "Selective commit is unavailable in this Runtime");
			const prepared = await this.prepareCommit(argumentText);
			const { view, runtimeEpoch, expiresAt } = prepared.draft;
			return {
				output: [],
				result: {
					consumed: true,
					requiresConfirmation: true,
					selectiveCommit: { draftId: view.id, revision: view.revision, runtimeEpoch, expiresAt },
					instructions: prepared.instructions,
				},
			};
		}
		const checkInput = captureStudioSessionInput(this.session);
		const output: string[] = [];
		const runtime: SlashCommandRuntime = {
			session: this.session,
			sessionManager: this.session.sessionManager,
			settings: this.session.settings,
			cwd: this.session.sessionManager.getCwd(),
			output: text => {
				output.push(text);
			},
			refreshCommands: async () => {
				await this.refresh();
			},
			reloadPlugins: async () => {
				const cwd = this.session.sessionManager.getCwd();
				const registry = await resolveActiveProjectRegistryPath(cwd);
				clearPluginRootsAndCaches(registry ? [registry] : undefined);
				const { refreshAgentDiscovery } = await import("../../task");
				await refreshAgentDiscovery(cwd, this.session.effectiveExtensionRoots);
				await this.session.refreshSkillsAndCommands();
				await this.session.reloadMCPServers();
				await this.refresh();
			},
		};
		const result = await command.handle(
			{ name: command.name, args: argumentText, text: `/${command.name}${argumentText ? ` ${argumentText}` : ""}` },
			runtime,
		);
		if (textModel) {
			const textToolModel = this.session.textToolCallConsent.state(textModel);
			if (result && "failed" in result && result.failed)
				throw new StudioCommandManifestError(
					"INVALID_ARGUMENT",
					textToolModel.nativeOnly && argumentText.toLowerCase() === "on"
						? runtimeText(
								"此服务支持原生工具调用，不能开启文本调用。",
								"This host supports native tools. Text calls cannot be enabled.",
							)
						: runtimeText("用法：/text-tools [on|off|reset|status]", "Usage: /text-tools [on|off|reset|status]"),
				);
			await this.session.settings.flush();
			return { output, result: { consumed: true, textToolModel } };
		}
		if (result && "prompt" in result) {
			checkInput();
			const started = await this.session.prompt(result.prompt, { runCommands: false, streamingBehavior: "steer" });
			return { output, result: { consumed: true, started } };
		}
		return { output, result: result ?? { consumed: true } };
	}

	async #ensureSessionTitle(title: string): Promise<unknown> {
		if (!title) {
			throw new StudioCommandManifestError(
				"INVALID_ARGUMENT",
				"studio.session-title.ensure requires a non-empty title",
			);
		}

		const sessionManager = this.session.sessionManager;
		const existingTitle = sessionManager.getSessionName();
		if (existingTitle) {
			return { applied: false, title: existingTitle, source: sessionManager.titleSource };
		}

		const applied = await sessionManager.setSessionName(title, "auto", "studio-provisional-fallback");
		return {
			applied,
			title: sessionManager.getSessionName(),
			source: sessionManager.titleSource,
		};
	}

	#replace(commands: StudioOperatorCommand[]): StudioOperatorCommandManifest {
		const unclassifiedBuiltins: string[] = [];
		// The hash attests to the command surface of this Runtime *build*, so it
		// covers only the baseline — builtins plus the Studio descriptor — and
		// never the commands discovered from the operator's environment.
		//
		// Managed resolution compares this value against a hash that packaging
		// froze and Ed25519-signed into `runtime-manifest.json`
		// (studio-host `classifyManaged`). Skills, extension commands, MCP
		// prompt templates and file commands are resolved from the user's home
		// and workspace, so letting any of them reach the hash rejects the
		// managed Runtime on every machine whose profile differs from the build
		// machine's. They stay in `commands` and stay invocable; they are simply
		// not evidence of Runtime identity.
		const hash = stableCommandBaselineHash({
			upstreamCommit: UPSTREAM_COMMIT,
			commands: commands.filter(command => command.source === "builtin"),
			unclassifiedBuiltins,
		});
		this.#commandsById = new Map(commands.map(command => [command.id, command]));
		return {
			generatedAt: "1970-01-01T00:00:00.000Z",
			upstreamCommit: UPSTREAM_COMMIT,
			hash,
			commands,
			unclassifiedBuiltins,
		};
	}

	async #invokeDynamic(
		command: StudioOperatorCommand,
		argumentText: string,
		prompt?: CommandPrompt,
	): Promise<unknown> {
		const checkInput = captureStudioSessionInput(this.session);
		const text = `/${command.name}${argumentText ? ` ${argumentText}` : ""}`;
		if (command.source === "skill") {
			const parsed = parseSkillInvocation(text);
			const skill =
				parsed === undefined ? undefined : this.session.skills.find(candidate => candidate.name === parsed.name);
			if (parsed === undefined || skill === undefined) {
				throw new StudioCommandManifestError("COMMAND_UNKNOWN", "Skill command is no longer available");
			}
			const built = await buildSkillPromptMessage(skill, parsed, "user");
			checkInput();
			await this.session.promptCustomMessage(
				{
					customType: SKILL_PROMPT_MESSAGE_TYPE,
					content: built.message,
					display: true,
					details: built.details,
					attribution: "user",
				},
				{ streamingBehavior: "steer" },
			);
			return { queued: true, source: command.source };
		}
		const template =
			command.source === "file-command"
				? this.session.slashCommands.find(row => row.name === command.name)
				: this.#templates.get(command.name);
		if (command.source === "file-command" && !template)
			throw new StudioCommandManifestError("COMMAND_UNKNOWN", "File command is no longer available");
		const started = await this.session.invokeStudioCommand(command.name, argumentText, checkInput, prompt, template);
		return { started, consumed: !started, source: command.source };
	}
}

function manifestSource(
	source: "builtin" | "skill" | "extension" | "custom" | "mcp_prompt" | "file",
): StudioOperatorCommand["source"] {
	switch (source) {
		case "custom":
		case "mcp_prompt":
			return "prompt-template";
		case "file":
			return "file-command";
		default:
			return source;
	}
}

function builtinCommands(): StudioOperatorCommand[] {
	return BUILTIN_SLASH_COMMANDS_INTERNAL.map(command => builtinDescriptor(command));
}

/**
 * The environment-independent command surface of this build: every builtin plus
 * the Studio descriptor, all of which carry `source: "builtin"`. This is the
 * only input to the manifest hash, and packaging re-derives the same value from
 * a probe to keep `runtime-manifest.json` honest.
 */
function baselineCommands(): StudioOperatorCommand[] {
	return [...builtinCommands(), studioCommandDescriptor()];
}

function studioCommandDescriptor(): StudioOperatorCommand {
	return {
		id: STUDIO_SESSION_TITLE_ENSURE_ID,
		name: "session-title.ensure",
		aliases: [],
		description: "Ensure the session has a provisional title.",
		source: "builtin",
		implementation: "shared-service",
		interactionKinds: [],
		presentation: "native",
		availability: "available",
		argumentSchema: { type: "string", hint: "Session title" },
		risk: "normal",
		effect: "session",
		contractTestId: "CMD-STUDIO-SESSION-TITLE-ENSURE",
	};
}

function builtinDescriptor(command: (typeof BUILTIN_SLASH_COMMANDS_INTERNAL)[number]): StudioOperatorCommand {
	return {
		id: `builtin.${command.name}`,
		name: command.name,
		aliases: [...(command.aliases ?? [])],
		description: command.description,
		source: "builtin",
		implementation: command.handle ? "headless-handle" : "tui-compatibility",
		interactionKinds: [],
		presentation: command.name === "text-tools" ? "native" : command.handle ? "generic-form" : "terminal",
		availability: "available",
		...((command.allowArgs && command.handle) || command.inlineHint !== undefined
			? { argumentSchema: { type: "string" as const, ...(command.inlineHint && { hint: command.inlineHint }) } }
			: {}),
		risk: command.name === "text-tools" ? "sensitive" : DESTRUCTIVE.has(command.name) ? "destructive" : "normal",
		effect: READ_ONLY.has(command.name) ? "read" : "session",
		contractTestId: `CMD-BUILTIN-${command.name.toUpperCase().replaceAll("-", "_")}`,
	};
}

function stableCommandBaselineHash(value: {
	upstreamCommit: string;
	commands: StudioOperatorCommand[];
	unclassifiedBuiltins: string[];
}): string {
	return `sha256:${crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

function normalizeArguments(value: unknown): string {
	if (value === undefined) return "";
	if (typeof value === "string") return value.trim();
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const keys = Object.keys(value);
		if (keys.length === 1 && keys[0] === "args" && typeof (value as { args?: unknown }).args === "string") {
			return (value as { args: string }).args.trim();
		}
	}
	throw new StudioCommandManifestError("INVALID_ARGUMENT", "Operator command arguments must be a string or {args}");
}
