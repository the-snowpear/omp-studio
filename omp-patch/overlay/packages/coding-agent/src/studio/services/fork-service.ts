import { stat } from "node:fs/promises";
import type { RichTextPart } from "@oh-my-pi/pi-wire";
import type { StudioForkGrantsService } from "./fork-grants-service";
import type { AgentSession } from "../../session/agent-session";
import { expandModelMentionTags } from "../../session/model-mention-syntax";
import { readMessageRichText } from "../../session/queued-messages";
import { isTranscriptEntry } from "../../session/session-context";
import {
	imageContent,
	isUserRequestEntry,
	transcriptEntryMessage,
	userTurnDraft,
} from "../../session/transcript/transcript-entry";
import { StudioDomainError } from "../domain-error";
import type {
	SessionEditorImage,
	SessionForkMode,
	SessionForkResult,
	SessionEditorRestore,
} from "../generated/contracts/commands";
import { runtimeText } from "../locale";
import { publicRichText } from "./session-transcript-service";

const EDITOR_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);

export function editorImagesFrom(
	images: ReadonlyArray<{ type?: string; mimeType?: string; data?: string }> | undefined,
): SessionEditorImage[] {
	return (images ?? [])
		.filter(image => image.type === "image" && image.data && EDITOR_IMAGE_MIME.has(image.mimeType ?? ""))
		.map(image => ({ type: "image", mimeType: image.mimeType as SessionEditorImage["mimeType"], data: image.data! }));
}

export class StudioForkError extends StudioDomainError {
	constructor(
		readonly code: "INVALID_ARGUMENT" | "COMMAND_BLOCKED",
		message: string,
	) {
		super(code, message);
		this.name = "StudioForkError";
	}
}

/** Snapshot-only: never aborts, drains, rebinds or enters a source session transition. */
export class StudioForkService {
	constructor(
		private readonly session: AgentSession,
		private readonly grants?: StudioForkGrantsService,
	) {}

	async fork(
		input: { mode?: SessionForkMode; targetId?: string; studioTargetCwd?: string } = {},
	): Promise<SessionForkResult> {
		if (input.studioTargetCwd) {
			if (!this.session.isChatMode) {
				throw new StudioForkError(
					"COMMAND_BLOCKED",
					runtimeText("只能将纯对话分叉到项目。", "Only Chat sessions can be forked into a project."),
				);
			}
			if (!(await stat(input.studioTargetCwd).catch(() => undefined))?.isDirectory()) {
				throw new StudioForkError(
					"INVALID_ARGUMENT",
					runtimeText("分叉目标项目目录不可用。", "The target project directory is unavailable."),
				);
			}
		}
		const mode = input.mode ?? "head";
		const manager = this.session.sessionManager;
		const sourceSessionId = manager.getSessionId();
		let leafId = manager.getLeafId();
		let editor: SessionEditorRestore = {};
		let editorRichText: readonly RichTextPart[] | undefined;
		if (mode !== "head") {
			const target = input.targetId ? manager.getEntry(input.targetId) : undefined;
			if (
				!target ||
				(mode === "before-user"
					? !isTranscriptEntry(target) || !isUserRequestEntry(target)
					: target.type !== "message")
			) {
				throw new StudioForkError(
					"INVALID_ARGUMENT",
					runtimeText("找不到可分叉的消息。", "The fork target is not a persisted message."),
				);
			}
			if (mode === "before-user" && isTranscriptEntry(target)) {
				leafId = target.parentId;
				const message = transcriptEntryMessage(target);
				const rich = message && readMessageRichText(message);
				editorRichText = rich;
				const selectors = new Map(
					(this.session.modelMentions ?? []).map(mention => [mention.agent, mention.selector]),
				);
				editor = {
					editorText: expandModelMentionTags(userTurnDraft(target) ?? "", agent => selectors.get(agent)),
					...(rich === undefined ? {} : { editorRichText: publicRichText(rich) }),
					...(message && (message.role === "user" || message.role === "custom")
						? { editorImages: editorImagesFrom(imageContent(message.content)) }
						: {}),
				};
			} else {
				leafId = this.session.resolveForkLeaf(target.id);
			}
		}
		// Later source values and messages stay source-only.
		const offer = input.studioTargetCwd
			? undefined
			: this.grants?.capture(leafId === null ? [] : manager.getBranch(leafId), editorRichText);
		try {
			const clone = await manager.cloneBranch(leafId, this.session.getSubagentTreeSpend(), input.studioTargetCwd);
			if (!clone)
				throw new StudioForkError(
					"COMMAND_BLOCKED",
					runtimeText(
						"未启用会话持久化，无法分叉。",
						"Session persistence is disabled; the session cannot be forked.",
					),
				);
			try {
				offer?.bind(clone.getSessionId());
				const entries = clone.getEntries();
				return {
					forked: true,
					sourceSessionId,
					newSessionId: clone.getSessionId(),
					mode,
					hasMessages: entries.some(entry => entry.type === "message" || entry.type === "custom_message"),
					keptItemIds: entries
						.filter(entry => entry.type === "message" || entry.type === "custom_message")
						.map(entry => entry.id),
					...(clone.getSessionName() ? { title: clone.getSessionName() } : {}),
					...editor,
				};
			} finally {
				await clone.close();
			}
		} finally {
			offer?.dispose();
		}
	}
}
