import { UnifiedMentionEngine } from "../../autocomplete/mentions/engine";
import type { AgentSession } from "../../session/agent-session";
import type { ComposerMentionCategory, ComposerMentionResult } from "../generated/contracts/composer-mentions";

/** One native search engine per session keeps source caches warm across keystrokes. */
export class StudioComposerMentions {
	readonly #engine: UnifiedMentionEngine;
	#pending: AbortController | undefined;
	constructor(session: AgentSession) {
		this.#engine = new UnifiedMentionEngine({
			getBasePath: () => session.sessionManager.getCwd(),
			getCurrentSessionId: () => session.sessionId,
		});
	}
	dispose(): void {
		this.#pending?.abort();
	}
	async read(query: string, scope?: ComposerMentionCategory): Promise<ComposerMentionResult> {
		this.#pending?.abort();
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
