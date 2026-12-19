import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession } from "../src/session/agent-session";
import { StudioComposerAttachments } from "../src/studio/services/composer-attachment-service";
import { StudioComposerMentions } from "../src/studio/services/composer-mentions-service";

test("native file mentions keep directory continuation and file insertion semantics", async () => {
	const directory = import.meta.dir;
	const mentions = new StudioComposerMentions({
		sessionManager: { getCwd: () => directory },
		sessionId: "s",
	} as AgentSession);
	try {
		const folders = await mentions.read("", "files");
		expect(folders.items.find(item => item.directory)).toMatchObject({ appendSpace: false });
		const files = await mentions.read("fixtures/", "files");
		expect(files.items.some(item => item.insertText.includes("fixtures/") && !item.directory)).toBe(true);
	} finally {
		mentions.dispose();
	}
});

test("an in-progress import never writes one session's audio into a different session", async () => {
	const root = await mkdtemp(join(tmpdir(), "studio-session-import-"));
	let id = "first";
	const session = {
		get sessionId() {
			return id;
		},
		sessionManager: { getArtifactsDir: () => join(root, id) },
	};
	const attachments = new StudioComposerAttachments(session as unknown as AgentSession);
	try {
		const chunk = { name: "recording.wav", uploadId: "clip", data: "YQ==" };
		await attachments.import({ ...chunk, final: false });
		id = "second";
		await attachments.import({ name: "other.wav", data: "Yw==" });
		await expect(attachments.import({ ...chunk, final: true })).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		id = "first";
		const { path } = await attachments.import({ ...chunk, data: "Yg==", final: true });
		expect(await readFile(path, "utf8")).toBe("ab");
	} finally {
		await attachments.dispose();
		await rm(root, { recursive: true, force: true });
	}
});

test("chunked composer imports produce exact bytes and abort removes partial files", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-composer-import-"));
	const session = { sessionId: "s", sessionManager: { getArtifactsDir: () => directory } } as unknown as AgentSession;
	const attachments = new StudioComposerAttachments(session);
	try {
		await attachments.import({
			name: "video.mp4",
			data: Buffer.from([0, 255, 2]).toString("base64"),
			uploadId: "one",
			final: false,
		});
		const result = await attachments.import({
			name: "video.mp4",
			data: Buffer.from([3, 4]).toString("base64"),
			uploadId: "one",
			final: true,
		});
		expect(await readFile(result.path)).toEqual(Buffer.from([0, 255, 2, 3, 4]));
		expect(result.uri).toMatch(/^local:\/\/attachment-.*\.mp4$/);
		await attachments.import({ name: "paste.md", data: "YQ==", uploadId: "cancelled", final: false });
		await attachments.import({ name: "paste.md", data: "", uploadId: "cancelled", abort: true });
		expect((await readdir(directory, { recursive: true })).some(file => String(file).includes(".upload-"))).toBe(
			false,
		);
		await attachments.import({ name: "paste.md", data: "YQ==", uploadId: "shutdown", final: false });
		await attachments.dispose();
		expect((await readdir(directory, { recursive: true })).some(file => String(file).includes(".upload-"))).toBe(
			false,
		);
	} finally {
		await attachments.dispose();
		await rm(directory, { recursive: true, force: true });
	}
});
