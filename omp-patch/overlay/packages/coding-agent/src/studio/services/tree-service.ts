import type { SessionEditorRestore } from "../generated/contracts/commands";
import { StudioDomainError } from "../domain-error";
import { expandModelMentionTags, type ModelMention } from "../../session/model-mention-syntax";
import { parseHtmlForm } from "../../tools/html-form/parse";
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { AgentSession } from "../../session/agent-session";
import type { SessionTreeNode } from "../../session/session-entries";
import { nativeFormAnswer } from "./form-presentation";
import { createAskFormResult, recoverAskHtml } from "../../tools/ask";
import { isRecord } from "@oh-my-pi/pi-utils";
import type { AskToolDetails } from "../../tools/details/ask";
import type { StudioInteractionPort } from "./interaction-port";
import { presentHtmlForm } from "./form-presentation";
import { runtimeText } from "../locale";
import { askTimeoutMs } from "../../modes/settings";
import { editorImagesFrom } from "./fork-service";
import { unansweredPromptId } from "./session-notices";
import { isUserRequestEntry } from "../../session/transcript/transcript-entry";
import { publicRichText } from "./session-transcript-service";
import type { SessionManager } from "../../session/session-manager";

/** Off-branch cursor metadata persists even the null root without becoming a child branch. */
export async function persistActiveLeaf(manager: SessionManager): Promise<void> {
	manager.appendCustomEntry("studio-active-leaf", { activeLeafId: manager.getLeafId() }, { preserveActiveLeaf: true });
	await manager.flush();
}

export interface StudioTreeNode {
	id: string;
	parentId: string | null;
	type: string;
	timestamp: string;
	label?: string;
	role?: string;
	toolName?: string;
	children: StudioTreeNode[];
}

export class StudioTreeError extends StudioDomainError {
	constructor(
		readonly code:
			| "INTERACTION_REQUIRED"
			| "INTERACTION_STALE"
			| "INVALID_ARGUMENT"
			| "BUSY_STREAMING"
			| "BUSY_COMPACTING",
		message: string,
		details?: Record<string, unknown>,
	) {
		super(code, message, false, details);
		this.name = "StudioTreeError";
	}
}

function projectNode(node: SessionTreeNode): StudioTreeNode {
	const entry = node.entry;
	const message = entry.type === "message" ? entry.message : undefined;
	return {
		id: entry.id,
		parentId: entry.parentId,
		type: entry.type,
		timestamp: entry.timestamp,
		...(node.label === undefined ? {} : { label: node.label }),
		...(message === undefined ? {} : { role: message.role }),
		...(message?.role === "toolResult" ? { toolName: message.toolName } : {}),
		children: node.children.map(projectNode),
	};
}

export class StudioTreeService {
	#navigationGeneration = 0;
	#reanswerAbort: AbortController | undefined;

	constructor(
		private readonly session: AgentSession,
		private readonly interaction?: StudioInteractionPort,
	) {}

	/** A new navigation, operator abort or Runtime teardown must not commit a late re-answer. */
	cancelReanswer(reason = "Tree re-answer superseded"): void {
		this.#navigationGeneration++;
		this.#reanswerAbort?.abort(new DOMException(reason, "AbortError"));
		this.#reanswerAbort = undefined;
	}

