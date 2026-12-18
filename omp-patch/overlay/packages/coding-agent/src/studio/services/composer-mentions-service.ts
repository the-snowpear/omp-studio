import { cfgSteeringTarget, usageItems } from "../../modes/settings";
import { UnifiedMentionEngine } from "../../autocomplete/mentions/engine";
import { FilesMentionSource } from "../../autocomplete/mentions/sources/files";
import { ChatMentionSource } from "../../autocomplete/mentions/sources/chat";
import { isAbsoluteFileMentionPath } from "../../utils/file-mentions";
import { mentionedPrelude } from "../../eval/mentionable-preludes";
import type { AgentSession } from "../../session/agent-session";
import type {
	ComposerCapabilityActivation,
	ComposerMentionCategory,
	ComposerMentionResult,
} from "../generated/contracts/composer-mentions";
import type { SessionEnabledCapabilities } from "../generated/contracts/state";
import { pendingCompaction, unansweredPromptId, unsavedPresetEdits } from "./session-notices";

export function readSessionCapabilities(session: AgentSession, activePromptId?: string): SessionEnabledCapabilities {
	const tools = session.studioToolSession;
	const preludes = session.getEvalPreludes?.() ?? [];
	const servers = tools?.mcpServers;
	const integrations = tools?.mcpManager?.listServers().filter(row => !servers || servers.includes(row.name));
	const pending = pendingCompaction(session);
	const withdrawablePromptId = session.isStreaming ? (activePromptId ?? unansweredPromptId(session)) : undefined;
	const unsavedPreset = unsavedPresetEdits(session.settings?.sessionModelPreset);
	return {
		...(pending && { pendingCompaction: pending }),
		...(withdrawablePromptId && { withdrawablePromptId }),
		...(session.settings && {
			...(unsavedPreset && { unsavedPreset }),
			steeringTarget: cfgSteeringTarget.get(session.settings),
			usageItems: [...usageItems(session.settings)],
		}),
		browser: { active: preludes.some(row => row.name === "browser") },
		computer: { active: preludes.some(row => row.name === "computer") },
		...(integrations
			? {
					integrations: integrations.map(({ name, status, error }) => ({
						name,
						status: status === "disconnected" && error ? ("error" as const) : status,
					})),
				}
			: {}),
	};
}

function activation(url: string, server: string | undefined): ComposerCapabilityActivation | undefined {
	const prelude = mentionedPrelude(url);
	if (prelude?.name === "browser" || prelude?.name === "computer") return { kind: prelude.name };
	if (server && url.startsWith("mcp://")) return { kind: "integration", name: server };
	return undefined;
}

/** One native search engine per session keeps source caches warm across keystrokes. */
export class StudioComposerMentions {
	readonly #engine: UnifiedMentionEngine;
	#pending: AbortController | undefined;
	constructor(private readonly session: AgentSession) {
		const getBasePath = () => session.sessionManager.getCwd();
		const getCurrentSessionId = () => session.sessionId;
		const history = session.isChatMode
			? new ChatMentionSource({ getCwd: getBasePath, getCurrentSessionId, mesh: () => undefined })
			: undefined;
		this.#engine = new UnifiedMentionEngine({
			getBasePath,
			getCurrentSessionId,
			sources: history ? [new FilesMentionSource({ getBasePath }), history] : undefined,
			integrations: {
				manager: () => session.studioToolSession?.mcpManager,
				servers: () => session.studioToolSession?.mcpServers,
			},
		});
	}
	dispose(): void {
		this.#pending?.abort();
	}
	async read(query: string, scope?: ComposerMentionCategory): Promise<ComposerMentionResult> {
		this.#pending?.abort();
		if (this.session.isChatMode) {
			const filePath = query.trimStart().replace(/^["']/, "");
			const absolutePath = isAbsoluteFileMentionPath(filePath);
			if (scope === "files" && !absolutePath) return { items: [] };
			scope ??= absolutePath ? "files" : "chat";
		}
		const pending = new AbortController();
		this.#pending = pending;
		const nativeScope = scope === "int" || scope === "mcp" ? "integrations" : scope;
		const legacy = scope === "mcp" || /^mcp:/iu.test(query);
		const text = `@${query.replace(/^mcp:/iu, "int:")}`;
		this.#engine.querySync([text], 0, text.length, nativeScope);
		const result = await this.#engine.queryAsync([text], 0, text.length, pending.signal, undefined, nativeScope);
		return {
			items: (result?.items ?? []).map(item => {
				const capability = activation(item.insertText, typeof item.state === "string" ? item.state : undefined);
				return {
					id: item.pickerItem.id,
					label: item.label,
					category: item.category === "integrations" ? "int" : item.category,
					insertText: item.insertText,
					...(capability ? { capabilityActivation: capability } : {}),
					...(legacy && item.category === "integrations"
						? { deprecatedPrefix: "@mcp:", canonicalPrefix: "@int:" }
						: {}),
					...(item.nativeDetail ? { detail: item.nativeDetail } : {}),
					...(item.isDirectory ? { directory: true } : {}),
					...(item.isNamespaceShortcut ? { namespaceShortcut: true } : {}),
					...(item.appendSpace === false ? { appendSpace: false } : {}),
					...(typeof item.state === "string" ? { status: item.state } : {}),
				};
			}),
		};
	}
}
