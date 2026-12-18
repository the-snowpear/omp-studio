import { isWorkbenchViewKind } from "./generated/contracts/runtime-views";
import { parseWrappedYear } from "../wrapped/offer";
import { runtimeText } from "./locale";

export * from "./generated/contracts/runtime-views";

const COMPOSER_MENTION_CATEGORIES = new Set<string>(["files", "models", "chat", "vcs", "int", "mcp", "ssh", "secrets"]);
/** Single Bridge control frame is capped at 1 MiB; keep chunk payloads well beneath it. */
const MAX_ATTACHMENT_CHUNK_BASE64 = 768 * 1024;

export function checkRewindOptions(operation: Record<string, unknown>): void {
	if (
		operation.granularity !== undefined &&
		!["turn", "message", "thinking", "assistantText", "toolCall"].includes(String(operation.granularity))
	)
		throw Error("Invalid rewind granularity");
	if (
		operation.blockIndex !== undefined &&
		(!Number.isSafeInteger(operation.blockIndex) || Number(operation.blockIndex) < 0)
	)
		throw Error("Invalid rewind block");
	if (operation.toolCallId !== undefined && (typeof operation.toolCallId !== "string" || !operation.toolCallId))
		throw Error("Invalid rewind tool");
	if (operation.summaryInstructions !== undefined && typeof operation.summaryInstructions !== "string")
		throw Error("Invalid rewind instructions");
	for (const key of ["stopInFlight", "summarizeBranch", "reopenAsk"])
		if (operation[key] !== undefined && typeof operation[key] !== "boolean") throw Error("Invalid rewind option");
}

