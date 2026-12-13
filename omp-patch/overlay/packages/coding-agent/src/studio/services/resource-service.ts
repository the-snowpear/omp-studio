import { listLocalFiles, resolveLocalRoot } from "../../internal-urls/local-protocol";
import { acquireFileLock, spillUrl } from "@oh-my-pi/pi-utils";
import { writeFileAtomically } from "../../utils/atomic-file";
import type { LocalResourceOperation } from "../local-resources-protocol";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runtimeText } from "../locale";
import { MrProtocolHandler } from "../../internal-urls/mr-protocol";
import { expiredJobTail } from "./job-output";
import { ProcProtocolHandler } from "../../internal-urls/proc-protocol";
import { isGitlabHostSegment } from "../../utils/gitlab";
import { resolveDefaultGitlabProjectMemoized } from "../../tools/glab-mr";
import {
	LocalProtocolHandler,
	OmpProtocolHandler,
	AttachmentProtocolHandler,
	ConflictProtocolHandler,
	GitProtocolHandler,
	SessionProtocolHandler,
	parseInternalUrl,
	sessionResolveContext,
	type ProtocolHandler,
} from "../../internal-urls";
import type { AgentSession } from "../../session/agent-session";
import { resizeImage } from "../../utils/image-resize";
import { type ResourceOperation, type ResourcePage } from "../resources-protocol";
import { SessionControlError } from "./session-control-service";

const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

