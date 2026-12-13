import { randomUUID } from "node:crypto";
import { appendFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { resolveLocalRoot } from "../../internal-urls/local-protocol";
import type { AgentSession } from "../../session/agent-session";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

export const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
const MAX_STAGED_UPLOADS = 16;

interface StagedUpload {
	readonly tempPath: string;
	readonly extension: string;
	bytes: number;
}

interface AttachmentImport {
	readonly name: string;
	readonly data: string;
	readonly uploadId?: string;
	readonly final?: boolean;
	readonly abort?: boolean;
}

/** Explicit imports live in this session's existing local resource store. */
export class StudioComposerAttachments {
	readonly #staged = new Map<string, StagedUpload>();
	#pending: Promise<unknown> = Promise.resolve();
	#disposed = false;
	constructor(readonly session: AgentSession) {}

	async dispose(): Promise<void> {
		this.#disposed = true;
		await this.#pending.catch(() => {});
		for (const entry of this.#staged.values()) {
			await rm(entry.tempPath, { force: true }).catch(() => {});
		}
		this.#staged.clear();
	}

	import(input: AttachmentImport): Promise<{ uri: string; path: string; pending?: boolean }> {
		const result = this.#pending
			.catch(() => {})
			.then(() => {
				if (this.#disposed)
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						runtimeText("附件导入已关闭。", "Attachment imports are closed"),
					);
				return this.#import(input);
			});
		this.#pending = result;
		return result;
	}

	async #import(input: AttachmentImport): Promise<{ uri: string; path: string; pending?: boolean }> {
		const root = resolveLocalRoot({
			getArtifactsDir: () => this.session.sessionManager.getArtifactsDir(),
			getSessionId: () => this.session.sessionId,
		});
		if (input.abort && input.uploadId) {
			const staged = this.#staged.get(input.uploadId);
			if (staged) {
				this.#staged.delete(input.uploadId);
				await rm(staged.tempPath, { force: true }).catch(() => {});
			}
			return { uri: "", path: "" };
		}
		const extension = extname(input.name);
		const bytes = Buffer.from(input.data, "base64");
		if (!input.uploadId) {
			if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
				throw new SessionControlError(
					"INVALID_ARGUMENT",
					runtimeText("附件超过 64 MiB 限制。", "Attachment exceeds the 64 MiB limit"),
				);
			}
			const file = `attachment-${randomUUID()}${extension}`;
			const destination = join(root, file);
			await mkdir(root, { recursive: true });
			await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
			return { uri: `local://${file}`, path: destination };
		}
		let staged = this.#staged.get(input.uploadId);
		if (!staged) {
			if (this.#staged.size >= MAX_STAGED_UPLOADS) {
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("同时导入的附件过多，请稍后重试。", "Too many attachments are importing at once"),
				);
			}
			await mkdir(root, { recursive: true });
			const tempPath = join(root, `.upload-${randomUUID()}.tmp`);
			await writeFile(tempPath, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
			staged = { tempPath, extension, bytes: 0 };
			this.#staged.set(input.uploadId, staged);
		}
		if (staged.bytes + bytes.byteLength > MAX_ATTACHMENT_BYTES) {
			this.#staged.delete(input.uploadId);
			await rm(staged.tempPath, { force: true }).catch(() => {});
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("附件超过 64 MiB 限制。", "Attachment exceeds the 64 MiB limit"),
			);
		}
		if (bytes.byteLength > 0) {
			await appendFile(staged.tempPath, bytes);
			staged.bytes += bytes.byteLength;
		}
		if (input.final === false) {
			return { uri: "", path: "", pending: true };
		}
		this.#staged.delete(input.uploadId);
		const file = `attachment-${randomUUID()}${staged.extension}`;
		const destination = join(root, file);
		try {
			await rename(staged.tempPath, destination);
		} catch (error) {
			await rm(staged.tempPath, { force: true }).catch(() => {});
			throw error;
		}
		return { uri: `local://${file}`, path: destination };
	}
}