export function validateRuntimeViewOperation(operation: Record<string, unknown>): void {
	if (operation.kind === "stats.wrapped.read" || operation.kind === "stats.wrapped.gif") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId) throw Error("Missing Wrapped session");
		if (operation.kind === "stats.wrapped.read") {
			if (
				operation.year !== undefined &&
				(typeof operation.year !== "string" || parseWrappedYear(operation.year) === undefined)
			)
				throw Error(runtimeText("请输入四位年份。", "Enter a four-digit year."));
		} else if (
			typeof operation.deckId !== "string" ||
			!Array.isArray(operation.ids) ||
			operation.ids.length === 0 ||
			!operation.ids.every(id => typeof id === "string") ||
			!Number.isSafeInteger(operation.offset) ||
			Number(operation.offset) < 0
		) {
			throw Error(runtimeText("无效的回顾卡片或下载位置。", "Invalid Wrapped selection or download offset."));
		}
		return;
	}
	if (operation.kind === "shell.view.read" || operation.kind === "shell.view.release") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.toolCallId !== "string" ||
			!operation.toolCallId ||
			(operation.itemId !== undefined && (typeof operation.itemId !== "string" || !operation.itemId))
		)
			throw Error("Invalid shell invocation");
		return;
	}
	if (operation.kind === "runtime.views.workbenchRead") {
		const read = operation.read as Record<string, unknown> | undefined;
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			!read ||
			typeof read.kind !== "string" ||
			!isWorkbenchViewKind(read.kind) ||
			(read.sessionId !== undefined && read.sessionId !== operation.sessionId)
		)
			throw new Error("Invalid workbench read");
		return;
	}
	if (operation.kind === "diagnostics.request.read") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			(operation.agentId !== undefined && (typeof operation.agentId !== "string" || !operation.agentId)) ||
			(operation.mode !== undefined && !["request", "logs", "raw-sse"].includes(String(operation.mode))) ||
			(operation.cursor !== undefined && (!Number.isSafeInteger(operation.cursor) || Number(operation.cursor) < 0))
		)
			throw Error("Invalid request diagnostics source or cursor");
		return;
	}
	if (operation.kind === "tan.list" || operation.kind === "tan.get") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			(operation.kind === "tan.get" && (typeof operation.tanId !== "string" || !operation.tanId))
		)
			throw new Error("Invalid tangent lookup");
		return;
	}
	if (operation.kind === "interaction.search.read") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.interactionId !== "string" ||
			!operation.interactionId ||
			!Number.isSafeInteger(operation.leaseGeneration) ||
			typeof operation.query !== "string" ||
			(operation.more !== undefined && typeof operation.more !== "boolean")
		)
			throw Error(runtimeText("无效的选项搜索。", "Invalid option search."));
		return;
	}
	if (operation.kind === "loop.draftHold") {
		if (typeof operation.holding !== "boolean" || typeof operation.sessionId !== "string" || !operation.sessionId)
			throw new Error("Invalid loop draft hold");
		return;
	}
	if (operation.kind === "session.tree.graph" || operation.kind === "session.tree.compare") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId) throw Error("Missing tree session");
		if (
			operation.kind === "session.tree.compare" &&
			(typeof operation.forkPointId !== "string" ||
				!operation.forkPointId ||
				(operation.branchLeafIds !== undefined &&
					(!Array.isArray(operation.branchLeafIds) ||
						!operation.branchLeafIds.every(id => typeof id === "string"))))
		)
			throw Error("Invalid comparison target");
		return;
	}
	if (operation.kind === "session.rewind.preview") {
		checkRewindOptions(operation);
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.targetId !== "string" ||
			!operation.targetId
		)
			throw new Error("Invalid rewind preview target");
		return;
	}
	if (operation.kind === "composer.mentions.read") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId || operation.sessionId.length > 128) {
			throw new Error("Invalid mention session");
		}
		if (typeof operation.query !== "string" || operation.query.length > 4096 || operation.query.includes("\0")) {
			throw new Error("Invalid mention query");
		}
		if (
			operation.scope !== undefined &&
			(typeof operation.scope !== "string" || !COMPOSER_MENTION_CATEGORIES.has(operation.scope))
		) {
			throw new Error("Invalid mention scope");
		}
		return;
	}
	if (operation.kind === "composer.attachment.read") {
		if (
			typeof operation.sessionId !== "string" ||
			!operation.sessionId ||
			typeof operation.uri !== "string" ||
			!Number.isSafeInteger(operation.offset) ||
			Number(operation.offset) < 0
		)
			throw Error(runtimeText("媒体附件读取参数无效。", "Invalid media attachment request."));
		return;
	}
	if (operation.kind === "composer.attachment.import" || operation.kind === "composer.image.stage") {
		if (typeof operation.sessionId !== "string" || !operation.sessionId || operation.sessionId.length > 128) {
			throw new Error("Invalid attachment session");
		}
		if (
			operation.uploadId !== undefined &&
			(typeof operation.uploadId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(operation.uploadId))
		) {
			throw new Error("Invalid attachment upload id");
		}
		if (operation.final !== undefined && typeof operation.final !== "boolean") {
			throw new Error("Invalid attachment final flag");
		}
		if (operation.abort !== undefined && typeof operation.abort !== "boolean") {
			throw new Error("Invalid attachment abort flag");
		}
		if (operation.abort === true) {
			if (typeof operation.uploadId !== "string") throw new Error("Aborting an upload requires an upload id");
			return;
		}
		if (operation.kind === "composer.image.stage") {
			if (
				typeof operation.uploadId !== "string" ||
				typeof operation.final !== "boolean" ||
				!Number.isSafeInteger(operation.offset) ||
				typeof operation.data !== "string" ||
				!operation.data ||
				(!operation.final && operation.data.endsWith("="))
			)
				throw new Error("Invalid image fragment");
		} else {
			if (
				typeof operation.name !== "string" ||
				!operation.name ||
				operation.name.length > 255 ||
				operation.name.includes("\0")
			) {
				throw new Error("Invalid attachment name");
			}
			const dot = operation.name.lastIndexOf(".");
			const extension = dot > 0 ? operation.name.slice(dot) : "";
			if (!/^\.[a-z0-9]{1,10}$/iu.test(extension)) {
				throw new Error("Attachment needs a file extension");
			}
		}
		if (
			typeof operation.data !== "string" ||
			operation.data.length > MAX_ATTACHMENT_CHUNK_BASE64 ||
			operation.data.length % 4 !== 0 ||
			!/^[A-Za-z0-9+/]*={0,2}$/u.test(operation.data)
		) {
			throw new Error("Invalid attachment payload");
		}
	}
}