	#restoreModelTags(text: string, previous: readonly ModelMention[]): string {
		const selectors = new Map(
			[...previous, ...(this.session.modelMentions ?? [])].map(mention => [mention.agent, mention.selector]),
		);
		return expandModelMentionTags(text, agent => selectors.get(agent));
	}

	getTree(): { leafId: string | null; roots: StudioTreeNode[]; supportsExactRestore: true } {
		return {
			supportsExactRestore: true,
			leafId: this.session.sessionManager.getLeafId(),
			roots: this.session.sessionManager.getTree().map(projectNode),
		};
	}

	/** Esc may take back a prompt, but never edit a different session, newer input, or an answered turn. */
	async interrupt(
		commandId: string,
		target: { sessionId: string; promptId: string },
		abort: () => Promise<{ aborted: true }>,
	) {
		const { session } = this;
		if (
			session.sessionId !== target.sessionId ||
			session.sessionManager.getBranchView().findLast(isUserRequestEntry)?.id !== target.promptId
		)
			throw new StudioTreeError(
				"INTERACTION_STALE",
				runtimeText("当前对话轮次已变化。", "The active turn changed."),
			);
		const eligible = session.isStreaming && unansweredPromptId(session) === target.promptId;
		const result = await abort();
		if (
			!eligible ||
			session.isStreaming ||
			session.sessionId !== target.sessionId ||
			unansweredPromptId(session) !== target.promptId
		)
			return result;
		const moved = await this.navigate(commandId, { targetId: target.promptId, reopenAsk: false });
		if (moved.cancelled || moved.aborted) return result;
		return { ...result, withdrawn: moved };
	}

	async navigate(
		commandId: string,
		input: {
			targetId: string;
			summarize?: boolean;
			customInstructions?: string;
			exactLeaf?: boolean;
			restoreRoot?: boolean;
			keepPart?: number;
			reopenAsk?: boolean;
		},
	): Promise<
		SessionEditorRestore & {
			cancelled: boolean;
			aborted?: boolean;
			askReanswerCommitted?: boolean;
			leafId: string | null;
		}
	> {
		if (this.session.isStreaming) throw new StudioTreeError("BUSY_STREAMING", "Runtime is streaming");
		if (this.session.isCompacting) throw new StudioTreeError("BUSY_COMPACTING", "Runtime is compacting");
		this.cancelReanswer();
		const generation = this.#navigationGeneration;
		const manager = this.session.sessionManager;
		const sessionId = this.session.sessionId;
		const leafId = manager.getLeafId();
		const mentions = [...(this.session.modelMentions ?? [])];
		const targetId = input.restoreRoot ? leafId : input.targetId;
		if (targetId === null) {
			await persistActiveLeaf(manager);
			return { cancelled: false, leafId: null };
		}
		const allowAskReopen = (input.reopenAsk ?? true) && !input.exactLeaf && !input.restoreRoot;
		if (allowAskReopen) this.#assertAskReanswerAvailable(targetId);
		let result = await this.session.navigateTree(targetId, {
			summarize: input.summarize,
			customInstructions: input.customInstructions,
			allowAskReopen,
			keepPart: input.keepPart,
			exactLeaf: input.exactLeaf,
			restoreRoot: input.restoreRoot,
			requireIdle: true,
		});
		if (result.reopenAsk !== undefined) {
			if (this.interaction === undefined) {
				throw new StudioTreeError("INTERACTION_REQUIRED", "Tree navigation requires an Ask response", {
					toolCallId: result.reopenAsk.toolCallId,
				});
			}
			const assertCurrent = () => {
				if (
					generation !== this.#navigationGeneration ||
					this.session.isDisposed ||
					this.session.sessionManager !== manager ||
					this.session.sessionId !== sessionId ||
					manager.getLeafId() !== leafId
				) {
					throw new StudioTreeError(
						"INTERACTION_STALE",
						runtimeText(
							"这份重答已过期；当前会话或历史分支已改变，未写入答案。",
							"This re-answer prompt has expired; the session or branch history changed and no answer was written.",
						),
					);
				}
				if (this.session.isStreaming)
					throw new StudioTreeError("BUSY_STREAMING", "Runtime started streaming before the re-answer committed");
				if (this.session.isCompacting)
					throw new StudioTreeError(
						"BUSY_COMPACTING",
						"Runtime started compacting before the re-answer committed",
					);
			};
			assertCurrent();
			const abort = new AbortController();
			this.#reanswerAbort = abort;
			let reanswer: AgentToolResult<AskToolDetails> | undefined;
			try {
				reanswer = await this.#reanswerAsk(commandId, result.reopenAsk.html, abort.signal, assertCurrent);
				assertCurrent();
			} finally {
				if (this.#reanswerAbort === abort) this.#reanswerAbort = undefined;
			}
			if (reanswer === undefined) {
				return {
					cancelled: true,
					aborted: false,
					askReanswerCommitted: false,
					leafId: this.session.sessionManager.getLeafId(),
				};
			}
			result = await this.session.navigateTree(input.targetId, {
				summarize: input.summarize,
				customInstructions: input.customInstructions,
				allowAskReopen: true,
				requireIdle: true,
				reanswerAskResult: reanswer,
			});
		}
		if (!result.cancelled) await persistActiveLeaf(manager);
		const editorImages = editorImagesFrom(result.editorImages);
		return {
			cancelled: result.cancelled,
			aborted: result.aborted === true,
			askReanswerCommitted: result.askReanswerCommitted === true,
			leafId: this.session.sessionManager.getLeafId(),
			...(result.editorText === undefined
				? {}
				: { editorText: this.#restoreModelTags(result.editorText, mentions) }),
			...(result.editorRichText === undefined ? {} : { editorRichText: publicRichText(result.editorRichText) }),
			...(editorImages.length === 0 ? {} : { editorImages }),
		};
	}

	/** Dispatcher calls only after resetting projections and publishing the terminal receipt. */
	resumeAfterReanswer(): void {
		this.session.resumeAfterAskReanswer();
	}

	#assertAskReanswerAvailable(targetId: string): void {
		const manager = this.session.sessionManager;
		const target = manager.getEntry(targetId);
		if (target?.type !== "message" || target.message.role !== "toolResult" || target.message.toolName !== "ask")
			return;
		const toolCallId = target.message.toolCallId;
		let parentId = target.parentId;
		while (parentId) {
			const entry = manager.getEntry(parentId);
			if (!entry) return;
			if (entry.type === "message") {
				if (entry.message.role === "user") return;
				if (entry.message.role === "assistant") {
					const call = entry.message.content.find(block => block.type === "toolCall" && block.id === toolCallId);
					if (call?.type === "toolCall") {
						if (
							recoverAskHtml(call.arguments) === undefined &&
							isRecord(call.arguments) &&
							Array.isArray(call.arguments.questions)
						) {
							throw new StudioTreeError(
								"INVALID_ARGUMENT",
								runtimeText(
									"这条旧版 questions 提问仍可回看，但原生 HTML 表单无法重答；请发送一条新消息说明修改。",
									"This legacy questions prompt is still viewable, but native HTML forms cannot be re-answered; send a new message describing your changes.",
								),
								{ toolCallId },
							);
						}
						return;
					}
				}
			}
			parentId = entry.parentId;
		}
	}

	async #reanswerAsk(
		commandId: string,
		html: string,
		signal: AbortSignal,
		assertCurrent: () => void,
	): Promise<AgentToolResult<AskToolDetails> | undefined> {
		assertCurrent();
		signal.throwIfAborted();
		const form = parseHtmlForm(html);
		const timeoutMs = this.session.getPlanModeState?.()?.enabled ? undefined : askTimeoutMs(this.session.settings);
		const presentation = await presentHtmlForm(form, {
			cwd: this.session.sessionManager.getCwd(),
			signal,
			acceptImages: true,
		});
		assertCurrent();
		signal.throwIfAborted();
		const answered = await this.interaction!.form({
			commandId,
			title: "Re-answer",
			form: presentation,
			signal,
			...(timeoutMs === undefined ? {} : { timeoutMs }),
		});
		return answered === undefined ? undefined : createAskFormResult(form, nativeFormAnswer(answered));
	}
}
