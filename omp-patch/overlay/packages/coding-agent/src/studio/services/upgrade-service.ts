import { isHarnessInjectedUserMessage } from "../generated/contracts/transcript-projection";
import { runtimeText } from "../locale";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import * as path from "node:path";
import { directoryExists, normalizePathForComparison } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import { createForeignSessionStore, persistForeignSession } from "../../session/foreign-session-import";
import type { ForeignSessionInfo } from "../../session/foreign-session-store";
import type { UpgradeOperation, ForeignSessionSummary } from "../runtime-upgrade-protocol";
import type { StudioBtwService } from "./btw-service";
import { SessionControlError } from "./session-control-service";
import { extractImagePastePathsFromText } from "../../modes/view-model/prompt/custom-editor";
import { loadImageInput } from "../../utils/image-loading";
import type { ImageContent } from "@oh-my-pi/pi-ai";

/** Native Runtime facilities shared with GUI; no CLI/TUI automation. */
export class StudioUpgradeService {
	constructor(
		readonly session: AgentSession,
		readonly btw: StudioBtwService,
		readonly foreignStore = createForeignSessionStore,
	) {}
	async execute(operation: UpgradeOperation): Promise<unknown> {
		switch (operation.kind) {
			case "btw.images.resolve": {
				const paths = extractImagePastePathsFromText(operation.text);
				const images: ImageContent[] = [];
				for (const file of paths ?? []) {
					const image = await loadImageInput({
						path: file,
						cwd: this.session.sessionManager.getCwd(),
						autoResize: false,
					});
					if (!image) throw new Error(`Cannot read pasted image: ${file}`);
					images.push({ type: "image", mimeType: image.mimeType, data: image.data });
				}
				return { images };
			}
			case "btw.history.list":
				return this.btw.historyList();
			case "btw.history.read":
				return this.btw.historyRead(operation.topicId);
			case "btw.history.steer":
				return this.btw.steer(operation.sessionId, operation.topicId, operation.revision);
			case "btw.followUp":
				return this.btw.followUp(operation.topicId, operation.question, operation.images);
			case "session.models.mentions": {
				const scoped = this.session.scopedModels.map(row => row.model);
				const models = scoped.length ? scoped : this.session.modelRegistry.getAvailable();
				return {
					sessionId: this.session.sessionId,
					mentions: this.session.modelMentions.map(mention => ({ ...mention })),
					available: models.map(model => ({
						selector: model.provider + "/" + model.id,
						name: model.name,
						image: model.input.includes("image"),
						efforts: getSupportedEfforts(model).flatMap(level => {
							const mention = this.session.resolveModelMention(`${model.provider}/${model.id}:${level}`);
							return mention?.thinkingLevel === level
								? [{ selector: mention.selector, name: mention.name }]
								: [];
						}),
					})),
					activeModelImage: this.session.model?.input.includes("image") === true,
				};
			}
			case "runtime.auth.get":
			case "runtime.auth.set":
			case "runtime.auth.remove": {
				const auth = this.session.modelRegistry.authStorage;
				if (operation.provider !== "typesafe" && operation.kind !== "runtime.auth.get")
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						"Use search.credentials with an explicit credential target",
					);
				try {
					if (operation.kind === "runtime.auth.set")
						await auth.credentials.set(operation.provider, { type: "api_key", key: operation.apiKey });
					if (operation.kind === "runtime.auth.remove") await auth.credentials.remove(operation.provider);
					const last =
						operation.provider === "typesafe"
							? [...this.session.sessionManager.getBranch()]
									.reverse()
									.find(
										entry =>
											entry.type === "model_usage" &&
											entry.purpose === "auto-thinking" &&
											entry.stopReason !== "error" &&
											entry.stopReason !== "aborted",
									)
							: undefined;
					return {
						provider: operation.provider,
						configured: auth.keys.source(operation.provider) !== undefined,
						...(last?.type === "model_usage"
							? { lastJudgment: { purpose: last.purpose, provider: last.provider, model: last.model } }
							: {}),
					};
				} catch {
					throw new SessionControlError("COMMAND_BLOCKED", "Credential storage is unavailable");
				}
			}
			case "session.import.list": {
				const store = this.foreignStore(operation.source);
				const here = normalizePathForComparison(this.session.sessionManager.getCwd());
				const sessions = (await store.list())
					.filter(info => operation.scope === "all" || normalizePathForComparison(info.cwd) === here)
					.sort((a, b) => b.modified.getTime() - a.modified.getTime())
					.slice(0, 200);
				return { sessions: await Promise.all(sessions.map(session => this.#summary(session))) };
			}
			case "session.import.preview":
			case "session.import.execute": {
				const store = this.foreignStore(operation.source);
				const matches = (await store.list()).filter(session => session.id === operation.sourceId);
				if (matches.length !== 1)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						"Source session is missing or ambiguous; refresh the list",
					);
				const info = matches[0]!;
				if (operation.kind === "session.import.preview") {
					const converted = await store.load(info);
					const text = converted
						.getBranch()
						.flatMap(entry => {
							if (entry.type !== "message") return [];
							const message = entry.message;
							if (
								(message.role !== "user" && message.role !== "assistant") ||
								isHarnessInjectedUserMessage(message)
							)
								return [];
							const body =
								typeof message.content === "string"
									? message.content
									: message.content.flatMap(part => (part.type === "text" ? [part.text] : [])).join("\n");
							return [message.role + ": " + body];
						})
						.join("\n\n")
						.slice(0, 32768);
					const branch = converted.getBranch();
					const model = branch.findLast(entry => entry.type === "model_change")?.model;
					const thinking = branch.findLast(entry => entry.type === "thinking_level_change")?.thinkingLevel;
					return { session: { ...(await this.#summary(info)), model, thinkingLevel: thinking }, preview: text };
				}
				if (
					!operation.targetCwd &&
					!(await directoryExists(info.cwd)) &&
					(!operation.fallbackCwd || !(await directoryExists(operation.fallbackCwd)))
				)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						"The source working directory is missing; select an existing workspace",
					);
				if (
					operation.targetCwd &&
					(!path.isAbsolute(operation.targetCwd) || !(await directoryExists(operation.targetCwd)))
				)
					throw new SessionControlError(
						"INVALID_ARGUMENT",
						runtimeText("请选择已存在的绝对目录。", "Choose an existing absolute import directory."),
					);
				// Retry dedupe lives in the dispatcher's receipt cache (keyed by
				// requestId / idempotencyKey); each dispatch gets a fresh
				// commandId, so a per-command table here could never hit.
				const imported = await persistForeignSession(store, info, {
					targetCwd: operation.targetCwd,
					...(operation.fallbackCwd ? { fallbackCwd: operation.fallbackCwd } : {}),
					suppressBreadcrumb: true,
				});
				return {
					imported: true as const,
					sessionId: imported.getSessionId(),
					cwd: imported.getCwd(),
				};
			}
		}
	}
	async #summary(info: ForeignSessionInfo): Promise<ForeignSessionSummary> {
		return {
			source: info.source,
			sourceId: info.id,
			title: (info.title ?? info.firstMessage ?? info.id).slice(0, 512),
			directoryName: path.basename(info.cwd),
			matchesCurrentProject:
				normalizePathForComparison(info.cwd) === normalizePathForComparison(this.session.sessionManager.getCwd()),
			cwdExists: await directoryExists(info.cwd),
			modifiedAt: info.modified.toISOString(),
			...(info.messageCount === undefined ? {} : { messageCount: info.messageCount }),
			...(info.firstMessage === undefined ? {} : { firstMessage: info.firstMessage.slice(0, 2048) }),
		};
	}
}
