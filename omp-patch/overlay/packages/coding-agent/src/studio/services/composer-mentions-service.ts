import { UnifiedMentionEngine } from "../../autocomplete/mentions/engine";
import { FilesMentionSource } from "../../autocomplete/mentions/sources/files";
import { HistoryMentions } from "../../autocomplete/mentions/sources/sessions";
import type { AgentSession } from "../../session/agent-session";
import { isAbsoluteFileMentionPath } from "../../utils/file-mentions";
import type { ComposerMentionCategory, ComposerMentionResult } from "../generated/contracts/composer-mentions";

/** One native search engine per session keeps source caches warm across keystrokes. */
export class StudioComposerMentions {
	readonly #engine: UnifiedMentionEngine;
	#pending: AbortController | undefined;
	constructor(private readonly session: AgentSession) {
		const getBasePath = () => session.sessionManager.getCwd();
		const getCurrentSessionId = () => session.sessionId;
		const history = session.isChatMode
			? new HistoryMentions({ getCwd: getBasePath, getCurrentSessionId })
			: undefined;
		this.#engine = new UnifiedMentionEngine({
			getBasePath,
			getCurrentSessionId,
			sources: history
				? [new FilesMentionSource({ getBasePath }), Object.assign(history, { id: "chat" as const, label: "Chat" })]
				: undefined,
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
		const text = `@${query}`;
		this.#engine.querySync([text], 0, text.length, scope);
		const result = await this.#engine.queryAsync([text], 0, text.length, pending.signal, undefined, scope);
		return {
			items: (result?.items ?? []).map(item => ({
				id: item.pickerItem.id,
				label: item.label,
				category: item.category,
				insertText: item.insertText,
				...(item.nativeDetail ? { detail: item.nativeDetail } : {}),
				...(item.isDirectory ? { directory: true } : {}),
				...(item.isNamespaceShortcut ? { namespaceShortcut: true } : {}),
				...(item.appendSpace === false ? { appendSpace: false } : {}),
				...(typeof item.state === "string" ? { status: item.state } : {}),
			})),
		};
	}
}
