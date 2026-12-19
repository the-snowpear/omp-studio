import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { audioMimeForPath, isAudioPath } from "../../utils/audio-preview";
import { videoMimeForPath } from "../../utils/video";
import { resolveLocalRoot, resolveLocalUrlToPath } from "../../internal-urls/local-protocol";
import type { AgentSession } from "../../session/agent-session";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

export const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
const MAX_STAGED_UPLOADS = 16;

type Owner = Pick<AgentSession, "sessionId" | "sessionManager">;

/** Local URLs can name arbitrary session resources. Only uploaded media may be replayed as bytes. */
export async function resolveImportedMedia(session: Owner, uri?: string, audioOnly = false) {
	const unavailable = () =>
		new SessionControlError(
			"INVALID_ARGUMENT",
			runtimeText(
				"找不到本会话的媒体，请重新添加附件。",
				"Media is unavailable in this session. Attach the file again.",
			),
		);
	if (!uri || !/^local:\/\/attachment-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[a-z0-9]+$/i.test(uri))
		throw unavailable();
	const mimeType = isAudioPath(uri) ? audioMimeForPath(uri) : audioOnly ? undefined : videoMimeForPath(uri);
	if (!mimeType) throw unavailable();
	const path = resolveLocalUrlToPath(uri, {
		getArtifactsDir: () => session.sessionManager.getArtifactsDir(),
		getSessionId: () => session.sessionId,
	});
	const stat = await lstat(path).catch(() => undefined);
	if (!stat?.isFile() || stat.size > MAX_ATTACHMENT_BYTES) throw unavailable();
	return { path, mimeType, size: stat.size };
}

interface StagedUpload {
	readonly sessionId: string;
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

	async read(uri: string, offset: number) {
		const { path, mimeType, size } = await resolveImportedMedia(this.session, uri);
		if (offset >= size)
			throw new SessionControlError("INVALID_ARGUMENT", runtimeText("媒体文件已变更。", "The media file changed."));
		const file = await open(path, "r");
		try {
			const chunk = Buffer.allocUnsafe(Math.min(512 * 1024, size - offset));
			const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
			if (!bytesRead)
				throw new SessionControlError(
					"INVALID_ARGUMENT",
					runtimeText("媒体文件已变更。", "The media file changed."),
				);
			const next = offset + bytesRead;
			return { mimeType, data: chunk.toString("base64", 0, bytesRead), ...(next < size && { next }) };
		} finally {
			await file.close();
		}
	}

	async dispose(): Promise<void> {
		this.#disposed = true;
		await this.#pending.catch(() => {});
		for (const entry of this.#staged.values()) {
			await rm(entry.tempPath, { force: true }).catch(() => {});
		}
		this.#staged.clear();
	}

	import(input: AttachmentImport): Promise<{ uri: string; path: string; pending?: boolean }> {
		const sessionId = this.session.sessionId;
		const result = this.#pending
			.catch(() => {})
			.then(() => {
				if (this.#disposed)
					throw new SessionControlError(
						"COMMAND_BLOCKED",
						runtimeText("附件导入已关闭。", "Attachment imports are closed"),
					);
				return this.#import(input, sessionId);
			});
		this.#pending = result;
		return result;
	}

	async #import(
		input: AttachmentImport,
		sessionId: string,
	): Promise<{ uri: string; path: string; pending?: boolean }> {
		const root = resolveLocalRoot({
			getArtifactsDir: () => this.session.sessionManager.getArtifactsDir(),
			getSessionId: () => sessionId,
		});
		let staged = input.uploadId ? this.#staged.get(input.uploadId) : undefined;
		if (
			sessionId !== this.session.sessionId ||
			(staged && (staged.sessionId !== sessionId || dirname(staged.tempPath) !== root))
		)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("附件所属会话已变更。", "The attachment session changed."),
			);
		if (input.abort && input.uploadId) {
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
			staged = { sessionId, tempPath, extension, bytes: 0 };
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
