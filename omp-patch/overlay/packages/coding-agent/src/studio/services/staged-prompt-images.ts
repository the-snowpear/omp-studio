import type { ImageContent } from "@oh-my-pi/pi-ai";
import type { StagedPromptImage } from "../generated/contracts/commands";
import type { ComposerImageStage } from "../generated/contracts/runtime-views";
import { runtimeText } from "../locale";
import { MAX_ATTACHMENT_BYTES } from "./composer-attachment-service";
import { SessionControlError } from "./session-control-service";

const MAX_STAGED_IMAGES = 128;
const UPLOAD_IDLE_MS = 120_000;

interface Upload {
	sessionId: string;
	chunks: string[];
	length: number;
	bytes: number;
	complete: boolean;
	expiry: ReturnType<typeof setTimeout>;
}

function unavailable(): SessionControlError {
	return new SessionControlError(
		"COMMAND_BLOCKED",
		runtimeText("图片上传已中断或过期，请重新发送。", "Image upload interrupted or expired. Send the message again."),
	);
}

/** Session-local, one-use image bytes. An abandoned send never leaves a file in the workspace. */
export class StagedPromptImages {
	readonly #uploads = new Map<string, Upload>();
	#bytes = 0;

	#drop(id: string): void {
		const upload = this.#uploads.get(id);
		if (!upload) return;
		clearTimeout(upload.expiry);
		this.#bytes -= upload.bytes;
		this.#uploads.delete(id);
	}

	clear(): void {
		for (const id of this.#uploads.keys()) this.#drop(id);
	}

	stage({ uploadId, sessionId, offset, data, final, abort }: ComposerImageStage): { staged: boolean } {
		let upload = this.#uploads.get(uploadId);
		if (upload && upload.sessionId !== sessionId) throw unavailable();
		if (abort) {
			this.#drop(uploadId);
			return { staged: false };
		}
		if (upload?.complete || offset !== (upload?.length ?? 0)) throw unavailable();
		const bytes = Buffer.byteLength(data, "base64");
		if (this.#bytes + bytes > MAX_ATTACHMENT_BYTES || (!upload && this.#uploads.size >= MAX_STAGED_IMAGES)) {
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"暂存图片已达上限，请减少图片或稍后再试。",
					"Image storage is full. Remove images or retry later.",
				),
			);
		}
		if (!upload) {
			const expiry = setTimeout(() => this.#drop(uploadId), UPLOAD_IDLE_MS);
			expiry.unref();
			upload = { sessionId, chunks: [], length: 0, bytes: 0, complete: false, expiry };
			this.#uploads.set(uploadId, upload);
		}
		upload.expiry.refresh();
		upload.chunks.push(data);
		upload.length += data.length;
		upload.bytes += bytes;
		this.#bytes += bytes;
		upload.complete = final;
		return { staged: final };
	}

	take(sessionId: string, images: readonly unknown[]): ImageContent[] {
		return images.map(entry => {
			const image = entry as ImageContent | StagedPromptImage;
			if (image.type !== "stagedImage") return image;
			const upload = this.#uploads.get(image.uploadId);
			if (!upload?.complete || upload.sessionId !== sessionId) throw unavailable();
			this.#drop(image.uploadId);
			return { type: "image", mimeType: image.mimeType, data: upload.chunks.join("") };
		});
	}
}