export class StudioResourceService {
	constructor(readonly session: AgentSession) {}
	async local(operation: LocalResourceOperation): Promise<unknown> {
		if (operation.sessionId !== this.session.sessionId || !this.session.studioToolSession)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("本地资源需要当前活动会话。", "Local resources require the active session"),
			);
		const context = sessionResolveContext(this.session.studioToolSession);
		const options = LocalProtocolHandler.resolveOptions(context);
		if (!options)
			throw new SessionControlError(
				"CAPABILITY_UNAVAILABLE",
				runtimeText("会话本地资源映射不可用。", "Session local resource mapping is unavailable"),
			);
		const localRootPath = resolveLocalRoot(options);
		if (operation.kind === "resource.local.ensureDir") {
			await fs.mkdir(localRootPath, { recursive: true });
			return { localRootPath };
		}
		if (operation.kind === "resource.local.list") {
			const files = await listLocalFiles(options);
			return {
				files: files
					.slice(0, 500)
					.map(file => ({ name: file.name, uri: file.url, bytes: file.size, modifiedAt: file.mtimeMs })),
				truncated: files.length > 500,
				localRootPath,
			};
		}
		const handler = new LocalProtocolHandler();
		const located = await handler.locate(parseInternalUrl(operation.uri), context);
		if (!located)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("本地文件已不存在。", "Local file no longer exists"),
			);
		const lock = operation.kind === "resource.local.save" ? await acquireFileLock(located) : undefined;
		try {
			const stat = await fs.stat(located);
			if (!stat.isFile() || stat.size > 512 * 1024)
				throw new SessionControlError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText(
						"文本编辑器仅支持不超过 512 KiB 的常规文件。",
						"The text editor supports regular files up to 512 KiB",
					),
				);
			const bytes = await fs.readFile(located);
			if (bytes.includes(0))
				throw new SessionControlError(
					"CAPABILITY_UNAVAILABLE",
					runtimeText("此本地资源为二进制文件。", "This local resource is binary"),
				);
			const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			const version = createHash("sha256").update(bytes).digest("hex");
			if (operation.sessionId !== this.session.sessionId)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("打开本地文件时会话已变更。", "Session changed while opening local file"),
				);
			if (operation.kind === "resource.local.open") return { uri: operation.uri, version, text };
			if (version !== operation.version)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("本地文件已变更；请重新打开后再保存。", "The local file changed; reopen it before saving"),
				);
			await writeFileAtomically(located, operation.text, stat.mode & 0o777);
			return { saved: true, uri: operation.uri, version: createHash("sha256").update(operation.text).digest("hex") };
		} finally {
			lock?.release();
		}
	}

	async read(operation: ResourceOperation): Promise<ResourcePage> {
		if (operation.sessionId !== this.session.sessionId || !this.session.studioToolSession)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("资源会话已不再活动。", "Resource session is no longer active"),
			);
		const handlers: Record<string, ProtocolHandler> = {
			local: new LocalProtocolHandler(),
			omp: new OmpProtocolHandler(),
			attachment: new AttachmentProtocolHandler(),
			conflict: new ConflictProtocolHandler(),
			mr: new MrProtocolHandler(),
			git: new GitProtocolHandler(),
			session: new SessionProtocolHandler(),
			proc: new ProcProtocolHandler(),
		};
		const legacyId = /^artifact:\/\/(\d+)$/.exec(operation.uri)?.[1];
		const uri = legacyId === undefined ? operation.uri : spillUrl(legacyId);
		const scheme = uri.split(":")[0]!;
		const handler = handlers[scheme]!;
		const context = sessionResolveContext(this.session.studioToolSession);
		let url = parseInternalUrl(uri);
		if (scheme === "mr" && url.rawHost && !isGitlabHostSegment(url.rawHost) && !/^\d+$/u.test(url.rawHost)) {
			const project = await resolveDefaultGitlabProjectMemoized(this.session.studioToolSession.cwd).catch(
				() => undefined,
			);
			const [host, group] = project?.split("/") ?? [];
			if (host && group === url.rawHost && url.pathname.length > 1) {
				url = parseInternalUrl("mr://" + host + "/" + uri.slice(5));
			}
		}
		let content = "";
		let bytes: Uint8Array | undefined;
		let image: ResourcePage["image"];
		if (handler.spec.backing === "file" && handler.locate) {
			let located = await handler.locate(url, context);
			if (!located && legacyId !== undefined) {
				const directory = this.session.sessionManager.getArtifactsDir();
				if (directory) {
					const files = await fs.readdir(directory).catch(error => {
						if (error.code === "ENOENT") return [];
						throw error;
					});
					const legacy = files.find(file => file === legacyId || file.startsWith(legacyId + "."));
					if (legacy) {
						const candidate = path.join(directory, legacy);
						if ((await fs.lstat(candidate)).isFile()) located = candidate;
					}
				}
			}
			if (located) {
				const stat = await fs.stat(located);
				if (stat.isFile()) {
					if (stat.size > 16 * 1024 * 1024)
						throw new SessionControlError(
							"CAPABILITY_UNAVAILABLE",
							runtimeText("资源超过查看器的 16 MiB 上限。", "Resource exceeds the 16 MiB viewer limit"),
						);
					bytes = await fs.readFile(located);
					const imageType = /\.(png|jpe?g|gif|webp)$/i.exec(located)?.[1]?.toLowerCase();
					if (imageType || scheme === "attachment") {
						const resized = await resizeImage(
							{
								type: "image",
								data: Buffer.from(bytes).toString("base64"),
								mimeType: imageType ? IMAGE_MIME_TYPES[imageType]! : "image/jpeg",
							},
							{ maxBytes: 300000, maxWidth: 1280, maxHeight: 1280 },
						);
						if (resized.data.length > 600000)
							throw new SessionControlError(
								"CAPABILITY_UNAVAILABLE",
								runtimeText("资源图片超过预览大小上限。", "Resource image exceeds preview budget"),
							);
						image = { mimeType: resized.mimeType, data: resized.data };
						content = `${resized.originalWidth}×${resized.originalHeight} → ${resized.width}×${resized.height}`;
					} else {
						if (bytes.includes(0))
							throw new SessionControlError(
								"CAPABILITY_UNAVAILABLE",
								runtimeText(
									"二进制资源，请使用反汇编器或其原生应用",
									"Binary resource; use the Disassembler panel or its native application",
								),
							);
						content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
					}
				}
			}
		}
		const toolSession = this.session.studioToolSession;
		const tail =
			scheme === "proc" && toolSession.asyncJobManager
				? expiredJobTail(toolSession.asyncJobManager, toolSession.getAgentId?.() ?? undefined, url.rawHost)
				: undefined;
		const streamList = tail && uri === "proc://" + url.rawHost + "/streams";
		const retained = tail && (uri === tail.uri || streamList);
		if (retained) {
			content =
				runtimeText(
					"完整输出已过期，以下为作业结束时保留的末尾记录。",
					"The full output expired. Only the final job output tail is available.",
				) +
				"\n\n" +
				(streamList ? tail.uri : tail.text);
		} else if (bytes === undefined) {
			const resolved = await handler.resolve(url, context);
			content = typeof resolved.content === "string" ? resolved.content : resolved.content.toString("utf8");
		}
		if (Buffer.byteLength(content) > 16 * 1024 * 1024)
			throw new SessionControlError(
				"CAPABILITY_UNAVAILABLE",
				runtimeText("资源超过查看器大小上限。", "Resource exceeds viewer budget"),
			);
		const version = createHash("sha256")
			.update(bytes ?? content)
			.digest("hex");
		if (operation.version && operation.version !== version)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("资源已变更；请从第一页重新读取。", "Resource changed; restart from the first page"),
			);
		const lines = content.split("\n");
		const offset = operation.offset ?? 0;
		if (offset > lines.length)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText("资源页超出范围。", "Resource page is out of range"),
			);
		const selected = lines.slice(offset, offset + 100);
		const result: ResourcePage = {
			uri: operation.uri,
			version,
			offset,
			total: lines.length,
			text: selected.map(line => line.slice(0, 2048)).join("\n"),
			truncated: !!retained || selected.some(line => line.length > 2048),
			...(offset + selected.length < lines.length ? { nextOffset: offset + selected.length } : {}),
			...(image ? { image } : {}),
		};
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("读取资源时会话已变更。", "Resource session changed while reading"),
			);
		return result;
	}
}
